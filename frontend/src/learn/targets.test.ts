import { expect, it } from 'vitest';
import { FLX4_CUE_PLAY, SB2_BASICS } from './lessons';
import { stepAnchors } from './targets';

for (const lesson of [FLX4_CUE_PLAY, SB2_BASICS]) {
  it(`maps every ${lesson.id} target to a Performance anchor`, () => {
    const known = new Set(['library', 'crossfader']);
    for (const deck of ['A', 'B']) {
      known.add(`deck-${deck}`).add(`wave-${deck}`);
      for (const control of ['play', 'cue', 'sync', 'pfl', 'pad-1', 'eqLow', 'filter', 'fader', 'tempo', 'bpm']) {
        known.add(`deck-${deck}.${control}`);
      }
    }
    for (const step of lesson.steps) {
      const anchors = stepAnchors(step);
      expect(anchors.length, step.id).toBeGreaterThan(0);
      for (const anchor of anchors) expect(known.has(anchor), anchor).toBe(true);
      for (const target of step.leds ?? []) {
        const name = target.kind === 'pad' ? 'pad-' + target.pad : target.kind;
        expect(anchors).toContain(`deck-${target.deck === 1 ? 'A' : 'B'}.${name}`);
      }
    }
  });
}
