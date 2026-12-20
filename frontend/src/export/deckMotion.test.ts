import { describe, expect, it } from 'vitest';
import { deckAccent } from './deckMotion';

describe('storyboard deck motion', () => {
  it('leaves quiet drops, builds and ordinary beats still', () => {
    expect(deckAccent(0, 0.4)).toBe(0);
    for (const age of [-1, 1, 2, 3, 5, 8, 32]) expect(deckAccent(age, 1)).toBe(0);
  });
  it('decays within one beat and returns once at reduced strength', () => {
    expect(deckAccent(0, 0.75)).toBe(1);
    expect(deckAccent(0.5, 0.75)).toBe(0.125);
    expect(deckAccent(4, 0.75)).toBe(0.45);
    expect(deckAccent(4.5, 0.75)).toBeCloseTo(0.05625);
  });
});
