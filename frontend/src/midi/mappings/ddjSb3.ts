import { STEM_NAMES, type StemName } from '../../playback/mixer';
import type { Binding, DeckFeedback, Mapping } from '../mapping';
import { button, DECKS, type DeckMidi, fxLamps, led, meter, sharedDeck, sharedMixer } from './ddjSbCommon';

/**
 * Pioneer DDJ-SB3, from the official MIDI message list ver. 1.00 (2018)
 * cross-checked against the Mixxx mapping. NOT hardware-verified: facts and
 * the open verification list live in docs/research/ddj-sb3-hardware.md;
 * user-facing reference in docs/controllers/ddj-sb3.md.
 *
 * Two physical sides over a two-channel mixer, layered ×2 by the DECK
 * buttons: the whole side — deck controls AND its mixer strip — reports on
 * the active layer's channel. Every binding is channel-addressed, so Decks
 * C/D work through the same tables; the DECK report re-arms soft takeover
 * for the side's layered controls (sharedDeck).
 */

/** Pad note blocks per device pad mode; pad n = block + n − 1. */
const PAD_BLOCK = {
  hotCue: 0,
  sampler: 48,
  beatJump: 64,
  roll: 80,
  slicer: 96,
} as const;
/** SHIFT+pad = same channel, block + 8. */
const SHIFT = 8;

const LOOP_PRESETS = [0.25, 0.5, 1, 2, 4, 8, 16, 32] as const;
const JUMP_DIVISORS = [8, 8, 4, 4, 2, 2, 1, 1] as const;
/** SAMPLER pads 1–4 → stems in STEM_NAMES order (kill; SHIFT = solo). */
const STEM_PADS: readonly StemName[] = STEM_NAMES;

function deckBindings(entry: DeckMidi): Binding[] {
  const { deck, channel, padChannel } = entry;
  return [
    ...sharedDeck(entry, 'ddj-sb3'),
    button(channel, 64, { control: 'slip-mode', deck }),
    // LOOP 1/2X / 2X: beatjump (GRV6 IN/OUT parity); SHIFT = size.
    button(channel, 18, { control: 'beatjump', deck, direction: 'back' }),
    button(channel, 19, { control: 'beatjump', deck, direction: 'forward' }),
    button(channel, 97, { control: 'loop-or-jump-size', deck, change: 'halve' }),
    button(channel, 98, { control: 'loop-or-jump-size', deck, change: 'double' }),
    button(channel, 20, { control: 'loop-toggle', deck }),
    ...Array.from({ length: 8 }, (_, pad) =>
      button(padChannel, PAD_BLOCK.hotCue + pad, { control: 'hot-cue', deck, pad: pad + 1 })
    ),
    ...Array.from({ length: 8 }, (_, pad) =>
      button(padChannel, PAD_BLOCK.hotCue + SHIFT + pad, {
        control: 'hot-cue-clear',
        deck,
        pad: pad + 1,
      })
    ),
    ...Array.from({ length: 8 }, (_, pad) =>
      button(padChannel, PAD_BLOCK.beatJump + pad, {
        control: 'beatjump-window',
        deck,
        direction: pad % 2 === 0 ? 'back' : 'forward',
        divisor: JUMP_DIVISORS[pad],
      })
    ),
    button(padChannel, PAD_BLOCK.beatJump + SHIFT + 6, {
      control: 'beatjump-size',
      deck,
      change: 'halve',
    }),
    button(padChannel, PAD_BLOCK.beatJump + SHIFT + 7, {
      control: 'beatjump-size',
      deck,
      change: 'double',
    }),
    ...LOOP_PRESETS.map((beats, pad) =>
      button(padChannel, PAD_BLOCK.roll + pad, { control: 'loop-preset', deck, beats })
    ),
    // SLICER → GRID, same pad order as the GRV6 / on-screen BPM panel.
    button(padChannel, PAD_BLOCK.slicer, { control: 'grid-bpm', deck, change: 'shrink' }),
    button(padChannel, PAD_BLOCK.slicer + 1, { control: 'grid-bpm', deck, change: 'grow' }),
    button(padChannel, PAD_BLOCK.slicer + 2, {
      control: 'grid-nudge',
      deck,
      direction: 'earlier',
    }),
    button(padChannel, PAD_BLOCK.slicer + 3, { control: 'grid-anchor', deck }),
    button(padChannel, PAD_BLOCK.slicer + 4, { control: 'grid-drop-anchor', deck }),
    button(padChannel, PAD_BLOCK.slicer + 5, {
      control: 'grid-nudge',
      deck,
      direction: 'later',
    }),
    button(padChannel, PAD_BLOCK.slicer + 6, { control: 'grid-reset-mark', deck }),
    button(padChannel, PAD_BLOCK.slicer + 7, { control: 'grid-reset-delete', deck }),
    ...STEM_PADS.map((stem, pad) =>
      button(padChannel, PAD_BLOCK.sampler + pad, { control: 'stem', channel: deck, stem })
    ),
    ...STEM_PADS.map((stem, pad) =>
      button(padChannel, PAD_BLOCK.sampler + SHIFT + pad, {
        control: 'stem-solo',
        channel: deck,
        stem,
      })
    ),
    // FX FADE (16), PAD SCRATCH (32), TRANS (112) are firmware-driven
    // modes: deliberately unbound.
  ];
}

function deckFeedback({ channel, padChannel }: DeckMidi): DeckFeedback {
  const pads = (block: number) => Array.from({ length: 8 }, (_, pad) => led(padChannel, block + pad));
  return {
    play: led(channel, 11),
    cue: led(channel, 12),
    pfl: led(channel, 84),
    hotCuePads: pads(PAD_BLOCK.hotCue),
    hotCuePadsShifted: pads(PAD_BLOCK.hotCue + SHIFT),
    jumpPads: pads(PAD_BLOCK.beatJump),
    gridPads: pads(PAD_BLOCK.slicer),
    gridPadMapped: Array.from({ length: 8 }, () => true),
    quantize: led(channel, 96),
    sync: led(channel, 88),
    keyLock: led(channel, 26),
    slipMode: led(channel, 64),
    vinylMode: led(channel, 23),
    loopPads: LOOP_PRESETS.map((beats, pad) => ({ ...led(padChannel, PAD_BLOCK.roll + pad), beats })),
    loopPadsShifted: [],
    stemPads: STEM_PADS.map((_, pad) => led(padChannel, PAD_BLOCK.sampler + pad)),
    stemPadsShifted: STEM_PADS.map((_, pad) => led(padChannel, PAD_BLOCK.sampler + SHIFT + pad)),
  };
}

export const DDJ_SB3: Mapping = {
  portNameMatch: 'DDJ-SB3',
  bindings: [
    ...DECKS.flatMap(deckBindings),
    ...sharedMixer(),
    // SHIFT+LEVEL (CC 18/50) unbound: echo beats stay screen/keyboard.
    // Deliberately UNBOUND: MASTER LEVEL (CC 8/40) and HEADPHONES VOL
    // (CC 13/45) act on the device's own audio interface (Mixxx manual) —
    // binding would double-apply, as on the GRV6. MASTER CUE (91/120),
    // SHIFT+rotate (CC 100), SHIFT+LOAD, SHIFT+DECK (115), SHIFT+PLAY/CUE
    // (71/72), SHIFT+AUTO LOOP (80), SHIFT+headphone CUE (104), fader-start
    // notes (102/81/82) stay open.
  ],
  feedback: {
    decks: Object.fromEntries(DECKS.map((entry) => [entry.deck, deckFeedback(entry)])),
    meters: Object.fromEntries(DECKS.map((entry) => [entry.deck, meter(entry.channel)])),
    beatFxEngage: fxLamps(),
  },
};
