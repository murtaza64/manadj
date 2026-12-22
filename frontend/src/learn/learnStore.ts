/**
 * Learn the decks — open/closed. Opened from Settings → Controller check
 * or the `?learn=sb2` deep link. Session-only: lesson progress never
 * touches the library or localStorage, so each friend starts fresh.
 */
import type { HardwareId } from './hardware';

let open = false;
let forced: HardwareId | null = null;
const listeners = new Set<() => void>();

function publish(): void {
  for (const listener of listeners) listener();
}

/** Open the lesson; `hardware` forces a controller (else auto-pick). */
export function openLearnDecks(hardware: HardwareId | null = null): void {
  if (open && forced === hardware) return;
  open = true;
  forced = hardware;
  publish();
}

export const forcedHardware = () => forced;

export function closeLearnDecks(): void {
  if (!open) return;
  open = false;
  publish();
}

export const isLearnDecksOpen = () => open;

export function subscribeLearnDecks(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** `?learn=…` at startup: 'flx4' / 'sb2' force that controller; any
 * other value (`?learn=1`) auto-picks. false = not requested. */
export function learnRequestedByUrl(search: string): HardwareId | null | false {
  const value = new URLSearchParams(search).get('learn');
  if (value === null || value === '0' || value === 'false') return false;
  const v = value.toLowerCase();
  return v === 'flx4' || v === 'sb2' ? v : null;
}

export function _resetLearnStoreForTests(): void {
  open = false;
  forced = null;
  listeners.clear();
}
