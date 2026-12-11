// Names and number formats for stored runs, shared by the History page
// (stats.js) and the Replay page (replay.js). Needs SEQUENCES
// (sequence-defs.js) for sequence names.
'use strict';

window.RunInfo = (() => {
  const MODES = ['practice', 'hardcore', 'sprint', 'bullet'];
  const MODE_LABEL = { practice: 'Practice', hardcore: 'Hardcore', sprint: 'Sprint', bullet: 'Bullet' };

  // How the run ended (run.end), as the Runs table and the Replay page show it.
  // "left": the game page went away mid-run (the app or tab was closed, or
  // the player opened History).
  const END_LABEL = {
    failed: 'Wrong digit',
    timeout: 'Time ran out',
    stopped: 'Stopped',
    complete: 'Finished',
    restart: 'Restarted',
    left: 'Interrupted',
  };
  // A run with no end yet: its game page is open, or was left and hasn't
  // been closed by the next game page yet.
  const NO_END = 'In progress';

  function endText(run) {
    if (run.end === 'failed' && isBytes(run.seq)) return 'Wrong value';
    return run.end ? (END_LABEL[run.end] || String(run.end)) : NO_END;
  }

  // SEQUENCES is a top-level const in sequence-defs.js, so it is a global
  // binding but not a property of window.
  function seqDef(id) {
    return typeof SEQUENCES !== 'undefined' ? SEQUENCES[id] : undefined;
  }

  // Sequences scored per value (DOOM's bytes) rather than per digit.
  function isBytes(seqId) {
    const def = seqDef(seqId);
    return !!(def && def.bytes);
  }

  // What one position of the sequence is called: "digit", or "value" where
  // the run is scored per value. Plural with n other than 1.
  function unit(seqId, n = 1) {
    const one = isBytes(seqId) ? 'value' : 'digit';
    return n === 1 ? one : one + 's';
  }

  function seqName(id) {
    const def = seqDef(id);
    return def ? def.label : id;
  }

  // Sequences can rename the modes (DOOM calls them other names).
  function modeName(seqId, mode) {
    const def = seqDef(seqId);
    return (def && def.modeLabels && def.modeLabels[mode]) || MODE_LABEL[mode] || String(mode);
  }

  // Every mode the run was played in, in order (a run continued in practice
  // has two). Runs recorded before run.modes existed give their start mode.
  function modesOf(run) {
    return Array.isArray(run.modes) && run.modes.length ? run.modes : [run.mode];
  }

  // "Hardcore", or "Hardcore → Practice". An arrow rather than ", then":
  // DOOM's mode names have commas in them ("Hey, not too rough"). The space
  // after the arrow doesn't break, so a narrow cell wraps before the arrow,
  // never leaving it alone on a line or at the end of one.
  function modesText(seqId, modes) {
    return modes.map(m => modeName(seqId, m)).join(' →\u00a0');
  }

  // 0:42, 12:05, 1:02:09
  function clock(ms) {
    const total = Math.max(0, Math.round(ms / 1000));
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = String(total % 60).padStart(2, '0');
    return h ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
  }

  // 45 min, 3 h 12 min
  function duration(ms) {
    const min = Math.round(ms / 60000);
    if (min < 60) return `${min} min`;
    return `${Math.floor(min / 60)} h ${min % 60} min`;
  }

  const nf = new Intl.NumberFormat();
  function num(n) { return nf.format(n); }

  // The run's start in the time zone it was played in.
  function localDate(run) {
    return new Date(run.startedAt + (run.tz || 0) * 60000);
  }
  function dayKey(run) {
    return localDate(run).toISOString().slice(0, 10);
  }
  const dateFmt = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
  const timeFmt = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', timeZone: 'UTC' });
  function dateText(run) { return dateFmt.format(localDate(run)); }
  function timeText(run) { return timeFmt.format(localDate(run)); }

  // Correct digits (DOOM: values) per minute in a run's summary (or the part
  // of it played in one mode), or null when the run is too short to say.
  function speed(summary) {
    const s = summary || {};
    if (!s.activeMs || s.activeMs < 10000 || (s.correct || 0) < 10) return null;
    return s.correct / (s.activeMs / 60000);
  }

  // The time the user spent on a run, in ms: its clock (activeMs) without the
  // time it ran while the page was hidden (awayMs, which runs recorded before
  // engine 4 don't have).
  function timeSpent(summary) {
    const s = summary || {};
    return Math.max(0, (s.activeMs || 0) - (s.awayMs || 0));
  }

  // The run's timeline on the game's clock, for Replay: the events without "p"
  // and "r", and without the time that the clock didn't count. It ends at
  // activeMs, so a replay is as long as the Time column in History says.
  // The clock doesn't count the time
  //   - before the first typed digit: skipped or pasted digits can come first;
  //   - when Practice was paused or its page hidden: from "p" to "r". Before
  //     engine 4 the clock ran on then, so that time stays in;
  //   - after the run ended ("e"), until the user continued in Practice. A
  //     check can still change a digit ("=") in that time.
  function clockTimeline(run) {
    const events = (Array.isArray(run.timeline) ? run.timeline : [])
      .filter(ev => Array.isArray(ev) && Number.isFinite(Number(ev[0])));
    const activeMs = run.summary && run.summary.activeMs;
    const stops = (run.engine || 1) >= 4;
    let mode = run.mode, started = false, idle = false, ended = false;
    let before = 0;
    // For each event: the time since the event before it, whether the clock
    // counted it, and whether the clock had started.
    const steps = events.map((ev) => {
      const t = Number(ev[0]), kind = ev[1];
      const step = {
        ev, ms: Math.max(0, t - before), started,
        counted: started && !ended && !(stops && idle && mode === 'practice'),
      };
      before = Math.max(before, t);
      if (kind === '+' && !String(ev[3]).includes('s')) started = true;
      if (kind === 'p' || kind === 'r') idle = kind === 'p';
      else if (kind === 'm') mode = ev[2];
      if (kind === 'e') { ended = true; idle = false; } else if (kind !== '=') ended = false;
      return step;
    });

    // When a Sprint or Bullet run went on in Practice after all its digits had
    // been erased, the run names only Practice and has no "m", so too much can
    // have been left out above. The first stretches left out then get back what
    // is missing from activeMs. (A run with no "e" at its end can be longer
    // than its events, so there it isn't known whether anything is missing.)
    let missing = ended && Number.isFinite(activeMs)
      ? activeMs - steps.reduce((sum, s) => sum + (s.counted ? s.ms : 0), 0) : 0;
    if (missing < 100) missing = 0; // the two clocks are read at different moments

    const out = [];
    let at = 0;
    for (const { ev, ms, counted, started: running } of steps) {
      if (counted) at += ms;
      else if (running) {
        const back = Math.min(ms, missing);
        at += back;
        missing -= back;
      }
      if (ev[1] !== 'p' && ev[1] !== 'r') out.push([at, ...ev.slice(1)]);
    }

    // The end. A run that was left, or is still in progress, has no "e" there.
    if (out.length && Number.isFinite(activeMs)) {
      const last = out[out.length - 1];
      const prev = out.length > 1 ? out[out.length - 2][0] : 0;
      if (last[1] !== 'e') {
        if (activeMs > last[0]) out.push([activeMs, 'e', run.end || null]);
      } else if (activeMs >= prev) last[0] = activeMs;
    }
    return out;
  }

  return {
    MODES, MODE_LABEL, END_LABEL, endText, seqName, isBytes, unit, modeName, modesOf, modesText,
    clock, duration, num, localDate, dayKey, dateText, timeText, speed, timeSpent, clockTimeline,
  };
})();
