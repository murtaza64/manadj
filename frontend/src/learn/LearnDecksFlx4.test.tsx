// @vitest-environment jsdom
import { simulatedPort } from './simulatedPort.testSupport';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { DDJ_FLX4 } from '../midi/mappings/ddjFlx4';
import { DDJ_SB2 } from '../midi/mappings/ddjSb2';
import { _resetLedClaimForTests, ledOwner } from '../midi/ledClaim';
import { _resetOutputStoreForTests, controllerOutputAttached } from '../midi/outputStore';
import { emitRawMidi } from '../midi/rawTap';
import type { LiveState } from './lesson';
import { liveWith } from './lessonCuePlay';
import { LearnDecksLesson } from './LearnDecksCoach';
import { learnRequestedByUrl } from './learnStore';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLDivElement;
let clock = 0;
const now = () => clock;
let live: LiveState = liveWith({});
const readLiveState = () => live;
let flx4Sent: number[][] = [];
let sb2Sent: number[][] = [];

let port: Awaited<ReturnType<typeof simulatedPort>>;
const flx4 = (status: number, note: number, value = 127) => port.press(status, note, value);
const text = (id: string) => host.querySelector(`[data-testid="${id}"]`)?.textContent ?? '';
const click = (id: string) => act(() => (host.querySelector(`[data-testid="${id}"]`) as HTMLButtonElement).click());
const run = async (ms: number) => {
  for (let t = 0; t < ms; t += 50) {
    clock += 50;
    await act(async () => vi.advanceTimersByTime(50));
  }
};
const skipTo = (line: RegExp) => {
  for (let i = 0; i < 20 && !line.test(text('learn-line')); i++) click('learn-skip');
};

beforeEach(async () => {
  port = await simulatedPort(DDJ_FLX4);
  vi.useFakeTimers();
  clock = 0;
  live = liveWith({});
  flx4Sent = [];
  sb2Sent = [];
  _resetOutputStoreForTests();
  _resetLedClaimForTests();
  controllerOutputAttached('flx4-out', { mapping: DDJ_FLX4, send: (m) => flx4Sent.push([...m]) });
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  port.close();
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
});

const mount = (forced: 'sb2' | 'flx4' | null = null) =>
  act(() => root.render(<LearnDecksLesson onClose={() => undefined} now={now} readLiveState={readLiveState} forced={forced} />));

it('picks the FLX4 automatically when it is the connected controller', () => {
  mount();
  expect(host.querySelector('[data-testid="learn-decks"]')?.getAttribute('data-hardware')).toBe('flx4');
  expect(text('learn-title')).toMatch(/DDJ-FLX4 · Lesson 1: CUE and PLAY/);
  expect(host.querySelector("aside")).toBeTruthy();
});

it('prefers the FLX4 when both are connected; ?learn=sb2 forces the SB2', () => {
  controllerOutputAttached('sb2-out', { mapping: DDJ_SB2, send: (m) => sb2Sent.push([...m]) });
  mount();
  expect(host.querySelector('[data-testid="learn-decks"]')?.getAttribute('data-hardware')).toBe('flx4');
  mount('sb2');
  expect(host.querySelector('[data-testid="learn-decks"]')?.getAttribute('data-hardware')).toBe('sb2');
  expect(text('learn-title')).toMatch(/DDJ-SB2 · The basics/);
});

it('URL: ?learn=flx4 forces, ?learn=1 auto-picks', () => {
  expect(learnRequestedByUrl('?learn=flx4')).toBe('flx4');
  expect(learnRequestedByUrl('?learn=SB2')).toBe('sb2');
  expect(learnRequestedByUrl('?learn=1')).toBeNull();
  expect(learnRequestedByUrl('?view=performance')).toBe(false);
});

it('ignores SB2 input while teaching on the FLX4', () => {
  mount('flx4');
  skipTo(/Tap CUE on Deck 1/);
  act(() => emitRawMidi({ data: [0x90, 0x0c, 0x7f], portNameMatch: 'DDJ-SB2', portName: 'DDJ-SB2' }));
  expect(text('learn-line')).toMatch(/Tap CUE on Deck 1/);
});

it('runs lesson 1 on simulated FLX4 input and blinks FLX4 lights', async () => {
  mount();
  expect(ledOwner()).toBe('learn-decks');
  await run(7000);
  expect(text('learn-line')).toMatch(/Tap CUE on Deck 1/);
  flx4Sent = [];
  await run(600);
  expect(flx4Sent).toContainEqual([0x90, 0x0c, 0x7f]); // deck 1 CUE blinks
  expect(flx4Sent).toContainEqual([0x90, 0x0c, 0]);

  flx4(0x91, 0x0c); // deck 2 CUE: wrong deck
  expect(text('learn-hint')).toMatch(/CUE/);
  flx4(0x90, 0x0c); // deck 1 CUE
  expect(text('learn-line')).toMatch(/cue point/);
  await run(2000);
  expect(text('learn-line')).toMatch(/hold CUE/i);

  // Hold CUE ~1 s, then release.
  flx4(0x90, 0x0c);
  await run(1000);
  flx4(0x90, 0x0c, 0);
  expect(text('learn-line')).toMatch(/snap back/);
  expect(port.transport.cueDown).toHaveBeenCalledWith('A');
  expect(port.transport.cueUp).toHaveBeenCalledWith('A');
  await run(2000);
  expect(text('learn-line')).toMatch(/press PLAY while holding/);

  // Hold CUE, PLAY, release CUE; the deck keeps playing.
  flx4(0x90, 0x0c);
  flx4(0x90, 0x0b);
  flx4(0x90, 0x0c, 0);
  live = liveWith({ playing: { 1: true, 2: false }, beat: { 1: 3, 2: null } });
  await run(100);
  expect(text('learn-line')).toMatch(/keeps playing/);
  await run(2100);
  live = { ...live, synced: { 1: false, 2: true }, beat: { 1: 8, 2: null } };
  flx4(0x91, 88);
  await run(2200);
  flx4(0x91, 12);
  flx4(0x91, 12, 0);
  await run(1800);
  flx4(0x91, 12);
  await run(1000);
  flx4(0x91, 12, 0);
  await run(1800);
  flx4(0x91, 11);
  expect(text('learn-line')).toMatch(/Right on the 1/);
  await run(2300);
  flx4(0x90, 12);
  live = liveWith({ playing: { 1: false, 2: true }, synced: { 1: true, 2: false }, beat: { 1: null, 2: 16 } });
  await run(1100);
  flx4(0x90, 88);
  await run(2200);
  flx4(0x90, 11);
  await run(2300);
  expect(text('learn-progress')).toBe('Done!');
});

it('on-the-1 step: counts deck 1 on screen and judges deck 2’s PLAY', async () => {
  live = liveWith({ playing: { 1: true, 2: false }, beat: { 1: 9.2, 2: null } });
  mount('flx4');
  skipTo(/On the next 1, press PLAY on Deck 2/);
  await run(100);
  expect(host.querySelector('.learn-count__beat.is-now')?.textContent).toBe('2');
  flx4(0x91, 0x0b); // PLAY on beat 2
  expect(text('learn-hint')).toMatch(/beat 2/);
  live = liveWith({ playing: { 1: true, 2: false }, beat: { 1: 12.1, 2: null } });
  flx4(0x91, 0x0b);
  expect(text('learn-line')).toMatch(/Right on the 1/);
  expect(port.transport.togglePlay).toHaveBeenCalledWith('B');
});

it('pagehide darkens the current FLX4 sweep and releases it', () => {
  mount();
  flx4Sent = [];
  act(() => window.dispatchEvent(new Event("pagehide")));
  expect(ledOwner()).toBeNull();
  expect(flx4Sent).toEqual([[0x90, 11, 0]]);
});
