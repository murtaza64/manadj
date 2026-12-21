import { STEM_NAMES } from '../../playback/mixer';
import type { Binding, DeckFeedback, Mapping } from '../mapping';
import { absolute14, button, DECKS, type DeckMidi, fxLamps, GLOBAL, led, meter, sharedDeck, sharedMixer } from './ddjSbCommon';

// Pioneer DDJ-SB2 MIDI list v1.00. Four performance pads above the
// transport. The second hot-cue bank occupies the SB3's beat-jump notes.
const CUES = [0, 1, 2, 3, 64, 65, 66, 67];
const SHIFT = 8;
const AUTO = 16;
const MANUAL = 32;
const SAMPLER = 48;
const ROLL = 80;
const LOOPS = [0.25, 0.5, 1, 2, 4, 8, 16, 32].map((beats, i) => ({
  beats,
  note: ROLL + (i % 4) + (i >= 4 ? SHIFT : 0),
}));

function deckBindings(entry: DeckMidi): Binding[] {
  const { deck, channel, padChannel: p } = entry;
  return [
    ...sharedDeck(entry, 'ddj-sb2'),
    button(channel, 78, { control: 'slip-mode', deck }),
    ...CUES.flatMap((note, i) => [
      button(p, note, { control: 'hot-cue', deck, pad: i + 1 }),
      button(p, note + SHIFT, { control: 'hot-cue-clear', deck, pad: i + 1 }),
    ]),
    button(p, AUTO, { control: 'loop-toggle', deck }),
    button(p, AUTO + 1, { control: 'loop-or-jump-size', deck, change: 'halve' }),
    button(p, AUTO + 2, { control: 'loop-or-jump-size', deck, change: 'double' }),
    button(p, AUTO + 3, { control: 'loop-toggle', deck }),
    button(p, AUTO + SHIFT + 1, { control: 'beatjump', deck, direction: 'back' }),
    button(p, AUTO + SHIFT + 2, { control: 'beatjump', deck, direction: 'forward' }),
    // manaDJ has no manual loop endpoints. Use the four pads for jumps.
    button(p, MANUAL, { control: 'beatjump', deck, direction: 'back' }),
    button(p, MANUAL + 1, { control: 'beatjump', deck, direction: 'forward' }),
    button(p, MANUAL + 2, { control: 'beatjump-size', deck, change: 'halve' }),
    button(p, MANUAL + 3, { control: 'beatjump-size', deck, change: 'double' }),
    ...LOOPS.map(({ note, beats }) => button(p, note, { control: 'loop-preset', deck, beats })),
    ...STEM_NAMES.flatMap((stem, i) => [
      button(p, SAMPLER + i, { control: 'stem', channel: deck, stem }),
      button(p, SAMPLER + SHIFT + i, { control: 'stem-solo', channel: deck, stem }),
    ]),
  ];
}

function deckFeedback({channel, padChannel: p}: DeckMidi): DeckFeedback {
  const loops = LOOPS.map(({ note, beats }) => ({ ...led(p, note), beats }));
  return {
    play: led(channel, 11), cue: led(channel, 12), pfl: led(channel, 84),
    quantize: led(channel, 96), sync: led(channel, 88), keyLock: led(channel, 26),
    slipMode: led(channel, 78), vinylMode: led(channel, 23),
    hotCuePads: CUES.map(n => led(p, n)),
    hotCuePadsShifted: CUES.map(n => led(p, n + SHIFT)),
    jumpPads: [0, 1, 2, 3].map(i => led(p, MANUAL + i)),
    gridPads: [],
    loopActive: [led(p, AUTO), led(p, AUTO + 3)],
    loopPads: loops.slice(0, 4), loopPadsShifted: loops.slice(4),
    stemPads: STEM_NAMES.map((_, i) => led(p, SAMPLER + i)),
    stemPadsShifted: STEM_NAMES.map((_, i) => led(p, SAMPLER + SHIFT + i)),
  };
}

export const DDJ_SB2: Mapping = {
  portNameMatch: 'DDJ-SB2',
  connectMessage: [0x9b, 0x09, 0x7f],
  bindings: [
    ...DECKS.flatMap(deckBindings),
    ...sharedMixer(),
    absolute14(GLOBAL, 5, 37, { control: 'cue-mix' }),
  ],
  feedback: {
    decks: Object.fromEntries(DECKS.map(entry => [entry.deck, deckFeedback(entry)])),
    meters: Object.fromEntries(DECKS.map(entry => [entry.deck, meter(entry.channel)])),
    beatFxEngage: fxLamps(),
  },
};
