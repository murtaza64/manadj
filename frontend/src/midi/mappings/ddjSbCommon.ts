import type { ChannelId } from '../../playback/mixer';
import type { JogProfile } from '../jogCalibration';
import type { BeatFxEffectId } from '../../playback/beatFx';

/** SB2/SB3 FX-1/2/3: three buttons, the original three effects. */
const BEAT_FX_EFFECTS: readonly BeatFxEffectId[] = ['echo', 'reverb', 'flanger'];
import type { LayeredControl } from '../actions';
import type {
  BeatFxEngageLamp,
  Binding,
  LedAddress,
  MeterAddress,
} from '../mapping';

export interface DeckMidi {
  deck: ChannelId;
  channel: number;
  padChannel: number;
}

export const DECKS: readonly DeckMidi[] = [
  { deck: 'A', channel: 0, padChannel: 7 },
  { deck: 'B', channel: 1, padChannel: 8 },
  { deck: 'C', channel: 2, padChannel: 9 },
  { deck: 'D', channel: 3, padChannel: 10 },
];

/** Absolute controls the DECK layer moves between A⟷C / B⟷D. The filter
 * knobs sit on the global channel but still report per layer (CC 23/25
 * left, 24/26 right — Mixxx binds CH3's to the left knob). */
const LAYERED: readonly LayeredControl[] = ['pitch', 'trim', 'eq', 'filter', 'channel-fader'];

export const GLOBAL = 6;

/**
 * FX units: FX1 = ch 5 (left side, DECK1/3), FX2 = ch 6 (right, DECK2/4).
 * Both drive manadj's ONE Beat FX section (CONTEXT.md, Beat FX):
 * FX-1/2/3 engage echo/reverb/flanger on the side's focused Deck;
 * SHIFT+FX-1/2/3 engage them on master. Pressing the running pairing again
 * turns the section off. The units are not independent: engaging on one
 * side moves the section there.
 */
const FX_UNITS = [
  { side: 'left', channel: 4 },
  { side: 'right', channel: 5 },
] as const;
const FX_BUTTON = 71; // FX-1; FX-2 = 72, FX-3 = 73
const FX_BUTTON_SHIFT = 99; // SHIFT+FX-1; 100, 101
/** LEVEL/DEPTH MSB/LSB pairs. The PDF lists three (per FX slot?); Mixxx
 * binds only 6/38. All three drive the same knob binding. */
const FX_LEVEL_PAIRS = [
  [2, 34],
  [4, 36],
  [6, 38],
] as const;

function fxBindings(): Binding[] {
  return FX_UNITS.flatMap(({ side, channel }) => [
    ...BEAT_FX_EFFECTS.map((effect, i) =>
      button(channel, FX_BUTTON + i, { control: 'beat-fx-engage', scope: side, effect })
    ),
    ...BEAT_FX_EFFECTS.map((effect, i) =>
      button(channel, FX_BUTTON_SHIFT + i, { control: 'beat-fx-engage', scope: 'master', effect })
    ),
    ...FX_LEVEL_PAIRS.map(([msb, lsb]) =>
      absolute14(channel, msb, lsb, { control: 'beat-fx-level', side })
    ),
  ]);
}

export function fxLamps(): BeatFxEngageLamp[] {
  return FX_UNITS.flatMap(({ side, channel }) => [
    ...BEAT_FX_EFFECTS.map((effect, i) => ({ ...led(channel, FX_BUTTON + i), scope: side, effect })),
    ...BEAT_FX_EFFECTS.map((effect, i) => ({
      ...led(channel, FX_BUTTON_SHIFT + i),
      scope: 'master' as const,
      effect,
    })),
  ]);
}

export const button = (
  channel: number,
  number: number,
  target: Extract<Binding, { controlType: 'button' }>['target']
): Binding => ({ match: { message: 'note', channel, number }, controlType: 'button', target });

export const absolute14 = (
  channel: number,
  msb: number,
  lsb: number,
  target: Extract<Binding, { controlType: 'absolute' }>['target']
): Binding => ({
  match: { message: 'cc', channel, number: msb },
  controlType: 'absolute',
  target,
  bits: 14,
  lsbNumber: lsb,
});

const jog = (
  jogProfile: JogProfile,
  channel: number,
  number: number,
  target: Extract<Binding, { controlType: 'relative' }>['target']
): Binding => ({
  match: { message: 'cc', channel, number },
  controlType: 'relative',
  target,
  encoding: 'offset-64',
  jogProfile,
});

export const led = (channel: number, number: number): LedAddress => ({
  channel,
  number,
  onVelocity: 0x7f,
});

/** CH Level Indicator: CC 2 on the deck channel, 0–127. Mixxx's SB3
 * script caps ordinary level at 117 and sends 119 for clipping — the same
 * scheme as the GRV6 meter. */
export const meter = (channel: number): MeterAddress => ({
  channel,
  number: 2,
  minValue: 0,
  levelMaxValue: 0x75,
  peakValue: 0x77,
});


export function sharedDeck({ deck, channel }: DeckMidi, profile: JogProfile): Binding[] {
  return [
    button(channel, 11, { control: 'transport', deck }),
    button(channel, 12, { control: 'cue', deck }),
    button(channel, 88, { control: 'sync', deck }),
    button(channel, 92, { control: 'match', deck }),
    button(channel, 26, { control: 'key-lock', deck }),
    // No QUANTIZE button: SHIFT+KEY LOCK (Serato's tempo range) hosts it.
    button(channel, 96, { control: 'quantize' }),
    button(channel, 23, { control: 'vinyl-mode', deck }),
    button(channel, 54, { control: 'jog-touch-edge', deck, shifted: false }),
    // Mixxx also binds 53 ("touch, vinyl off"); absent from the SB3 PDF.
    button(channel, 53, { control: 'jog-touch-edge', deck, shifted: false }),
    button(channel, 103, { control: 'jog-touch-edge', deck, shifted: true }),
    button(channel, 84, { control: 'pfl', channel: deck }),
    // DECK press reports the newly active layer on its own channel.
    button(channel, 114, { control: 'set-control-focus', deck, layered: LAYERED }),
    // TEMPO: "−" side = 0. SHIFT sends CC 5/37 — bound too so holding
    // SHIFT never freezes the fader.
    absolute14(channel, 0, 32, { control: 'pitch', deck }),
    absolute14(channel, 5, 37, { control: 'pitch', deck }),
    absolute14(channel, 19, 51, { control: 'channel-fader', channel: deck }),
    absolute14(channel, 4, 36, { control: 'trim', channel: deck }),
    absolute14(channel, 7, 39, { control: 'eq', channel: deck, band: 'high' }),
    absolute14(channel, 11, 43, { control: 'eq', channel: deck, band: 'mid' }),
    absolute14(channel, 15, 47, { control: 'eq', channel: deck, band: 'low' }),
    jog(profile, channel, 33, { control: 'jog', deck }),
    jog(profile, channel, 34, { control: 'jog-touch', deck }),
    jog(profile, channel, 35, { control: 'jog-vinyl-off', deck }),
    jog(profile, channel, 31, { control: 'jog-seek', deck }),
    jog(profile, channel, 38, { control: 'jog-seek', deck }),
  ];
}

export function sharedMixer(): Binding[] {
  return [
    {
      match: { message: 'cc', channel: GLOBAL, number: 64 },
      controlType: 'relative',
      target: { control: 'selection-move' },
    },
    button(GLOBAL, 65, { control: 'browse-activate' }),
    // No VIEW button: SHIFT+browse press toggles Performance ⟷ Library.
    button(GLOBAL, 66, { control: 'view-toggle' }),
    // LOAD L = 70 (deck 1) / 72 (deck 3); LOAD R = 71 / 73 — per layer.
    ...DECKS.map(({ deck }, index) => button(GLOBAL, 70 + index, { control: 'load', deck })),
    ...DECKS.map(({ deck }, index) =>
      absolute14(GLOBAL, 23 + index, 55 + index, { control: 'filter', channel: deck })
    ),
    absolute14(GLOBAL, 31, 63, { control: 'crossfader' }),
    ...fxBindings(),
  ];
}
