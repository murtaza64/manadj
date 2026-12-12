import { TellMurt } from './TellMurt';
import { useDecks } from '../hooks/useDeck';
import { useMixer } from '../hooks/useMixer';
import { useFilters } from '../contexts/FilterContext';
import { FeedbackEntry } from './FeedbackEntry';
import { appReaders } from './appReaders';

export function AppFeedbackEntry({ view }: { view: string }) {
  const decks = useDecks();
  const mixer = useMixer();
  const { filters } = useFilters();
  if (import.meta.env.VITE_TELL_MURT === '1') return <TellMurt />;
  return <FeedbackEntry toolbar readers={appReaders(view, decks, mixer, filters)} />;
}
