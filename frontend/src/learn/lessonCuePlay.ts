/**
 * Lesson 1 (written for the DDJ-FLX4, works on any profile): CUE to
 * preview, then PLAY at the right moment, on both decks.
 *
 * manaDJ's CUE is CDJ-style: tap = back to the cue point and stop; hold =
 * play from the cue point while held, snap back on release; PLAY while
 * holding CUE = keep playing after release. "The right moment" is the 1 of
 * the other deck's bar: the step judges when the new deck's audio started
 * (the CUE press if it was a held preview, else the PLAY press) against
 * the playing deck's beat position.
 */
import type { DecodedMessage } from '../setup/controllerCheck/check';
import type { DeckNo, LessonHardware } from './hardware';
import {
  CUE_HOLD_MS,
  HELLO_STEP,
  hint,
  LOAD_STEP,
  pass,
  pressOf,
  type LiveState,
  type Step,
  type StepMemo,
  type Verdict,
} from './lesson';

/** Hit window around the 1, in beats. */
export const ON_THE_ONE_WINDOW = 0.25;
/** After this many misses the step lets the student move on. */
export const MAX_TRIES = 4;

const other = (deck: DeckNo): DeckNo => (deck === 1 ? 2 : 1);

/** Position within a 4-beat bar (0 = the 1). */
export function barPosition(beat: number): number {
  return ((beat % 4) + 4) % 4;
}

/** Signed distance to the nearest 1, in beats (negative = early). */
export function offFromOne(beat: number): number {
  const r = barPosition(beat);
  return r > 2 ? r - 4 : r;
}

/** Feedback for a start that missed the 1. */
export function missMessage(beat: number): string {
  const off = offFromOne(beat);
  const r = barPosition(beat);
  const nearest = Math.round(r) % 4;
  if (Math.abs(r - Math.round(r)) <= ON_THE_ONE_WINDOW && nearest !== 0) {
    return `That was on beat ${nearest + 1}. Wait for the 1.`;
  }
  return off < 0 ? 'A little early. Wait for the 1.' : 'A little late. Go right on the 1.';
}

function cueKeys(hw: LessonHardware, deck: DeckNo) {
  const channel = hw.deckChannel[deck];
  const isCue = (m: DecodedMessage) => m.message === 'note' && m.channel === channel && m.number === hw.note.cue;
  const isPlay = (m: DecodedMessage) => pressOf(m, channel, hw.note.play);
  return { isCue, isPlay };
}

/** Track CUE held/released in the memo. Returns 'down' | 'up' | null. */
function trackCue(msg: DecodedMessage, isCue: (m: DecodedMessage) => boolean, memo: StepMemo, now: number) {
  if (!isCue(msg)) return null;
  if (msg.value > 0) {
    memo.downAt = now;
    return 'down' as const;
  }
  return 'up' as const;
}

/** "Start this deck on the other deck's 1." */
function onTheOne(hw: LessonHardware, deck: DeckNo, group: number, line: string): Step {
  const ref = other(deck);
  const { isCue, isPlay } = cueKeys(hw, deck);
  return {
    id: `on-the-one-${deck}`,
    group,
    line,
    leds: [{ kind: 'play', deck }],
    ledCount: ref,
    panel: ref === 1 ? 'count-1' : 'count-2',
    needsMusic: true,
    hint: `Watch the count. On the 1, start Deck ${deck}.`,
    celebrateMs: 2200,
    onMidi: (msg, { memo, live, now }): Verdict => {
      const cue = trackCue(msg, isCue, memo, now);
      if (cue === 'down') {
        // A held preview starts the audio: remember where the count was.
        // (CUE on a playing deck stops it instead: the audio then starts
        // with PLAY.)
        if (live.playing[deck]) delete memo.data.cueBeat;
        else memo.data.cueBeat = live.beat[ref] ?? Number.NaN;
        memo.data.cueHeld = 1;
        return { kind: 'progress' };
      }
      if (cue === 'up') {
        memo.data.cueHeld = 0;
        return { kind: 'progress' };
      }
      if (!isPlay(msg)) return null;
      if (live.playing[deck] && !memo.data.cueHeld) {
        return hint('That paused it. Press PLAY to restart, then CUE to jump back.');
      }
      if (!live.playing[ref]) return hint(`Start Deck ${ref} first, so there is something to count.`);
      const startBeat = memo.data.cueHeld && 'cueBeat' in memo.data ? memo.data.cueBeat : live.beat[ref];
      if (startBeat === null || startBeat === undefined || Number.isNaN(startBeat)) {
        return pass('Started! (This track has no beatgrid, so I can’t count it.)');
      }
      if (Math.abs(offFromOne(startBeat)) <= ON_THE_ONE_WINDOW) return pass('Right on the 1!');
      memo.count.tries = (memo.count.tries ?? 0) + 1;
      if (memo.count.tries >= MAX_TRIES) return pass('Close enough. It gets easier with practice!');
      return hint(`${missMessage(startBeat)} Press CUE to jump back and try again.`);
    },
  };
}

export function cuePlaySteps(hw: LessonHardware): Step[] {
  const cue1 = cueKeys(hw, 1);
  const cueTap = (deck: DeckNo, group: number, line: string, success: string): Step => {
    const { isCue } = cueKeys(hw, deck);
    return {
      id: `cue-tap-${deck}`,
      group,
      line,
      leds: [{ kind: 'cue', deck }],
      needsMusic: true,
      hint: `CUE is the round button above PLAY on Deck ${deck}.`,
      success,
      celebrateMs: 1600,
      onMidi: (msg) => (isCue(msg) && msg.value > 0 ? pass() : null),
    };
  };
  const cueHold = (deck: DeckNo, group: number, line: string): Step => {
    const { isCue } = cueKeys(hw, deck);
    return {
      id: `cue-hold-${deck}`,
      group,
      line,
      leds: [{ kind: 'cue', deck }],
      needsMusic: true,
      hint: `Hold the blinking CUE on Deck ${deck}, then let go.`,
      success: 'Hold to listen, let go to snap back.',
      celebrateMs: 1600,
      onMidi: (msg, { memo, now }) => {
        const cue = trackCue(msg, isCue, memo, now);
        if (cue === 'down') return { kind: 'progress' };
        if (cue !== 'up' || memo.downAt === null) return null;
        const held = now - memo.downAt;
        memo.downAt = null;
        return held >= CUE_HOLD_MS ? pass() : hint('Hold it a little longer, listen, then let go.');
      },
    };
  };
  const sync = (deck: DeckNo, group: number): Step => ({
    id: `sync-${deck}`,
    group,
    line: `Press BEAT SYNC on Deck ${deck}, so both decks share one tempo.`,
    leds: [{ kind: 'sync', deck }],
    panel: 'bpm',
    needsMusic: true,
    hint: `BEAT SYNC is blinking above Deck ${deck}’s tempo slider.`,
    success: 'Same tempo. Now only the timing is up to you.',
    celebrateMs: 2000,
    onMidi: (msg, { memo }) => {
      if (pressOf(msg, hw.deckChannel[deck], hw.note.sync)) memo.armed = true;
      return null;
    },
    liveDone: ({ memo, live }) => {
      if (!memo.armed) return null;
      const { 1: a, 2: b } = live.bpm;
      if (a === null || b === null) return pass();
      return live.synced[deck] && Math.abs(a - b) < 0.1 ? pass() : null;
    },
  });

  const steps: Step[] = [
    HELLO_STEP,
    LOAD_STEP,
    cueTap(1, 2, 'Tap CUE on Deck 1. The track goes to its start point, the cue point.', 'That spot is the cue point.'),
    cueHold(1, 2, 'Now hold CUE. You hear the track. Let go: it snaps back.'),
    {
      id: 'cue-play-1',
      group: 3,
      line: 'Hold CUE, press PLAY while holding, then let go of CUE.',
      leds: [{ kind: 'cue', deck: 1 }, { kind: 'play', deck: 1 }],
      needsMusic: true,
      hint: 'Hold CUE down first, then press PLAY with your other finger.',
      success: 'It keeps playing. That’s how you start a track.',
      celebrateMs: 2000,
      onMidi: (msg, { memo, live, now }) => {
        const cue = trackCue(msg, cue1.isCue, memo, now);
        if (cue === 'down') {
          memo.data.cueHeld = 1;
          return { kind: 'progress' };
        }
        if (cue === 'up') {
          memo.data.cueHeld = 0;
          return { kind: 'progress' };
        }
        if (!cue1.isPlay(msg)) return null;
        if (memo.data.cueHeld) {
          memo.armed = true;
          return { kind: 'progress' };
        }
        return live.playing[1]
          ? hint('That paused it. Hold CUE first, then press PLAY.')
          : hint('Playing works too, but try it while holding CUE. Press CUE to go back.');
      },
      liveDone: ({ memo, live }) => (memo.armed && !memo.data.cueHeld && live.playing[1] ? pass() : null),
    },
    sync(2, 4),
    cueTap(2, 4, 'Deck 2: tap CUE to go to its start point.', 'Deck 2 is ready at its cue point.'),
    cueHold(2, 4, 'Hold Deck 2’s CUE to hear how it starts. Let go to snap back.'),
    onTheOne(hw, 2, 5, 'Count Deck 1: 1, 2, 3, 4. On the next 1, press PLAY on Deck 2.'),
    {
      id: 'stop-1',
      group: 6,
      line: 'Now the other way. Press CUE on Deck 1: it stops and jumps back.',
      leds: [{ kind: 'cue', deck: 1 }],
      needsMusic: true,
      hint: 'Press the blinking CUE on Deck 1.',
      success: 'Deck 1 is waiting at its cue point.',
      onMidi: (msg, { memo }) => {
        if (cue1.isCue(msg) && msg.value > 0) memo.armed = true;
        return null;
      },
      liveDone: ({ memo, live }) => (memo.armed && !live.playing[1] ? pass() : null),
    },
    sync(1, 6),
    onTheOne(hw, 1, 7, 'Count Deck 2. On the 1, start Deck 1 (hold CUE + PLAY, or just PLAY).'),
  ];
  return steps;
}

/** For tests: a LiveState with both decks loaded. */
export function liveWith(patch: Partial<LiveState>): LiveState {
  return {
    loaded: { 1: true, 2: true },
    playing: { 1: false, 2: false },
    bpm: { 1: 124, 2: 124 },
    synced: { 1: false, 2: false },
    beat: { 1: null, 2: null },
    ...patch,
  };
}
