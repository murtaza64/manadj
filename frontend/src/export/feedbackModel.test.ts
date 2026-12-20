import { describe, it, expect, vi } from 'vitest';
import { ClipClock } from './clipClock';
import { feedbackPoint, typeFeedback, noteTime } from './feedbackModel';
import type { RoutineScene } from './routineVideoScene';

const scene = {
  routine: {
    slots: [
      { deck: 'A', entryMixSec: 6, releaseMixSec: 12, trackId: 1 },
      { deck: 'C', entryMixSec: 10, releaseMixSec: 20, trackId: 2 },
    ],
  },
  tracks: new Map([
    [1, { title: 'Outro' }],
    [2, { title: 'Intro' }],
  ]),
} as unknown as RoutineScene;
const at = (t: number, playing = true) =>
  feedbackPoint(
    t,
    6,
    [
      { atSec: 0, presetId: 'rose' },
      { atSec: 6, presetId: 'neon' },
    ],
    scene,
    playing,
  );
describe('timestamped feedback', () => {
  it('keeps the original scene and mix positions across a cut and pause', () => {
    const draft = typeFeedback(null, 'a', at(11));
    const posted = typeFeedback(draft, 'abc', at(13, false))!;
    expect(posted.id).toBe(draft?.id);
    expect(posted.start).toMatchObject({
      time: 11,
      clipTime: 5,
      preset: 'rose',
      scene: 1,
      playing: true,
      tracks: ['A · Outro', 'C · Intro'],
    });
    expect(posted.end).toMatchObject({
      time: 13,
      clipTime: 7,
      preset: 'neon',
      scene: 2,
      playing: false,
      tracks: ['C · Intro'],
    });
  });
  it('handles a paused note, a backward seek and clearing the input', () => {
    const draft = typeFeedback(null, 'start', at(14, false));
    expect(draft?.start).toEqual(draft?.end);
    expect(typeFeedback(draft, 'seek', at(10))?.end.time).toBe(10);
    expect(typeFeedback(draft, '', at(10))).toBeNull();
    expect(noteTime(59.99)).toBe('1:00.0');
  });
  it('updates clock subscribers only when time changes and releases them', () => {
    const clock = new ClipClock(),
      tick = vi.fn(),
      off = clock.subscribe(tick);
    clock.set(12);
    clock.set(12);
    off();
    clock.set(4);
    expect(tick).toHaveBeenCalledTimes(1);
    expect(clock.read()).toBe(4);
  });
});
