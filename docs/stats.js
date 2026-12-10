// History page: bests, charts and the list of runs stored on this device
// (runstore.js), for one sequence at a time.
'use strict';

(() => {
  const { MODES } = RunInfo;
  const RUNS_PAGE = 50;

  const els = {
    filters: document.getElementById('filters'),
    seq: document.getElementById('seq-filter'),
    modes: document.getElementById('mode-filter'),
    empty: document.getElementById('empty'),
    content: document.getElementById('content'),
    tiles: document.getElementById('best-tiles'),
    progress: document.getElementById('chart-progress'),
    speed: document.getElementById('chart-speed'),
    days: document.getElementById('chart-days'),
    positionsSection: document.getElementById('positions-section'),
    positions: document.getElementById('chart-positions'),
    runsHeading: document.getElementById('runs-heading'),
    // Headings that name what a position is: digit, or value (DOOM).
    progressHeading: document.getElementById('progress-heading'),
    speedNote: document.getElementById('speed-note'),
    positionsHeading: document.getElementById('positions-heading'),
    furthestHeading: document.getElementById('furthest-heading'),
    runsBody: document.querySelector('#runs-table tbody'),
    runsMore: document.getElementById('runs-more'),
  };

  let allRuns = [];         // the runs this page shows (the signed-in user's, or this device's)
  let seqId = null;         // selected sequence
  let mode = 'all';         // selected mode, or 'all'
  let runsShown = RUNS_PAGE;
  const charts = {};

  // ---- Colours ----
  // Chart colours by mode, checked with the dataviz palette validator against
  // the page surfaces (#ffffff light, #181b22 dark). In light mode orange,
  // aqua and yellow are under 3:1 against the surface, so every chart has a
  // legend, the marks also differ in shape, and the Runs table lists the values.
  const MODE_COLORS = {
    light: { practice: '#257de0', hardcore: '#f47230', sprint: '#00b894', bullet: '#f2a600' },
    dark: { practice: '#338ced', hardcore: '#e76624', sprint: '#00a888', bullet: '#d28e05' },
  };
  const MODE_SYMBOL = { practice: 'circle', hardcore: 'rect', sprint: 'triangle', bullet: 'diamond' };
  // Sequential blue for the calendar, light to dark (dataviz default ramp).
  const BLUE_RAMP = ['#cce3fd', '#84b9f3', '#338ced', '#1b64be', '#0e3d7e'];
  const BLUE_RAMP_DARK = ['#0e3d7e', '#1757ac', '#2370cd', '#519ced', '#9dc8f7'];

  function theme() {
    const dark = document.documentElement.getAttribute('data-theme') === 'dark';
    const css = getComputedStyle(document.documentElement);
    const v = name => css.getPropertyValue(name).trim();
    return {
      dark,
      modes: dark ? MODE_COLORS.dark : MODE_COLORS.light,
      ink: v('--fg'),
      ink2: v('--muted'),
      grid: v('--border'),
      surface: v('--surface'),
      wrong: v('--wrong'),
      accent: v('--accent'),
      ramp: dark ? BLUE_RAMP_DARK : BLUE_RAMP,
    };
  }

  function baseOptions(t) {
    return {
      animationDuration: 300,
      textStyle: { fontFamily: getComputedStyle(document.body).fontFamily, color: t.ink2 },
      tooltip: {
        backgroundColor: t.surface,
        borderColor: t.grid,
        textStyle: { color: t.ink, fontSize: 13 },
        confine: true,
      },
    };
  }

  function axisStyle(t) {
    return {
      axisLine: { lineStyle: { color: t.grid } },
      axisTick: { lineStyle: { color: t.grid } },
      axisLabel: { color: t.ink2 },
      nameTextStyle: { color: t.ink2 },
      splitLine: { lineStyle: { color: t.grid, width: 1 } },
    };
  }

  function chart(name, el) {
    if (!charts[name]) charts[name] = echarts.init(el, null, { renderer: 'canvas' });
    return charts[name];
  }

  // The progress and speed charts put the plot 40 px down (PLOT_TOP), under
  // one line of legend. ECharts doesn't move the plot when the legend wraps
  // onto a second line (on a phone, with every mode in the legend), so that
  // line was drawn over the top of the plot. This reads where the drawn
  // legend ends and moves the plot down, keeping the 14 px gap under it.
  const PLOT_TOP = 40;
  function fitLegend(c) {
    if (!c.getModel || !c.getViewOfComponentModel) return;
    const legend = c.getModel().getComponent('legend');
    const view = legend && c.getViewOfComponentModel(legend);
    if (!view) return;
    const r = view.group.getBoundingRect();
    const top = Math.max(PLOT_TOP, Math.ceil(view.group.y + r.y + r.height) + 14);
    if (c.getOption().grid[0].top !== top) c.setOption({ grid: { top } });
  }

  // For text put into the charts' HTML tooltips. Runs downloaded by sync
  // are stored as the server sent them, so any field could hold markup.
  const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  function esc(v) {
    return String(v).replace(/[&<>"']/g, c => ESC[c]);
  }

  // ---- Runs ----
  function owner() {
    return (window.PiAccount && PiAccount.userId()) || null;
  }

  // Who the runs were last read for, and how many runs sync had added or
  // removed on this device by then (see reload).
  let loadedFor = null;
  let loads = 0;
  function loadKey() {
    return `${owner()}|${window.PiSync ? PiSync.status.changes : 0}`;
  }

  // Reads the runs' summaries (no timelines; the positions chart reads those
  // itself) and shows them.
  async function load() {
    const key = loadKey();
    const n = ++loads;
    let runs = [];
    try {
      runs = await RunStore.summaries();
    } catch (err) {
      if (n !== loads) return;
      loadedFor = null;
      showEmpty(`Couldn't read the runs on this device: ${err.message}`, true);
      return;
    }
    if (n !== loads) return; // a later load is under way
    loadedFor = key;
    const me = owner();
    allRuns = runs.filter(r => r.summary && (r.owner || null) === me).map(typedMode);
    clearPositions();
    render();
  }

  // Runs recorded before 2026-12-11 could change mode before anything was
  // typed, when a skip-ahead, a skipped DOOM value or a paste began the run
  // (record.js no longer splits such a run; DESIGN.md, "Record"). Their first
  // part has modeSummary.typed 0, and they count as played in the mode after
  // the change. History's positions chart and Replay's runModes use the same
  // rule: a run is split at its "m" only when it keeps a modeSummary.
  function typedMode(r) {
    const first = r.modeSummary;
    if (!first || first.typed || !Array.isArray(r.modes) || r.modes.length < 2) return r;
    const { modeSummary, ...rest } = r;
    return { ...rest, mode: r.modes[1], modes: r.modes.slice(1) };
  }

  // account.js calls this after every sync and account action. The runs are
  // read again only when the signed-in user changed or a sync added or
  // removed runs on this device.
  function reload() {
    return loadKey() === loadedFor ? Promise.resolve() : load();
  }

  // reload: add a Reload button, for errors that reading again may fix.
  function showEmpty(text, reload) {
    els.filters.hidden = true;
    els.content.hidden = true;
    els.empty.hidden = false;
    els.empty.textContent = text;
    if (reload) els.empty.append(' ', reloadButton());
  }

  function reloadButton() {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'link-btn';
    b.textContent = 'Reload';
    b.addEventListener('click', () => location.reload());
    return b;
  }

  function runsOf(seq) {
    return allRuns.filter(r => r.seq === seq);
  }

  function filtered() {
    return runsOf(seqId).filter(r => mode === 'all' || r.mode === mode);
  }

  // The figures to show for a run. A run that went on in another mode
  // (Continue in practice) counts towards its starting mode only up to the
  // change (run.modeSummary); "All" shows the whole run.
  function summaryOf(r) {
    return (mode !== 'all' && r.modeSummary) || r.summary;
  }

  function modesText(r) {
    return RunInfo.modesText(r.seq, RunInfo.modesOf(r));
  }

  // "digit" or "digits" for the sequence shown; "value" or "values" for DOOM,
  // whose runs are counted per value.
  function unit(n = 1) {
    return RunInfo.unit(seqId, n);
  }

  // The x-axis of the mistakes and pauses chart: "digit", or "position" for
  // DOOM, whose values are numbers from 0 to 255 ("value 4" would read as
  // the number 4).
  function axisWord(n = 1) {
    if (!RunInfo.isBytes(seqId)) return unit(n);
    return n === 1 ? 'position' : 'positions';
  }

  // ---- Filters ----
  function buildFilters() {
    const counts = new Map();
    for (const r of allRuns) counts.set(r.seq, (counts.get(r.seq) || 0) + 1);
    // Sequences in the game's own order.
    const ids = Object.keys(SEQUENCES).filter(id => counts.has(id));
    for (const id of counts.keys()) if (!ids.includes(id)) ids.push(id);

    let fromHash = location.hash.slice(1);
    try { fromHash = decodeURIComponent(fromHash); } catch (e) { /* a broken link: use it as it is */ }
    // The sequence shown can lose its last run (another account signed in).
    if (!seqId || !counts.has(seqId)) {
      if (counts.has(fromHash)) seqId = fromHash;
      else seqId = allRuns.reduce((a, b) => (b.startedAt > a.startedAt ? b : a)).seq;
    }
    els.seq.replaceChildren(...ids.map(id => {
      const n = counts.get(id);
      const o = new Option(`${RunInfo.seqName(id)}: ${RunInfo.num(n)} ${n === 1 ? 'run' : 'runs'}`, id);
      o.selected = id === seqId;
      return o;
    }));

    const seqRuns = runsOf(seqId);
    const modeCounts = { all: seqRuns.length };
    for (const r of seqRuns) modeCounts[r.mode] = (modeCounts[r.mode] || 0) + 1;
    const choices = ['all', ...MODES.filter(m => modeCounts[m])];
    if (!choices.includes(mode)) mode = 'all';
    els.modes.replaceChildren(...choices.map(m => {
      const label = document.createElement('label');
      label.className = 'mode-option';
      const input = document.createElement('input');
      input.type = 'radio';
      input.name = 'mode-filter';
      input.value = m;
      input.checked = m === mode;
      input.addEventListener('change', () => { mode = m; runsShown = RUNS_PAGE; renderContent(); });
      const span = document.createElement('span');
      span.textContent = (m === 'all' ? 'All' : RunInfo.modeName(seqId, m)) + ' ';
      const count = document.createElement('small');
      count.className = 'filter-count num';
      count.textContent = RunInfo.num(modeCounts[m]);
      span.append(count);
      label.title = `${RunInfo.num(modeCounts[m])} ${modeCounts[m] === 1 ? 'run' : 'runs'}`;
      label.append(input, span);
      return label;
    }));
  }

  els.seq.addEventListener('change', () => {
    seqId = els.seq.value;
    mode = 'all';
    runsShown = RUNS_PAGE;
    history.replaceState(null, '', '#' + encodeURIComponent(seqId));
    render();
  });

  // ---- Bests ----
  function best(runs, value) {
    let top = null;
    for (const r of runs) {
      const v = value(r);
      if (v != null && v > 0 && (!top || v > top.v)) top = { r, v };
    }
    return top;
  }

  function tile(label, value, unit, run, note) {
    const div = document.createElement('div');
    div.className = 'best-tile';
    const l = document.createElement('div');
    l.className = 'stat-label';
    l.textContent = label;
    const v = document.createElement('div');
    v.className = 'best-value num';
    if (value == null) {
      v.classList.add('missing');
      v.textContent = unit;
    } else {
      v.textContent = value;
      if (unit) {
        const u = document.createElement('span');
        u.className = 'best-unit';
        u.textContent = ' ' + unit;
        v.append(u);
      }
    }
    div.append(l, v);
    if (note) {
      const n = document.createElement('div');
      n.className = 'best-run';
      n.textContent = note;
      div.append(n);
    }
    if (run) {
      const a = document.createElement('a');
      a.className = 'best-run';
      a.href = 'replay.html?id=' + encodeURIComponent(run.id);
      a.textContent = `Replay: ${modesText(run)} · ${RunInfo.dateText(run)}`;
      div.append(a);
    }
    return div;
  }

  // Why a run has no speed (RunInfo.speed), for the Fastest tile and the
  // speed chart.
  function noSpeed() {
    return `No run of at least 10 seconds and 10 correct ${unit(2)} yet`;
  }

  function renderTiles(runs) {
    const far = best(runs, r => summaryOf(r).reached);
    const streak = best(runs, r => summaryOf(r).bestStreak);
    const fast = best(runs, r => RunInfo.speed(summaryOf(r)));
    const totalMs = runs.reduce((a, r) => a + (summaryOf(r).activeMs || 0), 0);
    const none = `No correct ${unit(2)} yet`;
    els.tiles.replaceChildren(
      tile(`Furthest ${unit()}`, far && RunInfo.num(far.v), far ? '' : none, far && far.r),
      tile('Longest streak', streak && RunInfo.num(streak.v), streak ? 'correct in a row' : none, streak && streak.r),
      tile('Fastest', fast && Math.round(fast.v), fast ? `correct ${unit(2)}/min` : noSpeed(), fast && fast.r),
      tile('Time played', RunInfo.duration(totalMs), '', null, `${RunInfo.num(runs.length)} ${runs.length === 1 ? 'run' : 'runs'}`),
    );
  }

  // ---- Charts ----
  function tooltipForRun(r) {
    const s = summaryOf(r);
    const speed = RunInfo.speed(s);
    const ended = r.end ? `Ended: ${RunInfo.endText(r).toLowerCase()}` : RunInfo.endText(r);
    return [
      `<b>Started ${esc(RunInfo.dateText(r))} ${esc(RunInfo.timeText(r))}</b>`,
      esc(`${modesText(r)}. ${ended}`),
      esc(`Furthest ${unit()}: ${RunInfo.num(s.reached)}`),
      esc(`Correct: ${RunInfo.num(s.correct)}, wrong: ${RunInfo.num(s.wrong)}`),
      esc(`Time: ${RunInfo.clock(s.activeMs)}` + (speed ? `, ${Math.round(speed)} correct ${unit(2)}/min` : '')),
      TOUCH ? '<i>Tap again to replay</i>' : '<i>Click to replay</i>',
    ].join('<br>');
  }

  function modeSeries(t, runs, value) {
    return MODES.filter(m => runs.some(r => r.mode === m)).map(m => ({
      name: RunInfo.modeName(seqId, m),
      type: 'scatter',
      symbol: MODE_SYMBOL[m],
      symbolSize: 9,
      itemStyle: { color: t.modes[m], borderColor: t.surface, borderWidth: 2 },
      emphasis: { scale: 1.4 },
      data: runs.filter(r => r.mode === m && value(r) != null)
        .map(r => ({ value: [r.startedAt, value(r)], run: r })),
    }));
  }

  function timeAxis(t) {
    return {
      type: 'time', ...axisStyle(t), splitLine: { show: false },
      // Month names and day numbers collide without this.
      axisLabel: { color: t.ink2, hideOverlap: true },
    };
  }

  // On a touch screen the first tap on a run shows its tooltip, and a second
  // tap on the same run opens its replay. With a mouse, hover shows the
  // tooltip and a click opens the replay.
  const TOUCH = window.matchMedia && matchMedia('(hover: none)').matches;
  let lastTapped = null;
  function onRunClick(c) {
    c.off('click');
    c.on('click', p => {
      const run = p.data && p.data.run;
      if (!run) return;
      if (TOUCH && lastTapped !== run.id) { lastTapped = run.id; return; }
      location.href = 'replay.html?id=' + encodeURIComponent(run.id);
    });
  }

  function renderProgress(t, runs) {
    // "Best so far": the highest furthest digit up to each run, as a step line.
    const sorted = [...runs].sort((a, b) => a.startedAt - b.startedAt);
    let top = 0;
    const bestLine = sorted.map(r => {
      top = Math.max(top, summaryOf(r).reached);
      return [r.startedAt, top];
    });
    const series = modeSeries(t, runs, r => summaryOf(r).reached);
    series.unshift({
      name: 'Best so far',
      type: 'line',
      step: 'end',
      symbol: 'none',
      lineStyle: { color: t.ink2, width: 2 },
      itemStyle: { color: t.ink2 },
      tooltip: { show: false },
      silent: true,
      z: 1,
      data: bestLine,
    });
    const c = chart('progress', els.progress);
    c.setOption({
      ...baseOptions(t),
      legend: { top: 0, textStyle: { color: t.ink2 }, itemGap: 14 },
      grid: { left: 8, right: 16, top: PLOT_TOP, bottom: 8, containLabel: true },
      tooltip: { ...baseOptions(t).tooltip, trigger: 'item', formatter: p => tooltipForRun(p.data.run) },
      xAxis: timeAxis(t),
      yAxis: { type: 'value', minInterval: 1, ...axisStyle(t) },
      series,
    }, true);
    fitLegend(c);
    onRunClick(c);
    els.progress.setAttribute('aria-label',
      `Furthest ${unit()} in each of ${runs.length} runs over time. Best: ${RunInfo.num(top)}.`);
  }

  // Whether the speed chart shows noSpeed() instead of points. The message's
  // wrap width is set in pixels when it is drawn, so a resize draws it again.
  let speedEmpty = false;

  function renderSpeed(t, runs) {
    const c = chart('speed', els.speed);
    const speedOf = r => RunInfo.speed(summaryOf(r));
    const withSpeed = runs.filter(r => speedOf(r) != null);
    speedEmpty = !withSpeed.length;
    c.setOption({
      ...baseOptions(t),
      legend: { top: 0, textStyle: { color: t.ink2 }, itemGap: 14 },
      grid: { left: 8, right: 16, top: PLOT_TOP, bottom: 8, containLabel: true },
      tooltip: { ...baseOptions(t).tooltip, trigger: 'item', formatter: p => tooltipForRun(p.data.run) },
      xAxis: timeAxis(t),
      yAxis: { type: 'value', ...axisStyle(t), axisLabel: { color: t.ink2, formatter: v => Math.round(v) } },
      series: modeSeries(t, withSpeed, speedOf),
      graphic: withSpeed.length ? [] : [{
        type: 'text', left: 'center', top: 'middle',
        style: {
          text: noSpeed(), fill: t.ink2, fontStyle: 'italic', fontSize: 14,
          width: Math.max(200, els.speed.clientWidth - 40), overflow: 'break', textAlign: 'center',
        },
      }],
    }, true);
    fitLegend(c);
    onRunClick(c);
    els.speed.setAttribute('aria-label', `Correct ${unit(2)} per minute in ${withSpeed.length} runs over time.`);
  }

  function renderDays(t) {
    // Every sequence counts towards days practised; the mode filter applies.
    const minutes = new Map();
    for (const r of allRuns) {
      if (mode !== 'all' && r.mode !== mode) continue;
      const k = RunInfo.dayKey(r);
      minutes.set(k, (minutes.get(k) || 0) + (summaryOf(r).activeMs || 0) / 60000);
    }
    // Runs are filed under the date where they were played (dayKey); the
    // range ends on today's date here.
    const localDay = d => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
    const today = new Date();
    const end = localDay(today);
    const start = localDay(new Date(today.getTime() - 26 * 7 * 86400000));
    const data = [...minutes].filter(([k]) => k >= start && k <= end).map(([k, m]) => [k, Math.max(1, Math.round(m))]);
    const max = Math.max(10, ...data.map(d => d[1]));
    const narrow = els.days.clientWidth < 560;
    const c = chart('days', els.days);
    els.days.style.height = narrow ? '470px' : '200px';
    c.resize();
    c.setOption({
      ...baseOptions(t),
      tooltip: {
        ...baseOptions(t).tooltip,
        formatter: p => `${new Intl.DateTimeFormat(undefined, { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' }).format(new Date(p.data[0]))}<br>${p.data[1]} min played`,
      },
      visualMap: {
        min: 1, max, calculable: false, orient: 'horizontal', left: 'center', bottom: 0,
        inRange: { color: t.ramp }, textStyle: { color: t.ink2 }, text: [`${max} min`, '1 min'],
        itemHeight: 120, itemWidth: 10,
      },
      calendar: {
        range: [start, end],
        orient: narrow ? 'vertical' : 'horizontal',
        top: narrow ? 30 : 24, left: narrow ? 40 : 36, right: narrow ? 10 : 10, bottom: 44,
        cellSize: ['auto', narrow ? 'auto' : 16],
        // Days without play are drawn in the border colour, so they read as
        // "0 minutes" and stand apart from days outside the range.
        itemStyle: { color: t.grid, borderColor: t.surface, borderWidth: 2 },
        splitLine: { show: false },
        dayLabel: { color: t.ink2, firstDay: 1, nameMap: 'EN', fontSize: 10 },
        monthLabel: { color: t.ink2, fontSize: 11 },
        yearLabel: { show: false },
      },
      series: [{ type: 'heatmap', coordinateSystem: 'calendar', data }],
    }, true);
    els.days.setAttribute('aria-label', `Minutes played per day over the last 26 weeks, on ${data.length} days.`);
  }

  // From the timelines: for each sequence position, how many runs reached
  // it, how many had a mistake there (a wrong digit, or a digit found left
  // out), the median pause before it was typed, and the correct digit.
  //
  // Each entry counts once, with the last state the timeline gave it before
  // it was erased or the run ended. So a digit shown wrong only until the
  // game found a left-out digit before it (and checked it against the next
  // position) counts as correct, and a wrong digit erased with backspace
  // still counts as wrong.
  //
  // opts.untilModeChange: only the part of each run played in its starting
  // mode. opts.bytes: DOOM, where a position is a value, the characters of a
  // value share its position, and a missed value is one position.
  //
  // Rows are made only for positions some run reached. A row { gap } stands
  // for positions between them that no run typed (runs that skipped ahead).
  function positionStats(runs, opts = {}) {
    const reachedBy = new Map();
    const wrongIn = new Map();
    const pauses = new Map();
    const digit = new Map();
    const bump = (m, p) => m.set(p, (m.get(p) || 0) + 1);
    for (const r of runs) {
      const reached = new Set();
      const wrong = new Set();
      // The entries as the timeline goes: { char, code, pos, missed, gap }.
      const entries = [];
      const settle = (e) => {
        if (e.pos == null || e.code[0] === 'p' || e.code.includes('s')) return;
        reached.add(e.pos);
        if (e.code[0] === 'w') wrong.add(e.pos);
        else if (e.code[0] === 'c' && !opts.bytes && !digit.has(e.pos)) digit.set(e.pos, e.char);
        if (e.gap != null) {
          if (!pauses.has(e.pos)) pauses.set(e.pos, []);
          pauses.get(e.pos).push(e.gap);
        }
        if (e.missed) {
          const k = opts.bytes ? 1 : e.missed.length;
          for (let j = 0; j < k; j++) {
            const p = e.pos - k + j;
            if (p < 0) continue;
            reached.add(p);
            wrong.add(p);
            if (!opts.bytes && !digit.has(p)) digit.set(p, e.missed[j]);
          }
        }
      };
      let lastAdd = null;
      for (const ev of r.timeline || []) {
        const kind = ev[1];
        // A run keeps modeSummary only when something was typed before its
        // mode changed (typedMode removes it otherwise), so only then does its
        // first mode's part end at the "m".
        if (kind === 'm' && opts.untilModeChange && r.modeSummary) break;
        if (kind === '-') {
          for (let i = ev[2]; i < entries.length; i++) settle(entries[i]);
          if (ev[2] < entries.length) entries.length = ev[2];
        } else if (kind === '+') {
          // '+': [t, '+', char, state, pos, missed?]
          const prev = entries[entries.length - 1];
          let gap = lastAdd === null ? null : ev[0] - lastAdd;
          lastAdd = ev[0];
          // DOOM: the pause before a value, not between its digits.
          if (opts.bytes && prev && prev.char !== ' ') gap = null;
          entries.push({ char: ev[2], code: ev[3], pos: ev[4], missed: ev[5] || '', gap });
        } else if (kind === '=') {
          // '=': [t, '=', index, state, pos, missed?]
          const e = entries[ev[2]];
          if (e) { e.code = ev[3]; e.pos = ev[4]; e.missed = ev[5] || ''; }
        }
      }
      for (const e of entries) settle(e);
      for (const p of reached) bump(reachedBy, p);
      for (const p of wrong) bump(wrongIn, p);
    }
    const median = a => {
      if (!a || !a.length) return null;
      const s = [...a].sort((x, y) => x - y);
      const mid = s.length >> 1;
      return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
    };
    const rows = [];
    let prev = null;
    for (const p of [...reachedBy.keys()].sort((a, b) => a - b)) {
      if (prev !== null && p > prev + 1) rows.push({ gap: true, from: prev + 1, to: p - 1 });
      rows.push({ pos: p, reached: reachedBy.get(p), wrong: wrongIn.get(p) || 0, pause: median(pauses.get(p)), digit: digit.get(p) });
      prev = p;
    }
    return rows;
  }

  // Rows for positions, without the gap rows.
  function positionCount(rows) {
    let n = 0;
    for (const r of rows) if (!r.gap) n += 1;
    return n;
  }

  // The positions chart is the only part of the page that needs timelines.
  // They are read when the section comes near the screen, for the newest
  // POSITIONS_MAX runs of the filter, and the rows made from them are kept
  // per sequence, mode and number of runs, so going back to a filter shown
  // before reads nothing.
  const POSITIONS_MAX = 300;
  const positionsCache = new Map(); // key -> {promise, rows}
  let positionsWant = null;         // {key, runs} for the current filter
  let positionsShown = null;        // key of the rows the chart shows
  let positionsNear = false;        // whether the section is near the screen

  // The note under the chart's heading that says when the chart counts only
  // the newest runs. (It could move into stats.html, as the speed chart's
  // note is.)
  const positionsNote = document.createElement('p');
  positionsNote.className = 'section-note';
  positionsNote.hidden = true;
  els.positions.before(positionsNote);

  if ('IntersectionObserver' in window) {
    new IntersectionObserver((entries) => {
      positionsNear = entries[entries.length - 1].isIntersecting;
      if (positionsNear) showPositions();
    }, { rootMargin: '300px 0px' }).observe(els.positionsSection);
  } else {
    positionsNear = true;
  }

  function clearPositions() {
    positionsCache.clear();
    positionsShown = null;
  }

  function positionRows(key, runs, opts) {
    let entry = positionsCache.get(key);
    if (!entry) {
      entry = { rows: null };
      entry.promise = RunStore.timelines(runs.map(r => r.id)).then((timelines) => {
        entry.rows = positionStats(runs.map((r, i) => ({ ...r, timeline: timelines[i] || [] })), opts);
        return entry.rows;
      });
      entry.promise.catch(() => { if (positionsCache.get(key) === entry) positionsCache.delete(key); });
      positionsCache.set(key, entry);
      // Keep the last few filters only.
      if (positionsCache.size > 24) positionsCache.delete(positionsCache.keys().next().value);
    }
    return entry;
  }

  async function showPositions() {
    const want = positionsWant;
    if (!want) return;
    const t = theme();
    const c = chart('positions', els.positions);
    if (positionsShown === want.key) {
      c.hideLoading(); // left by a filter chosen and left again while loading
      return;
    }
    const entry = positionRows(want.key, want.runs, want.opts);
    let rows = entry.rows;
    if (!rows) {
      c.showLoading('default', { text: '', color: t.accent, maskColor: 'transparent' });
      try {
        rows = await entry.promise;
      } catch (err) {
        if (positionsWant !== want) return;
        c.hideLoading();
        positionsShown = null;
        c.setOption({
          graphic: [{
            type: 'text', left: 'center', top: 'middle',
            style: { text: `Couldn't read the runs on this device: ${err.message}`, fill: t.ink2, fontSize: 14, width: Math.max(200, els.positions.clientWidth - 40), overflow: 'break', textAlign: 'center' },
          }],
        }, true);
        return;
      }
      // The filter changed while the timelines were read.
      if (positionsWant !== want) return;
    }
    // Also clears a spinner left by a filter chosen and left again while
    // its timelines were read.
    c.hideLoading();
    positionsShown = want.key;
    drawPositions(t, rows);
  }

  // Called with the filtered runs on every render; reads timelines only when
  // the section is near the screen.
  function renderPositions(t, runs) {
    const def = SEQUENCES[seqId];
    const bytes = !!(def && def.bytes);
    // DOOM runs recorded before engine 2 have character positions, not
    // value positions, so they are left out of this chart.
    const usable = bytes ? runs.filter(r => (r.engine || 1) >= 2) : runs;
    const newest = [...usable].sort((a, b) => b.startedAt - a.startedAt).slice(0, POSITIONS_MAX);
    const key = `${seqId}|${mode}|${runs.length}`;
    const cached = positionsCache.get(key);
    // Runs with fewer than 2 digits typed give at most one position.
    const empty = cached && cached.rows ? positionCount(cached.rows) < 2
      : !newest.some(r => (summaryOf(r).typed || summaryOf(r).reached || 0) >= 2);
    if (empty) {
      positionsWant = null;
      els.positionsSection.hidden = true;
      return;
    }
    els.positionsSection.hidden = false;
    // Says when the chart counts fewer runs than the filter has: only the
    // newest, or (DOOM) not the runs recorded before engine 2.
    const old = runs.length - usable.length;
    const capped = newest.length < usable.length;
    positionsNote.hidden = !old && !capped;
    positionsNote.textContent = `Based on ${capped ? 'the newest ' : ''}${RunInfo.num(newest.length)} of ${RunInfo.num(runs.length)} runs.` +
      (old ? ` ${RunInfo.num(old)} ${old === 1 ? 'run' : 'runs'} recorded by an older version of Pi Checker ${old === 1 ? 'is' : 'are'} left out.` : '');
    // A new object each time, so a read started for an earlier filter or an
    // earlier load of the runs doesn't draw.
    positionsWant = { key, runs: newest, opts: { untilModeChange: mode !== 'all', bytes } };
    if (positionsNear) showPositions();
  }

  function drawPositions(t, rows) {
    const count = positionCount(rows);
    if (count < 2) {
      els.positionsSection.hidden = true;
      return;
    }
    els.positionsSection.hidden = false;
    // Positions are numbered from 1, as the tiles and the Runs table count
    // them: digit 1 is the first one after the integer part ("3." of π),
    // position 1 is DOOM's first value. DOOM's values are numbers too, so
    // its x-axis is named "position", not "value"; its tooltips also give
    // the value's name in its C source, as the game's keypad hint does
    // (position 1 is rndtable[0]).
    const def = SEQUENCES[seqId];
    const bytes = !!(def && def.bytes);
    const index = pos => pos + 1;
    const cName = pos => (bytes && def.termRef ? def.termRef(pos + (def.firstTerm || 0)) : '');
    const name = pos => `${axisWord()} ${RunInfo.num(index(pos))}` + (cName(pos) ? ` (${cName(pos)})` : '');
    const title = pos => name(pos).replace(/^./, c => c.toUpperCase());
    const valueAt = r => (bytes ? (def.bytes[r.pos] === undefined ? '' : String(def.bytes[r.pos])) : r.digit);
    const labels = rows.map(r => (r.gap ? '…' : String(index(r.pos))));
    // What no run typed: "digit 3", or "the value at position 3" (DOOM).
    const untyped = (from, to) => {
      const at = from === to ? RunInfo.num(index(from)) : `${RunInfo.num(index(from))} to ${RunInfo.num(index(to))}`;
      const names = cName(from) ? ` (${from === to ? cName(from) : `${cName(from)} to ${cName(to)}`})` : '';
      if (!bytes) return `${unit(from === to ? 1 : 2)} ${at}${names}`;
      return `${from === to ? 'the value at position' : 'the values at positions'} ${at}${names}`;
    };
    const tip = p => {
      const r = rows[p.dataIndex];
      if (r.gap) return esc(`No run typed ${untyped(r.from, r.to)}`);
      const v = valueAt(r);
      const lines = [`<b>${esc(title(r.pos))}</b>` + (v ? `: ${esc(v)}` : '')];
      lines.push(esc(`Mistake in ${r.wrong} of ${r.reached} ${r.reached === 1 ? 'run' : 'runs'} that got this far`));
      if (r.pause != null) lines.push(esc(`Median pause before ${name(r.pos)}: ${(r.pause / 1000).toFixed(1)} s`));
      return lines.join('<br>');
    };
    // Opens on the first 200 rows; the slider and the mouse wheel move along.
    // In row numbers rather than percent, which rounds to nothing for a
    // long run.
    const zoom = { startValue: 0, endValue: Math.min(rows.length, 200) - 1 };
    const c = chart('positions', els.positions);
    c.setOption({
      ...baseOptions(t),
      tooltip: { ...baseOptions(t).tooltip, trigger: 'axis', axisPointer: { type: 'shadow' }, formatter: ps => tip(ps[0]) },
      axisPointer: { link: [{ xAxisIndex: 'all' }] },
      title: [
        { text: `Runs with a mistake at each ${axisWord()}`, left: 0, top: 0, textStyle: { color: t.ink2, fontSize: 13, fontWeight: 'normal' } },
        { text: `Median pause before each ${axisWord()} (seconds)`, left: 0, top: '50%', textStyle: { color: t.ink2, fontSize: 13, fontWeight: 'normal' } },
      ],
      grid: [
        { left: GRID_LEFT, right: 16, top: 28, height: '32%', containLabel: true },
        { left: GRID_LEFT, right: 16, top: '58%', height: '28%', containLabel: true },
      ],
      xAxis: [
        { type: 'category', gridIndex: 0, data: labels, ...axisStyle(t), splitLine: { show: false } },
        { type: 'category', gridIndex: 1, data: labels, ...axisStyle(t), splitLine: { show: false } },
      ],
      yAxis: [
        { type: 'value', gridIndex: 0, minInterval: 1, ...axisStyle(t) },
        { type: 'value', gridIndex: 1, minInterval: 100, ...axisStyle(t), axisLabel: { color: t.ink2, formatter: v => (v / 1000).toFixed(1) } },
      ],
      dataZoom: [
        { type: 'inside', xAxisIndex: [0, 1], ...zoom },
        { type: 'slider', xAxisIndex: [0, 1], ...zoom, bottom: 4, height: 18,
          borderColor: t.grid, textStyle: { color: t.ink2 } },
      ],
      series: [
        { type: 'bar', xAxisIndex: 0, yAxisIndex: 0, data: rows.map(r => (r.gap ? null : r.wrong)), barMaxWidth: 24,
          itemStyle: { color: t.wrong, borderRadius: [4, 4, 0, 0] } },
        { type: 'bar', xAxisIndex: 1, yAxisIndex: 1, data: rows.map(r => (r.gap ? null : r.pause)), barMaxWidth: 24,
          itemStyle: { color: t.accent, borderRadius: [4, 4, 0, 0] } },
      ],
    }, true);
    alignGrids(c);
    // Zooming changes the y-axes' ranges, and so their labels' widths.
    c.off('datazoom');
    c.on('datazoom', () => alignGrids(c));
    const worst = rows.reduce((a, b) => (!b.gap && b.wrong > a.wrong ? b : a), rows[0]);
    els.positions.setAttribute('aria-label', worst.wrong
      ? `Mistakes and pauses at each of ${count} ${axisWord(2)}. Most mistakes at ${name(worst.pos)}: ${worst.wrong}.`
      : `Pauses at each of ${count} ${axisWord(2)}. No mistakes.`);
  }

  // The positions chart's two plots share their x-axis, so position N must
  // be at the same x in both. Each grid makes room for its own y-axis labels
  // (containLabel), and those differ in width ("1" above, "0.3" below), so
  // the grid with the narrower labels is moved right by the difference.
  const GRID_LEFT = 8;
  function alignGrids(c) {
    const model = c.getModel && c.getModel();
    const grids = model ? [0, 1].map(i => model.getComponent('grid', i)) : [];
    // Not drawn, or showing an error message instead of the charts.
    if (grids.length !== 2 || grids.some(g => !g || !g.coordinateSystem)) return;
    const labelWidths = grids.map(g => g.coordinateSystem.getRect().x - g.get('left'));
    const widest = Math.max(...labelWidths);
    const lefts = labelWidths.map(w => GRID_LEFT + widest - w);
    if (lefts.some((left, i) => Math.abs(left - grids[i].get('left')) > 0.5)) {
      c.setOption({ grid: lefts.map(left => ({ left })) });
    }
  }

  // ---- Runs table ----
  function cell(text, cls) {
    const td = document.createElement('td');
    if (cls) td.className = cls;
    td.textContent = text;
    return td;
  }

  function renderRunsTable(runs) {
    const newest = [...runs].sort((a, b) => b.startedAt - a.startedAt);
    els.runsHeading.textContent = `Runs (${RunInfo.num(newest.length)})`;
    const rows = newest.slice(0, runsShown).map(r => {
      const s = summaryOf(r);
      const tr = document.createElement('tr');
      const when = document.createElement('td');
      when.className = 'when';
      const time = document.createElement('span');
      time.className = 'muted';
      time.textContent = RunInfo.timeText(r);
      when.append(RunInfo.dateText(r), document.createElement('br'), time);
      const replay = document.createElement('td');
      const a = document.createElement('a');
      a.href = 'replay.html?id=' + encodeURIComponent(r.id);
      a.textContent = 'Replay';
      replay.append(a);
      tr.append(
        when,
        cell(modesText(r), 'mode'),
        cell(RunInfo.num(s.reached), 'n num'),
        cell(RunInfo.num(s.correct), 'n num wide'),
        cell(RunInfo.num(s.wrong), 'n num wide'),
        cell(RunInfo.clock(s.activeMs), 'n num'),
        cell(RunInfo.endText(r), 'wide'),
        replay,
      );
      return tr;
    });
    els.runsBody.replaceChildren(...rows);
    const rest = newest.length - runsShown;
    els.runsMore.hidden = rest <= 0;
    els.runsMore.textContent = `Show all ${RunInfo.num(newest.length)} runs`;
  }

  els.runsMore.addEventListener('click', () => {
    runsShown = Infinity;
    renderRunsTable(filtered());
  });

  // ---- Page ----
  // The page's own headings name a position as a digit, or a value (DOOM).
  function renderHeadings() {
    els.progressHeading.textContent = `Furthest ${unit()} in each run`;
    els.speedNote.textContent = `Correct ${unit(2)} per minute. Runs under 10 seconds or with fewer than 10 correct ${unit(2)} are left out.`;
    els.positionsHeading.textContent = `Mistakes and pauses by ${axisWord()}`;
    els.furthestHeading.textContent = `Furthest ${unit()}`;
  }

  function renderContent() {
    const runs = filtered();
    const t = theme();
    renderHeadings();
    renderTiles(runs);
    renderProgress(t, runs);
    renderSpeed(t, runs);
    renderDays(t);
    renderPositions(t, runs);
    renderRunsTable(runs);
  }

  function render() {
    if (!allRuns.length) {
      showEmpty(owner()
        ? 'No runs in your account yet. Play a run to see it here.'
        : 'No runs saved on this device yet. Play a run to see it here.');
      return;
    }
    els.empty.hidden = true;
    els.filters.hidden = false;
    els.content.hidden = false;
    buildFilters();
    renderContent();
  }

  let resizeTimer = null;
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      if (els.content.hidden) return;
      const t = theme();
      renderDays(t);
      for (const c of Object.values(charts)) c.resize();
      for (const name of ['progress', 'speed']) if (charts[name]) fitLegend(charts[name]);
      // A new height can give the y-axes other labels.
      if (charts.positions) alignGrids(charts.positions);
      if (speedEmpty) renderSpeed(t, filtered());
    }, 150);
  });

  // Back to the game on the sequence being looked at.
  document.getElementById('back-link').addEventListener('click', (e) => {
    if (seqId) e.currentTarget.href = 'index.html#' + encodeURIComponent(seqId);
  });

  window.PiStats = { reload };
  // Which runs are shown depends on who is signed in.
  (window.PiAccount ? PiAccount.ready : Promise.resolve()).then(load, load);
})();
