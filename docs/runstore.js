// Run store: the runs this device has, in IndexedDB (database "pi-checker",
// store "runs", keyed by run id). Shared by the game (record.js), the history
// page (stats.js), the replay page and sync (sync.js).
//
// A stored run is the record described in pi-checker-android/DESIGN.md plus
// fields only this device keeps:
//   owner     the signed-in user's id when the run was made or claimed, or null
//   closed    true once the run can no longer change (cleared, or left)
//   savedAt   wall clock ms of the last write
//   syncedAt  wall clock ms the server confirmed it, or null
//   syncError text of the last refusal from the server, or absent
'use strict';

window.RunStore = (() => {
  const DB_NAME = 'pi-checker';
  const STORE = 'runs';
  let dbPromise = null;

  function open() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve, reject) => {
      if (!window.indexedDB) { reject(new Error('IndexedDB is not available')); return; }
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE)) {
          const s = db.createObjectStore(STORE, { keyPath: 'id' });
          s.createIndex('startedAt', 'startedAt');
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
      req.onblocked = () => reject(new Error('The run store is open in an older version of this page'));
    });
    dbPromise.catch(() => { dbPromise = null; });
    return dbPromise;
  }

  function tx(mode, fn) {
    return open().then(db => new Promise((resolve, reject) => {
      const t = db.transaction(STORE, mode);
      const store = t.objectStore(STORE);
      let result;
      const r = fn(store);
      if (r) r.onsuccess = () => { result = r.result; };
      t.oncomplete = () => resolve(result);
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error || new Error('Run store write was cancelled'));
    }));
  }

  return {
    put(run) {
      run.savedAt = Date.now();
      return tx('readwrite', s => s.put(run));
    },
    get(id) {
      return tx('readonly', s => s.get(id));
    },
    delete(id) {
      return tx('readwrite', s => s.delete(id));
    },
    // Every run, oldest first.
    all() {
      return tx('readonly', s => s.index('startedAt').getAll());
    },
    // Applies fn to each stored run in one transaction; fn returns the changed
    // run to write it back, or nothing to leave it.
    update(fn) {
      return open().then(db => new Promise((resolve, reject) => {
        const t = db.transaction(STORE, 'readwrite');
        const store = t.objectStore(STORE);
        let changed = 0;
        const req = store.openCursor();
        req.onsuccess = () => {
          const cursor = req.result;
          if (!cursor) return;
          const next = fn(cursor.value);
          if (next) { next.savedAt = Date.now(); cursor.update(next); changed += 1; }
          cursor.continue();
        };
        t.oncomplete = () => resolve(changed);
        t.onerror = () => reject(t.error);
      }));
    },
  };
})();
