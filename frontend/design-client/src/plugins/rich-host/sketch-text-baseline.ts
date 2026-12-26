import { allParents } from '../../geometry'
import { activateDocumentFonts, kernelTextLayout } from '../../kernel/picking'
import { graphemeBoundaries } from '../../intl-text'
import type { DesignDocument, DesignNode, TextRun } from '../../model'
import { defaultTextStyle, TEXT_BASELINE_OFFSET_LIMIT } from '../../model'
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

function assertEditableText(
  document: DesignDocument,
  id: string,
  subject = 'Sketch text baseline attributes',
): DesignNode {
  const node = document.nodes[id]
  if (!node) throw new PluginApiError('not_found', 'Layer does not exist')
  if (node.kind !== 'text') {
    throw new PluginApiError('invalid_kind', `${subject} require a local text layer`)
  }
  const parents = allParents(document)
  for (let cursor: string | undefined = id; cursor; cursor = parents.get(cursor)) {
    const ancestor = document.nodes[cursor]
    if (!ancestor) break
    if (ancestor.locked) throw new PluginApiError('locked_node', 'Text layer or ancestor is locked')
    if (ancestor.instanceOrigin || (cursor !== id && ancestor.instance)) {
      throw new PluginApiError('unsupported_api', `${subject} cannot mutate layers inside a Symbol instance`)
    }
  }
  return node
}

// Map one or more single ASCII-space insertions between unchanged, non-space
// graphemes. The inserted space belongs to the following style run (or default
// style if none), matching the editor right-biased insertion contract. Existing graphemes, run ordering, and font-source indices
// remain intact. Other count-changing edits retain the fail-closed behavior.
function mapInsertedSpaces(before: string, after: string, old: number[], next: number[]): Map<number, number> | null {
  if (next.length <= old.length) return null
  const offsets = new Map<number, number>([[0, 0]])
  let j = 0
  for (let i = 0; i + 1 < old.length; i++) {
    const glyph = before.slice(old[i], old[i + 1])
    if (j + 1 >= next.length) return null
    let current = after.slice(next[j], next[j + 1])
    if (current !== glyph) {
      const prior = i ? before.slice(old[i - 1], old[i]) : ''
      if (!i || current !== ' ' || /\s/u.test(prior) || /\s/u.test(glyph) || j + 2 >= next.length)
        return null
      j++
      current = after.slice(next[j], next[j + 1])
      if (current !== glyph) return null
    }
    j++
    offsets.set(old[i + 1], next[j])
  }
  return j === next.length - 1 ? offsets : null
}

/** Local implementation of Sketch text.adjustToFit / legacy adjustFrameToFit.
 * The CPU text kernel measures the staged text, retaining a fixed-width box
 * and the authored sizing mode, style, position and transform. */
export function sketchTextFitDimensions(document: DesignDocument, id: string) {
  const node = assertEditableText(document, id)
  if (node.textPath || node.textStyle?.writingMode === 'vertical') {
    throw new PluginApiError('unsupported_api', 'Text frame fit is not available for path or vertical text')
  }
  const flexibleWidth = node.textStyle?.wrap === false || node.sizing?.width === 'hug'
  const probe = flexibleWidth && node.textStyle?.wrap !== false
    ? { ...node, textStyle: { ...(node.textStyle ?? defaultTextStyle()), wrap: false } } : node
  activateDocumentFonts(document)
  const measured = kernelTextLayout(probe, true)
  if (!Number.isFinite(measured.width) || !Number.isFinite(measured.height)) {
    throw new PluginApiError('invalid_value', 'Text fit requires finite CPU text metrics')
  }
  const fit = (size: number, min?: number, max?: number) =>
    Math.min(max ?? 1e7, Math.max(min ?? 0.01, Math.max(0.01, size)))
  return {
    width: flexibleWidth ? fit(measured.width, node.sizing?.minWidth, node.sizing?.maxWidth) : node.width,
    height: fit(measured.height, node.sizing?.minHeight, node.sizing?.maxHeight),
  }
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
    updateNode?: (id: string, patch: Record<string, unknown>) => void
    applyTextBehaviour?: (id: string, node: DesignNode, mode: 'WIDTH_AND_HEIGHT' | 'HEIGHT' | 'NONE') => Record<string, unknown>
  },
): { handled: boolean; value?: unknown } {
  if (op === 'sketchTextBehaviour' || op === 'sketchSetTextBehaviour') {
    if (!ctx.sketchCompatibility) throw new PluginApiError('unsupported_api', 'Available only to the local Sketch plugin adapter')
    const id = shortText(body.id, 'id', 80)
    const doc = ctx.stagedDocument()
    const node = doc.nodes[id]
    if (!node || node.kind !== 'text') throw new PluginApiError('invalid_value', 'textBehaviour requires a text layer')
    if (node.textPath || node.textStyle?.writingMode === 'vertical' ||
      node.sizing?.width === 'fill' || node.sizing?.width === 'relative' ||
      node.sizing?.height === 'fill' || node.sizing?.height === 'relative')
      throw new PluginApiError('unsupported_api', 'textBehaviour is limited to ordinary horizontal text without parent-controlled sizing')
    const behaviour = node.sizing?.width === 'hug' ? 0 : node.sizing?.height === 'hug' ? 1 : 2
    if (op === 'sketchTextBehaviour') return { handled: true, value: behaviour }
    ctx.requireDesignWrite()
    assertEditableText(doc, id)
    const value = body.value
    if (value !== 0 && value !== 1 && value !== 2) throw new PluginApiError('invalid_value', 'textBehaviour must be 0, 1 or 2')
    if (behaviour !== value && ctx.applyTextBehaviour && ctx.updateNode) {
      ctx.updateNode(id, ctx.applyTextBehaviour(id, node, value === 0 ? 'WIDTH_AND_HEIGHT' : value === 1 ? 'HEIGHT' : 'NONE'))
    }
    return { handled: true, value: null }
  }
  if (op === 'sketchVerticalGlyphForm' || op === 'sketchSetVerticalGlyphForm') {
    if (!ctx.sketchCompatibility) throw new PluginApiError('unsupported_api', 'Available only to the local Sketch plugin adapter')
    const id = shortText(body.id, 'id', 80)
    const doc = ctx.stagedDocument()
    const node = doc.nodes[id]
    if (!node || node.kind !== 'text') throw new PluginApiError('invalid_value', 'Vertical glyph form requires a text layer')
    if (node.textPath) throw new PluginApiError('unsupported_api', 'Vertical glyph form is unavailable for path text')
    const current = node.textStyle?.writingMode === 'vertical' ? 1 : 0
    if (op === 'sketchVerticalGlyphForm') return { handled: true, value: current }
    ctx.requireDesignWrite()
    assertEditableText(doc, id)
    const value = body.value
    if (value !== 0 && value !== 1) throw new PluginApiError('invalid_value', 'Vertical glyph form must be 0 or 1')
    if (current !== value && ctx.updateNode) {
      ctx.updateNode(id, { textStyle: { ...(node.textStyle ?? defaultTextStyle()), writingMode: value === 1 ? 'vertical' : 'horizontal' } })
    }
    return { handled: true, value: null }
  }
  if (op === 'sketchParagraphTruncation' || op === 'sketchSetParagraphTruncation') {
    if (!ctx.sketchCompatibility) throw new PluginApiError('unsupported_api', 'Available only to the local Sketch plugin adapter')
    const id = shortText(body.id, 'id', 80)
    const doc = ctx.stagedDocument()
    const node = doc.nodes[id]
    if (!node || node.kind !== 'text') throw new PluginApiError('invalid_value', 'Paragraph style requires a text layer')
    if (node.textPath || node.textStyle?.writingMode === 'vertical')
      throw new PluginApiError('unsupported_api', 'Paragraph truncation is limited to horizontal non-path text')
    const current = node.textStyle?.truncation === 'ending' ? 'ending' : 'none'
    if (op === 'sketchParagraphTruncation') return { handled: true, value: current }
    ctx.requireDesignWrite()
    assertEditableText(doc, id, 'Sketch paragraph style')
    const mode = body.mode
    if (mode === 'head' || mode === 3)
      throw new PluginApiError('unsupported_api', 'Truncation at start (NSLineBreakByTruncatingHead) is not supported in the local text model; only none and ending truncation are supported')
    if (mode === 'middle' || mode === 5)
      throw new PluginApiError('unsupported_api', 'Truncation in middle (NSLineBreakByTruncatingMiddle) is not supported in the local text model; only none and ending truncation are supported')
    if (mode !== 'none' && mode !== 'ending')
      throw new PluginApiError('unsupported_api', 'Only no truncation and truncation at end are supported')
    if ((current !== mode || (mode === 'none' && node.textStyle?.maxLines !== undefined)) && ctx.updateNode) {
      const textStyle = { ...(node.textStyle ?? defaultTextStyle()), truncation: mode }
      if (mode === 'none') delete textStyle.maxLines
      ctx.updateNode(id, { textStyle })
    }
    return { handled: true, value: null }
  }
  if (op !== 'sketchTextStyleAttributes' && op !== 'sketchTextBaselineWrite' && op !== 'sketchLegacySetStringValue') return { handled: false }
  if (!ctx.sketchCompatibility) {
    throw new PluginApiError('unsupported_api', 'Available only to the local Sketch plugin adapter')
  }
  const id = shortText(body.id, 'id', 80)
  if (op === 'sketchTextStyleAttributes') {
    return { handled: true, value: sketchTextStyleAttributes(ctx.stagedDocument(), id) }
  }
  ctx.requireDesignWrite()
  ctx.ensureRoom()
  const node = assertEditableText(ctx.stagedDocument(), id)
  if (op === 'sketchLegacySetStringValue') {
    const value = shortText(body.value, 'stringValue', 100_000)
    if (/[\uD800-\uDFFF]/u.test(value)) throw new PluginApiError('invalid_value', 'stringValue requires valid UTF-16')
    if (value === node.text) return { handled: true, value: null }
    const draft = structuredClone(node)
    if (draft.textRuns?.length && value.length) {
      const old = graphemeBoundaries(node.text), next = graphemeBoundaries(value)
      const offsets = old.length === next.length
        ? new Map(old.map((offset, i) => [offset, next[i]]))
        : mapInsertedSpaces(node.text, value, old, next)
      if (!offsets) throw new PluginApiError('unsupported_api', 'Cannot safely map rich text styles when grapheme count changes')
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
  globalThis.NSVerticalGlyphFormAttributeName = 'NSVerticalGlyphForm'
  globalThis.NSParagraphStyleAttributeName = 'NSParagraphStyle'
  globalThis.NSLineBreakByWordWrapping = 0
  globalThis.NSLineBreakByCharWrapping = 1
  globalThis.NSLineBreakByClipping = 2
  globalThis.NSLineBreakByTruncatingHead = 3
  globalThis.NSLineBreakByTruncatingTail = 4
  globalThis.NSLineBreakByTruncatingMiddle = 5
  globalThis.NSMakeRange = function (location, length) {
    return { location: Number(location), length: Number(length) }
  }
  const __sketchParagraphStyles = new WeakMap()
  function __sketchTextAttrKey(key) {
    return key && typeof key === 'object' && typeof key.__sketchText === 'string' ? key.__sketchText : key
  }
  function __createSketchParagraphStyle(ownerId, initialMode, initialLineBreakMode, mutable) {
    const state = {
      id: ownerId,
      mode: initialMode === 'ending' ? 'ending' : 'none',
      lineBreakMode: typeof initialLineBreakMode === 'number' ? initialLineBreakMode : (initialMode === 'ending' ? 4 : 0),
      mutable: mutable !== false,
    }
    const className = state.mutable ? 'NSMutableParagraphStyle' : 'NSParagraphStyle'
    const paragraph = {
      __sketchClass: className,
      class: function () { return state.mutable ? globalThis.NSMutableParagraphStyle : globalThis.NSParagraphStyle },
      isKindOfClass: function (cls) {
        const target = __cocoaBridge.classNameOf(cls)
        if (target === 'NSParagraphStyle' || target === 'NSObject') return true
        return state.mutable && target === 'NSMutableParagraphStyle'
      },
      isMemberOfClass: function (cls) { return __cocoaBridge.classNameOf(cls) === className },
      lineBreakMode: function () { return state.lineBreakMode },
      setLineBreakMode: function (mode) {
        if (!state.mutable) throw new Error('unsupported_api: NSParagraphStyle is immutable; call mutableCopy() first')
        if (mode === null || mode === 0 || mode === 1 || mode === 2) {
          state.mode = 'none'
          state.lineBreakMode = mode === null ? 0 : mode
        } else if (mode === 4) {
          state.mode = 'ending'
          state.lineBreakMode = 4
        } else if (mode === 3) {
          throw new Error('unsupported_api: Truncation at start (NSLineBreakByTruncatingHead) is not supported in the local text model; only none and ending truncation are supported')
        } else if (mode === 5) {
          throw new Error('unsupported_api: Truncation in middle (NSLineBreakByTruncatingMiddle) is not supported in the local text model; only none and ending truncation are supported')
        } else {
          throw new Error('unsupported_api: Only no truncation and truncation at end are supported')
        }
      },
      allowsDefaultTighteningForTruncation: function () { return false },
      setAllowsDefaultTighteningForTruncation: function (value) {
        if (!state.mutable) throw new Error('unsupported_api: NSParagraphStyle is immutable; call mutableCopy() first')
        if (value !== false && value !== 0) throw new Error('unsupported_api: Paragraph tightening is unavailable')
      },
      tighteningFactorForTruncation: function () { return 0 },
      setTighteningFactorForTruncation: function (value) {
        if (!state.mutable) throw new Error('unsupported_api: NSParagraphStyle is immutable; call mutableCopy() first')
        if (value !== 0) throw new Error('unsupported_api: Paragraph tightening is unavailable')
      },
      mutableCopy: function () { return __createSketchParagraphStyle(state.id, state.mode, state.lineBreakMode, true) },
      copy: function () { return __createSketchParagraphStyle(state.id, state.mode, state.lineBreakMode, false) },
    }
    __sketchParagraphStyles.set(paragraph, state)
    return paragraph
  }
  globalThis.NSParagraphStyle = __makeClassToken('NSParagraphStyle', {
    defaultParagraphStyle: function () { return __createSketchParagraphStyle(null, 'none', 0, false) },
    alloc: function () { return { init: function () { return __createSketchParagraphStyle(null, 'none', 0, false) } } },
    new: function () { return __createSketchParagraphStyle(null, 'none', 0, false) },
  })
  globalThis.NSMutableParagraphStyle = __makeClassToken('NSMutableParagraphStyle', {
    alloc: function () { return { init: function () { return __createSketchParagraphStyle(null, 'none', 0, true) } } },
    new: function () { return __createSketchParagraphStyle(null, 'none', 0, true) },
  })
  function __makeSketchParagraphStyle(node) {
    const mode = host('sketchParagraphTruncation', { id: node.id })
    return __createSketchParagraphStyle(node.id, mode, mode === 'ending' ? 4 : 0, true)
  }
  function __sketchApplyParagraphStyle(node, value) {
    const state = __sketchParagraphStyles.get(value)
    if (!state || (state.id !== null && state.id !== node.id)) {
      throw new Error('invalid_value: Paragraph style must belong to this text layer')
    }
    host('sketchSetParagraphTruncation', { id: node.id, mode: state.mode })
  }
  function __sketchAttributeForKey(node, key) {
    const attrKey = __sketchTextAttrKey(key)
    if (attrKey === 'NSVerticalGlyphForm') return host('sketchVerticalGlyphForm', { id: node.id })
    if (attrKey === 'NSParagraphStyle' || attrKey === 'NSParagraphStyleAttributeName') return __makeSketchParagraphStyle(node)
    throw new Error('unsupported_api: Only NSParagraphStyle and NSVerticalGlyphForm are supported by attributeForKey')
  }
  function __sketchAddAttributeValue(node, key, value) {
    const attrKey = __sketchTextAttrKey(key)
    if (attrKey === 'NSParagraphStyle' || attrKey === 'NSParagraphStyleAttributeName') {
      __sketchApplyParagraphStyle(node, value)
      return
    }
    if (attrKey === 'NSVerticalGlyphForm') {
      host('sketchSetVerticalGlyphForm', { id: node.id, value: value })
      return
    }
    throw new Error('unsupported_api: Only NSParagraphStyle and NSVerticalGlyphForm are supported by addAttribute_value')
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
    const attrKey = __sketchTextAttrKey(name)
    if (attrKey === 'NSParagraphStyle' || attrKey === 'NSParagraphStyleAttributeName') {
      if (node.type !== 'TEXT') throw new Error('invalid_kind: addAttribute_value_forRange is only supported on local text layers')
      const textLen = typeof node.characters === 'string' ? node.characters.length : 0
      if (location < 0 || length < 0 || location > textLen || length > textLen - location) {
        throw new Error('invalid_value: NSRange exceeds the text layer UTF-16 length')
      }
      if (location !== 0 || length !== textLen) {
        throw new Error('unsupported_api: NSParagraphStyleAttributeName only supports full-layer range in the local text model')
      }
      __sketchApplyParagraphStyle(node, value)
      return
    }
    host('sketchTextBaselineWrite', {
      id: node.id,
      name: String(attrKey == null ? '' : attrKey),
      value: value == null ? null : value,
      range: { location: location, length: length },
    })
  }
`
