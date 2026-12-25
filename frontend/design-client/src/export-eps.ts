import { DOMParser } from '@xmldom/xmldom'
import { SVGPathData } from 'svg-pathdata'
import { kernelTextLayout } from './kernel/picking'
import { defaultTextStyle, node as createDesignNode } from './model'
import { parseSvgPathCommands } from './path-network'

type SvgMatrix = [number, number, number, number, number, number]
type XmlNode = {
  nodeType?: number
  localName?: string | null
  tagName?: string | null
  textContent?: string | null
  childNodes?: ArrayLike<XmlNode>
  getAttribute?: (name: string) => string | null
}
type Rgb = [number, number, number]
type ParsedColor = { rgb: Rgb; alpha: number }
type Paint = { kind: 'none' } | { kind: 'rgb'; rgb: Rgb }
type InheritedStyle = {
  fill: string
  stroke: string
  color: string
  fillRule: string
  fillOpacity: number
  strokeOpacity: number
  strokeWidth: number
  strokeLinecap: string
  strokeLinejoin: string
  strokeMiterlimit: number
  strokeDasharray: string
  strokeDashoffset: number
  opacity: number
  fontSize: number
  textAnchor: string
}

const IDENTITY: SvgMatrix = [1, 0, 0, 1, 0, 0]

function multiply(a: SvgMatrix, b: SvgMatrix): SvgMatrix {
  return [
    a[0] * b[0] + a[2] * b[1],
    a[1] * b[0] + a[3] * b[1],
    a[0] * b[2] + a[2] * b[3],
    a[1] * b[2] + a[3] * b[3],
    a[0] * b[4] + a[2] * b[5] + a[4],
    a[1] * b[4] + a[3] * b[5] + a[5],
  ]
}

function invert(m: SvgMatrix): SvgMatrix | undefined {
  const det = m[0] * m[3] - m[1] * m[2]
  if (!Number.isFinite(det) || Math.abs(det) < 1e-12) return undefined
  return [
    m[3] / det,
    -m[1] / det,
    -m[2] / det,
    m[0] / det,
    (m[2] * m[5] - m[3] * m[4]) / det,
    (m[1] * m[4] - m[0] * m[5]) / det,
  ]
}

function isIdentity(m: SvgMatrix) {
  return m.every((value, index) => Math.abs(value - IDENTITY[index]) < 1e-9)
}

function num(value: number): string {
  if (!Number.isFinite(value)) return '0'
  const fixed = value.toFixed(4).replace(/\.?0+$/, '')
  return fixed === '-0' || fixed === '' ? '0' : fixed
}

function numbers(value: string | null | undefined): number[] {
  if (!value) return []
  return (value.match(/[-+]?(?:\d*\.\d+|\d+\.?)(?:[eE][-+]?\d+)?/g) ?? [])
    .map(Number)
    .filter(Number.isFinite)
}

function parseTransform(value: string | null | undefined): SvgMatrix {
  if (!value) return IDENTITY
  let matrix = IDENTITY
  const pattern = /([a-zA-Z]+)\s*\(([^)]*)\)/g
  let match: RegExpExecArray | null
  while ((match = pattern.exec(value))) {
    const name = match[1].toLowerCase()
    const args = numbers(match[2])
    let next: SvgMatrix = IDENTITY
    if (name === 'matrix' && args.length >= 6) next = args.slice(0, 6) as SvgMatrix
    else if (name === 'translate' && args.length >= 1) next = [1, 0, 0, 1, args[0], args[1] ?? 0]
    else if (name === 'scale' && args.length >= 1) next = [args[0], 0, 0, args[1] ?? args[0], 0, 0]
    else if (name === 'rotate' && args.length >= 1) {
      const angle = (args[0] * Math.PI) / 180
      const rotation: SvgMatrix = [Math.cos(angle), Math.sin(angle), -Math.sin(angle), Math.cos(angle), 0, 0]
      if (args.length >= 3) {
        const [, cx, cy] = args
        next = multiply([1, 0, 0, 1, cx, cy], multiply(rotation, [1, 0, 0, 1, -cx, -cy]))
      } else next = rotation
    } else if (name === 'skewx' && args.length >= 1) next = [1, 0, Math.tan((args[0] * Math.PI) / 180), 1, 0, 0]
    else if (name === 'skewy' && args.length >= 1) next = [1, Math.tan((args[0] * Math.PI) / 180), 0, 1, 0, 0]
    matrix = multiply(matrix, next)
  }
  return matrix
}

function tagOf(node: XmlNode): string {
  return (node.localName || node.tagName || '').toLowerCase().replace(/^.*:/, '')
}

function attr(node: XmlNode, name: string): string | null {
  return node.getAttribute ? node.getAttribute(name) : null
}

function styleAttr(node: XmlNode, name: string): string | undefined {
  const style = attr(node, 'style')
  if (!style) return undefined
  for (const declaration of style.split(';')) {
    const colon = declaration.indexOf(':')
    if (colon < 0) continue
    if (declaration.slice(0, colon).trim().toLowerCase() === name)
      return declaration.slice(colon + 1).trim()
  }
  return undefined
}

function prop(node: XmlNode, name: string): string | null {
  const direct = attr(node, name)
  if (direct !== null && direct !== '') return direct
  const inline = styleAttr(node, name)
  return inline !== undefined && inline !== '' ? inline : direct
}

const NAMED_COLORS: Readonly<Record<string, Rgb>> = {
  black: [0, 0, 0], white: [1, 1, 1], red: [1, 0, 0], green: [0, 128 / 255, 0],
  blue: [0, 0, 1], yellow: [1, 1, 0], cyan: [0, 1, 1], magenta: [1, 0, 1],
  gray: [0.5, 0.5, 0.5], grey: [0.5, 0.5, 0.5], transparent: [0, 0, 0],
}

function clampChannel(value: number): number {
  return Math.max(0, Math.min(1, Number.isFinite(value) ? value : 0))
}

function parseAlphaChannel(part: string): number {
  const value = part.endsWith('%') ? Number(part.slice(0, -1)) / 100 : Number(part)
  return clampChannel(value)
}

function parseCssColor(raw: string | null | undefined): ParsedColor | undefined {
  const value = raw?.trim().toLowerCase()
  if (!value) return undefined
  if (value === 'transparent') return { rgb: [0, 0, 0], alpha: 0 }
  if (Object.hasOwn(NAMED_COLORS, value)) return { rgb: NAMED_COLORS[value], alpha: 1 }
  const hex = /^#([0-9a-f]{3,8})$/i.exec(value)
  if (hex) {
    const digits = hex[1]
    if (digits.length === 3 || digits.length === 4) {
      const rgb = [0, 1, 2].map(i => parseInt(digits[i] + digits[i], 16) / 255) as Rgb
      const alpha = digits.length === 4 ? parseInt(digits[3] + digits[3], 16) / 255 : 1
      return { rgb, alpha }
    }
    if (digits.length === 6 || digits.length === 8) {
      const rgb = [0, 1, 2].map(i => parseInt(digits.slice(i * 2, i * 2 + 2), 16) / 255) as Rgb
      const alpha = digits.length === 8 ? parseInt(digits.slice(6, 8), 16) / 255 : 1
      return { rgb, alpha }
    }
    return undefined
  }
  const rgb = /^rgba?\(\s*([^)]+)\)$/.exec(value)
  if (rgb) {
    const parts = rgb[1].replace('/', ' ').split(/[\s,]+/).filter(Boolean)
    const channels = parts.slice(0, 3).map(part => part.endsWith('%') ? Number(part.slice(0, -1)) / 100 : Number(part) / 255)
    if (channels.length === 3 && channels.every(Number.isFinite)) {
      const alpha = parts.length >= 4 ? parseAlphaChannel(parts[3]) : 1
      return { rgb: channels.map(clampChannel) as Rgb, alpha }
    }
  }
  const modern = /^color\(\s*(?:srgb|display-p3)\s+([^\s/)]+)\s+([^\s/)]+)\s+([^\s/)]+)(?:\s*\/\s*([^\s)]+))?\s*\)$/.exec(value)
  if (modern) {
    const channels = modern.slice(1, 4).map(part => part.endsWith('%') ? Number(part.slice(0, -1)) / 100 : Number(part))
    if (channels.every(Number.isFinite)) {
      const alpha = modern[4] ? parseAlphaChannel(modern[4]) : 1
      return { rgb: channels.map(clampChannel) as Rgb, alpha }
    }
  }
  return undefined
}

function findStopColor(node: XmlNode, ids: Map<string, XmlNode>, depth = 0): Rgb | undefined {
  if (depth > 16) return undefined
  const children = node.childNodes ?? []
  for (let i = 0; i < children.length; i++) {
    const child = children[i]
    if (tagOf(child) === 'stop') {
      const color = prop(child, 'stop-color') ?? styleAttr(child, 'stop-color') ?? attr(child, 'stop-color')
      const stopOpacityRaw = prop(child, 'stop-opacity') ?? styleAttr(child, 'stop-opacity') ?? attr(child, 'stop-opacity')
      const stopOpacity = stopOpacityRaw !== null && Number.isFinite(Number(stopOpacityRaw)) ? Number(stopOpacityRaw) : 1
      const parsed = parseCssColor(color)
      if (parsed && parsed.alpha > 0 && stopOpacity > 0) return parsed.rgb
    }
    const nested = findStopColor(child, ids, depth + 1)
    if (nested) return nested
  }
  return undefined
}

function resolvePaint(value: string | null | undefined, ids: Map<string, XmlNode>): Paint {
  const raw = (value ?? 'none').trim()
  const lowered = raw.toLowerCase()
  if (!raw || lowered === 'none' || lowered === 'transparent') return { kind: 'none' }
  const reference = /^url\(\s*#([^)\s]+)\s*\)/i.exec(raw)
  if (reference) {
    const target = ids.get(reference[1])
    if (!target) return { kind: 'none' }
    const rgb = findStopColor(target, ids)
    return rgb ? { kind: 'rgb', rgb } : { kind: 'none' }
  }
  const parsed = parseCssColor(raw)
  return parsed && parsed.alpha > 0 ? { kind: 'rgb', rgb: parsed.rgb } : { kind: 'none' }
}

const DEFAULT_STYLE: InheritedStyle = {
  fill: '#000000',
  stroke: 'none',
  color: '#000000',
  fillRule: 'nonzero',
  fillOpacity: 1,
  strokeOpacity: 1,
  strokeWidth: 1,
  strokeLinecap: 'butt',
  strokeLinejoin: 'miter',
  strokeMiterlimit: 4,
  strokeDasharray: '',
  strokeDashoffset: 0,
  opacity: 1,
  fontSize: 12,
  textAnchor: 'start',
}

function inheritStyle(node: XmlNode, parent: InheritedStyle): InheritedStyle {
  const fill = prop(node, 'fill')
  const stroke = prop(node, 'stroke')
  const color = prop(node, 'color')
  const fillRule = prop(node, 'fill-rule')
  const fillOpacity = prop(node, 'fill-opacity')
  const strokeOpacity = prop(node, 'stroke-opacity')
  const strokeWidth = prop(node, 'stroke-width')
  const strokeLinecap = prop(node, 'stroke-linecap')
  const strokeLinejoin = prop(node, 'stroke-linejoin')
  const strokeMiterlimit = prop(node, 'stroke-miterlimit')
  const strokeDasharray = prop(node, 'stroke-dasharray')
  const strokeDashoffset = prop(node, 'stroke-dashoffset')
  const opacity = prop(node, 'opacity')
  const fontSize = prop(node, 'font-size')
  const textAnchor = prop(node, 'text-anchor')
  return {
    fill: fill ?? parent.fill,
    stroke: stroke ?? parent.stroke,
    color: color ?? parent.color,
    fillRule: fillRule ?? parent.fillRule,
    fillOpacity: fillOpacity !== null && Number.isFinite(Number(fillOpacity)) ? Number(fillOpacity) : parent.fillOpacity,
    strokeOpacity: strokeOpacity !== null && Number.isFinite(Number(strokeOpacity)) ? Number(strokeOpacity) : parent.strokeOpacity,
    strokeWidth: strokeWidth !== null && Number.isFinite(parseFloat(strokeWidth)) ? parseFloat(strokeWidth) : parent.strokeWidth,
    strokeLinecap: strokeLinecap ?? parent.strokeLinecap,
    strokeLinejoin: strokeLinejoin ?? parent.strokeLinejoin,
    strokeMiterlimit: strokeMiterlimit !== null && Number.isFinite(Number(strokeMiterlimit)) ? Number(strokeMiterlimit) : parent.strokeMiterlimit,
    strokeDasharray: strokeDasharray ?? parent.strokeDasharray,
    strokeDashoffset: strokeDashoffset !== null && Number.isFinite(Number(strokeDashoffset)) ? Number(strokeDashoffset) : parent.strokeDashoffset,
    opacity: opacity !== null && Number.isFinite(Number(opacity)) ? parent.opacity * Number(opacity) : parent.opacity,
    fontSize: fontSize !== null && Number.isFinite(parseFloat(fontSize)) && parseFloat(fontSize) > 0 ? parseFloat(fontSize) : parent.fontSize,
    textAnchor: textAnchor ?? parent.textAnchor,
  }
}

function pathCommands(d: string, startNewPath = true): string {
  if (!d.trim()) return ''
  let commands: ReturnType<typeof parseSvgPathCommands>
  try {
    commands = parseSvgPathCommands(d)
  } catch {
    return ''
  }
  const out: string[] = startNewPath ? ['newpath'] : []
  for (const command of commands) {
    if (command.type === SVGPathData.CLOSE_PATH) { out.push('closepath'); continue }
    if (!('x' in command) || !('y' in command)) continue
    if (command.type === SVGPathData.MOVE_TO) out.push(`${num(command.x)} ${num(command.y)} moveto`)
    else if (command.type === SVGPathData.CURVE_TO) {
      out.push(`${num(command.x1)} ${num(command.y1)} ${num(command.x2)} ${num(command.y2)} ${num(command.x)} ${num(command.y)} curveto`)
    } else out.push(`${num(command.x)} ${num(command.y)} lineto`)
  }
  return out.length ? out.join('\n') + '\n' : ''
}

function roundedRectPath(x: number, y: number, width: number, height: number, rx: number, ry: number): string {
  const r = Math.min(Math.abs(width) / 2, Math.abs(height) / 2, Math.max(0, rx))
  const q = Math.min(Math.abs(width) / 2, Math.abs(height) / 2, Math.max(0, ry))
  if (r <= 0 || q <= 0) return `M${x} ${y} L${x + width} ${y} L${x + width} ${y + height} L${x} ${y + height} Z`
  const k = 0.5522847498307936
  const krx = r * k, kry = q * k
  return [
    `M${x + r} ${y}`,
    `L${x + width - r} ${y}`,
    `C${x + width - r + krx} ${y} ${x + width} ${y + q - kry} ${x + width} ${y + q}`,
    `L${x + width} ${y + height - q}`,
    `C${x + width} ${y + height - q + kry} ${x + width - r + krx} ${y + height} ${x + width - r} ${y + height}`,
    `L${x + r} ${y + height}`,
    `C${x + r - krx} ${y + height} ${x} ${y + height - q + kry} ${x} ${y + height - q}`,
    `L${x} ${y + q}`,
    `C${x} ${y + q - kry} ${x + r - krx} ${y} ${x + r} ${y}`,
    'Z',
  ].join(' ')
}

function ellipsePath(cx: number, cy: number, rx: number, ry: number): string {
  const kx = rx * 0.5522847498307936, ky = ry * 0.5522847498307936
  return [
    `M${cx + rx} ${cy}`,
    `C${cx + rx} ${cy + ky} ${cx + kx} ${cy + ry} ${cx} ${cy + ry}`,
    `C${cx - kx} ${cy + ry} ${cx - rx} ${cy + ky} ${cx - rx} ${cy}`,
    `C${cx - rx} ${cy - ky} ${cx - kx} ${cy - ry} ${cx} ${cy - ry}`,
    `C${cx + kx} ${cy - ry} ${cx + rx} ${cy - ky} ${cx + rx} ${cy}`,
    'Z',
  ].join(' ')
}

function shapePath(node: XmlNode, tag: string, startNewPath = true): string {
  if (tag === 'path') return pathCommands(attr(node, 'd') ?? '', startNewPath)
  if (tag === 'rect') {
    const x = parseFloat(attr(node, 'x') ?? '0') || 0
    const y = parseFloat(attr(node, 'y') ?? '0') || 0
    const width = parseFloat(attr(node, 'width') ?? '0') || 0
    const height = parseFloat(attr(node, 'height') ?? '0') || 0
    if (!(width > 0) || !(height > 0)) return ''
    const rxAttr = attr(node, 'rx'), ryAttr = attr(node, 'ry')
    const rx = rxAttr !== null ? parseFloat(rxAttr) : ryAttr !== null ? parseFloat(ryAttr) : 0
    const ry = ryAttr !== null ? parseFloat(ryAttr) : rxAttr !== null ? parseFloat(rxAttr) : 0
    return pathCommands(roundedRectPath(x, y, width, height, rx || 0, ry || 0), startNewPath)
  }
  if (tag === 'circle') {
    const cx = parseFloat(attr(node, 'cx') ?? '0') || 0
    const cy = parseFloat(attr(node, 'cy') ?? '0') || 0
    const r = parseFloat(attr(node, 'r') ?? '0') || 0
    if (!(r > 0)) return ''
    return pathCommands(ellipsePath(cx, cy, r, r), startNewPath)
  }
  if (tag === 'ellipse') {
    const cx = parseFloat(attr(node, 'cx') ?? '0') || 0
    const cy = parseFloat(attr(node, 'cy') ?? '0') || 0
    const rx = parseFloat(attr(node, 'rx') ?? '0') || 0
    const ry = parseFloat(attr(node, 'ry') ?? '0') || 0
    if (!(rx > 0) || !(ry > 0)) return ''
    return pathCommands(ellipsePath(cx, cy, rx, ry), startNewPath)
  }
  if (tag === 'line') {
    const x1 = parseFloat(attr(node, 'x1') ?? '0') || 0
    const y1 = parseFloat(attr(node, 'y1') ?? '0') || 0
    const x2 = parseFloat(attr(node, 'x2') ?? '0') || 0
    const y2 = parseFloat(attr(node, 'y2') ?? '0') || 0
    return pathCommands(`M${x1} ${y1} L${x2} ${y2}`, startNewPath)
  }
  if (tag === 'polyline' || tag === 'polygon') {
    const points = numbers(attr(node, 'points'))
    if (points.length < 4) return ''
    let d = `M${points[0]} ${points[1]}`
    for (let index = 2; index + 1 < points.length; index += 2) d += ` L${points[index]} ${points[index + 1]}`
    return pathCommands(d + (tag === 'polygon' ? ' Z' : ''), startNewPath)
  }
  return ''
}

function psiSetColor(rgb: Rgb): string {
  return `${num(rgb[0])} ${num(rgb[1])} ${num(rgb[2])} setrgbcolor\n`
}

function psiConcat(matrix: SvgMatrix): string {
  if (isIdentity(matrix)) return ''
  return `[${matrix.map(num).join(' ')}] concat\n`
}

function psiCap(value: string): string {
  return value === 'round' ? '1' : value === 'square' ? '2' : '0'
}

function psiJoin(value: string): string {
  return value === 'round' ? '1' : value === 'bevel' ? '2' : '0'
}

function psiString(value: string): string {
  return value
    .replace(/[\r\n]+/g, ' ')
    .replace(/[^\x20-\x7e]/g, '?')
    .slice(0, 120)
    .replace(/([\\()])/g, '\\$1')
}

function paintWithPath(path: string, fill: Paint, stroke: Paint, style: InheritedStyle): string {
  if (!path) return ''
  let out = ''
  if (fill.kind === 'rgb' && style.fillOpacity > 0) {
    out += 'gsave\n'
    out += psiSetColor(fill.rgb)
    out += path
    out += style.fillRule === 'evenodd' ? 'eofill\n' : 'fill\n'
    out += 'grestore\n'
  }
  if (stroke.kind === 'rgb' && style.strokeOpacity > 0 && style.strokeWidth > 0) {
    out += 'gsave\n'
    out += psiSetColor(stroke.rgb)
    out += `${num(style.strokeWidth)} setlinewidth\n`
    out += `${psiCap(style.strokeLinecap)} setlinecap\n`
    out += `${psiJoin(style.strokeLinejoin)} setlinejoin\n`
    out += `${num(style.strokeMiterlimit)} setmiterlimit\n`
    const dashes = numbers(style.strokeDasharray)
    if (dashes.length) out += `[${dashes.map(num).join(' ')}] ${num(style.strokeDashoffset)} setdash\n`
    out += path
    out += 'stroke\n'
    out += 'grestore\n'
  }
  return out
}

class EpsBuilder {
  private readonly ids = new Map<string, XmlNode>()
  private depth = 0

  constructor(private readonly root: XmlNode) {
    this.collectIds(root)
  }

  private collectIds(node: XmlNode) {
    const id = attr(node, 'id')
    if (id && !this.ids.has(id)) this.ids.set(id, node)
    const children = node.childNodes ?? []
    for (let index = 0; index < children.length; index++) this.collectIds(children[index])
  }

  private resolvedStyle(node: XmlNode, parent: InheritedStyle): InheritedStyle {
    const style = inheritStyle(node, parent)
    if (style.color && style.color !== parent.color) {
      const parsed = parseCssColor(style.color)
      if (parsed) return style
    }
    return style
  }

  private clip(_node: XmlNode, clipRef: string | null, style: InheritedStyle, out: string[]): boolean {
    if (!clipRef) return false
    const match = /^url\(\s*#([^)\s]+)\s*\)/i.exec(clipRef.trim())
    if (!match) return false
    const target = this.ids.get(match[1])
    if (!target) return false
    const children = target.childNodes ?? []
    const pieces: string[] = []
    let evenOdd = (prop(target, 'clip-rule') ?? '').toLowerCase() === 'evenodd'
    for (let index = 0; index < children.length; index++) {
      const child = children[index]
      const tag = tagOf(child)
      if (!['path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon', 'use'].includes(tag)) continue
      if ((prop(child, 'clip-rule') ?? '').toLowerCase() === 'evenodd') evenOdd = true
      const piece = this.clipShape(child, style)
      if (piece) pieces.push(piece)
    }
    if (!pieces.length) return false
    out.push('newpath\n', ...pieces, evenOdd ? 'eoclip\nnewpath\n' : 'clip\nnewpath\n')
    return true
  }

  private clipShape(node: XmlNode, inherited: InheritedStyle): string {
    const tag = tagOf(node)
    if (tag === 'use') {
      const href = attr(node, 'href') ?? attr(node, 'xlink:href')
      const id = href?.startsWith('#') ? href.slice(1) : undefined
      const target = id ? this.ids.get(id) : undefined
      if (!target || this.depth > 64) return ''
      this.depth++
      try {
        const transform = multiply(
          parseTransform(attr(node, 'transform')),
          [1, 0, 0, 1, parseFloat(attr(node, 'x') ?? '0') || 0, parseFloat(attr(node, 'y') ?? '0') || 0],
        )
        const inverse = invert(transform)
        if (!isIdentity(transform) && !inverse) return ''
        const inner = this.clipShape(target, inheritStyle(node, inherited))
        if (!inner) return ''
        return psiConcat(transform) + inner + (inverse ? psiConcat(inverse) : '')
      } finally {
        this.depth--
      }
    }
    const path = shapePath(node, tag, false)
    if (!path) return ''
    const transform = parseTransform(attr(node, 'transform'))
    const inverse = invert(transform)
    if (!isIdentity(transform) && !inverse) return ''
    return psiConcat(transform) + path + (inverse ? psiConcat(inverse) : '')
  }

  private render(node: XmlNode, inherited: InheritedStyle, out: string[]) {
    if (this.depth > 80) return
    const tag = tagOf(node)
    if (!tag || tag === 'defs' || tag === 'title' || tag === 'desc' || tag === 'metadata' || tag === 'style' || tag === 'clipPath' || tag === 'mask' || tag === 'filter' || tag === 'pattern') return
    if (tag === 'svg' || tag === 'g' || tag === 'a') {
      const style = this.resolvedStyle(node, inherited)
      if (style.opacity <= 0) return
      const transform = parseTransform(attr(node, 'transform'))
      const clipRef = attr(node, 'clip-path') ?? styleAttr(node, 'clip-path') ?? null
      out.push('gsave\n')
      out.push(psiConcat(transform))
      if (clipRef) this.clip(node, clipRef, style, out)
      const children = node.childNodes ?? []
      for (let index = 0; index < children.length; index++) {
        if (children[index].nodeType === 3) continue
        this.render(children[index], style, out)
      }
      out.push('grestore\n')
      return
    }
    if (tag === 'use') {
      const href = attr(node, 'href') ?? attr(node, 'xlink:href')
      const id = href?.startsWith('#') ? href.slice(1) : undefined
      const target = id ? this.ids.get(id) : undefined
      if (!target) return
      const style = this.resolvedStyle(node, inherited)
      if (style.opacity <= 0) return
      const transform = multiply(
        parseTransform(attr(node, 'transform')),
        [1, 0, 0, 1, parseFloat(attr(node, 'x') ?? '0') || 0, parseFloat(attr(node, 'y') ?? '0') || 0],
      )
      out.push('gsave\n')
      out.push(psiConcat(transform))
      this.depth++
      try {
        this.render(target, style, out)
      } finally {
        this.depth--
      }
      out.push('grestore\n')
      return
    }
    if (tag === 'text') {
      this.renderText(node, inherited, out)
      return
    }
    const path = shapePath(node, tag)
    if (!path) return
    const style = this.resolvedStyle(node, inherited)
    if (style.opacity <= 0) return
    const transform = parseTransform(attr(node, 'transform'))
    const clipRef = attr(node, 'clip-path') ?? styleAttr(node, 'clip-path') ?? null
    const fillRaw = prop(node, 'fill') ?? style.fill
    const strokeRaw = prop(node, 'stroke') ?? style.stroke
    const fill = resolvePaint(fillRaw, this.ids)
    const stroke = resolvePaint(strokeRaw, this.ids)
    out.push('gsave\n')
    out.push(psiConcat(transform))
    if (clipRef) this.clip(node, clipRef, style, out)
    out.push(paintWithPath(path, fill, stroke, style))
    out.push('grestore\n')
  }

  private outlineTextLine(text: string, fontSize: number, x: number, y: number, textAnchor: string): string {
    const probe = createDesignNode('text', 0, 0, Math.max(1000, text.length * fontSize * 2), Math.max(40, fontSize * 4))
    probe.text = text
    probe.fontSize = fontSize
    probe.textStyle = { ...defaultTextStyle(), align: 'start', verticalAlign: 'top', wrap: false }
    let layout: ReturnType<typeof kernelTextLayout>
    try {
      layout = kernelTextLayout(probe)
    } catch {
      throw new Error('EPS 无法保留未转曲的非 ASCII 文字，请先将文字转为轮廓')
    }
    const paths = layout.spans.map(span => pathCommands(span.path)).filter(Boolean)
    if (!paths.length && text.trim()) {
      throw new Error('EPS 无法保留未转曲的非 ASCII 文字，请先将文字转为轮廓')
    }
    if (!paths.length) return ''
    const line0 = layout.lines[0]
    const baselineY = line0 ? line0.y + line0.height - (line0.baselineOffset ?? 0) : fontSize
    const anchorOffset = textAnchor === 'middle' ? layout.width / 2 : textAnchor === 'end' ? layout.width : 0
    return `gsave\n${psiConcat([1, 0, 0, 1, x - anchorOffset, y - baselineY])}${paths.map(path => `${path}fill\n`).join('')}grestore\n`
  }

  private renderText(node: XmlNode, inherited: InheritedStyle, out: string[]) {
    const style = this.resolvedStyle(node, inherited)
    if (style.opacity <= 0 || style.fillOpacity <= 0) return
    const fill = resolvePaint(prop(node, 'fill') ?? style.fill, this.ids)
    if (fill.kind !== 'rgb') return
    const fontSize = style.fontSize
    const textAnchor = style.textAnchor.toLowerCase()
    const transform = parseTransform(attr(node, 'transform'))
    const x = parseFloat(attr(node, 'x') ?? '0') || 0
    const y = parseFloat(attr(node, 'y') ?? '0') || 0
    const spans = Array.from(node.childNodes ?? []).filter(child => tagOf(child) === 'tspan')
    const lines = spans.length
      ? spans.map(span => ({
          x: parseFloat(attr(span, 'x') ?? String(x)) || 0,
          y: parseFloat(attr(span, 'y') ?? String(y)) || 0,
          text: span.textContent ?? '',
        }))
      : [{ x, y, text: node.textContent ?? '' }]
    out.push('gsave\n')
    out.push(psiConcat(transform))
    out.push(psiSetColor(fill.rgb))
    let asciiFontSet = false
    for (const line of lines) {
      if (!line.text) continue
      const normalized = line.text.replace(/[\r\n]+/g, ' ')
      if (/[^\x20-\x7e]/.test(normalized)) {
        out.push(this.outlineTextLine(normalized, fontSize, line.x, line.y, textAnchor))
        continue
      }
      if (!asciiFontSet) {
        // Root CTM flips Y (SVG +Y down -> PostScript +Y up); negate font Y scale so glyphs stand upright.
        out.push(`/Helvetica findfont [${num(fontSize)} 0 0 ${num(-fontSize)} 0 0] makefont setfont\n`)
        asciiFontSet = true
      }
      const escaped = psiString(normalized)
      if (textAnchor === 'middle') {
        out.push(`${num(line.x)} ${num(line.y)} moveto (${escaped}) dup stringwidth pop -0.5 mul 0 rmoveto show\n`)
      } else if (textAnchor === 'end') {
        out.push(`${num(line.x)} ${num(line.y)} moveto (${escaped}) dup stringwidth pop neg 0 rmoveto show\n`)
      } else {
        out.push(`${num(line.x)} ${num(line.y)} moveto (${escaped}) show\n`)
      }
    }
    out.push('grestore\n')
  }

  body(): string {
    const out: string[] = []
    const style = this.resolvedStyle(this.root, DEFAULT_STYLE)
    const children = this.root.childNodes ?? []
    for (let index = 0; index < children.length; index++) {
      if (children[index].nodeType === 3) continue
      this.render(children[index], style, out)
    }
    return out.join('')
  }
}

export function epsFromSvg(source: string, title = ''): Uint8Array {
  const parser = new DOMParser()
  const parsed = parser.parseFromString(source, 'image/svg+xml')
  const root = parsed.documentElement as unknown as XmlNode
  if (!root || tagOf(root) !== 'svg') throw new Error('无法生成 EPS：SVG 源无效')
  const viewBox = numbers(attr(root, 'viewBox'))
  const widthAttr = parseFloat(attr(root, 'width') ?? '')
  const heightAttr = parseFloat(attr(root, 'height') ?? '')
  const vbWidth = viewBox.length >= 4 && viewBox[2] > 0 ? viewBox[2] : widthAttr
  const vbHeight = viewBox.length >= 4 && viewBox[3] > 0 ? viewBox[3] : heightAttr
  const width = Number.isFinite(widthAttr) && widthAttr > 0 ? widthAttr : vbWidth
  const height = Number.isFinite(heightAttr) && heightAttr > 0 ? heightAttr : vbHeight
  if (!(width > 0) || !(height > 0) || !Number.isFinite(width) || !Number.isFinite(height))
    throw new Error('EPS 尺寸无效')
  const vx = viewBox.length >= 4 ? viewBox[0] : 0
  const vy = viewBox.length >= 4 ? viewBox[1] : 0
  const sx = width / (vbWidth || width)
  const sy = height / (vbHeight || height)
  const rootMatrix: SvgMatrix = [sx, 0, 0, -sy, -vx * sx, height + vy * sy]
  const builder = new EpsBuilder(root)
  const body = builder.body()
  const titleText = psiString(title || attr(root, 'aria-label') || 'Futureox Design')
  const lines = [
    '%!PS-Adobe-3.0 EPSF-3.0',
    '%%Creator: Futureox Design',
    `%%Title: (${titleText})`,
    `%%BoundingBox: 0 0 ${Math.ceil(width)} ${Math.ceil(height)}`,
    `%%HiResBoundingBox: 0 0 ${num(width)} ${num(height)}`,
    '%%LanguageLevel: 2',
    '%%Pages: 1',
    '%%EndComments',
    '%%BeginProlog',
    '/FutureoxEps 1 def',
    '%%EndProlog',
    '%%Page: 1 1',
    'gsave',
    psiConcat(rootMatrix).trim(),
    'newpath',
    body.trimEnd(),
    'grestore',
    '%%Trailer',
    '%%EOF',
    '',
  ].filter(line => line.length > 0)
  return new TextEncoder().encode(lines.join('\n') + '\n')
}
