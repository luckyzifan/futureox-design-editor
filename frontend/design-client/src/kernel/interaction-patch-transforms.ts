import type { DesignDocument, DesignNode, Matrix } from '../model'
import { equalValue, type DocumentPatch } from '../document-patch'
import { supportsExactTransformPatch } from './authored-patch-transition'

/** Rendering-lane optimization only. Native validates semantic dependency and
 * transform admission; a miss takes the ordinary authoritative patch route. */
export function interactionPatchTransforms(before: DesignDocument, patch: DocumentPatch,
  selection: readonly string[]): Record<string, Matrix> | null {
  const ids = Object.keys(patch.nodes)
  if (!ids.length || ids.length > 16 || Object.keys(patch.fields).length ||
      ids.some(id => !selection.includes(id))) return null
  const transforms: Record<string, Matrix> = {}
  for (const id of ids) {
    const old = before.nodes[id], next = patch.nodes[id]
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

/** True when serializing the full node body would likely carry a large inline
 * media or vector payload (e.g. a multi-MB base64 background image fill). */
export function hasLargeInlinePayload(node: DesignNode | undefined): boolean {
  if (!node) return false
  if (node.fills.some(fill => (typeof fill.image === 'string' && fill.image.length > 1024) ||
      (typeof fill.video === 'string' && fill.video.length > 1024))) return true
  if (node.strokes.some(stroke => (typeof stroke.paint.image === 'string' && stroke.paint.image.length > 1024) ||
      (typeof stroke.paint.video === 'string' && stroke.paint.video.length > 1024))) return true
  if ((node.network?.vertices.length ?? 0) > 64) return true
  if (((node.vectorGeometry?.fill.length ?? 0) + (node.vectorGeometry?.stroke?.length ?? 0)) > 256) return true
  return false
}

export function bitmapRotationPatch(before: DesignDocument, patch: DocumentPatch) {
  const ids = Object.keys(patch.nodes)
  if (ids.length !== 1 || !supportsExactTransformPatch(before, patch)) return
  const [id] = ids, old = before.nodes[id], next = patch.nodes[id]
  if (next && isBitmapPoseLayer(old) && next.transform.slice(0, 4).some((value, i) => !Object.is(value, old.transform[i])))
    return { [id]: next.transform }
}

export function expandBitmapRotationPatch(before: DesignDocument | undefined, transforms: unknown): DocumentPatch {
  if (!before || !transforms || typeof transforms !== 'object' || Array.isArray(transforms)) throw Error('Invalid bitmap rotation patch')
  const entries = Object.entries(transforms)
  if (entries.length !== 1) throw Error('Invalid bitmap rotation patch')
  const [[id, transform]] = entries
  const old = Object.hasOwn(before.nodes, id) ? before.nodes[id] : undefined
  if (!old || !isBitmapPoseLayer(old) || !Array.isArray(transform) || transform.length !== 6 ||
      !transform.every(Number.isFinite) || transform.slice(0, 4).every((value, i) => Object.is(value, old.transform[i])))
    throw Error('Invalid bitmap rotation patch')
  return { nodes: { [id]: { ...old, transform: transform as Matrix } }, fields: {} }
}

/** Generalized compact transform-only patch (translations, rotations, scales)
 * for 1..=16 nodes, avoiding multi-MB base64/geometry serialization on commit
 * so the wire stays bounded under MAX_PATCH_UTF8_BYTES and renews receipts. */
export function transformOnlyPatch(before: DesignDocument, patch: DocumentPatch): Record<string, Matrix> | undefined {
  const ids = Object.keys(patch.nodes)
  if (!ids.length || ids.length > 16 || !supportsExactTransformPatch(before, patch)) return
  const transforms: Record<string, Matrix> = {}
  let changed = false
  for (const id of ids) {
    const old = before.nodes[id], next = patch.nodes[id]
    if (!old || !next) return
    if (next.transform.some((value, i) => !Object.is(value, old.transform[i]))) changed = true
    transforms[id] = next.transform
  }
  return changed ? transforms : undefined
}

export function expandTransformOnlyPatch(before: DesignDocument | undefined, transforms: unknown): DocumentPatch {
  if (!before || !transforms || typeof transforms !== 'object' || Array.isArray(transforms)) throw Error('Invalid transform-only patch')
  const entries = Object.entries(transforms)
  if (!entries.length || entries.length > 16) throw Error('Invalid transform-only patch')
  const nodes: Record<string, DesignNode> = {}
  let changed = false
  for (const [id, transform] of entries) {
    if (['__proto__', 'constructor', 'prototype'].includes(id)) throw Error('Invalid transform-only patch')
    const old = Object.hasOwn(before.nodes, id) ? before.nodes[id] : undefined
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
  const old = before.nodes[id], next = after.nodes[id]
  if (!patch.nodes[id] || !next || !isBitmapPoseLayer(old) ||
      !old.transform.slice(0, 4).every((value, i) => Object.is(value, next.transform[i]))) return false
  return !!interactionPatchTransforms(before, { nodes: { [id]: next }, fields: {} }, ids)
}

/** Compare the two authored projections after applyDocumentPatch. A wire
 * image:null on a solid paint has already been normalized on this lane. */
export function isInnerShadowPosePatch(before:DesignDocument, after:DesignDocument, patch:DocumentPatch):boolean {
  const ids=Object.keys(patch.nodes)
  if (ids.length!==1 || Object.keys(patch.fields).length) return false
  const [id]=ids, next=after.nodes[id]
  if (!patch.nodes[id] || !next || !isInnerShadowFill(before.nodes[id])) return false
  return !!interactionPatchTransforms(before,{nodes:{[id]:next},fields:{}},ids)
}

/** A radius-field edit can repair the last exact canvas using native paint
 * damage. Compare authored projections so optional wire values cannot admit
 * an unrelated property or effect change. */
export function isProgressiveBlurEditPatch(before: DesignDocument, after: DesignDocument, patch: DocumentPatch) {
  const ids = Object.keys(patch.nodes)
  if (ids.length !== 1 || Object.keys(patch.fields).length) return false
  const [id] = ids, old = before.nodes[id], next = after.nodes[id]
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
