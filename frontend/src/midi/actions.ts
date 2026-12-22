import type { ChannelId, StemName } from '../playback/mixer';
import type { BeatFxEffectId, BeatFxTarget } from '../playback/beatFx';
import type { JogProfile } from './jogCalibration';

/**
 * The closed action vocabulary a Mapping binds hardware controls to (PRD:
 * midi-controller). A Controller adds no new capabilities — every target
 * here corresponds to an existing on-screen or keyboard action. Targets are
 * grouped by control shape:
 *
 * - Button targets fire down/up edges (the translator derives edges from
 *   note on/off).
 * - Absolute targets carry a normalized 0..1 position (7- or 14-bit on the
 *   wire; later slice).
 * - Relative targets carry signed ticks (encoders/jogs; later slice).
 *
 * This slice implements handlers only for `transport` and `cue`; the rest
 * of the vocabulary exists so later slices and mapping files add bindings
 * without reshaping these types.
 */

export type EqBand = 'low' | 'mid' | 'high';

/** Per-Deck absolute controls a hardware layer switch can move between
 * Decks (A⟷C, B⟷D). */
export type LayeredControl = 'pitch' | 'trim' | 'eq' | 'filter' | 'channel-fader';

export type ButtonTarget =
  | { control: 'transport'; deck: ChannelId }
  | { control: 'jog-touch-edge'; deck: ChannelId; shifted: boolean }
  | { control: 'slip-mode'; deck: ChannelId }
  | { control: 'vinyl-mode'; deck: ChannelId }
  | { control: 'cue'; deck: ChannelId }
  | { control: 'hot-cue'; deck: ChannelId; pad: number }
  | { control: 'hot-cue-clear'; deck: ChannelId; pad: number }
  | { control: 'hot-cue-walk'; deck: ChannelId; direction: 'prev' | 'next' }
  | { control: 'beatjump'; deck: ChannelId; direction: 'back' | 'forward' }
  /** Jump by a fraction of the Deck's configured beatjump window. */
  | {
      control: 'beatjump-window';
      deck: ChannelId;
      direction: 'back' | 'forward';
      divisor: 1 | 2 | 4 | 8;
    }
  | { control: 'beatjump-size'; deck: ChannelId; change: 'halve' | 'double' }
  /** Auto-loop engage/release (looping 03) — loops gesture class; no
   * hardware binding yet (loop-section mapping is follow-up MIDI work). */
  | { control: 'loop-toggle'; deck: ChannelId }
  | { control: 'match'; deck: ChannelId }
  | { control: 'sync'; deck: ChannelId }
  | { control: 'load'; deck: ChannelId }
  /** PFL toggle (headphone-cue 02) — mixer-facing, hence `channel`. */
  | { control: 'pfl'; channel: ChannelId }
  /** Stem kill toggle (stems #210): mixer-class button like PFL. */
  | { control: 'stem'; channel: ChannelId; stem: StemName }
  /** Stem solo (stems review, shift layer): only this stem plays;
   * soloing the already-soloed stem restores all-on (mixer.soloStem). */
  | { control: 'stem-solo'; channel: ChannelId; stem: StemName }
  /** Grid editing (midi-performance-ops 05) — stored-data edits, hence
   * registry-direct (ADR 0019): grid ops mean the same thing on every
   * view. Nudge translates the Beatgrid by one discrete ±10ms step. */
  | { control: 'grid-nudge'; deck: ChannelId; direction: 'earlier' | 'later' }
  /** Set-downbeat at the playhead — records the grid's anchor (ADR 0016). */
  | { control: 'grid-anchor'; deck: ChannelId }
  | { control: 'grid-drop-anchor'; deck: ChannelId }
  | { control: 'grid-reset-mark'; deck: ChannelId }
  | { control: 'grid-reset-delete'; deck: ChannelId }
  /** Grid tempo ops: Grow/Shrink micro-adjust (glossary) and BPM
   * halve/double, all through the one BPM write path. */
  | { control: 'grid-bpm'; deck: ChannelId; change: 'grow' | 'shrink' | 'halve' | 'double' }
  /** App-wide Quantize toggle (midi-performance-ops 07) — registry-direct
   * sticky state (ADR 0019), deck-less on purpose: both hardware Q buttons
   * are two handles on the one switch. */
  | { control: 'quantize' }
  /** SHIFT+Q: that Deck's Key Lock toggle (midi-performance-ops 07) —
   * registry-direct sticky Deck state, never surface-routed. */
  | { control: 'key-lock'; deck: ChannelId }
  /** Switch the layered physical deck surface on one side (four-Deck 03). */
  | { control: 'control-focus'; side: 'left' | 'right' }
  /** Select an explicit Deck layer when hardware reports logical state.
   * `layered` names the absolute controls the device moves with the layer
   * (its physical control reports on the active layer's channel only):
   * their soft takeover re-arms for both Decks of the pair on every switch. */
  | { control: 'set-control-focus'; deck: ChannelId; layered?: readonly LayeredControl[] }
  /** The assistant button (midi-performance-ops 08): a macro over the
   * per-Deck Follow model — all on (playing Decks, or both when nothing
   * plays) or all off. Registry-direct, browse-adjacent. */
  | { control: 'follow-macro' }
  /** LOOP pad mode (midi-performance-ops 02) — loops gesture class. The
   * target carries the pad's preset size in beats: no loop → engage at
   * the playhead; same size → release; different size → resize in place. */
  | { control: 'loop-preset'; deck: ChannelId; beats: number }
  /** SHIFT+IN/OUT (midi-performance-ops 03): state-disambiguated overload.
   * While the deck has an active loop it resizes the loop (loops gesture
   * class); idle it changes the beatjump size, exactly like the dedicated
   * `beatjump-size` target (which stays in the vocabulary for devices
   * without the overload). */
  | { control: 'loop-or-jump-size'; deck: ChannelId; change: 'halve' | 'double' }
  /** Browse-cluster buttons (four-deck-performance 25): routed to the
   * active browse surface's optional area-navigation methods (issue 24) —
   * a surface without them drops the press, like any unregistered target. */
  | { control: 'browse-activate' }
  | { control: 'browse-area-move'; direction: 'left' | 'right' }
  | { control: 'selection-page'; direction: 'up' | 'down' }
  | { control: 'selection-end'; direction: 'top' | 'bottom' }
  | { control: 'browse-focus-sidebar' }
  | { control: 'split-view-toggle' }
  /** Performance ⟷ Library app-view toggle — registry-direct (the view
   * switch is App-owned, like the keyboard backtick). */
  | { control: 'view-toggle' }
  /** SHIFT+DISCOVER: Follow's "known only" narrowing — module-store
   * direct, like Quantize. */
  | { control: 'follow-known-only' }
  /** Beat FX (gh#272). The hardware section is ONE strip over a radio
   * A–D/SP/MST target: SELECT swaps the live effect, ON/OFF gates the section,
   * and BEAT ◄ ► walks the global echo ladder. */
  | { control: 'beat-fx-select'; effect: BeatFxEffectId | null }
  /** One-button FX SELECT (DDJ-FLX4): step through the effect list. */
  | { control: 'beat-fx-cycle'; direction: 'next' | 'prev' }
  | { control: 'beat-fx-target'; target: BeatFxTarget }
  | { control: 'beat-fx-on-off' }
  | { control: 'beat-fx-beats'; change: 'halve' | 'double' }
  /** One-press FX buttons over the ONE section (DDJ-SB3 FX1/FX2 units):
   * engage `effect` on the scope — a side's focused Deck, or master —
   * (select + retarget + on); pressed again while that exact pairing runs,
   * turn the section off. */
  | { control: 'beat-fx-engage'; scope: 'left' | 'right' | 'master'; effect: BeatFxEffectId }
  /** Per-deck momentary (GRV6 DRUM RELEASE paddle, #361): held = the
   * SELECTED effect runs on `channel` regardless of ON / CH SELECT. */
  | { control: 'beat-fx-hold'; channel: ChannelId };

export type AbsoluteTarget =
  | { control: 'pitch'; deck: ChannelId }
  | { control: 'trim'; channel: ChannelId }
  | { control: 'eq'; channel: ChannelId; band: EqBand }
  | { control: 'filter'; channel: ChannelId }
  | { control: 'channel-fader'; channel: ChannelId }
  | { control: 'crossfader' }
  | { control: 'master' }
  /** Cue bus volume — the hardware headphone-level knob (headphone-cue 03). */
  | { control: 'cue-level' }
  /** Cue/mix blend. No control on this device; bindable for others. */
  | { control: 'cue-mix' }
  /** The section's single LEVEL/DEPTH balance knob (gh#272). */
  | { control: 'beat-fx-level'; side?: 'left' | 'right' };

export type RelativeTarget =
  | { control: 'jog'; deck: ChannelId }
  | { control: 'jog-vinyl-off'; deck: ChannelId }
  /** The jog's touch surface: a denser tick stream for fine paused seeks. */
  | { control: 'jog-touch'; deck: ChannelId }
  /** The jog's SHIFT layer: deliberate velocity-accelerated fast seek. */
  | { control: 'jog-seek'; deck: ChannelId }
  | { control: 'selection-move' };

/** A domain action emitted by the translator, dispatched by thin glue. */
export type MidiAction =
  | { kind: 'button'; target: ButtonTarget; edge: 'down' | 'up' }
  | { kind: 'absolute'; target: AbsoluteTarget; value: number }
  | { kind: 'relative'; target: RelativeTarget; ticks: number; jogProfile?: JogProfile };
