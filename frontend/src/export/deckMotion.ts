// A short accent on the first two downbeats of an audible drop. Use mix
// time so that seeking, preview and export agree even at different frame rates.
export function deckAccent(ageBeats: number, level: number): number {
  if (level < 0.65 || ageBeats < 0 || ageBeats >= 5) return 0;
  const age = ageBeats >= 4 ? ageBeats - 4 : ageBeats;
  if (age >= 1) return 0;
  return (ageBeats >= 4 ? 0.45 : 1) * (1 - age) ** 3;
}
