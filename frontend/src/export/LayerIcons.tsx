import type { CueTransitionKind, ClipLook } from './clipSpec';

const wave = 'M2 12h4l2-4 3 10 3-15 3 17 3-13 3 9 3-6 2 2h6';
const transitions = {
  crossfade: <><path d="M2 4H8L28 20H34" opacity=".45"/><path d="M2 20H8L28 4H34"/></>,
  cut: <path d="M2 20H18V4H34M18 0V24"/>,
  blackout: <><path d="M2 4H6L12 20H24L30 4H34"/><path opacity=".35" strokeDasharray="2 2" d="M12 20V4M24 20V4"/></>,
  solo: <path d={wave}/>,
  blast: <><path d="M2 20H9V4H27V20H34"/><path opacity=".5" d="M13 15L17 9L20 14L23 9"/></>,
  vfx: <>{['#ff5099','currentColor','#4ccfff'].map((c,i) =>
    <path key={c} stroke={c} transform={`translate(${i*4-4} 0)`} d="M8 20L18 4L28 20Z"/>)}</>,
} satisfies Record<CueTransitionKind, React.ReactNode>;

const decks = {
  stack: <path d="M3 3H33V10H3ZM3 14H33V21H3Z"/>,
  side: <path d="M3 3H33V10H3ZM3 14H33V21H3ZM11 3V10M11 14V21"/>,
  grid: <path d="M3 3H16V10H3ZM20 3H33V10H20ZM3 14H16V21H3ZM20 14H33V21H20Z"/>,
  spotlight: <path d="M3 3H33V15H3ZM3 19H16V22H3ZM20 19H33V22H20Z"/>,
  vertical: <path d="M9 2H16V22H9ZM20 2H27V22H20Z"/>,
  mirror: <path d="M2 10H6L9 4L12 10L17 2L21 10L25 6L28 10H34M2 14H6L9 20L12 14L17 22L21 14L25 18L28 14H34"/>,
  wave: <path d={wave}/>,
  bars: <path strokeWidth="3" d="M4 21V14M9 21V8M14 21V12M19 21V3M24 21V7M29 21V15"/>,
  ring: <><circle cx="18" cy="12" r="7"/><circle cx="18" cy="12" r="10" strokeDasharray="2 2"/></>,
  none: <><path d="M4 3H32V21H4Z"/><circle cx="18" cy="12" r="5"/></>,
} satisfies Record<ClipLook['deckLayout'] | ClipLook['deckView'], React.ReactNode>;

export function LayerIcon({ id }: { id: keyof typeof transitions | keyof typeof decks }) {
  return <svg viewBox="0 0 36 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.6">
    {Object.hasOwn(transitions, id) ? transitions[id as keyof typeof transitions] : decks[id as keyof typeof decks]}
  </svg>;
}
