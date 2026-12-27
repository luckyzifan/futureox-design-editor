import { insertTextWithNeighborStyle, replaceTextRange, styleTextRange } from '../../text'
import type { DesignNode, Paint, TextCase, TextRun } from '../../model'
import { PluginApiError } from './errors'
import { hexToFigmaColor, type FigmaColorSpace } from './colors'
import { toFigmaFills } from './figma-paints'
import { styleName } from './system-font-style'
import { normalizeSafePrototypeUrl } from '../../safe-url'

export type TextSegmentHelpers = {
  familyOf?: (fontId: string) => string
  styleNameOf?: (weight: number) => string
  nodeFills?: () => unknown[]
  colorSpace?: FigmaColorSpace
}

function solidTextPaint(value: string, opacity = 1, colorSpace: FigmaColorSpace = 'srgb') {
  const { r, g, b, a = 1 } = hexToFigmaColor(value, colorSpace)
  return {
    type: 'SOLID',
    visible: true,
    opacity: Math.min(1, opacity * a),
    blendMode: 'NORMAL',
    color: { r, g, b },
  }
}

function normalizeNodeTextFill(fill: Paint): Paint {
  return {
    ...fill,
    opacity: typeof fill.opacity === 'number' && Number.isFinite(fill.opacity) ? fill.opacity : 1,
    visible: fill.visible ?? true,
    blend: fill.blend ?? 'normal',
    stops: Array.isArray(fill.stops) ? fill.stops : [],
    angle: typeof fill.angle === 'number' && Number.isFinite(fill.angle) ? fill.angle : 0,
  }
}

function mergeTextRuns(runs: readonly TextRun[], start: number, end: number): TextRun {
  if (runs.length === 1) {
    const only = runs[0]
    return only.start === start && only.end === end ? only : { ...only, start, end }
  }
  const merged: Record<string, unknown> = {}
  for (const run of runs) {
    for (const [key, value] of Object.entries(run)) {
      if (value !== undefined) merged[key] = value
    }
  }
  merged.start = start
  merged.end = end
  return merged as TextRun
}

function normalizeRunsInRange(runs: readonly TextRun[] | undefined, start: number, end: number): TextRun[] {
  if (!runs?.length || start >= end) return []
  const valid = runs.filter(
    run =>
      Number.isFinite(run.start) &&
      Number.isFinite(run.end) &&
      run.end > run.start &&
      run.end > start &&
      run.start < end,
  )
  if (!valid.length) return []
  if (valid.length === 1) return valid
  let sortedDisjoint = true
  for (let i = 1; i < valid.length; i++) {
    if (valid[i].start < valid[i - 1].end) {
      sortedDisjoint = false
      break
    }
  }
  if (sortedDisjoint) return valid
  const boundaries = new Set<number>([start, end])
  for (const run of valid) {
    boundaries.add(Math.max(start, run.start))
    boundaries.add(Math.min(end, run.end))
  }
  const points = [...boundaries].sort((a, b) => a - b)
  const normalized: TextRun[] = []
  for (let i = 0; i < points.length - 1; i++) {
    const segStart = points[i]
    const segEnd = points[i + 1]
    if (segEnd <= segStart) continue
    const covering = valid.filter(run => run.start <= segStart && run.end >= segEnd)
    if (covering.length) normalized.push(mergeTextRuns(covering, segStart, segEnd))
  }
  return normalized
}

function makeReaders(node: DesignNode, helpers?: TextSegmentHelpers) {
  const style = node.textStyle
  const styleDecoration = style as (typeof style & {
    strikethrough?: boolean
    underline?: boolean
    textDecoration?: string
  }) | undefined
  const familyOf = helpers?.familyOf ?? (id => (id === 'default' ? 'Noto Sans SC' : id))
  const styleNameOf = helpers?.styleNameOf ?? styleName
  const colorSpace = helpers?.colorSpace ?? 'srgb'
  const baseFills = () =>
    helpers?.nodeFills
      ? helpers.nodeFills()
      : node.fills.length
        ? toFigmaFills(node.fills.map(normalizeNodeTextFill), undefined, undefined, undefined, colorSpace)
        : [solidTextPaint('#000000', 1, colorSpace)]

  return {
    fontSize: (run?: TextRun) => run?.fontSize ?? node.fontSize,
    // The current document model stores whole-node fontSize variable bindings.
    // Explicit run sizes override the node value, so never report its alias there.
    // Other per-range variable bindings are not authored by this model.
    boundVariables: (run?: TextRun) => {
      const fontSize = node.bindings?.fontSize
      return fontSize && run?.fontSize === undefined
        ? { fontSize: { type: 'VARIABLE_ALIAS', id: fontSize } }
        : {}
    },
    fontWeight: (run?: TextRun) => run?.weight ?? style?.weight ?? 400,
    fontStyle: (run?: TextRun) => ((run?.italic ?? style?.italic) ? 'ITALIC' : 'REGULAR'),
    fontName: (run?: TextRun) => {
      const fontId = run?.fontId ?? style?.fontId ?? 'default'
      const weight = run?.weight ?? style?.weight ?? 400
      const italic = Boolean(run?.italic ?? style?.italic)
      const base = styleNameOf(weight)
      return {
        family: familyOf(fontId),
        style: italic ? (base === 'Regular' ? 'Italic' : `${base} Italic`) : base,
      }
    },
    fills: (run?: TextRun) => (run?.color ? [solidTextPaint(run.color, 1, colorSpace)] : baseFills()),
    hyperlink: (run?: TextRun) => (run?.link ? { type: 'URL', value: run.link } : null),
    textDecoration: (run?: TextRun) => {
      const inherited = typeof styleDecoration?.textDecoration === 'string'
        ? styleDecoration.textDecoration.toUpperCase()
        : undefined
      const inheritedStrike = styleDecoration?.strikethrough === true || inherited === 'STRIKETHROUGH'
      const inheritedUnderline = styleDecoration?.underline === true || inherited === 'UNDERLINE'
      const strike = run?.strikethrough !== undefined ? run.strikethrough : inheritedStrike
      if (strike) return 'STRIKETHROUGH'
      const underline = run?.underline !== undefined ? run.underline : inheritedUnderline
      if (underline) return 'UNDERLINE'
      return 'NONE'
    },
    textCase: (run?: TextRun) => {
      const value = run?.textCase ?? style?.textCase
      return value === 'upper'
        ? 'UPPER'
        : value === 'lower'
          ? 'LOWER'
          : value === 'title'
            ? 'TITLE'
            : value === 'smallCaps'
              ? 'SMALL_CAPS'
              : value === 'smallCapsForced'
                ? 'SMALL_CAPS_FORCED'
                : 'ORIGINAL'
    },
    lineHeight: (run?: TextRun) => {
      if (run?.lineHeight !== undefined)
        return { unit: 'PERCENT', value: Math.round(run.lineHeight * 1000) / 10 }
      if (style?.lineHeightAuto) return { unit: 'AUTO' }
      if (style?.lineHeightPixels !== undefined)
        return { unit: 'PIXELS', value: Math.round(style.lineHeightPixels * 1000) / 1000 }
      return { unit: 'PERCENT', value: Math.round((style?.lineHeight ?? 1.35) * 1000) / 10 }
    },
    letterSpacing: (run?: TextRun) => ({
      unit: 'PIXELS',
      value: run?.letterSpacing ?? style?.letterSpacing ?? 0,
    }),
    paragraphSpacing: (run?: TextRun) => run?.paragraph?.spacing ?? style?.paragraphSpacing ?? 0,
    paragraphIndent: (run?: TextRun) => run?.paragraph?.indent ?? style?.paragraphIndent ?? 0,
    fillStyleId: () => node.styleRefs?.fills ?? '',
    textStyleId: () => node.styleRefs?.textStyle ?? '',
  }
}

const MIXED_TEXT_FIELDS = [
  'fontSize', 'fontName', 'fills', 'textDecoration', 'textCase', 'letterSpacing', 'lineHeight', 'fillStyleId', 'textStyleId',
] as const

/** Figma exposes figma.mixed for whole-node text properties when runs differ. */
export function mixedTextProperties(node: DesignNode, helpers?: TextSegmentHelpers): string[] {
  if (node.kind !== 'text' || !node.text.length || !node.textRuns?.length) return []
  const segments = styledTextSegments(node, MIXED_TEXT_FIELDS, 0, node.text.length, helpers)
  if (segments.length <= 1) return []
  return MIXED_TEXT_FIELDS.filter(field => {
    const first = JSON.stringify((segments[0] as Record<string, unknown>)[field])
    return segments.some(segment => JSON.stringify((segment as Record<string, unknown>)[field]) !== first)
  })
}

export function styledTextSegments(
  node: DesignNode,
  requested: unknown,
  rawStart: unknown,
  rawEnd: unknown,
  helpers?: TextSegmentHelpers,
) {
  if (node.kind !== 'text') throw new PluginApiError('invalid_kind', 'Styled segments require a text node')
  if (!Array.isArray(requested)) throw new PluginApiError('invalid_value', 'Styled segment fields must be an array')
  if ((rawStart !== undefined) !== (rawEnd !== undefined)) {
    throw new PluginApiError('invalid_value', 'Styled segment offsets require both start and end when specified')
  }
  const [start, end] = rawStart === undefined
    ? [0, node.text.length]
    : validateRangeOffsets(node.text.length, rawStart, rawEnd)

  const readers = makeReaders(node, helpers)
  const fields: (keyof typeof readers)[] = []
  for (const field of new Set(requested)) {
    if (typeof field !== 'string' || !Object.hasOwn(readers, field)) {
      throw new PluginApiError('unsupported_api', `Styled segment field ${String(field)} is not available`)
    }
    fields.push(field as keyof typeof readers)
  }

  const segments: { start: number; end: number; values: Record<string, unknown>; signature: string }[] = []
  function append(from: number, to: number, run?: TextRun) {
    if (from >= to) return
    const values = Object.fromEntries(fields.map(field => [field, readers[field](run)]))
    const signature = JSON.stringify(values)
    const previous = segments.at(-1)
    if (previous?.signature === signature) previous.end = to
    else segments.push({ start: from, end: to, values, signature })
  }
  let cursor = start
  for (const run of normalizeRunsInRange(node.textRuns, start, end)) {
    const runStart = Math.max(run.start, cursor)
    const runEnd = Math.min(run.end, end)
    if (runEnd <= cursor) continue
    if (runStart > cursor) append(cursor, runStart)
    append(runStart, runEnd, run)
    cursor = runEnd
    if (cursor >= end) break
  }
  append(cursor, end)
  return segments.map(({ start, end, values }) => ({
    start,
    end,
    characters: node.text.slice(start, end),
    ...values,
  }))
}

/** Enumerate first-seen faces across the range without copying text or paints. */
export function readTextRangeFontNames(
  node: DesignNode,
  rawStart: unknown,
  rawEnd: unknown,
  helpers?: TextSegmentHelpers,
) {
  if (node.kind !== 'text') throw new PluginApiError('invalid_kind', 'Font ranges require a text node')
  const [start, end] = validateRangeOffsets(node.text.length, rawStart, rawEnd)
  if (start === end) throw new PluginApiError('invalid_value', 'A font range must not be empty')
  const { fontName } = makeReaders(node, helpers)
  type Name = ReturnType<typeof fontName> & { variationSettings?: Record<string, number> }
  const names = new Map<string, Name>()
  function add(run?: TextRun) {
    const name: Name = fontName(run)
    if (name.style === 'Regular Italic') {
      name.style = 'Italic'
    }
    const axes = run?.variations ?? node.textStyle?.variations
    if (axes?.length) {
      name.variationSettings = Object.fromEntries([...axes].sort((a, b) => a.tag < b.tag ? -1 : a.tag > b.tag ? 1 : 0)
        .map(axis => [axis.tag, axis.value]))
    }
    const key = JSON.stringify(name)
    if (!names.has(key)) names.set(key, name)
  }
  let cursor = start
  for (const run of normalizeRunsInRange(node.textRuns, start, end)) {
    const runStart = Math.max(run.start, cursor)
    const runEnd = Math.min(run.end, end)
    if (runEnd <= cursor) continue
    if (runStart > cursor) add()
    add(run)
    cursor = runEnd
    if (cursor >= end) break
  }
  if (cursor < end) add()
  return [...names.values()]
}

export function readTextRangeProperty(
  node: DesignNode,
  field: unknown,
  rawStart: unknown,
  rawEnd: unknown,
  helpers?: TextSegmentHelpers,
): { mixed: true } | { mixed: false; value: unknown } {
  if (node.kind !== 'text') throw new PluginApiError('invalid_kind', 'Text range methods require a text node')
  if (
    typeof rawStart !== 'number' ||
    typeof rawEnd !== 'number' ||
    !Number.isInteger(rawStart) ||
    !Number.isInteger(rawEnd) ||
    rawStart < 0 ||
    rawEnd < rawStart ||
    rawEnd > node.text.length
  ) {
    throw new PluginApiError('invalid_value', 'Text range offsets must be integers inside [0, characters.length]')
  }
  const readers = makeReaders(node, helpers)
  if (typeof field !== 'string' || !Object.hasOwn(readers, field)) {
    throw new PluginApiError('unsupported_api', `Text range property ${String(field)} is not available`)
  }
  const key = field as keyof typeof readers
  if (rawStart === rawEnd) {
    const matching = (node.textRuns ?? []).filter(r =>
      Number.isFinite(r.start) &&
      Number.isFinite(r.end) &&
      r.end > r.start &&
      (rawStart === node.text.length && rawStart > 0
        ? r.start < rawStart && r.end >= rawStart
        : r.start <= rawStart && rawStart < r.end),
    )
    const run = matching.length ? mergeTextRuns(matching, rawStart, rawEnd) : undefined
    return { mixed: false, value: readers[key](run) }
  }
  const segs = styledTextSegments(node, [key], rawStart, rawEnd, helpers)
  if (segs.length <= 1) {
    const single = segs[0] as Record<string, unknown> | undefined
    return { mixed: false, value: single ? single[key] : readers[key](undefined) }
  }
  return { mixed: true }
}

export function validateRangeOffsets(textLength: number, rawStart: unknown, rawEnd: unknown): [number, number] {
  if (
    typeof rawStart !== 'number' ||
    typeof rawEnd !== 'number' ||
    !Number.isInteger(rawStart) ||
    !Number.isInteger(rawEnd) ||
    rawStart < 0 ||
    rawEnd < rawStart ||
    rawEnd > textLength
  ) {
    throw new PluginApiError('invalid_value', 'Text range offsets must be integers inside [0, characters.length]')
  }
  return [rawStart, rawEnd]
}

export function applyPluginTextRangeStyle(
  node: DesignNode,
  rawStart: unknown,
  rawEnd: unknown,
  patch: Partial<Omit<TextRun, 'start' | 'end'>>,
) {
  if (node.kind !== 'text') throw new PluginApiError('invalid_kind', 'Text range methods require a text node')
  const [start, end] = validateRangeOffsets(node.text.length, rawStart, rawEnd)
  if (patch.fontSize !== undefined && (typeof patch.fontSize !== 'number' || !Number.isFinite(patch.fontSize) || patch.fontSize <= 0)) {
    throw new PluginApiError('invalid_value', 'Text range fontSize must be a positive finite number')
  }
  if (patch.weight !== undefined && (typeof patch.weight !== 'number' || !Number.isFinite(patch.weight) || patch.weight <= 0)) {
    throw new PluginApiError('invalid_value', 'Text range fontWeight must be a positive finite number')
  }
  if (patch.letterSpacing !== undefined && (typeof patch.letterSpacing !== 'number' || !Number.isFinite(patch.letterSpacing))) {
    throw new PluginApiError('invalid_value', 'Text range letterSpacing must be a finite number')
  }
  if (patch.lineHeight !== undefined && (typeof patch.lineHeight !== 'number' || !Number.isFinite(patch.lineHeight) || patch.lineHeight <= 0)) {
    throw new PluginApiError('invalid_value', 'Text range lineHeight must be a positive finite number')
  }
  if (start === end) return
  try {
    styleTextRange(node, start, end, patch)
    // Clean up any undefined keys so JSON serialization stays canonical.
    if (node.textRuns) {
      node.textRuns = node.textRuns.map(run => {
        const cleaned = { ...run }
        for (const [k, v] of Object.entries(cleaned)) {
          if (v === undefined) delete (cleaned as Record<string, unknown>)[k]
        }
        return cleaned
      })
    }
  } catch (error) {
    throw new PluginApiError('invalid_value', error instanceof Error ? error.message : String(error))
  }
}

export function applyPluginTextEdit(
  node: DesignNode,
  mode: 'insert' | 'delete',
  rawStart: unknown,
  secondArg: unknown,
  useStyle?: unknown,
) {
  if (node.kind !== 'text') throw new PluginApiError('invalid_kind', 'Text edit methods require a text node')
  if (mode === 'delete') {
    const [start, end] = validateRangeOffsets(node.text.length, rawStart, secondArg)
    if (start === end) return
    try {
      replaceTextRange(node, start, end, '')
    } catch (error) {
      throw new PluginApiError('invalid_value', error instanceof Error ? error.message : String(error))
    }
    return
  }

  if (typeof rawStart !== 'number' || !Number.isInteger(rawStart) || rawStart < 0 || rawStart > node.text.length) {
    throw new PluginApiError('invalid_value', 'insertCharacters offset must be inside [0, characters.length]')
  }
  if (typeof secondArg !== 'string') {
    throw new PluginApiError('invalid_value', 'insertCharacters requires a string')
  }
  if (useStyle !== undefined && useStyle !== 'BEFORE' && useStyle !== 'AFTER') {
    throw new PluginApiError('invalid_value', 'insertCharacters useStyle must be BEFORE or AFTER')
  }
  if (!secondArg.length) return
  try {
    insertTextWithNeighborStyle(node, rawStart, secondArg, useStyle ?? 'BEFORE')
  } catch (error) {
    throw new PluginApiError('invalid_value', error instanceof Error ? error.message : String(error))
  }
}

export function parseFigmaRangeTextCase(value: unknown): TextCase {
  if (value === 'ORIGINAL') return 'original'
  if (value === 'UPPER') return 'upper'
  if (value === 'LOWER') return 'lower'
  if (value === 'TITLE') return 'title'
  if (value === 'SMALL_CAPS') return 'smallCaps'
  if (value === 'SMALL_CAPS_FORCED') return 'smallCapsForced'
  throw new PluginApiError('unsupported_api', `Range textCase ${String(value)} is not available`)
}

export function parseFigmaHyperlink(value: unknown): string | undefined {
  if (value === null) return undefined
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new PluginApiError('invalid_value', 'HyperlinkTarget must be null or { type: "URL", value: string }')
  }
  const rec = value as Record<string, unknown>
  if (rec.type !== 'URL' || typeof rec.value !== 'string') {
    throw new PluginApiError('unsupported_api', 'Only URL hyperlinks are supported on local text ranges')
  }
  const url = normalizeSafePrototypeUrl(rec.value)
  if (!url) {
    throw new PluginApiError('invalid_value', 'Hyperlink URL must be a safe http://, https://, or mailto: URL')
  }
  return url
}
