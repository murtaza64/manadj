# PRD: Transition editor — two tracks, drawn saved Transitions

Status: ready-for-agent (re-scoped 2026-07-03; see Re-scope below)

## Re-scope (supersedes conflicting statements below)

Prototype iteration inverted the model (ADR 0010 amendment):

- The **Transition is the first-class persisted artifact**: ordered Track pair + anchors + duration + tempo-match + drawn lanes. Directional. A pair usually has one ("Transition 1", auto-created), occasionally more via a create-new dropdown; edits autosave to the active one — no save ceremony.
- The editor is the **third top-panel mode** — cycle Library (one deck) / Performance (two decks) / Transition editor — over the shared bottom library-browse panel (`Library browseOnly` + selection-based load → A/B).
- **Audio isolation + handoff**: the editor keeps its own deck pair; entering it pauses the shared decks (one audible surface at a time) and adopts their loaded track(s) as a load shortcut.
- **Deferred**: sequenced Mixes (a later feature composing saved Transitions), arbitrary-length arrangements. Transition templates were deferred here originally; they are now designed (see Transition templates below) and scheduled behind DB persistence.
- Real/effective BPM shown per deck (editable base + tempo-matched effective).

### Graduation (decided 2026-07-03)

The prototype **is graduating** (user verdict; NOTES.md). Graduation is incremental, render/motion layer first:

1. Productionize the timeline render/motion layer in place (issue 01): `WebGLWaveformRenderer` gains a driven-draw mode (the editor's single rAF motion clock calls `draw()` after writing DOM transforms — no independent renderer loops) and visible-window geometry when externally windowed (constant cost in zoom, replacing full-track regen per zoom step). The prototype shell keeps running on top; other surfaces are unaffected.
2. Remaining real-module fixes from the prototype ride back to the main line (issue 02).
3. Shell graduation (DB persistence, third top-panel mode integration) — slices to be cut after the remaining verdict details (drawing feel, playback conviction) are recorded.

Named escalations, not built: LOD/mipmap geometry pyramid if fit-zoom aggregation on long tracks is still hot; imperative per-frame timeline styles if the per-zoom-frame React commit blows frame budget.

### Transition templates (designed 2026-07-03, grill session; sharpened 2026-07-04 grill; issue 03)

**Template = beat-domain recipe; Transition = seconds instance.** Instantiation translates beats → seconds via the tempo-matched beatgrids, keeping ADR 0010's seconds-based model intact (anchor rules are edit-time affordances).

- Contents (**anchor model reworked 2026-07-04 #2, issue 28**): an **alignment rule** — `alignB.base` (cue slot 1–8 or grid origin, no delta) lands on `alignA.base + deltaBeats` (single whole-beat delta, resolved on A's grid — under tempo-match two deltas only matter through their difference, so the second was redundant state) — and a **window** `beforeBeats`/`afterBeats` around the alignment instant (free-signed integers, `before + after ≥ 0`; zero total = hard cut at the anchor). B's anchor ≈ B's mix-in reference: the musically important moment the window is placed around. Plus `scalable: boolean` and lanes (normalized 0→1, same `LanePoint[]` as Transitions), tempo-match implied true. Lanes are **sparse**: only lanes with meaningful content are stored — hidden lanes and untouched flat defaults are stripped at save (the recipe is the author's intent, not the editor state).
- **Grid origin** (glossary): the true first downbeat — the earliest downbeat after extending the first tempo segment backward in whole beats while the extrapolated position ≥ −ε, ε = min(50ms, beatPeriod/4), carrying `bar_position` phase backward. Corrects grids whose first mark lands after the actual first downbeat (off-by-one-bar trap). A pure frontend helper used symmetrically by save (delta derivation) and apply (resolution); stored beatgrids and all other grid consumers untouched.
- Applying: the **alignment instant** (mix time) = A-local time of `alignA.base + delta` on A's grid; B's resolved anchor lands on it. Window: `startSec` = alignment − `before`·periodA (clamped ≥ 0 + notice), `durationSec` = (`before`+`after`)·periodA, `bInSec` = B-anchor time − `before`·periodB (B's native seconds — N mix-beats ≡ N B-beats under tempo-match). Lead-ins need no arithmetic tricks: "line up the drops, blend in 32 beats early, ride 32 after" = `align(A cue4 + 0 → B cue4)`, window 32/32. (The previous model aligned at the window start, forcing lead-ins through shifting both deltas by −lead — the exact unintuitiveness the rework removes.)
- **Apply target** (2026-07-04): stamp into the active Transition if pristine, else create a new Transition in the pair's set. Either way the receiving Transition takes the template's name (the only recipe→instance link; no provenance is stored).
- Length classes: fixed (applies at exactly `before + after`; choreographed moves) vs scalable (apply-time total beat count, default `before + after`); scaling is **proportional** — `k = chosenTotal / (before + after)`, `before' = round(before·k)`, `after' = chosenTotal − before'` — so the anchor keeps its relative position in the window (the anchor is the mix-in point; the shape around it is the recipe). The scalable "prompt" is **not a modal**: an inline beat-count stepper in the picker row, beat-jump idiom (`◀ [n] ▶`, halve/double).
- Cue-slot convention (glossary): a ladder into the drop — 4 = drop, 3 = 8 bars before 4, 2 = 8 bars before 3, 1 = typically 16 bars before 2; slots 5–8 convention-less.
- Apply fallback chain, no silent guessing. Grid-origin anchors resolve directly from the grid. Cue-slot anchors: set cue → **relative ladder resolution** (derive from the nearest set ladder slot via the convention offsets, e.g. missing 3 with 4 set → 4 − 32 beats) → **absolute last resort** from grid origin (4 ≈ beat 128; 3 ≈ 96; 2 ≈ 64; 1 ≈ 0) → slots 5–8, or resolution impossible: anchors untouched. **Anchoring is all-or-nothing** (2026-07-04): if either side fails all steps, neither `startSec` nor `bInSec` is touched — anchors are a pairwise alignment decision, partial anchoring is silently broken. Lanes/length/tempo-match still stamp (missing A grid degrades further: duration also untouched). Out-of-range resolutions clamp. Every substitution/degradation gets a one-line notice naming the path ("cue 3 missing on B — derived from cue 4 (−8 bars)").
- **Tempo-match beyond ±8%** (2026-07-04): the editor's private player widens its varispeed range (editor-only; Performance view untouched) so templates genuinely align beats on extreme pairs; a notice fires when |ΔBPM| > 8% ("extreme tempo match — expect artifacts"). Reversible playback-layer tweak — recorded here, no ADR amendment.
- Authoring: save-from-Transition only, no separate abstract editor. **Preconditions: beatgrids on both sides** (button disabled + tooltip otherwise); hot cues optional. "Save as template" opens a modal (the deliberate act that earns one) asking one question per side — the anchor base, from that track's set cue slots plus "first downbeat". Everything else derives from the drawn Transition, in this order (2026-07-04 #2): alignment instant = mix position of B's base under the current alignment; `deltaBeats` = instant − A-base, in A-beats, rounded; `lengthBeats` = round(duration/periodA) (total first, so length survives rounding); `before` = round((instant − startSec)/periodA); `after = lengthBeats − before` (remainder, never rounded independently). Defaults: B = **earliest set cue inside B's window span**, else nearest set cue, else grid origin; A = set cue nearest the resulting alignment instant. The modal shows the derived sentence — "B's cue 2 lines up with A's cue 4 + 8 beats; window 32 before / 64 after" — that sentence IS the recipe. Lanes normalized and stripped to meaningful content. Editing later = load onto a pair, edit, re-save. Management = dropdown next to the TransitionSwitcher: per-row apply (+ scalable stepper), inline rename, two-step delete, "Save current as template…" entry. Duplicate names allowed (identity is the uuid).
- **Persistence** (2026-07-04; columns reworked #2, issue 28): own DB slice per ADR 0011's pointer — `transition_templates` table (`id`, client-generated `uuid`, `name`, `align_a_base`, `align_delta_beats`, `align_b_base`, `before_beats`, `after_beats`, `scalable`, `lanes_json`, timestamps), alembic migrations. The 0014 column swap **converts old rows exactly** (renumbered from 0011 at landing — trunk landed a parallel 0011–0013 first) (at the old window start B's track position was `baseB + dB`, so B's bare anchor sits −dB beats after it): `align_delta_beats = dA − dB`, `before_beats = −dB`, `after_beats = length_beats + dB`. The old worked example (`alignA(cue4,+32)`, `alignB(cue4,−32)`, length 64) converts to delta 64, window 32/32 — the canonical new-model move, which is a good sanity check that the models are the same geometry in different coordinates. **CRUD API** — unlike Transitions, saves are explicit user acts with no autosave loop, no pair scoping, no reconciliation; collection-replace buys nothing here.

### Deck slides (grill 2026-07-03 #2, A-side re-decided #3; issues 11–12, prototype iterations)

Hot cue and beat jump controls on deck B act as **Slides** (glossary), not transport: they realign the pair. Deck A's controls are plain **transport** (jump the playhead). Axiom: **the sketch origin is A's start** (glossary: Sketch origin) — no A content-offset exists, so A ≡ the mix axis and navigating A is navigating the mix.

- Gesture × lock semantics (each Slide changes the A↔B alignment; the lock chooses which side the window sticks to):

  | Gesture | Preserves | Mutates |
  |---|---|---|
  | B-slide, unlocked | window↔A | `bInSec` |
  | B-slide, locked | window↔B | `startSec` |
  | A hot cue / beat jump | everything | playhead only (plain seek) |

  (Re-decided 2026-07-03 #3: the original mirror-A slide rows added no expressive power — unlocked-A ≡ locked-B, locked-A ≡ unlocked-B — and cost a per-session re-explanation. One deck slides; the other is the axis you navigate.)
- **Playhead rule (B-slides)**: the playhead's mix position never moves and stays pinned to A — a Slide re-cues only deck B; A never hiccups, also while playing. A-side jumps are ordinary seeks (both decks re-cue, same as a timeline click).
- **Signature gesture**: tap A's drop cue (playhead jumps there) → tap B's drop cue unlocked (B's drop aligns under the playhead) = double-drop in two comprehensible gestures.
- **Hot cue math**: B-slide Δ = cueTime − B's track-time at the playhead; A-jump target = cueTime (A local ≡ mix time).
- **Beat jump controls**: reuse the established idiom (`playback/beatjump.ts`: per-deck size, halve/double, 1–128, `◀ [n] ▶` + readout); each deck's own beats (B slides scale by rateB into mix time; A jumps are phase-preserving seeks by n·60/bpmA).
- **Negative entry anchor is first-class**: `bInSec < 0` = B's audio begins partway into the window (silent lead gap). Player defers deck B's start to `startSec + (−bIn)/rateB`; the timeline draws B's block from its true audio start. Large positive `bInSec` makes B's content-origin virtual (extrapolated before mix 0 for short A into deep B) — only the audible portion exists; no clamps on the B side in either direction. The only clamp: `startSec ≥ 0` (a transition can't begin before A exists).
- **Model hygiene rider**: `bInSec` moves from `ProtoMix` into `ProtoTransition` — B's entry is pair knowledge and must switch with the named Transition (latent bug under multiple Transitions per pair).
- Slides are exact; the global snap toggle does not quantize slide results (jump the playhead to a landmark first if you want quantized aims).

### Timeline waveform redesign (2026-07-03; issue 13, prototype iteration)

Stacked half-waveforms in the main timeline, echoing the global minimap's visual language and reclaiming vertical space:

- Layout top-to-bottom: **A lanes / A half-waveform / seam / B half-waveform / B lanes** (lane strips move from under-row to the outer sides; waveforms stack in the center).
- **Peaks face the seam** (minimap convention): A anchored at its top edge growing down, B anchored at its bottom edge growing up — transient-vs-transient beat alignment reads exactly at the seam.
- **Strictly stacked, no overlap**: rows keep separate canvases and time mappings (B is tempo-stretched); the transition-window highlight spanning both rows ties them together. Overlap stays a minimap-only effect.
- Renderer change is config-only: amplitude anchor (`center` default / `top` / `bottom`) alongside `waveformBrightness`; all non-editor surfaces stay `center`. Beat ticks, cue lines, and badges render within each half.

### Library discovery & transition management → own PRD

Extracted 2026-07-03 to `.scratch/transition-library/PRD.md` (grills #4–#5: Favorite/Preferred pair/lazy persistence/switcher, library marks + filter, Find Compatible unification). Former mix-editor issues 20–22 moved there as transition-library issues 01–03.

### Marker readability (2026-07-03; issue 14, prototype iteration)

De-noising the timeline's vertical lines; hot cues become findable at distant zoom:

- **Hot cue triangles**: fixed-screen-size colored triangles at each half's baseline (outer) edge pointing toward the seam — the cue-point triangle convention; readable at any zoom. Lines and numbered badges unchanged.
- **Downbeat thinning**: at distant zooms (once weak beats are density-culled), downbeats render narrower (1px) and lighter — they're the only lines left and don't need to shout.
- **Playhead width**: the editor's DOM playhead is 3 CSS px; the renderer's is 3 buffer px (= 1.5 CSS px at DPR 2) — the "same look" comment in the CSS is wrong by the device-pixel ratio. Thin the editor playhead to match the other views' apparent width.
- **Minimap hot cues**: colored triangle markers in the global minimap (A top edge, B bottom edge), consistent with the main canvas.
- **Minimap transition window**: replace the bordered frame with a slight translucent tint, no border.

### Editor tools (grill 2026-07-03; issues 04–05, prototype iterations)

- **Chop stamp** (issue 04): shift+drag on any lane = rectangular full-cut between beat-snapped drag edges (4 inserted breakpoints, near-vertical walls); shift+click = 1-beat cut. Works on EQ lanes too (2-beat bass kill). Pure breakpoint insertion — no new model, editable like hand-drawn points. Lanes remain transition-window-only (no clip/region concept — reaffirmed).
- **Zero-length Transition shortcut** (issue 04): "cut" button sets `durationSec = 0` with beat-snapped `startSec` (model already treats zero-length as a hard cut).
- **Lane endpoint visibility** (issue 05): endpoint breakpoints (= entry/exit values) rendered larger with dark outline ring, clamped inset so they never clip at strip edges; hover shows breakpoint value, endpoints show it persistently.
- **Hotcue clarity** (issue 05): renderer config `waveformBrightness: 0–1` (default 1) scaling band colors only — markers/beatgrid full-strength; editor rows ~0.6; Player/Practice/minimaps unchanged. Rides slice 01's premultiplied-color path.
- **Node group selection** (issue 16): cmd/ctrl rubber-band + toggle select within a lane; group drag preserving shape; Delete removes selection. Per-lane in v1; cross-lane group time-shift is the named v2.
Blocked by: nothing hard — the two-track prototype runs on today's modules; graduation aligns with the ADR 0009 Mixer module (see Implementation Decisions)

## Problem Statement

As a DJ, I have no way to sketch a mix: I can play tracks and (soon) perform with two decks, but I can't lay out "this track into that track, bass swap here, 20-second blend" and listen back to it. Ideas for transitions and pairings live in my head and die there. I want to arrange tracks in a sequence with predetermined transitions — a DJ.STUDIO-style editor at sketchpad fidelity — and over time accumulate a library of transitions and pairings that feed real mixing sessions.

## Solution

A **Mix editor** mode: arrange Tracks on a horizontal timeline, where each adjacent pair overlaps in a **Transition** — anchors and duration in seconds, with drawn automation lanes (channel faders, EQ, filters) shaped in a breakpoint editor. Playback is deterministic: a MixPlayer sequences two alternating deck instances and applies lane values continuously. Lane shapes save as duration-normalized **Transition templates** ("bass swap") for reuse. v1 is a deliberately isolated two-track arranger prototype persisting to localStorage; graduation adds DB persistence and moves playback onto the shared Mixer graph.

## User Stories

1. As a DJ, I want to place two tracks on a timeline with an adjustable overlap, so that I can define where one hands over to the other.
2. As a DJ, I want to drag each track's entry/exit anchors and the transition duration in seconds, so that any style of transition is expressible — beatmatched blend, ambient wash, or hard cut.
3. As a DJ, I want to draw automation lanes (piecewise-linear breakpoints) for channel faders and EQ over the transition, so that I can shape the blend precisely without performing it.
4. As a DJ, I want outgoing/incoming fader and low-EQ lanes visible by default and the rest (mid/high EQ, filter, trim) addable on demand, so that the common case is immediate and the full mixer reachable.
5. As a DJ, I want optional per-transition tempo matching (incoming track varispeed-matched to the outgoing), so that beatmatched blends are one toggle.
6. As a DJ, I want the matched track to ramp gently back to its native BPM after the transition, so that tempo drift never compounds across a Mix.
7. As a DJ, I want anchor snap-to-beat and beat guides in the lane editor when Beatgrids exist, so that beat-aligned work is easy without being mandatory.
8. As a DJ, I want to press play anywhere on the mix timeline — including mid-transition — and hear exactly what the arrangement specifies, so that iteration is instant.
9. As a DJ, I want to save a transition's lane shapes as a named template and apply a template to another transition, so that signature moves ("bass swap") become reusable vocabulary.
10. As a DJ, I want to save and reopen Mixes, so that sketches persist across sessions.
11. As a DJ, I want each timeline block to show the track's waveform strip, so that I can aim anchors at structure (drops, breakdowns) visually.
12. As a DJ, I want the editor isolated from the Performance view's decks, so that opening a sketch never disturbs a live mix.
13. As a DJ, I want my saved Mixes to eventually surface as track-pair knowledge ("what mixes well into this?"), so that sketching builds a transition library over time.
14. As the developer, I want lane evaluation, arrangement math, template normalization, and tempo-ramp math as tested pure modules, so that playback determinism is exact and regression-guarded.

## Implementation Decisions

- **Domain model** (glossary: Mix, Transition, Transition template; ADR 0010): a Mix is an ordered Track sequence with one Transition per adjacency; no clip/region concept — played portions are implied by surrounding Transitions. Transitions are pairwise: at most two tracks sound at once.
- **Seconds-based, drawn** (ADR 0010): anchors/durations in seconds; lanes are breakpoint polylines on a duration-normalized axis; beat-snapping and tempo-match are affordances. No crossfader lane (channel faders only); no pitch lanes (tempo-match is a setting + post-transition ramp-back). Recording transitions from live two-deck performance is a deferred capture method emitting the same lane format.
- **Playback**: a MixPlayer module owns a mix-timeline clock, alternates two deck instances through the sequence, and applies lane values at animation-frame rate through the existing ramped channel setters. Seek = evaluate all lanes at *t*, position decks, play.
- **Prototype isolation**: the two-track prototype instantiates its own deck pair using today's modules — two independent DeckEngines suffice because the model has no cross-deck coupled controls (crossfader was eliminated). Needs only a channel-volume setter on the deck's existing graph. Accepted prototype trade-offs: OS-level summing (keep faders conservative; no master limiter), two contexts' clocks (millisecond-scale, fine for ideation). **Graduation** moves playback onto the shared Mixer/one-graph architecture (ADR 0009) for a real master bus and limiter — aligning with, but not blocked by, the performance-mode work.
- **Arranger UI (v1)**: horizontal timeline; per-track blocks with full-track waveform strips (renderer minimap mode); drag block offset and anchor/duration handles; lane editor under the transition region (click-add, drag, double-click-delete breakpoints); snap toggle; click-to-seek + space transport; track search picker with two slots; save/apply named templates.
- **Persistence**: prototype in localStorage JSON (the model will churn). Graduation slice: backend models for Mix, ordered entries, Transitions, templates + alembic migration — Mixes are library artifacts and future association queries want them in the DB.
- **Track association is future, not now**: a Transition already *is* a track-pair association with anchors; the planned "transition library / what mixes into this" features are an index over saved Transitions. Nothing in v1 needs to manifest associations — only avoid precluding them (the model doesn't).
- **View wiring**: separate route/view ("Mix editor"), sidebar entry alongside Performance; no coupling to Library selection or Performance decks.

## Testing Decisions

- Established seam (ADR 0002, vitest, pure modules, no Web Audio mocking):
  - Lane evaluation: mix-time → control values (breakpoint interpolation, normalized-axis stretching, out-of-transition defaults).
  - Arrangement math: mix-time → active track(s), per-deck track positions, deck alternation; anchor/duration edge cases (zero-length transition = cut, transitions at track ends).
  - Template normalization round-trip (save at one duration, apply at another).
  - Tempo-match + post-transition ramp math.
- MixPlayer's audio behavior, the arranger UI, and lane-editing feel stay ear/eye-verified — they are the prototype's research questions.

## Out of Scope

- Recording transitions from live performance (future capture method)
- More than two simultaneous tracks / non-pairwise overlaps
- Offline render/export to file (future: OfflineAudioContext over the same lane data)
- Keylock/time-stretch (tempo-matched blends detune under varispeed — same named gap as everywhere)
- ~~Track-association/transition-library features (future index over Transitions)~~ — activated 2026-07-03 (see Library discovery & transition management); auto set-building stays out
- Curve types beyond piecewise-linear; lane editing outside transitions (full-mix automation)
- Master tempo curve (DJ.STUDIO-style); per-mix master EQ/effects
- Seeding a Mix from a Playlist (obvious future flow, one line here so it isn't forgotten)

## Further Notes

- ADR 0010 records the seconds-based drawn-automation decision and its rejected alternatives; ADR 0009 defines the graph the graduated feature lands on.
- The prototype is genuinely unblocked today: DeckEngine, DeckGraph (EQ/filter/volume), the clock-driven renderer, and beatgrid/waveform APIs are all in place from the practice-view and deck-consolidation work.
- The deeper goal named during design: Mixes accumulate into a library of transitions and double-drop pairings. Every design choice here keeps that door open without building it.

## Continuous Set recovery

Port: never (the continuous four-deck Set editor is desktop-only).

After 350 ms without another edit, the editor replaces one database draft per Set. Save version creates an immutable revision and retires its draft in the same transaction. Reset returns to that revision or the initial plan. Reopening resumes the draft. Concurrent changes require review. Local storage covers interrupted saves and Session imports before a Set exists. The Library player continues to use the Set's pins.

## Storyboard editing in a Set

The side inspector has two tabs, Transitions and Visuals. Both keep the preview visible. Changing tabs keeps the transport, detail viewport, bottom overview and each tab’s selection intact. Selecting a MIX block opens Transitions. Selecting a VIZ block opens Visuals.

The desktop study at `/preview-storyboard.html` uses an in-memory copy of Set 6 and simulated beat energy. Try moving Fatso by 32 beats with its scene attached to cue 4, then undo and repeat with the scene fixed to a Set beat. The Jungle scene placements are estimates relative to the Routine start.

Port: never (this study depends on the desktop continuous Set editor).
