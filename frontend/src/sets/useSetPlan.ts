/**
 * useSetPlan (sets 03): assemble the pure planner's input from the live
 * stores/queries and return the deterministic playback plan.
 *
 * Inputs: the Set's entries (set store), track facts (the caller's track
 * map plus per-track hot cues fetched here — Hot Cue 1 is the hard-cut
 * entry anchor, sets 19), full Transition payloads (pair store), and —
 * for Take pins — the raw capture slices fetched per uuid (vectorized
 * inside the planner at plan time, per the PRD: idealized, never
 * snapshotted). Returns undefined while anything is still loading; a
 * failed Take fetch degrades that pin to a hard cut (dangling-reference
 * rule).
 *
 * Reactivity: the hot-cue queries share the `['hotcues', id]` cache keys
 * the hot-cue mutations invalidate, so moving a cue recomputes the plan
 * (ladder, durations, warnings) with no reload — the plan is a derived
 * projection, deliberately without a refresh button.
 */
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { useQueries, useQuery } from '@tanstack/react-query';
import { api } from '../api/client';
import type { CaptureEvent } from '../capture/events';
import type { VectorizeInput } from '../capture/vectorize';
import type { Transition } from '../editor/mixModel';
import { cameoSourceFromData, cameoSourceFromTake, type CameoPlanSource } from './cameoPlan';
import {
  initTransitionStore,
  snapshotPairStore,
  subscribePairStore,
} from '../editor/pairStore';
import type { HotCue, Track } from '../types';
import { parseEdits } from '../routines/routineDraft';
import type { SetMixPreview } from './setMixPreview';
import { resolvePlanPins } from './adjacency';
import { getRoutineCast, primeRoutineCasts } from './routineCasts';

/** Hot Cue 1 in track seconds, null when slot 1 is unset — THE home of
 * the cue-slot convention's "slot 1 = first buildup" lookup (the plan's
 * hard-cut entry anchor and the practice affordance both read it). */
export function hotCue1Sec(cues: HotCue[] | undefined): number | null {
  return cues?.find((c) => c.slot_number === 1)?.time_seconds ?? null;
}

const EMPTY_CUE_MAP = new Map<number, HotCue[]>();

/**
 * The whole set's hot cues in ONE request (issue 43): a set open used to
 * fan out N per-track GETs from three mounts (the pane + two useSetPlan
 * instances) — hundreds of staggered resolutions, each a render. One
 * bulk query, shared by key across all three, collapses that to a single
 * resolution. Cue mutations invalidate the `['hotcues']` prefix (see
 * useHotCues), which reaches this key too — moving a cue still recomputes
 * the plan with no reload.
 */
export function useSetHotCues(trackIds: number[]): {
  /** Cues per track — always a Map (empty while loading). */
  byTrack: Map<number, HotCue[]>;
  isLoading: boolean;
} {
  const idsKey = [...new Set(trackIds)].sort((a, b) => a - b).join(',');
  const { data, isLoading } = useQuery({
    queryKey: ['hotcues', 'bulk', idsKey],
    enabled: idsKey.length > 0,
    staleTime: 0,
    queryFn: () => api.hotcues.getBulk(idsKey.split(',').map(Number)),
  });
  const byTrack = useMemo(() => {
    if (!data) return EMPTY_CUE_MAP;
    return new Map<number, HotCue[]>(
      Object.entries(data).map(([id, cues]) => [Number(id), cues])
    );
  }, [data]);
  return { byTrack, isLoading: idsKey.length > 0 && isLoading };
}
import {
  planSet,
  plannerTrackFacts,
  type PlanInput,
  type SetPlan,
  type TempoPolicyInput,
} from './planner';
import { useSetSettings } from './setSettings';
import type { SetEntryLocal } from './setStore';

/**
 * Routine-pin replay resolution (sets #161, the #159↔#160 seam): each
 * entry pinning a Routine (`kind: 'routine'`) fetches the full artifact
 * and feeds the plan's routines channel at its head index — the planner
 * validates the cast against the next-n entries (degrading invalid pins
 * with a `routine-invalid` warning) and builds the slot-remapped,
 * beat-rebased replay; covered adjacencies defer to the span. A failed
 * fetch degrades that pin to a hard cut (dangling-reference rule).
 * Replaced #159's temporary `manadj.devRoutineReplay` localStorage seam.
 */
function useRoutinePinReplay(entries: SetEntryLocal[] | undefined): {
  routines: PlanInput['routines'] | undefined;
  isLoading: boolean;
} {
  const pins = useMemo(
    () =>
      (entries ?? []).flatMap((e, i) =>
        e.pin?.kind === 'routine' ? [{ startEntryIndex: i, uuid: e.pin.uuid }] : []
      ),
    [entries]
  );
  const { details, isLoading } = useQueries({
    queries: pins.map((p) => ({
      queryKey: ['routine', p.uuid],
      queryFn: () => api.routines.get(p.uuid),
      staleTime: Infinity,
      retry: false,
    })),
    combine: (results) => ({
      details: results.map((q) => q.data),
      isLoading: results.some((q) => q.isLoading),
    }),
  });
  // Stable identity: recompute only when a pin moves or a fetch lands
  // (plan identity feeds useMemo chains downstream).
  const routines = useMemo(() => {
    if (pins.length === 0) return undefined;
    const out: NonNullable<PlanInput['routines']> = [];
    pins.forEach((p, i) => {
      const d = details[i];
      if (!d) return; // failed → dangling → the head plans as a hard cut
      out.push({
        startEntryIndex: p.startEntryIndex,
        routine: {
          cast: d.cast,
          slotIds: d.slot_ids ?? undefined,
          authored: d.authored ?? false,
          entryOffsetsBeats: d.entry_offsets_beats,
          entryPositions: d.entry_positions,
          durationBeats: d.duration_beats,
          events: d.events,
          // The Routine editor's authored edits (gh#170 pass 2) ride
          // into set replay too — one build, every consumer.
          edits: d.edits ? parseEdits(d.edits) : null,
        },
      });
    });
    return out.length > 0 ? out : undefined;
  }, [pins, details]);
  return { routines, isLoading };
}

export function useSetPlan(
  entries: SetEntryLocal[] | undefined,
  trackMap: Map<number, Track> | undefined,
  /** The Set's Tempo policy (sets 06); absent while the row loads —
   * planned as Riding at the tuned return speed. */
  tempo?: { policy: 'riding' | 'fixed'; setTempoBpm: number | null },
  preview?: SetMixPreview
): SetPlan | undefined {
  const { input, plan } = useSetPlanParts(entries, trackMap, tempo);
  return useMemo(() => {
    if (!input || !preview?.data || !preview.uuid) return plan;
    const pin = input.entries.find(e => e.trackId === preview.headTrackId)?.pin;
    if (pin?.kind !== 'transition' || pin.uuid !== preview.uuid) return plan;
    return planSet({ ...input, transitionsByUuid: { ...input.transitionsByUuid, [preview.uuid]: preview.data } });
  }, [input, plan, preview]);
}

/**
 * The plan AND the input it was planned from (sets 24): live re-plan
 * feeds the raw PlanInput to the Conductor store, which re-plans it
 * with the sounding window's geometry grafted. THE plan-input
 * subscription seam — every plan input plugs in here and reaches both
 * the view and the live run; sets 26's plan-time resolution runs here
 * too, so saving/favoriting a Transition upgrades unresolved
 * adjacencies live (the pair store subscription recomputes the input,
 * and ConductorPlanFeed pushes it into an ongoing run).
 */
export function useSetPlanParts(
  entries: SetEntryLocal[] | undefined,
  trackMap: Map<number, Track> | undefined,
  tempo?: { policy: 'riding' | 'fixed'; setTempoBpm: number | null }
): { input: PlanInput | undefined; plan: SetPlan | undefined } {
  const { tempoReturnSecPerPercent, graceHeadroomSec, graceFadeSec } = useSetSettings();
  const pairStore = useSyncExternalStore(subscribePairStore, snapshotPairStore);
  const { routines: pinnedRoutines, isLoading: routineDetailsLoading } =
    useRoutinePinReplay(entries);

  // Never plan against an unloaded pair store: pinned Transitions would
  // transiently degrade to hard cuts — and a "Play set" pressed in that
  // window would snapshot the wrong plan into the Conductor.
  const [transitionsReady, setTransitionsReady] = useState(false);
  useEffect(() => {
    let alive = true;
    void initTransitionStore().then(() => {
      if (alive) setTransitionsReady(true);
    });
    return () => {
      alive = false;
    };
  }, []);

  const takeUuids = (entries ?? []).flatMap((e) =>
    e.pin?.kind === 'take' ? [e.pin.uuid] : []
  );
  const takeUuidsKey = takeUuids.join(',');

  // Routine pins (sets 160): coverage needs the casts — fetch the
  // Routine list (metadata only) exactly when a routine pin is in play,
  // and prime the module cache dormancy reconciliation reads.
  const routineUuidsKey = (entries ?? [])
    .flatMap((e) => (e.pin?.kind === 'routine' ? [e.pin.uuid] : []))
    .join(',');
  const routinesNeeded = routineUuidsKey.length > 0;
  const { data: routineRows, isLoading: routinesQueryLoading } = useQuery({
    queryKey: ['routines'],
    queryFn: api.routines.list,
    enabled: routinesNeeded,
  });
  const routinesLoading = (routinesNeeded && routinesQueryLoading) || routineDetailsLoading;
  useEffect(() => {
    if (routineRows) primeRoutineCasts(routineRows);
  }, [routineRows]);
  const takeQueries = useQueries({
    queries: takeUuids.map((uuid) => ({
      queryKey: ['take', uuid],
      queryFn: () => api.takes.get(uuid),
      staleTime: Infinity,
      retry: false,
    })),
  });
  const takesLoading = takeQueries.some((q) => q.isLoading);

  // Cameo pins (#140): saved Cameos resolve from the cameos list (their
  // authored payload), Cameo Takes from their raw slices — both reduced
  // to CameoPlanSource here; a failed fetch dangles (plays nothing).
  const cameoUuidsKey = (entries ?? [])
    .flatMap((e) => (e.cameoPins ?? []).filter((p) => p.kind === 'cameo').map((p) => p.uuid))
    .join(',');
  const cameoTakeUuids = (entries ?? []).flatMap((e) =>
    (e.cameoPins ?? []).filter((p) => p.kind === 'cameo-take').map((p) => p.uuid)
  );
  const cameosNeeded = cameoUuidsKey.length > 0;
  const { data: cameoRows, isLoading: cameosQueryLoading } = useQuery({
    queryKey: ['cameos'],
    queryFn: api.cameos.list,
    enabled: cameosNeeded,
  });
  const cameoTakeQueries = useQueries({
    queries: cameoTakeUuids.map((uuid) => ({
      queryKey: ['take', uuid],
      queryFn: () => api.takes.get(uuid),
      staleTime: Infinity,
      retry: false,
    })),
  });
  const cameosLoading =
    (cameosNeeded && cameosQueryLoading) || cameoTakeQueries.some((q) => q.isLoading);
  const cameoTakeUuidsKey = cameoTakeUuids.join(',');

  // Hot Cue 1 per track — the hard-cut entry anchor (sets 19). One bulk
  // query for the whole set (issue 43); cue mutations invalidate the
  // ['hotcues'] prefix, so cue edits still invalidate the plan.
  const planTrackIds = [...new Set((entries ?? []).map((e) => e.trackId))];
  const { byTrack: cuesByTrack, isLoading: hotCuesLoading } = useSetHotCues(planTrackIds);
  const hotCue1ByTrack = new Map<number, number>();
  planTrackIds.forEach((id) => {
    const sec = hotCue1Sec(cuesByTrack.get(id));
    if (sec !== null) hotCue1ByTrack.set(id, sec);
  });
  const hotCue1Signature = planTrackIds
    .map((id) => `${id}:${hotCue1ByTrack.get(id) ?? ''}`)
    .join(',');

  const input = useMemo<PlanInput | undefined>(() => {
    if (!entries || entries.length === 0) return undefined;
    if (!transitionsReady || takesLoading || hotCuesLoading || routinesLoading || cameosLoading) {
      return undefined;
    }
    if (!trackMap || entries.some((e) => !trackMap.has(e.trackId))) return undefined;

    const tracks: PlanInput['tracks'] = {};
    for (const e of entries) {
      const t = trackMap.get(e.trackId)!;
      // plannerTrackFacts reads the grid-first effective BPM (ADR 0016) —
      // never t.bpm, which can be a stale projection of the grid.
      tracks[e.trackId] = plannerTrackFacts(t, hotCue1ByTrack.get(e.trackId) ?? null);
    }

    // Plan-time resolution (sets 26): unresolved adjacencies take the
    // pair's best Transition — favorite first, else most recently edited
    // — before the entries reach the planner, so the ladder, Conductor
    // (via ConductorPlanFeed), and practice all play the same choice the
    // badges show. Pins pass through untouched; PlanInput's shape is
    // unchanged (replan grafting keeps matching pins by uuid).
    const resolved = resolvePlanPins(
      entries,
      (a, b) =>
        (pairStore[`${a}:${b}`]?.items ?? []).map((it) => ({
          uuid: it.uuid,
          name: it.name,
          favorite: it.favorite,
          updatedAtMs: it.updatedAtMs,
        })),
      // Routine coverage (sets 160): fresh rows first, cache fallback —
      // covered interior adjacencies defer to the Routine span (sets
      // #159's replay, fed via the routines channel below).
      (uuid) => routineRows?.find((r) => r.uuid === uuid)?.cast ?? getRoutineCast(uuid)
    );

    // Full Transition payloads for each adjacency's ordered pair, keyed by
    // uuid (dangling pin uuids simply stay absent → hard cut).
    const transitionsByUuid: Record<string, Transition> = {};
    for (let i = 0; i < entries.length - 1; i++) {
      const pair = pairStore[`${entries[i].trackId}:${entries[i + 1].trackId}`];
      for (const item of pair?.items ?? []) {
        transitionsByUuid[item.uuid] = item.transition;
      }
    }

    const takesByUuid: Record<string, VectorizeInput> = {};
    takeUuids.forEach((uuid, i) => {
      const detail = takeQueries[i]?.data;
      if (!detail) return; // fetch failed → dangling → hard cut
      takesByUuid[uuid] = {
        events: detail.events,
        windowStartS: detail.window_start_s,
        windowEndS: detail.window_end_s,
      };
    });

    // Cameo geometry per pin uuid (#140): unreadable payloads/slices
    // dangle (a Cameo pin plays nothing rather than guessing).
    const cameoSourcesByUuid: Record<string, CameoPlanSource> = {};
    for (const row of cameoRows ?? []) {
      const source = cameoSourceFromData(row.guest_track_id, row.data);
      if (source) cameoSourcesByUuid[row.uuid] = source;
    }
    cameoTakeUuids.forEach((uuid, i) => {
      const detail = cameoTakeQueries[i]?.data;
      if (!detail || detail.kind !== 'guest') return;
      const source = cameoSourceFromTake({
        guestTrackId: detail.b_track_id,
        windowStartS: detail.window_start_s,
        windowEndS: detail.window_end_s,
        events: detail.events as unknown as CaptureEvent[],
      });
      if (source) cameoSourcesByUuid[uuid] = source;
    });

    const tempoInput: TempoPolicyInput =
      tempo?.policy === 'fixed'
        ? { policy: 'fixed', setTempoBpm: tempo.setTempoBpm }
        : { policy: 'riding', returnSecPerPercent: tempoReturnSecPerPercent };

    return {
      entries: resolved,
      tracks,
      transitionsByUuid,
      takesByUuid,
      cameoSourcesByUuid,
      tempo: tempoInput,
      grace: { headroomSec: graceHeadroomSec, fadeSec: graceFadeSec },
      routines: pinnedRoutines,
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    entries,
    trackMap,
    pairStore,
    transitionsReady,
    takesLoading,
    hotCuesLoading,
    routinesLoading,
    cameosLoading,
    routineRows,
    cameoRows,
    hotCue1Signature,
    takeUuidsKey,
    routineUuidsKey,
    cameoUuidsKey,
    cameoTakeUuidsKey,
    tempo?.policy,
    tempo?.setTempoBpm,
    tempoReturnSecPerPercent,
    graceHeadroomSec,
    graceFadeSec,
    pinnedRoutines,
  ]);
  const plan = useMemo(() => (input ? planSet(input) : undefined), [input]);
  return { input, plan };
}
