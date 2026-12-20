import { expect, it } from 'vitest';
import { storyboardPlan } from './setStoryboard';
import { clipSourceString, parseClipSource } from './clipEvents';
import { routineSlotStateAt, slotLanesAt } from '../sets/routinePlan';
import {
  defaultClipSpec,
  clipSpecFile,
  parseClipSpecFile,
  sourceKey,
} from './clipSpec';

it('round trips a Set storyboard without sharing cues across revisions', () => {
  const src = { kind: 'set', uuid: '6@2' } as const;
  expect(parseClipSource(clipSourceString(src))).toEqual(src);
  expect(parseClipSource('set:6')).toBeNull();
  expect(parseClipSpecFile(clipSpecFile(defaultClipSpec(src))).source).toEqual(
    src,
  );
  expect(sourceKey(src)).not.toBe(sourceKey({ ...src, uuid: '6@1' }));
});
it('keeps the original deck and timed jump, and interpolates the bass swap', () => {
  const r = storyboardPlan({
    tempo: [[0, 120]],
    blocks: [],
    clips: [
      {
        id: 50,
        deck: 'C',
        name: 'x',
        artist: 'y',
        bpm: 120,
        track: 7,
        start: 4,
        length: 8,
        runs: [
          [0, 4, 10, 12],
          [4, 8, 10, 12],
        ],
        filter: [[0, 0.5]],
        fader: [[0, 1]],
        eqLow: [
          [3, 0],
          [4, 0.5],
        ],
      },
    ],
  });
  const slot = r.slots[0];
  expect(slot.deck).toBe('C');
  expect(r.mixEndSec).toBe(6);
  expect(r.jumpMixSecs).toEqual([4]);
  expect(routineSlotStateAt(r, slot, 3.5).trackTime).toBeCloseTo(11.5);
  expect(routineSlotStateAt(r, slot, 4).trackTime).toBeCloseTo(10);
  expect(slotLanesAt(slot, 7.5).eq.low).toBeCloseTo(0.25);
});
