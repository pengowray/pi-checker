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

// A stored run with every field the History page reads. `over` replaces
// any of them.
function makeRun(over = {}) {
  const now = Date.now();
  return {
    id: 'run-' + Math.random().toString(16).slice(2), v: 1, engine: 2, client: 'test',
    startedAt: now, endedAt: now + 60000, tz: 0, screen: '390x844', seq: 'pi',
    seqData: { len: 0, hash: '00000000' }, seqOffset: 0, mode: 'practice', modes: ['practice'],
    settings: {}, end: 'restart',
    summary: { typed: 20, correct: 20, wrong: 0, fixed: 0, missed: 0, skipped: 0, reached: 20, bestStreak: 20, activeMs: 60000 },
    timeline: [], owner: null, closed: true, syncedAt: null,
    ...over,
  };
}

async function putRuns(page, runs) {
  await page.evaluate(rs => Promise.all(rs.map(r => RunStore.put(r))), runs);
}

// A timeline typing `digits` of pi correctly, from sequence position `from`.
function typedTimeline(digits, from = 0) {
  return [...digits].map((d, i) => [i * 500, '+', d, 'c', from + i]);
}

function positionsOption(page) {
  return page.evaluate(() => {
    const o = echarts.getInstanceByDom(document.getElementById('chart-positions')).getOption();
    return { labels: o.xAxis[0].data, wrong: o.series[0].data, zoom: o.dataZoom.map(z => [z.startValue, z.endValue]) };
  });
}

async function openPositions(page) {
  await page.locator('#positions-section').scrollIntoViewIfNeeded();
  await expect(page.locator('#chart-positions')).toHaveAttribute('aria-label', /digits/);
}

test('a hardcore run continued in practice counts only its hardcore part under Hardcore', async ({ page }) => {
  await page.goto('/');
  await page.evaluate(() => PiRecorder.ready);
  for (const d of '14159') await page.keyboard.press(d);
  await page.keyboard.press('0'); // wrong: hardcore ends
  await page.locator('#continue-btn').click();
  await page.keyboard.press('Backspace');
  for (const d of '26535') await page.keyboard.press(d);
  await page.locator('#reset-btn').click();
  await page.locator('#history-link').click();
  await expect(page.locator('#runs-heading')).toHaveText('Runs (1)');

  const furthest = page.locator('.best-tile').first().locator('.best-value');
  await expect(furthest).toHaveText('10');
  const row = page.locator('#runs-table tbody tr').first();
  await expect(row.locator('td').nth(1)).toHaveText('Hardcore, then Practice');
  await expect(row.locator('td').nth(6)).toHaveText('Restarted');

  await openPositions(page);
  expect((await positionsOption(page)).wrong).toEqual([0, 0, 0, 0, 0, 1, 0, 0, 0, 0]);

  await page.evaluate(() => document.querySelector('#mode-filter input[value="hardcore"]').click());
  await expect(furthest).toHaveText('5');
  await expect(row.locator('td').nth(2)).toHaveText('5');
  await expect(page.locator('.best-tile a.best-run').first()).toContainText('Replay: Hardcore, then Practice');
  // The positions chart stops where practice began.
  await expect.poll(async () => (await positionsOption(page)).wrong).toEqual([0, 0, 0, 0, 0, 1]);
});

test.describe('east of UTC', () => {
  test.use({ timezoneId: 'Australia/Sydney' });

  test('the days played calendar ends on the local date and shows today\'s run', async ({ page }) => {
    // 08:00 on 12 December in Sydney is still 11 December in UTC.
    await page.clock.setFixedTime(new Date('2026-12-11T21:00:00Z'));
    await page.goto('/stats.html');
    await putRuns(page, [makeRun({ startedAt: Date.parse('2026-12-11T20:30:00Z'), tz: 660 })]);
    await page.reload();
    await expect(page.locator('#runs-heading')).toHaveText('Runs (1)');
    const got = await page.evaluate(() => {
      const c = echarts.getInstanceByDom(document.getElementById('chart-days'));
      const o = c.getOption();
      return { range: o.calendar[0].range, data: o.series[0].data, px: c.convertToPixel({ calendarIndex: 0 }, '2026-12-12') };
    });
    expect(got.range[1]).toBe('2026-12-12');
    expect(got.data.map(d => d[0])).toEqual(['2026-12-12']);
    expect(got.px.every(v => typeof v === 'number' && !Number.isNaN(v))).toBe(true);
  });
});

test('mistakes by digit: a left-out digit counts once, at its own position', async ({ page }) => {
  // Practice, checking each digit as it is typed: 1415 9 6 5 3 leaves out the 2.
  await page.goto('/');
  await page.evaluate(() => PiRecorder.ready);
  await page.locator('#practice-switch').check();
  await page.locator('#practice-switch').evaluate(el => el.blur());
  for (const d of '14159653') await page.keyboard.press(d);
  await page.locator('#reset-btn').click();
  // The same with delayed checking: the digits are checked on Enter.
  await page.evaluate(() => localStorage.setItem('pi-delayed-checking', '1'));
  await page.reload();
  await page.evaluate(() => PiRecorder.ready);
  await page.locator('#practice-switch').check();
  await page.locator('#practice-switch').evaluate(el => el.blur());
  for (const d of '14159653') await page.keyboard.press(d);
  await page.keyboard.press('Enter');
  await page.locator('#reset-btn').click();
  await expect.poll(() => page.evaluate(async () => (await RunStore.summaries()).filter(r => r.closed).length)).toBe(2);

  await page.goto('/stats.html');
  await openPositions(page);
  const { labels, wrong } = await positionsOption(page);
  expect(labels.slice(0, 9)).toEqual(['1', '2', '3', '4', '5', '6', '7', '8', '9']);
  // Digit 6 (the 2) is a mistake in both runs; digits 7 and 8 in neither.
  expect(wrong.slice(0, 9)).toEqual([0, 0, 0, 0, 0, 2, 0, 0, 0]);
});

test('mistakes by digit: a run that skipped ahead adds rows only where it typed', async ({ page }) => {
  await page.goto('/stats.html');
  await putRuns(page, [
    makeRun({ timeline: typedTimeline('14159265358979323846') }),
    makeRun({
      seqOffset: 300000, startedAt: Date.now() - 1000,
      summary: { ...makeRun().summary, reached: 300020 },
      timeline: typedTimeline('12345678901234567890', 300000),
    }),
  ]);
  await page.reload();
  await openPositions(page);
  const { labels, zoom } = await positionsOption(page);
  expect(labels.length).toBe(41);
  expect(labels[20]).toBe('…');
  expect(labels[21]).toBe('300001');
  // The window opens on the first rows, counted in rows.
  expect(zoom).toEqual([[0, 40], [0, 40]]);
  await expect(page.locator('#chart-positions')).toHaveAttribute('aria-label', /each of 40 digits/);
});

test('run fields in chart tooltips are shown as text, not markup', async ({ page }) => {
  await page.goto('/stats.html');
  const evil = '<img src="x" onerror="window.injected = 1">';
  await putRuns(page, [makeRun({ end: evil })]);
  await page.reload();
  await expect(page.locator('#runs-heading')).toHaveText('Runs (1)');
  await page.evaluate(() => {
    const c = echarts.getInstanceByDom(document.getElementById('chart-progress'));
    c.dispatchAction({ type: 'showTip', seriesIndex: 1, dataIndex: 0 });
  });
  const tip = page.locator('#chart-progress div').filter({ hasText: 'Started' }).last();
  await expect(tip).toContainText(evil.toLowerCase());
  expect(await page.evaluate(() => [document.querySelectorAll('img[src="x"]').length, window.injected])).toEqual([0, undefined]);
  await expect(page.locator('#runs-table tbody td').nth(6)).toHaveText(evil);
});

test('a broken link to History still shows the runs', async ({ page }) => {
  await page.goto('/stats.html');
  await putRuns(page, [makeRun()]);
  await page.goto('/stats.html#%E0');
  await page.reload(); // a change of hash alone doesn't load the page again
  await expect(page.locator('#runs-heading')).toHaveText('Runs (1)');
  await expect(page.locator('#seq-filter')).toHaveValue('pi');
});

test('when the sequence shown has no runs left, another one is shown', async ({ page }) => {
  await page.goto('/stats.html');
  await putRuns(page, [makeRun({ id: 'e-run', seq: 'e' })]);
  await page.goto('/stats.html#e');
  await page.reload();
  await expect(page.locator('#seq-filter')).toHaveValue('e');
  // As when another account signs in: its runs replace this one's.
  await page.evaluate(() => RunStore.delete('e-run'));
  await putRuns(page, [makeRun({ id: 'pi-run' })]);
  await page.evaluate(() => { PiSync.status.changes += 1; return PiStats.reload(); });
  await expect(page.locator('#seq-filter')).toHaveValue('pi');
  await expect(page.locator('#runs-heading')).toHaveText('Runs (1)');
});

test('end labels: a run not ended yet, a run left, and why Fastest is empty', async ({ page }) => {
  await page.goto('/stats.html');
  const short = { typed: 15, correct: 15, wrong: 0, fixed: 0, missed: 0, skipped: 0, reached: 15, bestStreak: 15, activeMs: 8000 };
  await putRuns(page, [
    makeRun({ id: 'open', end: null, closed: false, endedAt: null, summary: short }),
    makeRun({ id: 'left', end: 'left', startedAt: Date.now() - 60000, summary: short }),
  ]);
  await page.reload();
  await expect(page.locator('#runs-table tbody td:nth-child(7)')).toHaveText(['In progress', 'Left the game']);
  await expect(page.locator('.best-tile').nth(2)).toContainText('No run of at least 10 seconds and 10 correct digits yet');
});

test('on a phone, a legend that wraps onto two lines moves the plot down', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/stats.html');
  await seed(page, { count: 40 }); // all four modes, plus "Best so far"
  await expect(page.locator('#content')).toBeVisible();
  const layout = () => page.evaluate(() => {
    const c = echarts.getInstanceByDom(document.getElementById('chart-progress'));
    const view = c.getViewOfComponentModel(c.getModel().getComponent('legend'));
    const r = view.group.getBoundingRect();
    return { legendBottom: view.group.y + r.y + r.height, top: c.getOption().grid[0].top };
  });
  const phone = await layout();
  expect(phone.legendBottom).toBeGreaterThan(40); // two lines
  expect(phone.top).toBe(Math.ceil(phone.legendBottom) + 14);
  // Wider, the legend fits on one line and the plot moves back up.
  await page.setViewportSize({ width: 1280, height: 900 });
  await expect.poll(async () => (await layout()).top).toBe(40);
});

test('the empty speed chart rewraps its message after a resize', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/stats.html');
  const short = { typed: 15, correct: 15, wrong: 0, fixed: 0, missed: 0, skipped: 0, reached: 15, bestStreak: 15, activeMs: 8000 };
  await putRuns(page, [makeRun({ summary: short })]);
  await page.reload();
  const message = () => page.evaluate(() => {
    const el = document.getElementById('chart-speed');
    const [g] = echarts.getInstanceByDom(el).getOption().graphic[0].elements;
    return { text: g.style.text, width: g.style.width, chart: el.clientWidth };
  });
  await expect.poll(async () => (await message()).text).toBe('No run of at least 10 seconds and 10 correct digits yet');
  await page.setViewportSize({ width: 1280, height: 900 });
  await expect.poll(async () => { const m = await message(); return m.width === m.chart - 40 && m.chart > 800; }).toBe(true);
});

test('mistakes by digit for DOOM: one row per value, and the pause before each value', async ({ page }) => {
  await page.goto('/stats.html');
  const summary = { typed: 3, correct: 3, wrong: 0, fixed: 0, missed: 0, skipped: 0, reached: 3, bestStreak: 3, activeMs: 7000 };
  await putRuns(page, [
    makeRun({
      seq: 'doom', summary, timeline: [
        [0, '+', '0', 'c', 0], [1000, '+', ' ', 'c', null], [3000, '+', '8', 'c', 1], [3500, '+', ' ', 'c', null],
        [6000, '+', '1', 'c', 2], [6100, '+', '0', 'c', 2], [6200, '+', '9', 'c', 2],
      ],
    }),
    // Engine 1 gave characters their index as the position: left out.
    makeRun({
      seq: 'doom', engine: 1, startedAt: Date.now() - 1000, summary, timeline: [
        [0, '+', '0', 'c', 0], [100, '+', ' ', 'c', 1], [200, '+', '8', 'c', 2], [300, '+', ' ', 'c', 3],
        [400, '+', '1', 'c', 4], [500, '+', '0', 'c', 5], [600, '+', '9', 'c', 6],
      ],
    }),
  ]);
  await page.reload();
  await page.locator('#positions-section').scrollIntoViewIfNeeded();
  await expect(page.locator('#chart-positions')).toHaveAttribute('aria-label', /each of 3 values/);
  const got = await page.evaluate(() => {
    const o = echarts.getInstanceByDom(document.getElementById('chart-positions')).getOption();
    return { labels: o.xAxis[0].data, pauses: o.series[1].data };
  });
  expect(got.labels).toEqual(['0', '1', '2']);
  expect(got.pauses).toEqual([null, 2000, 2500]);
});
