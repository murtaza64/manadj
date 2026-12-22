/**
 * Learn the decks — which controller lights are on at a moment. Pure:
 * lesson state + clock (+ live beats) in, a frame (light → lit) out;
 * frameMessages diffs two frames into note-on messages, so a steady light
 * is sent once.
 *
 * Pioneer controllers have no native blink (velocity 0x7F lit, 0x00 dark),
 * so blinking is our own 250 ms clock, the same phase the feedback bridge
 * uses.
 */
import { blinkPhase, BLINK_INTERVAL_MS, type MidiMessage } from '../midi/feedback';
import type { DeckNo, LessonHardware } from './hardware';
import type { LedTarget, LessonState, LiveState } from './lesson';

const NOTE_ON = 0x90;
const LIT = 0x7f;

export function ledAddress(hw: LessonHardware, target: LedTarget): readonly [number, number] {
  if (target.kind === 'pad') return [hw.padChannel[target.deck], target.pad - 1];
  return [hw.deckChannel[target.deck], hw.note[target.kind]];
}

export const ledKey = (hw: LessonHardware, target: LedTarget) => ledAddress(hw, target).join(':');


const padsOf = (hw: LessonHardware, deck: DeckNo): LedTarget[] =>
  Array.from({ length: hw.padCount }, (_, i) => ({ kind: 'pad' as const, deck, pad: i + 1 }));

const deckLeds = (hw: LessonHardware, deck: DeckNo): LedTarget[] => [
  { kind: 'play', deck },
  { kind: 'cue', deck },
  { kind: 'sync', deck },
  { kind: 'pfl', deck },
  ...padsOf(hw, deck),
];

/** Every light the lesson may drive. */
export function lessonLeds(hw: LessonHardware): LedTarget[] {
  return [...deckLeds(hw, 1), ...deckLeds(hw, 2)];
}

/** Hello sweep order: up deck 1's transport, across the pads, down deck 2. */
export function sweep(hw: LessonHardware): LedTarget[] {
  return [
    { kind: 'play', deck: 1 },
    { kind: 'cue', deck: 1 },
    { kind: 'sync', deck: 1 },
    { kind: 'pfl', deck: 1 },
    ...padsOf(hw, 1),
    ...padsOf(hw, 2),
    { kind: 'pfl', deck: 2 },
    { kind: 'sync', deck: 2 },
    { kind: 'cue', deck: 2 },
    { kind: 'play', deck: 2 },
  ];
}
export const SWEEP_STEP_MS = 110;

export type Frame = ReadonlyMap<string, boolean>;

function darkFrame(hw: LessonHardware): Map<string, boolean> {
  return new Map(lessonLeds(hw).map((t) => [ledKey(hw, t), false]));
}

/** Visual count: long on the 1, a short flash on 2–4. */
export function countPhase(beat: number | null): boolean {
  if (beat === null) return false;
  const r = ((beat % 4) + 4) % 4;
  if (r < 0.5) return true;
  return r % 1 < 0.15;
}

/** The lit picture for the lesson state at `now`. */
export function ledFrame(state: LessonState, now: number, live?: LiveState): Frame {
  const { hw } = state.lesson;
  const frame = new Map<string, boolean>();
  if (state.done) return frame;
  const step = state.lesson.steps[state.index];
  if (step.id === 'hello') {
    const order = sweep(hw);
    const start = state.memo.holdingSince ?? now;
    const t = Math.max(0, now - start);
    const sweepMs = order.length * SWEEP_STEP_MS;
    if (t < sweepMs * 2) {
      // Out and back, a short tail of two lights.
      const i = Math.floor(t / SWEEP_STEP_MS) % (order.length * 2);
      const pos = i < order.length ? i : order.length * 2 - 1 - i;
      frame.set(ledKey(hw, order[pos]), true);
      const tail = i < order.length ? pos - 1 : pos + 1;
      if (tail >= 0 && tail < order.length) frame.set(ledKey(hw, order[tail]), true);
    } else {
      // Then everything flashes together.
      const on = blinkPhase(now, BLINK_INTERVAL_MS);
      for (const target of lessonLeds(hw)) frame.set(ledKey(hw, target), on);
    }
    return frame;
  }
  // Solid while celebrating; counting with the other deck, or blinking.
  let on: boolean;
  if (state.passed) on = true;
  else if (step.ledCount && live?.beat[step.ledCount] != null) on = countPhase(live.beat[step.ledCount]);
  else on = blinkPhase(now, BLINK_INTERVAL_MS);
  for (const target of step.leds ?? []) frame.set(ledKey(hw, target), on);
  return frame;
}

function messageFor(key: string, lit: boolean): MidiMessage {
  const [channel, note] = key.split(':').map(Number);
  return [NOTE_ON | channel, note, lit ? LIT : 0];
}

/** Messages that turn `prev` into `next` (all of `next` when prev is null). */
export function frameMessages(prev: Frame | null, next: Frame): MidiMessage[] {
  const out: MidiMessage[] = [];
  for (const [key, lit] of next) {
    if (prev?.get(key) === lit) continue;
    out.push(messageFor(key, lit));
  }
  return out;
}

/** Full blackout for a device shutdown. */
export function lessonAllOff(hw: LessonHardware): MidiMessage[] {
  return frameMessages(null, darkFrame(hw));
}
