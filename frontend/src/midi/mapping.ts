import type { AbsoluteTarget, ButtonTarget, RelativeTarget } from './actions';
import type { ChannelId } from '../playback/mixer';
import type { BeatFxEffectId } from '../playback/beatFx';
import type { JogProfile } from './jogCalibration';

/**
 * Mapping schema (glossary: Mapping): the device-specific translation from
 * a Controller's physical controls to manadj actions. One typed module per
 * device model declares a port-name match and a list of bindings; controls
 * with no manadj counterpart are simply absent and do nothing.
 *
 * The schema names every control type from the PRD (button / absolute incl.
 * 14-bit / relative). No modifier layer: the Inpulse's SHIFT turned out to
 * be hardware-layered (shifted controls emit distinct messages), so shifted
 * functions are just more bindings.
 */

export interface MessageMatcher {
  /** 'note' matches both note-on and note-off statuses. */
  message: 'note' | 'cc';
  /** MIDI channel, 0-based (the status byte's low nibble). */
  channel: number;
  /** Note number or CC number (the first data byte). */
  number: number;
}

interface BindingBase {
  match: MessageMatcher;
}

export type Binding = BindingBase &
  (
    | { controlType: 'button'; target: ButtonTarget }
    | {
        controlType: 'absolute';
        target: AbsoluteTarget;
        bits: 7 | 14;
        /** For 14-bit values: the CC number carrying the LSB (MSB is `match.number`). */
        lsbNumber?: number;
        /** Hardware runs opposite the app's direction — the translator emits
         * 1 − value. DJ pitch faders are the canonical case (fader down =
         * faster, but the raw CC grows upward). */
        invert?: boolean;
      }
    | {
        controlType: 'relative';
        target: RelativeTarget;
        /** Default MIDI two's-complement, or center-relative 64±ticks. */
        encoding?: 'twos-complement' | 'offset-64';
        /** Device-specific live jog calibration, carried through dispatch. */
        jogProfile?: JogProfile;
      }
  );

/**
 * One light's address (glossary: Feedback). Lights on this class of device
 * are set by note-on: status 0x9<channel>, note `number`, velocity =
 * `onVelocity` for lit / 0x00 for dark.
 */
export interface LedAddress {
  /** MIDI channel, 0-based (the note-on status byte's low nibble). */
  channel: number;
  /** Note number (the first data byte). */
  number: number;
  /** Velocity meaning "lit" (device-specific; boolean lights). */
  onVelocity: number;
}

/** The LED addresses Feedback drives for one deck. */
export interface DeckFeedback {
  play: LedAddress;
  cue: LedAddress;
  /** The channel's PFL button light (headphone-cue 05). */
  pfl: LedAddress;
  /**
   * Stem kill pads (stems #210), when a Mapping binds a pad block to the
   * stems gesture: pad i mirrors STEM_NAMES[i] — lit while the stem is
   * audible, dark while killed or when the Track has no stems. Optional:
   * devices without a stem pad block omit it and are never written.
   */
  stemPads?: readonly LedAddress[];
  /**
   * The stem pads' SHIFT layer (solo): mirrors the same enabled state so
   * pads stay lit while SHIFT is held, like the hot-cue shift layer.
   */
  stemPadsShifted?: readonly LedAddress[];
  /**
   * Pads 1..8 by index, HOTCUE base-layer addresses ONLY — pad modes are
   * note-isolated on this class of device, and Feedback writes only the
   * modes the app maps (HOTCUE here, the grid-edit SAMPLER layer below);
   * unmapped modes' lights are never written.
   */
  hotCuePads: readonly LedAddress[];
  /**
   * Pads 1..8 by index, HOTCUE SHIFT-layer addresses (SHIFT is
   * hardware-layered: the shifted pads are separate lights). Feedback
   * mirrors the same assigned/empty state onto them, so pads stay lit
   * while SHIFT is held (e.g. showing which slots SHIFT+pad can clear).
   */
  hotCuePadsShifted: readonly LedAddress[];
  /** Beat Jump mode addresses. Kept dark until hardware acceptance decides
   * a useful state convention; declaring them still clears stale lights. */
  jumpPads: readonly LedAddress[];
  /**
   * Pads 1..8 by index, grid-edit (SAMPLER) base-layer addresses
   * (midi-performance-ops 05). Mapped pads light steadily iff the deck's
   * Track has a Beatgrid; pad 3 and unbound pads stay dark always.
   */
  gridPads: readonly LedAddress[];
  /** Device-specific mapped-pad mask. Omit to use the legacy state mask. */
  gridPadMapped?: readonly boolean[];
  /**
   * The deck's Q button light (midi-performance-ops 07) — mirrors the ONE
   * app-wide Quantize state: both decks' Q lamps and the TopBar toggle
   * always agree.
   */
  quantize: LedAddress;
  sync?: LedAddress;
  /** Dedicated base-layer Key Lock / Master Tempo lamp, when present. */
  keyLock?: LedAddress;
  slipMode?: LedAddress;
  vinylMode?: LedAddress;
  /**
   * The SHIFT-layer Q address (channel+3, same note) — a PROBE
   * (midi-performance-ops 07): if the hardware drives a lamp there, it
   * shows the Deck's KEY LOCK while SHIFT is held; if not, the writes are
   * inert, Key Lock stays screen-only, and the base Q lamp remains
   * quantize-only (one lamp never tells two truths). Optional so a failed
   * probe is recorded by deleting the address.
   */
  keyLockShifted?: LedAddress;
  /**
   * LOOP pad mode, base page (midi-performance-ops 02): each pad's light
   * plus the preset size it stands for — lit iff the active loop's length
   * equals `beats`, so off-ladder lengths (and no loop) show all dark.
   */
  loopPads: readonly LoopPadLamp[];
  /** Lit for any engaged loop, regardless of length. */
  loopActive?: readonly LedAddress[];
  /**
   * LOOP pad mode, shifted page. Only the BOUND pads appear (the Inpulse
   * binds 1-3 and 5); unbound pads are never written and stay dark.
   */
  loopPadsShifted: readonly LoopPadLamp[];
}

/** A LOOP-mode pad light: its address plus the preset size it represents. */
export type LoopPadLamp = LedAddress & { beats: number };

/**
 * One channel level meter's output address (four-deck-performance 36).
 * Unlike an LedAddress (a boolean note-on light), a meter is a CONTINUOUS
 * control-change output: the device lights an LED ladder from the CC value.
 * Normal level and clipping are distinct because Pioneer-family hardware
 * reserves its red range for a peak indicator rather than ordinary VU.
 */
export interface MeterAddress {
  /** MIDI channel, 0-based (the CC status byte's low nibble). */
  channel: number;
  /** CC number (the first data byte). */
  number: number;
  /** CC value meaning "silent / dark" (device-specific; usually 0). */
  minValue: number;
  /** Highest CC value used for ordinary (non-clipping) level. */
  levelMaxValue: number;
  /** CC value that enters the device's red range, used only for clipping. */
  peakValue: number;
}

/** Device-specific CC encoding for a Beat FX time-unit indicator. */
export interface BeatFxBeatAddress {
  channel: number;
  number: number;
  offValue: number;
  values: readonly { beats: number; value: number }[];
}

export type BeatFxEngageLamp = LedAddress & {
  scope: 'left' | 'right' | 'master';
  effect: BeatFxEffectId;
};

/** Device knowledge for Feedback: every light the app writes, per deck. */
export interface MappingFeedback {
  /** A two-Deck Controller may omit C/D; layered four-Deck devices provide all. */
  decks: Partial<Record<ChannelId, DeckFeedback>>;
  /**
   * The assistant button's light (midi-performance-ops 08) — lit iff any
   * Deck follows (mirrors the FilterBar). One button, so it lives beside
   * the decks. Optional: absent until the address is hardware-learned.
   */
  assistant?: LedAddress;
  /**
   * The Beat FX ON/OFF light (gh#272) — mirrors the one section's master
   * gate. Optional: devices without a Beat FX section omit it.
   */
  beatFx?: LedAddress;
  /** Beat FX time-unit indicator (GRV6 CC output), if host-driven. */
  beatFxBeat?: BeatFxBeatAddress;
  /**
   * FX button lights (beat-fx-engage, DDJ-SB3): lit iff the section is on
   * with `effect` targeting the lamp's scope (side's focused Deck / master).
   */
  beatFxEngage?: readonly BeatFxEngageLamp[];
  /**
   * Per-channel level-meter output addresses (four-deck-performance 36).
   * A four-channel device provides all of A–D; a device without host-driven
   * meters omits this entirely (no meter output is ever sent). Each meter
   * follows only its own channel's signal (channel isolation).
   */
  meters?: Partial<Record<ChannelId, MeterAddress>>;
}

export interface Mapping {
  /** Case-sensitive substring matched against the MIDI input port's name. */
  portNameMatch: string;
  /** Request initial hardware positions once per connected output
   * (a short message, or SysEx starting 0xF0). */
  connectMessage?: readonly number[];
  /** Sent to each connected output every intervalMs while attached
   * (DDJ-FLX4 keep-alive SysEx). */
  keepAlive?: { readonly message: readonly number[]; readonly intervalMs: number };
  bindings: readonly Binding[];
  /** LED Feedback addresses; absent = no (mapped) lights on the device. */
  feedback?: MappingFeedback;
}
