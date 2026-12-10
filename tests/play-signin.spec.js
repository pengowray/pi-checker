const { test, expect } = require('@playwright/test');

// The Play Games sign-in at load (sync.js signInWithPlayGames) and the
// Account section's part in it (account.js), inside the Android app. A fake
// `PiApp` answers as PageBridge.kt does, and keeps the session in this
// origin's localStorage so it lasts across reloads, as the app's does. The
// server is a stub routed on this origin under /api, which the fake
// platform() gives as the server (no dev setup).

const API = '/api';
const SESSION_KEY = 'test-app-session';
const SIGNED_OUT_KEY = 'pi-signed-out';
const PLAY_CODE = { result: { code: 'play-code-1' } };
const NOT_SIGNED_IN = { error: 'Not signed in to Play Games on this phone', code: 'not-signed-in' };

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

// The server's state, kept in the test, and every request the page sent.
// /v1/auth/play signs in s.player; /v1/auth/google signs in the user whose
// email is in the ID token ("google:<email>").
function stubServer() {
  const s = {
    epoch: 'epoch-1',
    player: { id: 'user-p', email: 'p@example.com' },
    users: new Map(),   // user id -> {id, email, seq, runs: Map(run id -> {seq, body})}
    tokens: new Map(),  // session token -> user id
    requests: [],       // {method, path, token, uid, body}
    hooks: [],          // async (request) => an answer {status, body} to send instead, or nothing
    issued: 0,
  };
  s.user = (id, email) => {
    if (!s.users.has(id)) s.users.set(id, { id, email, seq: 0, runs: new Map() });
    return s.users.get(id);
  };
  s.signIn = (id, email) => {
    const u = s.user(id, email);
    const token = `token-${id}-${++s.issued}`;
    s.tokens.set(token, id);
    return { token, expiresAt: Date.now() + 86400000, user: { id, email: u.email } };
  };
  s.storedIds = id => [...s.user(id).runs.keys()].sort();
  s.sent = (method, path) => s.requests.filter(r => r.method === method && r.path === path);
  return s;
}

async function routeServer(page, s) {
  await page.route(`**${API}/v1/**`, async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const path = url.pathname.slice(API.length);
    const auth = req.headers().authorization || '';
    const token = auth.startsWith('Bearer ') ? auth.slice(7) : null;
    const r = { method: req.method(), path, token, uid: (token && s.tokens.get(token)) || null, body: req.postData() };
    s.requests.push(r);
    const answer = (status, body) => route.fulfill({
      status, contentType: 'application/json', body: body === undefined ? '' : JSON.stringify(body),
    }).catch(() => {});
    for (const hook of s.hooks) {
      const out = await hook(r);
      if (out === 'abort') return route.abort().catch(() => {});
      if (out) return answer(out.status, out.body);
    }
    if (r.method === 'POST' && path === '/v1/auth/nonce') return answer(200, { nonce: 'nonce-1' });
    if (r.method === 'POST' && path === '/v1/auth/google') {
      const email = JSON.parse(r.body).id_token.replace(/^google:/, '');
      return answer(200, s.signIn('user-' + email.split('@')[0], email));
    }
    if (r.method === 'POST' && path === '/v1/auth/play') {
      if (!JSON.parse(r.body).code) return answer(400, { error: 'Missing code.' });
      return answer(200, s.signIn(s.player.id, s.player.email));
    }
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
      if (u.runs.has(id)) return answer(200, { id });
      u.seq += 1;
      u.runs.set(id, { seq: u.seq, body: r.body });
      return answer(201, { id });
    }
    if (r.method === 'GET' && path === '/v1/runs') {
      const after = Number(url.searchParams.get('after') || 0);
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

// The app's bridge, as in tests/app-bridge.spec.js. Each load records its
// calls in window.appCalls. platform() reports `play`, or leaves it out when
// play is 'absent'. playSignIn answers with playAnswer ({result} or {error, code}),
// or, with holdPlay, waits until the test calls window.answerPlay(answer).
async function fakeApp(page, baseURL, { play = true, playAnswer = PLAY_CODE, holdPlay = false } = {}) {
  await page.addInitScript(({ apiBase, play, playAnswer, holdPlay, SESSION_KEY }) => {
    window.appCalls = [];
    window.answerPlay = null;
    const reply = (id, answer) => setTimeout(() => window.PiApp.onmessage({ data: JSON.stringify({ id, ...answer }) }), 0);
    window.PiApp = {
      onmessage: null,
      postMessage(text) {
        const msg = JSON.parse(text);
        window.appCalls.push({ method: msg.method, args: msg.args });
        switch (msg.method) {
          case 'platform': {
            const p = { client: 'test', apiBase };
            if (play !== 'absent') p.play = play;
            return reply(msg.id, { result: p });
          }
          case 'session':
            return reply(msg.id, { result: JSON.parse(localStorage.getItem(SESSION_KEY) || 'null') });
          case 'setSession':
            if (msg.args.session) localStorage.setItem(SESSION_KEY, JSON.stringify(msg.args.session));
            else localStorage.removeItem(SESSION_KEY);
            return reply(msg.id, { result: true });
          case 'playSignIn':
            if (holdPlay) { window.answerPlay = answer => reply(msg.id, answer); return undefined; }
            return reply(msg.id, playAnswer);
          case 'signIn':
            return reply(msg.id, { result: { idToken: 'google:g@example.com' } });
          default:
            return reply(msg.id, { result: true });
        }
      },
    };
  }, { apiBase: baseURL + API, play, playAnswer, holdPlay, SESSION_KEY });
}

// Puts these runs and localStorage entries on the device, from the Replay
// page (which has no sync.js, so nothing signs in), then opens url in the
// fake app. `session` is the session the app has kept, if any.
async function open(page, baseURL, { runs = [], session = null, storage = {}, url = '/stats.html', app = {} } = {}) {
  await page.goto('/replay.html');
  await page.evaluate(async ({ runs, session, storage, SESSION_KEY }) => {
    await Promise.all(runs.map(r => RunStore.put(r)));
    for (const [k, v] of Object.entries(storage)) localStorage.setItem(k, v);
    if (session) localStorage.setItem(SESSION_KEY, JSON.stringify(session));
  }, { runs, session, storage, SESSION_KEY });
  await fakeApp(page, baseURL, app);
  await page.goto(url);
  await page.evaluate(() => PiAccount.ready);
}

// The console lines sync.js writes about the Play Games sign-in, and any
// error the page throws.
function watch(page) {
  const seen = { lines: [], errors: [] };
  page.on('console', m => { if (m.text().startsWith('Play Games sign-in')) seen.lines.push(`${m.type()}: ${m.text()}`); });
  page.on('pageerror', e => seen.errors.push(e.message));
  return seen;
}

const appCalls = (page, method) => page.evaluate(m => window.appCalls.filter(c => c.method === m).map(c => c.args), method);
const section = page => page.locator('#account-section');
const accountLine = page => page.locator('#account-section .account-line');
const signedOutFlag = page => page.evaluate(k => localStorage.getItem(k), SIGNED_OUT_KEY);

async function synced(page) {
  await expect.poll(() => page.evaluate(() => PiSync.status.lastSyncAt)).not.toBeNull();
  await page.evaluate(() => PiSync.idle());
}

function localRuns(page) {
  return page.evaluate(async () => (await RunStore.summaries())
    .map(r => ({ id: r.id, owner: r.owner, synced: !!r.syncedAt }))
    .sort((a, b) => a.id.localeCompare(b.id)));
}

// What the Account section shows when no one is signed in.
const SIGNED_OUT_TEXT = 'Account\nSign in to back up your runs and see them on your other devices.\nSign in with Google';

test('at load the app signs in with Play Games, claims this device\'s runs and syncs them', async ({ page, baseURL }) => {
  const s = stubServer();
  await routeServer(page, s);
  const seen = watch(page);
  await open(page, baseURL, { runs: [localRun('d-1', null), localRun('d-2', null), localRun('o-1', 'user-other')] });

  await expect(accountLine(page)).toHaveText('Signed in as p@example.com');
  await synced(page);
  expect(await appCalls(page, 'playSignIn')).toEqual([{ interactive: false }]);
  expect(s.sent('POST', '/v1/auth/play').map(r => JSON.parse(r.body))).toEqual([{ code: 'play-code-1' }]);
  // The session is kept by the app, as for Sign in with Google.
  const kept = await page.evaluate(k => JSON.parse(localStorage.getItem(k)), SESSION_KEY);
  expect(kept.user).toEqual({ id: 'user-p', email: 'p@example.com' });
  expect(s.tokens.get(kept.token)).toBe('user-p');
  expect(await localRuns(page)).toEqual([
    { id: 'd-1', owner: 'user-p', synced: true },
    { id: 'd-2', owner: 'user-p', synced: true },
    { id: 'o-1', owner: 'user-other', synced: false },
  ]);
  expect(s.storedIds('user-p')).toEqual(['d-1', 'd-2']);
  await expect(page.locator('#account-section .sync-status')).toContainText('All runs backed up.');
  await expect(page.locator('#account-section .account-message')).toHaveCount(0);
  expect(await signedOutFlag(page)).toBeNull();
  expect(seen).toEqual({ lines: [], errors: [] });

  // Signed in now: the next load makes no attempt.
  await page.reload();
  await page.evaluate(() => PiAccount.ready);
  await expect(accountLine(page)).toHaveText('Signed in as p@example.com');
  expect(await appCalls(page, 'playSignIn')).toEqual([]);
  expect(s.sent('POST', '/v1/auth/play')).toHaveLength(1);
});

test('the main page signs in too; a run under way at sign-in joins the account when it ends', async ({ page, baseURL }) => {
  const s = stubServer();
  await routeServer(page, s);
  await open(page, baseURL, { url: '/', app: { holdPlay: true } });
  await page.evaluate(() => PiRecorder.ready);
  await expect.poll(() => page.evaluate(() => typeof window.answerPlay)).toBe('function');

  // A run starts while signed out, so the recorder gives it no owner.
  for (const d of '14159') await page.keyboard.press(d);
  await page.evaluate(() => PiRecorder.flush());
  await page.evaluate(a => window.answerPlay(a), PLAY_CODE);
  await expect.poll(() => page.evaluate(() => PiAccount.userId())).toBe('user-p');
  await synced(page);

  // Restart ends the run. The recorder saves it without an owner; the sync
  // after it gives the run to the account and sends it.
  await page.locator('#reset-btn').click();
  await expect.poll(() => s.users.get('user-p').runs.size, { timeout: 10000 }).toBe(1);
  await synced(page);
  const runs = await localRuns(page);
  expect(runs).toHaveLength(1);
  expect(runs[0]).toMatchObject({ owner: 'user-p', synced: true });
  expect(s.storedIds('user-p')).toEqual([runs[0].id]);
});

test('no Play Games sign-in when signed in, after Sign out on this device, or in a build without Play Games', async ({ page, baseURL }) => {
  const s = stubServer();
  await routeServer(page, s);
  const seen = watch(page);

  // Signed in: the page syncs instead.
  const a = s.signIn('user-a', 'a@example.com');
  await open(page, baseURL, { session: a });
  await expect(accountLine(page)).toHaveText('Signed in as a@example.com');
  await synced(page);
  expect(await appCalls(page, 'playSignIn')).toEqual([]);
  await page.evaluate(k => localStorage.removeItem(k), SESSION_KEY);

  // Signed out by the user on this device.
  await page.evaluate(k => localStorage.setItem(k, '1'), SIGNED_OUT_KEY);
  await page.reload();
  await page.evaluate(() => PiAccount.ready);
  await expect(section(page)).toHaveText(SIGNED_OUT_TEXT, { useInnerText: true });
  expect(await appCalls(page, 'playSignIn')).toEqual([]);
  await page.evaluate(k => localStorage.removeItem(k), SIGNED_OUT_KEY);

  // Built without Play Games: platform() reports play false, or leaves it out.
  for (const play of [false, 'absent']) {
    const other = await page.context().newPage();
    await routeServer(other, s);
    await fakeApp(other, baseURL, { play });
    await other.goto('/stats.html');
    await other.evaluate(() => PiAccount.ready);
    await expect(section(other)).toHaveText(SIGNED_OUT_TEXT, { useInnerText: true });
    expect(await appCalls(other, 'playSignIn'), `play: ${play}`).toEqual([]);
    expect(await other.evaluate(() => PiPlatform.play)).toBe(play === 'absent' ? undefined : play);
    await other.close();
  }
  expect(s.sent('POST', '/v1/auth/play')).toEqual([]);
  expect(seen).toEqual({ lines: [], errors: [] });
});

test('outside the app there is no Play Games sign-in', async ({ page, baseURL }) => {
  const s = stubServer();
  await routeServer(page, s);
  const seen = watch(page);
  // The dev setup can sign in, and shows the Account section.
  await page.addInitScript(api => localStorage.setItem('pi-dev-api', api), baseURL + API);
  await page.goto('/stats.html');
  await page.evaluate(() => PiAccount.ready);
  expect(await page.evaluate(() => PiNative.available)).toBe(false);
  await expect(section(page)).toHaveText(SIGNED_OUT_TEXT, { useInnerText: true });
  await page.goto('/');
  await page.evaluate(() => PiAccount.ready);
  expect(s.requests).toEqual([]);
  expect(seen).toEqual({ lines: [], errors: [] });
});

const FAILURES = [
  { name: 'the app answers not-configured', app: { playAnswer: { error: 'Play Games sign-in is not set up in this build of the app', code: 'not-configured' } }, line: 'not-configured' },
  { name: 'the app answers not-signed-in', app: { playAnswer: NOT_SIGNED_IN }, line: 'not-signed-in' },
  { name: 'the app answers failed', app: { playAnswer: { error: 'Play Games sign-in failed (task cancelled)', code: 'failed' } }, line: 'failed' },
  { name: 'the server answers 401', server: { status: 401, body: { error: 'Google refused the code.' } }, line: '401' },
  { name: 'the server answers 403', server: { status: 403, body: { error: 'Email address not verified.' } }, line: '403' },
  { name: 'the server answers 502', server: { status: 502, body: { error: 'Could not reach Google.' } }, line: '502' },
  { name: 'the server answers 503 not-configured', server: { status: 503, body: { error: 'Play Games sign-in is not set up on this server.', code: 'not-configured' } }, line: '503' },
  { name: 'the server can\'t be reached', server: 'abort', line: 'offline' },
];

for (const f of FAILURES) {
  test(`when ${f.name}, the page stays signed out and only the console says so`, async ({ page, baseURL }) => {
    const s = stubServer();
    if (f.server) s.hooks.push(async r => (r.path === '/v1/auth/play' ? f.server : undefined));
    await routeServer(page, s);
    const seen = watch(page);
    await open(page, baseURL, { runs: [localRun('d-1', null)], app: f.app });

    await expect.poll(() => seen.lines.length).toBe(1);
    expect(seen.lines[0]).toMatch(new RegExp(`^warning: Play Games sign-in failed \\(${f.line}\\): `));
    expect(s.sent('POST', '/v1/auth/play')).toHaveLength(f.server ? 1 : 0);
    await page.waitForTimeout(200);
    await expect(section(page)).toHaveText(SIGNED_OUT_TEXT, { useInnerText: true });
    await expect(section(page).locator('button', { hasText: 'Sign in with Google' })).toBeEnabled();
    expect(await page.evaluate(() => PiAccount.session())).toBeNull();
    expect(await appCalls(page, 'setSession')).toEqual([]);
    expect(await localRuns(page)).toEqual([{ id: 'd-1', owner: null, synced: false }]);
    expect(await signedOutFlag(page)).toBeNull();
    expect(seen.lines).toHaveLength(1);
    expect(seen.errors).toEqual([]);
  });
}

test('Sign in with Google pressed while the app\'s playSignIn is pending: the Google account is kept', async ({ page, baseURL }) => {
  const s = stubServer();
  await routeServer(page, s);
  const seen = watch(page);
  await open(page, baseURL, { app: { holdPlay: true } });
  await expect.poll(() => page.evaluate(() => typeof window.answerPlay)).toBe('function');

  await section(page).locator('button', { hasText: 'Sign in with Google' }).click();
  await expect(accountLine(page)).toHaveText('Signed in as g@example.com');
  await page.evaluate(a => window.answerPlay(a), PLAY_CODE);
  await expect.poll(() => seen.lines).toEqual(['info: Play Games sign-in not used: another sign-in started first']);
  await synced(page);

  expect(s.sent('POST', '/v1/auth/play')).toEqual([]);
  expect(await page.evaluate(() => PiAccount.userId())).toBe('user-g');
  await expect(accountLine(page)).toHaveText('Signed in as g@example.com');
  expect(seen.errors).toEqual([]);
});

test('Sign in with Google pressed while the server has the Play Games code: the Google account is kept', async ({ page, baseURL }) => {
  const s = stubServer();
  const g = gate();
  s.hooks.push(async r => { if (r.path === '/v1/auth/play' && g.held++ === 0) await g.opened; });
  await routeServer(page, s);
  const seen = watch(page);
  await open(page, baseURL);
  await expect.poll(() => g.held).toBe(1);

  await section(page).locator('button', { hasText: 'Sign in with Google' }).click();
  await expect(accountLine(page)).toHaveText('Signed in as g@example.com');
  g.release();
  await expect.poll(() => seen.lines).toEqual(['info: Play Games sign-in not used: another sign-in started first']);

  // The session the server made for the Play Games sign-in is ended.
  await expect.poll(() => s.sent('POST', '/v1/auth/logout').map(r => r.uid)).toEqual(['user-p']);
  expect([...s.tokens.values()]).toEqual(['user-g']);
  await synced(page);
  expect(await page.evaluate(() => PiAccount.userId())).toBe('user-g');
  await expect(accountLine(page)).toHaveText('Signed in as g@example.com');
  expect(seen.errors).toEqual([]);
});

test('an account with no email: the Account section names Google Play Games', async ({ page, baseURL }) => {
  const s = stubServer();
  s.player = { id: 'user-p', email: null };
  await routeServer(page, s);
  await open(page, baseURL);

  await expect(accountLine(page)).toHaveText('Signed in with Google Play Games');
  await synced(page);
  let asked = null;
  page.once('dialog', d => { asked = d.message(); d.dismiss(); });
  await section(page).locator('button', { hasText: 'Delete account' }).click();
  await expect.poll(() => asked).toBe('Delete your Pi Checker account? This deletes the account and all its runs from the server and from this device. This can\'t be undone.');
  await expect(accountLine(page)).toHaveText('Signed in with Google Play Games');
});

test('after Sign out, reloading makes no attempt; Sign in with Google clears that', async ({ page, baseURL }) => {
  const s = stubServer();
  await routeServer(page, s);
  await open(page, baseURL);
  await expect(accountLine(page)).toHaveText('Signed in as p@example.com');
  await synced(page);

  await section(page).locator('button', { hasText: 'Sign out' }).click();
  await expect(section(page).locator('.account-message')).toHaveText('Signed out. Sign in again to see the runs in your account.');
  expect(await signedOutFlag(page)).toBe('1');

  await page.reload();
  await page.evaluate(() => PiAccount.ready);
  await expect(section(page)).toHaveText(SIGNED_OUT_TEXT, { useInnerText: true });
  expect(await appCalls(page, 'playSignIn')).toEqual([]);
  expect(s.sent('POST', '/v1/auth/play')).toHaveLength(1);

  // A sign-in removes the flag, so a later load (signed out by the server,
  // not by the user) signs in with Play Games again.
  await section(page).locator('button', { hasText: 'Sign in with Google' }).click();
  await expect(accountLine(page)).toHaveText('Signed in as g@example.com');
  expect(await signedOutFlag(page)).toBeNull();
});

test('a session the server ended (401) doesn\'t stop the next load signing in with Play Games', async ({ page, baseURL }) => {
  const s = stubServer();
  await routeServer(page, s);
  const gone = { token: 'token-ended', expiresAt: Date.now() + 86400000, user: { id: 'user-p', email: 'p@example.com' } };
  await open(page, baseURL, { session: gone });
  await expect(section(page)).toHaveText(SIGNED_OUT_TEXT, { useInnerText: true });
  expect(await appCalls(page, 'playSignIn')).toEqual([]);
  expect(await signedOutFlag(page)).toBeNull();

  await page.reload();
  await expect(accountLine(page)).toHaveText('Signed in as p@example.com');
  expect(await appCalls(page, 'playSignIn')).toEqual([{ interactive: false }]);
});

test('deleting the account stops the next load signing in with Play Games', async ({ page, baseURL }) => {
  const s = stubServer();
  await routeServer(page, s);
  await open(page, baseURL);
  await expect(accountLine(page)).toHaveText('Signed in as p@example.com');
  await synced(page);

  page.once('dialog', d => d.accept());
  await section(page).locator('button', { hasText: 'Delete account' }).click();
  await expect(section(page).locator('.account-message')).toHaveText('Account deleted.');
  expect(s.users.has('user-p')).toBe(false);
  expect(await signedOutFlag(page)).toBe('1');

  await page.reload();
  await page.evaluate(() => PiAccount.ready);
  await expect(section(page)).toHaveText(SIGNED_OUT_TEXT, { useInnerText: true });
  expect(await appCalls(page, 'playSignIn')).toEqual([]);
  expect(s.sent('POST', '/v1/auth/play')).toHaveLength(1);
});
