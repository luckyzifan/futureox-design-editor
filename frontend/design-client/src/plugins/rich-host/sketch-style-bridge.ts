import type { AutomationExtension } from '../../automation'
import { allParents } from '../../geometry'
import { isEffectivelyLocked } from '../../layer-lock'
import { defaultTextStyle, type CornerStyle, type DesignDocument, type DesignNode, type Stroke, type StrokeMarker } from '../../model'
import { createProtectedNodeScope, protectedNodeReason } from '../../protected-node'
import { styleTextRange } from '../../text'
import { PluginApiError } from './errors'
import type { StrokeStylePrefs } from './figma-session-values'
import { parseFontStyle } from './system-font-style'
import { boolean, finite, record, shortText } from './value-guards'

export const SKETCH_STYLE_PATCH_EXTENSION = 'plugin.sketch.stylePatch'

const APPKIT_WEIGHT_TO_CSS: Record<number, number> = {
  1: 100, 2: 100, 3: 200, 4: 300, 5: 400, 6: 500, 7: 500,
  8: 600, 9: 700, 10: 800, 11: 900, 12: 900, 13: 900, 14: 900, 15: 900,
}

const SKETCH_ARROWHEAD_TO_MARKER: Record<string, StrokeMarker> = {
  none: 'none',
  openarrow: 'arrow',
  filledarrow: 'triangle',
  line: 'bar',
  opencircle: 'open-circle',
  filledcircle: 'circle',
  opensquare: 'open-square',
  filledsquare: 'square',
  diamond: 'diamond',
  reversedtriangle: 'reversed-triangle',
}

const MARKER_TO_SKETCH_ARROWHEAD: Record<StrokeMarker, string> = {
  none: 'None',
  arrow: 'OpenArrow',
  triangle: 'FilledArrow',
  'reversed-triangle': 'ReversedTriangle',
  circle: 'FilledCircle',
  'open-circle': 'OpenCircle',
  diamond: 'Diamond',
  square: 'FilledSquare',
  'open-square': 'OpenSquare',
  bar: 'Line',
}

export function strokeMarkerToSketchArrowhead(marker: StrokeMarker | undefined): string {
  return marker ? (MARKER_TO_SKETCH_ARROWHEAD[marker] ?? 'None') : 'None'
}

export function strokeAlignToSketchPosition(align: Stroke['align'] | undefined): 'Inside' | 'Center' | 'Outside' {
  if (align === 'inside') return 'Inside'
  if (align === 'outside') return 'Outside'
  return 'Center'
}

export function parseSketchBorderPosition(raw: unknown): Stroke['align'] {
  if (typeof raw !== 'string') throw new PluginApiError('invalid_value', 'Sketch border position must be Inside, Center, or Outside')
  const normalized = raw.trim().toLowerCase()
  if (normalized === 'inside') return 'inside'
  if (normalized === 'center') return 'center'
  if (normalized === 'outside') return 'outside'
  throw new PluginApiError('invalid_value', `Unsupported Sketch border position: ${raw}`)
}

function parseSketchLineCap(raw: unknown): Stroke['cap'] {
  if (typeof raw !== 'string') throw new PluginApiError('invalid_value', 'Sketch borderOptions lineCapStyle must be Butt, Round, or Projecting')
  const normalized = raw.trim().toLowerCase()
  if (normalized === 'butt' || normalized === 'none') return 'butt'
  if (normalized === 'round') return 'round'
  if (normalized === 'projecting' || normalized === 'square') return 'square'
  throw new PluginApiError('invalid_value', `Unsupported Sketch lineCapStyle: ${raw}`)
}

function parseSketchLineJoin(raw: unknown): Stroke['join'] {
  if (typeof raw !== 'string') throw new PluginApiError('invalid_value', 'Sketch borderOptions lineJoinStyle must be Miter, Round, or Bevel')
  const normalized = raw.trim().toLowerCase()
  if (normalized === 'miter') return 'miter'
  if (normalized === 'round') return 'round'
  if (normalized === 'bevel') return 'bevel'
  throw new PluginApiError('invalid_value', `Unsupported Sketch lineJoinStyle: ${raw}`)
}

function parseSketchArrowhead(raw: unknown, field: string): StrokeMarker {
  if (raw === null || raw === '') return 'none'
  if (typeof raw !== 'string') throw new PluginApiError('invalid_value', `Sketch borderOptions ${field} must be a valid arrowhead string`)
  const key = raw.trim().toLowerCase().replace(/[\s_-]+/g, '')
  const mapped = Object.hasOwn(SKETCH_ARROWHEAD_TO_MARKER, key) ? SKETCH_ARROWHEAD_TO_MARKER[key] : undefined
  if (!mapped) throw new PluginApiError('invalid_value', `Unsupported Sketch ${field}: ${raw}`)
  return mapped
}

function parseSketchFontWeight(raw: unknown): number {
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw) || raw < 1 || raw > 1000) {
      throw new PluginApiError('invalid_value', 'Sketch text fontWeight must be between 1 and 1000')
    }
    if (raw < 100) {
      if (!Number.isInteger(raw) || raw > 15) {
        throw new PluginApiError('invalid_value', 'Sketch AppKit fontWeight must be an integer between 1 and 15, or a CSS weight between 100 and 1000')
      }
      return APPKIT_WEIGHT_TO_CSS[raw] ?? 400
    }
    return Math.round(raw)
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim()
    if (!trimmed) throw new PluginApiError('invalid_value', 'Sketch text fontWeight cannot be empty')
    if (/^\d+(?:\.\d+)?$/.test(trimmed)) return parseSketchFontWeight(Number(trimmed))
    const parsed = parseFontStyle(trimmed)
    if (parsed) return parsed.weight
    throw new PluginApiError('invalid_value', `Unsupported Sketch fontWeight: ${raw}`)
  }
  throw new PluginApiError('invalid_value', 'Sketch text fontWeight must be a number or style name')
}

function parseSketchVerticalAlign(raw: unknown): 'top' | 'center' | 'bottom' {
  if (typeof raw === 'number') {
    if (raw === 0 || raw === 3) return 'top'
    if (raw === 1) return 'center'
    if (raw === 2) return 'bottom'
    throw new PluginApiError('invalid_value', `Unsupported Sketch verticalAlignment: ${raw}`)
  }
  if (typeof raw === 'string') {
    const normalized = raw.trim().toLowerCase()
    if (normalized === 'top') return 'top'
    if (normalized === 'center' || normalized === 'middle') return 'center'
    if (normalized === 'bottom') return 'bottom'
    throw new PluginApiError('invalid_value', `Unsupported Sketch verticalAlignment: ${raw}`)
  }
  throw new PluginApiError('invalid_value', 'Sketch verticalAlignment must be top, center, or bottom')
}

function parseSketchTextDecorationFlag(raw: unknown, field: string): boolean {
  if (raw === null || raw === false || raw === '') return false
  if (raw === true) return true
  if (typeof raw === 'string') {
    const normalized = raw.trim().toLowerCase()
    if (normalized === 'none' || normalized === 'false') return false
    if (['single', 'double', 'thick', 'underline', 'strikethrough', 'byword', 'pattern', 'true'].includes(normalized)) {
      return true
    }
  }
  throw new PluginApiError('invalid_value', `Unsupported Sketch ${field}: ${String(raw)}`)
}

function pruneEmptyTextRuns(node: DesignNode) {
  if (!node.textRuns) return
  node.textRuns = node.textRuns.filter(run =>
    Object.keys(run).some(k => k !== 'start' && k !== 'end' && (run as Record<string, unknown>)[k] !== undefined))
  if (!node.textRuns.length) delete node.textRuns
}

function applyWholeDecorationFlag(node: DesignNode, flag: 'underline' | 'strikethrough', enabled: boolean) {
  if (!node.text.length) return
  styleTextRange(node, 0, node.text.length, { [flag]: enabled ? true : undefined })
  if (node.textRuns) {
    node.textRuns = node.textRuns.map(run => {
      const copy = { ...run }
      if (!enabled) delete copy[flag]
      return copy
    })
    pruneEmptyTextRuns(node)
  }
}

export function sketchBorderOptionsView(
  firstStroke: Stroke | undefined,
  prefs: (StrokeStylePrefs & { startMarker?: StrokeMarker }) | undefined,
) {
  const cap = firstStroke?.cap ?? prefs?.cap ?? 'butt'
  const join = firstStroke?.join ?? prefs?.join ?? 'miter'
  const dash = (firstStroke?.dash ?? prefs?.dash ?? '')
    .split(/[\s,]+/)
    .filter(Boolean)
    .map(Number)
    .filter(value => Number.isFinite(value) && value >= 0)
  return {
    lineCapStyle: cap === 'round' ? 'Round' : cap === 'square' ? 'Projecting' : 'Butt',
    lineJoinStyle: join === 'round' ? 'Round' : join === 'bevel' ? 'Bevel' : 'Miter',
    dashPattern: dash,
    startArrowhead: strokeMarkerToSketchArrowhead(firstStroke?.startMarker ?? prefs?.startMarker),
    endArrowhead: strokeMarkerToSketchArrowhead(firstStroke?.endMarker ?? prefs?.endMarker),
  }
}

export function sketchTextStyleView(node: DesignNode) {
  const style = node.textStyle
  const fontSize = node.fontSize || 16
  const lineHeight = style?.lineHeightAuto
    ? null
    : style?.lineHeightPixels !== undefined
      ? Math.round(style.lineHeightPixels * 1000) / 1000
      : Math.round((style?.lineHeight ?? 1.35) * fontSize * 1000) / 1000
  return {
    fontWeight: style?.weight ?? 400,
    lineHeight,
    paragraphSpacing: style?.paragraphSpacing ?? 0,
    verticalAlignment: style?.verticalAlign ?? 'top',
    textUnderline: node.textRuns?.some(run => run.underline) ? 'single' : null,
    textStrikethrough: node.textRuns?.some(run => run.strikethrough) ? 'single' : null,
  }
}

export function readNodeCornerStyle(node: DesignNode): CornerStyle | null {
  if (node.cornerStyle) return node.cornerStyle
  if (node.cornerStyles) {
    const first = node.cornerStyles[0]
    if (first && first !== 'rounded' && node.cornerStyles.every(item => item === first)) {
      return first
    }
  }
  return null
}

/** Sketch plugin style bridge extension for corner styles, border positions,
 * borderOptions, and Sketch text style properties. */
export const sketchStylePatchExtension: AutomationExtension = {
  name: SKETCH_STYLE_PATCH_EXTENSION,
  description: 'Apply validated Sketch style bridge mutations (corners, border positions, borderOptions, text style).',
  mutates: true,
  inputSchema: { type: 'object', additionalProperties: true },
  execute(document: DesignDocument, params: Record<string, unknown>) {
    const id = shortText(params.id, 'id', 80)
    const action = shortText(params.action, 'action', 40)
    const node = Object.hasOwn(document.nodes, id) ? document.nodes[id] : undefined
    if (!node) throw new PluginApiError('not_found', 'Layer does not exist')
    const parents = allParents(document)
    const protectedReason = protectedNodeReason(document, id, createProtectedNodeScope(document, parents))
    if (protectedReason === 'library' || protectedReason === 'page') {
      throw new PluginApiError('protected_page', 'Sketch style mutations cannot modify layers on a protected or read-only page')
    }
    if (protectedReason === 'cycle') {
      throw new PluginApiError('invalid_structure', 'Cyclic layer ancestry')
    }
    if (node.instanceOrigin) {
      throw new PluginApiError('instance_structure', 'Sketch style mutations cannot modify generated Symbol instance children')
    }
    for (let cursor = parents.get(id); cursor; cursor = parents.get(cursor)) {
      const ancestor = Object.hasOwn(document.nodes, cursor) ? document.nodes[cursor] : undefined
      if (!ancestor) break
      if (ancestor.instance || ancestor.instanceOrigin) {
        throw new PluginApiError('instance_structure', 'Sketch style mutations cannot modify layers inside a Symbol instance')
      }
    }
    if (isEffectivelyLocked(document, id)) throw new PluginApiError('locked_node', 'Layer is locked')

    if (action === 'corners') {
      if (!['rectangle', 'frame', 'section'].includes(node.kind)) {
        throw new PluginApiError('invalid_kind', 'Sketch corners require a rectangle, frame, or section')
      }
      let nextRadii: [number, number, number, number] | undefined
      if (params.radii !== undefined) {
        if (!Array.isArray(params.radii) || params.radii.length !== 4) {
          throw new PluginApiError('invalid_value', 'Sketch corners.radii must be four numbers')
        }
        nextRadii = [
          finite(params.radii[0], 'radii[0]', 0, 1e7),
          finite(params.radii[1], 'radii[1]', 0, 1e7),
          finite(params.radii[2], 'radii[2]', 0, 1e7),
          finite(params.radii[3], 'radii[3]', 0, 1e7),
        ]
      }
      const nextSmoothing = params.smoothing !== undefined
        ? finite(params.smoothing, 'corners.smoothing', 0, 1)
        : undefined
      let styleUpdate: { kind: 'special'; cornerStyle: CornerStyle } | { kind: 'smooth' } | { kind: 'rounded' } | undefined
      if (params.style !== undefined) {
        const mapped = shortText(params.style, 'corners.style', 40)
        if (mapped === 'Angled' || mapped === 'InsideSquare' || mapped === 'InsideArc') {
          if (node.network || node.vectorGeometry) {
            throw new PluginApiError('invalid_kind', `Sketch corners.style ${mapped} requires a rectangle, frame, or section`)
          }
          styleUpdate = {
            kind: 'special',
            cornerStyle: mapped === 'Angled' ? 'angled' : mapped === 'InsideSquare' ? 'inside-square' : 'inside-arc',
          }
        } else if (mapped === 'Smooth') {
          styleUpdate = { kind: 'smooth' }
        } else if (mapped === 'Rounded' || mapped === 'Auto') {
          styleUpdate = { kind: 'rounded' }
        } else {
          throw new PluginApiError('unsupported_api', `Sketch corners.style ${mapped} is not available in this local host`)
        }
      }
      if (nextRadii !== undefined) node.radii = nextRadii
      if (nextSmoothing !== undefined) node.smoothing = nextSmoothing
      if (styleUpdate) {
        if (styleUpdate.kind === 'special') {
          node.cornerStyle = styleUpdate.cornerStyle
          delete node.cornerStyles
          node.smoothing = 0
          if (document.schemaVersion < 38) document.schemaVersion = 38
        } else if (styleUpdate.kind === 'smooth') {
          delete node.cornerStyle
          delete node.cornerStyles
          node.smoothing = node.smoothing > 0 ? node.smoothing : 0.6
        } else {
          delete node.cornerStyle
          delete node.cornerStyles
          node.smoothing = 0
        }
      }
      return { id, cornerStyle: readNodeCornerStyle(node), smoothing: node.smoothing }
    }

    if (action === 'borderPositions') {
      if (params.index !== undefined) {
        const index = finite(params.index, 'border index', 0, 15)
        if (!Number.isInteger(index) || !node.strokes[index]) {
          throw new PluginApiError('invalid_value', 'Sketch border no longer exists')
        }
        const align = parseSketchBorderPosition(params.position)
        node.strokes = node.strokes.slice()
        node.strokes[index] = { ...node.strokes[index], align }
        return { id, align: node.strokes[index].align }
      }
      if (!Array.isArray(params.positions)) {
        throw new PluginApiError('invalid_value', 'Sketch border positions must be an array')
      }
      if (params.positions.length > node.strokes.length) {
        throw new PluginApiError('invalid_value', 'Sketch border positions exceed existing border count')
      }
      const parsedPositions = params.positions.map(pos =>
        pos === undefined || pos === null ? undefined : parseSketchBorderPosition(pos),
      )
      node.strokes = node.strokes.map((item, idx) => {
        const align = parsedPositions[idx]
        return align === undefined ? item : { ...item, align }
      })
      return { id, count: node.strokes.length }
    }

    if (action === 'borderOptions') {
      const opts = record(params.options, 'borderOptions')
      const capInput = opts.lineCapStyle !== undefined ? opts.lineCapStyle : opts.lineEnd
      const joinInput = opts.lineJoinStyle !== undefined ? opts.lineJoinStyle : opts.lineJoin
      const cap = capInput !== undefined ? parseSketchLineCap(capInput) : undefined
      const join = joinInput !== undefined ? parseSketchLineJoin(joinInput) : undefined
      let dash: string | undefined
      if (opts.dashPattern !== undefined) {
        if (!Array.isArray(opts.dashPattern) || opts.dashPattern.length > 32) {
          throw new PluginApiError('invalid_value', 'Sketch borderOptions.dashPattern must be an array of at most 32 numbers')
        }
        const values = opts.dashPattern.map(entry => {
          const n = finite(entry, 'dashPattern', 0, 1e7)
          if (n > 0 && n < 1e-6) throw new PluginApiError('invalid_value', 'dashPattern nonzero lengths must be at least 1e-6')
          return n
        })
        dash = values.join(',')
      }
      const startMarker = opts.startArrowhead !== undefined ? parseSketchArrowhead(opts.startArrowhead, 'startArrowhead') : undefined
      const endMarker = opts.endArrowhead !== undefined ? parseSketchArrowhead(opts.endArrowhead, 'endArrowhead') : undefined
      if (node.strokes.length) {
        node.strokes = node.strokes.map(item => {
          const next: Stroke = { ...item }
          if (cap !== undefined) next.cap = cap
          if (join !== undefined) next.join = join
          if (dash !== undefined) next.dash = dash
          if (startMarker !== undefined) {
            if (startMarker === 'none') delete next.startMarker
            else next.startMarker = startMarker
          }
          if (endMarker !== undefined) {
            if (endMarker === 'none') delete next.endMarker
            else next.endMarker = endMarker
          }
          return next
        })
      }
      if ((startMarker && startMarker !== 'none') || (endMarker && endMarker !== 'none')) {
        if (document.schemaVersion < 8) document.schemaVersion = 8
      }
      return {
        id,
        prefs: {
          ...(cap !== undefined ? { cap } : {}),
          ...(join !== undefined ? { join } : {}),
          ...(dash !== undefined ? { dash } : {}),
          ...(startMarker !== undefined ? { startMarker } : {}),
          ...(endMarker !== undefined ? { endMarker } : {}),
        },
      }
    }

    if (action === 'textStyle') {
      if (node.kind !== 'text') throw new PluginApiError('invalid_kind', 'Sketch text style properties are only available on text layers')
      const patch = record(params.patch, 'textStyle')
      const style = { ...defaultTextStyle(), ...(node.textStyle ?? {}) }
      let changedStyle = false
      let clearRunWeight = false
      let updateRunLineHeight = false
      let updateRunSpacing: number | undefined

      if (patch.fontWeight !== undefined) {
        style.weight = parseSketchFontWeight(patch.fontWeight)
        changedStyle = true
        clearRunWeight = true
      }
      if (patch.lineHeight !== undefined) {
        if (patch.lineHeight === null) {
          style.lineHeightAuto = true
          delete style.lineHeightPixels
        } else {
          const rawLineHeight = patch.lineHeight
          const isMultiplier = patch.lineHeightUnit === 'MULTIPLIER'
          const amount = finite(rawLineHeight, 'lineHeight', 0.1, isMultiplier ? 10 : 40960)
          style.lineHeightAuto = false
          if (isMultiplier) {
            style.lineHeight = amount
            delete style.lineHeightPixels
          } else {
            const fontSize = Math.max(node.fontSize || 16, 1)
            style.lineHeight = Math.min(10, Math.max(0.1, amount / fontSize))
            style.lineHeightPixels = amount
          }
        }
        changedStyle = true
        updateRunLineHeight = true
      }
      if (patch.paragraphSpacing !== undefined) {
        const spacing = finite(patch.paragraphSpacing, 'paragraphSpacing', 0, 10000)
        style.paragraphSpacing = spacing
        changedStyle = true
        updateRunSpacing = spacing
      }
      if (patch.verticalAlignment !== undefined) {
        style.verticalAlign = parseSketchVerticalAlign(patch.verticalAlignment)
        changedStyle = true
      }
      let nextUnderline: boolean | undefined
      if (patch.textUnderline !== undefined) {
        nextUnderline = parseSketchTextDecorationFlag(patch.textUnderline, 'textUnderline')
        if (nextUnderline && !node.text.length) {
          throw new PluginApiError('unsupported_api', 'Sketch textUnderline cannot be enabled on an empty text layer')
        }
      }
      let nextStrikethrough: boolean | undefined
      if (patch.textStrikethrough !== undefined) {
        nextStrikethrough = parseSketchTextDecorationFlag(patch.textStrikethrough, 'textStrikethrough')
        if (nextStrikethrough && !node.text.length) {
          throw new PluginApiError('unsupported_api', 'Sketch textStrikethrough cannot be enabled on an empty text layer')
        }
      }
      if (patch.enabled !== undefined) boolean(patch.enabled, 'enabled')

      if (changedStyle) node.textStyle = style
      if (clearRunWeight && node.textRuns?.length) {
        node.textRuns = node.textRuns.map(run => {
          const copy = { ...run }
          delete copy.weight
          return copy
        })
        pruneEmptyTextRuns(node)
      }
      if (updateRunLineHeight && node.textRuns?.length) {
        node.textRuns = node.textRuns.map(run => {
          const copy = { ...run }
          delete copy.lineHeight
          if (copy.paragraph) {
            const targetPx = style.lineHeightAuto
              ? 0
              : style.lineHeightPixels ?? style.lineHeight * (copy.fontSize ?? node.fontSize)
            copy.paragraph = { ...copy.paragraph, minimumLineHeight: targetPx, maximumLineHeight: targetPx }
          }
          return copy
        })
        pruneEmptyTextRuns(node)
      }
      if (updateRunSpacing !== undefined) {
        if (updateRunSpacing > 0 && document.schemaVersion < 4) document.schemaVersion = 4
        if (node.textRuns?.length) {
          node.textRuns = node.textRuns.map(run =>
            run.paragraph ? { ...run, paragraph: { ...run.paragraph, spacing: updateRunSpacing } } : run)
        }
      }
      if (nextUnderline !== undefined) {
        applyWholeDecorationFlag(node, 'underline', nextUnderline)
        if (nextUnderline && document.schemaVersion < 4) document.schemaVersion = 4
      }
      if (nextStrikethrough !== undefined) {
        applyWholeDecorationFlag(node, 'strikethrough', nextStrikethrough)
        if (nextStrikethrough && document.schemaVersion < 4) document.schemaVersion = 4
      }
      return { id }
    }

    throw new PluginApiError('unsupported_api', `Unknown Sketch style action: ${action}`)
  },
}
