/**
 * Learn the decks — the pure lesson engine. MIDI messages, live
 * Deck readings and clock ticks in; lesson state out. No Web MIDI, no
 * engine, no React: LearnDecksCoach is the glue, lessonLeds.ts turns the
 * current step into light messages.
 *
 * Sync-first: the student presses SYNC before anything else touches tempo,
 * and beatmatching by ear is replaced by a phase meter.
 */
import type { DecodedMessage } from '../setup/controllerCheck/check';

import type { DeckNo, LessonHardware } from './hardware';

export type { DeckNo } from './hardware';

/** One light the lesson may point at. */
export type LedTarget =
  | { kind: 'play' | 'cue' | 'sync' | 'pfl'; deck: DeckNo }
  | { kind: 'pad'; deck: DeckNo; pad: number };

/** On-screen stand-ins for controls without lights. */
export type ScreenControl =
  | 'channel-fader-1'
  | 'channel-fader-2'
  | 'tempo-1'
  | 'crossfader'
  | 'jog-top-1'
  | 'jog-edge-1'
  | 'eq-low-2'
  | 'filter-2'
  | 'browse-load';

/** What the coach shows under the line (live readouts). */
export type Panel = 'fader' | 'bpm' | 'phase' | 'phrase' | 'crossfader' | 'count-1' | 'count-2' | null;

/** Live Deck readings the coach samples every tick. */
export interface LiveState {
  loaded: Record<DeckNo, boolean>;
  playing: Record<DeckNo, boolean>;
  bpm: Record<DeckNo, number | null>;
  synced: Record<DeckNo, boolean>;
  /** Beat coordinate on the live grid (null = paused/gridless). */
  beat: Record<DeckNo, number | null>;
}

export const EMPTY_LIVE: LiveState = {
  loaded: { 1: false, 2: false },
  playing: { 1: false, 2: false },
  bpm: { 1: null, 2: null },
  synced: { 1: false, 2: false },
  beat: { 1: null, 2: null },
};

/** Per-step scratch memory (reset whenever the step changes). */
export interface StepMemo {
  /** Lowest/highest 7-bit value seen per control key this step. */
  min: Record<string, number>;
  max: Record<string, number>;
  /** Last value per control key. */
  last: Record<string, number>;
  /** Count of messages per control key. */
  count: Record<string, number>;
  /** When the expected button went down (hold detection). */
  downAt: number | null;
  /** A sub-goal reached (e.g. "pulled down first"). */
  armed: boolean;
  /** When a live condition started holding (stability). */
  holdingSince: number | null;
  /** Free-form per-step numbers (e.g. the beat a CUE preview began on). */
  data: Record<string, number>;
}

export interface StepContext {
  memo: StepMemo;
  live: LiveState;
  now: number;
}

/** A step's verdict on one message. */
export type Verdict =
  | { kind: 'pass'; message?: string }
  | { kind: 'hint'; message: string }
  | { kind: 'progress' }
  | null;

export interface Step {
  id: string;
  /** Group number shown to the student ("Step 4 of 8"). */
  group: number;
  /** One short line, big. */
  line: string;
  /** Lights to blink while the step waits. */
  leds?: readonly LedTarget[];
  /** Flash the step's lights on this deck's beats instead (a visual
   * count: long on the 1, short on 2–4). */
  ledCount?: DeckNo;
  /** On-screen highlight for light-less controls. */
  screen?: ScreenControl;
  panel?: Panel;
  /** Shown while celebrating a pass (defaults to "Nice!"). */
  success?: string;
  /** How long the success line stays before advancing. */
  celebrateMs?: number;
  /** Judge one MIDI message. Return null to ignore it. */
  onMidi?: (msg: DecodedMessage, ctx: StepContext) => Verdict;
  /** Pass on live state alone (checked every tick). */
  liveDone?: (ctx: StepContext) => Verdict;
  /** Gentle hint for any other button press. */
  hint: string;
  /** The step needs both Decks loaded (warn otherwise). */
  needsMusic?: boolean;
  /** Bonus steps (9+) are skipped by "Finish basics". */
  bonus?: boolean;
}

// ── message helpers ─────────────────────────────────────────────────────

export const keyOf = (msg: Pick<DecodedMessage, 'message' | 'channel' | 'number'>) =>
  `${msg.message}:${msg.channel}:${msg.number}`;

export function isPress(msg: DecodedMessage): boolean {
  return msg.message === 'note' && msg.value > 0;
}

export function pressOf(msg: DecodedMessage, channel: number, note: number): boolean {
  return isPress(msg) && msg.channel === channel && msg.number === note;
}

export function ccOf(msg: DecodedMessage, channel: number, numbers: number | readonly number[]): boolean {
  const list = typeof numbers === 'number' ? [numbers] : numbers;
  return msg.message === 'cc' && msg.channel === channel && list.includes(msg.number);
}


/** Beats until the next 16-bar (64-beat) phrase boundary, or null. */
export function beatsToPhrase(beat: number | null, phraseBeats = 64): number | null {
  if (beat === null || !Number.isFinite(beat)) return null;
  const into = ((beat % phraseBeats) + phraseBeats) % phraseBeats;
  return phraseBeats - into;
}

/** Signed beat-phase offset of deck 1 against deck 2, in beats (−0.5..0.5). */
export function phaseOffset(live: LiveState): number | null {
  const a = live.beat[1];
  const b = live.beat[2];
  if (a === null || b === null) return null;
  let d = (a - b) % 1;
  if (d > 0.5) d -= 1;
  if (d < -0.5) d += 1;
  return d;
}

export const pass = (message?: string): Verdict => ({ kind: 'pass', message });
export const hint = (message: string): Verdict => ({ kind: 'hint', message });

export const HELLO_MS = 3200;
export const CUE_HOLD_MS = 700;

/** The first step of every lesson: the lights sweep, then it moves on. */
export const HELLO_STEP: Step = {
  id: 'hello',
  group: 1,
  line: 'Hi! The blinking light always shows you what to press next.',
  hint: 'Just watch the lights for a second.',
  success: "Let's go.",
  celebrateMs: 600,
  liveDone: ({ memo, now }) => {
    if (memo.holdingSince === null) return null;
    return now - memo.holdingSince >= HELLO_MS ? { kind: 'pass' } : null;
  },
};

/** Load a track on each deck (passes on live state). */
export const LOAD_STEP: Step = {
  id: 'load',
  group: 1,
  line: 'Load a track on Deck 1 (left) and Deck 2 (right).',
  screen: 'browse-load',
  hint: 'Turn BROWSE to pick a track, then press LOAD on the side you want.',
  success: 'Two tracks ready.',
  liveDone: ({ live }) => (live.loaded[1] && live.loaded[2] ? { kind: 'pass' } : null),
};

// ── the basics (12 groups) ──────────────────────────────────────────────

export function basicSteps(hw: LessonHardware): Step[] {
const ch = (deck: DeckNo) => hw.deckChannel[deck];
const pressStep = (
  id: string,
  group: number,
  deck: DeckNo,
  kind: 'play' | 'cue' | 'sync' | 'pfl',
  line: string,
  hintText: string,
  extra: Partial<Step> = {}
): Step => ({
  id,
  group,
  line,
  leds: [{ kind, deck }],
  hint: hintText,
  needsMusic: true,
  onMidi: (msg) => (pressOf(msg, ch(deck), hw.note[kind]) ? pass() : null),
  ...extra,
});

const steps: Step[] = [
  HELLO_STEP,
  LOAD_STEP,
  pressStep('play-1', 2, 1, 'play', 'Press PLAY on Deck 1.', 'PLAY is the blinking ▶❚❚ at the bottom left.', {
    success: 'Music!',
  }),
  pressStep('cue-tap', 2, 1, 'cue', 'Tap CUE. The track jumps back to its start point and stops.', 'CUE is just above PLAY on the left.', {
    success: 'CUE = back to the start point.',
  }),
  {
    id: 'cue-hold',
    group: 2,
    line: 'Now hold CUE down. It plays while you hold, and snaps back when you let go.',
    leds: [{ kind: 'cue', deck: 1 }],
    needsMusic: true,
    hint: 'Hold the blinking CUE, then let go.',
    success: 'Hold to preview, let go to return.',
    onMidi: (msg, { memo, now }) => {
      if (msg.message !== 'note' || msg.channel !== ch(1) || msg.number !== hw.note.cue) return null;
      if (msg.value > 0) {
        memo.downAt = now;
        return { kind: 'progress' };
      }
      if (memo.downAt === null) return null;
      const held = now - memo.downAt;
      memo.downAt = null;
      return held >= CUE_HOLD_MS ? pass() : hint('Hold it a little longer this time…');
    },
  },
  pressStep('play-1-again', 2, 1, 'play', 'Press PLAY to let it run.', 'PLAY is blinking on the left.', {
    success: 'Rolling.',
  }),
  {
    id: 'fader-1',
    group: 3,
    line: 'Pull Deck 1’s channel fader down, then push it all the way up.',
    screen: 'channel-fader-1',
    panel: 'fader',
    needsMusic: true,
    hint: 'The channel fader is the tall slider on the left of the mixer.',
    success: 'The fader is the volume. The meter lights show how loud it is.',
    celebrateMs: 1800,
    onMidi: (msg, { memo }) => {
      if (!ccOf(msg, ch(1), hw.cc.channelFader)) return null;
      if (msg.value <= 12) memo.armed = true;
      if (memo.armed && msg.value >= 115) return pass();
      return { kind: 'progress' };
    },
  },
  pressStep(
    'play-2',
    4,
    2,
    'play',
    'Start Deck 2 with its PLAY. Leave its fader down, so only you know.',
    'Deck 2 is the right side. PLAY is blinking at the bottom right.'
  ),
  {
    id: 'sync-2',
    group: 4,
    line: 'Press SYNC on Deck 2.',
    leds: [{ kind: 'sync', deck: 2 }],
    panel: 'bpm',
    needsMusic: true,
    hint: 'SYNC is blinking on the right deck, above CUE.',
    success: 'BPM is beats per minute. SYNC made Deck 2 match Deck 1.',
    celebrateMs: 2600,
    onMidi: (msg, { memo }) => {
      if (pressOf(msg, ch(2), hw.note.sync)) memo.armed = true;
      return null;
    },
    liveDone: ({ memo, live }) => {
      if (!memo.armed) return null;
      const { 1: a, 2: b } = live.bpm;
      // The press alone is enough when BPM is unreadable (no grid).
      if (a === null || b === null) return pass();
      return live.synced[2] && Math.abs(a - b) < 0.1 ? pass() : null;
    },
  },
  {
    id: 'tempo-1',
    group: 5,
    line: 'Move Deck 1’s TEMPO slider. Watch Deck 2 follow.',
    screen: 'tempo-1',
    panel: 'bpm',
    needsMusic: true,
    hint: 'TEMPO is the long slider at the far left edge.',
    success: 'With SYNC on, both decks move together.',
    celebrateMs: 2000,
    onMidi: (msg, { memo }) => {
      if (!ccOf(msg, ch(1), hw.cc.tempo)) return null;
      const k = 'tempo';
      memo.min[k] = Math.min(memo.min[k] ?? msg.value, msg.value);
      memo.max[k] = Math.max(memo.max[k] ?? msg.value, msg.value);
      return memo.max[k] - memo.min[k] >= 16 ? pass() : { kind: 'progress' };
    },
  },
  pressStep(
    'pfl-2',
    6,
    2,
    'pfl',
    'Headphones on. Press Deck 2’s headphone CUE: now only you hear it.',
    'The headphone CUE is the small button above Deck 2’s channel fader.',
    { success: 'This is how DJs listen ahead.', celebrateMs: 1600 }
  ),
  {
    id: 'xfader-left',
    group: 7,
    line: 'Slide the crossfader all the way left, to Deck 1.',
    screen: 'crossfader',
    panel: 'crossfader',
    needsMusic: true,
    hint: 'The crossfader is the sideways slider at the bottom of the mixer.',
    onMidi: (msg) => {
      if (!ccOf(msg, hw.global, hw.cc.crossfader)) return null;
      return msg.value <= 10 ? pass() : { kind: 'progress' };
    },
  },
  {
    id: 'fader-2-up',
    group: 7,
    line: 'Push Deck 2’s channel fader up. The crossfader still hides it.',
    screen: 'channel-fader-2',
    needsMusic: true,
    hint: 'Deck 2’s channel fader is the tall slider on the right of the mixer.',
    onMidi: (msg) => {
      if (!ccOf(msg, ch(2), hw.cc.channelFader)) return null;
      return msg.value >= 115 ? pass() : { kind: 'progress' };
    },
  },
  {
    id: 'xfader-right',
    group: 7,
    line: 'Now slowly slide the crossfader to the right.',
    screen: 'crossfader',
    panel: 'crossfader',
    needsMusic: true,
    hint: 'Slide the crossfader slowly to the right.',
    success: 'That was your first transition!',
    celebrateMs: 2200,
    onMidi: (msg) => {
      if (!ccOf(msg, hw.global, hw.cc.crossfader)) return null;
      return msg.value >= 117 ? pass() : { kind: 'progress' };
    },
  },
  {
    id: 'jog-top',
    group: 8,
    line: 'Press on top of Deck 1’s jog wheel and wiggle it: that’s a scratch.',
    screen: 'jog-top-1',
    needsMusic: true,
    hint: 'Deck 1 is out of the mix now, so it’s safe to play with. Touch the top of the left wheel.',
    success: 'Top of the wheel grabs the record.',
    onMidi: (msg, { memo }) => {
      if (ccOf(msg, ch(1), hw.cc.jogEdge)) return hint('That’s the edge. Press down on the shiny top.');
      if (!ccOf(msg, ch(1), hw.cc.jogTop)) return null;
      memo.count.top = (memo.count.top ?? 0) + 1;
      return memo.count.top >= 12 ? pass() : { kind: 'progress' };
    },
  },
  {
    id: 'jog-edge',
    group: 8,
    line: 'Now turn only the outer edge of Deck 1’s wheel. It nudges the track.',
    screen: 'jog-edge-1',
    panel: 'phase',
    needsMusic: true,
    hint: 'Turn the ridged outer ring, not the top.',
    success: 'The edge speeds it up or slows it down a little.',
    celebrateMs: 1800,
    onMidi: (msg, { memo }) => {
      if (ccOf(msg, ch(1), hw.cc.jogTop)) return hint('That’s the top. Turn the outer ring instead.');
      if (!ccOf(msg, ch(1), hw.cc.jogEdge)) return null;
      memo.count.edge = (memo.count.edge ?? 0) + 1;
      return memo.count.edge >= 8 ? pass() : { kind: 'progress' };
    },
  },
  {
    id: 'phase-center',
    group: 8,
    line: 'Get the phase meter back to the middle. Nudge if you need to.',
    screen: 'jog-edge-1',
    panel: 'phase',
    needsMusic: true,
    hint: 'Watch the phase meter and nudge the edge of Deck 1.',
    success: 'Locked in. Basics done!',
    celebrateMs: 2200,
    liveDone: ({ memo, live, now }) => {
      const off = phaseOffset(live);
      // No readable phase (paused/gridless): don't strand the student.
      if (off === null) return null;
      if (Math.abs(off) <= 0.04) {
        memo.holdingSince ??= now;
        return now - memo.holdingSince >= 1000 ? pass() : null;
      }
      memo.holdingSince = null;
      return null;
    },
  },
  // ── bonus ──
  {
    id: 'eq-low-down',
    group: 9,
    bonus: true,
    line: 'Turn Deck 2’s LOW knob all the way down. The bass disappears.',
    screen: 'eq-low-2',
    panel: 'phrase',
    needsMusic: true,
    hint: 'LOW is the bottom knob of the three EQ knobs on Deck 2’s channel.',
    onMidi: (msg) => {
      if (!ccOf(msg, ch(2), hw.cc.eqLow)) return null;
      return msg.value <= 8 ? pass() : { kind: 'progress' };
    },
  },
  {
    id: 'eq-low-up',
    group: 9,
    bonus: true,
    line: 'When the countdown hits 0, bring the LOW back up: the new phrase.',
    screen: 'eq-low-2',
    panel: 'phrase',
    needsMusic: true,
    hint: 'Wait for the countdown, then turn LOW back up.',
    celebrateMs: 2400,
    onMidi: (msg, { live }) => {
      if (!ccOf(msg, ch(2), hw.cc.eqLow) || msg.value < 100) return null;
      const left = beatsToPhrase(live.beat[2]);
      if (left === null) return pass('Bass is back!');
      const off = Math.min(left, 64 - left);
      if (off <= 2) return pass('Right on the phrase!');
      return pass(left > 32 ? `About ${Math.round(64 - left)} beats late. Close!` : `About ${Math.round(left)} beats early. Close!`);
    },
  },
  {
    id: 'filter-2',
    group: 10,
    bonus: true,
    line: 'Turn Deck 2’s FILTER left, then right, then back to the middle.',
    screen: 'filter-2',
    needsMusic: true,
    hint: 'FILTER is the knob below the EQs on Deck 2’s channel.',
    success: 'Left = darker, right = thinner. Great for build-ups.',
    celebrateMs: 2000,
    onMidi: (msg, { memo }) => {
      if (!ccOf(msg, hw.global, hw.cc.filter[2])) return null;
      const k = 'filter';
      memo.min[k] = Math.min(memo.min[k] ?? msg.value, msg.value);
      memo.max[k] = Math.max(memo.max[k] ?? msg.value, msg.value);
      const swept = memo.min[k] <= 24 && memo.max[k] >= 104;
      return swept && msg.value >= 54 && msg.value <= 74 ? pass() : { kind: 'progress' };
    },
  },
  {
    id: 'hotcue-set',
    group: 11,
    bonus: true,
    line: 'Press HOT CUE above Deck 2’s pads, then pad 1 to save this spot.',
    leds: [{ kind: 'pad', deck: 2, pad: 1 }],
    needsMusic: true,
    hint: 'Switch the pads to HOT CUE mode (the button above the pads), then press pad 1.',
    success: 'Saved.',
    onMidi: (msg) => (pressOf(msg, hw.padChannel[2], 0) ? pass() : padModeHint(msg)),
  },
  {
    id: 'hotcue-jump',
    group: 11,
    bonus: true,
    line: 'Press pad 1 again. You jump straight back to that spot.',
    leds: [{ kind: 'pad', deck: 2, pad: 1 }],
    needsMusic: true,
    hint: 'Press the blinking pad 1 on Deck 2.',
    success: 'Hot cues are your bookmarks.',
    celebrateMs: 1600,
    onMidi: (msg) => (pressOf(msg, hw.padChannel[2], 0) ? pass() : padModeHint(msg)),
  },
  // ── first mix: Deck 2 → Deck 1 ──
  pressStep('mix-pfl-1', 12, 1, 'pfl', 'Your first mix! Cue Deck 1 in your headphones.', 'Press the headphone CUE above Deck 1’s fader.', {
    bonus: true,
  }),
  pressStep('mix-sync-1', 12, 1, 'sync', 'Press SYNC on Deck 1.', 'SYNC is blinking on the left deck.', {
    bonus: true,
    panel: 'bpm',
  }),
  {
    id: 'mix-play-1',
    group: 12,
    bonus: true,
    line: 'Make sure Deck 1 is playing.',
    leds: [{ kind: 'play', deck: 1 }],
    needsMusic: true,
    hint: 'PLAY is blinking on the left deck.',
    liveDone: ({ live }) => (live.playing[1] ? pass() : null),
  },
  {
    id: 'mix-fader-1',
    group: 12,
    bonus: true,
    line: 'Push Deck 1’s channel fader all the way up.',
    screen: 'channel-fader-1',
    needsMusic: true,
    hint: 'Deck 1’s channel fader is on the left of the mixer.',
    onMidi: (msg) => (ccOf(msg, ch(1), hw.cc.channelFader) ? (msg.value >= 115 ? pass() : { kind: 'progress' }) : null),
  },
  {
    id: 'mix-xfader',
    group: 12,
    bonus: true,
    line: 'Slide the crossfader back to the left, nice and smooth.',
    screen: 'crossfader',
    panel: 'crossfader',
    needsMusic: true,
    hint: 'Slide the crossfader to the left.',
    success: 'You just mixed two tracks. You’re a DJ now!',
    celebrateMs: 3000,
    onMidi: (msg) => (ccOf(msg, hw.global, hw.cc.crossfader) ? (msg.value <= 10 ? pass() : { kind: 'progress' }) : null),
  },
];

function padModeHint(msg: DecodedMessage): Verdict {
  if (isPress(msg) && msg.channel === hw.padChannel[2]) {
    return hint('The pads are in another mode. Press HOT CUE above the pads first.');
  }
  return null;
}

return steps;
}

// ── state machine ───────────────────────────────────────────────────────

/** A lesson: the controller it runs on and its steps. */
export interface Lesson {
  id: string;
  title: string;
  hw: LessonHardware;
  steps: readonly Step[];
  /** Groups shown as "Step n of N" (bonus groups beyond it). */
  groups: number;
}

export interface LessonState {
  lesson: Lesson;
  index: number;
  memo: StepMemo;
  /** Set while celebrating a pass; the next tick after celebrateMs advances. */
  passed: { at: number; message: string } | null;
  hint: { message: string; at: number } | null;
  /** Lesson finished (past the last step). */
  done: boolean;
  /** A message arrived from Deck 3/4's layer — remind about DECK. */
  layerWarning: boolean;
}

export type LessonEvent =
  | { type: 'midi'; msg: DecodedMessage; now: number; live: LiveState }
  | { type: 'tick'; now: number; live: LiveState }
  | { type: 'back' }
  | { type: 'skip'; now: number }
  | { type: 'restart' }
  | { type: 'goto'; index: number }
  | { type: 'lesson'; lesson: Lesson };

export function freshMemo(): StepMemo {
  return { min: {}, max: {}, last: {}, count: {}, downAt: null, armed: false, holdingSince: null, data: {} };
}

/** Steps write into their memo; the reducer hands them a private copy so
 * it stays pure (React may run it twice). */
function cloneMemo(m: StepMemo): StepMemo {
  return { ...m, min: { ...m.min }, max: { ...m.max }, last: { ...m.last }, count: { ...m.count }, data: { ...m.data } };
}

export function initialLesson(lesson: Lesson): LessonState {
  return { lesson, index: 0, memo: freshMemo(), passed: null, hint: null, done: false, layerWarning: false };
}

function at(lesson: Lesson, index: number): LessonState {
  const clamped = Math.max(0, Math.min(index, lesson.steps.length));
  return { ...initialLesson(lesson), index: clamped, done: clamped >= lesson.steps.length };
}

export const DEFAULT_CELEBRATE_MS = 900;

function celebrate(state: LessonState, now: number, message?: string): LessonState {
  const step = state.lesson.steps[state.index];
  return { ...state, passed: { at: now, message: message ?? step.success ?? 'Nice!' }, hint: null };
}

export function reduceLesson(state: LessonState, event: LessonEvent): LessonState {
  const { lesson } = state;
  switch (event.type) {
    case 'lesson':
      return event.lesson === lesson ? state : initialLesson(event.lesson);
    case 'restart':
      return initialLesson(lesson);
    case 'back':
      return at(lesson, state.index - 1);
    case 'skip':
      return at(lesson, state.index + 1);
    case 'goto':
      return at(lesson, event.index);
    case 'tick': {
      if (state.done) return state;
      const step = lesson.steps[state.index];
      if (state.passed) {
        const wait = step.celebrateMs ?? DEFAULT_CELEBRATE_MS;
        return event.now - state.passed.at >= wait ? at(lesson, state.index + 1) : state;
      }
      if (step.id === 'hello' && state.memo.holdingSince === null) {
        state = { ...state, memo: { ...cloneMemo(state.memo), holdingSince: event.now } };
      }
      if (!step.liveDone) return state;
      const memo = cloneMemo(state.memo);
      const verdict = step.liveDone({ memo, live: event.live, now: event.now });
      state = { ...state, memo };
      if (verdict?.kind === 'pass') return celebrate(state, event.now, verdict.message);
      if (verdict?.kind === 'hint') return { ...state, hint: { message: verdict.message, at: event.now } };
      return state;
    }
    case 'midi': {
      if (state.done || state.passed) return state;
      const { msg, now, live } = event;
      const step = lesson.steps[state.index];
      const memo = cloneMemo(state.memo);
      memo.last[keyOf(msg)] = msg.value;
      const verdict = step.onMidi?.(msg, { memo, live, now }) ?? null;
      const next = { ...state, memo };
      if (verdict?.kind === 'pass') return celebrate(next, now, verdict.message);
      if (verdict?.kind === 'hint') return { ...next, hint: { message: verdict.message, at: now } };
      if (verdict?.kind === 'progress') return next;
      // An unrelated button press: gentle hint, never a penalty.
      if (isPress(msg) && !lesson.hw.quietNotes.includes(msg.number)) {
        if (lesson.hw.layerChannels.includes(msg.channel)) {
          return {
            ...next,
            layerWarning: true,
            hint: { message: 'That side is on Deck 3/4. Press DECK on that side to come back.', at: now },
          };
        }
        return { ...next, hint: { message: step.hint, at: now } };
      }
      return next;
    }
  }
}

/** Index of the first bonus step (−1 when the lesson has none). */
export function firstBonusIndex(lesson: Lesson): number {
  return lesson.steps.findIndex((s) => s.bonus);
}
