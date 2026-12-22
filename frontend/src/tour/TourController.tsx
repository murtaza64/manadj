/**
 * TourController (feature-tour #282): mounts once in App, above the view
 * switch, and serves explicit tour requests (Settings → Tour). Tours never
 * start by themselves — not on first entry to a section, not after First
 * run: a guest at someone else's decks should not get a coach-mark popup.
 */

import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { tourSection } from './steps';
import { visibleSteps } from './anchors';
import { TourOverlay } from './TourOverlay';
import { activeTutorial, lessonById, subscribeTutorial, tutorialVersion } from '../tutorials/tutorialState';
import {
  consumeTourRequest,
  markSectionSeen,
  pendingTourRequest,
  skipAllTours,
  subscribeTour,
  tourVersion,
  type TourSectionId,
} from './tourState';

export function TourController() {
  const tutorial = useSyncExternalStore(subscribeTutorial, tutorialVersion);
  const version = useSyncExternalStore(subscribeTour, tourVersion);
  const [active, setActive] = useState<{ section: TourSectionId; auto: boolean } | null>(null);
  // A consumed replay request survives effect re-runs (the navigation it
  // triggers — mode switch, Settings toggle — bumps the store version and
  // would otherwise cancel the polling below mid-flight).
  const replayRef = useRef<TourSectionId | null>(null);
  useEffect(() => {
    const lesson = activeTutorial();
    if (active?.auto && lesson && lessonById(lesson).area === active.section) {
      markSectionSeen(active.section);
      setActive(null);
    }
  }, [active, tutorial]);

  useEffect(() => {
    // Explicit request only (Settings → Tour). Beats a tour already open.
    const incoming = pendingTourRequest();
    if (incoming) {
      consumeTourRequest();
      replayRef.current = incoming;
    }
    const requested = replayRef.current;
    if (requested === null) return;
    const section = tourSection(requested);
    if (!section) {
      replayRef.current = null;
      return;
    }
    // Poll until the view's anchors are rendered (lazy panes, right after
    // the mode switch); give up after a few seconds.
    let tries = 0;
    const timer = setInterval(() => {
      if (++tries > 20) {
        replayRef.current = null;
        clearInterval(timer);
        return;
      }
      if (visibleSteps(section.steps).length === 0) return;
      replayRef.current = null;
      clearInterval(timer);
      setActive({ section: requested, auto: false });
    }, 250);
    return () => clearInterval(timer);
  }, [version, active, tutorial]);

  if (!active) return null;
  const section = tourSection(active.section);
  if (!section) return null;
  return (
    <TourOverlay
      key={active.section}
      section={section}
      auto={active.auto}
      onDone={() => {
        markSectionSeen(active.section);
        setActive(null);
      }}
      onSkipAll={() => {
        skipAllTours();
        setActive(null);
      }}
    />
  );
}
