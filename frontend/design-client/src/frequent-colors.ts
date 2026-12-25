import { validColor } from './color'
import type { DesignDocument, DesignNode, Paint } from './model'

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

/** Collect document color usage frequencies across fills, gradient stops,
 * strokes, and shadow effects, ordered by descending frequency with stable
 * document-order tie-breaking (official Sketch "Frequently Used Colors"). */
export function collectFrequentDocumentColors(
  doc: Pick<DesignDocument, 'colorManagement' | 'pages' | 'nodes'>,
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
    const key = isHex ? trimmed.toLowerCase() : trimmed
    const existing = buckets.get(key)
    if (existing) {
      existing.count += 1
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
    for (const fill of node.fills ?? []) collectPaint(fill)
    for (const stroke of node.strokes ?? []) {
      if (stroke.visible === false) continue
      collectPaint(stroke.paint)
    }
    for (const fx of node.effects ?? []) {
      if (fx.visible === false) continue
      if (fx.kind === 'shadow' || fx.kind === 'inner-shadow') record(fx.color)
    }
    for (const childId of node.children ?? []) walk(childId, depth + 1)
  }

  const targetPages = options.pageId
    ? doc.pages.filter(page => page.id === options.pageId)
    : doc.pages
  for (const page of targetPages) {
    for (const childId of page.children ?? []) walk(childId, 0)
  }

  return [...buckets.values()]
    .sort((a, b) => b.count - a.count || a.firstOrder - b.firstOrder)
    .slice(0, limit)
    .map(entry => Object.freeze({ color: entry.display, count: entry.count }))
}
