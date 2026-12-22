import { describe, expect, it } from 'vitest';
import { initialLesson, reduceLesson } from './lesson';
import { FLX4_CUE_PLAY, SB2_BASICS } from './lessons';
import { countPhase, frameMessages, ledFrame, lessonAllOff, lessonLeds } from './lessonLeds';
import { liveWith } from './lessonCuePlay';
import { SB2_HW } from './hardware';

const STEPS = SB2_BASICS.steps;
const LESSON_LEDS = lessonLeds(SB2_HW);

const at = (id: string) => reduceLesson(initialLesson(SB2_BASICS), { type: 'goto', index: STEPS.findIndex((s) => s.id === id) });
const litKeys = (f: ReadonlyMap<string, boolean>) => [...f].filter(([, v]) => v).map(([k]) => k);

describe('lesson lights', () => {
  it('blinks only the target light (deck 1 PLAY = ch0 note 11)', () => {
    const s = at('play-1');
    expect(litKeys(ledFrame(s, 0))).toEqual(['0:11']);
    expect(litKeys(ledFrame(s, 250))).toEqual([]);
    expect(litKeys(ledFrame(s, 500))).toEqual(['0:11']);
  });

  it('pads use the pad channel (deck 2 pad 1 = ch8 note 0)', () => {
    expect(litKeys(ledFrame(at('hotcue-set'), 0))).toEqual(['8:0']);
  });

  it('light-less steps keep every lesson light dark', () => {
    expect(litKeys(ledFrame(at('fader-1'), 0))).toEqual([]);
  });

  it('hello sweeps one or two lights at a time', () => {
    const s = reduceLesson(initialLesson(SB2_BASICS), { type: 'tick', now: 0, live: { loaded: { 1: false, 2: false }, playing: { 1: false, 2: false }, bpm: { 1: null, 2: null }, synced: { 1: false, 2: false }, beat: { 1: null, 2: null } } });
    for (const t of [0, 300, 900, 1500]) {
      const n = litKeys(ledFrame(s, t)).length;
      expect(n).toBeGreaterThanOrEqual(1);
      expect(n).toBeLessThanOrEqual(2);
    }
  });

  it('sends only changes', () => {
    const s = at('play-1');
    const a = ledFrame(s, 0);
    const b = ledFrame(s, 250);
    expect(frameMessages(a, a)).toEqual([]);
    expect(frameMessages(a, b)).toEqual([[0x90, 11, 0]]);
    expect(frameMessages(null, a)).toHaveLength(1);
  });

  it('all-off darkens every lesson light with note-on velocity 0', () => {
    const off = lessonAllOff(SB2_HW);
    expect(off).toHaveLength(LESSON_LEDS.length);
    expect(off.every(([status, , v]) => (status & 0xf0) === 0x90 && v === 0)).toBe(true);
    expect(off).toContainEqual([0x90, 11, 0]);
    expect(off).toContainEqual([0x91, 88, 0]);
    expect(off).toContainEqual([0x98, 0, 0]);
  });

  it('FLX4 lesson lights use the FLX4 pad channels and count with the other deck', () => {
    const at4 = (id: string) =>
      reduceLesson(initialLesson(FLX4_CUE_PLAY), { type: 'goto', index: FLX4_CUE_PLAY.steps.findIndex((s) => s.id === id) });
    const s = at4('on-the-one-2');
    // Deck 2 PLAY (ch1 note 11) flashes with deck 1's count.
    expect(litKeys(ledFrame(s, 0, liveWith({ beat: { 1: 8.1, 2: null } })))).toEqual(['1:11']);
    expect(litKeys(ledFrame(s, 0, liveWith({ beat: { 1: 9.5, 2: null } })))).toEqual([]);
    expect(litKeys(ledFrame(s, 0, liveWith({ beat: { 1: 10.05, 2: null } })))).toEqual(['1:11']);
    const off = lessonAllOff(FLX4_CUE_PLAY.hw);
    expect(off).toContainEqual([0x99, 7, 0]); // deck 2 pad 8
    expect(off).not.toContainEqual([0x98, 0, 0]); // ch 8 is deck 1 SHIFT pads on the FLX4
  });

  it('count phase: long on the 1, short on 2-4', () => {
    expect(countPhase(0.3)).toBe(true);
    expect(countPhase(1.05)).toBe(true);
    expect(countPhase(1.5)).toBe(false);
    expect(countPhase(null)).toBe(false);
  });
});
