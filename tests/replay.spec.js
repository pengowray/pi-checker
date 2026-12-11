const { test, expect } = require('@playwright/test');

// The Replay page (replay.html): plays a stored run from its timeline.

async function typeDigits(page, digits) {
  for (const d of digits) await page.keyboard.press(d);
}

// Plays a short hardcore run in the game (14159, then a wrong 0), restarts,
// and returns the stored run's id.
async function playHardcoreRun(page) {
  await page.goto('/');
  await page.evaluate(() => PiRecorder.ready);
  await typeDigits(page, '14159');
  await page.keyboard.press('0');
  await page.locator('#reset-btn').click();
  await expect.poll(async () => (await page.evaluate(() => RunStore.all())).map(r => r.closed)).toEqual([true]);
  return page.evaluate(async () => (await RunStore.all())[0].id);
}

test('shows what the run was, and its final digits and counts at the end', async ({ page }) => {
  const id = await playHardcoreRun(page);
  await page.goto('/replay.html?id=' + encodeURIComponent(id));
  const failed = await page.evaluate(() => RunInfo.END_LABEL.failed);
  await expect(page.locator('#run-what')).toHaveText('π (pi) · Hardcore');
  await expect(page.locator('#run-when')).toContainText('Ended by: ' + failed);
  await expect(page.locator('#play-btn')).toHaveAttribute('data-state', 'play');
  // At 0:00 nothing has been typed yet.
  await expect(page.locator('#user-digits .digit')).toHaveCount(0);
  await expect(page.locator('#prefix')).toHaveText('3.');

  const max = await page.locator('#scrubber').getAttribute('max');
  await page.locator('#scrubber').fill(max);
  await expect(page.locator('#user-digits .digit')).toHaveCount(6);
  await expect(page.locator('#user-digits .digit.correct')).toHaveCount(5);
  await expect(page.locator('#user-digits .digit.wrong')).toHaveCount(1);
  await expect(page.locator('#user-digits .digit.wrong')).toHaveText('0');
  await expect(page.locator('#stat-correct')).toHaveText('5');
  await expect(page.locator('#stat-wrong')).toHaveText('1');
  // Counts that are 0 for the whole run have no tile.
  await expect(page.locator('#stat-fixed')).toBeHidden();
  await expect(page.locator('#stat-missed')).toBeHidden();
  await expect(page.locator('#stat-skipped')).toBeHidden();
  await expect(page.locator('#play-btn')).toHaveAttribute('data-state', 'again');

  // Home goes back to the start.
  await page.locator('#scrubber').press('Home');
  await expect(page.locator('#user-digits .digit')).toHaveCount(0);
  await expect(page.locator('#time-now')).toHaveText('0:00');
});

test('plays to the end at 100×, and Space plays and pauses', async ({ page }) => {
  const id = await playHardcoreRun(page);
  await page.goto('/replay.html?id=' + encodeURIComponent(id));
  await page.locator('label.mode-option:has(input[value="100"])').click();
  await expect(page.locator('input[name="speed"][value="100"]')).toBeChecked();
  await page.locator('#play-btn').click();
  await expect(page.locator('#play-btn')).toHaveAttribute('data-state', 'again');
  await expect(page.locator('#user-digits .digit')).toHaveCount(6);
  await expect(page.locator('#time-now')).toHaveText(await page.locator('#time-total').textContent());

  // Play again starts from 0:00 and plays the run (under a second) again.
  await page.locator('label.mode-option:has(input[value="1"])').click();
  await page.locator('#play-btn').click();
  await expect(page.locator('#play-btn')).toHaveAttribute('data-state', /pause|again/);
  await expect(page.locator('#play-btn')).toHaveAttribute('data-state', 'again');

  // Space plays, and pressed again pauses, before the run can end.
  await page.locator('#scrubber').press('Home');
  await expect(page.locator('#play-btn')).toHaveAttribute('data-state', 'play');
  await page.locator('#scrubber').blur();
  const states = await page.evaluate(() => {
    const space = () => document.body.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }));
    const state = () => document.getElementById('play-btn').dataset.state;
    space();
    const first = state();
    space();
    return [first, state(), PiReplay.now < PiReplay.total];
  });
  expect(states).toEqual(['pause', 'play', true]);
});

test('missed, fixed and skipped digits, groups, and shortened pauses', async ({ page }) => {
  await page.goto('/replay.html');
  await page.evaluate(() => RunStore.put({
    id: 'practice-run', v: 1, engine: 1, client: 'test', startedAt: Date.now(), endedAt: Date.now(), tz: 0,
    seq: 'pi', seqOffset: 0, mode: 'practice', settings: { 'pi-group-size': '3' }, end: 'restart',
    timeline: [
      [0, '+', '1', 'c', 0],
      [100, '+', '4', 'c', 1],
      [200, '+', '8', 'w', 2],
      [300, '-', 2],
      [400, '+', '1', 'cf', 2],
      [500, '+', '5', 'p', 3],
      [20500, '=', 3, 'c', 3],     // a 20 s pause
      [20600, '+', '2', 'c', 5, '9'], // 9 left out, then found
      [20700, '+', '6', 'cs', 6],
      [20800, 'e', 'restart'],
    ],
  }));
  await page.goto('/replay.html?id=practice-run');
  await expect(page.locator('#run-what')).toHaveText('π (pi) · Practice');
  for (const tile of ['fixed', 'missed', 'skipped']) await expect(page.locator('#stat-' + tile)).toBeVisible();

  // Just after the 4th digit is typed: 3 checked, 1 waiting.
  await page.evaluate(() => PiReplay.seek(501));
  await expect(page.locator('#user-digits .digit.pending')).toHaveText('5');
  await expect(page.locator('#user-digits .digit.corrected')).toHaveText('1');
  await expect(page.locator('#stat-correct')).toHaveText('2');
  await expect(page.locator('#stat-fixed')).toHaveText('1');

  await page.evaluate(() => PiReplay.seek(PiReplay.total));
  await expect(page.locator('#user-digits .digit.missed-marker')).toHaveText('9');
  await expect(page.locator('#user-digits .digit.skipped')).toHaveText('6');
  await expect(page.locator('#stat-correct')).toHaveText('4');
  await expect(page.locator('#stat-missed')).toHaveText('1');
  await expect(page.locator('#stat-skipped')).toHaveText('1');
  // Groups of 3 by display position (the missed digit takes a place). The
  // last group also holds the cursor and spacers, as in the game.
  await expect(page.locator('#user-digits .group')).toHaveText(['141', '592', /^6/]);

  // With pauses shortened (the default), the 20 s pause plays as 2 s: at
  // 100× the whole run plays in about 0.03 s instead of 0.2 s.
  await page.locator('#scrubber').press('Home');
  await page.locator('label.mode-option:has(input[value="100"])').click();
  await page.locator('#play-btn').click();
  await expect(page.locator('#play-btn')).toHaveAttribute('data-state', 'again', { timeout: 1000 });
  await expect(page.locator('#time-now')).toHaveText('0:21');
});

// The total agrees with the Time column in History (summary.activeMs).
test('time when Practice was paused, and the wait before Continue in practice, are left out', async ({ page }) => {
  await page.goto('/replay.html');
  await page.evaluate(() => RunStore.put({
    id: 'paused-run', v: 1, engine: 4, client: 'test', startedAt: Date.now(), endedAt: Date.now(), tz: 0,
    seq: 'pi', seqOffset: 0, mode: 'hardcore', modes: ['hardcore', 'practice'], settings: {}, end: 'restart',
    summary: { typed: 4, correct: 3, wrong: 1, reached: 3, bestStreak: 2, activeMs: 13000, awayMs: 2000 },
    timeline: [
      [0, '+', '1', 'c', 0],
      [1000, 'p', 'away'],      // the Hardcore clock runs on
      [3000, 'r'],
      [4000, '+', '3', 'w', 1],
      [4000, 'e', 'failed'],
      [64000, 'm', 'practice'], // 1 min later
      [65000, '-', 1],
      [66000, '+', '4', 'c', 1],
      [67000, 'p', 'pause'],    // 1 h
      [3667000, 'r'],
      [3667000, '+', '1', 'c', 2],
      [3673000, 'e', 'restart'],
    ],
  }));
  await page.goto('/replay.html?id=paused-run');
  await expect(page.locator('#time-total')).toHaveText('0:13');
  // 0:07.5: the digit typed after the pause is on the display.
  await page.evaluate(() => PiReplay.seek(7500));
  await expect(page.locator('#user-digits .digit')).toHaveText(['1', '4', '1']);

  // Before engine 4 the Practice clock ran on during pauses.
  await page.evaluate(async () => {
    const run = (await RunStore.all())[0];
    await RunStore.put({ ...run, id: 'old-run', engine: 3 });
  });
  await page.goto('/replay.html?id=old-run');
  await expect(page.locator('#time-total')).toHaveText('1:00:13');
});

test('a missing or unknown run id shows a message and a way back', async ({ page }) => {
  await page.goto('/replay.html?id=no-such-run');
  await expect(page.locator('#missing')).toBeVisible();
  await expect(page.locator('#missing-text')).toContainText('Run not found');
  await expect(page.locator('#missing-link')).toHaveAttribute('href', 'stats.html');
  await expect(page.locator('#player')).toBeHidden();

  await page.goto('/replay.html');
  await expect(page.locator('#missing-text')).toHaveText('No run chosen.');
  await expect(page.getByRole('link', { name: '← History' })).toHaveAttribute('href', 'stats.html');
});

test('DOOM: counts values, shows a left-out value, and names the expected value', async ({ page }) => {
  await page.goto('/');
  await page.evaluate(() => PiRecorder.ready);
  await page.locator('#practice-switch').check();
  await page.locator('#practice-switch').evaluate(el => el.blur());
  await page.locator('#settings-toggle').click();
  await page.locator('#sequence').selectOption('doom');
  await page.locator('#settings-close').click();
  // 0, then 109 with 8 left out, then a wrong 111 where 220 goes.
  await page.keyboard.type('0,109,111,');
  await page.locator('#reset-btn').click();
  await expect.poll(async () => (await page.evaluate(() => RunStore.all())).map(r => r.closed)).toEqual([true]);
  const id = await page.evaluate(async () => (await RunStore.all())[0].id);

  await page.goto('/replay.html?id=' + encodeURIComponent(id));
  // The run is read before the player shows: seek only once it has.
  await expect(page.locator('#player')).toBeVisible();
  await page.evaluate(() => PiReplay.seek(PiReplay.total));
  await expect(page.locator('#stat-correct')).toHaveText('2');
  await expect(page.locator('#stat-wrong')).toHaveText('1');
  await expect(page.locator('#stat-missed')).toHaveText('1');
  // The left-out 8, then a separator, before 109.
  await expect(page.locator('#user-digits .missed-marker')).toHaveText(['8', ' ']);
  await expect(page.locator('#user-digits .digit.wrong').first()).toHaveAttribute('title', 'expected 220');
});

test('DOOM: a run recorded before engine 2 still plays, counted by value', async ({ page }) => {
  await page.goto('/replay.html');
  // Engine 1 gave each character its index as the position.
  await page.evaluate(() => RunStore.put({
    id: 'doom-v1', v: 1, engine: 1, client: 'test', startedAt: Date.now(), endedAt: Date.now(), tz: 0,
    seq: 'doom', seqOffset: 0, mode: 'practice', settings: {}, end: 'restart',
    summary: { typed: 4, correct: 2, wrong: 0, fixed: 0, missed: 0, skipped: 0, reached: 4, bestStreak: 4, activeMs: 1000 },
    timeline: [
      [0, '+', '0', 'p', 0], [100, '+', ' ', 'c', 1], [100, '=', 0, 'c', 0],
      [200, '+', '8', 'p', 2], [300, '+', ' ', 'c', 3], [300, '=', 2, 'c', 2],
      [400, 'e', 'restart'],
    ],
  }));
  await page.goto('/replay.html?id=doom-v1');
  await expect(page.locator('#player')).toBeVisible();
  await page.evaluate(() => PiReplay.seek(PiReplay.total));
  await expect(page.locator('#stat-correct')).toHaveText('2');
  await expect(page.locator('#stat-wrong')).toHaveText('—');
});

test('a run continued in practice names both modes, and a run not ended says so', async ({ page }) => {
  await page.goto('/');
  await page.evaluate(() => PiRecorder.ready);
  await typeDigits(page, '14159');
  await page.keyboard.press('0');
  await page.locator('#continue-btn').click();
  await typeDigits(page, '9');
  await page.evaluate(() => PiRecorder.flush());
  const id = await page.evaluate(async () => (await RunStore.all())[0].id);
  await page.goto('/replay.html?id=' + encodeURIComponent(id));
  await expect(page.locator('#run-what')).toHaveText('π (pi) · Hardcore → Practice');
  await expect(page).toHaveTitle('Replay: π (pi), Hardcore → Practice · Pi Checker');
  await expect(page.locator('#run-when')).toContainText('· In progress');
});

test('a run with several skips before its first digit names the digit its typing started at', async ({ page }) => {
  // As runs were recorded before a run began at its first digit: seqOffset
  // at the first skip, each later skip an "o" event.
  await page.goto('/replay.html');
  await page.evaluate(() => RunStore.put({
    id: 'skips', v: 1, engine: 2, client: 'test', startedAt: Date.now(), endedAt: Date.now(), tz: 0,
    seq: 'pi', seqOffset: 1, mode: 'practice', settings: {}, end: 'restart',
    summary: { typed: 2, correct: 2, wrong: 0, fixed: 0, missed: 0, skipped: 0, reached: 7, bestStreak: 2, activeMs: 1000 },
    timeline: [
      [300, 'o', 2], [600, 'o', 5], [1000, '+', '2', 'c', 5], [1400, '+', '6', 'c', 6], [1500, 'e', 'restart'],
    ],
  }));
  await page.goto('/replay.html?id=skips');
  await expect(page.locator('#run-what')).toHaveText('π (pi) from digit 6 · Practice');
  await page.evaluate(() => PiReplay.seek(PiReplay.total));
  await expect(page.locator('#stat-skipped')).toHaveText('5');
});

test('a DOOM run that went on in practice: the mode names stay apart, and a wrong value ends it', async ({ page }) => {
  await page.goto('/');
  await page.evaluate(() => PiRecorder.ready);
  await page.locator('#settings-toggle').click();
  await page.locator('#sequence').selectOption('doom');
  await page.locator('#settings-close').click();
  await page.keyboard.type('0,9'); // 8 goes second: Nightmare ends
  await page.locator('#continue-btn').click();
  await page.evaluate(() => PiRecorder.flush());
  const id = await page.evaluate(async () => (await RunStore.all())[0].id);
  await page.goto('/replay.html?id=' + encodeURIComponent(id));
  await expect(page.locator('#run-what')).toHaveText('DOOM rndtable · Nightmare → Hey, not too rough');
  await page.evaluate(() => PiReplay.seek(PiReplay.total));
  await expect(page.locator('#stat-wrong')).toHaveText('1');
});

test('DOOM skips in Nightmare, then Practice: Replay names the one mode the values were typed in', async ({ page }) => {
  await page.goto('/');
  await page.evaluate(() => PiRecorder.ready);
  await page.locator('#settings-toggle').click();
  await page.locator('#sequence').selectOption('doom');
  await page.locator('#settings-close').click();
  await page.keyboard.press('v');
  await page.keyboard.press('v');
  await page.locator('#practice-switch').check();
  await page.locator('#practice-switch').evaluate(el => el.blur());
  await page.keyboard.type('109,220,222,');
  await page.locator('#reset-btn').click();
  await expect.poll(async () => (await page.evaluate(() => RunStore.all())).map(r => r.closed)).toEqual([true]);
  const id = await page.evaluate(async () => (await RunStore.all())[0].id);
  await page.goto('/replay.html?id=' + encodeURIComponent(id));
  await expect(page.locator('#run-what')).toHaveText('DOOM rndtable · Hey, not too rough');
});

test('a stored run whose first mode has only skipped entries is named by the mode after the change', async ({ page }) => {
  // As recorded before a skip stopped splitting a run: two skipped values
  // in Nightmare, then Practice, then typing.
  await page.goto('/replay.html');
  const zero = { typed: 0, correct: 0, wrong: 0, fixed: 0, missed: 0, skipped: 2, reached: 0, bestStreak: 0, activeMs: 0 };
  await page.evaluate((zero) => RunStore.put({
    id: 'skipped-first', v: 1, engine: 3, client: 'test', startedAt: Date.now(), endedAt: Date.now(), tz: 0,
    seq: 'doom', seqOffset: 0, mode: 'hardcore', modes: ['hardcore', 'practice'], settings: {}, end: 'restart',
    modeSummary: zero,
    summary: { ...zero, typed: 1, correct: 1, reached: 3, bestStreak: 1, activeMs: 1000 },
    timeline: [
      [0, '+', '0', 'cs', 0], [0, '+', ' ', 'cs', null], [0, '+', '8', 'cs', 1], [0, '+', ' ', 'cs', null],
      [800, 'm', 'practice'],
      [1000, '+', '1', 'c', 2], [1100, '+', '0', 'c', 2], [1200, '+', '9', 'c', 2], [1300, 'e', 'restart'],
    ],
  }), zero);
  await page.goto('/replay.html?id=skipped-first');
  await expect(page.locator('#run-what')).toHaveText('DOOM rndtable · Hey, not too rough');
});

test('a run that was left ends at its last change, not when the page was hidden', async ({ page }) => {
  await page.goto('/');
  await page.evaluate(() => PiRecorder.ready);
  await typeDigits(page, '141');
  await page.evaluate(() => PiRecorder.flush());
  const id = await page.evaluate(async () => {
    const run = (await RunStore.all())[0];
    Object.assign(run, { id: 'left-run', closed: true, end: 'left',
      timeline: [[0, '+', '1', 'c', 0], [500, 'p', 'away'], [9000, 'r'], [9500, '+', '4', 'c', 1], [60000, 'p', 'away']] });
    await RunStore.put(run);
    return run.id;
  });
  await page.goto('/replay.html?id=' + id);
  await expect.poll(() => page.evaluate(() => PiReplay.total)).toBe(9500);
  await page.evaluate(() => PiReplay.seek(PiReplay.total));
  await expect(page.locator('#user-digits .digit')).toHaveText(['1', '4']);
});
