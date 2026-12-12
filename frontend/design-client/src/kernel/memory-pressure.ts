export type DesktopMemoryPressureLevel = 'elevated' | 'over'

type PressureHost = {
  onPressure(callback: (value: { level: DesktopMemoryPressureLevel }) => void): () => void
}

/** Subscribe to the trusted host's aggregate renderer-memory pressure. Only
 * the `over` level acts: drop retained document copies and transient font/WASM
 * caches so the next frame re-derives from the open document instead of the
 * high-water mark. A host without the bridge (web, tests) is a no-op. */
export function subscribeDesktopMemoryPressure(
  host: PressureHost | undefined,
  onOver: () => void,
): () => void {
  if (!host || typeof host.onPressure !== 'function') return () => {}
  return host.onPressure(value => {
    if (value?.level === 'over') onOver()
  })
}
