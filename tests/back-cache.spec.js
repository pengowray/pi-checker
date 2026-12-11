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
let slowFile; // a file the server takes 1.5 s to send
let api; // the stub of pi-checker-server, new for each test

// Accounts by email. Holds the contents of the runs it got, and answers 409
// to a run whose contents changed, as the server does.
function stubApi() {
  const s = {
    users: new Map(),  // id -> {id, email, runs: Map(id -> body)}
    tokens: new Map(), // session token -> user id
    puts: [],          // the run ids sent
    // Called with each request before its answer is sent (the account is
    // already changed then); returning 'drop' loses the answer.
    beforeAnswer: null,
  };
  let signIns = 0;
  function answerTo(method, name, token, body) {
    if (name === '/api/v1/auth/dev') {
      const { email } = JSON.parse(body);
      const id = 'user-' + email[0];
      if (!s.users.has(id)) s.users.set(id, { id, email, runs: new Map() });
      const session = { token: `token-${++signIns}`, expiresAt: Date.now() + 86400000, user: { id, email } };
      s.tokens.set(session.token, id);
      return [200, session];
    }
    const user = s.users.get(s.tokens.get(token));
    if (!user) return [401, { error: 'Not signed in.' }];
    if (name === '/api/v1/auth/logout') { s.tokens.delete(token); return [204]; }
    if (name === '/api/v1/me' && method === 'DELETE') { s.users.delete(user.id); return [204]; }
    if (name === '/api/v1/me') return [200, { user: { id: user.id, email: user.email }, runs: user.runs.size, epoch: 'e' }];
    const ids = [...user.runs.keys()];
    if (name === '/api/v1/runs') return [200, { runs: ids.map(id => JSON.parse(user.runs.get(id))), cursor: ids.length, more: false, epoch: 'e' }];
    const id = name.split('/').pop();
    s.puts.push(id);
    if (user.runs.has(id)) return user.runs.get(id) === body ? [200, {}] : [409, { error: 'a run with this id and different contents is already stored' }];
    user.runs.set(id, body);
    return [201, {}];
  }
  s.handle = (req, res, name) => {
    let body = '';
    req.on('data', d => { body += d; }).on('end', async () => {
      const [status, out] = answerTo(req.method, name, (req.headers.authorization || '').replace('Bearer ', ''), body);
      const from = new URL(req.headers.referer || 'http://x/').pathname;
      const fate = s.beforeAnswer && await s.beforeAnswer({ method: req.method, name: name.slice(4), from });
      if (fate === 'drop') { req.socket.destroy(); return; }
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(out ? JSON.stringify(out) : '');
    });
  };
  return s;
}

test.beforeAll(async ({ playwright }) => {
  server = http.createServer((req, res) => {
    const name = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (name.startsWith('/api/')) return api.handle(req, res, name);
    const file = path.join(DOCS, name === '/' ? 'index.html' : path.normalize(name));
    return fs.readFile(file, async (err, data) => {
      if (name === slowFile) await new Promise(done => setTimeout(done, 1500));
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
  api = stubApi();
  slowFile = null;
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
const timeline = () => page.evaluate(async () => (await RunStore.all())[0].timeline);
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
async function forward(url) {
  await page.evaluate(() => { setTimeout(() => history.forward()); });
  await at(url);
}
// Another mode, as the settings choose it. Bullet gets `bank` seconds and no
// bonus, so that its time can run out during a test.
async function setMode(mode, bank) {
  await page.evaluate(([mode, bank]) => {
    document.querySelector(`input[name="mode"][value="${mode}"]`).closest('label').click();
    if (bank) { state.bulletStartSeconds = state.bulletBudget = bank; state.bulletBonusSeconds = 0; }
  }, [mode, bank]);
  expect(await page.evaluate(() => state.mode)).toBe(mode);
}
// Clicks a link that opens another page. The click is made in the page itself:
// after its own click, Playwright can still send the page an event once it is
// kept for Back, and Chromium then drops the page (IgnoreEventAndEvict).
async function follow(selector) {
  await expect(page.locator(selector).first()).toBeVisible();
  await page.evaluate((sel) => { setTimeout(() => document.querySelector(sel).click()); }, selector);
}
async function openHistory() {
  await follow('#history-link');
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
  await follow('#runs-table a');
  await at('/replay.html*');
  await page.locator('.back-link', { hasText: 'History' }).click();
  await at('/stats.html*');
  expect(await marked()).toBe('history 2');

  // Replay's link to the game goes back over History.
  await follow('#runs-table a');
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

  // The sequence chosen stays chosen when History is loaded again.
  await page.reload();
  await expect(page.locator('#seq-filter')).toHaveValue('e');
  await page.locator('.back-link').click();
  await at('/index.html#e');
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

// Types digits in the game page now open, 400 ms after Back returns to it. The
// page does this itself: while a page is being replaced, Playwright holds back
// key presses until the new page is there.
// sessionStorage then has how many digits the page shows.
const typeAfterReturn = digits => page.evaluate((digits) => {
  window.addEventListener('pageshow', () => setTimeout(() => {
    for (const key of digits) document.body.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    sessionStorage.setItem('test-shown', document.querySelectorAll('#user-digits .digit').length);
  }, 400), { once: true });
}, digits);
const shownAfterReturn = () => page.evaluate(() => sessionStorage.getItem('test-shown'));

test('a digit typed while the page loads itself again is not added to the closed run', async () => {
  await typeDigits('1415');
  await typeAfterReturn('9');
  await openHistory();
  await page.evaluate(() => { location.href = 'index.html'; });
  await at('/index.html');
  await gameReady();
  const left = [{ typed: 4, closed: true, end: 'left', owner: null }];
  await back('/stats.html*');
  // The server takes 1.5 s to send the page.
  slowFile = '/';
  await back('/');
  await expect(shown()).toHaveCount(0);
  await gameReady();
  // The display was cleared before the loading began. The digit is a run of its
  // own when its last write, begun as the page went, was finished.
  expect(await shownAfterReturn()).toBe('1');
  expect((await runs()).filter(r => r.typed !== 1)).toEqual(left);
  expect((await runs()).filter(r => !r.closed)).toEqual([]);
});

// The browser's Stop button, pressed while a page loads.
async function stopLoading() {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Page.stopLoading');
  await cdp.detach();
}

const list = async () => (await runs()).map(r => [r.typed, r.closed, r.end]).sort();
// activeMs of the run with this many digits.
const activeMs = typed => page.evaluate(async n => (await RunStore.summaries()).find(r => r.summary.typed === n).summary.activeMs, typed);

for (const erased of [false, true]) {
  test(`runs typed after the page was stopped while it loaded itself again are recorded${erased ? ', with their own time when the old digits had been erased' : ''}`, async () => {
    await setMode('practice');
    await typeDigits('1415');
    if (erased) {
      await page.waitForTimeout(2500);
      for (let i = 0; i < 4; i++) await page.keyboard.press('Backspace');
    }
    const old = erased ? 0 : 4;
    await openHistory();
    await page.evaluate(() => { location.href = 'index.html'; });
    await at('/index.html');
    await gameReady();
    await back('/stats.html*');
    slowFile = '/';
    await back('/');
    await page.waitForTimeout(400);
    await stopLoading();
    await expect(shown()).toHaveCount(0);
    await typeDigits('14159');
    await page.locator('#reset-btn').click();
    await typeDigits('14');
    await page.evaluate(() => PiRecorder.flush());
    await expect.poll(list).toEqual([[old, true, 'left'], [2, false, null], [5, true, 'restart']].sort());
    expect(await activeMs(5)).toBeLessThan(1500);
    // The next game page closes the run in progress, though this page never
    // finished loading itself again.
    slowFile = null;
    await page.reload();
    await gameReady();
    expect(await list()).toEqual([[old, true, 'left'], [2, true, 'left'], [5, true, 'restart']].sort());
  });
}

for (const stops of [1, 2]) {
  test(`a page left while it loads itself again, then stopped (${stops === 1 ? 'the second time' : 'both times'}): runs are recorded`, async () => {
    // A run, so that History has a list.
    await typeDigits('1');
    await page.locator('#reset-btn').click();
    await mark('old');
    // The page clicks the link itself 800 ms after Back, as Playwright waits
    // while a page is loading.
    await page.evaluate(() => window.addEventListener('pageshow', () => {
      setTimeout(() => document.getElementById('history-link').click(), 800);
    }, { once: true }));
    await page.evaluate(() => { location.href = 'index.html?2'; });
    await at('/index.html?2');
    await gameReady();
    await page.locator('#theme-toggle').click();
    slowFile = '/';
    await back('/');
    if (stops === 2) {
      await page.waitForTimeout(400);
      await stopLoading();
    }
    await at('/stats.html*');
    await expect(page.locator('#runs-table')).toBeVisible();
    await page.waitForTimeout(400);
    await back('/');
    await page.waitForTimeout(400);
    await stopLoading();
    expect(await marked()).toBe('old');
    await typeDigits('141');
    await page.locator('#reset-btn').click();
    await typeDigits('14');
    await page.evaluate(() => { PiRecorder.flush(); });
    await expect.poll(list).toEqual([[1, true, 'restart'], [2, false, null], [3, true, 'restart']]);
  });
}

test('digits typed while the page loads itself again for changed settings do not disturb the next run', async () => {
  await typeAfterReturn('14');
  await page.evaluate(() => { location.href = 'index.html?2'; });
  await at('/index.html?2');
  await gameReady();
  await page.locator('#theme-toggle').click();
  slowFile = '/';
  await back('/');
  await page.waitForFunction(() => performance.getEntriesByType('navigation')[0].type === 'reload');
  await gameReady();
  slowFile = null;
  expect(await shownAfterReturn()).toBe('2');
  await expect(shown()).toHaveCount(0);
  await typeDigits('141');
  await page.evaluate(() => PiRecorder.flush());
  // The two digits are a run of their own when their last write, begun as the
  // page went, was finished. The new page has closed it.
  expect((await runs()).filter(r => r.typed !== 2).map(r => [r.typed, r.closed])).toEqual([[3, false]]);
  expect((await runs()).filter(r => !r.closed).length).toBe(1);
});

test('the first run typed after a stopped reload for changed settings is recorded, and goes on after Back', async () => {
  await page.evaluate(() => { location.href = 'index.html?2'; });
  await at('/index.html?2');
  await gameReady();
  await page.locator('#theme-toggle').click();
  slowFile = '/';
  await back('/');
  await page.waitForTimeout(400);
  await stopLoading();
  await typeDigits('141');
  await mark('old');
  slowFile = null;
  await openHistory();
  await back('/');
  await page.waitForTimeout(300);
  expect(await marked()).toBe('old');
  await expect(shown()).toHaveCount(3);
  await typeDigits('5');
  await page.locator('#reset-btn').click();
  await expect.poll(async () => (await runs()).map(r => [r.typed, r.closed, r.end])).toEqual([[4, true, 'restart']]);
});

test('runs finished while the stored run is being read after Back are kept, and the closed one stays as it is', async () => {
  await page.evaluate(() => {
    const read = RunStore.summary;
    RunStore.summary = async (id) => { await new Promise(res => setTimeout(res, 1500)); return read.call(RunStore, id); };
  });
  await typeDigits('1415');
  await openHistory();
  await page.evaluate(() => { location.href = 'index.html'; });
  await at('/index.html');
  await gameReady();
  const [left] = await page.evaluate(() => RunStore.all());
  await back('/stats.html*');
  await back('/');
  await page.locator('#reset-btn').click();
  await typeDigits('141');
  await page.locator('#reset-btn').click();
  await typeDigits('14');
  await page.evaluate(() => PiRecorder.flush());
  await expect.poll(async () => (await runs()).map(r => [r.typed, r.closed, r.end]).sort())
    .toEqual([[2, false, null], [3, true, 'restart'], [4, true, 'left']]);
  expect(await page.evaluate(async id => (await RunStore.all()).find(r => r.id === id), left.id)).toEqual(left);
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

test('a Bullet run whose time runs out during a visit to History ends at that time', async () => {
  await setMode('bullet', 2);
  await typeDigits('1415');
  await mark('game');
  await openHistory();
  await page.waitForTimeout(3000);
  await back('/');
  expect(await marked()).toBe('game');
  await expect.poll(runs).toEqual([{ typed: 4, closed: false, end: 'timeout', owner: null }]);
  const run = await page.evaluate(async () => (await RunStore.all())[0]);
  expect(run.summary.activeMs).toBe(2000);
  expect(run.summary.awayMs).toBeGreaterThan(1000);
  expect(run.summary.awayMs).toBeLessThanOrEqual(2000);
  // The end is in the timeline at that time too, with no "r" before it.
  expect(run.timeline.map(ev => ev[1]).join('')).toBe('++++pe');
  expect(Math.abs(run.timeline.at(-1)[0] - 2000)).toBeLessThan(250);
  expect(Math.abs(run.endedAt - run.startedAt - 2000)).toBeLessThan(250);
});

for (const mode of ['bullet', 'sprint']) {
  test(`a ${mode} run that a newer game page closed stays as it was stored when its time was up on Back`, async () => {
    await setMode(mode, mode === 'bullet' && 3);
    await typeDigits('1415');
    // The sprint has 3 s left.
    if (mode === 'sprint') await page.evaluate(() => { state.startTime -= (SPRINT_LIMIT_SECONDS - 3) * 1000; });
    await openHistory();
    await page.evaluate(() => { location.href = 'index.html'; });
    await at('/index.html');
    await gameReady();
    const stored = () => page.evaluate(() => RunStore.all());
    const left = await stored();
    expect(left).toMatchObject([{ closed: true, end: 'left' }]);
    await page.waitForTimeout(2500);
    await back('/stats.html*');
    await back('/');
    await expect(shown()).toHaveCount(0);
    await gameReady();
    expect(await stored()).toEqual(left);
  });
}

test('Restart straight after Back does not write a run that a newer game page closed', async () => {
  await typeDigits('1415');
  await mark('game');
  // Pressed before the page has compared its run with the stored one.
  await page.evaluate(() => {
    window.addEventListener('pageshow', () => document.getElementById('reset-btn').click());
  });
  await openHistory();
  await page.evaluate(() => { location.href = 'index.html'; });
  await at('/index.html');
  await gameReady();
  const left = await page.evaluate(() => RunStore.all());
  await back('/stats.html*');
  await back('/');
  await page.waitForTimeout(500);
  expect(await marked()).toBe('game');
  await expect(shown()).toHaveCount(0);
  expect(await page.evaluate(() => RunStore.all())).toEqual(left);
  // The page goes on as usual.
  await typeDigits('14');
  await page.evaluate(() => PiRecorder.flush());
  expect((await runs()).map(r => [r.typed, r.closed]).sort()).toEqual([[2, false], [4, true]]);
});

test('Back to a page that loads itself again leaves the run of a newer game page open for Forward', async () => {
  await typeDigits('14');
  await openHistory();
  await page.evaluate(() => { location.href = 'index.html#e'; });
  await at('/index.html#e');
  await gameReady();
  await typeDigits('7182');
  await mark('newer');
  await page.evaluate(() => PiRecorder.flush());
  await back('/stats.html*');
  await back('/');
  await expect(shown()).toHaveCount(0);
  await gameReady();
  await page.waitForTimeout(300);
  await forward('/stats.html*');
  await forward('/index.html#e');
  expect(await marked()).toBe('newer');
  await typeDigits('8');
  await expect(shown()).toHaveText(['7', '1', '8', '2', '8']);
  // The next game page closes the runs left open.
  await page.goto(origin + '/index.html?next');
  await gameReady();
  expect((await runs()).map(r => r.closed)).toEqual([true, true]);
});

test('History\'s link returns to a game page whose sequence has no runs, when no other was chosen', async () => {
  await typeDigits('1415');
  await page.locator('#reset-btn').click();
  await expect.poll(runs).toMatchObject([{ closed: true }]);
  await page.evaluate(() => { changeSequence('e'); });
  await at('/#e');
  await mark('game on e');
  await openHistory();
  await expect(page.locator('#seq-filter')).toHaveValue('pi');
  await page.locator('.back-link').click();
  await at('/#e');
  expect(await marked()).toBe('game on e');
});

test('a double-click on the History link opens History once', async () => {
  await typeDigits('14');
  await mark('game');
  // The last click comes just after the page has started to change.
  await page.evaluate(() => {
    window.opened = 0;
    navigation.addEventListener('navigate', () => { window.opened += 1; });
    const link = document.getElementById('history-link');
    link.click();
    link.click();
    PiRecorder.flush().then(() => link.click());
  });
  await at('/stats.html*');
  await page.waitForTimeout(600);
  await back('/');
  await page.waitForTimeout(600);
  expect(new URL(page.url()).pathname).toBe('/');
  expect(await marked()).toBe('game');
  expect(await page.evaluate(() => window.opened)).toBe(1);
});

test('History\'s link goes back to the game while the page is still loading', async () => {
  await typeDigits('1415');
  await mark('game');
  slowFile = '/vendor/echarts-6.1.0.min.js';
  await page.locator('#history-link').click();
  await at('/stats.html*');
  await page.locator('.back-link').click();
  await at('/');
  expect(await marked()).toBe('game');
  await expect(shown()).toHaveText(['1', '4', '1', '5']);
});

test('History and Replay take the theme chosen on a newer game page when Back returns to them', async () => {
  await typeDigits('1415');
  await page.locator('#reset-btn').click();
  await openHistory();
  await mark('history');
  await follow('#runs-table a');
  await at('/replay.html*');
  await page.waitForTimeout(400);
  await mark('replay');
  await page.evaluate(() => { location.href = 'index.html?2'; });
  await at('/index.html?2');
  await gameReady();
  const theme = () => page.locator('html').getAttribute('data-theme');
  const before = await theme();
  await page.locator('#theme-toggle').click();
  const after = await theme();
  expect(after).not.toBe(before);
  await back('/replay.html*');
  expect(await marked()).toBe('replay');
  expect(await theme()).toBe(after);
  await back('/stats.html*');
  expect(await marked()).toBe('history');
  expect(await theme()).toBe(after);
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
    await expect.poll(() => page.evaluate(() => PiAccount.userId())).toBe('user-a');
    await page.locator('#reset-btn').click();
    await typeDigits('14');
    await page.locator('#reset-btn').click();
    await expect.poll(async () => (await runs()).map(r => [r.typed, r.owner]).sort()).toEqual([[2, 'user-a'], [4, 'user-a']]);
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
    await expect.poll(async () => (await runs()).map(r => [r.typed, r.owner]).sort()).toEqual([[2, null], [4, 'user-a']]);
  });

  async function signOut() {
    await section().locator('button', { hasText: 'Sign out' }).click();
    await expect(section().locator('.account-message')).toContainText('Signed out.');
  }
  async function pressDelete() {
    page.once('dialog', d => d.accept());
    await section().locator('button', { hasText: 'Delete account' }).click();
  }
  const message = () => expect(section().locator('.account-message'));
  const owners = async () => (await runs()).map(r => r.owner);
  // Holds back the answers that `which` picks, until release() is called.
  function holdAnswers(which) {
    const h = { count: 0 };
    const released = new Promise(res => { h.release = res; });
    api.beforeAnswer = async (r) => {
      if (!which(r)) return;
      h.count += 1;
      await released;
    };
    return h;
  }
  // The server deletes the account, and the connection is gone before its
  // answer. Returns a function that brings the connection back.
  function loseDeleteAnswer() {
    let gone = false;
    api.beforeAnswer = (r) => { gone = gone || r.method === 'DELETE'; return gone ? 'drop' : undefined; };
    return () => { api.beforeAnswer = null; };
  }

  test('signing in on History, then Back: the run in progress stays listed in History after the next digit', async () => {
    await typeDigits('1415');
    await mark('game');
    await openHistory();
    await signIn('a@example.com');
    await back('/');
    await typeDigits('9');
    await page.evaluate(() => PiRecorder.flush());
    expect(await owners()).toEqual(['user-a']);
    await openHistory();
    await expect(page.locator('#runs-table tbody tr')).toHaveCount(1);
    await page.locator('.back-link').click();
    await at('/');
    expect(await marked()).toBe('game');
  });

  test('signing in to one account and then another on History: the run in progress stays with the first', async () => {
    await typeDigits('1415');
    await openHistory();
    await signIn('a@example.com');
    await signOut();
    await signIn('b@example.com');
    await back('/');
    await expect.poll(() => page.evaluate(() => PiAccount.userId())).toBe('user-b');
    await typeDigits('9');
    const id = await page.evaluate(() => PiRecorder.current().id);
    await page.locator('#reset-btn').click();
    await expect.poll(runs).toEqual([{ typed: 5, closed: true, end: 'restart', owner: 'user-a' }]);
    await page.evaluate(() => PiSync.syncNow());
    expect(api.puts).not.toContain(id);
  });

  test('a sign-in that ends during a run: the run joins the account', async () => {
    await typeDigits('1415');
    await page.evaluate(() => PiAccount.signInDev('a@example.com'));
    await typeDigits('9');
    await page.evaluate(() => PiRecorder.flush());
    expect(await owners()).toEqual(['user-a']);
  });

  test('a Bullet run deleted with the account stays deleted when its time was up on Back', async () => {
    await page.evaluate(() => PiAccount.signInDev('a@example.com'));
    await setMode('bullet', 2);
    await typeDigits('1415');
    await openHistory();
    await pressDelete();
    await message().toHaveText('Account deleted.');
    await page.waitForTimeout(1500);
    await back('/');
    await expect(shown()).toHaveCount(0);
    await gameReady();
    expect(await runs()).toEqual([]);
  });

  for (const [name, lost] of [['its answer was lost', true], ['its answer is still on the way', false]]) {
    test(`Back after Delete account when ${name}: the game page loads itself again, with no run`, async () => {
      await page.evaluate(() => PiAccount.signInDev('a@example.com'));
      await typeDigits('1415');
      await openHistory();
      if (lost) {
        const reconnect = loseDeleteAnswer();
        await pressDelete();
        await message().toHaveText("Couldn't delete the account: No connection to the server");
        reconnect();
      } else {
        const held = holdAnswers(r => r.method === 'DELETE');
        await pressDelete();
        await expect.poll(() => held.count).toBe(1);
        setTimeout(held.release, 1500);
      }
      await back('/');
      await expect(shown()).toHaveCount(0);
      await gameReady();
      await typeDigits('14');
      await page.locator('#reset-btn').click();
      await expect.poll(runs).toEqual([{ typed: 2, closed: true, end: 'restart', owner: null }]);
    });
  }

  test('Back after a lost Delete account answer, then Restart: the deleted run is not stored again', async () => {
    await page.evaluate(() => PiAccount.signInDev('a@example.com'));
    await typeDigits('1415');
    await mark('game');
    await openHistory();
    const reconnect = loseDeleteAnswer();
    await pressDelete();
    await message().toHaveText("Couldn't delete the account: No connection to the server");
    reconnect();
    const held = holdAnswers(r => r.name === '/v1/me' && r.from === '/');
    await back('/');
    await expect.poll(() => held.count).toBe(1);
    await page.locator('#reset-btn').click();
    await typeDigits('1');
    held.release();
    await expect.poll(() => page.evaluate(() => PiAccount.userId())).toBeNull();
    await page.evaluate(() => PiRecorder.flush());
    await expect.poll(runs).toEqual([{ typed: 1, closed: false, end: null, owner: null }]);
    expect(await marked()).toBe('game');
  });

  test('Back after a failed Delete account when the server does not answer: runs are stored after 2 s', async () => {
    await typeDigits('1');
    await page.locator('#reset-btn').click();
    await page.evaluate(() => PiAccount.signInDev('a@example.com'));
    await openHistory();
    let offline = true;
    let held = 0;
    api.beforeAnswer = (r) => {
      if (offline) return 'drop';
      if (r.name === '/v1/me') { held += 1; return new Promise(() => {}); }
      return undefined;
    };
    // The request doesn't reach the server: the stub has deleted the
    // account by now, so it gets it back.
    const account = api.users.get('user-a');
    await pressDelete();
    await message().toHaveText("Couldn't delete the account: No connection to the server");
    api.users.set('user-a', account);
    offline = false;
    await back('/');
    await expect.poll(() => held).toBeGreaterThan(0);
    await typeDigits('1415');
    await page.locator('#reset-btn').click();
    await typeDigits('14');
    await page.evaluate(() => PiRecorder.flush());
    await expect.poll(async () => (await runs()).map(r => [r.typed, r.closed, r.owner]).sort(), { timeout: 4000 })
      .toEqual([[1, true, 'user-a'], [2, false, 'user-a'], [4, true, 'user-a']]);
  });

  test('an old answer to a game page does not undo a later Delete account on History', async () => {
    await page.evaluate(() => PiAccount.signInDev('a@example.com'));
    await typeDigits('1415');
    await page.locator('#reset-btn').click();
    await page.evaluate(() => PiSync.idle());
    await openHistory();
    // The first Delete account doesn't reach the server.
    const account = api.users.get('user-a');
    let reconnect = loseDeleteAnswer();
    await pressDelete();
    await message().toHaveText("Couldn't delete the account: No connection to the server");
    reconnect();
    api.users.set('user-a', account);
    // The game page asks whether the account exists, and is left before the
    // answer (200) arrives.
    const held = holdAnswers(r => r.name === '/v1/me' && r.method === 'GET' && r.from === '/');
    const slow = api.beforeAnswer;
    await back('/');
    await expect.poll(() => held.count).toBe(1);
    await openHistory();
    let gone = false;
    api.beforeAnswer = (r) => {
      gone = gone || r.method === 'DELETE';
      return gone ? 'drop' : slow(r);
    };
    await pressDelete();
    await message().toHaveText("Couldn't delete the account: No connection to the server");
    api.beforeAnswer = null;
    held.release();
    await page.waitForTimeout(300);
    await back('/');
    await expect.poll(() => page.evaluate(() => PiAccount.userId())).toBeNull();
    await expect.poll(runs).toEqual([]);
    expect(await page.evaluate(() => Object.keys(localStorage).filter(k => k.startsWith('pi-sync-') || k === 'pi-deletion'))).toEqual([]);
  });

  test('History left during Delete account, whose answer is lost: on return to History the message says the account is deleted', async () => {
    await typeDigits('1415');
    await page.locator('#reset-btn').click();
    await page.evaluate(() => PiAccount.signInDev('a@example.com'));
    await openHistory();
    await mark('history');
    let count = 0;
    let lose;
    const lost = new Promise((res) => { lose = () => res('drop'); });
    api.beforeAnswer = (r) => {
      if (r.method !== 'DELETE') return undefined;
      count += 1;
      return lost;
    };
    await pressDelete();
    await expect.poll(() => count).toBe(1);
    await back('/');
    await expect.poll(() => page.evaluate(() => PiAccount.userId())).toBeNull();
    await page.evaluate(() => PiAccount.resumed());
    lose();
    await forward('/stats.html*');
    expect(await marked()).toBe('history');
    await message().toHaveText('Account deleted.');
  });

  test('History shown again after a lost Delete account answer: the runs go from the list when the server answers after 3 s', async () => {
    await typeDigits('1415');
    await page.locator('#reset-btn').click();
    await page.evaluate(() => PiAccount.signInDev('a@example.com'));
    await openHistory();
    await mark('history');
    const reconnect = loseDeleteAnswer();
    await pressDelete();
    await message().toHaveText("Couldn't delete the account: No connection to the server");
    reconnect();
    const held = holdAnswers(r => r.name === '/v1/me' && r.method === 'GET');
    await follow('#runs-table a[href*="replay.html"]');
    await at('/replay.html*');
    await back('/stats.html*');
    expect(await marked()).toBe('history');
    await expect.poll(() => held.count).toBeGreaterThan(0);
    await page.waitForTimeout(2500);
    held.release();
    await message().toHaveText('Account deleted.');
    await expect(page.locator('#empty')).toHaveText('No runs recorded.');
  });

  for (const signedOut of [false, true]) {
    test(`an account signed in to ${signedOut ? 'and out of ' : ''}in another tab is not taken as deleted in a tab that said so`, async () => {
      await page.evaluate(() => PiAccount.signInDev('a@example.com'));
      await typeDigits('1415');
      await page.locator('#reset-btn').click();
      await page.evaluate(() => PiSync.idle());
      // What a tab has after a 401 was wrongly taken to mean that the account
      // was deleted, once another tab has signed in to the account again.
      await page.evaluate(() => sessionStorage.setItem('pi-deleted-accounts', JSON.stringify([PiAccount.userId()])));
      await openHistory();
      if (signedOut) await page.evaluate(() => localStorage.removeItem('pi-dev-session'));
      api.beforeAnswer = () => 'drop';
      await pressDelete();
      await message().toHaveText("Couldn't delete the account: No connection to the server");
      api.beforeAnswer = null;
      await section().locator('button', { hasText: 'Sign out' }).click();
      await message().toContainText('Signed out.');
      expect(await page.evaluate(() => PiAccount.userId())).toBeNull();
      expect(await page.evaluate(() => localStorage.getItem('pi-dev-session'))).toBeNull();
    });
  }

  // Signs a@example.com in as in the Android app: the app keeps the session, and
  // each call to it takes 100 ms. The next page loaded uses it.
  async function signInAsInApp() {
    await page.addInitScript((apiBase) => {
      const KEY = 'test-app-session';
      window.PiApp = {
        onmessage: null,
        postMessage(text) {
          const { id, method, args } = JSON.parse(text);
          let result = true;
          if (method === 'platform') result = { client: 'test', apiBase };
          if (method === 'session') result = JSON.parse(localStorage.getItem(KEY) || 'null');
          if (method === 'setSession') localStorage.setItem(KEY, JSON.stringify(args.session));
          setTimeout(() => window.PiApp.onmessage({ data: JSON.stringify({ id, result }) }), 100);
        },
      };
    }, origin + '/api');
    const user = { id: 'user-a', email: 'a@example.com' };
    api.users.set(user.id, { ...user, runs: new Map() });
    api.tokens.set('token-app', user.id);
    await page.evaluate((user) => {
      localStorage.removeItem('pi-dev-api');
      localStorage.setItem('test-app-session', JSON.stringify({ token: 'token-app', expiresAt: 1, user }));
    }, user);
    return user;
  }

  // Starts Delete account on History in the app, goes Back while the server
  // hasn't answered, and waits until the game page has noted the account as
  // deleted. wrong: the account still exists, and the game page's 401 has another
  // reason. meanwhile() runs then, the answer is lost, and Forward shows History.
  async function leaveHistoryDuringDelete({ wrong = false, meanwhile } = {}) {
    await typeDigits('1415');
    await page.locator('#reset-btn').click();
    const user = await signInAsInApp();
    const account = api.users.get(user.id);
    await page.reload();
    await gameReady();
    await openHistory();
    await mark('history');
    let count = 0;
    let lose;
    const lost = new Promise((res) => { lose = () => res('drop'); });
    api.beforeAnswer = (r) => {
      if (r.method !== 'DELETE') return undefined;
      count += 1;
      return lost;
    };
    await pressDelete();
    await expect.poll(() => count).toBe(1);
    if (wrong) {
      api.users.set(user.id, account);
      api.tokens.delete('token-app');
    }
    await back('/');
    await expect.poll(() => page.evaluate(() => sessionStorage.getItem('pi-deleted-accounts'))).not.toBeNull();
    if (meanwhile) await meanwhile(user);
    lose();
    await page.waitForTimeout(300);
    await forward('/stats.html*');
    expect(await marked()).toBe('history');
  }

  test('in the app, History left during Delete account, whose answer is lost: the message says the account is deleted', async () => {
    await leaveHistoryDuringDelete();
    await message().toHaveText('Account deleted.');
    await page.waitForTimeout(500);
    await message().toHaveText('Account deleted.');
    await expect(section().locator('.account-line')).toHaveCount(0);
  });

  test('the same, but the account exists and was signed in to again: the message says it is not deleted', async () => {
    await leaveHistoryDuringDelete({
      wrong: true,
      meanwhile: async (user) => {
        api.tokens.set('token-again', user.id);
        await page.evaluate((user) => {
          localStorage.setItem('test-app-session', JSON.stringify({ token: 'token-again', expiresAt: 1, user }));
          localStorage.removeItem('pi-signed-out');
        }, user);
      },
    });
    await message().toHaveText("Couldn't delete the account: No connection to the server");
    await page.waitForTimeout(500);
    await message().toHaveText("Couldn't delete the account: No connection to the server");
    await expect(section().locator('.account-line')).toContainText('a@example.com');
  });


  test('in the app, a page left during a sync stores nothing from the old answer after Back, when the account was deleted', async () => {
    // As in the Android app, reading the session takes a moment, so the old
    // answer can arrive on the page before it knows that the user signed out.
    const user = await signInAsInApp();
    // Runs from another device, which the held answer has.
    for (let i = 0; i < 20; i++) {
      api.users.get(user.id).runs.set('other-' + i, JSON.stringify({
        id: 'other-' + i, v: 1, seq: 'pi', mode: 'practice', startedAt: 1, end: 'restart',
        summary: { typed: 1, correct: 1, reached: 1, bestStreak: 1, activeMs: 1 }, timeline: [],
      }));
    }
    const held = holdAnswers(r => r.name === '/v1/runs' && r.from === '/');
    await page.reload();
    await gameReady();
    await mark('game');
    await expect.poll(() => held.count).toBe(1);
    await openHistory();
    await pressDelete();
    await message().toHaveText('Account deleted.');
    held.release();
    await page.waitForTimeout(300);
    await back('/');
    expect(await marked()).toBe('game');
    await expect.poll(() => page.evaluate(() => PiAccount.userId())).toBeNull();
    await page.waitForTimeout(300);
    expect(await runs()).toEqual([]);
    expect(await page.evaluate(() => Object.keys(localStorage).filter(k => k.startsWith('pi-sync-')))).toEqual([]);
  });

  test('a page left during a sync syncs again after Back', async () => {
    await page.evaluate(() => PiAccount.signInDev('a@example.com'));
    await page.evaluate(() => PiSync.idle());
    const held = holdAnswers(r => r.name === '/v1/runs' && r.from === '/' && held.count === 0);
    await typeDigits('1415');
    await mark('game');
    await page.evaluate(() => { PiSync.syncNow(); });
    await expect.poll(() => held.count).toBe(1);
    const before = await page.evaluate(() => PiSync.status.lastSyncAt);
    await openHistory();
    await back('/');
    expect(await marked()).toBe('game');
    await expect.poll(() => page.evaluate(() => !PiSync.status.running && PiSync.status.lastSyncAt)).toBeGreaterThan(before);
    held.release();
  });
});
