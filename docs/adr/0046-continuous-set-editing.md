# Continuous Set editing on four Decks

Status: proposed, with the core decisions below agreed on 2026-12-19. The desktop sandbox has a working prototype.

A Set can contain overlapping handovers, repeated Tracks and corrections made during performance. Editing one pin at a time hides their interactions. The Mix editor will present the whole Set on a continuous timeline with four persistent Deck lanes and color-coded Transition and Routine blocks on the beat ruler.

## Decisions

- Each Track appearance has its own identity, placement, automation and Deck assignment. The planner allocates A–D automatically and the DJ can override the assignment. Reusing a Deck or a Track must preserve earlier edits.
- Edits belong to the Set by default. Updating a library original or saving a new Transition or Routine requires an explicit action.
- Grouping a passage as a Routine and ungrouping it must preserve playback, including seeks, automation and timing. Reusable material can be inserted, extracted and replaced.
- A Session can become an editable Set. Preserve the captured performance before cleanup, including mistakes, repeated Tracks and corrective seeks. Keep the source Session intact.

## Relationship to existing decisions

This changes the scope of ADR 0037. The Set view uses physical Decks, while reusable artifacts retain their portable roles and stable slot identities (ADR 0039). It also extends ADR 0035. Grouping inside a Set preserves the current performance, whereas pinning a different library Routine can replace it.

Session capture contains events and gaps in coverage (ADR 0033). Import must distinguish recorded material from any reconstruction. Take promotion and library updates remain separate choices.

## Editing behavior agreed for the prototype

One beat ruler spans the Set. A tempo lane supports changes and ramps. Individual appearances retain source timing, including imperfect alignment. The main canvas and overview share a single playhead. Zoom and pan change the viewport independently of playback.

Moving an appearance normally shifts later appearances with it. A modifier temporarily reverses that choice. The Set tracklist and canvas share selection and running order. Automation remains editable during solo passages and between blocks.

Blocks stack when they overlap. Routine blocks are green, Transitions blue, Takes yellow, Cameos orange and unidentified passages grey. Select a block to inspect it, double-click to zoom, drag to move and drag its edges to change its bounds. Routines start collapsed. Expanding reveals internal handovers, while ungrouping removes the grouping and retains the performance.
