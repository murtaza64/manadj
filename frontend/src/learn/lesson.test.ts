import { describe, expect, it } from 'vitest';
import type { DecodedMessage } from '../setup/controllerCheck/check';
import {
  beatsToPhrase,
  CUE_HOLD_MS,
  EMPTY_LIVE,
  firstBonusIndex,
  HELLO_MS,
  initialLesson,
  phaseOffset,
  reduceLesson,
  type LessonState,
  type LiveState,
} from './lesson';
import { SB2_BASICS } from './lessons';

const STEPS = SB2_BASICS.steps;
const FIRST_BONUS_INDEX = firstBonusIndex(SB2_BASICS);

const note = (channel: number, number: number, value = 127): DecodedMessage => ({ message: 'note', channel, number, value });
const cc = (channel: number, number: number, value: number): DecodedMessage => ({ message: 'cc', channel, number, value });

const LOADED: LiveState = {
  ...EMPTY_LIVE,
  loaded: { 1: true, 2: true },
  playing: { 1: true, 2: true },
  bpm: { 1: 124, 2: 124 },
  synced: { 1: false, 2: true },
};

const idx = (id: string) => STEPS.findIndex((s) => s.id === id);
const goto = (id: string) => reduceLesson(initialLesson(SB2_BASICS), { type: 'goto', index: idx(id) });
const midi = (s: LessonState, msg: DecodedMessage, now = 1000, live = LOADED) => reduceLesson(s, { type: 'midi', msg, now, live });
const tick = (s: LessonState, now: number, live = LOADED) => reduceLesson(s, { type: 'tick', now, live });
/** Finish the celebration and land on the next step. */
const advance = (s: LessonState) => tick(s, (s.passed?.at ?? 0) + 10_000);

describe('lesson steps', () => {
  it('hello passes on its own after the sweep', () => {
    let s = tick(initialLesson(SB2_BASICS), 0);
    expect(s.passed).toBeNull();
    s = tick(s, HELLO_MS + 1);
    expect(s.passed).not.toBeNull();
    expect(STEPS[advance(s).index].id).toBe('load');
  });

  it('load passes once both decks hold a track', () => {
    let s = goto('load');
    s = tick(s, 0, EMPTY_LIVE);
    expect(s.passed).toBeNull();
    s = tick(s, 50, LOADED);
    expect(s.passed).not.toBeNull();
  });

  it('the right press advances; a wrong press only hints', () => {
    let s = goto('play-1');
    s = midi(s, note(1, 11)); // deck 2 PLAY
    expect(s.passed).toBeNull();
    expect(s.hint?.message).toMatch(/PLAY/);
    s = midi(s, note(0, 11)); // deck 1 PLAY
    expect(s.passed).not.toBeNull();
    expect(s.hint).toBeNull();
    expect(STEPS[advance(s).index].id).toBe('cue-tap');
  });

  it('ignores releases, jog touches and the deck toggle', () => {
    let s = goto('play-1');
    s = midi(s, note(1, 11, 0));
    s = midi(s, note(1, 54));
    s = midi(s, note(0, 114));
    expect(s.hint).toBeNull();
    expect(s.passed).toBeNull();
  });

  it('warns when a side is on its Deck 3/4 layer', () => {
    const s = midi(goto('play-1'), note(2, 11));
    expect(s.layerWarning).toBe(true);
    expect(s.hint?.message).toMatch(/DECK/);
  });

  it('CUE hold needs at least the hold time', () => {
    let s = goto('cue-hold');
    s = midi(s, note(0, 12), 1000);
    s = midi(s, note(0, 12, 0), 1000 + CUE_HOLD_MS - 300);
    expect(s.passed).toBeNull();
    expect(s.hint?.message).toMatch(/longer/);
    s = midi(s, note(0, 12), 3000);
    s = midi(s, note(0, 12, 0), 3000 + CUE_HOLD_MS + 50);
    expect(s.passed).not.toBeNull();
  });

  it('channel fader must go down before up', () => {
    let s = goto('fader-1');
    s = midi(s, cc(0, 19, 127));
    expect(s.passed).toBeNull();
    s = midi(s, cc(0, 19, 5));
    s = midi(s, cc(0, 19, 120));
    expect(s.passed).not.toBeNull();
  });

  it('SYNC passes once Deck 2 is synced at the same BPM', () => {
    let s = goto('sync-2');
    s = midi(s, note(1, 88));
    s = tick(s, 1100, { ...LOADED, synced: { 1: false, 2: false }, bpm: { 1: 124, 2: 128 } });
    expect(s.passed).toBeNull();
    s = tick(s, 1150, LOADED);
    expect(s.passed?.message).toMatch(/BPM/);
  });

  it('SYNC press alone is enough without readable BPM', () => {
    let s = midi(goto('sync-2'), note(1, 88));
    s = tick(s, 1100, { ...LOADED, bpm: { 1: null, 2: null } });
    expect(s.passed).not.toBeNull();
  });

  it('tempo slider needs real travel', () => {
    let s = goto('tempo-1');
    s = midi(s, cc(0, 0, 64));
    s = midi(s, cc(0, 0, 70));
    expect(s.passed).toBeNull();
    s = midi(s, cc(0, 0, 82));
    expect(s.passed).not.toBeNull();
  });

  it('crossfader transition: left, fader 2 up, right', () => {
    let s = goto('xfader-left');
    s = advance(midi(s, cc(6, 31, 2)));
    expect(STEPS[s.index].id).toBe('fader-2-up');
    s = advance(midi(s, cc(1, 19, 127)));
    s = midi(s, cc(6, 31, 64));
    expect(s.passed).toBeNull();
    s = midi(s, cc(6, 31, 127));
    expect(s.passed?.message).toMatch(/first transition/);
  });

  it('jog top vs edge are told apart', () => {
    let s = goto('jog-top');
    s = midi(s, cc(0, 33, 65));
    expect(s.hint?.message).toMatch(/top/);
    for (let i = 0; i < 12; i++) s = midi(s, cc(0, 34, 66));
    expect(s.passed).not.toBeNull();
    s = advance(s);
    expect(STEPS[s.index].id).toBe('jog-edge');
    s = midi(s, cc(0, 34, 66));
    expect(s.hint?.message).toMatch(/outer ring/);
    for (let i = 0; i < 8; i++) s = midi(s, cc(0, 33, 63));
    expect(s.passed).not.toBeNull();
  });

  it('phase step passes after a second near zero', () => {
    let s = goto('phase-center');
    const live = { ...LOADED, beat: { 1: 10.01, 2: 22.0 } };
    s = tick(s, 0, live);
    s = tick(s, 500, live);
    expect(s.passed).toBeNull();
    s = tick(s, 1100, live);
    expect(s.passed).not.toBeNull();
  });

  it('hot cue pad gives a pad-mode hint for other pad modes', () => {
    let s = goto('hotcue-set');
    s = midi(s, note(8, 16)); // auto loop pad 1
    expect(s.hint?.message).toMatch(/HOT CUE/);
    s = midi(s, note(8, 0));
    expect(s.passed).not.toBeNull();
  });

  it('low EQ swap is judged against the phrase', () => {
    let s = goto('eq-low-up');
    s = midi(s, cc(1, 15, 127), 0, { ...LOADED, beat: { 1: 0, 2: 63.5 } });
    expect(s.passed?.message).toMatch(/Right on the phrase/);
  });
});

describe('navigation', () => {
  it('back, skip and restart', () => {
    let s = goto('play-1');
    s = reduceLesson(s, { type: 'skip', now: 0 });
    expect(STEPS[s.index].id).toBe('cue-tap');
    s = reduceLesson(s, { type: 'back' });
    expect(STEPS[s.index].id).toBe('play-1');
    s = reduceLesson(s, { type: 'restart' });
    expect(s).toEqual(initialLesson(SB2_BASICS));
  });

  it('skipping past the end finishes; back from the start stays', () => {
    let s = reduceLesson(initialLesson(SB2_BASICS), { type: 'goto', index: STEPS.length - 1 });
    s = reduceLesson(s, { type: 'skip', now: 0 });
    expect(s.done).toBe(true);
    expect(reduceLesson(initialLesson(SB2_BASICS), { type: 'back' }).index).toBe(0);
  });

  it('the basics are the first eight groups', () => {
    expect(STEPS[FIRST_BONUS_INDEX].group).toBe(9);
    expect(STEPS.slice(0, FIRST_BONUS_INDEX).every((s) => s.group <= 8)).toBe(true);
  });
});

describe('helpers', () => {
  it('phrase countdown', () => {
    expect(beatsToPhrase(0)).toBe(64);
    expect(beatsToPhrase(60)).toBe(4);
    expect(beatsToPhrase(null)).toBeNull();
  });
  it('phase offset wraps to ±half a beat', () => {
    expect(phaseOffset({ ...EMPTY_LIVE, beat: { 1: 4.9, 2: 1.0 } })).toBeCloseTo(-0.1);
    expect(phaseOffset({ ...EMPTY_LIVE, beat: { 1: 4.1, 2: 1.0 } })).toBeCloseTo(0.1);
  });
});
