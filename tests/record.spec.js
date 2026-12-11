const { test, expect } = require('@playwright/test');

// The run recorder (record.js) and the run store (runstore.js).

async function storedRuns(page) {
  return page.evaluate(() => RunStore.all());
}

async function typeDigits(page, digits) {
  for (const d of digits) await page.keyboard.press(d);
}

test.beforeEach(async ({ page }) => {
  await page.goto('/');
  await page.evaluate(() => PiRecorder.ready);
});

test('a hardcore run that fails is stored with its summary and timeline', async ({ page }) => {
  await typeDigits(page, '14159');
  await page.keyboard.press('0'); // wrong: 2 is next
  await expect.poll(async () => (await storedRuns(page)).length).toBe(1);
  const [run] = await storedRuns(page);
  expect(run.seq).toBe('pi');
  expect(run.mode).toBe('hardcore');
  expect(run.end).toBe('failed');
  expect(run.closed).toBe(false);
  expect(run.summary).toMatchObject({ correct: 5, wrong: 1, reached: 5, bestStreak: 5, typed: 6 });
  const adds = run.timeline.filter(ev => ev[1] === '+');
  expect(adds.map(ev => ev[2]).join('')).toBe('141590');
  expect(adds[0].slice(3)).toEqual(['c', 0]);
  expect(adds[5].slice(3)).toEqual(['w', 5]);
  expect(run.timeline.at(-1)[1]).toBe('e');
  // Times only go forward.
  const times = run.timeline.map(ev => ev[0]);
  expect([...times].sort((a, b) => a - b)).toEqual(times);

  // Restart closes it.
  await page.locator('#reset-btn').click();
  await expect.poll(async () => (await storedRuns(page))[0].closed).toBe(true);
  expect((await storedRuns(page))[0].end).toBe('failed');
});

test('practice: erasing, checking and the run closing on restart', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('pi-delayed-checking', '1'));
  await page.goto('/');
  await page.evaluate(() => PiRecorder.ready);
  await page.locator('#practice-switch').check();
  await page.locator('#practice-switch').evaluate(el => el.blur());
  await typeDigits(page, '149');
  await page.keyboard.press('Backspace');
  await typeDigits(page, '1');
  await page.keyboard.press('Enter'); // check now
  await page.locator('#reset-btn').click();
  await expect.poll(async () => (await storedRuns(page)).length).toBe(1);
  const [run] = await storedRuns(page);
  expect(run.mode).toBe('practice');
  expect(run.end).toBe('restart');
  expect(run.closed).toBe(true);
  const kinds = run.timeline.map(ev => ev[1]).join('');
  // The third digit makes the first one check (at most 2 unchecked by default).
  expect(kinds).toBe('++=+-+==e');
  expect(run.timeline.find(ev => ev[1] === '-')[2]).toBe(2);
  expect(run.summary).toMatchObject({ correct: 3, wrong: 0, reached: 3 });
});

test('a session with nothing typed is not stored', async ({ page }) => {
  await page.locator('#reset-btn').click();
  await page.waitForTimeout(200);
  expect(await storedRuns(page)).toEqual([]);
});

test('a run left open by an earlier page is closed as left', async ({ page }) => {
  await typeDigits(page, '14');
  await page.evaluate(() => PiRecorder.flush());
  await page.reload();
  await page.evaluate(() => PiRecorder.ready);
  const [run] = await storedRuns(page);
  expect(run.closed).toBe(true);
  expect(run.end).toBe('left');
  expect(run.summary.typed).toBe(2);
});

// The sequence selector is in the settings dialog.
async function setSequence(page, value) {
  await page.locator('#settings-toggle').click();
  await page.locator('#sequence').selectOption(value);
  await page.locator('#settings-close').click();
  await expect(page.locator('#settings-modal')).toBeHidden();
}

async function setPractice(page) {
  await page.locator('#practice-switch').check();
  await page.locator('#practice-switch').evaluate(el => el.blur());
}

// The run in progress, as written to the store.
async function flushedRun(page) {
  await page.evaluate(() => PiRecorder.flush());
  const runs = await storedRuns(page);
  expect(runs.length).toBe(1);
  return runs[0];
}

// What the timeline says each entry finally showed: [char, state, pos, missed].
function finalEntries(run) {
  const out = [];
  for (const ev of run.timeline) {
    if (ev[1] === '+') out.push([ev[2], ev[3], ev[4], ev[5] || '']);
    else if (ev[1] === '=') out[ev[2]] = [out[ev[2]][0], ev[3], ev[4], ev[5] || ''];
    else if (ev[1] === '-') out.length = ev[2];
  }
  return out;
}

test('DOOM: positions, furthest value and streak count values, not characters', async ({ page }) => {
  await setSequence(page, 'doom');
  await page.keyboard.type('0 8 109 ');
  const run = await flushedRun(page);
  expect(run.engine).toBe(4);
  expect(run.summary).toMatchObject({ correct: 3, wrong: 0, reached: 3, bestStreak: 3, typed: 3 });
  // Separators have no position; a value's characters share its index.
  expect(finalEntries(run).map(e => e[2])).toEqual([0, null, 1, null, 2, 2, 2, null]);
});

test('DOOM: wrong values reach nothing', async ({ page }) => {
  await setPractice(page);
  await setSequence(page, 'doom');
  await page.keyboard.type('999 999 ');
  const run = await flushedRun(page);
  expect(run.summary).toMatchObject({ correct: 0, wrong: 2, reached: 0, bestStreak: 0, typed: 2 });
});

test('DOOM with delayed checking: values count as soon as the game scores them', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('pi-delayed-checking', '1'));
  await page.goto('/');
  await page.evaluate(() => PiRecorder.ready);
  await setPractice(page);
  await setSequence(page, 'doom');
  await page.keyboard.type('0 8 109 ');
  const run = await flushedRun(page);
  expect(run.summary).toMatchObject({ correct: 3, reached: 3, bestStreak: 3 });
  expect(finalEntries(run).filter(e => e[0] !== ' ').map(e => e[1])).toEqual(['c', 'c', 'c', 'c', 'c']);
});

test('DOOM: a left-out value is recorded on the value typed after it', async ({ page }) => {
  await setPractice(page);
  await setSequence(page, 'doom');
  await page.keyboard.type('0,109,'); // 8 left out
  const run = await flushedRun(page);
  expect(run.summary).toMatchObject({ correct: 2, missed: 1, reached: 3, bestStreak: 1, typed: 2 });
  const entries = finalEntries(run);
  expect(entries[2]).toEqual(['1', 'c', 2, '8']);
  expect(entries[3]).toEqual(['0', 'c', 2, '']);
});

test('a hardcore run continued in practice keeps the hardcore part apart', async ({ page }) => {
  await typeDigits(page, '14159');
  await page.keyboard.press('0'); // wrong
  await page.locator('#continue-btn').click();
  await page.keyboard.press('Backspace');
  await typeDigits(page, '26535');
  let run = await flushedRun(page);
  expect(run.mode).toBe('hardcore');
  expect(run.modes).toEqual(['hardcore', 'practice']);
  expect(run.modeSummary).toMatchObject({ correct: 5, wrong: 1, reached: 5 });
  expect(run.summary).toMatchObject({ reached: 10 });
  // Carrying on after the end: the run has not ended.
  expect(run.end).toBe(null);
  expect(run.endedAt).toBe(null);
  expect(run.timeline.map(ev => ev[1]).join('')).toMatch(/^\+{6}e(=)*m/);

  await page.locator('#reset-btn').click();
  await expect.poll(async () => (await storedRuns(page))[0].closed).toBe(true);
  run = (await storedRuns(page))[0];
  expect(run.end).toBe('restart');
  expect(run.modeSummary.reached).toBe(5);
});

test('bullet: the first digit\'s bonus is in the timeline', async ({ page }) => {
  await page.locator('#settings-toggle').click();
  await page.locator('.mode-selector .mode-option:has(input[value="bullet"])').click();
  await page.locator('#settings-close').click();
  await typeDigits(page, '1');
  const run = await flushedRun(page);
  const budget = await page.evaluate(() => state.bulletBudget);
  const start = await page.evaluate(() => state.bulletStartSeconds);
  expect(budget).not.toBe(start);
  expect(run.timeline.map(ev => ev[1]).slice(0, 2)).toEqual(['+', '$']);
  expect(run.timeline[1][2]).toBe(budget);
});

test('time the device slept is in the timeline', async ({ page }) => {
  await typeDigits(page, '14');
  // performance.now() stops while asleep; the wall clock moves on 5 minutes.
  await page.evaluate(() => {
    const real = Date.now.bind(Date);
    Date.now = () => real() + 300000;
  });
  await typeDigits(page, '1');
  const run = await flushedRun(page);
  const times = run.timeline.map(ev => ev[0]);
  expect(times[2] - times[1]).toBeGreaterThanOrEqual(300000);
  expect([...times].sort((a, b) => a - b)).toEqual(times);
});

test('a run open in another tab is not closed as left', async ({ page, context }) => {
  await typeDigits(page, '14');
  await page.evaluate(() => PiRecorder.flush());
  const other = await context.newPage();
  await other.goto('/');
  await other.evaluate(() => PiRecorder.ready);
  let [run] = await storedRuns(other);
  expect(run.closed).toBe(false);
  expect(run.end).toBe(null);

  // Once its page is gone, the next game page closes it.
  await page.close();
  await other.reload();
  await other.evaluate(() => PiRecorder.ready);
  [run] = await storedRuns(other);
  expect(run.closed).toBe(true);
  expect(run.end).toBe('left');
});

test('the last write of a run is tried again when it fails', async ({ page }) => {
  await setPractice(page);
  await typeDigits(page, '14');
  await page.evaluate(() => {
    const put = RunStore.put.bind(RunStore);
    let failed = false;
    RunStore.put = (r) => {
      if (r.closed && !failed) { failed = true; return Promise.reject(new Error('test failure')); }
      return put(r);
    };
  });
  await page.locator('#reset-btn').click();
  await expect.poll(async () => (await storedRuns(page)).map(r => [r.closed, r.end])).toEqual([[true, 'restart']]);
});

test('a run ended by changing the sequence keeps its own sequence\'s counting', async ({ page }) => {
  page.on('dialog', d => d.accept()); // "Switching sequence will reset your current progress."
  await setPractice(page);
  await setSequence(page, 'doom');
  await page.keyboard.type('0 8 109 ');
  await setSequence(page, 'pi');
  await typeDigits(page, '14159');
  await setSequence(page, 'doom');
  await expect.poll(async () => (await storedRuns(page)).filter(r => r.closed).length).toBe(2);
  const runs = await storedRuns(page);
  const doom = runs.find(r => r.seq === 'doom');
  const pi = runs.find(r => r.seq === 'pi');
  expect(doom.summary).toMatchObject({ correct: 3, reached: 3, typed: 3 });
  expect(finalEntries(doom).map(e => e[2])).toEqual([0, null, 1, null, 2, 2, 2, null]);
  expect(pi.summary).toMatchObject({ correct: 5, reached: 5, typed: 5 });
});

test('without Web Locks, a game page closes every run left open', async ({ page, context }) => {
  await typeDigits(page, '14');
  await page.evaluate(() => PiRecorder.flush());
  const other = await context.newPage();
  await other.addInitScript(() => Object.defineProperty(Navigator.prototype, 'locks', { get: () => undefined }));
  await other.goto('/');
  await other.evaluate(() => PiRecorder.ready);
  const [run] = await storedRuns(other);
  expect(run.closed).toBe(true);
  expect(run.end).toBe('left');
});

test('the sequence data of a run is the data it is scored against once the long digits arrive', async ({ page }) => {
  await typeDigits(page, '14');
  // As when long/pi.js arrives after the run began.
  const len = await page.evaluate(() => { SEQUENCES.pi.digits += '0123'; return SEQUENCES.pi.digits.length; });
  await typeDigits(page, '1');
  const run = await flushedRun(page);
  expect(run.seqData.len).toBe(len);
});

test('skips before the first digit set the starting point; the run starts in the mode it was typed in', async ({ page }) => {
  // Hardcore (the default): skip three digits, then turn Practice on and type.
  for (let i = 0; i < 3; i++) await page.keyboard.press('v');
  await setPractice(page);
  await typeDigits(page, '5926535897');
  await page.locator('#reset-btn').click();
  await expect.poll(async () => (await storedRuns(page)).map(r => r.closed)).toEqual([true]);
  const [run] = await storedRuns(page);
  expect(run.seqOffset).toBe(3);
  expect(run.mode).toBe('practice');
  expect(run.modes).toEqual(['practice']);
  expect(run.modeSummary).toBeUndefined();
  expect(run.summary).toMatchObject({ correct: 10, reached: 13 });
  // The timeline starts at the first digit, with no mode change or skip in it
  // (its time can be a few ms above 0 when the machine is busy).
  const kinds = run.timeline.map(ev => ev[1]);
  expect(kinds[0]).toBe('+');
  expect(run.timeline[0][0]).toBeLessThan(100);
  expect(kinds.filter(k => k === 'm' || k === 'o')).toEqual([]);
});

test('DOOM Nightmare: the value that ends the run counts as wrong, at its position', async ({ page }) => {
  await setSequence(page, 'doom'); // hardcore, called Nightmare
  await page.keyboard.type('0,8,109,9'); // 220 goes at rndtable[3]
  await expect.poll(async () => (await storedRuns(page)).map(r => r.end)).toEqual(['failed']);
  let [run] = await storedRuns(page);
  expect(run.summary).toMatchObject({ typed: 4, correct: 3, wrong: 1, missed: 0, reached: 3 });
  expect(run.timeline.filter(ev => ev[1] === '+').at(-1).slice(1)).toEqual(['+', '9', 'w', 3]);

  // 8 is the value after 0, but a run that has ended can't count it as one
  // typed after a left-out value: it is wrong where 0 goes.
  await page.locator('#reset-btn').click();
  await page.keyboard.type('8');
  await expect.poll(async () => (await storedRuns(page)).filter(r => !r.closed).map(r => r.end)).toEqual(['failed']);
  run = (await storedRuns(page)).find(r => !r.closed);
  expect(run.summary).toMatchObject({ typed: 1, correct: 0, wrong: 1, missed: 0, reached: 0 });
  expect(run.timeline.find(ev => ev[1] === '+').slice(1)).toEqual(['+', '8', 'w', 0]);
});

test('a sprint continued in practice: the sprint part is the same whatever the practice checking setting', async ({ page }) => {
  page.on('dialog', d => d.accept()); // "Your sprint session will end. Continue in practice mode?"
  const parts = [];
  for (const delayed of ['0', '1']) {
    await page.evaluate(v => { localStorage.clear(); localStorage.setItem('pi-delayed-checking', v); }, delayed);
    await page.evaluate(() => new Promise((res, rej) => {
      const req = indexedDB.deleteDatabase('pi-checker');
      req.onsuccess = res; req.onerror = rej; req.onblocked = res;
    })).catch(() => {});
    await page.reload();
    await page.evaluate(() => PiRecorder.ready);
    await page.evaluate(async () => { for (const r of await RunStore.summaries()) await RunStore.delete(r.id); });
    await page.locator('#settings-toggle').click();
    await page.locator('.mode-selector .mode-option:has(input[value="sprint"])').click();
    await page.locator('#settings-close').click();
    await typeDigits(page, '14159'); // all five wait to be checked
    await page.locator('#settings-toggle').click();
    await page.locator('.mode-selector .mode-option:has(input[value="practice"])').click();
    await page.locator('#settings-close').click();
    const run = await flushedRun(page);
    const kinds = run.timeline.map(ev => ev[1]).join('');
    const { activeMs, ...counts } = run.modeSummary;
    parts.push({ counts, beforeChange: kinds.slice(0, kinds.indexOf('m')) });
  }
  expect(parts[0].counts).toMatchObject({ typed: 5, correct: 0, reached: 0 });
  expect(parts[1]).toEqual(parts[0]);
  expect(parts[0].beforeChange).toBe('+++++');
});

// A paste as the browser sends it (Ctrl+V).
async function paste(page, text) {
  await page.evaluate((text) => {
    const data = new DataTransfer();
    data.setData('text', text);
    document.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  }, text);
}

// The run's mode is the one its first typed entry was made in: skipped and
// pasted entries before the mode change don't split the run.
async function expectOneModeRun(page, mode) {
  await page.locator('#reset-btn').click();
  await expect.poll(async () => (await storedRuns(page)).map(r => r.closed)).toEqual([true]);
  const [run] = await storedRuns(page);
  expect(run.mode).toBe(mode);
  expect(run.modes).toEqual([mode]);
  expect(run.modeSummary).toBeUndefined();
  expect(run.timeline.map(ev => ev[1])).not.toContain('m');
  return run;
}

test('DOOM: skips in Nightmare, then Practice, then typing: one practice run', async ({ page }) => {
  await setSequence(page, 'doom'); // hardcore, called Nightmare; V adds skipped values
  for (let i = 0; i < 3; i++) await page.keyboard.press('v');
  await setPractice(page);
  await page.keyboard.type('220,222,241,149,107,');
  const run = await expectOneModeRun(page, 'practice');
  expect(run.summary).toMatchObject({ typed: 5, correct: 5, skipped: 3, reached: 8 });
});

test('a paste in Hardcore, then Practice, then typing: one practice run', async ({ page }) => {
  await paste(page, '14159');
  await setPractice(page);
  await typeDigits(page, '2653589793');
  const run = await expectOneModeRun(page, 'practice');
  expect(run.summary).toMatchObject({ typed: 10, correct: 10, reached: 15 });
});

test('a sprint digit typed and erased, then Practice: one practice run', async ({ page }) => {
  page.on('dialog', d => d.accept()); // "Your sprint session will end. Continue in practice mode?"
  await page.locator('#settings-toggle').click();
  await page.locator('.mode-selector .mode-option:has(input[value="sprint"])').click();
  await page.locator('#settings-close').click();
  await typeDigits(page, '1');
  await page.keyboard.press('Backspace');
  await page.locator('#settings-toggle').click();
  await page.locator('.mode-selector .mode-option:has(input[value="practice"])').click();
  await page.locator('#settings-close').click();
  await typeDigits(page, '14');
  await expectOneModeRun(page, 'practice');
});

test('Restart while a practice run is paused: the run ends at the pause', async ({ page }) => {
  await setPractice(page);
  await typeDigits(page, '14159265');
  await page.locator('#stop-btn').click();
  await page.waitForTimeout(1500);
  await page.locator('#reset-btn').click();
  await expect.poll(async () => (await storedRuns(page)).map(r => r.closed)).toEqual([true]);
  const [run] = await storedRuns(page);
  const end = run.timeline.at(-1);
  expect(end[1]).toBe('e');
  // Replay's length (the time of the 'e') is History's Time (activeMs), not
  // the time of the Restart 1.5 s later.
  expect(Math.abs(end[0] - run.summary.activeMs)).toBeLessThan(400);
});

test('Restart while paused after erasing a digit: times still only go forward', async ({ page }) => {
  await setPractice(page);
  await typeDigits(page, '14159');
  await page.locator('#stop-btn').click();
  await page.waitForTimeout(500);
  await page.keyboard.press('Backspace'); // erases without ending the pause
  await page.locator('#reset-btn').click();
  await expect.poll(async () => (await storedRuns(page)).map(r => r.closed)).toEqual([true]);
  const [run] = await storedRuns(page);
  const times = run.timeline.map(ev => ev[0]);
  expect([...times].sort((a, b) => a - b)).toEqual(times);
  expect(run.timeline.map(ev => ev[1]).join('')).toMatch(/-e$/);
});

test('a wrong paste ends Hardcore, then Continue in practice: one practice run that Replay plays to its end', async ({ page }) => {
  await paste(page, '14158'); // the last digit is wrong: Hardcore ends
  await expect(page.locator('#continue-btn')).toBeVisible();
  await page.locator('#continue-btn').click();
  await page.keyboard.press('Backspace');
  await typeDigits(page, '926');
  const run = await expectOneModeRun(page, 'practice');
  expect(run.end).toBe('restart');
  expect(run.timeline.map(ev => ev[1]).join('')).toMatch(/^\+{5}e.*e$/);
  await page.goto('/replay.html?id=' + encodeURIComponent(run.id));
  await expect(page.locator('#run-what')).toHaveText('π (pi) · Practice');
  // The third digit typed is still waiting to be checked at the Restart.
  await page.evaluate(() => PiReplay.seek(PiReplay.total));
  await expect(page.locator('#stat-correct')).toHaveText('2');
  await expect(page.locator('#stat-skipped')).toHaveText('4');
});

// Whether the page is hidden, as another app or tab in front makes it.
async function setHidden(page, hidden) {
  await page.evaluate((hidden) => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (hidden ? 'hidden' : 'visible') });
    document.dispatchEvent(new Event('visibilitychange'));
  }, hidden);
}

const kinds = run => run.timeline.map(ev => (ev[1] === 'p' ? `p(${ev[2]})` : ev[1])).join('');

test('a run is stored 2 seconds after the last digit, with the page still open', async ({ page }) => {
  await typeDigits(page, '141');
  expect(await storedRuns(page)).toEqual([]);
  await expect.poll(async () => (await storedRuns(page)).map(r => r.summary.typed), { timeout: 4000 }).toEqual([3]);
  // Typing on: the stored run is brought up to date the same way.
  await typeDigits(page, '59');
  await expect.poll(async () => (await storedRuns(page)).map(r => [r.summary.typed, r.closed]), { timeout: 4000 }).toEqual([[5, false]]);
});

test('Pause in practice is in the timeline, and typing a digit ends it', async ({ page }) => {
  await setPractice(page);
  await typeDigits(page, '1415');
  await page.locator('#stop-btn').click();
  await page.waitForTimeout(300);
  await typeDigits(page, '92');
  await page.locator('#reset-btn').click();
  await expect.poll(async () => (await storedRuns(page)).map(r => r.closed)).toEqual([true]);
  const [run] = await storedRuns(page);
  expect(kinds(run).replace(/=/g, '')).toBe('++++p(pause)r++e');
  const times = run.timeline.map(ev => ev[0]);
  expect([...times].sort((a, b) => a - b)).toEqual(times);
});

test('time with the page hidden is in the timeline, once when practice is paused too', async ({ page }) => {
  await typeDigits(page, '14');
  await setHidden(page, true);
  // Stored at once, with the "p".
  await expect.poll(async () => (await storedRuns(page)).map(kinds)).toEqual(['++p(away)']);
  await setHidden(page, false);
  await typeDigits(page, '1');
  await page.evaluate(() => PiRecorder.flush());
  expect((await storedRuns(page)).map(kinds)).toEqual(['++p(away)r+']);

  // Paused, hidden and shown again: still paused, so one "p" and no "r".
  await page.locator('#reset-btn').click();
  await setPractice(page);
  await typeDigits(page, '14');
  await page.locator('#stop-btn').click();
  await setHidden(page, true);
  await setHidden(page, false);
  await page.evaluate(() => PiRecorder.flush());
  expect((await storedRuns(page)).filter(r => !r.closed).map(r => kinds(r).replace(/=/g, ''))).toEqual(['++p(pause)']);
});

test('a run that has ended gets no events when the page is hidden', async ({ page }) => {
  await typeDigits(page, '149'); // 9 is wrong: Hardcore ends
  await setHidden(page, true);
  await setHidden(page, false);
  await page.locator('#continue-btn').click();
  await typeDigits(page, '5');
  await page.evaluate(() => PiRecorder.flush());
  expect((await storedRuns(page)).map(r => kinds(r).replace(/=/g, ''))).toEqual(['+++em+']);
});

test('coming back to a run and leaving again without typing does not write it again', async ({ page }) => {
  await typeDigits(page, '1415');
  await setHidden(page, true);
  await expect.poll(async () => (await storedRuns(page)).map(kinds)).toEqual(['++++p(away)']);
  const [before] = await storedRuns(page);
  // The game clock runs on while the page is hidden, so a write now would
  // add this time to activeMs.
  await page.waitForTimeout(1500);
  await setHidden(page, false);
  await page.waitForTimeout(100);
  await setHidden(page, true);
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pagehide')));
  await page.waitForTimeout(300);
  expect(await storedRuns(page)).toEqual([before]);

  // Typing on: the next write has every "p" and "r".
  await setHidden(page, false);
  await typeDigits(page, '9');
  await page.evaluate(() => PiRecorder.flush());
  expect((await storedRuns(page)).map(kinds)).toEqual(['++++p(away)rp(away)r+']);
});

// The game clock, in ms.
const clock = page => page.evaluate(() => runElapsedSeconds() * 1000);

test('the practice clock stands still during a pause and while the page is hidden', async ({ page }) => {
  await setPractice(page);
  await typeDigits(page, '14');
  await page.locator('#stop-btn').click();
  const paused = await clock(page);
  // Hidden and shown again during the pause: still paused.
  await setHidden(page, true);
  await page.waitForTimeout(400);
  await setHidden(page, false);
  await page.waitForTimeout(400);
  expect(await clock(page)).toBe(paused);
  await typeDigits(page, '1');
  const resumed = await clock(page);
  expect(resumed).toBeGreaterThanOrEqual(paused);
  expect(resumed - paused).toBeLessThan(300);

  await setHidden(page, true);
  const away = await clock(page);
  await page.waitForTimeout(800);
  expect(await clock(page)).toBe(away);
  await setHidden(page, false);
  await page.waitForTimeout(100);
  const back = await clock(page);
  expect(back).toBeGreaterThan(away);
  expect(back - away).toBeLessThan(500);

  await page.evaluate(() => PiRecorder.flush());
  const { summary } = (await storedRuns(page))[0];
  expect(summary.activeMs - back).toBeLessThan(300);
  expect(summary.awayMs).toBeLessThan(50);
});

test('outside practice the clock runs on while the page is hidden, and the time away is recorded', async ({ page }) => {
  await typeDigits(page, '14');
  const before = await clock(page);
  await setHidden(page, true);
  await page.waitForTimeout(700);
  // Stored while the page is still hidden.
  await page.evaluate(() => PiRecorder.flush());
  const hidden = (await storedRuns(page))[0].summary;
  expect(hidden.awayMs).toBeGreaterThanOrEqual(690);
  await setHidden(page, false);
  const back = await clock(page);
  expect(back - before).toBeGreaterThanOrEqual(690);
  await page.waitForTimeout(300);
  await typeDigits(page, '9'); // wrong: the run ends, and the clock with it
  await setHidden(page, true);
  await page.waitForTimeout(300);
  await setHidden(page, false);
  await page.locator('#continue-btn').click();
  await typeDigits(page, '5');
  await page.evaluate(() => PiRecorder.flush());
  const [run] = await storedRuns(page);
  const { activeMs, awayMs } = run.summary;
  expect(awayMs).toBeGreaterThanOrEqual(690);
  expect(awayMs).toBeLessThanOrEqual(back - before + 100);
  expect(run.modeSummary.awayMs).toBe(awayMs);
  expect(activeMs - awayMs).toBeGreaterThanOrEqual(300);
  const spent = await page.evaluate(async () => {
    await new Promise((res, rej) => document.head.append(Object.assign(document.createElement('script'), { src: 'runinfo.js', onload: res, onerror: rej })));
    const s = (await RunStore.summaries())[0].summary;
    return [RunInfo.timeSpent(s), RunInfo.timeSpent({ activeMs: 5000 }), RunInfo.speed({ activeMs: 60000, awayMs: 30000, correct: 20 })];
  });
  // A run recorded before awayMs existed counts in full, and a run's speed
  // is still taken over its whole clock.
  expect(spent).toEqual([activeMs - awayMs, 5000, 20]);
});

test('a sprint that times out while the page is hidden: its whole length on the clock, the time away apart', async ({ page }) => {
  await page.evaluate(() => document.querySelector('input[name="mode"][value="sprint"]').closest('label').click());
  await typeDigits(page, '14');
  await setHidden(page, true);
  const at = await clock(page);
  await page.evaluate(() => { state.startTime -= SPRINT_LIMIT_SECONDS * 1000; });
  await setHidden(page, false);
  await expect.poll(async () => (await storedRuns(page)).map(r => r.end)).toEqual(['timeout']);
  const { activeMs, awayMs } = (await storedRuns(page))[0].summary;
  expect(activeMs).toBe(await page.evaluate(() => SPRINT_LIMIT_SECONDS * 1000));
  expect(Math.abs(activeMs - awayMs - at)).toBeLessThan(50);
  // It ended during the time away, so there is no "r" before the end.
  // (The two digits waiting to be checked are checked at the end.)
  expect((await storedRuns(page)).map(kinds)).toEqual(['++p(away)==e']);
});

test('a Bullet run that a penalty ends stops its clock at the penalty', async ({ page }) => {
  await page.evaluate(() => document.querySelector('input[name="mode"][value="bullet"]').closest('label').click());
  await page.evaluate(() => {
    Object.assign(state, { bulletStartSeconds: 20, bulletBudget: 20, bulletBonusSeconds: 0, bulletPenaltySeconds: 30 });
  });
  await typeDigits(page, '14');
  await page.evaluate(() => { state.startTime -= 5000; });
  await typeDigits(page, '9'); // wrong: the bank goes from 20 s to -10 s, 5 s into the run
  await expect.poll(async () => (await storedRuns(page)).map(r => r.end)).toEqual(['timeout']);
  const { activeMs } = (await storedRuns(page))[0].summary;
  expect(activeMs).toBeGreaterThanOrEqual(5000);
  expect(activeMs).toBeLessThan(7000);
  // The next run starts with its own clock.
  await page.evaluate(() => document.querySelectorAll('.modal:not([hidden]) [data-close]').forEach(b => b.click()));
  await page.locator('#reset-btn').click();
  expect(await page.evaluate(() => state.bulletBankChangedAt)).toBe(0);
});
