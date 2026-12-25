import type { SceneEntry } from './geometry'
import type { Editor } from './engine'
import type { DesignNode } from './model'
import { interfacePreference, type UiMode } from './interface-preference'
import { COMPONENT_PURPLE, SELECTION_BLUE, SKETCH_SELECTION } from './selection-blue'
import { hasControlCharacters } from './shared/text'
import { sketchLayerRenameBlocked } from './sketch-variants'
import { isInstanceSublayer, syncVariantPropertiesFromName } from './variant-names'

export const FRAME_TITLE_SIZE = 11
/** Figma desktop component-set chrome. The container stays this purple when selected. */
export const COMPONENT_SET_PURPLE = COMPONENT_PURPLE
/** Figma mask outline. Distinct from selection blue and component purple. */
export const MASK_OUTLINE_GREEN = '#1bc47d'
export const CANVAS_CHROME_FONT = 'Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Noto Sans SC", sans-serif'
let frameTitleMeasure: OffscreenCanvasRenderingContext2D | null | undefined

export function frameTitleShown(entry: SceneEntry, node: DesignNode, selected: ReadonlySet<string>, parent?: DesignNode, uiMode?: UiMode): boolean {
  if (node.kind !== 'frame' && node.kind !== 'section') return false
  if (uiMode === 'figma') {
    if (node.instance || node.instanceOrigin) return entry.depth === 0 && selected.has(entry.id)
    if (entry.depth === 0 || parent?.kind === 'section' || node.component || node.componentSet || selected.has(entry.id)) return true
    return false
  }
  if ((node.instance || node.instanceOrigin) && !selected.has(entry.id)) return false
  if (parent?.kind === 'section') return true
  if (entry.depth === 0 || selected.has(entry.id)) return true
  return !!parent && selected.has(parent.id) && parent.kind === 'frame'
}

/** Skip title shaping only outside both the SVG margin and the presenter's
 * conservative label extent. Keep active owners for retained drag overlays. */
export function visibleTitleEntries(entries: SceneEntry[], nodes: Record<string, DesignNode> | ((id: string) => DesignNode),
  selected: ReadonlySet<string>, hover: string | null | undefined, editing: string | undefined,
  view: { x: number; y: number; zoom: number }, size: { width: number; height: number }, overscan: number) {
  if (entries.length <= 64 || !(size.width > 0 && size.height > 0 && view.zoom > 0)) return entries
  const lookup = typeof nodes === 'function' ? nodes : (id: string) => nodes[id]
  return entries.filter(entry => {
    if (selected.has(entry.id) || hover === entry.id || editing === entry.id ||
        selected.size && entry.ancestors.some(id => selected.has(id))) return true
    const [a,b,c,d,tx,ty] = entry.matrix
    const pad = overscan + (lookup(entry.id).name.length + 2) * FRAME_TITLE_SIZE * Math.max(1, Math.hypot(a,b,c,d)) * 2
    const x = tx * view.zoom + view.x, y = ty * view.zoom + view.y
    if (!(x + pad < 0 || x - pad > size.width || y + pad < 0 || y - pad > size.height)) return true
    const r = entry.bounds, margin = overscan + 256
    return (r.x + r.width) * view.zoom + view.x >= -margin && r.x * view.zoom + view.x <= size.width + margin &&
      (r.y + r.height) * view.zoom + view.y >= -margin && r.y * view.zoom + view.y <= size.height + margin
  })
}

const titleFits = new Map<string, Map<number, string>>()
type TitleMetrics = { full?: number; ellipsis?: number; prefixes: Map<number, number>; characters: string[] }
const titleMetrics = new Map<string, TitleMetrics>()
const clearTitleCaches = () => { titleFits.clear(); titleMetrics.clear() }
if (typeof document !== 'undefined') {
  document.fonts?.addEventListener?.('loadingdone', clearTitleCaches)
  document.fonts?.addEventListener?.('loadingerror', clearTitleCaches)
}
export function fitFrameTitle(text: string, width: number): string {
  if (text.length > 512 || !Number.isFinite(width)) return measureTitle(text, width)
  let widths = titleFits.get(text)
  if (!widths) {
    if (titleFits.size >= 1024) titleFits.delete(titleFits.keys().next().value ?? '')
    titleFits.set(text, widths = new Map())
  }
  const cached = widths.get(width)
  if (cached !== undefined) return cached
  const fitted = measureTitle(text, width)
  if (widths.size >= 4) widths.clear()
  widths.set(width, fitted)
  return fitted
}

function measureTitle(text: string, width: number): string {
  if (frameTitleMeasure === undefined) {
    frameTitleMeasure = typeof OffscreenCanvas === 'undefined' ? null : new OffscreenCanvas(1, 1).getContext('2d')
    if (frameTitleMeasure) frameTitleMeasure.font = `${FRAME_TITLE_SIZE}px ${CANVAS_CHROME_FONT}`
  }
  const measure = (value: string) => {
    if (!frameTitleMeasure) return FRAME_TITLE_SIZE * Array.from(value).length
    const { width, actualBoundingBoxRight } = frameTitleMeasure.measureText(value)
    return Math.max(width, actualBoundingBoxRight)
  }
  if (text.length > 512) {
    if (measure(text) <= width) return text
    if (measure('…') > width) return ''
    const characters = Array.from(text)
    let low = 0, high = characters.length - 1
    while (low < high) {
      const count = Math.ceil((low + high) / 2)
      if (measure(characters.slice(0, count).join('') + '…') <= width) low = count
      else high = count - 1
    }
    return characters.slice(0, low).join('') + '…'
  }
  let metrics = titleMetrics.get(text)
  if (!metrics) {
    if (titleMetrics.size >= 1024) titleMetrics.delete(titleMetrics.keys().next().value ?? '')
    metrics = { prefixes: new Map(), characters: Array.from(text) }
    titleMetrics.set(text, metrics)
  }
  metrics.full ??= measure(text)
  if (metrics.full <= width) return text
  metrics.ellipsis ??= measure('…')
  if (metrics.ellipsis > width) return ''
  const characters = metrics.characters
  let low = 0, high = characters.length - 1
  while (low < high) {
    const count = Math.ceil((low + high) / 2)
    let prefixWidth = metrics.prefixes.get(count)
    if (prefixWidth === undefined) {
      prefixWidth = measure(characters.slice(0, count).join('') + '…')
      metrics.prefixes.set(count, prefixWidth)
    }
    if (prefixWidth <= width) low = count
    else high = count - 1
  }
  return characters.slice(0, low).join('') + '…'
}

export function sectionChipFill(node: DesignNode): string {
  const fill = [...node.fills].reverse().find(item => item.visible && item.kind === 'solid' && item.opacity > 0 && item.color)
  return fill?.color ?? '#e7e8ef'
}

export function sectionLabelColor(fill: string): string {
  const hex = /^#([0-9a-f]{6})$/i.exec(fill.trim())
  if (!hex) return '#1e1e1e'
  const value = Number.parseInt(hex[1], 16)
  const red = (value >> 16) & 255
  const green = (value >> 8) & 255
  const blue = value & 255
  return (0.2126 * red + 0.7152 * green + 0.0722 * blue) / 255 < 0.45 ? '#ffffff' : '#1e1e1e'
}

export function isDarkCanvasBackground(color: string | undefined): boolean {
  if (!color) return false
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(color.trim())
  if (!hex) return false
  const raw = hex[1].length === 3 ? [...hex[1]].map(ch => ch + ch).join('') : hex[1]
  const value = Number.parseInt(raw, 16)
  const red = (value >> 16) & 255, green = (value >> 8) & 255, blue = value & 255
  return (0.2126 * red + 0.7152 * green + 0.0722 * blue) / 255 < 0.45
}

export type FrameChrome = {
  offset: { x: number; y: number }
  color: string
  kind: 'frame-title' | 'section-title'
  chip?: string
  bold?: true
}

export function frameTitleRenameLabel(node: DesignNode | undefined, locale: 'zh-CN' | 'en'): string {
  const kind = node?.kind === 'section' ? 'section' : node?.graphic ? 'graphic' : node?.component || node?.componentSet ? 'component' : 'frame'
  const labels = {
    frame: { 'zh-CN': '重命名画板', en: 'Rename frame' },
    section: { 'zh-CN': '重命名分区', en: 'Rename section' },
    graphic: { 'zh-CN': '重命名图形', en: 'Rename graphic' },
    component: { 'zh-CN': '重命名组件', en: 'Rename component' },
  } as const
  return labels[kind][locale]
}

export function canRenameFrameTitle(editor: Editor, id: string, devInspect: boolean): boolean {
  if (devInspect || editor.readOnly) return false
  const node = editor.state.doc.nodes[id]
  if (!node || node.locked) return false
  const parents = editor.parentMap()
  if (isInstanceSublayer(editor.state.doc, id, parents)) return false
  if (interfacePreference.getSnapshot().uiMode === 'sketch' && sketchLayerRenameBlocked(editor.state.doc, id, parents)) return false
  return true
}

export function commitCanvasFrameTitleRename(editor: Editor, id: string, draft: string, devInspect: boolean): void {
  if (!canRenameFrameTitle(editor, id, devInspect)) return
  const live = editor.state.doc.nodes[id]
  const next = draft.trim()
  if (!live || !next || hasControlCharacters(next) || next === live.name) return
  editor.update([id], (target, doc) => {
    target.name = next
    syncVariantPropertiesFromName(doc, id)
  }, '重命名图层')
}

export function frameChromeLabel(node: DesignNode, selected: boolean, uiMode?: UiMode): FrameChrome {
  if (node.componentSet) {
    return { offset: { x: 0, y: -12 }, color: COMPONENT_SET_PURPLE, kind: 'section-title' }
  }
  if (node.kind === 'section') {
    const chip = sectionChipFill(node)
    return {
      offset: { x: 6, y: -6 },
      color: selected ? (uiMode === 'sketch' ? SKETCH_SELECTION : SELECTION_BLUE) : sectionLabelColor(chip),
      kind: 'section-title', chip, ...(uiMode === 'sketch' ? { bold: true as const } : {}),
    }
  }
  const component = !!(node.component || node.componentSet || node.instance)
  if (uiMode === 'sketch') {
    return {
      offset: { x: 0, y: -12 },
      color: component ? COMPONENT_PURPLE : selected ? SKETCH_SELECTION : '#73778b',
      kind: 'frame-title',
    }
  }
  return {
    offset: { x: 0, y: -12 },
    color: component ? COMPONENT_PURPLE : selected ? SELECTION_BLUE : '#73778b',
    kind: 'frame-title',
  }
}
