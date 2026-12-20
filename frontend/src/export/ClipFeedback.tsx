import { useState, useEffect, useRef } from 'react';
import { isTypingTarget } from '../components/performance/performanceKeys';
import { writeSetting, removeSetting } from '../settings/persistedSettings';
import { noteTime, readNote, typeFeedback, type ClipNote, type FeedbackPoint } from './feedbackModel';

interface Props {
  prefix: string;
  notes: ClipNote[];
  capture: () => FeedbackPoint;
  refresh: () => void;
  frozenNotes?: ClipNote[];
  onNotes?: (notes: ClipNote[]) => void;
  seek: (t: number) => void;
  start: number;
  end: number;
  active: boolean;
  presetName: (id: string) => string;
}

export function ClipFeedback({
  prefix,
  notes,
  capture,
  refresh,
  onNotes,
  frozenNotes,
  seek,
  start,
  end,
  active,
  presetName,
}: Props) {
  const draftKey = 'draft:' + prefix;
  const [draft, update] = useState(() => readNote(draftKey));
  const [show, toggle] = useState(false);
  const [confirm, ask] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const [warning, warn] = useState('');
  useEffect(() => {
    if (!active) return;
    const shortcut = (e: KeyboardEvent) => {
      if (
        e.key.toLowerCase() !== 'n' ||
        e.repeat ||
        e.defaultPrevented ||
        e.metaKey ||
        e.altKey ||
        e.ctrlKey ||
        isTypingTarget(e)
      )
        return;
      e.preventDefault();
      input.current?.focus();
    };
    document.addEventListener('keydown', shortcut);
    return () => document.removeEventListener('keydown', shortcut);
  }, [active]);
  function change(note: ClipNote | null) {
    update(note);
    try {
      if (note) localStorage.setItem(draftKey, JSON.stringify(note));
      else localStorage.removeItem(draftKey);
      warn('');
    } catch {
      warn('Draft could not be cached');
    }
  }
  function post() {
    if (!draft?.text.trim()) return;
    const key = prefix + draft.id;
    const text = JSON.stringify({ ...draft, text: draft.text.trim() });
    if (onNotes) {
      onNotes([...notes, { ...draft, text: draft.text.trim() }].sort((a,b) => a.start.time-b.start.time));
      change(null);
      input.current?.focus();
      return;
    }
    writeSetting(key, text);
    if (localStorage.getItem(key) !== text) {
      warn('Could not save locally. Keep this note open.');
      return;
    }
    change(null);
    refresh();
    input.current?.focus();
  }
  function section(p: FeedbackPoint) {
    return p.scene ? 'Scene ' + p.scene + ' · ' + presetName(p.preset ?? '') : 'Before first scene';
  }
  return (
    <div className="ce-feedback">
      {show && (
        <div className="ce-notes" aria-label="Timestamped feedback">
          <div className="ce-note-heading">
            Feedback · {notes.length}
            <button className="btn btn-mini" onClick={() => toggle(false)}>
              Close
            </button>
          </div>
          {!notes.length && (
            <p>Press N and type as you listen. Enter saves the note at your first keystroke.</p>
          )}
          {notes.map((n) => {
            const a = n.start,
              b = n.end;
            const outside = a.time < start || a.time > end;
            return (
              <div key={n.id} className="ce-note">
                <button
                  className="ce-note-jump"
                  disabled={outside}
                  title={outside ? 'Outside the current trim' : 'Jump to first keystroke'}
                  onClick={() => {
                    seek(a.time);
                    toggle(false);
                  }}
                >
                  <span>
                    {noteTime(a.time - start)}
                    {Math.abs(b.time - a.time) > 0.05 ? ' → ' + noteTime(b.time - start) : ''}
                  </span>
                  <small>
                    {' '}
                    {section(a)}
                    {a.scene === b.scene ? '' : ' → ' + section(b)} · {a.playing ? 'playing' : 'paused'}
                    {outside ? ' · outside trim' : ''}
                  </small>
                  <div>{n.text}</div>
                  <small>{a.tracks.join(' / ')}</small>
                </button>
                {frozenNotes?.some(note=>note.id===n.id) ? <small>Saved</small> : confirm === n.id ? (
                  <div>
                    <button
                      className="btn btn-mini"
                      onClick={() => {
                        if (onNotes) onNotes(notes.filter(v => v.id !== n.id));
                        else removeSetting(prefix + n.id);
                        ask('');
                        refresh();
                      }}
                    >
                      Delete
                    </button>{' '}
                    <button className="btn btn-mini" onClick={() => ask('')}>
                      Cancel
                    </button>
                  </div>
                ) : (
                  <button className="btn btn-mini" aria-label="Delete note" onClick={() => ask(n.id)}>
                    ×
                  </button>
                )}
              </div>
            );
          })}
        </div>
      )}
      <button
        type="button"
        className={'btn btn-mini' + (show ? ' btn-selected' : '')}
        aria-expanded={show}
        onClick={() => toggle(!show)}
      >
        Notes {notes.length}
      </button>
      {draft && (
        <span className="ce-note-time" title={section(draft.start)}>
          {noteTime(draft.start.time - start)}
        </span>
      )}
      <input
        type="text"
        ref={input}
        maxLength={2000}
        value={draft?.text ?? ''}
        placeholder="N · Add feedback at playhead…"
        aria-label="Storyboard feedback"
        autoComplete="off"
        onChange={(e) => change(typeFeedback(draft, e.currentTarget.value, capture()))}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.nativeEvent.isComposing) return;
          if (e.key === 'Enter') {
            e.preventDefault();
            post();
          }
          if (e.key === 'Escape') {
            toggle(false);
            input.current?.blur();
          }
        }}
        onKeyUp={(e) => e.stopPropagation()}
      />
      <button className="btn btn-mini" disabled={!draft?.text.trim()} onClick={post}>
        Add ↵
      </button>
      {warning && <div role="alert">{warning}</div>}
    </div>
  );
}
