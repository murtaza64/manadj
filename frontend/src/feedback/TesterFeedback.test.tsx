// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { TesterFeedback } from './TesterFeedback';

it('copies only a note and version with no account or network, even if capture fails', async () => {
  const host = document.createElement('div');
  const mounted = createRoot(host);
  const writeText = vi.fn().mockResolvedValue(undefined);
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  vi.stubGlobal('manadjFeedback', { captureScreenshot: vi.fn().mockRejectedValue(new Error('busy')) });
  vi.stubGlobal('navigator', {clipboard: {writeText}});
  Object.defineProperty(HTMLDialogElement.prototype, 'showModal', {configurable:true, value: function(this: HTMLDialogElement) { this.open = true; }});
  Object.defineProperty(HTMLDialogElement.prototype, 'close', {configurable:true, value: function(this: HTMLDialogElement) { this.open = false; }});
  try {
    await act(async () => mounted.render(<TesterFeedback setup />));
    expect(host.textContent).toBe('Tell DJ REROLL');
    await act(async () => host.querySelector('button')!.click());
    const dialog = document.querySelector('dialog')!;
    expect(dialog.querySelector('h2')?.textContent).toBe('Tell DJ REROLL');
    expect(dialog.textContent).not.toMatch(/GitHub|Queue/);
    const note = dialog.querySelector('textarea')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(note, 'Import stalled');
      note.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => dialog.querySelector<HTMLButtonElement>('.btn-primary')!.click());
    expect(writeText).toHaveBeenCalledWith(expect.stringMatching(/^Import stalled\nmanaDJ .+ · Windows$/));
    expect(dialog.textContent).toContain('Paste it');
    expect(fetch).not.toHaveBeenCalled();
  } finally {
    act(() => mounted.unmount());
    vi.unstubAllGlobals();
  }
});
