// Replay page: plays back one stored run (replay.html?id=<run id>) from its
// timeline, drawn with the game's own digit styles. It does not run
// script.js: the timeline records what the display showed (see the
// "Timeline" table in pi-checker-android/DESIGN.md), so the page applies
// those events up to the chosen time and draws the result.
'use strict';

(() => {
  // A gap between timeline events longer than this plays as this long while
  // "Shorten long pauses" is on (the design: "Pauses longer than 2 s are cut
  // to 2 s").
  const SHORT_GAP_MS = 2000;
  // Left/Right arrow keys move this far in run time.
  const SEEK_STEP_MS = 5000;
  // Digits of the sequence shown before a run that skipped ahead, as the
  // game shows them (it shows up to 2,000; a replay only needs a few lines).
  const CONTEXT_DIGITS = 60;
  // The game's default bullet start (DEFAULT_BULLET_START in script.js).
  const DEFAULT_BULLET_START = 60;

  const $ = (id) => document.getElementById(id);
  const piDisplay = $('pi-display');
  const prefixEl = $('prefix');
  const digitsEl = $('user-digits');
  const cursorEl = $('cursor');
  const bodyEl = digitsEl.parentNode;
  const playBtn = $('play-btn');
  const scrubber = $('scrubber');
  const timeNowEl = $('time-now');
  const timeTotalEl = $('time-total');
  const shortenEl = $('shorten');

  const statEls = {
    correct: $('stat-correct'), wrong: $('stat-wrong'), fixed: $('stat-fixed'),
    missed: $('stat-missed'), skipped: $('stat-skipped'), countdown: $('stat-countdown'),
  };

  // ---- The run ----
  let run = null;
  let def = null;            // SEQUENCES entry, or null for an unknown id
  let tl = [];               // run.timeline, without its "p" and "r" events
  let total = 0;             // run time of the last event, ms
  let gs = 0;                // digits per group, 0 when not grouped
  let spaceBoundaries = null;
  let isBullet = false;
  let bulletStart = DEFAULT_BULLET_START;
  // DOOM is scored per value (the characters between separators). From
  // engine 2 a value's characters have the value's index as their position,
  // set once the game has scored the value; engine 1 recorded character
  // indexes there.
  let bytes = false;
  let valuePos = false;

  // ---- The replayed state: the timeline applied up to the playhead ----
  // entries: { char, st, pos, missed } as the timeline describes them.
  let entries = [];
  let applied = 0;           // timeline events applied so far
  let offset = 0;            // seqOffset (skip-ahead starting point)
  let mode = '';
  let budget = DEFAULT_BULLET_START; // bullet seconds, changed by "$" events
  let clockStopAt = null;    // run time the bullet clock stopped (end, or mode change)
  let contextOffset = -1;    // the offset the drawn skip-ahead context was built for

  // ---- Playback ----
  let now = 0;               // run time shown, ms
  let playPos = 0;           // position on the playback timeline (pauses shortened), ms
  let playing = false;
  let dragging = false;
  let speed = 1;
  let shorten = true;
  let playTimes = [];        // playback time of each event, for the current `shorten`
  let lastFrame = 0;
  let frameQueued = false;

  // ---- What is drawn ----
  let drawnFp = [];          // per entry: what its nodes show
  let drawnNodes = [];       // per entry: its DOM nodes
  let drawnEnd = [];         // per entry: display position after it
  let groups = [];           // group <span>s, when grouped
  let pads = [];
  let contextLen = 0;        // display positions taken by the skip-ahead context
  let dirtyFrom = 0;         // first entry that may differ from what is drawn
  let rebuildAll = true;     // the context or prefix changed: redraw everything
  let lastStats = '';

  // ---- Timeline ----

  function resetReplay() {
    entries = [];
    applied = 0;
    offset = run.seqOffset || 0;
    mode = run.mode;
    budget = bulletStart;
    clockStopAt = null;
    dirtyFrom = 0;
    if (offset !== contextOffset) rebuildAll = true;
  }
  function markDirty(i) { if (i < dirtyFrom) dirtyFrom = i; }

  function applyEvent(ev) {
    const t = ev[0];
    switch (ev[1]) {
      case '+':
        entries.push({ char: ev[2], st: ev[3], pos: ev[4], missed: ev[5] || '' });
        markDirty(entries.length - 1);
        break;
      case '=': {
        const e = entries[ev[2]];
        if (!e) break;
        e.st = ev[3];
        e.pos = ev[4];
        e.missed = ev[5] || '';
        markDirty(ev[2]);
        break;
      }
      case '-':
        if (ev[2] < entries.length) {
          entries.length = ev[2];
          markDirty(ev[2]);
        }
        break;
      case 'o':
        offset = ev[2];
        rebuildAll = true;
        break;
      case 'm':
        if (isBullet && mode === 'bullet' && ev[2] !== 'bullet' && clockStopAt === null) clockStopAt = t;
        mode = ev[2];
        break;
      case '$':
        budget = ev[2];
        break;
      case 'e':
        if (clockStopAt === null) clockStopAt = t;
        break;
    }
  }

  // Brings the replayed state to run time t: forward by applying the next
  // events, back by starting over (applying events is cheap; the drawing
  // only redoes the entries that differ). An event shows once the playhead
  // has passed it, so 0:00 shows the display before the first digit; at the
  // end every event shows.
  function applyTo(t) {
    const shows = (ev) => ev[0] < t || t >= total;
    if (applied > 0 && !shows(tl[applied - 1])) resetReplay();
    while (applied < tl.length && shows(tl[applied])) applyEvent(tl[applied++]);
  }

  // ---- Shortened pauses: run time <-> playback time ----

  function buildPlayTimes() {
    playTimes = new Array(tl.length);
    let p = 0;
    for (let i = 0; i < tl.length; i++) {
      if (i > 0) {
        const gap = tl[i][0] - tl[i - 1][0];
        p += shorten ? Math.min(gap, SHORT_GAP_MS) : gap;
      } else {
        p = tl[0][0];
      }
      playTimes[i] = p;
    }
  }

  // The last event index whose time in `times` is <= x, or -1.
  function segmentAt(times, x) {
    let lo = 0, hi = times.length - 1, ans = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (times[mid] <= x) { ans = mid; lo = mid + 1; } else hi = mid - 1;
    }
    return ans;
  }

  const runTimes = () => tl.map(ev => ev[0]);
  let runTimeList = [];

  // A long gap is crossed at an even pace, so the time shown keeps moving
  // through it (faster than real time) instead of jumping at the end.
  function toPlay(t) {
    if (!shorten || !tl.length) return t;
    const i = segmentAt(runTimeList, t);
    if (i < 0) return t;
    if (i >= tl.length - 1) return playTimes[tl.length - 1] + (t - runTimeList[tl.length - 1]);
    const gap = runTimeList[i + 1] - runTimeList[i];
    const pgap = playTimes[i + 1] - playTimes[i];
    return playTimes[i] + (gap ? (t - runTimeList[i]) * pgap / gap : 0);
  }

  function toRun(p) {
    if (!shorten || !tl.length) return p;
    const i = segmentAt(playTimes, p);
    if (i < 0) return p;
    if (i >= tl.length - 1) return runTimeList[tl.length - 1] + (p - playTimes[tl.length - 1]);
    const gap = runTimeList[i + 1] - runTimeList[i];
    const pgap = playTimes[i + 1] - playTimes[i];
    return runTimeList[i] + (pgap ? (p - playTimes[i]) * gap / pgap : 0);
  }

  // ---- Drawing ----

  function setCharText(el, char) {
    if (char === ' ') {
      // A plain space, as the game uses: .space-char gives it its width,
      // and comma lists draw ", " in its place.
      el.classList.add('space-char');
      el.textContent = ' ';
    } else {
      el.textContent = char;
    }
  }

  function fpOf(e) {
    return e.char + '|' + e.st + '|' + e.missed + '|' + (e.pos == null ? '' : e.pos);
  }

  function expectedAt(pos) {
    if (pos == null || !def) return '';
    if (bytes) return valuePos && def.bytes[pos] !== undefined ? String(def.bytes[pos]) : '';
    if (!def.digits) return '';
    const c = def.digits[pos];
    return c === undefined ? '' : c;
  }

  // The nodes for one entry: missed digits found before it (`before` of
  // them), the entry itself, and the gap after a list term (primes).
  function nodesFor(e) {
    const nodes = [];
    const checked = e.st[0] !== 'p';
    if (checked) {
      for (const ch of e.missed) {
        const m = document.createElement('span');
        m.className = 'digit missed-marker';
        setCharText(m, ch);
        m.title = bytes ? 'missed value' : 'missed digit';
        nodes.push(m);
      }
      // A missed DOOM value is a whole value: a separator goes after it.
      if (bytes && e.missed) {
        const sp = document.createElement('span');
        sp.className = 'digit missed-marker';
        setCharText(sp, ' ');
        nodes.push(sp);
      }
    }
    const before = nodes.length;
    const main = document.createElement('span');
    if (!checked) {
      main.className = 'digit pending';
    } else {
      const status = e.st[0] === 'c' ? 'correct' : e.st[0] === 'w' ? 'wrong' : 'pending';
      let cls = 'digit ' + status;
      if (e.st.includes('s')) cls += ' skipped';
      else if (e.st.includes('f') && status === 'correct') cls += ' corrected';
      main.className = cls;
      if (status === 'wrong') {
        const exp = expectedAt(e.pos);
        if (exp) main.title = bytes ? 'expected ' + exp : 'typed ' + e.char + ', expected ' + exp;
      } else if (e.st.includes('s')) {
        main.title = 'skipped';
      }
    }
    setCharText(main, e.char);
    nodes.push(main);
    if (spaceBoundaries && e.pos != null && spaceBoundaries.has(e.pos + 1)) {
      const sp = document.createElement('span');
      sp.className = 'prime-space';
      sp.textContent = ' ';
      nodes.push(sp);
    }
    return { nodes, before };
  }

  function groupFor(pos) {
    const g = Math.floor(pos / gs);
    let wrap = groups[g];
    if (!wrap) {
      wrap = document.createElement('span');
      wrap.className = 'group';
      digitsEl.appendChild(wrap);
      groups[g] = wrap;
    }
    return wrap;
  }

  function place(node, pos) {
    (gs > 0 ? groupFor(pos) : digitsEl).appendChild(node);
  }

  // The digits before a skipped-ahead start: "…" for the digits not shown,
  // then the last few digits before the start, styled as skipped (as the
  // game shows them).
  function buildContext() {
    contextLen = 0;
    contextOffset = offset;
    if (!offset) return;
    const digits = (def && def.digits) || '';
    const ellipsis = (hidden) => {
      const el = document.createElement('span');
      el.className = 'digit skip-ellipsis';
      el.textContent = '0'; // sized like a digit; the "…" is drawn over it
      el.title = 'Digits 1 to ' + RunInfo.num(hidden) + ' are not shown';
      return el;
    };
    if (def && def.naturalSpaces) {
      place(ellipsis(offset), 0);
      const sp = document.createElement('span');
      sp.className = 'prime-space';
      sp.textContent = ' ';
      place(sp, 0);
      contextLen = 1;
      return;
    }
    let start = Math.max(0, offset - CONTEXT_DIGITS);
    if (gs > 0) start = Math.floor(start / gs) * gs;
    if (digits.length < offset) start = offset - 1;
    let pos = 0;
    let p = start;
    if (start > 0) {
      place(ellipsis(start + 1), pos++);
      p++;
    }
    for (; p < offset; p++) {
      const el = document.createElement('span');
      el.className = 'digit correct skipped';
      setCharText(el, digits[p]);
      el.title = 'skipped';
      place(el, pos++);
    }
    contextLen = pos;
  }

  function draw() {
    const n = entries.length;
    let from;
    if (rebuildAll) {
      digitsEl.replaceChildren();
      groups = [];
      pads = [];
      drawnFp = []; drawnNodes = []; drawnEnd = [];
      buildContext();
      rebuildAll = false;
      from = 0;
    } else {
      // Entries before dirtyFrom are unchanged. From there, keep the ones
      // that still show the same thing (after a seek back most do).
      from = Math.min(dirtyFrom, n, drawnFp.length);
      const lim = Math.min(n, drawnFp.length);
      while (from < lim && drawnFp[from] === fpOf(entries[from])) from++;
    }
    dirtyFrom = Infinity;

    for (const p of pads) p.remove();
    pads = [];
    if (cursorEl.parentNode !== bodyEl) bodyEl.appendChild(cursorEl);

    for (let i = drawnNodes.length - 1; i >= from; i--) {
      for (const node of drawnNodes[i]) node.remove();
    }
    drawnNodes.length = drawnFp.length = drawnEnd.length = Math.min(from, drawnNodes.length);

    let pos = from === 0 ? contextLen : drawnEnd[from - 1];
    if (gs > 0) {
      const keep = pos > 0 ? Math.floor((pos - 1) / gs) : -1;
      for (let k = groups.length - 1; k > keep; k--) if (groups[k]) groups[k].remove();
      groups.length = keep + 1;
    }

    for (let i = from; i < n; i++) {
      const e = entries[i];
      const { nodes, before } = nodesFor(e);
      let k = 0;
      for (; k < before; k++) place(nodes[k], pos++);
      const mainPos = pos++;
      place(nodes[k++], mainPos);
      for (; k < nodes.length; k++) place(nodes[k], mainPos); // the gap after a term
      drawnNodes[i] = nodes;
      drawnFp[i] = fpOf(e);
      drawnEnd[i] = pos;
    }

    // A partial last group gets the cursor and spacers that make it as wide
    // as a full group, so it wraps where a full group would (as in the game).
    if (gs > 0 && pos % gs !== 0 && groups[groups.length - 1]) {
      const last = groups[groups.length - 1];
      last.appendChild(cursorEl);
      for (let k = pos % gs; k < gs; k++) {
        const pad = document.createElement('span');
        pad.className = 'group-pad';
        pad.textContent = ' ';
        last.appendChild(pad);
        pads.push(pad);
      }
    }
    cursorEl.classList.toggle('hidden', now >= total);
    piDisplay.scrollTop = piDisplay.scrollHeight;
  }

  // ---- Counts and the clock ----

  // As the game's tiles count them (countStats in script.js): only checked
  // entries; skipped and fixed digits are not counted as correct; digits
  // skipped ahead before the start count as skipped. DOOM counts values, as
  // its tiles do: each value once, from its first character, once the game
  // has scored it.
  function countStats() {
    let correct = 0, wrong = 0, missed = 0, skipped = 0, fixed = 0;
    const count = (st) => {
      if (st[0] === 'c') {
        if (st.includes('f')) fixed += 1;
        else if (st.includes('s')) skipped += 1;
        else correct += 1;
      } else if (st[0] === 'w') {
        wrong += 1;
      }
    };
    if (bytes) {
      for (let i = 0; i < entries.length; i++) {
        const e = entries[i];
        if (e.char === ' ' || (i > 0 && entries[i - 1].char !== ' ')) continue;
        if (valuePos ? e.pos == null : e.st[0] === 'p') continue;
        if (e.missed) missed += 1;
        count(e.st);
      }
    } else {
      for (const e of entries) {
        if (e.st[0] === 'p') continue;
        missed += e.missed.length;
        count(e.st);
      }
    }
    skipped += offset;
    return { correct, wrong, missed, skipped, fixed };
  }

  function bulletLeftSeconds() {
    const clock = clockStopAt !== null ? Math.min(now, clockStopAt) : now;
    return Math.max(0, budget - clock / 1000);
  }

  function updateReadouts() {
    const s = countStats();
    const key = [s.correct, s.wrong, s.fixed, s.missed, s.skipped].join(',');
    if (key !== lastStats) {
      lastStats = key;
      const dash = (v) => (v ? RunInfo.num(v) : '—');
      statEls.correct.textContent = dash(s.correct);
      statEls.wrong.textContent = dash(s.wrong);
      statEls.fixed.textContent = dash(s.fixed);
      statEls.missed.textContent = dash(s.missed);
      statEls.skipped.textContent = dash(s.skipped);
      statEls.fixed.classList.toggle('corrected', s.fixed > 0);
    }
    if (isBullet) {
      const left = bulletLeftSeconds();
      const text = RunInfo.clock(Math.floor(left) * 1000);
      if (statEls.countdown.textContent !== text) statEls.countdown.textContent = text;
      // The game's colours for its countdown: amber in the last minute, red
      // in the last 10 seconds and once the clock has stopped at 0.
      statEls.countdown.classList.toggle('warning', left > 10 && left <= 60);
      statEls.countdown.classList.toggle('danger', left <= 10);
    }
    const nowText = RunInfo.clock(now);
    if (timeNowEl.textContent !== nowText) timeNowEl.textContent = nowText;
    if (!dragging) scrubber.value = String(Math.round(now));
    scrubber.style.setProperty('--progress', total ? (now / total * 100).toFixed(3) + '%' : '0%');
    updatePlayButton();
  }

  function updatePlayButton() {
    const state = playing ? 'pause' : (now >= total ? 'again' : 'play');
    if (playBtn.dataset.state !== state) playBtn.dataset.state = state;
  }

  // ---- Frames ----

  function frame(ts) {
    frameQueued = false;
    if (playing && !dragging) {
      // Capped, so a tab returning from the background doesn't jump ahead.
      const dt = lastFrame ? Math.min(ts - lastFrame, 250) : 0;
      playPos += dt * speed;
      now = Math.min(total, toRun(playPos));
      if (now >= total) {
        now = total;
        playing = false;
      }
      applyTo(now);
    }
    lastFrame = ts;
    if (rebuildAll || dirtyFrom !== Infinity) draw();
    else cursorEl.classList.toggle('hidden', now >= total);
    updateReadouts();
    if (playing) queueFrame();
  }

  function queueFrame() {
    if (frameQueued) return;
    frameQueued = true;
    requestAnimationFrame(frame);
  }

  function seek(t) {
    now = Math.max(0, Math.min(total, t));
    playPos = toPlay(now);
    applyTo(now);
    if (now >= total) playing = false;
    queueFrame();
  }

  function play() {
    if (!total) return;
    if (now >= total) seek(0);
    playing = true;
    lastFrame = 0;
    updatePlayButton();
    queueFrame();
  }

  function pause() {
    playing = false;
    updatePlayButton();
    queueFrame();
  }

  function togglePlay() {
    if (playing) pause(); else play();
  }

  // ---- Display height ----

  // The display is as tall as the run's final digits need (up to a limit
  // set in replay.css), so its height doesn't change while it plays and the
  // controls below it stay put.
  function fitDisplay() {
    const keep = now;
    applyTo(total);
    now = total;
    draw();
    const cs = getComputedStyle(piDisplay);
    const row = piDisplay.querySelector('.pi-row');
    const h = row.offsetHeight + parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom) +
      parseFloat(cs.borderTopWidth) + parseFloat(cs.borderBottomWidth);
    piDisplay.style.setProperty('--fit-height', Math.ceil(h) + 'px');
    now = keep;
    applyTo(now);
    draw();
  }

  // ---- Longer digit strings, for "expected" tooltips and skip-ahead context ----

  function loadLongDigits() {
    if (!def) return;
    const base = (run.seq === 'tau' || def.radix) ? 'pi' : run.seq;
    const bdef = SEQUENCES[base];
    const derive = () => {
      if (run.seq === 'tau') deriveTau();
      if (def.radix) derivePiRadix(run.seq);
    };
    if (!bdef || !bdef.long) { derive(); rebuildAll = true; queueFrame(); return; }
    const s = document.createElement('script');
    s.src = 'long/' + base + '.js';
    s.async = true;
    s.onload = () => {
      const d = window.LONG_DIGITS && window.LONG_DIGITS[base];
      if (typeof d === 'string' && d.length > bdef.digits.length) bdef.digits = d;
      derive();
      rebuildAll = true;
      queueFrame();
    };
    document.head.appendChild(s);
  }

  // ---- The page ----

  // reload: add a Reload button, for errors that reading again may fix.
  function showMissing(text, detail, reload) {
    $('missing-text').textContent = text;
    const d = $('missing-detail');
    d.hidden = !detail;
    d.textContent = detail || '';
    if (reload) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'link-btn';
      b.textContent = 'Reload';
      b.addEventListener('click', () => location.reload());
      d.append(' ', b);
    }
    $('missing').hidden = false;
  }

  // Where the digits on the display start. Runs recorded before a run began
  // at its first digit have seqOffset at the first skip and each later skip
  // as an "o" event; the last one is where the typing started.
  function startOffset() {
    let o = run.seqOffset || 0;
    for (const ev of tl) if (ev[1] === 'o') o = ev[2];
    return o;
  }

  function describeRun() {
    const what = [];
    let name = RunInfo.seqName(run.seq);
    // Lists (primes, continued fraction) count characters, not digits, so
    // the starting digit is only given for digit sequences.
    const start = startOffset();
    if (start > 0 && !(def && def.naturalSpaces)) {
      name += ' from digit ' + RunInfo.num(start + 1);
    }
    what.push(name);
    what.push(RunInfo.modesText(run.seq, runModes()));
    $('run-what').textContent = what.join(' · ');

    const ended = run.end ? 'Ended by: ' + RunInfo.endText(run) : RunInfo.endText(run);
    $('run-when').textContent = 'Started ' + RunInfo.dateText(run) + ', ' + RunInfo.timeText(run) + ' · ' + ended;
  }

  // Every mode the run was played in, from the timeline (runs recorded
  // before run.modes existed have only the timeline). An "m" before anything
  // was typed replaces the starting mode, as History counts such a run
  // (typedMode in stats.js): typed means an added entry ("+") that wasn't
  // skipped or pasted (no "s" in its state). record.js no longer writes
  // such an "m" (see changeMode there).
  function runModes() {
    // The same rule as History's typedMode: a run whose first mode has
    // nothing typed (modeSummary.typed 0) is named by the modes after it.
    // Runs with no modeSummary have no mode change to split.
    const modes = Array.isArray(run.modes) && run.modes.length ? run.modes.slice() : [run.mode];
    if (run.modeSummary && !run.modeSummary.typed && modes.length > 1) modes.shift();
    return modes;
  }

  // Tiles for counts that stay at 0 for the whole run are hidden.
  function chooseTiles() {
    let fixed = false, missed = false, skipped = (run.seqOffset || 0) > 0;
    for (const ev of tl) {
      const st = ev[1] === '+' || ev[1] === '=' ? ev[3] : null;
      if (ev[1] === 'o' && ev[2] > 0) skipped = true;
      if (!st || st[0] === 'p') continue;
      if (st.includes('f')) fixed = true;
      if (st.includes('s')) skipped = true;
      if (ev[5]) missed = true;
    }
    const show = { fixed, missed, skipped, countdown: isBullet };
    let shown = 2;
    for (const tile of document.querySelectorAll('#stats > [data-stat]')) {
      const k = tile.dataset.stat;
      if (k in show) {
        tile.hidden = !show[k];
        if (show[k]) shown++;
      }
    }
    // The game's tile row has 5 columns; a bullet run with every count
    // shown needs 6.
    $('stats').style.setProperty('--tiles', String(Math.max(5, shown)));
  }

  function setup(r) {
    run = r;
    def = SEQUENCES[run.seq] || null;
    // "p" and "r" (paused or away, and back) change nothing on the display.
    // Without them a run that was left ends at its last change.
    tl = (Array.isArray(run.timeline) ? run.timeline : []).filter(ev => ev[1] !== 'p' && ev[1] !== 'r');
    runTimeList = runTimes();
    total = tl.length ? tl[tl.length - 1][0] : 0;
    const settings = run.settings || {};
    const g = parseInt(settings['pi-group-size'], 10);
    gs = (def && def.naturalSpaces) || !(g > 0) ? 0 : g;
    spaceBoundaries = (def && def.spaceBoundaries) || null;
    isBullet = runModes()[0] === 'bullet';
    bytes = !!(def && def.bytes);
    valuePos = bytes && (run.engine || 1) >= 2;
    const bs = parseInt(settings['pi-bullet-start'], 10);
    bulletStart = bs > 0 ? bs : DEFAULT_BULLET_START;

    document.title = 'Replay: ' + RunInfo.seqName(run.seq) + ', ' + RunInfo.modesText(run.seq, runModes()) + ' · Pi Checker';
    describeRun();
    chooseTiles();

    if (def && def.prefixHtml) prefixEl.innerHTML = def.prefixHtml;
    else if (def) prefixEl.textContent = def.prefix ?? (def.integerPart ? def.integerPart + '.' : '');
    piDisplay.classList.toggle('prefix-block', !!(def && def.prefixHtml));
    piDisplay.classList.toggle('grouped', gs > 0);
    piDisplay.classList.toggle('comma-list', !!(def && def.commaList));

    scrubber.max = String(total);
    scrubber.disabled = !total;
    playBtn.disabled = !total;
    timeTotalEl.textContent = RunInfo.clock(total);
    buildPlayTimes();

    $('player').hidden = false;
    // The current time takes as much room as the total, so the scrubber
    // beside it keeps its width as the time grows (9:59 to 10:00).
    timeNowEl.textContent = RunInfo.clock(total);
    timeNowEl.style.minWidth = Math.ceil(timeNowEl.getBoundingClientRect().width) + 'px';
    resetReplay();
    fitDisplay();
    seek(0);
    loadLongDigits();

    // Refit when the display's width changes (rotation, window resize).
    let lastWidth = piDisplay.clientWidth;
    let timer = 0;
    new ResizeObserver(() => {
      const w = piDisplay.clientWidth;
      if (w === lastWidth) return;
      lastWidth = w;
      clearTimeout(timer);
      timer = setTimeout(fitDisplay, 120);
    }).observe(piDisplay);
  }

  // ---- Controls ----

  playBtn.addEventListener('click', togglePlay);

  scrubber.addEventListener('pointerdown', () => { dragging = true; });
  const endDrag = () => {
    if (!dragging) return;
    dragging = false;
    lastFrame = 0;
    queueFrame();
  };
  scrubber.addEventListener('pointerup', endDrag);
  scrubber.addEventListener('pointercancel', endDrag);
  scrubber.addEventListener('change', endDrag);
  scrubber.addEventListener('input', () => seek(Number(scrubber.value)));

  // After a mouse or touch choice, give focus back to the page so the arrow
  // keys seek instead of changing the speed, and Space plays or pauses.
  let pointerChoice = false;
  for (const el of [$('speed'), shortenEl.closest('label')]) {
    el.addEventListener('pointerdown', () => { pointerChoice = true; });
  }
  const releaseFocus = (el) => {
    if (pointerChoice) el.blur();
    pointerChoice = false;
  };

  $('speed').addEventListener('change', (ev) => {
    speed = Number(ev.target.value) || 1;
    releaseFocus(ev.target);
  });

  shortenEl.addEventListener('change', () => {
    shorten = shortenEl.checked;
    buildPlayTimes();
    playPos = toPlay(now);
    releaseFocus(shortenEl);
  });

  document.addEventListener('keydown', (ev) => {
    if (!run || ev.altKey || ev.ctrlKey || ev.metaKey) return;
    const target = ev.target;
    const isRadio = target instanceof HTMLInputElement && target.type === 'radio';
    if (ev.key === ' ') {
      // The focused button and switch handle Space themselves.
      if (target === playBtn || target === shortenEl || target.tagName === 'A') return;
      ev.preventDefault();
      togglePlay();
    } else if (ev.key === 'ArrowLeft' || ev.key === 'ArrowRight') {
      if (isRadio) return; // arrow keys move between the speeds
      ev.preventDefault();
      seek(now + (ev.key === 'ArrowLeft' ? -SEEK_STEP_MS : SEEK_STEP_MS));
    } else if (ev.key === 'Home') {
      ev.preventDefault();
      seek(0);
    } else if (ev.key === 'End') {
      ev.preventDefault();
      seek(total);
    }
  });

  // ---- Load ----

  const id = new URLSearchParams(location.search).get('id');
  if (!id) {
    showMissing('No run chosen.');
    return;
  }
  RunStore.get(id).then((r) => {
    if (!r) {
      showMissing('Run not found on this device.');
      return;
    }
    setup(r);
  }).catch((err) => {
    // RunStore's own messages (code 'blocked' or 'timeout') say what to do;
    // anything else comes from the browser. (A DOMException's code is a
    // number.)
    const text = err && err.message ? err.message : String(err);
    const own = err && typeof err.code === 'string';
    showMissing("Can't open saved runs.", own ? text : 'Browser error: ' + text, true);
  });

  // For tests and debugging.
  window.PiReplay = {
    get now() { return now; },
    get total() { return total; },
    get playing() { return playing; },
    seek(t) { seek(t); },
  };
})();
