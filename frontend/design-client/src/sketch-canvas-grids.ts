import { useSyncExternalStore } from 'react'
import { canvasGridSettings, resetCanvasGridSettings } from './canvas-grid-preference'
import { opaqueHexColor } from './color-field'
import { emptySystem } from './design-system'
import type { Editor } from './engine'
import { createProtectedNodeScope, isProtectedPage, protectedNodeReason } from './protected-node'
import { interactivePath } from './selection-hierarchy'
import type { DesignDocument, DesignNode } from './model'

export type SquareGrid = { blockSize: number; thickEvery: number; light: string; dark: string }
export type SketchLayoutGrid = {
  columnsEnabled: boolean
  totalWidth: number
  offset: number
  columns: number
  outsideGutter: boolean
  gutterWidth: number
  rowsEnabled: boolean
  rowHeight: number
  gutterHeight: number
  horizontalLines: boolean
  style: 'fill' | 'outline'
  light: string
  dark: string
}
export type SketchGridValues = { square: SquareGrid; layout: SketchLayoutGrid }
export type SketchGridKind = keyof SketchGridValues
export type SketchGridMap = Record<string, Partial<SketchGridValues>>
export type SketchGridTarget = { id: string; pageId: string; frame?: DesignNode; frameIds?: readonly string[] }
export type SketchGridDialog = { kind: SketchGridKind; target: SketchGridTarget; opener: HTMLElement | null }

const storageKey = 'futureox-sketch-canvas-grid-defaults'
const metadataKey = 'sketchCanvasGrids'
export const initialSketchGrids: SketchGridValues = {
  square: { blockSize: 10, thickEvery: 8, light: '#5c6685', dark: '#9baacb' },
  layout: { columnsEnabled: true, totalWidth: 960, offset: 0, columns: 12, outsideGutter: true, gutterWidth: 20,
    rowsEnabled: false, rowHeight: 60, gutterHeight: 12, horizontalLines: false, style: 'fill',
    light: '#fd488a', dark: '#ff8cb0' },
}
const color = (value: unknown) => typeof value === 'string' && opaqueHexColor(value) !== null
const between = (value: unknown, min: number, max: number) =>
  typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max
const positiveCount = (value: unknown, max: number) => Number.isInteger(value) && between(value, 1, max)
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value)

export function layoutColumnWidth(layout: SketchLayoutGrid) {
  return (layout.totalWidth - layout.gutterWidth * (layout.columns - Number(!layout.outsideGutter))) / layout.columns
}
export function layoutColumns(layout: SketchLayoutGrid) {
  const width = layoutColumnWidth(layout)
  const first = layout.offset + (layout.outsideGutter ? layout.gutterWidth / 2 : 0)
  return Array.from({ length: layout.columns }, (_, index) => ({ x: first + index * (width + layout.gutterWidth), width }))
}

export function validSquareGrid(value: unknown): value is SquareGrid {
  return record(value) && between(value.blockSize, 1, 1024) && positiveCount(value.thickEvery, 64) &&
    color(value.light) && color(value.dark)
}
export function validSketchLayout(value: unknown): value is SketchLayoutGrid {
  return record(value) && ['columnsEnabled', 'outsideGutter', 'rowsEnabled', 'horizontalLines'].every(key => typeof value[key] === 'boolean') &&
    (value.style === 'fill' || value.style === 'outline') && color(value.light) && color(value.dark) &&
    between(value.totalWidth, 1, 1e6) && between(value.offset, -1e7, 1e7) && positiveCount(value.columns, 64) &&
    between(value.gutterWidth, 0, 1e5) && between(value.rowHeight, 1, 1e5) && between(value.gutterHeight, 0, 1e5) &&
    layoutColumnWidth(value as SketchLayoutGrid) >= 0.01
}

const listeners = new Set<() => void>()
let currentDefaults: SketchGridValues | undefined
export function sketchGridDefaults(): SketchGridValues {
  if (currentDefaults) return currentDefaults
  const square = canvasGridSettings()
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(storageKey) || 'null')
    if (record(stored)) return currentDefaults = {
      square: validSquareGrid(stored.square) ? stored.square : square,
      layout: validSketchLayout(stored.layout) ? stored.layout : initialSketchGrids.layout,
    }
  } catch { /* A profile without persistent storage displays the standard defaults. */ }
  return currentDefaults = { ...initialSketchGrids, square }
}
export function useSketchGridDefaults() {
  return useSyncExternalStore(subscribeDefaults, sketchGridDefaults, () => initialSketchGrids)
}
function subscribeDefaults(listener: () => void) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}
export function setSketchGridDefault<K extends SketchGridKind>(kind: K, value: SketchGridValues[K]) {
  if (!(kind === 'square' ? validSquareGrid(value) : validSketchLayout(value))) throw Error('Invalid Sketch grid parameters')
  const next = { ...sketchGridDefaults(), [kind]: value }
  localStorage.setItem(storageKey, JSON.stringify(next))
  currentDefaults = next
  for (const listener of listeners) listener()
}
export function resetSketchGridDefaults(): boolean {
  const baseSaved = resetCanvasGridSettings()
  currentDefaults = { ...initialSketchGrids, square: canvasGridSettings() }
  let persisted = baseSaved
  try {
    if (typeof localStorage !== 'undefined') localStorage.removeItem(storageKey)
    else persisted = false
  } catch { persisted = false }
  for (const listener of listeners) listener()
  return persisted
}

export function sketchGridMap(doc: DesignDocument): SketchGridMap | undefined {
  const value = doc.designSystem?.sketchContainers?.[metadataKey]
  return record(value) ? value as SketchGridMap : undefined
}
export function sketchGridFor(map: SketchGridMap | undefined, id: string): Partial<SketchGridValues> {
  const value = map && Object.hasOwn(map, id) && map[id]
  if (!record(value)) return {}
  return {
    ...(validSquareGrid(value.square) ? { square: value.square } : {}),
    ...(validSketchLayout(value.layout) ? { layout: value.layout } : {}),
  }
}

function resolveGridTarget(editor: Editor): SketchGridTarget | undefined {
  const { doc, page, selection } = editor.state
  if (!doc.pages.some(item => item.id === page)) return
  if (!selection.length) return { id: page, pageId: page }
  const parents = editor.parentMap(doc)
  const frames: DesignNode[] = []
  let pageLayer = false
  for (const id of selection) {
    const path = interactivePath(doc, page, id, false, parents)
    if (!path.length) return
    const frame = path.map(nodeId => doc.nodes[nodeId]).find(node => node.kind === 'frame') ?? null
    if (!frame) pageLayer = true
    else if (!frames.some(item => item.id === frame.id)) frames.push(frame)
  }
  if (!frames.length) return { id: page, pageId: page }
  if (pageLayer) return
  if (frames.length === 1) return { id: frames[0].id, pageId: page, frame: frames[0] }
  return { id: frames[0].id, pageId: page, frame: frames[0], frameIds: frames.map(frame => frame.id) }
}

/** Resolve the page, one frame, or every selected frame as one editable target.
 * Mixed page layers and frames, locked/hidden/stale selections, read-only documents,
 * protected pages, and external library frames resolve to none. */
export function sketchGridTarget(editor: Editor): SketchGridTarget | undefined {
  const { doc, page } = editor.state
  if (editor.readOnly || isProtectedPage(doc, page)) return
  const target = resolveGridTarget(editor)
  if (!target) return
  const frameIds = target.frameIds ?? (target.frame ? [target.frame.id] : [])
  if (frameIds.length) {
    const protectedScope = createProtectedNodeScope(doc, editor.parentMap(doc))
    if (frameIds.some(id => protectedNodeReason(doc, id, protectedScope) !== null)) return
  }
  return target
}

export function sketchLayoutShown(editor: Editor) {
  const { doc, showAuthoredLayout, page, selection } = editor.state
  if (showAuthoredLayout !== undefined) return showAuthoredLayout
  const target = selection.length ? resolveGridTarget(editor) : undefined
  const ids = target?.frameIds ?? [target?.id ?? page]
  const map = sketchGridMap(doc)
  return ids.some(id => {
    const frame = doc.nodes[id]
    return !!sketchGridFor(map, id).layout || !!frame?.layoutGrid?.visible ||
      !!frame?.layoutGrids?.some(grid => grid.visible)
  })
}

export function writeSketchGrid<K extends SketchGridKind>(doc: DesignDocument, id: string, kind: K, value: SketchGridValues[K]) {
  if (!(kind === 'square' ? validSquareGrid(value) : validSketchLayout(value))) throw Error('Invalid Sketch grid parameters')
  if (!doc.pages.some(page => page.id === id) && doc.nodes[id]?.kind !== 'frame') throw Error('Sketch grid scope changed')
  const system = doc.designSystem ??= emptySystem()
  const containers = system.sketchContainers ??= {}
  const map = sketchGridMap(doc)
  containers[metadataKey] = { ...map, [id]: { ...sketchGridFor(map, id), [kind]: { ...value } } }
  if (doc.schemaVersion < 4) doc.schemaVersion = 4
}

const openers = new WeakMap<Editor, (request: SketchGridDialog) => void>()
export function bindSketchGridDialog(editor: Editor, open: (request: SketchGridDialog) => void) {
  openers.set(editor, open)
  return () => { if (openers.get(editor) === open) openers.delete(editor) }
}
export function requestSketchGridDialog(editor: Editor, kind: SketchGridKind) {
  const open = openers.get(editor)
  if (!open) return false
  const target = sketchGridTarget(editor)
  if (!target) return false
  const active = typeof document === 'undefined' ? null : document.activeElement
  const opener = typeof HTMLElement !== 'undefined' && active instanceof HTMLElement && active !== document.body ? active : null
  open({ kind, target, opener })
  return true
}
