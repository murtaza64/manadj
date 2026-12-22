import { useSyncExternalStore } from 'react';
import type { MidiMessage } from './feedback';
import { connectedOutputs, subscribeOutputs, type ControllerOutput } from './outputStore';

// Keep the latest normal value even during a blink's dark phase. Replugged
// outputs get a new capability, so never inherit a stale device's state.
let latest = new WeakMap<ControllerOutput, Map<string, MidiMessage>>();
let claim: { owner: string; port: string; notes: Set<string> } | null = null;

export function useFeedbackOutputs() {
  return useSyncExternalStore(subscribeOutputs, connectedOutputs);
}

export function sendFeedback(output: ControllerOutput, message: MidiMessage) {
  const [status, note] = message;
  if ((status & 0xf0) === 0x90) {
    const key = `${status & 15}:${note}`;
    let values = latest.get(output);
    if (!values) {
      values = new Map();
      latest.set(output, values);
    }
    values.set(key, message);
    if (claim?.port === output.mapping.portNameMatch && claim.notes.has(key)) return;
  }
  output.send(message);
}

// On a step change restore only the notes leaving the frame. Unmapped
// lamps (e.g. sweep pads) have no publisher and stay dark.
export function claimLeds(owner: string, port: string, notes: Iterable<string>) {
  const next = new Set(notes);
  if (claim) {
    for (const key of claim.notes) {
      if (claim.port === port && next.has(key)) continue;
      const [channel, note] = key.split(':').map(Number);
      for (const output of connectedOutputs()) {
        if (output.mapping.portNameMatch !== claim.port) continue;
        output.send([0x90 | channel, note, 0]);
        const current = latest.get(output)?.get(key);
        if (current) output.send(current);
      }
    }
  }
  claim = next.size ? { owner, port, notes: next } : null;
}

export function releaseLeds(owner: string) {
  if (claim?.owner === owner) claimLeds(owner, claim.port, []);
}

export const ledOwner = () => claim?.owner ?? null;

export function _resetLedClaimForTests() {
  claim = null;
  latest = new WeakMap();
}
