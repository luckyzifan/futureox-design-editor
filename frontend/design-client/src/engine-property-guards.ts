import { disabledOverrideFields } from './disabled-override-fields'
import { hasFlippedFrameChanges, hasLockedFlippedLayoutChild, type FlipAxis } from './figma-flip'
import { allParents, multiply, worldMatrix, type ParentMap } from './geometry'
import { interfacePreference } from './interface-preference'
import { isEffectivelyLocked } from './layer-lock'
import type { DesignDocument, DesignNode, Matrix } from './model'
import type { PaintColorTarget } from './property-preview'
import {
  createProtectedNodeScope,
  isProtectedPage,
  protectedNodeReason,
  type ProtectedNodeScope,
} from './protected-node'
import { readSketchNodeBinding } from './sketch-node-bindings'
import { uprightTransformPatches } from './text-transform'

function isPaintOverrideDisabled(
  doc: DesignDocument,
  nodeId: string,
  kind: PaintColorTarget['kind'],
  parents: ParentMap,
): boolean {
  const n = doc.nodes[nodeId]
  if (!n || (!n.instanceOrigin && !n.instance)) return false
  const disabled = disabledOverrideFields(doc, nodeId, parents)
  if (disabled) {
    if (kind === 'solid-stroke') {
      if (disabled.has('strokes') || disabled.has('fillColor') || disabled.has('layerStyle')) return true
    } else if (disabled.has('fillColor') || disabled.has('fills')) {
      return true
    }
  }
  if (readSketchNodeBinding(doc, n, 'sketchAllowsOverrides') === 'false') return true
  if (n.instance) {
    const rootSource = doc.nodes[n.instance.componentId]
    if (rootSource && readSketchNodeBinding(doc, rootSource, 'sketchAllowsOverrides') === 'false') {
      return true
    }
  }
  let cursor: DesignNode | undefined = n
  for (let guard = 0; cursor?.instanceOrigin && guard < 32; guard++) {
    const owner: DesignNode | undefined = doc.nodes[cursor.instanceOrigin.owner]
    if (owner && readSketchNodeBinding(doc, owner, 'sketchAllowsOverrides') === 'false') return true
    const source: DesignNode | undefined = owner?.instance ? doc.nodes[owner.instance.componentId] : undefined
    if (source) {
      if (readSketchNodeBinding(doc, source, 'sketchAllowsOverrides') === 'false') return true
      const disabledKeys = source.component?.disabledOverrides
      if (disabledKeys?.length) {
        const { key, source: sourceId } = cursor.instanceOrigin
        if (disabledKeys.includes(key) || (sourceId && disabledKeys.includes(sourceId))) return true
      }
    }
    cursor = owner
  }
  return false
}

export function isPropertyPreviewTargetEditable(
  document: DesignDocument,
  target: PaintColorTarget,
  parents: ParentMap = allParents(document),
  scope: ProtectedNodeScope = createProtectedNodeScope(document, parents),
): boolean {
  const n = document.nodes[target.nodeId]
  if (!n || n.kind === 'slice') return false
  if (protectedNodeReason(document, target.nodeId, scope) !== null) return false
  if (isEffectivelyLocked(document, target.nodeId, parents)) return false
  if (isPaintOverrideDisabled(document, target.nodeId, target.kind, parents)) return false
  if (target.kind === 'solid-stroke') {
    const st = n.strokes[target.strokeIndex]
    return st?.id === target.strokeId && st.paint.kind === 'solid' &&
      !n.styleRefs?.strokes && !Object.keys(n.bindings ?? {}).some(path =>
        path === 'strokes' || path === `strokes.${target.strokeIndex}` || path.startsWith(`strokes.${target.strokeIndex}.paint`))
  }
  const p = n.fills[target.fillIndex]
  return p?.kind === 'solid' && p.id === target.fillId &&
    (!n.styleRefs?.fills || (interfacePreference.getSnapshot().uiMode === 'sketch' &&
      !n.instance && !n.instanceOrigin && !n.locked &&
      document.designSystem?.styles[n.styleRefs.fills]?.kind === 'paint')) &&
    !Object.keys(n.bindings ?? {}).some(path =>
      path === 'fills' || path === `fills.${target.fillIndex}` || path.startsWith(`fills.${target.fillIndex}.`))
}

export function validatePropertyPreviewAcquisition(
  document: DesignDocument,
  pageId: string,
  selection: readonly string[],
  targets: readonly PaintColorTarget[],
  parents: ParentMap,
): boolean {
  if (!targets.length || targets.length > 1000 || isProtectedPage(document, pageId)) return false
  const seen = new Set<string>()
  const scope = createProtectedNodeScope(document, parents)
  for (const target of targets) {
    const index = target.kind === 'solid-fill' ? target.fillIndex : target.kind === 'solid-stroke' ? target.strokeIndex : -1
    if (!Number.isSafeInteger(index) || index < 0 || !selection.includes(target.nodeId)) return false
    const key = JSON.stringify([target.kind, target.nodeId, index])
    if (seen.has(key)) return false
    seen.add(key)
    let at: string | undefined = target.nodeId
    while (at && parents.has(at) && document.nodes[at]) at = parents.get(at)
    if (at !== pageId || !isPropertyPreviewTargetEditable(document, target, parents, scope)) return false
  }
  return true
}

export type PlannedSelectionTransform = {
  blocked?: 'protected' | 'locked'
  patches: Record<string, Matrix>
  flips: Map<string, FlipAxis>
  targetIds: string[]
}

export function planTransformSelection(
  doc: DesignDocument,
  pageId: string,
  ids: readonly string[],
  m: Matrix,
  parents: ParentMap,
): PlannedSelectionTransform {
  const emptyFlips = new Map<string, FlipAxis>()
  if (isProtectedPage(doc, pageId)) {
    return { blocked: 'protected', patches: {}, flips: emptyFlips, targetIds: [] }
  }
  const scope = createProtectedNodeScope(doc, parents)
  for (const id of ids) {
    if (protectedNodeReason(doc, id, scope) !== null) {
      return { blocked: 'protected', patches: {}, flips: emptyFlips, targetIds: [] }
    }
  }
  const keepFramesUpright = (m[0] * m[3] - m[1] * m[2]) < 0
  const worlds = new Map(ids.map(id => [id, worldMatrix(doc, id, parents)]))
  const flips = new Map<string, FlipAxis>()
  const targets = ids
    .map(id => {
      const world = worlds.get(id)
      return world ? { id, world: multiply(m, world) } : undefined
    })
    .filter((entry): entry is { id: string; world: Matrix } => entry !== undefined)
  const patches = uprightTransformPatches(doc, targets, parents, { keepFramesUpright, frameFlips: flips })
  const targetIds = Object.keys(patches)
  if (hasLockedFlippedLayoutChild(doc, flips, parents)) {
    return { blocked: 'locked', patches: {}, flips: emptyFlips, targetIds: [] }
  }
  if (flips.size && targetIds.some(id => doc.nodes[id] && isEffectivelyLocked(doc, id, parents))) {
    return { blocked: 'locked', patches: {}, flips: emptyFlips, targetIds: [] }
  }
  if (!targetIds.length && !hasFlippedFrameChanges(doc, flips)) {
    return { patches: {}, flips: emptyFlips, targetIds: [] }
  }
  return { patches, flips, targetIds }
}
