import type { SetWithEntriesWire } from '../api/client'
import type { SetEntryLocal } from '../sets/setStore'

export function planEntries(set: SetWithEntriesWire): SetEntryLocal[] {
  return set.entries.map((e) => ({
    trackId: e.track_id,
    trim: e.trim,
    pin:
      e.pin_kind === 'hardcut'
        ? { kind: 'hardcut' }
        : e.pin_kind && e.pin_uuid
          ? { kind: e.pin_kind, uuid: e.pin_uuid }
          : null,
    cameoPins: e.cameo_pins.map((c) => ({ kind: c.pin_kind, uuid: c.pin_uuid })),
  }))
}
