// Run recorder. Keeps a record of each run: its settings, a summary, and a
// timeline of what the display showed (each digit as it was added, checked,
// changed or erased). The format is in pi-checker-android/DESIGN.md.
//
// script.js calls PiRecorder.observe() at the start of every render(),
// PiRecorder.beforeClear() at the start of clearSession(), and
// PiRecorder.beforeModeChange() just before a run goes on in another mode
// (Continue in practice, or the Practice switch). Everything else
// is read from the game's own state (state, SEQUENCES, STORAGE_KEYS,
// countStats, runElapsedSeconds), so the game itself does not change.
'use strict';

window.PiRecorder = (() => {
  // Raise when script.js starts scoring the same typing differently, or when
  // the recorded numbers change meaning.
  //   1: first version.
  //   2: DOOM positions, reached, bestStreak and typed count values, not
  //      characters; separators have no position; missed values are recorded.
  //   3: DOOM in hardcore (Nightmare) scores the value that ends the run as
  //      wrong, at its position (engine 2 left it unscored, with wrong 0).
  //   4: practice's activeMs leaves out pauses and time with the page hidden;
  //      awayMs is recorded; a Bullet run out of time has the time its bank
  //      ran out, also when the game ended it later.
  const ENGINE = 4;
  // The run in progress is written to the store when nothing has changed for
  // SAVE_AFTER_MS, and after every SAVE_EVERY timeline events while digits
  // keep coming, so little is lost if the app is closed without warning. Each
  // write is of the whole run, which is why not every digit is written.
  const SAVE_AFTER_MS = 2000;
  const SAVE_EVERY = 50;
  // While its game page is open, a run holds a Web Lock named this plus its
  // id, so a game page opened in another tab doesn't close it as left.
  const LOCK_PREFIX = 'pi-run:';
  // performance.now() stops while the device sleeps and the wall clock
  // doesn't. A difference of more than this between them, from one timeline
  // event to the next, is added to the timeline's times (as script.js's
  // catchUpSuspendedTime adds it to the game clock).
  const SLEEP_MIN_MS = 1000;

  let run = null;     // the record of the run in progress
  let t0 = 0;         // performance.now() at the run's first event
  let slept = 0;      // ms the device slept during the run, added to times
  let lastPerf = 0, lastWall = 0; // the clocks at the previous event
  let releaseLock = null; // ends the run's Web Lock, when it has one
  let unsaved = 0;    // timeline events since the last write, "p" and "r" left out
  let saveTimer = null;
  let added = false;  // whether any entry was ever added (runs without are not kept)
  let stored = false; // whether this run has been written to the store
  // A promise of whether any write of this run has succeeded.
  let written = Promise.resolve(false);
  let settingsLeft = null; // the settings when the page was last left, as JSON
  // Set from when the page is left and kept for Back (the back/forward cache)
  // until checkRestored has compared the run in progress with the stored one:
  // a promise of whether the run may be written. No run is written meanwhile,
  // as a newer page may have closed it, sent it to the server or deleted it.
  let hold = null;
  let endHold = null;  // resolves `hold`
  let timesLeft = 0;   // how many times the page has been left and kept
  // What the timeline has said so far, per entry index.
  let chars = [], codes = [], poss = [], misses = [];
  let lastOffset = 0, lastMode = null, lastBudget = null, lastEnd = null;
  // The run's time when practice was last paused (Stop), while it stays
  // paused; null otherwise.
  let pausedAt = null;
  // Whether the timeline's last "p" has no "r" after it (see noteIdle).
  let idle = false;
  // ms of the game clock that ran while `idle` was true, up to the last time
  // it ended, and the clock when it last began.
  let awayMs = 0, awayFrom = 0;
  // How many ms ago the run ended, while observe() records an end that came
  // late (see endedAgo); 0 otherwise.
  let late = 0;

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

  // Byte-level sequences (DOOM) are scored per value: the characters between
  // separators (computeByteStatuses in script.js).
  function isBytes(seq) {
    const def = SEQUENCES[seq];
    return !!(def && def.bytes);
  }

  // p waiting to be checked, c correct, w wrong; then s skipped, f fixed.
  // DOOM shows each value's colour once it is decided, checked or not, so
  // only its status counts there.
  function entryCode(e, bytes) {
    if (!bytes && !e.checked) return 'p';
    let c = e.status === 'correct' ? 'c' : e.status === 'wrong' ? 'w' : String(e.status || '?')[0];
    if (e.skipped) c += 's';
    else if (e.corrected && e.status === 'correct') c += 'f';
    return c;
  }

  // The sequence position an entry was scored against, counting from the
  // first digit after the integer part, or null where positions don't apply.
  // DOOM: the index of the value (byte) it was scored against, or null for a
  // separator or a value not scored yet.
  function entryPos(e, bytes) {
    if (bytes) return typeof e.valueIdx === 'number' ? e.valueIdx : null;
    return (typeof e.seqIdxAfter === 'number' && e.seqIdxAfter > 0)
      ? state.seqOffset + e.seqIdxAfter - 1 : null;
  }

  // The digits found left out before this entry. DOOM: the left-out value,
  // in decimal, on the first character of the value typed after it.
  function entryMissed(e, bytes) {
    if (bytes) return e.missedValue || '';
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

  // typed, reached and bestStreak, per digit.
  function digitCounts() {
    let typed = 0, reached = 0, streak = 0, best = 0;
    for (const e of state.entries) {
      if (!e.skipped) typed += 1;
      if (!e.checked) continue;
      const clean = e.status === 'correct' && !e.skipped && !e.corrected &&
        !(e.missedBefore && e.missedBefore.length);
      streak = clean ? streak + 1 : 0;
      if (streak > best) best = streak;
      if (e.status === 'correct' && !e.skipped) {
        const p = entryPos(e, false);
        if (p !== null && p + 1 > reached) reached = p + 1;
      }
    }
    return { typed, reached, bestStreak: best };
  }

  // The same per value (DOOM), read from each value's first character: all
  // the characters of a value share its status. Values not scored yet count
  // as typed only.
  function valueCounts() {
    const es = state.entries;
    let typed = 0, reached = 0, streak = 0, best = 0;
    for (let i = 0; i < es.length; i++) {
      const e = es[i];
      if (e.char === ' ' || (i > 0 && es[i - 1].char !== ' ')) continue;
      if (!e.skipped) typed += 1;
      if (typeof e.valueIdx !== 'number') continue;
      const right = e.status === 'correct' && !e.skipped;
      streak = right && !e.corrected && !e.missedValue ? streak + 1 : 0;
      if (streak > best) best = streak;
      if (right && e.valueIdx + 1 > reached) reached = e.valueIdx + 1;
    }
    return { typed, reached, bestStreak: best };
  }

  // The game clock, in ms.
  function clockMs() {
    return runElapsedSeconds() * 1000;
  }

  // awayMs up to now. The practice clock stands still while practice is
  // paused or the page is hidden, so practice adds almost nothing to it.
  function awayMsNow() {
    return awayMs + (idle ? Math.max(0, clockMs() - awayFrom) : 0);
  }

  // The summary of run r, read from the game's state (still r's: a clear
  // calls beforeClear before it changes anything).
  function summarize(r) {
    const bytes = isBytes(r.seq);
    const s = (bytes && state.doomScore) ? { ...state.doomScore } : countStats(state.entries);
    const { typed, reached, bestStreak } = bytes ? valueCounts() : digitCounts();
    return {
      typed, correct: s.correct, wrong: s.wrong, fixed: s.fixed, missed: s.missed, skipped: s.skipped,
      reached, bestStreak, activeMs: Math.round(clockMs()), awayMs: Math.round(awayMsNow()),
    };
  }

  // Holds a Web Lock for the run until the function returned is called (or
  // the page goes away). Without Web Locks, every run not closed is closed
  // as left by the next game page that opens.
  function holdLock(id) {
    if (!(navigator.locks && navigator.locks.request)) return null;
    let release;
    const held = new Promise(res => { release = res; });
    navigator.locks.request(LOCK_PREFIX + id, () => held).catch(() => {});
    return release;
  }
  function dropLock() {
    if (releaseLock) releaseLock();
    releaseLock = null;
  }

  // The ids of runs whose game page is open, in this tab or another.
  async function openRunIds() {
    try {
      if (!(navigator.locks && navigator.locks.query)) return new Set();
      const { held = [] } = await navigator.locks.query();
      return new Set(held.map(l => l.name || '').filter(n => n.startsWith(LOCK_PREFIX))
        .map(n => n.slice(LOCK_PREFIX.length)));
    } catch (e) {
      return new Set();
    }
  }

  function begin() {
    dropLock();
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
      modes: [state.mode],
      settings: settingsSnapshot(),
      end: null,
      summary: null,
      timeline: [],
      owner: owner(),
      closed: false,
      syncedAt: null,
    };
    t0 = lastPerf = performance.now();
    lastWall = Date.now();
    slept = 0;
    releaseLock = holdLock(run.id);
    unsaved = 0;
    added = false;
    stored = false;
    written = Promise.resolve(false);
    chars = []; codes = []; poss = []; misses = [];
    lastOffset = state.seqOffset;
    lastMode = state.mode;
    // The bank before the first digit: in bullet the first digit's bonus or
    // penalty is already applied by the time the run begins.
    lastBudget = state.mode === 'bullet' ? state.bulletStartSeconds : null;
    lastEnd = null;
    pausedAt = null;
    idle = false;
    awayMs = 0;
    late = 0;
  }

  // ms since the run's first event, including time the device slept.
  function stamp() {
    const perf = performance.now();
    const wall = Date.now();
    const lost = (wall - lastWall) - (perf - lastPerf);
    if (lost > SLEEP_MIN_MS) slept += lost;
    lastPerf = perf;
    lastWall = wall;
    return Math.round(perf - t0 + slept);
  }

  function push(ev) {
    const last = run.timeline.length ? run.timeline[run.timeline.length - 1][0] : 0;
    run.timeline.push([Math.max(last, stamp() - late), ...ev]);
    unsaved += 1;
  }

  // How many ms ago a run that has just run out of time did so. Timers don't
  // run in a page kept for Back, or while the device sleeps, so the game can
  // end a Sprint or Bullet run long after its time was up. The game's clock
  // then stops at the time limit, and the run's "e" event and endedAt get
  // that time too.
  function endedAgo(end) {
    if (end !== 'timeout' || end === lastEnd || state.startTime === null) return 0;
    return Math.max(0, Math.round(performance.now() - state.startTime - clockMs()));
  }

  // A copy of the run with its summary, for the store; later changes to the
  // run don't race the write.
  function snapshot(r) {
    r.summary = summarize(r);
    unsaved = 0;
    stored = true;
    return JSON.parse(JSON.stringify(r));
  }

  // Resolves true when the copy was written.
  function write(copy) {
    return RunStore.put(copy).then(() => true, (err) => {
      console.warn('Could not save the run:', err);
      return false;
    });
  }

  function save() {
    if (!run || !added || !window.RunStore) return Promise.resolve(true);
    if (hold) {
      unsaved = Math.max(unsaved, 1);
      return hold.then(ok => (ok && run && unsaved > 0 ? save() : written));
    }
    const copy = snapshot(run);
    const writing = write(copy);
    const before = written;
    written = writing.then(ok => ok || before);
    return writing.then((ok) => {
      // Write it again at the next save, or when the page is hidden.
      if (!ok && run && run.id === copy.id) unsaved = Math.max(unsaved, 1);
      return ok;
    });
  }

  // Writes the run once nothing has changed for SAVE_AFTER_MS.
  function saveLater() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      if (run && unsaved > 0) save();
    }, SAVE_AFTER_MS);
  }

  // Times when the user can't type: practice is paused, or the page is hidden
  // (another app or tab is in front, or the screen is off). A "p" event, with
  // 'pause' or 'away', marks where such a time starts, and an "r" event where
  // the run can go on. History leaves the digit typed after a "p" out of Time
  // taken by digit. A run that has ended gets neither. The clocks of the modes
  // other than practice run on meanwhile: awayMs is how much, and History
  // leaves it out of Time spent.
  // They are written with the next change to the run, and cause no write
  // themselves (they are not counted in `unsaved`), for two reasons:
  //   - outside practice the game clock runs on while the page is hidden, so
  //     writing the run when the user comes back and leaves again without
  //     typing would add the time away to its activeMs, and lower its speed;
  //   - a write started while the page is being left for History can make
  //     Chromium drop the page from its back/forward cache, so Back would
  //     load a new game page instead of returning to the run.
  function noteIdle() {
    const paused = state.mode === 'practice' && state.practicePaused;
    const ended = !!endState();
    const now = !ended && (paused || document.visibilityState === 'hidden');
    if (now === idle) return;
    if (now) awayFrom = clockMs();
    else awayMs = awayMsNow();
    idle = now;
    if (ended) return;
    push(now ? ['p', paused ? 'pause' : 'away'] : ['r']);
    unsaved -= 1;
  }

  // The run goes on in mode `to`: the summary so far is the starting mode's
  // part (History counts it towards that mode's bests), and an "m" event
  // marks where the new mode's part starts.
  // With nothing typed yet (only skipped or pasted entries on the display,
  // so summary.typed is 0), the run is not split: it is played in `to` from
  // its start, with no modeSummary and no "m".
  function changeMode(to) {
    lastMode = to;
    if (!run.modeSummary && summarize(run).typed === 0) {
      run.mode = to;
      run.modes = [to];
      lastBudget = to === 'bullet' ? state.bulletBudget : null;
      return;
    }
    if (!run.modeSummary) run.modeSummary = summarize(run);
    push(['m', to]);
    run.modes.push(to);
  }

  function observe() {
    // A run starts with its first entry (typed, pasted or skipped). A
    // skip-ahead before it only moves the starting point (state.seqOffset),
    // which the run takes as its seqOffset when it begins.
    if (!run) {
      if (state.entries.length === 0) return;
      begin();
    }
    late = endedAgo(endState());
    const eventsBefore = run.timeline.length;
    const es = state.entries;
    const n = es.length;
    const had = chars.length;
    const bytes = isBytes(run.seq);
    // Typing a digit resumes paused practice: the "r" goes before its "+".
    if (idle) noteIdle();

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
      const code = entryCode(e, bytes), pos = entryPos(e, bytes), missed = entryMissed(e, bytes);
      if (code !== codes[i] || pos !== poss[i] || missed !== misses[i]) {
        push(missed ? ['=', i, code, pos, missed] : ['=', i, code, pos]);
        codes[i] = code; poss[i] = pos; misses[i] = missed;
      }
    }
    for (let i = keep; i < n; i++) {
      const e = es[i];
      const code = entryCode(e, bytes), pos = entryPos(e, bytes), missed = entryMissed(e, bytes);
      push(missed ? ['+', e.char, code, pos, missed] : ['+', e.char, code, pos]);
      chars[i] = e.char; codes[i] = code; poss[i] = pos; misses[i] = missed;
      added = true;
    }

    // The long digit file can arrive after the run began; the run is scored
    // against it from then on.
    const def = SEQUENCES[run.seq];
    if (def && typeof def.digits === 'string' && def.digits.length !== run.seqData.len) {
      run.seqData = seqData(run.seq);
    }

    // The starting point moves after the run began only when the display
    // is empty again with the clock not started (a paste undone, then a
    // skip-ahead).
    if (state.seqOffset !== lastOffset) {
      push(['o', state.seqOffset]);
      lastOffset = state.seqOffset;
    }
    // A mode change that didn't go through beforeModeChange.
    if (state.mode !== lastMode) changeMode(state.mode);
    // Carried on after the end, in practice: not ended any more.
    if (run.end && !endState()) {
      run.end = null;
      run.endedAt = null;
    }
    if (state.mode === 'bullet' && state.bulletBudget !== lastBudget) {
      if (lastBudget !== null) push(['$', state.bulletBudget]);
      lastBudget = state.bulletBudget;
    }
    if (state.mode === 'practice' && state.practicePaused) {
      if (pausedAt === null) pausedAt = stamp();
    } else {
      pausedAt = null;
    }
    noteIdle();
    const end = endState();
    if (end !== lastEnd) {
      lastEnd = end;
      if (end) {
        push(['e', end]);
        run.end = end;
        run.endedAt = Date.now() - late;
        late = 0;
        save();
        return;
      }
    }
    if (unsaved >= SAVE_EVERY) save();
    else if (run.timeline.length > eventsBefore) saveLater();
  }

  // script.js calls this when the run in progress is about to go on in mode
  // `to`, before it changes anything. The figures for the part played so
  // far are taken here, before the new mode's checking settings apply (with
  // instant checking, digits waiting to be checked would be checked at once
  // and counted for the old mode). The "m" event goes before any change the
  // new mode makes to the entries.
  function beforeModeChange(to) {
    if (!run) return;
    observe();
    if (to !== lastMode) changeMode(to);
  }

  // Closes the run in progress: the session is being cleared.
  function beforeClear() {
    if (!run) return;
    observe();
    const finished = run;
    run = null;
    dropLock();
    if (!added) {
      if (stored && window.RunStore) RunStore.delete(finished.id);
      return;
    }
    // Ended by the clear itself (Restart, a new sequence or mode): the "e"
    // event gives the replay its end, at the time of the clear. A practice
    // run paused with Stop ends at the pause, where its clock (activeMs)
    // stopped; or at its last event, if Backspace or a check changed the
    // display during the pause, so times still only go forward.
    if (!endState()) {
      const last = finished.timeline.length ? finished.timeline[finished.timeline.length - 1][0] : 0;
      const at = pausedAt !== null && state.practicePaused ? Math.max(pausedAt, last) : stamp();
      finished.timeline.push([at, 'e', 'restart']);
    }
    finished.end = endState() || 'restart';
    if (!finished.endedAt) finished.endedAt = Date.now();
    finished.closed = true;
    if (!window.RunStore) return;
    const copy = snapshot(finished);
    const close = () => {
      copy.owner = finished.owner; // checkRestored may have changed it
      // Nothing writes this run again later, so a failed write is tried once more.
      write(copy).then(ok => ok || write(copy)).then((ok) => {
        if (ok && window.PiSync) PiSync.runClosed();
      });
    };
    if (hold) hold.then((ok) => { if (ok) close(); });
    else close();
  }

  // Runs a previous page left open (the app was closed mid-run) are closed
  // as "left". Runs open in another tab's game page are left alone.
  function closeLeftRuns() {
    if (!window.RunStore) return Promise.resolve(0);
    return openRunIds().then((open) => {
      const current = run && run.id;
      return RunStore.update(r => {
        if (r.closed || r.id === current || open.has(r.id)) return;
        r.closed = true;
        if (!r.end) r.end = 'left';
        if (!r.endedAt) r.endedAt = r.savedAt || r.startedAt;
        return r;
      });
    }).catch(err => { console.warn('Could not close earlier runs:', err); return 0; });
  }

  document.addEventListener('visibilitychange', () => {
    if (!run) return;
    noteIdle();
    if (document.visibilityState === 'hidden' && unsaved > 0) save();
  });
  window.addEventListener('pagehide', (ev) => {
    if (run && unsaved > 0) save();
    // A page kept for Back (the back/forward cache) holds no lock; it takes
    // the lock again if it is shown again.
    dropLock();
    settingsLeft = JSON.stringify(settingsSnapshot());
    if (!ev.persisted) return;
    timesLeft += 1;
    if (!hold) hold = new Promise(res => { endHold = res; });
  });
  window.addEventListener('pageshow', (ev) => {
    if (!ev.persisted) return;
    if (run && !releaseLock) releaseLock = holdLock(run.id);
    checkRestored();
  });

  // This page was kept for Back and is shown again as it was. Loads it again,
  // with an empty display, when it is out of date: the run in progress was
  // deleted with its account, or closed as left by a newer game page (writing
  // it again would change a run that sync may already have sent); or no run is
  // in progress and the settings were changed on a newer game page. Otherwise
  // the run goes on, and can be written again.
  // Chromium sends visibilitychange before pageshow, so a run whose time was
  // up has already ended here by then.
  async function checkRestored() {
    const was = run;
    const visit = timesLeft;
    if (window.PiAccount) await PiAccount.resumed();
    const ok = await mayWrite(was);
    // Left again meanwhile: the next return checks the run.
    if (visit !== timesLeft) return;
    const reload = run === was && (was ? !ok
      : !!settingsLeft && settingsLeft !== JSON.stringify(settingsSnapshot()));
    if (reload) run = null;
    // A run begun since the return may have the owner of before it.
    else if (run !== was && run) run.owner = owner();
    const end = endHold;
    hold = endHold = null;
    if (end) end(ok);
    if (run && unsaved > 0) save();
    if (reload) reloadPage();
  }

  // Whether run r, in progress when the page was left, may be written again:
  // not when the stored run is closed now, or is gone. An account that the
  // user signed in to meanwhile has taken the stored run, so r gets its owner.
  async function mayWrite(r) {
    if (!r) return true;
    const wasStored = await written;
    let now;
    try {
      now = await RunStore.summary(r.id);
    } catch (e) {
      return true; // the store can't be read
    }
    if (now ? now.closed : wasStored) return false;
    if (now && now.owner) r.owner = now.owner;
    return true;
  }

  // Loads this page again, without closing the runs left open: a newer game
  // page in this tab, which Forward returns to, can have one in progress. The
  // next game page that opens closes them.
  const RELOADED_KEY = 'pi-game-reloaded';
  function reloadPage() {
    try { sessionStorage.setItem(RELOADED_KEY, '1'); } catch (e) { /* storage unavailable */ }
    location.reload();
  }
  function wasReloaded() {
    try {
      const was = sessionStorage.getItem(RELOADED_KEY) !== null;
      sessionStorage.removeItem(RELOADED_KEY);
      return was;
    } catch (e) {
      return false;
    }
  }

  // Someone signed in during a run made signed out: it joins their account,
  // as the stored runs do (claimDeviceRuns in sync.js).
  if (window.PiAccount) PiAccount.onChange(() => { if (run && !run.owner) run.owner = owner(); });

  // These accounts were deleted, and sync.js is about to delete their runs. A
  // run in progress goes on as a run of no account.
  function forgetOwners(ids) {
    if (run && ids.includes(run.owner)) run.owner = null;
  }

  const ready = wasReloaded() ? Promise.resolve(0) : closeLeftRuns();

  return {
    observe,
    beforeClear,
    beforeModeChange,
    forgetOwners,
    ready,
    current: () => run,
    flush: save,
  };
})();
