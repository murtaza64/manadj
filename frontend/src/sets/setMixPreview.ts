import type { Transition } from '../editor/mixModel';

// Ephemeral editor projection. Never replace a saved pair or a playing
// Conductor's input with an uncommitted pointer gesture.
export type SetMixPreview = { headTrackId: number; uuid?: string; data?: Transition } | null;
export const setMixKey = (id: number) => ['set-mix-preview', id] as const;
