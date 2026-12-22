import { allParents } from '../../geometry'
import { graphemeBoundarySet } from '../../intl-text'
import { defaultTextStyle, type DesignDocument, type DesignNode, type TextRun } from '../../model'
import { styleTextRange } from '../../text'
import { PluginApiError } from './errors'

export const NS_BASELINE_OFFSET_ATTR = 'NSBaselineOffset'
const MAX_BASELINE_OFFSET = 1000

function normalizeOffset(value: number): number {
  return Object.is(value, -0) || Math.abs(value) === 0 ? 0 : value
}

function sameRunAttrs(a: TextRun, b: TextRun): boolean {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)])
  for (const key of keys) {
    if (key === 'start' || key === 'end') continue
    const av = (a as Record<string, unknown>)[key]
    const bv = (b as Record<string, unknown>)[key]
    if (av === bv) continue
    if (av && bv && typeof av === 'object' && typeof bv === 'object' && JSON.stringify(av) === JSON.stringify(bv)) {
      continue
    }
    return false
  }
  return true
}

function hasAnyRunAttr(run: TextRun): boolean {
  for (const [key, value] of Object.entries(run)) {
    if (key === 'start' || key === 'end') continue
    if (value !== undefined) return true
  }
  return false
}

function canonicalizeRuns(runs: TextRun[]): TextRun[] {
  const cleaned: TextRun[] = []
  for (const raw of runs) {
    const next: Record<string, unknown> = {}
    for (const [key, value] of Object.entries(raw)) {
      if (value !== undefined) next[key] = value
    }
    const run = next as TextRun
    if (run.start >= run.end || !hasAnyRunAttr(run)) continue
    const prev = cleaned[cleaned.length - 1]
    if (prev && prev.end === run.start && sameRunAttrs(prev, run)) {
      prev.end = run.end
    } else {
      cleaned.push(run)
    }
  }
  return cleaned
}

function effectiveBaselineAt(node: DesignNode, index: number): number {
  const layerOffset = node.textStyle?.baselineOffset ?? 0
  if (node.textRuns?.length) {
    for (const run of node.textRuns) {
      if (run.start <= index && index < run.end) {
        return run.baselineOffset !== undefined ? run.baselineOffset : layerOffset
      }
    }
  }
  return layerOffset
}

export function readSketchTextStyleAttributes(node: DesignNode): Record<string, number> {
  if (node.kind !== 'text') {
    throw new PluginApiError('invalid_kind', 'styleAttributes requires a text layer')
  }
  const offset = normalizeOffset(node.text.length > 0 ? effectiveBaselineAt(node, 0) : (node.textStyle?.baselineOffset ?? 0))
  return offset !== 0 ? { [NS_BASELINE_OFFSET_ATTR]: offset } : {}
}

export type SketchAttributedSegment = {
  start: number
  end: number
  baselineOffset: number
}

export function readSketchTextAttributedSegments(node: DesignNode): { text: string; segments: SketchAttributedSegment[] } {
  if (node.kind !== 'text') {
    throw new PluginApiError('invalid_kind', 'attributedString requires a text layer')
  }
  const text = node.text
  const layerOffset = normalizeOffset(node.textStyle?.baselineOffset ?? 0)
  if (!text.length) {
    return { text, segments: [] }
  }
  const raw: SketchAttributedSegment[] = []
  const push = (start: number, end: number, baselineOffset: number) => {
    if (start >= end) return
    const normalized = normalizeOffset(baselineOffset)
    const prev = raw[raw.length - 1]
    if (prev && prev.end === start && prev.baselineOffset === normalized) {
      prev.end = end
    } else {
      raw.push({ start, end, baselineOffset: normalized })
    }
  }
  let cursor = 0
  for (const run of node.textRuns ?? []) {
    if (run.start > cursor) push(cursor, Math.min(run.start, text.length), layerOffset)
    const to = Math.min(run.end, text.length)
    push(Math.max(cursor, run.start), to, run.baselineOffset !== undefined ? run.baselineOffset : layerOffset)
    cursor = Math.max(cursor, to)
  }
  if (cursor < text.length) push(cursor, text.length, layerOffset)
  return { text, segments: raw }
}

function assertEditableTextLayer(document: DesignDocument, id: string): DesignNode {
  const layer = document.nodes[id]
  if (!layer || layer.kind !== 'text') {
    throw new PluginApiError('invalid_kind', 'Sketch attributed-text commands require an authored text layer')
  }
  const parents = allParents(document)
  for (let cursor: string | undefined = id; cursor; cursor = parents.get(cursor)) {
    if (document.nodes[cursor]?.locked) {
      throw new PluginApiError('locked', 'Text layer or parent is locked')
    }
    if (document.nodes[cursor]?.instance) {
      throw new PluginApiError('unsupported_api', 'Sketch attributed-text overrides on symbol instances are not supported')
    }
  }
  return layer
}

function parseBaselineOffsetValue(op: 'add' | 'remove', value: unknown): number {
  if (op === 'remove' || value === null || value === undefined) return 0
  if (typeof value !== 'number' || !Number.isFinite(value) || Math.abs(value) > MAX_BASELINE_OFFSET) {
    throw new PluginApiError(
      'invalid_value',
      `NSBaselineOffsetAttributeName value must be a finite number in [-${MAX_BASELINE_OFFSET}, ${MAX_BASELINE_OFFSET}]`,
    )
  }
  return normalizeOffset(value)
}

function parseNsRange(raw: unknown, textLength: number): [number, number] {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new PluginApiError('invalid_value', 'Sketch attributed-text range must be an NSRange { location, length }')
  }
  const rec = raw as { location?: unknown; length?: unknown }
  const location = rec.location
  const length = rec.length
  if (
    typeof location !== 'number' ||
    typeof length !== 'number' ||
    !Number.isInteger(location) ||
    !Number.isInteger(length) ||
    location < 0 ||
    length < 0 ||
    location + length > textLength
  ) {
    throw new PluginApiError('invalid_value', 'Sketch attributed-text range must be an integer UTF-16 span within the text')
  }
  return [location, location + length]
}

export function applySketchTextAttributeOnNode(
  document: DesignDocument,
  id: string,
  payload: Record<string, unknown>,
): { node: DesignNode; styleChanged: boolean; changed: boolean } {
  const source = assertEditableTextLayer(document, id)
  const op = payload.op === 'remove' ? 'remove' : 'add'
  const attribute = typeof payload.attribute === 'string' ? payload.attribute : ''
  if (attribute !== NS_BASELINE_OFFSET_ATTR) {
    throw new PluginApiError('unsupported_api', `Sketch attributed-text attribute "${attribute}" is not supported`)
  }
  const nextOffset = parseBaselineOffsetValue(op, payload.value)
  const [start, end] = parseNsRange(payload.range, source.text.length)
  const validBoundaries = graphemeBoundarySet(source.text)
  if (!validBoundaries.has(start) || !validBoundaries.has(end)) {
    throw new PluginApiError('invalid_value', 'Sketch attributed-text range must align to UTF-16 grapheme boundaries')
  }

  const draft = structuredClone(source)
  const prevStyle = draft.textStyle ? { ...defaultTextStyle(), ...draft.textStyle } : defaultTextStyle()
  const prevLayerOffset = normalizeOffset(prevStyle.baselineOffset ?? 0)
  const beforeRunsJson = JSON.stringify(draft.textRuns ?? [])

  if (start === 0 && end === draft.text.length) {
    const anyRunOffset = (draft.textRuns ?? []).some(run => run.baselineOffset !== undefined)
    if (prevLayerOffset === nextOffset && !anyRunOffset) {
      return { node: draft, styleChanged: false, changed: false }
    }
    const nextStyle = { ...prevStyle }
    if (nextOffset === 0) {
      delete nextStyle.baselineOffset
    } else {
      nextStyle.baselineOffset = nextOffset
    }
    draft.textStyle = nextStyle
    const stripped = (draft.textRuns ?? []).map(run => {
      const copy = { ...run }
      delete copy.baselineOffset
      return copy
    })
    draft.textRuns = canonicalizeRuns(stripped)
    const styleChanged = prevLayerOffset !== nextOffset
    const runsChanged = JSON.stringify(draft.textRuns) !== beforeRunsJson
    return { node: draft, styleChanged, changed: styleChanged || runsChanged }
  }

  if (start === end) {
    return { node: draft, styleChanged: false, changed: false }
  }

  try {
    const patchValue = nextOffset === prevLayerOffset ? undefined : nextOffset
    styleTextRange(draft, start, end, { baselineOffset: patchValue })
    draft.textRuns = canonicalizeRuns(draft.textRuns ?? [])
  } catch (error) {
    throw new PluginApiError('invalid_value', error instanceof Error ? error.message : String(error))
  }
  const runsChanged = JSON.stringify(draft.textRuns ?? []) !== beforeRunsJson
  return { node: draft, styleChanged: false, changed: runsChanged }
}

/**
 * Scoped QuickJS Sketch attributed-text bridge for `NSBaselineOffsetAttributeName`,
 * `NSMakeRange`, `styleAttributes()`, `addAttribute_value_forRange`,
 * `removeAttribute_forRange`, and `attributedStringValue()` (#5132).
 */
export const SKETCH_ATTRIBUTED_TEXT_SHIM = String.raw`
function __installSketchAttributedText(options) {
  const host = options.host
  const textOf = options.textOf
  const makeDictionary = options.makeDictionary
  const makeNSString = options.makeNSString

  globalThis.NSBaselineOffsetAttributeName = 'NSBaselineOffset'
  globalThis.NSMakeRange = function (location, length) {
    const loc = Number(location)
    const len = Number(length)
    if (!Number.isInteger(loc) || !Number.isInteger(len) || loc < 0 || len < 0) {
      throw new RangeError('invalid_value: NSMakeRange requires non-negative integer location and length')
    }
    return { location: loc, length: len }
  }

  const editingTextFlags = new Map()

  function __normalizeAttributeName(raw) {
    return textOf(raw)
  }

  function __normalizeAttributeValue(raw) {
    if (raw === null || raw === undefined) return null
    if (typeof raw === 'number') return raw
    if (typeof raw === 'object') {
      if (typeof raw.doubleValue === 'function') return Number(raw.doubleValue())
      if (typeof raw.floatValue === 'function') return Number(raw.floatValue())
      if (typeof raw.valueOf === 'function') {
        const prim = raw.valueOf()
        if (typeof prim === 'number') return prim
      }
    }
    return raw
  }

  function __makeAttributedString(nodeId, state, mutable) {
    const ops = []
    let segments = state.segments.map(function (seg) {
      return { start: seg.start, end: seg.end, baselineOffset: seg.baselineOffset }
    })
    const text = String(state.text || '')

    function findSegmentAt(index) {
      const idx = Number(index)
      if (!Number.isInteger(idx) || idx < 0 || idx >= text.length) {
        throw new RangeError('invalid_value: AttributedString index out of range')
      }
      for (let i = 0; i < segments.length; i++) {
        if (segments[i].start <= idx && idx < segments[i].end) return segments[i]
      }
      return { start: idx, end: idx + 1, baselineOffset: 0 }
    }

    function applyLocalEdit(op, attr, val, range) {
      const name = __normalizeAttributeName(attr)
      if (name !== 'NSBaselineOffset') {
        throw new Error('unsupported_api: Sketch attributed-text attribute "' + name + '" is not supported')
      }
      if (!range || typeof range !== 'object') {
        throw new Error('invalid_value: AttributedString range must be an NSRange')
      }
      const loc = Number(range.location)
      const len = Number(range.length)
      if (!Number.isInteger(loc) || !Number.isInteger(len) || loc < 0 || len < 0 || loc + len > text.length) {
        throw new Error('invalid_value: AttributedString range out of bounds')
      }
      const numVal = op === 'remove' || val === null || val === undefined ? 0 : __normalizeAttributeValue(val)
      if (typeof numVal !== 'number' || !Number.isFinite(numVal) || Math.abs(numVal) > 1000) {
        throw new Error('invalid_value: NSBaselineOffsetAttributeName value must be a finite number in [-1000, 1000]')
      }
      ops.push({ op: op, attribute: name, value: numVal, range: { location: loc, length: len } })
      const start = loc
      const end = loc + len
      if (start < end) {
        const next = []
        for (let i = 0; i < segments.length; i++) {
          const seg = segments[i]
          if (seg.end <= start || seg.start >= end) {
            next.push(seg)
          } else {
            if (seg.start < start) next.push({ start: seg.start, end: start, baselineOffset: seg.baselineOffset })
            if (seg.end > end) next.push({ start: end, end: seg.end, baselineOffset: seg.baselineOffset })
          }
        }
        next.push({ start: start, end: end, baselineOffset: numVal })
        next.sort(function (a, b) { return a.start - b.start })
        segments = next
      }
    }

    const obj = {
      __sketchClass: mutable ? 'NSMutableAttributedString' : 'NSAttributedString',
      __sketchNodeId: nodeId,
      __sketchPendingOps: ops,
      string: function () { return makeNSString(text) },
      length: function () { return text.length },
      attributesAtIndex_effectiveRange: function (index, rangePtr) {
        const seg = findSegmentAt(index)
        if (rangePtr && typeof rangePtr === 'object') {
          rangePtr.location = seg.start
          rangePtr.length = seg.end - seg.start
        }
        return makeDictionary(seg.baselineOffset !== 0 ? { NSBaselineOffset: seg.baselineOffset } : {})
      },
      attribute_atIndex_effectiveRange: function (attr, index, rangePtr) {
        const name = __normalizeAttributeName(attr)
        const seg = findSegmentAt(index)
        if (rangePtr && typeof rangePtr === 'object') {
          rangePtr.location = seg.start
          rangePtr.length = seg.end - seg.start
        }
        if (name !== 'NSBaselineOffset') return null
        return seg.baselineOffset !== 0 ? seg.baselineOffset : null
      },
      mutableCopy: function () {
        const copy = __makeAttributedString(nodeId, { text: text, segments: segments }, true)
        for (let i = 0; i < ops.length; i++) copy.__sketchPendingOps.push(ops[i])
        return copy
      },
    }
    if (mutable) {
      obj.addAttribute_value_range = function (attr, val, range) { applyLocalEdit('add', attr, val, range); return obj }
      obj.addAttribute_value_forRange = function (attr, val, range) { applyLocalEdit('add', attr, val, range); return obj }
      obj.removeAttribute_range = function (attr, range) { applyLocalEdit('remove', attr, null, range); return obj }
      obj.removeAttribute_forRange = function (attr, range) { applyLocalEdit('remove', attr, null, range); return obj }
    }
    return obj
  }

  function attachToTextObject(target, node) {
    if (!node || node.type !== 'TEXT') return target
    target.styleAttributes = function () {
      const attrs = host('readSketchTextStyleAttributes', { id: node.id })
      return makeDictionary(attrs)
    }
    target.addAttribute_value_forRange = function (attribute, value, range) {
      host('writeSketchTextAttribute', {
        id: node.id,
        op: 'add',
        attribute: __normalizeAttributeName(attribute),
        value: __normalizeAttributeValue(value),
        range: range,
      })
    }
    target.removeAttribute_forRange = function (attribute, range) {
      host('writeSketchTextAttribute', {
        id: node.id,
        op: 'remove',
        attribute: __normalizeAttributeName(attribute),
        range: range,
      })
    }
    if (typeof target.stringValue !== 'function') {
      target.stringValue = function () { return makeNSString(node.characters) }
    }
    target.isEditingText = function () { return editingTextFlags.get(node.id) === true }
    target.setIsEditingText = function (flag) { editingTextFlags.set(node.id, Boolean(flag)) }
    target.adjustFrameToFit = function () {}
    const readAttrString = function () {
      const state = host('readSketchTextAttributedState', { id: node.id })
      return __makeAttributedString(node.id, state, false)
    }
    const writeAttrString = function (attrStr) {
      if (!attrStr || typeof attrStr !== 'object' || !Array.isArray(attrStr.__sketchPendingOps)) {
        throw new Error('invalid_value: setAttributedStringValue requires an NSAttributedString created from this text layer')
      }
      const pending = attrStr.__sketchPendingOps
      for (let i = 0; i < pending.length; i++) {
        const entry = pending[i]
        host('writeSketchTextAttribute', {
          id: node.id,
          op: entry.op,
          attribute: entry.attribute,
          value: entry.value,
          range: entry.range,
        })
      }
    }
    target.attributedStringValue = readAttrString
    target.attributedString = readAttrString
    target.setAttributedStringValue = writeAttrString
    target.setAttributedString = writeAttrString
    return target
  }

  return { attachToTextObject: attachToTextObject }
}
`
