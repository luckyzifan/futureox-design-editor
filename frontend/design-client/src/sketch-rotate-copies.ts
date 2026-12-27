import { allParents, apply, bounds, boxPoints, around, inverse, rotate, unionBounds, worldMatrix, type ParentMap } from './geometry'
import { selectionLocalBounds } from './canvas-view'
import { applyBooleanCreate, prepareBooleanCreate } from './commands/boolean-command'
import { prepareDuplication, type DuplicationPlan } from './commands/duplication-command'
import { bakePaintsForTarget, bakeStrokesForTarget } from './commands/paint-bake'
import { applySelectionWrap, configureSelectionWrapper, prepareSelectionWrap, SelectionCommandError } from './commands/selection-command'
import { cloneValue } from './draft'
import { duplicateGraph } from './duplicate-graph'
import { sketchTargetIsCurrent } from './editor-preview-channel'
import type { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { isEffectivelyHidden } from './layer-lock'
import { isActiveSiblingMask } from './mask-crop'
import { node, type DesignDocument, type DesignNode, type Point } from './model'
import { commitPendingEdits } from './pending-edits'
import { createProtectedNodeScope, isProtectedPage, protectedNodeReason } from './protected-node'
import { resourceLimits } from './resource-budget'
import { isSketchHotspot } from './sketch-hotspot'
import { readSketchNodeBinding } from './sketch-node-bindings'
import { readSliceIncludedLayerIds, setSliceIncludedLayerIds } from './slice-export-layers'

const ROTATE_COPIES_LABEL = {
  en: 'Rotate Copies',
  'zh-CN': '旋转副本',
} as const

const resolveLocale = (locale: string | undefined): 'en' | 'zh-CN' =>
  typeof locale === 'string' && /^en(?:[-_]|$)/i.test(locale.trim()) ? 'en' : 'zh-CN'

/** Native Sketch 2025.1.3 Layer > Path > Rotate Copies asks for a copy count
 * and rotates copies around a center point. The sheet default is 6 copies,
 * producing 7 layers including the original, so the step is 360 / 7. The
 * built-in tool exposes a draggable center; this command uses the selection's
 * world-bounds center and keeps the original unrotated. */
export const MAX_ROTATE_COPIES = resourceLimits().maxBooleanOperands
export const DEFAULT_ROTATE_COPIES = 6

export type SketchRotateCopiesTarget = {
  document: DesignDocument
  revision: number
  session: number
  page: string
  selection: readonly string[]
  roots: readonly string[]
  center: Point
  content: DuplicationPlan['content']
}

export function validRotateCopies(value: number) {
  return Number.isInteger(value) && value >= 1 && value <= MAX_ROTATE_COPIES
}

function activeLayout(doc: DesignDocument, id: string) {
  const layout = doc.nodes[id]?.layout
  return !!layout && layout.mode !== 'none'
}

function selectionCenter(doc: DesignDocument, roots: readonly string[]): Point | null {
  const boxes = roots.map(id => {
    const node = doc.nodes[id]
    if (!node) return null
    // Group bounds track their children; the authored width/height may be a
    // stale placeholder after edits. Rotate around what is actually visible.
    const local = selectionLocalBounds(doc, id)
    if (![local.width, local.height].every(Number.isFinite)) return null
    const matrix = worldMatrix(doc, id)
    if (!matrix.every(Number.isFinite)) return null
    return bounds(boxPoints(local).map(point => apply(matrix, point)))
  })
  if (boxes.some(box => !box)) return null
  const all = unionBounds(boxes as Exclude<typeof boxes[number], null>[])
  return { x: all.x + all.width / 2, y: all.y + all.height / 2 }
}

function isHiddenForRotateCopies(doc: DesignDocument, id: string, parents: ParentMap): boolean {
  const n = doc.nodes[id]
  if (!n) return true
  const parentId = parents.get(id)
  if (parentId && doc.nodes[parentId] && isEffectivelyHidden(doc, parentId, parents)) return true
  if (n.visible) return false
  // A hidden Sketch shape mask (`mask: true, maskType: 'shape', visible: false`)
  // still actively clips visible siblings on canvas (#7313).
  return !isActiveSiblingMask(n)
}

function isRotateCopiesBlockedNode(doc: DesignDocument, id: string, parents: ParentMap): boolean {
  const n = doc.nodes[id]
  if (!n) return true
  if (n.kind === 'section' || n.kind === 'slice' || isSketchHotspot(doc, n) || !!n.connector) return true
  if (n.component || n.componentSet) return true
  const parentId = parents.get(id)
  if (parentId && doc.nodes[parentId]?.componentSet) return true
  if (isHiddenForRotateCopies(doc, id, parents)) return true
  return false
}

/** Snapshot the admitted selection before the dialog can be answered. */
export function rotateCopiesTarget(editor: Editor): SketchRotateCopiesTarget | null {
  const { doc, page, selection, busy } = editor.state
  if (editor.readOnly || interfacePreference.getSnapshot().uiMode !== 'sketch' || busy || editor.interactionActive ||
      isProtectedPage(doc, page) || !selection.length || selection.length > MAX_ROTATE_COPIES) return null
  const parents = editor.parentMap()
  if (selection.some(id => isRotateCopiesBlockedNode(doc, id, parents))) return null
  try {
    const plan = prepareDuplication(doc, selection, { kind: 'world-offset', x: 0, y: 0 },
      { fresh: true, singleStep: true, mutable: false })
    const roots = plan.content.roots
    const protectedScope = createProtectedNodeScope(doc, parents)
    if (isProtectedPage(doc, plan.pageId) || roots.some(id => protectedNodeReason(doc, id, protectedScope) !== null)) return null
    // Sections, slices, hotspots, connectors, hidden layers and component definitions/variants are not rotate-copy operands.
    if (!roots.length || roots.some(id => isRotateCopiesBlockedNode(doc, id, parents))) return null
    // Native layout owns the placement of flow children, so a rotated copy
    // would not keep its authored transform. Absolute children keep their
    // transform inside a layout container and containers themselves stay valid.
    if (roots.some(id => !doc.nodes[id]?.sizing?.absolute && activeLayout(doc, parents.get(id) ?? ''))) return null
    // Rotating inside a non-uniformly scaled parent would author a shear the
    // Sketch exporter cannot represent. Fail closed instead of generating an
    // unexportable copy.
    const similarity = (matrix: readonly number[]) => {
      const sx = Math.hypot(matrix[0], matrix[1]), sy = Math.hypot(matrix[2], matrix[3])
      const dot = matrix[0] * matrix[2] + matrix[1] * matrix[3]
      return Number.isFinite(sx) && Number.isFinite(sy) && sx > 1e-9 && sy > 1e-9 &&
        Math.abs(sx - sy) <= 1e-6 * Math.max(sx, sy) && Math.abs(dot) <= 1e-6 * sx * sy
    }
    if (roots.some(id => !similarity(worldMatrix(doc, id)))) return null
    const center = selectionCenter(doc, roots)
    if (!center) return null
    return { document: doc, revision: editor.state.version, session: editor.sessionGeneration, page,
      selection: [...selection], roots: [...roots], center, content: plan.content }
  } catch (error) {
    if (error instanceof SelectionCommandError) return null
    throw error
  }
}

export function canRotateCopies(editor: Editor) {
  return rotateCopiesTarget(editor) !== null
}

export function rotateCopiesTargetIsCurrent(editor: Editor, target: SketchRotateCopiesTarget) {
  return sketchTargetIsCurrent(editor, target)
}

function canCombineMaskCopiesAsBoolean(
  doc: DesignDocument,
  source: DesignNode,
  memberIds: readonly string[],
  copyNodeIds: readonly string[],
): boolean {
  if (memberIds.length < 2 || memberIds.length > resourceLimits().maxBooleanOperands) return false
  if (source.maskType !== 'shape' && source.maskType !== 'outline') return false
  if (!['rectangle', 'ellipse', 'polygon', 'star', 'vector'].includes(source.kind)) return false
  if (source.children.length > 0 && !source.booleanOperation) return false
  if (source.component || source.componentSet || source.instance || source.instanceOrigin || source.repeat) return false
  if (readSketchNodeBinding(doc, source, 'sketchOpenPath') === 'true') return false
  if (memberIds.slice(1).some((id, idx) => id !== copyNodeIds[idx])) return false
  return true
}

function collectSourceSliceAliases(doc: DesignDocument, source: DesignNode): Set<string> {
  const aliases = new Set<string>([source.id.toUpperCase()])
  for (const bindingKey of ['sketchObjectId', 'sketchLayerFromLibraryObjectID', 'sketchInstalledWireID'] as const) {
    const bound = readSketchNodeBinding(doc, source, bindingKey)
    if (bound) aliases.add(bound.toUpperCase())
  }
  return aliases
}

/** Combine a `mask: true` root and its duplicated copies (from Rotate Copies or
 * Make Grid) into one unified mask scope so siblings never stack mutually
 * cutting `mask: true` layers. Shape/outline masks combine into a single
 * boolean union; other masks wrap into a single mask group. Preserves
 * `exportSettings` and remaps attached `reviews` and Sketch slice references
 * onto the unified mask container (#7469). */
export function combineMaskCopies(
  draft: DesignDocument,
  before: DesignDocument,
  sourceId: string,
  copyRootIds: readonly string[],
  copyNodeIds: readonly string[],
): string[] {
  const source = draft.nodes[sourceId]
  if (!source || !copyRootIds.length) return [sourceId, ...copyRootIds]
  const memberIds = [sourceId, ...copyRootIds]
  const maskType = source.maskType
  const maskChain = source.maskChain
  const sketchFade = source.sketchFade !== undefined ? cloneValue(source.sketchFade) : undefined
  const wasVisible = source.visible
  const revealed: string[] = []
  const originalName = source.name
  const originalFills = cloneValue(source.fills)
  const originalStrokes = cloneValue(source.strokes)
  const originalStyleRefs = source.styleRefs ? cloneValue(source.styleRefs) : undefined
  const originalConstraints = source.constraints ? cloneValue(source.constraints) : undefined
  const originalExportSettings = source.exportSettings?.length ? cloneValue(source.exportSettings) : undefined
  const sourceWorld = worldMatrix(draft, sourceId)
  const sourceAliases = collectSourceSliceAliases(draft, source)
  const beforeSource = before.nodes[sourceId]
  if (beforeSource) {
    for (const alias of collectSourceSliceAliases(before, beforeSource)) sourceAliases.add(alias)
  }
  const beforeReviewIds = new Set((before.reviews ?? []).map(review => review.id))
  const useBoolean = canCombineMaskCopiesAsBoolean(draft, source, memberIds, copyNodeIds)

  for (const id of new Set([...memberIds, ...copyNodeIds])) {
    const item = draft.nodes[id]
    if (!item) continue
    item.mask = false
    delete item.maskType
    delete item.maskChain
    delete item.sketchFade
    if (!wasVisible && !item.visible) { revealed.push(id); item.visible = true }
  }

  try {
    let wrapperId: string
    if (useBoolean) {
      const plan = prepareBooleanCreate(
        draft,
        memberIds,
        { operation: 'union', name: originalName },
        { fresh: true },
        'existing-fill',
      )
      // Preserve an empty-fill mask's exact fills/strokes instead of promoting
      // border-only strokes to a solid fill inside the mask silhouette.
      if (!originalFills.some(fill => fill.visible && fill.opacity > 0)) {
        const parents = allParents(draft)
        plan.wrapper.fills = bakePaintsForTarget(draft, plan.wrap.parent, parents, source, originalFills, plan.wrapper)
        plan.wrapper.strokes = bakeStrokesForTarget(draft, plan.wrap.parent, parents, source, originalStrokes, plan.wrapper)
        if (originalStyleRefs) plan.wrapper.styleRefs = cloneValue(originalStyleRefs)
        else delete plan.wrapper.styleRefs
        if (plan.wrapper.bindings) {
          for (const key of Object.keys(plan.wrapper.bindings)) {
            if (key.startsWith('fills.')) delete plan.wrapper.bindings[key]
          }
          if (!Object.keys(plan.wrapper.bindings).length) delete plan.wrapper.bindings
        }
      }
      applyBooleanCreate(draft, plan)
      wrapperId = plan.wrapper.id
    } else {
      const wrap = prepareSelectionWrap(draft, memberIds, { fresh: true }, undefined, {
        allowLayoutParent: true,
        stack: 'back',
      })
      const group = node('group', 0, 0, wrap.width, wrap.height)
      configureSelectionWrapper(group, wrap)
      group.name = originalName
      applySelectionWrap(draft, wrap, group)
      wrapperId = group.id
    }
    const wrapper = draft.nodes[wrapperId]
    if (wrapper) {
      wrapper.name = originalName
      wrapper.mask = true
      if (maskType !== undefined) wrapper.maskType = maskType
      else delete wrapper.maskType
      if (maskChain !== undefined) wrapper.maskChain = maskChain
      else delete wrapper.maskChain
      if (sketchFade !== undefined) wrapper.sketchFade = sketchFade
      wrapper.visible = wasVisible
      if (originalConstraints && !wrapper.constraints) wrapper.constraints = originalConstraints
      if (originalExportSettings) {
        wrapper.exportSettings = originalExportSettings
        for (const id of new Set([...memberIds, ...copyNodeIds])) {
          const item = draft.nodes[id]
          if (item && id !== wrapperId) delete item.exportSettings
        }
      }
      if (draft.reviews?.length) {
        const copyIdSet = new Set([...copyRootIds, ...copyNodeIds])
        copyIdSet.delete(sourceId)
        copyIdSet.delete(wrapperId)
        let invWrapperWorld: ReturnType<typeof inverse> | undefined
        try {
          invWrapperWorld = inverse(worldMatrix(draft, wrapperId))
        } catch (error) {
          void error
        }
        draft.reviews = draft.reviews.filter(
          review => beforeReviewIds.has(review.id) || !review.nodeId || !copyIdSet.has(review.nodeId),
        )
        for (const review of draft.reviews) {
          if (review.nodeId !== sourceId) continue
          review.nodeId = wrapperId
          if (invWrapperWorld) {
            const mapped = apply(invWrapperWorld, apply(sourceWorld, review.position))
            if (Number.isFinite(mapped.x) && Number.isFinite(mapped.y)) {
              review.position = mapped
            }
          }
        }
      }
      for (const candidate of Object.values(draft.nodes)) {
        if (candidate.kind !== 'slice') continue
        const included = readSliceIncludedLayerIds(draft, candidate)
        if (!included.length) continue
        let changed = false
        const remapped = included.map(layerId => {
          if (layerId === sourceId || sourceAliases.has(layerId.toUpperCase())) {
            changed = true
            return wrapperId
          }
          return layerId
        })
        if (changed) setSliceIncludedLayerIds(draft, candidate, remapped)
      }
    }
    return [wrapperId]
  } catch (error) {
    if (!(error instanceof SelectionCommandError)) throw error
    // Unwrappable structural context (e.g. a component set): restore the single
    // original mask while keeping copies unmasked so no stacked mask chain forms.
    source.mask = true
    if (maskType !== undefined) source.maskType = maskType
    if (maskChain !== undefined) source.maskChain = maskChain
    if (sketchFade !== undefined) source.sketchFade = sketchFade
    for (const id of revealed) if (draft.nodes[id]) draft.nodes[id].visible = false
    return memberIds
  }
}

/** One undoable edit. Each step copies the same admitted roots and applies a
 * world rotation around the pivot (the captured selection center unless the
 * live preview moved it). Duplicated copies become the selection. */
export function applySketchRotateCopies(editor: Editor, target: SketchRotateCopiesTarget, copies: number, center: Point = target.center) {
  if (editor.readOnly || !validRotateCopies(copies)) return
  if (![center.x, center.y].every(value => Number.isFinite(value) && Math.abs(value) <= 1e7)) return
  if (!commitPendingEdits(editor) || !rotateCopiesTargetIsCurrent(editor, target)) return
  const protectedScope = createProtectedNodeScope(target.document)
  if (isProtectedPage(target.document, target.page) ||
      target.roots.some(id =>
        protectedNodeReason(target.document, id, protectedScope) !== null ||
        isRotateCopiesBlockedNode(target.document, id, protectedScope.parents),
      )) return
  const step = 360 / (copies + 1)
  const hasMaskRoot = target.roots.some(id => !!target.document.nodes[id]?.mask)
  // Sketch keeps the original in the resulting selection with its copies.
  const selection: string[] = hasMaskRoot ? [] : [...target.roots]
  const undoLabel = ROTATE_COPIES_LABEL[resolveLocale(interfacePreference.getSnapshot().locale)]
  return editor.change(undoLabel, draft => {
    if (!hasMaskRoot) {
      for (let index = 1; index <= copies; index++) {
        const transforms = new Map(target.roots.map(id => [id, around(center, rotate(step * index))]))
        const created = duplicateGraph(draft, target.content, { transforms, wrapAnimated: true })
        selection.push(...created.roots)
      }
      return
    }
    const copyRootsBySource = new Map<string, string[]>(target.roots.map(id => [id, []]))
    const copyNodesBySource = new Map<string, string[]>(target.roots.map(id => [id, []]))
    for (let index = 1; index <= copies; index++) {
      const transforms = new Map(target.roots.map(id => [id, around(center, rotate(step * index))]))
      const created = duplicateGraph(draft, target.content, { transforms, wrapAnimated: true })
      created.sourceRoots.forEach((sourceId, at) => {
        const rootCopy = created.roots[at]
        if (rootCopy) copyRootsBySource.get(sourceId)?.push(rootCopy)
        const nodeCopy = created.ids.get(sourceId)
        if (nodeCopy) copyNodesBySource.get(sourceId)?.push(nodeCopy)
      })
    }
    for (const sourceId of target.roots) {
      const copyRoots = copyRootsBySource.get(sourceId) ?? []
      if (target.document.nodes[sourceId]?.mask) {
        const copyNodes = copyNodesBySource.get(sourceId) ?? []
        selection.push(...combineMaskCopies(draft, target.document, sourceId, copyRoots, copyNodes))
      } else {
        selection.push(sourceId, ...copyRoots)
      }
    }
  }, selection)
}

const dialogs = new WeakMap<Editor, (target: SketchRotateCopiesTarget) => void>()

export function bindRotateCopiesDialog(editor: Editor, open: (target: SketchRotateCopiesTarget) => void) {
  dialogs.set(editor, open)
  return () => { if (dialogs.get(editor) === open) dialogs.delete(editor) }
}

export function requestRotateCopies(editor: Editor) {
  const open = dialogs.get(editor)
  if (!open || !commitPendingEdits(editor)) return
  const target = rotateCopiesTarget(editor)
  if (target) open(target)
}