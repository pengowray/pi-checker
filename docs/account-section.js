// The Account section of the History page: sign in, sync status, sign out,
// and deleting the account. Shown only where signing in is possible (the
// Android app, or a dev setup; see account.js).
'use strict';

(() => {
  const section = document.getElementById('account-section');
  if (!section || !window.PiAccount || !PiAccount.canSignIn()) return;

  // The result of the last action, shown under the buttons, as {text, error}.
  // error is true for a failure ("Couldn't ..."), shown in the error colour.
  // null when there is none.
  let message = null;
  let busy = false;

  function el(tag, props = {}, ...children) {
    const e = document.createElement(tag);
    Object.assign(e, props);
    e.append(...children);
    return e;
  }

  function runCount(n) {
    return `${RunInfo.num(n)} ${n === 1 ? 'run' : 'runs'}`;
  }

  // The server's messages end with a full stop; this app's own don't.
  function sentence(text) {
    return /[.!?]$/.test(text) ? text : text + '.';
  }

  // 209715200 as "200 MB", as the server writes its limits (1 MB = 1024 KB).
  function sizeText(bytes) {
    const KB = 1024, MB = 1024 * KB;
    if (bytes >= MB && bytes % MB === 0) return `${RunInfo.num(bytes / MB)} MB`;
    if (bytes >= KB && bytes % KB === 0) return `${RunInfo.num(bytes / KB)} KB`;
    return `${RunInfo.num(bytes)} bytes`;
  }

  // The limit in a 413 that stopped the last sync's uploads ({limit, max}).
  function fullText(full) {
    if (full.limit === 'runs') {
      return full.max != null ? `its limit of ${RunInfo.num(full.max)} runs` : 'its limit on the number of runs';
    }
    return full.max != null ? `its storage limit of ${sizeText(full.max)}` : 'its storage limit';
  }

  // The sync status, as parts ({text, error}; see statusLine): the last
  // sync's error, what is not backed up and why, then the last sync's time
  // when it had no error.
  function syncParts() {
    const s = PiSync.status;
    if (!s.error && !s.lastSyncAt) return [{ text: 'Checking the server…' }];
    const parts = [];
    if (s.error) parts.push({ text: `Couldn't sync: ${sentence(s.error)}`, error: true });
    if (s.full && s.unsent) {
      parts.push({ text: `${runCount(s.unsent)} not backed up: your account has reached ${fullText(s.full)}. ` +
        `${s.unsent === 1 ? 'It stays' : 'They stay'} on this device.` });
    } else if (s.unsent) {
      parts.push({ text: `${runCount(s.unsent)} not backed up yet.` });
    } else if (!s.error && !s.refused.length) {
      parts.push({ text: 'All runs backed up.' });
    }
    if (!s.error) {
      // 6:23 AM rather than 06:23 AM; 24-hour locales keep their own form.
      const when = new Date(s.lastSyncAt);
      const today = when.toDateString() === new Date().toDateString();
      const at = new Intl.DateTimeFormat(undefined, today
        ? { hour: 'numeric', minute: '2-digit' }
        : { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }).format(when);
      parts.push({ text: `Last sync ${at}.` });
    }
    return parts;
  }

  // One paragraph of parts ({text, error}), separated by spaces. A part with
  // error set is a failure, shown in the error colour (.account-error).
  function statusLine(className, parts) {
    const p = el('p', { className });
    parts.forEach((part, i) => {
      if (i) p.append(' ');
      p.append(part.error ? el('span', { className: 'account-error', textContent: part.text }) : part.text);
    });
    return p;
  }

  // Runs the server won't take, one line per reason. The line is written
  // here for the refusals this app knows (a run over the size limit, or a
  // different version of the run already in the account); for any other,
  // the count comes first and the server's message follows as the reason.
  function refusedLine({ reason, status, limit, max, count }) {
    const one = count === 1;
    const stay = `${one ? 'It stays' : 'They stay'} on this device.`;
    if (status === 413 && limit !== 'runs' && limit !== 'bytes') {
      const what = max != null ? `the ${sizeText(max)} limit for one run` : 'the size limit for one run';
      return `${runCount(count)} can't be backed up: ${one ? 'it is' : 'each is'} larger than ${what}. ${stay}`;
    }
    if (status === 409) {
      return `${runCount(count)} can't be backed up: your account already has a different version of ${one ? 'it' : 'each'}. ${stay}`;
    }
    return `${runCount(count)} can't be backed up. Server's reason: ${sentence(reason)} ${stay}`;
  }

  function refusedLines() {
    return PiSync.status.refused.map(refusedLine);
  }

  // After a sign-in: the runs from this device that joined the account.
  function claimedText(result) {
    return result.claimed
      ? `Added ${RunInfo.num(result.claimed)} ${result.claimed === 1 ? 'run' : 'runs'} from this device to your account.`
      : '';
  }

  // Whether the Account section offers Sign in with Google Play Games: in an
  // app built with it (PiAccount.canSignInPlay). The button stays after a
  // failure, including the server's "not set up": for an account with no
  // email it is the only way back in.
  function offersPlay() {
    return PiAccount.canSignInPlay();
  }

  // After Sign out. An account with no email was made by a Play Games
  // sign-in without the player's Google account, so only Sign in with
  // Google Play Games signs in to it again; Sign in with Google finds a
  // different account (see the server's README, "Sign-in with Play Games").
  // That button is then the filled one (PiAccount.playSignInPrimary). If the
  // player shares their Google account at that sign-in, and that Google
  // account already has its own Pi Checker account, the server moves the runs
  // of the account with no email to that Pi Checker account and signs in to
  // it, so the player still sees them.
  function signedOutText(user) {
    if (user.email) {
      return offersPlay()
        ? 'Signed out. Sign in with Google to see the runs in your account.'
        : 'Signed out. Sign in again to see the runs in your account.';
    }
    if (offersPlay()) return 'Signed out. Sign in with Google Play Games to see the runs in your account.';
    return 'Signed out.';
  }

  // Whether the server answered that Play Games sign-in isn't set up there
  // (503 with code not-configured).
  function playNotSetUp(e) {
    return e.code === 'http' && e.status === 503 && !!e.body && typeof e.body === 'object' &&
      e.body.code === 'not-configured';
  }

  // Why Sign in with Google Play Games failed, after "Couldn't sign in with
  // Google Play Games: ". Written here from the error's code (the app's, or
  // api()'s in account.js), the app's detail and the server's HTTP status. The
  // app's and the server's own messages go to the console only. A 502 or
  // 503 with no JSON body is from the proxy in front of the server (Caddy),
  // not from the server itself.
  function playFailure(e) {
    console.warn(`Sign in with Google Play Games failed (${e.status || e.code || 'error'}): ${e.message}`);
    switch (e.code) {
      case 'not-configured':
        return "This version of Pi Checker isn't set up for Google Play Games.";
      // An error from Google Play services. not-signed-in is its
      // SIGN_IN_REQUIRED, which can also mean a build signed with a key that
      // isn't registered, so it gets no text of its own. detail is the name
      // the app received (a status name such as NETWORK_ERROR, or an
      // exception class); older versions of the app, and some errors, send
      // none.
      case 'not-signed-in':
      case 'failed':
        return typeof e.detail === 'string' && e.detail
          ? `Google Play services error (${e.detail}). Try again.`
          : 'Google Play services error. Try again.';
      case 'offline':
        return 'No connection to the Pi Checker server.';
      case 'timeout':
        return `The Pi Checker server didn't respond within ${PiAccount.timeoutSeconds} seconds. Try again.`;
      case 'http':
        break;
      default:
        return typeof e.code === 'string' && e.code ? `Unexpected error (${e.code}).` : 'Unexpected error.';
    }
    const json = !!e.body && typeof e.body === 'object';
    if (e.status === 401) return 'Google rejected the sign-in. Try again.';
    if (e.status === 403) return "Your Google Account email isn't verified. Verify it with Google, then try again.";
    // The server's sign-in limit (per network address). The server sends
    // Retry-After, in seconds; a 429 without it comes from elsewhere (a
    // proxy), whose wait is unknown.
    if (e.status === 429) {
      if (e.retryAfter == null) return 'Too many attempts from this network. Try again later.';
      const secs = Math.max(1, Math.ceil(e.retryAfter));
      return `Too many attempts from this network. Try again in ${secs} ${secs === 1 ? 'second' : 'seconds'}.`;
    }
    if (e.status === 502 && json) return 'The Pi Checker server got no valid reply from Google. Try again later.';
    if (playNotSetUp(e)) return "The Pi Checker server isn't set up for Google Play Games.";
    return `Pi Checker server error (HTTP ${e.status}).`;
  }

  // Runs an action of the section. fn resolves with the message to show.
  // When it fails, the message is "Couldn't <what>: " and reason(e), shown
  // as a failure; a cancelled sign-in shows none.
  async function act(what, fn, reason = e => e.message) {
    if (busy) return;
    busy = true;
    message = null;
    render();
    try {
      const text = await fn();
      message = text ? { text, error: false } : null;
    } catch (e) {
      message = e.code === 'cancelled' ? null : { text: `Couldn't ${what}: ${reason(e)}`, error: true };
    }
    busy = false;
    render();
    if (window.PiStats) PiStats.reload();
  }

  function render() {
    const user = PiAccount.user();
    const parts = [el('h2', { textContent: 'Account' })];
    if (!user) {
      // The two buttons can lead to two accounts (see signedOutText), so with
      // both, the line says to use the same one on each device.
      parts.push(el('p', {
        className: 'section-note',
        textContent: offersPlay()
          ? 'Sign in to back up your runs. To see them on another device, sign in the same way there.'
          : 'Sign in to back up your runs and see them on your other devices.',
      }));
      const row = el('div', { className: 'account-actions' });
      // The buttons keep one order: Sign in with Google, then, in an app
      // built with Play Games, Sign in with Google Play Games. Only the fill
      // (the primary action) differs between states, so a button stays where
      // it was. With both buttons, Sign in with Google Play Games is the
      // filled one, except after Sign out of an account with an email, or
      // Delete account, on this device; PiAccount.playSignInPrimary has the
      // reasons. With one button, that button is filled.
      const play = offersPlay();
      const playPrimary = play && PiAccount.playSignInPrimary();
      const google = el('button', { type: 'button', className: playPrimary ? 'btn' : 'btn primary', textContent: 'Sign in with Google', disabled: busy });
      google.addEventListener('click', () => act('sign in', async () => {
        if (PiNative.available) return claimedText(await PiAccount.signIn());
        const email = prompt('Dev sign-in: email');
        if (!email) return '';
        return claimedText(await PiAccount.signInDev(email));
      }));
      row.append(google);
      if (play) {
        const playBtn = el('button', { type: 'button', className: playPrimary ? 'btn primary' : 'btn', textContent: 'Sign in with Google Play Games', disabled: busy });
        playBtn.addEventListener('click', () => act('sign in with Google Play Games', async () => claimedText(await PiAccount.signInPlay()), playFailure));
        row.append(playBtn);
      }
      parts.push(row);
    } else {
      // A user who signed in with Google Play Games and didn't share their
      // Google account has no email.
      parts.push(user.email
        ? el('p', { className: 'account-line' }, 'Signed in as ', el('strong', { textContent: user.email }))
        : el('p', { className: 'account-line' }, 'Signed in with ', el('strong', { textContent: 'Google Play Games' })));
      parts.push(statusLine('section-note sync-status', syncParts()));
      for (const line of refusedLines()) parts.push(el('p', { className: 'section-note sync-refused', textContent: line }));
      const row = el('div', { className: 'account-actions' });
      // Sync now is off while a sync is under way, whatever started it. The
      // other actions stay on: signing out or deleting the account stops the
      // sync (see sync.js).
      const syncBtn = el('button', { type: 'button', className: 'btn', textContent: 'Sync now', disabled: busy || PiSync.status.running });
      syncBtn.addEventListener('click', () => {
        message = null;
        PiSync.syncNow();
      });
      const out = el('button', { type: 'button', className: 'link-btn', textContent: 'Sign out', disabled: busy });
      out.addEventListener('click', () => act('sign out', async () => ((await PiAccount.signOut()).deleted ? 'Account deleted.' : signedOutText(user))));
      const del = el('button', { type: 'button', className: 'link-btn danger', textContent: 'Delete account…', disabled: busy });
      del.addEventListener('click', () => {
        const which = user.email ? `account ${user.email}` : 'your Pi Checker account';
        const ok = confirm(`Delete ${which}? This deletes the account and all its runs from the server and from this device. This can't be undone.`);
        if (!ok) return;
        act('delete the account', async () => { await PiAccount.deleteAccount(); return 'Account deleted.'; });
      });
      row.append(syncBtn, out, del);
      parts.push(row);
    }
    if (message) {
      parts.push(el('p', { className: message.error ? 'account-message account-error' : 'account-message', textContent: message.text }));
    }
    section.replaceChildren(...parts);
    section.hidden = false;
  }

  PiAccount.ready.then(render);
  // An account change outside an action (the Play Games sign-in at load, or
  // a session the server ended) clears the last action's message, which was
  // about the account before. An action's own sign-in, Sign out or Delete
  // account changes the account while busy, and keeps its message.
  PiAccount.onChange(() => {
    if (!busy) message = null;
    render();
  });
  // A sync, or the next page, can finish a Delete account that got no answer.
  PiAccount.onDeleted(() => {
    if (!busy) message = { text: 'Account deleted.' };
    render();
    if (window.PiStats) PiStats.reload();
  });
  // PiSync calls this when a sync starts, when it ends, and when it has given
  // the account the runs of another account merged into it (takeMergedRuns in
  // sync.js). History reads the runs again each time (PiStats.reload does
  // nothing when neither the user nor the runs changed since the last read,
  // or since the read under way started): a sync that ended may have changed
  // the runs, and one that starts may follow a sign-in that gave this
  // device's runs to the account (finishSignIn in account.js starts the sync
  // after that). The Play Games sign-in at load has no act() to reload
  // History. PiAccount.onChange is too early for this: it comes before those
  // runs are given to the account.
  PiSync.onChange(() => {
    render();
    if (window.PiStats) PiStats.reload();
  });
})();
