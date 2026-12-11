const { test, expect } = require('@playwright/test');

// The Play Games sign-in at load (account.js signInWithPlayGames) and the
// Account section's part in it (account-section.js), inside the Android app. A fake
// `PiApp` answers as PageBridge.kt does, and keeps the session in this
// origin's localStorage so it lasts across reloads, as the app's does. The
// server is a stub routed on this origin under /api, which the fake
// platform() gives as the server (no dev setup).

const API = '/api';
const SESSION_KEY = 'test-app-session';
const SIGNED_OUT_KEY = 'pi-signed-out';
const PLAY_CODE = { result: { code: 'play-code-1' } };
const NOT_SIGNED_IN = { error: 'Not signed in to Google Play Games on this phone', code: 'not-signed-in' };
const GOOGLE_TOKEN = { result: { idToken: 'google:g@example.com' } };
const GOOGLE_CANCELLED = { error: 'Sign-in cancelled', code: 'cancelled' };
const GOOGLE_FAILED = { error: 'Google sign-in failed', code: 'failed' };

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
    hooks: [],          // async (request) => an answer {status, body, headers} to send instead, or nothing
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
    const answer = (status, body, headers = {}) => route.fulfill({
      status, headers, contentType: 'application/json', body: body === undefined ? '' : JSON.stringify(body),
    }).catch(() => {});
    for (const hook of s.hooks) {
      const out = await hook(r);
      if (out === 'abort') return route.abort().catch(() => {});
      if (out) return answer(out.status, out.body, out.headers);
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
// play is 'absent'. playSignIn at load ({interactive: false}) answers with
// playAnswer ({result} or {error, code}), or, with holdPlay, waits until the
// test calls window.answerPlay(answer); from the Sign in with Google Play
// Games button ({interactive: true}) it answers with buttonAnswer. signIn
// (Sign in with Google) answers with googleAnswer, or, with holdGoogle,
// waits until the test calls window.answerGoogle(answer).
async function fakeApp(page, baseURL, {
  play = true, playAnswer = PLAY_CODE, holdPlay = false, buttonAnswer = PLAY_CODE,
  googleAnswer = GOOGLE_TOKEN, holdGoogle = false,
} = {}) {
  await page.addInitScript(({ apiBase, play, playAnswer, holdPlay, buttonAnswer, googleAnswer, holdGoogle, SESSION_KEY }) => {
    window.appCalls = [];
    window.answerPlay = null;
    window.answerGoogle = null;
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
            if (msg.args.interactive) return reply(msg.id, buttonAnswer);
            if (holdPlay) { window.answerPlay = answer => reply(msg.id, answer); return undefined; }
            return reply(msg.id, playAnswer);
          case 'signIn':
            if (holdGoogle) { window.answerGoogle = answer => reply(msg.id, answer); return undefined; }
            return reply(msg.id, googleAnswer);
          default:
            return reply(msg.id, { result: true });
        }
      },
    };
  }, { apiBase: baseURL + API, play, playAnswer, holdPlay, buttonAnswer, googleAnswer, holdGoogle, SESSION_KEY });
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

// The console lines account.js writes about the Play Games sign-in, and any
// error the page throws.
function watch(page) {
  const seen = { lines: [], errors: [] };
  page.on('console', m => { if (m.text().startsWith('Play Games sign-in')) seen.lines.push(`${m.type()}: ${m.text()}`); });
  page.on('pageerror', e => seen.errors.push(e.message));
  return seen;
}

const appCalls = (page, method) => page.evaluate(m => window.appCalls.filter(c => c.method === m).map(c => c.args), method);
const section = page => page.locator('#account-section');
const button = (page, name) => section(page).getByRole('button', { name, exact: true });
const googleButton = page => button(page, 'Sign in with Google');
const playButton = page => button(page, 'Sign in with Google Play Games');
// The runs History lists.
const listedRuns = page => page.locator('#runs-table tbody tr');
const accountLine = page => page.locator('#account-section .account-line');
const signedOutFlag = page => page.evaluate(k => localStorage.getItem(k), SIGNED_OUT_KEY);
const message = page => section(page).locator('.account-message');
// The filled buttons in the Account section; there should be one.
const primaryButtons = page => section(page).locator('button.primary');

async function synced(page) {
  await expect.poll(() => page.evaluate(() => PiSync.status.lastSyncAt)).not.toBeNull();
  await page.evaluate(() => PiSync.idle());
}

function localRuns(page) {
  return page.evaluate(async () => (await RunStore.summaries())
    .map(r => ({ id: r.id, owner: r.owner, synced: !!r.syncedAt }))
    .sort((a, b) => a.id.localeCompare(b.id)));
}

// What the Account section shows when no one is signed in: in an app built
// with Play Games, and in one built without it or outside the app.
const SIGNED_OUT_NOTE = 'Sign in to back up your runs and see them on your other devices.';
// With both buttons, which can lead to two accounts.
const SIGNED_OUT_PLAY_NOTE = 'Sign in to back up your runs. To see them on another device, sign in the same way there.';
const SIGNED_OUT_PLAY_TEXT = `Account\n${SIGNED_OUT_PLAY_NOTE}\nSign in with Google\nSign in with Google Play Games`;
const SIGNED_OUT_TEXT = `Account\n${SIGNED_OUT_NOTE}\nSign in with Google`;
// The message after Sign out for an account with no email.
const NO_EMAIL_SIGNED_OUT = 'Signed out. Sign in with Google Play Games to see the runs in your account.';

// Which button is filled (the primary action): exactly one. The buttons'
// order (SIGNED_OUT_PLAY_TEXT) is the same whichever it is. With both
// buttons, Sign in with Google is filled only when pi-signed-out is '1'.
async function expectPrimary(page, name) {
  await expect(primaryButtons(page)).toHaveCount(1);
  await expect(primaryButtons(page)).toHaveText(name);
}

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
  await expect(section(page)).toHaveText(SIGNED_OUT_PLAY_TEXT, { useInnerText: true });
  await expectPrimary(page, 'Sign in with Google');
  expect(await appCalls(page, 'playSignIn')).toEqual([]);
  await page.evaluate(k => localStorage.removeItem(k), SIGNED_OUT_KEY);

  // Built without Play Games: platform() reports play false, or leaves it out.
  // Only Sign in with Google is offered.
  for (const play of [false, 'absent']) {
    const other = await page.context().newPage();
    await routeServer(other, s);
    await fakeApp(other, baseURL, { play });
    await other.goto('/stats.html');
    await other.evaluate(() => PiAccount.ready);
    await expect(section(other)).toHaveText(SIGNED_OUT_TEXT, { useInnerText: true });
    await expectPrimary(other, 'Sign in with Google');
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
  await expectPrimary(page, 'Sign in with Google');
  await page.goto('/');
  await page.evaluate(() => PiAccount.ready);
  expect(s.requests).toEqual([]);
  expect(seen).toEqual({ lines: [], errors: [] });
});

// The app's answers, as PlayGamesSignIn.kt words them. detail is the short
// technical name the page shows for failed (see app-bridge.js).
const APP_NOT_CONFIGURED = { error: 'Google Play Games sign-in is not set up in this build of the app', code: 'not-configured' };
const APP_CANCELLED = { error: 'Google Play Games sign-in cancelled', code: 'cancelled', detail: 'CANCELED' };
const APP_FAILED = { error: 'Google Play Games sign-in failed (task cancelled)', code: 'failed', detail: 'CancellationException' };
const APP_NETWORK_ERROR = { error: 'Google Play Games sign-in failed (NETWORK_ERROR)', code: 'failed', detail: 'NETWORK_ERROR' };
// No detail: an empty auth code, or an app from before detail was added.
const APP_NO_CODE = { error: 'Google Play Games sign-in failed (no authorization code)', code: 'failed' };

const FAILURES = [
  { name: 'the app answers not-configured', app: { playAnswer: APP_NOT_CONFIGURED }, line: 'not-configured' },
  { name: 'the app answers not-signed-in', app: { playAnswer: NOT_SIGNED_IN }, line: 'not-signed-in' },
  { name: 'the app answers cancelled', app: { playAnswer: APP_CANCELLED }, line: 'cancelled' },
  { name: 'the app answers failed', app: { playAnswer: APP_FAILED }, line: 'failed' },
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
    await expect(section(page)).toHaveText(SIGNED_OUT_PLAY_TEXT, { useInnerText: true });
    await expectPrimary(page, 'Sign in with Google Play Games');
    await expect(googleButton(page)).toBeEnabled();
    await expect(playButton(page)).toBeEnabled();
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

  await googleButton(page).click();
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

  await googleButton(page).click();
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

test('a Google sign-in made on another page while the server has the Play Games code is kept', async ({ page, baseURL }) => {
  const s = stubServer();
  const g = gate();
  s.hooks.push(async r => { if (r.path === '/v1/auth/play' && g.held++ === 0) await g.opened; });
  await routeServer(page, s);
  const seen = watch(page);
  await open(page, baseURL, { url: '/index.html' });
  await expect.poll(() => g.held).toBe(1);
  // This page was left for History, where the user signed in with Google, and
  // is shown again before it has read the stored session.
  const google = s.signIn('user-g', 'g@example.com');
  await page.evaluate(([k, v]) => localStorage.setItem(k, JSON.stringify(v)), [SESSION_KEY, google]);
  g.release();
  await expect.poll(() => seen.lines).toEqual(['info: Play Games sign-in not used: another sign-in started first']);
  await expect.poll(() => s.sent('POST', '/v1/auth/logout').map(r => r.uid)).toEqual(['user-p']);
  expect(await page.evaluate(k => JSON.parse(localStorage.getItem(k)).user.id, SESSION_KEY)).toBe('user-g');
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
  await expect(section(page).locator('.account-message')).toHaveText('Signed out. Sign in with Google to see the runs in your account.');
  expect(await signedOutFlag(page)).toBe('1');

  await page.reload();
  await page.evaluate(() => PiAccount.ready);
  await expect(section(page)).toHaveText(SIGNED_OUT_PLAY_TEXT, { useInnerText: true });
  await expectPrimary(page, 'Sign in with Google');
  expect(await appCalls(page, 'playSignIn')).toEqual([]);
  expect(s.sent('POST', '/v1/auth/play')).toHaveLength(1);

  // A sign-in removes the flag, so a later load (signed out by the server,
  // not by the user) signs in with Play Games again.
  await googleButton(page).click();
  await expect(accountLine(page)).toHaveText('Signed in as g@example.com');
  expect(await signedOutFlag(page)).toBeNull();
});

test('a session the server ended (401) doesn\'t stop the next load signing in with Play Games', async ({ page, baseURL }) => {
  const s = stubServer();
  await routeServer(page, s);
  const gone = { token: 'token-ended', expiresAt: Date.now() + 86400000, user: { id: 'user-p', email: 'p@example.com' } };
  await open(page, baseURL, { session: gone });
  await expect(section(page)).toHaveText(SIGNED_OUT_PLAY_TEXT, { useInnerText: true });
  await expectPrimary(page, 'Sign in with Google Play Games');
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
  await expect(section(page)).toHaveText(SIGNED_OUT_PLAY_TEXT, { useInnerText: true });
  expect(await appCalls(page, 'playSignIn')).toEqual([]);
  expect(s.sent('POST', '/v1/auth/play')).toHaveLength(1);
});

// Which button is filled when pi-signed-out is unset: Sign in with Google
// Play Games, which signs in to an account with or without an email.

test('nothing remembered: Sign in with Google Play Games is filled, stays filled after either sign-in fails, and signs in', async ({ page, baseURL }) => {
  const s = stubServer();
  await routeServer(page, s);
  const seen = watch(page);
  await open(page, baseURL, {
    runs: [localRun('d-1', null)],
    app: { playAnswer: { ...NOT_SIGNED_IN, detail: 'SIGN_IN_REQUIRED' }, googleAnswer: GOOGLE_FAILED },
  });
  await expect.poll(() => seen.lines.length).toBe(1);
  expect(await signedOutFlag(page)).toBeNull();
  await expect(section(page)).toHaveText(SIGNED_OUT_PLAY_TEXT, { useInnerText: true });
  await expectPrimary(page, 'Sign in with Google Play Games');

  // Sign in with Google fails.
  await googleButton(page).click();
  const googleFailed = 'Couldn\'t sign in: Google sign-in failed';
  await expect(section(page)).toHaveText(`${SIGNED_OUT_PLAY_TEXT}\n${googleFailed}`, { useInnerText: true });
  await expectPrimary(page, 'Sign in with Google Play Games');

  // Sign in with Google Play Games fails once, then signs in. The app is
  // asked for the sign-in with Play Games' own screens (interactive).
  s.hooks.push(r => (r.path === '/v1/auth/play' ? 'abort' : undefined));
  await playButton(page).click();
  const playFailed = 'Couldn\'t sign in with Google Play Games: No connection to the Pi Checker server.';
  await expect(section(page)).toHaveText(`${SIGNED_OUT_PLAY_TEXT}\n${playFailed}`, { useInnerText: true });
  await expectPrimary(page, 'Sign in with Google Play Games');
  s.hooks.length = 0;
  await playButton(page).click();
  await expect(accountLine(page)).toHaveText('Signed in as p@example.com');
  await expect(message(page)).toHaveText('Added 1 run from this device to your account.');
  expect(await appCalls(page, 'playSignIn')).toEqual([{ interactive: false }, { interactive: true }, { interactive: true }]);
  expect(seen.lines).toHaveLength(1);
  expect(seen.errors).toEqual([]);
});

// Sign in with Google Play Games, for a user signed out on this device.

test('an account with no email: after Sign out, Sign in with Google Play Games is the filled button and signs in to it again', async ({ page, baseURL }) => {
  const s = stubServer();
  s.player = { id: 'user-p', email: null };
  await routeServer(page, s);
  const seen = watch(page);
  await open(page, baseURL, { runs: [localRun('d-1', null)] });
  await expect(accountLine(page)).toHaveText('Signed in with Google Play Games');
  await synced(page);
  await expect(listedRuns(page)).toHaveCount(1);

  // The message names the button that signs in to this account, and that
  // button is now the filled one. The order stays.
  await button(page, 'Sign out').click();
  await expect(message(page)).toHaveText(NO_EMAIL_SIGNED_OUT);
  await expect(section(page)).toHaveText(`${SIGNED_OUT_PLAY_TEXT}\n${NO_EMAIL_SIGNED_OUT}`, { useInnerText: true });
  await expectPrimary(page, 'Sign in with Google Play Games');
  expect(await signedOutFlag(page)).toBe('play');

  // The next load makes no attempt at load, and keeps the fill (on a
  // restored phone this is all the player sees). A run made while signed
  // out joins the account at the next sign-in.
  await page.reload();
  await page.evaluate(() => PiAccount.ready);
  await expect(section(page)).toHaveText(SIGNED_OUT_PLAY_TEXT, { useInnerText: true });
  await expectPrimary(page, 'Sign in with Google Play Games');
  expect(await appCalls(page, 'playSignIn')).toEqual([]);
  await page.evaluate(r => RunStore.put(r), localRun('d-2', null));

  await playButton(page).click();
  await expect(accountLine(page)).toHaveText('Signed in with Google Play Games');
  await expect(message(page)).toHaveText('Added 1 run from this device to your account.');
  expect(await appCalls(page, 'playSignIn')).toEqual([{ interactive: true }]);
  expect(s.sent('POST', '/v1/auth/play').map(r => JSON.parse(r.body))).toEqual([{ code: 'play-code-1' }, { code: 'play-code-1' }]);
  expect(await page.evaluate(() => PiAccount.userId())).toBe('user-p');
  expect(await signedOutFlag(page)).toBeNull();
  await synced(page);
  await expect(listedRuns(page)).toHaveCount(2);
  expect(s.storedIds('user-p')).toEqual(['d-1', 'd-2']);
  expect(seen).toEqual({ lines: [], errors: [] });
});

test('after Sign out of an account with an email, or Delete account, Sign in with Google is the filled button', async ({ page, baseURL }) => {
  const s = stubServer();
  await routeServer(page, s);
  await open(page, baseURL);
  await expect(accountLine(page)).toHaveText('Signed in as p@example.com');
  await synced(page);
  await button(page, 'Sign out').click();
  await expect(message(page)).toHaveText('Signed out. Sign in with Google to see the runs in your account.');
  expect(await signedOutFlag(page)).toBe('1');
  await expect(section(page)).toHaveText(`${SIGNED_OUT_PLAY_TEXT}\nSigned out. Sign in with Google to see the runs in your account.`, { useInnerText: true });
  await expectPrimary(page, 'Sign in with Google');

  // An account with no email, deleted: there is no account to go back to.
  s.player = { id: 'user-q', email: null };
  await playButton(page).click();
  await expect(accountLine(page)).toHaveText('Signed in with Google Play Games');
  await synced(page);
  page.once('dialog', d => d.accept());
  await section(page).locator('button', { hasText: 'Delete account' }).click();
  await expect(message(page)).toHaveText('Account deleted.');
  expect(await signedOutFlag(page)).toBe('1');
  await expect(section(page)).toHaveText(`${SIGNED_OUT_PLAY_TEXT}\nAccount deleted.`, { useInnerText: true });
  await expectPrimary(page, 'Sign in with Google');
});

test('pi-signed-out \'play\' stops the sign-in at load; without Play Games in the build, only Sign in with Google shows', async ({ page, baseURL }) => {
  const s = stubServer();
  await routeServer(page, s);
  const seen = watch(page);
  await open(page, baseURL, { storage: { [SIGNED_OUT_KEY]: 'play' } });
  await expect(section(page)).toHaveText(SIGNED_OUT_PLAY_TEXT, { useInnerText: true });
  await expectPrimary(page, 'Sign in with Google Play Games');
  await page.waitForTimeout(200);
  expect(await appCalls(page, 'playSignIn')).toEqual([]);

  // Sign in with Google clears the flag. After Sign out of that account,
  // which has an email, Sign in with Google is the filled one, and Sign in
  // with Google Play Games is still there.
  await googleButton(page).click();
  await expect(accountLine(page)).toHaveText('Signed in as g@example.com');
  expect(await signedOutFlag(page)).toBeNull();
  await button(page, 'Sign out').click();
  await expect(section(page)).toHaveText(`${SIGNED_OUT_PLAY_TEXT}\nSigned out. Sign in with Google to see the runs in your account.`, { useInnerText: true });
  await expectPrimary(page, 'Sign in with Google');

  for (const play of [false, 'absent']) {
    const other = await page.context().newPage();
    await routeServer(other, s);
    await fakeApp(other, baseURL, { play });
    await other.goto('/stats.html');
    await other.evaluate(k => localStorage.setItem(k, 'play'), SIGNED_OUT_KEY);
    await other.reload();
    await other.evaluate(() => PiAccount.ready);
    await expect(section(other)).toHaveText(SIGNED_OUT_TEXT, { useInnerText: true });
    await expectPrimary(other, 'Sign in with Google');
    expect(await appCalls(other, 'playSignIn'), `play: ${play}`).toEqual([]);
    await other.close();
  }
  expect(s.sent('POST', '/v1/auth/play')).toEqual([]);
  expect(seen).toEqual({ lines: [], errors: [] });
});

test('an account with no email, in a build without Play Games: Sign out says only "Signed out."', async ({ page, baseURL }) => {
  const s = stubServer();
  await routeServer(page, s);
  const p = s.signIn('user-p', null);
  await open(page, baseURL, { session: p, app: { play: false } });
  await expect(accountLine(page)).toHaveText('Signed in with Google Play Games');
  await synced(page);

  await button(page, 'Sign out').click();
  await expect(section(page)).toHaveText(`${SIGNED_OUT_TEXT}\nSigned out.`, { useInnerText: true });
  await expectPrimary(page, 'Sign in with Google');
  expect(await appCalls(page, 'playSignIn')).toEqual([]);
});

// What the Account section says when Sign in with Google Play Games fails:
// "Couldn't sign in with Google Play Games: " and the reason, in the error
// colour. The reason comes from the error's code, the app's detail and the
// server's status, not from the app's or the server's own message, which go
// to the console.
const PLAY_FAILED = 'Couldn\'t sign in with Google Play Games: ';
const PLAY_NOT_SIGNED_IN = 'Google Play services error (SIGN_IN_REQUIRED). Try again.';
const RATE_LIMITED = 'Too many attempts from this network. ';
const BUTTON_FAILURES = [
  { name: 'the app answers failed with a detail', app: { buttonAnswer: APP_NETWORK_ERROR }, posts: 0, reason: 'Google Play services error (NETWORK_ERROR). Try again.' },
  { name: 'the app answers failed with no detail', app: { buttonAnswer: APP_NO_CODE }, posts: 0, reason: 'Google Play services error. Try again.' },
  { name: 'the app answers not-signed-in', app: { buttonAnswer: { ...NOT_SIGNED_IN, detail: 'SIGN_IN_REQUIRED' } }, posts: 0, reason: PLAY_NOT_SIGNED_IN },
  { name: 'the app answers with a code this page doesn\'t know', app: { buttonAnswer: { error: 'Unknown method', code: 'unknown-method' } }, posts: 0, reason: 'Unexpected error (unknown-method).' },
  { name: 'the server answers 401', server: { status: 401, body: { error: 'Play Games sign-in failed: Google refused the sign-in code. Sign in again.' } }, posts: 1, reason: 'Google rejected the sign-in. Try again.' },
  { name: 'the server answers 403', server: { status: 403, body: { error: 'Email address not verified.' } }, posts: 1, reason: 'Your Google Account email isn\'t verified. Verify it with Google, then try again.' },
  { name: 'the server answers 429 with Retry-After: 7', server: { status: 429, body: { error: 'Too many requests. Try again in 7 seconds.' }, headers: { 'Retry-After': '7' } }, posts: 1, reason: RATE_LIMITED + 'Try again in 7 seconds.' },
  { name: 'the server answers 429 with Retry-After: 1', server: { status: 429, body: { error: 'Too many requests. Try again in 1 seconds.' }, headers: { 'Retry-After': '1' } }, posts: 1, reason: RATE_LIMITED + 'Try again in 1 second.' },
  { name: 'the server answers 429 with Retry-After: 0', server: { status: 429, body: { error: 'Too many requests.' }, headers: { 'Retry-After': '0' } }, posts: 1, reason: RATE_LIMITED + 'Try again in 1 second.' },
  { name: 'the proxy answers 429 with no Retry-After', server: { status: 429 }, posts: 1, reason: RATE_LIMITED + 'Try again later.' },
  { name: 'the server answers 502', server: { status: 502, body: { error: 'Play Games sign-in failed: the server could not reach Google. Try again later.' } }, posts: 1, reason: 'The Pi Checker server got no valid reply from Google. Try again later.' },
  { name: 'the proxy answers 502 with no body', server: { status: 502 }, posts: 1, reason: 'Pi Checker server error (HTTP 502).' },
  { name: 'the proxy answers 503 with no body', server: { status: 503 }, posts: 1, reason: 'Pi Checker server error (HTTP 503).' },
  { name: 'the server answers 503 for another reason', server: { status: 503, body: { error: 'Down for maintenance.' } }, posts: 1, reason: 'Pi Checker server error (HTTP 503).' },
  { name: 'the server answers 500', server: { status: 500, body: { error: 'Internal error.' } }, posts: 1, reason: 'Pi Checker server error (HTTP 500).' },
  { name: 'the server can\'t be reached', server: 'abort', posts: 1, reason: 'No connection to the Pi Checker server.' },
];

// Console warnings about Sign in with Google Play Games.
function warnings(page) {
  const lines = [];
  page.on('console', m => { if (m.text().startsWith('Sign in with Google Play Games')) lines.push(`${m.type()}: ${m.text()}`); });
  return lines;
}

for (const f of BUTTON_FAILURES) {
  test(`Sign in with Google Play Games, when ${f.name}: the message says why, and the page stays signed out`, async ({ page, baseURL }) => {
    const s = stubServer();
    if (f.server) s.hooks.push(async r => (r.path === '/v1/auth/play' ? f.server : undefined));
    await routeServer(page, s);
    const seen = watch(page);
    const warned = warnings(page);
    await open(page, baseURL, { runs: [localRun('d-1', null)], storage: { [SIGNED_OUT_KEY]: '1' }, app: f.app });

    await playButton(page).click();
    const text = PLAY_FAILED + f.reason;
    await expect(message(page)).toHaveText(text);
    await expect(message(page)).toHaveClass('account-message account-error');
    await expect(section(page)).toHaveText(`${SIGNED_OUT_PLAY_TEXT}\n${text}`, { useInnerText: true });
    await expectPrimary(page, 'Sign in with Google');
    await expect(playButton(page)).toBeEnabled();
    await expect(googleButton(page)).toBeEnabled();
    expect(await appCalls(page, 'playSignIn')).toEqual([{ interactive: true }]);
    expect(s.sent('POST', '/v1/auth/play')).toHaveLength(f.posts);
    expect(await page.evaluate(() => PiAccount.session())).toBeNull();
    expect(await localRuns(page)).toEqual([{ id: 'd-1', owner: null, synced: false }]);
    expect(await signedOutFlag(page)).toBe('1');
    expect(seen).toEqual({ lines: [], errors: [] });
    // The app's or the server's own text goes to the console.
    const own = f.app ? f.app.buttonAnswer.error : (f.server.body && f.server.body.error);
    expect(warned).toHaveLength(1);
    if (own) expect(warned[0]).toContain(own);
  });
}

// Play Games sign-in isn't set up (in the app, or on the server): the
// message says so, and the button stays, still filled after an account
// with no email signed out (pi-signed-out 'play'): for that account it is
// the only way back in.
const NOT_SET_UP = [
  { name: 'the app answers not-configured', app: { buttonAnswer: APP_NOT_CONFIGURED }, posts: 0, reason: 'This version of Pi Checker isn\'t set up for Google Play Games.' },
  { name: 'the server answers 503 not-configured', server: { status: 503, body: { error: 'Play Games sign-in is not set up on this server.', code: 'not-configured' } }, posts: 1, reason: 'The Pi Checker server isn\'t set up for Google Play Games.' },
];

for (const f of NOT_SET_UP) {
  test(`Sign in with Google Play Games, when ${f.name}: the message says so and the button stays`, async ({ page, baseURL }) => {
    const s = stubServer();
    if (f.server) s.hooks.push(async r => (r.path === '/v1/auth/play' ? f.server : undefined));
    await routeServer(page, s);
    const seen = watch(page);
    const warned = warnings(page);
    await open(page, baseURL, { storage: { [SIGNED_OUT_KEY]: 'play' }, app: f.app });
    await expectPrimary(page, 'Sign in with Google Play Games');

    await playButton(page).click();
    const text = PLAY_FAILED + f.reason;
    await expect(message(page)).toHaveText(text);
    await expect(message(page)).toHaveClass('account-message account-error');
    await expect(section(page)).toHaveText(`${SIGNED_OUT_PLAY_TEXT}\n${text}`, { useInnerText: true });
    await expect(playButton(page)).toHaveCount(1);
    await expectPrimary(page, 'Sign in with Google Play Games');
    expect(s.sent('POST', '/v1/auth/play')).toHaveLength(f.posts);
    expect(await signedOutFlag(page)).toBe('play');
    expect(warned).toHaveLength(1);
    expect(seen).toEqual({ lines: [], errors: [] });

    await page.reload();
    await page.evaluate(() => PiAccount.ready);
    await expect(section(page)).toHaveText(SIGNED_OUT_PLAY_TEXT, { useInnerText: true });
    await expectPrimary(page, 'Sign in with Google Play Games');
  });
}

test('Sign in with Google Play Games, when the server doesn\'t answer for 30 s: the message says so', async ({ page, baseURL }) => {
  const s = stubServer();
  s.hooks.push(r => (r.path === '/v1/auth/play' ? new Promise(() => {}) : undefined));
  await routeServer(page, s);
  await page.clock.install();
  await open(page, baseURL, { storage: { [SIGNED_OUT_KEY]: '1' } });
  await playButton(page).click();
  await expect.poll(() => s.sent('POST', '/v1/auth/play').length).toBe(1);
  await page.clock.fastForward(31000);
  const text = PLAY_FAILED + 'The Pi Checker server didn\'t respond within 30 seconds. Try again.';
  await expect(message(page)).toHaveText(text);
  await expect(playButton(page)).toBeEnabled();
  expect(await page.evaluate(() => PiAccount.session())).toBeNull();
});

// Failures ("Couldn't ...", from any action, Sync now included) are in the
// error colour (--wrong); status messages are in the body colour (--fg).
const COLOURS = {
  light: { wrong: 'rgb(220, 38, 38)', fg: 'rgb(26, 26, 26)' },
  dark: { wrong: 'rgb(248, 113, 113)', fg: 'rgb(231, 234, 239)' },
};
for (const theme of ['light', 'dark']) {
  test.describe(`message colours, ${theme} theme`, () => {
    test.use({ locale: 'en-US', colorScheme: theme });
    test('failures in the error colour, status messages in the body colour; Last sync in hours without a leading zero', async ({ page, baseURL }) => {
      const s = stubServer();
      await routeServer(page, s);
      await page.addInitScript(t => localStorage.setItem('pi-theme', t), theme);
      await open(page, baseURL, { runs: [localRun('d-1', null)], app: { buttonAnswer: APP_NETWORK_ERROR } });
      await expect(accountLine(page)).toHaveText('Signed in as p@example.com');
      await synced(page);
      const status = section(page).locator('.sync-status');
      await expect(status).toHaveText(/^All runs backed up\. Last sync (1[0-2]|[1-9]):[0-5]\d\s[AP]M\.$/);
      await expect(status.locator('.account-error')).toHaveCount(0);

      // Sync now fails: the failure is in the error colour, the rest of the
      // line keeps the note colour.
      s.hooks.push(r => (r.path === '/v1/me' ? 'abort' : undefined));
      await button(page, 'Sync now').click();
      await expect(status).toHaveText('Couldn\'t sync: No connection to the server.');
      await expect(status.locator('.account-error')).toHaveText('Couldn\'t sync: No connection to the server.');
      await expect(status.locator('.account-error')).toHaveCSS('color', COLOURS[theme].wrong);
      s.hooks.length = 0;

      await button(page, 'Sign out').click();
      await expect(message(page)).toHaveText('Signed out. Sign in with Google to see the runs in your account.');
      await expect(message(page)).toHaveCSS('color', COLOURS[theme].fg);

      await playButton(page).click();
      await expect(message(page)).toHaveText(PLAY_FAILED + 'Google Play services error (NETWORK_ERROR). Try again.');
      await expect(message(page)).toHaveCSS('color', COLOURS[theme].wrong);
    });
  });
}

test('Sign in with Google Play Games, when the player closes Play Games\' screens: no message', async ({ page, baseURL }) => {
  const s = stubServer();
  await routeServer(page, s);
  const seen = watch(page);
  await open(page, baseURL, { storage: { [SIGNED_OUT_KEY]: 'play' }, app: { buttonAnswer: APP_CANCELLED } });
  await playButton(page).click();
  await expect.poll(() => appCalls(page, 'playSignIn')).toEqual([{ interactive: true }]);
  await expect(playButton(page)).toBeEnabled();
  await page.waitForTimeout(200);
  await expect(section(page)).toHaveText(SIGNED_OUT_PLAY_TEXT, { useInnerText: true });
  await expect(message(page)).toHaveCount(0);
  expect(s.sent('POST', '/v1/auth/play')).toEqual([]);
  expect(seen).toEqual({ lines: [], errors: [] });
});

// A sign-in press that fails while the Play Games sign-in at load is still
// running leaves a message; when the sign-in at load then succeeds, the
// message goes, since it was about the signed-out page.
for (const which of ['Sign in with Google', 'Sign in with Google Play Games']) {
  test(`${which} fails while the sign-in at load is running; when that succeeds, the failure message goes`, async ({ page, baseURL }) => {
    const s = stubServer();
    const g = gate();
    s.hooks.push(async r => { if (r.path === '/v1/auth/play' && g.held++ === 0) await g.opened; });
    await routeServer(page, s);
    const seen = watch(page);
    await open(page, baseURL, { app: { googleAnswer: GOOGLE_FAILED, buttonAnswer: APP_FAILED } });
    await expect.poll(() => g.held).toBe(1);

    await button(page, which).click();
    const failed = which === 'Sign in with Google'
      ? 'Couldn\'t sign in: Google sign-in failed'
      : PLAY_FAILED + 'Google Play services error (CancellationException). Try again.';
    await expect(message(page)).toHaveText(failed);
    await expect(button(page, which)).toBeEnabled();
    g.release();

    await expect(accountLine(page)).toHaveText('Signed in as p@example.com');
    await expect(message(page)).toHaveCount(0);
    await synced(page);
    await expect(message(page)).toHaveCount(0);
    expect(seen).toEqual({ lines: [], errors: [] });
  });
}

// Item B: a Sign in with Google press during the Play Games sign-in at load
// wins only if it ends with a session.

test('Sign in with Google cancelled while the app\'s playSignIn is pending: the Play Games sign-in goes ahead', async ({ page, baseURL }) => {
  const s = stubServer();
  await routeServer(page, s);
  const seen = watch(page);
  await open(page, baseURL, { runs: [localRun('d-1', null)], app: { holdPlay: true, googleAnswer: GOOGLE_CANCELLED } });
  await expect.poll(() => page.evaluate(() => typeof window.answerPlay)).toBe('function');

  await googleButton(page).click();
  await expect.poll(() => appCalls(page, 'signIn')).toHaveLength(1);
  await expect(googleButton(page)).toBeEnabled();
  await page.evaluate(a => window.answerPlay(a), PLAY_CODE);

  await expect(accountLine(page)).toHaveText('Signed in as p@example.com');
  await synced(page);
  expect(s.sent('POST', '/v1/auth/play')).toHaveLength(1);
  expect(await localRuns(page)).toEqual([{ id: 'd-1', owner: 'user-p', synced: true }]);
  expect(seen).toEqual({ lines: [], errors: [] });
});

for (const outcome of ['cancelled', 'signed in']) {
  test(`Sign in with Google still open when the Play Games code arrives, then ${outcome}: the Play Games sign-in waits for it`, async ({ page, baseURL }) => {
    const s = stubServer();
    await routeServer(page, s);
    const seen = watch(page);
    await open(page, baseURL, { app: { holdPlay: true, holdGoogle: true } });
    await expect.poll(() => page.evaluate(() => typeof window.answerPlay)).toBe('function');

    await googleButton(page).click();
    await expect.poll(() => page.evaluate(() => typeof window.answerGoogle)).toBe('function');
    await page.evaluate(a => window.answerPlay(a), PLAY_CODE);
    await page.waitForTimeout(200);
    // The code waits for Sign in with Google to end.
    expect(s.sent('POST', '/v1/auth/play')).toEqual([]);
    expect(await page.evaluate(() => PiAccount.session())).toBeNull();

    await page.evaluate(a => window.answerGoogle(a), outcome === 'cancelled' ? GOOGLE_CANCELLED : GOOGLE_TOKEN);
    if (outcome === 'cancelled') {
      await expect(accountLine(page)).toHaveText('Signed in as p@example.com');
      await synced(page);
      expect(s.sent('POST', '/v1/auth/play')).toHaveLength(1);
      expect(seen).toEqual({ lines: [], errors: [] });
    } else {
      await expect(accountLine(page)).toHaveText('Signed in as g@example.com');
      await expect.poll(() => seen.lines).toEqual(['info: Play Games sign-in not used: another sign-in started first']);
      await synced(page);
      expect(s.sent('POST', '/v1/auth/play')).toEqual([]);
      expect(await page.evaluate(() => PiAccount.userId())).toBe('user-g');
      expect(seen.errors).toEqual([]);
    }
  });
}

test('Sign in with Google cancelled while the server has the Play Games code: the Play Games session is kept', async ({ page, baseURL }) => {
  const s = stubServer();
  const g = gate();
  s.hooks.push(async r => { if (r.path === '/v1/auth/play' && g.held++ === 0) await g.opened; });
  await routeServer(page, s);
  const seen = watch(page);
  await open(page, baseURL, { app: { googleAnswer: GOOGLE_CANCELLED } });
  await expect.poll(() => g.held).toBe(1);

  await googleButton(page).click();
  await expect.poll(() => appCalls(page, 'signIn')).toHaveLength(1);
  await expect(googleButton(page)).toBeEnabled();
  g.release();

  await expect(accountLine(page)).toHaveText('Signed in as p@example.com');
  await synced(page);
  expect(s.sent('POST', '/v1/auth/logout')).toEqual([]);
  expect([...s.tokens.values()]).toEqual(['user-p']);
  expect(await page.evaluate(() => PiAccount.userId())).toBe('user-p');
  expect(seen).toEqual({ lines: [], errors: [] });
});

test('Sign in with Google, then Sign out, while the app\'s playSignIn is pending: the page stays signed out', async ({ page, baseURL }) => {
  const s = stubServer();
  await routeServer(page, s);
  const seen = watch(page);
  await open(page, baseURL, { app: { holdPlay: true } });
  await expect.poll(() => page.evaluate(() => typeof window.answerPlay)).toBe('function');

  await googleButton(page).click();
  await expect(accountLine(page)).toHaveText('Signed in as g@example.com');
  await button(page, 'Sign out').click();
  await expect(section(page).locator('.account-message')).toHaveText('Signed out. Sign in with Google to see the runs in your account.');
  await page.evaluate(a => window.answerPlay(a), PLAY_CODE);

  await expect.poll(() => seen.lines).toEqual(['info: Play Games sign-in not used: Sign out was pressed meanwhile']);
  expect(s.sent('POST', '/v1/auth/play')).toEqual([]);
  expect(await page.evaluate(() => PiAccount.session())).toBeNull();
  expect(await signedOutFlag(page)).toBe('1');
  expect(seen.errors).toEqual([]);
});

// Item C: History lists the account's runs once the Play Games sign-in at
// load has claimed them, without waiting for the sync to end.

test('History lists the account\'s runs as soon as the Play Games sign-in at load claims them', async ({ page, baseURL }) => {
  const s = stubServer();
  const g = gate();
  s.hooks.push(async r => { if (r.method === 'GET' && r.path === '/v1/me' && g.held++ === 0) await g.opened; });
  await routeServer(page, s);
  const synced1 = Date.now() - 1000;
  await open(page, baseURL, {
    runs: [localRun('s-1', 'user-p', { syncedAt: synced1 }), localRun('s-2', 'user-p', { syncedAt: synced1 }), localRun('d-1', null)],
  });
  await expect(accountLine(page)).toHaveText('Signed in as p@example.com');
  await expect.poll(() => g.held).toBe(1);
  // The sync is still waiting for the server.
  expect(await page.evaluate(() => PiSync.status.running)).toBe(true);
  await expect(listedRuns(page)).toHaveCount(3);

  g.release();
  await synced(page);
  await expect(listedRuns(page)).toHaveCount(3);
});

test('History reads the runs once when it opens signed in', async ({ page, baseURL }) => {
  const s = stubServer();
  await routeServer(page, s);
  // Counts the RunStore.summaries calls that stats.js makes (sync makes its own).
  await page.addInitScript(() => {
    window.historyReads = 0;
    let store;
    Object.defineProperty(window, 'RunStore', {
      configurable: true,
      get() { return store; },
      set(v) {
        const summaries = v.summaries;
        v.summaries = function (...args) {
          if (/\/stats\.js/.test(new Error().stack)) window.historyReads += 1;
          return summaries.apply(this, args);
        };
        store = v;
      },
    });
  });
  const synced1 = Date.now() - 1000;
  const runs = [1, 2, 3, 4, 5].map(i => localRun(`s-${i}`, 'user-p', { syncedAt: synced1 }));
  await open(page, baseURL, { session: s.signIn('user-p', 'p@example.com'), runs });
  await expect(accountLine(page)).toHaveText('Signed in as p@example.com');
  await synced(page);
  await expect(listedRuns(page)).toHaveCount(5);
  await page.waitForTimeout(300);
  expect(await page.evaluate(() => window.historyReads)).toBe(1);
});
