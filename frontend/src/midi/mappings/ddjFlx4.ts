import { STEM_NAMES, type ChannelId, type StemName } from '../../playback/mixer';
import type { JogProfile } from '../jogCalibration';
import type { Binding, DeckFeedback, LedAddress, Mapping } from '../mapping';
import { absolute14, button, led, meter } from './ddjSbCommon';

/**
 * Pioneer DDJ-FLX4. Two decks, no DECK layers.
 *
 * Source: the Mixxx DDJ-FLX4 mapping (res/controllers/Pioneer-DDJ-FLX4.*),
 * which follows Pioneer's FLX4 MIDI message list. Pioneer's own PDF could
 * not be fetched (their site refuses automated downloads). Addresses marked
 * HW were confirmed on a real unit; GUESS marks anything inferred. The
 * checklist lives in docs/controllers/ddj-flx4.md.
 *
 * Channels: deck 1 = 0, deck 2 = 1; pads deck 1 = 7 (SHIFT 8), deck 2 = 9
 * (SHIFT 10) — SHIFT moves pads to the next channel, same note; mixer and
 * browser = 6; Beat FX = 4 (and 5).
 */

const GLOBAL = 6;
const FX = 4;

interface Flx4Deck {
  deck: ChannelId;
  channel: number;
  pad: number;
  padShift: number;
}

export const FLX4_DECKS: readonly Flx4Deck[] = [
  { deck: 'A', channel: 0, pad: 7, padShift: 8 },
  { deck: 'B', channel: 1, pad: 9, padShift: 10 },
];

/** First pad note per pad mode; pad n = block + n − 1. */
export const FLX4_PAD = {
  hotCue: 0x00,
  padFx1: 0x10, // GUESS: DDJ-400 family block; Mixxx leaves PAD FX unbound
  beatJump: 0x20,
  sampler: 0x30,
  keyboard: 0x40,
  padFx2: 0x50, // GUESS, as padFx1
  beatLoop: 0x60,
  keyShift: 0x70,
} as const;

/** Deck-channel notes. */
export const FLX4_NOTE = {
  play: 0x0b,
  cue: 0x0c,
  shiftPlay: 0x0e,
  loopIn: 0x10,
  loopOut: 0x11,
  jogTouch: 0x36,
  shift: 0x3f,
  quickJumpForward: 0x3d,
  quickJumpBack: 0x3e,
  shiftCue: 0x48,
  reloop: 0x4d,
  shiftReloop: 0x50,
  callLeft: 0x51,
  callRight: 0x53,
  pfl: 0x54,
  sync: 0x58,
  syncLong: 0x5c,
  shiftSync: 0x60,
  jogTouchShift: 0x67,
  shiftCueQuantize: 0x68,
} as const;

/** Deck-channel CCs (MSB; LSB = MSB + 32). */
export const FLX4_CC = {
  tempo: 0x00,
  trim: 0x04,
  eqHigh: 0x07,
  eqMid: 0x0b,
  eqLow: 0x0f,
  channelFader: 0x13,
  jogEdge: 0x21,
  jogTopVinyl: 0x22,
  jogTopNoVinyl: 0x23,
  jogSeek: 0x29,
  meter: 0x02,
} as const;

/** Mixer/browser channel (6). */
export const FLX4_GLOBAL = {
  channel: GLOBAL,
  browse: 0x40, // CC, relative
  browsePress: 0x41,
  browseShiftPress: 0x42,
  load: { A: 0x46, B: 0x47 } as Record<string, number>,
  headMix: 0x0c, // CC 12/44
  filter: { A: 0x17, B: 0x18 } as Record<string, number>, // CFX, CC 23/55, 24/56
  crossfader: 0x1f, // CC 31/63
} as const;

/** Beat FX section (channel 4). */
export const FLX4_FX = {
  channel: FX,
  select: 0x63,
  selectShift: 0x64,
  beatLeft: 0x4a,
  beatRight: 0x4b,
  onOff: 0x47,
  onOffShift: 0x43,
  level: 0x02, // CC 2/34
} as const;

const LOOP_PRESETS = [0.25, 0.5, 1, 2, 4, 8, 16, 32] as const;
/** BEAT JUMP pads: 1/1, 2/2, 4/4, 8/8 beats back/forward (Mixxx). As a
 * fraction of manaDJ's beatjump window (default 8): divisor 8 → 1 beat. */
const JUMP_DIVISORS = [8, 8, 4, 4, 2, 2, 1, 1] as const;
const STEMS: readonly StemName[] = STEM_NAMES;

const FLX4_JOG: JogProfile = 'ddj-flx4';

const jog = (
  channel: number,
  number: number,
  target: Extract<Binding, { controlType: 'relative' }>['target']
): Binding => ({
  match: { message: 'cc', channel, number },
  controlType: 'relative',
  target,
  encoding: 'offset-64',
  jogProfile: FLX4_JOG,
});

const pads = (channel: number, block: number, count = 8): LedAddress[] =>
  Array.from({ length: count }, (_, i) => led(channel, block + i));

function deckBindings({ deck, channel, pad, padShift }: Flx4Deck): Binding[] {
  const N = FLX4_NOTE;
  const C = FLX4_CC;
  return [
    button(channel, N.play, { control: 'transport', deck }),
    button(channel, N.cue, { control: 'cue', deck }),
    button(channel, N.sync, { control: 'sync', deck }),
    // SHIFT+BEAT SYNC is tempo range on rekordbox; manaDJ has none, so it
    // toggles Key Lock (the FLX4 has no key-lock button).
    button(channel, N.shiftSync, { control: 'key-lock', deck }),
    button(channel, N.shiftCueQuantize, { control: 'quantize' }),
    button(channel, N.pfl, { control: 'pfl', channel: deck }),
    button(channel, N.jogTouch, { control: 'jog-touch-edge', deck, shifted: false }),
    button(channel, N.jogTouchShift, { control: 'jog-touch-edge', deck, shifted: true }),
    // Loops: manaDJ has no manual loop points. LOOP IN (labelled 4 BEAT)
    // starts a 4-beat loop; LOOP OUT and RELOOP/EXIT toggle the loop;
    // CUE/LOOP CALL ◀ ▶ halve/double it; SHIFT+CALL jumps.
    button(channel, N.loopIn, { control: 'loop-preset', deck, beats: 4 }),
    button(channel, N.loopOut, { control: 'loop-toggle', deck }),
    button(channel, N.reloop, { control: 'loop-toggle', deck }),
    button(channel, N.callLeft, { control: 'loop-or-jump-size', deck, change: 'halve' }),
    button(channel, N.callRight, { control: 'loop-or-jump-size', deck, change: 'double' }),
    button(channel, N.quickJumpBack, { control: 'beatjump', deck, direction: 'back' }),
    button(channel, N.quickJumpForward, { control: 'beatjump', deck, direction: 'forward' }),
    absolute14(channel, C.tempo, C.tempo + 32, { control: 'pitch', deck }),
    absolute14(channel, C.channelFader, C.channelFader + 32, { control: 'channel-fader', channel: deck }),
    absolute14(channel, C.trim, C.trim + 32, { control: 'trim', channel: deck }),
    absolute14(channel, C.eqHigh, C.eqHigh + 32, { control: 'eq', channel: deck, band: 'high' }),
    absolute14(channel, C.eqMid, C.eqMid + 32, { control: 'eq', channel: deck, band: 'mid' }),
    absolute14(channel, C.eqLow, C.eqLow + 32, { control: 'eq', channel: deck, band: 'low' }),
    jog(channel, C.jogEdge, { control: 'jog', deck }),
    jog(channel, C.jogTopVinyl, { control: 'jog-touch', deck }),
    jog(channel, C.jogTopNoVinyl, { control: 'jog-vinyl-off', deck }),
    jog(channel, C.jogSeek, { control: 'jog-seek', deck }),
    // HOT CUE: 8 pads; SHIFT clears.
    ...Array.from({ length: 8 }, (_, i) => button(pad, FLX4_PAD.hotCue + i, { control: 'hot-cue', deck, pad: i + 1 })),
    ...Array.from({ length: 8 }, (_, i) =>
      button(padShift, FLX4_PAD.hotCue + i, { control: 'hot-cue-clear', deck, pad: i + 1 })
    ),
    // BEAT JUMP: odd pads back, even forward, 1/2/4/8 beats.
    ...JUMP_DIVISORS.map((divisor, i) =>
      button(pad, FLX4_PAD.beatJump + i, {
        control: 'beatjump-window',
        deck,
        direction: i % 2 === 0 ? 'back' : 'forward',
        divisor,
      })
    ),
    button(padShift, FLX4_PAD.beatJump + 6, { control: 'beatjump-size', deck, change: 'halve' }),
    button(padShift, FLX4_PAD.beatJump + 7, { control: 'beatjump-size', deck, change: 'double' }),
    // BEAT LOOP (SHIFT+BEAT JUMP mode): 1/4 … 32 beats.
    ...LOOP_PRESETS.map((beats, i) => button(pad, FLX4_PAD.beatLoop + i, { control: 'loop-preset', deck, beats })),
    // SAMPLER and KEYBOARD: manaDJ has no sampler; pads 1–4 kill stems
    // (SHIFT = solo), like the SB2/SB3 SAMPLER pads and Mixxx's FLX4
    // KEYBOARD mode.
    ...[FLX4_PAD.sampler, FLX4_PAD.keyboard].flatMap((block) => [
      ...STEMS.map((stem, i) => button(pad, block + i, { control: 'stem', channel: deck, stem })),
      ...STEMS.map((stem, i) => button(padShift, block + i, { control: 'stem-solo', channel: deck, stem })),
    ]),
    // PAD FX 1/2: hold any pad to run the selected Beat FX on this deck.
    ...[FLX4_PAD.padFx1, FLX4_PAD.padFx2].flatMap((block) =>
      Array.from({ length: 8 }, (_, i) => button(pad, block + i, { control: 'beat-fx-hold', channel: deck }))
    ),
    // KEY SHIFT pads stay unbound (no key shift in manaDJ).
  ];
}

function mixerBindings(): Binding[] {
  const G = FLX4_GLOBAL;
  return [
    {
      match: { message: 'cc', channel: GLOBAL, number: G.browse },
      controlType: 'relative',
      target: { control: 'selection-move' },
    },
    button(GLOBAL, G.browsePress, { control: 'browse-activate' }),
    button(GLOBAL, G.browseShiftPress, { control: 'view-toggle' }),
    button(GLOBAL, G.load.A, { control: 'load', deck: 'A' }),
    button(GLOBAL, G.load.B, { control: 'load', deck: 'B' }),
    absolute14(GLOBAL, G.filter.A, G.filter.A + 32, { control: 'filter', channel: 'A' }),
    absolute14(GLOBAL, G.filter.B, G.filter.B + 32, { control: 'filter', channel: 'B' }),
    absolute14(GLOBAL, G.crossfader, G.crossfader + 32, { control: 'crossfader' }),
    absolute14(GLOBAL, G.headMix, G.headMix + 32, { control: 'cue-mix' }),
    // Beat FX: FX SELECT cycles effects (SHIFT = back), BEAT ◀ ▶ step the
    // beat fraction, ON/OFF gates the section. CH SELECT is left unbound
    // (assignment on screen) until its notes are confirmed on hardware.
    button(FX, FLX4_FX.select, { control: 'beat-fx-cycle', direction: 'next' }),
    button(FX, FLX4_FX.selectShift, { control: 'beat-fx-cycle', direction: 'prev' }),
    button(FX, FLX4_FX.beatLeft, { control: 'beat-fx-beats', change: 'halve' }),
    button(FX, FLX4_FX.beatRight, { control: 'beat-fx-beats', change: 'double' }),
    button(FX, FLX4_FX.onOff, { control: 'beat-fx-on-off' }),
    button(FX + 1, FLX4_FX.onOff, { control: 'beat-fx-on-off' }),
    absolute14(FX, FLX4_FX.level, FLX4_FX.level + 32, { control: 'beat-fx-level' }),
    // Unbound: SMART CFX / SMART FADER (firmware features, nothing to
    // drive in manaDJ), MASTER/HEADPHONE levels (device audio), SHIFT+PLAY,
    // SHIFT+CUE, SHIFT+RELOOP, SHIFT+LOOP IN/OUT, long BEAT SYNC, SHIFT+BROWSE.
  ];
}

function deckFeedback({ channel, pad, padShift }: Flx4Deck): DeckFeedback {
  const N = FLX4_NOTE;
  return {
    play: led(channel, N.play),
    cue: led(channel, N.cue),
    pfl: led(channel, N.pfl),
    sync: led(channel, N.sync),
    // The FLX4 has no Q lamp: the SHIFT+CUE address is written but inert
    // on hardware (GUESS).
    quantize: led(channel, N.shiftCueQuantize),
    hotCuePads: pads(pad, FLX4_PAD.hotCue),
    hotCuePadsShifted: pads(padShift, FLX4_PAD.hotCue),
    jumpPads: pads(pad, FLX4_PAD.beatJump),
    gridPads: [],
    loopActive: [led(channel, N.loopIn), led(channel, N.loopOut)],
    loopPads: LOOP_PRESETS.map((beats, i) => ({ ...led(pad, FLX4_PAD.beatLoop + i), beats })),
    loopPadsShifted: [],
    stemPads: STEMS.map((_, i) => led(pad, FLX4_PAD.keyboard + i)),
    stemPadsShifted: STEMS.map((_, i) => led(padShift, FLX4_PAD.keyboard + i)),
  };
}

/** Position query; the FLX4 also needs it every ~200 ms as a keep-alive
 * (Mixxx, reverse-engineered from rekordbox traffic). */
export const FLX4_KEEP_ALIVE = [0xf0, 0x00, 0x40, 0x05, 0x00, 0x00, 0x04, 0x05, 0x00, 0x50, 0x02, 0xf7] as const;

export const DDJ_FLX4: Mapping = {
  portNameMatch: 'DDJ-FLX4',
  connectMessage: FLX4_KEEP_ALIVE,
  keepAlive: { message: FLX4_KEEP_ALIVE, intervalMs: 200 },
  bindings: [...FLX4_DECKS.flatMap(deckBindings), ...mixerBindings()],
  feedback: {
    decks: Object.fromEntries(FLX4_DECKS.map((d) => [d.deck, deckFeedback(d)])),
    // CC 2 on the deck channel (Mixxx sends 0–127). Peak value GUESS.
    meters: Object.fromEntries(FLX4_DECKS.map((d) => [d.deck, meter(d.channel)])),
    beatFx: led(FX, FLX4_FX.onOff),
  },
};
