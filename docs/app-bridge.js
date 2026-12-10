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

// The app's version and the server it sends runs to. record.js reads
// PiPlatform.client when a run starts.
window.PiPlatform = { client: null, apiBase: null };
window.PiPlatformReady = PiNative.available
  ? PiNative.call('platform').then(p => {
      Object.assign(window.PiPlatform, p);
      return window.PiPlatform;
    }).catch(() => window.PiPlatform)
  : Promise.resolve(window.PiPlatform);
