import { current, isDraft, original } from 'immer'
import { detachSharedStyleFieldInDraft } from './FigmaSharedStylePicker'
import type { DesignNode } from './model'

export type SharedStyleSnapshot = {
  fills: string
  strokes: string
  effects: string
  textStyle: string
  fontSize: number
  layoutGrids: string
}

/** JSON signatures for immutable style trees are shared across document
 * snapshots, so repeated inspector edits can reuse them instead of re-running
 * JSON.stringify over large paint/effect arrays. Bound the cache so a long drag
 * over a large style stack cannot retain an unbounded number of signatures. */
const MAX_CACHED_SIGNATURES = 512
let immutableJsonCache = new WeakMap<object, string>()
let fallbackGridCache = new WeakMap<object, string>()
let cachedSignatures = 0

function resetSignatureCaches() {
  immutableJsonCache = new WeakMap<object, string>()
  fallbackGridCache = new WeakMap<object, string>()
  cachedSignatures = 0
}

function rememberSignature(kind: 'immutable' | 'fallback-grid', key: object, build: () => string): string {
  const cache = () => kind === 'immutable' ? immutableJsonCache : fallbackGridCache
  const cached = cache().get(key)
  if (cached !== undefined) return cached
  const signature = build()
  // JSON.stringify can return undefined for toJSON values; leave those uncached.
  if (typeof signature === 'string') {
    if (cachedSignatures >= MAX_CACHED_SIGNATURES) resetSignatureCaches()
    cache().set(key, signature)
    cachedSignatures++
  }
  return signature
}

function cachedImmutableJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  return rememberSignature('immutable', value, () => JSON.stringify(value))
}

function cachedFallbackLayoutGridJson(grid: unknown): string {
  if (!grid || typeof grid !== 'object') return JSON.stringify(grid ? [grid] : [])
  return rememberSignature('fallback-grid', grid, () => JSON.stringify([grid]))
}

function layoutGridsValue(node: DesignNode) {
  return node.layoutGrids ?? (node.layoutGrid ? [node.layoutGrid] : [])
}

function layoutGridsSignature(node: DesignNode): string {
  if (node.layoutGrids != null) return cachedImmutableJson(node.layoutGrids)
  if (node.layoutGrid) return cachedFallbackLayoutGridJson(node.layoutGrid)
  return '[]'
}

function layoutGridsRawSignature(node: DesignNode): string {
  return JSON.stringify(layoutGridsValue(node))
}

/** Raw structural signature, preserving JSON.stringify key order and
 * undefined/null distinctions. Used for mutable fallback values and tests. */
export function sharedStyleSnapshot(node: DesignNode): SharedStyleSnapshot {
  return {
    fills: JSON.stringify(node.fills),
    strokes: JSON.stringify(node.strokes),
    effects: JSON.stringify(node.effects),
    textStyle: JSON.stringify(node.textStyle),
    fontSize: node.fontSize,
    layoutGrids: layoutGridsRawSignature(node),
  }
}

/** A draft's base node is an immutable snapshot from before this change.
 * Keep it lazy so an edit that never touches a linked style pays no signature
 * work; plain or newly inserted values fall back to an immediate raw snapshot. */
export type SharedStyleEdit =
  | { readonly base: DesignNode }
  | { readonly before: SharedStyleSnapshot }

export function beginSharedStyleEdit(node: DesignNode): SharedStyleEdit {
  if (isDraft(node)) {
    const base = original(node) as DesignNode | undefined
    if (base) return { base }
  }
  return { before: sharedStyleSnapshot(node) }
}

type SignedStyleField = 'fills' | 'strokes' | 'effects' | 'textStyle' | 'textRuns'

/** Read the field after this edit without serializing an untouched Immer
 * draft tree: current() returns the immutable base reference when unmodified
 * (O(1)) and only materializes modified values. */
function afterFieldSignature(node: DesignNode, field: SignedStyleField, baseValue: unknown): string {
  const value = node[field]
  if (value === baseValue) return cachedImmutableJson(baseValue)
  if (isDraft(value)) {
    const finalized = current(value)
    if (finalized === baseValue) return cachedImmutableJson(baseValue)
    return JSON.stringify(finalized)
  }
  return JSON.stringify(value)
}

function textStyleChanged(node: DesignNode, edit: SharedStyleEdit, includeFontSize: boolean): boolean {
  if ('base' in edit) {
    const base = edit.base
    if (includeFontSize && base.fontSize !== node.fontSize) return true
    return cachedImmutableJson(base.textStyle) !== afterFieldSignature(node, 'textStyle', base.textStyle)
  }
  const before = edit.before
  return (includeFontSize && before.fontSize !== node.fontSize)
    || before.textStyle !== JSON.stringify(node.textStyle)
}

/** A local edit wins over a linked Figma style. Detach the edited field in the
 * same change so resolve_node cannot overwrite the edit on commit (#2622). */
export function detachEditedSharedStyles(node: DesignNode, edit: SharedStyleEdit): void {
  const refs = node.styleRefs
  if (!refs) return
  if ('base' in edit) {
    const base = edit.base
    if (refs.fills && cachedImmutableJson(base.fills) !== afterFieldSignature(node, 'fills', base.fills))
      detachSharedStyleFieldInDraft(node, 'fills')
    if (refs.strokes && cachedImmutableJson(base.strokes) !== afterFieldSignature(node, 'strokes', base.strokes))
      detachSharedStyleFieldInDraft(node, 'strokes')
    if (refs.effects && cachedImmutableJson(base.effects) !== afterFieldSignature(node, 'effects', base.effects))
      detachSharedStyleFieldInDraft(node, 'effects')
    if (refs.textStyle && textStyleChanged(node, edit, true))
      detachSharedStyleFieldInDraft(node, 'textStyle')
    if (refs.layoutGrids && layoutGridsSignature(base) !== layoutGridsRawSignature(node))
      detachSharedStyleFieldInDraft(node, 'layoutGrids')
    return
  }
  const before = edit.before
  if (refs.fills && before.fills !== JSON.stringify(node.fills))
    detachSharedStyleFieldInDraft(node, 'fills')
  if (refs.strokes && before.strokes !== JSON.stringify(node.strokes))
    detachSharedStyleFieldInDraft(node, 'strokes')
  if (refs.effects && before.effects !== JSON.stringify(node.effects))
    detachSharedStyleFieldInDraft(node, 'effects')
  if (refs.textStyle && textStyleChanged(node, edit, true))
    detachSharedStyleFieldInDraft(node, 'textStyle')
  if (refs.layoutGrids && before.layoutGrids !== layoutGridsRawSignature(node))
    detachSharedStyleFieldInDraft(node, 'layoutGrids')
}

/** Typography edits detach only a linked text style when textStyle/fontSize
 * actually changed. */
export function detachEditedTextStyle(node: DesignNode, edit: SharedStyleEdit, includeFontSize: boolean): void {
  if (!node.styleRefs?.textStyle) return
  if (textStyleChanged(node, edit, includeFontSize)) detachSharedStyleFieldInDraft(node, 'textStyle')
}

export type TextRunsEdit =
  | { readonly base: DesignNode }
  | { readonly before: string }

export function beginTextRunsEdit(node: DesignNode): TextRunsEdit {
  if (isDraft(node)) {
    const base = original(node) as DesignNode | undefined
    if (base) return { base }
  }
  return { before: JSON.stringify(node.textRuns) }
}

export function detachEditedTextRuns(node: DesignNode, edit: TextRunsEdit): void {
  if (!node.styleRefs?.textStyle) return
  const changed = 'base' in edit
    ? cachedImmutableJson(edit.base.textRuns) !== afterFieldSignature(node, 'textRuns', edit.base.textRuns)
    : edit.before !== JSON.stringify(node.textRuns)
  if (changed) detachSharedStyleFieldInDraft(node, 'textStyle')
}
