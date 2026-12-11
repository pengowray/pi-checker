const { test, expect } = require('@playwright/test');

// The sync client (sync.js) against a stub of the server's API, routed on
// this origin under /api and reached through the dev setup (pi-dev-api).
// Covers the session a sync keeps when the account changes, 429 with
// Retry-After, the three 413 limits, the server's epoch, requests that never
// answer, deleting the account during a sync, and the runs of an account the
// server has merged into another one. tests/sync.spec.js runs against a real
// server instead.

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

// This run as the server stores it, without the fields kept only on the device.
function asSent(run) {
  const { owner, closed, syncedAt, syncError, syncRefusal, ...rest } = run;
  return rest;
}

// A run the server has and this device doesn't.
function serverRun(id) {
  return asSent(localRun(id, null));
}

// The server's state, kept in the test, and every request the page sent.
function stubServer() {
  const s = {
    epoch: 'epoch-1',
    // user id -> {id, email, seq, runs: Map(run id -> {seq, body}, or {seq,
    // deleted: true} for a deleted run), mergedFrom (unset: the answer to GET
    // /v1/me has no such field, as from an older server)}
    users: new Map(),
    tokens: new Map(),  // session token -> user id
    requests: [],       // {method, path, after, token, uid, body, at, answered (status)}
    hooks: [],          // async (request) => an answer {status, body, headers} to send instead,
                        // {drop: true} to send none and drop the connection, or nothing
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
  s.remove = (email, id) => {
    const u = s.user(email);
    u.seq += 1;
    u.runs.set(id, { seq: u.seq, deleted: true });
  };
  // Merges one user into another, as the server does: moves their runs, and
  // deletes them and their sessions.
  s.merge = (from, into) => {
    const a = s.user(from);
    const b = s.user(into);
    for (const [id, r] of a.runs) if (!b.runs.has(id)) b.runs.set(id, { ...r, seq: b.seq + r.seq });
    b.seq += a.seq;
    b.mergedFrom = [...(b.mergedFrom || []), a.id];
    s.users.delete(a.id);
    for (const [t, id] of s.tokens) if (id === a.id) s.tokens.delete(t);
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
      if (out && out.drop) return route.abort('connectionreset').catch(() => {});
      if (out) return answer(out.status, out.body, out.headers);
    }
    if (r.method === 'POST' && path === '/v1/auth/dev') return answer(200, s.signIn(JSON.parse(r.body).email));
    // The user can be gone since the request arrived, when a hook held it.
    const u = s.users.get(r.uid);
    if (!u) return answer(401, { error: 'Not signed in.' });
    if (r.method === 'POST' && path === '/v1/auth/logout') {
      s.tokens.delete(token);
      return answer(204);
    }
    if (r.method === 'GET' && path === '/v1/me') {
      return answer(200, { user: { id: u.id, email: u.email, mergedFrom: u.mergedFrom }, runs: u.runs.size, epoch: s.epoch });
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
      if (have && have.deleted) return answer(410, { error: 'Run was deleted from your account.' });
      if (have) return have.body === r.body ? answer(200, { id }) : answer(409, { error: 'Sync conflict.' });
      u.seq += 1;
      u.runs.set(id, { seq: u.seq, body: r.body });
      return answer(201, { id });
    }
    if (r.method === 'GET' && path === '/v1/runs') {
      const after = Number(r.after || 0);
      const rows = [...u.runs].filter(([, x]) => x.seq > after).sort(([, a], [, b]) => a.seq - b.seq);
      const cursor = rows.length ? rows[rows.length - 1][1].seq : after;
      const runs = rows.map(([id, x]) => (x.deleted ? { id, deleted: true } : JSON.parse(x.body)));
      return answer(200, { runs, cursor, more: false, epoch: s.epoch });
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

// ---- An account merged into another one ----

// The answers to the PUTs the page sent, as [run id, status], in order.
const putAnswers = s => s.requests.filter(r => r.method === 'PUT').map(r => [r.path.replace('/v1/runs/', ''), r.answered]);

test('runs of an account merged into this one become this account\'s and are sent again', async ({ page, baseURL }) => {
  const s = stubServer();
  const conflict = { syncError: 'Sync conflict.', syncRefusal: { status: 409, limit: null, max: null } };
  const synced = localRun('h-1', 'user-h', { syncedAt: 1000 });
  const unsent = localRun('h-2', 'user-h');
  const refused = localRun('h-3', 'user-h', conflict);
  const deleted = localRun('h-4', 'user-h', { syncedAt: 1000 });
  const open_ = localRun('h-5', 'user-h', { closed: false, end: null });
  const own = localRun('a-1', 'user-a', { syncedAt: 1000 });
  s.store('a@example.com', asSent(own));
  s.store('h@example.com', asSent(synced));
  s.store('h@example.com', asSent(deleted));
  s.remove('h@example.com', 'h-4');
  s.merge('h@example.com', 'a@example.com');
  await routeServer(page, s);
  // This device was signed in to the other account before the merge. c-1 and
  // c-2 belong to an account the server has not merged into this one.
  await open(page, baseURL, {
    runs: [synced, unsent, refused, deleted, open_, own,
      localRun('c-1', 'user-c', conflict), localRun('c-2', 'user-c')],
    storage: {
      'pi-sync-cursor:user-h': '3', 'pi-sync-epoch:user-h': 'epoch-1',
      'pi-sync-cursor:user-c': '4', 'pi-sync-epoch:user-c': 'epoch-1',
      'pi-sync-cursor:user-a': '1', 'pi-sync-epoch:user-a': 'epoch-1',
    },
    session: s.signIn('a@example.com'),
  });
  await settled(page);

  expect(putAnswers(s)).toEqual([['h-1', 200], ['h-2', 201], ['h-3', 201], ['h-4', 410]]);
  expect(s.requests.every(r => r.uid === 'user-a')).toBe(true);
  const got = await local(page, 'user-a');
  expect(got.runs).toEqual([
    { id: 'a-1', owner: 'user-a', synced: true, error: null },
    { id: 'c-1', owner: 'user-c', synced: false, error: 'Sync conflict.' },
    { id: 'c-2', owner: 'user-c', synced: false, error: null },
    { id: 'h-1', owner: 'user-a', synced: true, error: null },
    { id: 'h-2', owner: 'user-a', synced: true, error: null },
    { id: 'h-3', owner: 'user-a', synced: true, error: null },
    { id: 'h-5', owner: 'user-h', synced: false, error: null },
  ]);
  // Both the record and its summary changed, and the timeline is as it was.
  const full = await page.evaluate(() => RunStore.get('h-3'));
  expect(full.owner).toBe('user-a');
  expect(full).not.toHaveProperty('syncError');
  expect(full).not.toHaveProperty('syncRefusal');
  expect(full.timeline).toEqual(refused.timeline);
  // 4 runs given to this account, and 1 deleted.
  expect(got.status).toMatchObject({ error: null, unsent: 0, refused: [], changes: 5 });
  expect(await page.evaluate(() => Object.keys(localStorage).filter(k => /^pi-sync-.*:user-[ch]$/.test(k)).sort()))
    .toEqual(['pi-sync-cursor:user-c', 'pi-sync-epoch:user-c']);
  await expect(page.locator('#runs-heading')).toHaveText('Runs (4)');
  await expect(page.locator('#account-section .account-message')).toHaveCount(0);

  // The run that was in progress ends. The recorder saves it with the owner it
  // read when the run started.
  await page.evaluate(r => RunStore.put(r), { ...open_, closed: true, end: 'restart' });
  await page.evaluate(() => PiSync.syncNow());
  await settled(page);
  expect(putAnswers(s).slice(4)).toEqual([['h-5', 201]]);
  expect((await local(page, 'user-a')).runs.find(r => r.id === 'h-5')).toEqual({ id: 'h-5', owner: 'user-a', synced: true, error: null });
  await expect(page.locator('#runs-heading')).toHaveText('Runs (5)');

  // The next sync has nothing to change or send.
  await page.evaluate(() => PiSync.syncNow());
  await settled(page);
  expect(putAnswers(s).length).toBe(5);
  expect((await local(page, 'user-a')).status.changes).toBe(6);
});

test('History lists the runs of a merged account before the sync has sent them', async ({ page, baseURL }) => {
  const s = stubServer();
  const g = gate();
  s.hooks.push(async r => { if (r.method === 'PUT' && g.held++ === 0) await g.opened; });
  s.merge('h@example.com', 'a@example.com');
  await routeServer(page, s);
  await open(page, baseURL, { runs: ['h-1', 'h-2'].map(id => localRun(id, 'user-h')), session: s.signIn('a@example.com') });

  await expect.poll(() => g.held).toBe(1);
  await expect(page.locator('#runs-heading')).toHaveText('Runs (2)');
  expect(await page.evaluate(() => PiSync.status.running)).toBe(true);
  g.release();
  await settled(page);
  expect(putAnswers(s)).toEqual([['h-1', 201], ['h-2', 201]]);
});

test('a device signed in to the merged account is signed out, and its next sign-in sends its runs', async ({ page, baseURL }) => {
  const s = stubServer();
  const h = s.signIn('h@example.com');
  await routeServer(page, s);
  const sent = localRun('h-1', 'user-h');
  await open(page, baseURL, { runs: [sent], session: h });
  await settled(page);
  expect(s.storedIds('h@example.com')).toEqual(['h-1']);

  // Another device merges the accounts. This one then ends a run, h-2, and the
  // server ends its session at the next request.
  s.merge('h@example.com', 'a@example.com');
  await page.evaluate(r => RunStore.put(r), localRun('h-2', 'user-h'));
  await page.evaluate(() => PiSync.syncNow());
  await settled(page);
  let got = await local(page, 'user-h');
  expect(got.user).toBeNull();
  expect(got.runs.map(r => [r.id, r.owner])).toEqual([['h-1', 'user-h'], ['h-2', 'user-h']]);

  // A run made while signed out, then a sign-in to the account that has the
  // runs now. The message counts only the run that belonged to no account.
  await page.evaluate(r => RunStore.put(r), localRun('n-3', null));
  page.once('dialog', d => d.accept('a@example.com'));
  await page.locator('#account-section button', { hasText: 'Sign in with Google' }).click();
  await expect(page.locator('#account-section .account-message')).toHaveText('Added 1 run from this device to your account.');
  await expect.poll(() => page.evaluate(() => PiSync.status.lastSyncAt)).not.toBeNull();
  await settled(page);
  expect(putAnswers(s)).toEqual([['h-1', 201], ['h-1', 200], ['h-2', 201], ['n-3', 201]]);
  expect(s.storedIds('a@example.com')).toEqual(['h-1', 'h-2', 'n-3']);
  got = await local(page, 'user-a');
  expect(got.runs.every(r => r.owner === 'user-a' && r.synced)).toBe(true);
  expect(await page.evaluate(() => localStorage.getItem('pi-sync-cursor:user-h'))).toBeNull();
  await expect(page.locator('#runs-heading')).toHaveText('Runs (3)');
});

for (const [name, mergedFrom] of [['no mergedFrom, as from an older server', undefined], ['an empty mergedFrom', []]]) {
  test(`with ${name}, runs of other accounts stay as they are`, async ({ page, baseURL }) => {
    const s = stubServer();
    s.user('a@example.com').mergedFrom = mergedFrom;
    await routeServer(page, s);
    await open(page, baseURL, {
      runs: [localRun('h-1', 'user-h'), localRun('h-2', 'user-h', { syncedAt: 1000 }), localRun('a-1', 'user-a')],
      storage: { 'pi-sync-cursor:user-h': '3' },
      session: s.signIn('a@example.com'),
    });
    await settled(page);
    expect(putAnswers(s)).toEqual([['a-1', 201]]);
    const got = await local(page, 'user-a');
    expect(got.runs).toEqual([
      { id: 'a-1', owner: 'user-a', synced: true, error: null },
      { id: 'h-1', owner: 'user-h', synced: false, error: null },
      { id: 'h-2', owner: 'user-h', synced: true, error: null },
    ]);
    expect(got.status).toMatchObject({ error: null, changes: 0 });
    expect(await page.evaluate(() => localStorage.getItem('pi-sync-cursor:user-h'))).toBe('3');
  });
}

test('deleting the account also deletes the runs still stored under an account merged into it', async ({ page, baseURL }) => {
  const s = stubServer();
  const g = gate();
  // The first sync after the merge is still waiting for GET /v1/me, so it has
  // given none of these runs to the account yet. h-2 is a run in progress,
  // which a sync leaves as it is.
  s.hooks.push(async r => { if (r.path === '/v1/me' && r.method === 'GET' && g.held++ === 0) await g.opened; });
  s.merge('h@example.com', 'a@example.com');
  await routeServer(page, s);
  await open(page, baseURL, {
    runs: [localRun('h-1', 'user-h', { syncedAt: 1000 }), localRun('h-2', 'user-h', { closed: false, end: null }),
      localRun('a-1', 'user-a', { syncedAt: 1000 }), localRun('c-1', 'user-c')],
    storage: {
      'pi-sync-cursor:user-h': '3', 'pi-sync-epoch:user-h': 'epoch-1',
      'pi-sync-cursor:user-a': '1', 'pi-sync-epoch:user-a': 'epoch-1', 'pi-sync-cursor:user-c': '4',
    },
    session: s.signIn('a@example.com'),
  });
  await expect.poll(() => g.held).toBe(1);
  page.once('dialog', d => d.accept());
  await page.locator('#account-section button', { hasText: 'Delete account' }).click();
  await expect(page.locator('#account-section .account-message')).toHaveText('Account deleted.');
  g.release();
  await settled(page);

  expect(s.users.has('user-a')).toBe(false);
  const got = await local(page, 'user-a');
  expect(got.user).toBeNull();
  expect(got.runs.map(r => r.id)).toEqual(['c-1']);
  expect(await page.evaluate(() => Object.keys(localStorage).filter(k => k.startsWith('pi-sync-')).sort()))
    .toEqual(['pi-sync-cursor:user-c']);
});

// Delete account when the server's answer doesn't arrive. The server
// deletes the account (or not, with deletes: false) and then the connection
// drops.
function loseDeleteAnswer(s, { deletes = true } = {}) {
  s.hooks.push((r) => {
    if (r.method !== 'DELETE' || r.path !== '/v1/me') return undefined;
    if (deletes) {
      s.users.delete(r.uid);
      for (const [t, id] of s.tokens) if (id === r.uid) s.tokens.delete(t);
    }
    return { drop: true };
  });
}

async function pressDelete(page) {
  page.once('dialog', d => d.accept());
  await page.locator('#account-section button', { hasText: 'Delete account' }).click();
}

// What Delete account leaves on the device.
async function leftover(page) {
  const got = await local(page, 'user-a');
  return {
    runs: got.runs.map(r => r.id), user: got.user,
    storage: await page.evaluate(() => Object.fromEntries(Object.entries(localStorage)
      .filter(([k]) => k.startsWith('pi-sync-') || ['pi-signed-out', 'pi-deletion', 'pi-dev-session'].includes(k)))),
  };
}
const DELETED = { runs: ['c-1'], user: null, storage: { 'pi-signed-out': '1' } };

async function openToDelete(page, baseURL, s, opts = {}) {
  s.merge('h@example.com', 'a@example.com');
  await routeServer(page, s);
  await open(page, baseURL, {
    runs: [localRun('h-1', 'user-h', { closed: false, end: null }), localRun('a-1', 'user-a'), localRun('c-1', 'user-c')],
    session: s.signIn('a@example.com'), ...opts,
  });
  await settled(page);
}

test('Delete account: the server deletes the account but its answer is lost', async ({ page, baseURL }) => {
  const s = stubServer();
  loseDeleteAnswer(s);
  await openToDelete(page, baseURL, s);
  await pressDelete(page);
  await expect(page.locator('#account-section .account-message')).toHaveText('Account deleted.');
  expect(await leftover(page)).toEqual(DELETED);
});

test('Delete account: the browser sends the request twice and gets 401', async ({ page, baseURL }) => {
  const s = stubServer();
  s.hooks.push((r) => {
    if (r.method !== 'DELETE' || r.path !== '/v1/me') return;
    s.users.delete(r.uid);
    for (const [t, id] of s.tokens) if (id === r.uid) s.tokens.delete(t);
  });
  await openToDelete(page, baseURL, s);
  await pressDelete(page);
  await expect(page.locator('#account-section .account-message')).toHaveText('Account deleted.');
  expect(s.requests.find(r => r.method === 'DELETE').answered).toBe(401);
  expect(await leftover(page)).toEqual(DELETED);
});

for (const [name, again] of [
  ['the next page load', page => page.reload()],
  ['a sync', page => page.evaluate(() => PiSync.syncNow())],
  ['pressing Delete account again', pressDelete],
]) {
  test(`Delete account: the answer is lost and the connection is gone; ${name} finishes it`, async ({ page, baseURL }) => {
    const s = stubServer();
    loseDeleteAnswer(s);
    await openToDelete(page, baseURL, s);
    let offline = false;
    s.hooks.unshift((r) => { if (r.method === 'DELETE') offline = true; else if (offline) return { drop: true }; });
    await pressDelete(page);
    await expect(page.locator('#account-section .account-message')).toHaveText("Couldn't delete the account: No connection to the server");
    expect((await leftover(page)).runs).toEqual(['a-1', 'c-1', 'h-1']);

    s.hooks.shift();
    await again(page);
    await expect.poll(() => leftover(page)).toEqual(DELETED);
    if (again === pressDelete) await expect(page.locator('#account-section .account-message')).toHaveText('Account deleted.');
  });
}

test('Delete account: the request never reaches the server, so the account and its runs stay', async ({ page, baseURL }) => {
  const s = stubServer();
  loseDeleteAnswer(s, { deletes: false });
  await openToDelete(page, baseURL, s);
  await pressDelete(page);
  await expect(page.locator('#account-section .account-message')).toHaveText("Couldn't delete the account: No connection to the server");
  let got = await leftover(page);
  expect(got).toMatchObject({ runs: ['a-1', 'c-1', 'h-1'], user: 'user-a' });
  expect(got.storage['pi-deletion']).toBeUndefined();

  // The session ends later for another reason: the runs stay.
  s.tokens.clear();
  await page.reload();
  await settled(page);
  got = await leftover(page);
  expect(got).toMatchObject({ runs: ['a-1', 'c-1', 'h-1'], user: null });
  expect(got.storage['pi-signed-out']).toBeUndefined();
});

test('Delete account with no connection, then a sync that works: the runs stay when the session ends later', async ({ page, baseURL }) => {
  const s = stubServer();
  await openToDelete(page, baseURL, s);
  let offline = false;
  s.hooks.unshift((r) => { if (r.method === 'DELETE') offline = true; return offline ? { drop: true } : undefined; });
  await pressDelete(page);
  await expect(page.locator('#account-section .account-message')).toHaveText("Couldn't delete the account: No connection to the server");
  s.hooks.shift();
  await page.evaluate(() => PiSync.syncNow());
  expect((await leftover(page)).storage['pi-deletion']).toBeUndefined();
  s.tokens.clear();
  await page.evaluate(() => PiSync.syncNow());
  await settled(page);
  expect(await leftover(page)).toMatchObject({ runs: ['a-1', 'c-1', 'h-1'], user: null });
});

test('Delete account: a sync\'s answer that arrives before the deletion does not stop it from finishing', async ({ page, baseURL }) => {
  const s = stubServer();
  loseDeleteAnswer(s);
  await openToDelete(page, baseURL, s);
  // The server answers the sync's GET /v1/runs, then DELETE arrives; the
  // sync's answer reaches the page first.
  const g = gate();
  const gDelete = gate();
  s.hooks.unshift(async (r) => {
    if (r.path === '/v1/runs' && g.held++ === 0) {
      await g.opened;
      return { status: 200, body: { runs: [], cursor: 1, more: false, epoch: s.epoch } };
    }
    if (r.method === 'DELETE') { gDelete.held++; await gDelete.opened; }
    return undefined;
  });
  await page.evaluate(() => { PiSync.syncNow(); });
  await expect.poll(() => g.held).toBe(1);
  await pressDelete(page);
  await expect.poll(() => gDelete.held).toBe(1);
  g.release();
  await settled(page);
  gDelete.release();
  await expect(page.locator('#account-section .account-message')).toHaveText('Account deleted.');
  expect(await leftover(page)).toEqual(DELETED);
});

test('Delete account: a sync\'s answer from before the deletion that arrives after it failed does not save the runs', async ({ page, baseURL }) => {
  const s = stubServer();
  loseDeleteAnswer(s);
  await openToDelete(page, baseURL, s);
  // The server answers the sync's GET /v1/runs before DELETE, but the answer
  // takes longer to arrive. Nothing after DELETE gets through.
  const g = gate();
  let offline = false;
  s.hooks.unshift(async (r) => {
    if (r.path === '/v1/runs' && g.held++ === 0) {
      await g.opened;
      return { status: 200, body: { runs: [], cursor: 1, more: false, epoch: s.epoch } };
    }
    if (r.method === 'DELETE') offline = true;
    else if (offline) return { drop: true };
    return undefined;
  });
  await page.evaluate(() => { PiSync.syncNow(); });
  await expect.poll(() => g.held).toBe(1);
  await pressDelete(page);
  await expect(page.locator('#account-section .account-message')).toHaveText("Couldn't delete the account: No connection to the server");
  g.release();
  await settled(page);
  offline = false;
  await page.evaluate(() => PiSync.syncNow());
  await expect.poll(() => leftover(page)).toEqual(DELETED);
});

test('Delete account: a sync learns that the account is deleted before DELETE fails; the message says it is deleted', async ({ page, baseURL }) => {
  const s = stubServer();
  const g = gate();
  const gDelete = gate();
  await openToDelete(page, baseURL, s);
  s.hooks.unshift(async (r) => {
    if (r.path === '/v1/runs' && g.held++ === 0) await g.opened; // then 401, as the account is gone
    if (r.method !== 'DELETE') return undefined;
    s.users.delete(r.uid);
    gDelete.held += 1;
    await gDelete.opened;
    return { drop: true };
  });
  await page.evaluate(() => { PiSync.syncNow(); });
  await expect.poll(() => g.held).toBe(1);
  await pressDelete(page);
  await expect.poll(() => gDelete.held).toBe(1);
  g.release();
  await expect.poll(() => leftover(page)).toEqual(DELETED);
  gDelete.release();
  await expect(page.locator('#account-section .account-message')).toHaveText('Account deleted.');
  expect(await leftover(page)).toEqual(DELETED);
});

test('Delete account: the answer is lost, then Sign out: the message says that the account is deleted', async ({ page, baseURL }) => {
  const s = stubServer();
  loseDeleteAnswer(s);
  await openToDelete(page, baseURL, s);
  let offline = false;
  s.hooks.unshift((r) => { if (r.method === 'DELETE') offline = true; else if (offline) return { drop: true }; });
  await pressDelete(page);
  await expect(page.locator('#account-section .account-message')).toHaveText("Couldn't delete the account: No connection to the server");
  s.hooks.shift();
  await page.locator('#account-section button', { hasText: 'Sign out' }).click();
  await expect(page.locator('#account-section .account-message')).toHaveText('Account deleted.');
  expect(await leftover(page)).toEqual(DELETED);
});

test('Delete account, confirmed while a run is in progress in the game: the run goes on as a run of no account', async ({ page, baseURL }) => {
  const s = stubServer();
  loseDeleteAnswer(s);
  await openToDelete(page, baseURL, s);
  let offline = false;
  const g = gate();
  s.hooks.unshift(async (r) => {
    if (r.method === 'DELETE') offline = true;
    else if (offline) return { drop: true };
    if (r.path === '/v1/me' && r.method === 'GET' && offline === null) { g.held += 1; await g.opened; }
    return undefined;
  });
  await pressDelete(page);
  await expect(page.locator('#account-section .account-message')).toHaveText("Couldn't delete the account: No connection to the server");
  offline = null;
  await page.goto('/index.html');
  await page.evaluate(() => PiRecorder.ready);
  await expect.poll(() => g.held).toBeGreaterThan(0);
  for (const d of '1415') await page.keyboard.press(d);
  await page.evaluate(() => PiRecorder.flush());
  expect((await leftover(page)).runs.length).toBe(4);
  // The run in progress is stored again at once, so it stays if the app is
  // closed now.
  g.release();
  const others = () => page.evaluate(async () => (await RunStore.summaries()).filter(r => r.id !== 'c-1')
    .map(r => [r.summary.typed, r.owner, r.closed]));
  await expect.poll(others).toEqual([[4, null, false]]);
  await page.keyboard.press('9');
  await page.locator('#reset-btn').click();
  await expect.poll(others).toEqual([[5, null, true]]);
});

test('Delete account: the answer is lost, then Sync now: the message says that the account is deleted', async ({ page, baseURL }) => {
  const s = stubServer();
  loseDeleteAnswer(s);
  await openToDelete(page, baseURL, s);
  let offline = false;
  s.hooks.unshift((r) => { if (r.method === 'DELETE') offline = true; else if (offline) return { drop: true }; });
  await pressDelete(page);
  await expect(page.locator('#account-section .account-message')).toHaveText("Couldn't delete the account: No connection to the server");
  s.hooks.shift();
  await page.locator('#account-section button', { hasText: 'Sync now' }).click();
  await expect(page.locator('#account-section .account-message')).toHaveText('Account deleted.');
  expect(await leftover(page)).toEqual(DELETED);
});

// A 401 for another reason is taken to mean that the account was deleted (see
// DESIGN.md), so the same account can sign in again.
test('after a wrong "Account deleted." and a new sign-in, Sign out and Delete account work as usual', async ({ page, baseURL }) => {
  const s = stubServer();
  await openToDelete(page, baseURL, s);
  const message = expect(page.locator('#account-section .account-message'));
  let offline = false;
  s.hooks.unshift((r) => { if (r.method === 'DELETE') offline = true; return offline ? { drop: true } : undefined; });
  await pressDelete(page);
  await message.toHaveText("Couldn't delete the account: No connection to the server");
  offline = false;
  s.tokens.clear();
  await page.locator('#account-section button', { hasText: 'Sign out' }).click();
  await message.toHaveText('Account deleted.');
  await page.evaluate(() => PiAccount.signInDev('a@example.com'));
  await settled(page);
  await page.locator('#account-section button', { hasText: 'Sign out' }).click();
  await message.toContainText('Signed out.');
  expect(await page.evaluate(() => PiAccount.userId())).toBeNull();
  await page.evaluate(() => PiAccount.signInDev('a@example.com'));
  await settled(page);
  await pressDelete(page);
  await message.toHaveText("Couldn't delete the account: No connection to the server");
});

test('Delete account with no connection, then Sign out: the runs stay', async ({ page, baseURL }) => {
  const s = stubServer();
  await openToDelete(page, baseURL, s);
  let offline = false;
  s.hooks.unshift((r) => { if (r.method === 'DELETE') offline = true; return offline ? { drop: true } : undefined; });
  await pressDelete(page);
  await expect(page.locator('#account-section .account-message')).toHaveText("Couldn't delete the account: No connection to the server");
  await page.locator('#account-section button', { hasText: 'Sign out' }).click();
  await expect(page.locator('#account-section .account-message')).toContainText('Signed out.');
  await page.reload();
  await settled(page);
  const got = await leftover(page);
  expect(got.runs).toEqual(['a-1', 'c-1', 'h-1']);
  expect(got.storage['pi-deletion']).toBeUndefined();
});

test('Delete account: a page closed before the runs were deleted; the next page deletes them', async ({ page, baseURL }) => {
  const s = stubServer();
  await routeServer(page, s);
  await open(page, baseURL, {
    runs: [localRun('h-1', 'user-h'), localRun('a-1', 'user-a'), localRun('c-1', 'user-c')],
    storage: {
      'pi-deletion': JSON.stringify({ ids: ['user-a', 'user-h'], deleted: true }), 'pi-signed-out': '1',
      'pi-sync-cursor:user-a': '1', 'pi-sync-epoch:user-h': 'epoch-1',
    },
  });
  await expect.poll(() => leftover(page)).toEqual(DELETED);
});

test('an account at its run limit after a merge: only the runs the server does not have count as not backed up', async ({ page, baseURL }) => {
  const s = stubServer();
  const max = 3;
  s.hooks.push(async r => {
    const id = r.method === 'PUT' && r.path.replace('/v1/runs/', '');
    const u = s.users.get(r.uid);
    if (id && u.runs.size >= max && !u.runs.has(id)) {
      return { status: 413, body: { error: 'Your account has reached its limit.', limit: 'runs', max } };
    }
    return undefined;
  });
  // h-1 was never sent. It is the oldest run, so it is the first one this
  // sync sends, and the sending stops there. h-4 on the server is not the
  // same as on this device.
  const sent = ['h-2', 'h-3', 'h-4'].map(id => localRun(id, 'user-h', { syncedAt: 1000 }));
  s.store('h@example.com', asSent(sent[0]));
  s.store('h@example.com', asSent(sent[1]));
  s.store('h@example.com', { ...asSent(sent[2]), client: 'other' });
  s.merge('h@example.com', 'a@example.com');
  await routeServer(page, s);
  await open(page, baseURL, {
    runs: [localRun('h-1', 'user-h'), ...sent],
    // A sync that started before the merge has already downloaded past the
    // runs the merge moved.
    storage: { 'pi-sync-cursor:user-a': '3', 'pi-sync-epoch:user-a': 'epoch-1' },
    session: s.signIn('a@example.com'),
  });
  await settled(page);
  expect(putAnswers(s)).toEqual([['h-1', 413]]);
  const got = await local(page, 'user-a');
  expect(got.runs.map(r => [r.id, r.owner, r.synced])).toEqual([
    ['h-1', 'user-a', false], ['h-2', 'user-a', true], ['h-3', 'user-a', true], ['h-4', 'user-a', false],
  ]);
  expect(got.status).toMatchObject({ error: null, unsent: 2, full: { limit: 'runs', max } });
});

test('a 401 in a page that still has the old session changes it to the session stored by another page', async ({ page, baseURL }) => {
  const s = stubServer();
  await routeServer(page, s);
  await open(page, baseURL, { session: s.signIn('h@example.com') });
  await settled(page);

  // In another tab, the user signs in to the account that this one is merged
  // into. A run then ends in this page.
  s.merge('h@example.com', 'a@example.com');
  const session = s.signIn('a@example.com');
  await page.evaluate(async ({ session, run }) => {
    localStorage.setItem('pi-dev-session', JSON.stringify(session));
    await RunStore.put(run);
    await PiSync.syncNow();
  }, { session, run: localRun('h-1', 'user-h') });
  await settled(page);

  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('pi-dev-session')).token)).toBe(session.token);
  const got = await local(page, 'user-a');
  expect(got.user).toBe('user-a');
  expect(got.runs).toEqual([{ id: 'h-1', owner: 'user-a', synced: true, error: null }]);
  expect(s.storedIds('a@example.com')).toEqual(['h-1']);
  await expect(page.locator('#account-section')).toContainText('a@example.com');

  // The server ends the new session too: now the page signs out.
  s.tokens.clear();
  await page.evaluate(() => PiSync.syncNow());
  await settled(page);
  expect((await local(page, 'user-a')).user).toBeNull();
  expect(await page.evaluate(() => localStorage.getItem('pi-dev-session'))).toBeNull();
});
