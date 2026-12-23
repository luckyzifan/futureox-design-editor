import { bytesToBase64 } from '../../shared/encoding'

const SVG_NS = 'http://www.w3.org/2000/svg'
const tags = new Set(['svg', 'g', 'path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon'])
const numeric = new Set(['x', 'y', 'x1', 'y1', 'x2', 'y2', 'cx', 'cy', 'r', 'rx', 'ry', 'stroke-width', 'stroke-miterlimit', 'stroke-dasharray', 'stroke-dashoffset', 'opacity', 'fill-opacity', 'stroke-opacity', 'points'])
const enumValues: Record<string, readonly string[]> = {
  'stroke-linecap': ['butt', 'round', 'square'],
  'stroke-linejoin': ['miter', 'round', 'bevel'],
  'fill-rule': ['nonzero', 'evenodd'],
  'clip-rule': ['nonzero', 'evenodd'],
  'vector-effect': ['none', 'non-scaling-stroke'],
}
const numbers = /[-+]?(?:\d*\.\d+|\d+\.?\d*)(?:[eE][-+]?\d+)?/g
const boundedNumbers = (value: string) => (value.match(numbers) ?? []).every(n => Number.isFinite(Number(n)) && Math.abs(Number(n)) <= 1_000_000)
const color = (value: string) => /^(?:#[0-9a-f]{3,8}|[a-z]+|(?:rgb|rgba|hsl|hsla)\([\d.,%+\-\s]+\))$/i.test(value)

/** Validate static geometry only. Unsupported icons degrade to text, not raw markup. */
export function parameterIconSource(value: unknown): string | undefined {
  if (typeof value !== 'string' || !value || value.length > 4096 || /<!|<\?|[\\]/.test(value) || typeof DOMParser === 'undefined' || typeof XMLSerializer === 'undefined') return
  try {
    const doc = new DOMParser().parseFromString(value, 'image/svg+xml'), root = doc.documentElement
    if (root.namespaceURI !== SVG_NS || root.localName !== 'svg' || doc.doctype) return
    let count = 0
    function visit(element: Element, depth: number): boolean {
      if (++count > 64 || depth > 12 || element.namespaceURI !== SVG_NS || !tags.has(element.localName) || (depth > 0 && element.localName === 'svg')) return false
      for (const attr of Array.from(element.attributes)) {
        const { name, value: v } = attr
        if (name === 'xmlns' && depth === 0 && v === SVG_NS) continue
        if (attr.namespaceURI || !boundedNumbers(v)) return false
        if (name === 'width' || name === 'height' || numeric.has(name) || name === 'viewBox') {
          if (!/^[\d.eE+\-,%\s]+$/.test(v)) return false
        } else if (name === 'd') {
          if (!/^[MmZzLlHhVvCcSsQqTtAa\d.eE+\-,\s]+$/.test(v)) return false
        } else if (name === 'fill' || name === 'stroke') {
          if (!color(v)) return false
        } else if (name === 'transform') {
          if (!/^(?:(?:matrix|translate|scale|rotate|skewX|skewY)\([\d.eE+\-,\s]+\)\s*,?\s*)+$/.test(v)) return false
        } else if (!enumValues[name]?.includes(v)) return false
      }
      for (const child of Array.from(element.childNodes)) {
        if (child.nodeType === 1) { if (!visit(child as Element, depth + 1)) return false }
        else if (child.nodeType !== 3 || child.textContent?.trim()) return false
      }
      return true
    }
    if (!visit(root, 0)) return
    const view = root.getAttribute('viewBox')
    if (view) {
      const coords = view.trim().split(/[\s,]+/).map(Number)
      if (coords.length !== 4 || coords.some(n => !Number.isFinite(n)) || coords[2] < 0.001 || coords[3] < 0.001) return
    } else {
      const w = Number(root.getAttribute('width')), h = Number(root.getAttribute('height'))
      if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0 || w > 4096 || h > 4096) return
      root.setAttribute('viewBox', `0 0 ${w} ${h}`)
    }
    root.setAttribute('width', '24'); root.setAttribute('height', '24')
    const svg = new XMLSerializer().serializeToString(root)
    return 'data:image/svg+xml;base64,' + bytesToBase64(new TextEncoder().encode(svg))
  } catch { return undefined }
}
