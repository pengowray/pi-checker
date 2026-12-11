// Run store: the runs this device has, in IndexedDB (database "pi-checker").
// Shared by the game (record.js), the History page (stats.js), the Replay
// page (replay.js) and sync (sync.js).
//
// Two object stores, both keyed by run id and always written together:
//   runs       the full records, timeline included
//   summaries  the same records without their timelines, indexed by
//              startedAt. History and sync read these, so opening History
//              does not read every run's timeline.
//
// A stored run is the record described in pi-checker-android/DESIGN.md plus
// fields only this device keeps:
//   owner     the signed-in user's id when the run was made or claimed, or
//             null. When the server merges that user into another one, sync
//             changes it to the other user's id (takeMergedRuns in sync.js).
//   closed    true once the run can no longer change (cleared, or left)
//   savedAt   wall clock ms of the last write
//   syncedAt  wall clock ms the server confirmed it, or null
//   syncError text of the last refusal from the server, or absent
//   syncRefusal {status, limit, max} of that refusal, or absent (runs
//             refused before it was kept have syncError only)
//
// Every call returns a promise that settles when its transaction does: it
// rejects when the transaction fails or is aborted, so no caller waits forever.
// While an older page in another tab blocks the upgrade to this version,
// every call rejects at once with an Error whose code is 'blocked'. When the
// request to open the database gets no answer for OPEN_WAIT_MS, every call
// rejects at once with code 'timeout' until that request settles.
'use strict';

window.RunStore = (() => {
  const DB_NAME = 'pi-checker';
  // 1: runs only. 2: adds summaries, made from the runs on upgrade.
  const VERSION = 2;
  const RUNS = 'runs';
  const SUMMARIES = 'summaries';
  // A request to open the database that has had no answer for this long (no
  // upgrade, no "blocked" event) fails. It may be waiting behind another
  // page's request that is blocked (in Chrome, a page kept for Back, in the
  // back/forward cache, keeps its request open), or the device may be slow:
  // the message names neither as the cause.
  const OPEN_WAIT_MS = 5000;
  const BLOCKED_TEXT = 'An older version of Pi Checker is open in another tab. Close that tab, then reload this page.';
  // The Android app has no tabs. app-bridge.js loads after this file, so
  // PiNative is read when the message is needed.
  function timeoutText() {
    const secs = OPEN_WAIT_MS / 1000;
    return window.PiNative && PiNative.available
      ? `The app's storage didn't respond within ${secs} seconds.`
      : `The browser's storage didn't respond within ${secs} seconds. If Pi Checker is open in another tab, close that tab, then reload this page.`;
  }
  let dbPromise = null;
  // The error of an open request that is blocked (see onblocked) or has had
  // no answer for OPEN_WAIT_MS, until that request settles. A new request
  // made meanwhile would wait behind it, with no "blocked" event of its
  // own, so calls fail with this one instead.
  let blockedError = null;

  // The run without its timeline.
  function summaryOf(run) {
    const summary = { ...run };
    delete summary.timeline;
    return summary;
  }

  function upgrade(db, t) {
    if (!db.objectStoreNames.contains(RUNS)) {
      db.createObjectStore(RUNS, { keyPath: 'id' }).createIndex('startedAt', 'startedAt');
    }
    if (!db.objectStoreNames.contains(SUMMARIES)) {
      const summaries = db.createObjectStore(SUMMARIES, { keyPath: 'id' });
      summaries.createIndex('startedAt', 'startedAt');
      // Runs stored by version 1 get their summaries here, in the upgrade's
      // own transaction, so no page ever sees a run without one.
      t.objectStore(RUNS).openCursor().onsuccess = (e) => {
        const cursor = e.target.result;
        if (!cursor) return;
        summaries.put(summaryOf(cursor.value));
        cursor.continue();
      };
    }
  }

  function open() {
    if (dbPromise) return dbPromise;
    if (blockedError) return Promise.reject(blockedError);
    const p = new Promise((resolve, reject) => {
      if (!window.indexedDB) { reject(new Error('IndexedDB is not available')); return; }
      let req;
      try {
        req = indexedDB.open(DB_NAME, VERSION);
      } catch (err) {
        reject(err);
        return;
      }
      let blocked = false;
      // Another tab has the database open with an older version of this page,
      // which doesn't close it on request (code 'blocked'), or the request
      // has had no answer for OPEN_WAIT_MS (code 'timeout').
      const block = (code, text) => {
        if (blocked) return;
        blocked = true;
        blockedError = Object.assign(new Error(text), { code });
        reject(blockedError);
      };
      const waiting = setTimeout(() => block('timeout', timeoutText()), OPEN_WAIT_MS);
      req.onupgradeneeded = () => {
        clearTimeout(waiting);
        upgrade(req.result, req.transaction);
      };
      req.onsuccess = () => {
        clearTimeout(waiting);
        const db = req.result;
        // Opened once the older page let go, after this call already failed
        // (see onblocked): not needed. The next call opens a new connection.
        if (blocked) {
          blockedError = null;
          db.close();
          return;
        }
        // A newer version of the page in another tab wants to upgrade the
        // database: close this connection so it can. The next call reopens.
        db.onversionchange = () => {
          db.close();
          if (dbPromise === p) dbPromise = null;
        };
        db.onclose = () => { if (dbPromise === p) dbPromise = null; };
        resolve(db);
      };
      req.onerror = () => {
        clearTimeout(waiting);
        if (blocked) blockedError = null;
        reject(req.error);
      };
      req.onblocked = () => {
        clearTimeout(waiting);
        // After the timeout, later calls fail with the cause known now.
        if (blocked) blockedError = Object.assign(new Error(BLOCKED_TEXT), { code: 'blocked' });
        else block('blocked', BLOCKED_TEXT);
      };
    });
    dbPromise = p;
    p.catch(() => { if (dbPromise === p) dbPromise = null; });
    return p;
  }

  // Runs fn(t, fail) in one transaction on the named stores. fn may return a
  // function that gives the result once the transaction has completed.
  // Request callbacks inside fn call fail(err) instead of throwing.
  function transact(stores, mode, fn) {
    return open().then(db => new Promise((resolve, reject) => {
      let t;
      try {
        t = db.transaction(stores, mode);
      } catch (err) {
        // The connection is closing; the next call opens a new one.
        if (err && err.name === 'InvalidStateError') dbPromise = null;
        reject(err);
        return;
      }
      let result = null;
      const fail = (err) => {
        reject(err);
        try { t.abort(); } catch (e) { /* already finished */ }
      };
      t.oncomplete = () => resolve(result ? result() : undefined);
      // A failed request: its error is on the request; t.error is set only
      // once the transaction has aborted.
      t.onerror = (e) => reject((e && e.target && e.target.error) || t.error || new Error('The storage request failed'));
      // Also covers aborts with no error event, such as running out of
      // storage space when the transaction commits.
      t.onabort = () => reject(t.error || new Error('The browser cancelled the storage request'));
      try {
        result = fn(t, fail) || null;
      } catch (err) {
        fail(err);
      }
    }));
  }

  // Completes the transaction without waiting for its requests' callbacks to
  // run, for use once no more requests will be made. Then a write started
  // while the page is being left is completed, and isn't left open in a page
  // kept for Back (in the back/forward cache), which Chromium would drop as
  // soon as the next page uses the same stores. Browsers without commit()
  // complete it after the callbacks.
  function commit(t) {
    if (t.commit) t.commit();
  }

  function read(store, request) {
    return transact([store], 'readonly', (t) => {
      const req = request(t.objectStore(store));
      return () => req.result;
    });
  }

  return {
    // Saves a run: its full record and its summary. A run passed without a
    // timeline keeps the timeline already stored for it.
    put(run) {
      run.savedAt = Date.now();
      return transact([RUNS, SUMMARIES], 'readwrite', (t) => {
        t.objectStore(SUMMARIES).put(summaryOf(run));
        const runs = t.objectStore(RUNS);
        if (run.timeline !== undefined) {
          runs.put(run);
          commit(t);
          return;
        }
        runs.get(run.id).onsuccess = (e) => {
          const old = e.target.result;
          runs.put(old && old.timeline ? { ...run, timeline: old.timeline } : run);
          commit(t);
        };
      });
    },

    // One full record, timeline included, or undefined.
    get(id) {
      return read(RUNS, s => s.get(id));
    },

    delete(id) {
      return this.deleteAll([id]);
    },

    // Deletes the runs with these ids, in one transaction.
    deleteAll(ids) {
      return transact([RUNS, SUMMARIES], 'readwrite', (t) => {
        for (const id of ids) {
          t.objectStore(RUNS).delete(id);
          t.objectStore(SUMMARIES).delete(id);
        }
        commit(t);
      });
    },

    // One run without its timeline, or undefined.
    summary(id) {
      return read(SUMMARIES, s => s.get(id));
    },

    // Every run without its timeline, oldest first.
    summaries() {
      return read(SUMMARIES, s => s.index('startedAt').getAll());
    },

    // The timelines of the given runs, in the order of ids (null for a run
    // not stored), read in one transaction.
    timelines(ids) {
      return transact([RUNS], 'readonly', (t) => {
        const runs = t.objectStore(RUNS);
        const out = ids.map(() => null);
        ids.forEach((id, i) => {
          runs.get(id).onsuccess = (e) => {
            const run = e.target.result;
            out[i] = (run && run.timeline) || null;
          };
        });
        return () => out;
      });
    },

    // Every full record, oldest first. This reads every timeline, so the
    // pages don't use it; tests do.
    all() {
      return read(RUNS, s => s.index('startedAt').getAll());
    },

    // Applies fn to each stored run in one transaction. fn gets the run
    // without its timeline and returns it, changed, to write it back, or
    // returns nothing to leave it. Resolves with the number of runs changed.
    update(fn) {
      return transact([RUNS, SUMMARIES], 'readwrite', (t, fail) => {
        const runs = t.objectStore(RUNS);
        let changed = 0;
        const req = t.objectStore(SUMMARIES).openCursor();
        req.onsuccess = () => {
          const cursor = req.result;
          if (!cursor) return;
          let next;
          try {
            next = fn(cursor.value);
          } catch (err) {
            fail(err);
            return;
          }
          if (next) {
            next.savedAt = Date.now();
            const summary = summaryOf(next);
            cursor.update(summary);
            runs.get(cursor.primaryKey).onsuccess = (e) => {
              const full = e.target.result;
              if (full) runs.put({ ...summary, timeline: full.timeline });
            };
            changed += 1;
          }
          cursor.continue();
        };
        return () => changed;
      });
    },
  };
})();
