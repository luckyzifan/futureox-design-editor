/**
 * Sketch 2026.4.1 inline layer reference pills (`[Layer Name](layer:<ID>)`).
 * Pure helpers for parsing, formatting, `@`-mention lookup, and building a
 * strictly bounded local layer context summary for agent turns.
 */
import type { UiMode } from '../interface-preference'
import type { DesignDocument, DesignNode } from '../model'

export const LAYER_REF_PATTERN = /\[((?:\\.|[^\]])*)\]\((layer:[^)\s]+)\)/g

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
  return name.replace(/[\\[\]]/g, '\\$&').replace(/\r?\n/g, ' ').trim()
}

export function unescapeLayerLabel(raw: string): string {
  return raw.replace(/\\(.)/g, '$1')
}

export function formatLayerRef(name: string, id: string): string {
  const safeName = escapeLayerLabel(name) || id
  return `[${safeName}](layer:${id})`
}

export function parseLayerRefs(text: string): LayerReferenceMatch[] {
  if (!text || !text.includes('(layer:')) return []
  const matches: LayerReferenceMatch[] = []
  const re = new RegExp(LAYER_REF_PATTERN.source, 'g')
  let match: RegExpExecArray | null
  while ((match = re.exec(text)) !== null) {
    const schemeId = match[2]
    const id = schemeId.slice('layer:'.length).trim()
    if (!id) continue
    matches.push({
      label: unescapeLayerLabel(match[1]) || id,
      id,
      raw: match[0],
      start: match.index,
      end: match.index + match[0].length,
    })
  }
  return matches
}

export function layerKindBadge(node: DesignNode, uiMode: UiMode): string {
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
): MentionableLayer[] {
  const page = doc.pages.find(p => p.id === pageId)
  if (!page) return []
  const selectedSet = new Set(selection)
  const needle = query.trim().toLocaleLowerCase()
  const out: MentionableLayer[] = []
  const seen = new Set<string>()
  const stack = [...page.children].reverse().map(id => ({ id, depth: 0 }))
  while (stack.length && seen.size < MAX_MENTION_WALK) {
    const item = stack.pop()!
    if (seen.has(item.id)) continue
    seen.add(item.id)
    const node = doc.nodes[item.id]
    if (!node) continue
    const kindLabel = layerKindBadge(node, uiMode)
    const label = node.name || kindLabel
    if (!needle || label.toLocaleLowerCase().includes(needle) || node.id.toLocaleLowerCase().includes(needle) || kindLabel.toLocaleLowerCase().includes(needle)) {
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
  const selectedSet = new Set(selection)
  const orderedIds: string[] = []
  for (const id of [...referencedIds, ...selection]) {
    if (orderedIds.length >= MAX_CONTEXT_LAYERS) break
    if (doc.nodes[id] && !orderedIds.includes(id)) orderedIds.push(id)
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
      const n = doc.nodes[id]
      if (!n) continue
      const kind = layerKindBadge(n, uiMode)
      const safeName = (n.name || kind).replace(/[\r\n]+/g, ' ').slice(0, 80)
      const sel = selectedSet.has(id) ? ' selection=true' : ''
      const dims = `${Math.round(n.width)}x${Math.round(n.height)}`
      lines.push(`- [${safeName}](layer:${id}) kind=${kind} size=${dims}${sel}`)
    }
  }
  return lines.join('\n')
}
