import { describe, expect, it } from 'vitest';
import type { DecodedMessage } from '../setup/controllerCheck/check';
import { initialLesson, reduceLesson, type LessonState, type LiveState } from './lesson';
import { barPosition, liveWith, MAX_TRIES, missMessage, offFromOne } from './lessonCuePlay';
import { FLX4_CUE_PLAY as L } from './lessons';

// FLX4 deck channels 0/1; CUE 0x0C, PLAY 0x0B, BEAT SYNC 0x58.
const note = (channel: number, number: number, value = 127): DecodedMessage => ({ message: 'note', channel, number, value });
const CUE = 0x0c;
const PLAY = 0x0b;
const SYNC = 0x58;

const goto = (id: string) => reduceLesson(initialLesson(L), { type: 'goto', index: L.steps.findIndex((s) => s.id === id) });
const midi = (s: LessonState, msg: DecodedMessage, now: number, live: LiveState) => reduceLesson(s, { type: 'midi', msg, now, live });
const tick = (s: LessonState, now: number, live: LiveState) => reduceLesson(s, { type: 'tick', now, live });
const id = (s: LessonState) => (s.done ? 'done' : L.steps[s.index].id);
const advance = (s: LessonState) => tick(s, (s.passed?.at ?? 0) + 10_000, liveWith({}));

describe('FLX4 lesson 1: CUE and PLAY', () => {
  it('has the planned flow over both decks', () => {
    expect(L.steps.map((s) => s.id)).toEqual([
      'hello', 'load',
      'cue-tap-1', 'cue-hold-1', 'cue-play-1',
      'sync-2', 'cue-tap-2', 'cue-hold-2', 'on-the-one-2',
      'stop-1', 'sync-1', 'on-the-one-1',
    ]);
    expect(L.hw.id).toBe('flx4');
  });

  it('CUE tap and CUE hold on deck 1', () => {
    let s = goto('cue-tap-1');
    s = midi(s, note(1, CUE), 0, liveWith({})); // deck 2: wrong deck
    expect(s.hint?.message).toMatch(/CUE/);
    s = advance(midi(s, note(0, CUE), 10, liveWith({})));
    expect(id(s)).toBe('cue-hold-1');
    s = midi(s, note(0, CUE), 1000, liveWith({}));
    s = midi(s, note(0, CUE, 0), 1200, liveWith({}));
    expect(s.hint?.message).toMatch(/longer/);
    s = midi(s, note(0, CUE), 2000, liveWith({}));
    s = midi(s, note(0, CUE, 0), 2900, liveWith({}));
    expect(s.passed).not.toBeNull();
  });

  it('hold CUE + PLAY, release CUE: passes once deck 1 keeps playing', () => {
    let s = goto('cue-play-1');
    s = midi(s, note(0, CUE), 0, liveWith({}));
    s = midi(s, note(0, PLAY), 300, liveWith({}));
    s = midi(s, note(0, CUE, 0), 600, liveWith({}));
    s = tick(s, 650, liveWith({ playing: { 1: true, 2: false } }));
    expect(s.passed?.message).toMatch(/keeps playing/);
  });

  it('PLAY without holding CUE gets a hint, not a pass', () => {
    let s = goto('cue-play-1');
    s = midi(s, note(0, PLAY), 0, liveWith({}));
    s = tick(s, 50, liveWith({ playing: { 1: true, 2: false } }));
    expect(s.passed).toBeNull();
    expect(s.hint?.message).toMatch(/holding CUE/);
  });

  it('starting deck 2 on deck 1’s 1 passes; a miss hints and can be retried', () => {
    let s = goto('on-the-one-2');
    const d1 = (beat: number) => liveWith({ playing: { 1: true, 2: false }, beat: { 1: beat, 2: null } });
    // PLAY on beat 3 of the bar.
    s = midi(s, note(1, PLAY), 0, d1(10.02));
    expect(s.passed).toBeNull();
    expect(s.hint?.message).toMatch(/beat 3.*CUE to jump back/);
    // Slightly early.
    s = midi(s, note(1, PLAY), 100, d1(11.5));
    expect(s.hint?.message).toMatch(/early/);
    // On the 1.
    s = midi(s, note(1, PLAY), 200, d1(12.1));
    expect(s.passed?.message).toMatch(/Right on the 1/);
  });

  it('a held CUE preview is judged from the moment CUE went down', () => {
    let s = goto('on-the-one-2');
    const d1 = (beat: number) => liveWith({ playing: { 1: true, 2: false }, beat: { 1: beat, 2: null } });
    s = midi(s, note(1, CUE), 0, d1(16.05)); // preview starts on the 1
    s = midi(s, note(1, PLAY), 900, d1(17.9)); // PLAY later, while holding
    expect(s.passed?.message).toMatch(/Right on the 1/);
  });

  it('needs the other deck playing; lets the student through after several tries', () => {
    let s = goto('on-the-one-1');
    s = midi(s, note(0, PLAY), 0, liveWith({}));
    expect(s.hint?.message).toMatch(/Start Deck 2 first/);
    const d2 = liveWith({ playing: { 1: false, 2: true }, beat: { 1: null, 2: 5.5 } });
    for (let i = 0; i < MAX_TRIES - 1; i++) {
      s = midi(s, note(0, PLAY), 10 + i, d2);
      expect(s.passed).toBeNull();
    }
    s = midi(s, note(0, PLAY), 99, d2);
    expect(s.passed?.message).toMatch(/Close enough/);
  });

  it('BEAT SYNC step waits for a matched tempo', () => {
    let s = goto('sync-2');
    s = midi(s, note(1, SYNC), 0, liveWith({}));
    s = tick(s, 50, liveWith({ bpm: { 1: 124, 2: 128 } }));
    expect(s.passed).toBeNull();
    s = tick(s, 100, liveWith({ synced: { 1: false, 2: true } }));
    expect(s.passed).not.toBeNull();
  });

  it('SHIFT and jog touch never hint', () => {
    let s = goto('cue-tap-1');
    s = midi(s, note(0, 0x3f), 0, liveWith({}));
    s = midi(s, note(0, 0x36), 0, liveWith({}));
    expect(s.hint).toBeNull();
  });
});

describe('beat helpers', () => {
  it('bar position and distance to the 1', () => {
    expect(barPosition(9)).toBe(1);
    expect(offFromOne(7.9)).toBeCloseTo(-0.1);
    expect(offFromOne(8.2)).toBeCloseTo(0.2);
    expect(missMessage(13)).toMatch(/beat 2/);
    expect(missMessage(15.6)).toMatch(/early/);
    expect(missMessage(16.6)).toMatch(/late/);
  });
});
