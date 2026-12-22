/** Settings → Tour replay: navigate to the section's surface, then request it. */
import type { AppMode } from '../components/TopBar';
import { OPEN_TOUR_EVENT, requestTour, type TourSectionId } from './tourState';
import { skipTutorial } from '../tutorials/tutorialState';

export const TOUR_TARGET_MODE: Record<TourSectionId, AppMode> = {
  library: 'library',
  performance: 'performance',
  edit: 'routine',
  sync: 'sync',
  sets: 'library',
  sessions: 'library',
  history: 'history',
};

export function replayTour(section: TourSectionId): void {
  skipTutorial();
  window.dispatchEvent(new CustomEvent(OPEN_TOUR_EVENT, { detail: TOUR_TARGET_MODE[section] }));
  requestTour(section);
}
