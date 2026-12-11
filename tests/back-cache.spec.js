const { test, expect } = require('@playwright/test');
const fs = require('fs');
const http = require('http');
const path = require('path');

// Pages kept for Back (the back/forward cache). Playwright turns this cache
// off, and the cache doesn't keep pages sent with no-store, as the test
// server sends them. So these tests start their own browser and their own
// server, which also answers as a small pi-checker-server under /api. The
// headless shell has no such cache, hence the channel (the full Chromium).

const DOCS = path.join(__dirname, '..', 'docs');
const TYPES = {
  '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml',
};

let browser, server, origin;
let users; // session token -> user, or null once deleted

function api(req, res, name) {
  const token = (req.headers.authorization || '').replace('Bearer ', '');
  const answer = (status, body) => {
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(body ? JSON.stringify(body) : '');
  };
  let body = '';
  req.on('data', d => { body += d; }).on('end', () => {
    if (name === '/api/v1/auth/dev') {
      const user = { id: 'user-' + users.size, email: JSON.parse(body).email };
      users.set('token-' + users.size, user);
      return answer(200, { token: 'token-' + (users.size - 1), expiresAt: Date.now() + 86400000, user });
    }
    const user = users.get(token);
    if (!user) return answer(401, { error: 'Not signed in.' });
    if (name === '/api/v1/me' && req.method === 'DELETE') { users.set(token, null); return answer(204); }
    if (name === '/api/v1/me') return answer(200, { user, runs: 0, epoch: 'e' });
    if (name === '/api/v1/runs') return answer(200, { runs: [], cursor: 0, more: false, epoch: 'e' });
    return answer(201, {});
  });
}

test.beforeAll(async ({ playwright }) => {
  server = http.createServer((req, res) => {
    const name = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (name.startsWith('/api/')) return api(req, res, name);
    const file = path.join(DOCS, name === '/' ? 'index.html' : path.normalize(name));
    return fs.readFile(file, (err, data) => {
      if (err) { res.writeHead(404); res.end(); return; }
      res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'max-age=600' });
      res.end(data);
    });
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  origin = `http://127.0.0.1:${server.address().port}`;
  browser = await playwright.chromium.launch({ channel: 'chromium', ignoreDefaultArgs: ['--disable-back-forward-cache'] });
});
test.afterAll(async () => {
  if (browser) await browser.close();
  if (server) server.close();
});

let page;
test.beforeEach(async () => {
  users = new Map();
  page = await browser.newPage();
  await page.goto(origin + '/');
  await gameReady();
});
test.afterEach(() => page.context().close());

async function gameReady() {
  await page.waitForFunction(() => window.PiRecorder && PiRecorder.ready.then(() => true));
}
async function typeDigits(digits) {
  for (const d of digits) await page.keyboard.press(d);
}
const shown = () => page.locator('#user-digits .digit');
const runs = () => page.evaluate(async () => (await RunStore.summaries())
  .map(r => ({ typed: r.summary.typed, closed: r.closed, end: r.end, owner: r.owner })));
// Marks the page now open, to tell later whether it is the same one.
const mark = name => page.evaluate((n) => { window.marked = n; }, name);
const marked = () => page.evaluate(() => window.marked || null);

async function at(url) {
  await page.waitForURL(origin + url, { waitUntil: 'commit' });
}
// page.goBack() waits for a load event, which a page kept in the cache
// doesn't get.
async function back(url) {
  await page.evaluate(() => { setTimeout(() => history.back()); });
  await at(url);
}
async function openHistory() {
  await page.locator('#history-link').click();
  await at('/stats.html*');
  await expect(page.locator('#runs-table')).toBeVisible();
  await page.waitForTimeout(400);
}

for (const [name, leave] of [
  ['the History link', openHistory],
  ['a page opened with digits not stored yet', async () => {
    await page.evaluate(() => { location.href = 'stats.html'; });
    await at('/stats.html*');
    await expect(page.locator('#runs-table')).toBeVisible();
    await page.waitForTimeout(400);
  }],
]) {
  test(`Back from History returns to the run in progress (${name})`, async () => {
    await typeDigits('1415');
    const id = await page.evaluate(() => PiRecorder.current().id);
    await leave();
    await back('/');
    await expect(shown()).toHaveText(['1', '4', '1', '5']);
    expect(await page.evaluate(() => PiRecorder.current().id)).toBe(id);
    // The run goes on as one run, with the time in History marked.
    await typeDigits('9');
    await page.evaluate(() => PiRecorder.flush());
    expect(await runs()).toEqual([{ typed: 5, closed: false, end: null, owner: null }]);
    const kinds = await page.evaluate(async () => (await RunStore.all())[0].timeline.map(ev => ev[1]).join(''));
    expect(kinds).toBe('++++pr+');
  });
}

test('the π Checker links of History and Replay return to the run in progress', async () => {
  await typeDigits('1415');
  await mark('game');
  await openHistory();
  await mark('history');
  await page.locator('.back-link').click();
  await at('/');
  expect(await marked()).toBe('game');
  await expect(shown()).toHaveText(['1', '4', '1', '5']);

  // Game, History, Replay, then History by its link: the same History page.
  await openHistory();
  await mark('history 2');
  await page.locator('#runs-table a').first().click();
  await at('/replay.html*');
  await page.locator('.back-link', { hasText: 'History' }).click();
  await at('/stats.html*');
  expect(await marked()).toBe('history 2');

  // Replay's link to the game goes back over History.
  await page.locator('#runs-table a').first().click();
  await at('/replay.html*');
  await page.locator('.back-link', { hasText: 'Checker' }).click();
  await at('/');
  expect(await marked()).toBe('game');
  await typeDigits('9');
  await expect(shown()).toHaveText(['1', '4', '1', '5', '9']);
  expect((await runs()).map(r => r.closed)).toEqual([false]);
});

test('History\'s link opens a new game page for another sequence, and History lists its run after Back', async () => {
  await typeDigits('1415');
  await page.locator('#reset-btn').click();
  await expect.poll(runs).toMatchObject([{ closed: true }]);
  // A run of e, so that History has two sequences.
  await page.evaluate(async () => {
    const run = (await RunStore.all())[0];
    await RunStore.put({ ...run, id: 'e-run', seq: 'e' });
  });
  await mark('game');
  await openHistory();
  await mark('history');
  await page.locator('#seq-filter').selectOption('e');
  await expect(page.locator('#runs-table tbody tr')).toHaveCount(1);
  await page.locator('.back-link').click();
  await at('/index.html#e');
  expect(await marked()).toBeNull();
  await gameReady();
  await typeDigits('71');
  await page.locator('#reset-btn').click();
  await expect.poll(async () => (await runs()).length).toBe(3);

  await back('/stats.html*');
  expect(await marked()).toBe('history');
  await expect(page.locator('#runs-table tbody tr')).toHaveCount(2);
});

test('a run that a newer game page closed stays closed: Back loads an empty game', async () => {
  await typeDigits('1415');
  await mark('old');
  await openHistory();
  await page.evaluate(() => { location.href = 'index.html'; });
  await at('/index.html');
  await gameReady();
  const left = [{ typed: 4, closed: true, end: 'left', owner: null }];
  expect(await runs()).toEqual(left);
  await back('/stats.html*');
  await back('/');
  await expect(shown()).toHaveCount(0);
  await expect.poll(marked).toBeNull();
  expect(await runs()).toEqual(left);
});

test('settings changed on a newer game page are used after Back', async () => {
  await page.evaluate(() => { location.href = 'index.html?2'; });
  await at('/index.html?2');
  await gameReady();
  const theme = () => page.locator('html').getAttribute('data-theme');
  const before = await theme();
  await page.locator('#theme-toggle').click();
  const after = await theme();
  expect(after).not.toBe(before);
  await back('/');
  await expect.poll(theme).toBe(after);
});

test.describe('signed in', () => {
  const section = () => page.locator('#account-section');

  test.beforeEach(async () => {
    await page.evaluate(o => localStorage.setItem('pi-dev-api', o + '/api'), origin);
    await page.reload();
    await gameReady();
  });

  async function signIn(email) {
    page.once('dialog', d => d.accept(email));
    await section().locator('button', { hasText: 'Sign in with Google' }).click();
    await expect(section().locator('.account-line')).toHaveText('Signed in as ' + email);
  }

  test('signing in on History, then Back: the run in progress and the next one belong to the account', async () => {
    await typeDigits('1415');
    await openHistory();
    await signIn('a@example.com');
    await back('/');
    await expect(shown()).toHaveCount(4);
    await expect.poll(() => page.evaluate(() => PiAccount.userId())).toBe('user-0');
    await page.locator('#reset-btn').click();
    await typeDigits('14');
    await page.locator('#reset-btn').click();
    await expect.poll(async () => (await runs()).map(r => [r.typed, r.owner]).sort()).toEqual([[2, 'user-0'], [4, 'user-0']]);
  });

  test('deleting the account on History, then Back: the run in progress is gone, and the next one belongs to no account', async () => {
    await page.evaluate(() => PiAccount.signInDev('a@example.com'));
    await typeDigits('1415');
    await openHistory();
    page.once('dialog', d => d.accept());
    await section().locator('button', { hasText: 'Delete account' }).click();
    await expect(section().locator('.account-message')).toHaveText('Account deleted.');
    await back('/');
    await expect(shown()).toHaveCount(0);
    await gameReady();
    expect(await runs()).toEqual([]);
    await typeDigits('14');
    await page.locator('#reset-btn').click();
    await expect.poll(runs).toEqual([{ typed: 2, closed: true, end: 'restart', owner: null }]);
  });

  test('signing out on History, then Back: the next run belongs to no account', async () => {
    await page.evaluate(() => PiAccount.signInDev('a@example.com'));
    await typeDigits('1415');
    await openHistory();
    await section().locator('button', { hasText: 'Sign out' }).click();
    await expect(section().locator('.account-message')).toContainText('Signed out.');
    await back('/');
    await expect.poll(() => page.evaluate(() => PiAccount.userId())).toBeNull();
    await page.locator('#reset-btn').click();
    await typeDigits('14');
    await page.locator('#reset-btn').click();
    await expect.poll(async () => (await runs()).map(r => [r.typed, r.owner]).sort()).toEqual([[2, null], [4, 'user-0']]);
  });
});
