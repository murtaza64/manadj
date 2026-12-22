import { useLayoutEffect, useState } from 'react';
import type { LedTarget, ScreenControl, Step } from './lesson';

const screens: Record<ScreenControl, string[]> = {
  'browse-load': ['library', 'deck-A', 'deck-B'],
  'channel-fader-1': ['deck-A.fader'],
  'channel-fader-2': ['deck-B.fader'],
  'tempo-1': ['deck-A.tempo', 'deck-A.bpm'],
  crossfader: ['crossfader'],
  'jog-top-1': ['wave-A'],
  'jog-edge-1': ['wave-A'],
  'eq-low-2': ['deck-B.eqLow'],
  'filter-2': ['deck-B.filter'],
};

function lampAnchor(target: LedTarget) {
  const name = target.kind === 'pad' ? `pad-${target.pad}` : target.kind;
  return `deck-${target.deck === 1 ? 'A' : 'B'}.${name}`;
}

export function stepAnchors(step: Step) {
  const anchors = new Set(step.leds?.map(lampAnchor));
  if (step.id === 'hello') anchors.add('deck-A').add('deck-B');
  if (step.screen) for (const anchor of screens[step.screen]) anchors.add(anchor);
  if (step.panel === 'bpm') anchors.add('deck-A.bpm').add('deck-B.bpm');
  if (step.panel === 'phase') anchors.add('wave-B');
  if (step.panel === 'count-1') anchors.add('wave-A');
  if (step.panel === 'count-2' || step.panel === 'phrase') anchors.add('wave-B');
  return [...anchors];
}

function findTarget(anchor: string) {
  const [scope, control] = anchor.split('.');
  const scopes = [scope];
  // When Decks is hidden the waveform's miniature mixer shows these values.
  if (control) scopes.push(scope.replace('deck-', 'wave-'));
  for (const name of scopes) {
    const selector = `[data-learn="${name}"]` + (control ? ` [data-learn="${control}"]` : '');
    for (const node of document.querySelectorAll<HTMLElement>(selector)) {
      const rect = node.getBoundingClientRect();
      if (!rect.width || !rect.height || getComputedStyle(node).visibility !== 'visible') continue;
      const bounds = node.closest('[data-learn="performance"]')?.getBoundingClientRect();
      if (rect.right <= (bounds?.left ?? 0) || rect.bottom <= (bounds?.top ?? 0) ||
          rect.left >= (bounds?.right ?? innerWidth) || rect.top >= (bounds?.bottom ?? innerHeight)) continue;
      return node;
    }
  }
}

function pane(anchor: string) {
  if (anchor === 'library') return 'Library below the decks';
  if (anchor === 'crossfader') return 'Mixer strip';
  return anchor.startsWith('wave') ? 'Waves' : 'Decks';
}

export function useHighlights(step: Step | null) {
  const [location, setLocation] = useState('');
  useLayoutEffect(() => {
    const anchors = step ? stepAnchors(step) : [];
    let marked = new Set<HTMLElement>();
    // Panes can be hidden, replaced or scrolled during a step. Only mutate
    // changed nodes, independently of the beat clock.
    const refresh = () => {
      const next = new Set<HTMLElement>();
      const missing = new Set<string>();
      for (const anchor of anchors) {
        const node = findTarget(anchor);
        if (node) next.add(node);
        else missing.add(pane(anchor));
      }
      for (const node of marked) if (!next.has(node)) node.removeAttribute('data-coached');
      for (const node of next) if (!marked.has(node)) node.setAttribute('data-coached', '');
      marked = next;
      setLocation(missing.size ? `Show ${[...missing].join(' and ')} to see the highlighted controls.` : '');
    };
    refresh();
    const timer = setInterval(refresh, 250);
    return () => {
      clearInterval(timer);
      for (const node of marked) node.removeAttribute('data-coached');
    };
  }, [step]);
  return location;
}
