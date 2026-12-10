const { test, expect } = require('@playwright/test');

// app-bridge.js inside the Android app, with a fake `PiApp` that records each
// call and answers it the way the app does (PageBridge.kt).

async function fakeApp(page, { themeFails = false } = {}) {
  await page.addInitScript((themeFails) => {
    window.appCalls = [];
    window.PiApp = {
      onmessage: null,
      postMessage(text) {
        const msg = JSON.parse(text);
        window.appCalls.push({ method: msg.method, args: msg.args });
        let answer = { id: msg.id, result: true };
        if (msg.method === 'platform') answer = { id: msg.id, result: { client: 'test', apiBase: null } };
        if (msg.method === 'session') answer = { id: msg.id, result: null };
        if (msg.method === 'theme' && themeFails) answer = { id: msg.id, error: 'Test failure', code: 'failed' };
        setTimeout(() => window.PiApp.onmessage({ data: JSON.stringify(answer) }), 0);
      },
    };
  }, themeFails);
}

async function themeCalls(page) {
  return page.evaluate(() => window.appCalls.filter(c => c.method === 'theme').map(c => c.args));
}

test('the game sends its theme to the app at load and on each change', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light' });
  await fakeApp(page);
  await page.goto('/');
  await expect.poll(() => themeCalls(page)).toEqual([{ dark: false }]);

  await page.locator('#theme-toggle').click();
  await expect.poll(() => themeCalls(page)).toEqual([{ dark: false }, { dark: true }]);
  await page.locator('#theme-toggle').click();
  await expect.poll(() => themeCalls(page)).toEqual([{ dark: false }, { dark: true }, { dark: false }]);

  // Coming back from the back/forward cache sends it again.
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })));
  await expect.poll(() => themeCalls(page)).toEqual([{ dark: false }, { dark: true }, { dark: false }, { dark: false }]);
});

test('History and Replay send the saved theme to the app at load', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light' });
  await page.addInitScript(() => localStorage.setItem('pi-theme', 'dark'));
  await fakeApp(page);
  await page.goto('/stats.html');
  await expect.poll(() => themeCalls(page)).toEqual([{ dark: true }]);
  await page.goto('/replay.html');
  await expect.poll(() => themeCalls(page)).toEqual([{ dark: true }]);
});

test('a failed theme call is ignored', async ({ page }) => {
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await fakeApp(page, { themeFails: true });
  await page.goto('/');
  await expect.poll(async () => (await themeCalls(page)).length).toBe(1);
  await page.locator('#theme-toggle').click();
  await expect.poll(async () => (await themeCalls(page)).length).toBe(2);
  await page.waitForTimeout(100);
  expect(errors).toEqual([]);
});

test('outside the app the theme toggle works and nothing is sent', async ({ page }) => {
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.goto('/');
  expect(await page.evaluate(() => PiNative.available)).toBe(false);
  const before = await page.evaluate(() => document.documentElement.getAttribute('data-theme'));
  await page.locator('#theme-toggle').click();
  const after = await page.evaluate(() => document.documentElement.getAttribute('data-theme'));
  expect(after).not.toBe(before);
  expect(errors).toEqual([]);
});

// The app's Back button calls window.PiBack() when the page defines it
// (MainActivity.CLOSE_PAGE_DIALOG): true when it closed a dialog, otherwise
// Back goes back a page.
test('PiBack closes the dialog on top and says whether it closed one', async ({ page }) => {
  await page.goto('/');
  expect(await page.evaluate(() => typeof window.PiBack)).toBe('function');
  expect(await page.evaluate(() => window.PiBack())).toBe(false);

  const dialogs = {
    'settings-modal': () => page.locator('#settings-toggle').click(),
    'skip-modal': () => page.evaluate(() => openSkipModal()),
    'missed-modal': () => page.evaluate(() => openMissedModal()),
    'bullet-score-modal': () => page.evaluate(() => openBulletScoreModal()),
  };
  for (const [id, open] of Object.entries(dialogs)) {
    await open();
    await expect(page.locator('#' + id)).toBeVisible();
    expect(await page.evaluate(() => window.PiBack()), id).toBe(true);
    await expect(page.locator('#' + id)).toBeHidden();
    expect(await page.evaluate(() => window.PiBack()), id).toBe(false);
  }

  // Two open at once: the one later in the page is drawn on top and closes first.
  await page.locator('#settings-toggle').click();
  await page.evaluate(() => openSkipModal());
  expect(await page.evaluate(() => window.PiBack())).toBe(true);
  await expect(page.locator('#skip-modal')).toBeHidden();
  await expect(page.locator('#settings-modal')).toBeVisible();
  expect(await page.evaluate(() => window.PiBack())).toBe(true);
  await expect(page.locator('#settings-modal')).toBeHidden();

  // History and Replay have no dialogs: Back goes back a page.
  for (const url of ['/stats.html', '/replay.html']) {
    await page.goto(url);
    expect(await page.evaluate(() => window.PiBack()), url).toBe(false);
  }
});
