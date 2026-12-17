import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '../api/client';
import { isTrackDrag, readTrackDragPayload } from '../selection/trackDrag';
import { isFileDrag } from '../dropImport/fileDrop';
import {
  isPlaylistDrag,
  readPlaylistDragPayload,
  setPlaylistDragPayload,
} from '../selection/playlistDrag';
import { applyReorder, indicatorY, insertionIndexFromPointer, type RowRect } from '../selection/dropIndex';
import ContextMenu, { useContextMenuState, type MenuItem } from './ContextMenu';
import SetsSidebarSection from '../sets/SetsSidebarSection';
import { LibraryCategories, SessionBrowser, TagBrowser, DeviceBrowser,
  type Category, type BrowserSelection } from './LibraryBrowser';
import SidebarSectionHeader from './SidebarSectionHeader';
import {
  isSidebarSectionCollapsed,
  setSidebarSectionCollapsed,
  subscribeSidebarSections,
} from './sidebarSectionsStore';
import './PlaylistSidebar.css';
import { createSetFromPlaylist } from '../sets/playlistFlows';
import type { Playlist } from '../types';

export type ViewType = 'all' | 'unprocessed' | 'needs-attention' | 'archived' | 'playlist' | 'set' | 'session';

/** Palette for "Change color ▸" — bright, fully saturated (repo preference). */
const PLAYLIST_COLORS: Array<{ label: string; value: string }> = [
  { label: 'Red', value: '#ff0000' },
  { label: 'Orange', value: '#ff8000' },
  { label: 'Yellow', value: '#ffee00' },
  { label: 'Green', value: '#00e600' },
  { label: 'Teal', value: '#00e6b8' },
  { label: 'Cyan', value: '#00d0ff' },
  { label: 'Blue', value: '#0055ff' },
  { label: 'Purple', value: '#9500ff' },
  { label: 'Magenta', value: '#ff00ff' },
  { label: 'Pink', value: '#ff0080' },
];

function categoryOf(view: ViewType): Category {
  if (view === 'set') return 'Sets';
  if (view === 'playlist') return 'Playlists';
  if (view === 'session') return 'Sessions';
  return 'Tracks';
}

interface PlaylistSidebarProps {
  browser?: BrowserSelection;
  toggleBrowser?: () => void;
  selectedView: ViewType;
  selectedPlaylistId: number | null;
  onSelectView: (view: ViewType) => void;
  onSelectPlaylist: (playlistId: number) => void;
  /** Tracks dropped onto a playlist row (whole selection, selection order). */
  onTrackDrop: (playlistId: number, trackIds: number[]) => void;
  /** OS files dropped onto a playlist row (drop import #297). */
  onFileDrop?: (playlistId: number, dt: DataTransfer) => void;
  /** Sets section (sets 01): sidebar siblings of Playlists. */
  selectedSetId: number | null;
  onSelectSet: (setId: number) => void;
  /** Area focus + walk cursor (four-deck-performance 24): when the sidebar
   * is the focused browse area it shows a focus outline, and cursorKey
   * highlights the row the keyboard/encoder cursor is parked on. */
  focused?: boolean;
  cursorKey?: string | null;
}

export default function PlaylistSidebar({
  browser,
  toggleBrowser,
  selectedView,
  selectedPlaylistId,
  onSelectView,
  onSelectPlaylist,
  onTrackDrop,
  onFileDrop,
  selectedSetId,
  onSelectSet,
  focused = false,
  cursorKey = null,
}: PlaylistSidebarProps) {
  const twoPane = !!browser;
  const [category, choose] = useState<Category>(() => categoryOf(selectedView));
  const sourceKey = selectedView === 'set' ? 'set:' + selectedSetId
    : selectedView === 'playlist' ? 'playlist:' + selectedPlaylistId : 'view:' + selectedView;
  // Reveal direct navigation and keyboard movement without resetting the
  // category on an unrelated refresh or when the cursor leaves the sidebar.
  const selection = sourceKey + ':' + (browser?.session ?? '');
  const [previous, remember] = useState({ selection, cursorKey, twoPane });
  if (selection !== previous.selection || cursorKey !== previous.cursorKey || twoPane !== previous.twoPane) {
    remember({ selection, cursorKey, twoPane });
    if (selection !== previous.selection) {
      if (selectedView !== 'all' || category !== 'Tags') choose(categoryOf(selectedView));
    } else if (cursorKey && twoPane) {
      choose(cursorKey.startsWith('set:') ? 'Sets' : cursorKey.startsWith('playlist:') ? 'Playlists'
        : cursorKey === 'view:session' ? 'Sessions' : 'Tracks');
    }
  }
  const visible = (name: Category) => !browser || category === name;
  const [isCreating, setIsCreating] = useState(false);
  const [newPlaylistName, setNewPlaylistName] = useState('');
  // Unified create (gh#174): one "+ New…" button opens a kind picker; the
  // chosen kind starts that section's existing inline-create flow. Sets'
  // creating flag lives here because the popup is sidebar-level.
  const [createMenu, setCreateMenu] = useState<{ x: number; y: number } | null>(null);
  const [isCreatingSet, setIsCreatingSet] = useState(false);
  // Inline rename (playlist-editing 07): which row is being renamed + draft.
  const [renamingId, setRenamingId] = useState<number | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const queryClient = useQueryClient();

  // Collapsible sections (gh#174), persisted in sidebarSectionsStore.
  const tracksCollapsed = useSyncExternalStore(subscribeSidebarSections, () =>
    isSidebarSectionCollapsed('tracks')
  );
  const playlistsCollapsed = useSyncExternalStore(subscribeSidebarSections, () =>
    isSidebarSectionCollapsed('playlists')
  );

  const { data: playlists = [], isLoading } = useQuery({
    queryKey: ['playlists'],
    queryFn: api.playlists.list,
  });

  // Keep the walk cursor's row visible (the playlist/sets lists scroll).
  useEffect(() => {
    if (!cursorKey) return;
    document
      .querySelector(`[data-entry-key="${CSS.escape(cursorKey)}"]`)
      ?.scrollIntoView({ block: 'nearest' });
  }, [cursorKey, category]);

  const rowClass = (key: string, selected: boolean) =>
    `pl-sidebar-row${selected ? ' selected' : ''}${cursorKey === key ? ' cursor' : ''}`;

  const createMutation = useMutation({
    mutationFn: (name: string) => api.playlists.create({ name }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['playlists'] });
      setIsCreating(false);
      setNewPlaylistName('');
    },
  });

  const updateMutation = useMutation({
    mutationFn: ({ id, data }: { id: number; data: { name?: string; color?: string } }) =>
      api.playlists.update(id, data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['playlists'] });
      queryClient.invalidateQueries({ queryKey: ['playlist'] });
    },
  });

  const deleteMutation = useMutation({
    mutationFn: api.playlists.delete,
    onSuccess: (_data, deletedId) => {
      queryClient.invalidateQueries({ queryKey: ['playlists'] });
      // Only eject to All tracks when the DELETED playlist was being viewed.
      if (selectedView === 'playlist' && selectedPlaylistId === deletedId) {
        onSelectView('all');
      }
    },
  });

  const handleCreateClick = () => {
    if (newPlaylistName.trim()) {
      createMutation.mutate(newPlaylistName.trim());
    }
  };

  // Kind picker (gh#174): future object kinds (routines, …) get an entry
  // here. Picking a kind expands its section and starts the existing
  // inline-create flow there.
  const createKindItems: MenuItem[] = [
    {
      label: 'Set',
      onSelect: () => {
        choose('Sets');
        setSidebarSectionCollapsed('sets', false);
        setIsCreatingSet(true);
      },
    },
    {
      label: 'Playlist',
      onSelect: () => {
        choose('Playlists');
        setSidebarSectionCollapsed('playlists', false);
        setIsCreating(true);
      },
    },
  ];

  const openCreateMenu = (e: React.MouseEvent<HTMLButtonElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    setCreateMenu({ x: rect.left, y: rect.bottom + 2 });
  };

  // ── Playlist row context menu (playlist-editing 07) ────────────────────
  const { menu, openMenu, closeMenu } = useContextMenuState<Playlist>();

  const commitRename = (playlist: Playlist) => {
    const name = renameDraft.trim();
    if (name && name !== playlist.name) {
      updateMutation.mutate({ id: playlist.id, data: { name } });
    }
    setRenamingId(null);
  };

  const menuItems: MenuItem[] = menu
    ? [
        {
          label: 'Rename',
          onSelect: () => {
            setRenameDraft(menu.context.name);
            setRenamingId(menu.context.id);
          },
        },
        {
          label: 'Change color',
          submenu: PLAYLIST_COLORS.map((c) => ({
            label: c.label,
            swatch: c.value,
            onSelect: () => updateMutation.mutate({ id: menu.context.id, data: { color: c.value } }),
          })),
        },
        {
          label: 'Delete',
          danger: true,
          separatorBefore: true,
          onSelect: () => {
            if (confirm(`Delete playlist "${menu.context.name}"?`)) {
              deleteMutation.mutate(menu.context.id);
            }
          },
        },
        // Sets 11: one-time copy of the Play order into a new Set — no
        // live link (later edits on either side never propagate).
        {
          label: 'New set from playlist',
          separatorBefore: true,
          onSelect: () => {
            void createSetFromPlaylist(menu.context.id).then((created) => {
              queryClient.invalidateQueries({ queryKey: ['sets'] });
              onSelectSet(created.id);
            });
          },
        },
      ]
    : [];

  // ── Drag & drop: payload branching (playlist-editing 08) ───────────────
  // Track drags highlight the target row (drop appends); playlist drags
  // show an insertion line between rows (drop reorders the sidebar).
  const listRef = useRef<HTMLDivElement>(null);
  const [dragOverPlaylistId, setDragOverPlaylistId] = useState<number | null>(null);
  const [reorderIndicator, setReorderIndicator] = useState<{ index: number; y: number } | null>(null);

  const reorderMutation = useMutation({
    mutationFn: (order: number[]) =>
      api.playlists.reorder(order.map((id, display_order) => ({ id, display_order }))),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['playlists'] });
    },
  });

  const handleRowDragOver = (e: React.DragEvent, playlistId: number) => {
    if (onFileDrop && isFileDrag(e.dataTransfer)) {
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
      setDragOverPlaylistId(playlistId);
      return;
    }
    if (!isTrackDrag(e.dataTransfer) || isPlaylistDrag(e.dataTransfer)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
    setDragOverPlaylistId(playlistId);
  };

  const handleRowDrop = (e: React.DragEvent, playlistId: number) => {
    if (isPlaylistDrag(e.dataTransfer)) return; // container handles reorders
    e.preventDefault();
    setDragOverPlaylistId(null);
    if (onFileDrop && isFileDrag(e.dataTransfer)) {
      onFileDrop(playlistId, e.dataTransfer);
      return;
    }
    const trackIds = readTrackDragPayload(e.dataTransfer);
    if (trackIds.length > 0) {
      onTrackDrop(playlistId, trackIds);
    }
  };

  /** Playlist-row rectangles in the section's content coordinates. (The
   * section container doesn't scroll itself — the fluid list above it
   * does — so viewport-relative offsets are already content offsets.) */
  const rowRects = (list: HTMLDivElement): RowRect[] => {
    const listRect = list.getBoundingClientRect();
    return Array.from(list.querySelectorAll('[data-playlist-row]')).map((row) => {
      const r = (row as HTMLElement).getBoundingClientRect();
      return { top: r.top - listRect.top, height: r.height };
    });
  };

  const handleListDragOver = (e: React.DragEvent) => {
    if (!isPlaylistDrag(e.dataTransfer)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    const list = listRef.current;
    if (!list) return;
    const rects = rowRects(list);
    const pointerY = e.clientY - list.getBoundingClientRect().top;
    const index = insertionIndexFromPointer(pointerY, rects);
    setReorderIndicator({ index, y: indicatorY(index, rects) });
  };

  const handleListDragLeave = (e: React.DragEvent) => {
    if (!listRef.current?.contains(e.relatedTarget as Node)) {
      setReorderIndicator(null);
    }
  };

  const handleListDrop = (e: React.DragEvent) => {
    if (!isPlaylistDrag(e.dataTransfer)) return;
    e.preventDefault();
    const indicator = reorderIndicator;
    setReorderIndicator(null);
    const draggedId = readPlaylistDragPayload(e.dataTransfer);
    if (draggedId === null || indicator === null) return;
    const currentOrder = playlists.map((p: Playlist) => p.id);
    const newOrder = applyReorder(currentOrder, [draggedId], indicator.index);
    if (newOrder.join(',') !== currentOrder.join(',')) {
      reorderMutation.mutate(newOrder);
    }
  };

  return (
    <>
      <div data-browse-area="sidebar" data-tour="library.sidebar" data-browse-focused={focused} style={{
        width: browser ? 'clamp(300px, 25vw, 400px)' : '200px',
        flexShrink: 0,
        background: 'var(--crust)',
        borderRight: '1px solid var(--surface0)',
        display: 'flex',
        flexDirection: browser ? 'row' : 'column',
        overflow: 'hidden',
        outline: focused ? '1px solid var(--accent)' : '1px solid transparent',
        outlineOffset: '-1px',
        // Pinned, not inherited: the standalone Library inherits the
        // browser's 16px while .perf-root sets 12px — the embedded and
        // standalone sidebars diverged. 13px matches the track table.
        fontSize: '13px',
      }}>
      {browser && <LibraryCategories category={category} choose={choose} />}
      <div className="library-items" aria-label={browser ? category : undefined}>
      {browser && <h4 className="library-pane-title">{category}</h4>}
      {visible('Tracks') && (
      <div
        data-entry-key="view:all"
        onClick={() => onSelectView('all')}
        className={rowClass('view:all', selectedView === 'all')}
        style={{ borderBottom: '1px solid var(--surface0)' }}
      >
        All tracks
      </div>)}

      <div key={browser ? category : 'compact'} style={{ flex: 1, overflow: 'auto' }}>
        {browser && category === 'Tags' && <TagBrowser {...browser} />}
        {browser && category === 'Devices' && <DeviceBrowser />}
        {!browser && <SidebarSectionHeader id="tracks" label="Tracks" />}
        {visible('Tracks') && (browser || !tracksCollapsed) && (
          <>
            {/* "Unprocessed" special view */}
            <div
              data-entry-key="view:unprocessed"
              onClick={() => onSelectView('unprocessed')}
              className={rowClass('view:unprocessed', selectedView === 'unprocessed')}
            >
              Unprocessed
            </div>

            {/* "Needs attention" worklist (ADR 0024): tracks whose grid
                analysis bailed and that still have no saved grid — resolve
                by manual gridding or External Import */}
            <div
              data-entry-key="view:needs-attention"
              onClick={() => onSelectView('needs-attention')}
              className={rowClass('view:needs-attention', selectedView === 'needs-attention')}
            >
              Needs attention
            </div>

            {/* "Archived" special view (CONTEXT.md: Archived — out of the
                active Library; one click away, never mixed in) */}
            <div
              data-entry-key="view:archived"
              onClick={() => onSelectView('archived')}
              className={rowClass('view:archived', selectedView === 'archived')}
              style={{ color: 'var(--subtext0)' }}
            >
              Archived
            </div>

          </>
        )}
        {((!browser && !tracksCollapsed) || (browser && category === 'Sessions')) && <>
          <div data-entry-key="view:session" data-tour="library.sessions-row"
            onClick={() => onSelectView('session')}
            className={rowClass('view:session', selectedView === 'session' && !browser?.session)}>
            {browser ? 'All sessions' : '▦ Sessions'}
          </div>
          {browser && <SessionBrowser {...browser} />}
        </>}

        {/* Sets: sidebar siblings of Playlists, ordered above them (gh#189) */}
        {visible('Sets') && <SetsSidebarSection
          standalone={!!browser}
          selectedSetId={selectedView === 'set' ? selectedSetId : null}
          onSelectSet={onSelectSet}
          onSelectedSetDeleted={() => onSelectView('all')}
          cursorKey={cursorKey}
          creating={isCreatingSet}
          onStopCreating={() => setIsCreatingSet(false)}
        />}

        {!browser && <SidebarSectionHeader id="playlists" label="Playlists" />}
        {visible('Playlists') && (browser || !playlistsCollapsed) && (
          <div
            ref={listRef}
            onDragOver={handleListDragOver}
            onDragLeave={handleListDragLeave}
            onDrop={handleListDrop}
            style={{ position: 'relative' }}
          >
            {reorderIndicator && (
              <div
                style={{
                  position: 'absolute',
                  left: 0,
                  right: 0,
                  top: Math.max(0, reorderIndicator.y - 1),
                  height: '2px',
                  background: 'var(--accent)',
                  pointerEvents: 'none',
                  zIndex: 10,
                }}
              />
            )}
            {isLoading ? (
              <div style={{ padding: '8px 12px', color: 'var(--subtext1)' }}>Loading...</div>
            ) : playlists.length === 0 && !isCreating ? (
              /* Empty-state guidance (feature-tour #283) */
              <div style={{ padding: '8px 12px', color: 'var(--overlay1)' }}>
                No playlists yet — create one with + New… below, or import from
                rekordbox in SYNC.
              </div>
            ) : (
              playlists.map((playlist: Playlist) => (
                <div
                  key={playlist.id}
                  data-playlist-row
                  data-entry-key={`playlist:${playlist.id}`}
                  draggable={renamingId !== playlist.id}
                  onDragStart={(e) => setPlaylistDragPayload(e.dataTransfer, playlist.id)}
                  onClick={() => onSelectPlaylist(playlist.id)}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    openMenu(e.clientX, e.clientY, playlist);
                  }}
                  onDragOver={(e) => handleRowDragOver(e, playlist.id)}
                  onDragLeave={() =>
                    setDragOverPlaylistId((cur) => (cur === playlist.id ? null : cur))
                  }
                  onDrop={(e) => handleRowDrop(e, playlist.id)}
                  className={rowClass(
                    `playlist:${playlist.id}`,
                    selectedView === 'playlist' && selectedPlaylistId === playlist.id
                  )}
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    borderLeft: playlist.color ? `3px solid ${playlist.color}` : 'none',
                    // Drag-over highlight steps above the hover/selected tint
                    ...(dragOverPlaylistId === playlist.id ? { background: 'var(--surface1)' } : {}),
                  }}
                >
                  {renamingId === playlist.id ? (
                    <input
                      type="text"
                      value={renameDraft}
                      autoFocus
                      onChange={(e) => setRenameDraft(e.target.value)}
                      onClick={(e) => e.stopPropagation()}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') commitRename(playlist);
                        if (e.key === 'Escape') setRenamingId(null);
                      }}
                      onBlur={() => commitRename(playlist)}
                      style={{
                        flex: 1,
                        padding: '2px 6px',
                        background: 'var(--surface0)',
                        border: '1px solid var(--surface1)',
                        color: 'var(--text)',
                        fontSize: 'inherit',
                      }}
                    />
                  ) : (
                    <span>{playlist.name}</span>
                  )}
                </div>
              ))
            )}

            {/* Inline new-playlist form (started from the unified create popup) */}
            {isCreating && (
              <div style={{ padding: '4px 8px 8px', display: 'flex', gap: '4px' }}>
                <input
                  type="text"
                  value={newPlaylistName}
                  onChange={(e) => setNewPlaylistName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') handleCreateClick();
                    if (e.key === 'Escape') {
                      setIsCreating(false);
                      setNewPlaylistName('');
                    }
                  }}
                  placeholder="Playlist name"
                  autoFocus
                  style={{
                    flex: 1,
                    minWidth: 0,
                    padding: '4px 8px',
                    background: 'var(--surface0)',
                    border: '1px solid var(--surface1)',
                    color: 'var(--text)',
                  }}
                />
                <button onClick={handleCreateClick} className="pl-sidebar-ok">
                  ✓
                </button>
                <button
                  onClick={() => {
                    setIsCreating(false);
                    setNewPlaylistName('');
                  }}
                  className="pl-sidebar-cancel"
                >
                  ✗
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Unified create (gh#174): one button, kind picker popup — replaces
          the per-section "+ New Playlist" / "+ New Set" buttons. Pinned to
          the bottom of the sidebar (gh#189). */}
      <div style={{ display: 'flex', gap: 6, padding: '8px', borderTop: '1px solid var(--surface0)' }}>
        {toggleBrowser && (
          <button className="btn btn-mini" onClick={toggleBrowser} aria-pressed={twoPane}
            title={twoPane ? 'Use compact sidebar' : 'Show Library categories'}>{twoPane ? 'Compact' : 'Categories'}</button>
        )}
        <button
          className="pl-sidebar-new"
          aria-haspopup="menu"
          aria-expanded={createMenu !== null}
          onClick={openCreateMenu}
        >
          + New…
        </button>
      </div>

      </div>

      </div>
      {menu && <ContextMenu x={menu.x} y={menu.y} items={menuItems} onClose={closeMenu} />}
      {createMenu && (
        <ContextMenu
          x={createMenu.x}
          y={createMenu.y}
          items={createKindItems}
          onClose={() => setCreateMenu(null)}
        />
      )}
    </>
  );
}
