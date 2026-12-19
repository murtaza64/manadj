import type { ReactNode } from 'react';
import { SLOT_LANE_LABELS, SLOT_LANE_ORDER, type SlotLaneControl } from './routineEditorModel';
import { STRIP_H, STRIP_H_AUTHORED } from './laneDrawing';

export function LaneToggles({ lanes, colors, toggleLane }: {
  lanes: readonly SlotLaneControl[];
  colors: Record<SlotLaneControl, string>;
  toggleLane: (control: SlotLaneControl) => void;
}) {
  return (
    <div className="rt-lanetoggles">
      {SLOT_LANE_ORDER.map((control) => {
        const on = lanes.includes(control);
        return (
          <button
            key={control}
            className={`rt-lanetoggle${on ? ' on' : ''}`}
            style={{
              borderColor: colors[control],
              color: on ? '#0b0b0b' : colors[control],
              background: on ? colors[control] : 'transparent',
            }}
            title={`${on ? 'Hide' : 'Show'} ${SLOT_LANE_LABELS[control]} lane`}
            aria-pressed={on}
            onClick={(e) => {
              e.stopPropagation();
              toggleLane(control);
            }}
          >
            {SLOT_LANE_LABELS[control][0]}
          </button>
        );
      })}
    </div>
  );
}

export function LaneStrip({ control, color, editable, authored, collapsed, toggleCollapsed, edit, reset, children }: {
  control: SlotLaneControl;
  color: string;
  editable: boolean;
  authored: boolean;
  collapsed: boolean;
  toggleCollapsed: () => void;
  edit: () => void;
  reset: () => void;
  children: ReactNode;
}) {
  const h = authored && !collapsed ? STRIP_H_AUTHORED : STRIP_H;
  return (
    <div className="rt-lanestrip" data-tutorial-control={control} style={{ height: h }}>
      {children}
      <span className="rt-laneedge" style={{ background: color }} />
      <span className="rt-lanelabel" style={{ color: color }}>
        {SLOT_LANE_LABELS[control]}
        {authored ? ' ✎' : ''}
      </span>
      {authored && editable && (
        <button
          className="rt-laneauthor rt-lanecollapse"
          title={
            collapsed
              ? 'Expand — re-open the breakpoint editor for this edited lane'
              : 'Collapse this edited lane to strip height (envelope keeps playing; expand next to the ↺)'
          }
          onClick={(e) => {
            e.stopPropagation();
            toggleCollapsed();
          }}
        >
          {collapsed ? '✎' : '⊟'}
        </button>
      )}
      {/* Restore (↺) hides while EXPANDED (gh#208 review
          feedback) — mid-editing it reads as a footgun next
          to the collapse button; it lives on the collapsed
          strip instead. */}
      {editable && (!authored || collapsed) && (
        <button
          className={`rt-laneauthor${authored ? ' rt-lanereset' : ''}`}
          title={
            authored
              ? 'Discard the edited envelope — the recorded lane plays again'
              : 'Edit this lane: drag nodes; click the line at the preview to add; drag blank space to rectangle-select; double-click a node to delete'
          }
          onClick={(e) => {
            e.stopPropagation();
            if (authored) reset();
            else edit();
          }}
        >
          {authored ? '↺' : '✎'}
        </button>
      )}
    </div>
  );
}
