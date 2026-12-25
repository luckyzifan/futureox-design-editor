import {defaultColorSettings,validColor} from './color'
import {CSS_NAMED_COLORS} from './css-color-names'
import {emptySystem} from './design-system'
import { clamp } from './shared/format-helpers'
import type { DesignDocument } from './model'

/** SVG #RGB literals always describe sRGB, even beside a P3 shape.
 * Assign a profile only for explicit colors on actually admitted layers. */
export function assignSvgProfile(doc:DesignDocument) {
  const nodes=Object.values(doc.nodes)
  const paints=nodes.flatMap(n=>[...n.fills,...n.strokes.map(s=>s.paint)])
  // Explicit interpolation, including the straight RGB marker that keeps SVG
  // stop alpha independent, is a schema-38 paint feature.
  if(paints.some(p=>p.colorInterpolation != null)&&doc.schemaVersion<38) doc.schemaVersion=38
  if(paints.some(p=>p.colorInterpolation==='oklab'||p.colorInterpolation==='oklch')) {
    const system=doc.designSystem ??= emptySystem()
    const metadata=system.sketchContainers ??= {}
    metadata.sketchDocumentColorSpace=1
  }
  const p3=(color:string)=>color.startsWith('color(display-p3 ')
  const colors=[
    ...paints.flatMap(p=>[p.color,...p.stops.map(s=>s.color)]),
    ...nodes.flatMap(n=>[
      ...(n.textRuns??[]).flatMap(run=>run.color?[run.color]:[]),
      ...(n.effects??[]).flatMap(effect=>effect.color?[effect.color]:[]),
    ]),
  ]
  if(!colors.some(p3))return
  const tagged=(color:string)=>/^#[0-9a-f]{6}$/i.test(color)
    ? 'color(srgb '+[1,3,5].map(i=>parseInt(color.slice(i,i+2),16)/255).join(' ')+')' : color
  for(const p of paints){
    p.color=tagged(p.color)
    if(p.kind==='linear' || p.kind==='radial'){
      const hasP3=p.stops.some(s=>p3(s.color))
      const allP3=p.stops.every(s=>p3(s.color))
      if(hasP3 && !allP3)
        throw Error('SVG 单个渐变同时混用 Display P3 与其他色彩空间的色标。无法无损确定插值方式。')
      if(!hasP3){
        for(const s of p.stops) s.color=tagged(s.color)
      }
      // SVG stop-opacity is independent of straight RGB interpolation.
      p.colorInterpolation??='rgb'
      if(doc.schemaVersion<38) doc.schemaVersion=38
    }
  }
  for(const node of nodes){
    for(const run of node.textRuns??[])if(run.color) run.color=tagged(run.color)
    for(const effect of node.effects)if(effect.color) effect.color=tagged(effect.color)
  }
  doc.colorManagement={...defaultColorSettings(),documentSpace:'display-p3',compositingSpace:'display-p3'}
  doc.rasterProfile='figma'
}

/** Preserve stop coordinates and opacity for P3, sRGB, and #rrggbb stops. */
export function svgStopOpacity(value:string,opacity:number) {
  if (!Number.isFinite(opacity) || opacity < 0 || opacity > 1) throw new Error('SVG 渐变色标透明度必须为 0–1')
  if (opacity===1)return value
  const p3Match=/^color\(display-p3 ([^/]+?)(?:\s*\/\s*([^)]*))?\)$/.exec(value)
  if (p3Match) return 'color(display-p3 '+p3Match[1].trim()+' / '+(Number(p3Match[2]??1)*opacity)+')'
  const srgbMatch=/^color\(srgb ([^/]+?)(?:\s*\/\s*([^)]*))?\)$/.exec(value)
  if (srgbMatch) return 'color(srgb '+srgbMatch[1].trim()+' / '+(Number(srgbMatch[2]??1)*opacity)+')'
  if (/^#[0-9a-f]{6}$/i.test(value)) {
    const channels = [1, 3, 5].map(i => parseInt(value.slice(i, i + 2), 16) / 255)
    return `color(srgb ${channels.join(' ')} / ${opacity})`
  }
  throw new Error('当前 SVG 导入不支持此色标透明度')
}

export type ParsedSvgColor = Readonly<{ color: string; alpha: number }>

const NUMBER_RE = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i
const PERCENT_RE = /^([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?)%$/i
const ANGLE_RE = /^([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?)(deg|rad|grad|turn)?$/i

function byteHex(value: number): string {
  return clamp(Math.round(value), 0, 255).toString(16).padStart(2, '0')
}

function rgbToHex(r: number, g: number, b: number): string {
  return `#${byteHex(r)}${byteHex(g)}${byteHex(b)}`
}

function parseAlphaToken(raw: string): number | null {
  const trimmed = raw.trim()
  const pct = PERCENT_RE.exec(trimmed)
  if (pct) {
    const n = Number(pct[1])
    return Number.isFinite(n) ? clamp(n / 100, 0, 1) : null
  }
  if (NUMBER_RE.test(trimmed)) {
    const n = Number(trimmed)
    return Number.isFinite(n) ? clamp(n, 0, 1) : null
  }
  return null
}

function parseRgbChannel(raw: string): { value: number; percent: boolean } | null {
  const trimmed = raw.trim()
  const pct = PERCENT_RE.exec(trimmed)
  if (pct) {
    const n = Number(pct[1])
    return Number.isFinite(n) ? { value: (clamp(n, 0, 100) * 255) / 100, percent: true } : null
  }
  if (NUMBER_RE.test(trimmed)) {
    const n = Number(trimmed)
    return Number.isFinite(n) ? { value: clamp(n, 0, 255), percent: false } : null
  }
  return null
}

function parseFunctionalArgs(body: string): { channels: string[]; alpha?: string; legacy: boolean } | null {
  const trimmed = body.trim()
  if (!trimmed) return null
  if (trimmed.includes(',')) {
    if (trimmed.includes('/')) return null
    const parts = trimmed.split(',').map(part => part.trim())
    if (parts.some(part => !part)) return null
    if (parts.length !== 3 && parts.length !== 4) return null
    return { channels: parts.slice(0, 3), alpha: parts[3], legacy: true }
  }
  const slashParts = trimmed.split('/')
  if (slashParts.length > 2) return null
  const channels = slashParts[0].trim().split(/\s+/).filter(Boolean)
  if (channels.length !== 3) return null
  if (slashParts.length === 2) {
    const alpha = slashParts[1].trim()
    if (!alpha || /\s/.test(alpha)) return null
    return { channels, alpha, legacy: false }
  }
  return { channels, legacy: false }
}

function parseRgbFunction(body: string): ParsedSvgColor | null {
  const args = parseFunctionalArgs(body)
  if (!args) return null
  const parsed = args.channels.map(parseRgbChannel)
  if (parsed.some(item => item === null)) return null
  const channels = parsed as Array<{ value: number; percent: boolean }>
  // Legacy comma syntax forbids mixing integer/number and percentage channels.
  if (args.legacy && new Set(channels.map(item => item.percent)).size > 1) return null
  const alpha = args.alpha === undefined ? 1 : parseAlphaToken(args.alpha)
  if (alpha === null) return null
  return { color: rgbToHex(channels[0].value, channels[1].value, channels[2].value), alpha }
}

function parseHueDegrees(raw: string): number | null {
  const match = ANGLE_RE.exec(raw.trim())
  if (!match) return null
  const amount = Number(match[1])
  if (!Number.isFinite(amount)) return null
  const unit = (match[2] || 'deg').toLowerCase()
  const deg = unit === 'rad'
    ? amount * (180 / Math.PI)
    : unit === 'grad'
      ? amount * 0.9
      : unit === 'turn'
        ? amount * 360
        : amount
  return ((deg % 360) + 360) % 360
}

function parseHslPercent(raw: string, allowNumber: boolean): number | null {
  const trimmed = raw.trim()
  const pct = PERCENT_RE.exec(trimmed)
  if (pct) {
    const n = Number(pct[1])
    return Number.isFinite(n) ? clamp(n, 0, 100) / 100 : null
  }
  if (allowNumber && NUMBER_RE.test(trimmed)) {
    const n = Number(trimmed)
    return Number.isFinite(n) ? clamp(n, 0, 100) / 100 : null
  }
  return null
}

function hslToRgbHex(h: number, s: number, l: number): string {
  const f = (n: number) => {
    const k = (n + h / 30) % 12
    const a = s * Math.min(l, 1 - l)
    return l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1))
  }
  return rgbToHex(f(0) * 255, f(8) * 255, f(4) * 255)
}

function parseHslFunction(body: string): ParsedSvgColor | null {
  const args = parseFunctionalArgs(body)
  if (!args) return null
  const h = parseHueDegrees(args.channels[0])
  const s = parseHslPercent(args.channels[1], !args.legacy)
  const l = parseHslPercent(args.channels[2], !args.legacy)
  if (h === null || s === null || l === null) return null
  const alpha = args.alpha === undefined ? 1 : parseAlphaToken(args.alpha)
  if (alpha === null) return null
  return { color: hslToRgbHex(h, s, l), alpha }
}

function formatNormalizedUnit(value: number): string {
  const rounded = Number(value.toPrecision(12))
  return String(Object.is(rounded, -0) ? 0 : rounded)
}

function normalizeColorFunctionToken(raw: string): { text: string; value: number } | null {
  const trimmed = raw.trim()
  const pct = PERCENT_RE.exec(trimmed)
  if (pct) {
    const n = Number(pct[1])
    if (!Number.isFinite(n)) return null
    const normalized = n / 100
    return { text: formatNormalizedUnit(normalized), value: normalized }
  }
  if (NUMBER_RE.test(trimmed)) {
    const n = Number(trimmed)
    if (!Number.isFinite(n)) return null
    return { text: trimmed.toLowerCase(), value: n }
  }
  return null
}

function canonicalizeColorFunction(source: string, space: 'display-p3' | 'srgb'): string | null {
  const match = new RegExp(`^color\\(\\s*${space}\\s+([^()]+)\\)$`, 'i').exec(source)
  if (!match) return null
  const body = match[1].trim()
  if (!body || body.includes(',')) return null
  const slashParts = body.split('/')
  if (slashParts.length > 2) return null
  const rawChannels = slashParts[0].trim().split(/\s+/).filter(Boolean)
  if (rawChannels.length !== 3) return null
  const channels = rawChannels.map(normalizeColorFunctionToken)
  if (channels.some(ch => ch === null)) return null
  const parsedChannels = channels as Array<{ text: string; value: number }>
  if (parsedChannels.some(ch => ch.value < 0 || ch.value > 1)) return null
  if (slashParts.length === 2) {
    const rawAlpha = slashParts[1].trim()
    if (!rawAlpha || /\s/.test(rawAlpha)) return null
    const alpha = normalizeColorFunctionToken(rawAlpha)
    if (!alpha || alpha.value < 0 || alpha.value > 1) return null
    return `color(${space} ${parsedChannels.map(ch => ch.text).join(' ')} / ${alpha.text})`
  }
  return `color(${space} ${parsedChannels.map(ch => ch.text).join(' ')})`
}

/** Pure-CPU CSS color parser with alpha support: zero Canvas2D dependency so
 * Worker, Node, and Chromium environments produce identical results. */
export function svgColorWithAlphaParser(): (value: string) => ParsedSvgColor {
  const cache = new Map<string, ParsedSvgColor>()
  return (value: string): ParsedSvgColor => {
    const cached = cache.get(value)
    if (cached !== undefined) return cached
    const source = value.trim()
    let result: ParsedSvgColor
    if (/^#[0-9a-f]{6}$/i.test(source)) {
      result = { color: source.toLowerCase(), alpha: 1 }
    } else if (/^#[0-9a-f]{3}$/i.test(source)) {
      result = { color: '#' + [...source.slice(1)].map(c => c + c).join('').toLowerCase(), alpha: 1 }
    } else if (/^#[0-9a-f]{8}$/i.test(source)) {
      const alpha = parseInt(source.slice(7, 9), 16) / 255
      result = { color: source.slice(0, 7).toLowerCase(), alpha }
    } else if (/^#[0-9a-f]{4}$/i.test(source)) {
      const hex = '#' + [...source.slice(1, 4)].map(c => c + c).join('').toLowerCase()
      const a = source[4] + source[4]
      result = { color: hex, alpha: parseInt(a, 16) / 255 }
    } else if (/^color\(\s*display-p3\b/i.test(source)) {
      const canonical = canonicalizeColorFunction(source, 'display-p3')
      if (!canonical || !validColor(canonical, true)) throw Error('无效的 Display P3 SVG 颜色或超出 SDR 范围')
      result = { color: canonical, alpha: 1 }
    } else if (/^color\(\s*srgb\b/i.test(source)) {
      const canonical = canonicalizeColorFunction(source, 'srgb')
      if (!canonical || !validColor(canonical, false)) throw Error(`不支持的 SVG 颜色 ${value}`)
      result = { color: canonical, alpha: 1 }
    } else {
      const keyword = source.toLowerCase()
      if (keyword === 'transparent') {
        result = { color: '#000000', alpha: 0 }
      } else if (Object.hasOwn(CSS_NAMED_COLORS, keyword)) {
        result = { color: CSS_NAMED_COLORS[keyword], alpha: 1 }
      } else {
        const rgbMatch = /^rgba?\(([^()]+)\)$/i.exec(source)
        const hslMatch = !rgbMatch ? /^hsla?\(([^()]+)\)$/i.exec(source) : null
        const parsed = rgbMatch
          ? parseRgbFunction(rgbMatch[1])
          : hslMatch
            ? parseHslFunction(hslMatch[1])
            : null
        if (!parsed) throw new Error(`不支持的 SVG 颜色 ${value}`)
        result = parsed
      }
    }
    cache.set(value, result)
    return result
  }
}

/** One cache per import: pure-CPU CSS color parser returning a canonical color string. */
export function svgColorParser() {
  const parseWithAlpha = svgColorWithAlphaParser()
  return (value: string): string => {
    const parsed = parseWithAlpha(value)
    return parsed.alpha === 1 ? parsed.color : svgStopOpacity(parsed.color, parsed.alpha)
  }
}
