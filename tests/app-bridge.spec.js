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
