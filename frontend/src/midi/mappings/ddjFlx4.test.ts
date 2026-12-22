import { describe, expect, it } from 'vitest';
import { initialDecoderState, translateMidiMessage } from '../translator';
import { allOffMessages, encodeDeckLeds } from '../feedback';
import { audioDeviceMapping, verifiedRouteDefaults } from '../../playback/audioDeviceMapping';
import { cycleBeatFx } from '../../playback/beatFx';
import { modelForPort } from '../../setup/controllerCheck/check';
import { CONTROLLER_MODELS } from './index';
import { DDJ_FLX4 as flx4, FLX4_KEEP_ALIVE } from './ddjFlx4';

function play(...messages: number[][]) {
  let state = initialDecoderState();
  return messages.flatMap((message) => {
    const result = translateMidiMessage(message, state, flx4);
    state = result.state;
    return result.actions;
  });
}
const controls = (...messages: number[][]) => play(...messages).map((a) => a.target.control);
const edge = (a: ReturnType<typeof play>[number]) => ('edge' in a ? a.edge : null);

describe('DDJ-FLX4', () => {
  it('is recognized by its port name and keeps itself alive', () => {
    expect(modelForPort('DDJ-FLX4', CONTROLLER_MODELS)?.mapping).toBe(flx4);
    expect(modelForPort('DDJ-SB2', CONTROLLER_MODELS)?.mapping).not.toBe(flx4);
    expect(flx4.connectMessage).toEqual(FLX4_KEEP_ALIVE);
    expect(flx4.keepAlive).toEqual({ message: FLX4_KEEP_ALIVE, intervalMs: 200 });
    expect(audioDeviceMapping('DDJ-FLX4')?.model).toBe('ddj-flx4');
    expect(verifiedRouteDefaults('DDJ-FLX4', 4)).toBeNull();
  });

  it('assigns each input byte pair once, including 14-bit LSBs', () => {
    const keys = flx4.bindings.flatMap((b) => {
      const { message, channel, number } = b.match;
      const nums = b.controlType === 'absolute' && b.bits === 14 ? [number, b.lsbNumber] : [number];
      return nums.map((n) => [message, channel, n].join('/'));
    });
    expect(new Set(keys).size).toBe(keys.length);
  });

  it.each([
    ['A', 0, 7],
    ['B', 1, 9],
  ] as const)('deck %s: transport, mixer strip, jogs', (deck, ch, pad) => {
    const note = 0x90 + ch;
    const cc = 0xb0 + ch;
    expect(controls(...[0x0b, 0x0c, 0x58, 0x54, 0x60, 0x68].map((n) => [note, n, 127]))).toEqual([
      'transport', 'cue', 'sync', 'pfl', 'key-lock', 'quantize',
    ]);
    // CUE is momentary: down and up both reach dispatch.
    expect(play([note, 0x0c, 127], [note, 0x0c, 0]).map(edge)).toEqual(['down', 'up']);
    expect(play([cc, 0x13, 127], [cc, 0x33, 127])[0]).toMatchObject({
      target: { control: 'channel-fader', channel: deck }, value: 1,
    });
    expect(play([cc, 0x00, 0], [cc, 0x20, 0])[0]).toMatchObject({ target: { control: 'pitch', deck } });
    expect(controls([cc, 0x04, 64], [cc, 0x24, 0], [cc, 0x07, 64], [cc, 0x27, 0], [cc, 0x0b, 64], [cc, 0x2b, 0], [cc, 0x0f, 64], [cc, 0x2f, 0])).toEqual([
      'trim', 'eq', 'eq', 'eq',
    ]);
    expect(play([cc, 0x0f, 0], [cc, 0x2f, 0])[0].target).toEqual({ control: 'eq', channel: deck, band: 'low' });
    expect(play([cc, 0x21, 65])[0]).toMatchObject({ target: { control: 'jog', deck }, ticks: 1, jogProfile: 'ddj-flx4' });
    expect(play([cc, 0x22, 62])[0]).toMatchObject({ target: { control: 'jog-touch', deck }, ticks: -2 });
    expect(play([cc, 0x23, 66])[0]).toMatchObject({ target: { control: 'jog-vinyl-off', deck } });
    expect(play([cc, 0x29, 66])[0]).toMatchObject({ target: { control: 'jog-seek', deck } });
    expect(play([note, 0x36, 127])[0].target).toEqual({ control: 'jog-touch-edge', deck, shifted: false });
    expect(play([0x96, deck === 'A' ? 0x46 : 0x47, 127])[0].target).toEqual({ control: 'load', deck });
    expect(play([0xb6, deck === 'A' ? 0x17 : 0x18, 0], [0xb6, deck === 'A' ? 0x37 : 0x38, 0])[0]).toMatchObject({
      target: { control: 'filter', channel: deck }, value: 0,
    });
    // Loops.
    expect(controls(...[0x10, 0x11, 0x4d, 0x51, 0x53, 0x3e, 0x3d].map((n) => [note, n, 127]))).toEqual([
      'loop-preset', 'loop-toggle', 'loop-toggle', 'loop-or-jump-size', 'loop-or-jump-size', 'beatjump', 'beatjump',
    ]);
    // Pads: SHIFT moves to the next channel, same note.
    const p = 0x90 + pad;
    const ps = p + 1;
    for (let i = 0; i < 8; i++) {
      expect(play([p, i, 127])[0].target).toEqual({ control: 'hot-cue', deck, pad: i + 1 });
      expect(play([ps, i, 127])[0].target).toEqual({ control: 'hot-cue-clear', deck, pad: i + 1 });
    }
    expect(play([p, 0x20, 127])[0].target).toMatchObject({ control: 'beatjump-window', direction: 'back', divisor: 8 });
    expect(play([p, 0x27, 127])[0].target).toMatchObject({ control: 'beatjump-window', direction: 'forward', divisor: 1 });
    expect(play([p, 0x64, 127])[0].target).toEqual({ control: 'loop-preset', deck, beats: 4 });
    expect(controls([p, 0x30, 127], [ps, 0x30, 127], [p, 0x40, 127], [ps, 0x43, 127])).toEqual([
      'stem', 'stem-solo', 'stem', 'stem-solo',
    ]);
    expect(play([p, 0x10, 127], [p, 0x10, 0]).map((a) => [a.target.control, edge(a)])).toEqual([
      ['beat-fx-hold', 'down'], ['beat-fx-hold', 'up'],
    ]);
    // KEY SHIFT pads and pad-mode buttons are unbound.
    expect(play([p, 0x70, 127], [note, 0x1b, 127], [note, 0x22, 127])).toEqual([]);
  });

  it('mixer and Beat FX', () => {
    expect(play([0xb6, 0x1f, 0], [0xb6, 0x3f, 0])[0]).toMatchObject({ target: { control: 'crossfader' }, value: 0 });
    expect(controls([0xb6, 0x0c, 64], [0xb6, 0x2c, 0], [0xb6, 0x40, 1], [0x96, 0x41, 127], [0x96, 0x42, 127])).toEqual([
      'cue-mix', 'selection-move', 'browse-activate', 'view-toggle',
    ]);
    const fx = play([0x94, 0x63, 127], [0x94, 0x64, 127], [0x94, 0x4a, 127], [0x94, 0x4b, 127], [0x94, 0x47, 127], [0xb4, 0x02, 64], [0xb4, 0x22, 0]);
    expect(fx.map((a) => a.target)).toEqual([
      { control: 'beat-fx-cycle', direction: 'next' },
      { control: 'beat-fx-cycle', direction: 'prev' },
      { control: 'beat-fx-beats', change: 'halve' },
      { control: 'beat-fx-beats', change: 'double' },
      { control: 'beat-fx-on-off' },
      { control: 'beat-fx-level' },
    ]);
    // CH SELECT switch dump and the 0x6D status note do nothing.
    expect(play([0x94, 0x10, 127], [0x95, 0x11, 127], [0x96, 0x6d, 0])).toEqual([]);
  });

  it('FX SELECT cycles through the effects and wraps', () => {
    expect(cycleBeatFx(null, 'next')).toBe('echo');
    expect(cycleBeatFx('echo', 'next')).toBe('lowCutEcho');
    expect(cycleBeatFx('echo', 'prev')).toBe('roll');
    expect(cycleBeatFx('roll', 'next')).toBe('echo');
  });

  it('drives deck and pad lights and darkens them all', () => {
    const messages = encodeDeckLeds(flx4.feedback!, 'B', {
      sync: true, play: true, cue: false, pfl: true, pads: [true], gridPads: [],
      quantize: false, keyLock: false, slipMode: false, vinylMode: true, loopBeats: 4, stems: null,
    });
    for (const m of [[0x91, 0x0b, 127], [0x91, 0x58, 127], [0x91, 0x54, 127], [0x99, 0x00, 127], [0x99, 0x64, 127]]) {
      expect(messages).toContainEqual(m);
    }
    const off = allOffMessages(flx4.feedback!);
    for (const m of [[0x90, 0x0b, 0], [0x91, 0x0c, 0], [0x97, 0x00, 0], [0x9a, 0x07, 0], [0x94, 0x47, 0]]) {
      expect(off).toContainEqual(m);
    }
    expect(off).toContainEqual([0xb0, 2, 0]);
  });
});
