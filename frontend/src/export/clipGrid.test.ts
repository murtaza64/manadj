import { describe, expect, it } from 'vitest';
import { beatLabel, mixBeat, snapCue } from './clipGrid';

describe('storyboard grid', () => {
  const grid = { beatOriginMixSec: 1.25, secPerBeat: 0.5 };
  it('keeps a musical position across trims and on either side of the origin', () => {
    expect(snapCue(grid, 2.1, 7.3, 16, 0, 10)).toBeCloseTo(7.15);
    expect(snapCue(grid, 3, 6.2, 16, 0, 10)).toBeCloseTo(6.25);
    expect(snapCue(grid, 0, 0.8, 1, 0, 10)).toBe(0.75);
    expect(beatLabel(mixBeat(grid, 9.25))).toBe('5.1');
    expect(beatLabel(-1)).toBe('0.4');
  });
  it('respects adjacent cues, the trim, and free placement', () => {
    expect(snapCue(grid, 0, 4.6, 4, 2, 5)).toBe(3.25);
    expect(snapCue(grid, 0, 4.6, 4, 4, 5)).toBeNull();
    expect(snapCue(grid, 0, 4.6, 0, 4, 5)).toBe(4.6);
    expect(snapCue(grid, 0, -1, 0, 4, 5)).toBe(4);
  });
});
