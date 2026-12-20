// Playback advances at audio speed. Only listeners that display time need
// every tick. The rest of the inspector observes scene boundaries.
export class ClipClock {
  private time = 0;
  private listeners = new Set<() => void>();
  read = () => this.time;
  set = (t: number) => {
    if (this.time === t) return;
    this.time = t;
    this.listeners.forEach((fn) => fn());
  };
  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  };
}
