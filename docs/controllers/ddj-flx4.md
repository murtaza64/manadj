# Pioneer DDJ-FLX4 in manaDJ

The app detects a MIDI port containing `DDJ-FLX4`. Check the model in
Controller Check. On connection the app sends the FLX4's position query and
repeats it every 200 ms as a keep-alive (SysEx; the desktop app grants SysEx,
a browser asks).

Teaching someone? See [Learn the decks](ddj-sb2-learn.md).

**Source.** Pioneer has not published an FLX4 MIDI message list that we could
find (only hardware diagrams and firmware guides). The mapping follows the
[Mixxx FLX4 mapping](https://github.com/mixxxdj/mixxx/blob/main/res/controllers/Pioneer-DDJ-FLX4.midi.xml),
checked against a real unit where marked **HW**. **Guess** marks addresses
inferred from the DDJ-400 family or not yet seen on hardware.

## Before playing

1. Turn down the master and headphones. Close other DJ software.
2. Pick the DDJ-FLX4 audio device (4 outputs). Mixxx documents 1–2 master,
   3–4 headphones; verify with the channel fader closed and headphone CUE on.
3. Load a track on each side. Check PLAY, CUE (tap, hold), BEAT SYNC, faders.
4. Move each knob and fader once: the FLX4 does not report knob positions on
   connect, so manaDJ picks each one up when you move it.

## Controls

Channels: deck 1 = 0, deck 2 = 1. Pads: deck 1 = 7, deck 2 = 9; SHIFT moves a
pad to the next channel (8, 10) with the same note. Mixer and browser = 6.
Beat FX = 4.

| Hardware | MIDI | manaDJ action | Status |
| --- | --- | --- | --- |
| PLAY / CUE | note 0x0B / 0x0C | Transport / CDJ cue (tap, hold to preview, CUE+PLAY) | Mixxx |
| BEAT SYNC | note 0x58 | Sync | Mixxx |
| SHIFT + BEAT SYNC | note 0x60 | Key lock (rekordbox: tempo range; manaDJ has none) | Mixxx, our choice |
| SHIFT + CUE | note 0x68 | Quantize on/off | Mixxx |
| Headphone CUE | note 0x54 | Headphone cue | Mixxx |
| Jog top / edge / SHIFT | CC 0x22 (vinyl), 0x23 (vinyl off) / 0x21 / 0x29; touch note 0x36, 0x67 | Scratch / bend / seek | Mixxx |
| TEMPO | CC 0/32 | Pitch | Mixxx |
| Channel fader | CC 19/51 | Volume | **HW** |
| TRIM, HI, MID, LOW | CC 4/36, 7/39, 11/43, 15/47 | Trim, EQ | Mixxx |
| CFX | ch 6 CC 23/55 (1), 24/56 (2) | Filter | Mixxx |
| Crossfader | ch 6 CC 31/63 | Crossfader | **HW** |
| HEADPHONES MIX | ch 6 CC 12/44 | Cue/master blend | **HW** (seen) |
| BROWSE turn / press / SHIFT+press | ch 6 CC 64, note 65, 66 | Move, activate, Library ⟷ Performance | Mixxx |
| LOAD 1 / 2 | ch 6 note 70 / 71 | Load | Mixxx |
| LOOP IN (4 BEAT) | note 0x10 | 4-beat loop (no manual loop points in manaDJ) | Mixxx, our choice |
| LOOP OUT, RELOOP/EXIT | note 0x11, 0x4D | Loop on/off | Mixxx, our choice |
| CUE/LOOP CALL ◀ ▶ | note 0x51, 0x53 | Halve / double loop (or jump size) | Mixxx |
| SHIFT + CALL ◀ ▶ | note 0x3E, 0x3D | Beat jump back / forward | Mixxx |
| HOT CUE pads 1–8 | pad note 0x00–0x07 | Hot cue; SHIFT clears | Mixxx |
| BEAT JUMP pads | 0x20–0x27 | 1, 2, 4, 8 beats back/forward; SHIFT+7/8 jump size | Mixxx |
| BEAT LOOP pads (SHIFT+BEAT JUMP) | 0x60–0x67 | Loops ¼ … 32 beats | Mixxx |
| SAMPLER pads 1–4 | 0x30–0x33 | Stem kill (no sampler); SHIFT solos | Mixxx, our choice |
| KEYBOARD pads 1–4 (SHIFT+HOT CUE) | 0x40–0x43 | Stem kill; SHIFT solos | Mixxx |
| PAD FX1 / FX2 pads | 0x10–0x17 / 0x50–0x57 | Hold: selected Beat FX on this deck | **Guess** |
| KEY SHIFT pads | 0x70–0x77 | Unbound (no key shift) | — |
| FX SELECT / SHIFT | ch 4 note 0x63 / 0x64 | Next / previous effect | Mixxx |
| BEAT ◀ ▶ | ch 4 note 0x4A, 0x4B | Halve / double FX beats (Mixxx uses them for effect select) | Mixxx address, our choice |
| BEAT FX ON/OFF | ch 4/5 note 0x47 | Section on/off | Mixxx |
| LEVEL/DEPTH | ch 4 CC 2/34 | FX depth | Mixxx |
| CH SELECT | ch 4/5 notes 0x10–0x15 | Unbound: assign on screen | Reported on connect, meaning unclear |
| SMART CFX, SMART FADER | ? | Unbound: firmware features, nothing for manaDJ to drive | Not yet seen |
| MASTER LEVEL, HEADPHONES LEVEL | ch 6 CC 13/45 (seen) | Unbound: the FLX4's own audio | **HW** (CC 13/45) |

## Lights

| Light | MIDI (note-on, 0x7F lit / 0 dark) | Status |
| --- | --- | --- |
| PLAY, CUE, BEAT SYNC, headphone CUE | deck ch, notes 0x0B, 0x0C, 0x58, 0x54 | Mixxx |
| Pads (per mode) | pad ch 7/9 (SHIFT 8/10), the pad's own note | Mixxx |
| LOOP IN / OUT (loop active) | deck ch 0x10, 0x11 | Mixxx |
| BEAT FX ON | ch 4 note 0x47 | Mixxx |
| Level meter | deck ch CC 2, 0–117, 119 peak | **Guess** (Mixxx sends 0–127) |
| Quantize | none on the FLX4; manaDJ writes SHIFT+CUE (0x68), expected inert | **Guess** |

Pad-mode button lights are driven by the FLX4 itself.

## Hardware check (open)

- [x] Port name `DDJ-FLX4`, position query answered (CH SELECT state + ch 6 note 0x6D)
- [x] Channel fader, crossfader: 14-bit, MSB then LSB
- [ ] Every button and pad mode above, both decks
- [ ] Jog: top vs edge, vinyl on/off, calibration (uses the SB3 values)
- [ ] All lights, including pads per mode and the meter's red range
- [ ] Keep-alive: does the FLX4 misbehave without it (demo mode)?
- [ ] CH SELECT and SMART CFX / SMART FADER messages
- [ ] Audio outputs 1–2 master, 3–4 headphones
