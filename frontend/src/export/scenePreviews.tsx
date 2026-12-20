import { useSyncExternalStore } from 'react';

// Update just the image in a card, never the entire list on each frame.
export class ScenePreview {
  private url?: string;
  private listeners = new Set<() => void>();
  read = () => this.url;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };
  capture(canvas: HTMLCanvasElement) {
    if (this.url) return;
    this.url = canvas.toDataURL('image/jpeg', 0.85);
    this.listeners.forEach(listener => listener());
  }
}

export function Thumbnail({preview, large}: {preview: ScenePreview; large?: boolean}) {
  const url = useSyncExternalStore(preview.subscribe, preview.read);
  return <div className={'ce-thumb' + (large ? ' ce-thumb-lg' : '')}
    style={url ? {backgroundImage: 'url(' + url + ')'} : undefined}
    title={url ? undefined : 'Preview loads on pause or as this scene plays'}>{url ? null : '…'}</div>;
}
