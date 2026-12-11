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
  await expect(page.locator('#empty')).toHaveText('No runs recorded.');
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

// Errors by digit (#chart-positions) and Time taken by digit (#chart-times).
function positionsOption(page) {
  return page.evaluate(() => {
    const opt = id => echarts.getInstanceByDom(document.getElementById(id)).getOption();
    const e = opt('chart-positions');
    const t = opt('chart-times');
    return {
      labels: e.xAxis[0].data, wrong: e.series[0].data,
      timeLabels: t.xAxis[0].data, pauses: t.series[0].data,
      zoom: [...e.dataZoom, ...t.dataZoom].map(z => [z.type, z.startValue, z.endValue]),
    };
  });
}

async function openPositions(page) {
  await page.locator('#positions-section').scrollIntoViewIfNeeded();
  await expect(page.locator('#chart-positions')).toHaveAttribute('aria-label', /digits/);
  await expect(page.locator('#chart-times')).toHaveAttribute('aria-label', /digits/);
}

// The rows each chart shows: [first, last] row index of its x-axis.
function zoomWindows(page) {
  return page.evaluate(() => ['chart-positions', 'chart-times'].map(id =>
    echarts.getInstanceByDom(document.getElementById(id)).getModel().getComponent('xAxis', 0).axis.scale.getExtent()));
}

// Where a row's label is on the page, in each chart.
function pageXs(page, label) {
  return page.evaluate(label => ['chart-positions', 'chart-times'].map((id) => {
    const el = document.getElementById(id);
    const c = echarts.getInstanceByDom(el);
    return el.querySelector('canvas').getBoundingClientRect().left + c.convertToPixel({ xAxisIndex: 0 }, label);
  }), label);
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
  await expect(row.locator('td').nth(1)).toHaveText('Hardcore → Practice');
  // toHaveText reads a no-break space as a space. The one after the arrow
  // keeps it with the next mode when the cell wraps.
  expect(await row.locator('td').nth(1).evaluate(el => el.textContent)).toBe('Hardcore →\u00a0Practice');
  await expect(row.locator('td').nth(6)).toHaveText('Restarted');

  await openPositions(page);
  expect((await positionsOption(page)).wrong).toEqual([0, 0, 0, 0, 0, 1, 0, 0, 0, 0]);

  await page.evaluate(() => document.querySelector('#mode-filter input[value="hardcore"]').click());
  await expect(furthest).toHaveText('5');
  await expect(row.locator('td').nth(2)).toHaveText('5');
  await expect(page.locator('.best-tile a.best-run').first()).toContainText('Replay: Hardcore → Practice · ');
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

test('errors by digit: a left-out digit counts once, at its own position', async ({ page }) => {
  // Practice, checking each digit as it is typed: 1415 9 6 5 3 leaves out the 2.
  await page.goto('/');
  await page.evaluate(() => PiRecorder.ready);
  await page.locator('#practice-switch').check();
  await page.locator('#practice-switch').evaluate(el => el.blur());
  for (const d of '14159653') await page.keyboard.press(d);
  await page.locator('#reset-btn').click();
  // A reload before the run is written would lose it.
  const closedRuns = () => page.evaluate(async () => (await RunStore.summaries()).filter(r => r.closed).length);
  await expect.poll(closedRuns).toBe(1);
  // The same with delayed checking: the digits are checked on Enter.
  await page.evaluate(() => localStorage.setItem('pi-delayed-checking', '1'));
  await page.reload();
  await page.evaluate(() => PiRecorder.ready);
  await page.locator('#practice-switch').check();
  await page.locator('#practice-switch').evaluate(el => el.blur());
  for (const d of '14159653') await page.keyboard.press(d);
  await page.keyboard.press('Enter');
  await page.locator('#reset-btn').click();
  await expect.poll(closedRuns).toBe(2);

  await page.goto('/stats.html');
  await openPositions(page);
  const { labels, wrong } = await positionsOption(page);
  expect(labels.slice(0, 9)).toEqual(['1', '2', '3', '4', '5', '6', '7', '8', '9']);
  // Digit 6 (the 2) is an error in both runs; digits 7 and 8 in neither.
  expect(wrong.slice(0, 9)).toEqual([0, 0, 0, 0, 0, 2, 0, 0, 0]);
  // Digit 6 was never typed, so no time was measured for it.
  const tip = await page.evaluate(() => echarts.getInstanceByDom(document.getElementById('chart-times'))
    .getOption().tooltip[0].formatter([{ dataIndex: 5 }]));
  expect(tip).toBe('<b>Digit 6</b> is 2<br>Time taken: not measured for a missed digit<br>Error in 2 of the 2 runs that reached digit 6');
});

test('errors and time taken by digit: a run that skipped ahead adds rows only where it typed', async ({ page }) => {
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
  const { labels, timeLabels, zoom } = await positionsOption(page);
  expect(labels.length).toBe(41);
  expect(labels[20]).toBe('…');
  expect(labels[21]).toBe('300001');
  expect(timeLabels).toEqual(labels);
  // Both charts open on all 41 rows, counted in rows. With no more rows
  // than that, there is no slider.
  expect(zoom).toEqual([['inside', 0, 40], ['inside', 0, 40]]);
  await expect(page.locator('#chart-positions')).toHaveAttribute('aria-label', 'No errors at any of 40 digits.');
  await expect(page.locator('#chart-times')).toHaveAttribute('aria-label', 'Median time taken to type each of 40 digits. Longest: 0.5 s for digit 2.');
  // With no error anywhere, the errors chart says so.
  expect(await page.evaluate(() => echarts.getInstanceByDom(document.getElementById('chart-positions'))
    .getOption().graphic[0].elements.map(e => e.style.text))).toEqual(['No errors in 2 runs']);
  // The gap row's tooltip is the same in both charts.
  const gapTips = await page.evaluate(() => ['chart-positions', 'chart-times'].map(id =>
    echarts.getInstanceByDom(document.getElementById(id)).getOption().tooltip[0].formatter([{ dataIndex: 20 }])));
  expect(gapTips).toEqual(['No run typed digits 21 to 300,000', 'No run typed digits 21 to 300,000']);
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
  await expect(page.locator('#runs-table tbody td:nth-child(7)')).toHaveText(['In progress', 'Interrupted']);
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

test('errors and time taken by position for DOOM: one row per value, and the time before each value\'s first digit', async ({ page }) => {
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
  await expect(page.locator('#chart-positions')).toHaveAttribute('aria-label', 'No errors at any of 3 positions.');
  await expect(page.locator('#chart-times')).toHaveAttribute('aria-label',
    'Median time taken to start typing the value at each of 3 positions. Longest: 2.5 s for position 3 (rndtable[2]).');
  const got = await positionsOption(page);
  // Numbered from 1, as the Furthest value tile counts them.
  expect(got.labels).toEqual(['1', '2', '3']);
  expect(got.pauses).toEqual([null, 2000, 2500]);
  // The run recorded by engine 1 is left out, and both sections say so.
  const based = 'Based on 1 of 2 runs. 1 run recorded by an older version of Pi Checker is left out.';
  await expect(page.locator('#positions-section .section-note')).toHaveText(based);
  await expect(page.locator('#times-note')).toHaveText(based);
  await expect(page.locator('#positions-desc')).toHaveText('Number of runs with an error at each position, out of the runs that reached it.');
  await expect(page.locator('#times-desc')).toHaveText('Median time taken to start typing each value, in seconds.');
  // DOOM's headings count values; the errors and time taken charts name
  // their x-axis "position", since DOOM's values are numbers too.
  await expect(page.locator('#positions-heading')).toHaveText('Errors by position');
  await expect(page.locator('#times-heading')).toHaveText('Time taken by position');
  await expect(page.locator('#progress-heading')).toHaveText('Furthest value in each run');
  await expect(page.locator('#furthest-heading')).toHaveText('Furthest value');
  await expect(page.locator('.best-tile .stat-label').first()).toHaveText('Furthest value');
  await expect(page.locator('.best-tile').nth(2)).toContainText('No run of at least 10 seconds and 10 correct values yet');
});

test('DOOM tooltips name each position by number and by its name in the C source, gaps included', async ({ page }) => {
  await page.goto('/stats.html');
  const summary = { typed: 4, correct: 4, wrong: 0, fixed: 0, missed: 0, skipped: 0, reached: 9, bestStreak: 2, activeMs: 7000 };
  const v = (t, ch, pos) => [t, '+', ch, 'c', pos];
  await putRuns(page, [makeRun({
    seq: 'doom', summary, timeline: [
      v(0, '0', 0), v(100, ' ', null), v(200, '8', 1), v(300, ' ', null),
      v(400, '2', 3), v(500, '2', 3), v(600, '0', 3), v(700, ' ', null),
      v(800, '7', 8), v(900, '4', 8),
    ],
  })]);
  await page.reload();
  await page.locator('#positions-section').scrollIntoViewIfNeeded();
  await expect(page.locator('#chart-positions')).toHaveAttribute('aria-label', /positions/);
  const tips = await page.evaluate(() => {
    const of = (id) => {
      const c = echarts.getInstanceByDom(document.getElementById(id));
      const fmt = c.getOption().tooltip[0].formatter;
      return c.getOption().xAxis[0].data.map((_, i) => fmt([{ dataIndex: i }]));
    };
    return {
      labels: echarts.getInstanceByDom(document.getElementById('chart-positions')).getOption().xAxis[0].data,
      errors: of('chart-positions'),
      times: of('chart-times'),
    };
  });
  expect(tips.labels).toEqual(['1', '2', '…', '4', '…', '9']);
  // Both charts name a position and its value the same way and give both
  // figures, the chart's own first.
  expect(tips.errors[3]).toBe('<b>Position 4 (rndtable[3])</b> is 220<br>No error in the 1 run that reached position 4'
    + '<br>Median time taken to start typing: 0.1 s');
  expect(tips.times[3]).toBe('<b>Position 4 (rndtable[3])</b> is 220<br>Median time taken to start typing: 0.1 s'
    + '<br>No error in the 1 run that reached position 4');
  // Nothing was typed before the first value, so no time was measured.
  expect(tips.errors[0]).toBe('<b>Position 1 (rndtable[0])</b> is 0<br>No error in the 1 run that reached position 1'
    + '<br>Time taken: not measured for the first value typed in a run or after a pause');
  expect(tips.times[0]).toBe('<b>Position 1 (rndtable[0])</b> is 0<br>Time taken: not measured for the first value typed in a run or after a pause'
    + '<br>No error in the 1 run that reached position 1');
  for (const t of [tips.errors, tips.times]) {
    expect(t[2]).toBe('No run typed the value at position 3 (rndtable[2])');
    expect(t[4]).toBe('No run typed the values at positions 5 to 8 (rndtable[4] to rndtable[7])');
  }
});

test('the errors and time taken charts\' loading spinners go when a filter already read is shown', async ({ page }) => {
  await page.goto('/stats.html');
  await page.addScriptTag({ path: SEED });
  await page.evaluate(() => seedRuns({ count: 40 }));
  await page.reload();
  await page.locator('#positions-section').scrollIntoViewIfNeeded();
  await expect(page.locator('#chart-positions')).toHaveAttribute('aria-label', /digits/);
  // Reading timelines takes 1.5 s from here on.
  await page.evaluate(() => {
    const timelines = RunStore.timelines.bind(RunStore);
    RunStore.timelines = ids => new Promise(r => setTimeout(r, 1500)).then(() => timelines(ids));
  });
  const choose = m => page.evaluate(m => document.querySelector(`#mode-filter input[value="${m}"]`).click(), m);
  const modes = await page.evaluate(() => [...document.querySelectorAll('#mode-filter input')].map(i => i.value));
  const [first, second] = modes.filter(m => m !== 'all');
  await choose(first);   // read, then drawn
  await page.waitForTimeout(1800);
  await choose(second);  // not read yet: the spinner shows
  await choose('all');   // read before, not the one drawn: drawn at once
  const loading = () => page.evaluate(() => ['chart-positions', 'chart-times'].map(id =>
    !!echarts.getInstanceByDom(document.getElementById(id))._loadingFX));
  await expect.poll(loading).toEqual([false, false]);
  await page.waitForTimeout(1800);
  expect(await loading()).toEqual([false, false]);
});

test('DOOM Nightmare: the value that ended the run is an error in the chart and the table', async ({ page }) => {
  await page.goto('/');
  await page.evaluate(() => PiRecorder.ready);
  await page.locator('#settings-toggle').click();
  await page.locator('#sequence').selectOption('doom');
  await page.locator('#settings-close').click();
  await page.keyboard.type('0,8,109,9'); // 220 goes at rndtable[3]
  await page.locator('#reset-btn').click();
  await page.locator('#history-link').click();
  await expect(page).toHaveURL(/stats\.html#doom$/);
  const row = page.locator('#runs-table tbody tr').first();
  await expect(row.locator('td').nth(4)).toHaveText('1');
  await page.locator('#positions-section').scrollIntoViewIfNeeded();
  await expect(page.locator('#chart-positions')).toHaveAttribute('aria-label', /positions/);
  expect((await positionsOption(page)).wrong).toEqual([0, 0, 0, 1]);
});

test('a run stored with a mode change before its first digit counts in the mode it was typed in', async ({ page }) => {
  // As recorded before a run began at its first entry: a skip in Hardcore
  // began the run, then Practice was turned on and 10 digits typed.
  await page.goto('/stats.html');
  const zero = { typed: 0, correct: 0, wrong: 0, fixed: 0, missed: 0, skipped: 0, reached: 0, bestStreak: 0, activeMs: 0 };
  await putRuns(page, [makeRun({
    mode: 'hardcore', modes: ['hardcore', 'practice'], seqOffset: 1, modeSummary: zero,
    summary: { ...zero, typed: 10, correct: 10, reached: 11, bestStreak: 10, activeMs: 5000 },
    timeline: [[0, 'm', 'practice'], ...typedTimeline('4159265358', 1).map(([t, ...ev]) => [t + 1000, ...ev])],
  })]);
  await page.reload();
  await expect(page.locator('#mode-filter label')).toHaveText(['All 1', 'Practice 1']);
  await page.evaluate(() => document.querySelector('#mode-filter input[value="practice"]').click());
  await expect(page.locator('.best-tile').first().locator('.best-value')).toHaveText('11');
  await expect(page.locator('#runs-table tbody td').nth(1)).toHaveText('Practice');
  await openPositions(page);
  expect((await positionsOption(page)).labels).toEqual(['2', '3', '4', '5', '6', '7', '8', '9', '10', '11']);
});

test('DOOM Nightmare continued in practice: the Nightmare part keeps the value that ended it', async ({ page }) => {
  await page.goto('/');
  await page.evaluate(() => PiRecorder.ready);
  await page.locator('#settings-toggle').click();
  await page.locator('#sequence').selectOption('doom');
  await page.locator('#settings-close').click();
  await page.keyboard.type('0,9'); // 8 goes second
  await page.locator('#continue-btn').click();
  await page.keyboard.press('Backspace');
  await page.keyboard.type('8,109,');
  await page.evaluate(() => PiRecorder.flush());
  const kinds = await page.evaluate(async () => (await RunStore.all())[0].timeline.map(ev => ev[1]).join(''));
  // The end, then the mode change, then what practice changed.
  expect(kinds).toMatch(/^[^m]*em[^m]*$/);
  await page.locator('#reset-btn').click();
  await page.locator('#history-link').click();
  await expect(page.locator('#runs-heading')).toHaveText('Runs (1)');
  await page.locator('#positions-section').scrollIntoViewIfNeeded();
  await expect(page.locator('#chart-positions')).toHaveAttribute('aria-label', /positions/);
  expect((await positionsOption(page)).wrong).toEqual([0, 1, 0]);
  await page.evaluate(() => document.querySelector('#mode-filter input[value="hardcore"]').click());
  await expect.poll(async () => (await positionsOption(page)).wrong).toEqual([0, 1]);
  await expect(page.locator('#runs-table tbody td').nth(1)).toHaveText('Nightmare → Hey, not too rough');
});

test('a stored run whose first mode has only skipped entries: its typing counts in the mode after the change', async ({ page }) => {
  // As recorded before a skip stopped splitting a run: three skipped values
  // in Nightmare, then Practice, then five values typed.
  await page.goto('/stats.html');
  const zero = { typed: 0, correct: 0, wrong: 0, fixed: 0, missed: 0, skipped: 3, reached: 0, bestStreak: 0, activeMs: 0 };
  const skip = (ch, pos) => [0, '+', ch, 'cs', pos];
  const typed = [];
  let t = 1000;
  for (const [value, pos] of [['220', 3], ['222', 4], ['241', 5], ['149', 6], ['107', 7]]) {
    for (const ch of value) typed.push([t += 300, '+', ch, 'c', pos]);
    typed.push([t += 100, '+', ' ', 'c', null]);
  }
  await putRuns(page, [makeRun({
    seq: 'doom', engine: 3, mode: 'hardcore', modes: ['hardcore', 'practice'], modeSummary: zero,
    summary: { ...zero, typed: 5, correct: 5, reached: 8, bestStreak: 5, activeMs: 6000 },
    timeline: [skip('0', 0), skip(' ', null), skip('8', 1), skip(' ', null), skip('1', 2), skip('0', 2), skip('9', 2), skip(' ', null),
      [800, 'm', 'practice'], ...typed],
  })]);
  await page.reload();
  await expect(page.locator('#mode-filter label')).toHaveText(['All 1', 'Hey, not too rough 1']);
  await page.evaluate(() => document.querySelector('#mode-filter input[value="practice"]').click());
  await page.locator('#positions-section').scrollIntoViewIfNeeded();
  await expect(page.locator('#chart-positions')).toHaveAttribute('aria-label', /any of 5 positions/);
  expect((await positionsOption(page)).labels).toEqual(['4', '5', '6', '7', '8']);
});

test('the errors and time taken charts put each position at the same x, also after a zoom and a resize', async ({ page }) => {
  await page.goto('/stats.html');
  // The errors chart's y-axis labels are whole numbers ("1"), the time taken
  // chart's are seconds ("0.5"), which are wider.
  const timeline = typedTimeline('1415926535');
  timeline[2] = [1000, '+', '2', 'w', 2];
  await putRuns(page, [makeRun({ timeline })]);
  await page.reload();
  await openPositions(page);
  const aligned = async (label) => {
    const [upper, lower] = await pageXs(page, label);
    expect(Math.abs(upper - lower)).toBeLessThan(0.5);
  };
  await aligned('3');
  // Zoomed in on digits 4 to 7, where no digit is wrong: the errors chart's
  // y-axis has other labels.
  await page.evaluate(() => echarts.getInstanceByDom(document.getElementById('chart-positions'))
    .dispatchAction({ type: 'dataZoom', startValue: 3, endValue: 6 }));
  expect(await zoomWindows(page)).toEqual([[3, 6], [3, 6]]);
  await aligned('5');
  // Still after the window is resized (the page redraws 150 ms after it).
  await page.setViewportSize({ width: 390, height: 844 });
  await expect.poll(() => page.evaluate(() =>
    echarts.getInstanceByDom(document.getElementById('chart-positions')).getWidth())).toBeLessThan(400);
  await page.waitForTimeout(300);
  await aligned('5');
});

test('Time taken by digit leaves out the wait between a run ending and Continue in practice', async ({ page }) => {
  await page.goto('/stats.html');
  await putRuns(page, [makeRun({
    mode: 'hardcore', modes: ['hardcore', 'practice'],
    timeline: [[0, '+', '1', 'c', 0], [400, '+', '4', 'c', 1], [800, '+', '9', 'w', 2], [800, 'e', 'failed'],
      [13000, 'm', 'practice'], [13500, '+', '1', 'w', 3], [14000, '+', '9', 'c', 4]],
  })]);
  await page.reload();
  await openPositions(page);
  expect((await positionsOption(page)).pauses).toEqual([null, 400, 400, null, 500]);
});

test('Time taken by digit leaves out the digit typed after a pause, or after the page was hidden', async ({ page }) => {
  await page.goto('/stats.html');
  await putRuns(page, [makeRun({
    timeline: [[0, '+', '1', 'c', 0], [400, '+', '4', 'c', 1], [900, 'p', 'pause'], [9000, 'r'], [9000, '+', '1', 'c', 2],
      [9600, '+', '5', 'c', 3], [9900, 'p', 'away'], [60000, 'r'], [61000, '+', '9', 'c', 4], [61700, '+', '2', 'c', 5]],
  })]);
  await page.reload();
  await openPositions(page);
  expect((await positionsOption(page)).pauses).toEqual([null, 400, null, 600, null, 700]);
  const tip = await page.evaluate(() => {
    const f = echarts.getInstanceByDom(document.getElementById('chart-times')).getOption().tooltip[0].formatter;
    return f([{ dataIndex: 2 }]);
  });
  expect(tip).toContain('Time taken: not measured for the first digit typed in a run or after a pause');
});

test('Time taken by digit leaves out the digit typed after a pause in which a digit was skipped', async ({ page }) => {
  await page.goto('/stats.html');
  await putRuns(page, [makeRun({
    timeline: [[0, '+', '1', 'c', 0], [400, '+', '4', 'c', 1], [900, 'p', 'pause'], [1900, '+', '1', 'cs', 2],
      [9000, 'r'], [9000, '+', '5', 'c', 3], [9600, '+', '9', 'c', 4]],
  })]);
  await page.reload();
  await openPositions(page);
  expect((await positionsOption(page)).pauses).toEqual([null, 400, null, null, 600]);
});

test('Errors by digit and Time taken by digit: two headings, two charts, one zoom range', async ({ page }) => {
  await page.goto('/stats.html');
  await seed(page, { count: 40 });
  await openPositions(page);
  await expect(page.locator('#positions-heading')).toHaveText('Errors by digit');
  await expect(page.locator('#times-heading')).toHaveText('Time taken by digit');
  await expect(page.locator('#positions-desc')).toHaveText('Number of runs with an error at each digit, out of the runs that reached it.');
  await expect(page.locator('#times-desc')).toHaveText('Median time taken to type each digit, in seconds.');
  await expect(page.locator('#positions-section .section-note')).toBeHidden();
  await expect(page.locator('#times-note')).toBeHidden();
  await expect(page.locator('#chart-positions')).toHaveAttribute('aria-label',
    /^Number of runs with an error at each of [\d,]+ digits\. Most errors at digit [\d,]+: [\d,]+ of the [\d,]+ runs that reached it\.$/);
  await expect(page.locator('#chart-times')).toHaveAttribute('aria-label',
    /^Median time taken to type each of [\d,]+ digits\. Longest: \d+\.\d s for digit [\d,]+\.$/);
  // More than 200 rows: both open on the first 200, and a slider under the
  // time taken chart moves along them. Some digits have errors, so the
  // errors chart has no message.
  const got = await positionsOption(page);
  expect(got.labels.length).toBeGreaterThan(200);
  expect(got.zoom).toEqual([['inside', 0, 199], ['inside', 0, 199], ['slider', 0, 199]]);
  expect(await page.evaluate(() => echarts.getInstanceByDom(document.getElementById('chart-positions'))
    .getOption().graphic[0].elements)).toEqual([]);
  expect(await zoomWindows(page)).toEqual([[0, 199], [0, 199]]);

  // Zooming either chart moves the other.
  const zoom = (id, range) => page.evaluate(([id, range]) =>
    echarts.getInstanceByDom(document.getElementById(id)).dispatchAction({ type: 'dataZoom', ...range }), [id, range]);
  await zoom('chart-positions', { startValue: 50, endValue: 99 });
  expect(await zoomWindows(page)).toEqual([[50, 99], [50, 99]]);
  await zoom('chart-times', { startValue: 10, endValue: 30 });
  expect(await zoomWindows(page)).toEqual([[10, 30], [10, 30]]);

  // The mouse wheel over the errors chart's plot zooms both.
  const point = await page.evaluate(() => {
    const el = document.getElementById('chart-positions');
    const c = echarts.getInstanceByDom(el);
    const box = el.querySelector('canvas').getBoundingClientRect();
    const [x, y] = c.convertToPixel({ gridIndex: 0 }, [20, 0]);
    return { x: box.left + x, y: box.top + y - 20 };
  });
  await page.mouse.move(point.x, point.y);
  await page.mouse.wheel(0, 400);
  await expect.poll(async () => {
    const [upper, lower] = await zoomWindows(page);
    return upper[1] - upper[0] > 20 && upper[0] === lower[0] && upper[1] === lower[1];
  }).toBe(true);

  // Dragging it sideways with the mouse pans both, and selects no text.
  const [start] = await zoomWindows(page);
  await page.mouse.down();
  await page.mouse.move(point.x - 60, point.y, { steps: 6 });
  await page.mouse.up();
  await expect.poll(async () => (await zoomWindows(page)).every(w => w[0] > start[0] && w[1] > start[1])).toBe(true);
  expect(await page.evaluate(() => String(getSelection()))).toBe('');
});

test.describe('on a touch screen', () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 411, height: 840 } });

  // A one-finger swipe, sent as the browser's own touch input, so the
  // browser decides whether it scrolls the page.
  async function swipe(page, from, by) {
    const cdp = await page.context().newCDPSession(page);
    const send = (type, touchPoints) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints });
    await send('touchStart', [from]);
    for (let i = 1; i <= 10; i++) {
      await send('touchMove', [{ x: from.x + by.x * i / 10, y: from.y + by.y * i / 10 }]);
      await page.waitForTimeout(16);
    }
    await send('touchEnd', []);
    await cdp.detach();
  }

  for (const id of ['chart-positions', 'chart-times']) {
    test(`a swipe up or down over ${id} scrolls the page; a swipe sideways moves both charts`, async ({ page }) => {
      await page.goto('/stats.html');
      await seed(page, { count: 40 });
      await openPositions(page);
      const zoom = [100, 150];
      await page.evaluate(([startValue, endValue]) => echarts.getInstanceByDom(document.getElementById('chart-times'))
        .dispatchAction({ type: 'dataZoom', startValue, endValue }), zoom);
      const middle = () => page.evaluate((id) => {
        const el = document.getElementById(id);
        el.scrollIntoView({ block: 'center' });
        const box = el.getBoundingClientRect();
        return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
      }, id);

      let from = await middle();
      const before = await page.evaluate(() => scrollY);
      await swipe(page, from, { x: 0, y: 150 });
      await expect.poll(() => page.evaluate(() => scrollY)).toBeLessThan(before - 80);
      expect(await zoomWindows(page)).toEqual([zoom, zoom]);

      from = await middle();
      const still = await page.evaluate(() => scrollY);
      await swipe(page, from, { x: -120, y: 0 });
      await expect.poll(async () => (await zoomWindows(page)).every(w => w[0] > zoom[0] && w[1] > zoom[1])).toBe(true);
      expect(await page.evaluate(() => scrollY)).toBe(still);
    });
  }
});

test('when the timelines can\'t be read, each section says so, with Reload, in place of its chart', async ({ page }) => {
  await page.goto('/stats.html');
  await putRuns(page, [makeRun({ timeline: typedTimeline('14159') })]);
  await page.reload();
  await expect(page.locator('#runs-heading')).toHaveText('Runs (1)');
  await page.evaluate(() => {
    window.readTimelines = RunStore.timelines;
    window.reads = 0;
    RunStore.timelines = () => {
      window.reads += 1;
      return new Promise((_, reject) => setTimeout(() => reject(new Error('The browser cancelled the storage request')), 300));
    };
    PiSync.status.changes += 1; // as after a sync: the runs are read again
    return PiStats.reload();
  });
  await page.locator('#positions-section').scrollIntoViewIfNeeded();
  // The browser's message gets a full stop, so Reload starts a new sentence.
  const message = "Couldn't read the digits typed in these runs: The browser cancelled the storage request. Reload";
  await expect(page.locator('#positions-error')).toHaveText(message);
  await expect(page.locator('#times-error')).toHaveText(message);
  // The message stays; the page doesn't keep trying.
  await page.waitForTimeout(1500);
  expect(await page.evaluate(() => window.reads)).toBe(1);
  await expect(page.locator('#positions-error button')).toHaveText('Reload');
  await expect(page.locator('#times-error button')).toHaveText('Reload');
  await expect(page.locator('#positions-heading')).toBeVisible();
  await expect(page.locator('#times-heading')).toBeVisible();
  for (const id of ['#chart-positions', '#chart-times', '#positions-caption', '#times-caption']) {
    await expect(page.locator(id)).toBeHidden();
  }
  // Read again: both charts are back, and the messages are gone.
  await page.evaluate(() => {
    RunStore.timelines = window.readTimelines;
    PiSync.status.changes += 1;
    return PiStats.reload();
  });
  await expect(page.locator('#chart-times')).toHaveAttribute('aria-label', /5 digits/);
  await expect(page.locator('#positions-error')).toBeHidden();
  await expect(page.locator('#times-error')).toBeHidden();
  for (const id of ['#chart-positions', '#chart-times', '#positions-caption', '#times-caption']) {
    await expect(page.locator(id)).toBeVisible();
  }
});

test('hovering a position in either chart draws a dashed line at it in the other one too', async ({ page }) => {
  await page.goto('/stats.html');
  await seed(page, { count: 10 });
  await openPositions(page);
  // Where the other chart's line is on the page, or null when it has none.
  const mirrored = id => page.evaluate((id) => {
    const el = document.getElementById(id);
    const c = echarts.getInstanceByDom(el);
    const line = (c.getOption().graphic || []).flatMap(g => g.elements || []).find(e => e.id === 'pointer');
    return line && !line.invisible ? el.querySelector('canvas').getBoundingClientRect().left + line.shape.x1 : null;
  }, id);
  // Moves the mouse to row 20 of one chart; returns that row's x on the page.
  const hover = async (id) => {
    const p = await page.evaluate((id) => {
      const el = document.getElementById(id);
      const c = echarts.getInstanceByDom(el);
      const box = el.querySelector('canvas').getBoundingClientRect();
      const g = c.getModel().getComponent('grid', 0).coordinateSystem.getRect();
      return { x: box.left + c.convertToPixel({ xAxisIndex: 0 }, 20), y: box.top + g.y + g.height / 2 };
    }, id);
    await page.mouse.move(p.x, p.y);
    return p.x;
  };
  const x = await hover('chart-positions');
  await expect.poll(async () => Math.abs((await mirrored('chart-times')) - x)).toBeLessThan(0.5);
  expect(await mirrored('chart-positions')).toBeNull();
  await hover('chart-times');
  await expect.poll(async () => Math.abs((await mirrored('chart-positions')) - x)).toBeLessThan(0.5);
  await expect.poll(() => mirrored('chart-times')).toBeNull();
  // Leaving the chart removes the line.
  await page.mouse.move(2, 2);
  await expect.poll(() => mirrored('chart-positions')).toBeNull();
});

test('with fewer than 2 digits typed, both sections are hidden', async ({ page }) => {
  await page.goto('/stats.html');
  const one = { typed: 1, correct: 1, wrong: 0, fixed: 0, missed: 0, skipped: 0, reached: 1, bestStreak: 1, activeMs: 1000 };
  await putRuns(page, [makeRun({ summary: one, timeline: typedTimeline('1') })]);
  await page.reload();
  await expect(page.locator('#runs-heading')).toHaveText('Runs (1)');
  await expect(page.locator('#positions-section')).toBeHidden();
  await expect(page.locator('#times-section')).toBeHidden();
});
