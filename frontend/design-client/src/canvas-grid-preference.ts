import { useSyncExternalStore } from 'react'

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
const DEFAULT_KEY = 'forma-canvas-grid-default-settings-v1'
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
let userDefault = DEFAULT_CANVAS_GRID_SETTINGS
let initialized = false
const listeners = new Set<() => void>()
const notify = () => listeners.forEach(listener => listener())
function storage(): Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | undefined {
  try { return typeof localStorage === 'undefined' ? undefined : localStorage } catch { return undefined }
}
function read() {
  initialized = true
  try {
    const rawDefault = storage()?.getItem(DEFAULT_KEY)
    userDefault = rawDefault ? sanitize(JSON.parse(rawDefault), DEFAULT_CANVAS_GRID_SETTINGS) : DEFAULT_CANVAS_GRID_SETTINGS
  } catch { userDefault = DEFAULT_CANVAS_GRID_SETTINGS }
  try {
    const raw = storage()?.getItem(KEY)
    snapshot = raw ? sanitize(JSON.parse(raw), userDefault) : userDefault
  } catch { snapshot = userDefault }
}
export function canvasGridSettings(): CanvasGridSettings {
  if (!initialized) read()
  return snapshot
}
export function defaultCanvasGridSettings(): CanvasGridSettings {
  if (!initialized) read()
  return userDefault
}
export function saveDefaultCanvasGridSettings(patch: Partial<CanvasGridSettings>): CanvasGridSettings {
  const base = canvasGridSettings()
  const next = sanitize({ ...base, ...patch }, base)
  userDefault = next
  snapshot = next
  try {
    storage()?.setItem(DEFAULT_KEY, JSON.stringify(userDefault))
    storage()?.setItem(KEY, JSON.stringify(snapshot))
  } catch { /* memory-only session */ }
  notify()
  return next
}
export function resetDefaultCanvasGridSettings() {
  userDefault = DEFAULT_CANVAS_GRID_SETTINGS
  snapshot = DEFAULT_CANVAS_GRID_SETTINGS
  try {
    storage()?.removeItem(DEFAULT_KEY)
    storage()?.removeItem(KEY)
  } catch { /* memory-only session */ }
  notify()
}
export function subscribeCanvasGridSettings(listener: () => void) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}
export function updateCanvasGridSettings(patch: Partial<CanvasGridSettings>) {
  const current = canvasGridSettings()
  snapshot = sanitize({ ...current, ...patch }, current)
  try { storage()?.setItem(KEY, JSON.stringify(snapshot)) } catch { /* memory-only session */ }
  notify()
}
export function useCanvasGridSettings() {
  return useSyncExternalStore(subscribeCanvasGridSettings, canvasGridSettings, () => DEFAULT_CANVAS_GRID_SETTINGS)
}
/** The sheet stays renderer-owned so the native menu and the view dropdown
 * share one entry point; the dialog self-closes when the editor unmounts. */
let open = false
const openListeners = new Set<() => void>()
export function canvasGridSheetOpen() {
  return open
}
export function subscribeCanvasGridSheet(listener: () => void) {
  openListeners.add(listener)
  return () => { openListeners.delete(listener) }
}
export function requestCanvasGridSheet() {
  if (open) return
  open = true
  openListeners.forEach(listener => listener())
}
export function closeCanvasGridSheet() {
  if (!open) return
  open = false
  openListeners.forEach(listener => listener())
}
