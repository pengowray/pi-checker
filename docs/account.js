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

  // The limit named in a 413 that stopped the last sync's uploads.
  const FULL = {
    runs: 'your account has reached its limit on the number of runs',
    bytes: 'your account has reached its storage limit',
  };

  function syncLine() {
    const s = PiSync.status;
    if (s.error) return `${runCount(s.unsent)} not backed up yet. ${sentence(s.error)}`;
    if (!s.lastSyncAt) return 'Checking the server…';
    const when = new Date(s.lastSyncAt);
    const today = when.toDateString() === new Date().toDateString();
    const at = new Intl.DateTimeFormat(undefined, today
      ? { hour: '2-digit', minute: '2-digit' }
      : { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }).format(when);
    if (s.full && s.unsent) return `${runCount(s.unsent)} not backed up: ${FULL[s.full]}. Last sync ${at}.`;
    if (s.unsent) return `${runCount(s.unsent)} not backed up yet. Last sync ${at}.`;
    return `All runs backed up. Last sync ${at}.`;
  }

  async function act(what, fn) {
    if (busy) return;
    busy = true;
    message = '';
    render();
    try {
      message = (await fn()) || '';
    } catch (e) {
      message = e.code === 'cancelled' ? '' : `Couldn't ${what}: ${e.message}`;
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
      const btn = el('button', { type: 'button', className: 'btn primary', textContent: 'Sign in with Google', disabled: busy });
      btn.addEventListener('click', () => act('sign in', async () => {
        let result;
        if (PiNative.available) {
          result = await PiAccount.signIn();
        } else {
          const email = prompt('Dev sign-in: email');
          if (!email) return '';
          result = await PiAccount.signInDev(email);
        }
        return result.claimed
          ? `Added ${RunInfo.num(result.claimed)} ${result.claimed === 1 ? 'run' : 'runs'} from this device to your account.`
          : '';
      }));
      parts.push(btn);
    } else {
      parts.push(el('p', { className: 'account-line' }, 'Signed in as ', el('strong', { textContent: user.email })));
      parts.push(el('p', { className: 'section-note', textContent: syncLine() }));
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
      out.addEventListener('click', () => act('sign out', async () => { await PiAccount.signOut(); return 'Signed out. Sign in again to see the runs in your account.'; }));
      const del = el('button', { type: 'button', className: 'link-btn danger', textContent: 'Delete account…', disabled: busy });
      del.addEventListener('click', () => {
        const ok = confirm(`Delete account ${user.email}? This deletes the account and all its runs from the server and from this device. This can't be undone.`);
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
  PiAccount.onChange(render);
  // PiSync calls this when a sync starts and when it ends; only an ended
  // sync can have changed the runs.
  PiSync.onChange((s) => {
    render();
    if (!s.running && window.PiStats) PiStats.reload();
  });
})();
