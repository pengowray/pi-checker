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
  expect(kinds).toBe('++=+-+==');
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
