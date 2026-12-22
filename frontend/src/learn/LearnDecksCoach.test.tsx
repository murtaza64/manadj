// @vitest-environment jsdom
import { simulatedPort } from './simulatedPort.testSupport';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { DDJ_SB2 } from '../midi/mappings/ddjSb2';
import { _resetLedClaimForTests, ledOwner } from '../midi/ledClaim';
import { _resetOutputStoreForTests, controllerOutputAttached } from '../midi/outputStore';
import { emitRawMidi } from '../midi/rawTap';
import { EMPTY_LIVE, type LiveState } from './lesson';
import { LearnDecksLesson, LED_OWNER } from './LearnDecksCoach';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLDivElement;
let clock = 0;
const now = () => clock;
let live: LiveState = EMPTY_LIVE;
const readLiveState = () => live;
let sent: number[][] = [];

let port: Awaited<ReturnType<typeof simulatedPort>>;
const press = (status: number, note: number, value = 127) => port.press(status, note, value);
const text = (id: string) => host.querySelector(`[data-testid="${id}"]`)?.textContent ?? '';
const click = (id: string) => act(() => (host.querySelector(`[data-testid="${id}"]`) as HTMLButtonElement).click());
/** Let the 50 ms clock run `ms` of fake time. */
const run = async (ms: number) => {
  for (let t = 0; t < ms; t += 50) {
    clock += 50;
    await act(async () => vi.advanceTimersByTime(50));
  }
};

beforeEach(async () => {
  port = await simulatedPort(DDJ_SB2);
  vi.useFakeTimers();
  clock = 0;
  live = EMPTY_LIVE;
  sent = [];
  _resetOutputStoreForTests();
  _resetLedClaimForTests();
  controllerOutputAttached('sb2-out', { mapping: DDJ_SB2, send: (m) => sent.push([...m]) });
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

const mount = (onClose = () => undefined, forced: 'sb2' | 'flx4' | null = null) =>
  act(() => root.render(<LearnDecksLesson onClose={onClose} now={now} readLiveState={readLiveState} forced={forced} />));

it('claims the lights, sweeps hello, then waits for PLAY on deck 1', async () => {
  mount();
  expect(ledOwner()).toBe(LED_OWNER);
  expect(text('learn-line')).toMatch(/blinking light/);
  expect(sent.some(([, , v]) => v === 0x7f)).toBe(true);
  await run(5000); // hello passes on its own
  live = { ...EMPTY_LIVE, loaded: { 1: true, 2: true } };
  await run(2000); // load passes
  expect(text('learn-line')).toMatch(/PLAY on Deck 1/);
  expect(text("learn-location")).toMatch(/Decks/);
});

it('a wrong press hints, the right one advances', async () => {
  live = { ...EMPTY_LIVE, loaded: { 1: true, 2: true } };
  mount();
  await run(7000);
  expect(text('learn-line')).toMatch(/PLAY on Deck 1/);
  sent = [];
  await run(600);
  // Blinks deck 1 PLAY (ch0 note 11) on and off.
  expect(sent).toContainEqual([0x90, 11, 0x7f]);
  expect(sent).toContainEqual([0x90, 11, 0]);

  press(0x91, 12); // deck 2 CUE: wrong
  expect(text('learn-hint')).toMatch(/PLAY/);
  expect(text('learn-line')).toMatch(/PLAY on Deck 1/);

  press(0x90, 11); // deck 1 PLAY: right
  expect(text('learn-line')).toMatch(/Music/);
  await run(1200);
  expect(text('learn-line')).toMatch(/Tap CUE/);
  expect(port.transport.togglePlay).toHaveBeenCalledWith('A');
  press(0x90, 12);
  press(0x90, 12, 0);
  await run(1500);
  press(0x90, 12);
  await run(1000);
  press(0x90, 12, 0);
  expect(text('learn-line')).toMatch(/Hold to preview/);
  expect(port.transport.cueUp).toHaveBeenCalledWith('A');
  await run(1200);
  live = { ...live, playing: { 1: true, 2: true }, beat: { 1: 64, 2: 64 } };
  // Allow the success line to finish after each hardware gesture.
  const gesture = async (status: number, note: number, ...values: number[]) => {
    for (const value of values.length ? values : [127]) press(status, note, value);
    await run(3000);
  };
  await gesture(0x90, 11);
  await gesture(0xb0, 19, 0, 127);
  await gesture(0x91, 11);
  await gesture(0x91, 88);
  await gesture(0xb0, 0, 64, 90);
  await gesture(0x91, 84);
  await gesture(0xb6, 31, 0);
  await gesture(0xb1, 19);
  await gesture(0xb6, 31);
  await gesture(0xb0, 34, ...Array(12).fill(66));
  await gesture(0xb0, 33, ...Array(8).fill(63));
  await run(3000); // matching phase
  expect(text('learn-progress')).toBe('Bonus 9');
  await gesture(0xb1, 15, 0);
  await gesture(0xb1, 15);
  await gesture(0xb6, 24, 0, 127, 64);
  await gesture(0x98, 0);
  await gesture(0x98, 0);
  await gesture(0x90, 84);
  await gesture(0x90, 88);
  await run(1500); // live PLAY check
  await gesture(0xb0, 19);
  await gesture(0xb6, 31, 0);
  expect(text('learn-progress')).toBe('Done!');
});

it('ignores other controllers', async () => {
  mount();
  click('learn-skip');
  click('learn-skip');
  act(() => emitRawMidi({ data: [0x90, 11, 0x7f], portNameMatch: 'Inpulse', portName: 'DJControl' }));
  expect(text('learn-line')).toMatch(/PLAY on Deck 1/);
});

it('back, skip and restart', () => {
  mount();
  click('learn-skip');
  click('learn-skip');
  click('learn-skip');
  expect(text('learn-line')).toMatch(/Tap CUE/);
  click('learn-back');
  expect(text('learn-line')).toMatch(/PLAY on Deck 1/);
  click('learn-restart');
  expect(text('learn-line')).toMatch(/blinking light/);
});

it('on exit darkens only the held light, then hands the lights back', () => {
  mount();
  click('learn-skip');
  click('learn-skip');
  sent = [];
  act(() => root.render(<></>));
  expect(ledOwner()).toBeNull();
  expect(sent).toContainEqual([0x90, 11, 0]);
  expect(sent.every(([, , v]) => v === 0)).toBe(true);
});

it('Close and Escape call onClose', () => {
  const onClose = vi.fn();
  mount(onClose);
  click('learn-close');
  act(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })));
  expect(onClose).toHaveBeenCalledTimes(2);
});

it('moves the highlight without taking focus or intercepting deck clicks, and cleans up', async () => {
  const deck = document.createElement('section');
  deck.dataset.learn = 'deck-A';
  deck.innerHTML = '<button data-learn="play">Play</button><button data-learn="cue">Cue</button>';
  document.body.append(deck);
  const [play, cue] = deck.querySelectorAll('button');
  const clicked = vi.fn();
  play.onclick = clicked;
  for (const node of [play, cue]) node.getBoundingClientRect = () => new DOMRect(5, 5, 50, 20);
  play.focus();
  mount();
  expect(host.children).toHaveLength(1);
  expect(host.firstElementChild?.tagName).toBe('ASIDE');
  expect(host.querySelector('[role="dialog"], [data-testid="learn-schematic"]')).toBeNull();
  click('learn-skip');
  click('learn-skip');
  expect(document.activeElement).toBe(play);
  expect(play.hasAttribute('data-coached')).toBe(true);
  play.click();
  expect(clicked).toHaveBeenCalledOnce();
  click('learn-skip');
  expect(play.hasAttribute('data-coached')).toBe(false);
  expect(cue.hasAttribute('data-coached')).toBe(true);
  cue.getBoundingClientRect = () => new DOMRect();
  await run(250);
  expect(cue.hasAttribute('data-coached')).toBe(false);
  expect(text('learn-location')).toContain('Decks');
  click('learn-back');
  act(() => root.render(null));
  expect(deck.querySelector('[data-coached]')).toBeNull();
  deck.remove();
});

it('Escape closes the lesson, but not while typing in a field or when already handled', () => {
  const onClose = vi.fn();
  mount(onClose);
  const input = document.createElement('input');
  document.body.appendChild(input);
  act(() => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
  expect(onClose).not.toHaveBeenCalled();
  input.remove();
  const handled = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
  handled.preventDefault();
  act(() => { window.dispatchEvent(handled); });
  expect(onClose).not.toHaveBeenCalled();
  act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); });
  expect(onClose).toHaveBeenCalledTimes(1);
});
