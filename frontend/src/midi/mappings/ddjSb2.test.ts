import { describe, expect, it } from 'vitest';
import { initialDecoderState, translateMidiMessage } from '../translator';
import { allOffMessages, encodeDeckLeds } from '../feedback';
import { audioDeviceMapping, verifiedRouteDefaults } from '../../playback/audioDeviceMapping';
import { modelForPort } from '../../setup/controllerCheck/check';
import { CONTROLLER_MODELS } from './index';
import { DDJ_SB2 as sb2 } from './ddjSb2';

function play(...messages: number[][]) {
  let state = initialDecoderState();
  return messages.flatMap(message => {
    const result = translateMidiMessage(message, state, sb2);
    state = result.state;
    return result.actions;
  });
}

describe('DDJ-SB2', () => {
  it('recognizes the controller and requests positions without guessing audio outputs', () => {
    expect(modelForPort('PIONEER DDJ-SB2 MIDI', CONTROLLER_MODELS)?.mapping).toBe(sb2);
    expect(modelForPort('DDJ-SB3', CONTROLLER_MODELS)?.mapping).not.toBe(sb2);
    expect(sb2.connectMessage).toEqual([0x9b, 9, 127]);
    expect(audioDeviceMapping('Pioneer DDJ-SB2')?.model).toBe('ddj-sb2');
    expect(verifiedRouteDefaults('DDJ-SB2', 4)).toBeNull();
  });
  it('assigns each input byte pair once, including 14-bit fine controls', () => {
    const keys = sb2.bindings.flatMap(b => {
      const { message, channel, number } = b.match;
      const nums = b.controlType === 'absolute' && b.bits === 14 ? [number, b.lsbNumber] : [number];
      return nums.map(n => [message, channel, n].join('/'));
    });
    expect(new Set(keys).size).toBe(keys.length);
  });
  it.each(['A','B','C','D'])('addresses the active layer on deck %s', deck => {
    const ch = 'ABCD'.indexOf(deck);
    const note = 0x90 + ch, cc = 0xb0 + ch, pad = 0x97 + ch;
    const buttons = play(...[11,12,88,78,84,114].map(n => [note,n,127]));
    expect(buttons.map(a => a.target.control)).toEqual(['transport','cue','sync','slip-mode','pfl','set-control-focus']);
    expect(buttons[5].target).toMatchObject({ deck });
    expect(play([0x96,70+ch,127])[0].target).toEqual({control:'load',deck});
    expect(play([cc,34,62])[0]).toMatchObject({target:{control:'jog-touch',deck},ticks:-2,jogProfile:'ddj-sb2'});
    expect(play([cc,19,127],[cc,51,127])[0]).toMatchObject({target:{control:'channel-fader',channel:deck},value:1});
    expect(play([0xb6,23+ch,0],[0xb6,55+ch,0])[0]).toMatchObject({target:{control:'filter',channel:deck},value:0});
    for (const [i,n] of [0,1,2,3,64,65,66,67].entries()) {
      const actions = play([pad,n,127],[pad,n,0],[pad,n+8,127]);
      expect(actions).toEqual(['down','up','down'].map((edge,j) => ({
        kind:'button',edge,target:{control:j===2?'hot-cue-clear':'hot-cue',deck,pad:i+1},
      })));
    }
    expect(play(...[16,17,18,19,32,33,34,35,48,56,80,91].map(n=>[pad,n,127])).map(a=>a.target.control))
      .toEqual(['loop-toggle','loop-or-jump-size','loop-or-jump-size','loop-toggle','beatjump','beatjump',
        'beatjump-size','beatjump-size','stem','stem-solo','loop-preset','loop-preset']);
    expect(play([pad,4,127],[pad,96,127],[note,64,127])).toEqual([]);
  });
  it('keeps headphone mix, browser, FX and crossfader separate',()=>{
    const result = play([182,5,127],[182,37,127],[182,64,127],[148,71,127],[149,101,127],[182,31,0],[182,63,0]);
    expect(result.map(a=>a.target.control)).toEqual(['cue-mix','selection-move','beat-fx-engage','beat-fx-engage','crossfader']);
    expect(result[1]).toMatchObject({ticks:-1});
    expect(result[2].target).toMatchObject({scope:'left',effect:'echo'});
    expect(result[3].target).toMatchObject({scope:'master',effect:'flanger'});
  });
  it('lights the second cue bank and active loop and clears them on release',()=>{
    const messages=encodeDeckLeds(sb2.feedback!, 'C', {
      sync:false,play:true,cue:false,pfl:true,pads:[false,false,false,false,true],gridPads:[],
      quantize:false,keyLock:false,slipMode:true,vinylMode:true,loopBeats:4,stems:null,
    });
    for(const [status,n] of [[0x99,64],[0x99,72],[0x99,16],[0x99,88],[0x92,78],[0x92,84]]) {
      expect(messages).toContainEqual([status,n,127]);
      expect(allOffMessages(sb2.feedback!)).toContainEqual([status,n,0]);
    }
  });
});
