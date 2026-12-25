import { unzlibSync } from 'fflate'
import { DOMParser } from '@xmldom/xmldom'
import { SVGPathData } from 'svg-pathdata'
import { convertEncoded } from './color-field'
import { CSS_NAMED_COLORS } from './css-color-names'
import { kernelTextLayout } from './kernel/picking'
import { defaultTextStyle, node as createDesignNode } from './model'
import { parseSvgPathCommands } from './path-network'
import { base64ToBytes, digestToHex } from './shared/encoding'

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
type ColorSpaceTag = 'srgb' | 'display-p3'
type ParsedColor = { rgb: Rgb; alpha: number; space: ColorSpaceTag }
type GradientStop = { offset: number; rgb: Rgb; alpha: number; space: ColorSpaceTag }
type ResolvedGradient =
  | {
      kind: 'linear'
      units: 'objectBoundingBox' | 'userSpaceOnUse'
      transform: SvgMatrix
      x1: number
      y1: number
      x2: number
      y2: number
      stops: GradientStop[]
    }
  | {
      kind: 'radial'
      units: 'objectBoundingBox' | 'userSpaceOnUse'
      transform: SvgMatrix
      cx: number
      cy: number
      r: number
      fx: number
      fy: number
      fr: number
      stops: GradientStop[]
    }
type Paint =
  | { kind: 'none' }
  | { kind: 'solid'; rgb: Rgb; alpha: number; space: ColorSpaceTag }
  | { kind: 'gradient'; gradient: ResolvedGradient }
type Bounds = { x: number; y: number; width: number; height: number }
type InheritedStyle = {
  fill: string
  stroke: string
  color: string
  visibility: string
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
type TextSegment = {
  text: string
  style: InheritedStyle
  x?: number
  y?: number
  dx: number
  dy: number
}

const IDENTITY: SvgMatrix = [1, 0, 0, 1, 0, 0]
const MAX_EPS_IMAGE_PIXELS = 16_777_216

// PostScript LanguageLevel 2 CIEBasedABC definition for Display P3 (D65).
// MatrixABC uses PostScript's row-vector convention [XA YA ZA XB YB ZB XC YC ZC].
const DISPLAY_P3_COLORSPACE_PROLOG = [
  '/FutureoxDisplayP3 [ /CIEBasedABC <<',
  '  /DecodeABC [',
  '    { dup 0.04045 le { 12.92 div } { 0.055 add 1.055 div 2.4 exp } ifelse } bind',
  '    { dup 0.04045 le { 12.92 div } { 0.055 add 1.055 div 2.4 exp } ifelse } bind',
  '    { dup 0.04045 le { 12.92 div } { 0.055 add 1.055 div 2.4 exp } ifelse } bind',
  '  ]',
  '  /MatrixABC [0.486571 0.228975 0 0.265668 0.691739 0.045113 0.198217 0.079287 1.043944]',
  '  /WhitePoint [0.950456 1 1.089058]',
  '>> ] def',
].join('\n')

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

function hrefOf(node: XmlNode): string | null {
  return attr(node, 'href') ?? attr(node, 'xlink:href')
}

function styleAttr(node: XmlNode, name: string): string | undefined {
  const style = attr(node, 'style')
  if (!style) return undefined
  let found: string | undefined
  for (const declaration of style.split(';')) {
    const colon = declaration.indexOf(':')
    if (colon < 0) continue
    if (declaration.slice(0, colon).trim().toLowerCase() === name) {
      found = declaration.slice(colon + 1).trim().replace(/\s*!important\s*$/i, '').trim()
    }
  }
  return found
}

function prop(node: XmlNode, name: string): string | null {
  // Inline style overrides SVG presentation attributes.
  const inline = styleAttr(node, name)
  if (inline !== undefined && inline !== '') return inline
  const direct = attr(node, name)
  return direct !== null && direct !== '' ? direct : null
}

function isDisplayNone(node: XmlNode): boolean {
  return (prop(node, 'display') ?? '').trim().toLowerCase() === 'none'
}

function isHiddenVisibility(visibility: string): boolean {
  return visibility === 'hidden' || visibility === 'collapse'
}

function clampChannel(value: number): number {
  return Math.max(0, Math.min(1, Number.isFinite(value) ? value : 0))
}

function parseAlphaChannel(part: string): number {
  const value = part.endsWith('%') ? Number(part.slice(0, -1)) / 100 : Number(part)
  return clampChannel(value)
}

function hslToRgb(h: number, s: number, l: number): Rgb {
  const hue = ((h % 360) + 360) % 360
  const f = (n: number) => {
    const k = (n + hue / 30) % 12
    const a = s * Math.min(l, 1 - l)
    return clampChannel(l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1)))
  }
  return [f(0), f(8), f(4)]
}

function parseHueDegrees(raw: string): number | undefined {
  const match = /^([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?)(deg|rad|grad|turn)?$/i.exec(raw.trim())
  if (!match) return undefined
  const amount = Number(match[1])
  if (!Number.isFinite(amount)) return undefined
  const unit = (match[2] || 'deg').toLowerCase()
  return unit === 'rad' ? (amount * 180) / Math.PI : unit === 'grad' ? amount * 0.9 : unit === 'turn' ? amount * 360 : amount
}

function parseCssColor(raw: string | null | undefined, currentColor?: string): ParsedColor | undefined {
  const value = raw?.trim().toLowerCase()
  if (!value) return undefined
  if (value === 'transparent') return { rgb: [0, 0, 0], alpha: 0, space: 'srgb' }
  if (value === 'currentcolor') {
    if (!currentColor || currentColor.trim().toLowerCase() === 'currentcolor') {
      return { rgb: [0, 0, 0], alpha: 1, space: 'srgb' }
    }
    return parseCssColor(currentColor)
  }
  if (Object.hasOwn(CSS_NAMED_COLORS, value)) {
    const hex = CSS_NAMED_COLORS[value]
    return {
      rgb: [
        parseInt(hex.slice(1, 3), 16) / 255,
        parseInt(hex.slice(3, 5), 16) / 255,
        parseInt(hex.slice(5, 7), 16) / 255,
      ],
      alpha: 1,
      space: 'srgb',
    }
  }
  const hex = /^#([0-9a-f]{3,8})$/i.exec(value)
  if (hex) {
    const digits = hex[1]
    if (digits.length === 3 || digits.length === 4) {
      const rgb = [0, 1, 2].map(i => parseInt(digits[i] + digits[i], 16) / 255) as Rgb
      const alpha = digits.length === 4 ? parseInt(digits[3] + digits[3], 16) / 255 : 1
      return { rgb, alpha, space: 'srgb' }
    }
    if (digits.length === 6 || digits.length === 8) {
      const rgb = [0, 1, 2].map(i => parseInt(digits.slice(i * 2, i * 2 + 2), 16) / 255) as Rgb
      const alpha = digits.length === 8 ? parseInt(digits.slice(6, 8), 16) / 255 : 1
      return { rgb, alpha, space: 'srgb' }
    }
    return undefined
  }
  const rgb = /^rgba?\(\s*([^)]+)\)$/.exec(value)
  if (rgb) {
    const parts = rgb[1].replace('/', ' ').split(/[\s,]+/).filter(Boolean)
    const channels = parts.slice(0, 3).map(part => part.endsWith('%') ? Number(part.slice(0, -1)) / 100 : Number(part) / 255)
    if (channels.length === 3 && channels.every(Number.isFinite)) {
      const alpha = parts.length >= 4 ? parseAlphaChannel(parts[3]) : 1
      return { rgb: channels.map(clampChannel) as Rgb, alpha, space: 'srgb' }
    }
  }
  const hsl = /^hsla?\(\s*([^)]+)\)$/.exec(value)
  if (hsl) {
    const parts = hsl[1].replace('/', ' ').split(/[\s,]+/).filter(Boolean)
    if (parts.length >= 3) {
      const h = parseHueDegrees(parts[0])
      const s = parts[1].endsWith('%') ? Number(parts[1].slice(0, -1)) / 100 : Number(parts[1]) / 100
      const l = parts[2].endsWith('%') ? Number(parts[2].slice(0, -1)) / 100 : Number(parts[2]) / 100
      if (h !== undefined && Number.isFinite(s) && Number.isFinite(l)) {
        const alpha = parts.length >= 4 ? parseAlphaChannel(parts[3]) : 1
        return { rgb: hslToRgb(h, clampChannel(s), clampChannel(l)), alpha, space: 'srgb' }
      }
    }
  }
  const modern = /^color\(\s*(srgb|display-p3|p3)\s+([^\s/)]+)\s+([^\s/)]+)\s+([^\s/)]+)(?:\s*\/\s*([^\s)]+))?\s*\)$/.exec(value)
  if (modern) {
    const space: ColorSpaceTag = modern[1] === 'srgb' ? 'srgb' : 'display-p3'
    const channels = modern.slice(2, 5).map(part => part.endsWith('%') ? Number(part.slice(0, -1)) / 100 : Number(part))
    if (channels.every(Number.isFinite)) {
      const alpha = modern[5] ? parseAlphaChannel(modern[5]) : 1
      return { rgb: channels.map(clampChannel) as Rgb, alpha, space }
    }
  }
  return undefined
}

function applyOpacityMatte(rgb: Rgb, alpha: number): Rgb {
  if (alpha >= 1 - 1e-6) return rgb
  const a = clampChannel(alpha)
  return [
    clampChannel(rgb[0] * a + (1 - a)),
    clampChannel(rgb[1] * a + (1 - a)),
    clampChannel(rgb[2] * a + (1 - a)),
  ]
}

function parseStopOffset(raw: string | null): number {
  if (!raw) return 0
  const trimmed = raw.trim()
  const value = trimmed.endsWith('%') ? Number(trimmed.slice(0, -1)) / 100 : Number(trimmed)
  return clampChannel(value)
}

function parseGradientCoord(
  raw: string | null | undefined,
  fallback: number,
  units: 'objectBoundingBox' | 'userSpaceOnUse',
  axisSize: number,
): number {
  if (!raw) return fallback
  const trimmed = raw.trim()
  if (!trimmed) return fallback
  if (trimmed.endsWith('%')) {
    const pct = Number(trimmed.slice(0, -1)) / 100
    if (!Number.isFinite(pct)) return fallback
    return units === 'objectBoundingBox' ? pct : pct * axisSize
  }
  const value = Number(trimmed)
  return Number.isFinite(value) ? value : fallback
}

function resolveGradient(
  target: XmlNode,
  ids: Map<string, XmlNode>,
  currentColor: string,
  viewBoxWidth: number,
  viewBoxHeight: number,
): ResolvedGradient | undefined {
  const tag = tagOf(target)
  if (tag !== 'lineargradient' && tag !== 'radialgradient') return undefined
  const chain: XmlNode[] = []
  const visited = new Set<XmlNode>()
  let cursor: XmlNode | undefined = target
  while (cursor && !visited.has(cursor) && chain.length < 16) {
    visited.add(cursor)
    chain.push(cursor)
    const ref = hrefOf(cursor)
    const refId = ref?.startsWith('#') ? ref.slice(1) : undefined
    cursor = refId ? ids.get(refId) : undefined
  }
  const chainAttr = (name: string): string | undefined => {
    for (const item of chain) {
      const val = attr(item, name)
      if (val !== null && val !== '') return val
    }
    return undefined
  }
  const stops: GradientStop[] = []
  for (const item of chain) {
    const children = item.childNodes ?? []
    let prevOffset = 0
    for (let i = 0; i < children.length; i++) {
      const child = children[i]
      if (tagOf(child) !== 'stop') continue
      const colorRaw = prop(child, 'stop-color') ?? '#000000'
      const stopOpacityRaw = prop(child, 'stop-opacity')
      const stopOpacity = stopOpacityRaw !== null && Number.isFinite(Number(stopOpacityRaw))
        ? clampChannel(Number(stopOpacityRaw))
        : 1
      const parsed = parseCssColor(colorRaw, currentColor)
      if (!parsed) continue
      const offset = Math.max(prevOffset, parseStopOffset(attr(child, 'offset')))
      prevOffset = offset
      stops.push({ offset, rgb: parsed.rgb, alpha: clampChannel(parsed.alpha * stopOpacity), space: parsed.space })
    }
    if (stops.length) break
  }
  if (!stops.length) return undefined
  const unitsRaw = chainAttr('gradientUnits')
  const units: 'objectBoundingBox' | 'userSpaceOnUse' = unitsRaw === 'userSpaceOnUse' ? 'userSpaceOnUse' : 'objectBoundingBox'
  const transform = parseTransform(chainAttr('gradientTransform'))
  if (tag === 'lineargradient') {
    const x1 = parseGradientCoord(chainAttr('x1'), 0, units, viewBoxWidth)
    const y1 = parseGradientCoord(chainAttr('y1'), 0, units, viewBoxHeight)
    const x2 = parseGradientCoord(chainAttr('x2'), units === 'objectBoundingBox' ? 1 : viewBoxWidth, units, viewBoxWidth)
    const y2 = parseGradientCoord(chainAttr('y2'), 0, units, viewBoxHeight)
    return { kind: 'linear', units, transform, x1, y1, x2, y2, stops }
  }
  const diag = Math.hypot(viewBoxWidth, viewBoxHeight) / Math.SQRT2
  const cx = parseGradientCoord(chainAttr('cx'), units === 'objectBoundingBox' ? 0.5 : viewBoxWidth / 2, units, viewBoxWidth)
  const cy = parseGradientCoord(chainAttr('cy'), units === 'objectBoundingBox' ? 0.5 : viewBoxHeight / 2, units, viewBoxHeight)
  const r = Math.max(0, parseGradientCoord(chainAttr('r'), units === 'objectBoundingBox' ? 0.5 : diag / 2, units, diag))
  const fx = parseGradientCoord(chainAttr('fx'), cx, units, viewBoxWidth)
  const fy = parseGradientCoord(chainAttr('fy'), cy, units, viewBoxHeight)
  const fr = Math.max(0, parseGradientCoord(chainAttr('fr'), 0, units, diag))
  return { kind: 'radial', units, transform, cx, cy, r, fx, fy, fr, stops }
}

function resolvePaint(
  value: string | null | undefined,
  ids: Map<string, XmlNode>,
  currentColor: string,
  viewBoxWidth: number,
  viewBoxHeight: number,
): Paint {
  const raw = (value ?? 'none').trim()
  const lowered = raw.toLowerCase()
  if (!raw || lowered === 'none' || lowered === 'transparent') return { kind: 'none' }
  const reference = /^url\(\s*['"]?#([^)'"\s]+)['"]?\s*\)(?:\s+(.*))?$/i.exec(raw)
  if (reference) {
    const target = ids.get(reference[1])
    if (target) {
      const gradient = resolveGradient(target, ids, currentColor, viewBoxWidth, viewBoxHeight)
      if (gradient) return { kind: 'gradient', gradient }
    }
    if (reference[2]) {
      const fallback = parseCssColor(reference[2], currentColor)
      if (fallback && fallback.alpha > 0) return { kind: 'solid', rgb: fallback.rgb, alpha: fallback.alpha, space: fallback.space }
    }
    return { kind: 'none' }
  }
  const parsed = parseCssColor(raw, currentColor)
  return parsed && parsed.alpha > 0
    ? { kind: 'solid', rgb: parsed.rgb, alpha: parsed.alpha, space: parsed.space }
    : { kind: 'none' }
}

const DEFAULT_STYLE: InheritedStyle = {
  fill: '#000000',
  stroke: 'none',
  color: '#000000',
  visibility: 'visible',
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

function inheritProp(value: string | null, parentValue: string): string {
  if (value === null) return parentValue
  return value.trim().toLowerCase() === 'inherit' ? parentValue : value
}

function inheritStyle(node: XmlNode, parent: InheritedStyle): InheritedStyle {
  const fill = prop(node, 'fill')
  const stroke = prop(node, 'stroke')
  const color = prop(node, 'color')
  const visibility = prop(node, 'visibility')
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
  const nextColor = color !== null && !['inherit', 'currentcolor'].includes(color.trim().toLowerCase()) ? color : parent.color
  return {
    fill: inheritProp(fill, parent.fill),
    stroke: inheritProp(stroke, parent.stroke),
    color: nextColor,
    visibility: inheritProp(visibility, parent.visibility).trim().toLowerCase(),
    fillRule: inheritProp(fillRule, parent.fillRule),
    fillOpacity: fillOpacity !== null && Number.isFinite(Number(fillOpacity)) ? clampChannel(Number(fillOpacity)) : parent.fillOpacity,
    strokeOpacity: strokeOpacity !== null && Number.isFinite(Number(strokeOpacity)) ? clampChannel(Number(strokeOpacity)) : parent.strokeOpacity,
    strokeWidth: strokeWidth !== null && Number.isFinite(parseFloat(strokeWidth)) ? parseFloat(strokeWidth) : parent.strokeWidth,
    strokeLinecap: inheritProp(strokeLinecap, parent.strokeLinecap),
    strokeLinejoin: inheritProp(strokeLinejoin, parent.strokeLinejoin),
    strokeMiterlimit: strokeMiterlimit !== null && Number.isFinite(Number(strokeMiterlimit)) ? Number(strokeMiterlimit) : parent.strokeMiterlimit,
    strokeDasharray: inheritProp(strokeDasharray, parent.strokeDasharray),
    strokeDashoffset: strokeDashoffset !== null && Number.isFinite(Number(strokeDashoffset)) ? Number(strokeDashoffset) : parent.strokeDashoffset,
    opacity: opacity !== null && Number.isFinite(Number(opacity)) ? clampChannel(parent.opacity * Number(opacity)) : parent.opacity,
    fontSize: fontSize !== null && Number.isFinite(parseFloat(fontSize)) && parseFloat(fontSize) > 0 ? parseFloat(fontSize) : parent.fontSize,
    textAnchor: inheritProp(textAnchor, parent.textAnchor),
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

function shapeBounds(node: XmlNode, tag: string): Bounds | undefined {
  if (tag === 'rect') {
    const x = parseFloat(attr(node, 'x') ?? '0') || 0
    const y = parseFloat(attr(node, 'y') ?? '0') || 0
    const width = parseFloat(attr(node, 'width') ?? '0') || 0
    const height = parseFloat(attr(node, 'height') ?? '0') || 0
    return width > 0 && height > 0 ? { x, y, width, height } : undefined
  }
  if (tag === 'circle') {
    const cx = parseFloat(attr(node, 'cx') ?? '0') || 0
    const cy = parseFloat(attr(node, 'cy') ?? '0') || 0
    const r = parseFloat(attr(node, 'r') ?? '0') || 0
    return r > 0 ? { x: cx - r, y: cy - r, width: r * 2, height: r * 2 } : undefined
  }
  if (tag === 'ellipse') {
    const cx = parseFloat(attr(node, 'cx') ?? '0') || 0
    const cy = parseFloat(attr(node, 'cy') ?? '0') || 0
    const rx = parseFloat(attr(node, 'rx') ?? '0') || 0
    const ry = parseFloat(attr(node, 'ry') ?? '0') || 0
    return rx > 0 && ry > 0 ? { x: cx - rx, y: cy - ry, width: rx * 2, height: ry * 2 } : undefined
  }
  if (tag === 'line') {
    const x1 = parseFloat(attr(node, 'x1') ?? '0') || 0
    const y1 = parseFloat(attr(node, 'y1') ?? '0') || 0
    const x2 = parseFloat(attr(node, 'x2') ?? '0') || 0
    const y2 = parseFloat(attr(node, 'y2') ?? '0') || 0
    const minX = Math.min(x1, x2), minY = Math.min(y1, y2)
    return { x: minX, y: minY, width: Math.abs(x2 - x1), height: Math.abs(y2 - y1) }
  }
  if (tag === 'polyline' || tag === 'polygon') {
    const points = numbers(attr(node, 'points'))
    if (points.length < 4) return undefined
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
    for (let i = 0; i + 1 < points.length; i += 2) {
      if (points[i] < minX) minX = points[i]
      if (points[i] > maxX) maxX = points[i]
      if (points[i + 1] < minY) minY = points[i + 1]
      if (points[i + 1] > maxY) maxY = points[i + 1]
    }
    return Number.isFinite(minX) ? { x: minX, y: minY, width: maxX - minX, height: maxY - minY } : undefined
  }
  if (tag === 'path') {
    const d = attr(node, 'd') ?? ''
    if (!d.trim()) return undefined
    let commands: ReturnType<typeof parseSvgPathCommands>
    try {
      commands = parseSvgPathCommands(d)
    } catch {
      return undefined
    }
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
    const include = (px: number, py: number) => {
      if (px < minX) minX = px
      if (px > maxX) maxX = px
      if (py < minY) minY = py
      if (py > maxY) maxY = py
    }
    for (const cmd of commands) {
      if ('x' in cmd && 'y' in cmd) include(cmd.x, cmd.y)
      if (cmd.type === SVGPathData.CURVE_TO) {
        include(cmd.x1, cmd.y1)
        include(cmd.x2, cmd.y2)
      }
    }
    return Number.isFinite(minX) ? { x: minX, y: minY, width: maxX - minX, height: maxY - minY } : undefined
  }
  return undefined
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

/** Bounded DSC header string (used strictly for %%Title metadata). */
function psiString(value: string): string {
  return value
    .replace(/[\r\n]+/g, ' ')
    .replace(/[^\x20-\x7e]/g, '?')
    .slice(0, 120)
    .replace(/([\\()])/g, '\\$1')
}

/** Full-length PostScript ASCII string literal for text body output (never truncated). */
function psiTextLiteral(value: string): string {
  return value
    .replace(/[\r\n]+/g, ' ')
    .replace(/([\\()])/g, '\\$1')
}

function wrapHexStream(bytes: Uint8Array): string {
  const hex = digestToHex(bytes)
  const lines: string[] = []
  for (let i = 0; i < hex.length; i += 80) lines.push(hex.slice(i, i + 80))
  return `${lines.join('\n')}>\n`
}

function paethPredictor(a: number, b: number, c: number): number {
  const p = a + b - c
  const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c)
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c
}

function decodePngToRgb(bytes: Uint8Array, layerOpacity: number): { width: number; height: number; rgb: Uint8Array } {
  const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
  if (bytes.length < 33 || sig.some((b, i) => bytes[i] !== b)) {
    throw new Error('EPS 无法解码无效的 PNG 图像数据')
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let width = 0, height = 0, bitDepth = 0, colorType = -1, interlace = 0
  let palette: Uint8Array | undefined
  let trns: Uint8Array | undefined
  const idatChunks: Uint8Array[] = []
  let offset = 8
  while (offset + 12 <= bytes.length) {
    const length = view.getUint32(offset, false)
    const type = String.fromCharCode(bytes[offset + 4], bytes[offset + 5], bytes[offset + 6], bytes[offset + 7])
    const dataStart = offset + 8
    const dataEnd = dataStart + length
    if (dataEnd + 4 > bytes.length || dataEnd < dataStart) throw new Error('EPS 无法解码截断的 PNG 图像数据')
    const chunk = bytes.subarray(dataStart, dataEnd)
    if (type === 'IHDR' && length >= 13) {
      width = view.getUint32(dataStart, false)
      height = view.getUint32(dataStart + 4, false)
      bitDepth = bytes[dataStart + 8]
      colorType = bytes[dataStart + 9]
      interlace = bytes[dataStart + 12]
    } else if (type === 'PLTE') {
      palette = chunk
    } else if (type === 'tRNS') {
      trns = chunk
    } else if (type === 'IDAT') {
      idatChunks.push(chunk)
    } else if (type === 'IEND') {
      break
    }
    offset = dataEnd + 4
  }
  if (!(width > 0) || !(height > 0) || width * height > MAX_EPS_IMAGE_PIXELS) {
    throw new Error('EPS 图像尺寸无效或超过像素上限')
  }
  if (interlace !== 0 || (bitDepth !== 8 && bitDepth !== 16) || ![0, 2, 3, 4, 6].includes(colorType)) {
    throw new Error('EPS 暂不支持交错或非常规位深的 PNG 图像，请导出 PDF 或 PNG')
  }
  const totalIdat = idatChunks.reduce((sum, chunk) => sum + chunk.length, 0)
  const compressed = new Uint8Array(totalIdat)
  let cursor = 0
  for (const chunk of idatChunks) { compressed.set(chunk, cursor); cursor += chunk.length }
  let raw: Uint8Array
  try {
    raw = unzlibSync(compressed)
  } catch {
    throw new Error('EPS 无法解压 PNG 图像数据')
  }
  const channels = colorType === 0 || colorType === 3 ? 1 : colorType === 2 ? 3 : colorType === 4 ? 2 : 4
  const bytesPerSample = bitDepth === 16 ? 2 : 1
  const bpp = channels * bytesPerSample
  const stride = width * bpp
  if (raw.length < (stride + 1) * height) throw new Error('EPS PNG 扫描行数据截断')
  const prev = new Uint8Array(stride)
  const curr = new Uint8Array(stride)
  const rgb = new Uint8Array(width * height * 3)
  const opacity = clampChannel(layerOpacity)
  const blendWhite = (value: number, alpha: number) => Math.round(value * alpha + 255 * (1 - alpha))
  for (let y = 0; y < height; y++) {
    const rowStart = y * (stride + 1)
    const filter = raw[rowStart]
    for (let i = 0; i < stride; i++) {
      const x = raw[rowStart + 1 + i]
      const a = i >= bpp ? curr[i - bpp] : 0
      const b = prev[i]
      const c = i >= bpp ? prev[i - bpp] : 0
      if (filter === 0) curr[i] = x
      else if (filter === 1) curr[i] = (x + a) & 0xff
      else if (filter === 2) curr[i] = (x + b) & 0xff
      else if (filter === 3) curr[i] = (x + ((a + b) >> 1)) & 0xff
      else if (filter === 4) curr[i] = (x + paethPredictor(a, b, c)) & 0xff
      else throw new Error('EPS PNG 滤波器类型无效')
    }
    for (let x = 0; x < width; x++) {
      const src = x * bpp
      const dst = (y * width + x) * 3
      let r = 0, g = 0, b = 0, a = 1
      if (colorType === 0) {
        r = g = b = curr[src]
      } else if (colorType === 2) {
        r = curr[src]; g = curr[src + bytesPerSample]; b = curr[src + bytesPerSample * 2]
      } else if (colorType === 3) {
        const idx = curr[src]
        if (!palette || idx * 3 + 2 >= palette.length) throw new Error('EPS PNG 调色板数据缺失')
        r = palette[idx * 3]; g = palette[idx * 3 + 1]; b = palette[idx * 3 + 2]
        if (trns && idx < trns.length) a = trns[idx] / 255
      } else if (colorType === 4) {
        r = g = b = curr[src]
        a = curr[src + bytesPerSample] / 255
      } else {
        r = curr[src]; g = curr[src + bytesPerSample]; b = curr[src + bytesPerSample * 2]
        a = curr[src + bytesPerSample * 3] / 255
      }
      const effectiveAlpha = a * opacity
      rgb[dst] = blendWhite(r, effectiveAlpha)
      rgb[dst + 1] = blendWhite(g, effectiveAlpha)
      rgb[dst + 2] = blendWhite(b, effectiveAlpha)
    }
    prev.set(curr)
  }
  return { width, height, rgb }
}

function parseJpegHeader(bytes: Uint8Array): { width: number; height: number; components: number } {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) {
    throw new Error('EPS 无法解码无效的 JPEG 图像数据')
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let offset = 2
  while (offset + 4 <= bytes.length) {
    if (bytes[offset] !== 0xff) { offset++; continue }
    while (offset < bytes.length && bytes[offset] === 0xff) offset++
    if (offset >= bytes.length) break
    const marker = bytes[offset++]
    if (marker === 0xd9 || marker === 0xda) break
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue
    if (offset + 2 > bytes.length) break
    const length = view.getUint16(offset, false)
    if (length < 2 || offset + length > bytes.length) break
    const isSof = (marker >= 0xc0 && marker <= 0xc3) || (marker >= 0xc5 && marker <= 0xc7) ||
      (marker >= 0xc9 && marker <= 0xcb) || (marker >= 0xcd && marker <= 0xcf)
    if (isSof && length >= 8) {
      const height = view.getUint16(offset + 3, false)
      const width = view.getUint16(offset + 5, false)
      const components = bytes[offset + 7]
      if (width > 0 && height > 0 && [1, 3, 4].includes(components)) {
        return { width, height, components }
      }
    }
    offset += length
  }
  throw new Error('EPS 无法读取 JPEG 图像尺寸头')
}

function fitAspectRect(
  x: number,
  y: number,
  width: number,
  height: number,
  imgWidth: number,
  imgHeight: number,
  preserveAspectRatio: string | null,
): { drawX: number; drawY: number; drawW: number; drawH: number; clipBox: boolean } {
  const tokens = (preserveAspectRatio ?? 'xMidYMid meet').trim().split(/\s+/).filter(Boolean)
  const align = tokens[0] === 'defer' ? (tokens[1] ?? 'xMidYMid') : (tokens[0] ?? 'xMidYMid')
  const meetOrSlice = tokens[0] === 'defer' ? (tokens[2] ?? 'meet') : (tokens[1] ?? 'meet')
  if (align === 'none') return { drawX: x, drawY: y, drawW: width, drawH: height, clipBox: false }
  const scaleX = width / imgWidth
  const scaleY = height / imgHeight
  const scale = meetOrSlice === 'slice' ? Math.max(scaleX, scaleY) : Math.min(scaleX, scaleY)
  const drawW = imgWidth * scale
  const drawH = imgHeight * scale
  const alignX = align.startsWith('xMin') ? 0 : align.startsWith('xMax') ? 1 : 0.5
  const alignY = align.endsWith('YMin') ? 0 : align.endsWith('YMax') ? 1 : 0.5
  return {
    drawX: x + (width - drawW) * alignX,
    drawY: y + (height - drawH) * alignY,
    drawW,
    drawH,
    clipBox: meetOrSlice === 'slice',
  }
}

class EpsBuilder {
  private readonly ids = new Map<string, XmlNode>()
  private depth = 0
  usesDisplayP3 = false
  usesLevel3 = false

  constructor(
    private readonly root: XmlNode,
    private readonly viewBoxWidth: number,
    private readonly viewBoxHeight: number,
  ) {
    this.collectIds(root)
  }

  private collectIds(node: XmlNode) {
    const id = attr(node, 'id')
    if (id && !this.ids.has(id)) this.ids.set(id, node)
    const children = node.childNodes ?? []
    for (let index = 0; index < children.length; index++) this.collectIds(children[index])
  }

  private resolvedStyle(node: XmlNode, parent: InheritedStyle): InheritedStyle {
    return inheritStyle(node, parent)
  }

  private emitColor(rgb: Rgb, space: ColorSpaceTag): string {
    if (space === 'display-p3') {
      this.usesDisplayP3 = true
      return `FutureoxDisplayP3 setcolorspace\n${num(rgb[0])} ${num(rgb[1])} ${num(rgb[2])} setcolor\n`
    }
    return `${num(rgb[0])} ${num(rgb[1])} ${num(rgb[2])} setrgbcolor\n`
  }

  private emitGradientShading(gradient: ResolvedGradient, paintOpacity: number, bounds: Bounds | undefined): string {
    const useP3 = gradient.stops.some(stop => stop.space === 'display-p3')
    const stops = gradient.stops.map(stop => {
      const alpha = clampChannel(stop.alpha * paintOpacity)
      const rgbInSpace = useP3 && stop.space === 'srgb'
        ? convertEncoded(stop.rgb, 'srgb', 'display-p3').map(clampChannel) as Rgb
        : stop.rgb
      return { offset: stop.offset, rgb: applyOpacityMatte(rgbInSpace, alpha), alpha }
    })
    if (stops.every(stop => stop.alpha <= 0)) return ''
    const space: ColorSpaceTag = useP3 ? 'display-p3' : 'srgb'
    if (useP3) this.usesDisplayP3 = true
    const degenerate = gradient.kind === 'linear'
      ? Math.hypot(gradient.x2 - gradient.x1, gradient.y2 - gradient.y1) < 1e-9
      : gradient.r <= 1e-9 && gradient.fr <= 1e-9
    if (stops.length === 1 || degenerate) {
      return `${this.emitColor(stops[stops.length - 1].rgb, space)}clippath fill\n`
    }
    // Pad stops to cover [0, 1] per SVG pad spread semantics.
    const padded: { offset: number; rgb: Rgb }[] = stops.map(stop => ({ offset: stop.offset, rgb: stop.rgb }))
    if (padded[0].offset > 0) padded.unshift({ offset: 0, rgb: padded[0].rgb })
    if (padded[padded.length - 1].offset < 1) padded.push({ offset: 1, rgb: padded[padded.length - 1].rgb })
    // Collapse coincident endpoints and ensure strictly increasing Bounds for /FunctionType 3.
    const segments: { start: number; end: number; c0: Rgb; c1: Rgb }[] = []
    for (let i = 0; i < padded.length - 1; i++) {
      const s0 = padded[i], s1 = padded[i + 1]
      if (s1.offset - s0.offset < 1e-6) continue
      segments.push({ start: s0.offset, end: s1.offset, c0: s0.rgb, c1: s1.rgb })
    }
    if (!segments.length) {
      return `${this.emitColor(stops[stops.length - 1].rgb, space)}clippath fill\n`
    }
    this.usesLevel3 = true
    const fnFor = (c0: Rgb, c1: Rgb) =>
      `<< /FunctionType 2 /Domain [0 1] /C0 [${c0.map(num).join(' ')}] /C1 [${c1.map(num).join(' ')}] /N 1 >>`
    const fnDict = segments.length === 1
      ? fnFor(segments[0].c0, segments[0].c1)
      : [
          '<< /FunctionType 3 /Domain [0 1]',
          `  /Functions [ ${segments.map(seg => fnFor(seg.c0, seg.c1)).join(' ')} ]`,
          `  /Bounds [ ${segments.slice(0, -1).map(seg => num(seg.end)).join(' ')} ]`,
          `  /Encode [ ${segments.map(() => '0 1').join(' ')} ]`,
          '>>',
        ].join('\n')
    const bboxMatrix: SvgMatrix | undefined = gradient.units === 'objectBoundingBox' && bounds
      ? [
          bounds.width > 1e-6 ? bounds.width : 1,
          0,
          0,
          bounds.height > 1e-6 ? bounds.height : 1,
          bounds.x,
          bounds.y,
        ]
      : undefined
    const gradMatrix = bboxMatrix ? multiply(bboxMatrix, gradient.transform) : gradient.transform
    if (!invert(gradMatrix)) {
      return `${this.emitColor(stops[stops.length - 1].rgb, space)}clippath fill\n`
    }
    const colorSpaceToken = useP3 ? 'FutureoxDisplayP3' : '/DeviceRGB'
    const shadingType = gradient.kind === 'linear' ? 2 : 3
    const coords = gradient.kind === 'linear'
      ? [gradient.x1, gradient.y1, gradient.x2, gradient.y2]
      : [gradient.fx, gradient.fy, gradient.fr, gradient.cx, gradient.cy, gradient.r]
    return [
      psiConcat(gradMatrix),
      `<< /ShadingType ${shadingType} /ColorSpace ${colorSpaceToken}`,
      `  /Coords [${coords.map(num).join(' ')}]`,
      '  /Extend [true true]',
      `  /Function ${fnDict}`,
      '>> shfill\n',
    ].filter(Boolean).join('\n')
  }

  private paintWithPath(path: string, fill: Paint, stroke: Paint, style: InheritedStyle, bounds: Bounds | undefined): string {
    if (!path) return ''
    let out = ''
    const fillOpacity = clampChannel(style.opacity * style.fillOpacity)
    if (fill.kind === 'solid' && fillOpacity > 0) {
      const alpha = clampChannel(fillOpacity * fill.alpha)
      if (alpha > 0) {
        out += 'gsave\n'
        out += this.emitColor(applyOpacityMatte(fill.rgb, alpha), fill.space)
        out += path
        out += style.fillRule === 'evenodd' ? 'eofill\n' : 'fill\n'
        out += 'grestore\n'
      }
    } else if (fill.kind === 'gradient' && fillOpacity > 0) {
      const shading = this.emitGradientShading(fill.gradient, fillOpacity, bounds)
      if (shading) {
        out += 'gsave\n'
        out += path
        out += style.fillRule === 'evenodd' ? 'eoclip\nnewpath\n' : 'clip\nnewpath\n'
        out += shading
        out += 'grestore\n'
      }
    }
    const strokeOpacity = clampChannel(style.opacity * style.strokeOpacity)
    if (stroke.kind === 'solid' && strokeOpacity > 0 && style.strokeWidth > 0) {
      const alpha = clampChannel(strokeOpacity * stroke.alpha)
      if (alpha > 0) {
        out += 'gsave\n'
        out += this.emitColor(applyOpacityMatte(stroke.rgb, alpha), stroke.space)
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
    } else if (stroke.kind === 'gradient' && strokeOpacity > 0 && style.strokeWidth > 0) {
      const shading = this.emitGradientShading(stroke.gradient, strokeOpacity, bounds)
      if (shading) {
        out += 'gsave\n'
        out += `${num(style.strokeWidth)} setlinewidth\n`
        out += `${psiCap(style.strokeLinecap)} setlinecap\n`
        out += `${psiJoin(style.strokeLinejoin)} setlinejoin\n`
        out += `${num(style.strokeMiterlimit)} setmiterlimit\n`
        const dashes = numbers(style.strokeDasharray)
        if (dashes.length) out += `[${dashes.map(num).join(' ')}] ${num(style.strokeDashoffset)} setdash\n`
        out += path
        out += 'strokepath\nclip\nnewpath\n'
        out += shading
        out += 'grestore\n'
      }
    }
    return out
  }

  private clip(_node: XmlNode, clipRef: string | null, style: InheritedStyle, out: string[]): boolean {
    if (!clipRef) return false
    const match = /^url\(\s*['"]?#([^)'"\s]+)['"]?\s*\)/i.exec(clipRef.trim())
    if (!match) return false
    const target = this.ids.get(match[1])
    if (!target) return false
    const children = target.childNodes ?? []
    const pieces: string[] = []
    let evenOdd = (prop(target, 'clip-rule') ?? '').toLowerCase() === 'evenodd'
    for (let index = 0; index < children.length; index++) {
      const child = children[index]
      if (isDisplayNone(child)) continue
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
    if (isDisplayNone(node)) return ''
    const tag = tagOf(node)
    if (tag === 'use') {
      const href = hrefOf(node)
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

  private renderImage(node: XmlNode, inherited: InheritedStyle, out: string[]) {
    const style = this.resolvedStyle(node, inherited)
    if (isHiddenVisibility(style.visibility) || style.opacity <= 0) return
    const x = parseFloat(attr(node, 'x') ?? '0') || 0
    const y = parseFloat(attr(node, 'y') ?? '0') || 0
    const width = parseFloat(attr(node, 'width') ?? '0') || 0
    const height = parseFloat(attr(node, 'height') ?? '0') || 0
    if (!(width > 0) || !(height > 0)) return
    const href = hrefOf(node)?.trim()
    if (!href) throw new Error('EPS 无法导出缺少数据引用的 <image> 图层，请嵌入 PNG/JPEG 或导出 PDF/PNG')
    const dataMatch = /^data:image\/(png|jpe?g);base64,([\s\S]+)$/i.exec(href)
    if (!dataMatch) {
      throw new Error('EPS 仅支持内嵌 PNG 或 JPEG <image> 数据；检测到外部或不支持的图像格式，请导出 PDF 或 PNG')
    }
    const format = dataMatch[1].toLowerCase()
    let rawBytes: Uint8Array
    try {
      rawBytes = base64ToBytes(dataMatch[2].replace(/\s+/g, ''))
    } catch {
      throw new Error('EPS 无法解码 <image> Base64 数据')
    }
    const transform = parseTransform(attr(node, 'transform'))
    const clipRef = attr(node, 'clip-path') ?? styleAttr(node, 'clip-path') ?? null
    const aspect = attr(node, 'preserveAspectRatio')
    if (format === 'png') {
      const decoded = decodePngToRgb(rawBytes, style.opacity)
      const rect = fitAspectRect(x, y, width, height, decoded.width, decoded.height, aspect)
      out.push('gsave\n')
      out.push(psiConcat(transform))
      if (clipRef) this.clip(node, clipRef, style, out)
      if (rect.clipBox) {
        out.push(pathCommands(roundedRectPath(x, y, width, height, 0, 0)), 'clip\nnewpath\n')
      }
      out.push(psiConcat([rect.drawW, 0, 0, rect.drawH, rect.drawX, rect.drawY]))
      out.push('/DeviceRGB setcolorspace\n')
      out.push(
        `<< /ImageType 1 /Width ${decoded.width} /Height ${decoded.height} /BitsPerComponent 8 ` +
        `/Decode [0 1 0 1 0 1] /ImageMatrix [${decoded.width} 0 0 ${decoded.height} 0 0] ` +
        '/DataSource currentfile /ASCIIHexDecode filter >> image\n',
      )
      out.push(wrapHexStream(decoded.rgb))
      out.push('grestore\n')
      return
    }
    if (style.opacity < 1 - 1e-6) {
      throw new Error('EPS 暂不支持半透明 JPEG <image>（无原生 Alpha 通道），请转为 PNG 或导出 PDF/PNG')
    }
    const jpeg = parseJpegHeader(rawBytes)
    const rect = fitAspectRect(x, y, width, height, jpeg.width, jpeg.height, aspect)
    const colorSpace = jpeg.components === 1 ? '/DeviceGray' : jpeg.components === 4 ? '/DeviceCMYK' : '/DeviceRGB'
    const decode = jpeg.components === 1 ? '[0 1]' : jpeg.components === 4 ? '[0 1 0 1 0 1 0 1]' : '[0 1 0 1 0 1]'
    out.push('gsave\n')
    out.push(psiConcat(transform))
    if (clipRef) this.clip(node, clipRef, style, out)
    if (rect.clipBox) {
      out.push(pathCommands(roundedRectPath(x, y, width, height, 0, 0)), 'clip\nnewpath\n')
    }
    out.push(psiConcat([rect.drawW, 0, 0, rect.drawH, rect.drawX, rect.drawY]))
    out.push(`${colorSpace} setcolorspace\n`)
    out.push(
      `<< /ImageType 1 /Width ${jpeg.width} /Height ${jpeg.height} /BitsPerComponent 8 ` +
      `/Decode ${decode} /ImageMatrix [${jpeg.width} 0 0 ${jpeg.height} 0 0] ` +
      '/DataSource currentfile /ASCIIHexDecode filter /DCTDecode filter >> image\n',
    )
    out.push(wrapHexStream(rawBytes))
    out.push('grestore\n')
  }

  private render(node: XmlNode, inherited: InheritedStyle, out: string[]) {
    if (this.depth > 80) return
    const tag = tagOf(node)
    if (!tag || tag === 'defs' || tag === 'title' || tag === 'desc' || tag === 'metadata' || tag === 'style' || tag === 'clipPath' || tag === 'clippath' || tag === 'mask' || tag === 'filter' || tag === 'pattern') return
    if (isDisplayNone(node)) return
    if (tag === 'svg' || tag === 'g' || tag === 'a') {
      const style = this.resolvedStyle(node, inherited)
      if (style.opacity <= 0) return
      const childOut: string[] = []
      const children = node.childNodes ?? []
      for (let index = 0; index < children.length; index++) {
        if (children[index].nodeType === 3) continue
        this.render(children[index], style, childOut)
      }
      if (!childOut.length) return
      const transform = parseTransform(attr(node, 'transform'))
      const clipRef = attr(node, 'clip-path') ?? styleAttr(node, 'clip-path') ?? null
      out.push('gsave\n')
      out.push(psiConcat(transform))
      if (clipRef) this.clip(node, clipRef, style, out)
      out.push(...childOut)
      out.push('grestore\n')
      return
    }
    if (tag === 'use') {
      const href = hrefOf(node)
      const id = href?.startsWith('#') ? href.slice(1) : undefined
      const target = id ? this.ids.get(id) : undefined
      if (!target || isDisplayNone(target)) return
      const style = this.resolvedStyle(node, inherited)
      if (style.opacity <= 0) return
      const childOut: string[] = []
      this.depth++
      try {
        this.render(target, style, childOut)
      } finally {
        this.depth--
      }
      if (!childOut.length) return
      const transform = multiply(
        parseTransform(attr(node, 'transform')),
        [1, 0, 0, 1, parseFloat(attr(node, 'x') ?? '0') || 0, parseFloat(attr(node, 'y') ?? '0') || 0],
      )
      out.push('gsave\n')
      out.push(psiConcat(transform))
      out.push(...childOut)
      out.push('grestore\n')
      return
    }
    if (tag === 'text') {
      this.renderText(node, inherited, out)
      return
    }
    if (tag === 'image') {
      this.renderImage(node, inherited, out)
      return
    }
    const path = shapePath(node, tag)
    if (!path) return
    const style = this.resolvedStyle(node, inherited)
    if (isHiddenVisibility(style.visibility) || style.opacity <= 0) return
    const transform = parseTransform(attr(node, 'transform'))
    const clipRef = attr(node, 'clip-path') ?? styleAttr(node, 'clip-path') ?? null
    const fill = resolvePaint(style.fill, this.ids, style.color, this.viewBoxWidth, this.viewBoxHeight)
    const stroke = resolvePaint(style.stroke, this.ids, style.color, this.viewBoxWidth, this.viewBoxHeight)
    const painted = this.paintWithPath(path, fill, stroke, style, shapeBounds(node, tag))
    if (!painted) return
    out.push('gsave\n')
    out.push(psiConcat(transform))
    if (clipRef) this.clip(node, clipRef, style, out)
    out.push(painted)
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

  private collectTextSegments(
    node: XmlNode,
    style: InheritedStyle,
    pending: { x?: number; y?: number; dx: number; dy: number },
    out: TextSegment[],
  ) {
    const children = node.childNodes ?? []
    for (let index = 0; index < children.length; index++) {
      const child = children[index]
      if (child.nodeType === 3 || child.nodeType === 4) {
        const raw = child.textContent ?? ''
        if (!raw) continue
        // Skip indentation-only whitespace between XML elements (contains newline and no visible characters).
        if (/[\r\n]/.test(raw) && !raw.trim()) continue
        const normalized = raw.replace(/[\r\n]+/g, ' ')
        out.push({
          text: normalized,
          style,
          x: pending.x,
          y: pending.y,
          dx: pending.dx,
          dy: pending.dy,
        })
        pending.x = undefined
        pending.y = undefined
        pending.dx = 0
        pending.dy = 0
        continue
      }
      const childTag = tagOf(child)
      if (childTag !== 'tspan' && childTag !== 'a') continue
      if (isDisplayNone(child)) continue
      const spanStyle = this.resolvedStyle(child, style)
      const xAttr = attr(child, 'x')
      const yAttr = attr(child, 'y')
      const dxAttr = attr(child, 'dx')
      const dyAttr = attr(child, 'dy')
      const nextPending = {
        x: xAttr !== null && Number.isFinite(parseFloat(xAttr)) ? parseFloat(xAttr) : pending.x,
        y: yAttr !== null && Number.isFinite(parseFloat(yAttr)) ? parseFloat(yAttr) : pending.y,
        dx: pending.dx + (dxAttr !== null && Number.isFinite(parseFloat(dxAttr)) ? parseFloat(dxAttr) : 0),
        dy: pending.dy + (dyAttr !== null && Number.isFinite(parseFloat(dyAttr)) ? parseFloat(dyAttr) : 0),
      }
      const beforeCount = out.length
      this.collectTextSegments(child, spanStyle, nextPending, out)
      if (out.length > beforeCount) {
        pending.x = undefined
        pending.y = undefined
        pending.dx = 0
        pending.dy = 0
      }
    }
  }

  private renderText(node: XmlNode, inherited: InheritedStyle, out: string[]) {
    if (isDisplayNone(node)) return
    const style = this.resolvedStyle(node, inherited)
    if (style.opacity <= 0) return
    const rootX = parseFloat(attr(node, 'x') ?? '0') || 0
    const rootY = parseFloat(attr(node, 'y') ?? '0') || 0
    const rootDx = parseFloat(attr(node, 'dx') ?? '0') || 0
    const rootDy = parseFloat(attr(node, 'dy') ?? '0') || 0
    const segments: TextSegment[] = []
    this.collectTextSegments(node, style, { x: rootX, y: rootY, dx: rootDx, dy: rootDy }, segments)
    if (!segments.length) return

    const transform = parseTransform(attr(node, 'transform'))
    const clipRef = attr(node, 'clip-path') ?? styleAttr(node, 'clip-path') ?? null
    const commands: string[] = []
    let currentFontSize = -1
    let currentColorKey = ''
    let positioned = false
    let cursorX = rootX
    let cursorY = rootY

    for (const seg of segments) {
      if (seg.x !== undefined) cursorX = seg.x
      if (seg.y !== undefined) cursorY = seg.y
      cursorX += seg.dx
      cursorY += seg.dy
      if (isHiddenVisibility(seg.style.visibility) || seg.style.opacity <= 0 || seg.style.fillOpacity <= 0) continue
      const fill = resolvePaint(seg.style.fill, this.ids, seg.style.color, this.viewBoxWidth, this.viewBoxHeight)
      if (fill.kind === 'none') continue
      const fillOpacity = clampChannel(seg.style.opacity * seg.style.fillOpacity)
      let colorRgb: Rgb
      let colorSpace: ColorSpaceTag
      if (fill.kind === 'solid') {
        const alpha = clampChannel(fillOpacity * fill.alpha)
        if (alpha <= 0) continue
        colorRgb = applyOpacityMatte(fill.rgb, alpha)
        colorSpace = fill.space
      } else {
        const stop0 = fill.gradient.stops[0]
        const alpha = clampChannel(fillOpacity * stop0.alpha)
        if (alpha <= 0) continue
        colorRgb = applyOpacityMatte(stop0.rgb, alpha)
        colorSpace = stop0.space
      }
      const colorKey = `${colorSpace}:${colorRgb.map(num).join(',')}`
      if (colorKey !== currentColorKey) {
        commands.push(this.emitColor(colorRgb, colorSpace))
        currentColorKey = colorKey
      }
      const segFontSize = seg.style.fontSize
      const textAnchor = seg.style.textAnchor.toLowerCase()
      if (/[^\x20-\x7e]/.test(seg.text)) {
        commands.push(this.outlineTextLine(seg.text, segFontSize, cursorX, cursorY, textAnchor))
        positioned = false
        continue
      }
      if (segFontSize !== currentFontSize) {
        // Root CTM flips Y (SVG +Y down -> PostScript +Y up); negate font Y scale so glyphs stand upright.
        commands.push(`/Helvetica findfont [${num(segFontSize)} 0 0 ${num(-segFontSize)} 0 0] makefont setfont\n`)
        currentFontSize = segFontSize
      }
      const escaped = psiTextLiteral(seg.text)
      const explicitBoth = seg.x !== undefined && seg.y !== undefined
      const needsAbsolute = !positioned || explicitBoth
      if (needsAbsolute) {
        const moveCmd = `${num(cursorX)} ${num(cursorY)} moveto`
        if (textAnchor === 'middle') {
          commands.push(`${moveCmd} (${escaped}) dup stringwidth pop -0.5 mul 0 rmoveto show\n`)
        } else if (textAnchor === 'end') {
          commands.push(`${moveCmd} (${escaped}) dup stringwidth pop neg 0 rmoveto show\n`)
        } else {
          commands.push(`${moveCmd} (${escaped}) show\n`)
        }
        positioned = true
      } else {
        if (seg.x !== undefined) commands.push(`currentpoint exch pop ${num(seg.x)} exch moveto\n`)
        else if (seg.y !== undefined) commands.push(`currentpoint pop ${num(seg.y)} moveto\n`)
        if (seg.dx !== 0 || seg.dy !== 0) commands.push(`${num(seg.dx)} ${num(seg.dy)} rmoveto\n`)
        commands.push(`(${escaped}) show\n`)
      }
    }
    if (!commands.length) return
    out.push('gsave\n')
    out.push(psiConcat(transform))
    if (clipRef) this.clip(node, clipRef, style, out)
    out.push(...commands)
    out.push('grestore\n')
  }

  body(): string {
    const out: string[] = []
    if (isDisplayNone(this.root)) return ''
    const style = this.resolvedStyle(this.root, DEFAULT_STYLE)
    if (style.opacity <= 0) return ''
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
  const builder = new EpsBuilder(root, vbWidth || width, vbHeight || height)
  const body = builder.body()
  const titleText = psiString(title || attr(root, 'aria-label') || 'Futureox Design')
  const prolog = ['/FutureoxEps 1 def']
  if (builder.usesDisplayP3) prolog.push(DISPLAY_P3_COLORSPACE_PROLOG)
  const lines = [
    '%!PS-Adobe-3.0 EPSF-3.0',
    '%%Creator: Futureox Design',
    `%%Title: (${titleText})`,
    `%%BoundingBox: 0 0 ${Math.ceil(width)} ${Math.ceil(height)}`,
    `%%HiResBoundingBox: 0 0 ${num(width)} ${num(height)}`,
    `%%LanguageLevel: ${builder.usesLevel3 ? 3 : 2}`,
    '%%Pages: 1',
    '%%EndComments',
    '%%BeginProlog',
    ...prolog,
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
