const { test, expect } = require('@playwright/test');
const path = require('path');

// Sync between two "devices" (two browser contexts) through a local
// pi-checker-server started with DEV_AUTH=1. Skipped unless PI_SERVER_URL is
// set, for example:
//   (cd ../pi-checker-server && DEV_AUTH=1 LISTEN=127.0.0.1:8788 cargo run)
//   PI_SERVER_URL=http://127.0.0.1:8788 npx playwright test tests/sync.spec.js

const SERVER = process.env.PI_SERVER_URL;
const SEED = path.join(__dirname, 'fixtures', 'seed-runs.js');

test.skip(!SERVER, 'PI_SERVER_URL is not set');

async function device(browser) {
  const ctx = await browser.newContext();
  await ctx.addInitScript(url => localStorage.setItem('pi-dev-api', url), SERVER);
  const page = await ctx.newPage();
  await page.goto('/stats.html');
  await page.evaluate(() => PiAccount.ready);
  return { ctx, page };
}

test('runs made signed out join the account, reach the server and another device', async ({ browser }) => {
  const email = `sync-${Date.now()}@example.com`;

  const a = await device(browser);
  await a.page.addScriptTag({ path: SEED });
  await a.page.evaluate(() => seedRuns({ count: 3 }));
  const result = await a.page.evaluate(e => PiAccount.signInDev(e), email);
  expect(result.claimed).toBe(3);
  await a.page.evaluate(() => PiSync.syncNow());
  const synced = await a.page.evaluate(() => RunStore.all().then(rs => rs.filter(r => r.syncedAt).length));
  expect(synced).toBe(3);
  expect(await a.page.evaluate(() => PiSync.status.error)).toBeNull();

  // The sync kept the server's epoch, from GET /v1/me and GET /v1/runs.
  const epoch = await a.page.evaluate(async () => {
    const { data } = await PiAccount.api('GET', '/v1/me');
    const { data: page } = await PiAccount.api('GET', '/v1/runs?after=0&limit=1');
    return { me: data.epoch, runs: page.epoch, stored: localStorage.getItem('pi-sync-epoch:' + PiAccount.userId()) };
  });
  expect(epoch.me).toMatch(/^[0-9a-f]{32}$/);
  expect(epoch).toEqual({ me: epoch.me, runs: epoch.me, stored: epoch.me });

  // Sending the same runs again changes nothing on the server.
  const again = await a.page.evaluate(async () => {
    const [r] = await RunStore.all();
    const res = await PiAccount.api('PUT', '/v1/runs/' + r.id, JSON.stringify(PiSync.serverRecord(r)));
    return res.status;
  });
  expect(again).toBe(200);

  // A second device signed in to the same account gets the runs.
  const b = await device(browser);
  await b.page.evaluate(e => PiAccount.signInDev(e), email);
  await b.page.evaluate(() => PiSync.syncNow());
  const got = await b.page.evaluate(() => RunStore.all());
  expect(got.length).toBe(3);
  expect(got.every(r => r.timeline && r.timeline.length > 0 && r.closed)).toBe(true);
  await b.page.reload();
  await expect(b.page.locator('#runs-heading')).toHaveText('Runs (3)');

  // Deleting the account removes the runs from the server and this device,
  // and the other device's session stops working.
  const uid = await a.page.evaluate(() => PiAccount.userId());
  await a.page.evaluate(() => PiAccount.deleteAccount());
  expect(await a.page.evaluate(() => RunStore.all().then(rs => rs.length))).toBe(0);
  expect(await a.page.evaluate(u => [localStorage.getItem('pi-sync-cursor:' + u), localStorage.getItem('pi-sync-epoch:' + u)], uid))
    .toEqual([null, null]);
  const bStatus = await b.page.evaluate(() => PiAccount.api('GET', '/v1/me').then(r => r.status, e => e.status));
  expect(bStatus).toBe(401);
  expect(await b.page.evaluate(() => PiAccount.userId())).toBeNull();

  await a.ctx.close();
  await b.ctx.close();
});
