// Names and number formats for stored runs, shared by the History page
// (stats.js) and the Replay page (replay.js). Needs SEQUENCES
// (sequence-defs.js) for sequence names.
'use strict';

window.RunInfo = (() => {
  const MODES = ['practice', 'hardcore', 'sprint', 'bullet'];
  const MODE_LABEL = { practice: 'Practice', hardcore: 'Hardcore', sprint: 'Sprint', bullet: 'Bullet' };

  // How the run ended (run.end), as the Runs table and the Replay page show it.
  const END_LABEL = {
    failed: 'Wrong digit',
    timeout: 'Time ran out',
    stopped: 'Stopped',
    complete: 'Finished',
    restart: 'Restarted',
    left: 'App closed',
  };

  // SEQUENCES is a top-level const in sequence-defs.js, so it is a global
  // binding but not a property of window.
  function seqDef(id) {
    return typeof SEQUENCES !== 'undefined' ? SEQUENCES[id] : undefined;
  }

  function seqName(id) {
    const def = seqDef(id);
    return def ? def.label : id;
  }

  // Sequences can rename the modes (DOOM calls them other names).
  function modeName(seqId, mode) {
    const def = seqDef(seqId);
    return (def && def.modeLabels && def.modeLabels[mode]) || MODE_LABEL[mode] || mode;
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

  // Correct digits per minute, or null when the run is too short to say.
  function speed(run) {
    const s = run.summary || {};
    if (!s.activeMs || s.activeMs < 10000 || (s.correct || 0) < 10) return null;
    return s.correct / (s.activeMs / 60000);
  }

  return { MODES, MODE_LABEL, END_LABEL, seqName, modeName, clock, duration, num, localDate, dayKey, dateText, timeText, speed };
})();
