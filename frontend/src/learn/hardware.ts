/**
 * Learn the decks — what the lesson needs to know about each controller:
 * MIDI input, LED addresses, pad channels and deck layers.
 */

export type HardwareId = 'sb2' | 'flx4';
export type DeckNo = 1 | 2;

export interface LessonHardware {
  id: HardwareId;
  name: string;
  /** Mapping portNameMatch this profile belongs to. */
  portMatch: string;
  deckChannel: Record<DeckNo, number>;
  padChannel: Record<DeckNo, number>;
  /** Pads per deck (the lesson lights and sweeps them). */
  padCount: number;
  global: number;
  note: { play: number; cue: number; sync: number; pfl: number };
  /** Notes never worth a hint (jog touch, SHIFT, DECK toggle). */
  quietNotes: readonly number[];
  /** Channels that mean "this side is on Deck 3/4" (SB2 layers). */
  layerChannels: readonly number[];
  cc: {
    tempo: readonly number[];
    channelFader: number;
    eqLow: number;
    jogEdge: number;
    jogTop: readonly number[];
    crossfader: number;
    filter: Record<DeckNo, number>;
  };
}

const PIONEER_CC = {
  tempo: [0, 5],
  channelFader: 19,
  eqLow: 15,
  jogEdge: 33,
  jogTop: [34, 35],
  crossfader: 31,
  filter: { 1: 23, 2: 24 },
} as const;

export const SB2_HW: LessonHardware = {
  id: 'sb2',
  name: 'DDJ-SB2',
  portMatch: 'DDJ-SB2',
  deckChannel: { 1: 0, 2: 1 },
  padChannel: { 1: 7, 2: 8 },
  padCount: 4,
  global: 6,
  note: { play: 11, cue: 12, sync: 88, pfl: 84 },
  quietNotes: [53, 54, 103, 114],
  layerChannels: [2, 3, 9, 10],
  cc: PIONEER_CC,
};

export const FLX4_HW: LessonHardware = {
  id: 'flx4',
  name: 'DDJ-FLX4',
  portMatch: 'DDJ-FLX4',
  deckChannel: { 1: 0, 2: 1 },
  padChannel: { 1: 7, 2: 9 },
  padCount: 8,
  global: 6,
  note: { play: 0x0b, cue: 0x0c, sync: 0x58, pfl: 0x54 },
  // Jog touch, SHIFT (0x3F), long BEAT SYNC (0x5C, arrives with SYNC).
  quietNotes: [0x36, 0x67, 0x3f, 0x5c],
  layerChannels: [],
  cc: { ...PIONEER_CC, tempo: [0] },
};

export const HARDWARE: Record<HardwareId, LessonHardware> = { sb2: SB2_HW, flx4: FLX4_HW };

/** Which profile to teach on: the forced one, else the first connected
 * controller we know (FLX4 preferred), else the SB2. */
export function pickHardware(forced: HardwareId | null, connectedPortMatches: readonly string[]): LessonHardware {
  if (forced) return HARDWARE[forced];
  for (const hw of [FLX4_HW, SB2_HW]) {
    if (connectedPortMatches.includes(hw.portMatch)) return hw;
  }
  return SB2_HW;
}
