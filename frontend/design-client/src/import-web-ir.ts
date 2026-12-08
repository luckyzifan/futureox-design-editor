/**
 * Fail-closed Web Clipper IR (`FRAME | TEXT | RECTANGLE`) -> Futureox native
 * `DesignDocument` importer.
 *
 * Bridges browser DOM capture trees into native editable vector/frame/text
 * layers without storing raw HTML blobs or relying on iframe fallbacks.
 *
 * Security & correctness invariants:
 * - Strict host-owned bounds on node count, nesting depth, text length, and
 *   embedded raster data URI byte size.
 * - Image fills accept ONLY validated embedded raster data URIs
 *   (`isEmbeddedRasterUri`) — remote URLs, `javascript:`, `file:`, and
 *   arbitrary schemes fail closed immediately.
 * - Absolute document coordinates are converted deterministically into
 *   parent-relative affine transforms, and the resulting document is validated
 *   with `validateDocument()` before returning.
 */

import { isEmbeddedRasterUri } from './embedded-raster'
import type { ImportedDesign } from './import-svg'
import {
  blank,
  defaultTextStyle,
  effect,
  node as createNode,
  paint,
  stroke,
  validateDocument,
  type DesignDocument,
  type DesignNode,
  type Effect,
  type Paint,
  type Stroke,
} from './model'

export const WEB_CLIPPER_IR_VERSION = 1 as const
export const MAX_WEB_IR_NODES = 10_000
export const MAX_WEB_IR_DEPTH = 64
export const MAX_WEB_IR_DATA_URI_BYTES = 16 * 1024 * 1024
export const MAX_WEB_IR_TEXT_CHARS = 100_000

export interface WebIrColorObject {
  readonly r: number
  readonly g: number
  readonly b: number
  readonly a?: number
}

export type WebIrColor = string | WebIrColorObject

export type WebIrFill =
  | {
      readonly type: 'SOLID'
      readonly color: WebIrColor
      readonly opacity?: number
      readonly visible?: boolean
    }
  | {
      readonly type: 'IMAGE'
      readonly dataUri: string
      readonly scaleMode?: 'FILL' | 'FIT' | 'STRETCH'
      readonly opacity?: number
      readonly visible?: boolean
    }

export interface WebIrStroke {
  readonly color: WebIrColor
  readonly opacity?: number
  readonly visible?: boolean
}

export interface WebIrShadowEffect {
  readonly type: 'DROP_SHADOW'
  readonly color: WebIrColor
  readonly offset: { readonly x: number; readonly y: number }
  readonly radius: number
  readonly spread?: number
  readonly opacity?: number
  readonly visible?: boolean
}

export interface WebIrTextStyle {
  readonly fontFamily?: string
  readonly fontSize: number
  readonly fontWeight?: number
  readonly lineHeight?: number | { readonly value: number; readonly unit: 'PIXELS' | 'PERCENT' | 'AUTO' }
  readonly letterSpacing?: number
  readonly textAlign?: 'LEFT' | 'CENTER' | 'RIGHT' | 'JUSTIFIED'
  readonly color?: WebIrColor
}

export interface WebIrNode {
  readonly type: 'FRAME' | 'RECTANGLE' | 'TEXT'
  readonly name?: string
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
  readonly opacity?: number
  readonly visible?: boolean
  readonly clipsContent?: boolean
  readonly cornerRadius?: number
  readonly rectangleCornerRadii?: readonly [number, number, number, number]
  readonly fills?: readonly WebIrFill[]
  readonly strokes?: readonly WebIrStroke[]
  readonly strokeWeight?: number
  readonly effects?: readonly WebIrShadowEffect[]
  readonly characters?: string
  readonly style?: WebIrTextStyle
  readonly children?: readonly WebIrNode[]
}

export interface WebClipperIr {
  readonly version: number
  readonly source?: { readonly url?: string; readonly title?: string }
  readonly fonts?: readonly { readonly family: string }[]
  readonly root: WebIrNode
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function finiteIn(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max
}

/**
 * Type guard distinguishing a Web Clipper IR payload from native Futureox
 * `.fd` / `DesignDocument` JSON (`schemaVersion`, `pages`, `nodes`).
 */
export function isWebClipperIr(value: unknown): value is WebClipperIr {
  if (!isPlainObject(value)) return false
  if ('schemaVersion' in value || 'pages' in value) return false
  if (typeof value.version !== 'number') return false
  if (!isPlainObject(value.root)) return false
  return typeof value.root.type === 'string'
}

function normalizeColor(raw: unknown, field: string): { hex: string; alpha: number } {
  if (typeof raw === 'string') {
    const s = raw.trim().toLowerCase()
    const hex3 = /^#([0-9a-f]{3})$/.exec(s)
    if (hex3) {
      const [r, g, b] = hex3[1]
      return { hex: `#${r}${r}${g}${g}${b}${b}`, alpha: 1 }
    }
    const hex6 = /^#([0-9a-f]{6})$/.exec(s)
    if (hex6) return { hex: `#${hex6[1]}`, alpha: 1 }
    const hex8 = /^#([0-9a-f]{6})([0-9a-f]{2})$/.exec(s)
    if (hex8) return { hex: `#${hex8[1]}`, alpha: Number.parseInt(hex8[2], 16) / 255 }
    const rgb = /^rgba?\(\s*([0-9.]+)\s*,\s*([0-9.]+)\s*,\s*([0-9.]+)(?:\s*,\s*([0-9.]+))?\s*\)$/.exec(s)
    if (rgb) {
      const r = Math.round(Number(rgb[1]))
      const g = Math.round(Number(rgb[2]))
      const b = Math.round(Number(rgb[3]))
      const a = rgb[4] !== undefined ? Number(rgb[4]) : 1
      if (!finiteIn(r, 0, 255) || !finiteIn(g, 0, 255) || !finiteIn(b, 0, 255) || !finiteIn(a, 0, 1)) {
        throw new Error(`Invalid Web IR color value in ${field}`)
      }
      return {
        hex: `#${r.toString(16).padStart(2, '0')}${g.toString(16).padStart(2, '0')}${b.toString(16).padStart(2, '0')}`,
        alpha: a,
      }
    }
    throw new Error(`Unsupported Web IR color string in ${field}`)
  }

  if (isPlainObject(raw)) {
    const rRaw = raw.r
    const gRaw = raw.g
    const bRaw = raw.b
    const aRaw = raw.a === undefined ? 1 : raw.a
    if (typeof rRaw !== 'number' || typeof gRaw !== 'number' || typeof bRaw !== 'number' || !finiteIn(aRaw, 0, 1)) {
      throw new Error(`Invalid Web IR RGBA object in ${field}`)
    }
    // Support normalized [0, 1] channels (Figma/Web Clipper convention) and reject invalid ranges.
    if (!finiteIn(rRaw, 0, 1) || !finiteIn(gRaw, 0, 1) || !finiteIn(bRaw, 0, 1)) {
      throw new Error(`Web IR color channels must be in [0, 1] (${field})`)
    }
    const r = Math.round(rRaw * 255)
    const g = Math.round(gRaw * 255)
    const b = Math.round(bRaw * 255)
    return {
      hex: `#${r.toString(16).padStart(2, '0')}${g.toString(16).padStart(2, '0')}${b.toString(16).padStart(2, '0')}`,
      alpha: aRaw,
    }
  }

  throw new Error(`Missing or invalid Web IR color in ${field}`)
}

function convertFill(raw: unknown): Paint {
  if (!isPlainObject(raw)) throw new Error('Invalid Web IR fill entry')
  const opacity = raw.opacity === undefined ? 1 : raw.opacity
  if (!finiteIn(opacity, 0, 1)) throw new Error('Invalid Web IR fill opacity')
  const visible = raw.visible === undefined ? true : Boolean(raw.visible)

  if (raw.type === 'SOLID') {
    const { hex, alpha } = normalizeColor(raw.color, 'fill.color')
    const p = paint(hex, 'solid')
    p.opacity = Math.max(0, Math.min(1, opacity * alpha))
    p.visible = visible
    return p
  }

  if (raw.type === 'IMAGE') {
    if (typeof raw.dataUri !== 'string' || !isEmbeddedRasterUri(raw.dataUri)) {
      throw new Error('Web IR IMAGE fill requires a validated embedded raster data URI (png/jpeg/webp/gif/tiff)')
    }
    if (raw.dataUri.length > MAX_WEB_IR_DATA_URI_BYTES) {
      throw new Error(`Web IR IMAGE data URI exceeds ${MAX_WEB_IR_DATA_URI_BYTES} bytes`)
    }
    const p = paint('#ffffff', 'image')
    p.image = raw.dataUri
    p.opacity = opacity
    p.visible = visible
    p.fit = raw.scaleMode === 'FIT' ? 'contain' : raw.scaleMode === 'STRETCH' ? 'stretch' : 'cover'
    return p
  }

  throw new Error(`Unsupported Web IR fill type: ${String(raw.type)}`)
}

function convertStrokes(rawStrokes: unknown, rawWeight: unknown): Stroke[] {
  if (rawStrokes === undefined) return []
  if (!Array.isArray(rawStrokes) || rawStrokes.length > 16) {
    throw new Error('Invalid Web IR strokes array')
  }
  const weight = rawWeight === undefined ? 1 : rawWeight
  if (!finiteIn(weight, 0, 10000)) throw new Error('Invalid Web IR strokeWeight')
  if (weight === 0) return []

  return rawStrokes.map((raw) => {
    if (!isPlainObject(raw)) throw new Error('Invalid Web IR stroke entry')
    const { hex, alpha } = normalizeColor(raw.color, 'stroke.color')
    const opacity = raw.opacity === undefined ? 1 : raw.opacity
    if (!finiteIn(opacity, 0, 1)) throw new Error('Invalid Web IR stroke opacity')
    const s = stroke(hex, weight)
    s.paint.opacity = Math.max(0, Math.min(1, opacity * alpha))
    s.visible = raw.visible === undefined ? true : Boolean(raw.visible)
    s.align = 'inside'
    return s
  })
}

function convertEffects(rawEffects: unknown): Effect[] {
  if (rawEffects === undefined) return []
  if (!Array.isArray(rawEffects) || rawEffects.length > 16) {
    throw new Error('Invalid Web IR effects array')
  }
  return rawEffects.map((raw) => {
    if (!isPlainObject(raw) || raw.type !== 'DROP_SHADOW') {
      throw new Error(`Unsupported Web IR effect type: ${isPlainObject(raw) ? String(raw.type) : 'invalid'}`)
    }
    const { hex, alpha } = normalizeColor(raw.color, 'effect.color')
    if (!isPlainObject(raw.offset) || !finiteIn(raw.offset.x, -10000, 10000) || !finiteIn(raw.offset.y, -10000, 10000)) {
      throw new Error('Invalid Web IR DROP_SHADOW offset')
    }
    if (!finiteIn(raw.radius, 0, 1000)) throw new Error('Invalid Web IR DROP_SHADOW radius')
    const spread = raw.spread === undefined ? 0 : raw.spread
    if (!finiteIn(spread, -1000, 1000)) throw new Error('Invalid Web IR DROP_SHADOW spread')
    const opacity = raw.opacity === undefined ? 1 : raw.opacity
    if (!finiteIn(opacity, 0, 1)) throw new Error('Invalid Web IR DROP_SHADOW opacity')

    const fx = effect('shadow')
    fx.x = raw.offset.x
    fx.y = raw.offset.y
    fx.radius = raw.radius
    fx.spread = spread
    fx.color = hex
    fx.opacity = Math.max(0, Math.min(1, opacity * alpha))
    fx.visible = raw.visible === undefined ? true : Boolean(raw.visible)
    return fx
  })
}

function convertRadii(raw: WebIrNode): [number, number, number, number] {
  if (raw.rectangleCornerRadii !== undefined) {
    if (
      !Array.isArray(raw.rectangleCornerRadii) ||
      raw.rectangleCornerRadii.length !== 4 ||
      !raw.rectangleCornerRadii.every(r => finiteIn(r, 0, 1e6))
    ) {
      throw new Error('Invalid Web IR rectangleCornerRadii')
    }
    return [
      raw.rectangleCornerRadii[0],
      raw.rectangleCornerRadii[1],
      raw.rectangleCornerRadii[2],
      raw.rectangleCornerRadii[3],
    ]
  }
  if (raw.cornerRadius !== undefined) {
    if (!finiteIn(raw.cornerRadius, 0, 1e6)) throw new Error('Invalid Web IR cornerRadius')
    return [raw.cornerRadius, raw.cornerRadius, raw.cornerRadius, raw.cornerRadius]
  }
  return [0, 0, 0, 0]
}

function convertLineHeight(raw: WebIrTextStyle['lineHeight'], fontSize: number): number {
  if (raw === undefined) return 1.35
  if (typeof raw === 'number') {
    if (!finiteIn(raw, 0.1, 40960)) throw new Error('Invalid Web IR text lineHeight')
    // Values > 10 are pixel line-heights; normalize into multiplier clamped to [0.1, 10].
    const mult = raw > 10 ? raw / fontSize : raw
    return Math.max(0.1, Math.min(10, Math.round(mult * 1000) / 1000))
  }
  if (isPlainObject(raw)) {
    if (raw.unit === 'AUTO') return 1.35
    if (!finiteIn(raw.value, 0.1, 40960)) throw new Error('Invalid Web IR text lineHeight object')
    const mult = raw.unit === 'PERCENT' ? raw.value / 100 : raw.value / fontSize
    return Math.max(0.1, Math.min(10, Math.round(mult * 1000) / 1000))
  }
  throw new Error('Invalid Web IR text lineHeight')
}

function mapTextAlign(raw: WebIrTextStyle['textAlign']): 'start' | 'center' | 'end' | 'justify' {
  switch (raw) {
    case 'CENTER':
      return 'center'
    case 'RIGHT':
      return 'end'
    case 'JUSTIFIED':
      return 'justify'
    case 'LEFT':
    case undefined:
      return 'start'
    default:
      throw new Error(`Unsupported Web IR textAlign: ${String(raw)}`)
  }
}

/**
 * Convert a Web Clipper IR JSON document into a validated Futureox
 * `DesignDocument` (schemaVersion 4). Fails closed on any schema or safety
 * violation.
 */
export function importWebClipperIr(ir: unknown, fallbackName = '网页采集导入'): ImportedDesign {
  if (!isPlainObject(ir)) {
    throw new Error('Web Clipper IR must be a JSON object')
  }
  if (ir.version !== WEB_CLIPPER_IR_VERSION) {
    throw new Error(`Unsupported Web Clipper IR version: ${String(ir.version)} (expected ${WEB_CLIPPER_IR_VERSION})`)
  }
  if (!isPlainObject(ir.root)) {
    throw new Error('Web Clipper IR is missing a root node')
  }

  const sourceTitle = isPlainObject(ir.source) && typeof ir.source.title === 'string' && ir.source.title.trim()
    ? ir.source.title.trim().slice(0, 120)
    : fallbackName

  const doc: DesignDocument = blank(sourceTitle)
  doc.schemaVersion = 4
  const page = doc.pages[0]
  page.name = sourceTitle

  const warnings: string[] = []
  const missingFonts = new Set<string>()
  let nodeCount = 0

  function convertNode(
    rawUnknown: unknown,
    parentAbsX: number,
    parentAbsY: number,
    isRoot: boolean,
    depth: number,
  ): DesignNode {
    if (depth > MAX_WEB_IR_DEPTH) {
      throw new Error(`Web Clipper IR depth exceeds limit (${MAX_WEB_IR_DEPTH})`)
    }
    nodeCount += 1
    if (nodeCount > MAX_WEB_IR_NODES) {
      throw new Error(`Web Clipper IR node count exceeds limit (${MAX_WEB_IR_NODES})`)
    }
    if (!isPlainObject(rawUnknown)) {
      throw new Error('Web Clipper IR node must be an object')
    }
    const raw = rawUnknown as unknown as WebIrNode
    if (raw.type !== 'FRAME' && raw.type !== 'RECTANGLE' && raw.type !== 'TEXT') {
      throw new Error(`Unsupported Web Clipper IR node type: ${String(raw.type)}`)
    }
    if (!finiteIn(raw.x, -1e7, 1e7) || !finiteIn(raw.y, -1e7, 1e7)) {
      throw new Error(`Invalid Web Clipper IR coordinates on node "${raw.name ?? raw.type}"`)
    }
    if (!finiteIn(raw.width, 1e-3, 1e7) || !finiteIn(raw.height, 1e-3, 1e7)) {
      throw new Error(`Invalid Web Clipper IR dimensions on node "${raw.name ?? raw.type}"`)
    }
    const opacity = raw.opacity === undefined ? 1 : raw.opacity
    if (!finiteIn(opacity, 0, 1)) {
      throw new Error(`Invalid Web Clipper IR opacity on node "${raw.name ?? raw.type}"`)
    }

    const relX = isRoot ? 0 : raw.x - parentAbsX
    const relY = isRoot ? 0 : raw.y - parentAbsY
    const kind = raw.type === 'FRAME' ? 'frame' : raw.type === 'TEXT' ? 'text' : 'rectangle'
    const n = createNode(kind, relX, relY, raw.width, raw.height)
    n.name = typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim().slice(0, 200) : n.name
    n.visible = raw.visible === undefined ? true : Boolean(raw.visible)
    n.opacity = opacity
    n.radii = convertRadii(raw)
    n.clip = raw.type === 'FRAME' ? (raw.clipsContent ?? true) : false

    if (raw.fills !== undefined) {
      if (!Array.isArray(raw.fills) || raw.fills.length > 16) {
        throw new Error(`Invalid Web Clipper IR fills array on node "${n.name}"`)
      }
      n.fills = raw.fills.map(convertFill)
    } else if (raw.type !== 'TEXT') {
      n.fills = []
    }

    n.strokes = convertStrokes(raw.strokes, raw.strokeWeight)
    n.effects = convertEffects(raw.effects)

    if (raw.type === 'TEXT') {
      const chars = typeof raw.characters === 'string' ? raw.characters : ''
      if (chars.length > MAX_WEB_IR_TEXT_CHARS) {
        throw new Error(`Web Clipper IR text exceeds ${MAX_WEB_IR_TEXT_CHARS} characters`)
      }
      const style = isPlainObject(raw.style) ? (raw.style as unknown as WebIrTextStyle) : undefined
      const fontSize = style?.fontSize ?? 16
      if (!finiteIn(fontSize, 1, 4096)) {
        throw new Error(`Invalid Web Clipper IR fontSize on node "${n.name}"`)
      }
      const weight = style?.fontWeight ?? 400
      if (!finiteIn(weight, 1, 1000)) {
        throw new Error(`Invalid Web Clipper IR fontWeight on node "${n.name}"`)
      }
      const letterSpacing = style?.letterSpacing ?? 0
      if (!finiteIn(letterSpacing, -1000, 1000)) {
        throw new Error(`Invalid Web Clipper IR letterSpacing on node "${n.name}"`)
      }
      if (style?.fontFamily && style.fontFamily.trim()) {
        missingFonts.add(style.fontFamily.trim())
      }

      n.text = chars
      n.fontSize = fontSize
      n.textStyle = {
        ...defaultTextStyle(),
        weight,
        lineHeight: convertLineHeight(style?.lineHeight, fontSize),
        letterSpacing,
        wrap: true,
        align: mapTextAlign(style?.textAlign),
      }
      if (style?.color !== undefined && (!raw.fills || raw.fills.length === 0)) {
        const { hex, alpha } = normalizeColor(style.color, 'text.style.color')
        const textFill = paint(hex, 'solid')
        textFill.opacity = alpha
        n.fills = [textFill]
      } else if (!raw.fills || raw.fills.length === 0) {
        n.fills = [paint('#111827', 'solid')]
      }
    }

    doc.nodes[n.id] = n

    if (raw.children !== undefined) {
      if (!Array.isArray(raw.children)) {
        throw new Error(`Invalid Web Clipper IR children on node "${n.name}"`)
      }
      if (raw.type !== 'FRAME' && raw.children.length > 0) {
        throw new Error(`Non-FRAME Web Clipper IR node "${n.name}" cannot contain children`)
      }
      for (const childRaw of raw.children) {
        const child = convertNode(childRaw, raw.x, raw.y, false, depth + 1)
        n.children.push(child.id)
      }
    }

    return n
  }

  const rootNode = convertNode(ir.root, 0, 0, true, 0)
  page.children.push(rootNode.id)

  if (missingFonts.size > 0) {
    warnings.push(
      `网页字体未内嵌字形数据，已回退到默认字体：${[...missingFonts].slice(0, 8).join(', ')}`,
    )
  }

  return {
    document: validateDocument(doc),
    warnings,
  }
}
