/**
 * Sketch 2026.4.1 inline layer reference pills (`[Layer Name](layer:<ID>)`).
 * Pure helpers for parsing, formatting, `@`-mention lookup, and building a
 * strictly bounded local layer context summary for agent turns.
 */
import type { InterfaceLocale, UiMode } from '../interface-preference'
import type { DesignDocument, DesignNode } from '../model'
import { createProtectedNodeScope, isProtectedPage, protectedNodeReason } from '../protected-node'

export const LAYER_REF_PATTERN = /\[((?:\\.|[^[\]\\])*)\]\((layer:[^)\s]+)\)/g

export type LayerRefCloser = {
  closeIdx: number
  id: string
  endIdx: number
}

/**
 * Linear-time scan for valid unescaped `](layer:<id>)` closers so layer
 * reference parsing never triggers regex backtracking or quadratic scans.
 */
export function findLayerRefClosers(text: string): LayerRefCloser[] {
  if (!text || !text.includes('](layer:')) return []
  const closers: LayerRefCloser[] = []
  let pos = 0
  while (pos < text.length) {
    const closeIdx = text.indexOf('](layer:', pos)
    if (closeIdx < 0) break
    pos = closeIdx + 8
    let backslashes = 0
    for (let k = closeIdx - 1; k >= 0 && text.charCodeAt(k) === 92; k -= 1) backslashes += 1
    if (backslashes % 2 === 1) continue
    const idStart = closeIdx + 8
    let idEnd = idStart
    while (idEnd < text.length && text.charCodeAt(idEnd) !== 41 && !/\s/.test(text[idEnd])) {
      idEnd += 1
    }
    if (idEnd > idStart && idEnd < text.length && text.charCodeAt(idEnd) === 41) {
      const id = text.slice(idStart, idEnd).trim()
      if (id) closers.push({ closeIdx, id, endIdx: idEnd + 1 })
    }
  }
  return closers
}

/**
 * Validate whether `[` at `openIdx` forms a well-formed layer reference up to
 * `closer.closeIdx`. Returns `-1` when valid, or the blocking index (`]` or
 * line terminator) so callers can skip earlier brackets in O(1).
 */
export function findLayerRefBlockIndex(text: string, openIdx: number, closer: LayerRefCloser): number {
  let j = openIdx + 1
  while (j < closer.closeIdx) {
    const ch = text.charCodeAt(j)
    if (ch === 10 || ch === 13 || ch === 0x2028 || ch === 0x2029) return j
    if (ch === 92) {
      if (j + 1 >= closer.closeIdx) return j
      const nextCh = text.charCodeAt(j + 1)
      if (nextCh === 10 || nextCh === 13 || nextCh === 0x2028 || nextCh === 0x2029) return j + 1
      j += 2
      continue
    }
    if (ch === 91 || ch === 93) return j
    j += 1
  }
  return -1
}

export type LayerReferenceMatch = {
  label: string
  id: string
  raw: string
  start: number
  end: number
}

export type MentionableLayer = {
  id: string
  name: string
  kindLabel: string
  selected: boolean
  depth: number
}

export type AtMentionToken = {
  start: number
  end: number
  query: string
}

export function escapeLayerLabel(name: string): string {
  return name.replace(/[\\[\]]/g, '\\$&').replace(/\r\n|[\r\n\u2028\u2029]/g, ' ').trim()
}

export function unescapeLayerLabel(raw: string): string {
  return raw.replace(/\\(.)/g, '$1')
}

function sanitizeLayerRefId(id: string): string {
  return String(id).replace(/[\s()[\]\u0000-\u001f\u007f\u2028\u2029]+/g, '')
}

export function formatLayerRef(name: string, id: string): string {
  const safeId = sanitizeLayerRefId(id)
  if (!safeId) return ''
  const safeName = escapeLayerLabel(name) || safeId
  return `[${safeName}](layer:${safeId})`
}

export function parseLayerRefs(text: string): LayerReferenceMatch[] {
  const closers = findLayerRefClosers(text)
  if (!closers.length) return []
  const matches: LayerReferenceMatch[] = []
  let closerPtr = 0
  let failedBracketUntil = 0
  let i = 0
  while (i < text.length) {
    if (text.charCodeAt(i) !== 91) {
      i += 1
      continue
    }
    while (closerPtr < closers.length && closers[closerPtr].closeIdx <= i) closerPtr += 1
    if (closerPtr >= closers.length) break
    if (i < failedBracketUntil) {
      i += 1
      continue
    }
    const closer = closers[closerPtr]
    const blockedAt = findLayerRefBlockIndex(text, i, closer)
    if (blockedAt === -1) {
      matches.push({
        label: unescapeLayerLabel(text.slice(i + 1, closer.closeIdx)) || closer.id,
        id: closer.id,
        raw: text.slice(i, closer.endIdx),
        start: i,
        end: closer.endIdx,
      })
      i = closer.endIdx
      continue
    }
    if (text.charCodeAt(blockedAt) === 91) {
      failedBracketUntil = blockedAt
      i = blockedAt
      continue
    }
    failedBracketUntil = blockedAt + 1
    i += 1
  }
  return matches
}

const ZH_KIND_LABELS: Readonly<Record<string, string>> = {
  Variant: '变体',
  Component: '组件',
  Instance: '实例',
  Graphic: '图形',
  Stack: '层叠',
  Frame: '画框',
  Section: '分区',
  Group: '分组',
  Text: '文字',
  Vector: '矢量',
  Rectangle: '矩形',
  Oval: '椭圆',
  Line: '线条',
  Polygon: '多边形',
  Star: '星形',
  Slice: '切片',
  'Component Set': '组件集',
  'Auto Layout': '自动布局',
}

const ZH_RAW_KINDS: Readonly<Record<string, string>> = {
  frame: '画框',
  section: '分区',
  group: '分组',
  text: '文字',
  vector: '矢量',
  rectangle: '矩形',
  ellipse: '椭圆',
  line: '线条',
  polygon: '多边形',
  star: '星形',
  slice: '切片',
  component: '组件',
  instance: '实例',
  layer: '图层',
}

/** Localize a raw model node kind for Chinese chrome (e.g. /page cards). */
export function localizedLayerKind(kind: string, locale: InterfaceLocale = 'en'): string {
  if (locale === 'zh-CN') return Object.hasOwn(ZH_RAW_KINDS, kind) ? ZH_RAW_KINDS[kind] : kind
  return kind
}

function englishLayerKindBadge(node: DesignNode, uiMode: UiMode): string {
  if (uiMode === 'sketch') {
    if (node.componentSet) return 'Variant'
    if (node.component) return 'Component'
    if (node.instance) return 'Instance'
    if (node.graphic) return 'Graphic'
    if (node.kind === 'frame' && node.layout && node.layout.mode !== 'none') return 'Stack'
    if (node.kind === 'frame') return 'Frame'
    if (node.kind === 'section') return 'Section'
    if (node.kind === 'group') return 'Group'
    if (node.kind === 'text') return 'Text'
    if (node.kind === 'vector') return 'Vector'
    if (node.kind === 'rectangle') return 'Rectangle'
    if (node.kind === 'ellipse') return 'Oval'
    if (node.kind === 'line') return 'Line'
    if (node.kind === 'polygon') return 'Polygon'
    if (node.kind === 'star') return 'Star'
    if (node.kind === 'slice') return 'Slice'
    return node.kind
  }
  if (node.componentSet) return 'Component Set'
  if (node.component) return 'Component'
  if (node.instance) return 'Instance'
  if (node.kind === 'frame' && node.layout && node.layout.mode !== 'none') return 'Auto Layout'
  if (node.kind === 'frame') return 'Frame'
  if (node.kind === 'section') return 'Section'
  if (node.kind === 'text') return 'Text'
  return node.kind.charAt(0).toUpperCase() + node.kind.slice(1)
}

export function layerKindBadge(node: DesignNode, uiMode: UiMode, locale: InterfaceLocale = 'en'): string {
  const label = englishLayerKindBadge(node, uiMode)
  if (locale === 'zh-CN') {
    return Object.hasOwn(ZH_KIND_LABELS, label)
      ? ZH_KIND_LABELS[label]
      : localizedLayerKind(label.toLowerCase(), locale)
  }
  return label
}

export function activeAtMention(input: string, cursor = input.length): AtMentionToken | null {
  const pos = Math.max(0, Math.min(cursor, input.length))
  const head = input.slice(0, pos)
  const at = head.lastIndexOf('@')
  if (at < 0) return null
  if (at > 0 && !/\s/.test(head[at - 1])) return null
  const query = head.slice(at + 1)
  if (/[\s\r\n]/.test(query)) return null
  return { start: at, end: pos, query }
}

const MAX_MENTION_WALK = 2000

export function listMentionableLayers(
  doc: DesignDocument,
  pageId: string,
  selection: readonly string[],
  query: string,
  uiMode: UiMode,
  limit = 16,
  locale: InterfaceLocale = 'en',
): MentionableLayer[] {
  const page = doc.pages.find(p => p.id === pageId)
  if (!page || isProtectedPage(doc, pageId)) return []
  const scope = createProtectedNodeScope(doc)
  const selectedSet = new Set(selection)
  const needle = query.trim().toLocaleLowerCase()
  const out: MentionableLayer[] = []
  const seen = new Set<string>()
  const stack = [...page.children].reverse().map(id => ({ id, depth: 0 }))
  while (stack.length && seen.size < MAX_MENTION_WALK) {
    const item = stack.pop()!
    if (seen.has(item.id)) continue
    seen.add(item.id)
    const node = Object.hasOwn(doc.nodes, item.id) ? doc.nodes[item.id] : undefined
    if (!node) continue
    if (protectedNodeReason(doc, item.id, scope) !== null) continue
    const kindLabel = layerKindBadge(node, uiMode, locale)
    const label = node.name || kindLabel
    if (!needle || label.toLocaleLowerCase().includes(needle) || node.id.toLocaleLowerCase().includes(needle) || kindLabel.toLocaleLowerCase().includes(needle) || node.kind.toLocaleLowerCase().includes(needle)) {
      out.push({
        id: node.id,
        name: label,
        kindLabel,
        selected: selectedSet.has(node.id),
        depth: item.depth,
      })
    }
    for (let i = node.children.length - 1; i >= 0; i -= 1) {
      stack.push({ id: node.children[i], depth: item.depth + 1 })
    }
  }
  out.sort((a, b) => Number(b.selected) - Number(a.selected))
  return out.slice(0, Math.max(1, Math.min(limit, 32)))
}

const MAX_CONTEXT_LAYERS = 16

/**
 * Serialize a bounded, read-only layer context header for embedded layer pills
 * and current selection (`selection=true`). Never infers permissions or policy
 * from document content; purely descriptive layer geometry & Sketch 2026 terms.
 */
export function buildLayerContextBlock(
  doc: DesignDocument,
  selection: readonly string[],
  referencedIds: readonly string[],
  uiMode: UiMode,
): string {
  const scope = createProtectedNodeScope(doc)
  const selectedSet = new Set(selection)
  const orderedIds: string[] = []
  for (const id of [...referencedIds, ...selection]) {
    if (orderedIds.length >= MAX_CONTEXT_LAYERS) break
    if (typeof id !== 'string' || !Object.hasOwn(doc.nodes, id)) continue
    if (protectedNodeReason(doc, id, scope) !== null) continue
    if (!orderedIds.includes(id)) orderedIds.push(id)
  }
  const lines: string[] = []
  if (uiMode === 'sketch') {
    lines.push(
      '[Sketch 2026 Context: use Sketch 2026 terminology (Frame, Graphic, Section, Stack, Component, Variant, Color Variable). Refer to specific layers as [Layer Name](layer:<ID>).]',
    )
  }
  if (orderedIds.length > 0) {
    lines.push('[Embedded Layers]')
    for (const id of orderedIds) {
      const n = Object.hasOwn(doc.nodes, id) ? doc.nodes[id] : undefined
      if (!n) continue
      const kind = layerKindBadge(n, uiMode)
      const rawName = (n.name || kind).replace(/[\r\n\u2028\u2029]+/g, ' ').slice(0, 80)
      const ref = formatLayerRef(rawName, id)
      if (!ref) continue
      const sel = selectedSet.has(id) ? ' selection=true' : ''
      const dims = `${Math.round(n.width)}x${Math.round(n.height)}`
      lines.push(`- ${ref} kind=${kind} size=${dims}${sel}`)
    }
  }
  return lines.join('\n')
}
