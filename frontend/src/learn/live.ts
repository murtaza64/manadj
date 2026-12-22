/** Learn the decks — sampling the two lesson Decks (1 = A, 2 = B). */
import type { DeckContextValue } from '../hooks/useDeck';
import type { ChannelId } from '../playback/mixer';
import { effectiveBpm } from '../playback/tempo';
import type { LiveState } from './lesson';

const DECK_OF: Record<1 | 2, ChannelId> = { 1: 'A', 2: 'B' };

/** Sample the two lesson Decks (1 = A, 2 = B). */
export function readLive(decks: Record<ChannelId, DeckContextValue>): LiveState {
  const live: LiveState = {
    loaded: { 1: false, 2: false },
    playing: { 1: false, 2: false },
    bpm: { 1: null, 2: null },
    synced: { 1: false, 2: false },
    beat: { 1: null, 2: null },
  };
  for (const n of [1, 2] as const) {
    const scope = decks[DECK_OF[n]];
    if (!scope) continue;
    const snap = scope.engine.getSnapshot();
    live.loaded[n] = snap.loadState === 'ready' && snap.trackId !== null;
    live.playing[n] = snap.playing;
    live.bpm[n] = snap.bpm !== null ? effectiveBpm(snap.bpm, snap.pitchPercent) : null;
    live.synced[n] = scope.syncGroup.getSnapshot().decks[DECK_OF[n]] === 'synced';
    live.beat[n] = scope.engine.beatFxClock()?.beat ?? null;
  }
  return live;
}

