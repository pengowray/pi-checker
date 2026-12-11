const { test, expect } = require('@playwright/test');
const path = require('path');

// The run store (runstore.js): the full records and their summaries kept in
// step, the upgrade from version 1, failures that reject, and how much the
// History page reads.

const SEED = path.join(__dirname, 'fixtures', 'seed-runs.js');

function shortRun(id, startedAt) {
  return {
    id, v: 1, engine: 1, client: 'test', startedAt, endedAt: startedAt + 900, tz: 0,
    seq: 'pi', seqOffset: 0, mode: 'practice', settings: {}, end: 'restart',
    summary: { typed: 3, correct: 3, wrong: 0, fixed: 0, missed: 0, skipped: 0, reached: 3, bestStreak: 3, activeMs: 900 },
    timeline: [[0, '+', '1', 'c', 0], [300, '+', '4', 'c', 1], [600, '+', '1', 'c', 2], [700, 'e', 'restart']],
    owner: null, closed: true, syncedAt: null,
  };
}

test('a version 1 database is upgraded: History lists its runs and Replay plays one', async ({ page }) => {
  // A page on the same origin that runs none of the app's scripts.
  await page.goto('/pages.css');
  const now = Date.now();
  const runs = [0, 1, 2].map(i => shortRun('v1-run-' + i, now - (3 - i) * 3600000));
  await page.evaluate(runs => new Promise((resolve, reject) => {
    const req = indexedDB.open('pi-checker', 1);
    req.onupgradeneeded = () => {
      const store = req.result.createObjectStore('runs', { keyPath: 'id' });
      store.createIndex('startedAt', 'startedAt');
      for (const r of runs) store.put(r);
    };
    req.onsuccess = () => { req.result.close(); resolve(); };
    req.onerror = () => reject(req.error);
  }), runs);

  await page.goto('/stats.html');
  await expect(page.locator('#runs-heading')).toHaveText('Runs (3)');
  await expect(page.locator('#runs-table tbody tr')).toHaveCount(3);

  const stored = await page.evaluate(async () => ({
    version: (await indexedDB.databases()).find(d => d.name === 'pi-checker').version,
    summaries: (await RunStore.summaries()).map(s => ({ id: s.id, timeline: 'timeline' in s, reached: s.summary.reached })),
    timeline: (await RunStore.get('v1-run-2')).timeline.length,
  }));
  expect(stored.version).toBe(2);
  expect(stored.summaries).toEqual(runs.map(r => ({ id: r.id, timeline: false, reached: 3 })));
  expect(stored.timeline).toBe(4);

  await page.goto('/replay.html?id=v1-run-2');
  await expect(page.locator('#run-what')).toHaveText('π (pi) · Practice');
  await page.evaluate(() => PiReplay.seek(PiReplay.total));
  await expect(page.locator('#user-digits .digit.correct')).toHaveCount(3);
});

test('put, update and delete keep both stores in step', async ({ page }) => {
  await page.goto('/stats.html');
  const got = await page.evaluate(async (run) => {
    const both = async id => ({ full: await RunStore.get(id), summary: (await RunStore.summaries()).find(s => s.id === id) });
    const out = {};
    await RunStore.put(run);
    let b = await both(run.id);
    out.afterPut = { timeline: b.full.timeline.length, summaryHasTimeline: 'timeline' in b.summary };

    // A run written back without its timeline keeps the stored timeline.
    const { timeline, ...summary } = run;
    await RunStore.put({ ...summary, syncedAt: 5 });
    b = await both(run.id);
    out.afterSummaryPut = { timeline: b.full.timeline.length, synced: [b.full.syncedAt, b.summary.syncedAt] };

    out.changed = await RunStore.update(r => { if (r.owner) return; r.owner = 'user-1'; return r; });
    b = await both(run.id);
    out.afterUpdate = { timeline: b.full.timeline.length, owner: [b.full.owner, b.summary.owner] };

    await RunStore.delete(run.id);
    b = await both(run.id);
    out.afterDelete = [b.full, b.summary];
    return out;
  }, shortRun('step-run', Date.now()));
  expect(got.afterPut).toEqual({ timeline: 4, summaryHasTimeline: false });
  expect(got.afterSummaryPut).toEqual({ timeline: 4, synced: [5, 5] });
  expect(got.changed).toBe(1);
  expect(got.afterUpdate).toEqual({ timeline: 4, owner: ['user-1', 'user-1'] });
  expect(got.afterDelete).toEqual([undefined, undefined]);
});

test('aborted and failed transactions reject, and change nothing', async ({ page }) => {
  await page.goto('/stats.html');
  const got = await page.evaluate(async (runs) => {
    await RunStore.put(runs[0]);
    const settle = p => Promise.race([
      p.then(() => 'resolved', e => 'rejected: ' + e.message),
      new Promise(r => setTimeout(() => r('still waiting after 3 s'), 3000)),
    ]);
    // The transaction aborts after its writes have succeeded, with no
    // request left to fail and no error event, as when storage runs out at
    // commit. abort() isn't allowed after commit(), so commit() does nothing
    // here.
    const { commit } = IDBTransaction.prototype;
    IDBTransaction.prototype.commit = () => {};
    const put = IDBObjectStore.prototype.put;
    const pending = new Map();
    IDBObjectStore.prototype.put = function (...args) {
      const req = put.apply(this, args);
      const t = this.transaction;
      pending.set(t, (pending.get(t) || 0) + 1);
      req.addEventListener('success', () => {
        pending.set(t, pending.get(t) - 1);
        if (!pending.get(t)) t.abort();
      });
      return req;
    };
    const aborted = {
      put: await settle(RunStore.put(runs[1])),
      update: await settle(RunStore.update(r => { r.owner = 'user-1'; return r; })),
    };
    IDBObjectStore.prototype.put = put;
    IDBTransaction.prototype.commit = commit;
    const thrown = await settle(RunStore.update(() => { throw new Error('fn failed'); }));
    const left = (await RunStore.summaries()).map(s => [s.id, s.owner]);
    return { aborted, thrown, left };
  }, [shortRun('kept', 1000), shortRun('aborted', 2000)]);
  expect(got.aborted).toEqual({
    put: 'rejected: The browser cancelled the storage request',
    update: 'rejected: The browser cancelled the storage request',
  });
  expect(got.thrown).toBe('rejected: fn failed');
  expect(got.left).toEqual([['kept', null]]);
});

test('History with 2,000 runs opens in a few seconds and reads timelines only for the positions chart', async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto('/stats.html');
  await page.addScriptTag({ path: SEED });
  expect(await page.evaluate(() => seedRuns({ count: 2000, days: 400 }))).toBe(2000);
  const counts = await page.evaluate(async () => {
    const runs = await RunStore.summaries();
    const n = {};
    for (const r of runs) n[r.mode] = (n[r.mode] || 0) + 1;
    return n;
  });

  // On the next page load, count the reads of full records (the "runs"
  // store): single gets, and whole-store reads.
  await page.addInitScript(() => {
    window.fullReads = { get: 0, all: 0 };
    const wrap = (proto, name, kind, storeOf) => {
      const orig = proto[name];
      proto[name] = function (...args) {
        if (storeOf(this).name === 'runs') window.fullReads[kind] += 1;
        return orig.apply(this, args);
      };
    };
    wrap(IDBObjectStore.prototype, 'get', 'get', s => s);
    for (const name of ['getAll', 'openCursor']) {
      wrap(IDBObjectStore.prototype, name, 'all', s => s);
      wrap(IDBIndex.prototype, name, 'all', i => i.objectStore);
    }
  });
  const start = Date.now();
  await page.reload();
  await expect(page.locator('#runs-heading')).toHaveText('Runs (2,000)');
  await expect(page.locator('#runs-table tbody tr')).toHaveCount(50);
  const elapsed = Date.now() - start;
  console.log(`History with 2,000 runs: first render after ${elapsed} ms`);
  expect(elapsed).toBeLessThan(4000);
  expect(await page.evaluate(() => window.fullReads)).toEqual({ get: 0, all: 0 });

  // Near the positions chart: the newest 300 runs' timelines, and a note.
  await page.locator('#positions-section').scrollIntoViewIfNeeded();
  await expect(page.locator('#chart-positions')).toHaveAttribute('aria-label', /digits/);
  await expect(page.locator('#positions-section .section-note')).toHaveText('Based on the newest 300 of 2,000 runs.');
  expect(await page.evaluate(() => window.fullReads)).toEqual({ get: 300, all: 0 });

  // Another mode reads that mode's runs; going back reads nothing.
  // (Clicked from script so the page doesn't scroll up to the filter.)
  const hardcore = Math.min(300, counts.hardcore);
  await page.evaluate(() => document.querySelector('#mode-filter input[value="hardcore"]').click());
  await expect(page.locator('#runs-heading')).toHaveText(`Runs (${counts.hardcore.toLocaleString('en-US')})`);
  await expect.poll(() => page.evaluate(() => window.fullReads.get)).toBe(300 + hardcore);
  await page.evaluate(() => document.querySelector('#mode-filter input[value="all"]').click());
  await expect(page.locator('#runs-heading')).toHaveText('Runs (2,000)');
  await page.waitForTimeout(300);
  expect(await page.evaluate(() => window.fullReads)).toEqual({ get: 300 + hardcore, all: 0 });
});

test('History reads its runs again only when a sync added or removed runs', async ({ page }) => {
  await page.addInitScript(() => {
    window.summaryReads = 0;
    const getAll = IDBIndex.prototype.getAll;
    IDBIndex.prototype.getAll = function (...args) {
      if (this.objectStore.name === 'summaries') window.summaryReads += 1;
      return getAll.apply(this, args);
    };
  });
  await page.goto('/stats.html');
  await expect(page.locator('#empty')).toBeVisible();
  expect(await page.evaluate(() => window.summaryReads)).toBe(1);

  // A sync that changed nothing on this device (account-section.js reloads after
  // every sync).
  await page.evaluate(() => PiStats.reload());
  expect(await page.evaluate(() => window.summaryReads)).toBe(1);

  // A sync that brought a run from another device.
  await page.evaluate(async (run) => {
    await RunStore.put(run);
    PiSync.status.changes += 1;
    await PiStats.reload();
  }, shortRun('from-another-device', Date.now()));
  expect(await page.evaluate(() => window.summaryReads)).toBe(2);
  await expect(page.locator('#runs-heading')).toHaveText('Runs (1)');
});

test('sync reads summaries, reads a full run only to send it, and counts the runs it adds', async ({ page, baseURL }) => {
  // A short window, so the positions chart (which reads timelines) stays
  // far below it.
  await page.setViewportSize({ width: 1024, height: 400 });
  await page.goto('/stats.html');
  const now = Date.now();
  await page.evaluate(async (runs) => { for (const r of runs) await RunStore.put(r); },
    [shortRun('unsent-1', now - 7200000), shortRun('unsent-2', now - 3600000)].map(r => ({ ...r, owner: 'user-1' })));

  // A dev setup (see account.js) with the server stubbed on this origin.
  const sent = [];
  await page.route('**/api/v1/**', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const json = (status, body) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (req.method() === 'PUT' && url.pathname.startsWith('/api/v1/runs/')) {
      sent.push(JSON.parse(req.postData()));
      return json(201, {});
    }
    if (req.method() === 'GET' && url.pathname === '/api/v1/runs') {
      const first = url.searchParams.get('after') === '0';
      const remote = { ...shortRun('from-another-device', now - 60000) };
      for (const k of ['owner', 'closed', 'syncedAt']) delete remote[k];
      return json(200, { runs: first ? [remote] : [], cursor: 1, more: false, epoch: 'test-epoch' });
    }
    if (req.method() === 'GET' && url.pathname === '/api/v1/me') {
      return json(200, { user: { id: 'user-1', email: 'player@example.com' }, runs: 0, epoch: 'test-epoch' });
    }
    return json(200, {});
  });
  await page.addInitScript((api) => {
    localStorage.setItem('pi-dev-api', api);
    localStorage.setItem('pi-dev-session', JSON.stringify({
      token: 'test-token', expiresAt: Date.now() + 86400000, user: { id: 'user-1', email: 'player@example.com' },
    }));
    window.fullReads = { get: 0, all: 0 };
    const wrap = (proto, name, kind, storeOf) => {
      const orig = proto[name];
      proto[name] = function (...args) {
        if (storeOf(this).name === 'runs') window.fullReads[kind] += 1;
        return orig.apply(this, args);
      };
    };
    wrap(IDBObjectStore.prototype, 'get', 'get', s => s);
    for (const name of ['getAll', 'openCursor']) {
      wrap(IDBObjectStore.prototype, name, 'all', s => s);
      wrap(IDBIndex.prototype, name, 'all', i => i.objectStore);
    }
  }, baseURL + '/api');
  await page.reload();

  await expect.poll(() => page.evaluate(() => PiSync.status.lastSyncAt)).not.toBeNull();
  expect(await page.evaluate(() => PiSync.status.error)).toBeNull();
  // The two unsent runs went with their timelines and without local fields.
  expect(sent.map(r => [r.id, r.timeline.length, 'owner' in r]).sort()).toEqual([['unsent-1', 4, false], ['unsent-2', 4, false]]);
  const after = await page.evaluate(async () => ({
    reads: { ...window.fullReads }, // before this test's own get below
    changes: PiSync.status.changes,
    unsent: PiSync.status.unsent,
    summaries: (await RunStore.summaries()).map(s => [s.id, !!s.syncedAt, s.owner]),
    timeline: (await RunStore.get('unsent-1')).timeline.length,
  }));
  // One full read per run sent.
  expect(after.reads).toEqual({ get: 2, all: 0 });
  expect(after.changes).toBe(1);
  expect(after.unsent).toBe(0);
  expect(after.summaries).toEqual([['unsent-1', true, 'user-1'], ['unsent-2', true, 'user-1'], ['from-another-device', true, 'user-1']]);
  expect(after.timeline).toBe(4);
  // The sync added a run, so History read its runs again.
  await expect(page.locator('#runs-heading')).toHaveText('Runs (3)');
});

test('the positions note is hidden when every run is counted', async ({ page }) => {
  await page.goto('/stats.html');
  await page.addScriptTag({ path: SEED });
  await page.evaluate(() => seedRuns({ count: 40 }));
  await page.reload();
  await page.locator('#positions-section').scrollIntoViewIfNeeded();
  await expect(page.locator('#chart-positions')).toHaveAttribute('aria-label', /digits/);
  await expect(page.locator('#positions-section .section-note')).toBeHidden();
});

test('while an older page blocks the upgrade, every call fails at once, Replay says why, and History still opens', async ({ page, context }) => {
  // The older page: a version 1 connection that isn't closed when a newer
  // page asks for the upgrade. (Opened from a page of this site that opens
  // no database itself.)
  const old = await context.newPage();
  await old.goto('/radix.js');
  await old.evaluate(() => new Promise((resolve, reject) => {
    const req = indexedDB.open('pi-checker', 1);
    req.onupgradeneeded = () => req.result.createObjectStore('runs', { keyPath: 'id' }).createIndex('startedAt', 'startedAt');
    req.onsuccess = () => { window.oldDb = req.result; resolve(); };
    req.onerror = () => reject(req.error);
  }));
  const blocked = 'An older version of Pi Checker is open in another tab. Close that tab, then reload this page.';
  const noAnswer = "The browser's storage didn't respond within 5 seconds. If Pi Checker is open in another tab, close that tab, then reload this page.";

  await page.goto('/replay.html?id=some-run');
  await expect(page.locator('#missing-text')).toHaveText("Can't open saved runs.");
  await expect(page.locator('#missing-detail')).toHaveText(blocked + ' Reload');
  // Later calls fail at once too, instead of waiting behind the blocked one.
  const settles = () => page.evaluate(() => Promise.race([
    RunStore.summaries().then(() => 'resolved', e => 'rejected: ' + e.message),
    new Promise(r => setTimeout(() => r('still waiting'), 1000)),
  ]));
  expect(await settles()).toBe('rejected: ' + blocked);
  expect(await settles()).toBe('rejected: ' + blocked);

  // The game's History link doesn't wait for a run that can't be saved.
  await page.goto('/');
  for (const d of '14') await page.keyboard.press(d);
  await page.locator('#history-link').click();
  await expect(page).toHaveURL(/stats\.html#pi$/, { timeout: 3000 });
  // History's own request waits behind the game page's (kept for Back), and
  // gets no "blocked" event: it is given up after 5 s, with a message that
  // doesn't claim to know why.
  await expect(page.locator('#empty')).toHaveText("Couldn't read the runs on this device: " + noAnswer + ' Reload', { timeout: 8000 });
  await expect(page.locator('#empty button')).toHaveText('Reload');
  // The filters stay hidden in the error state.
  await expect(page.locator('#filters')).toBeHidden();

  // Once the older page lets go, the database opens.
  await old.evaluate(() => window.oldDb.close());
  await expect.poll(() => page.evaluate(() => RunStore.summaries().then(() => 'opened', e => e.message))).toBe('opened');
});

test('an open request with no answer for 5 s: the message gives tab advice only outside the app', async ({ page, context }) => {
  // indexedDB.open answers nothing, as when it waits behind a blocked request
  // or the device is slow.
  const silent = () => { IDBFactory.prototype.open = function () { return {}; }; };
  await page.addInitScript(silent);
  await page.goto('/replay.html?id=some-run');
  await expect(page.locator('#missing-detail')).toHaveText(
    "The browser's storage didn't respond within 5 seconds. If Pi Checker is open in another tab, close that tab, then reload this page. Reload",
    { timeout: 8000 });
  await expect(page.locator('#missing-text')).toHaveText("Can't open saved runs.");

  // In the Android app (PiNative.available), which has no tabs.
  const app = await context.newPage();
  await app.addInitScript(silent);
  await app.addInitScript(() => { window.PiApp = { postMessage() {} }; });
  await app.goto('/replay.html?id=some-run');
  await expect(app.locator('#missing-detail')).toHaveText(
    "The app's storage didn't respond within 5 seconds. Reload", { timeout: 8000 });
  await expect(app.locator('#missing-detail button')).toHaveText('Reload');
});
