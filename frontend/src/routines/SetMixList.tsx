import { useEffect, useRef, useSyncExternalStore } from 'react';
import { snapshotPairStore, subscribePairStore } from '../editor/pairStore';
import { resolvePlanPins, routineCoverage } from '../sets/adjacency';
import { getRoutineCast } from '../sets/routineCasts';
import { ensureSetEntriesLoaded, useSetEntries } from '../sets/setStore';
import { requestMixEdit } from './openMix';

export function SetMixList({ setId, headTrackId, title, routines, busy, onBrowse }: {
  setId: number;
  headTrackId: number;
  title: (id: number) => string;
  routines: readonly { uuid: string; cast: number[] }[];
  busy: boolean;
  onBrowse: () => void;
}) {
  const entries = useSetEntries(setId);
  const pairs = useSyncExternalStore(subscribePairStore, snapshotPairStore);
  const active = useRef<HTMLButtonElement>(null);
  useEffect(() => { void ensureSetEntriesLoaded(setId); }, [setId]);
  useEffect(() => {
    active.current?.scrollIntoView?.({ block: 'nearest' });
  }, [headTrackId, entries, routines]);
  const cast = (uuid: string) => routines.find(r => r.uuid === uuid)?.cast ?? getRoutineCast(uuid);
  const coverage = routineCoverage(entries ?? [], cast);
  const rows = resolvePlanPins(entries ?? [], (a, b) => pairs[`${a}:${b}`]?.items ?? [], cast);
  return (
    <nav className="mp-panel re-set-list" aria-label="Set transitions" aria-busy={busy}>
      <div className="mp-chips">
        Set transitions
        <button className="btn btn-mini" onClick={onBrowse}>All mixes</button>
      </div>
      <div className="re-set-scroll">
        {rows.slice(0, -1).map(({ trackId, pin }, i) => {
          const span = coverage[i];
          if (span && span.headIndex !== i) return null;
          const end = span?.lastEntryIndex ?? i + 1;
          const next = rows[end].trackId;
          const selected = trackId === headTrackId;
          const from = title(trackId);
          const to = title(next);
          const label = pin?.kind === 'routine' ? '◆ Routine' : pin?.kind === 'take' ? 'Take'
            : pin?.kind === 'transition' ? 'Transition' : pin ? 'Hard cut' : 'Unresolved';
          return (
            <button key={trackId} className="re-set-move" title={from + ' → ' + to}
              ref={selected ? active : null} aria-current={selected ? 'step' : undefined}
              disabled={busy} onClick={() => {
                if (selected) return;
                requestMixEdit({
                  setContext: { setId, headTrackId: trackId },
                  open: pin?.kind === 'routine' ? { kind: 'routine', uuid: pin.uuid } : {
                    kind: 'transition', aTrackId: trackId, bTrackId: next,
                    uuid: pin?.kind === 'transition' ? pin.uuid : null,
                    takeUuid: pin?.kind === 'take' ? pin.uuid : null,
                  },
                });
              }}>
              <small>{i + 1}–{end + 1} · {label}</small>
              <span>{from}</span>
              <span>→ {to}</span>
            </button>
          );
        })}
      </div>
    </nav>
  );
}
