// Sign-in and sync with the server (pi-checker-server), for the Android app.
//
// PiAccount: who is signed in. The session (server token, expiry, user) is
//   kept by the app (PiNative session/setSession), out of the WebView's
//   storage and out of Android's backup. In an app built with Google Play
//   Games, a page opened with no one signed in signs in through Play Games
//   by itself (see signInWithPlayGames), and the Account section has a
//   Sign in with Google Play Games button (signInPlay).
// PiSync: sends this user's finished runs to the server and fetches the runs
//   made on their other devices. Runs are stored on the server once and never
//   changed there (see the server API in pi-checker-android/DESIGN.md). When
//   the server has merged another account into this user's, the runs on this
//   device that belong to the other account become this user's (see
//   takeMergedRuns).
//
// For testing in a browser against a local server started with DEV_AUTH=1:
//   localStorage.setItem('pi-dev-api', 'http://127.0.0.1:8788')
// then sign in with any email (PiAccount.signInDev). The session is kept in
// localStorage in that case.
'use strict';

window.PiAccount = (() => {
  const DEV_API_KEY = 'pi-dev-api';
  const DEV_SESSION_KEY = 'pi-dev-session';
  // Set when the user presses Sign out or deletes the account on this
  // device, so the Play Games sign-in at load doesn't sign them straight
  // back in. Removed by the next sign-in. A session the server ended (401)
  // leaves it unset. The value is 'play' after Sign out of an account with
  // no email, which only Sign in with Google Play Games reaches, and '1'
  // after any other Sign out or Delete account. The value decides which
  // sign-in button the Account section fills (see playSignInPrimary). It is
  // in localStorage, which Android's backup and device transfer copy (the
  // session is not), so a new phone can start with it set; the user then
  // presses a sign-in button once.
  const SIGNED_OUT_KEY = 'pi-signed-out';
  // A Delete account that hasn't finished: {ids, deleted, key}. ids are the
  // user ids whose runs are to be deleted from this device. deleted is true
  // once the server is known to have deleted the account; the runs are
  // deleted only then. key is different for each press of the button (see
  // api). It is stored because the server's answer can be lost, and the page
  // can be closed, before the runs are deleted (see deleteAccount).
  const DELETION_KEY = 'pi-deletion';
  // The ids of the accounts deleted in this tab since it opened, as a JSON
  // list, in sessionStorage. A page kept for Back reads it when it is shown
  // again (see resume and deletionFinished).
  const DELETED_KEY = 'pi-deleted-accounts';
  // {token, expiresAt, user: {id, email}}. expiresAt is the expiry given at
  // sign-in; the server moves it later on each use, so the session is kept
  // until the server answers 401.
  let session = null;
  const listeners = new Set();
  // A request fails when the server sends nothing for this long: no answer,
  // or no more of the answer's body. Sending a request body gets extra time,
  // at 25 KB a second (a 2 MB run gets 80 s more).
  const TIMEOUT_MS = 30000;
  const SEND_BYTES_PER_MS = 25;
  // The sign-ins the user started (a button press) that are still running,
  // as promises. The Play Games sign-in at load waits for these to end
  // before it uses its result (see signInWithPlayGames).
  const userSignIns = new Set();
  let playTried = false;   // the Play Games sign-in at load has started

  function devApi() {
    try { return localStorage.getItem(DEV_API_KEY); } catch (e) { return null; }
  }

  // The SIGNED_OUT_KEY value: 'play', '1', or null when unset.
  function signedOutValue() {
    try { return localStorage.getItem(SIGNED_OUT_KEY); } catch (e) { return null; }
  }

  function signedOutHere() {
    return signedOutValue() !== null;
  }

  // value: 'play' or '1' (see SIGNED_OUT_KEY), or null to remove it.
  function setSignedOutHere(value) {
    try {
      if (value) localStorage.setItem(SIGNED_OUT_KEY, value);
      else localStorage.removeItem(SIGNED_OUT_KEY);
    } catch (e) { /* storage unavailable: the next load may sign in again */ }
  }

  function apiBase() {
    return devApi() || (window.PiPlatform && PiPlatform.apiBase) || null;
  }

  // Whether this page can sign in at all (the app, or a dev setup).
  function canSignIn() {
    return PiNative.available || !!devApi();
  }

  // Whether this page can sign in with Google Play Games: in the app, when it
  // is built with Play Games (platform()'s `play`).
  function canSignInPlay() {
    return PiNative.available && !!window.PiPlatform && PiPlatform.play === true;
  }

  // Whether the Account section fills Sign in with Google Play Games, as its
  // primary button, instead of Sign in with Google. True on a page that can
  // sign in with Play Games, unless SIGNED_OUT_KEY is '1' (the last Sign out
  // on this device was of an account with an email, or an account was
  // deleted here).
  // Play Games signs in to both kinds of account: for a player who shares
  // their Google account, the same account as Sign in with Google, and for
  // a player who doesn't, their account with no email. Sign in with Google
  // would give that second player a separate account, with no message. An
  // account with an email always has a Google id on the server, so after its
  // Sign out, a player who presses Sign in with Google and picks the same
  // Google account is signed in to it again.
  function playSignInPrimary() {
    return canSignInPlay() && signedOutValue() !== '1';
  }

  // The session stored on this device, which every page shares, or null.
  async function storedSession() {
    try {
      if (devApi()) return JSON.parse(localStorage.getItem(DEV_SESSION_KEY) || 'null');
      if (PiNative.available) return (await PiNative.call('session')) || null;
    } catch (e) { /* can't be read: the same as signed out */ }
    return null;
  }

  // Makes s (or null) this page's session. The account of a session exists, so
  // its id leaves the list of deleted accounts: a 401 had wrongly been taken to
  // mean that the account was deleted (see sessionRefused). The sign-in after
  // that can have been in another tab.
  function useSession(s) {
    session = s;
    const ids = deletedIds();
    if (ids.includes(userId())) setDeletedIds(ids.filter(id => id !== userId()));
  }

  async function loadSession() {
    useSession(await storedSession());
    return session;
  }

  function deletion() {
    try { return JSON.parse(localStorage.getItem(DELETION_KEY) || 'null'); } catch (e) { return null; }
  }

  // value: see DELETION_KEY; null when there is none.
  function setDeletion(value) {
    try {
      if (value) localStorage.setItem(DELETION_KEY, JSON.stringify(value));
      else localStorage.removeItem(DELETION_KEY);
    } catch (e) { /* storage unavailable: an unfinished deletion isn't resumed */ }
  }

  function deletedIds() {
    try { return JSON.parse(sessionStorage.getItem(DELETED_KEY) || '[]'); } catch (e) { return []; }
  }

  function setDeletedIds(ids) {
    try { sessionStorage.setItem(DELETED_KEY, JSON.stringify(ids)); } catch (e) { /* storage unavailable */ }
  }

  // The server answered 401 to the session with this token: it has expired,
  // or was ended elsewhere. The runs stay on this device, unless the user
  // asked to delete this account and the server's answer was lost: then the
  // 401 is taken to mean that the account is deleted.
  async function sessionRefused(token) {
    // A 401 for a session that this page has since replaced changes nothing.
    if (!session || session.token !== token) return;
    const asked = deletion();
    const deleted = !!asked && asked.ids.includes(userId());
    if (deleted) setDeletion({ ...asked, deleted: true });
    await leaveSession(deleted ? '1' : null);
    // Not awaited: it waits for the sync to end, and this can be the answer
    // to that sync's own request.
    if (deleted) finishDeletion(asked.ids).catch(() => {});
  }

  // Stops using this page's session. Usually that signs the device out;
  // signedOut, when given, is then stored as the SIGNED_OUT_KEY value. But
  // when another page signed in after this one read its session (a second
  // tab, or the page after this one when Back returns here), this page
  // changes to that page's session.
  async function leaveSession(signedOut) {
    const { token } = session;
    const stored = await storedSession();
    if (!session || session.token !== token) return;
    if (stored && stored.token !== token) {
      useSession(stored);
      listeners.forEach(fn => fn(session));
      if (window.PiSync) PiSync.syncNow();
    } else {
      if (signedOut) setSignedOutHere(signedOut);
      await saveSession(null);
    }
  }

  async function saveSession(s) {
    useSession(s);
    if (devApi()) {
      if (s) localStorage.setItem(DEV_SESSION_KEY, JSON.stringify(s));
      else localStorage.removeItem(DEV_SESSION_KEY);
    } else if (PiNative.available) {
      await PiNative.call('setSession', { session: s });
    }
    listeners.forEach(fn => fn(session));
  }

  // Seconds from a Retry-After header (seconds, or an HTTP date), or null.
  function retryAfterSecs(value) {
    if (!value) return null;
    const secs = Number(value);
    if (Number.isFinite(secs)) return Math.max(0, secs);
    const at = Date.parse(value);
    return Number.isFinite(at) ? Math.max(0, (at - Date.now()) / 1000) : null;
  }

  // Reads a response body as text, calling onData each time part of it arrives.
  async function readBody(res, onData) {
    if (!res.body || !res.body.getReader) return res.text();
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let text = '';
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      onData();
      text += decoder.decode(value, { stream: true });
    }
    return text + decoder.decode();
  }

  // One request to the server. Resolves with {status, data}. Rejects with an
  // Error whose code is:
  //   'no-server', 'offline', 'timeout' (see TIMEOUT_MS),
  //   'stopped' (opts.signal was aborted), or
  //   'http', with status; body, the answer's body (parsed JSON, text, or
  //   null when empty); and limit and max (a 413's "limit" and "max") and
  //   retryAfter (seconds) when the server sent them.
  // opts.session: the session whose token is sent, by default the current one.
  //   A sync sends the session it started with, whoever signs in meanwhile.
  async function api(method, path, body, opts = {}) {
    const base = apiBase();
    if (!base) throw Object.assign(new Error('No server is set for this app'), { code: 'no-server' });
    const sent = 'session' in opts ? opts.session : session;
    // The unconfirmed Delete account that a good answer to this request
    // disproves: one stored before the request was sent. The server may have
    // answered an earlier request before it deleted the account.
    const disproves = sent && !deleting ? deletion() : null;
    const headers = {};
    if (sent) headers.Authorization = 'Bearer ' + sent.token;
    const payload = body === undefined ? undefined : (typeof body === 'string' ? body : JSON.stringify(body));
    if (payload !== undefined) headers['Content-Type'] = 'application/json';

    const ctrl = new AbortController();
    const { signal } = opts;
    const stop = () => ctrl.abort();
    if (signal) {
      if (signal.aborted) stop();
      else signal.addEventListener('abort', stop);
    }
    let timedOut = false;
    let timer = null;
    const giveUpIn = (ms) => {
      clearTimeout(timer);
      timer = setTimeout(() => { timedOut = true; ctrl.abort(); }, ms);
    };
    let res;
    let text;
    try {
      giveUpIn(TIMEOUT_MS + (payload ? payload.length / SEND_BYTES_PER_MS : 0));
      // no-store: Chromium otherwise makes a request wait, for up to 20 s, while
      // a page that was left still has the same request under way.
      res = await fetch(base.replace(/\/$/, '') + path, { method, headers, body: payload, signal: ctrl.signal, cache: 'no-store' });
      giveUpIn(TIMEOUT_MS);
      text = await readBody(res, () => giveUpIn(TIMEOUT_MS));
    } catch (e) {
      if (signal && signal.aborted) throw Object.assign(new Error('Request stopped'), { code: 'stopped' });
      if (timedOut) throw Object.assign(new Error('Connection to the server timed out'), { code: 'timeout' });
      throw Object.assign(new Error('No connection to the server'), { code: 'offline' });
    } finally {
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', stop);
    }

    let data = null;
    if (text) { try { data = JSON.parse(text); } catch (e) { data = text; } }
    if (res.status === 401 && sent) await sessionRefused(sent.token);
    // An account that answers still exists, so a 401 later on is for another
    // reason (an expired session, or a merge) and must not delete its runs.
    else if (res.ok && disproves && disproves.key === (deletion() || {}).key) dropUnconfirmedDeletion();
    if (!res.ok) {
      const msg = (data && data.error) || `${res.status} ${res.statusText}`;
      throw Object.assign(new Error(msg), {
        code: 'http',
        status: res.status,
        body: data,
        limit: (data && data.limit) || null,
        max: (data && typeof data.max === 'number') ? data.max : null,
        retryAfter: retryAfterSecs(res.headers.get('Retry-After')),
      });
    }
    return { status: res.status, data };
  }

  async function finishSignIn(data) {
    setSignedOutHere(null);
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

  // Runs fn as a sign-in started by the user (see userSignIns).
  async function userSignIn(fn) {
    const running = fn();
    userSignIns.add(running);
    try {
      return await running;
    } finally {
      userSignIns.delete(running);
    }
  }

  // Resolves once no sign-in started by the user is running, however each
  // one ended.
  async function userSignInsEnded() {
    while (userSignIns.size) await Promise.allSettled([...userSignIns]);
  }

  function signIn() {
    return userSignIn(async () => {
      const { data: nonce } = await api('POST', '/v1/auth/nonce');
      const { idToken } = await PiNative.call('signIn', { nonce: nonce.nonce });
      const { data } = await api('POST', '/v1/auth/google', { id_token: idToken });
      return finishSignIn(data);
    });
  }

  function signInDev(email) {
    return userSignIn(async () => {
      const { data } = await api('POST', '/v1/auth/dev', { email });
      return finishSignIn(data);
    });
  }

  // Sign in with Google Play Games, from the Account section's button. The
  // app may show Play Games' own screens first. This is the only way back
  // into an account that Play Games made without the player's Google
  // account (no email): Sign in with Google finds a different account.
  function signInPlay() {
    return userSignIn(async () => {
      const { code } = await PiNative.call('playSignIn', { interactive: true });
      const { data } = await api('POST', '/v1/auth/play', { code }, { session: null });
      return finishSignIn(data);
    });
  }

  // Signs in through Google Play Games when the page loads, with no button
  // to press, at most once per page load. Only in the app, when it is built
  // with Play Games (canSignInPlay), no one is signed in, the user hasn't
  // pressed Sign out on this device, and no other sign-in is running.
  // The app's playSignIn has no time limit (Play Games may show its own
  // screens first), so `ready` doesn't wait for this.
  // If the user presses a sign-in button meanwhile, this waits for that
  // sign-in to end before each step that uses its result (sending the code,
  // and keeping the session). When the page then has a session, or the user
  // has pressed Sign out since, this drops its result and ends the server
  // session it may have got. A sign-in the user cancelled, or that failed,
  // doesn't stop this one.
  // A failure only writes a line to the console; the page stays signed out.
  async function signInWithPlayGames() {
    if (playTried || !canSignInPlay()) return;
    if (session || userSignIns.size || signedOutHere()) return;
    playTried = true;
    // The reason to drop this sign-in's result, or null to go on.
    // The stored session is read too: the page may have been kept for Back
    // while the user signed in on History, and not know that session yet.
    const notUsed = async () => {
      await userSignInsEnded();
      if (session || await storedSession()) return 'another sign-in started first';
      if (signedOutHere()) return 'Sign out was pressed meanwhile';
      return null;
    };
    try {
      const { code } = await PiNative.call('playSignIn', { interactive: false });
      let why = await notUsed();
      if (why) {
        console.info('Play Games sign-in not used: ' + why);
        return;
      }
      const { data } = await api('POST', '/v1/auth/play', { code }, { session: null });
      why = await notUsed();
      if (why) {
        console.info('Play Games sign-in not used: ' + why);
        api('POST', '/v1/auth/logout', undefined, { session: { token: data.token } }).catch(() => {});
        return;
      }
      await finishSignIn(data);
    } catch (e) {
      console.warn(`Play Games sign-in failed (${e.status || e.code || 'error'}): ${e.message}`);
    }
  }

  // Resolves with {deleted}: whether the server's answer showed that the
  // account had been deleted, by an earlier Delete account that got no answer.
  // Its runs are then deleted from this device too.
  async function signOut() {
    const signedIn = user();
    setSignedOutHere(signedIn && !signedIn.email ? 'play' : '1');
    try { await api('POST', '/v1/auth/logout'); } catch (e) { /* signed out here either way */ }
    if (signedIn && await deletionFinished(signedIn.id)) return { deleted: true };
    dropUnconfirmedDeletion();
    if (PiNative.available) PiNative.call('signOut').catch(() => {});
    await saveSession(null);
    return { deleted: false };
  }

  // Deletes the account and every run saved to it, on the server and here.
  // That includes runs on this device still stored under an account that was
  // merged into this one: a run in progress, or all of them when no sync has
  // run since the merge (see takeMergedRuns in PiSync). The server forgets
  // the ids of the merged accounts when it deletes this one, so they are read
  // before that. Every request sends the same session, so the account deleted
  // is the one that was signed in when the user pressed the button.
  let deleting = false; // deleteAccount is waiting for the server
  async function deleteAccount() {
    const s = session;
    let ids;
    deleting = true;
    try {
      const { data: me } = await api('GET', '/v1/me', undefined, { session: s });
      ids = [s.user.id, ...((me && me.user && me.user.mergedFrom) || [])];
      const key = Date.now();
      setDeletion({ ids, deleted: false, key });
      await api('DELETE', '/v1/me', undefined, { session: s });
      setDeletion({ ids, deleted: true, key });
    } catch (e) {
      // The server may have deleted the account without its answer arriving,
      // now or when the user pressed the button before. A 401 shows that it
      // has (see sessionRefused). DELETE itself can get that 401, because a
      // browser may send it again on a new connection when one is lost.
      if (e.status !== 401 && deletion()) await checkDeletion(s);
      // The 401 can have been the answer to a sync's request.
      if (await deletionFinished(s.user.id)) return;
      const asked = deletion();
      if (!asked || !asked.deleted) throw e;
      ids = asked.ids;
    } finally {
      deleting = false;
    }
    await finishDeletion(ids);
  }

  // Asks the server whether an account still exists after its deletion got
  // no answer. If it does, the deletion is dropped: the user was told that
  // it failed. If the server answers 401, sessionRefused goes on with the
  // deletion. With no answer it stays, for the next sync or page load.
  async function checkDeletion(s) {
    const { key } = deletion();
    try {
      await api('GET', '/v1/me', undefined, { session: s });
      // Not one made meanwhile, by a page opened after this one was left.
      if ((deletion() || {}).key === key) dropUnconfirmedDeletion();
    } catch (e) { /* see above */ }
  }

  function dropUnconfirmedDeletion() {
    const asked = deletion();
    if (asked && !asked.deleted) setDeletion(null);
  }

  // The part of Delete account on this device, once the server has deleted
  // the account: signs out, then deletes the runs. A call while one is under
  // way gets the same promise.
  let finishing = null;
  const deletionListeners = new Set(); // called when that is done
  function finishDeletion(ids) {
    finishing = finishing || deleteHere(ids).finally(() => { finishing = null; });
    return finishing;
  }

  // Whether a page in this tab has finished deleting the account with this
  // id, once a deletion under way has ended. Not for a sync to wait for: the
  // deletion waits for the sync to end.
  async function deletionFinished(id) {
    if (finishing) await finishing;
    if (!deletedIds().includes(id)) return false;
    // Another page finished it while this one was kept for Back, and resume
    // hasn't read the stored session yet: this page signs out here, so that
    // the message about the deletion comes after the change of account, which
    // clears messages (account.js). When the stored session is a newer one for
    // the same account, leaveSession changes to it: the account exists.
    if (userId() === id) await leaveSession('1');
    return userId() !== id;
  }

  async function deleteHere(ids) {
    if (ids.includes(userId())) await leaveSession('1');
    if (!session && PiNative.available) PiNative.call('signOut').catch(() => {});
    // Signing out stops a running sync (PiSync stops when the session
    // changes). Waiting for it to end means it can't write this account's
    // runs or cursor back after they are deleted below.
    await PiSync.idle();
    if (window.PiRecorder) PiRecorder.forgetOwners(ids);
    if (window.RunStore) {
      const runs = await RunStore.summaries();
      await RunStore.deleteAll(runs.filter(r => ids.includes(r.owner)).map(r => r.id));
    }
    ids.forEach(PiSync.forget);
    setDeletion(null);
    setDeletedIds([...deletedIds(), ...ids]);
    deletionListeners.forEach(fn => fn());
  }

  // Goes on with a Delete account that an earlier page didn't finish.
  async function resumeDeletion() {
    const asked = deletion();
    if (!asked) return;
    try {
      if (asked.deleted) await finishDeletion(asked.ids);
      else if (asked.ids.includes(userId())) await checkDeletion(session);
      else setDeletion(null); // Signed out since, so the server can't be asked.
      // A 401 to checkDeletion started the deletion of the runs. A game page
      // shown again looks for its run after this (record.js).
      if (finishing) await finishing;
    } catch (e) {
      console.warn('Could not delete the runs of the deleted account:', e);
    }
  }

  // A page kept for Back (in the back/forward cache) is shown again as it
  // was. Meanwhile another page may have signed in or out, or left a Delete
  // account unfinished.
  async function resume() {
    const before = session;
    const stored = await storedSession();
    if (session !== before) return; // a sign-in or sign-out on this page
    if ((stored && stored.token) !== (session && session.token)) {
      useSession(stored);
      listeners.forEach(fn => fn(session));
    }
    if (window.PiRecorder) PiRecorder.forgetOwners(deletedIds());
    await resumeDeletion();
    if (session) PiSync.syncNow();
  }
  // Resolves when the last such return has been dealt with, or after
  // RESUME_WAIT_MS: with an unfinished Delete account, resume asks the server,
  // which can take TIMEOUT_MS, and the game writes no run while it waits.
  const RESUME_WAIT_MS = 2000;
  let resumed = Promise.resolve();
  window.addEventListener('pageshow', (ev) => {
    if (!ev.persisted || !canSignIn()) return;
    resumed = Promise.race([resume().catch(() => {}), new Promise(res => setTimeout(res, RESUME_WAIT_MS))]);
  });

  function userId() { return session && session.user ? session.user.id : null; }
  function user() { return session ? session.user : null; }

  const ready = (window.PiPlatformReady || Promise.resolve()).then(loadSession);
  ready.then(resumeDeletion).then(signInWithPlayGames);

  return {
    ready, canSignIn, canSignInPlay, playSignInPrimary, apiBase, api, userId, user,
    signIn, signInDev, signInPlay, signOut, deleteAccount,
    // How long a request waits for the server (see TIMEOUT_MS), in seconds.
    timeoutSeconds: TIMEOUT_MS / 1000,
    // The current session object; a new object for each sign-in.
    session: () => session,
    // For a page's own pageshow listener, added after this file's (see resume).
    resumed: () => resumed,
    onChange(fn) { listeners.add(fn); },
    // fn is called when an account and its runs here have been deleted.
    onDeleted(fn) { deletionListeners.add(fn); },
  };
})();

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

  PiAccount.ready.then(() => { if (PiAccount.userId()) syncNow(); });

  return { syncNow, runClosed, idle, forget, status, serverRecord, onChange(fn) { listeners.add(fn); } };
})();
