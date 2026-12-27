import { svgSource } from './export'
import type { DesignDocument, DesignNode, Paint } from './model'

export type SketchTemplatePreview = {
  frameId: string
  url: string
  width: number
  height: number
}

function previewKey(value: string) {
  return value
    .toLocaleLowerCase()
    .replace(/\.(?:png|jpe?g|webp|gif)$/i, '')
    .replace(/%20/gi, '')
    .replace(/[\s_\-/]+/g, '')
}

function pageMap(doc: DesignDocument) {
  const pageByNode = new Map<string, string>()
  const parents = new Map<string, string>()
  for (const page of doc.pages) {
    const stack = [...page.children]
    const seen = new Set<string>()
    while (stack.length) {
      const id = stack.pop()
      if (!id || seen.has(id)) continue
      seen.add(id)
      pageByNode.set(id, page.id)
      const node = doc.nodes[id]
      if (!node) continue
      for (const child of node.children) {
        parents.set(child, id)
        stack.push(child)
      }
    }
  }
  return { pageByNode, parents }
}

function isEffectivelyVisible(doc: DesignDocument, id: string, parents: ReadonlyMap<string, string>): boolean {
  const seen = new Set<string>()
  let current: string | undefined = id
  while (current && !seen.has(current)) {
    seen.add(current)
    const node = doc.nodes[current]
    if (!node || node.visible === false) return false
    current = parents.get(current)
  }
  return true
}

/** Sketch Frame libraries can ship hand-made thumbnails as Frames named
 * `Previews/<Template_Name>` (underscores stand in for spaces). A child frame
 * of a `Previews` container works as well. */
export function findSketchTemplatePreviewFrame(
  doc: DesignDocument,
  template: DesignNode,
  helpers?: ReturnType<typeof pageMap>,
): { node: DesignNode; pageId: string } | undefined {
  const { pageByNode, parents } = helpers ?? pageMap(doc)
  const names = new Set([previewKey(template.name), previewKey(template.name.split('/').at(-1) ?? template.name)])
  const partial: { id: string; key: string }[] = []
  for (const [id, node] of Object.entries(doc.nodes)) {
    if (node.kind !== 'frame' || node.instanceOrigin || !isEffectivelyVisible(doc, id, parents) || id === template.id) continue
    let tail: string | undefined
    const named = /^previews\s*\/\s*(.+)$/i.exec(node.name.trim())
    if (named) tail = named[1]
    else {
      const parent = doc.nodes[parents.get(id) ?? '']
      if (parent && /^previews$/i.test(parent.name.trim())) tail = node.name
    }
    if (!tail) continue
    const key = previewKey(tail)
    if (names.has(key)) {
      const pageId = pageByNode.get(id)
      if (pageId) return { node, pageId }
    }
    partial.push({ id, key })
  }
  const suffixed = partial.find(entry => [...names].some(name => name && entry.key.endsWith(name)))
  if (suffixed) {
    const pageId = pageByNode.get(suffixed.id)
    const node = doc.nodes[suffixed.id]
    if (pageId && node) return { node, pageId }
  }
  return undefined
}

const XML_ESCAPES: Record<string, string> = {
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;',
}
function escapeXml(value: string) {
  return value.replace(/[&<>"']/g, character => XML_ESCAPES[character] ?? character)
}

function paintColor(paint: Paint | undefined): string | undefined {
  if (!paint || paint.visible === false) return undefined
  if (paint.kind === 'solid') return paint.color
  const stop = paint.stops.find(entry => entry.color) ?? paint.stops[0]
  return stop?.color
}

function topVisibleFillColor(fills: readonly Paint[]): string | undefined {
  for (let index = fills.length - 1; index >= 0; index--) {
    const color = paintColor(fills[index])
    if (color) return color
  }
  return undefined
}

function topVisibleStroke(strokes: DesignNode['strokes']): DesignNode['strokes'][number] | undefined {
  for (let index = strokes.length - 1; index >= 0; index--) {
    if (strokes[index].visible !== false && paintColor(strokes[index].paint)) return strokes[index]
  }
  return undefined
}

/** Deterministic fallback preview when full SVG export is unavailable. */
function fallbackPreviewSvg(doc: DesignDocument, frame: DesignNode) {
  const width = Math.max(1, frame.width), height = Math.max(1, frame.height)
  const shapes: string[] = []
  let count = 0
  const visit = (node: DesignNode, ox: number, oy: number, depth: number, root: boolean) => {
    if (count >= 180 || depth > 12 || !node.visible) return
    const x = ox + node.transform[4], y = oy + node.transform[5]
    const w = node.width, h = node.height
    const fill = topVisibleFillColor(node.fills)
    const stroke = topVisibleStroke(node.strokes)
    const strokeColor = paintColor(stroke?.paint)
    if (node.kind === 'text' && node.text.trim() && w > 0 && h > 0) {
      count += 1
      shapes.push(`<text x="${x}" y="${y}" fill="${escapeXml(fill ?? '#334155')}" font-size="${Math.max(4, Math.min(node.fontSize || 14, h))}" font-family="sans-serif" dominant-baseline="hanging">${escapeXml(node.text.trim().split('\n')[0].slice(0, 80))}</text>`)
    } else if (root || ((node.kind === 'rectangle' || node.kind === 'frame' || node.kind === 'ellipse' || node.kind === 'polygon' || node.kind === 'star') && (fill || strokeColor))) {
      if (w > 0 && h > 0) {
        count += 1
        const fillAttr = fill ?? (root ? '#ffffff' : 'none')
        const strokeAttr = strokeColor ? ` stroke="${escapeXml(strokeColor)}" stroke-width="${stroke?.width ?? 1}"` : ''
        if (node.kind === 'ellipse') shapes.push(`<ellipse cx="${x + w / 2}" cy="${y + h / 2}" rx="${w / 2}" ry="${h / 2}" fill="${escapeXml(fillAttr)}"${strokeAttr}/>`)
        else shapes.push(`<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${Math.min(node.radii?.[0] ?? 0, w / 2, h / 2)}" fill="${escapeXml(fillAttr)}"${strokeAttr}/>`)
      }
    }
    for (const childId of node.children) {
      const child = doc.nodes[childId]
      if (child) visit(child, x, y, depth + 1, false)
    }
  }
  const children = frame.children.map(id => doc.nodes[id]).filter((node): node is DesignNode => !!node)
  const rootFill = topVisibleFillColor(frame.fills) ?? '#ffffff'
  shapes.push(`<rect width="${width}" height="${height}" fill="${escapeXml(rootFill)}"/>`)
  for (const child of children) visit(child, 0, 0, 1, false)
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${shapes.join('')}</svg>`
}

export function sketchTemplatePreview(doc: DesignDocument, template: DesignNode): SketchTemplatePreview | undefined {
  const found = findSketchTemplatePreviewFrame(doc, template)
  if (!found) return undefined
  let source: string | undefined
  try {
    // Template browsing remains usable when the full exporter rejects an
    // unsupported custom preview frame; the bounded fallback still renders it.
    source = svgSource(doc, found.pageId, { kind: 'selection', nodeIds: [found.node.id] }, 1).source
  } catch {
    source = undefined
  }
  if (!source) source = fallbackPreviewSvg(doc, found.node)
  return {
    frameId: found.node.id,
    width: found.node.width,
    height: found.node.height,
    url: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(source)}`,
  }
}
