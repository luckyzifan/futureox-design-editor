/** MSGridSheet-style regular canvas grid settings. These are view chrome only:
 * they never travel into the document, exports or readback. */
export type CanvasGridSettings = Readonly<{
  blockSize: number
  thickEvery: number
  light: string
  dark: string
}>
export const DEFAULT_CANVAS_GRID_SETTINGS: CanvasGridSettings = Object.freeze({
  blockSize: 10, thickEvery: 8, light: '#d9dbe3', dark: '#aeb2bf',
})
const KEY = 'forma-canvas-grid-settings-v1'
const color = /^#[0-9a-f]{6}$/i
function sanitize(input: unknown, fallback = DEFAULT_CANVAS_GRID_SETTINGS): CanvasGridSettings {
  const value = input && typeof input === 'object' ? input as Record<string, unknown> : {}
  const blockSize = typeof value.blockSize === 'number' && Number.isFinite(value.blockSize) && value.blockSize >= 1 && value.blockSize <= 1024
    ? Math.round(value.blockSize * 1e6) / 1e6 : fallback.blockSize
  const thickEvery = typeof value.thickEvery === 'number' && Number.isInteger(value.thickEvery) && value.thickEvery >= 1 && value.thickEvery <= 64
    ? value.thickEvery : fallback.thickEvery
  const pick = (candidate: unknown, previous: string) => typeof candidate === 'string' && color.test(candidate) ? candidate.toLowerCase() : previous
  return Object.freeze({ blockSize, thickEvery, light: pick(value.light, fallback.light), dark: pick(value.dark, fallback.dark) })
}
let snapshot = DEFAULT_CANVAS_GRID_SETTINGS
let initialized = false
const listeners = new Set<() => void>()
const notify = () => listeners.forEach(listener => listener())
function storage(): Pick<Storage, 'getItem' | 'setItem'> | undefined {
  try { return typeof localStorage === 'undefined' ? undefined : localStorage } catch { return undefined }
}
function read() {
  initialized = true
  try {
    const raw = storage()?.getItem(KEY)
    snapshot = raw ? sanitize(JSON.parse(raw)) : DEFAULT_CANVAS_GRID_SETTINGS
  } catch { snapshot = DEFAULT_CANVAS_GRID_SETTINGS }
}
export function canvasGridSettings(): CanvasGridSettings {
  if (!initialized) read()
  return snapshot
}
export function updateCanvasGridSettings(patch: Partial<CanvasGridSettings>) {
  const current = canvasGridSettings()
  snapshot = sanitize({ ...current, ...patch }, current)
  try { storage()?.setItem(KEY, JSON.stringify(snapshot)) } catch { /* memory-only session */ }
  notify()
}
export function resetCanvasGridSettings(): boolean {
  snapshot = DEFAULT_CANVAS_GRID_SETTINGS
  initialized = true
  let persisted = true
  try {
    const target = storage()
    if (target && typeof (target as Storage).removeItem === 'function') (target as Storage).removeItem(KEY)
    else target?.setItem(KEY, JSON.stringify(snapshot))
    persisted = !!target
  } catch { persisted = false }
  notify()
  return persisted
}
