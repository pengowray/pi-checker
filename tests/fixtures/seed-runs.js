// Makes realistic-looking stored runs for screenshots and tests: months of
// π runs in all four modes, getting further over time, with mistakes and
// long pauses at the same few digits. Run in a page that has RunStore and
// SEQUENCES loaded: await seedRuns({ count: 120 }). Resolves with the number
// of runs written.
window.seedRuns = async function seedRuns({ count = 120, days = 120, seq = 'pi', owner = null, seed = 7 } = {}) {
  let s = seed;
  const rand = () => { s = (s * 1103515245 + 12345) & 0x7fffffff; return s / 0x7fffffff; };
  const digits = SEQUENCES[seq].digits;
  const hard = new Set([32, 76, 97, 158, 201, 244]); // digits that trip the player up
  const modes = ['practice', 'practice', 'hardcore', 'hardcore', 'sprint', 'bullet'];
  const now = Date.now();
  const runs = [];
  for (let i = 0; i < count; i++) {
    const mode = modes[Math.floor(rand() * modes.length)];
    const progress = i / count;
    const target = Math.round(20 + progress * 260 + rand() * 60);
    const startedAt = now - Math.round((1 - progress) * days * 86400000) - Math.round(rand() * 3600000);
    const timeline = [];
    let t = 0, correct = 0, wrong = 0, reached = 0, streak = 0, best = 0, idx = 0;
    let end = 'restart';
    for (let pos = 0; pos < target && pos < digits.length; pos++) {
      t += 250 + Math.round(rand() * 700) + (hard.has(pos) ? 2500 + Math.round(rand() * 4000) : 0);
      const miss = hard.has(pos) && rand() < 0.5;
      const ch = miss ? String((Number(digits[pos]) + 1) % 10) : digits[pos];
      timeline.push([t, '+', ch, miss ? 'w' : 'c', pos]);
      idx += 1;
      if (miss) {
        wrong += 1; streak = 0;
        if (mode === 'hardcore') { end = 'failed'; timeline.push([t, 'e', 'failed']); break; }
        if (mode === 'practice') {
          t += 600;
          timeline.push([t, '-', idx - 1]);
          idx -= 1;
          t += 500;
          timeline.push([t, '+', digits[pos], 'cf', pos]);
          idx += 1;
        }
      } else {
        correct += 1; streak += 1; best = Math.max(best, streak); reached = pos + 1;
      }
    }
    if (mode === 'sprint' && end === 'restart') { end = 'timeout'; timeline.push([t + 100, 'e', 'timeout']); }
    if (mode === 'bullet' && end === 'restart') { end = rand() < 0.5 ? 'timeout' : 'stopped'; timeline.push([t + 100, 'e', end]); }
    runs.push({
      id: crypto.randomUUID(), v: 1, engine: 1, client: 'seed', startedAt, endedAt: startedAt + t,
      tz: -new Date().getTimezoneOffset(), screen: '390x844', seq, seqData: { len: digits.length, hash: '00000000' },
      seqOffset: 0, mode, settings: {}, end,
      summary: { typed: idx, correct, wrong, fixed: mode === 'practice' ? wrong : 0, missed: 0, skipped: 0, reached, bestStreak: best, activeMs: t },
      timeline, owner, closed: true, syncedAt: null,
    });
  }
  // Through RunStore, so each run gets its summary too. All at once: the
  // writes queue in IndexedDB without waiting on each other.
  await Promise.all(runs.map(r => RunStore.put(r)));
  return runs.length;
};
