import type { DesignDocument, DesignNode, Matrix } from '../model'
import { equalValue, type DocumentPatch } from '../document-patch'
import { boundedPatchWire, supportsExactTransformPatch } from './authored-patch-transition'
import { MAX_LIVE_SELECTION } from './interaction-limit'
import { hasProjectedNode, projectedNode } from '../immutable-document'

/** Rendering-lane optimization only. Native validates semantic dependency and
 * transform admission; a miss takes the ordinary authoritative patch route. */
export function interactionPatchTransforms(before: DesignDocument, patch: DocumentPatch,
  selection: readonly string[]): Record<string, Matrix> | null {
  const ids = Object.keys(patch.nodes)
  if (!ids.length || ids.length > MAX_LIVE_SELECTION || Object.keys(patch.fields).length ||
      ids.some(id => !selection.includes(id))) return null
  const transforms: Record<string, Matrix> = {}
  for (const id of ids) {
    const old = projectedNode(before, id), next = patch.nodes[id]
    if (!old || !next || Object.keys(old).length !== Object.keys(next).length ||
        Object.keys(next).some(key => key !== 'transform' && !equalValue(old[key as keyof typeof old], next[key as keyof typeof next])) ||
        next.transform.length !== 6 || !next.transform.every(Number.isFinite)) return null
    transforms[id] = next.transform
  }
  return transforms
}

/** The UI may tighten the overlay for this class. Commit footprints still
 * come from Rust's validated old/new path bounds and dependency checks. */
export function isInnerShadowFill(n: DesignNode | undefined): boolean {
  return !!n && n.kind === 'vector' && n.blend === 'normal' && !n.mask && !n.children.length &&
    !n.strokes.some(s => s.visible) && n.fills.some(p => p.visible) &&
    n.effects.some(e => e.visible) && n.effects.every(e => !e.visible || e.kind === 'inner-shadow')
}

export function isBitmapPoseLayer(node: DesignNode | undefined): boolean {
  return !!node && node.children.length === 0 &&
    node.fills.some(fill => fill.visible && fill.kind === 'image') &&
    node.effects.every(effect => !effect.visible || effect.kind === 'color-controls')
}

export function bitmapRotationPatch(before: DesignDocument, patch: DocumentPatch) {
  const ids = Object.keys(patch.nodes)
  if (ids.length !== 1 || !supportsExactTransformPatch(before, patch)) return
  const [id] = ids, old = projectedNode(before, id), next = patch.nodes[id]
  if (next && isBitmapPoseLayer(old) && next.transform.slice(0, 4).some((value, i) => !Object.is(value, old.transform[i])))
    return { [id]: next.transform }
}

export function expandBitmapRotationPatch(before: DesignDocument | undefined, transforms: unknown): DocumentPatch {
  if (!before || !transforms || typeof transforms !== 'object' || Array.isArray(transforms)) throw Error('Invalid bitmap rotation patch')
  const entries = Object.entries(transforms)
  if (entries.length !== 1) throw Error('Invalid bitmap rotation patch')
  const [[id, transform]] = entries
  const old = hasProjectedNode(before, id) ? projectedNode(before, id) : undefined
  if (!old || !isBitmapPoseLayer(old) || !Array.isArray(transform) || transform.length !== 6 ||
      !transform.every(Number.isFinite) || transform.slice(0, 4).every((value, i) => Object.is(value, old.transform[i])))
    throw Error('Invalid bitmap rotation patch')
  return { nodes: { [id]: { ...old, transform: transform as Matrix } }, fields: {} }
}

// The compact commit is independent of the 16-item live preview protocol.
const MAX_COMPACT_TRANSFORMS = 128

/** Avoid serializing unchanged image payloads and large selections on the
 * pointer-up path. The worker expands only against an acknowledged base. */
export function compactTransformWire(before: DesignDocument, patch: DocumentPatch) {
  const nodes = Object.values(patch.nodes)
  if (nodes.length <= 16 && !nodes.some(node => node?.fills.some(fill =>
    fill.kind === 'image' && typeof fill.image === 'string' && fill.image.length > 4096))) return
  const transforms = transformOnlyPatch(before, patch)
  if (!transforms) return
  const wire = JSON.stringify({ transforms })
  // A compact commit without a base receipt would be rejected by the worker.
  // Keep the ordinary patch transport when even the transforms exceed the cap.
  return boundedPatchWire(wire) ? wire : undefined
}

/** Unwrap only the exact envelope the Rust preparer admits. Entries and base
 * equality stay validated by expandTransformOnlyPatch. */
export function parseCompactTransformWire(raw: string): Record<string, Matrix> {
  const parsed: unknown = JSON.parse(raw)
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) ||
      Object.keys(parsed).length !== 1 || !Object.hasOwn(parsed, 'transforms'))
    throw Error('Invalid transform-only wire')
  const transforms = (parsed as { transforms: unknown }).transforms
  if (!transforms || typeof transforms !== 'object' || Array.isArray(transforms))
    throw Error('Invalid transform-only wire')
  return transforms as Record<string, Matrix>
}

export function transformOnlyPatch(before: DesignDocument, patch: DocumentPatch): Record<string, Matrix> | undefined {
  const ids = Object.keys(patch.nodes)
  if (!ids.length || ids.length > MAX_COMPACT_TRANSFORMS || !supportsExactTransformPatch(before, patch)) return
  const transforms: Record<string, Matrix> = {}
  let changed = false
  for (const id of ids) {
    const old = projectedNode(before, id), next = patch.nodes[id]
    if (!old || !next) return
    if (next.transform.some((value, i) => !Object.is(value, old.transform[i]))) changed = true
    transforms[id] = next.transform
  }
  return changed ? transforms : undefined
}

export function expandTransformOnlyPatch(before: DesignDocument | undefined, transforms: unknown): DocumentPatch {
  if (!before || !transforms || typeof transforms !== 'object' || Array.isArray(transforms)) throw Error('Invalid transform-only patch')
  const entries = Object.entries(transforms)
  if (!entries.length || entries.length > MAX_COMPACT_TRANSFORMS) throw Error('Invalid transform-only patch')
  const nodes: Record<string, DesignNode> = {}
  let changed = false
  for (const [id, transform] of entries) {
    if (['__proto__', 'constructor', 'prototype'].includes(id)) throw Error('Invalid transform-only patch')
    const old = hasProjectedNode(before, id) ? projectedNode(before, id) : undefined
    if (!old || !Array.isArray(transform) || transform.length !== 6 || !transform.every(Number.isFinite))
      throw Error('Invalid transform-only patch')
    if (transform.some((value, i) => !Object.is(value, old.transform[i]))) changed = true
    nodes[id] = { ...old, transform: transform as Matrix }
  }
  if (!changed) throw Error('Invalid transform-only patch')
  return { nodes, fields: {} }
}

/** Only an authored translation, with its source paint and parent graph
 * intact. The committed viewport is re-rasterized by the page compiler. */
export function isBitmapTranslationPatch(before: DesignDocument, after: DesignDocument, patch: DocumentPatch): boolean {
  const ids = Object.keys(patch.nodes)
  if (ids.length !== 1 || Object.keys(patch.fields).length) return false
  const [id] = ids
  const old = projectedNode(before, id), next = projectedNode(after, id)
  if (!patch.nodes[id] || !next || !isBitmapPoseLayer(old) ||
      !old.transform.slice(0, 4).every((value, i) => Object.is(value, next.transform[i]))) return false
  return !!interactionPatchTransforms(before, { nodes: { [id]: next }, fields: {} }, ids)
}

/** Compare the two authored projections after applyDocumentPatch. A wire
 * image:null on a solid paint has already been normalized on this lane. */
export function isInnerShadowPosePatch(before:DesignDocument, after:DesignDocument, patch:DocumentPatch):boolean {
  const ids=Object.keys(patch.nodes)
  if (ids.length!==1 || Object.keys(patch.fields).length) return false
  const [id]=ids, next=projectedNode(after, id)
  if (!patch.nodes[id] || !next || !isInnerShadowFill(projectedNode(before, id))) return false
  return !!interactionPatchTransforms(before,{nodes:{[id]:next},fields:{}},ids)
}

/** A radius-field edit can repair the last exact canvas using native paint
 * damage. Compare authored projections so optional wire values cannot admit
 * an unrelated property or effect change. */
export function isProgressiveBlurEditPatch(before: DesignDocument, after: DesignDocument, patch: DocumentPatch) {
  const ids = Object.keys(patch.nodes)
  if (ids.length !== 1 || Object.keys(patch.fields).length) return false
  const [id] = ids, old = projectedNode(before, id), next = projectedNode(after, id)
  if (!patch.nodes[id] || !old || !next || old.effects.length !== next.effects.length ||
      !equalValue(old, { ...next, effects: old.effects })) return false
  let changed = false
  for (const [index, effect] of old.effects.entries()) {
    const current = next.effects[index]
    if (equalValue(effect, current)) continue
    if (changed || !effect.visible || !effect.gradientBlur || !current.gradientBlur ||
        !equalValue(effect, { ...current, gradientBlur: effect.gradientBlur })) return false
    changed = true
  }
  return changed
}
