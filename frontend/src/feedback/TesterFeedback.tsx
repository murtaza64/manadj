import { installModalKeyGuard } from '../focus/modalKeys';
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { APP_VERSION } from '../version';
import { compositeScreenshot, type Stroke } from './annotate';
import { withTimeout } from './capture';
import { ScreenshotCanvas } from './FeedbackEntry';
import './feedback.css';

// The Windows tester build shares through the tester's own chat. No report
// queue, diagnostics, network request, or account is involved.
export function TesterFeedback({ setup = false }: { setup?: boolean }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState('');
  const [image, setImage] = useState('');
  const [strokes, setStrokes] = useState<Stroke[]>([]);
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);
  const version = 'manaDJ ' + APP_VERSION + ' · Windows';

  useEffect(() => installModalKeyGuard(() => !!dialog.current?.open, () => setOpen(false)), []);
  useEffect(() => {
    if (!open) return;
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, [open]);

  async function begin() {
    setBusy(true);
    setStatus('');
    setStrokes([]);
    setImage('');
    try {
      if (window.manadjFeedback) setImage(await withTimeout(window.manadjFeedback.captureScreenshot(), 2500));
    } catch { /* A note works even when the renderer cannot capture a frame. */ }
    setBusy(false);
    setOpen(true);
  }

  async function share(action: 'note' | 'image' | 'save') {
    setBusy(true);
    try {
      if (action === 'note') {
        await navigator.clipboard.writeText(note.trim() + '\n' + version);
      } else {
        const png = await compositeScreenshot(image, strokes, null);
        if (action === 'save') {
          const link = document.createElement('a');
          link.download = 'manaDJ-feedback.png';
          link.href = png;
          link.click();
          setStatus('Attach the saved PNG in your chat with DJ REROLL.');
          return;
        }
        const bytes = Uint8Array.from(atob(png.split(',')[1]), c => c.charCodeAt(0));
        await navigator.clipboard.write([new ClipboardItem({ 'image/png': new Blob([bytes], { type: 'image/png' }) })]);
      }
      setStatus((action === 'note' ? 'Note' : 'Screenshot') + ' copied. Paste it into your chat with DJ REROLL now (Ctrl+V).');
    } catch {
      setStatus(action === 'note' ? 'Select your note and press Ctrl+C to copy it.' :
        action === 'image' ? 'Clipboard unavailable. Try Save PNG.' : 'Could not save. Use Win+Shift+S to capture the preview.');
    } finally { setBusy(false); }
  }

  return <>
    <button type="button" className={setup ? 'btn btn-secondary btn-mini' : 'btn btn-toolbar'}
      disabled={busy} onClick={() => void begin()} aria-haspopup="dialog">Tell DJ REROLL</button>
    {open && createPortal(<dialog ref={dialog} className="feedback-dialog tester-feedback" aria-label="Tell DJ REROLL"
      data-focusable data-feedback-private onCancel={() => setOpen(false)}>
      <header className="feedback-header">
        <h2>Tell DJ REROLL</h2>
        <button className="btn btn-secondary btn-mini" onClick={() => setOpen(false)}>Close</button>
      </header>
      <div className="feedback-body">
        <p>Copy a note or screenshot, then paste it in our usual chat. Nothing is sent automatically.</p>
        <label>What happened?
          <textarea autoFocus rows={3} value={note} placeholder="I was trying to…" onChange={e => { setNote(e.target.value); setStatus(''); }} />
        </label>
        <div className="feedback-shot-tools">
          <button className="btn btn-primary" disabled={busy || !note.trim()} onClick={() => void share('note')}>Copy note</button>
          <small>Includes {version}</small>
        </div>
        {image && <>
          <p>Draw on the screenshot to point something out. Check for private details before sharing.</p>
          <ScreenshotCanvas image={image} strokes={strokes} pointer={null} viewport={undefined}
            annotating penColor="#ff304f" onStroke={s => { setStrokes(prev => [...prev, s]); setStatus(''); }} />
          <div className="feedback-shot-tools">
            <button className="btn btn-secondary" disabled={busy} onClick={() => void share('image')}>Copy screenshot</button>
            <button className="btn btn-secondary" disabled={busy} onClick={() => void share('save')}>Save PNG</button>
            <button className="btn btn-secondary" disabled={!strokes.length} onClick={() => setStrokes(strokes.slice(0,-1))}>Undo</button>
          </div>
        </>}
      </div>
      <footer className="feedback-footer" role="status">{status || 'Paste each item before copying the next one.'}</footer>
    </dialog>, document.body)}
  </>;
}
