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

  function syncLine() {
    const s = PiSync.status;
    if (s.error) {
      return `${RunInfo.num(s.unsent)} ${s.unsent === 1 ? 'run' : 'runs'} not backed up yet. ${s.error}.`;
    }
    if (!s.lastSyncAt) return 'Checking the server…';
    const at = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' }).format(new Date(s.lastSyncAt));
    if (s.unsent) return `${RunInfo.num(s.unsent)} ${s.unsent === 1 ? 'run' : 'runs'} not backed up yet. Last sync ${at}.`;
    return `All runs backed up. Last sync ${at}.`;
  }

  async function act(fn) {
    if (busy) return;
    busy = true;
    message = '';
    render();
    try {
      message = (await fn()) || '';
    } catch (e) {
      message = e.code === 'cancelled' ? '' : `Couldn't do that: ${e.message}`;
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
      btn.addEventListener('click', () => act(async () => {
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
      const syncBtn = el('button', { type: 'button', className: 'btn', textContent: 'Sync now', disabled: busy });
      syncBtn.addEventListener('click', () => act(async () => { await PiSync.syncNow(); return ''; }));
      const out = el('button', { type: 'button', className: 'link-btn', textContent: 'Sign out', disabled: busy });
      out.addEventListener('click', () => act(async () => { await PiAccount.signOut(); return 'Signed out. Your runs stay on this device.'; }));
      const del = el('button', { type: 'button', className: 'link-btn danger', textContent: 'Delete account…', disabled: busy });
      del.addEventListener('click', () => {
        const ok = confirm(`Delete the account ${user.email} and every run saved to it, from the server and from this device? This can't be undone.`);
        if (!ok) return;
        act(async () => { await PiAccount.deleteAccount(); return 'Account deleted.'; });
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
  PiSync.onChange(() => { render(); if (window.PiStats) PiStats.reload(); });
})();
