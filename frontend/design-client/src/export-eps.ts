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
type GradientSpreadMethod = 'pad' | 'repeat' | 'reflect'
type ResolvedGradient =
  | {
      kind: 'linear'
      units: 'objectBoundingBox' | 'userSpaceOnUse'
      spreadMethod: GradientSpreadMethod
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
      spreadMethod: GradientSpreadMethod
      transform: SvgMatrix
      cx: number
      cy: number
      r: number
      fx: number
      fy: number
      fr: number
      stops: GradientStop[]
    }
type ResolvedPattern = {
  units: 'objectBoundingBox' | 'userSpaceOnUse'
  contentUnits: 'objectBoundingBox' | 'userSpaceOnUse'
  transform: SvgMatrix
  x: number
  y: number
  width: number
  height: number
  viewBox: number[]
  preserveAspectRatio: string | null
  overflowVisible: boolean
  contentNode: XmlNode
}
type Paint =
  | { kind: 'none' }
  | { kind: 'solid'; rgb: Rgb; alpha: number; space: ColorSpaceTag }
  | { kind: 'gradient'; gradient: ResolvedGradient }
  | { kind: 'pattern'; pattern: ResolvedPattern }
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
  fontFamily: string
  fontWeight: number
  fontStyle: 'normal' | 'italic' | 'oblique'
  letterSpacing: number
  textDecoration: string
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

function isSingularMatrix(m: SvgMatrix): boolean {
  const det = m[0] * m[3] - m[1] * m[2]
  return !Number.isFinite(det) || Math.abs(det) <= 1e-12 || !m.every(Number.isFinite)
}

function invert(m: SvgMatrix): SvgMatrix | undefined {
  if (isSingularMatrix(m)) return undefined
  const det = m[0] * m[3] - m[1] * m[2]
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
    } else if (name === 'skewx' && args.length >= 1) {
      const rad = (args[0] * Math.PI) / 180
      const shear = Math.abs(Math.cos(rad)) < 1e-7 ? Number.NaN : Math.tan(rad)
      if (!Number.isFinite(shear) || Math.abs(shear) > 1e6) return [Number.NaN, 0, 0, Number.NaN, 0, 0]
      next = [1, 0, shear, 1, 0, 0]
    } else if (name === 'skewy' && args.length >= 1) {
      const rad = (args[0] * Math.PI) / 180
      const shear = Math.abs(Math.cos(rad)) < 1e-7 ? Number.NaN : Math.tan(rad)
      if (!Number.isFinite(shear) || Math.abs(shear) > 1e6) return [Number.NaN, 0, 0, Number.NaN, 0, 0]
      next = [1, shear, 0, 1, 0, 0]
    }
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

type CssSelectorPart = {
  tag?: string
  id?: string
  classes: string[]
  combinator: ' ' | '>' | null
}
type CssRule = {
  parts: CssSelectorPart[]
  specificity: [number, number, number]
  order: number
  declarations: { name: string; value: string; important: boolean }[]
}

function parseSimpleSelector(raw: string, combinator: ' ' | '>' | null): CssSelectorPart | undefined {
  const token = raw.trim()
  if (!token) return undefined
  if (token === '*') return { classes: [], combinator }
  let tag: string | undefined
  let id: string | undefined
  const classes: string[] = []
  let idx = 0
  const identRe = /^[A-Za-z_-][A-Za-z0-9_-]*/
  if (token[idx] !== '.' && token[idx] !== '#') {
    const m = identRe.exec(token.slice(idx))
    if (!m) return undefined
    tag = m[0].toLowerCase()
    idx += m[0].length
  }
  while (idx < token.length) {
    const ch = token[idx]
    if (ch !== '.' && ch !== '#') return undefined
    const m = identRe.exec(token.slice(idx + 1))
    if (!m) return undefined
    if (ch === '#') id = m[0]
    else classes.push(m[0])
    idx += 1 + m[0].length
  }
  return { ...(tag ? { tag } : {}), ...(id ? { id } : {}), classes, combinator }
}

function parseCssSelector(selector: string): { parts: CssSelectorPart[]; specificity: [number, number, number] } | undefined {
  const trimmed = selector.trim()
  if (!trimmed || /[:\[\]+~]/.test(trimmed)) return undefined
  const rawTokens = trimmed.replace(/\s*>\s*/g, ' > ').split(/\s+/).filter(Boolean)
  const parts: CssSelectorPart[] = []
  let nextCombinator: ' ' | '>' | null = null
  let ids = 0, cls = 0, tags = 0
  for (const tok of rawTokens) {
    if (tok === '>') {
      if (!parts.length || nextCombinator === '>') return undefined
      nextCombinator = '>'
      continue
    }
    const part = parseSimpleSelector(tok, parts.length ? (nextCombinator ?? ' ') : null)
    if (!part) return undefined
    if (part.id) ids++
    cls += part.classes.length
    if (part.tag) tags++
    parts.push(part)
    nextCombinator = null
  }
  if (!parts.length || nextCombinator === '>') return undefined
  return { parts, specificity: [ids, cls, tags] }
}

function parseSvgStyleRules(cssText: string, startOrder: number): CssRule[] {
  const cleaned = cssText.replace(/\/\*[\s\S]*?\*\//g, '')
  const rules: CssRule[] = []
  let order = startOrder
  let i = 0
  while (i < cleaned.length) {
    while (i < cleaned.length && /\s/.test(cleaned[i])) i++
    if (i >= cleaned.length) break
    if (cleaned[i] === '@') {
      while (i < cleaned.length && cleaned[i] !== '{' && cleaned[i] !== ';') i++
      if (cleaned[i] === ';') { i++; continue }
      if (cleaned[i] === '{') {
        let depth = 1
        i++
        while (i < cleaned.length && depth > 0) {
          if (cleaned[i] === '{') depth++
          else if (cleaned[i] === '}') depth--
          i++
        }
      }
      continue
    }
    const open = cleaned.indexOf('{', i)
    if (open < 0) break
    const close = cleaned.indexOf('}', open + 1)
    if (close < 0) break
    const selectorGroup = cleaned.slice(i, open).trim()
    const body = cleaned.slice(open + 1, close)
    i = close + 1
    const declarations: { name: string; value: string; important: boolean }[] = []
    for (const decl of body.split(';')) {
      const colon = decl.indexOf(':')
      if (colon < 0) continue
      const name = decl.slice(0, colon).trim().toLowerCase()
      const rawVal = decl.slice(colon + 1).trim()
      if (!name || !rawVal) continue
      const important = /\s*!important\s*$/i.test(rawVal)
      const value = rawVal.replace(/\s*!important\s*$/i, '').trim()
      if (value) declarations.push({ name, value, important })
    }
    if (!declarations.length) continue
    for (const sel of selectorGroup.split(',')) {
      const parsed = parseCssSelector(sel)
      if (!parsed) continue
      rules.push({ parts: parsed.parts, specificity: parsed.specificity, order: order++, declarations })
    }
  }
  return rules
}

function matchesSelectorPart(node: XmlNode, part: CssSelectorPart): boolean {
  if (part.tag && tagOf(node) !== part.tag) return false
  if (part.id && attr(node, 'id') !== part.id) return false
  if (part.classes.length) {
    const classList = (attr(node, 'class') ?? '').trim().split(/\s+/).filter(Boolean)
    if (!part.classes.every(c => classList.includes(c))) return false
  }
  return true
}

function matchesCssRule(node: XmlNode, ancestors: readonly XmlNode[], rule: CssRule): boolean {
  const { parts } = rule
  if (!matchesSelectorPart(node, parts[parts.length - 1])) return false
  let ancIdx = ancestors.length - 1
  for (let pIdx = parts.length - 2; pIdx >= 0; pIdx--) {
    const comb = parts[pIdx + 1].combinator
    if (comb === '>') {
      if (ancIdx < 0 || !matchesSelectorPart(ancestors[ancIdx], parts[pIdx])) return false
      ancIdx--
    } else {
      let found = false
      while (ancIdx >= 0) {
        if (matchesSelectorPart(ancestors[ancIdx], parts[pIdx])) {
          ancIdx--
          found = true
          break
        }
        ancIdx--
      }
      if (!found) return false
    }
  }
  return true
}

function resolveCssPropsForNode(node: XmlNode, ancestors: readonly XmlNode[], rules: readonly CssRule[]): Map<string, string> | undefined {
  if (!rules.length) return undefined
  const best = new Map<string, { value: string; important: boolean; spec: [number, number, number]; order: number }>()
  for (const rule of rules) {
    if (!matchesCssRule(node, ancestors, rule)) continue
    for (const decl of rule.declarations) {
      const prev = best.get(decl.name)
      const wins = !prev ||
        (decl.important !== prev.important ? decl.important
          : rule.specificity[0] !== prev.spec[0] ? rule.specificity[0] > prev.spec[0]
          : rule.specificity[1] !== prev.spec[1] ? rule.specificity[1] > prev.spec[1]
          : rule.specificity[2] !== prev.spec[2] ? rule.specificity[2] > prev.spec[2]
          : rule.order >= prev.order)
      if (wins) best.set(decl.name, { value: decl.value, important: decl.important, spec: rule.specificity, order: rule.order })
    }
  }
  if (!best.size) return undefined
  const out = new Map<string, string>()
  for (const [k, v] of best) out.set(k, v.value)
  return out
}

function prop(node: XmlNode, name: string, cssProps?: ReadonlyMap<string, string>): string | null {
  // Inline style overrides <style> CSS rules, which override SVG presentation attributes.
  const inline = styleAttr(node, name)
  if (inline !== undefined && inline !== '') return inline
  const fromCss = cssProps?.get(name)
  if (fromCss !== undefined && fromCss !== '') return fromCss
  const direct = attr(node, name)
  return direct !== null && direct !== '' ? direct : null
}

function isDisplayNone(node: XmlNode, cssProps?: ReadonlyMap<string, string>): boolean {
  return (prop(node, 'display', cssProps) ?? '').trim().toLowerCase() === 'none'
}

function isHiddenVisibility(visibility: string): boolean {
  return visibility === 'hidden' || visibility === 'collapse'
}

const INERT_MASK_OR_FILTER_VALUES = new Set(['none', 'inherit', 'initial', 'unset', 'revert'])
const INERT_BLEND_MODE_VALUES = new Set(['normal', 'inherit', 'initial', 'unset', 'revert'])

function isActiveCssProp(value: string | null | undefined, inert: ReadonlySet<string>): boolean {
  if (!value) return false
  const normalized = value.trim().toLowerCase()
  return normalized !== '' && !inert.has(normalized)
}

function assertSupportedCompositing(node: XmlNode, cssProps?: ReadonlyMap<string, string>): void {
  const unsupported: string[] = []
  const hasMask = [
    prop(node, 'mask', cssProps),
    prop(node, 'mask-image', cssProps),
    styleAttr(node, '-webkit-mask') ?? cssProps?.get('-webkit-mask'),
    styleAttr(node, '-webkit-mask-image') ?? cssProps?.get('-webkit-mask-image'),
  ].some(value => isActiveCssProp(value, INERT_MASK_OR_FILTER_VALUES))
  if (hasMask) {
    unsupported.push('SVG mask 蒙版')
  }
  const hasFilter = [
    prop(node, 'filter', cssProps),
    styleAttr(node, '-webkit-filter') ?? cssProps?.get('-webkit-filter'),
    styleAttr(node, 'backdrop-filter') ?? cssProps?.get('backdrop-filter'),
    styleAttr(node, '-webkit-backdrop-filter') ?? cssProps?.get('-webkit-backdrop-filter'),
  ].some(value => isActiveCssProp(value, INERT_MASK_OR_FILTER_VALUES))
  if (hasFilter) {
    unsupported.push('SVG filter 滤镜')
  }
  const blendVal = prop(node, 'mix-blend-mode', cssProps)
  if (isActiveCssProp(blendVal, INERT_BLEND_MODE_VALUES)) {
    unsupported.push('mix-blend-mode 混合模式')
  }
  if (unsupported.length) {
    throw new Error(`EPS 暂不支持无损导出 ${unsupported.join('、')}，请导出 PDF 或 PNG`)
  }
}

function clampChannel(value: number): number {
  return Math.max(0, Math.min(1, Number.isFinite(value) ? value : 0))
}

function parseAlphaChannel(part: string): number {
  const value = part.endsWith('%') ? Number(part.slice(0, -1)) / 100 : Number(part)
  return clampChannel(value)
}

function parseOptionalAlpha(raw: string | null | undefined): number | undefined {
  if (raw === null || raw === undefined) return undefined
  const trimmed = raw.trim()
  if (!trimmed || trimmed.toLowerCase() === 'inherit') return undefined
  const isPercent = trimmed.endsWith('%')
  const numeric = isPercent ? trimmed.slice(0, -1).trim() : trimmed
  if (!numeric || !Number.isFinite(Number(numeric))) return undefined
  return parseAlphaChannel(isPercent ? `${numeric}%` : numeric)
}

/** Parse CSS/SVG length into PostScript points (1 design unit / px = 1 pt;
 * physical print units convert via 72 pt/in). Percentages resolve against
 * `referenceSize` when present, or return undefined so root `<svg>` falls back
 * to its `viewBox`. */
function parseEpsLength(raw: string | null | undefined, referenceSize?: number): number | undefined {
  if (!raw) return undefined
  const trimmed = raw.trim()
  if (!trimmed) return undefined
  const match = /^([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?)\s*(%|px|pt|pc|in|cm|mm|q)?$/i.exec(trimmed)
  if (!match) return undefined
  const value = Number(match[1])
  if (!Number.isFinite(value)) return undefined
  const unit = (match[2] ?? '').toLowerCase()
  switch (unit) {
    case '':
    case 'px':
    case 'pt':
      return value
    case 'pc':
      return value * 12
    case 'in':
      return value * 72
    case 'cm':
      return value * (72 / 2.54)
    case 'mm':
      return value * (72 / 25.4)
    case 'q':
      return value * (72 / 101.6)
    case '%':
      return referenceSize !== undefined && Number.isFinite(referenceSize) && referenceSize > 0
        ? (value / 100) * referenceSize
        : undefined
    default:
      return undefined
  }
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
      const stopOpacity = parseOptionalAlpha(prop(child, 'stop-opacity')) ?? 1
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
  const spreadRaw = (chainAttr('spreadMethod') ?? 'pad').trim().toLowerCase()
  const spreadMethod: GradientSpreadMethod =
    spreadRaw === 'repeat' || spreadRaw === 'reflect' ? spreadRaw : 'pad'
  const transform = parseTransform(chainAttr('gradientTransform'))
  if (tag === 'lineargradient') {
    const x1 = parseGradientCoord(chainAttr('x1'), 0, units, viewBoxWidth)
    const y1 = parseGradientCoord(chainAttr('y1'), 0, units, viewBoxHeight)
    const x2 = parseGradientCoord(chainAttr('x2'), units === 'objectBoundingBox' ? 1 : viewBoxWidth, units, viewBoxWidth)
    const y2 = parseGradientCoord(chainAttr('y2'), 0, units, viewBoxHeight)
    return { kind: 'linear', units, spreadMethod, transform, x1, y1, x2, y2, stops }
  }
  const diag = Math.hypot(viewBoxWidth, viewBoxHeight) / Math.SQRT2
  const cx = parseGradientCoord(chainAttr('cx'), units === 'objectBoundingBox' ? 0.5 : viewBoxWidth / 2, units, viewBoxWidth)
  const cy = parseGradientCoord(chainAttr('cy'), units === 'objectBoundingBox' ? 0.5 : viewBoxHeight / 2, units, viewBoxHeight)
  const r = Math.max(0, parseGradientCoord(chainAttr('r'), units === 'objectBoundingBox' ? 0.5 : diag / 2, units, diag))
  const fx = parseGradientCoord(chainAttr('fx'), cx, units, viewBoxWidth)
  const fy = parseGradientCoord(chainAttr('fy'), cy, units, viewBoxHeight)
  const fr = Math.max(0, parseGradientCoord(chainAttr('fr'), 0, units, diag))
  return { kind: 'radial', units, spreadMethod, transform, cx, cy, r, fx, fy, fr, stops }
}

function resolvePattern(
  target: XmlNode,
  ids: Map<string, XmlNode>,
  viewBoxWidth: number,
  viewBoxHeight: number,
): ResolvedPattern | undefined {
  if (tagOf(target) !== 'pattern') return undefined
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
  let contentNode: XmlNode | undefined
  for (const item of chain) {
    const children = item.childNodes ?? []
    for (let i = 0; i < children.length; i++) {
      if (children[i].nodeType !== 3 && tagOf(children[i])) {
        contentNode = item
        break
      }
    }
    if (contentNode) break
  }
  if (!contentNode) return undefined
  const units: 'objectBoundingBox' | 'userSpaceOnUse' =
    chainAttr('patternUnits') === 'userSpaceOnUse' ? 'userSpaceOnUse' : 'objectBoundingBox'
  const contentUnits: 'objectBoundingBox' | 'userSpaceOnUse' =
    chainAttr('patternContentUnits') === 'objectBoundingBox' ? 'objectBoundingBox' : 'userSpaceOnUse'
  const x = parseGradientCoord(chainAttr('x'), 0, units, viewBoxWidth)
  const y = parseGradientCoord(chainAttr('y'), 0, units, viewBoxHeight)
  const width = parseGradientCoord(chainAttr('width'), 0, units, viewBoxWidth)
  const height = parseGradientCoord(chainAttr('height'), 0, units, viewBoxHeight)
  if (!(width > 0) || !(height > 0)) return undefined
  const transform = parseTransform(chainAttr('patternTransform'))
  const viewBox = numbers(chainAttr('viewBox'))
  const preserveAspectRatio = chainAttr('preserveAspectRatio') ?? null
  const overflowVisible = (prop(target, 'overflow') ?? '').trim().toLowerCase() === 'visible'
  return { units, contentUnits, transform, x, y, width, height, viewBox, preserveAspectRatio, overflowVisible, contentNode }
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
      const pattern = resolvePattern(target, ids, viewBoxWidth, viewBoxHeight)
      if (pattern) return { kind: 'pattern', pattern }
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
  fontFamily: 'Helvetica, Arial, sans-serif',
  fontWeight: 400,
  fontStyle: 'normal',
  letterSpacing: 0,
  textDecoration: 'none',
  textAnchor: 'start',
}

function parseFontWeight(raw: string | null, parentWeight: number): number {
  if (raw === null) return parentWeight
  const trimmed = raw.trim().toLowerCase()
  if (!trimmed || trimmed === 'inherit') return parentWeight
  if (trimmed === 'normal') return 400
  if (trimmed === 'bold') return 700
  if (trimmed === 'bolder') return Math.min(900, parentWeight + 200)
  if (trimmed === 'lighter') return Math.max(100, parentWeight - 200)
  const numeric = Number(trimmed)
  return Number.isFinite(numeric) && numeric >= 1 && numeric <= 1000 ? numeric : parentWeight
}

function parseFontStyle(raw: string | null, parentStyle: 'normal' | 'italic' | 'oblique'): 'normal' | 'italic' | 'oblique' {
  if (raw === null) return parentStyle
  const trimmed = raw.trim().toLowerCase()
  if (!trimmed || trimmed === 'inherit') return parentStyle
  if (trimmed === 'italic') return 'italic'
  if (trimmed.startsWith('oblique')) return 'oblique'
  if (trimmed === 'normal') return 'normal'
  return parentStyle
}

function parseLetterSpacing(raw: string | null, parentSpacing: number): number {
  if (raw === null) return parentSpacing
  const trimmed = raw.trim().toLowerCase()
  if (!trimmed || trimmed === 'inherit') return parentSpacing
  if (trimmed === 'normal') return 0
  const parsed = parseFloat(trimmed)
  return Number.isFinite(parsed) ? parsed : parentSpacing
}

function resolvePostScriptFont(style: InheritedStyle): string {
  const families = style.fontFamily
    .split(',')
    .map(part => part.trim().replace(/^['"]|['"]$/g, '').toLowerCase())
    .filter(Boolean)
  let base: 'Helvetica' | 'Times' | 'Courier' = 'Helvetica'
  for (const family of families) {
    if (
      family === 'monospace' ||
      family.includes('courier') ||
      family.includes('consolas') ||
      family.includes('monaco') ||
      family.includes('menlo') ||
      family.includes('mono')
    ) {
      base = 'Courier'
      break
    }
    if (
      family === 'sans-serif' ||
      family.includes('sans') ||
      family.includes('helvetica') ||
      family.includes('arial') ||
      family.includes('inter') ||
      family.includes('roboto') ||
      family.includes('system-ui')
    ) {
      base = 'Helvetica'
      break
    }
    if (
      family === 'serif' ||
      family.includes('georgia') ||
      family.includes('times') ||
      family.includes('garamond') ||
      family.includes('palatino') ||
      family.includes('baskerville') ||
      family.includes('cambria') ||
      family.includes('didot') ||
      family.includes('bodoni') ||
      family.includes('charter') ||
      family.includes('serif')
    ) {
      base = 'Times'
      break
    }
  }
  const bold = style.fontWeight >= 600
  const italic = style.fontStyle === 'italic' || style.fontStyle === 'oblique'
  if (base === 'Times') {
    if (bold && italic) return 'Times-BoldItalic'
    if (bold) return 'Times-Bold'
    if (italic) return 'Times-Italic'
    return 'Times-Roman'
  }
  if (base === 'Courier') {
    if (bold && italic) return 'Courier-BoldOblique'
    if (bold) return 'Courier-Bold'
    if (italic) return 'Courier-Oblique'
    return 'Courier'
  }
  if (bold && italic) return 'Helvetica-BoldOblique'
  if (bold) return 'Helvetica-Bold'
  if (italic) return 'Helvetica-Oblique'
  return 'Helvetica'
}

function inheritProp(value: string | null, parentValue: string): string {
  if (value === null) return parentValue
  return value.trim().toLowerCase() === 'inherit' ? parentValue : value
}

function inheritStyle(node: XmlNode, parent: InheritedStyle, cssProps?: ReadonlyMap<string, string>): InheritedStyle {
  const fill = prop(node, 'fill', cssProps)
  const stroke = prop(node, 'stroke', cssProps)
  const color = prop(node, 'color', cssProps)
  const visibility = prop(node, 'visibility', cssProps)
  const fillRule = prop(node, 'fill-rule', cssProps)
  const fillOpacity = prop(node, 'fill-opacity', cssProps)
  const strokeOpacity = prop(node, 'stroke-opacity', cssProps)
  const strokeWidth = prop(node, 'stroke-width', cssProps)
  const strokeLinecap = prop(node, 'stroke-linecap', cssProps)
  const strokeLinejoin = prop(node, 'stroke-linejoin', cssProps)
  const strokeMiterlimit = prop(node, 'stroke-miterlimit', cssProps)
  const strokeDasharray = prop(node, 'stroke-dasharray', cssProps)
  const strokeDashoffset = prop(node, 'stroke-dashoffset', cssProps)
  const opacity = prop(node, 'opacity', cssProps)
  const fontSize = prop(node, 'font-size', cssProps)
  const fontFamily = prop(node, 'font-family', cssProps)
  const fontWeight = prop(node, 'font-weight', cssProps)
  const fontStyle = prop(node, 'font-style', cssProps)
  const letterSpacing = prop(node, 'letter-spacing', cssProps)
  const textDecoration = prop(node, 'text-decoration', cssProps)
  const textAnchor = prop(node, 'text-anchor', cssProps)
  const nextColor = color !== null && !['inherit', 'currentcolor'].includes(color.trim().toLowerCase()) ? color : parent.color
  const parsedFillOpacity = parseOptionalAlpha(fillOpacity)
  const parsedStrokeOpacity = parseOptionalAlpha(strokeOpacity)
  const parsedOpacity = parseOptionalAlpha(opacity)
  return {
    fill: inheritProp(fill, parent.fill),
    stroke: inheritProp(stroke, parent.stroke),
    color: nextColor,
    visibility: inheritProp(visibility, parent.visibility).trim().toLowerCase(),
    fillRule: inheritProp(fillRule, parent.fillRule),
    fillOpacity: parsedFillOpacity ?? parent.fillOpacity,
    strokeOpacity: parsedStrokeOpacity ?? parent.strokeOpacity,
    strokeWidth: strokeWidth !== null && Number.isFinite(parseFloat(strokeWidth)) ? parseFloat(strokeWidth) : parent.strokeWidth,
    strokeLinecap: inheritProp(strokeLinecap, parent.strokeLinecap),
    strokeLinejoin: inheritProp(strokeLinejoin, parent.strokeLinejoin),
    strokeMiterlimit: strokeMiterlimit !== null && Number.isFinite(Number(strokeMiterlimit)) ? Number(strokeMiterlimit) : parent.strokeMiterlimit,
    strokeDasharray: inheritProp(strokeDasharray, parent.strokeDasharray),
    strokeDashoffset: strokeDashoffset !== null && Number.isFinite(Number(strokeDashoffset)) ? Number(strokeDashoffset) : parent.strokeDashoffset,
    opacity: parsedOpacity !== undefined ? clampChannel(parent.opacity * parsedOpacity) : parent.opacity,
    fontSize: fontSize !== null && Number.isFinite(parseFloat(fontSize)) && parseFloat(fontSize) > 0 ? parseFloat(fontSize) : parent.fontSize,
    fontFamily: inheritProp(fontFamily, parent.fontFamily),
    fontWeight: parseFontWeight(fontWeight, parent.fontWeight),
    fontStyle: parseFontStyle(fontStyle, parent.fontStyle),
    letterSpacing: parseLetterSpacing(letterSpacing, parent.letterSpacing),
    textDecoration: inheritProp(textDecoration, parent.textDecoration).trim().toLowerCase(),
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
  const trnsGray = colorType === 0 && trns && trns.length >= 2 ? ((trns[0] << 8) | trns[1]) : -1
  const trnsRgb = colorType === 2 && trns && trns.length >= 6
    ? [((trns[0] << 8) | trns[1]), ((trns[2] << 8) | trns[3]), ((trns[4] << 8) | trns[5])] as const
    : undefined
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
        const sample = bitDepth === 16 ? ((curr[src] << 8) | curr[src + 1]) : curr[src]
        r = g = b = curr[src]
        if (trnsGray >= 0 && sample === trnsGray) a = 0
      } else if (colorType === 2) {
        const sR = bitDepth === 16 ? ((curr[src] << 8) | curr[src + 1]) : curr[src]
        const sG = bitDepth === 16 ? ((curr[src + 2] << 8) | curr[src + 3]) : curr[src + 1]
        const sB = bitDepth === 16 ? ((curr[src + 4] << 8) | curr[src + 5]) : curr[src + 2]
        r = curr[src]; g = curr[src + bytesPerSample]; b = curr[src + bytesPerSample * 2]
        if (trnsRgb && sR === trnsRgb[0] && sG === trnsRgb[1] && sB === trnsRgb[2]) a = 0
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
  let sof: { width: number; height: number; components: number } | undefined
  let sawEoi = false
  while (offset < bytes.length) {
    if (bytes[offset] !== 0xff) { offset++; continue }
    while (offset < bytes.length && bytes[offset] === 0xff) offset++
    if (offset >= bytes.length) break
    const marker = bytes[offset++]
    if (marker === 0x00 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue
    if (marker === 0xd9) {
      sawEoi = true
      break
    }
    if (offset + 2 > bytes.length) break
    const length = view.getUint16(offset, false)
    if (length < 2 || offset + length > bytes.length) {
      throw new Error('EPS 无法解码截断的 JPEG 图像数据')
    }
    const isNonBaselineSof =
      (marker >= 0xc1 && marker <= 0xc3) ||
      (marker >= 0xc5 && marker <= 0xc7) ||
      (marker >= 0xc9 && marker <= 0xcb) ||
      (marker >= 0xcd && marker <= 0xcf)
    if (isNonBaselineSof) {
      throw new Error('EPS 仅支持基线 8-bit 顺序 JPEG（SOF0），不支持渐进式或非基线 JPEG，请转为 PNG 或导出 PDF/PNG')
    }
    if (marker === 0xc0) {
      if (length < 8) throw new Error('EPS 无法读取 JPEG 图像尺寸头')
      const precision = bytes[offset + 2]
      const height = view.getUint16(offset + 3, false)
      const width = view.getUint16(offset + 5, false)
      const components = bytes[offset + 7]
      if (precision !== 8) {
        throw new Error('EPS 仅支持 8-bit 基线 JPEG，请转为 PNG 或导出 PDF/PNG')
      }
      if (!(width > 0) || !(height > 0) || width * height > MAX_EPS_IMAGE_PIXELS) {
        throw new Error('EPS 图像尺寸无效或超过像素上限')
      }
      if (![1, 3, 4].includes(components)) {
        throw new Error('EPS 不支持的 JPEG 颜色通道数')
      }
      sof = { width, height, components }
    }
    offset += length
    if (marker === 0xda) {
      // Scan entropy-coded data after SOS until the next non-stuffed, non-restart marker.
      while (offset < bytes.length) {
        if (bytes[offset] !== 0xff) { offset++; continue }
        const markerStart = offset
        while (offset < bytes.length && bytes[offset] === 0xff) offset++
        if (offset >= bytes.length) break
        const next = bytes[offset]
        if (next === 0x00 || (next >= 0xd0 && next <= 0xd7)) {
          offset++
          continue
        }
        offset = markerStart
        break
      }
    }
  }
  if (!sof) throw new Error('EPS 无法读取 JPEG 图像尺寸头')
  if (!sawEoi) throw new Error('EPS 无法解码截断的 JPEG 图像数据（缺少 EOI 结束标记）')
  return sof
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
  private readonly cssRules: CssRule[] = []
  private readonly cssPropsByNode = new WeakMap<XmlNode, Map<string, string>>()
  private readonly activeUseIds = new Set<string>()
  private readonly activePatternNodes = new Set<XmlNode>()
  private depth = 0
  private viewBoxWidth: number
  private viewBoxHeight: number
  usesDisplayP3 = false
  usesLevel3 = false

  constructor(
    private readonly root: XmlNode,
    viewBoxWidth: number,
    viewBoxHeight: number,
  ) {
    this.viewBoxWidth = viewBoxWidth
    this.viewBoxHeight = viewBoxHeight
    this.collectIdsAndStyles(root)
    if (this.cssRules.length) this.attachCssProps(root, [])
  }

  private collectIdsAndStyles(node: XmlNode) {
    const id = attr(node, 'id')
    if (id && !this.ids.has(id)) this.ids.set(id, node)
    if (tagOf(node) === 'style') {
      const text = node.textContent ?? ''
      if (text.trim()) {
        this.cssRules.push(...parseSvgStyleRules(text, this.cssRules.length))
      }
      return
    }
    const children = node.childNodes ?? []
    for (let index = 0; index < children.length; index++) this.collectIdsAndStyles(children[index])
  }

  private attachCssProps(node: XmlNode, ancestors: XmlNode[]) {
    if (node.nodeType === 3 || node.nodeType === 4) return
    const matched = resolveCssPropsForNode(node, ancestors, this.cssRules)
    if (matched) this.cssPropsByNode.set(node, matched)
    const children = node.childNodes ?? []
    if (!children.length) return
    ancestors.push(node)
    for (let index = 0; index < children.length; index++) this.attachCssProps(children[index], ancestors)
    ancestors.pop()
  }

  private cssProps(node: XmlNode): ReadonlyMap<string, string> | undefined {
    return this.cssPropsByNode.get(node)
  }

  private resolvedStyle(node: XmlNode, parent: InheritedStyle): InheritedStyle {
    return inheritStyle(node, parent, this.cssProps(node))
  }

  private nodeBounds(node: XmlNode, seen = new Set<XmlNode>()): Bounds | undefined {
    if (seen.has(node)) return undefined
    seen.add(node)
    const tag = tagOf(node)
    if (tag === 'image' || tag === 'svg') {
      const x = parseEpsLength(attr(node, 'x'), this.viewBoxWidth) ?? 0
      const y = parseEpsLength(attr(node, 'y'), this.viewBoxHeight) ?? 0
      const w = parseEpsLength(attr(node, 'width'), this.viewBoxWidth) ?? 0
      const h = parseEpsLength(attr(node, 'height'), this.viewBoxHeight) ?? 0
      return w > 0 && h > 0 ? { x, y, width: w, height: h } : undefined
    }
    if (tag === 'use') {
      const href = hrefOf(node)
      const id = href?.startsWith('#') ? href.slice(1) : undefined
      const target = id ? this.ids.get(id) : undefined
      if (!target) return undefined
      const inner = this.nodeBounds(target, seen)
      if (!inner) return undefined
      const ux = parseEpsLength(attr(node, 'x'), this.viewBoxWidth) ?? 0
      const uy = parseEpsLength(attr(node, 'y'), this.viewBoxHeight) ?? 0
      return { x: inner.x + ux, y: inner.y + uy, width: inner.width, height: inner.height }
    }
    if (tag === 'g' || tag === 'a') {
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
      const children = node.childNodes ?? []
      for (let i = 0; i < children.length; i++) {
        const child = children[i]
        if (child.nodeType === 3 || isDisplayNone(child, this.cssProps(child))) continue
        const cb = this.nodeBounds(child, seen)
        if (!cb) continue
        const m = parseTransform(attr(child, 'transform'))
        if (isSingularMatrix(m)) continue
        for (const [px, py] of [
          [cb.x, cb.y],
          [cb.x + cb.width, cb.y],
          [cb.x + cb.width, cb.y + cb.height],
          [cb.x, cb.y + cb.height],
        ]) {
          const tx = m[0] * px + m[2] * py + m[4]
          const ty = m[1] * px + m[3] * py + m[5]
          if (tx < minX) minX = tx
          if (tx > maxX) maxX = tx
          if (ty < minY) minY = ty
          if (ty > maxY) maxY = ty
        }
      }
      return Number.isFinite(minX) ? { x: minX, y: minY, width: maxX - minX, height: maxY - minY } : undefined
    }
    return shapeBounds(node, tag)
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
    // Pad stops to cover [0, 1] per SVG spread semantics.
    const padded: { offset: number; rgb: Rgb }[] = stops.map(stop => ({ offset: stop.offset, rgb: stop.rgb }))
    if (padded[0].offset > 0) padded.unshift({ offset: 0, rgb: padded[0].rgb })
    if (padded[padded.length - 1].offset < 1) padded.push({ offset: 1, rgb: padded[padded.length - 1].rgb })
    // Collapse coincident endpoints and ensure strictly increasing Bounds for /FunctionType 3.
    const baseSegments: { start: number; end: number; c0: Rgb; c1: Rgb }[] = []
    for (let i = 0; i < padded.length - 1; i++) {
      const s0 = padded[i], s1 = padded[i + 1]
      if (s1.offset - s0.offset < 1e-6) continue
      baseSegments.push({ start: s0.offset, end: s1.offset, c0: s0.rgb, c1: s1.rgb })
    }
    if (!baseSegments.length) {
      return `${this.emitColor(stops[stops.length - 1].rgb, space)}clippath fill\n`
    }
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
    const invGradMatrix = invert(gradMatrix)
    if (!invGradMatrix) {
      return `${this.emitColor(stops[stops.length - 1].rgb, space)}clippath fill\n`
    }

    const applyMat = (m: SvgMatrix, x: number, y: number): [number, number] => [
      m[0] * x + m[2] * y + m[4],
      m[1] * x + m[3] * y + m[5],
    ]
    const targetBox = bounds ?? { x: 0, y: 0, width: this.viewBoxWidth, height: this.viewBoxHeight }
    const boxCorners: [number, number][] = [
      applyMat(invGradMatrix, targetBox.x, targetBox.y),
      applyMat(invGradMatrix, targetBox.x + targetBox.width, targetBox.y),
      applyMat(invGradMatrix, targetBox.x + targetBox.width, targetBox.y + targetBox.height),
      applyMat(invGradMatrix, targetBox.x, targetBox.y + targetBox.height),
    ]

    let segments = baseSegments
    let coords: number[] = gradient.kind === 'linear'
      ? [gradient.x1, gradient.y1, gradient.x2, gradient.y2]
      : [gradient.fx, gradient.fy, gradient.fr, gradient.cx, gradient.cy, gradient.r]

    const tileCycleSegments = (kMin: number, kMax: number) => {
      const cycleCount = kMax - kMin + 1
      const tiled: { start: number; end: number; c0: Rgb; c1: Rgb }[] = []
      for (let k = kMin; k <= kMax; k++) {
        const reversed = gradient.spreadMethod === 'reflect' && (((k % 2) + 2) % 2 === 1)
        const cycleSegs = reversed
          ? [...baseSegments].reverse().map(seg => ({
              start: 1 - seg.end,
              end: 1 - seg.start,
              c0: seg.c1,
              c1: seg.c0,
            }))
          : baseSegments
        for (const seg of cycleSegs) {
          tiled.push({
            start: (k - kMin + seg.start) / cycleCount,
            end: (k - kMin + seg.end) / cycleCount,
            c0: seg.c0,
            c1: seg.c1,
          })
        }
      }
      return tiled
    }

    if (gradient.spreadMethod !== 'pad' && gradient.kind === 'linear') {
      const dx = gradient.x2 - gradient.x1
      const dy = gradient.y2 - gradient.y1
      const lenSq = dx * dx + dy * dy
      if (lenSq > 1e-12) {
        let minT = 0
        let maxT = 1
        for (const [cx, cy] of boxCorners) {
          const t = ((cx - gradient.x1) * dx + (cy - gradient.y1) * dy) / lenSq
          if (t < minT) minT = t
          if (t > maxT) maxT = t
        }
        let kMin = Math.floor(minT)
        let kMax = Math.max(kMin, Math.ceil(maxT) - 1)
        if (kMax - kMin + 1 > 128) {
          const center = Math.round((kMin + kMax) / 2)
          kMin = center - 64
          kMax = center + 63
        }
        if (kMin !== 0 || kMax !== 0) {
          segments = tileCycleSegments(kMin, kMax)
          coords = [
            gradient.x1 + kMin * dx,
            gradient.y1 + kMin * dy,
            gradient.x1 + (kMax + 1) * dx,
            gradient.y1 + (kMax + 1) * dy,
          ]
        }
      }
    } else if (gradient.spreadMethod !== 'pad' && gradient.kind === 'radial' && gradient.r > 1e-9) {
      const dr = gradient.r - gradient.fr
      const maxCornerDist = boxCorners.reduce(
        (best, [px, py]) => Math.max(best, Math.hypot(px - gradient.cx, py - gradient.cy)),
        gradient.r,
      )
      const kMax = Math.min(64, Math.max(0, Math.ceil((maxCornerDist - gradient.fr) / Math.max(gradient.r, Math.abs(dr), 1e-6)) - 1))
      if (kMax > 0) {
        segments = tileCycleSegments(0, kMax)
        const scale = kMax + 1
        coords = [
          gradient.fx,
          gradient.fy,
          gradient.fr,
          gradient.fx + (gradient.cx - gradient.fx) * scale,
          gradient.fy + (gradient.cy - gradient.fy) * scale,
          Math.max(0, gradient.fr + dr * scale),
        ]
      }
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
    const colorSpaceToken = useP3 ? 'FutureoxDisplayP3' : '/DeviceRGB'
    const shadingType = gradient.kind === 'linear' ? 2 : 3
    return [
      psiConcat(gradMatrix),
      `<< /ShadingType ${shadingType} /ColorSpace ${colorSpaceToken}`,
      `  /Coords [${coords.map(num).join(' ')}]`,
      '  /Extend [true true]',
      `  /Function ${fnDict}`,
      '>> shfill\n',
    ].filter(Boolean).join('\n')
  }

  private emitPatternFill(pattern: ResolvedPattern, paintOpacity: number, bounds: Bounds | undefined): string {
    if (this.depth > 64 || paintOpacity <= 0 || this.activePatternNodes.has(pattern.contentNode)) return ''
    const targetBox = bounds ?? { x: 0, y: 0, width: this.viewBoxWidth, height: this.viewBoxHeight }
    const tileX = pattern.units === 'objectBoundingBox' ? targetBox.x + pattern.x * targetBox.width : pattern.x
    const tileY = pattern.units === 'objectBoundingBox' ? targetBox.y + pattern.y * targetBox.height : pattern.y
    const tileW = pattern.units === 'objectBoundingBox' ? pattern.width * targetBox.width : pattern.width
    const tileH = pattern.units === 'objectBoundingBox' ? pattern.height * targetBox.height : pattern.height
    if (!(tileW > 1e-6) || !(tileH > 1e-6)) return ''

    const prevW = this.viewBoxWidth
    const prevH = this.viewBoxHeight
    const contentChunks: string[] = []
    this.activePatternNodes.add(pattern.contentNode)
    this.depth++
    try {
      const hasVb = pattern.viewBox.length >= 4 && pattern.viewBox[2] > 0 && pattern.viewBox[3] > 0
      this.viewBoxWidth = hasVb ? pattern.viewBox[2] : tileW
      this.viewBoxHeight = hasVb ? pattern.viewBox[3] : tileH
      const patStyle: InheritedStyle = { ...DEFAULT_STYLE, opacity: paintOpacity }
      const children = pattern.contentNode.childNodes ?? []
      for (let i = 0; i < children.length; i++) {
        if (children[i].nodeType === 3) continue
        this.render(children[i], patStyle, contentChunks)
      }
    } finally {
      this.depth--
      this.activePatternNodes.delete(pattern.contentNode)
      this.viewBoxWidth = prevW
      this.viewBoxHeight = prevH
    }
    const tileBody = contentChunks.join('')
    if (!tileBody) return ''

    let contentTransform = IDENTITY
    if (pattern.viewBox.length >= 4 && pattern.viewBox[2] > 0 && pattern.viewBox[3] > 0) {
      const [vx, vy, vw, vh] = pattern.viewBox
      const fit = fitAspectRect(0, 0, tileW, tileH, vw, vh, pattern.preserveAspectRatio)
      const sx = fit.drawW / vw
      const sy = fit.drawH / vh
      contentTransform = [sx, 0, 0, sy, fit.drawX - vx * sx, fit.drawY - vy * sy]
    } else if (pattern.contentUnits === 'objectBoundingBox') {
      contentTransform = [targetBox.width, 0, 0, targetBox.height, 0, 0]
    }

    const invPat = invert(pattern.transform)
    if (!invPat) return ''
    const applyMat = (m: SvgMatrix, x: number, y: number): [number, number] => [
      m[0] * x + m[2] * y + m[4],
      m[1] * x + m[3] * y + m[5],
    ]
    const corners: [number, number][] = [
      applyMat(invPat, targetBox.x, targetBox.y),
      applyMat(invPat, targetBox.x + targetBox.width, targetBox.y),
      applyMat(invPat, targetBox.x + targetBox.width, targetBox.y + targetBox.height),
      applyMat(invPat, targetBox.x, targetBox.y + targetBox.height),
    ]
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
    for (const [cx, cy] of corners) {
      if (cx < minX) minX = cx
      if (cx > maxX) maxX = cx
      if (cy < minY) minY = cy
      if (cy > maxY) maxY = cy
    }
    const ix0 = Math.floor((minX - tileX) / tileW)
    const ix1 = Math.max(ix0, Math.ceil((maxX - tileX) / tileW) - 1)
    const iy0 = Math.floor((minY - tileY) / tileH)
    const iy1 = Math.max(iy0, Math.ceil((maxY - tileY) / tileH) - 1)
    const cols = ix1 - ix0 + 1
    const rows = iy1 - iy0 + 1
    const tileClip = pattern.overflowVisible
      ? ''
      : `${pathCommands(roundedRectPath(0, 0, tileW, tileH, 0, 0))}clip\nnewpath\n`
    const hasInlineStream = tileBody.includes('currentfile')
    if (hasInlineStream) {
      if (cols * rows > 256) {
        throw new Error('EPS 图像图案平铺次数超过安全上限，请导出 PDF 或 PNG')
      }
      const pieces: string[] = [psiConcat(pattern.transform)]
      for (let iy = iy0; iy <= iy1; iy++) {
        for (let ix = ix0; ix <= ix1; ix++) {
          pieces.push(
            'gsave\n',
            psiConcat([1, 0, 0, 1, tileX + ix * tileW, tileY + iy * tileH]),
            tileClip,
            psiConcat(contentTransform),
            tileBody,
            'grestore\n',
          )
        }
      }
      return pieces.join('')
    }
    if (cols > 4096 || rows > 4096) {
      throw new Error('EPS 矢量图案平铺密度超过安全上限，请调整图案尺寸或导出 PDF/PNG')
    }
    return [
      psiConcat(pattern.transform),
      '8 dict begin\n',
      '/_fxp {\n',
      'gsave\n',
      tileClip,
      psiConcat(contentTransform),
      tileBody,
      'grestore\n',
      '} def\n',
      `${iy0} 1 ${iy1} {\n`,
      '  /_py exch def\n',
      `  ${ix0} 1 ${ix1} {\n`,
      '    /_px exch def\n',
      '    gsave\n',
      `    ${num(tileX)} _px ${num(tileW)} mul add ${num(tileY)} _py ${num(tileH)} mul add translate\n`,
      '    _fxp\n',
      '    grestore\n',
      '  } for\n',
      '} for\n',
      'end\n',
    ].join('')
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
    } else if (fill.kind === 'pattern' && fillOpacity > 0) {
      const tiled = this.emitPatternFill(fill.pattern, fillOpacity, bounds)
      if (tiled) {
        out += 'gsave\n'
        out += path
        out += style.fillRule === 'evenodd' ? 'eoclip\nnewpath\n' : 'clip\nnewpath\n'
        out += tiled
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
    } else if ((stroke.kind === 'gradient' || stroke.kind === 'pattern') && strokeOpacity > 0 && style.strokeWidth > 0) {
      const painted = stroke.kind === 'gradient'
        ? this.emitGradientShading(stroke.gradient, strokeOpacity, bounds)
        : this.emitPatternFill(stroke.pattern, strokeOpacity, bounds)
      if (painted) {
        out += 'gsave\n'
        out += `${num(style.strokeWidth)} setlinewidth\n`
        out += `${psiCap(style.strokeLinecap)} setlinecap\n`
        out += `${psiJoin(style.strokeLinejoin)} setlinejoin\n`
        out += `${num(style.strokeMiterlimit)} setmiterlimit\n`
        const dashes = numbers(style.strokeDasharray)
        if (dashes.length) out += `[${dashes.map(num).join(' ')}] ${num(style.strokeDashoffset)} setdash\n`
        out += path
        out += 'strokepath\nclip\nnewpath\n'
        out += painted
        out += 'grestore\n'
      }
    }
    return out
  }

  private clip(_node: XmlNode, clipRef: string | null, style: InheritedStyle, out: string[], targetBounds?: Bounds): boolean {
    if (!clipRef) return false
    const match = /^url\(\s*['"]?#([^)'"\s]+)['"]?\s*\)/i.exec(clipRef.trim())
    if (!match) return false
    const target = this.ids.get(match[1])
    if (!target) return false
    const units = (attr(target, 'clipPathUnits') ?? 'userSpaceOnUse').trim()
    const clipTransform = parseTransform(attr(target, 'transform'))
    if (isSingularMatrix(clipTransform)) return false
    let clipMatrix: SvgMatrix = clipTransform
    if (units === 'objectBoundingBox') {
      if (!targetBounds || !(targetBounds.width > 1e-6) || !(targetBounds.height > 1e-6)) return false
      const bboxMatrix: SvgMatrix = [targetBounds.width, 0, 0, targetBounds.height, targetBounds.x, targetBounds.y]
      clipMatrix = multiply(bboxMatrix, clipTransform)
    }
    const invClip = !isIdentity(clipMatrix) ? invert(clipMatrix) : undefined
    if (!isIdentity(clipMatrix) && !invClip) return false
    const children = target.childNodes ?? []
    const pieces: string[] = []
    let evenOdd = (prop(target, 'clip-rule', this.cssProps(target)) ?? '').toLowerCase() === 'evenodd'
    for (let index = 0; index < children.length; index++) {
      const child = children[index]
      if (isDisplayNone(child, this.cssProps(child))) continue
      const tag = tagOf(child)
      if (!['path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon', 'use'].includes(tag)) continue
      if ((prop(child, 'clip-rule', this.cssProps(child)) ?? '').toLowerCase() === 'evenodd') evenOdd = true
      const piece = this.clipShape(child, style)
      if (piece) pieces.push(piece)
    }
    if (!pieces.length) return false
    if (!isIdentity(clipMatrix)) out.push(psiConcat(clipMatrix))
    out.push('newpath\n', ...pieces, evenOdd ? 'eoclip\nnewpath\n' : 'clip\nnewpath\n')
    if (invClip) out.push(psiConcat(invClip))
    return true
  }

  private clipShape(node: XmlNode, inherited: InheritedStyle): string {
    if (isDisplayNone(node, this.cssProps(node))) return ''
    const tag = tagOf(node)
    if (tag === 'use') {
      const href = hrefOf(node)
      const id = href?.startsWith('#') ? href.slice(1) : undefined
      const target = id ? this.ids.get(id) : undefined
      if (!id || !target || this.depth > 64 || this.activeUseIds.has(id)) return ''
      this.activeUseIds.add(id)
      this.depth++
      try {
        const transform = multiply(
          parseTransform(attr(node, 'transform')),
          [1, 0, 0, 1, parseFloat(attr(node, 'x') ?? '0') || 0, parseFloat(attr(node, 'y') ?? '0') || 0],
        )
        const inverse = invert(transform)
        if (!isIdentity(transform) && !inverse) return ''
        const inner = this.clipShape(target, this.resolvedStyle(node, inherited))
        if (!inner) return ''
        return psiConcat(transform) + inner + (inverse ? psiConcat(inverse) : '')
      } finally {
        this.depth--
        this.activeUseIds.delete(id)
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
    const transform = parseTransform(attr(node, 'transform'))
    if (isSingularMatrix(transform)) return
    const x = parseFloat(attr(node, 'x') ?? '0') || 0
    const y = parseFloat(attr(node, 'y') ?? '0') || 0
    const width = parseFloat(attr(node, 'width') ?? '0') || 0
    const height = parseFloat(attr(node, 'height') ?? '0') || 0
    if (!(width > 0) || !(height > 0)) return
    assertSupportedCompositing(node, this.cssProps(node))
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
    const clipRef = prop(node, 'clip-path', this.cssProps(node))
    const aspect = attr(node, 'preserveAspectRatio')
    const imageBounds: Bounds = { x, y, width, height }
    if (format === 'png') {
      const decoded = decodePngToRgb(rawBytes, style.opacity)
      const rect = fitAspectRect(x, y, width, height, decoded.width, decoded.height, aspect)
      out.push('gsave\n')
      out.push(psiConcat(transform))
      if (clipRef) this.clip(node, clipRef, style, out, imageBounds)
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
    if (clipRef) this.clip(node, clipRef, style, out, imageBounds)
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
    if (isDisplayNone(node, this.cssProps(node))) return
    if (tag === 'svg') {
      const style = this.resolvedStyle(node, inherited)
      if (style.opacity <= 0) return
      const transform = parseTransform(attr(node, 'transform'))
      if (isSingularMatrix(transform)) return
      const x = parseEpsLength(attr(node, 'x'), this.viewBoxWidth) ?? 0
      const y = parseEpsLength(attr(node, 'y'), this.viewBoxHeight) ?? 0
      const vb = numbers(attr(node, 'viewBox'))
      const hasVb = vb.length >= 4 && vb[2] > 0 && vb[3] > 0
      const widthAttr = parseEpsLength(attr(node, 'width'), this.viewBoxWidth)
      const heightAttr = parseEpsLength(attr(node, 'height'), this.viewBoxHeight)
      const width = widthAttr !== undefined && widthAttr > 0 ? widthAttr : (hasVb ? vb[2] : this.viewBoxWidth)
      const height = heightAttr !== undefined && heightAttr > 0 ? heightAttr : (hasVb ? vb[3] : this.viewBoxHeight)
      if (!(width > 0) || !(height > 0)) return
      const prevW = this.viewBoxWidth
      const prevH = this.viewBoxHeight
      const childOut: string[] = []
      this.depth++
      try {
        this.viewBoxWidth = hasVb ? vb[2] : width
        this.viewBoxHeight = hasVb ? vb[3] : height
        const children = node.childNodes ?? []
        for (let index = 0; index < children.length; index++) {
          if (children[index].nodeType === 3) continue
          this.render(children[index], style, childOut)
        }
      } finally {
        this.depth--
        this.viewBoxWidth = prevW
        this.viewBoxHeight = prevH
      }
      if (!childOut.length) return
      assertSupportedCompositing(node, this.cssProps(node))
      const clipRef = prop(node, 'clip-path', this.cssProps(node))
      const overflowVisible = (prop(node, 'overflow', this.cssProps(node)) ?? '').trim().toLowerCase() === 'visible'
      out.push('gsave\n')
      out.push(psiConcat(transform))
      if (clipRef) this.clip(node, clipRef, style, out, { x, y, width, height })
      if (x !== 0 || y !== 0) out.push(psiConcat([1, 0, 0, 1, x, y]))
      if (!overflowVisible) {
        out.push(pathCommands(roundedRectPath(0, 0, width, height, 0, 0)), 'clip\nnewpath\n')
      }
      if (hasVb) {
        const fit = fitAspectRect(0, 0, width, height, vb[2], vb[3], attr(node, 'preserveAspectRatio'))
        const sx = fit.drawW / vb[2]
        const sy = fit.drawH / vb[3]
        out.push(psiConcat([sx, 0, 0, sy, fit.drawX - vb[0] * sx, fit.drawY - vb[1] * sy]))
      }
      out.push(...childOut)
      out.push('grestore\n')
      return
    }
    if (tag === 'g' || tag === 'a') {
      const style = this.resolvedStyle(node, inherited)
      if (style.opacity <= 0) return
      const transform = parseTransform(attr(node, 'transform'))
      if (isSingularMatrix(transform)) return
      const childOut: string[] = []
      const children = node.childNodes ?? []
      for (let index = 0; index < children.length; index++) {
        if (children[index].nodeType === 3) continue
        this.render(children[index], style, childOut)
      }
      if (!childOut.length) return
      assertSupportedCompositing(node, this.cssProps(node))
      const clipRef = prop(node, 'clip-path', this.cssProps(node))
      out.push('gsave\n')
      out.push(psiConcat(transform))
      if (clipRef) this.clip(node, clipRef, style, out, this.nodeBounds(node))
      out.push(...childOut)
      out.push('grestore\n')
      return
    }
    if (tag === 'use') {
      const href = hrefOf(node)
      const id = href?.startsWith('#') ? href.slice(1) : undefined
      const target = id ? this.ids.get(id) : undefined
      if (!id || !target || isDisplayNone(target, this.cssProps(target)) || this.activeUseIds.has(id)) return
      const style = this.resolvedStyle(node, inherited)
      if (style.opacity <= 0) return
      const baseTransform = parseTransform(attr(node, 'transform'))
      if (isSingularMatrix(baseTransform)) return
      const childOut: string[] = []
      const targetTag = tagOf(target)
      this.activeUseIds.add(id)
      this.depth++
      try {
        if (targetTag === 'symbol') {
          const vb = numbers(attr(target, 'viewBox'))
          const hasVb = vb.length >= 4 && vb[2] > 0 && vb[3] > 0
          const wAttr = parseEpsLength(attr(node, 'width'), this.viewBoxWidth)
          const hAttr = parseEpsLength(attr(node, 'height'), this.viewBoxHeight)
          const w = wAttr !== undefined && wAttr > 0 ? wAttr : (hasVb ? vb[2] : this.viewBoxWidth)
          const h = hAttr !== undefined && hAttr > 0 ? hAttr : (hasVb ? vb[3] : this.viewBoxHeight)
          if (!(w > 0) || !(h > 0)) return
          const prevW = this.viewBoxWidth
          const prevH = this.viewBoxHeight
          try {
            this.viewBoxWidth = hasVb ? vb[2] : w
            this.viewBoxHeight = hasVb ? vb[3] : h
            const inner: string[] = []
            const symChildren = target.childNodes ?? []
            for (let i = 0; i < symChildren.length; i++) {
              if (symChildren[i].nodeType === 3) continue
              this.render(symChildren[i], style, inner)
            }
            if (inner.length) {
              assertSupportedCompositing(target, this.cssProps(target))
              childOut.push('gsave\n')
              if ((prop(target, 'overflow', this.cssProps(target)) ?? '').trim().toLowerCase() !== 'visible') {
                childOut.push(pathCommands(roundedRectPath(0, 0, w, h, 0, 0)), 'clip\nnewpath\n')
              }
              if (hasVb) {
                const fit = fitAspectRect(0, 0, w, h, vb[2], vb[3], attr(target, 'preserveAspectRatio'))
                const sx = fit.drawW / vb[2]
                const sy = fit.drawH / vb[3]
                childOut.push(psiConcat([sx, 0, 0, sy, fit.drawX - vb[0] * sx, fit.drawY - vb[1] * sy]))
              }
              childOut.push(...inner, 'grestore\n')
            }
          } finally {
            this.viewBoxWidth = prevW
            this.viewBoxHeight = prevH
          }
        } else {
          this.render(target, style, childOut)
        }
      } finally {
        this.depth--
        this.activeUseIds.delete(id)
      }
      if (!childOut.length) return
      assertSupportedCompositing(node, this.cssProps(node))
      const ux = parseEpsLength(attr(node, 'x'), this.viewBoxWidth) ?? 0
      const uy = parseEpsLength(attr(node, 'y'), this.viewBoxHeight) ?? 0
      const clipRef = prop(node, 'clip-path', this.cssProps(node))
      out.push('gsave\n')
      out.push(psiConcat(baseTransform))
      if (clipRef) this.clip(node, clipRef, style, out, this.nodeBounds(node))
      if (ux !== 0 || uy !== 0) out.push(psiConcat([1, 0, 0, 1, ux, uy]))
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
    if (isSingularMatrix(transform)) return
    assertSupportedCompositing(node, this.cssProps(node))
    const clipRef = prop(node, 'clip-path', this.cssProps(node))
    const fill = resolvePaint(style.fill, this.ids, style.color, this.viewBoxWidth, this.viewBoxHeight)
    const stroke = resolvePaint(style.stroke, this.ids, style.color, this.viewBoxWidth, this.viewBoxHeight)
    const bounds = shapeBounds(node, tag)
    const painted = this.paintWithPath(path, fill, stroke, style, bounds)
    if (!painted) return
    out.push('gsave\n')
    out.push(psiConcat(transform))
    if (clipRef) this.clip(node, clipRef, style, out, bounds)
    out.push(painted)
    out.push('grestore\n')
  }

  private layoutOutlineSegment(text: string, style: InheritedStyle): {
    combinedPath: string
    width: number
    height: number
    baselineY: number
  } {
    const fontSize = style.fontSize
    const probe = createDesignNode('text', 0, 0, Math.max(1000, text.length * fontSize * 2), Math.max(40, fontSize * 4))
    probe.text = text
    probe.fontSize = fontSize
    probe.textStyle = {
      ...defaultTextStyle(),
      align: 'start',
      verticalAlign: 'top',
      wrap: false,
      weight: style.fontWeight,
      italic: style.fontStyle !== 'normal',
      letterSpacing: style.letterSpacing,
    }
    let layout: ReturnType<typeof kernelTextLayout>
    try {
      layout = kernelTextLayout(probe)
    } catch {
      throw new Error('EPS 无法保留未转曲的非 ASCII 文字，请先将文字转为轮廓')
    }
    const rawPieces = layout.spans.map(span => pathCommands(span.path, false)).filter(Boolean)
    if (!rawPieces.length && text.trim()) {
      throw new Error('EPS 无法保留未转曲的非 ASCII 文字，请先将文字转为轮廓')
    }
    const combinedPath = rawPieces.length ? `newpath\n${rawPieces.join('')}` : ''
    const line0 = layout.lines[0]
    const baselineY = line0 ? line0.y + line0.height - (line0.baselineOffset ?? 0) : fontSize
    return {
      combinedPath,
      width: layout.width,
      height: Math.max(fontSize, layout.height),
      baselineY,
    }
  }

  private emitTextDecoration(
    style: InheritedStyle,
    fill: Paint,
    stroke: Paint,
    x0Expr: string,
    y0Expr: string,
    x1Expr: string,
  ): string {
    const dec = style.textDecoration
    const hasUnderline = dec.includes('underline')
    const hasLineThrough = dec.includes('line-through')
    if (!hasUnderline && !hasLineThrough) return ''
    const fillOpacity = clampChannel(style.opacity * style.fillOpacity)
    const strokeOpacity = clampChannel(style.opacity * style.strokeOpacity)
    let colorCmd = ''
    if (fill.kind === 'solid' && fillOpacity * fill.alpha > 0) {
      colorCmd = this.emitColor(applyOpacityMatte(fill.rgb, clampChannel(fillOpacity * fill.alpha)), fill.space)
    } else if (fill.kind === 'gradient' && fillOpacity > 0) {
      const stop0 = fill.gradient.stops[0]
      colorCmd = this.emitColor(applyOpacityMatte(stop0.rgb, clampChannel(fillOpacity * stop0.alpha)), stop0.space)
    } else if (stroke.kind === 'solid' && strokeOpacity * stroke.alpha > 0) {
      colorCmd = this.emitColor(applyOpacityMatte(stroke.rgb, clampChannel(strokeOpacity * stroke.alpha)), stroke.space)
    } else {
      return ''
    }
    const thickness = Math.max(0.75, style.fontSize * 0.06)
    let out = `gsave\n${colorCmd}${num(thickness)} setlinewidth\n0 setlinecap\n`
    if (hasUnderline) {
      const yOff = num(style.fontSize * 0.14)
      out += `newpath ${x0Expr} ${y0Expr} ${yOff} add moveto ${x1Expr} ${y0Expr} ${yOff} add lineto stroke\n`
    }
    if (hasLineThrough) {
      const yOff = num(-style.fontSize * 0.30)
      out += `newpath ${x0Expr} ${y0Expr} ${yOff} add moveto ${x1Expr} ${y0Expr} ${yOff} add lineto stroke\n`
    }
    out += 'grestore\n'
    return out
  }

  private emitCharPath(text: string, letterSpacing: number, forStroke: boolean): string {
    const flag = forStroke ? 'true' : 'false'
    if (Math.abs(letterSpacing) < 1e-6 || text.length <= 1) {
      return `(${psiTextLiteral(text)}) ${flag} charpath\n`
    }
    const pieces: string[] = []
    for (let i = 0; i < text.length; i++) {
      pieces.push(`(${psiTextLiteral(text[i])}) ${flag} charpath`)
      if (i + 1 < text.length) pieces.push(`${num(letterSpacing)} 0 rmoveto`)
    }
    return pieces.join('\n') + '\n'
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
      if (childTag === 'textpath') {
        if (isDisplayNone(child, this.cssProps(child))) continue
        const tpStyle = this.resolvedStyle(child, style)
        if (!isHiddenVisibility(tpStyle.visibility) && tpStyle.opacity > 0 && (child.textContent ?? '').trim()) {
          throw new Error('EPS 暂不支持无损导出 <textPath> 路径文字，请先将文字转为轮廓或导出 PDF/PNG')
        }
        continue
      }
      if (childTag !== 'tspan' && childTag !== 'a') continue
      if (isDisplayNone(child, this.cssProps(child))) continue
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
        if (!isHiddenVisibility(spanStyle.visibility) && spanStyle.opacity > 0) {
          assertSupportedCompositing(child, this.cssProps(child))
        }
        pending.x = undefined
        pending.y = undefined
        pending.dx = 0
        pending.dy = 0
      }
    }
  }

  private renderText(node: XmlNode, inherited: InheritedStyle, out: string[]) {
    if (isDisplayNone(node, this.cssProps(node))) return
    const style = this.resolvedStyle(node, inherited)
    if (style.opacity <= 0) return
    const transform = parseTransform(attr(node, 'transform'))
    if (isSingularMatrix(transform)) return
    const rootX = parseFloat(attr(node, 'x') ?? '0') || 0
    const rootY = parseFloat(attr(node, 'y') ?? '0') || 0
    const rootDx = parseFloat(attr(node, 'dx') ?? '0') || 0
    const rootDy = parseFloat(attr(node, 'dy') ?? '0') || 0
    const segments: TextSegment[] = []
    this.collectTextSegments(node, style, { x: rootX, y: rootY, dx: rootDx, dy: rootDy }, segments)
    if (!segments.length) return

    // Group consecutive inline segments into SVG text chunks so centered and
    // right-aligned multi-<tspan> runs offset by the entire chunk width (#7013).
    type TextChunk = { x: number; y: number; hasX: boolean; hasY: boolean; anchor: string; items: TextSegment[] }
    const chunks: TextChunk[] = []
    let cursorX = rootX
    let cursorY = rootY
    for (const seg of segments) {
      const startsChunk = chunks.length === 0 || seg.x !== undefined || seg.y !== undefined
      if (startsChunk) {
        const isFirst = chunks.length === 0
        if (seg.x !== undefined) cursorX = seg.x
        if (seg.y !== undefined) cursorY = seg.y
        chunks.push({
          x: cursorX,
          y: cursorY,
          hasX: isFirst || seg.x !== undefined,
          hasY: isFirst || seg.y !== undefined,
          anchor: seg.style.textAnchor.toLowerCase(),
          items: [seg],
        })
      } else {
        chunks[chunks.length - 1].items.push(seg)
      }
    }

    const clipRef = prop(node, 'clip-path', this.cssProps(node))
    const commands: string[] = []
    let textBounds: Bounds | undefined
    let currentFontKey = ''
    let currentColorKey = ''

    const ensureFont = (segStyle: InheritedStyle) => {
      const psFont = resolvePostScriptFont(segStyle)
      const key = `${psFont}:${num(segStyle.fontSize)}`
      if (key !== currentFontKey) {
        // Root CTM flips Y (SVG +Y down -> PostScript +Y up); negate font Y scale so glyphs stand upright.
        commands.push(`/${psFont} findfont [${num(segStyle.fontSize)} 0 0 ${num(-segStyle.fontSize)} 0 0] makefont setfont\n`)
        currentFontKey = key
      }
    }

    for (const chunk of chunks) {
      type PreparedItem = {
        seg: TextSegment
        fill: Paint
        stroke: Paint
        hasFill: boolean
        hasStroke: boolean
        nonAscii: boolean
        outline?: { combinedPath: string; width: number; height: number; baselineY: number }
      }
      const prepared: PreparedItem[] = []
      for (const seg of chunk.items) {
        if (isHiddenVisibility(seg.style.visibility) || seg.style.opacity <= 0) continue
        const fill = resolvePaint(seg.style.fill, this.ids, seg.style.color, this.viewBoxWidth, this.viewBoxHeight)
        const stroke = resolvePaint(seg.style.stroke, this.ids, seg.style.color, this.viewBoxWidth, this.viewBoxHeight)
        const fillOpacity = clampChannel(seg.style.opacity * seg.style.fillOpacity)
        const strokeOpacity = clampChannel(seg.style.opacity * seg.style.strokeOpacity)
        const hasFill =
          fillOpacity > 0 &&
          ((fill.kind === 'solid' && fillOpacity * fill.alpha > 0) ||
            fill.kind === 'gradient' ||
            fill.kind === 'pattern')
        const hasStroke =
          strokeOpacity > 0 &&
          seg.style.strokeWidth > 0 &&
          ((stroke.kind === 'solid' && strokeOpacity * stroke.alpha > 0) ||
            stroke.kind === 'gradient' ||
            stroke.kind === 'pattern')
        if (!hasFill && !hasStroke) continue
        const nonAscii = /[^\x20-\x7e]/.test(seg.text)
        const outline = nonAscii ? this.layoutOutlineSegment(seg.text, seg.style) : undefined
        prepared.push({ seg, fill, stroke, hasFill, hasStroke, nonAscii, outline })
      }
      if (!prepared.length) continue

      const maxFontSize = prepared.reduce((best, item) => Math.max(best, item.seg.style.fontSize), style.fontSize)
      const estChunkWidth = prepared.reduce((sum, item) => {
        if (item.outline) return sum + item.outline.width + item.seg.dx
        return sum + item.seg.text.length * item.seg.style.fontSize * 0.58 + item.seg.style.letterSpacing * Math.max(0, item.seg.text.length - 1) + item.seg.dx
      }, 0)
      const estStartX = chunk.anchor === 'middle'
        ? chunk.x - estChunkWidth / 2
        : chunk.anchor === 'end'
          ? chunk.x - estChunkWidth
          : chunk.x
      const chunkBounds: Bounds = {
        x: estStartX,
        y: chunk.y - maxFontSize * 0.85,
        width: Math.max(1, estChunkWidth),
        height: Math.max(1, maxFontSize * 1.15),
      }
      if (!textBounds) {
        textBounds = { ...chunkBounds }
      } else {
        const minX = Math.min(textBounds.x, chunkBounds.x)
        const minY = Math.min(textBounds.y, chunkBounds.y)
        const maxX = Math.max(textBounds.x + textBounds.width, chunkBounds.x + chunkBounds.width)
        const maxY = Math.max(textBounds.y + textBounds.height, chunkBounds.y + chunkBounds.height)
        textBounds = { x: minX, y: minY, width: maxX - minX, height: maxY - minY }
      }

      let pendingChunkMove = true
      const emitChunkMove = (inlineSuffix?: string) => {
        if (!pendingChunkMove) return
        pendingChunkMove = false
        const tail = inlineSuffix ? ` ${inlineSuffix}\n` : '\n'
        if (chunk.hasX && chunk.hasY) commands.push(`${num(chunk.x)} ${num(chunk.y)} moveto${tail}`)
        else if (chunk.hasX) commands.push(`currentpoint exch pop ${num(chunk.x)} exch moveto${tail}`)
        else if (chunk.hasY) commands.push(`currentpoint pop ${num(chunk.y)} moveto${tail}`)
        else if (inlineSuffix) commands.push(`${inlineSuffix}\n`)
      }

      if (chunk.anchor === 'middle' || chunk.anchor === 'end') {
        emitChunkMove()
        commands.push('0\n')
        for (let idx = 0; idx < prepared.length; idx++) {
          const item = prepared[idx]
          if (item.seg.dx !== 0) commands.push(`${num(item.seg.dx)} add\n`)
          if (item.nonAscii) {
            commands.push(`${num(item.outline?.width ?? 0)} add\n`)
          } else {
            ensureFont(item.seg.style)
            commands.push(`(${psiTextLiteral(item.seg.text)}) stringwidth pop add\n`)
            const ls = item.seg.style.letterSpacing
            const gaps = idx === prepared.length - 1 ? Math.max(0, item.seg.text.length - 1) : item.seg.text.length
            if (Math.abs(ls) >= 1e-6 && gaps > 0) {
              commands.push(`${num(ls * gaps)} add\n`)
            }
          }
        }
        commands.push(chunk.anchor === 'middle' ? '-0.5 mul 0 rmoveto\n' : 'neg 0 rmoveto\n')
      }

      for (const item of prepared) {
        const { seg, fill, stroke, hasFill, hasStroke, nonAscii, outline } = item
        if (nonAscii && outline) {
          emitChunkMove()
          if (seg.dx !== 0 || seg.dy !== 0) commands.push(`${num(seg.dx)} ${num(seg.dy)} rmoveto\n`)
          if (outline.combinedPath) {
            const outlineBounds: Bounds = { x: 0, y: 0, width: Math.max(1, outline.width), height: outline.height }
            const painted = this.paintWithPath(outline.combinedPath, fill, stroke, seg.style, outlineBounds)
            const dec = this.emitTextDecoration(
              seg.style,
              fill,
              stroke,
              '0',
              num(outline.baselineY),
              num(outline.width),
            )
            commands.push(
              'currentpoint /_ty exch def /_tx exch def\n',
              'gsave\n',
              `_tx _ty ${num(-outline.baselineY)} add translate\n`,
              painted,
              dec,
              'grestore\n',
              `_tx ${num(outline.width)} add _ty moveto\n`,
            )
            currentColorKey = ''
          }
          continue
        }

        const escaped = psiTextLiteral(seg.text)
        const ls = seg.style.letterSpacing
        const hasLs = Math.abs(ls) >= 1e-6
        const hasDec = seg.style.textDecoration.includes('underline') || seg.style.textDecoration.includes('line-through')
        const fillOpacity = clampChannel(seg.style.opacity * seg.style.fillOpacity)
        const strokeOpacity = clampChannel(seg.style.opacity * seg.style.strokeOpacity)

        if (hasFill && fill.kind === 'solid' && !hasStroke && !hasDec && !hasLs) {
          const alpha = clampChannel(fillOpacity * fill.alpha)
          const colorRgb = applyOpacityMatte(fill.rgb, alpha)
          const colorKey = `${fill.space}:${colorRgb.map(num).join(',')}`
          if (colorKey !== currentColorKey) {
            commands.push(this.emitColor(colorRgb, fill.space))
            currentColorKey = colorKey
          }
          ensureFont(seg.style)
          if (pendingChunkMove && seg.dx === 0 && seg.dy === 0) {
            emitChunkMove(`(${escaped}) show`)
          } else {
            emitChunkMove()
            if (seg.dx !== 0 || seg.dy !== 0) commands.push(`${num(seg.dx)} ${num(seg.dy)} rmoveto\n`)
            commands.push(`(${escaped}) show\n`)
          }
          continue
        }

        ensureFont(seg.style)

        emitChunkMove()
        if (seg.dx !== 0 || seg.dy !== 0) commands.push(`${num(seg.dx)} ${num(seg.dy)} rmoveto\n`)
        commands.push('currentpoint /_ty exch def /_tx exch def\n')
        let advanced = false
        if (hasFill) {
          if (fill.kind === 'solid') {
            const alpha = clampChannel(fillOpacity * fill.alpha)
            const colorRgb = applyOpacityMatte(fill.rgb, alpha)
            commands.push(this.emitColor(colorRgb, fill.space))
            currentColorKey = `${fill.space}:${colorRgb.map(num).join(',')}`
            commands.push(hasLs ? `${num(ls)} 0 (${escaped}) ashow\n` : `(${escaped}) show\n`)
            advanced = true
          } else if (fill.kind === 'gradient' || fill.kind === 'pattern') {
            const painted = fill.kind === 'gradient'
              ? this.emitGradientShading(fill.gradient, fillOpacity, chunkBounds)
              : this.emitPatternFill(fill.pattern, fillOpacity, chunkBounds)
            if (painted) {
              commands.push(
                'gsave\n',
                'newpath _tx _ty moveto\n',
                this.emitCharPath(seg.text, ls, false),
                'clip\nnewpath\n',
                painted,
                'grestore\n',
              )
            }
          }
        }
        if (hasStroke) {
          const strokeHeader = [
            `${num(seg.style.strokeWidth)} setlinewidth\n`,
            `${psiCap(seg.style.strokeLinecap)} setlinecap\n`,
            `${psiJoin(seg.style.strokeLinejoin)} setlinejoin\n`,
            `${num(seg.style.strokeMiterlimit)} setmiterlimit\n`,
          ]
          const dashes = numbers(seg.style.strokeDasharray)
          if (dashes.length) strokeHeader.push(`[${dashes.map(num).join(' ')}] ${num(seg.style.strokeDashoffset)} setdash\n`)
          if (stroke.kind === 'solid') {
            const alpha = clampChannel(strokeOpacity * stroke.alpha)
            commands.push(
              'gsave\n',
              this.emitColor(applyOpacityMatte(stroke.rgb, alpha), stroke.space),
              ...strokeHeader,
              'newpath _tx _ty moveto\n',
              this.emitCharPath(seg.text, ls, true),
              'stroke\n',
              'grestore\n',
            )
          } else if (stroke.kind === 'gradient' || stroke.kind === 'pattern') {
            const painted = stroke.kind === 'gradient'
              ? this.emitGradientShading(stroke.gradient, strokeOpacity, chunkBounds)
              : this.emitPatternFill(stroke.pattern, strokeOpacity, chunkBounds)
            if (painted) {
              commands.push(
                'gsave\n',
                ...strokeHeader,
                'newpath _tx _ty moveto\n',
                this.emitCharPath(seg.text, ls, true),
                'strokepath\nclip\nnewpath\n',
                painted,
                'grestore\n',
              )
            }
          }
        }
        if (!advanced) {
          const lsExtra = hasLs ? `${num(ls * seg.text.length)} add ` : ''
          commands.push(`_tx _ty moveto (${escaped}) stringwidth pop ${lsExtra}0 rmoveto\n`)
        }
        if (hasDec) {
          commands.push('currentpoint pop /_tx2 exch def\n')
          commands.push(this.emitTextDecoration(seg.style, fill, stroke, '_tx', '_ty', '_tx2'))
          currentColorKey = ''
        }
      }
    }
    if (!commands.length) return
    assertSupportedCompositing(node, this.cssProps(node))
    out.push('gsave\n')
    out.push(psiConcat(transform))
    if (clipRef) this.clip(node, clipRef, style, out, textBounds)
    out.push(...commands)
    out.push('grestore\n')
  }

  body(): string {
    const out: string[] = []
    if (isDisplayNone(this.root, this.cssProps(this.root))) return ''
    const style = this.resolvedStyle(this.root, DEFAULT_STYLE)
    if (style.opacity <= 0) return ''
    const children = this.root.childNodes ?? []
    for (let index = 0; index < children.length; index++) {
      if (children[index].nodeType === 3) continue
      this.render(children[index], style, out)
    }
    if (out.length) assertSupportedCompositing(this.root, this.cssProps(this.root))
    return out.join('')
  }
}

export function epsFromSvg(source: string, title = ''): Uint8Array {
  const parser = new DOMParser()
  const parsed = parser.parseFromString(source, 'image/svg+xml')
  const root = parsed.documentElement as unknown as XmlNode
  if (!root || tagOf(root) !== 'svg') throw new Error('无法生成 EPS：SVG 源无效')
  const viewBox = numbers(attr(root, 'viewBox'))
  const hasViewBox = viewBox.length >= 4 && viewBox[2] > 0 && viewBox[3] > 0
  const widthAttr = parseEpsLength(attr(root, 'width'))
  const heightAttr = parseEpsLength(attr(root, 'height'))
  const vbWidth = hasViewBox ? viewBox[2] : (widthAttr ?? Number.NaN)
  const vbHeight = hasViewBox ? viewBox[3] : (heightAttr ?? Number.NaN)
  const width = widthAttr !== undefined && widthAttr > 0 ? widthAttr : vbWidth
  const height = heightAttr !== undefined && heightAttr > 0 ? heightAttr : vbHeight
  if (!(width > 0) || !(height > 0) || !Number.isFinite(width) || !Number.isFinite(height))
    throw new Error('EPS 尺寸无效')
  let rootMatrix: SvgMatrix
  let rootClip = false
  if (hasViewBox) {
    const vx = viewBox[0]
    const vy = viewBox[1]
    const fit = fitAspectRect(0, 0, width, height, vbWidth, vbHeight, attr(root, 'preserveAspectRatio'))
    const sx = fit.drawW / vbWidth
    const sy = fit.drawH / vbHeight
    rootMatrix = [sx, 0, 0, -sy, fit.drawX - vx * sx, height - fit.drawY + vy * sy]
    rootClip = fit.clipBox
  } else {
    rootMatrix = [1, 0, 0, -1, 0, height]
  }
  const builder = new EpsBuilder(root, vbWidth || width, vbHeight || height)
  const body = builder.body()
  const titleText = psiString(title || attr(root, 'aria-label') || 'Futureox Design')
  const prolog = ['/FutureoxEps 1 def']
  if (builder.usesDisplayP3) prolog.push(DISPLAY_P3_COLORSPACE_PROLOG)
  const rootClipLines = rootClip
    ? [`newpath 0 0 moveto ${num(width)} 0 lineto ${num(width)} ${num(height)} lineto 0 ${num(height)} lineto closepath clip newpath`]
    : []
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
    ...rootClipLines,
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
