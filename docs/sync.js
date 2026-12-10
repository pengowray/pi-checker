// Sign-in and sync with the server (pi-checker-server), for the Android app.
//
// PiAccount: who is signed in. The session (server token, expiry, user) is
//   kept by the app (PiNative session/setSession), out of the WebView's
//   storage and out of Android's backup.
// PiSync: sends this user's finished runs to the server and fetches the runs
//   made on their other devices. Runs are stored on the server once and never
//   changed there (see the server API in pi-checker-android/DESIGN.md).
//
// For testing in a browser against a local server started with DEV_AUTH=1:
//   localStorage.setItem('pi-dev-api', 'http://127.0.0.1:8788')
// then sign in with any email (PiAccount.signInDev). The session is kept in
// localStorage in that case.
'use strict';

window.PiAccount = (() => {
  const DEV_API_KEY = 'pi-dev-api';
  const DEV_SESSION_KEY = 'pi-dev-session';
  let session = null;   // {token, expiresAt, user: {id, email}}
  const listeners = new Set();

  function devApi() {
    try { return localStorage.getItem(DEV_API_KEY); } catch (e) { return null; }
  }

  function apiBase() {
    return devApi() || (window.PiPlatform && PiPlatform.apiBase) || null;
  }

  // Whether this page can sign in at all (the app, or a dev setup).
  function canSignIn() {
    return PiNative.available || !!devApi();
  }

  async function loadSession() {
    try {
      if (devApi()) {
        session = JSON.parse(localStorage.getItem(DEV_SESSION_KEY) || 'null');
      } else if (PiNative.available) {
        session = await PiNative.call('session');
      }
    } catch (e) {
      session = null;
    }
    if (session && session.expiresAt && session.expiresAt < Date.now()) session = null;
    return session;
  }

  async function saveSession(s) {
    session = s;
    if (devApi()) {
      if (s) localStorage.setItem(DEV_SESSION_KEY, JSON.stringify(s));
      else localStorage.removeItem(DEV_SESSION_KEY);
    } else if (PiNative.available) {
      await PiNative.call('setSession', { session: s });
    }
    listeners.forEach(fn => fn(session));
  }

  async function api(method, path, body) {
    const base = apiBase();
    if (!base) throw Object.assign(new Error('No server is set for this app'), { code: 'no-server' });
    const headers = {};
    if (session) headers.Authorization = 'Bearer ' + session.token;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    let res;
    try {
      res = await fetch(base.replace(/\/$/, '') + path, {
        method,
        headers,
        body: body === undefined ? undefined : (typeof body === 'string' ? body : JSON.stringify(body)),
      });
    } catch (e) {
      throw Object.assign(new Error('No connection to the server'), { code: 'offline' });
    }
    let data = null;
    const text = await res.text();
    if (text) { try { data = JSON.parse(text); } catch (e) { data = text; } }
    if (res.status === 401 && session) {
      // The server no longer knows this session (expired or signed out
      // elsewhere). The runs stay on this device.
      await saveSession(null);
    }
    if (!res.ok) {
      const msg = (data && data.error) || `${res.status} ${res.statusText}`;
      throw Object.assign(new Error(msg), { code: 'http', status: res.status });
    }
    return { status: res.status, data };
  }

  async function finishSignIn(data) {
    await saveSession({ token: data.token, expiresAt: data.expiresAt, user: data.user });
    const claimed = await claimDeviceRuns();
    PiSync.syncNow();
    return { user: data.user, claimed };
  }

  // Runs made on this device while signed out join the account that signs in.
  async function claimDeviceRuns() {
    const uid = userId();
    if (!uid || !window.RunStore) return 0;
    return RunStore.update(r => {
      if (r.owner) return;
      r.owner = uid;
      return r;
    });
  }

  async function signIn() {
    const { data: nonce } = await api('POST', '/v1/auth/nonce');
    const { idToken } = await PiNative.call('signIn', { nonce: nonce.nonce });
    const { data } = await api('POST', '/v1/auth/google', { id_token: idToken });
    return finishSignIn(data);
  }

  async function signInDev(email) {
    const { data } = await api('POST', '/v1/auth/dev', { email });
    return finishSignIn(data);
  }

  async function signOut() {
    try { await api('POST', '/v1/auth/logout'); } catch (e) { /* signed out here either way */ }
    if (PiNative.available) PiNative.call('signOut').catch(() => {});
    await saveSession(null);
  }

  // Deletes the account and every run saved to it, on the server and here.
  async function deleteAccount() {
    const uid = userId();
    await api('DELETE', '/v1/me');
    if (window.RunStore && uid) {
      const runs = await RunStore.all();
      for (const r of runs) if (r.owner === uid) await RunStore.delete(r.id);
    }
    try { localStorage.removeItem('pi-sync-cursor:' + uid); } catch (e) { /* ignore */ }
    if (PiNative.available) PiNative.call('signOut').catch(() => {});
    await saveSession(null);
  }

  function userId() { return session && session.user ? session.user.id : null; }
  function user() { return session ? session.user : null; }

  const ready = (window.PiPlatformReady || Promise.resolve()).then(loadSession);

  return {
    ready, canSignIn, apiBase, api, userId, user, signIn, signInDev, signOut, deleteAccount,
    onChange(fn) { listeners.add(fn); },
  };
})();

window.PiSync = (() => {
  const LOCAL_FIELDS = ['owner', 'closed', 'savedAt', 'syncedAt', 'syncError'];
  let running = null;
  let again = false;
  let timer = null;
  const status = { lastSyncAt: null, error: null, unsent: 0 };
  const listeners = new Set();

  function serverRecord(run) {
    const out = {};
    for (const [k, v] of Object.entries(run)) if (!LOCAL_FIELDS.includes(k)) out[k] = v;
    return out;
  }

  function cursorKey(uid) { return 'pi-sync-cursor:' + uid; }

  async function upload(uid) {
    const runs = await RunStore.all();
    const pending = runs.filter(r => r.owner === uid && r.closed && !r.syncedAt && !r.syncError);
    for (const r of pending) {
      try {
        await PiAccount.api('PUT', '/v1/runs/' + encodeURIComponent(r.id), JSON.stringify(serverRecord(r)));
        r.syncedAt = Date.now();
        await RunStore.put(r);
      } catch (e) {
        if (e.status === 409 || e.status === 400 || e.status === 413) {
          // The server will never take this version of the run; keep it here.
          r.syncError = e.message;
          await RunStore.put(r);
        } else if (e.status === 410) {
          // Deleted from the account on another device.
          await RunStore.delete(r.id);
        } else {
          throw e;
        }
      }
    }
  }

  async function download(uid) {
    let cursor = Number(localStorage.getItem(cursorKey(uid)) || 0);
    for (;;) {
      const { data } = await PiAccount.api('GET', `/v1/runs?after=${cursor}&limit=200`);
      for (const r of data.runs) {
        if (r.deleted) {
          const local = await RunStore.get(r.id);
          if (local && local.owner === uid) await RunStore.delete(r.id);
          continue;
        }
        const local = await RunStore.get(r.id);
        if (!local) await RunStore.put({ ...r, owner: uid, closed: true, syncedAt: Date.now() });
      }
      if (data.cursor != null) {
        cursor = data.cursor;
        localStorage.setItem(cursorKey(uid), String(cursor));
      }
      if (!data.more) break;
    }
  }

  async function countUnsent(uid) {
    const runs = await RunStore.all();
    status.unsent = runs.filter(r => r.owner === uid && r.closed && !r.syncedAt).length;
  }

  async function run() {
    const uid = PiAccount.userId();
    if (!uid || !window.RunStore) return;
    try {
      await upload(uid);
      await download(uid);
      status.lastSyncAt = Date.now();
      status.error = null;
    } catch (e) {
      status.error = e.message;
    }
    await countUnsent(uid).catch(() => {});
    listeners.forEach(fn => fn(status));
  }

  // One sync at a time; a request during a sync runs one more afterwards.
  function syncNow() {
    if (running) { again = true; return running; }
    running = run().finally(() => {
      running = null;
      if (again) { again = false; syncNow(); }
    });
    return running;
  }

  // After a run is closed, sync a moment later (several runs closed in quick
  // succession are sent together).
  function runClosed() {
    clearTimeout(timer);
    timer = setTimeout(syncNow, 2000);
  }

  PiAccount.ready.then(() => { if (PiAccount.userId()) syncNow(); });

  return { syncNow, runClosed, status, serverRecord, onChange(fn) { listeners.add(fn); } };
})();
