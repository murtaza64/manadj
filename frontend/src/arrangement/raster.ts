// Keep a clip-local canvas stable across small pans. The parent clips the
// overdraw. Even at maximum zoom we need at most two extra chunks.
export function rasterWindow(offset: number, visiblePx: number, px: number, length: number) {
  const chunk = 512
  const left = Math.max(0, Math.floor((offset * px) / chunk) * chunk)
  const right = Math.min(length * px, Math.ceil((offset * px + visiblePx) / chunk) * chunk)
  return { offset: left / px, width: right - left }
}
