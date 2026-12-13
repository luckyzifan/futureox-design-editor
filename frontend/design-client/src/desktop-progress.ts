import { desktopBridge } from './desktop'

/** Report bounded native window progress (0..1) on Electron desktop and always
 * reset (-1) in finally — safe no-op on Web or older preloads. */
export function reportDesktopProgress(ratio: number): void {
  const bridge = desktopBridge()
  if (!bridge?.setProgressBar) return
  if (ratio === -1) {
    void bridge.setProgressBar(-1).catch(() => {})
    return
  }
  if (!Number.isFinite(ratio)) return
  const clamped = Math.max(0, Math.min(1, ratio))
  void bridge.setProgressBar(clamped).catch(() => {})
}

export async function withDesktopProgress<T>(
  task: (report: (ratio: number) => void) => Promise<T>,
  initial = 0.05,
): Promise<T> {
  reportDesktopProgress(initial)
  try {
    return await task(reportDesktopProgress)
  } finally {
    reportDesktopProgress(-1)
  }
}
