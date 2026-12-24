import { allParents } from '../../geometry'
import { activateDocumentFonts, kernelTextLayout } from '../../kernel/picking'
import { graphemeBoundaries } from '../../intl-text'
import type { DesignDocument, DesignNode, TextRun } from '../../model'
import { TEXT_BASELINE_OFFSET_LIMIT } from '../../model'
import { PluginApiError } from './errors'
import { applyPluginTextRangeStyle } from './text-segments'
import { shortText } from './value-guards'

export const SKETCH_BASELINE_ATTRIBUTE = 'NSBaselineOffset'
const SKETCH_BASELINE_ATTRIBUTE_ALIAS = 'NSBaselineOffsetAttributeName'

export type SketchTextBaselineWrite = {
  attribute: typeof SKETCH_BASELINE_ATTRIBUTE
  value: number | null
  location: number
  length: number
}

function requireRange(value: unknown): { location: number; length: number } {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new PluginApiError('invalid_value', 'NSMakeRange requires an object with location and length')
  }
  const range = value as Record<string, unknown>
  const location = range.location
  const length = range.length
  if (
    typeof location !== 'number' || !Number.isInteger(location) || location < 0 ||
    typeof length !== 'number' || !Number.isInteger(length) || length < 0
  ) {
    throw new PluginApiError('invalid_value', 'NSRange location and length must be nonnegative integers')
  }
  return { location, length }
}

/** Validate the bounded legacy Cocoa attribute call. Only NSBaselineOffset is supported. */
export function parseSketchTextBaselineWrite(body: Record<string, unknown>, textLength: number): SketchTextBaselineWrite {
  const rawName = typeof body.name === 'string' ? body.name : ''
  if (rawName !== SKETCH_BASELINE_ATTRIBUTE && rawName !== SKETCH_BASELINE_ATTRIBUTE_ALIAS) {
    throw new PluginApiError(
      'unsupported_api',
      'Sketch text attribute addAttribute_value_forRange only supports NSBaselineOffsetAttributeName in the local text model',
    )
  }
  const rawValue = body.value
  let value: number | null
  if (rawValue === null || rawValue === undefined) {
    value = null
  } else if (
    typeof rawValue === 'number' && Number.isFinite(rawValue) &&
    Math.abs(rawValue) <= TEXT_BASELINE_OFFSET_LIMIT
  ) {
    value = rawValue === 0 ? 0 : rawValue
  } else {
    throw new PluginApiError(
      'invalid_value',
      `NSBaselineOffsetAttributeName requires null or a finite number within ±${TEXT_BASELINE_OFFSET_LIMIT}`,
    )
  }
  const range = requireRange(body.range)
  if (range.location > textLength || range.length > textLength - range.location) {
    throw new PluginApiError('invalid_value', 'NSRange exceeds the text layer UTF-16 length')
  }
  return { attribute: SKETCH_BASELINE_ATTRIBUTE, value, location: range.location, length: range.length }
}

/** AppKit styleAttributes() returns the layer's base (first-character) attribute dictionary. */
export function sketchTextStyleAttributes(document: DesignDocument, id: string): Record<string, number> {
  const node = document.nodes[id]
  if (!node) throw new PluginApiError('not_found', 'Layer does not exist')
  if (node.kind !== 'text') {
    throw new PluginApiError('invalid_kind', 'sketchObject.styleAttributes() is only supported on local text layers')
  }
  if (!node.text.length) return {}
  const run = (node.textRuns ?? []).find(candidate => candidate.start <= 0 && 0 < candidate.end)
  return run?.baselineOffset === undefined ? {} : { NSBaselineOffset: run.baselineOffset }
}

function sameRunStyle(a: TextRun, b: TextRun): boolean {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)])
  for (const key of keys) {
    if (key === 'start' || key === 'end') continue
    if ((a as Record<string, unknown>)[key] === (b as Record<string, unknown>)[key]) continue
    if (JSON.stringify((a as Record<string, unknown>)[key]) === JSON.stringify((b as Record<string, unknown>)[key])) continue
    return false
  }
  return true
}

function canonicalizeRuns(node: DesignNode) {
  const cleaned: TextRun[] = []
  for (const run of node.textRuns ?? []) {
    const next = { ...run }
    for (const key of Object.keys(next)) {
      if ((next as Record<string, unknown>)[key] === undefined) delete (next as Record<string, unknown>)[key]
    }
    if (!Object.keys(next).some(key => key !== 'start' && key !== 'end')) continue
    const previous = cleaned[cleaned.length - 1]
    if (previous && previous.end === next.start && sameRunStyle(previous, next)) {
      previous.end = next.end
    } else {
      cleaned.push(next)
    }
  }
  if (cleaned.length) node.textRuns = cleaned
  else delete node.textRuns
}

/** Apply NSBaselineOffsetAttributeName to one UTF-16 range, preserving unrelated run styles. */
export function applySketchTextBaseline(
  node: DesignNode,
  write: Pick<SketchTextBaselineWrite, 'value' | 'location' | 'length'>,
): boolean {
  if (node.kind !== 'text') {
    throw new PluginApiError('invalid_kind', 'addAttribute_value_forRange is only supported on local text layers')
  }
  if ((node.text ?? '').length !== 0 && write.location > node.text.length) {
    throw new PluginApiError('invalid_value', 'NSRange exceeds the text layer UTF-16 length')
  }
  if (write.length === 0) return false
  const end = write.location + write.length
  if (end > node.text.length) {
    throw new PluginApiError('invalid_value', 'NSRange exceeds the text layer UTF-16 length')
  }
  const patch: Partial<Omit<TextRun, 'start' | 'end'>> = {
    baselineOffset: write.value === null ? undefined : write.value,
  }
  try {
    applyPluginTextRangeStyle(node, write.location, end, patch)
  } catch (error) {
    if (error instanceof PluginApiError) {
      throw new PluginApiError(
        'invalid_value',
        'Sketch baseline offset range must align to UTF-16 grapheme boundaries inside the local text layer',
      )
    }
    throw error
  }
  canonicalizeRuns(node)
  return true
}

function assertEditableText(document: DesignDocument, id: string): DesignNode {
  const node = document.nodes[id]
  if (!node) throw new PluginApiError('not_found', 'Layer does not exist')
  if (node.kind !== 'text') {
    throw new PluginApiError('invalid_kind', 'Sketch text baseline attributes require a local text layer')
  }
  const parents = allParents(document)
  for (let cursor: string | undefined = id; cursor; cursor = parents.get(cursor)) {
    const ancestor = document.nodes[cursor]
    if (!ancestor) break
    if (ancestor.locked) throw new PluginApiError('locked_node', 'Text layer or ancestor is locked')
    if (ancestor.instanceOrigin || (cursor !== id && ancestor.instance)) {
      throw new PluginApiError('unsupported_api', 'Sketch text baseline attributes cannot mutate layers inside a Symbol instance')
    }
  }
  return node
}

function fitSketchLegacyTextFrame(document: DesignDocument, node: DesignNode): { width?: number; height?: number } {
  if (node.kind !== 'text') throw new PluginApiError('invalid_kind', 'adjustFrameToFit requires a Sketch text layer')
  if (node.textPath || node.textStyle?.writingMode === 'vertical')
    throw new PluginApiError('unsupported_api', 'adjustFrameToFit does not support text on path or vertical text')
  const wrap = node.textStyle?.wrap === true
  const hugWidth = node.sizing ? node.sizing.width === 'hug' : !wrap
  const hugHeight = node.sizing ? node.sizing.height === 'hug' : true
  if (!hugWidth && !hugHeight) return {}
  activateDocumentFonts(document)
  const layoutOf = (probe: DesignNode): ReturnType<typeof kernelTextLayout> => {
    try {
      return kernelTextLayout(probe)
    } catch {
      throw new PluginApiError('plugin_failed', 'Sketch text layout is unavailable for adjustFrameToFit')
    }
  }
  const fit = (value: number): number => {
    if (!Number.isFinite(value)) throw new PluginApiError('invalid_value', 'Sketch text layout produced a non-finite frame extent')
    return Math.min(1e7, Math.max(0.01, value))
  }
  const naturalNode = hugWidth && wrap && node.textStyle
    ? { ...node, textStyle: { ...node.textStyle, wrap: false } }
    : node
  const naturalLayout = layoutOf(naturalNode)
  const result: { width?: number; height?: number } = {}
  if (hugWidth) result.width = fit(naturalLayout.width)
  if (hugHeight) {
    const heightLayout = hugWidth && wrap && result.width !== undefined
      ? layoutOf({ ...node, width: result.width })
      : naturalLayout
    result.height = fit(heightLayout.height)
  }
  return result
}

export function handleSketchTextBaselineHostOp(
  op: string,
  body: Record<string, unknown>,
  ctx: {
    sketchCompatibility: boolean
    stagedDocument: () => DesignDocument
    requireDesignWrite: () => void
    ensureRoom: () => void
    queueTextResult: (id: string, node: DesignNode, styleChanged: boolean) => void
    write: (id: string, key: string, value: unknown) => void
  },
): { handled: boolean; value?: unknown } {
  if (
    op !== 'sketchTextStyleAttributes' && op !== 'sketchTextBaselineWrite' &&
    op !== 'sketchLegacySetStringValue' && op !== 'sketchLegacyAdjustFrameToFit'
  ) return { handled: false }
  if (!ctx.sketchCompatibility) {
    throw new PluginApiError('unsupported_api', 'Available only to the local Sketch plugin adapter')
  }
  const id = shortText(body.id, 'id', 80)
  if (op === 'sketchTextStyleAttributes') {
    return { handled: true, value: sketchTextStyleAttributes(ctx.stagedDocument(), id) }
  }
  ctx.requireDesignWrite()
  ctx.ensureRoom()
  const document = ctx.stagedDocument()
  const node = assertEditableText(document, id)
  if (op === 'sketchLegacySetStringValue') {
    const value = shortText(body.value, 'stringValue', 100_000)
    if (/[\uD800-\uDFFF]/u.test(value)) throw new PluginApiError('invalid_value', 'stringValue requires valid UTF-16')
    if (value === node.text) return { handled: true, value: null }
    const draft = structuredClone(node)
    if (draft.textRuns?.length && value.length) {
      const old = graphemeBoundaries(node.text), next = graphemeBoundaries(value)
      if (old.length !== next.length) throw new PluginApiError('unsupported_api', 'Cannot safely map rich text styles when grapheme count changes')
      const offsets = new Map(old.map((offset, i) => [offset, next[i]]))
      for (const run of draft.textRuns) {
        const start = offsets.get(run.start), end = offsets.get(run.end)
        if (start === undefined || end === undefined) throw new PluginApiError('invalid_value', 'Rich text run is not aligned to graphemes')
        run.start = start; run.end = end
      }
    } else if (!value.length) draft.textRuns = []
    draft.text = value
    ctx.queueTextResult(id, draft, false)
    return { handled: true, value: null }
  }
  if (op === 'sketchLegacyAdjustFrameToFit') {
    const fit = fitSketchLegacyTextFrame(document, node)
    if (fit.width !== undefined && Math.abs(fit.width - node.width) > 1e-6) ctx.write(id, 'width', fit.width)
    if (fit.height !== undefined && Math.abs(fit.height - node.height) > 1e-6) ctx.write(id, 'height', fit.height)
    return { handled: true, value: null }
  }
  const write = parseSketchTextBaselineWrite(body, node.text.length)
  if (write.length === 0) return { handled: true, value: null }
  const draft = structuredClone(node)
  if (!applySketchTextBaseline(draft, write)) return { handled: true, value: null }
  ctx.queueTextResult(id, draft, false)
  return { handled: true, value: null }
}

/** Guest-side runtime helpers; no Cocoa selector dispatch or native AppKit calls. */
export const SKETCH_TEXT_BASELINE_SHIM = String.raw`
  globalThis.NSBaselineOffsetAttributeName = 'NSBaselineOffset'
  globalThis.NSMakeRange = function (location, length) {
    return { location: Number(location), length: Number(length) }
  }
  function __sketchTextStyleAttributes(node) {
    return host('sketchTextStyleAttributes', { id: node.id })
  }
  function __sketchAddAttributeForRange(node, name, value, range) {
    const location = range && typeof range === 'object' ? range.location : undefined
    const length = range && typeof range === 'object' ? range.length : undefined
    if (typeof location !== 'number' || typeof length !== 'number' || !Number.isInteger(location) || !Number.isInteger(length)) {
      throw new Error('invalid_value: addAttribute_value_forRange requires NSMakeRange(location, length)')
    }
    host('sketchTextBaselineWrite', {
      id: node.id,
      name: String(name == null ? '' : name),
      value: value == null ? null : value,
      range: { location: location, length: length },
    })
  }
`
