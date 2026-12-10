const { test, expect } = require('@playwright/test');
const path = require('path');

// The History page (stats.html).

const SEED = path.join(__dirname, 'fixtures', 'seed-runs.js');

async function seed(page, opts) {
  await page.addScriptTag({ path: SEED });
  await page.evaluate(o => seedRuns(o), opts);
  await page.reload();
}

test('with no runs it says so', async ({ page }) => {
  await page.goto('/stats.html');
  await expect(page.locator('#empty')).toBeVisible();
  await expect(page.locator('#empty')).toContainText('No runs saved on this device yet');
  await expect(page.locator('#content')).toBeHidden();
});

test('bests, filters and the runs table come from the stored runs', async ({ page }) => {
  await page.goto('/stats.html');
  await seed(page, { count: 30 });
  const runs = await page.evaluate(() => RunStore.all());
  const furthest = Math.max(...runs.map(r => r.summary.reached));

  await expect(page.locator('#content')).toBeVisible();
  await expect(page.locator('#seq-filter')).toHaveValue('pi');
  await expect(page.locator('.best-tile').first()).toContainText(String(furthest));
  await expect(page.locator('#runs-heading')).toHaveText('Runs (30)');
  await expect(page.locator('#runs-table tbody tr')).toHaveCount(30);

  // The mode filter narrows the table to that mode.
  const hardcore = runs.filter(r => r.mode === 'hardcore').length;
  await page.locator('#mode-filter .mode-option', { hasText: 'Hardcore' }).click();
  await expect(page.locator('#runs-heading')).toHaveText(`Runs (${hardcore})`);

  // Each row links to its replay.
  const href = await page.locator('#runs-table tbody tr a').first().getAttribute('href');
  expect(href).toMatch(/^replay\.html\?id=[0-9a-f-]{36}$/);
});

test('more than 50 runs: the first 50, then Show all', async ({ page }) => {
  await page.goto('/stats.html');
  await seed(page, { count: 60 });
  await expect(page.locator('#runs-table tbody tr')).toHaveCount(50);
  await page.locator('#runs-more').click();
  await expect(page.locator('#runs-table tbody tr')).toHaveCount(60);
  await expect(page.locator('#runs-more')).toBeHidden();
});

test('a run played in the game shows on the History page', async ({ page }) => {
  await page.goto('/');
  await page.evaluate(() => PiRecorder.ready);
  for (const d of '14159') await page.keyboard.press(d);
  await page.keyboard.press('0');
  await page.locator('#reset-btn').click();
  await page.locator('#history-link').click();
  await expect(page).toHaveURL(/stats\.html#pi$/);
  await expect(page.locator('#runs-heading')).toHaveText('Runs (1)');
  await expect(page.locator('#runs-table tbody tr').first()).toContainText('Hardcore');
});
