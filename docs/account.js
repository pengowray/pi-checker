// The Account section of the History page: sign in, sync status, sign out,
// and deleting the account. Shown only where signing in is possible (the
// Android app, or a dev setup; see sync.js).
'use strict';

(() => {
  const section = document.getElementById('account-section');
  if (!section || !window.PiAccount || !PiAccount.canSignIn()) return;

  let message = '';   // the result of the last action, shown under the status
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

  // The sync status: what is not backed up and why, then the last sync or
  // its error.
  function syncLine() {
    const s = PiSync.status;
    if (!s.error && !s.lastSyncAt) return 'Checking the server…';
    const parts = [];
    if (s.error) parts.push(`Couldn't sync: ${sentence(s.error)}`);
    if (s.full && s.unsent) {
      parts.push(`${runCount(s.unsent)} not backed up: your account has reached ${fullText(s.full)}. ` +
        `${s.unsent === 1 ? 'It stays' : 'They stay'} on this device.`);
    } else if (s.unsent) {
      parts.push(`${runCount(s.unsent)} not backed up yet.`);
    } else if (!s.error && !s.refused.length) {
      parts.push('All runs backed up.');
    }
    if (!s.error) {
      const when = new Date(s.lastSyncAt);
      const today = when.toDateString() === new Date().toDateString();
      const at = new Intl.DateTimeFormat(undefined, today
        ? { hour: '2-digit', minute: '2-digit' }
        : { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }).format(when);
      parts.push(`Last sync ${at}.`);
    }
    return parts.join(' ');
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

  // After Sign out. An account with no email was made by a Play Games
  // sign-in without the player's Google account, so only Sign in with
  // Google Play Games signs in to it again; Sign in with Google finds a
  // different account (see the server's README, "Sign-in with Play Games").
  // That button is then the first, filled one (PiAccount.playSignInFirst).
  function signedOutText(user) {
    if (user.email) return 'Signed out. Sign in again to see the runs in your account.';
    if (PiAccount.canSignInPlay()) return 'Signed out. Sign in with Google Play Games to see the runs in your account.';
    return 'Signed out.';
  }

  // Why Sign in with Google Play Games failed, after "Couldn't sign in: ".
  // Written here from the error's code (the app's, or api()'s in sync.js)
  // and the server's HTTP status. The app's and the server's own messages
  // go to the console only. A 502 or 503 with no JSON body is from the
  // proxy in front of the server (Caddy), not from the server itself.
  function playFailure(e) {
    console.warn(`Sign in with Google Play Games failed (${e.status || e.code || 'error'}): ${e.message}`);
    switch (e.code) {
      case 'not-configured':
        return "Google Play Games sign-in isn't set up in this build of Pi Checker.";
      // Errors from Google Play services, as the app reports them.
      case 'failed':
      case 'not-signed-in':
        return 'Google Play services reported an error. Try again.';
      case 'offline':
        return 'No connection to the Pi Checker server. Check your internet connection and try again.';
      case 'timeout':
        return 'The connection to the Pi Checker server timed out. Try again.';
      case 'http':
        break;
      default:
        return 'Unexpected error. Try again.';
    }
    const json = !!e.body && typeof e.body === 'object';
    if (e.status === 401) return 'Google rejected the sign-in. Try again.';
    if (e.status === 403) return "The email address on your Google Account isn't verified. Verify it, then try again.";
    if (e.status === 502 && json) return 'The Pi Checker server got no valid reply from Google. Try again later.';
    if (e.status === 503 && json && e.body.code === 'not-configured') {
      return "Google Play Games sign-in isn't set up on the Pi Checker server.";
    }
    return `Pi Checker server error (HTTP ${e.status}). Try again later.`;
  }

  // Runs an action of the section. fn resolves with the message to show.
  // When it fails, the message is "Couldn't <what>: " and reason(e); a
  // cancelled sign-in shows none.
  async function act(what, fn, reason = e => e.message) {
    if (busy) return;
    busy = true;
    message = '';
    render();
    try {
      message = (await fn()) || '';
    } catch (e) {
      message = e.code === 'cancelled' ? '' : `Couldn't ${what}: ${reason(e)}`;
    }
    busy = false;
    render();
    if (window.PiStats) PiStats.reload();
  }

  function render() {
    const user = PiAccount.user();
    const parts = [el('h2', { textContent: 'Account' })];
    if (!user) {
      parts.push(el('p', { className: 'section-note', textContent: 'Sign in to back up your runs and see them on your other devices.' }));
      const row = el('div', { className: 'account-actions' });
      // Sign in with Google is usually the primary action: it gives the
      // same account as on the web, and so does Play Games for a player who
      // shares their Google account. The Play Games button is for a player
      // who didn't (an account with no email), and only in an app built with
      // Play Games. After such an account signs out on this device, the Play
      // Games button comes first and is the primary one, since Sign in with
      // Google would sign in to a different account.
      const playFirst = PiAccount.playSignInFirst();
      const google = el('button', { type: 'button', className: playFirst ? 'btn' : 'btn primary', textContent: 'Sign in with Google', disabled: busy });
      google.addEventListener('click', () => act('sign in', async () => {
        if (PiNative.available) return claimedText(await PiAccount.signIn());
        const email = prompt('Dev sign-in: email');
        if (!email) return '';
        return claimedText(await PiAccount.signInDev(email));
      }));
      row.append(google);
      if (PiAccount.canSignInPlay()) {
        const play = el('button', { type: 'button', className: playFirst ? 'btn primary' : 'btn', textContent: 'Sign in with Google Play Games', disabled: busy });
        play.addEventListener('click', () => act('sign in', async () => claimedText(await PiAccount.signInPlay()), playFailure));
        if (playFirst) row.prepend(play);
        else row.append(play);
      }
      parts.push(row);
    } else {
      // A user who signed in with Google Play Games and didn't share their
      // Google account has no email.
      parts.push(user.email
        ? el('p', { className: 'account-line' }, 'Signed in as ', el('strong', { textContent: user.email }))
        : el('p', { className: 'account-line' }, 'Signed in with ', el('strong', { textContent: 'Google Play Games' })));
      parts.push(el('p', { className: 'section-note sync-status', textContent: syncLine() }));
      for (const line of refusedLines()) parts.push(el('p', { className: 'section-note sync-refused', textContent: line }));
      const row = el('div', { className: 'account-actions' });
      // Sync now is off while a sync is under way, whatever started it. The
      // other actions stay on: signing out or deleting the account stops the
      // sync (see sync.js).
      const syncBtn = el('button', { type: 'button', className: 'btn', textContent: 'Sync now', disabled: busy || PiSync.status.running });
      syncBtn.addEventListener('click', () => {
        message = '';
        PiSync.syncNow();
      });
      const out = el('button', { type: 'button', className: 'link-btn', textContent: 'Sign out', disabled: busy });
      out.addEventListener('click', () => act('sign out', async () => { await PiAccount.signOut(); return signedOutText(user); }));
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
    if (message) parts.push(el('p', { className: 'account-message', textContent: message }));
    section.replaceChildren(...parts);
    section.hidden = false;
  }

  PiAccount.ready.then(render);
  // An account change outside an action (the Play Games sign-in at load, or
  // a session the server ended) clears the last action's message, which was
  // about the account before. An action's own sign-in, Sign out or Delete
  // account changes the account while busy, and keeps its message.
  PiAccount.onChange(() => {
    if (!busy) message = '';
    render();
  });
  // PiSync calls this when a sync starts and when it ends. History reads the
  // runs again on both (PiStats.reload does nothing when neither the user
  // nor the runs changed since the last read, or since the read under way
  // started): a sync that ended may have changed the runs, and one that
  // starts may follow a sign-in that gave this device's runs to the account
  // (finishSignIn in sync.js starts the sync after that). The Play Games
  // sign-in at load has no act() to reload History. PiAccount.onChange is
  // too early for this: it comes before those runs are given to the
  // account.
  PiSync.onChange(() => {
    render();
    if (window.PiStats) PiStats.reload();
  });
})();
