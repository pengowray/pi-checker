// History page: bests, charts and the list of runs stored on this device
// (runstore.js), for one sequence at a time.
'use strict';

(() => {
  const { MODES, END_LABEL } = RunInfo;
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

  // ---- Runs ----
  function owner() {
    return (window.PiAccount && PiAccount.userId()) || null;
  }

  async function load() {
    let runs = [];
    try {
      runs = await RunStore.all();
    } catch (err) {
      showEmpty(`Couldn't read the runs on this device: ${err.message}`);
      return;
    }
    const me = owner();
    allRuns = runs.filter(r => r.summary && (r.owner || null) === me);
    render();
  }

  function showEmpty(text) {
    els.filters.hidden = true;
    els.content.hidden = true;
    els.empty.hidden = false;
    els.empty.textContent = text;
  }

  function runsOf(seq) {
    return allRuns.filter(r => r.seq === seq);
  }

  function filtered() {
    return runsOf(seqId).filter(r => mode === 'all' || r.mode === mode);
  }

  // ---- Filters ----
  function buildFilters() {
    const counts = new Map();
    for (const r of allRuns) counts.set(r.seq, (counts.get(r.seq) || 0) + 1);
    // Sequences in the game's own order.
    const ids = Object.keys(SEQUENCES).filter(id => counts.has(id));
    for (const id of counts.keys()) if (!ids.includes(id)) ids.push(id);

    const fromHash = decodeURIComponent(location.hash.slice(1));
    if (!seqId) {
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
      a.textContent = `Replay: ${RunInfo.modeName(run.seq, run.mode)}, ${RunInfo.dateText(run)}`;
      div.append(a);
    }
    return div;
  }

  function renderTiles(runs) {
    const far = best(runs, r => r.summary.reached);
    const streak = best(runs, r => r.summary.bestStreak);
    const fast = best(runs, r => RunInfo.speed(r));
    const totalMs = runs.reduce((a, r) => a + (r.summary.activeMs || 0), 0);
    els.tiles.replaceChildren(
      tile('Furthest digit', far && RunInfo.num(far.v), far ? '' : 'No correct digits yet', far && far.r),
      tile('Longest streak', streak && RunInfo.num(streak.v), streak ? 'correct in a row' : 'No correct digits yet', streak && streak.r),
      tile('Fastest', fast && Math.round(fast.v), fast ? 'correct digits/min' : 'No run with 10 or more correct digits yet', fast && fast.r),
      tile('Time played', RunInfo.duration(totalMs), '', null, `${RunInfo.num(runs.length)} ${runs.length === 1 ? 'run' : 'runs'}`),
    );
  }

  // ---- Charts ----
  function tooltipForRun(r) {
    const s = r.summary;
    const speed = RunInfo.speed(r);
    return [
      `<b>Started ${RunInfo.dateText(r)} ${RunInfo.timeText(r)}</b>`,
      `${RunInfo.modeName(r.seq, r.mode)}. Ended: ${(END_LABEL[r.end] || r.end || '').toLowerCase()}`,
      `Furthest digit: ${RunInfo.num(s.reached)}`,
      `Correct: ${RunInfo.num(s.correct)}, wrong: ${RunInfo.num(s.wrong)}`,
      `Time: ${RunInfo.clock(s.activeMs)}` + (speed ? `, ${Math.round(speed)} correct digits/min` : ''),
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
      top = Math.max(top, r.summary.reached);
      return [r.startedAt, top];
    });
    const series = modeSeries(t, runs, r => r.summary.reached);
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
      grid: { left: 8, right: 16, top: 40, bottom: 8, containLabel: true },
      tooltip: { ...baseOptions(t).tooltip, trigger: 'item', formatter: p => tooltipForRun(p.data.run) },
      xAxis: timeAxis(t),
      yAxis: { type: 'value', minInterval: 1, ...axisStyle(t) },
      series,
    }, true);
    onRunClick(c);
    els.progress.setAttribute('aria-label',
      `Furthest digit in each of ${runs.length} runs over time. Best: ${RunInfo.num(top)}.`);
  }

  function renderSpeed(t, runs) {
    const c = chart('speed', els.speed);
    const withSpeed = runs.filter(r => RunInfo.speed(r) != null);
    c.setOption({
      ...baseOptions(t),
      legend: { top: 0, textStyle: { color: t.ink2 }, itemGap: 14 },
      grid: { left: 8, right: 16, top: 40, bottom: 8, containLabel: true },
      tooltip: { ...baseOptions(t).tooltip, trigger: 'item', formatter: p => tooltipForRun(p.data.run) },
      xAxis: timeAxis(t),
      yAxis: { type: 'value', ...axisStyle(t), axisLabel: { color: t.ink2, formatter: v => Math.round(v) } },
      series: modeSeries(t, withSpeed, r => RunInfo.speed(r)),
      graphic: withSpeed.length ? [] : [{
        type: 'text', left: 'center', top: 'middle',
        style: { text: 'No run with 10 or more correct digits yet', fill: t.ink2, fontStyle: 'italic', fontSize: 14 },
      }],
    }, true);
    onRunClick(c);
    els.speed.setAttribute('aria-label', `Correct digits per minute in ${withSpeed.length} runs over time.`);
  }

  function renderDays(t) {
    // Every sequence counts towards days practised; the mode filter applies.
    const minutes = new Map();
    for (const r of allRuns) {
      if (mode !== 'all' && r.mode !== mode) continue;
      const k = RunInfo.dayKey(r);
      minutes.set(k, (minutes.get(k) || 0) + (r.summary.activeMs || 0) / 60000);
    }
    const today = new Date();
    const end = today.toISOString().slice(0, 10);
    const start = new Date(today.getTime() - 26 * 7 * 86400000).toISOString().slice(0, 10);
    const data = [...minutes].filter(([k]) => k >= start).map(([k, m]) => [k, Math.max(1, Math.round(m))]);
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

  // From the timelines: for each digit position, how many runs reached it,
  // how many had a wrong digit there, the median pause before it was typed,
  // and the correct digit.
  function positionStats(runs) {
    const reachedBy = [];
    const wrongIn = [];
    const pauses = [];
    const digit = [];
    for (const r of runs) {
      const seen = new Set();
      const wrong = new Set();
      const chars = []; // the entries' characters, by index, as the timeline goes
      let lastAdd = null;
      for (const ev of r.timeline || []) {
        const kind = ev[1];
        if (kind === '-') { chars.length = ev[2]; continue; }
        if (kind !== '+' && kind !== '=') continue;
        // '+': [t, '+', char, state, pos]; '=': [t, '=', index, state, pos]
        const code = ev[3];
        const pos = ev[4];
        let char;
        if (kind === '+') {
          char = ev[2];
          chars.push(char);
          const gap = lastAdd === null ? null : ev[0] - lastAdd;
          lastAdd = ev[0];
          if (pos != null && gap != null && !code.includes('s')) (pauses[pos] = pauses[pos] || []).push(gap);
        } else {
          char = chars[ev[2]];
        }
        if (pos == null || code.includes('s')) continue;
        if (code[0] === 'c') digit[pos] = char;
        seen.add(pos);
        if (code[0] === 'w') wrong.add(pos);
      }
      for (const p of seen) reachedBy[p] = (reachedBy[p] || 0) + 1;
      for (const p of wrong) wrongIn[p] = (wrongIn[p] || 0) + 1;
    }
    const n = reachedBy.length;
    const median = a => {
      if (!a || !a.length) return null;
      const s = [...a].sort((x, y) => x - y);
      const mid = s.length >> 1;
      return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
    };
    const rows = [];
    for (let p = 0; p < n; p++) {
      rows.push({ pos: p, reached: reachedBy[p] || 0, wrong: wrongIn[p] || 0, pause: median(pauses[p]), digit: digit[p] });
    }
    return rows;
  }

  function renderPositions(t, runs) {
    const rows = positionStats(runs);
    if (rows.length < 2) {
      els.positionsSection.hidden = true;
      return;
    }
    els.positionsSection.hidden = false;
    const labels = rows.map(r => r.pos + 1);
    const tip = p => {
      const r = rows[p.dataIndex];
      const name = `digit ${RunInfo.num(r.pos + 1)}`;
      const lines = [`<b>Digit ${RunInfo.num(r.pos + 1)}</b>` + (r.digit ? `: ${r.digit}` : '')];
      lines.push(`Wrong in ${r.wrong} of ${r.reached} ${r.reached === 1 ? 'run' : 'runs'} that got this far`);
      if (r.pause != null) lines.push(`Median pause before ${name}: ${(r.pause / 1000).toFixed(1)} s`);
      return lines.join('<br>');
    };
    const zoomEnd = rows.length > 200 ? Math.round(200 / rows.length * 100) : 100;
    const c = chart('positions', els.positions);
    c.setOption({
      ...baseOptions(t),
      tooltip: { ...baseOptions(t).tooltip, trigger: 'axis', axisPointer: { type: 'shadow' }, formatter: ps => tip(ps[0]) },
      axisPointer: { link: [{ xAxisIndex: 'all' }] },
      title: [
        { text: 'Runs with a wrong digit at each position', left: 0, top: 0, textStyle: { color: t.ink2, fontSize: 13, fontWeight: 'normal' } },
        { text: 'Median pause before each digit (seconds)', left: 0, top: '50%', textStyle: { color: t.ink2, fontSize: 13, fontWeight: 'normal' } },
      ],
      grid: [
        { left: 8, right: 16, top: 28, height: '32%', containLabel: true },
        { left: 8, right: 16, top: '58%', height: '28%', containLabel: true },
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
        { type: 'inside', xAxisIndex: [0, 1], start: 0, end: zoomEnd },
        { type: 'slider', xAxisIndex: [0, 1], start: 0, end: zoomEnd, bottom: 4, height: 18,
          borderColor: t.grid, textStyle: { color: t.ink2 } },
      ],
      series: [
        { type: 'bar', xAxisIndex: 0, yAxisIndex: 0, data: rows.map(r => r.wrong), barMaxWidth: 24,
          itemStyle: { color: t.wrong, borderRadius: [4, 4, 0, 0] } },
        { type: 'bar', xAxisIndex: 1, yAxisIndex: 1, data: rows.map(r => r.pause), barMaxWidth: 24,
          itemStyle: { color: t.accent, borderRadius: [4, 4, 0, 0] } },
      ],
    }, true);
    const worst = rows.reduce((a, b) => (b.wrong > a.wrong ? b : a), rows[0]);
    els.positions.setAttribute('aria-label', worst.wrong
      ? `Wrong digits and pauses at each of ${rows.length} digits. Most mistakes at digit ${worst.pos + 1}: ${worst.wrong}.`
      : `Pauses at each of ${rows.length} digits. No wrong digits.`);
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
      const s = r.summary;
      const tr = document.createElement('tr');
      const when = document.createElement('td');
      when.className = 'when';
      when.innerHTML = `${RunInfo.dateText(r)}<br><span class="muted">${RunInfo.timeText(r)}</span>`;
      const replay = document.createElement('td');
      const a = document.createElement('a');
      a.href = 'replay.html?id=' + encodeURIComponent(r.id);
      a.textContent = 'Replay';
      replay.append(a);
      tr.append(
        when,
        cell(RunInfo.modeName(r.seq, r.mode)),
        cell(RunInfo.num(s.reached), 'n num'),
        cell(RunInfo.num(s.correct), 'n num wide'),
        cell(RunInfo.num(s.wrong), 'n num wide'),
        cell(RunInfo.clock(s.activeMs), 'n num'),
        cell(END_LABEL[r.end] || r.end || '', 'wide'),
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
  function renderContent() {
    const runs = filtered();
    const t = theme();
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
      renderDays(theme());
      for (const c of Object.values(charts)) c.resize();
    }, 150);
  });

  // Back to the game on the sequence being looked at.
  document.getElementById('back-link').addEventListener('click', (e) => {
    if (seqId) e.currentTarget.href = 'index.html#' + encodeURIComponent(seqId);
  });

  window.PiStats = { reload: load };
  // Which runs are shown depends on who is signed in.
  (window.PiAccount ? PiAccount.ready : Promise.resolve()).then(load, load);
})();
