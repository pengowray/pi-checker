const { test, expect } = require('@playwright/test');

// The sync client (sync.js) against a stub of the server's API, routed on
// this origin under /api and reached through the dev setup (pi-dev-api).
// Covers the session a sync keeps when the account changes, 429 with
// Retry-After, the three 413 limits, the server's epoch, requests that never
// answer, and deleting the account during a sync. tests/sync.spec.js runs
// against a real server instead.

const API = '/api';

function localRun(id, owner, extra = {}) {
  const startedAt = Date.now() - 3600000 + Number(id.replace(/\D/g, '') || 0) * 1000;
  return {
    id, v: 1, engine: 1, client: 'test', startedAt, endedAt: startedAt + 900, tz: 0,
    seq: 'pi', seqOffset: 0, mode: 'practice', settings: {}, end: 'restart',
    summary: { typed: 3, correct: 3, wrong: 0, fixed: 0, missed: 0, skipped: 0, reached: 3, bestStreak: 3, activeMs: 900 },
    timeline: [[0, '+', '1', 'c', 0], [300, '+', '4', 'c', 1], [600, '+', '1', 'c', 2], [700, 'e', 'restart']],
    owner, closed: true, syncedAt: null, ...extra,
  };
}

// A run as the server stores it, without the fields kept only on the device.
function serverRun(id) {
  const { owner, closed, syncedAt, ...rest } = localRun(id, null);
  return rest;
}

// The server's state, kept in the test, and every request the page sent.
function stubServer() {
  const s = {
    epoch: 'epoch-1',
    users: new Map(),   // user id -> {id, email, seq, runs: Map(run id -> {seq, body})}
    tokens: new Map(),  // session token -> user id
    requests: [],       // {method, path, after, token, uid, body, at, answered (status)}
    hooks: [],          // async (request) => an answer {status, body, headers} to send instead, or nothing
    issued: 0,
  };
  s.user = (email) => {
    const id = 'user-' + email.split('@')[0];
    if (!s.users.has(id)) s.users.set(id, { id, email, seq: 0, runs: new Map() });
    return s.users.get(id);
  };
  s.signIn = (email) => {
    const u = s.user(email);
    const token = `token-${u.id}-${++s.issued}`;
    s.tokens.set(token, u.id);
    return { token, expiresAt: Date.now() + 86400000, user: { id: u.id, email: u.email } };
  };
  s.store = (email, run) => {
    const u = s.user(email);
    u.seq += 1;
    u.runs.set(run.id, { seq: u.seq, body: JSON.stringify(run) });
  };
  s.storedIds = (email) => [...s.user(email).runs.keys()].sort();
  s.puts = () => s.requests.filter(r => r.method === 'PUT').map(r => r.path.replace('/v1/runs/', ''));
  return s;
}

async function routeServer(page, s) {
  await page.route(`**${API}/v1/**`, async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const path = url.pathname.slice(API.length);
    const auth = req.headers().authorization || '';
    const token = auth.startsWith('Bearer ') ? auth.slice(7) : null;
    const r = {
      method: req.method(), path, after: url.searchParams.get('after'), token,
      uid: (token && s.tokens.get(token)) || null, body: req.postData(), at: Date.now(),
    };
    s.requests.push(r);
    // The page may have stopped waiting for the answer.
    const answer = (status, body, headers = {}) => (r.answered = status, route.fulfill({
      status, headers, contentType: 'application/json', body: body === undefined ? '' : JSON.stringify(body),
    }).catch(() => {}));
    for (const hook of s.hooks) {
      const out = await hook(r);
      if (out) return answer(out.status, out.body, out.headers);
    }
    if (r.method === 'POST' && path === '/v1/auth/dev') return answer(200, s.signIn(JSON.parse(r.body).email));
    if (!r.uid) return answer(401, { error: 'Not signed in.' });
    const u = s.users.get(r.uid);
    if (r.method === 'POST' && path === '/v1/auth/logout') {
      s.tokens.delete(token);
      return answer(204);
    }
    if (r.method === 'GET' && path === '/v1/me') {
      return answer(200, { user: { id: u.id, email: u.email }, runs: u.runs.size, epoch: s.epoch });
    }
    if (r.method === 'DELETE' && path === '/v1/me') {
      s.users.delete(u.id);
      for (const [t, id] of s.tokens) if (id === u.id) s.tokens.delete(t);
      return answer(204);
    }
    const put = path.match(/^\/v1\/runs\/(.+)$/);
    if (r.method === 'PUT' && put) {
      const id = decodeURIComponent(put[1]);
      const have = u.runs.get(id);
      if (have) return have.body === r.body ? answer(200, { id }) : answer(409, { error: 'Sync conflict.' });
      u.seq += 1;
      u.runs.set(id, { seq: u.seq, body: r.body });
      return answer(201, { id });
    }
    if (r.method === 'GET' && path === '/v1/runs') {
      const after = Number(r.after || 0);
      const rows = [...u.runs.values()].filter(x => x.seq > after).sort((a, b) => a.seq - b.seq);
      const cursor = rows.length ? rows[rows.length - 1].seq : after;
      return answer(200, { runs: rows.map(x => JSON.parse(x.body)), cursor, more: false, epoch: s.epoch });
    }
    return answer(404, { error: 'Not found.' });
  });
}

// A request the stub holds until release() is called.
function gate() {
  let release;
  const opened = new Promise(r => { release = r; });
  return { opened, release, held: 0 };
}

// Opens History in the dev setup, with these runs and localStorage entries on
// the device and, if given, this session signed in. Opening the page starts a
// sync when someone is signed in.
async function open(page, baseURL, { runs = [], session = null, storage = {} } = {}) {
  await page.addInitScript(api => localStorage.setItem('pi-dev-api', api), baseURL + API);
  await page.goto('/stats.html');
  await page.evaluate(async ({ runs, session, storage }) => {
    await Promise.all(runs.map(r => RunStore.put(r)));
    for (const [k, v] of Object.entries(storage)) localStorage.setItem(k, v);
    if (session) localStorage.setItem('pi-dev-session', JSON.stringify(session));
  }, { runs, session, storage });
  await page.reload();
  await page.evaluate(() => PiAccount.ready);
}

// Waits until no sync is under way.
function settled(page) {
  return page.evaluate(async () => { await PiAccount.ready; await PiSync.idle(); });
}

function local(page, uid) {
  return page.evaluate(async (uid) => ({
    runs: (await RunStore.summaries()).map(r => ({ id: r.id, owner: r.owner, synced: !!r.syncedAt, error: r.syncError || null }))
      .sort((a, b) => a.id.localeCompare(b.id)),
    cursor: localStorage.getItem('pi-sync-cursor:' + uid),
    epoch: localStorage.getItem('pi-sync-epoch:' + uid),
    user: PiAccount.userId(),
    status: { ...PiSync.status },
  }), uid);
}

const accountLine = page => page.locator('#account-section .sync-status');

test('a sync stops when another account signs in: no request, run or cursor crosses accounts', async ({ page, baseURL }) => {
  const s = stubServer();
  s.store('b@example.com', serverRun('b-1'));
  s.store('b@example.com', serverRun('b-2'));
  const a = s.signIn('a@example.com');
  const g = gate();
  s.hooks.push(async r => { if (r.method === 'PUT' && r.uid === 'user-a' && g.held++ === 0) await g.opened; });
  await routeServer(page, s);
  await open(page, baseURL, { runs: ['a-1', 'a-2', 'a-3'].map(id => localRun(id, 'user-a')), session: a });

  // A's sync is waiting for the answer to its first PUT. A signs out, B signs
  // in (the dev sign-in asks for an email), and only then does the server answer.
  await expect.poll(() => g.held).toBe(1);
  const section = page.locator('#account-section');
  await section.locator('button', { hasText: 'Sign out' }).click();
  await expect(section.locator('.account-message')).toHaveText('Signed out. Sign in again to see the runs in your account.');
  page.once('dialog', d => d.accept('b@example.com'));
  await section.locator('button', { hasText: 'Sign in with Google' }).click();
  await expect(section.locator('.account-line')).toHaveText('Signed in as b@example.com');
  g.release();
  // B's first sync has ended (the status was cleared when B signed in).
  await expect.poll(() => page.evaluate(() => PiSync.status.lastSyncAt)).not.toBeNull();
  await settled(page);

  const logout = s.requests.findIndex(r => r.path === '/v1/auth/logout');
  expect(s.requests.slice(logout + 1).filter(r => r.token === a.token)).toEqual([]);
  expect(s.storedIds('b@example.com')).toEqual(['b-1', 'b-2']);
  const got = await local(page, 'user-b');
  expect(got.runs.map(r => [r.id, r.owner])).toEqual([
    ['a-1', 'user-a'], ['a-2', 'user-a'], ['a-3', 'user-a'], ['b-1', 'user-b'], ['b-2', 'user-b'],
  ]);
  expect(got.cursor).toBe('2');
  expect(await page.evaluate(() => localStorage.getItem('pi-sync-cursor:user-a'))).toBeNull();
  expect(got.user).toBe('user-b');
  expect(got.status.error).toBeNull();
  await expect(page.locator('#account-section .account-line')).toHaveText('Signed in as b@example.com');
  await expect(accountLine(page)).toContainText('All runs backed up.');
});

test('signing out and in again as the same user stops the old sync; the new one sends every run', async ({ page, baseURL }) => {
  const s = stubServer();
  const a = s.signIn('a@example.com');
  const g = gate();
  s.hooks.push(async r => { if (r.method === 'PUT' && g.held++ === 0) await g.opened; });
  await routeServer(page, s);
  await open(page, baseURL, { runs: ['a-1', 'a-2', 'a-3'].map(id => localRun(id, 'user-a')), session: a });

  await expect.poll(() => g.held).toBe(1);
  await page.evaluate(async () => { await PiAccount.signOut(); await PiAccount.signInDev('a@example.com'); });
  g.release();
  await settled(page);

  const logout = s.requests.findIndex(r => r.path === '/v1/auth/logout');
  expect(s.requests.slice(logout + 1).filter(r => r.token === a.token)).toEqual([]);
  expect(s.storedIds('a@example.com')).toEqual(['a-1', 'a-2', 'a-3']);
  const got = await local(page, 'user-a');
  expect(got.runs.every(r => r.synced && r.owner === 'user-a')).toBe(true);
  expect(got.status.error).toBeNull();
});

test('a 401 for a session that has been replaced leaves the new session signed in', async ({ page, baseURL }) => {
  const s = stubServer();
  await routeServer(page, s);
  await open(page, baseURL, { session: s.signIn('a@example.com') });
  await settled(page);
  const got = await page.evaluate(async () => {
    const old = PiAccount.session();
    await PiAccount.signOut();
    await PiAccount.signInDev('b@example.com');
    const status = await PiAccount.api('GET', '/v1/me', undefined, { session: old }).then(r => r.status, e => e.status);
    return { status, user: PiAccount.userId() };
  });
  expect(got).toEqual({ status: 401, user: 'user-b' });
});

test('a session past its sign-in expiry is kept until the server answers 401', async ({ page, baseURL }) => {
  const s = stubServer();
  const a = { ...s.signIn('a@example.com'), expiresAt: Date.now() - 1000 };
  await routeServer(page, s);
  await open(page, baseURL, { runs: [localRun('a-1', 'user-a')], session: a });
  await settled(page);
  let got = await local(page, 'user-a');
  expect(got.user).toBe('user-a');
  expect(got.runs).toEqual([{ id: 'a-1', owner: 'user-a', synced: true, error: null }]);

  // The server ends the session: the next request signs out on this device.
  s.tokens.clear();
  await page.evaluate(() => PiSync.syncNow());
  await settled(page);
  got = await local(page, 'user-a');
  expect(got.user).toBeNull();
  await expect(page.locator('#account-section button.primary')).toHaveText('Sign in with Google');
});

test('after a 429 the sync waits for Retry-After and sends the same run again', async ({ page, baseURL }) => {
  const s = stubServer();
  let limited = false;
  s.hooks.push(r => {
    if (r.method !== 'PUT' || limited) return undefined;
    limited = true;
    return { status: 429, body: { error: 'Too many requests. Try again in 1 second.' }, headers: { 'Retry-After': '1' } };
  });
  await routeServer(page, s);
  await open(page, baseURL, { runs: [localRun('a-1', 'user-a'), localRun('a-2', 'user-a')], session: s.signIn('a@example.com') });
  await settled(page);

  expect(s.puts()).toEqual(['a-1', 'a-1', 'a-2']);
  const puts = s.requests.filter(r => r.method === 'PUT');
  expect(puts[1].at - puts[0].at).toBeGreaterThanOrEqual(900);
  const got = await local(page, 'user-a');
  expect(got.runs.every(r => r.synced)).toBe(true);
  expect(got.status.error).toBeNull();
  await expect(accountLine(page)).toContainText('All runs backed up.');
});

test('429 waits are at most 60 s each and 5 in a row, and the download still runs', async ({ page, baseURL }) => {
  const s = stubServer();
  s.store('a@example.com', serverRun('remote-1'));
  const busy = 'Too many requests. Try again in 3600 seconds.';
  s.hooks.push(r => (r.method === 'PUT'
    ? { status: 429, body: { error: busy }, headers: { 'Retry-After': '3600' } }
    : undefined));
  await routeServer(page, s);
  await page.clock.install();
  await open(page, baseURL, { runs: [localRun('a-1', 'user-a'), localRun('a-2', 'user-a')], session: s.signIn('a@example.com') });

  const count = () => s.puts().length;
  // Moves the page's clock on by step ms at a time until the stub has had n
  // PUTs, and resolves with the ms it took. The sync sets its wait only once
  // the 429 has reached it, so the clock is moved in steps rather than once.
  async function msUntil(n, step) {
    for (let ms = step; ms <= 200000; ms += step) {
      await page.clock.fastForward(step);
      await page.waitForTimeout(30);
      if (count() >= n) return ms;
    }
    return Infinity;
  }
  await expect.poll(count).toBe(1);
  // From here the page's time moves only when the test moves it.
  await page.clock.pauseAt(await page.evaluate(() => Date.now() + 500));
  // 3600 s asked for, 60 s waited (give or take the steps).
  const first = await msUntil(2, 1000);
  expect(first).toBeGreaterThanOrEqual(59000);
  expect(first).toBeLessThanOrEqual(66000);
  for (let n = 3; n <= 6; n++) expect(await msUntil(n, 10000)).toBeLessThanOrEqual(80000);
  await settled(page);
  // The sixth 429 in a row ends the uploads.
  expect(count()).toBe(6);
  expect(s.requests.filter(r => r.path === '/v1/runs').length).toBe(1);

  const got = await local(page, 'user-a');
  expect(got.runs).toEqual([
    { id: 'a-1', owner: 'user-a', synced: false, error: null },
    { id: 'a-2', owner: 'user-a', synced: false, error: null },
    { id: 'remote-1', owner: 'user-a', synced: true, error: null },
  ]);
  expect(got.status.error).toBe(busy);
  expect(got.status.unsent).toBe(2);
  await expect(accountLine(page)).toHaveText(`Couldn't sync: ${busy} 2 runs not backed up yet.`);
});

for (const [limit, max, reason] of [
  ['runs', 20000, 'your account has reached its limit of 20,000 runs'],
  ['bytes', 200 * 1024 * 1024, 'your account has reached its storage limit of 200 MB'],
  // A server that doesn't say what the limit is.
  ['runs', undefined, 'your account has reached its limit on the number of runs'],
  ['bytes', undefined, 'your account has reached its storage limit'],
]) {
  test(`a 413 for the account's "${limit}" limit${max ? '' : ' without "max"'} stops sending, leaves the runs unsent, and says the account is full`, async ({ page, baseURL }) => {
    const s = stubServer();
    s.store('a@example.com', serverRun('remote-1'));
    let full = true;
    s.hooks.push(r => (r.method === 'PUT' && full
      ? { status: 413, body: { error: 'Run not saved: your account has reached a limit. Delete some runs on the history page.', limit, max } }
      : undefined));
    await routeServer(page, s);
    await open(page, baseURL, { runs: ['a-1', 'a-2', 'a-3'].map(id => localRun(id, 'user-a')), session: s.signIn('a@example.com') });
    await settled(page);

    expect(s.puts()).toEqual(['a-1']);
    let got = await local(page, 'user-a');
    expect(got.runs.filter(r => r.id.startsWith('a-'))).toEqual(['a-1', 'a-2', 'a-3'].map(id => ({ id, owner: 'user-a', synced: false, error: null })));
    expect(got.runs.find(r => r.id === 'remote-1').synced).toBe(true);
    expect(got.status).toMatchObject({ full: { limit, max: max ?? null }, error: null, unsent: 3 });
    await expect(accountLine(page)).toHaveText(new RegExp(`^3 runs not backed up: ${reason}\\. They stay on this device\\. Last sync .+\\.$`));

    // Once the account has room, the next sync sends them.
    full = false;
    await page.locator('#account-section button', { hasText: 'Sync now' }).click();
    await settled(page);
    got = await local(page, 'user-a');
    expect(got.runs.every(r => r.synced)).toBe(true);
    expect(got.status.full).toBeNull();
    await expect(accountLine(page)).toContainText('All runs backed up.');
  });
}

test('a 413 for one run\'s size marks that run and sends the others', async ({ page, baseURL }) => {
  const s = stubServer();
  const tooLarge = 'Run not saved to your account: it is larger than the 2 MB limit.';
  s.hooks.push(r => (r.method === 'PUT' && r.path === '/v1/runs/a-2'
    ? { status: 413, body: { error: tooLarge, limit: 'size', max: 2 * 1024 * 1024 } }
    : undefined));
  await routeServer(page, s);
  await open(page, baseURL, { runs: ['a-1', 'a-2', 'a-3'].map(id => localRun(id, 'user-a')), session: s.signIn('a@example.com') });
  await settled(page);

  expect(s.puts()).toEqual(['a-1', 'a-2', 'a-3']);
  const got = await local(page, 'user-a');
  expect(got.runs).toEqual([
    { id: 'a-1', owner: 'user-a', synced: true, error: null },
    { id: 'a-2', owner: 'user-a', synced: false, error: tooLarge },
    { id: 'a-3', owner: 'user-a', synced: true, error: null },
  ]);
  // Refused for good: not counted as waiting to be sent, and said apart.
  expect(got.status).toMatchObject({ full: null, error: null, unsent: 0, refused: [{ reason: tooLarge, count: 1 }] });
  await expect(accountLine(page)).toHaveText(/^Last sync .+\.$/);
  await expect(page.locator('#account-section .sync-refused')).toHaveText(
    "1 run can't be backed up: it is larger than the 2 MB limit for one run. It stays on this device.");

  // The next sync doesn't send it again; a new epoch (a restored server) does.
  await page.locator('#account-section button', { hasText: 'Sync now' }).click();
  await settled(page);
  expect(s.puts()).toEqual(['a-1', 'a-2', 'a-3']);
  s.hooks.length = 0;
  s.epoch = 'epoch-2';
  await page.locator('#account-section button', { hasText: 'Sync now' }).click();
  await settled(page);
  expect(s.puts().filter(id => id === 'a-2').length).toBe(2);
  expect((await local(page, 'user-a')).status).toMatchObject({ unsent: 0, refused: [] });
  await expect(accountLine(page)).toContainText('All runs backed up.');
});

test('runs the server refused: one line per reason, written from the refusal, with the count', async ({ page, baseURL }) => {
  const s = stubServer();
  const tooLarge = 'Run not saved to your account: it is larger than the 2 MB limit.';
  const conflict = 'Sync conflict: your account already has a run with the same ID but different content.';
  const badVersion = '"v" is missing or is not 1. This server stores runs in format 1 only.';
  const answers = {
    'a-1': { status: 413, body: { error: tooLarge, limit: 'size', max: 2 * 1024 * 1024 } },
    'a-2': { status: 413, body: { error: tooLarge, limit: 'size', max: 2 * 1024 * 1024 } },
    'a-3': { status: 409, body: { error: conflict } },
    'a-4': { status: 400, body: { error: badVersion } },
    'a-5': { status: 413, body: { error: tooLarge, limit: 'size' } },
  };
  s.hooks.push(r => (r.method === 'PUT' ? answers[r.path.replace('/v1/runs/', '')] : undefined));
  await routeServer(page, s);
  // a-6 was refused by an earlier version of this app, which kept only the
  // server's message.
  const runs = ['a-1', 'a-2', 'a-3', 'a-4', 'a-5'].map(id => localRun(id, 'user-a'));
  runs.push(localRun('a-6', 'user-a', { syncError: conflict }));
  await open(page, baseURL, { runs, session: s.signIn('a@example.com') });
  await settled(page);

  expect(s.puts()).toEqual(['a-1', 'a-2', 'a-3', 'a-4', 'a-5']);
  await expect(page.locator('#account-section .sync-refused')).toHaveText([
    "2 runs can't be backed up: each is larger than the 2 MB limit for one run. They stay on this device.",
    "1 run can't be backed up: your account already has a different version of it. It stays on this device.",
    `1 run can't be backed up. Server's reason: ${badVersion} It stays on this device.`,
    "1 run can't be backed up: it is larger than the size limit for one run. It stays on this device.",
    `1 run can't be backed up. Server's reason: ${conflict} It stays on this device.`,
  ]);
  // What the device keeps is not sent with the run.
  const kept = await page.evaluate(() => RunStore.get('a-1'));
  expect(kept.syncRefusal).toEqual({ status: 413, limit: 'size', max: 2 * 1024 * 1024 });
  expect(Object.keys(await page.evaluate(r => PiSync.serverRecord(r), kept))).not.toContain('syncRefusal');
});

test('a failed sync with every run sent says only that it failed, and why', async ({ page, baseURL }) => {
  const s = stubServer();
  s.hooks.push(r => (r.path === '/v1/me' ? { status: 503, body: { error: 'Server is down for maintenance.' } } : undefined));
  await routeServer(page, s);
  await open(page, baseURL, { runs: [localRun('a-1', 'user-a', { syncedAt: Date.now() })], session: s.signIn('a@example.com') });
  await settled(page);
  await expect(accountLine(page)).toHaveText("Couldn't sync: Server is down for maintenance.");
});

test('a new epoch from GET /v1/me marks this user\'s runs unsent and downloads from the start', async ({ page, baseURL }) => {
  const s = stubServer();
  // The server was restored from a backup that has one run from another
  // device and neither of the runs this device sent later.
  s.epoch = 'epoch-2';
  s.store('a@example.com', serverRun('remote-1'));
  await routeServer(page, s);
  await open(page, baseURL, {
    runs: [localRun('a-1', 'user-a', { syncedAt: 1000 }), localRun('a-2', 'user-a', { syncedAt: 1000 }), localRun('c-1', 'user-c', { syncedAt: 1000 })],
    storage: { 'pi-sync-epoch:user-a': 'epoch-1', 'pi-sync-cursor:user-a': '7' },
    session: s.signIn('a@example.com'),
  });
  await settled(page);

  expect(s.requests.map(r => r.method + ' ' + r.path + (r.after ? '?after=' + r.after : ''))).toEqual([
    'GET /v1/me', 'PUT /v1/runs/a-1', 'PUT /v1/runs/a-2', 'GET /v1/runs?after=0',
  ]);
  expect(s.storedIds('a@example.com')).toEqual(['a-1', 'a-2', 'remote-1']);
  const got = await local(page, 'user-a');
  // Another account's run on this device is left as it was.
  expect(got.runs.map(r => [r.id, r.synced])).toEqual([['a-1', true], ['a-2', true], ['c-1', true], ['remote-1', true]]);
  expect(got.epoch).toBe('epoch-2');
  expect(got.cursor).toBe('3');
  expect(got.status.error).toBeNull();
});

test('after a new epoch, runs the server still has are sent with the same bytes and answered 200', async ({ page, baseURL }) => {
  const s = stubServer();
  await routeServer(page, s);
  // The recorder adds modeSummary after the timeline.
  await open(page, baseURL, {
    runs: [localRun('a-1', 'user-a', { modeSummary: { practice: { typed: 3 } } }), localRun('a-2', 'user-a')],
    session: s.signIn('a@example.com'),
  });
  await settled(page);
  expect(s.storedIds('a@example.com')).toEqual(['a-1', 'a-2']);

  // The server is restored from a backup made after both runs were sent.
  s.epoch = 'epoch-2';
  const before = s.requests.length;
  await page.evaluate(() => PiSync.syncNow());
  await settled(page);
  const puts = s.requests.slice(before).filter(r => r.method === 'PUT');
  expect(puts.map(r => [r.path, r.answered])).toEqual([['/v1/runs/a-1', 200], ['/v1/runs/a-2', 200]]);
  const got = await local(page, 'user-a');
  expect(got.runs).toEqual([
    { id: 'a-1', owner: 'user-a', synced: true, error: null },
    { id: 'a-2', owner: 'user-a', synced: true, error: null },
  ]);
  expect(got.epoch).toBe('epoch-2');
});

test('a first sync stores the epoch and resends nothing', async ({ page, baseURL }) => {
  const s = stubServer();
  s.store('a@example.com', serverRun('a-1'));
  await routeServer(page, s);
  await open(page, baseURL, {
    runs: [localRun('a-1', 'user-a', { syncedAt: 1000 })],
    storage: { 'pi-sync-cursor:user-a': '1' },
    session: s.signIn('a@example.com'),
  });
  await settled(page);
  expect(s.puts()).toEqual([]);
  const got = await local(page, 'user-a');
  expect(got.epoch).toBe('epoch-1');
  expect(got.cursor).toBe('1');
});

test('a new epoch first seen in GET /v1/runs sends the runs again and downloads from the start, once', async ({ page, baseURL }) => {
  const s = stubServer();
  s.store('a@example.com', serverRun('a-1'));
  // The server is restored between this sync's GET /v1/me and its download.
  let restored = false;
  s.hooks.push(r => {
    if (r.path !== '/v1/runs' || restored) return undefined;
    restored = true;
    s.epoch = 'epoch-2';
    const u = s.user('a@example.com');
    u.runs.clear();
    u.seq = 0;
    return undefined;
  });
  await routeServer(page, s);
  await open(page, baseURL, {
    runs: [localRun('a-1', 'user-a', { syncedAt: 1000 }), localRun('a-2', 'user-a')],
    storage: { 'pi-sync-epoch:user-a': 'epoch-1', 'pi-sync-cursor:user-a': '1' },
    session: s.signIn('a@example.com'),
  });
  await settled(page);

  expect(s.puts()).toEqual(['a-2', 'a-1', 'a-2']);
  expect(s.requests.filter(r => r.path === '/v1/runs').map(r => r.after)).toEqual(['1', '0']);
  expect(s.storedIds('a@example.com')).toEqual(['a-1', 'a-2']);
  const got = await local(page, 'user-a');
  expect(got.runs.every(r => r.synced)).toBe(true);
  expect(got.epoch).toBe('epoch-2');
  expect(got.cursor).toBe('2');
});

test('a request with no answer for 30 s ends the sync with an error and turns Sync now back on', async ({ page, baseURL }) => {
  const s = stubServer();
  s.hooks.push(r => (r.method === 'PUT' ? new Promise(() => {}) : undefined));
  await routeServer(page, s);
  await page.clock.install();
  await open(page, baseURL, { runs: [localRun('a-1', 'user-a')], session: s.signIn('a@example.com') });

  const syncButton = page.locator('#account-section button', { hasText: 'Sync now' });
  await expect.poll(() => s.puts().length).toBe(1);
  // During a sync, Sync now is off and Sign out stays on.
  await expect(syncButton).toBeDisabled();
  await expect(page.locator('#account-section button', { hasText: 'Sign out' })).toBeEnabled();

  await page.clock.fastForward(29000);
  await page.waitForTimeout(300);
  expect(await page.evaluate(() => PiSync.status.running)).toBe(true);
  await page.clock.fastForward(2000);
  await settled(page);
  const got = await local(page, 'user-a');
  expect(got.status).toMatchObject({ running: false, error: 'Connection to the server timed out', unsent: 1 });
  await expect(syncButton).toBeEnabled();
  await expect(accountLine(page)).toHaveText("Couldn't sync: Connection to the server timed out. 1 run not backed up yet.");
});

test('deleting the account during a sync leaves none of its runs or sync data on the device', async ({ page, baseURL }) => {
  const s = stubServer();
  s.store('a@example.com', serverRun('remote-1'));
  const g = gate();
  s.hooks.push(async r => {
    if (r.path !== '/v1/runs' || g.held++ > 0) return undefined;
    // The server made this page before the account was deleted; it arrives after.
    const answer = { status: 200, body: { runs: [serverRun('remote-1')], cursor: 1, more: false, epoch: s.epoch } };
    await g.opened;
    return answer;
  });
  await routeServer(page, s);
  await open(page, baseURL, { runs: [localRun('a-1', 'user-a'), localRun('c-1', 'user-c')], session: s.signIn('a@example.com') });

  // The download's first page is on its way when the account is deleted.
  await expect.poll(() => g.held).toBe(1);
  page.once('dialog', d => d.accept());
  await page.locator('#account-section button', { hasText: 'Delete account' }).click();
  await expect(page.locator('#account-section .account-message')).toHaveText('Account deleted.');
  g.release();
  await page.waitForTimeout(300);
  await settled(page);

  expect(s.users.has('user-a')).toBe(false);
  const got = await local(page, 'user-a');
  expect(got.runs.map(r => r.id)).toEqual(['c-1']);
  expect(got.cursor).toBeNull();
  expect(got.epoch).toBeNull();
  expect(got.user).toBeNull();
});

test('the sync status is cleared when the account changes, and a server message keeps one full stop', async ({ page, baseURL }) => {
  const s = stubServer();
  s.hooks.push(r => (r.method === 'PUT' && r.uid === 'user-a' ? { status: 500, body: { error: 'Internal error.' } } : undefined));
  const g = gate();
  s.hooks.push(async r => { if (r.path === '/v1/me' && r.uid === 'user-b' && g.held++ === 0) await g.opened; });
  await routeServer(page, s);
  await open(page, baseURL, { runs: [localRun('a-1', 'user-a')], session: s.signIn('a@example.com') });
  await settled(page);
  await expect(accountLine(page)).toHaveText("Couldn't sync: Internal error. 1 run not backed up yet.");

  // B's first sync is under way: A's error and count are gone.
  await page.evaluate(async () => { await PiAccount.signOut(); await PiAccount.signInDev('b@example.com'); });
  await expect.poll(() => g.held).toBe(1);
  await expect(accountLine(page)).toHaveText('Checking the server…');
  expect(await page.evaluate(() => ({ ...PiSync.status }))).toMatchObject({ error: null, unsent: 0, refused: [], lastSyncAt: null, running: true });

  g.release();
  await settled(page);
  await expect(accountLine(page)).toContainText('All runs backed up.');
});
