// Calls into the Android app, when the page runs inside it. The app adds a
// `PiApp` object to the page (androidx.webkit addWebMessageListener, allowed
// for the app's own pages only). A call is one JSON message
// {id, method, args}; the app answers {id, result} or {id, error, code}.
//
// Outside the app, PiNative.available is false and every call fails.
'use strict';

window.PiNative = (() => {
  const app = window.PiApp;
  const pending = new Map();
  let nextId = 1;

  if (app) {
    app.onmessage = (event) => {
      let msg;
      try { msg = JSON.parse(event.data); } catch (e) { return; }
      const p = pending.get(msg.id);
      if (!p) return;
      pending.delete(msg.id);
      if (msg.error) {
        const err = new Error(msg.error);
        err.code = msg.code || 'error';
        p.reject(err);
      } else {
        p.resolve(msg.result);
      }
    };
  }

  function call(method, args = {}) {
    if (!app) return Promise.reject(Object.assign(new Error('Not in the app'), { code: 'unavailable' }));
    return new Promise((resolve, reject) => {
      const id = nextId++;
      pending.set(id, { resolve, reject });
      app.postMessage(JSON.stringify({ id, method, args }));
    });
  }

  return { available: !!app, call };
})();

// The app paints the strips behind the status and navigation bars in the
// page's background colour. Each page sets data-theme on <html> before this
// file loads, and the game changes it when the player picks another theme.
// So send the theme once now, again whenever data-theme changes, and again
// when the page comes back from the back/forward cache (another page may have
// set the bars since). A failed call only leaves the bars in their old
// colours, so errors are ignored.
if (PiNative.available) {
  const root = document.documentElement;
  let sent = null;
  const sendTheme = (always) => {
    const dark = root.getAttribute('data-theme') === 'dark';
    if (!always && dark === sent) return;
    sent = dark;
    PiNative.call('theme', { dark }).catch(() => {});
  };
  sendTheme(true);
  new MutationObserver(() => sendTheme(false))
    .observe(root, { attributes: true, attributeFilter: ['data-theme'] });
  window.addEventListener('pageshow', (e) => { if (e.persisted) sendTheme(true); });
}

// The app's version and the server it sends runs to. record.js reads
// PiPlatform.client when a run starts.
window.PiPlatform = { client: null, apiBase: null };
window.PiPlatformReady = PiNative.available
  ? PiNative.call('platform').then(p => {
      Object.assign(window.PiPlatform, p);
      return window.PiPlatform;
    }).catch(() => window.PiPlatform)
  : Promise.resolve(window.PiPlatform);
