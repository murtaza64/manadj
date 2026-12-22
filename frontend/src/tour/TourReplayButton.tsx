/**
 * Tour replays (feature-tour #282, story 3), Settings → Tour only: tours
 * and tutorials never open by themselves and have no top-bar entry.
 * Picking a section first navigates to its surface (mode switch — the
 * sidebar-level Sets and Sessions tours land on the Library), then
 * requests the tour; TourController waits for the anchors to render.
 */

import { TOUR_SECTIONS } from './steps';
import { replayTour } from './replay';
import './tour.css';

export function TourReplayList() {
  return (
    <div className="tour-replay-list" data-testid="tour-replay-list">
      {TOUR_SECTIONS.map((s) => (
        <button key={s.id} type="button" className="btn btn-secondary" onClick={() => replayTour(s.id)}>
          {s.label}
        </button>
      ))}
    </div>
  );
}
