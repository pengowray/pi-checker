// Run recorder. Keeps a record of each run: its settings, a summary, and a
// timeline of what the display showed (each digit as it was added, checked,
// changed or erased). The format is in pi-checker-android/DESIGN.md.
//
// script.js calls PiRecorder.observe() at the start of every render() and
// PiRecorder.beforeClear() at the start of clearSession(). Everything else
// is read from the game's own state (state, SEQUENCES, STORAGE_KEYS,
// countStats, runElapsedSeconds), so the game itself does not change.
'use strict';

window.PiRecorder = (() => {
  // Raise when script.js starts scoring the same typing differently.
  const ENGINE = 1;
  // The run in progress is written to the store after this many timeline
  // events, so little is lost if the app is closed without warning.
  const SAVE_EVERY = 50;

  let run = null;     // the record of the run in progress
  let t0 = 0;         // performance.now() at the run's first event
  let unsaved = 0;    // timeline events since the last write
  let added = false;  // whether any entry was ever added (runs without are not kept)
  let stored = false; // whether this run has been written to the store
  // What the timeline has said so far, per entry index.
  let chars = [], codes = [], poss = [], misses = [];
  let lastOffset = 0, lastMode = null, lastBudget = null, lastEnd = null;

  function uuid() {
    if (crypto.randomUUID) return crypto.randomUUID();
    const b = crypto.getRandomValues(new Uint8Array(16));
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    const h = Array.from(b, x => x.toString(16).padStart(2, '0')).join('');
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
  }

  // FNV-1a (32 bit) of a sequence's digits, so a run can tell later whether
  // the digit data it was scored against has been changed since.
  const hashCache = new Map();
  function seqData(id) {
    const digits = (SEQUENCES[id] && SEQUENCES[id].digits) || '';
    const key = id + ':' + digits.length;
    if (!hashCache.has(key)) {
      let h = 0x811c9dc5;
      for (let i = 0; i < digits.length; i++) {
        h ^= digits.charCodeAt(i);
        h = Math.imul(h, 0x01000193);
      }
      hashCache.set(key, { len: digits.length, hash: (h >>> 0).toString(16).padStart(8, '0') });
    }
    return hashCache.get(key);
  }

  function clientName() {
    if (window.PiPlatform && PiPlatform.client) return PiPlatform.client;
    const s = document.querySelector('script[src^="script.js"]');
    const v = s && /[?&]v=([^&]+)/.exec(s.getAttribute('src'));
    return 'web' + (v ? ' script v' + v[1] : '');
  }

  function settingsSnapshot() {
    const out = {};
    try {
      for (const key of Object.values(STORAGE_KEYS)) {
        const v = localStorage.getItem(key);
        if (v !== null) out[key] = v;
      }
    } catch (e) { /* storage unavailable */ }
    return out;
  }

  function owner() {
    return (window.PiAccount && PiAccount.userId()) || null;
  }

  // p waiting to be checked, c correct, w wrong; then s skipped, f fixed.
  function entryCode(e) {
    if (!e.checked) return 'p';
    let c = e.status === 'correct' ? 'c' : e.status === 'wrong' ? 'w' : String(e.status || '?')[0];
    if (e.skipped) c += 's';
    else if (e.corrected && e.status === 'correct') c += 'f';
    return c;
  }

  // The sequence position an entry was scored against, counting from the
  // first digit after the integer part, or null where positions don't apply.
  function entryPos(e) {
    return (typeof e.seqIdxAfter === 'number' && e.seqIdxAfter > 0)
      ? state.seqOffset + e.seqIdxAfter - 1 : null;
  }

  function entryMissed(e) {
    return e.checked && e.missedBefore && e.missedBefore.length ? e.missedBefore.join('') : '';
  }

  function endState() {
    if (state.sequenceComplete) return 'complete';
    if (state.mode === 'hardcore' && state.hardcoreFailed) {
      return state.entries.some(e => e.checked && e.status === 'wrong') ? 'failed' : 'stopped';
    }
    if (state.mode === 'sprint' && state.sprintEnded) {
      return state.sprintFrozenAt >= SPRINT_LIMIT_SECONDS - 0.001 ? 'timeout' : 'stopped';
    }
    if (state.mode === 'bullet' && state.bulletGameOver) {
      return state.bulletEndReason === 'stopped' ? 'stopped' : 'timeout';
    }
    return null;
  }

  function summarize() {
    const def = SEQUENCES[state.sequenceId];
    const s = (def && def.bytes && state.doomScore) ? { ...state.doomScore } : countStats(state.entries);
    let typed = 0, reached = 0, streak = 0, best = 0;
    for (const e of state.entries) {
      if (!e.skipped) typed += 1;
      if (!e.checked) continue;
      const clean = e.status === 'correct' && !e.skipped && !e.corrected &&
        !(e.missedBefore && e.missedBefore.length);
      streak = clean ? streak + 1 : 0;
      if (streak > best) best = streak;
      if (e.status === 'correct' && !e.skipped) {
        const p = entryPos(e);
        if (p !== null && p + 1 > reached) reached = p + 1;
      }
    }
    return {
      typed, correct: s.correct, wrong: s.wrong, fixed: s.fixed, missed: s.missed, skipped: s.skipped,
      reached, bestStreak: best, activeMs: Math.round(runElapsedSeconds() * 1000),
    };
  }

  function begin() {
    run = {
      id: uuid(),
      v: 1,
      engine: ENGINE,
      client: clientName(),
      startedAt: Date.now(),
      endedAt: null,
      tz: -new Date().getTimezoneOffset(),
      screen: `${window.innerWidth}x${window.innerHeight}`,
      seq: state.sequenceId,
      seqData: seqData(state.sequenceId),
      seqOffset: state.seqOffset,
      mode: state.mode,
      settings: settingsSnapshot(),
      end: null,
      summary: null,
      timeline: [],
      owner: owner(),
      closed: false,
      syncedAt: null,
    };
    t0 = performance.now();
    unsaved = 0;
    added = false;
    stored = false;
    chars = []; codes = []; poss = []; misses = [];
    lastOffset = state.seqOffset;
    lastMode = state.mode;
    lastBudget = state.mode === 'bullet' ? state.bulletBudget : null;
    lastEnd = null;
  }

  function push(ev) {
    run.timeline.push([Math.round(performance.now() - t0), ...ev]);
    unsaved += 1;
  }

  function save() {
    if (!run || !added || !window.RunStore) return Promise.resolve();
    run.summary = summarize();
    unsaved = 0;
    stored = true;
    // A copy, so later changes to the run don't race the write.
    return RunStore.put(JSON.parse(JSON.stringify(run))).catch(err => console.warn('Could not save the run:', err));
  }

  function observe() {
    if (!run) {
      if (state.entries.length === 0 && state.seqOffset === 0) return;
      begin();
    }
    const es = state.entries;
    const n = es.length;
    const had = chars.length;

    // The first index where the entries differ in character from what was
    // recorded: everything from there on was erased (and maybe retyped).
    let keep = Math.min(n, had);
    for (let i = 0; i < keep; i++) {
      if (es[i].char !== chars[i]) { keep = i; break; }
    }
    if (keep < had) {
      push(['-', keep]);
      chars.length = codes.length = poss.length = misses.length = keep;
    }
    for (let i = 0; i < keep; i++) {
      const e = es[i];
      const code = entryCode(e), pos = entryPos(e), missed = entryMissed(e);
      if (code !== codes[i] || pos !== poss[i] || missed !== misses[i]) {
        push(missed ? ['=', i, code, pos, missed] : ['=', i, code, pos]);
        codes[i] = code; poss[i] = pos; misses[i] = missed;
      }
    }
    for (let i = keep; i < n; i++) {
      const e = es[i];
      const code = entryCode(e), pos = entryPos(e), missed = entryMissed(e);
      push(missed ? ['+', e.char, code, pos, missed] : ['+', e.char, code, pos]);
      chars[i] = e.char; codes[i] = code; poss[i] = pos; misses[i] = missed;
      added = true;
    }

    if (state.seqOffset !== lastOffset) {
      push(['o', state.seqOffset]);
      lastOffset = state.seqOffset;
    }
    if (state.mode !== lastMode) {
      push(['m', state.mode]);
      lastMode = state.mode;
      if (!endState()) run.endedAt = null; // carried on after the end, in practice
    }
    if (state.mode === 'bullet' && state.bulletBudget !== lastBudget) {
      if (lastBudget !== null) push(['$', state.bulletBudget]);
      lastBudget = state.bulletBudget;
    }
    const end = endState();
    if (end !== lastEnd) {
      lastEnd = end;
      if (end) {
        push(['e', end]);
        run.end = end;
        run.endedAt = Date.now();
        save();
        return;
      }
    }
    if (unsaved >= SAVE_EVERY) save();
  }

  // Closes the run in progress: the session is being cleared.
  function beforeClear() {
    if (!run) return;
    observe();
    const finished = run;
    if (!added) {
      if (stored && window.RunStore) RunStore.delete(finished.id);
      run = null;
      return;
    }
    finished.end = endState() || 'restart';
    if (!finished.endedAt) finished.endedAt = Date.now();
    finished.closed = true;
    save().then(() => {
      if (window.PiSync) PiSync.runClosed();
    });
    run = null;
  }

  // Runs a previous page left open (the app was closed mid-run) are closed
  // as "left".
  function closeLeftRuns() {
    if (!window.RunStore) return Promise.resolve(0);
    const current = run && run.id;
    return RunStore.update(r => {
      if (r.closed || r.id === current) return;
      r.closed = true;
      if (!r.end) r.end = 'left';
      if (!r.endedAt) r.endedAt = r.savedAt || r.startedAt;
      return r;
    }).catch(err => { console.warn('Could not close earlier runs:', err); return 0; });
  }

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden' && run && unsaved > 0) save();
  });
  window.addEventListener('pagehide', () => {
    if (run && unsaved > 0) save();
  });

  const ready = closeLeftRuns();

  return {
    observe,
    beforeClear,
    ready,
    current: () => run,
    flush: save,
  };
})();
