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
    // Errors by digit, and Time taken by digit below it. Under each heading
    // a caption: what the chart shows (desc), then which runs it counts
    // (note, hidden when it counts every run of the filter).
    positionsSection: document.getElementById('positions-section'),
    positionsCaption: document.getElementById('positions-caption'),
    positionsDesc: document.getElementById('positions-desc'),
    positionsNote: document.getElementById('positions-note'),
    positionsError: document.getElementById('positions-error'),
    positions: document.getElementById('chart-positions'),
    timesSection: document.getElementById('times-section'),
    timesCaption: document.getElementById('times-caption'),
    timesDesc: document.getElementById('times-desc'),
    timesNote: document.getElementById('times-note'),
    timesError: document.getElementById('times-error'),
    times: document.getElementById('chart-times'),
    runsHeading: document.getElementById('runs-heading'),
    // Headings that name what a position is: digit, or value (DOOM).
    progressHeading: document.getElementById('progress-heading'),
    speedNote: document.getElementById('speed-note'),
    positionsHeading: document.getElementById('positions-heading'),
    timesHeading: document.getElementById('times-heading'),
    furthestHeading: document.getElementById('furthest-heading'),
    runsBody: document.querySelector('#runs-table tbody'),
    runsMore: document.getElementById('runs-more'),
  };

  let allRuns = [];         // the runs this page shows (the signed-in user's, or this device's)
  let seqId = null;         // selected sequence
  let seqChosen = false;    // whether the user selected it here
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

  // Who the runs were last read for, and how many runs sync had added to this
  // device, removed from it or given to the signed-in user by then
  // (PiSync.status.changes; see reload). loadingFor is the same for
  // the read under way, and loading its promise.
  let loadedFor = null;
  let loadingFor = null;
  let loading = null;
  let loads = 0;
  function loadKey() {
    return `${owner()}|${window.PiSync ? PiSync.status.changes : 0}`;
  }

  // Reads the runs' summaries (no timelines; the errors and time taken
  // charts read those themselves) and shows them.
  async function load() {
    const key = loadKey();
    const n = ++loads;
    loadingFor = key;
    let runs = [];
    try {
      runs = await RunStore.summaries();
    } catch (err) {
      if (n !== loads) return;
      loadingFor = null;
      loadedFor = null;
      showEmpty(`Couldn't read the runs on this device: ${sentence(err.message)}`, true);
      return;
    }
    if (n !== loads) return; // a later load is under way
    loadingFor = null;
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
  // the change. History's errors and time taken charts and Replay's runModes
  // use the same rule: a run is split at its "m" only when it keeps a
  // modeSummary.
  function typedMode(r) {
    const first = r.modeSummary;
    if (!first || first.typed || !Array.isArray(r.modes) || r.modes.length < 2) return r;
    const { modeSummary, ...rest } = r;
    return { ...rest, mode: r.modes[1], modes: r.modes.slice(1) };
  }

  // The page calls this once at load, and account-section.js calls it when a sync
  // starts or ends and after every account action. The runs are read again
  // only when the signed-in user changed, or a sync added runs to this device,
  // removed runs from it or gave the user runs that were on it, since the last
  // read or since the read under way started.
  // During a read for the same user and runs, this returns that read.
  function reload() {
    const key = loadKey();
    if (key === loadedFor) return Promise.resolve();
    if (key !== loadingFor) loading = load();
    return loading;
  }

  // reload: add a Reload button, for errors that reading again may fix.
  function showEmpty(text, reload) {
    els.filters.hidden = true;
    els.content.hidden = true;
    els.empty.hidden = false;
    els.empty.textContent = text;
    if (reload) els.empty.append(' ', reloadButton());
  }

  // An error's message as given, with a full stop added if it has none, so
  // that the Reload after it starts a new sentence. RunStore's own messages
  // and the browser's differ in this.
  function sentence(text) {
    const s = String(text || '').trim();
    return !s || /[.!?]$/.test(s) ? s : `${s}.`;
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

  // The x-axis of the errors and time taken charts: "digit", or "position"
  // for DOOM, whose values are numbers from 0 to 255 ("value 4" would read
  // as the number 4).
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
      seqChosen = counts.has(fromHash) && !!(history.state && history.state.seqChosen);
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
    seqChosen = true;
    mode = 'all';
    runsShown = RUNS_PAGE;
    // Kept with the address, for when this page is loaded again.
    history.replaceState({ seqChosen: true }, '', '#' + encodeURIComponent(seqId));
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
    const totalMs = runs.reduce((a, r) => a + RunInfo.timeSpent(summaryOf(r)), 0);
    const none = `No correct ${unit(2)} yet`;
    els.tiles.replaceChildren(
      tile(`Furthest ${unit()}`, far && RunInfo.num(far.v), far ? '' : none, far && far.r),
      tile('Longest streak', streak && RunInfo.num(streak.v), streak ? 'correct in a row' : none, streak && streak.r),
      tile('Fastest', fast && Math.round(fast.v), fast ? `correct ${unit(2)}/min` : noSpeed(), fast && fast.r),
      tile('Time spent', RunInfo.duration(totalMs), '', null, `${RunInfo.num(runs.length)} ${runs.length === 1 ? 'run' : 'runs'}`),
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
      minutes.set(k, (minutes.get(k) || 0) + RunInfo.timeSpent(summaryOf(r)) / 60000);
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
        formatter: p => `${new Intl.DateTimeFormat(undefined, { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' }).format(new Date(p.data[0]))}<br>${p.data[1]} min spent`,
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
    els.days.setAttribute('aria-label', `Minutes spent per day over the last 26 weeks, on ${data.length} days.`);
  }

  // From the timelines: for each sequence position, how many runs reached
  // it, how many had an error there (a wrong digit, or a digit found left
  // out), the median pause before it was typed, whether any run typed it
  // (rather than only having it found left out), and the correct digit.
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
    const typed = new Set();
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
        typed.add(e.pos);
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
        } else if (kind === 'e' || kind === 'p' || kind === 'r') {
          // The run ended and may go on in practice ("e"), or practice was
          // paused or the page was hidden ("p") until the "r". The time until
          // typing goes on isn't time taken to type the next digit, so that
          // digit has no pause, like the first digit of a run. A digit can be
          // skipped while practice is paused, so there can be a "+" between
          // the "p" and the "r".
          lastAdd = null;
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
      rows.push({ pos: p, reached: reachedBy.get(p), wrong: wrongIn.get(p) || 0, pause: median(pauses.get(p)), typed: typed.has(p), digit: digit.get(p) });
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

  // Errors by digit and Time taken by digit are the only parts of the page
  // that need timelines. Both charts are drawn from the same rows, made from
  // the timelines of the newest POSITIONS_MAX runs of the filter, read when
  // either section comes near the screen. The rows are kept per sequence,
  // mode and number of runs, so going back to a filter shown before reads
  // nothing. The two sections are shown and hidden together.
  const POSITIONS_MAX = 300;
  // Both charts open on this many rows, and only with more rows than this
  // is there a slider to move along them.
  const ZOOM_ROWS = 200;
  const positionsCache = new Map(); // key -> {promise, rows}
  let positionsWant = null;         // {key, runs} for the current filter
  let positionsShown = null;        // key of the rows the charts show
  let positionsNear = false;        // whether the sections are near the screen

  // Only the Errors section is watched: Time taken is directly under it,
  // within the 300 px margin. Neither section is hidden while a read error
  // shows; a section shown again would count as coming near the screen and
  // start another read at once.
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

  // [errors chart, time taken chart]
  function positionCharts() {
    return [chart('positions', els.positions), chart('times', els.times)];
  }

  function showPositionSections(show) {
    els.positionsSection.hidden = !show;
    els.timesSection.hidden = !show;
  }

  // When the timelines can't be read, each section keeps its heading and
  // shows the message, with Reload, in place of its caption and chart, so
  // each reads on its own. err null: the charts again.
  function positionsError(err) {
    const text = err ? `Couldn't read the ${unit(2)} typed in these runs: ${sentence(err.message)}` : '';
    for (const [message, caption, box] of [
      [els.positionsError, els.positionsCaption, els.positions],
      [els.timesError, els.timesCaption, els.times],
    ]) {
      message.hidden = !err;
      caption.hidden = !!err;
      box.hidden = !!err;
      if (err) {
        message.textContent = text;
        message.append(' ', reloadButton());
      }
    }
    if (!err) return;
    mirrored.clear();
    for (const name of ['positions', 'times']) if (charts[name]) charts[name].clear();
  }

  async function showPositions() {
    const want = positionsWant;
    if (!want) return;
    const t = theme();
    const cs = positionCharts();
    if (positionsShown === want.key) {
      for (const c of cs) c.hideLoading(); // left by a filter chosen and left again while loading
      return;
    }
    const entry = positionRows(want.key, want.runs, want.opts);
    let rows = entry.rows;
    if (!rows) {
      positionsError(null); // reading again after an error
      for (const c of cs) c.showLoading('default', { text: '', color: t.accent, maskColor: 'transparent' });
      try {
        rows = await entry.promise;
      } catch (err) {
        if (positionsWant !== want) return;
        for (const c of cs) c.hideLoading();
        positionsShown = null;
        positionsError(err);
        return;
      }
      // The filter changed while the timelines were read.
      if (positionsWant !== want) return;
    }
    // Also clears a spinner left by a filter chosen and left again while
    // its timelines were read.
    for (const c of cs) c.hideLoading();
    positionsShown = want.key;
    drawPositions(t, rows, want.runs.length);
  }

  // Called with the filtered runs on every render; reads timelines only when
  // the sections are near the screen.
  function renderPositions(t, runs) {
    const def = SEQUENCES[seqId];
    const bytes = !!(def && def.bytes);
    // DOOM runs recorded before engine 2 have character positions, not
    // value positions, so they are left out of these charts.
    const usable = bytes ? runs.filter(r => (r.engine || 1) >= 2) : runs;
    const newest = [...usable].sort((a, b) => b.startedAt - a.startedAt).slice(0, POSITIONS_MAX);
    const key = `${seqId}|${mode}|${runs.length}`;
    const cached = positionsCache.get(key);
    // Runs with fewer than 2 digits typed give at most one position.
    const empty = cached && cached.rows ? positionCount(cached.rows) < 2
      : !newest.some(r => (summaryOf(r).typed || summaryOf(r).reached || 0) >= 2);
    if (empty) {
      positionsWant = null;
      showPositionSections(false);
      return;
    }
    showPositionSections(true);
    positionsError(null);
    // Says when the charts count fewer runs than the filter has: only the
    // newest, or (DOOM) not the runs recorded before engine 2. Both sections
    // say it, so that each chart can be read without the other.
    const old = runs.length - usable.length;
    const capped = newest.length < usable.length;
    const based = !old && !capped ? ''
      : `Based on ${capped ? 'the newest ' : ''}${RunInfo.num(newest.length)} of ${RunInfo.num(runs.length)} runs.` +
        (old ? ` ${RunInfo.num(old)} ${old === 1 ? 'run' : 'runs'} recorded by an older version of Pi Checker ${old === 1 ? 'is' : 'are'} left out.` : '');
    for (const note of [els.positionsNote, els.timesNote]) {
      note.hidden = !based;
      note.textContent = based;
    }
    // A new object each time, so a read started for an earlier filter or an
    // earlier load of the runs doesn't draw.
    positionsWant = { key, runs: newest, opts: { untilModeChange: mode !== 'all', bytes } };
    if (positionsNear) showPositions();
  }

  // runCount: how many runs the rows were made from.
  function drawPositions(t, rows, runCount) {
    const count = positionCount(rows);
    if (count < 2) {
      showPositionSections(false);
      return;
    }
    showPositionSections(true);
    // Positions are numbered from 1, as the tiles and the Runs table count
    // them: digit 1 is the first one after the integer part ("3." of π),
    // position 1 is DOOM's first value. DOOM's values are numbers too, so
    // its x-axis is named "position", not "value"; its tooltips also give
    // the value's name in its C source, as the game's keypad hint does
    // (position 1 is rndtable[0]).
    const def = SEQUENCES[seqId];
    const bytes = !!(def && def.bytes);
    const num = RunInfo.num;
    const index = pos => pos + 1;
    const cName = pos => (bytes && def.termRef ? def.termRef(pos + (def.firstTerm || 0)) : '');
    // "digit 37"; "position 4 (rndtable[3])" for DOOM.
    const short = pos => `${axisWord()} ${num(index(pos))}`;
    const name = pos => short(pos) + (cName(pos) ? ` (${cName(pos)})` : '');
    const title = pos => name(pos).replace(/^./, c => c.toUpperCase());
    const valueAt = r => (bytes ? (def.bytes[r.pos] === undefined ? '' : String(def.bytes[r.pos])) : r.digit);
    const labels = rows.map(r => (r.gap ? '…' : String(index(r.pos))));
    // What no run typed: "digit 3", or "the value at position 3" (DOOM).
    const untyped = (from, to) => {
      const at = from === to ? num(index(from)) : `${num(index(from))} to ${num(index(to))}`;
      const names = cName(from) ? ` (${from === to ? cName(from) : `${cName(from)} to ${cName(to)}`})` : '';
      if (!bytes) return `${unit(from === to ? 1 : 2)} ${at}${names}`;
      return `${from === to ? 'the value at position' : 'the values at positions'} ${at}${names}`;
    };
    const runsWord = n => (n === 1 ? 'run' : 'runs');
    const seconds = ms => `${(ms / 1000).toFixed(1)} s`;
    // "Error in 2 of the 38 runs that reached digit 37".
    const errorLine = (r) => {
      const of = `the ${num(r.reached)} ${runsWord(r.reached)} that reached ${short(r.pos)}`;
      if (!r.wrong) return `No ${r.reached === 1 ? 'error' : 'errors'} in ${of}`;
      return `Error in ${r.reached === 1 ? '' : `${num(r.wrong)} of `}${of}`;
    };
    // DOOM measures the time from the separator to a value's first digit.
    // No time is measured for the first key a run typed (nothing was typed
    // before it), the first after a pause (see positionStats), or a position
    // only ever found left out.
    const timeName = bytes ? 'Median time taken to start typing' : 'Median time taken';
    const timeLine = r => (r.pause != null ? `${timeName}: ${seconds(r.pause)}`
      : `Time taken: not measured for ${r.typed ? `the first ${unit()} typed in a run or after a pause` : `a missed ${unit()}`}`);
    // Both charts' tooltips name the position and its value the same way
    // and give both figures, the chart's own first.
    const tip = (i, own) => {
      const r = rows[i];
      if (r.gap) return esc(`No run typed ${untyped(r.from, r.to)}`);
      const v = valueAt(r);
      const lines = own === 'times' ? [timeLine(r), errorLine(r)] : [errorLine(r), timeLine(r)];
      return [`<b>${esc(title(r.pos))}</b>` + (v ? ` is ${esc(v)}` : ''), ...lines.map(esc)].join('<br>');
    };
    // Both open on the first ZOOM_ROWS rows, in row numbers rather than
    // percent, which rounds to nothing for a long run. The mouse wheel or a
    // drag over either chart zooms and pans both, and with more rows than
    // that, so does a slider under the time taken chart.
    const zoom = { startValue: 0, endValue: Math.min(rows.length, ZOOM_ROWS) - 1 };
    const slider = rows.length > ZOOM_ROWS;
    // By default ECharts cancels every touch move over the plot, so a swipe
    // up or down over the chart didn't scroll the page. With
    // preventDefaultMouseMove false, .chart-errors and .chart-times in
    // stats.css (touch-action) decide: up and down scrolls the page,
    // sideways pans the chart.
    const inside = { type: 'inside', ...zoom, preventDefaultMouseMove: false };
    pointerInk = t.ink2;
    const tooltip = own => ({
      ...baseOptions(t).tooltip, trigger: 'axis', formatter: ps => tip(ps[0].dataIndex, own),
      // A dashed line rather than a shaded band, which looked like a grey bar
      // where a position has no error. mirrorPointer draws the same line in
      // the other chart.
      axisPointer: { type: 'line', lineStyle: { color: pointerInk, width: 1, type: POINTER_DASH } },
    });
    const xAxis = () => ({ type: 'category', data: labels, ...axisStyle(t), splitLine: { show: false } });
    const bars = (data, color) => [{ type: 'bar', data, barMaxWidth: 24, itemStyle: { color, borderRadius: [4, 4, 0, 0] } }];
    const [errors, times] = positionCharts();
    // A box that was hidden (after an error) may have changed size.
    errors.resize();
    times.resize();
    mirrored.clear(); // the options below replace the mirrored lines
    const anyError = rows.some(r => !r.gap && r.wrong);
    errors.setOption({
      ...baseOptions(t),
      tooltip: tooltip('errors'),
      grid: { left: GRID_LEFT, right: 16, top: 12, bottom: 4, containLabel: true },
      xAxis: xAxis(),
      yAxis: { type: 'value', minInterval: 1, ...axisStyle(t) },
      dataZoom: [inside],
      series: bars(rows.map(r => (r.gap ? null : r.wrong)), t.wrong),
      // With no error at any position, the plot says so.
      graphic: anyError ? [] : [{
        id: 'none', type: 'text', left: 'center', top: 'middle', silent: true,
        style: { text: `No errors in ${num(runCount)} ${runsWord(runCount)}`, fill: t.ink2, fontStyle: 'italic', fontSize: 14 },
      }],
    }, true);
    times.setOption({
      ...baseOptions(t),
      tooltip: tooltip('times'),
      grid: { left: GRID_LEFT, right: 16, top: 12, bottom: slider ? 34 : 4, containLabel: true },
      xAxis: xAxis(),
      yAxis: { type: 'value', minInterval: 100, ...axisStyle(t), axisLabel: { color: t.ink2, formatter: v => (v / 1000).toFixed(1) } },
      dataZoom: [
        inside,
        // The default handles are white, which doesn't show on the light
        // theme's white surface.
        ...(slider ? [{ type: 'slider', ...zoom, bottom: 4, height: 18, borderColor: t.grid, textStyle: { color: t.ink2 },
          handleStyle: { color: t.surface, borderColor: t.ink2 } }] : []),
      ],
      series: bars(rows.map(r => (r.gap ? null : r.pause)), t.accent),
    }, true);
    linkCharts(errors, times);
    alignGrids();
    const worst = rows.reduce((a, b) => (!b.gap && b.wrong > a.wrong ? b : a), rows[0]);
    els.positions.setAttribute('aria-label', worst.wrong
      ? `Number of runs with an error at each of ${num(count)} ${axisWord(2)}. Most errors at ${name(worst.pos)}: ${num(worst.wrong)} of the ${num(worst.reached)} ${runsWord(worst.reached)} that reached it.`
      : `No errors at any of ${num(count)} ${axisWord(2)}.`);
    const slowest = rows.reduce((a, b) => (!b.gap && b.pause != null && (a.pause == null || b.pause > a.pause) ? b : a), rows[0]);
    const timed = bytes ? `start typing the value at each of ${num(count)} positions` : `type each of ${num(count)} ${axisWord(2)}`;
    els.times.setAttribute('aria-label', slowest.pause != null
      ? `Median time taken to ${timed}. Longest: ${seconds(slowest.pause)} for ${name(slowest.pos)}.`
      : `Time taken: not measured for any of the ${num(count)} ${axisWord(2)}.`);
  }

  // The two charts zoom and point together.
  //
  // Zooming or panning either one moves the other to the same range. Both
  // have the same rows, so the same percentages show the same rows. The
  // range is copied only when the two differ, and not while a copy is under
  // way, so the other chart's own datazoom event ends there.
  //
  // Hovering a position in either one draws the same dashed line at that
  // position in the other (mirrorPointer).
  function zoomRange(c) {
    const model = c.getModel && c.getModel();
    const dz = model && model.getComponent('dataZoom', 0);
    return dz ? dz.getPercentRange() : null;
  }
  let zoomCopying = false;
  function linkCharts(a, b) {
    for (const [from, to] of [[a, b], [b, a]]) {
      from.off('datazoom');
      from.on('datazoom', () => {
        const r = zoomRange(from);
        const s = zoomRange(to);
        if (!zoomCopying && r && s && (Math.abs(r[0] - s[0]) > 1e-6 || Math.abs(r[1] - s[1]) > 1e-6)) {
          zoomCopying = true;
          try {
            to.dispatchAction({ type: 'dataZoom', start: r[0], end: r[1] });
          } finally {
            zoomCopying = false;
          }
        }
        // Zooming changes the y-axes' ranges, and so their labels' widths,
        // and moves the row a mirrored line is at.
        alignGrids();
        for (const [c, row] of mirrored) mirrorPointer(c, row, true);
      });
      // axesInfo is empty when the pointer leaves the chart.
      from.off('updateAxisPointer');
      from.on('updateAxisPointer', (e) => {
        const info = e.axesInfo && e.axesInfo[0];
        mirrorPointer(to, info ? info.value : null);
      });
    }
  }

  // The hovered chart's pointer line, drawn in the other chart at row index
  // `row` (null: none). again: draw it even if it is at that row already
  // (after a zoom or a change in the plot's left edge).
  const POINTER_DASH = [4, 3];
  let pointerInk = null;
  const mirrored = new Map(); // chart -> row its mirrored line is at
  function mirrorPointer(c, row, again = false) {
    const at = mirrored.has(c) ? mirrored.get(c) : null;
    if (at === row && !again) return;
    if (row == null) {
      mirrored.delete(c);
      c.setOption({ graphic: [{ id: 'pointer', $action: 'remove' }] }, { lazyUpdate: true });
      return;
    }
    mirrored.set(c, row);
    const grid = c.getModel().getComponent('grid', 0);
    if (!grid || !grid.coordinateSystem) return;
    const rect = grid.coordinateSystem.getRect();
    const x = c.convertToPixel({ xAxisIndex: 0 }, row);
    c.setOption({
      graphic: [{
        id: 'pointer', type: 'line', silent: true, z: 100,
        // A row zoomed out of view in this chart has no line.
        invisible: !(x >= rect.x - 1 && x <= rect.x + rect.width + 1),
        shape: { x1: x, y1: rect.y, x2: x, y2: rect.y + rect.height },
        style: { stroke: pointerInk, lineWidth: 1, lineDash: POINTER_DASH },
      }],
    }, { lazyUpdate: true });
  }

  // The errors and time taken charts share their x-axis, so position N must
  // be at the same x in both. Their boxes are the same width, one above the
  // other. Each grid makes room for its own y-axis labels (containLabel),
  // and those differ in width ("1" in one, "0.3" in the other), so the grid
  // with the narrower labels is moved right by the difference.
  const GRID_LEFT = 8;
  function alignGrids() {
    const cs = [charts.positions, charts.times];
    const grids = cs.map((c) => {
      const model = c && c.getModel && c.getModel();
      return model && model.getComponent('grid', 0);
    });
    // Not drawn yet, or cleared after an error.
    if (grids.some(g => !g || !g.coordinateSystem)) return;
    const labelWidths = grids.map(g => g.coordinateSystem.getRect().x - g.get('left'));
    const widest = Math.max(...labelWidths);
    cs.forEach((c, i) => {
      const left = GRID_LEFT + widest - labelWidths[i];
      if (Math.abs(left - grids[i].get('left')) > 0.5) c.setOption({ grid: { left } });
    });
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
    els.positionsHeading.textContent = `Errors by ${axisWord()}`;
    els.positionsDesc.textContent = `Number of runs with an error at each ${axisWord()}, out of the runs that reached it.`;
    els.timesHeading.textContent = `Time taken by ${axisWord()}`;
    // DOOM measures the time before each value's first digit.
    els.timesDesc.textContent = RunInfo.isBytes(seqId)
      ? 'Median time taken to start typing each value, in seconds.'
      : `Median time taken to type each ${unit()}, in seconds.`;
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
      showEmpty('No runs recorded.');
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
      alignGrids();
      if (speedEmpty) renderSpeed(t, filtered());
    }, 150);
  });

  // Back to the game on the sequence being looked at. When the user didn't
  // choose a sequence here, the link returns to the game page they came from,
  // on any sequence (see page-links.js): History shows another one when the
  // game's has no runs.
  document.getElementById('back-link').addEventListener('click', (e) => {
    if (seqId) e.currentTarget.href = 'index.html#' + encodeURIComponent(seqId);
    e.currentTarget.toggleAttribute('data-same-sequence', seqChosen);
  });

  // A page kept for Back (in the back/forward cache) is shown again as it
  // was: read the runs again, as a newer game page may have added some.
  window.addEventListener('pageshow', (ev) => {
    if (!ev.persisted) return;
    loadedFor = null;
    (window.PiAccount ? PiAccount.resumed() : Promise.resolve()).then(reload);
  });

  window.PiStats = { reload };
  // Which runs are shown depends on who is signed in.
  (window.PiAccount ? PiAccount.ready : Promise.resolve()).then(reload, reload);
})();
