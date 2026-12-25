/** Pure-local canvas code layer model and bounded draw command contract.
 * Code runs only inside the zero-network QuickJS sandbox module; this file
 * contains inert document validation, import extraction and command checks
 * shared by the inspector preview and canvas drawing helper. */

import { CSS_NAMED_COLORS } from './css-color-names'

export const CODE_LAYER_MAX_SOURCE_CHARS = 32768
export const CODE_LAYER_MAX_COMMANDS = 1024
export const CODE_LAYER_MAX_PATH_POINTS = 512
export const CODE_LAYER_MAX_TEXT_CHARS = 256
export const CODE_LAYER_MAX_SIDE = 2048
export const CODE_LAYER_SANDBOX_LIMITS = Object.freeze({
  sourceChars: CODE_LAYER_MAX_SOURCE_CHARS,
  runtimeMs: 120,
  memoryBytes: 16 * 1024 * 1024,
  stackBytes: 512 * 1024,
  maxCommands: CODE_LAYER_MAX_COMMANDS,
  maxPathPoints: CODE_LAYER_MAX_PATH_POINTS,
  maxTextChars: CODE_LAYER_MAX_TEXT_CHARS,
})

export type CodeLayer = {
  language: 'javascript'
  source: string
  entry?: 'render'
  autoplay?: boolean
  revision?: number
}

export type CodeLayerColorCommand = {
  op: 'clear' | 'fillRect' | 'strokeRect' | 'fillText' | 'line' | 'circle' | 'path'
  [key: string]: unknown
}

export type CodeLayerRunResult =
  | { ok: true; commands: CodeLayerColorCommand[]; width: number; height: number; elapsedMs: number }
  | { ok: false; code: 'code_layer_invalid' | 'code_layer_error' | 'code_layer_timeout' | 'code_layer_limit' | 'code_layer_aborted'; message: string }

export type CodeLayerLimits = {
  sourceChars: number
  runtimeMs: number
  memoryBytes: number
  stackBytes: number
  maxCommands: number
  maxPathPoints: number
  maxTextChars: number
}

const CODE_LAYER_KEYS = new Set(['language', 'source', 'entry', 'autoplay', 'revision'])
const HEX_COLOR_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/
const CSS_NUMBER_RE = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i
const CSS_PERCENT_RE = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?%$/i
const CSS_ANGLE_RE = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?(?:deg|rad|grad|turn)?$/i
const CSS_COLOR4_SPACES = new Set([
  'srgb', 'srgb-linear', 'display-p3', 'a98-rgb', 'prophoto-rgb', 'rec2020', 'xyz', 'xyz-d50', 'xyz-d65',
])
const PATH_COMMANDS = new Set(['clear', 'fillRect', 'strokeRect', 'fillText', 'line', 'circle', 'path'])

const isFiniteCssNumber = (token: string) => CSS_NUMBER_RE.test(token) && Number.isFinite(Number(token))
const isFiniteCssPercent = (token: string) => CSS_PERCENT_RE.test(token) && Number.isFinite(Number(token.slice(0, -1)))
const isFiniteCssNumOrPct = (token: string) => isFiniteCssNumber(token) || isFiniteCssPercent(token)
const isFiniteCssAngle = (token: string) => {
  if (!CSS_ANGLE_RE.test(token)) return false
  const num = token.replace(/(?:deg|rad|grad|turn)$/i, '')
  return Number.isFinite(Number(num))
}

function parseCssFunctionalParts(body: string): { channels: string[]; alpha?: string; legacy: boolean } | null {
  const trimmed = body.trim()
  if (!trimmed) return null
  if (trimmed.includes(',')) {
    if (trimmed.includes('/')) return null
    const parts = trimmed.split(',').map(part => part.trim())
    if (parts.some(part => !part) || (parts.length !== 3 && parts.length !== 4)) return null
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

function validFunctionalCssColor(trimmed: string): boolean {
  const match = /^([a-z]+)\(([^()]+)\)$/i.exec(trimmed)
  if (!match) return false
  const fn = match[1].toLowerCase()
  const body = match[2].trim()
  if (fn === 'rgb' || fn === 'rgba') {
    const parts = parseCssFunctionalParts(body)
    if (!parts || !parts.channels.every(isFiniteCssNumOrPct)) return false
    if (parts.legacy && new Set(parts.channels.map(ch => ch.endsWith('%'))).size > 1) return false
    return parts.alpha === undefined || isFiniteCssNumOrPct(parts.alpha)
  }
  if (fn === 'hsl' || fn === 'hsla') {
    const parts = parseCssFunctionalParts(body)
    if (!parts || !isFiniteCssAngle(parts.channels[0])) return false
    const checkSL = parts.legacy ? isFiniteCssPercent : isFiniteCssNumOrPct
    if (!checkSL(parts.channels[1]) || !checkSL(parts.channels[2])) return false
    return parts.alpha === undefined || isFiniteCssNumOrPct(parts.alpha)
  }
  if (fn === 'hwb') {
    const parts = parseCssFunctionalParts(body)
    if (!parts || parts.legacy) return false
    if (!isFiniteCssAngle(parts.channels[0]) || !isFiniteCssNumOrPct(parts.channels[1]) || !isFiniteCssNumOrPct(parts.channels[2]))
      return false
    return parts.alpha === undefined || isFiniteCssNumOrPct(parts.alpha)
  }
  if (fn === 'lab' || fn === 'oklab') {
    const parts = parseCssFunctionalParts(body)
    if (!parts || parts.legacy || !parts.channels.every(isFiniteCssNumOrPct)) return false
    return parts.alpha === undefined || isFiniteCssNumOrPct(parts.alpha)
  }
  if (fn === 'lch' || fn === 'oklch') {
    const parts = parseCssFunctionalParts(body)
    if (!parts || parts.legacy) return false
    if (!isFiniteCssNumOrPct(parts.channels[0]) || !isFiniteCssNumOrPct(parts.channels[1]) || !isFiniteCssAngle(parts.channels[2]))
      return false
    return parts.alpha === undefined || isFiniteCssNumOrPct(parts.alpha)
  }
  if (fn === 'color') {
    if (body.includes(',')) return false
    const slashParts = body.split('/')
    if (slashParts.length > 2) return false
    const tokens = slashParts[0].trim().split(/\s+/).filter(Boolean)
    if (tokens.length !== 4 || !CSS_COLOR4_SPACES.has(tokens[0].toLowerCase())) return false
    if (!tokens.slice(1).every(isFiniteCssNumOrPct)) return false
    if (slashParts.length === 2) {
      const alpha = slashParts[1].trim()
      if (!alpha || /\s/.test(alpha) || !isFiniteCssNumOrPct(alpha)) return false
    }
    return true
  }
  return false
}

const wellFormed = (value: string) => {
  for (let i = 0; i < value.length; i++) {
    const c = value.charCodeAt(i)
    if (c >= 0xd800 && c <= 0xdbff) {
      const next = value.charCodeAt(++i)
      if (!(next >= 0xdc00 && next <= 0xdfff)) return false
    } else if (c >= 0xdc00 && c <= 0xdfff) return false
  }
  return true
}

export function validCodeLayerColor(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 128) return false
  if (/[\u0000-\u001f\u007f]/.test(value)) return false
  if (/url\s*\(|expression\s*\(|javascript:|var\s*\(|calc\s*\(/i.test(value)) return false
  const trimmed = value.trim()
  if (!trimmed) return false
  if (HEX_COLOR_RE.test(trimmed)) return true
  const lower = trimmed.toLowerCase()
  if (lower === 'transparent' || Object.hasOwn(CSS_NAMED_COLORS, lower)) return true
  return validFunctionalCssColor(trimmed)
}

export function codeLayerError(value: unknown): string | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return '代码图层数据无效'
  const layer = value as Record<string, unknown>
  if (Object.keys(layer).some(key => !CODE_LAYER_KEYS.has(key))) return '代码图层包含未知字段'
  if (layer.language !== 'javascript') return '仅支持本地 javascript 代码图层'
  if (typeof layer.source !== 'string' || !layer.source.trim() || layer.source.length > CODE_LAYER_MAX_SOURCE_CHARS)
    return `代码图层源码必须在 1–${CODE_LAYER_MAX_SOURCE_CHARS} 字符以内`
  if (!wellFormed(layer.source) || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(layer.source))
    return '代码图层源码包含无效字符'
  if (layer.entry !== undefined && layer.entry !== 'render') return '代码图层入口仅支持 render'
  if (layer.autoplay !== undefined && typeof layer.autoplay !== 'boolean') return '代码图层 autoplay 标记无效'
  if (layer.revision !== undefined && (typeof layer.revision !== 'number' || !Number.isInteger(layer.revision) || layer.revision < 0 || layer.revision > 1e7))
    return '代码图层 revision 无效'
  return undefined
}

/** An imported code layer is admitted as executable only when its bounded JS
 * source declares a local render entry point or draws through the sandbox
 * context. Unknown/opaque Figma payloads stay explicit placeholders instead
 * of being executed speculatively. */
export function isExecutableCodeLayerSource(source: string): boolean {
  if (typeof source !== 'string' || !source.trim() || source.length > CODE_LAYER_MAX_SOURCE_CHARS) return false
  if (!wellFormed(source) || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(source)) return false
  return /\bfunction\s+render\s*\(/.test(source) ||
    /\b(?:const|let|var)\s+render\s*=/.test(source) ||
    /\brender\s*=\s*(?:function\b|\()/.test(source) ||
    /\b(?:ctx|canvas)\s*\.\s*(?:fillRect|strokeRect|fillText|clear|line|circle|beginPath)\b/.test(source)
}

function extractSource(record: any): string | undefined {
  const candidates: unknown[] = [
    record?.codeLayer,
    record?.codeLayerSource,
    record?.codeLayerData,
    record?.codeLayer?.source,
    record?.codeLayer?.code,
    record?.codeLayerData?.source,
    record?.codeLayerData?.code,
    record?.codeSandboxData?.source,
    record?.codeSandboxData?.code,
  ]
  for (const value of candidates) {
    if (typeof value === 'string') return value
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      const inner = (value as Record<string, unknown>).source ?? (value as Record<string, unknown>).code ?? (value as Record<string, unknown>).script
      if (typeof inner === 'string') return inner
    }
  }
  return undefined
}

/** Map a supported `.fig` CODE_LAYER record to a bounded local source model.
 * Returns undefined when the payload is too large, malformed or has no
 * recognizable executable entry point; callers keep the placeholder note. */
export function figCodeLayerFromRecord(record: any): CodeLayer | undefined {
  const source = extractSource(record)
  if (source === undefined || !isExecutableCodeLayerSource(source)) return undefined
  const entry = record?.codeLayer?.entry
  if (entry !== undefined && entry !== 'render') return undefined
  const layer: CodeLayer = { language: 'javascript', source, entry: 'render' }
  return codeLayerError(layer) ? undefined : layer
}

function finiteNumber(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max
}

function validCommand(raw: unknown, maxPoints: number, maxText: number): raw is CodeLayerColorCommand {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false
  const c = raw as Record<string, unknown>
  if (typeof c.op !== 'string' || !PATH_COMMANDS.has(c.op)) return false
  const color = (value: unknown) => value === undefined || validCodeLayerColor(value)
  switch (c.op) {
    case 'clear':
      return Object.keys(c).every(k => k === 'op' || k === 'color') && color(c.color)
    case 'fillRect':
      return Object.keys(c).every(k => ['op', 'x', 'y', 'width', 'height', 'color'].includes(k)) &&
        [c.x, c.y, c.width, c.height].every(v => finiteNumber(v, -1e5, 1e5)) &&
        validCodeLayerColor(c.color)
    case 'strokeRect':
      return Object.keys(c).every(k => ['op', 'x', 'y', 'width', 'height', 'color', 'lineWidth'].includes(k)) &&
        [c.x, c.y, c.width, c.height].every(v => finiteNumber(v, -1e5, 1e5)) &&
        validCodeLayerColor(c.color) && finiteNumber(c.lineWidth, 0, 1024)
    case 'line':
      return Object.keys(c).every(k => ['op', 'x1', 'y1', 'x2', 'y2', 'color', 'lineWidth'].includes(k)) &&
        [c.x1, c.y1, c.x2, c.y2].every(v => finiteNumber(v, -1e5, 1e5)) &&
        validCodeLayerColor(c.color) && finiteNumber(c.lineWidth, 0, 1024)
    case 'fillText':
      return Object.keys(c).every(k => ['op', 'text', 'x', 'y', 'color', 'fontSize', 'font'].includes(k)) &&
        typeof c.text === 'string' && c.text.length <= maxText && wellFormed(c.text) &&
        [c.x, c.y].every(v => finiteNumber(v, -1e5, 1e5)) &&
        validCodeLayerColor(c.color) && finiteNumber(c.fontSize, 1, 512) &&
        (c.font === undefined || (typeof c.font === 'string' && c.font.length <= 64 && /^[A-Za-z0-9 _.,-]+$/.test(c.font)))
    case 'circle':
      return Object.keys(c).every(k => ['op', 'x', 'y', 'radius', 'fill', 'stroke', 'lineWidth'].includes(k)) &&
        finiteNumber(c.x, -1e5, 1e5) && finiteNumber(c.y, -1e5, 1e5) && finiteNumber(c.radius, 0, 1e5) &&
        color(c.fill) && color(c.stroke) && (c.lineWidth === undefined || finiteNumber(c.lineWidth, 0, 1024))
    case 'path': {
      const validPoints = (pts: unknown): pts is [number, number][] =>
        Array.isArray(pts) &&
        pts.every(point => Array.isArray(point) && point.length === 2 && point.every(v => finiteNumber(v, -1e5, 1e5)))
      if (!color(c.fill) || !color(c.stroke) || (c.lineWidth !== undefined && !finiteNumber(c.lineWidth, 0, 1024)))
        return false
      if (c.subpaths !== undefined) {
        if (!Object.keys(c).every(k => ['op', 'subpaths', 'fill', 'stroke', 'lineWidth'].includes(k))) return false
        if (!Array.isArray(c.subpaths) || c.subpaths.length === 0 || c.subpaths.length > maxPoints) return false
        let totalPoints = 0
        for (const sub of c.subpaths) {
          if (!sub || typeof sub !== 'object' || Array.isArray(sub)) return false
          const s = sub as Record<string, unknown>
          if (!Object.keys(s).every(k => k === 'points' || k === 'close')) return false
          if (typeof s.close !== 'boolean' || !validPoints(s.points)) return false
          totalPoints += s.points.length
          if (totalPoints > maxPoints) return false
        }
        return true
      }
      return Object.keys(c).every(k => ['op', 'points', 'close', 'fill', 'stroke', 'lineWidth'].includes(k)) &&
        validPoints(c.points) && c.points.length <= maxPoints && typeof c.close === 'boolean'
    }
    default: return false
  }
}

/** Validate guest-recorded draw commands before any canvas mutation. */
export function sanitizeCodeLayerCommands(raw: unknown, limits: Pick<CodeLayerLimits, 'maxCommands' | 'maxPathPoints' | 'maxTextChars'> = CODE_LAYER_SANDBOX_LIMITS): CodeLayerColorCommand[] {
  if (!Array.isArray(raw)) throw new Error('code_layer_limit: draw commands must be an array')
  const maxCommands = Math.min(CODE_LAYER_MAX_COMMANDS, Math.max(1, Math.floor(limits.maxCommands)))
  const maxPoints = Math.min(CODE_LAYER_MAX_PATH_POINTS, Math.max(1, Math.floor(limits.maxPathPoints)))
  const maxText = Math.min(CODE_LAYER_MAX_TEXT_CHARS, Math.max(1, Math.floor(limits.maxTextChars)))
  if (raw.length > maxCommands) throw new Error('code_layer_limit: too many draw commands')
  return raw.map(command => {
    if (!validCommand(command, maxPoints, maxText)) throw new Error('code_layer_limit: invalid draw command')
    return command
  })
}

/** Resolve caller policy without allowing it to widen host limits. */
export function resolveCodeLayerLimits(overrides?: Partial<CodeLayerLimits>): CodeLayerLimits {
  const base = CODE_LAYER_SANDBOX_LIMITS
  const narrow = (key: keyof CodeLayerLimits) => {
    const requested = overrides?.[key]
    if (typeof requested !== 'number' || !Number.isFinite(requested) || requested <= 0) return base[key]
    return Math.min(base[key], Math.floor(requested))
  }
  return {
    sourceChars: narrow('sourceChars'),
    runtimeMs: narrow('runtimeMs'),
    memoryBytes: narrow('memoryBytes'),
    stackBytes: narrow('stackBytes'),
    maxCommands: narrow('maxCommands'),
    maxPathPoints: narrow('maxPathPoints'),
    maxTextChars: narrow('maxTextChars'),
  }
}

export function clampCodeLayerSize(width: number, height: number): { width: number; height: number } {
  const clamp = (value: number) => Number.isFinite(value) ? Math.max(1, Math.min(CODE_LAYER_MAX_SIDE, Math.round(value))) : 1
  return { width: clamp(width), height: clamp(height) }
}

type Canvas2DLike = Pick<CanvasRenderingContext2D,
  'clearRect' | 'fillRect' | 'strokeRect' | 'beginPath' | 'moveTo' | 'lineTo' | 'closePath' | 'fill' | 'stroke' |
  'fillText' | 'arc' | 'setLineDash'> & {
  fillStyle: string | CanvasGradient | CanvasPattern
  strokeStyle: string | CanvasGradient | CanvasPattern
  lineWidth: number
  font: string
  textBaseline?: CanvasTextBaseline
}

/** Draw validated commands on a bounded 2D canvas. UI previews only; the
 * commands contain no code, URL or network references. */
export function drawCodeLayerCommands(context: Canvas2DLike, commands: readonly CodeLayerColorCommand[], width: number, height: number): void {
  const { width: w, height: h } = clampCodeLayerSize(width, height)
  context.setLineDash?.([])
  context.textBaseline = 'alphabetic'
  for (const raw of commands) {
    const c = raw as Record<string, any>
    if (c.op === 'clear') {
      context.fillStyle = c.color ?? '#000000'
      context.fillRect(0, 0, w, h)
    } else if (c.op === 'fillRect') {
      context.fillStyle = c.color
      context.fillRect(c.x, c.y, c.width, c.height)
    } else if (c.op === 'strokeRect') {
      context.strokeStyle = c.color
      context.lineWidth = c.lineWidth
      context.strokeRect(c.x, c.y, c.width, c.height)
    } else if (c.op === 'line') {
      context.strokeStyle = c.color
      context.lineWidth = c.lineWidth
      context.beginPath()
      context.moveTo(c.x1, c.y1)
      context.lineTo(c.x2, c.y2)
      context.stroke()
    } else if (c.op === 'fillText') {
      context.fillStyle = c.color
      context.font = `${Math.max(1, c.fontSize)}px ${c.font || 'sans-serif'}`
      context.fillText(c.text, c.x, c.y)
    } else if (c.op === 'circle') {
      context.beginPath()
      context.arc(c.x, c.y, c.radius, 0, Math.PI * 2)
      if (c.fill) { context.fillStyle = c.fill; context.fill() }
      if (c.stroke) { context.strokeStyle = c.stroke; context.lineWidth = c.lineWidth ?? 1; context.stroke() }
    } else if (c.op === 'path') {
      const subpaths: Array<{ points: [number, number][]; close: boolean }> = Array.isArray(c.subpaths)
        ? c.subpaths
        : Array.isArray(c.points) && c.points.length
          ? [{ points: c.points, close: Boolean(c.close) }]
          : []
      if (!subpaths.some(sub => sub.points.length)) continue
      context.beginPath()
      for (const sub of subpaths) {
        if (!sub.points.length) continue
        context.moveTo(sub.points[0][0], sub.points[0][1])
        for (let i = 1; i < sub.points.length; i++) context.lineTo(sub.points[i][0], sub.points[i][1])
        if (sub.close) context.closePath()
      }
      if (c.fill) { context.fillStyle = c.fill; context.fill() }
      if (c.stroke) { context.strokeStyle = c.stroke; context.lineWidth = c.lineWidth ?? 1; context.stroke() }
    }
  }
}
