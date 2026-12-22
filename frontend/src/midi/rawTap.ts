/**
 * Raw-message tap (learn-decks): every message a mapped input port
 * delivers, before translation, for observers that teach rather than
 * act (Learn the decks). The Controller layer keeps acting on the same
 * messages, so a lesson's PLAY press really plays. Module-level, like
 * outputStore; tests drive it through emitRawMidi.
 */
export interface RawMidiEvent {
  readonly data: ArrayLike<number>;
  /** portNameMatch of the Mapping the port matched (e.g. "DDJ-SB2"). */
  readonly portNameMatch: string;
  readonly portName: string;
}

type Listener = (event: RawMidiEvent) => void;
const listeners = new Set<Listener>();

export function subscribeRawMidi(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function emitRawMidi(event: RawMidiEvent): void {
  for (const listener of listeners) {
    try {
      listener(event);
    } catch (error) {
      console.warn('raw MIDI listener failed', error);
    }
  }
}
