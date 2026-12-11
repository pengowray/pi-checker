// Sequence definitions (SEQUENCES, deriveTau, the setup generators) live in
// sequence-defs.js, loaded just before this file.

// ---- Constants ----
// Sprint uses per-digit auto-check at SPRINT_PER_DIGIT_SECONDS
// (defined below). Hardcore and Bullet are instant (0) — bullet's
// scoring needs the digit's correct/wrong status resolved immediately
// so the budget reflects each keystroke.
const MODE_FIXED_DELAY = { sprint: 30, hardcore: 0, bullet: 0 };
const DEFAULT_PRACTICE_DELAY = 5;
const DEFAULT_GROUP_SIZE = 0;
const DEFAULT_SEQUENCE = 'pi';
const MANUAL_DELAY = 31; // slider sentinel: no auto-check; user presses Check/Enter
const SPRINT_LIMIT_SECONDS = 15 * 60;
// Delayed checking (practice): when off, every digit is judged instantly; when
// on, the auto-check delay / timing / max-unchecked controls apply and digits
// stay editable until checked. Manual checking (Enter / Check) is a separate
// practice toggle. Delayed checking is opt-in; instant checking is the default.
const DEFAULT_DELAYED_CHECKING = false;
const DEFAULT_ALLOW_MANUAL_CHECK = true;

const STORAGE_KEYS = {
  theme: 'pi-theme',
  practiceDelay: 'pi-practice-delay',
  groupSize: 'pi-group-size',
  keypadFlip: 'pi-keypad-flip',
  practiceAutoCheckStyle: 'pi-practice-autocheck-style',
  delayedChecking: 'pi-delayed-checking',
  allowManualCheck: 'pi-allow-manual-check',
  motionMode: 'pi-motion-mode',
  preZenMotion: 'pi-pre-zen-motion',
  hideKeypad: 'pi-hide-keypad',
  practiceLookahead: 'pi-practice-lookahead',
  bulletStart: 'pi-bullet-start',
  bulletBonus: 'pi-bullet-bonus',
  bulletPenalty: 'pi-bullet-penalty',
};

const DEFAULT_KEYPAD_FLIP = false;
const DEFAULT_PRACTICE_DISPLAY = 'annotations';
const DEFAULT_AUTOCHECK_STYLE = 'per-digit'; // per-digit | on-idle
// Motion-reduction levels. 'medium' is the default; 'low' is auto-picked
// when the browser advertises prefers-reduced-motion. 'high' restores the
// blinking cursor and per-digit auto-fill animation.
function defaultMotionMode() {
  try {
    if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      return 'low';
    }
  } catch (e) { /* matchMedia missing — fall through */ }
  return 'medium';
}
// Sprint mode: each digit auto-checks after this many seconds, OR
// when SPRINT_LOOKAHEAD newer digits stack up behind it (whichever
// fires first). Keep this in sync with MODE_FIXED_DELAY.sprint.
const SPRINT_PER_DIGIT_SECONDS = 30;
const SPRINT_LOOKAHEAD = 10;
// Practice-mode lookahead default: max 2 pending entries before the oldest
// auto-checks. -1 means "∞ / off" (the per-digit / on-idle timer is the only
// trigger). Valid values: -1 (off) or 1..20.
const DEFAULT_PRACTICE_LOOKAHEAD = 2;
// Slider position that represents the ∞/off state (one past the numeric max of 20).
const PRACTICE_LOOKAHEAD_OFF_SLIDER = 21;
// Bullet defaults: 60s starting bank, +5s per correct, -30s per wrong.
const DEFAULT_BULLET_START = 60;
const DEFAULT_BULLET_BONUS = 5;
const DEFAULT_BULLET_PENALTY = 30;

const state = {
  sequenceId: 'pi',
  digits: SEQUENCES.pi.digits,
  integerPart: SEQUENCES.pi.integerPart,
  alphabet: SEQUENCES.pi.alphabet,
  keypadType: SEQUENCES.pi.keypadType,
  acceptAny: !!SEQUENCES.pi.acceptAny, // <3 mode: every typed digit counts as correct
  commaIsSpace: !!SEQUENCES.pi.commaIsSpace, // typed comma recorded as a space
  integerCharsConsumed: 0, // how many leading integer-part chars the user has typed
  // Skipping ahead before the first typed digit moves the starting point
  // instead of adding skipped entries: state.digits is the sequence from
  // seqOffset on, so entry positions stay relative to it (see skipAhead).
  seqOffset: 0,
  skipAheadFade: null, // { from, at }: positions revealed by the last skip, to fade in
  mode: 'hardcore',
  autoCheckSeconds: 0,
  practiceDelay: DEFAULT_PRACTICE_DELAY, // remember user's choice for practice mode
  // Each entry: { char, t, skipped, checked, status, expected, missedBefore }
  entries: [],
  startTime: null,
  autoCheckTimer: null,
  gameLocked: false,
  sprintEnded: false,
  sprintFrozenAt: 0,
  hardcoreFailed: false,
  hardcoreFrozenAt: 0,
  practicePaused: false,
  // The practice clock, in seconds, while it is stopped (practice is paused,
  // or the page is hidden); null while it runs.
  practiceStoppedAt: null,
  // Finite-sequence completion (e.g. the emergency number): once the final
  // digit is entered correctly the run is over — clock frozen at
  // completeFrozenAt, input locked (see isInputLocked / maybeCompleteFinite).
  sequenceComplete: false,
  completeFrozenAt: 0,
  erasedErrors: 0,
  erasedPreCheck: 0, // wrong digits erased before they were checked; not displayed yet
  // Pi seqIdx positions where a wrong digit was erased. When a digit is later
  // typed that lands at the same position with a positional (non-skip) correct
  // match, we mark it as "corrected" in practice mode.
  correctedPositions: new Set(),
  groupSize: 0,
  keypadFlipped: DEFAULT_KEYPAD_FLIP,
  practiceDisplay: DEFAULT_PRACTICE_DISPLAY,
  practiceAutoCheckStyle: DEFAULT_AUTOCHECK_STYLE,
  // Practice-only: master switch for delayed (vs instant) checking, and
  // whether Enter / Check can force-reveal pending digits. Forced per mode
  // for sprint/hardcore/bullet (see delayedCheckingState / manualCheckState).
  delayedChecking: DEFAULT_DELAYED_CHECKING,
  allowManualCheck: DEFAULT_ALLOW_MANUAL_CHECK,
  compTimerHidden: false,
  elapsedDimmed: false,
  motionMode: defaultMotionMode(),
  preZenMotion: null,
  hideKeypad: false,
  // Practice-mode lookahead: when N > 0, the oldest pending entry auto-
  // checks once N newer pending entries have stacked behind it. Combines
  // with per-digit / on-idle / manual — whichever fires first wins.
  practiceLookahead: DEFAULT_PRACTICE_LOOKAHEAD,
  // Bullet mode: chess-clock style countdown with bonus/penalty.
  bulletStartSeconds: DEFAULT_BULLET_START,
  bulletBonusSeconds: DEFAULT_BULLET_BONUS,
  bulletPenaltySeconds: DEFAULT_BULLET_PENALTY,
  bulletBudget: DEFAULT_BULLET_START, // current time bank
  bulletGameOver: false,
  bulletEndReason: null, // 'timeout' (budget hit 0) or 'stopped' (user-pressed Stop)
  bulletFrozenAt: 0, // elapsed seconds at game over
  bulletBankChangedAt: 0, // elapsed seconds at the last bonus, penalty or refund
  // Pi positions that have ever received a penalty in this run. Persists
  // across backspace+retype so the same position can't be penalised more
  // than once, even if the user erases the wrong digit and types another
  // wrong one there.
  bulletPenalizedPositions: new Set(),
  // Highest pi-position-index that has ever been scored (bonus or
  // penalty) in this run. Any position ≤ this is "behind us" and can't
  // score on a fresh entry — closes the type-then-backspace-then-retype
  // exploit (each retype would otherwise re-bonus the same position).
  // The per-entry refund path still fires for missed-detection rescoring
  // because that's gated on e.bulletPenalized, not position.
  bulletMaxScoredPos: -1,
  // Undo/redo: each op records the text inserted and the entries.length
  // snapshot before it was applied. Undo replays backspace down to that
  // snapshot so bookkeeping (correctedPositions, erasedErrors, bullet
  // penalty locks) fires the same way as a manual delete. Redo re-runs
  // inputDigit/inputPaste so re-typed digits are scored fresh.
  undoStack: [],
  redoStack: [],
};

// True while undo() or redo() is replaying an op — suppresses the
// undo-stack trim and redo-stack clear inside backspace / inputDigit /
// inputPaste so the replay can mutate entries without wiping history.
let isApplyingHistory = false;

// In-memory only (not persisted): the last "Skip N" value the user entered.
let lastSkipAmount = 50;

// ---- DOM refs ----
const userDigitsEl = document.getElementById('user-digits');
const piDisplayEl = document.getElementById('pi-display');
const prefixEl = document.getElementById('prefix');
const appTitleEl = document.getElementById('app-title');
const sequenceSelect = document.getElementById('sequence');
// The dropdown lists the sequences in SEQUENCES order, except hidden ones.
// The pi-base sequences share one entry, after π in hex, plus a base picker.
const PI_BASE_OPTION = 'pi-base';
for (const [id, def] of Object.entries(SEQUENCES)) {
  if (!def.hidden) sequenceSelect.add(new Option(def.label, id));
  if (id === 'pi-hex') sequenceSelect.add(new Option('π in another base…', PI_BASE_OPTION));
}
const piBaseSetting = document.getElementById('pi-base-setting');
const piBaseSelect = document.getElementById('pi-base');
for (const group of PI_BASE_PICKER) {
  const optgroup = document.createElement('optgroup');
  optgroup.label = group.label;
  for (const id of group.ids) optgroup.appendChild(new Option(SEQUENCES[id].pickerLabel, id));
  piBaseSelect.appendChild(optgroup);
}

// The dropdown value that shows a sequence (the shared entry for pi-base).
function dropdownValueFor(id) {
  return SEQUENCES[id] && SEQUENCES[id].inPicker ? PI_BASE_OPTION : id;
}
const sequenceDigitsHintEl = document.getElementById('sequence-digits-hint');
const autoSecondsInput = document.getElementById('auto-seconds');
const autoSecondsLabel = document.getElementById('auto-seconds-label');
const groupSizeSelect = document.getElementById('group-size');
const modeInputs = document.querySelectorAll('input[name="mode"]');
const themeToggle = document.getElementById('theme-toggle');
const settingsToggle = document.getElementById('settings-toggle');
const settingsModal = document.getElementById('settings-modal');
const resetBtn = document.getElementById('reset-btn');
const newAttemptBtn = document.getElementById('new-attempt-btn');
const practiceSwitch = document.getElementById('practice-switch');
const practiceSwitchLabel = document.getElementById('practice-switch-label');
const practiceSwitchState = document.getElementById('practice-switch-state');
const practiceStats = document.querySelectorAll('.practice-stat');
const stopBtn = document.getElementById('stop-btn');
const continueBtn = document.getElementById('continue-btn');
const keypadDecimal = document.getElementById('keypad-decimal');
const keypadHex = document.getElementById('keypad-hex');
const allDigitBtns = document.querySelectorAll('.key[data-digit]');
const allCheckBtns = document.querySelectorAll('[data-action="check"]');
const allBackBtns = document.querySelectorAll('[data-action="back"]');
const modeHint = document.getElementById('mode-hint');
const modeBadge = document.getElementById('mode-badge');
const compTimerEl = document.getElementById('comp-timer');
const keypadHintEl = document.getElementById('keypad-hint');
const themeInputs = document.querySelectorAll('input[name="theme"]');
const keypadFlipInputs = document.querySelectorAll('input[name="keypad-flip"]');
const autoCheckStyleInputs = document.querySelectorAll('input[name="autocheck-style"]');
const autoCheckStyleSetting = document.getElementById('autocheck-style-setting');
const autoDelaySetting = document.getElementById('auto-delay-setting');
const delayedCheckingInputs = document.querySelectorAll('input[name="delayed-checking"]');
const allowManualInputs = document.querySelectorAll('input[name="allow-manual"]');
const allowManualSetting = document.getElementById('allow-manual-setting');
const resetBtns = document.querySelectorAll('.setting-reset');
const skippedTile = document.getElementById('stat-skipped-tile');
const skipModal = document.getElementById('skip-modal');
const skipConfirmBtn = document.getElementById('skip-confirm');
const skipConfirmCountEl = document.getElementById('skip-confirm-count');
const skipCountInput = document.getElementById('skip-count');
const skipResultEl = document.getElementById('skip-result');
const skipPresetBtns = document.querySelectorAll('.skip-preset');
const missedTile = document.getElementById('stat-missed-tile');
const missedModal = document.getElementById('missed-modal');
const motionModeInputs = document.querySelectorAll('input[name="motion-mode"]');
const motionHint = document.getElementById('motion-hint');
// One description per motion level — only the selected level's hint is shown.
const MOTION_HINTS = {
  zen: 'Greyscale, minimal interface. Counters only shown when paused or when the run ends (Esc to exit).',
  low: 'Solid cursor, no animated indicators. Timer hidden in practice.',
  medium: 'Subtle check button, last-digit indicator on check.',
  high: 'Blinking cursor and per-digit auto-fill animation.',
};
const hideKeypadInputs = document.querySelectorAll('input[name="hide-keypad"]');
const practiceLookaheadInput = document.getElementById('practice-lookahead');
const practiceLookaheadSetting = document.getElementById('practice-lookahead-setting');
const cursorEl = document.getElementById('cursor');
const zenExitBtn = document.getElementById('zen-exit');
const mobileInputEl = document.getElementById('mobile-input');
const bulletSettingsEl = document.getElementById('bullet-settings');
const bulletStartInput = document.getElementById('bullet-start');
const bulletBonusInput = document.getElementById('bullet-bonus');
const bulletPenaltyInput = document.getElementById('bullet-penalty');
const correctTile = document.getElementById('stat-correct-tile');
const bulletScoreModal = document.getElementById('bullet-score-modal');

const statCorrect = document.getElementById('stat-correct');
const statWrong = document.getElementById('stat-wrong');
const statMissed = document.getElementById('stat-missed');
const statSkipped = document.getElementById('stat-skipped');
const statFixed = document.getElementById('stat-fixed');
const statTime = document.getElementById('stat-time');

// ---- Theme ----
function initTheme() {
  const saved = localStorage.getItem(STORAGE_KEYS.theme);
  const prefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
  const theme = saved || (prefersDark ? 'dark' : 'light');
  // Only persist when the user explicitly chose; otherwise we'd freeze the
  // first-detected system preference and ignore later OS theme changes.
  setTheme(theme, !!saved);
}
function setTheme(theme, persist = true) {
  document.documentElement.setAttribute('data-theme', theme);
  themeToggle.textContent = theme === 'dark' ? '☀️' : '\u{1F319}';
  themeInputs.forEach(input => { input.checked = input.value === theme; });
  if (persist) localStorage.setItem(STORAGE_KEYS.theme, theme);
}
themeToggle.addEventListener('click', () => {
  const current = document.documentElement.getAttribute('data-theme');
  setTheme(current === 'dark' ? 'light' : 'dark');
});
themeInputs.forEach(input => {
  input.addEventListener('change', () => {
    if (input.checked) setTheme(input.value);
  });
});
initTheme();

// ---- Motion mode (high/medium/low/zen) ----
function applyMotionMode(mode, persist = true) {
  if (mode !== 'high' && mode !== 'medium' && mode !== 'low' && mode !== 'zen') {
    mode = defaultMotionMode();
  }
  // Save the previous motion when entering zen so Esc / corner-× can
  // restore it. If the user reloads in zen, we'd lose the previous
  // mode, so persist preZenMotion too.
  if (mode === 'zen' && state.motionMode !== 'zen') {
    state.preZenMotion = state.motionMode;
    try { localStorage.setItem(STORAGE_KEYS.preZenMotion, state.motionMode); } catch (e) {}
  }
  state.motionMode = mode;
  document.documentElement.setAttribute('data-motion', mode);
  if (motionHint) motionHint.textContent = MOTION_HINTS[mode];
  motionModeInputs.forEach(input => { input.checked = input.value === mode; });
  if (persist) localStorage.setItem(STORAGE_KEYS.motionMode, mode);
  // Low-mode practice starts with the elapsed timer dimmed; users can
  // click to reveal. Other transitions don't auto-toggle dimming.
  state.elapsedDimmed = (mode === 'low' && state.mode === 'practice');
}

function exitZenMode() {
  if (state.motionMode !== 'zen') return;
  const restore = state.preZenMotion || defaultMotionMode();
  applyMotionMode(restore);
  updateResetVisibility();
  render();
}
motionModeInputs.forEach(input => {
  input.addEventListener('change', () => {
    if (!input.checked) return;
    applyMotionMode(input.value);
    updateResetVisibility();
    render();
  });
});

// ---- Hide keypad ----
function applyHideKeypad(hide, persist = true) {
  state.hideKeypad = !!hide;
  document.documentElement.setAttribute('data-keypad', hide ? 'hidden' : 'shown');
  hideKeypadInputs.forEach(input => { input.checked = input.value === (hide ? 'hide' : 'show'); });
  if (persist) localStorage.setItem(STORAGE_KEYS.hideKeypad, hide ? '1' : '0');
}
hideKeypadInputs.forEach(input => {
  input.addEventListener('change', () => {
    if (!input.checked) return;
    applyHideKeypad(input.value === 'hide');
    updateResetVisibility();
    // updateUI applies the .user-hidden class to the keypads; without
    // this the toggle change wouldn't visually hide the keypad until
    // the next render (e.g. the user typing a digit).
    updateUI();
  });
});

// ---- Bullet timing settings ----
function applyBulletInputs(persist = true) {
  const s = parseInt(bulletStartInput.value, 10);
  const b = parseInt(bulletBonusInput.value, 10);
  const p = parseInt(bulletPenaltyInput.value, 10);
  if (!isNaN(s) && s >= 5 && s <= 3600) state.bulletStartSeconds = s;
  if (!isNaN(b) && b >= 0 && b <= 60) state.bulletBonusSeconds = b;
  if (!isNaN(p) && p >= 0 && p <= 120) state.bulletPenaltySeconds = p;
  if (persist) {
    localStorage.setItem(STORAGE_KEYS.bulletStart, String(state.bulletStartSeconds));
    localStorage.setItem(STORAGE_KEYS.bulletBonus, String(state.bulletBonusSeconds));
    localStorage.setItem(STORAGE_KEYS.bulletPenalty, String(state.bulletPenaltySeconds));
  }
  // Reflect the new start into the live budget when the player hasn't
  // begun typing yet — otherwise mid-run changes would feel cheaty.
  if (state.mode === 'bullet' && state.startTime === null) {
    state.bulletBudget = state.bulletStartSeconds;
  }
  updateModeHint();
  updateModeBadge();
  updateResetVisibility();
}
[bulletStartInput, bulletBonusInput, bulletPenaltyInput].forEach(input => {
  if (!input) return;
  input.addEventListener('input', () => applyBulletInputs(true));
});

// ---- Practice lookahead slider ----
// Slider goes 1..20 then PRACTICE_LOOKAHEAD_OFF_SLIDER (=21) for ∞/off.
// State stores 1..20 or -1 (off). 0 is not used.
function lookaheadStateToSlider(v) {
  return (v >= 1 && v <= 20) ? v : PRACTICE_LOOKAHEAD_OFF_SLIDER;
}
practiceLookaheadInput.addEventListener('input', () => {
  const raw = parseInt(practiceLookaheadInput.value, 10);
  const v = (isNaN(raw) || raw >= PRACTICE_LOOKAHEAD_OFF_SLIDER) ? -1 : raw;
  state.practiceLookahead = v;
  localStorage.setItem(STORAGE_KEYS.practiceLookahead, String(v));
  renderLookaheadLabel();
  updateModeBadge();
  updateResetVisibility();
  // A lower limit may now mean older pending entries should fire.
  checkLookaheadAutoCheck();
});

function renderLookaheadLabel() {
  const v = state.practiceLookahead | 0;
  const labelEl = document.getElementById('practice-lookahead-label');
  if (labelEl) {
    labelEl.textContent = v >= 1 ? (v + ' digit' + (v === 1 ? '' : 's')) : '∞';
  }
}

// ---- Keypad flip (phone vs numpad) ----
function applyKeypadFlip(flipped) {
  state.keypadFlipped = !!flipped;
  keypadDecimal.classList.toggle('flipped', state.keypadFlipped);
  keypadHex.classList.toggle('flipped', state.keypadFlipped);
  const value = state.keypadFlipped ? 'numpad' : 'phone';
  keypadFlipInputs.forEach(input => { input.checked = input.value === value; });
}

keypadFlipInputs.forEach(input => {
  input.addEventListener('change', () => {
    if (!input.checked) return;
    applyKeypadFlip(input.value === 'numpad');
    localStorage.setItem(STORAGE_KEYS.keypadFlip, input.value);
    updateResetVisibility();
  });
});

// ---- Auto-check style (per-digit vs on-idle) ----
autoCheckStyleInputs.forEach(input => {
  input.addEventListener('change', () => {
    if (!input.checked) return;
    state.practiceAutoCheckStyle = input.value;
    localStorage.setItem(STORAGE_KEYS.practiceAutoCheckStyle, input.value);
    updateResetVisibility();
    refreshAutoCheckScheduling();
    updateModeBadge();
    render();
  });
});

// ---- Delayed checking master toggle (practice only) ----
delayedCheckingInputs.forEach(input => {
  input.addEventListener('change', () => {
    if (!input.checked) return;
    if (state.mode !== 'practice') return; // forced + locked in other modes
    state.delayedChecking = input.value === 'on';
    localStorage.setItem(STORAGE_KEYS.delayedChecking, state.delayedChecking ? '1' : '0');
    // Recompute the effective delay (0 when off) and re-check any pending
    // digits accordingly, then refresh the section's visibility.
    applyModeDefaults();
    render();
  });
});

// ---- Allow manual checking toggle (practice only) ----
allowManualInputs.forEach(input => {
  input.addEventListener('change', () => {
    if (!input.checked) return;
    if (manualCheckState().locked) return; // can't change when forced
    state.allowManualCheck = input.value === 'on';
    localStorage.setItem(STORAGE_KEYS.allowManualCheck, state.allowManualCheck ? '1' : '0');
    render();
  });
});

// ---- Skip next digit(s) ----
// Practice: works any time. Other modes: only before the first typed digit.
function nextPiIdx() {
  return state.entries.length > 0
    ? state.entries[state.entries.length - 1].seqIdxAfter
    : 0;
}

// Every mode except practice allows skipping only before the first typed digit.
function skipClosedForRun() {
  return state.mode !== 'practice' && state.startTime !== null;
}

function canSkip() {
  if (isInputLocked()) return false;
  if (skipClosedForRun()) return false;
  const def = SEQUENCES[state.sequenceId];
  // Byte-level sequences (DOOM) skip whole values, not characters.
  if (def && def.bytes) return (state.nextSeqIdx || 0) < def.bytes.length;
  if (nextPiIdx() >= state.digits.length) return false;
  return true;
}

// Shown when the Skipped tile or the V key is used after skipping has closed.
// Hardcore has the Practice switch on screen; sprint and bullet change mode
// in Settings. DOOM skips whole values.
function skipClosedText() {
  const def = SEQUENCES[state.sequenceId];
  const what = def && def.bytes ? 'values' : 'digits';
  return state.mode === 'hardcore'
    ? 'Can’t skip ' + what + ' after you start typing. Turn on Practice to skip.'
    : 'Can’t skip ' + what + ' after you start typing. Switch to Practice mode to skip.';
}
const SKIP_OPEN_TITLE = 'Click to skip digits. Press V to skip one digit.';

// Reveal the next n byte values (DOOM): drop any partial value, then fill each
// value's decimal form as skipped entries (plus a committing separator). They
// score as "skipped" and read grey, like a revealed value elsewhere.
function skipDoomValues(n) {
  const def = SEQUENCES[state.sequenceId];
  if (!def || !def.bytes || !canSkip()) return 0;
  // Drop the partial (uncommitted) trailing value so we fill clean values.
  while (state.entries.length > 0 &&
         state.entries[state.entries.length - 1].char !== ' ') {
    state.entries.pop();
  }
  // We mutate entries directly here, so history can't replay cleanly.
  state.undoStack.length = 0;
  state.redoStack.length = 0;
  computeStatuses(); // refresh nextSeqIdx
  const fadeStartedAt = performance.now();
  let count = 0;
  for (let k = 0; k < (n | 0); k++) {
    const idx = state.nextSeqIdx || 0;
    if (idx >= def.bytes.length) break;
    const dec = String(def.bytes[idx]);
    const t = state.startTime === null ? null : (performance.now() - state.startTime);
    for (const ch of dec) {
      state.entries.push({
        char: ch, t, fadeIn: 'fast', fadeStartedAt,
        skipped: true, checked: true, status: 'pending', expected: null, missedBefore: [],
      });
    }
    // Commit the value with a separator, except after the final byte.
    if (idx < def.bytes.length - 1) {
      state.entries.push({
        char: ' ', t, skipped: true, checked: true,
        status: 'pending', expected: null, missedBefore: [],
      });
    }
    computeStatuses(); // advance nextSeqIdx for the next value
    count++;
  }
  if (count > 0) maybeCompleteFinite();
  render();
  return count;
}

// The sequence from the current starting point on.
function syncStateDigits() {
  const def = SEQUENCES[state.sequenceId];
  state.digits = state.seqOffset ? def.digits.slice(state.seqOffset) : def.digits;
}

// Absolute position (0-based) in the sequence of the next digit to type.
function absoluteNextIdx() {
  return state.seqOffset + (state.nextSeqIdx || 0);
}

// Skipping before anything is typed moves the starting point, so a skip of
// 300,000 binary digits doesn't create 300,000 entries. The display then
// shows "…" and the digits just before the new start (see renderSkipContext).
// Finite sequences keep skipped entries, so skipping to the end still
// completes the run.
function canSkipAhead() {
  const def = SEQUENCES[state.sequenceId];
  return state.entries.length === 0 && state.startTime === null && !def.finite && !def.bytes;
}

function skipAhead(n, fade) {
  const def = SEQUENCES[state.sequenceId];
  const from = state.seqOffset;
  let to = Math.min(from + Math.max(0, n | 0), def.digits.length - 1);
  // In space-separated lists, a skip that ends on a separator skips it too,
  // so the next character to type is a digit.
  while (to < def.digits.length - 1 && def.digits[to] === ' ') to++;
  if (to <= from) return 0;
  state.seqOffset = to;
  // The integer part ("3." and so on) counts as typed.
  state.integerCharsConsumed = state.integerPart.length;
  state.skipAheadFade = { from, at: performance.now(), fade };
  syncStateDigits();
  computeStatuses();
  render();
  return to - from;
}

function skipDigits(n, fade = 'slow') {
  const def = SEQUENCES[state.sequenceId];
  if (def && def.bytes) return skipDoomValues(n);
  if (!canSkip()) return 0;
  if (canSkipAhead()) return skipAhead(n, fade);
  const fadeStartedAt = performance.now();
  const remaining = state.digits.length - nextPiIdx();
  const count = Math.min(Math.max(0, n | 0), remaining);
  if (count === 0) return 0;
  const firstNewIdx = state.entries.length;
  for (let i = 0; i < count; i++) {
    const t = state.startTime === null ? null : (performance.now() - state.startTime);
    state.entries.push({
      char: state.digits[nextPiIdx()],
      t: t,
      fadeIn: fade,
      fadeStartedAt: fadeStartedAt,
      skipped: true,
      checked: true,
      status: 'pending',
      expected: null,
      missedBefore: [],
      seqIdxAfter: nextPiIdx() + 1,
    });
  }
  computeStatuses(firstNewIdx);
  maybeCompleteFinite(); // skipping onto the final digit also ends the run
  render();
  return count;
}

function skipNextDigit() { skipDigits(1, 'fast'); }

function updateSequenceDigitsHint() {
  const def = SEQUENCES[state.sequenceId];
  if (!def) return;
  const count = `${def.digits.length.toLocaleString()} digits available`;
  const note = def.radix
    ? [`Calculated from the first ${def.sourceLen.toLocaleString()} decimal digits of π.`, def.digitsNote]
      .filter(Boolean).join(' ')
    : def.digitsNote;
  sequenceDigitsHintEl.textContent = note ? `${count}. ${note}` : count;
}

// Relabel the Mode chips for the current sequence (DOOM renames practice /
// hardcore to its skill levels); others keep the defaults.
const DEFAULT_MODE_LABELS = { practice: 'Practice', hardcore: 'Hardcore', sprint: 'Sprint', bullet: 'Bullet' };
function applyModeLabels(def) {
  const labels = (def && def.modeLabels) || {};
  for (const mode of Object.keys(DEFAULT_MODE_LABELS)) {
    const span = document.querySelector(`.mode-selector input[name="mode"][value="${mode}"] + span`);
    if (span) span.textContent = labels[mode] || DEFAULT_MODE_LABELS[mode];
  }
}

// ---- Sequence selection ----
function applySequence(id) {
  const def = SEQUENCES[id];
  if (!def) return;
  derivePiRadix(id);
  state.sequenceId = id;
  state.seqOffset = 0;
  state.digits = def.digits;
  state.integerPart = def.integerPart;
  state.alphabet = def.alphabet;
  state.keypadType = def.keypadType;
  state.acceptAny = !!def.acceptAny;
  // Comma/space interchangeable separators (DOOM, primes-spaced): a typed
  // comma is recorded as the canonical space.
  state.commaIsSpace = !!def.commaIsSpace;
  state.charAliases = def.charAliases || null;
  state.integerCharsConsumed = 0;
  // prefixHtml (e.g. DOOM's C declaration line) renders as HTML; otherwise the
  // prefix/integer part is plain text.
  if (def.prefixHtml != null) {
    prefixEl.innerHTML = def.prefixHtml;
    prefixEl.hidden = false;
  } else {
    const prefixText = def.prefix != null
      ? def.prefix
      : (def.integerPart ? def.integerPart + '.' : '');
    prefixEl.textContent = prefixText;
    prefixEl.hidden = !prefixText;
  }
  appTitleEl.innerHTML = def.titleHtml;
  // Code-source styling (DOOM): aligned columns + C-like colours. Clear the
  // run-complete flag (the }; line) — a fresh sequence is never pre-finished.
  piDisplayEl.classList.toggle('code-mode', !!def.codeColumns);
  piDisplayEl.classList.toggle('comma-list', !!def.commaList);
  piDisplayEl.classList.remove('run-complete');
  // Some sequences (DOOM) offer only a subset of modes and rename them. Fall
  // back to practice if the current mode isn't available, relabel the chips,
  // and flag the root so CSS can hide the inapplicable settings.
  if (def.modes && !def.modes.includes(state.mode)) {
    state.mode = 'practice';
    applyModeDefaults();
  }
  applyModeLabels(def);
  document.documentElement.classList.toggle('code-seq', !!def.codeColumns);
  // Swap keypad layout
  keypadDecimal.hidden = def.keypadType !== 'decimal';
  keypadHex.hidden = def.keypadType !== 'hex';
  // Separator key in the bottom row: a comma key for comma-separated code
  // sequences (DOOM), otherwise the space key when the alphabet uses spaces.
  keypadDecimal.classList.toggle('with-comma', !!def.commaKey);
  keypadDecimal.classList.toggle('with-space', def.alphabet.includes(' ') && !def.commaKey);
  // A T key (−1) for balanced ternary, in the same row.
  keypadDecimal.classList.toggle('with-t', !!def.tKey);
  // Faint phone-keypad letters (ABC/DEF…) for sequences that opt in.
  keypadDecimal.classList.toggle('phone-letters', !!def.phoneLetters);
  // Keep the settings dropdown in sync — browsers restore form values
  // across reloads, so without this the select can show a stale
  // sequence when the app actually re-initialised back to the default.
  if (sequenceSelect.value !== dropdownValueFor(id)) sequenceSelect.value = dropdownValueFor(id);
  piBaseSetting.hidden = !def.inPicker;
  if (def.inPicker) piBaseSelect.value = id;
  updateSequenceDigitsHint();
  updateMobileInputMode();
  // Fire-and-forget: fetch the long version if we have a source for it.
  // Already-loaded sequences are a no-op (loadLong dedupes).
  loadLong(id);
}

// ---- Sequence sharing via the URL hash ----
// The selected sequence is mirrored into location.hash (e.g. #tau) so a URL
// can be copied to share — or reload — a selection. Pi (the default) clears
// the hash to keep the canonical URL clean.
function sequenceFromHash() {
  let id = '';
  try { id = decodeURIComponent((location.hash || '').replace(/^#/, '')).trim(); }
  catch (e) { id = (location.hash || '').replace(/^#/, '').trim(); }
  // π in base 2, 10 and 16 have their own entries.
  const sameAs = { 'pi-base2': 'pi-binary', 'pi-base10': 'pi', 'pi-base16': 'pi-hex' };
  if (sameAs[id]) return sameAs[id];
  // Only sequences listed in the dropdown (or picked with the base picker), so
  // a hidden one can't be opened by URL with a blank dropdown.
  const listed = Array.from(sequenceSelect.options).some(o => o.value === id);
  return SEQUENCES[id] && (listed || SEQUENCES[id].inPicker) ? id : null;
}

function updateSequenceHash(id) {
  const hash = (id && id !== DEFAULT_SEQUENCE) ? '#' + id : '';
  // replaceState (rather than assigning location.hash) keeps history clean and
  // — crucially — never fires hashchange, so it can't re-enter our handler.
  try {
    history.replaceState(null, '', location.pathname + location.search + hash);
  } catch (e) {
    location.hash = hash; // file:// or sandboxed: best-effort fallback
  }
}

// Switch sequences from any source (the dropdown or a URL hash change),
// confirming first if it would discard in-progress entries. Returns false if
// the switch was a no-op or the user cancelled.
function changeSequence(newId, { fromHash = false } = {}) {
  if (!SEQUENCES[newId] || newId === state.sequenceId) return false;
  if (state.entries.length > 0) {
    const ok = confirm('Switching sequence will reset your current progress. Continue?');
    if (!ok) {
      // Put the control that triggered this back to the current sequence.
      sequenceSelect.value = dropdownValueFor(state.sequenceId);
      if (SEQUENCES[state.sequenceId].inPicker) piBaseSelect.value = state.sequenceId;
      if (fromHash) updateSequenceHash(state.sequenceId);
      return false;
    }
  }
  clearSession();
  applySequence(newId);
  updateSequenceHash(newId);
  updateResetVisibility();
  render();
  return true;
}

sequenceSelect.addEventListener('change', () => {
  // The "another base" entry opens the base last shown in the picker.
  const id = sequenceSelect.value === PI_BASE_OPTION ? piBaseSelect.value : sequenceSelect.value;
  changeSequence(id);
});

piBaseSelect.addEventListener('change', () => {
  changeSequence(piBaseSelect.value);
});

// React to the hash being changed externally (a shared link opened in an
// already-loaded tab, manual edit, or back/forward). An empty/unknown hash
// means the default sequence.
window.addEventListener('hashchange', () => {
  const desired = sequenceFromHash() || DEFAULT_SEQUENCE;
  if (desired === state.sequenceId) {
    // Already on this sequence — just normalize the URL (clear an unknown or
    // redundant hash) so it matches what's shown.
    updateSequenceHash(desired);
  } else {
    changeSequence(desired, { fromHash: true });
  }
});

// ---- Group size ----
groupSizeSelect.addEventListener('change', () => {
  state.groupSize = parseInt(groupSizeSelect.value, 10) || 0;
  localStorage.setItem(STORAGE_KEYS.groupSize, String(state.groupSize));
  updateResetVisibility();
  render();
});

// ---- Mode + slider ----
autoSecondsInput.addEventListener('input', () => {
  if (state.mode in MODE_FIXED_DELAY) {
    autoSecondsInput.value = MODE_FIXED_DELAY[state.mode];
    return;
  }
  state.autoCheckSeconds = parseInt(autoSecondsInput.value, 10);
  state.practiceDelay = state.autoCheckSeconds;
  localStorage.setItem(STORAGE_KEYS.practiceDelay, String(state.practiceDelay));
  renderDelayLabel();
  updateModeBadge();
  updateResetVisibility();
  // Crossing into / out of "manual" forces the manual-check toggle on/off.
  syncDelayedCheckingControls();
  if (hasPending()) {
    if (useOnIdleAutoCheck()) {
      resetAutoCheckTimer();
    } else {
      cancelAllPerDigitTimers();
      schedulePerDigitForAllPending();
      render();
    }
  }
});

function isManual() {
  return state.autoCheckSeconds >= MANUAL_DELAY;
}

function renderDelayLabel() {
  autoSecondsLabel.textContent = isManual() ? 'manual' : state.autoCheckSeconds + 's';
}

// ---- Delayed checking (practice) + per-mode forcing ----
// Effective delayed-checking state for the current mode. `on` = digits are
// held unjudged (vs instant); `locked` = can't be toggled (sprint/hardcore/
// bullet force a fixed value).
function delayedCheckingState() {
  if (state.mode === 'sprint') return { on: true, locked: true };
  if (state.mode === 'hardcore' || state.mode === 'bullet') return { on: false, locked: true };
  return { on: state.delayedChecking, locked: false };
}

// Whether Enter / Check can force-reveal pending digits, plus whether the
// toggle is locked. Sprint/hardcore/bullet never allow it. In practice it's
// the user's choice, except a "manual" auto-check delay forces it on (manual
// is then the only way to check) and instant checking makes it moot.
function manualCheckState() {
  const dc = delayedCheckingState();
  if (!dc.on) return { allowed: false, locked: true };
  if (state.mode !== 'practice') return { allowed: false, locked: true };
  if (isManual()) return { allowed: true, locked: true };
  return { allowed: state.allowManualCheck, locked: false };
}

function manualCheckAllowed() {
  return manualCheckState().allowed;
}

// Reflects the delayed-checking section into the DOM: both toggles, which
// sub-settings are visible, and (for the read-only non-practice view) their
// values + disabled state. Practice values come from state; sprint shows its
// fixed behaviour greyed without touching the remembered practice settings.
function syncDelayedCheckingControls() {
  const dc = delayedCheckingState();
  const man = manualCheckState();
  const isPractice = state.mode === 'practice';

  delayedCheckingInputs.forEach(i => {
    i.checked = (i.value === 'on') === dc.on;
    i.disabled = dc.locked;
  });

  // Sub-settings appear only when delayed checking is on for this mode.
  const subHidden = !dc.on;
  if (autoDelaySetting) autoDelaySetting.hidden = subHidden;
  if (autoCheckStyleSetting) autoCheckStyleSetting.hidden = subHidden;
  if (practiceLookaheadSetting) practiceLookaheadSetting.hidden = subHidden;
  if (allowManualSetting) allowManualSetting.hidden = subHidden;

  // Auto-check timing: practice from state; sprint fixed at per-digit.
  autoCheckStyleInputs.forEach(i => {
    const val = isPractice ? state.practiceAutoCheckStyle : 'per-digit';
    i.checked = i.value === val;
    i.disabled = !isPractice;
  });

  // Max unchecked digits: practice from state; sprint fixed at SPRINT_LOOKAHEAD.
  if (practiceLookaheadInput) {
    if (isPractice) {
      practiceLookaheadInput.disabled = false;
      practiceLookaheadInput.value = String(lookaheadStateToSlider(state.practiceLookahead));
      renderLookaheadLabel();
    } else {
      practiceLookaheadInput.disabled = true;
      practiceLookaheadInput.value = String(SPRINT_LOOKAHEAD);
      const labelEl = document.getElementById('practice-lookahead-label');
      if (labelEl) labelEl.textContent = SPRINT_LOOKAHEAD + ' digits';
    }
  }

  allowManualInputs.forEach(i => {
    i.checked = (i.value === 'on') === man.allowed;
    i.disabled = man.locked;
  });
}

function processModeChange(newMode, targetInput) {
  if (newMode === state.mode) return;
  if (attemptModeChange(newMode)) {
    if (targetInput) targetInput.checked = true;
  } else {
    const cur = document.querySelector(`input[name="mode"][value="${state.mode}"]`);
    if (cur) cur.checked = true;
  }
  render();
}

// Click on the label itself, with preventDefault so the radio doesn't auto-
// activate. This catches every click reliably (including rapid clicks where
// the radio's `change` event sometimes fails to re-fire).
document.querySelectorAll('.mode-selector .mode-option').forEach(label => {
  const input = label.querySelector('input[name="mode"]');
  if (!input) return;
  label.addEventListener('click', (e) => {
    e.preventDefault();
    processModeChange(input.value, input);
  });
});

// Fallback for keyboard radio-group navigation (arrow keys fire `change`
// without a click event).
modeInputs.forEach(input => {
  input.addEventListener('change', () => {
    processModeChange(input.value, input);
  });
});

function attemptModeChange(newMode) {
  if (newMode === state.mode) return true;

  // Hardcore, Sprint, and Bullet always start from a fresh session.
  if (newMode === 'sprint' || newMode === 'hardcore' || newMode === 'bullet') {
    if (state.entries.length > 0) {
      const ok = confirm(newMode === 'hardcore'
        ? 'Start a new attempt? This clears your current progress and turns practice off.'
        : 'This will reset your current progress. Start a new ' + newMode + ' session?');
      if (!ok) return false;
    }
    clearSession();
    state.mode = newMode;
    applyModeDefaults();
    return true;
  }

  // Leaving an active sprint session to Practice requires confirmation.
  if (state.mode === 'sprint' && state.gameLocked && !state.sprintEnded && newMode === 'practice') {
    const ok = confirm('Your sprint session will end. Continue in practice mode?');
    if (!ok) return false;
  }

  // The run goes on in the new mode: record.js takes the figures for the
  // part played so far before anything changes.
  if (window.PiRecorder) PiRecorder.beforeModeChange(newMode);

  if (state.mode === 'sprint' && newMode !== 'sprint') {
    if (state.sprintEnded && state.startTime !== null) {
      state.startTime = performance.now() - state.sprintFrozenAt * 1000;
    }
    state.sprintEnded = false;
    state.gameLocked = false;
  }

  if (state.mode === 'hardcore' && newMode !== 'hardcore') {
    if (state.hardcoreFailed && state.startTime !== null) {
      state.startTime = performance.now() - state.hardcoreFrozenAt * 1000;
    }
    state.hardcoreFailed = false;
  }

  if (state.mode === 'bullet' && newMode !== 'bullet') {
    if (state.bulletGameOver && state.startTime !== null) {
      state.startTime = performance.now() - state.bulletFrozenAt * 1000;
    }
    state.bulletGameOver = false;
    state.bulletEndReason = null;
  }

  // A finished finite run (e.g. the emergency number) reopens when the user
  // switches modes: resume the clock from where it froze and unlock input.
  if (state.sequenceComplete) {
    if (state.startTime !== null) {
      state.startTime = performance.now() - state.completeFrozenAt * 1000;
    }
    state.sequenceComplete = false;
  }

  state.mode = newMode;
  applyModeDefaults();
  return true;
}

function clearSession() {
  // record.js closes the run that is ending, before its entries go.
  if (window.PiRecorder) PiRecorder.beforeClear();
  if (state.autoCheckTimer) {
    clearTimeout(state.autoCheckTimer);
    state.autoCheckTimer = null;
  }
  cancelAllPerDigitTimers();
  stopCheckBar();
  state.entries = [];
  state.startTime = null;
  state.gameLocked = false;
  state.sprintEnded = false;
  state.sprintFrozenAt = 0;
  state.hardcoreFailed = false;
  state.hardcoreFrozenAt = 0;
  state.practicePaused = false;
  state.practiceStoppedAt = null;
  state.sequenceComplete = false;
  state.completeFrozenAt = 0;
  state.doomScore = { correct: 0, wrong: 0, fixed: 0, skipped: 0, missed: 0 };
  state.doomFinalComplete = false;
  // Byte positions ever scored wrong this run — a later correct value there
  // counts as "fixed".
  state.doomWrongPositions = new Set();
  state.erasedErrors = 0;
  state.erasedPreCheck = 0;
  state.correctedPositions.clear();
  state.integerCharsConsumed = 0;
  // Reset the "next position" so the keypad hint returns to "digit 1" — render
  // doesn't recompute it when there are no entries.
  state.nextSeqIdx = 0;
  state.doomPos = null;
  state.seqOffset = 0;
  state.skipAheadFade = null;
  syncStateDigits();
  state.compTimerHidden = false;
  state.bulletBudget = state.bulletStartSeconds;
  state.bulletGameOver = false;
  state.bulletEndReason = null;
  state.bulletFrozenAt = 0;
  state.bulletBankChangedAt = 0;
  state.bulletPenalizedPositions.clear();
  state.bulletMaxScoredPos = -1;
  state.undoStack.length = 0;
  state.redoStack.length = 0;
}

function applyModeDefaults() {
  if (state.mode in MODE_FIXED_DELAY) {
    state.autoCheckSeconds = MODE_FIXED_DELAY[state.mode];
  } else {
    // Practice: delayed checking off means judge every digit instantly.
    state.autoCheckSeconds = state.delayedChecking ? state.practiceDelay : 0;
  }
  autoSecondsInput.value = state.autoCheckSeconds;
  // Low motion + practice starts with the elapsed timer dimmed; users
  // click to reveal. Re-evaluate on every mode switch so leaving and
  // coming back to practice re-applies the default.
  state.elapsedDimmed = (state.motionMode === 'low' && state.mode === 'practice');
  renderDelayLabel();
  updateModeBadge();
  syncDelayedCheckingControls();
  refreshAutoCheckScheduling();
}

function updateModeBadge() {
  const practice = state.mode === 'practice';
  const attempt = state.mode === 'hardcore';
  practiceSwitchLabel.hidden = !(practice || attempt);
  practiceSwitch.checked = practice;
  practiceSwitchState.textContent = practice ? 'on' : 'off';
  // Keep timing details for opt-in delayed practice and the timed modes.
  // The switch alone identifies ordinary practice and untimed attempts.
  modeBadge.hidden = attempt || (practice && !state.delayedChecking);
  practiceStats.forEach(tile => {
    tile.classList.toggle('concealed', attempt);
    tile.setAttribute('aria-hidden', String(attempt));
    if (tile.hasAttribute('tabindex')) tile.tabIndex = attempt ? -1 : 0;
  });
  // Sequences with renamed modes (DOOM) show just the skill-level name — the
  // auto-check/timing detail doesn't apply to value scoring.
  const def = SEQUENCES[state.sequenceId];
  if (def && def.modeLabels && def.modeLabels[state.mode]) {
    let label = def.modeLabels[state.mode];
    if (state.mode === 'hardcore' && state.hardcoreFailed) label += ' · failed';
    else if (state.sequenceComplete) label += ' · complete';
    modeBadge.textContent = label;
    modeBadge.classList.remove('locked');
    return;
  }
  const modeName = state.mode.charAt(0).toUpperCase() + state.mode.slice(1);
  let delayText;
  if (state.mode === 'sprint' && state.sprintEnded) delayText = 'ended';
  else if (state.mode === 'hardcore' && state.hardcoreFailed) delayText = 'failed';
  else if (state.mode === 'bullet' && state.bulletGameOver) {
    delayText = state.bulletEndReason === 'stopped' ? 'stopped' : 'time out';
  }
  else if (state.mode === 'sprint') {
    delayText = SPRINT_PER_DIGIT_SECONDS + 's/digit, +' + SPRINT_LOOKAHEAD;
  }
  else if (state.mode === 'bullet') {
    delayText = state.bulletStartSeconds + 's start, +' + state.bulletBonusSeconds +
      '/−' + state.bulletPenaltySeconds;
  }
  else if (isManual()) {
    // Manual: user presses Check/Enter. A finite lookahead still force-checks
    // the oldest pending digit once enough newer ones stack behind it.
    delayText = (state.mode === 'practice' && state.practiceLookahead > 0)
      ? state.practiceLookahead + ' digit delay / manual'
      : 'manual';
  }
  else if (state.autoCheckSeconds === 0) delayText = 'instant';
  else {
    const seconds = state.autoCheckSeconds;
    const finite = state.mode === 'practice' && state.practiceLookahead > 0;
    // "last digit" (singular) when the cap is a single digit.
    const target = state.practiceLookahead === 1
      ? 'last digit'
      : 'last ' + state.practiceLookahead + ' digits';
    if (useOnIdleAutoCheck()) {
      delayText = finite ? seconds + 's idle for ' + target : seconds + 's idle';
    } else {
      delayText = finite ? seconds + 's delay on ' + target : seconds + 's delay per digit';
    }
  }
  modeBadge.textContent = modeName + ' · ' + delayText;
  modeBadge.classList.toggle('locked', state.gameLocked && !state.sprintEnded);
}

// ---- Term positions in lists ----
// Sequences that are lists of numbers (def.firstTerm set: primes, crossing
// numbers, DOOM's rndtable) report where the next typed digit goes:
//   term          which number in the list (counting from def.firstTerm)
//   digitInTerm   which digit of that number (1-based)
//   digitOverall  which digit of the whole list, counting digits only
//   aligned       false once what the user typed stops lining up digit for
//                 digit with the list (a number typed with too many or too
//                 few digits, or DOOM's octal), so digitOverall would mislead
//   separatorNext the number is complete and a space or comma comes next

// Start index of each term in a space-separated digits string, or for the
// auto-spaced primes, from its spaceBoundaries. Cached on the definition.
function termStarts(def) {
  if (def._termStarts && def._termStartsFor === def.digits) return def._termStarts;
  const starts = [0];
  if (def.spaceBoundaries) {
    for (const b of def.spaceBoundaries) starts.push(b);
  } else {
    const d = def.digits;
    for (let i = 0; i < d.length; i++) if (d[i] === ' ') starts.push(i + 1);
  }
  def._termStarts = starts;
  def._termStartsFor = def.digits;
  return starts;
}

// Index of the last term start that is <= idx.
function termIndexAt(starts, idx) {
  let lo = 0, hi = starts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (starts[mid] <= idx) lo = mid; else hi = mid - 1;
  }
  return lo;
}

function listPosition(def) {
  if (def.bytes) {
    const p = state.doomPos || { valueIdx: 0, tokenLen: 0, aligned: true };
    const valueIdx = Math.min(p.valueIdx, def.bytes.length - 1);
    const len = String(def.bytes[valueIdx]).length;
    return {
      term: valueIdx + def.firstTerm,
      digitInTerm: p.tokenLen + 1,
      digitOverall: def.digitsBefore[valueIdx] + p.tokenLen + 1,
      aligned: p.aligned && p.tokenLen <= len,
      separatorNext: p.tokenLen >= len,
    };
  }
  const d = def.digits;
  const idx = Math.min(absoluteNextIdx(), Math.max(0, d.length - 1));
  const starts = termStarts(def);
  if (d[idx] === ' ') {
    const t = termIndexAt(starts, idx - 1);
    return {
      term: t + def.firstTerm,
      digitInTerm: idx - starts[t] + 1,
      digitOverall: idx - t + 1,
      aligned: listEntriesAligned(),
      separatorNext: true,
    };
  }
  const t = termIndexAt(starts, idx);
  // In a space-separated string, each term before this one adds one space.
  const spacesBefore = def.spaceBoundaries ? 0 : t;
  return {
    term: t + def.firstTerm,
    digitInTerm: idx - starts[t] + 1,
    digitOverall: idx - spacesBefore + 1,
    aligned: def.spaceBoundaries ? true : listEntriesAligned(),
    separatorNext: false,
  };
}

// True while every typed space landed where the list has a space, and every
// typed digit where it has a digit.
function listEntriesAligned() {
  for (const e of state.entries) {
    if (e.expected == null) continue;
    if ((e.char === ' ') !== (e.expected === ' ')) return false;
  }
  return true;
}

function updateKeypadHint() {
  const def = SEQUENCES[state.sequenceId];
  if (!def) return;
  if (state.sequenceComplete) {
    keypadHintEl.textContent = isCleanRun()
      ? 'Complete — every digit correct!'
      : 'Finished — not a perfect run.';
    return;
  }
  const label = def.hintLabel || def.shortLabel || def.label;
  if (def.firstTerm != null) {
    keypadHintEl.textContent = listHintText(def, listPosition(def));
    return;
  }
  const idx = absoluteNextIdx() + 1;
  keypadHintEl.textContent = 'Enter digit ' + idx.toLocaleString() + ' of ' + label + ':';
}

const ordinalRules = new Intl.PluralRules('en', { type: 'ordinal' });
const ORDINAL_SUFFIX = { one: 'st', two: 'nd', few: 'rd', other: 'th' };
function ordinal(n) {
  return n + ORDINAL_SUFFIX[ordinalRules.select(n)];
}

// The two shapes are kept distinct: "Enter digit 57 (in the 20th prime):"
// counts digits across the whole list; "Enter the 20th prime, 2nd digit:"
// counts within one term, used once the typed digits no longer line up.
function listHintText(def, p) {
  const ref = def.termRef ? def.termRef(p.term)
    : 'the ' + ordinal(p.term).replace(/^\d+/, (n) => (+n).toLocaleString()) + ' ' + def.termName;
  if (p.separatorNext) {
    return 'Enter a ' + (def.commaKey ? 'comma' : 'space') + ' after ' + ref + ':';
  }
  if (p.aligned) return 'Enter digit ' + p.digitOverall.toLocaleString() + ' (in ' + ref + '):';
  return 'Enter ' + ref + ', ' + ordinal(p.digitInTerm) + ' digit:';
}

function updateModeHint() {
  const hints = {
    practice: 'Type or paste digits. No time limit. Backspace allowed.',
    sprint: SPRINT_PER_DIGIT_SECONDS + 's per-digit auto-check (or after ' +
      SPRINT_LOOKAHEAD + ' more digits, whichever first), 15 minute limit, wrong digits stay locked. Reset is required to start.',
    hardcore: 'One wrong digit ends the run. Instant lock-in, no backspace. Reset is required to start.',
    bullet: 'Clock: start with ' + state.bulletStartSeconds + 's; +' +
      state.bulletBonusSeconds + 's per correct, −' + state.bulletPenaltySeconds +
      's per wrong (refunded if rescored). Backspace allowed but does not refund time.',
  };
  modeHint.textContent = hints[state.mode] || '';
}

function isInputLocked() {
  if (state.sequenceComplete) return true;
  if (state.sprintEnded && state.mode === 'sprint') return true;
  if (state.hardcoreFailed && state.mode === 'hardcore') return true;
  if (state.bulletGameOver && state.mode === 'bullet') return true;
  return false;
}

function checkHardcoreFail() {
  if (state.mode !== 'hardcore' || state.hardcoreFailed) return;
  for (const e of state.entries) {
    if (e.checked && e.status === 'wrong') {
      state.hardcoreFailed = true;
      state.hardcoreFrozenAt = state.startTime === null ? 0
        : (performance.now() - state.startTime) / 1000;
      return;
    }
  }
}

// ---- Sprint session lifecycle ----
function endSprint() {
  if (state.mode !== 'sprint' || state.sprintEnded) return;
  state.sprintEnded = true;
  const elapsed = state.startTime === null ? 0 : (performance.now() - state.startTime) / 1000;
  state.sprintFrozenAt = Math.min(SPRINT_LIMIT_SECONDS, elapsed);
  if (state.autoCheckTimer) {
    clearTimeout(state.autoCheckTimer);
    state.autoCheckTimer = null;
  }
  cancelAllPerDigitTimers();
  stopCheckBar();
  markAllChecked();
  render();
}

function endHardcore() {
  if (state.mode !== 'hardcore' || state.hardcoreFailed) return;
  state.hardcoreFailed = true;
  state.hardcoreFrozenAt = state.startTime === null ? 0
    : (performance.now() - state.startTime) / 1000;
  if (state.autoCheckTimer) {
    clearTimeout(state.autoCheckTimer);
    state.autoCheckTimer = null;
  }
  cancelAllPerDigitTimers();
  stopCheckBar();
  markAllChecked();
  render();
}

// ---- Bullet mode lifecycle ----
// Scoring rules:
//   1. Penalty is per pi POSITION, not per entry. Once a position has paid
//      a penalty, no further penalty for that position — even if the wrong
//      entry is erased and another wrong digit is typed there.
//      (state.bulletPenalizedPositions tracks ever-penalized positions.)
//   2. Bonus is per entry, applied at most once.
//   3. Refund is per entry: the specific entry that paid the penalty
//      gets its penalty refunded if/when it later resolves to correct
//      (typically via missed-detection re-scoring). A new entry at the
//      same position that didn't actually pay a penalty can NOT trigger
//      a refund.
//   4. Skipped and "fixed" (corrected) entries are inert — no time change.
function applyBulletScoring() {
  if (state.mode !== 'bullet') return;
  if (state.bulletGameOver) return;
  const bankBefore = state.bulletBudget;
  for (const e of state.entries) {
    if (!e.checked) continue;
    if (e.skipped || e.corrected) continue;
    const piPos = e.seqIdxAfter > 0 ? e.seqIdxAfter - 1 : -1;
    if (piPos < 0) continue;

    // Positions ≤ the high-water mark have already had their one shot.
    // A fresh entry there (e.g. after backspace+retype) can't bonus or
    // penalize again. The per-entry refund below is exempt — it's keyed
    // on e.bulletPenalized, which only the original wrong entry carries.
    const locked = piPos <= state.bulletMaxScoredPos;

    if (e.status === 'wrong') {
      if (!e.bulletPenalized && !locked && !state.bulletPenalizedPositions.has(piPos)) {
        state.bulletBudget -= state.bulletPenaltySeconds;
        state.bulletPenalizedPositions.add(piPos);
        e.bulletPenalized = true;
        state.bulletMaxScoredPos = piPos;
        floatBulletDelta(-state.bulletPenaltySeconds);
      }
    } else if (e.status === 'correct') {
      if (e.bulletPenalized && !e.bulletRefunded) {
        // Only the entry that actually paid the penalty can get it back
        // (typically via missed-detection rescoring the same entry as
        // correct later in the run). The position stays "scored", so a
        // new entry there can't re-bonus.
        state.bulletBudget += state.bulletPenaltySeconds;
        e.bulletRefunded = true;
        floatBulletDelta(+state.bulletPenaltySeconds);
      }
      if (!e.bulletBonused && !locked) {
        state.bulletBudget += state.bulletBonusSeconds;
        e.bulletBonused = true;
        state.bulletMaxScoredPos = piPos;
        floatBulletDelta(+state.bulletBonusSeconds);
      }
    }
  }
  if (state.bulletBudget !== bankBefore) state.bulletBankChangedAt = runElapsedSeconds();
}

// Float a "+5" / "−30" indicator near the active bullet timer for ~1s.
//   - High motion: large, below the big-top timer.
//   - Medium motion: small, above the inline stat-time slot.
// Low / zen are silent — the inline countdown already reflects the
// change and a float would clash with the motion-mode intent.
function floatBulletDelta(seconds) {
  if (seconds === 0) return;
  if (state.mode !== 'bullet') return;
  let anchor, size;
  if (state.motionMode === 'high' && !compTimerEl.hidden) {
    anchor = compTimerEl;
    size = 'large';
  } else if (state.motionMode === 'medium' && !statTime.hidden) {
    anchor = statTime;
    size = 'small';
  } else {
    return;
  }
  const rect = anchor.getBoundingClientRect();
  if (rect.width === 0) return;
  const float = document.createElement('div');
  float.className = 'bullet-float ' + size + ' ' + (seconds > 0 ? 'positive' : 'negative');
  float.textContent = (seconds > 0 ? '+' : '−') + Math.abs(seconds);
  float.style.left = (rect.left + rect.width / 2) + 'px';
  // Large: drift down from below the big-top. Small: drift up from above
  // the stat-time slot so it doesn't overlap the countdown text.
  float.style.top = (size === 'large' ? rect.bottom + 2 : rect.top - 2) + 'px';
  document.body.appendChild(float);
  setTimeout(() => float.remove(), 1200);
}

function endBullet(reason = 'timeout') {
  if (state.mode !== 'bullet' || state.bulletGameOver) return;
  state.bulletGameOver = true;
  state.bulletEndReason = reason;
  const elapsed = state.startTime === null ? 0 : (performance.now() - state.startTime) / 1000;
  // Out of time: the clock stops when the bank ran out, or at the penalty
  // that emptied it. That can be long before now, because no timer runs in a
  // page kept for Back, or while the device sleeps.
  state.bulletFrozenAt = reason === 'timeout'
    ? Math.min(elapsed, Math.max(state.bulletBudget, state.bulletBankChangedAt)) : elapsed;
  if (state.autoCheckTimer) {
    clearTimeout(state.autoCheckTimer);
    state.autoCheckTimer = null;
  }
  cancelAllPerDigitTimers();
  stopCheckBar();
  markAllChecked();
  applyBulletScoring();
  openBulletScoreModal();
  render();
}

function practicePause() {
  if (state.mode !== 'practice') return;
  if (state.startTime === null || state.practicePaused) return;
  stopPracticeClock();
  state.practicePaused = true;
  render();
}

function practiceResume() {
  if (!state.practicePaused) return;
  state.practicePaused = false;
  startPracticeClock();
}

// The practice clock stands still while practice is paused and while the page
// is hidden (another app or tab in front, or the screen off), and goes on from
// the same time afterwards. The clocks of the other modes run on.
function stopPracticeClock() {
  if (state.mode !== 'practice' || state.startTime === null || state.practiceStoppedAt !== null) return;
  state.practiceStoppedAt = runElapsedSeconds();
}
function startPracticeClock() {
  if (state.practiceStoppedAt === null) return;
  state.startTime = performance.now() - state.practiceStoppedAt * 1000;
  state.practiceStoppedAt = null;
}

function continueInPractice() {
  const ended = (state.mode === 'sprint' && state.sprintEnded) ||
    (state.mode === 'bullet' && state.bulletGameOver) ||
    (state.mode === 'hardcore' && state.hardcoreFailed);
  if (!ended) return;
  // record.js takes the figures for the part played so far before anything
  // changes (see attemptModeChange).
  if (window.PiRecorder) PiRecorder.beforeModeChange('practice');
  if (state.mode === 'sprint' && state.sprintEnded) {
    if (state.startTime !== null) {
      state.startTime = performance.now() - state.sprintFrozenAt * 1000;
    }
    state.sprintEnded = false;
    state.gameLocked = false;
  } else if (state.mode === 'bullet' && state.bulletGameOver) {
    if (state.startTime !== null) {
      state.startTime = performance.now() - state.bulletFrozenAt * 1000;
    }
    state.bulletGameOver = false;
    state.bulletEndReason = null;
  } else {
    if (state.startTime !== null) {
      state.startTime = performance.now() - state.hardcoreFrozenAt * 1000;
    }
    state.hardcoreFailed = false;
  }
  state.mode = 'practice';
  const radio = document.querySelector('input[name="mode"][value="practice"]');
  if (radio) radio.checked = true;
  applyModeDefaults();
  render();
}

// ---- Finite-sequence completion ----
// Most sequences are effectively endless, but a few (the emergency number)
// have a real last digit. When the user enters that final digit correctly we
// auto-check everything — so the last digit doesn't sit waiting out the
// auto-check delay — freeze the clock, lock input, and, on a flawless run,
// fire a small celebration.

// A flawless run: every position typed correctly, with nothing skipped,
// auto-filled as missed, or wrong-then-fixed.
function isCleanRun() {
  if (state.entries.length === 0 || state.seqOffset > 0) return false;
  for (const e of state.entries) {
    if (e.status !== 'correct') return false;
    if (e.skipped || e.corrected) return false;
    if (e.missedBefore && e.missedBefore.length > 0) return false;
  }
  return true;
}

// Detects whether the just-updated entries finish a finite sequence with a
// correct final digit. Returns true (and locks the run) when they do, so the
// input pipelines can skip their normal scheduling. A wrong last digit leaves
// the run open so the user can backspace and fix it.
function maybeCompleteFinite() {
  const def = SEQUENCES[state.sequenceId];
  if (!def || !def.finite) return false;
  if (state.sequenceComplete) return false;
  if (state.entries.length === 0) return false;
  const last = state.entries[state.entries.length - 1];
  if (!last) return false;
  // Byte-level (DOOM): finishes when the final byte is fully entered (its
  // decimal or octal form), set by computeByteStatuses.
  if (def.bytes) {
    if (state.doomFinalComplete) { completeFiniteSequence(); return true; }
    return false;
  }
  // Lenient finish: the sequence's final digit, typed at or beyond the final
  // position, ends the run even after an earlier slip or overshoot — e.g. the
  // emergency number ends the moment a "3" lands as (or after) the 20th digit.
  if (def.lenientEnd &&
      state.entries.length >= state.digits.length &&
      last.char === state.digits[state.digits.length - 1]) {
    completeFiniteSequence();
    return true;
  }
  // Standard: reached the end with a correct final digit.
  if ((state.nextSeqIdx || 0) >= state.digits.length && last.status === 'correct') {
    completeFiniteSequence();
    return true;
  }
  return false;
}

function completeFiniteSequence() {
  if (state.sequenceComplete) return;
  // Read before the run counts as complete. A delayed check can complete it
  // while the practice clock is stopped.
  state.completeFrozenAt = runElapsedSeconds();
  state.sequenceComplete = true;
  if (state.autoCheckTimer) {
    clearTimeout(state.autoCheckTimer);
    state.autoCheckTimer = null;
  }
  cancelAllPerDigitTimers();
  stopCheckBar();
  markAllChecked();
  // Score the final digit(s) (bullet) before the run locks.
  applyBulletScoring();
  if (isCleanRun()) celebrateComplete();
}

// A deliberately restrained finish — it's an emergency number, after all: a
// one-shot glow on the display (green for the clean run that got us here; the
// high-motion variant adds a brief blue/red emergency-light shimmer). Skipped
// at low / zen motion, where the user has opted out of incidental motion.
function celebrateComplete() {
  if (state.motionMode !== 'medium' && state.motionMode !== 'high') return;
  if (!piDisplayEl) return;
  piDisplayEl.classList.remove('celebrate');
  void piDisplayEl.offsetWidth; // reflow so a repeat completion re-triggers it
  piDisplayEl.classList.add('celebrate');
  setTimeout(() => piDisplayEl.classList.remove('celebrate'), 1700);
}

// ---- Input handling ----
// The character a typed one is recorded as: a comma becomes the separating
// space where they're interchangeable (DOOM, primes-spaced), and per-sequence
// aliases apply (a minus sign is T in balanced ternary). Expects upper case.
function canonicalChar(c) {
  if (state.commaIsSpace && c === ',') return ' ';
  if (state.charAliases && state.charAliases[c]) return state.charAliases[c];
  return c;
}

function inputDigit(d) {
  if (isInputLocked()) return;
  d = d.toUpperCase();
  d = canonicalChar(d);
  if (!state.alphabet.includes(d)) return;

  // Silently absorb leading integer-part chars (e.g. user types "3" first
  // when "3." is already displayed; "1" then "1" for pi-binary; "2" then a
  // space for primes-spaced). Must come before the leading-space rejection
  // so primes-spaced can absorb the space after the leading "2".
  if (state.entries.length === 0 && state.integerCharsConsumed < state.integerPart.length) {
    if (d === state.integerPart[state.integerCharsConsumed]) {
      state.integerCharsConsumed += 1;
      return;
    }
  }

  // Collapse consecutive spaces: a second space in a row is silently ignored
  // so users don't get penalised for double-tapping the space bar (or mixing
  // commas and spaces).
  if (d === ' ') {
    if (state.entries.length === 0) return;
    const last = state.entries[state.entries.length - 1];
    if (last.char === ' ') return;
  }

  practiceResume();

  if (state.startTime === null) {
    state.startTime = performance.now();
    if (state.mode === 'sprint') state.gameLocked = true;
    // Bullet's three timing inputs (and their reset-to-default button)
    // lock the moment the run starts; refresh so the × hides immediately.
    if (state.mode === 'bullet') updateResetVisibility();
  }

  const t = performance.now() - state.startTime;
  const entry = {
    char: d,
    t: t,
    skipped: false,
    checked: false,
    status: 'pending',
    expected: null,
    missedBefore: [],
    autoCheckStartedAt: null,
    _timerId: null,
  };
  const entriesLengthBefore = state.entries.length;
  state.entries.push(entry);
  state.undoStack.push({ entriesLengthBefore, text: d, wasPaste: false });
  if (!isApplyingHistory) state.redoStack.length = 0;
  computeStatuses(state.entries.length - 1);
  // Finished a finite sequence with this digit (the emergency number's final
  // 3, or DOOM's final byte)? Lock the run and skip the usual auto-check
  // scheduling — it's already all checked.
  if (maybeCompleteFinite()) {
    render();
    return;
  }
  if (useOnIdleAutoCheck()) {
    resetAutoCheckTimer();
  } else {
    schedulePerDigitTimer(entry);
  }
  checkLookaheadAutoCheck();
  applyBulletScoring();
  checkHardcoreFail();
  checkBulletGameOver();
  render();
}

function inputPaste(text) {
  if (isInputLocked()) return;
  let upper = text.toUpperCase();
  // Comma/space interchangeable: normalize commas to spaces before parsing so
  // pasting the canonical "0, 8, 109, …" form is collapsed to single spaces.
  if (state.commaIsSpace) upper = upper.replace(/,/g, ' ');
  const digits = [];
  // Track the previous char so we can collapse consecutive spaces in the
  // pasted text (mirroring how live typing ignores double-spaces). Seed with
  // ' ' when there are no entries yet so a leading space in the paste gets
  // dropped, matching inputDigit's rejection of a leading space.
  let prevChar = state.entries.length > 0
    ? state.entries[state.entries.length - 1].char
    : ' ';
  for (let c of upper) {
    c = canonicalChar(c);
    if (!state.alphabet.includes(c)) continue;
    if (c === ' ' && prevChar === ' ') continue;
    digits.push(c);
    prevChar = c;
  }
  if (digits.length === 0) return;

  practiceResume();

  if (state.autoCheckTimer) {
    clearTimeout(state.autoCheckTimer);
    state.autoCheckTimer = null;
  }
  cancelAllPerDigitTimers();
  markAllChecked();

  // Skip the leading integer part if the paste opens with it
  let startIdx = 0;
  if (state.entries.length === 0) {
    for (let i = state.integerCharsConsumed; i < state.integerPart.length && startIdx < digits.length; i++) {
      if (digits[startIdx] === state.integerPart[i]) {
        startIdx += 1;
        state.integerCharsConsumed += 1;
      } else {
        break;
      }
    }
  }

  if (startIdx >= digits.length) {
    render();
    return;
  }

  const entriesLengthBefore = state.entries.length;
  const firstNewIdx = state.entries.length;
  const pasteFadeStartedAt = performance.now();
  for (let k = startIdx; k < digits.length; k++) {
    const t = state.startTime === null ? null : (performance.now() - state.startTime);
    state.entries.push({
      char: digits[k],
      t: t,
      fadeIn: 'fast',
      fadeStartedAt: pasteFadeStartedAt,
      skipped: true,
      checked: true,
      status: 'pending',
      expected: null,
      missedBefore: [],
    });
  }
  state.undoStack.push({ entriesLengthBefore, text: text, wasPaste: true });
  if (!isApplyingHistory) state.redoStack.length = 0;

  computeStatuses(firstNewIdx);
  if (maybeCompleteFinite()) { render(); return; }
  applyBulletScoring();
  checkHardcoreFail();
  checkBulletGameOver();
  render();
}

function backspace() {
  if (isInputLocked()) return;
  if (state.mode === 'hardcore') return;
  // Before the first typed digit, Backspace takes back one skipped digit, as
  // it would erase a skipped entry (except in sprint, where those stay).
  if (state.entries.length === 0 && state.seqOffset > 0 && state.startTime === null &&
      state.mode !== 'sprint') {
    state.seqOffset -= 1;
    while (state.seqOffset > 0 &&
           SEQUENCES[state.sequenceId].digits[state.seqOffset] === ' ') state.seqOffset -= 1;
    if (state.seqOffset === 0) state.integerCharsConsumed = 0;
    state.skipAheadFade = null;
    syncStateDigits();
    computeStatuses();
    render();
    return;
  }
  if (state.entries.length === 0) return;
  const last = state.entries[state.entries.length - 1];
  if (state.mode === 'sprint') {
    if (last.checked && last.status === 'wrong') return;
    if (last.skipped) return; // skipped digits in sprint can't be erased
  }

  // Internal tracking (not displayed; reserved for future stats dialog).
  if (last.checked) {
    if (last.status === 'wrong' ||
        last.skipped ||
        (last.skipConfirms && !last.correctNoSkip)) {
      state.erasedErrors += 1;
    }
  } else if (last.status === 'wrong') {
    state.erasedPreCheck += 1;
  }

  // Remember pi positions where the user has been *shown* the correct digit
  // (via a wrong-and-checked entry, an explicit skip, or a missed marker).
  // A subsequent correct re-type at one of these positions is marked as
  // "fixed" (counted, dotted underline). Only checked entries qualify —
  // pre-check erasures don't yet expose the correct value to the user.
  if (last.checked) {
    const piPosMain = last.seqIdxAfter > 0 ? last.seqIdxAfter - 1 : -1;
    if (last.status === 'wrong' && last.expected !== null && piPosMain >= 0) {
      // User saw the underline (and the correct digit in annotations mode).
      state.correctedPositions.add(piPosMain);
    } else if (last.skipped && piPosMain >= 0) {
      // User explicitly skipped and saw the correct digit fill in.
      state.correctedPositions.add(piPosMain);
    }
    // Missed markers attached to this entry: the user saw those correct
    // digits rendered as small inline markers.
    if (last.missedBefore && last.missedBefore.length > 0 && piPosMain >= 0) {
      const missedStart = piPosMain - last.missedBefore.length;
      for (let m = 0; m < last.missedBefore.length; m++) {
        const p = missedStart + m;
        if (p >= 0) state.correctedPositions.add(p);
      }
    }
  }

  const popped = state.entries.pop();
  if (popped && popped._timerId) {
    clearTimeout(popped._timerId);
    popped._timerId = null;
  }
  if (state.entries.length === 0) state.integerCharsConsumed = 0;
  if (!isApplyingHistory) {
    // Drop any undo op whose "insert started at length N" anchor is now
    // out of reach. Without this, a later Ctrl-Z would try to backspace
    // down to a snapshot the user has already passed.
    while (state.undoStack.length > 0 &&
           state.undoStack[state.undoStack.length - 1].entriesLengthBefore >= state.entries.length) {
      state.undoStack.pop();
    }
    state.redoStack.length = 0;
  }
  // After popping the tail, lookahead-affected entries are within the
  // last 3 positions; pass the new length-1 so we resume from there.
  computeStatuses(Math.max(0, state.entries.length - 1));
  if (useOnIdleAutoCheck()) {
    resetAutoCheckTimer();
  } else {
    syncCheckBarPerDigit();
  }
  applyBulletScoring();
  render();
}

function undo() {
  if (isInputLocked()) return;
  if (state.mode === 'hardcore') return;
  if (state.undoStack.length === 0) return;
  const op = state.undoStack.pop();
  isApplyingHistory = true;
  while (state.entries.length > op.entriesLengthBefore) {
    const before = state.entries.length;
    backspace();
    if (state.entries.length === before) {
      // Backspace was blocked (e.g. sprint won't erase checked-wrong/
      // skipped). Restore the op so a later retry still works; the
      // entries we did pop stay popped, matching what a manual
      // backspace string would have done.
      isApplyingHistory = false;
      state.undoStack.push(op);
      return;
    }
  }
  isApplyingHistory = false;
  state.redoStack.push(op);
}

function redo() {
  if (isInputLocked()) return;
  if (state.mode === 'hardcore') return;
  if (state.redoStack.length === 0) return;
  const op = state.redoStack.pop();
  isApplyingHistory = true;
  if (op.wasPaste) {
    inputPaste(op.text);
  } else {
    inputDigit(op.text);
  }
  isApplyingHistory = false;
}

function forceCheck() {
  if (isInputLocked()) return;
  // Manual checking is disallowed in sprint/hardcore/bullet and when the
  // practice "Allow manual checking" toggle is off, so only the per-digit /
  // lookahead auto-checks reveal results.
  if (!manualCheckAllowed()) return;
  if (state.autoCheckTimer) {
    clearTimeout(state.autoCheckTimer);
    state.autoCheckTimer = null;
  }
  cancelAllPerDigitTimers();
  stopCheckBar();
  markAllChecked();
  render();
}

function hasPending() {
  return state.entries.some(e => !e.checked);
}

function useOnIdleAutoCheck() {
  return state.mode === 'practice' && state.practiceAutoCheckStyle === 'on-idle';
}

// Maximum number of pending entries allowed at once. When exceeded, the
// oldest pending entry auto-checks. Hardcore is 0 (instant), so its
// per-digit timer never accumulates anyway.
function lookaheadLimit() {
  if (state.mode === 'sprint') return SPRINT_LOOKAHEAD;
  if (state.mode === 'practice') return state.practiceLookahead | 0;
  return 0;
}

// Walks state.entries front-to-back, force-checking the oldest pending
// entry until the pending count is at most `lookaheadLimit()`. Called
// after each new entry is typed, and after the practice slider changes.
function checkLookaheadAutoCheck() {
  const limit = lookaheadLimit();
  if (limit <= 0) return;
  let pendingCount = 0;
  for (const e of state.entries) if (!e.checked) pendingCount++;
  if (pendingCount <= limit) return;
  for (let i = 0; i < state.entries.length && pendingCount > limit; i++) {
    const e = state.entries[i];
    if (e.checked) continue;
    if (e._timerId) { clearTimeout(e._timerId); e._timerId = null; }
    e.autoCheckStartedAt = null;
    e.checked = true;
    pendingCount--;
  }
  applyBulletScoring();
}

// Bullet game-over check: budget − elapsed ≤ 0 ends the run. Called
// from the input pipelines and from tickTime so a long pause without
// typing still triggers game-over.
function checkBulletGameOver() {
  if (state.mode !== 'bullet') return;
  if (state.bulletGameOver) return;
  if (state.startTime === null) return;
  const elapsed = (performance.now() - state.startTime) / 1000;
  if (state.bulletBudget - elapsed <= 0) {
    endBullet();
  }
}

function resetAutoCheckTimer() {
  if (state.autoCheckTimer) {
    clearTimeout(state.autoCheckTimer);
    state.autoCheckTimer = null;
  }
  stopCheckBar();
  if (!hasPending()) return;
  if (isManual()) return;

  const ms = state.autoCheckSeconds * 1000;
  if (ms <= 0) {
    markAllChecked();
  } else {
    startCheckBar(ms);
    state.autoCheckTimer = setTimeout(() => {
      state.autoCheckTimer = null;
      stopCheckBar();
      markAllChecked();
      render();
    }, ms);
  }
}

function schedulePerDigitTimer(entry) {
  if (entry.checked) return;
  if (isManual()) return;
  const ms = state.autoCheckSeconds * 1000;
  if (ms <= 0) {
    entry.checked = true;
    return;
  }
  entry.autoCheckStartedAt = performance.now();
  entry._timerId = setTimeout(() => {
    entry._timerId = null;
    entry.checked = true;
    syncCheckBarPerDigit();
    render();
  }, ms);
  // Medium motion replaces the per-digit underline with a single bar on
  // the check button that tracks the most recently scheduled entry.
  syncCheckBarPerDigit();
}

// Drives the medium-mode check-button fill from the latest pending entry.
// Low motion explicitly suppresses the bar (CSS); high motion uses the
// per-digit underline instead and doesn't need this.
function syncCheckBarPerDigit() {
  if (state.motionMode !== 'medium') return;
  if (useOnIdleAutoCheck()) return; // on-idle already drives the bar.
  // Latest pending entry with a live timer.
  let latest = null;
  for (let i = state.entries.length - 1; i >= 0; i--) {
    const e = state.entries[i];
    if (!e.checked && e.autoCheckStartedAt != null) { latest = e; break; }
  }
  if (!latest) { stopCheckBar(); return; }
  const totalMs = state.autoCheckSeconds * 1000;
  const elapsed = Math.max(0, performance.now() - latest.autoCheckStartedAt);
  startCheckBar(totalMs, elapsed);
}

function schedulePerDigitForAllPending() {
  for (const e of state.entries) {
    if (!e.checked) schedulePerDigitTimer(e);
  }
}

function cancelAllPerDigitTimers() {
  for (const e of state.entries) {
    if (e._timerId) {
      clearTimeout(e._timerId);
      e._timerId = null;
    }
    e.autoCheckStartedAt = null;
  }
}

function refreshAutoCheckScheduling() {
  if (state.autoCheckTimer) {
    clearTimeout(state.autoCheckTimer);
    state.autoCheckTimer = null;
  }
  cancelAllPerDigitTimers();
  stopCheckBar();
  if (!hasPending()) return;
  if (useOnIdleAutoCheck()) {
    resetAutoCheckTimer();
  } else {
    schedulePerDigitForAllPending();
    syncCheckBarPerDigit();
  }
}

function startCheckBar(ms, elapsedMs = 0) {
  allCheckBtns.forEach(btn => {
    btn.classList.remove('filling');
    void btn.offsetWidth; // restart animation by forcing reflow
    btn.style.setProperty('--fill-duration', ms + 'ms');
    btn.style.setProperty('--fill-delay', `-${Math.max(0, elapsedMs)}ms`);
    btn.classList.add('filling');
  });
}

function stopCheckBar() {
  allCheckBtns.forEach(btn => {
    btn.classList.remove('filling');
    btn.style.removeProperty('--fill-duration');
  });
}

function markAllChecked() {
  for (const e of state.entries) e.checked = true;
}

// ---- Byte-level status computation (DOOM) ----
//
// Entries are split into byte values on separators (space, with commas already
// canonicalised to spaces). Value k is scored against byte value k, accepting
// EITHER the decimal form ("249") OR the C octal form (a leading 0 then the
// octal digits, e.g. "0371").
//
// A value is "saturated" once no digit could extend it to another valid byte
// ≤ 255 (decimal ×10 > 255, octal ×8 > 255, or malformed like an 8/9 after a
// leading 0). Values do NOT auto-advance — typing keeps editing the current
// value until a separator, so even a correct value can be ruined ("220" → a
// wrong "2200"). Each render the trailing value is re-judged live:
//   • Matches a form AND saturated → scores correct (green). The final byte
//     also finishes the run here (no trailing separator needed).
//   • Saturated but not matching → scores incorrect (red) — e.g. "111" for 109,
//     "2200", or the malformed "08". The user may keep typing; it stays one
//     wrong value until a separator.
//   • Still growable and a valid prefix ("0", "8", "10") → shown in the neutral
//     pending grey and NOT scored, so its correctness can't leak as a clue.
//   • Growable but already diverged ("11") → red, but still unscored until it
//     saturates ("111") or a separator commits it.
// A separator commits the current value to its final colour/score (green if it
// matches, red otherwise) and sets valueEnd so the renderer draws the cell and
// the faint comma after it.
//
// Scoring is per VALUE across five buckets: a value filled by Skip counts as
// skipped (shown grey); a correct value at a position ever scored wrong counts
// as fixed (green, dotted underline) rather than correct; otherwise correct or
// wrong as above.
function computeByteStatuses(def) {
  const bytes = def.bytes;
  const entries = state.entries;
  const lastByte = bytes.length - 1;
  const wrongPos = state.doomWrongPositions || (state.doomWrongPositions = new Set());
  let byteIdx = 0;       // which target byte the current value maps to
  let token = '';        // chars accumulated for the current value
  let tokenEntries = [];
  let correctValues = 0, wrongValues = 0, fixedValues = 0, skippedValues = 0, missedValues = 0;
  // False once a committed value was typed with a different number of digits
  // than its decimal form (octal, or a wrong length); see listPosition.
  let digitsAligned = true;
  state.doomFinalComplete = false;

  function repsFor(idx) {
    if (idx >= bytes.length) return null;
    const V = bytes[idx];
    return { V, dec: String(V), oct: '0' + V.toString(8) };
  }
  function saturated(tok) {
    if (tok.length > 1 && tok[0] === '0') {
      if (/[89]/.test(tok)) return true;
      return parseInt(tok, 8) * 8 > 255;
    }
    return parseInt(tok, 10) * 10 > 255;
  }
  function paint(st) { for (const e of tokenEntries) e.status = st; }

  // Resolve the current value (tokenEntries/token at byteIdx) into a bucket and
  // its final colour, and return the target byte it resolved against. Used when
  // a separator commits a value, for a saturated/skipped trailing value, and
  // (with lookAhead false) for the value that ends a hardcore run.
  function resolveValue(lookAhead = true) {
    if (tokenEntries.length === 0) return byteIdx;
    const allSkipped = tokenEntries.every(e => e.skipped);
    let target = byteIdx;
    let reps = repsFor(target);
    let full = !!reps && (token === reps.dec || token === reps.oct);
    // Missed: a typed value that doesn't match this byte but exactly matches
    // the NEXT one — the user skipped a single value. Insert it as missed and
    // score this value against the byte it actually matched.
    if (lookAhead && !allSkipped && !full && byteIdx + 1 <= lastByte) {
      const next = repsFor(byteIdx + 1);
      if (next && (token === next.dec || token === next.oct)) {
        missedValues++;
        tokenEntries[0].missedValue = String(bytes[byteIdx]);
        target = byteIdx + 1;
        reps = next;
        full = true;
      }
    }
    // valueIdx: the byte this value was scored against (record.js stores it as
    // the value's position). It stays null on separators and on values not
    // scored yet.
    for (const te of tokenEntries) {
      te.expected = reps ? reps.dec : null;
      te.valueIdx = target;
    }
    let resolvedRight = false;
    if (allSkipped) {
      paint('correct'); skippedValues++; resolvedRight = true; // grey via .skipped
    } else if (full) {
      paint('correct');
      if (wrongPos.has(target)) {
        for (const te of tokenEntries) te.corrected = true;
        fixedValues++;
      } else {
        correctValues++;
      }
      resolvedRight = true;
    } else {
      paint('wrong'); wrongValues++; wrongPos.add(target);
    }
    if (resolvedRight && target === lastByte) state.doomFinalComplete = true;
    return target;
  }

  // Whether the trailing value can no longer be completed correctly.
  let diverged = false;
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    // Fields the shared render/backspace bookkeeping may read.
    e.missedBefore = [];
    e.skipConfirms = false;
    e.corrected = false;
    e.correctNoSkip = false;
    e.seqIdxAfter = i + 1;
    e.valueEnd = false;
    // Both are set again by resolveValue when this entry's value is scored.
    // Clearing missedValue here means a value that no longer matches the next
    // byte (more digits typed after it was scored as missed) stops showing
    // the missed value before it.
    e.valueIdx = null;
    e.missedValue = null;

    if (e.char === ' ') {
      // Separator commits the current value to its final colour and score.
      if (tokenEntries.length > 0) {
        const target = resolveValue();
        if (target < bytes.length && token.length !== String(bytes[target]).length) {
          digitsAligned = false;
        }
        tokenEntries[tokenEntries.length - 1].valueEnd = true;
        byteIdx = target + 1; // skip past a missed byte if one was inserted
        token = '';
        tokenEntries = [];
        diverged = false;
      }
      e.status = 'correct';
      e.expected = null;
    } else {
      token += e.char;
      tokenEntries.push(e);
      const reps = repsFor(byteIdx);
      for (const te of tokenEntries) te.expected = reps ? reps.dec : null;
      const isPrefix = !!reps && (reps.dec.startsWith(token) || reps.oct.startsWith(token));
      const isFull = !!reps && (token === reps.dec || token === reps.oct);
      diverged = !isPrefix;
      if (isFull && saturated(token)) paint('correct'); // confirmed correct → green
      else if (isPrefix) paint('pending');              // could still be correct → grey
      else paint('wrong');                              // diverged → red
    }
  }
  // Resolve the trailing (uncommitted) value once it's saturated (it can't
  // change) or was filled by Skip; a still-growable value stays unscored.
  if (tokenEntries.length > 0 &&
      (saturated(token) || tokenEntries.every(e => e.skipped))) {
    byteIdx = resolveValue(); // a missed insert shifts the value's own index
  } else if (tokenEntries.length > 0 && diverged && state.mode === 'hardcore') {
    // Hardcore (Nightmare): a value that can't be completed correctly ends
    // the run (checkHardcoreFail), and no separator will follow it, so it is
    // scored now: wrong, at its own position. It is never taken as a value
    // typed after a left-out one, since the run has already ended.
    byteIdx = resolveValue(false);
  }
  state.doomScore = {
    correct: correctValues, wrong: wrongValues,
    fixed: fixedValues, skipped: skippedValues, missed: missedValues,
  };
  // The keypad hint counts values (bytes): the value currently being entered.
  state.nextSeqIdx = byteIdx;
  state.doomPos = { valueIdx: byteIdx, tokenLen: token.length, aligned: digitsAligned };
}

// ---- Status computation ----
//
// `fromIdx` is the lowest index that may have changed since the last call.
// Statuses use a 2-entry lookahead, so we resume from `fromIdx - 2` and
// reuse the cached `seqIdxAfter` of the entry just before. With 50k
// entries the full O(n) recompute on every keystroke is the dominant cost
// of typing — this lets us touch only the tail. Pass 0 for a full
// recompute (the default).
function computeStatuses(fromIdx = 0) {
  // Byte-level sequences (DOOM) score whole values, not single positions, and
  // accept octal — a different model entirely. They're short, so always do a
  // full rescore.
  const seqDef = SEQUENCES[state.sequenceId];
  if (seqDef && seqDef.bytes) { computeByteStatuses(seqDef); return; }

  const entries = state.entries;
  const digits = state.digits;
  // Re-analyze starting 2 entries earlier so lookahead-affected entries
  // (i+1, i+2) catch up.
  const startI = Math.max(0, fromIdx - 2);
  let seqIdx = startI > 0 ? entries[startI - 1].seqIdxAfter : 0;

  // Skip-aware walk
  for (let i = startI; i < entries.length; i++) {
    const e = entries[i];
    e.missedBefore = [];
    e.skipConfirms = false;
    e.corrected = false;

    if (seqIdx >= digits.length) {
      e.status = 'wrong';
      e.expected = null;
      e.seqIdxAfter = seqIdx;
      continue;
    }

    // acceptAny (<3 mode): any number starting "2." is below 3, so whatever
    // digit lands here is correct. Bypass the skip/missed detection entirely.
    if (state.acceptAny || e.char === digits[seqIdx]) {
      e.status = 'correct';
      e.expected = digits[seqIdx];
      e.corrected = state.correctedPositions.has(seqIdx);
      seqIdx += 1;
      e.seqIdxAfter = seqIdx;
      continue;
    }

    let missed = 0;
    for (let k = 1; k <= 2; k++) {
      if (seqIdx + k >= digits.length) break;
      if (e.char !== digits[seqIdx + k]) continue;
      const n1 = entries[i + 1];
      const n2 = entries[i + 2];
      if (!n1 || !n2) continue;
      if (seqIdx + k + 2 >= digits.length) continue;
      if (n1.char === digits[seqIdx + k + 1] && n2.char === digits[seqIdx + k + 2]) {
        missed = k;
        break;
      }
    }

    if (missed > 0) {
      for (let j = 0; j < missed; j++) e.missedBefore.push(digits[seqIdx + j]);
      e.status = 'correct';
      e.expected = digits[seqIdx + missed];
      e.corrected = state.correctedPositions.has(seqIdx + missed);
      seqIdx += missed + 1;
    } else {
      e.status = 'wrong';
      e.expected = digits[seqIdx];
      seqIdx += 1;
    }
    e.seqIdxAfter = seqIdx;
  }

  // Position in the sequence the next typed digit will land at.
  state.nextSeqIdx = entries.length > 0 ? entries[entries.length - 1].seqIdxAfter : 0;

  // Mark the next two entries after each skip as the skip's "confirming"
  // digits. Deleting one of these unwinds the skip and so should count as
  // erasing an error, unless the digit would have been correct at its
  // literal position anyway (the correctNoSkip check below). Reset only
  // [startI..end]; entries before that are unchanged from the previous
  // run, but we still walk back 2 because a skip just before startI can
  // mark targets at startI / startI+1.
  for (let i = startI; i < entries.length; i++) {
    entries[i].skipConfirms = false;
  }
  for (let i = Math.max(0, startI - 2); i < entries.length; i++) {
    if (entries[i].missedBefore && entries[i].missedBefore.length > 0) {
      if (entries[i + 1] && i + 1 >= startI) entries[i + 1].skipConfirms = true;
      if (entries[i + 2] && i + 2 >= startI) entries[i + 2].skipConfirms = true;
    }
  }

  // No-skip walk: would this entry be correct at its literal position
  // (one pi digit per typed digit, no skipping)? Only the re-analyzed
  // range needs updating; earlier entries' correctNoSkip is positional
  // and stable.
  for (let i = startI; i < entries.length; i++) {
    const e = entries[i];
    e.correctNoSkip = i < digits.length && e.char === digits[i];
  }
}

// ---- Render ----
//
// Incremental: each entry maps to a short run of sibling nodes under
// #user-digits (missed markers, the main digit, optional prime-space).
// A fingerprint per entry encodes its visual state; on render we only
// rebuild and swap entries whose fingerprint changed, so typing one digit
// at the 50,000-digit mark is ~1 DOM mutation rather than 50,000.
//
// Trade-off vs. the old approach: group spacing is per-entry now (a
// `margin-right` on every Nth main digit) instead of a wrapping
// <span class="group">. Missed markers no longer count toward group
// position, so group widths stay uniform.
let renderCache = [];
// When gs > 0, entries are placed inside a per-group <span class="group">
// wrapper so a group never line-breaks mid-pair. Wrappers are created
// lazily and shared across renders; only the entry's own nodes are
// touched on incremental updates.
let groupElements = [];
// Group that currently holds .group-pad spacer spans (and the cursor moved
// inside it). Tracked so we can strip stale padding at the start of the next
// render without iterating every group.
let lastPaddedGroup = null;
let lastRenderContextKey = '';

// ---- Skip-ahead context ----
// After a skip ahead (state.seqOffset > 0) the display starts with about
// SKIP_CONTEXT_DIGITS digits before the new starting point, in the skipped
// style, with "…" standing in for the first one when earlier digits are
// hidden. For plain digit strings the first shown position is a multiple of
// the digits per line, so each digit sits in the column it would if the run
// had started from digit 1 (the width is re-measured when it changes).
const SKIP_CONTEXT_DIGITS = 2000;
// len: display positions the context takes (entries are placed after it);
// tailNode / tailGroup: its last node and group, which entries continue;
// lineLength: digits per line it was aligned to (0 if not aligned).
let skipContext = { len: 0, tailNode: null, tailGroup: null, lineLength: 0 };

// Pad the active (partial) group with invisible NBSP spacers so it reserves
// the full visual width of a complete group. The cursor is moved inside the
// active group right after the typed digits so it stays next to the last
// typed digit — the padding sits between the cursor and the group's right
// edge, which is what triggers an earlier wrap when the line is full.
function applyActivePadding(gs, displayedPi) {
  if (gs <= 0 || displayedPi === 0) return;
  const inGroup = displayedPi % gs;
  if (inGroup === 0) return; // last group is exactly full — no padding
  const padCount = gs - inGroup;
  const lastGroupIdx = Math.floor((displayedPi - 1) / gs);
  const lastGroup = groupElements[lastGroupIdx];
  if (!lastGroup) return;
  lastGroup.appendChild(cursorEl);
  for (let k = 0; k < padCount; k++) {
    const pad = document.createElement('span');
    pad.className = 'group-pad';
    pad.textContent = ' ';
    lastGroup.appendChild(pad);
  }
  lastPaddedGroup = lastGroup;
}

// A literal " " inside an inline-block can collapse to near-zero width in
// some browsers, so spaces are rendered as NBSP and given an explicit
// min-width class.
// Newly revealed digits fade in so the user can see them appear. The entry
// carries fadeIn ('slow' = 0.8s for the Skip dialog, 'fast' = 0.14s for paste
// and single-key "v" skips) plus fadeStartedAt. We resume the animation
// mid-flight via a negative --fade-delay so a re-render mid-fade doesn't
// restart it, and clear the flag once it's finished so it never re-animates.
function applyDigitFade(el, e) {
  if (!e.fadeIn) return;
  const durMs = e.fadeIn === 'slow' ? 800 : 140;
  const elapsed = e.fadeStartedAt != null ? performance.now() - e.fadeStartedAt : 0;
  if (elapsed >= durMs) { e.fadeIn = null; return; }
  el.classList.add('digit-fade', e.fadeIn === 'slow' ? 'fade-slow' : 'fade-fast');
  el.style.setProperty('--fade-duration', durMs + 'ms');
  el.style.setProperty('--fade-delay', '-' + Math.max(0, Math.round(elapsed)) + 'ms');
}

function setCharText(el, char) {
  if (char === ' ') {
    el.classList.add('space-char');
    el.textContent = ' ';
  } else {
    el.textContent = char;
  }
}

function buildEntryNodes(e, ctx, hasSpaceAfter) {
  const nodes = [];
  if (e.checked) {
    for (const s of e.missedBefore) {
      const m = document.createElement('span');
      m.className = 'digit missed-marker';
      setCharText(m, s);
      m.title = 'missed digit';
      nodes.push(m);
    }
  }
  const main = document.createElement('span');
  if (e.checked) {
    let cls = 'digit ' + e.status;
    if (e.skipped) cls += ' skipped';
    if (e.corrected && e.status === 'correct') cls += ' corrected';
    const showDiff = ((ctx.inSprint && ctx.sprintEnded) || ctx.inPracticeAnnot)
      && e.status === 'wrong' && e.expected;
    const showMask = ctx.inSprint && !ctx.sprintEnded && e.status === 'wrong';
    if (showDiff) {
      cls += ' diff';
      main.className = cls;
      const correctionEl = document.createElement('span');
      correctionEl.className = 'correction';
      setCharText(correctionEl, e.expected);
      const typedEl = document.createElement('span');
      typedEl.className = 'typed';
      setCharText(typedEl, e.char);
      main.appendChild(correctionEl);
      main.appendChild(typedEl);
    } else if (showMask) {
      cls += ' masked';
      main.className = cls;
      main.textContent = '·';
    } else {
      main.className = cls;
      setCharText(main, e.char);
    }
    if (e.status === 'wrong' && e.expected) {
      main.title = 'typed ' + e.char + ', expected ' + e.expected;
    } else if (e.skipped) {
      main.title = 'skipped';
    }
  } else {
    main.className = 'digit pending';
    if (e.autoCheckStartedAt != null && ctx.autoCheckSeconds > 0 && !ctx.isManual) {
      main.classList.add('auto-filling');
      const totalMs = ctx.autoCheckSeconds * 1000;
      const elapsed = Math.max(0, performance.now() - e.autoCheckStartedAt);
      main.style.setProperty('--fill-duration', totalMs + 'ms');
      main.style.setProperty('--fill-delay', `-${elapsed}ms`);
    }
    setCharText(main, e.char);
  }
  applyDigitFade(main, e);
  nodes.push(main);
  if (hasSpaceAfter) {
    const ps = document.createElement('span');
    ps.className = 'prime-space';
    ps.textContent = ' ';
    nodes.push(ps);
  }
  return nodes;
}

function computeEntryFingerprint(e, ctx, hasSpaceAfter) {
  // Pending entries only depend on char + auto-fill animation state. The
  // started-at timestamp is floored so a same-frame re-render doesn't
  // replace the node (which would restart the CSS animation).
  if (!e.checked) {
    const t = e.autoCheckStartedAt != null ? Math.floor(e.autoCheckStartedAt) : '';
    return 'p|' + e.char + '|' + t + '|' + ctx.autoCheckSeconds + '|' +
      (ctx.isManual ? 1 : 0) + '|' + (hasSpaceAfter ? 1 : 0);
  }
  return 'c|' + e.char + '|' + e.status + '|' + (e.expected || '') + '|' +
    (e.skipped ? 1 : 0) + '|' + (e.corrected ? 1 : 0) + '|' +
    e.missedBefore.join(',') + '|' +
    (ctx.inSprint ? 1 : 0) + '|' + (ctx.sprintEnded ? 1 : 0) + '|' +
    (ctx.inPractice ? 1 : 0) + '|' +
    (ctx.inPracticeAnnot ? 1 : 0) + '|' + (hasSpaceAfter ? 1 : 0);
}

function render() {
  // render() follows every change to the run, so record.js notes the
  // changes here, before drawing.
  if (window.PiRecorder) PiRecorder.observe();
  // Move the cursor out of any group it was placed inside on the previous
  // render — the group may be about to be torn down (ctx wipe or trailing-
  // group trim) and would take the cursor with it. Also strip any stale
  // .group-pad spacers from the previously-padded group; they're re-added
  // at the end against the now-current active group.
  const piBodyEl = userDigitsEl.parentNode;
  if (cursorEl.parentNode !== piBodyEl) {
    piBodyEl.insertBefore(cursorEl, userDigitsEl.nextSibling);
  }
  if (lastPaddedGroup && lastPaddedGroup.isConnected) {
    const pads = lastPaddedGroup.querySelectorAll(':scope > .group-pad');
    for (const p of pads) p.remove();
  }
  lastPaddedGroup = null;

  const def = SEQUENCES[state.sequenceId];
  // Code-source sequences (DOOM) use a dedicated column renderer rather than
  // the inline incremental one — they're short, so a full rebuild is cheap.
  if (def && def.codeColumns) { renderCodeColumns(); return; }
  // Sequences with their own natural spacing (e.g. primes, the emergency
  // number) override the user-selected grouping — their space boundaries
  // are the grouping.
  const gs = (def && def.naturalSpaces) ? 0 : state.groupSize;
  const spaceBoundaries = def && def.spaceBoundaries;

  const ctx = {
    inSprint: state.mode === 'sprint',
    sprintEnded: state.sprintEnded,
    inPractice: state.mode === 'practice',
    inPracticeAnnot: state.mode === 'practice' && state.practiceDisplay === 'annotations',
    autoCheckSeconds: state.autoCheckSeconds,
    isManual: isManual(),
  };

  // Sequence/grouping changes invalidate every entry anyway; full rebuild
  // beats comparing 50k fingerprints in those cases.
  const ctxKey = state.sequenceId + '|' + gs + '|' + (spaceBoundaries ? '1' : '0') +
    '|' + state.seqOffset;
  const rebuild = lastRenderContextKey !== ctxKey;
  if (rebuild) {
    renderCache = [];
    groupElements = [];
    userDigitsEl.replaceChildren();
    lastRenderContextKey = ctxKey;
    skipContext = { len: 0, tailNode: null, tailGroup: null, lineLength: 0 };
  }

  const entries = state.entries;
  let correct = 0, wrong = 0, missed = 0, skipped = 0, fixed = 0;
  let seqPos = 0;
  // Cumulative pi positions consumed by entries' visible parts. Missed
  // markers count as 1 pi position each; the main digit is 1. We track
  // visible (not logical) so that pending entries — which don't show
  // their inferred missed markers — only contribute 1 here.
  let displayedPi = 0;

  // Track the last DOM node placed in each group, for in-order insertion.
  // Key -1 (ALL_GROUP) is used when gs <= 0 (single flat container).
  const lastNodeInGroup = new Map();
  const ALL_GROUP = -1;

  function groupIdxFor(piPos) {
    if (gs <= 0) return ALL_GROUP;
    return Math.floor(piPos / gs);
  }

  function groupParent(gIdx) {
    if (gIdx === ALL_GROUP) return userDigitsEl;
    let wrap = groupElements[gIdx];
    if (!wrap) {
      wrap = document.createElement('span');
      wrap.className = 'group';
      // Find the next existing higher-index group so we insert the wrap
      // in the correct DOM order (groups may be created out of order
      // when missed markers push their pi positions into earlier groups).
      let nextSibling = null;
      for (let k = gIdx + 1; k < groupElements.length; k++) {
        if (groupElements[k]) { nextSibling = groupElements[k]; break; }
      }
      userDigitsEl.insertBefore(wrap, nextSibling);
      groupElements[gIdx] = wrap;
    }
    return wrap;
  }

  function insertNode(node, gIdx) {
    const parent = groupParent(gIdx);
    const after = lastNodeInGroup.get(gIdx);
    if (after && after.parentNode === parent) {
      parent.insertBefore(node, after.nextSibling);
    } else {
      parent.insertBefore(node, parent.firstChild);
    }
    lastNodeInGroup.set(gIdx, node);
  }

  function placeEntryNodes(nodes, e, visibleMissed, entryStartPi, mainPi, hasSpaceAfter) {
    let nodeIdx = 0;
    for (let m = 0; m < visibleMissed; m++) {
      insertNode(nodes[nodeIdx], groupIdxFor(entryStartPi + m));
      nodeIdx++;
    }
    insertNode(nodes[nodeIdx], groupIdxFor(mainPi));
    nodeIdx++;
    if (hasSpaceAfter && nodeIdx < nodes.length) {
      insertNode(nodes[nodeIdx], groupIdxFor(mainPi));
      nodeIdx++;
    }
  }

  function markPlacedNodes(nodes, visibleMissed, entryStartPi, mainPi, hasSpaceAfter) {
    let nodeIdx = 0;
    for (let m = 0; m < visibleMissed; m++) {
      lastNodeInGroup.set(groupIdxFor(entryStartPi + m), nodes[nodeIdx]);
      nodeIdx++;
    }
    lastNodeInGroup.set(groupIdxFor(mainPi), nodes[nodeIdx]);
    nodeIdx++;
    if (hasSpaceAfter && nodeIdx < nodes.length) {
      lastNodeInGroup.set(groupIdxFor(mainPi), nodes[nodeIdx]);
      nodeIdx++;
    }
  }

  // Lay out the skip-ahead context: digits [start, offset) of the sequence.
  // Plain digit strings put "…" in place of the digit at start; lists put
  // "… " before the first whole term shown.
  function buildSkipContext(start) {
    const digits = def.digits;
    const offset = state.seqOffset;
    const fade = state.skipAheadFade;
    const fadeLive = fade && performance.now() - fade.at < 800;
    const cells = [];
    let pos = 0; // display position within the context
    let node = null;
    function place(el, piPos) {
      insertNode(el, groupIdxFor(piPos));
      node = el;
    }
    // hidden: how many digits (from digit 1) the "…" stands for.
    function ellipsisCell(hidden) {
      const el = document.createElement('span');
      el.className = 'digit skip-ellipsis';
      el.textContent = '0'; // sized like a digit; the "…" is drawn over it
      el.title = 'Digits 1 to ' + hidden.toLocaleString() + ' are not shown';
      return el;
    }
    let p = start;
    if (start > 0 && def.naturalSpaces) {
      const el = ellipsisCell(start);
      place(el, pos++);
      const sp = document.createElement('span');
      sp.className = 'prime-space';
      sp.textContent = ' ';
      place(sp, pos - 1);
    } else if (start > 0) {
      // The "…" takes the place of the digit at start.
      const el = ellipsisCell(start + 1);
      cells.push(el);
      place(el, pos++);
      p++;
    }
    for (; p < offset; p++) {
      const el = document.createElement('span');
      el.className = 'digit correct skipped';
      setCharText(el, digits[p]);
      el.title = 'skipped';
      if (fadeLive && p >= fade.from) applyDigitFade(el, { fadeIn: fade.fade, fadeStartedAt: fade.at });
      cells.push(el);
      place(el, pos);
      if (spaceBoundaries && spaceBoundaries.has(p + 1)) {
        const sp = document.createElement('span');
        sp.className = 'prime-space';
        sp.textContent = ' ';
        place(sp, pos);
      }
      pos++;
    }
    return { len: pos, tailNode: node, tailGroup: node ? groupIdxFor(pos - 1) : null, cells };
  }

  // Digits per line, read from where the context's cells wrap (0 if they
  // don't wrap, or the layout isn't available).
  function measureLineLength(cells) {
    if (cells.length < 2) return 0;
    const top = cells[0].getBoundingClientRect().top;
    for (let i = 1; i < cells.length; i++) {
      if (cells[i].getBoundingClientRect().top > top + 2) return i >= 4 ? i : 0;
    }
    return 0;
  }

  if (rebuild && state.seqOffset > 0) {
    const offset = state.seqOffset;
    let start = Math.max(0, offset - SKIP_CONTEXT_DIGITS);
    if (def.naturalSpaces) {
      // Start at a whole term.
      while (start > 0 && start < offset && def.digits[start - 1] !== ' ' &&
             !(spaceBoundaries && spaceBoundaries.has(start))) start++;
      skipContext = buildSkipContext(start);
    } else {
      // Start at a multiple of the line length, using the last measurement
      // (or the group size) for a first try, then measure and redo if needed.
      const unit = skipContext.lineLength || gs || 1;
      start = Math.floor(start / unit) * unit;
      let built = buildSkipContext(start);
      const lineLength = start > 0 ? measureLineLength(built.cells) : 0;
      const aligned = lineLength ? Math.max(0, Math.floor((offset - SKIP_CONTEXT_DIGITS) / lineLength) * lineLength) : start;
      if (aligned !== start) {
        userDigitsEl.replaceChildren();
        groupElements = [];
        lastNodeInGroup.clear();
        built = buildSkipContext(aligned);
      }
      skipContext = built;
      skipContext.lineLength = lineLength;
    }
  }
  if (skipContext.tailNode) lastNodeInGroup.set(skipContext.tailGroup, skipContext.tailNode);
  displayedPi = skipContext.len;

  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    const seqAfter = (e.seqIdxAfter != null) ? e.seqIdxAfter : seqPos + 1;
    const hasSpaceAfter = !!(spaceBoundaries && spaceBoundaries.has(state.seqOffset + seqAfter));
    const visibleMissed = e.checked ? e.missedBefore.length : 0;
    const entryStartPi = displayedPi;
    const mainPi = entryStartPi + visibleMissed;
    // Include entryStartPi in the fingerprint: if missed-marker counts
    // shift earlier entries' contribution to displayedPi, this entry's
    // placement (and possibly its group) changes too.
    const fp = computeEntryFingerprint(e, ctx, hasSpaceAfter) + '|s' + entryStartPi;

    if (i >= renderCache.length || renderCache[i].fp !== fp) {
      if (i < renderCache.length) {
        for (const n of renderCache[i].nodes) n.remove();
      }
      const newNodes = buildEntryNodes(e, ctx, hasSpaceAfter);
      placeEntryNodes(newNodes, e, visibleMissed, entryStartPi, mainPi, hasSpaceAfter);
      renderCache[i] = { fp, nodes: newNodes };
    } else {
      markPlacedNodes(renderCache[i].nodes, visibleMissed, entryStartPi, mainPi, hasSpaceAfter);
    }

    if (e.checked) {
      missed += e.missedBefore.length;
      if (e.status === 'correct') {
        if (e.corrected) fixed += 1;
        else if (e.skipped) skipped += 1;
        else correct += 1;
      } else if (e.status === 'wrong') {
        wrong += 1;
      }
    }
    seqPos = seqAfter;
    displayedPi += visibleMissed + 1;
  }

  // Trim if entries got shorter (backspace, clearSession, …).
  while (renderCache.length > entries.length) {
    const c = renderCache.pop();
    for (const n of c.nodes) n.remove();
  }
  // Drop now-empty group wrappers from the tail.
  if (gs > 0) {
    const lastGroupIdx = displayedPi > 0 ? Math.floor((displayedPi - 1) / gs) : -1;
    for (let k = groupElements.length - 1; k > lastGroupIdx; k--) {
      if (groupElements[k]) groupElements[k].remove();
    }
    groupElements.length = lastGroupIdx + 1;
  }

  applyActivePadding(gs, displayedPi);

  piDisplayEl.classList.toggle('grouped', gs > 0);
  piDisplayEl.classList.toggle('diff-mode',
    (state.mode === 'sprint' && state.sprintEnded) ||
    (state.mode === 'practice' && state.practiceDisplay === 'annotations'));
  updateKeypadHint();
  // Defer to next frame so the new content is laid out before we measure
  // and scroll to the bottom; without this the scrollHeight reading can
  // lag a frame behind on some browsers.
  requestAnimationFrame(() => {
    piDisplayEl.scrollTop = piDisplayEl.scrollHeight;
  });

  // Digits skipped ahead before the start count as skipped too.
  skipped += state.seqOffset;
  updateStatTiles({ correct, wrong, missed, skipped, fixed });

  updateUI();
}

// Re-align the skip-ahead context when the display's width changes.
{
  const piBodyEl = userDigitsEl.parentNode;
  let lastWidth = piBodyEl.clientWidth;
  new ResizeObserver(() => {
    const width = piBodyEl.clientWidth;
    if (width === lastWidth) return;
    lastWidth = width;
    if (state.seqOffset > 0) {
      lastRenderContextKey = '';
      render();
    }
  }).observe(piBodyEl);
}

// Tally the scored buckets from checked entries. Shared by the incremental
// renderer and the DOOM column renderer.
function countStats(entries) {
  let correct = 0, wrong = 0, missed = 0, skipped = 0, fixed = 0;
  for (const e of entries) {
    if (!e.checked) continue;
    missed += e.missedBefore.length;
    if (e.status === 'correct') {
      if (e.corrected) fixed += 1;
      else if (e.skipped) skipped += 1;
      else correct += 1;
    } else if (e.status === 'wrong') {
      wrong += 1;
    }
  }
  return { correct, wrong, missed, skipped, fixed };
}

function updateStatTiles(s) {
  const zeroDash = (n) => (n ? String(n) : '—');
  statCorrect.textContent = zeroDash(s.correct);
  statWrong.textContent = zeroDash(s.wrong);
  statMissed.textContent = zeroDash(s.missed);
  statSkipped.textContent = zeroDash(s.skipped);
  statFixed.textContent = zeroDash(s.fixed);
  // Once a sprint or hardcore run starts, skipping is closed: the Skipped tile
  // hides, or, if digits were skipped before the start, keeps its count with a
  // lock and explains how to skip again when clicked.
  const closed = skipClosedForRun();
  const hidden = closed && !s.skipped;
  skippedTile.classList.toggle('concealed', hidden);
  skippedTile.classList.toggle('skip-closed', closed && !!s.skipped);
  skippedTile.setAttribute('aria-hidden', String(hidden));
  skippedTile.tabIndex = hidden ? -1 : 0;
  skippedTile.title = closed ? skipClosedText() : SKIP_OPEN_TITLE;
  // Doubles as a key for the dotted underline on corrected digits.
  // Hardcore and sprint don't allow the backspace-then-retype path
  // so they'll never have fixed > 0; bullet and practice will.
  statFixed.classList.toggle('corrected', s.fixed > 0);
}

// ---- DOOM code-column renderer ----
// DOOM's rndtable is shown like its C source: byte values right-aligned in
// fixed-width columns with C-like syntax colours, the given declaration line
// as a header (the prefix), and a closing }; once the run completes. The
// table is short (256 values), so this rebuilds from scratch each render
// rather than using the incremental path.
function renderCodeColumns() {
  // Leaving DOOM later must force the incremental renderer to rebuild, so
  // invalidate its caches and own the container outright here.
  renderCache = [];
  groupElements = [];
  lastPaddedGroup = null;
  lastRenderContextKey = '__code__';
  userDigitsEl.replaceChildren();

  const entries = state.entries;
  let cell = null; // current value's <span class="doom-cell">
  let col = null;  // current value's <span class="doom-col"> (cell + comma)
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    // Separators are absorbed — value boundaries come from valueEnd (set by
    // computeByteStatuses), so determined values that auto-advanced without a
    // typed separator still get their own cell + comma.
    if (e.char === ' ') continue;
    if (!cell) {
      // A value the user skipped over (missed) is inserted before this one as a
      // muted marker cell + comma. Each value is wrapped in a .doom-col so the
      // value and its comma stay together as one atomic column — line wrapping
      // happens between columns, never before a comma.
      if (e.missedValue) {
        const mcol = document.createElement('span');
        mcol.className = 'doom-col';
        const m = document.createElement('span');
        m.className = 'doom-cell';
        for (const ch of e.missedValue) {
          const d = document.createElement('span');
          d.className = 'digit missed-marker';
          d.textContent = ch;
          m.appendChild(d);
        }
        mcol.appendChild(m);
        const mc = document.createElement('span');
        mc.className = 'doom-comma';
        mc.textContent = ',';
        mcol.appendChild(mc);
        userDigitsEl.appendChild(mcol);
      }
      col = document.createElement('span');
      col.className = 'doom-col';
      cell = document.createElement('span');
      cell.className = 'doom-cell';
      col.appendChild(cell);
      userDigitsEl.appendChild(col);
    }
    // Colour is shown immediately (no pending grey while typing): green while
    // a valid prefix / exact match, red on divergence. Skipped values render
    // in the muted skipped style; fixed values get the dotted underline.
    const span = document.createElement('span');
    let cls = 'digit ' + (e.status || 'pending');
    if (e.skipped && e.status === 'correct') cls += ' skipped';
    if (e.corrected) cls += ' corrected';
    span.className = cls;
    span.textContent = e.char;
    cell.appendChild(span);
    if (e.valueEnd) {
      // Resolved value → a faint comma after it (valid C), inside the same
      // column so it can never wrap to the start of the next line.
      const comma = document.createElement('span');
      comma.className = 'doom-comma';
      comma.textContent = ',';
      col.appendChild(comma);
      cell = null;
      col = null;
    }
  }

  piDisplayEl.classList.remove('grouped', 'diff-mode');
  // The }; line only appears once the array is closed (run complete).
  piDisplayEl.classList.toggle('run-complete', state.sequenceComplete);
  // Score by value across all five buckets (computeByteStatuses).
  const score = state.doomScore || { correct: 0, wrong: 0, fixed: 0, skipped: 0, missed: 0 };
  updateStatTiles({
    correct: score.correct, wrong: score.wrong,
    fixed: score.fixed || 0, skipped: score.skipped || 0, missed: score.missed || 0,
  });
  updateKeypadHint();
  requestAnimationFrame(() => {
    piDisplayEl.scrollTop = piDisplayEl.scrollHeight;
  });
  updateUI();
}

// M:SS, H:MM:SS once the duration crosses an hour, Dd HH:MM:SS once a day.
// Negative durations are clamped to 0.
function formatTime(seconds) {
  if (!isFinite(seconds) || seconds < 0) seconds = 0;
  const total = Math.floor(seconds);
  const s = total % 60;
  const m = Math.floor(total / 60) % 60;
  const h = Math.floor(total / 3600) % 24;
  const d = Math.floor(total / 86400);
  const pad = (n) => String(n).padStart(2, '0');
  if (d > 0) return d + 'd ' + pad(h) + ':' + pad(m) + ':' + pad(s);
  if (h > 0) return h + ':' + pad(m) + ':' + pad(s);
  return Math.floor(total / 60) + ':' + pad(s);
}

// Where to display the active countdown. Sprint and bullet share
// the same per-motion-mode layout: big top in high motion, folded into
// the bottom-right stat-time slot in medium/low/zen.
function showCompTimerInline() {
  if (state.motionMode === 'high') return false;
  return state.mode === 'sprint' || state.mode === 'bullet';
}

// Returns the countdown remaining in seconds for sprint / bullet,
// or null for other modes. Handles the not-yet-started, frozen-at-end,
// and live cases, and triggers endBullet when the bullet budget hits 0.
function getModeRemaining(elapsed) {
  if (state.mode === 'sprint') {
    if (state.startTime === null) return SPRINT_LIMIT_SECONDS;
    if (state.sprintEnded) return Math.max(0, SPRINT_LIMIT_SECONDS - state.sprintFrozenAt);
    return Math.max(0, SPRINT_LIMIT_SECONDS - elapsed);
  }
  if (state.mode === 'bullet') {
    if (state.startTime === null) return state.bulletStartSeconds;
    if (state.bulletGameOver) return Math.max(0, state.bulletBudget - state.bulletFrozenAt);
    let remaining = state.bulletBudget - elapsed;
    if (remaining <= 0 && !state.sequenceComplete) {
      endBullet();
      remaining = 0;
    }
    return remaining;
  }
  return null;
}

// performance.now() stops counting while a phone is asleep or the browser has
// suspended the page, so on return the run clock would carry on from where it
// stopped. Outside practice the clock should count that time too: compare the
// wall clock with performance.now() at each tick and move startTime back by
// the difference. The practice clock leaves out time away (stopPracticeClock).
let lastClockSample = { perf: performance.now(), wall: Date.now() }; // at the previous tick
function catchUpSuspendedTime() {
  const perf = performance.now();
  const wall = Date.now();
  if (state.startTime !== null &&
      state.mode !== 'practice' && !isInputLocked()) {
    const lostMs = (wall - lastClockSample.wall) - (perf - lastClockSample.perf);
    // Ignore small drift between the two clocks.
    if (lostMs > 1000) state.startTime -= lostMs;
  }
  lastClockSample = { perf, wall };
}
// record.js reads the clock in its own listener for this event, which runs
// after this one.
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') {
    stopPracticeClock();
    return;
  }
  if (!state.practicePaused) startPracticeClock();
  tickTime();
});

// The run's clock in seconds, as the game shows it: frozen once the run has
// ended or while the practice clock is stopped, and 0 before the first digit.
function runElapsedSeconds() {
  if (state.startTime === null) return 0;
  if (state.sequenceComplete) return state.completeFrozenAt;
  if (state.sprintEnded && state.mode === 'sprint') return state.sprintFrozenAt;
  if (state.hardcoreFailed && state.mode === 'hardcore') return state.hardcoreFrozenAt;
  if (state.bulletGameOver && state.mode === 'bullet') return state.bulletFrozenAt;
  if (state.practiceStoppedAt !== null && state.mode === 'practice') return state.practiceStoppedAt;
  return (performance.now() - state.startTime) / 1000;
}

function tickTime() {
  catchUpSuspendedTime();
  if (state.startTime === null) {
    if (showCompTimerInline()) {
      const remaining = getModeRemaining(0);
      statTime.textContent = formatTime(remaining) + ' remaining';
      statTime.classList.add('countdown');
    } else {
      statTime.textContent = '0:00 elapsed';
      statTime.classList.remove('countdown');
    }
    statTime.classList.remove('frozen');
  } else {
    if (state.mode === 'sprint' && state.gameLocked && !state.sprintEnded && !state.sequenceComplete) {
      const elapsedNow = (performance.now() - state.startTime) / 1000;
      if (elapsedNow >= SPRINT_LIMIT_SECONDS) {
        endSprint();
      }
    }

    const elapsed = runElapsedSeconds();

    statTime.classList.toggle('paused', state.mode === 'practice' && state.practicePaused);

    const ended = state.sprintEnded || state.bulletGameOver || state.sequenceComplete;
    if (showCompTimerInline()) {
      const remaining = getModeRemaining(elapsed);
      statTime.textContent = formatTime(Math.max(0, remaining)) + ' remaining';
      statTime.classList.add('countdown');
      statTime.classList.toggle('frozen', ended);
    } else if (state.sequenceComplete) {
      // Finite completion (practice / hardcore, or sprint / bullet in high
      // motion where the countdown lives in the big timer): frozen elapsed.
      statTime.textContent = formatTime(elapsed) + ' elapsed';
      statTime.classList.remove('countdown');
      statTime.classList.add('frozen');
    } else if (state.mode === 'sprint') {
      const capped = Math.min(elapsed, SPRINT_LIMIT_SECONDS);
      statTime.textContent = formatTime(capped) + ' elapsed';
      statTime.classList.remove('countdown');
      statTime.classList.toggle('frozen', state.sprintEnded);
    } else if (state.mode === 'bullet') {
      statTime.textContent = formatTime(elapsed) + ' elapsed';
      statTime.classList.remove('countdown');
      statTime.classList.toggle('frozen', state.bulletGameOver);
    } else if (state.mode === 'hardcore' && state.hardcoreFailed) {
      statTime.textContent = formatTime(elapsed) + ' elapsed';
      statTime.classList.remove('countdown');
      statTime.classList.add('frozen');
    } else {
      statTime.textContent = formatTime(elapsed) + ' elapsed';
      statTime.classList.remove('countdown');
      statTime.classList.remove('frozen');
    }
  }

  // Big top countdown — sprint and bullet in high motion only.
  // Medium/low/zen fold the countdown into the inline stat-time slot.
  if ((state.mode === 'sprint' || state.mode === 'bullet') && !showCompTimerInline()) {
    let bigElapsed;
    if (state.startTime === null) {
      bigElapsed = 0;
    } else if (state.sequenceComplete) {
      bigElapsed = state.completeFrozenAt;
    } else if (state.sprintEnded && state.mode === 'sprint') {
      bigElapsed = state.sprintFrozenAt;
    } else if (state.bulletGameOver && state.mode === 'bullet') {
      bigElapsed = state.bulletFrozenAt;
    } else {
      bigElapsed = (performance.now() - state.startTime) / 1000;
    }
    const remaining = getModeRemaining(bigElapsed);
    const ended = state.sprintEnded || state.bulletGameOver || state.sequenceComplete;
    const active = (state.mode === 'sprint' && state.gameLocked && !state.sequenceComplete) ||
                   (state.mode === 'bullet' && state.startTime !== null && !state.bulletGameOver && !state.sequenceComplete);
    compTimerEl.textContent = formatTime(remaining);
    compTimerEl.classList.toggle('ended', ended);
    compTimerEl.classList.toggle('danger', !ended && remaining <= 10 && active);
    compTimerEl.classList.toggle('warning', !ended && remaining > 10 && remaining <= 60 && active);
  }
}
setInterval(tickTime, 250);

// ---- UI state ----
function updateUI() {
  const hasEntries = state.entries.length > 0;
  const inputLocked = isInputLocked();
  // A finished finite run (e.g. the emergency number) is its own terminal
  // state: no mode is "active" (so the Stop/Pause button hides), and Reset
  // is promoted like a game-over.
  const complete = state.sequenceComplete;
  const sprintActive = state.mode === 'sprint' && state.gameLocked && !state.sprintEnded && !complete;
  const hardcoreActive = state.mode === 'hardcore' && state.startTime !== null && !state.hardcoreFailed && !complete;
  const practiceActive = state.mode === 'practice' && state.startTime !== null && !state.practicePaused && !complete;
  const gameOver = (state.mode === 'sprint' && state.sprintEnded) ||
                   (state.mode === 'hardcore' && state.hardcoreFailed) ||
                   (state.mode === 'bullet' && state.bulletGameOver);
  const bulletActive = state.mode === 'bullet' && state.startTime !== null && !state.bulletGameOver && !complete;

  // Keep the settings panel's mode radio in sync with state.mode in case
  // state was changed programmatically (Continue button, etc.)
  modeInputs.forEach(input => { input.checked = input.value === state.mode; });
  modeInputs.forEach(input => { input.disabled = false; input.parentElement.title = ''; });
  autoSecondsInput.disabled = (state.mode in MODE_FIXED_DELAY) || state.gameLocked;
  // Delayed-checking section: toggles, sub-setting visibility, and the
  // greyed read-only values shown for sprint.
  syncDelayedCheckingControls();

  // Digit keys: disable if locked OR character not in current alphabet
  allDigitBtns.forEach(btn => {
    const inAlphabet = state.alphabet.includes(btn.dataset.digit);
    btn.disabled = inputLocked || !inAlphabet;
  });

  // Backspace
  let backDisabled = inputLocked;
  if (!backDisabled) {
    if (state.mode === 'hardcore') backDisabled = true;
    else if (!hasEntries) backDisabled = true;
    else if (state.mode === 'sprint') {
      const last = state.entries[state.entries.length - 1];
      if (last.checked && last.status === 'wrong') backDisabled = true;
    }
  }
  allBackBtns.forEach(btn => { btn.disabled = backDisabled; });

  // The check button only works where manual checking is allowed (not in
  // sprint/hardcore/bullet, nor when the practice toggle is off).
  const checkDisabled = inputLocked || !hasPending() || !manualCheckAllowed();
  allCheckBtns.forEach(btn => { btn.disabled = checkDisabled; });

  // Stop button: ends in comp/hardcore/bullet, pseudo-pauses in practice
  stopBtn.hidden = !(sprintActive || hardcoreActive || practiceActive || bulletActive);
  stopBtn.textContent = state.mode === 'practice' ? 'Pause' : 'Stop';
  // Practice-mode Pause is a quiet courtesy button — toned-down border
  // and colour. Comp/hardcore Stop keeps the alert-red border.
  stopBtn.classList.toggle('practice-pause', state.mode === 'practice');

  continueBtn.hidden = !gameOver;

  // On game over — or a finished finite run — the user's natural action is
  // to start over, so make Reset the prominent button and demote Continue.
  resetBtn.classList.toggle('primary', gameOver || complete);
  resetBtn.textContent = state.mode === 'practice' ? 'Reset practice'
    : state.mode === 'hardcore' ? (gameOver || complete ? 'Try again' : 'Restart') : 'Reset';
  newAttemptBtn.hidden = state.mode !== 'practice';
  resetBtn.closest('.actions').classList.toggle('practice-actions', state.mode === 'practice');
  continueBtn.classList.toggle('secondary', gameOver);
  // Big top timer is used in sprint AND bullet, but only in high
  // motion. Medium/low fold the countdown into the bottom-right
  // stat-time slot via showCompTimerInline().
  const showCompTimer = (state.mode === 'sprint' || state.mode === 'bullet') &&
                        !showCompTimerInline();
  compTimerEl.hidden = !showCompTimer;
  compTimerEl.classList.toggle('dimmed', state.compTimerHidden && !state.sprintEnded && !state.bulletGameOver);
  compTimerEl.classList.toggle('bullet', state.mode === 'bullet');
  compTimerEl.setAttribute('aria-label',
    (state.mode === 'bullet' ? 'Bullet' : 'Sprint') + ' countdown, click to hide');

  // Click-to-dim elapsed/countdown clock. Also force-dimmed by default in
  // low-motion practice (the user can click to reveal).
  statTime.classList.toggle('dimmed', state.elapsedDimmed && !state.sprintEnded && !state.hardcoreFailed);

  // Cursor: hidden on pause / game-over / completion (any mode), so the
  // display reads as static rather than "still typing".
  const cursorHidden = state.practicePaused || gameOver || complete;
  if (cursorEl) cursorEl.classList.toggle('hidden', cursorHidden);

  // Keypad hide toggle: collapses the keypads to recover vertical room.
  keypadDecimal.classList.toggle('user-hidden', state.hideKeypad);
  keypadHex.classList.toggle('user-hidden', state.hideKeypad);

  // Bullet-timing setting is bullet-only. Lock the three inputs the
  // moment the run starts (or is game-over) so the player can't
  // retroactively change start/bonus/penalty mid-run; Reset is required
  // to tweak them.
  if (bulletSettingsEl) {
    bulletSettingsEl.hidden = state.mode !== 'bullet';
    const bulletLocked = state.mode === 'bullet' && state.startTime !== null;
    [bulletStartInput, bulletBonusInput, bulletPenaltyInput].forEach(input => {
      if (input) input.disabled = bulletLocked;
    });
    bulletSettingsEl.classList.toggle('locked', bulletLocked);
  }

  // Zen reveals the stats only on pause, game-over, or a finished run.
  document.documentElement.classList.toggle('zen-reveal',
    state.motionMode === 'zen' && (state.practicePaused || gameOver || complete));

  updateModeHint();
  updateModeBadge();
}

// ---- Reset ----
function reset() {
  clearSession();
  const checkedRadio = document.querySelector('input[name="mode"]:checked');
  if (checkedRadio) state.mode = checkedRadio.value;
  applyModeDefaults();
  render();
}

// ---- Event wiring ----
// Keypad keys fire from a touchend handler (touch) plus a click handler
// (mouse / keyboard), rather than relying on the synthetic click alone.
//
// iOS WebKit holds tap events for ~300ms after a touch to watch for a
// double-tap-zoom gesture. touch-action: manipulation is supposed to disable
// that, and does in Safari, but DuckDuckGo's WKWebView ignores it — so fast
// typing felt sluggish (~300ms to register a press) and dropped every other
// digit, because a quick second tap was swallowed into the suppressed zoom
// gesture. The gesture detection sits at the touch layer, so click and pointer
// events inherit the delay; only acting on the touch event itself defeats it.
//
// Firing fn() directly in touchend makes each key respond the instant the
// finger lifts — we never wait for or depend on the native click — and
// preventDefault cancels the delayed ghost click and the zoom gesture. Reading
// the lift point from changedTouches lets a finger slide off a key to cancel.
// The trailing ghost click is ignored via a timestamp guard; real mouse and
// keyboard activations (which carry no recent touch) still go through click.
function wireKey(btn, fn) {
  let lastTouch = -Infinity;
  btn.addEventListener('touchend', (e) => {
    lastTouch = e.timeStamp;
    const t = e.changedTouches[0];
    e.preventDefault();
    if (!t) return;
    // Slide-off cancels: only fire if the finger lifted within this key.
    const r = btn.getBoundingClientRect();
    if (t.clientX < r.left || t.clientX > r.right ||
        t.clientY < r.top || t.clientY > r.bottom) return;
    fn();
  }, { passive: false });
  btn.addEventListener('click', (e) => {
    // Ignore the ghost click that trails a touch; act on real mouse / keyboard.
    if (e.timeStamp - lastTouch < 700) return;
    fn();
  });
  // Keep a mouse press from stealing focus / showing a focus ring (keyboard
  // focus via Tab still works; touch compat-mouse events are suppressed above).
  btn.addEventListener('mousedown', (e) => e.preventDefault());
}

allDigitBtns.forEach(btn => {
  wireKey(btn, () => inputDigit(btn.dataset.digit));
});
allBackBtns.forEach(btn => wireKey(btn, backspace));
allCheckBtns.forEach(btn => wireKey(btn, forceCheck));
resetBtn.addEventListener('click', reset);
function startNewAttempt() {
  processModeChange('hardcore', document.querySelector('input[name="mode"][value="hardcore"]'));
}
newAttemptBtn.addEventListener('click', startNewAttempt);
practiceSwitch.addEventListener('change', () => {
  const mode = practiceSwitch.checked ? 'practice' : 'hardcore';
  processModeChange(mode, document.querySelector(`input[name="mode"][value="${mode}"]`));
});
stopBtn.addEventListener('click', () => {
  if (state.mode === 'sprint') endSprint();
  else if (state.mode === 'hardcore') endHardcore();
  else if (state.mode === 'bullet') endBullet('stopped');
  else if (state.mode === 'practice') practicePause();
});
continueBtn.addEventListener('click', () => continueInPractice());

// The History link opens the History page on the sequence being played,
// after the run in progress is written to the store. The second click of a
// double-click is ignored: it could open History twice, or open it again when
// Back returns to this page.
let historyClickAt = -Infinity;
window.addEventListener('pagehide', () => { historyClickAt = -Infinity; });
document.getElementById('history-link').addEventListener('click', (e) => {
  const href = 'stats.html#' + encodeURIComponent(state.sequenceId);
  e.preventDefault();
  if (performance.now() - historyClickAt < 1000) return;
  historyClickAt = performance.now();
  const flushed = window.PiRecorder ? PiRecorder.flush() : Promise.resolve();
  // A storage problem can't keep the page from changing: History opens after
  // at most a second.
  const giveUp = new Promise(resolve => setTimeout(resolve, 1000));
  Promise.race([flushed, giveUp]).finally(() => { location.href = href; });
});

function toggleCompTimer() {
  if (state.mode !== 'sprint' && state.mode !== 'bullet') return;
  if (state.sprintEnded || state.bulletGameOver) return; // ended state always visible
  state.compTimerHidden = !state.compTimerHidden;
  updateUI();
}
compTimerEl.addEventListener('click', toggleCompTimer);
compTimerEl.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault();
    e.stopPropagation();
    toggleCompTimer();
  }
});

// Click the elapsed/remaining clock to toggle dim/show. Works in every
// mode; low-motion practice starts already dimmed.
statTime.addEventListener('click', () => {
  state.elapsedDimmed = !state.elapsedDimmed;
  updateUI();
});

// Corner-× to exit zen mode (Esc handled in the keydown listener).
if (zenExitBtn) zenExitBtn.addEventListener('click', exitZenMode);

document.addEventListener('keydown', (e) => {
  const tag = (e.target && e.target.tagName) || '';
  if ((tag === 'INPUT' && e.target !== practiceSwitch) || tag === 'SELECT' || tag === 'TEXTAREA') return;
  // Space toggles the focused switch, including for space-separated sequences.
  if (e.target === practiceSwitch && e.key === ' ') return;

  // Ctrl/Cmd+Z = undo, Ctrl/Cmd+Shift+Z and Ctrl+Y = redo. Handled before
  // the modifier early-return below so the browser's default (which is
  // useless here — there's no focused editable) doesn't run instead.
  if ((e.ctrlKey || e.metaKey) && !e.altKey && (e.key === 'z' || e.key === 'Z')) {
    if (e.shiftKey) redo(); else undo();
    e.preventDefault();
    return;
  }
  if (e.ctrlKey && !e.altKey && !e.shiftKey && (e.key === 'y' || e.key === 'Y')) {
    redo();
    e.preventDefault();
    return;
  }

  // Let the browser handle Ctrl/Cmd/Alt combos (copy, paste, select-all,
  // browser shortcuts). Without this we'd swallow Ctrl+C as "C" in hex mode,
  // Ctrl+A as "A", etc. Shift is fine — keys get uppercased anyway.
  if (e.ctrlKey || e.metaKey || e.altKey) return;

  if (!settingsModal.hidden) {
    if (e.key === 'Escape') {
      closeSettings();
      e.preventDefault();
    }
    return;
  }

  if (!skipModal.hidden) {
    if (e.key === 'Escape') {
      closeSkipModal();
      e.preventDefault();
    }
    return;
  }

  if (!missedModal.hidden) {
    if (e.key === 'Escape') {
      closeMissedModal();
      e.preventDefault();
    }
    return;
  }

  if (bulletScoreModal && !bulletScoreModal.hidden) {
    if (e.key === 'Escape') {
      closeBulletScoreModal();
      e.preventDefault();
    }
    return;
  }

  // Esc exits zen mode (no modals are open at this point).
  if (e.key === 'Escape' && state.motionMode === 'zen') {
    exitZenMode();
    e.preventDefault();
    return;
  }

  // "V" skips the next sequence digit. Practice: any time;
  // Other modes: only before the first typed digit.
  if (e.key === 'v' || e.key === 'V') {
    if (skipClosedForRun()) showToast(skipClosedText());
    else skipNextDigit();
    e.preventDefault();
    return;
  }

  // Hidden: "Z" toggles zen motion mode. Falls back to the saved
  // pre-zen motion on exit, just like the corner-× and Esc.
  if (e.key === 'z' || e.key === 'Z') {
    if (state.motionMode === 'zen') {
      exitZenMode();
    } else {
      applyMotionMode('zen');
      updateResetVisibility();
      render();
    }
    e.preventDefault();
    return;
  }

  const k = canonicalChar(e.key.toUpperCase());
  if (k.length === 1 && state.alphabet.includes(k)) {
    inputDigit(k);
    e.preventDefault();
  } else if (e.key === 'Backspace') {
    backspace();
    e.preventDefault();
  } else if (e.key === 'Enter') {
    forceCheck();
    e.preventDefault();
  }
});

document.addEventListener('paste', (e) => {
  const tag = (e.target && e.target.tagName) || '';
  if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;
  if (!e.clipboardData) return;
  const text = e.clipboardData.getData('text');
  if (!text) return;
  e.preventDefault();
  inputPaste(text);
});

// ---- Hidden mobile-input handlers ----
// When the on-screen keypad is hidden, tapping the pi-display focuses
// this off-screen input to trigger the OS virtual keyboard. We route
// input → inputDigit, paste → inputPaste, and Backspace/Enter to their
// usual handlers. Keep the input perpetually empty so each keystroke
// produces a single 'input' event with a new value of length 1.
if (mobileInputEl) {
  mobileInputEl.addEventListener('input', () => {
    const text = mobileInputEl.value;
    if (!text) return;
    mobileInputEl.value = '';
    // Mobile keyboards / autofill / macros can deliver multiple chars in
    // a single input event. ≥4 chars at once is almost certainly a paste
    // or autofill — route through inputPaste so the digits are recorded
    // as a single undo unit and scored as skipped (same as desktop paste).
    // Under 4: charitable benefit-of-the-doubt that it's just a fast typer
    // or a quick double-tap, so treat each char as a keystroke.
    if (text.length >= 4) {
      inputPaste(text);
    } else {
      for (const c of text) inputDigit(c);
    }
  });
  mobileInputEl.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && !e.altKey && (e.key === 'z' || e.key === 'Z')) {
      if (e.shiftKey) redo(); else undo();
      e.preventDefault();
      return;
    }
    if (e.ctrlKey && !e.altKey && !e.shiftKey && (e.key === 'y' || e.key === 'Y')) {
      redo();
      e.preventDefault();
      return;
    }
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === 'Backspace') {
      backspace();
      e.preventDefault();
    } else if (e.key === 'Enter') {
      forceCheck();
      e.preventDefault();
    } else if (e.key === 'Escape' && state.motionMode === 'zen') {
      exitZenMode();
      mobileInputEl.blur();
      e.preventDefault();
    }
  });
  mobileInputEl.addEventListener('paste', (e) => {
    if (!e.clipboardData) return;
    const text = e.clipboardData.getData('text');
    if (!text) return;
    e.preventDefault();
    inputPaste(text);
    mobileInputEl.value = '';
  });
  // When the OS keyboard surfaces and resizes the visual viewport, the
  // cursor may end up hidden behind it. Scroll it into view so the user
  // can see what they're typing without having to scroll the page first.
  // Run on focus and on the next visual-viewport resize (keyboard opening
  // is async on Android, so an immediate scroll uses stale measurements).
  mobileInputEl.addEventListener('focus', () => {
    const scrollToCursor = () => {
      if (cursorEl && cursorEl.scrollIntoView) {
        cursorEl.scrollIntoView({ block: 'center', behavior: 'smooth' });
      }
    };
    scrollToCursor();
    if (window.visualViewport) {
      const onResize = () => {
        window.visualViewport.removeEventListener('resize', onResize);
        scrollToCursor();
      };
      window.visualViewport.addEventListener('resize', onResize);
      // Safety: if no resize fires within 500ms, drop the listener.
      setTimeout(() => window.visualViewport.removeEventListener('resize', onResize), 500);
    }
  });
}

// Tapping the pi-display focuses the hidden input — but only when the
// on-screen keypad is hidden, so we don't pop the OS keyboard on every
// click. Must run inside the synchronous click handler so iOS allows
// programmatic focus to surface the keyboard.
piDisplayEl.addEventListener('click', (e) => {
  if (!state.hideKeypad || !mobileInputEl) return;
  if (e.target === mobileInputEl) return;
  mobileInputEl.focus();
});

// Match the virtual-keyboard layout to the active sequence's alphabet.
// Digit-only sequences (pi, primes, primes-spaced, decimal sequences)
// get the numeric pad. Hex (and any future text-style alphabet) gets
// the full keyboard via inputmode=text.
function updateMobileInputMode() {
  if (!mobileInputEl) return;
  const onlyDigits = /^[0-9 ]+$/.test(state.alphabet);
  mobileInputEl.setAttribute('inputmode', onlyDigits ? 'numeric' : 'text');
}

// ---- Settings reset buttons ----
resetBtns.forEach(btn => {
  btn.addEventListener('click', () => {
    const target = btn.dataset.reset;
    if (target === 'sequence') {
      if (state.sequenceId === DEFAULT_SEQUENCE) return;
      sequenceSelect.value = DEFAULT_SEQUENCE;
      sequenceSelect.dispatchEvent(new Event('change'));
    } else if (target === 'auto-check') {
      state.practiceDelay = DEFAULT_PRACTICE_DELAY;
      localStorage.setItem(STORAGE_KEYS.practiceDelay, String(DEFAULT_PRACTICE_DELAY));
      if (!(state.mode in MODE_FIXED_DELAY)) {
        state.autoCheckSeconds = DEFAULT_PRACTICE_DELAY;
        autoSecondsInput.value = DEFAULT_PRACTICE_DELAY;
        renderDelayLabel();
        updateModeBadge();
        if (hasPending()) resetAutoCheckTimer();
      }
      updateResetVisibility();
    } else if (target === 'group-size') {
      state.groupSize = DEFAULT_GROUP_SIZE;
      groupSizeSelect.value = String(DEFAULT_GROUP_SIZE);
      localStorage.setItem(STORAGE_KEYS.groupSize, String(DEFAULT_GROUP_SIZE));
      updateResetVisibility();
      render();
    } else if (target === 'keypad-flip') {
      applyKeypadFlip(DEFAULT_KEYPAD_FLIP);
      localStorage.setItem(STORAGE_KEYS.keypadFlip, DEFAULT_KEYPAD_FLIP ? 'numpad' : 'phone');
      updateResetVisibility();
    } else if (target === 'autocheck-style') {
      state.practiceAutoCheckStyle = DEFAULT_AUTOCHECK_STYLE;
      const radio = document.querySelector(`input[name="autocheck-style"][value="${DEFAULT_AUTOCHECK_STYLE}"]`);
      if (radio) radio.checked = true;
      localStorage.setItem(STORAGE_KEYS.practiceAutoCheckStyle, DEFAULT_AUTOCHECK_STYLE);
      updateResetVisibility();
      refreshAutoCheckScheduling();
      render();
    } else if (target === 'motion-mode') {
      applyMotionMode(defaultMotionMode());
      updateResetVisibility();
      render();
    } else if (target === 'hide-keypad') {
      applyHideKeypad(false);
      updateResetVisibility();
      render();
    } else if (target === 'practice-lookahead') {
      state.practiceLookahead = DEFAULT_PRACTICE_LOOKAHEAD;
      practiceLookaheadInput.value = String(lookaheadStateToSlider(DEFAULT_PRACTICE_LOOKAHEAD));
      localStorage.setItem(STORAGE_KEYS.practiceLookahead, String(DEFAULT_PRACTICE_LOOKAHEAD));
      renderLookaheadLabel();
      updateResetVisibility();
      checkLookaheadAutoCheck();
      render();
    } else if (target === 'bullet') {
      bulletStartInput.value = String(DEFAULT_BULLET_START);
      bulletBonusInput.value = String(DEFAULT_BULLET_BONUS);
      bulletPenaltyInput.value = String(DEFAULT_BULLET_PENALTY);
      applyBulletInputs(true);
      render();
    }
  });
});

function updateResetVisibility() {
  resetBtns.forEach(btn => {
    const target = btn.dataset.reset;
    let isDefault = true;
    // The delayed-checking sub-settings are read-only outside practice, so
    // their reset (x) is force-hidden there even if the remembered practice
    // value differs from default.
    const practiceOnly = state.mode === 'practice';
    if (target === 'sequence') isDefault = state.sequenceId === DEFAULT_SEQUENCE;
    else if (target === 'auto-check') isDefault = !practiceOnly || state.practiceDelay === DEFAULT_PRACTICE_DELAY;
    else if (target === 'group-size') isDefault = state.groupSize === DEFAULT_GROUP_SIZE;
    else if (target === 'keypad-flip') isDefault = state.keypadFlipped === DEFAULT_KEYPAD_FLIP;
    else if (target === 'autocheck-style') isDefault = !practiceOnly || state.practiceAutoCheckStyle === DEFAULT_AUTOCHECK_STYLE;
    else if (target === 'motion-mode') isDefault = state.motionMode === defaultMotionMode();
    else if (target === 'hide-keypad') isDefault = state.hideKeypad === false;
    else if (target === 'practice-lookahead') isDefault = !practiceOnly || state.practiceLookahead === DEFAULT_PRACTICE_LOOKAHEAD;
    else if (target === 'bullet') {
      // Reset-to-default is also hidden once a bullet run is in flight
      // (or post-game-over), matching the lock on the three inputs — the
      // player can't retroactively change start/bonus/penalty mid-run.
      const bulletLocked = state.mode === 'bullet' && state.startTime !== null;
      isDefault = bulletLocked || (
        state.bulletStartSeconds === DEFAULT_BULLET_START
        && state.bulletBonusSeconds === DEFAULT_BULLET_BONUS
        && state.bulletPenaltySeconds === DEFAULT_BULLET_PENALTY
      );
    }
    btn.hidden = isDefault;
  });
}

// ---- Settings modal ----
function openSettings() {
  settingsModal.hidden = false;
  settingsModal.setAttribute('aria-hidden', 'false');
}
function closeSettings() {
  settingsModal.hidden = true;
  settingsModal.setAttribute('aria-hidden', 'true');
}
settingsToggle.addEventListener('click', openSettings);
modeBadge.addEventListener('click', openSettings);
settingsModal.addEventListener('click', (e) => {
  if (e.target && e.target.hasAttribute('data-close')) closeSettings();
});

// ---- Toast ----
// A short message at the bottom of the screen that fades after a few seconds.
const toastEl = document.getElementById('toast');
let toastTimer = null;
function showToast(text, ms = 3500) {
  toastEl.textContent = text;
  toastEl.hidden = false;
  // Restart the fade-in when a toast is already showing.
  toastEl.classList.remove('show');
  void toastEl.offsetWidth;
  toastEl.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toastEl.classList.remove('show');
    toastTimer = setTimeout(() => { toastEl.hidden = true; }, 250);
  }, ms);
}

// ---- Skip-digits modal ----
function openSkipModal() {
  if (!canSkip()) {
    if (skipClosedForRun()) showToast(skipClosedText());
    return;
  }
  skipCountInput.value = lastSkipAmount;
  syncSkipConfirmLabel();
  skipModal.hidden = false;
  skipModal.setAttribute('aria-hidden', 'false');
  setTimeout(() => { skipCountInput.focus(); skipCountInput.select(); }, 0);
}

function closeSkipModal() {
  skipModal.hidden = true;
  skipModal.setAttribute('aria-hidden', 'true');
}

// Keeps the confirm button's "Skip N" label, and the line saying where the
// skip lands, in sync with the number input.
function syncSkipConfirmLabel() {
  const v = parseInt(skipCountInput.value, 10);
  if (skipConfirmCountEl) skipConfirmCountEl.textContent = (!isNaN(v) && v > 0) ? String(v) : '';
  const def = SEQUENCES[state.sequenceId];
  skipResultEl.hidden = !!def.bytes || isNaN(v) || v < 1;
  if (skipResultEl.hidden) return;
  const total = def.digits.length;
  const landing = Math.min(absoluteNextIdx() + v + 1, total);
  skipResultEl.textContent = 'After skipping: digit ' + landing.toLocaleString() + ' of ' + total.toLocaleString();
}

function confirmSkipN() {
  const raw = parseInt(skipCountInput.value, 10);
  if (isNaN(raw) || raw < 1) return;
  lastSkipAmount = raw;
  skipDigits(raw);
  closeSkipModal();
}

skippedTile.addEventListener('click', openSkipModal);
skippedTile.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault();
    openSkipModal();
  }
});

// Preset chips: 1 / 10 / 100 / 1000 skip immediately on click.
skipPresetBtns.forEach(btn => {
  btn.addEventListener('click', () => {
    const n = parseInt(btn.dataset.skip, 10);
    if (isNaN(n) || n < 1) return;
    lastSkipAmount = n;
    skipDigits(n);
    closeSkipModal();
  });
});

skipConfirmBtn.addEventListener('click', confirmSkipN);

skipCountInput.addEventListener('input', syncSkipConfirmLabel);
skipCountInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    confirmSkipN();
  }
});

skipModal.addEventListener('click', (e) => {
  if (e.target && e.target.hasAttribute('data-close')) closeSkipModal();
});

// ---- Missed help modal ----
function openMissedModal() {
  missedModal.hidden = false;
  missedModal.setAttribute('aria-hidden', 'false');
}
function closeMissedModal() {
  missedModal.hidden = true;
  missedModal.setAttribute('aria-hidden', 'true');
}
missedTile.addEventListener('click', openMissedModal);
missedTile.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault();
    openMissedModal();
  }
});
missedModal.addEventListener('click', (e) => {
  if (e.target && e.target.hasAttribute('data-close')) closeMissedModal();
});

// ---- Bullet score modal ----
function openBulletScoreModal() {
  if (!bulletScoreModal) return;
  // Recompute the stats from current entries so the dialog reflects the
  // very latest state (in case applyBulletScoring just ran).
  let correct = 0, wrong = 0, missed = 0, fixed = 0, refunded = 0;
  for (const e of state.entries) {
    if (!e.checked) continue;
    missed += e.missedBefore.length;
    if (e.status === 'correct') {
      if (e.corrected) fixed += 1;
      else if (e.skipped) { /* skipped: don't count */ }
      else correct += 1;
    } else if (e.status === 'wrong') {
      wrong += 1;
    }
    if (e.bulletRefunded) refunded += 1;
  }
  const pos = absoluteNextIdx();
  const seqLabel = (SEQUENCES[state.sequenceId] && SEQUENCES[state.sequenceId].shortLabel) || state.sequenceId;
  let headline;
  if (state.bulletGameOver) {
    if (state.bulletEndReason === 'stopped') {
      const remaining = Math.max(0, state.bulletBudget - state.bulletFrozenAt);
      headline = 'Stopped with ' + formatTime(remaining) + ' remaining at digit ' +
        pos + ' of ' + seqLabel + '.';
    } else {
      headline = 'Time out at digit ' + pos + ' of ' + seqLabel + '.';
    }
  } else {
    headline = 'Run so far — digit ' + pos + ' of ' + seqLabel + '.';
  }
  document.getElementById('bullet-score-headline').textContent = headline;
  document.getElementById('bullet-score-correct').textContent = correct;
  document.getElementById('bullet-score-wrong').textContent = wrong;
  document.getElementById('bullet-score-fixed').textContent = fixed;
  document.getElementById('bullet-score-missed').textContent = missed;
  document.getElementById('bullet-score-refunded').textContent = refunded;
  document.getElementById('bullet-score-time').textContent =
    formatTime(state.bulletGameOver ? state.bulletFrozenAt :
      (state.startTime === null ? 0 : (performance.now() - state.startTime) / 1000));
  bulletScoreModal.hidden = false;
  bulletScoreModal.setAttribute('aria-hidden', 'false');
}
function closeBulletScoreModal() {
  if (!bulletScoreModal) return;
  bulletScoreModal.hidden = true;
  bulletScoreModal.setAttribute('aria-hidden', 'true');
}
if (bulletScoreModal) {
  bulletScoreModal.addEventListener('click', (e) => {
    if (e.target && e.target.hasAttribute('data-close')) closeBulletScoreModal();
  });
}

// Clicking the Correct tile re-opens the bullet score modal after a
// bullet run. (Reserved as a hook for a general per-mode stats modal
// in future.)
if (correctTile) {
  correctTile.addEventListener('click', () => {
    if (state.mode === 'bullet') openBulletScoreModal();
  });
  correctTile.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      if (state.mode === 'bullet') openBulletScoreModal();
    }
  });
}

// ---- Async load of long sequence data ----
// Each sequence marked long: true has its own file in docs/long/<id>.js. The files set window.LONG_DIGITS[id] (kept lazy so
// only the picked sequence pays the bytes). Triggered eagerly for pi (so
// the perf test and a typical first-load user both get the long version
// quickly) and on demand whenever the user picks a different sequence.
const longLoadPromises = new Map();

function loadLong(id) {
  // Tau and π in other bases are derived from pi; loading pi covers them.
  if (id === 'tau' || (SEQUENCES[id] && SEQUENCES[id].radix)) id = 'pi';
  if (!SEQUENCES[id] || !SEQUENCES[id].long) return Promise.resolve(false);
  if (longLoadPromises.has(id)) return longLoadPromises.get(id);
  const p = new Promise((resolve) => {
    const script = document.createElement('script');
    script.src = 'long/' + id + '.js';
    script.async = true;
    script.onload = () => {
      const longDigits = window.LONG_DIGITS && window.LONG_DIGITS[id];
      if (typeof longDigits === 'string' && longDigits.length > SEQUENCES[id].digits.length) {
        SEQUENCES[id].digits = longDigits;
        // Tau is derived from pi, so its length grows in step.
        if (id === 'pi') deriveTau();
        // If the user is currently on this sequence (or tau when pi
        // loaded), swap in the longer string and re-score any entries
        // beyond the short fallback.
        const active = state.sequenceId;
        if (id === 'pi') derivePiRadix(active);
        const isActive = active === id ||
          (id === 'pi' && (active === 'tau' || !!SEQUENCES[active].radix));
        if (isActive) {
          syncStateDigits();
          computeStatuses();
          render();
          updateSequenceDigitsHint();
        }
      }
      resolve(true);
    };
    script.onerror = () => {
      console.warn('Could not load long/' + id + '.js; using short fallback');
      resolve(false);
    };
    document.head.appendChild(script);
  });
  longLoadPromises.set(id, p);
  return p;
}

// ---- Load persisted settings ----
function loadPersistedSettings() {
  const savedDelay = parseInt(localStorage.getItem(STORAGE_KEYS.practiceDelay), 10);
  if (!isNaN(savedDelay) && savedDelay >= 0 && savedDelay <= MANUAL_DELAY) {
    state.practiceDelay = savedDelay;
    state.autoCheckSeconds = savedDelay;
    autoSecondsInput.value = savedDelay;
  }
  const savedGroup = parseInt(localStorage.getItem(STORAGE_KEYS.groupSize), 10);
  if (!isNaN(savedGroup) && [0, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].includes(savedGroup)) {
    state.groupSize = savedGroup;
    groupSizeSelect.value = String(savedGroup);
  }
  const savedFlip = localStorage.getItem(STORAGE_KEYS.keypadFlip);
  if (savedFlip === 'numpad' || savedFlip === 'phone') {
    applyKeypadFlip(savedFlip === 'numpad');
  } else {
    applyKeypadFlip(DEFAULT_KEYPAD_FLIP);
  }
  const savedAutoCheckStyle = localStorage.getItem(STORAGE_KEYS.practiceAutoCheckStyle);
  if (savedAutoCheckStyle === 'per-digit' || savedAutoCheckStyle === 'on-idle') {
    state.practiceAutoCheckStyle = savedAutoCheckStyle;
    const radio = document.querySelector(`input[name="autocheck-style"][value="${savedAutoCheckStyle}"]`);
    if (radio) radio.checked = true;
  }
  const savedDelayedChecking = localStorage.getItem(STORAGE_KEYS.delayedChecking);
  if (savedDelayedChecking === '0' || savedDelayedChecking === '1') {
    state.delayedChecking = savedDelayedChecking === '1';
  }
  const savedAllowManual = localStorage.getItem(STORAGE_KEYS.allowManualCheck);
  if (savedAllowManual === '0' || savedAllowManual === '1') {
    state.allowManualCheck = savedAllowManual === '1';
  }
  // Restore preZenMotion FIRST so a reload-in-zen still knows what to
  // exit back to; applyMotionMode wouldn't overwrite it (we're not
  // entering zen, just rehydrating it).
  const savedPreZen = localStorage.getItem(STORAGE_KEYS.preZenMotion);
  if (savedPreZen === 'high' || savedPreZen === 'medium' || savedPreZen === 'low') {
    state.preZenMotion = savedPreZen;
  }
  const savedMotion = localStorage.getItem(STORAGE_KEYS.motionMode);
  applyMotionMode(savedMotion || defaultMotionMode(), false);
  const savedHideKeypad = localStorage.getItem(STORAGE_KEYS.hideKeypad);
  applyHideKeypad(savedHideKeypad === '1', false);
  const savedLookahead = parseInt(localStorage.getItem(STORAGE_KEYS.practiceLookahead), 10);
  if (savedLookahead === -1) {
    state.practiceLookahead = -1;
    practiceLookaheadInput.value = String(PRACTICE_LOOKAHEAD_OFF_SLIDER);
  } else if (!isNaN(savedLookahead) && savedLookahead >= 1 && savedLookahead <= 20) {
    state.practiceLookahead = savedLookahead;
    practiceLookaheadInput.value = String(savedLookahead);
  } else {
    // No saved value, or legacy 0 (now unused) — fall back to default (∞/off).
    practiceLookaheadInput.value = String(lookaheadStateToSlider(state.practiceLookahead));
  }
  renderLookaheadLabel();
  // Bullet timing.
  const bs = parseInt(localStorage.getItem(STORAGE_KEYS.bulletStart), 10);
  const bb = parseInt(localStorage.getItem(STORAGE_KEYS.bulletBonus), 10);
  const bp = parseInt(localStorage.getItem(STORAGE_KEYS.bulletPenalty), 10);
  if (!isNaN(bs) && bs >= 5 && bs <= 3600) {
    state.bulletStartSeconds = bs;
    state.bulletBudget = bs;
    bulletStartInput.value = String(bs);
  }
  if (!isNaN(bb) && bb >= 0 && bb <= 60) {
    state.bulletBonusSeconds = bb;
    bulletBonusInput.value = String(bb);
  }
  if (!isNaN(bp) && bp >= 0 && bp <= 120) {
    state.bulletPenaltySeconds = bp;
    bulletPenaltyInput.value = String(bp);
  }
}

// ---- Pi day subtitle ----
// True if the given month/date is current anywhere on Earth (UTC-12 through
// UTC+12). The window spans 48 UTC hours: it starts when UTC+12 ticks into
// the date and ends when UTC-12 ticks out of it.
function isDateAnywhere(month, date) {
  const now = Date.now();
  for (let offset = -12; offset <= 12; offset++) {
    const t = new Date(now + offset * 3600 * 1000);
    if (t.getUTCMonth() === month && t.getUTCDate() === date) return true;
  }
  return false;
}

function applyPiDaySubtitle() {
  const el = document.getElementById('subtitle');
  if (!el) return;
  // March 14 (3/14) → Pi Day. July 22 (22/7) → Pi Approximation Day.
  if (isDateAnywhere(2, 14)) el.textContent = 'Happy pi day!';
  else if (isDateAnywhere(6, 22)) el.textContent = 'Happy Pi Approximation Day!';
}

// ---- Init ----
loadPersistedSettings();
// A #sequence in the URL (e.g. a shared #tau link) picks the starting
// sequence; otherwise pi. Normalize the hash so it matches what's shown
// (clears it for pi, drops an unknown hash). applySequence also triggers
// loadLong() for the chosen sequence.
const initialSequence = sequenceFromHash() || DEFAULT_SEQUENCE;
applySequence(initialSequence);
updateSequenceHash(initialSequence);
applyModeDefaults();
updateModeHint();
updateResetVisibility();
applyPiDaySubtitle();
render();
