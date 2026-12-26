import { allParents, type ParentMap } from './geometry'
import { isEffectivelyLocked } from './layer-lock'
import type { DesignDocument, DesignNode } from './model'
import { createProtectedNodeScope, protectedNodeReason, type ProtectedNodeScope } from './protected-node'
import { frameCropPatches } from './selection-properties'
import { readSketchNodeBinding, setSketchNodeBinding } from './sketch-node-bindings'

function readLayerFlags(doc: DesignDocument, node: DesignNode): Record<string, unknown> | undefined {
  const raw = readSketchNodeBinding(doc, node, 'sketchLayerFlags')
  if (typeof raw !== 'string') return
  try {
    const parsed: unknown = JSON.parse(raw)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? parsed as Record<string, unknown> : undefined
  } catch {
    return undefined
  }
}

/** Sketch frames adjust their contents on resize unless explicitly disabled. */
export function sketchFrameAdjustsContent(doc: DesignDocument, node: DesignNode | undefined): boolean {
  if (!node || node.kind !== 'frame' || node.graphic || node.instance || node.instanceOrigin) return true
  const flags = readLayerFlags(doc, node)
  return flags?.resizesContent !== false
}

export function setSketchFrameAdjustsContent(doc: DesignDocument, node: DesignNode, adjusts: boolean) {
  if (node.kind !== 'frame' || node.graphic) return
  const flags = { ...(readLayerFlags(doc, node) ?? {}), resizesContent: adjusts }
  setSketchNodeBinding(doc, node, 'sketchLayerFlags', JSON.stringify(flags))
}

function eligibleSketchResizeFrame(
  doc: DesignDocument,
  frame: DesignNode | undefined,
  patch: Partial<DesignNode>,
): boolean {
  if (!frame || frame.kind !== 'frame' || frame.graphic || frame.instance || frame.instanceOrigin ||
      sketchFrameAdjustsContent(doc, frame)) return false
  const width = patch.width ?? frame.width
  const height = patch.height ?? frame.height
  return width !== frame.width || height !== frame.height
}

function isProtectedOrLocked(
  doc: DesignDocument,
  id: string,
  parents: ParentMap,
  protectedScope: ProtectedNodeScope,
): boolean {
  return isEffectivelyLocked(doc, id, parents) || protectedNodeReason(doc, id, protectedScope) !== null
}

function computeSketchFrameContentPatches(
  doc: DesignDocument,
  id: string,
  patch: Partial<DesignNode>,
  parents: ParentMap,
  protectedScope: ProtectedNodeScope,
): Record<string, Partial<DesignNode>> | undefined {
  const frame = doc.nodes[id]
  if (!frame || !eligibleSketchResizeFrame(doc, frame, patch)) return
  if (isProtectedOrLocked(doc, id, parents, protectedScope)) return
  const width = patch.width ?? frame.width
  const height = patch.height ?? frame.height
  const patches = frameCropPatches(doc, id, {
    transform: patch.transform ?? frame.transform,
    width, height, sizing: patch.sizing ?? frame.sizing,
  })
  for (const patchId of Object.keys(patches)) {
    if (patchId === id) continue
    if (isProtectedOrLocked(doc, patchId, parents, protectedScope)) delete patches[patchId]
  }
  const stack = frame.layout?.mode === 'horizontal' || frame.layout?.mode === 'vertical'
  const padding = frame.layout?.padding
  const capacityX = stack && padding ? width - padding[1] - padding[3] : width
  const capacityY = stack && padding ? height - padding[0] - padding[2] : height
  for (const childId of frame.children) {
    const child = doc.nodes[childId]
    if (!child?.sizing || isProtectedOrLocked(doc, childId, parents, protectedScope)) continue
    const widthRelative = child.sizing.width === 'relative'
    const heightRelative = child.sizing.height === 'relative'
    if (!widthRelative && !heightRelative) continue
    const sizing = { ...child.sizing }
    // Keep the child's resolved size while preserving its relative mode by
    // rebasing the ratio onto the new frame span/capacity. Converting to fixed
    // here would permanently destroy responsive sizing.
    if (widthRelative && width !== frame.width) {
      const ratio = capacityX > 0 ? child.width / capacityX : NaN
      if (Number.isFinite(ratio) && ratio >= 0 && ratio <= 100) sizing.widthRatio = ratio
    }
    if (heightRelative && height !== frame.height) {
      const ratio = capacityY > 0 ? child.height / capacityY : NaN
      if (Number.isFinite(ratio) && ratio >= 0 && ratio <= 100) sizing.heightRatio = ratio
    }
    patches[childId] = { ...patches[childId], sizing }
  }
  return patches
}

/** Keep direct children at their current geometry when a Sketch frame resizes
 * with "Adjust content on resize" off. Rebasing constraint references suppresses
 * the kernel's constraint delta; relative-sized children stay fixed. Locked or
 * protected children are skipped and never receive compensating patches. */
export function sketchFrameContentPatches(
  doc: DesignDocument,
  id: string,
  patch: Partial<DesignNode>,
): Record<string, Partial<DesignNode>> | undefined {
  if (!eligibleSketchResizeFrame(doc, doc.nodes[id], patch)) return
  const parents = allParents(doc)
  return computeSketchFrameContentPatches(doc, id, patch, parents, createProtectedNodeScope(doc, parents))
}

/** Apply `sketchFrameContentPatches` for one resized frame directly onto an
 * active transaction draft (single- or multi-selection Inspector / keyboard). */
export function applySketchFrameContentPatches(
  source: DesignDocument,
  draft: DesignDocument,
  node: DesignNode,
): void {
  if (node.locked) return
  const patch = {
    transform: node.transform,
    width: node.width,
    height: node.height,
    sizing: node.sizing,
  }
  if (!eligibleSketchResizeFrame(source, source.nodes[node.id], patch)) return
  const parents = allParents(source)
  const protectedScope = createProtectedNodeScope(source, parents)
  const patches = computeSketchFrameContentPatches(source, node.id, patch, parents, protectedScope)
  if (!patches) return
  for (const [patchId, childPatch] of Object.entries(patches)) {
    if (patchId === node.id) continue
    const target = draft.nodes[patchId]
    if (!target || target.locked || isProtectedOrLocked(source, patchId, parents, protectedScope)) continue
    Object.assign(target, childPatch)
  }
}

/** Merge `sketchFrameContentPatches` across all resized frames in a canvas
 * single- or multi-selection resize gesture patch map. */
export function applySketchFrameResizePatches(
  doc: DesignDocument,
  ids: readonly string[],
  basePatches: Record<string, Partial<DesignNode>>,
): Record<string, Partial<DesignNode>> {
  let merged: Record<string, Partial<DesignNode>> | undefined
  let parents: ParentMap | undefined
  let protectedScope: ProtectedNodeScope | undefined
  const multi = ids.length > 1
  for (const id of ids) {
    const frame = doc.nodes[id]
    const patch = basePatches[id]
    if (!frame || !patch) continue
    // Multi-selection box drags both translate and resize each frame; anchor
    // children to their frame's own origin instead of subtracting the box's
    // repositioning shift, while still rebasing constraints and relative ratios.
    const effectivePatch = multi ? { ...patch, transform: frame.transform } : patch
    if (!eligibleSketchResizeFrame(doc, frame, effectivePatch)) continue
    parents ??= allParents(doc)
    protectedScope ??= createProtectedNodeScope(doc, parents)
    const extra = computeSketchFrameContentPatches(doc, id, effectivePatch, parents, protectedScope)
    if (!extra) continue
    merged ??= { ...basePatches }
    for (const [patchId, childPatch] of Object.entries(extra)) {
      if (patchId === id && multi) continue
      merged[patchId] = { ...merged[patchId], ...childPatch }
    }
  }
  return merged ?? basePatches
}
