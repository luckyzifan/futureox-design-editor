import { validColor } from './color'
import { internalPageIds } from './fig-document'
import type { DesignDocument, DesignNode, Paint } from './model'
import { canonicalSelectionColor } from './selection-colors'

const HEX_COLOR = /^#([0-9a-f]{6}|[0-9a-f]{8})$/i
const MAX_VISITED_NODES = 20_000
const MAX_DEPTH = 32

export type FrequentColorEntry = Readonly<{
  color: string
  count: number
}>

type ColorBucket = {
  display: string
  count: number
  firstOrder: number
}

function excludedPageIds(
  doc: Pick<DesignDocument, 'pages'> & { designSystem?: DesignDocument['designSystem'] },
): Set<string> {
  const hidden = new Set(internalPageIds(doc as DesignDocument))
  for (const library of Object.values(doc.designSystem?.libraries ?? {})) {
    if (library.pageId) hidden.add(library.pageId)
  }
  const auxiliary = doc.designSystem?.sketchContainers?.sketchAuxiliaryPages
  if (auxiliary && typeof auxiliary === 'object' && !Array.isArray(auxiliary)) {
    for (const id of Object.keys(auxiliary)) hidden.add(id)
  }
  return hidden
}

function textRunsCoverTextColors(node: DesignNode): boolean {
  if (node.kind !== 'text' || node.text.length === 0 || !node.textRuns?.length) return false
  let cursor = 0
  for (const run of [...node.textRuns].sort((a, b) => a.start - b.start)) {
    if (run.end <= cursor) continue
    if (run.start > cursor || !run.color) return false
    cursor = Math.min(node.text.length, run.end)
    if (cursor >= node.text.length) return true
  }
  return cursor >= node.text.length
}

/** Collect document color usage frequencies across visible authored layers
 * (fills, mesh/gradient stops, strokes, effects, and rich-text runs), ordered
 * by descending frequency with stable document-order tie-breaking (official
 * Sketch "Frequently Used Colors"). */
export function collectFrequentDocumentColors(
  doc: Pick<DesignDocument, 'colorManagement' | 'pages' | 'nodes'> & {
    designSystem?: DesignDocument['designSystem']
  },
  options: { pageId?: string; limit?: number } = {},
): readonly FrequentColorEntry[] {
  const limit = Math.max(1, Math.min(32, Math.floor(options.limit ?? 12)))
  const managed = !!doc.colorManagement
  const buckets = new Map<string, ColorBucket>()
  let order = 0

  const record = (raw: string | undefined) => {
    if (!raw || !validColor(raw, managed)) return
    const trimmed = raw.trim()
    const isHex = HEX_COLOR.test(trimmed)
    const key = canonicalSelectionColor(trimmed)
    const existing = buckets.get(key)
    if (existing) {
      existing.count += 1
      if (isHex && !HEX_COLOR.test(existing.display)) {
        existing.display = trimmed.toUpperCase()
      }
      return
    }
    buckets.set(key, {
      display: isHex ? trimmed.toUpperCase() : trimmed,
      count: 1,
      firstOrder: order++,
    })
  }

  const collectPaint = (paint: Partial<Paint> | undefined) => {
    if (!paint || paint.visible === false) return
    if (paint.kind === 'solid') {
      record(paint.color)
    } else if (paint.kind === 'mesh' && paint.mesh?.points) {
      for (const point of paint.mesh.points) record(point?.color)
    } else if (Array.isArray(paint.stops)) {
      for (const stop of paint.stops) record(stop?.color)
    }
  }

  const visited = new Set<string>()
  const walk = (id: string, depth: number) => {
    if (depth > MAX_DEPTH || visited.size >= MAX_VISITED_NODES || visited.has(id)) return
    visited.add(id)
    const node: DesignNode | undefined = doc.nodes[id]
    if (!node || node.visible === false) return
    if (!textRunsCoverTextColors(node)) {
      for (const fill of node.fills ?? []) collectPaint(fill)
    }
    for (const run of node.textRuns ?? []) record(run.color)
    for (const stroke of node.strokes ?? []) {
      if (stroke.visible === false) continue
      collectPaint(stroke.paint)
    }
    for (const fx of node.effects ?? []) {
      if (fx.visible === false) continue
      if (fx.kind === 'shadow' || fx.kind === 'inner-shadow' || (fx.kind === 'noise' && fx.noise?.mode !== 'multitone')) {
        record(fx.color)
      }
      if (fx.kind === 'noise' && fx.noise?.mode === 'duotone' && fx.noise.secondaryColor) {
        record(fx.noise.secondaryColor)
      }
      if (fx.kind === 'glass' && fx.glass?.material !== 'clear' && fx.glass?.tintColor) {
        record(fx.glass.tintColor)
      }
    }
    if (!node.booleanOperation) {
      for (const childId of node.children ?? []) walk(childId, depth + 1)
    }
  }

  const hiddenPages = options.pageId ? undefined : excludedPageIds(doc)
  const targetPages = options.pageId
    ? doc.pages.filter(page => page.id === options.pageId)
    : doc.pages.filter(page => !hiddenPages?.has(page.id))
  for (const page of targetPages) {
    for (const childId of page.children ?? []) walk(childId, 0)
  }

  return [...buckets.values()]
    .sort((a, b) => b.count - a.count || a.firstOrder - b.firstOrder)
    .slice(0, limit)
    .map(entry => Object.freeze({ color: entry.display, count: entry.count }))
}
