# Learn the decks (DDJ-SB2, DDJ-FLX4)

## Start a lesson

Open **Settings → Controller check → Learn the decks**. Settings closes and
Performance opens with a small coach card in the lower corner. Your tracks
keep playing. The DDJ-FLX4 starts **Lesson 1: CUE and PLAY**. The DDJ-SB2
starts **The basics**, followed by four bonus groups.

Use `?learn=1` to pick the connected controller automatically (FLX4 wins if
both are connected), or force a lesson with `?learn=flx4` or `?learn=sb2`.

Follow the cyan outlines on the real decks, mixer, waveforms and Library.
If a pane is hidden, the card tells you where to look. Use the controller
for the exercises. The coach watches your presses and shows hints, while
mouse, keyboard and MIDI still control the mix. **Move left** or **Move
right** uncovers the other side of the Library.

Use **Back** and **Skip** (Alt+← and Alt+→) to navigate, **Bonus** to jump
to the SB2 extras, or **Restart** to begin again. **Close**, Esc, opening
Settings or leaving Performance ends the lesson. Progress stays in memory.

## The steps

Basics (steps 1–8):

1. Hello: the lights sweep. Then load a track on both decks (BROWSE + LOAD).
2. PLAY deck 1, tap CUE (back to the start point), hold CUE (preview), PLAY again.
3. Deck 1 channel fader down then up (the hardware meter shows the level).
4. Deck 2 PLAY, then SYNC: both BPMs shown and matched.
5. Deck 1 TEMPO with sync on: deck 2 follows.
6. Headphone CUE on deck 2.
7. First transition: crossfader left, deck 2 fader up, crossfader right.
8. Jog wheel: press the top to scratch, turn the edge to nudge, then centre
   the phase meter.

Bonus: 9 low EQ swap on the 16-bar phrase countdown · 10 filter sweep ·
11 hot cue pad 1 (set, then jump) · 12 a guided first mix back to deck 1.

## FLX4 lesson 1: CUE and PLAY

manaDJ's CUE works like a CDJ: tap = back to the cue point and stop; hold =
play from the cue point while held, snap back on release; PLAY while holding
CUE = keeps playing after you let go.

1. Hello sweep, load both decks.
2. Deck 1: tap CUE, then hold CUE ≥ 0.7 s and release.
3. Deck 1: hold CUE, press PLAY, let go of CUE: it keeps playing.
4. Deck 2: BEAT SYNC, tap CUE, hold CUE to preview.
5. Deck 2 on the 1: the screen counts deck 1's bar (1 2 3 4) and deck 2's
   PLAY light flashes with it (long on the 1). Press PLAY on the 1; within
   ±¼ beat passes. A miss says which beat it was, or early/late, and asks to
   press CUE (jump back) and try again; after 4 tries it moves on.
   Holding CUE first counts from the CUE press, since that is when the
   audio started.
6. The other way: CUE on deck 1 stops it, BEAT SYNC on deck 1.
7. Deck 1 on deck 2's 1.

The count uses the beatgrid (beat 1 = the grid's first beat, every 4 beats a
bar). A track without a beatgrid can't be judged; the step then passes on
any start.

## How it works

- `frontend/src/learn/lesson.ts`: the SB2 basics and a pure reducer (MIDI,
  clock ticks, Back/Skip/Restart in; lesson state out).
- `frontend/src/learn/lessonCuePlay.ts`: FLX4 lesson 1.
- `frontend/src/learn/hardware.ts`: controller selection, notes and LED addresses.
- `frontend/src/learn/lessonLeds.ts`: which lights are lit at a moment, and
  the diff into note-on messages. The SB2 has no native blink, so blinking is
  our own 250 ms clock.
- `frontend/src/learn/LearnDecksCoach.tsx`: the card and live readouts.
- `frontend/src/learn/targets.ts`: step highlights on `data-learn` controls.
- Input comes from `midi/rawTap.ts`, which the adapter feeds every message
  from a mapped port. The Controller layer still acts on each press, so PLAY
  really plays.
- The lesson claims only the current LED addresses on the chosen model,
  including the dark half of each blink. Other lights and meters remain live.
  When a step ends or the card closes, the bridge restores the latest normal
  value of each released light.

FLX4 lights are the same deck notes on channels 0/1; its hot cue pads are
channel 7 (deck 1) and 9 (deck 2), notes 0–7.

SB2 addresses the lesson uses (note-on, velocity 0x7F lit / 0x00 dark):

| Light | Deck 1 | Deck 2 |
|---|---|---|
| PLAY | ch 0 note 11 | ch 1 note 11 |
| CUE | ch 0 note 12 | ch 1 note 12 |
| SYNC | ch 0 note 88 | ch 1 note 88 |
| Headphone CUE | ch 0 note 84 | ch 1 note 84 |
| Hot cue pads 1–4 | ch 7 notes 0–3 | ch 8 notes 0–3 |

## Known limits

- Only Decks 1/2 (A/B). If a side is toggled to Deck 3/4, the lesson says to
  press DECK on that side.
- Hot cue steps assume the pads are in HOT CUE mode. The pad-mode buttons are
  hardware-managed, so the lesson can't light or switch them; it hints instead.
- The phase step needs both decks playing on a beatgrid; otherwise Skip.
- Two app windows on the same machine both receive the SB2. Run only one
  during a lesson.
