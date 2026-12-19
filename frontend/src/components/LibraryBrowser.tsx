import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '../api/client';
import type { Tag } from '../types';
import { getTagColor } from '../utils/colorUtils';
import { openUsbSync } from '../sync/openUsbSync';

const categories = ['Tracks', 'Sets', 'Playlists', 'Sessions', 'Devices', 'Tags'] as const;
export type Category = (typeof categories)[number];
export type BrowserSelection = {
  session: string | null;
  openSession: (uuid: string) => void;
  tags: number[];
  filterTags: (ids: number[]) => void;
};

export function LibraryCategories({
  category,
  choose,
}: {
  category: Category;
  choose: (next: Category) => void;
}) {
  return (
    <nav className="library-sources" aria-label="Library categories">
      {categories.map((name) => (
        <button
          type="button"
          key={name}
          aria-pressed={name === category}
          onDragEnter={name === 'Sets' || name === 'Playlists' ? () => choose(name) : undefined}
          onClick={() => choose(name)}
        >
          {name}
        </button>
      ))}
    </nav>
  );
}

export function TagBrowser({ tags, filterTags }: BrowserSelection) {
  const { data, isPending, isError } = useQuery<Tag[]>({ queryKey: ['tags'], queryFn: api.tags.listAll });
  const [search, setSearch] = useState('');
  const groups = new Map<string, Tag[]>();
  for (const tag of data ?? []) {
    const group = tag.category?.name || 'Other';
    if (!(group + ' ' + tag.name).toLowerCase().includes(search.toLowerCase().trim())) continue;
    if (!groups.has(group)) groups.set(group, []);
    groups.get(group)!.push(tag);
  }
  return (
    <>
      <div className="library-search">
        <input
          className="input"
          aria-label="Find tags"
          placeholder="Find tags"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <button className="btn btn-mini" disabled={!tags.length} onClick={() => filterTags([])}>
          Clear
        </button>
      </div>
      {!groups.size && (
        <p>
          {isPending
            ? 'Loading tags…'
            : isError
              ? 'Tags unavailable'
              : search
                ? 'No matching tags'
                : 'No tags yet'}
        </p>
      )}
      {[...groups].map(([name, rows]) => (
        <section key={name}>
          <h4>{name}</h4>
          {rows.map((tag) => (
            <button
              key={tag.id}
              className="library-item"
              aria-pressed={tags.includes(tag.id)}
              title="Show tagged tracks · Shift-click to combine tags"
              onClick={(e) =>
                filterTags(
                  e.shiftKey || e.metaKey || e.ctrlKey
                    ? tags.includes(tag.id)
                      ? tags.filter((id) => id !== tag.id)
                      : [...tags, tag.id]
                    : [tag.id],
                )
              }
            >
              <span style={{ color: getTagColor(tag) }}>{tag.name}</span>
              <small>{tag.track_count}</small>
            </button>
          ))}
        </section>
      ))}
    </>
  );
}

export function SessionBrowser({ session, openSession }: BrowserSelection) {
  const { data, isPending, isError } = useQuery({ queryKey: ['sessions'], queryFn: api.sessions.list });
  return (
    <>
      {!data?.length && (
        <p>{isPending ? 'Loading sessions…' : isError ? 'Sessions unavailable' : 'No sessions yet'}</p>
      )}
      {data?.map((s) => {
        const date = new Date(s.started_at);
        return (
          <button
            className="library-item"
            key={s.uuid}
            aria-pressed={session === s.uuid}
            onClick={() => openSession(s.uuid)}
          >
            <span>
              {date.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: '2-digit' })} ·{' '}
              {date.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}
              <small>
                {s.origin ?? 'Desktop'} · {s.ended_at === null ? 'Live' : s.take_count + ' Takes'}
              </small>
            </span>
          </button>
        );
      })}
    </>
  );
}

export function DeviceBrowser() {
  const drives = useQuery({
    queryKey: ['library-drives'],
    queryFn: () => api.externalDrives.list(),
    refetchInterval: 15000,
  });
  const phones = useQuery({ queryKey: ['device-listener', 'devices'], queryFn: api.deviceListener.devices });
  return (
    <>
      <h4>USB drives</h4>
      {!drives.data?.length && (
        <p>
          {drives.isPending
            ? 'Looking for drives…'
            : drives.isError
              ? 'Drives unavailable'
              : 'No DJ drives mounted'}
        </p>
      )}
      {drives.data?.map((d) => (
        <details key={d.root}>
          <summary>
            {d.name} · {d.kind === 'engine' ? 'Engine' : 'Rekordbox'}
          </summary>
          <p>
            {d.root}
            <br />
            {d.track_count ?? 'Unknown'} tracks
          </p>
        </details>
      ))}
      <button className="library-item" onClick={() => openUsbSync()}>
        Browse USB in Sync ↗
      </button>
      <h4>Paired phones</h4>
      {!phones.data?.length && (
        <p>
          {phones.isPending ? 'Loading phones…' : phones.isError ? 'Phones unavailable' : 'No paired phones'}
        </p>
      )}
      {phones.data?.map((d) => (
        <details key={d.device_id}>
          <summary>{d.name}</summary>
          <p>
            Paired {new Date(d.paired_at).toLocaleDateString()}
            <br />
            Last seen {d.last_seen ? new Date(d.last_seen).toLocaleString() : 'never'}
          </p>
        </details>
      ))}
    </>
  );
}
