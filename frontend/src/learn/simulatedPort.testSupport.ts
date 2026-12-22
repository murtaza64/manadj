import { act } from 'react';
import { vi } from 'vitest';
import { attachMidiController } from '../midi/adapter';
import { dispatchMidiAction } from '../midi/dispatch';
import type { Mapping } from '../midi/mapping';
import { registerSurface, unregisterSurface } from '../playback/audibleSurface';

export async function simulatedPort(mapping: Mapping) {
  const input = Object.assign(new EventTarget(), {
    name: mapping.portNameMatch, id: 'coach-input', state: 'connected',
  });
  const access = Object.assign(new EventTarget(), { inputs: new Set([input]), outputs: new Set() });
  const transport = { togglePlay: vi.fn(), cueDown: vi.fn(), cueUp: vi.fn() };
  registerSurface('shared', { transport, silence: vi.fn() });
  vi.stubGlobal('navigator', { requestMIDIAccess: async () => access });
  const detach = attachMidiController({ mappings: [mapping], onAction: dispatchMidiAction });
  await Promise.resolve();
  return {
    transport,
    press(status: number, note: number, value = 127) {
      const data = new Uint8Array([status, note, value]);
      act(() => { input.dispatchEvent(Object.assign(new Event('midimessage'), { data })); });
    },
    close() {
      detach();
      unregisterSurface('shared');
      vi.unstubAllGlobals();
    },
  };
}
