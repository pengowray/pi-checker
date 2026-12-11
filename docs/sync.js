// PiSync: sends the signed-in user's finished runs to the server
// (pi-checker-server) and fetches the runs made on their other devices. For
// the Android app. Runs are stored on the server once and never changed there
// (see the server API in pi-checker-android/DESIGN.md). When the server has
// merged another account into this user's, the runs on this device that belong
// to the other account become this user's (see takeMergedRuns).
//
// Sign-in and Delete account are in account.js, which must be loaded first.
'use strict';

window.PiSync = (() => {
  const LOCAL_FIELDS = ['owner', 'closed', 'savedAt', 'syncedAt', 'syncError', 'syncRefusal'];
  // After a 429 the sync waits for the server's Retry-After (1 to MAX_WAIT_S
  // seconds) and sends the same request again, at most MAX_RETRIES times in a
  // row. There is no limit per sync: a first sync of thousands of runs goes
  // at the server's rate, and Sign out and Delete account stop it.
  const MAX_WAIT_S = 60;
  const MAX_RETRIES = 5;
  let running = null;   // the promise of the sync under way
  let current = null;   // that sync's {uid, session, ctrl, full}
  let again = false;
  let timer = null;
  // lastSyncAt, error, unsent, refused and full describe the last sync of the
  // user signed in now, and are cleared when the user changes.
  //   unsent: finished runs not on the server yet, which a later sync sends.
  //   refused: runs the server won't take (they have syncError), as
  //     [{reason, status, limit, max, count}] (see notSent), the most common
  //     reason first. Not sent again, and not counted in unsent.
  //   full: {limit, max} when that sync stopped sending runs because the
  //     account reached the server's limit on the number of runs (limit
  //     'runs', max a count) or on stored bytes ('bytes', max in bytes; null
  //     when the server didn't say). The runs stay unsent and go in a later
  //     sync.
  //   running: a sync is under way.
  //   changes: runs that sync has added to this device, removed from it, or
  //     given to the signed-in user since the page opened. The History page
  //     reads its runs again when this grows.
  const status = { lastSyncAt: null, error: null, unsent: 0, refused: [], full: null, running: false, changes: 0 };
  let statusFor = null;   // the user id that status describes
  const listeners = new Set();

  function notify() { listeners.forEach(fn => fn(status)); }

  // The run as sent to the server. The server answers 200 to a run it has
  // only when the bytes are the same, so the fields go in a fixed order:
  // the timeline last, wherever the stored record has it (RunStore.update
  // writes it last; the recorder adds fields such as modeSummary after it).
  function serverRecord(run) {
    const out = {};
    for (const [k, v] of Object.entries(run)) {
      if (!LOCAL_FIELDS.includes(k) && k !== 'timeline') out[k] = v;
    }
    if (run.timeline !== undefined) out.timeline = run.timeline;
    return out;
  }

  function cursorKey(uid) { return 'pi-sync-cursor:' + uid; }
  function epochKey(uid) { return 'pi-sync-epoch:' + uid; }

  function stopped() {
    return Object.assign(new Error('Sync stopped: the signed-in account changed'), { code: 'stopped' });
  }

  // A sync keeps the session it started with: every request sends that
  // session's token, and the sync stops (code 'stopped', not reported) as
  // soon as another session replaces it, or the page is left. Checked before
  // each request and when its answer arrives, and again before each change to
  // what is stored.
  function goesOn(ctx) {
    const s = PiAccount.session();
    return !ctx.ctrl.signal.aborted && !!s && s.token === ctx.session.token;
  }
  function check(ctx) {
    if (!goesOn(ctx)) throw stopped();
  }

  function pause(ctx, ms) {
    return new Promise((resolve, reject) => {
      const { signal } = ctx.ctrl;
      if (signal.aborted) { reject(stopped()); return; }
      const abort = () => { clearTimeout(t); reject(stopped()); };
      const t = setTimeout(() => { signal.removeEventListener('abort', abort); resolve(); }, ms);
      signal.addEventListener('abort', abort, { once: true });
    });
  }

  // One request of a sync. After a 429 it waits and sends it again.
  async function call(ctx, method, path, body) {
    for (let retries = 0; ; retries++) {
      check(ctx);
      try {
        const res = await PiAccount.api(method, path, body, { session: ctx.session, signal: ctx.ctrl.signal });
        check(ctx);
        return res;
      } catch (e) {
        check(ctx);
        if (e.status !== 429 || retries >= MAX_RETRIES) throw e;
        const secs = Math.min(Math.max(e.retryAfter == null ? 1 : e.retryAfter, 1), MAX_WAIT_S);
        await pause(ctx, secs * 1000);
      }
    }
  }

  // The server's epoch changes when its database is restored from a backup,
  // which loses the runs it got after that backup. When the epoch differs
  // from the one stored for this user, the user's runs are marked unsent and
  // the cursor is removed, so this sync sends every run again (the server
  // answers 200 for a run it still has) and downloads from the start. Runs
  // the server refused are sent again too: a restored server may no longer
  // have the run that conflicted with one.
  // Returns true when it changed.
  async function useEpoch(ctx, epoch) {
    if (typeof epoch !== 'string' || !epoch) return false;
    const key = epochKey(ctx.uid);
    const stored = localStorage.getItem(key);
    if (stored === epoch) return false;
    if (stored !== null) {
      await RunStore.update(r => {
        if (r.owner !== ctx.uid || !(r.syncedAt || r.syncError)) return undefined;
        r.syncedAt = null;
        delete r.syncError;
        delete r.syncRefusal;
        return r;
      });
      check(ctx);
      localStorage.removeItem(cursorKey(ctx.uid));
    }
    // Stored last, so a page closed halfway through does all this again.
    localStorage.setItem(key, epoch);
    return stored !== null;
  }

  // Gives this user the finished runs on this device that have no owner, as
  // signing in does (PiAccount's claimDeviceRuns). This catches a run that
  // was under way in another tab when the user signed in: that tab's recorder
  // (record.js) doesn't know of the sign-in, so its next save writes the run
  // back with no owner. Resolves with the number of runs claimed.
  async function claimClosed(ctx, runs) {
    if (!runs.some(r => !r.owner && r.closed)) return 0;
    check(ctx);
    const claimed = await RunStore.update(r => {
      if (r.owner || !r.closed || !goesOn(ctx)) return undefined;
      r.owner = ctx.uid;
      return r;
    });
    status.changes += claimed;
    return claimed;
  }

  // Gives this user the finished runs on this device that belong to a user
  // the server has merged into this one. A player who signs in with Google
  // Play Games without sharing their Google account gets an account with no
  // email. If they share it at a later sign-in, and that Google account has
  // its own Pi Checker account, the server moves the runs of the first
  // account to the second and deletes the first.
  // mergedFrom: the deleted users' ids, from GET /v1/me. The server lists them
  // in every answer. An older server's answer has no such field.
  // The runs are marked unsent, so this sync sends each of them again. The
  // server answers 200 for a run it moved, 201 for a run this device had not
  // sent before the merge, and 410 for a run that was deleted. The cursor is
  // removed too when this device had sent any of them: if the account is at
  // its run limit, the sending stops at the first new run, and the download
  // then finds which of the others the server has (see confirmSent).
  // Every sync does this, not only the first one after the merge: the
  // recorder saves a run that was under way with the owner it read when the
  // run started (see claimClosed), so such a run can appear later.
  async function takeMergedRuns(ctx, mergedFrom) {
    if (!Array.isArray(mergedFrom) || !mergedFrom.length) return;
    const merged = new Set(mergedFrom);
    const isMerged = r => r.closed && merged.has(r.owner);
    const runs = (await RunStore.summaries()).filter(isMerged);
    if (runs.length) {
      check(ctx);
      if (runs.some(r => r.syncedAt)) localStorage.removeItem(cursorKey(ctx.uid));
      const taken = await RunStore.update(r => {
        if (!isMerged(r) || !goesOn(ctx)) return undefined;
        r.owner = ctx.uid;
        r.syncedAt = null;
        delete r.syncError;
        delete r.syncRefusal;
        return r;
      });
      if (taken) {
        status.changes += taken;
        // History shows the runs now, before this sync has sent them all.
        notify();
      }
    }
    mergedFrom.forEach(forget);
  }

  // Sends this user's unsent finished runs. Resolves with null, or with the
  // server's error that stopped the sending (a 429 after the retries, or a
  // server error); the download still runs after that.
  async function upload(ctx) {
    const { uid } = ctx;
    let runs = await RunStore.summaries();
    if (await claimClosed(ctx, runs)) runs = await RunStore.summaries();
    const pending = runs.filter(r => r.owner === uid && r.closed && !r.syncedAt && !r.syncError);
    for (const { id } of pending) {
      check(ctx);
      // The full record, timeline included, is read only to send it.
      const r = await RunStore.get(id);
      if (!r || r.owner !== uid || r.syncedAt || r.syncError) continue;
      try {
        await call(ctx, 'PUT', '/v1/runs/' + encodeURIComponent(r.id), JSON.stringify(serverRecord(r)));
        r.syncedAt = Date.now();
        await RunStore.put(r);
      } catch (e) {
        if (e.code !== 'http') throw e;
        if (e.status === 413 && (e.limit === 'runs' || e.limit === 'bytes')) {
          // The account is full. This run and the rest stay unsent and go in
          // a later sync, if the account has room by then.
          ctx.full = { limit: e.limit, max: e.max };
          return null;
        }
        if (e.status === 409 || e.status === 400 || e.status === 413) {
          // The server will never take this version of the run (a 413
          // without "runs" or "bytes" is a run over the size limit). It stays
          // here, with the server's reason, and the status, limit and max
          // the Account section writes its own line from.
          r.syncError = e.message;
          r.syncRefusal = { status: e.status, limit: e.limit, max: e.max };
          await RunStore.put(r);
        } else if (e.status === 410) {
          // Deleted from the account on another device.
          await RunStore.delete(r.id);
          status.changes += 1;
        } else {
          return e;
        }
      }
    }
    return null;
  }

  // Marks a run on this device as sent, when a download shows that the server
  // has it with the same contents. The sending does this for each run it
  // sends. This is for the runs after the one where the sending stopped: in an
  // account at its run limit, they would otherwise count as not backed up. A
  // run whose contents differ stays unsent, for the server to refuse.
  async function confirmSent(ctx, id, sent) {
    const r = await RunStore.get(id);
    if (!r || r.owner !== ctx.uid || !r.closed || r.syncedAt || r.syncError) return;
    if (JSON.stringify(serverRecord(r)) !== JSON.stringify(sent)) return;
    check(ctx);
    r.syncedAt = Date.now();
    await RunStore.put(r);
  }

  // Fetches the runs stored since this user's cursor. Resolves with true when
  // the server's epoch changed (see useEpoch), before storing anything.
  async function download(ctx) {
    const { uid } = ctx;
    let cursor = Number(localStorage.getItem(cursorKey(uid)) || 0);
    for (;;) {
      const { data } = await call(ctx, 'GET', `/v1/runs?after=${cursor}&limit=200`);
      if (await useEpoch(ctx, data.epoch)) return true;
      for (const r of data.runs) {
        const local = await RunStore.summary(r.id);
        check(ctx);
        if (r.deleted) {
          if (local && local.owner === uid) {
            await RunStore.delete(r.id);
            status.changes += 1;
          }
          continue;
        }
        if (!local) {
          await RunStore.put({ ...r, owner: uid, closed: true, syncedAt: Date.now() });
          status.changes += 1;
        } else if (local.owner === uid && local.closed && !local.syncedAt && !local.syncError) {
          await confirmSent(ctx, r.id, r);
        }
      }
      check(ctx);
      if (data.cursor != null) {
        cursor = data.cursor;
        localStorage.setItem(cursorKey(uid), String(cursor));
      }
      if (!data.more) return false;
    }
  }

  // This user's finished runs not on the server: {unsent, refused}, as in
  // status. Refused runs are counted per reason: the server's message and
  // the refusal's status, limit and max (null for runs refused before
  // syncRefusal was kept).
  async function notSent(uid) {
    const runs = await RunStore.summaries();
    let unsent = 0;
    const reasons = new Map();
    for (const r of runs) {
      if (r.owner !== uid || !r.closed || r.syncedAt) continue;
      if (!r.syncError) { unsent += 1; continue; }
      const { status = null, limit = null, max = null } = r.syncRefusal || {};
      const key = JSON.stringify([r.syncError, status, limit, max]);
      if (!reasons.has(key)) reasons.set(key, { reason: r.syncError, status, limit, max, count: 0 });
      reasons.get(key).count += 1;
    }
    const refused = [...reasons.values()].sort((a, b) => b.count - a.count);
    return { unsent, refused };
  }

  async function run() {
    const session = PiAccount.session();
    const uid = PiAccount.userId();
    if (!uid || !window.RunStore) return;
    const ctx = { uid, session, ctrl: new AbortController(), full: null };
    current = ctx;
    let error = null;
    try {
      const { data: me } = await call(ctx, 'GET', '/v1/me');
      await useEpoch(ctx, me && me.epoch);
      await takeMergedRuns(ctx, me && me.user && me.user.mergedFrom);
      for (let pass = 1; ; pass++) {
        ctx.full = null;
        error = await upload(ctx);
        // A new epoch seen during the download: send the runs again and
        // download from the start, once.
        if (!(await download(ctx)) || pass === 2) break;
      }
    } catch (e) {
      error = e;
    } finally {
      current = null;
    }
    if (error && error.code === 'stopped') return;
    let counts = null;
    try { counts = await notSent(uid); } catch (e) { /* keep the last counts */ }
    try { check(ctx); } catch (e) { return; }   // status now describes another user
    statusFor = uid;
    status.full = ctx.full;
    if (counts) Object.assign(status, counts);
    if (error) {
      status.error = error.message;
    } else {
      status.error = null;
      status.lastSyncAt = Date.now();
    }
  }

  // One sync at a time; a request during a sync runs one more afterwards.
  function syncNow() {
    if (running) { again = true; return running; }
    status.running = true;
    running = run().finally(() => {
      running = null;
      status.running = false;
      if (again) { again = false; syncNow(); } else notify();
    });
    notify();
    return running;
  }

  // Resolves once no sync is under way.
  async function idle() {
    while (running) await running.catch(() => {});
  }

  // Forgets what this device stored for syncing an account that was deleted,
  // or merged into another one.
  function forget(uid) {
    try {
      localStorage.removeItem(cursorKey(uid));
      localStorage.removeItem(epochKey(uid));
    } catch (e) { /* ignore */ }
  }

  // After a run is closed, sync a moment later (several runs closed in quick
  // succession are sent together).
  function runClosed() {
    clearTimeout(timer);
    timer = setTimeout(syncNow, 2000);
  }

  // A sign-in, sign-out or account deletion stops the sync under way (its
  // request in flight and any wait after a 429), and clears the status of
  // the previous user.
  PiAccount.onChange((s) => {
    if (current && (!s || s.token !== current.session.token)) current.ctrl.abort();
    const uid = PiAccount.userId();
    if (uid !== statusFor) {
      statusFor = uid;
      Object.assign(status, { lastSyncAt: null, error: null, unsent: 0, refused: [], full: null });
    }
  });

  // The page is being left. It may be kept for Back, and shown again after the
  // user deleted the account or signed in to another one on a newer page. So
  // the sync stops here, and none starts until PiAccount has read the stored
  // session again (see its resume), which then starts one.
  window.addEventListener('pagehide', () => {
    clearTimeout(timer);
    again = false;
    if (current) current.ctrl.abort();
  });

  return { syncNow, runClosed, idle, forget, status, serverRecord, onChange(fn) { listeners.add(fn); } };
})();

// The work of a page that has just loaded. start() comes first: it looks for an
// unfinished Delete account, and the first sync begins after that.
PiAccount.start();
PiAccount.ready.then(() => { if (PiAccount.userId()) PiSync.syncNow(); });
