/** Pure Figma Object menu commands for Issue #5819:
 * - Main Component: Push Changes to Main Component, Restore Main Component
 * - More Layout Options: Suggest Auto Layout, Remove All Auto Layout
 * - Delete Contents */
import { current, isDraft } from 'immer'
import { pruneAnimations } from './animation'
import { rebaseNodeAnimations } from './animation-rebase'
import { isSlotHost } from './component-slots'
import { isExternalLibraryComponent } from './component-push-detach'
import {
  definitionOwner,
  effectiveComponentProperties,
  instanceHasChanges,
  instanceOwner,
  pushInstanceChanges,
  stampKeys,
  templateMap,
} from './components'
import { pruneDevMeasures } from './dev-measures'
import { cloneValue } from './draft'
import type { Editor } from './engine'
import { realPages } from './fig-document'
import {
  allParents,
  apply,
  bounds,
  boxPoints,
  clampConnectorPoint,
  multiply,
  tryInverse,
  worldMatrix,
  type ParentMap,
} from './geometry'
import { interfacePreference, type InterfaceLocale } from './interface-preference'
import { isEffectivelyLocked } from './layer-lock'
import { clearGridPlacement, clearNonLayoutSizing } from './layout-sizing'
import { requestLayoutSuggestion } from './layout-suggestion-request'
import {
  container,
  defaultSizing,
  node,
  uid,
  type Bounds,
  type ComponentInstance,
  type DesignDocument,
  type DesignNode,
  type Matrix,
  type Sizing,
} from './model'
import { cleanupDeletedNodeMetadata, cleanupDeletedPatternSources } from './pattern-source-cleanup'
import { commitPendingEdits } from './pending-edits'
import { createProtectedNodeScope, isProtectedPage, protectedNodeReason } from './protected-node'
import { prunePrototypeReferences } from './prototype'
import { migrateCrossPageReparent } from './reparent-page-migration'
import { deleteSketchNodeBinding, readSketchNodeBinding } from './sketch-node-bindings'
import { readSliceIncludedLayerIds, setSliceIncludedLayerIds } from './slice-export-layers'
import { pruneDeletedSliceIncludedLayerIds } from './slice-ref-maintenance'
import { migrateVariantAxisBindings, pruneVariantAxisBindings, VARIANT_BINDING_PREFIX } from './variant-binding-paths'

export type FigmaObjectCommandId =
  | 'push-instance-changes'
  | 'restore-main-component'
  | 'suggest-auto-layout'
  | 'remove-all-auto-layout'
  | 'delete-contents'

export type RestoreMainComponentMode =
  | 'move-hidden'
  | 'clone-library'
  | 'attach-unattached'
  | 'recreate-missing'

export type ObjectCommandCheck<T = Record<never, never>> =
  | ({ ok: true } & T)
  | { ok: false; reason: string }

const localeText = (locale: InterfaceLocale, zh: string, en: string): string =>
  ({ 'zh-CN': zh, en })[locale]

function isReadOnlyEditor(editor: Editor): boolean {
  return editor.readOnly || editor.state.busy || editor.interactionActive
}

function ownerPageId(doc: DesignDocument, nodeId: string, parents: ParentMap): string | undefined {
  let at: string | undefined = nodeId
  const seen = new Set<string>()
  while (at && !seen.has(at)) {
    seen.add(at)
    const parent = parents.get(at)
    if (!parent) {
      return doc.pages.some(page => page.id === at) ? at : undefined
    }
    if (doc.pages.some(page => page.id === parent)) return parent
    at = parent
  }
  return undefined
}

function nodeWorldBounds(doc: DesignDocument, id: string, parents: ParentMap): Bounds | undefined {
  const n = doc.nodes[id]
  if (!n) return undefined
  const matrix = worldMatrix(doc, id, parents)
  const corners = boxPoints({ x: 0, y: 0, width: Math.max(0.01, n.width), height: Math.max(0.01, n.height) })
  return bounds(corners.map(point => apply(matrix, point)))
}

function boxesOverlap(a: Bounds, b: Bounds, pad = 16): boolean {
  return a.x < b.x + b.width + pad &&
    a.x + a.width + pad > b.x &&
    a.y < b.y + b.height + pad &&
    a.y + a.height + pad > b.y
}

function findNonOverlappingAdjacentOrigin(
  doc: DesignDocument,
  pageId: string,
  anchorBox: Bounds,
  width: number,
  height: number,
  excludeId?: string,
): [number, number] {
  const page = doc.pages.find(p => p.id === pageId)
  const parents = allParents(doc)
  const existingBoxes: Bounds[] = []
  for (const childId of page?.children ?? []) {
    if (childId === excludeId) continue
    const box = nodeWorldBounds(doc, childId, parents)
    if (box) existingBoxes.push(box)
  }
  const gap = 40
  let x = anchorBox.x + anchorBox.width + gap
  const y = anchorBox.y
  for (let step = 0; step < 128; step++) {
    const candidate: Bounds = { x, y, width: Math.max(0.01, width), height: Math.max(0.01, height) }
    const hit = existingBoxes.find(box => boxesOverlap(candidate, box, 16))
    if (!hit) break
    x = Math.max(x + gap, hit.x + hit.width + gap)
  }
  return [x, y]
}

/* -------------------------------------------------------------------------- */
/* Push Changes to Main Component                                             */
/* -------------------------------------------------------------------------- */

function resolvePushInstanceTarget(
  doc: DesignDocument,
  selection: readonly string[],
): string | undefined {
  if (selection.length !== 1) return undefined
  const selected = doc.nodes[selection[0]]
  if (!selected) return undefined
  if (selected.instance) return selected.id
  return instanceOwner(doc, selected.id)
}

export function canPushChangesToMainComponent(
  doc: DesignDocument,
  selection: readonly string[],
  parents: ParentMap = allParents(doc),
): ObjectCommandCheck<{ targetId: string; componentId: string }> {
  const targetId = resolvePushInstanceTarget(doc, selection)
  if (!targetId) return { ok: false, reason: 'select-one-instance' }
  const target = doc.nodes[targetId]
  const componentId = target?.instance?.componentId
  if (!target || !componentId || !doc.nodes[componentId]?.component) {
    return { ok: false, reason: 'missing-main' }
  }
  const scope = createProtectedNodeScope(doc, parents)
  if (isExternalLibraryComponent(doc, componentId)) {
    return { ok: false, reason: 'external-library' }
  }
  const targetProtected = protectedNodeReason(doc, targetId, scope)
  if (targetProtected === 'library') return { ok: false, reason: 'external-library' }
  if (targetProtected !== null) return { ok: false, reason: 'protected-page' }
  const mainProtected = protectedNodeReason(doc, componentId, scope)
  if (mainProtected === 'library') return { ok: false, reason: 'external-library' }
  if (mainProtected !== null) return { ok: false, reason: 'protected-page' }
  if (isEffectivelyLocked(doc, targetId, parents) || isEffectivelyLocked(doc, componentId, parents)) {
    return { ok: false, reason: 'locked' }
  }
  if (!instanceHasChanges(doc, targetId)) {
    return { ok: false, reason: 'no-changes' }
  }
  return { ok: true, targetId, componentId }
}

export function pushSelectionChangesToMainComponent(editor: Editor): boolean {
  if (isReadOnlyEditor(editor) || !commitPendingEdits(editor)) return false
  const doc = editor.state.doc
  if (isProtectedPage(doc, editor.state.page)) return false
  const parents = editor.parentMap(doc)
  const check = canPushChangesToMainComponent(doc, editor.state.selection, parents)
  if (!check.ok) {
    if (check.reason === 'locked') {
      editor.notify('请先解锁选中的图层及其父级', { key: 'lockedLayerEditBlocked' })
    }
    return false
  }
  let pushed = false
  const result = editor.change('将更改推送到主组件', draft => {
    pushed = pushInstanceChanges(draft, check.targetId)
  })
  return result.status === 'committed' && pushed
}

/* -------------------------------------------------------------------------- */
/* Restore Main Component                                                     */
/* -------------------------------------------------------------------------- */

function resolveOuterInstanceForRestore(
  doc: DesignDocument,
  selection: readonly string[],
): string | undefined {
  if (selection.length !== 1) return undefined
  const selected = doc.nodes[selection[0]]
  if (!selected) return undefined
  if (selected.instance && !selected.instanceOrigin) return selected.id
  const ownerId = instanceOwner(doc, selected.id)
  if (!ownerId) return undefined
  const owner = doc.nodes[ownerId]
  return owner?.instance && !owner.instanceOrigin ? ownerId : undefined
}

export function canRestoreMainComponent(
  doc: DesignDocument,
  selection: readonly string[],
  parents: ParentMap = allParents(doc),
  targetPageId?: string,
): ObjectCommandCheck<{ instanceId: string; componentId: string; mode: RestoreMainComponentMode }> {
  const instanceId = resolveOuterInstanceForRestore(doc, selection)
  if (!instanceId) return { ok: false, reason: 'select-one-instance' }
  const instNode = doc.nodes[instanceId]
  const spec = instNode?.instance
  if (!instNode || !spec) return { ok: false, reason: 'select-one-instance' }
  const scope = createProtectedNodeScope(doc, parents)
  if (protectedNodeReason(doc, instanceId, scope) !== null) {
    return { ok: false, reason: 'protected-page' }
  }
  const instancePageId = ownerPageId(doc, instanceId, parents)
  if (instancePageId && isProtectedPage(doc, instancePageId)) {
    return { ok: false, reason: 'protected-page' }
  }
  if (targetPageId && isProtectedPage(doc, targetPageId)) {
    return { ok: false, reason: 'protected-page' }
  }
  if (isEffectivelyLocked(doc, instanceId, parents)) return { ok: false, reason: 'locked' }
  const componentId = spec.componentId
  const main = doc.nodes[componentId]
  if (!main || !main.component) {
    return { ok: true, instanceId, componentId, mode: 'recreate-missing' }
  }
  const visiblePageIds = new Set(realPages(doc).map(page => page.id))
  const mainPageId = ownerPageId(doc, componentId, parents)
  if (mainPageId && visiblePageIds.has(mainPageId)) {
    return { ok: false, reason: 'already-visible' }
  }
  if (isExternalLibraryComponent(doc, componentId)) {
    return { ok: true, instanceId, componentId, mode: 'clone-library' }
  }
  if (isEffectivelyLocked(doc, componentId, parents)) {
    return { ok: false, reason: 'locked' }
  }
  if (!mainPageId) {
    return { ok: true, instanceId, componentId, mode: 'attach-unattached' }
  }
  return { ok: true, instanceId, componentId, mode: 'move-hidden' }
}

function stripNodeVariantBindings(target: DesignNode): void {
  if (!target.bindings) return
  for (const path of Object.keys(target.bindings)) {
    if (path.startsWith(VARIANT_BINDING_PREFIX)) delete target.bindings[path]
  }
  if (!Object.keys(target.bindings).length) delete target.bindings
}

/** Deep-clone a main component into a standalone local component while keeping
 * every descendant's authored `componentKey` intact so existing instance
 * overrides, property targets, and slot targets resolve without loss. */
function cloneLocalMainComponent(draft: DesignDocument, sourceMainId: string): string {
  const sourceMain = draft.nodes[sourceMainId]
  const effectiveProps = effectiveComponentProperties(draft, sourceMainId)
  const idMap = new Map<string, string>()
  const collect = (id: string) => {
    const current = draft.nodes[id]
    if (!current || idMap.has(id)) return
    idMap.set(id, uid())
    for (const childId of current.children ?? []) {
      const child = draft.nodes[childId]
      if (!child) continue
      // Skip stray instanceOrigin layers whose owner is outside the cloned subtree.
      if (child.instanceOrigin && !idMap.has(child.instanceOrigin.owner)) continue
      collect(childId)
    }
  }
  collect(sourceMainId)
  for (const [oldId, newId] of idMap) {
    const oldNode = draft.nodes[oldId]
    if (!oldNode) continue
    const copy = cloneValue(oldNode)
    copy.id = newId
    copy.children = copy.children
      .map(childId => idMap.get(childId))
      .filter((childId): childId is string => childId !== undefined)
    if (oldId === sourceMainId) {
      copy.componentKey = '$root'
      copy.component = {
        ...cloneValue(sourceMain?.component ?? { variants: {}, properties: {} }),
        variants: {},
        properties: cloneValue(effectiveProps),
      }
      delete copy.componentSet
      delete copy.componentSetProperties
      delete copy.instance
      delete copy.instanceOrigin
    } else if (copy.instanceOrigin) {
      const mappedOwner = idMap.get(copy.instanceOrigin.owner)
      if (mappedOwner) {
        copy.instanceOrigin = {
          ...copy.instanceOrigin,
          owner: mappedOwner,
          source: idMap.get(copy.instanceOrigin.source) ?? copy.instanceOrigin.source,
        }
      } else {
        delete copy.instanceOrigin
      }
    } else if (!copy.componentKey) {
      copy.componentKey = oldId
    }
    draft.nodes[newId] = copy
    deleteSketchNodeBinding(draft, copy, 'sketchForeignLibraryID')
    deleteSketchNodeBinding(draft, copy, 'symbolID')
  }
  const newRootId = idMap.get(sourceMainId) ?? sourceMainId
  stampKeys(draft, newRootId)
  return newRootId
}

/** Recreate a local Main Component from an orphaned instance whose source node
 * no longer exists in `draft.nodes`. */
function recreateMissingMainComponent(
  draft: DesignDocument,
  instanceNode: DesignNode,
  locale: InterfaceLocale,
): string {
  const main = node('frame', 0, 0, Math.max(0.01, instanceNode.width), Math.max(0.01, instanceNode.height))
  main.name = instanceNode.name || localeText(locale, '组件', 'Component')
  main.opacity = instanceNode.opacity
  main.blend = instanceNode.blend
  main.fills = cloneValue(instanceNode.fills)
  main.strokes = cloneValue(instanceNode.strokes)
  if (instanceNode.strokeWeights) main.strokeWeights = [...instanceNode.strokeWeights]
  main.effects = cloneValue(instanceNode.effects)
  main.radii = [...instanceNode.radii]
  main.smoothing = instanceNode.smoothing
  main.clip = instanceNode.clip
  if (instanceNode.layout) main.layout = cloneValue(instanceNode.layout)
  if (instanceNode.sizing) {
    const cleaned = clearNonLayoutSizing(instanceNode.sizing) ?? cloneValue(instanceNode.sizing)
    main.sizing = cleaned
  }
  if (instanceNode.layoutGrids) main.layoutGrids = cloneValue(instanceNode.layoutGrids)
  else if (instanceNode.layoutGrid) main.layoutGrid = cloneValue(instanceNode.layoutGrid)
  if (instanceNode.bindings) {
    main.bindings = cloneValue(instanceNode.bindings)
    stripNodeVariantBindings(main)
  }
  if (instanceNode.styleRefs) main.styleRefs = cloneValue(instanceNode.styleRefs)
  if (instanceNode.variableModes) main.variableModes = cloneValue(instanceNode.variableModes)
  if (instanceNode.cornerStyle) main.cornerStyle = instanceNode.cornerStyle
  if (instanceNode.cornerStyles) main.cornerStyles = [...instanceNode.cornerStyles]
  if (instanceNode.autoCorners) main.autoCorners = true
  if (instanceNode.sketchFade) main.sketchFade = cloneValue(instanceNode.sketchFade)
  if (instanceNode.spatial) main.spatial = cloneValue(instanceNode.spatial)

  const assignedSlotRoots = new Set(Object.values(instanceNode.instance?.slotContents ?? {}).flat())
  const slotHostsByKey = new Map<string, string>()
  const cloneDescendant = (sourceId: string): string | undefined => {
    if (assignedSlotRoots.has(sourceId)) return undefined
    const src = draft.nodes[sourceId]
    if (!src) return undefined
    const copy = cloneValue(src)
    copy.id = uid()
    const key = src.instanceOrigin?.key ?? src.componentKey ?? src.id
    copy.componentKey = key
    if (src.instanceOrigin?.owner === instanceNode.id) {
      slotHostsByKey.set(src.instanceOrigin.key, copy.id)
    }
    delete copy.instanceOrigin
    delete copy.component
    delete copy.componentSet
    delete copy.componentSetProperties
    if (src.instance) {
      const targetMain = draft.nodes[src.instance.componentId]
      if (targetMain?.component) {
        copy.instance = cloneValue(src.instance)
        // Rust forbids authored slotContents inside component definitions, and
        // materialized instanceOrigin descendants must be regenerated by the
        // kernel rather than stripped into authored children of the nested instance.
        delete copy.instance.slotContents
        copy.children = []
        draft.nodes[copy.id] = copy
        pruneVariantAxisBindings(draft, copy.id, new Set(Object.keys(targetMain.component.variants ?? {})))
        return copy.id
      }
      delete copy.instance
    }
    stripNodeVariantBindings(copy)
    const nextChildren: string[] = []
    for (const childId of src.children) {
      const clonedChild = cloneDescendant(childId)
      if (clonedChild) nextChildren.push(clonedChild)
    }
    copy.children = nextChildren
    draft.nodes[copy.id] = copy
    return copy.id
  }

  for (const childId of instanceNode.children) {
    const cloned = cloneDescendant(childId)
    if (cloned) main.children.push(cloned)
  }

  // Normalize any nested materialized descendants on the orphaned outer instance
  // so every instanceOrigin points to the outer instance root before kernel resolve.
  const normalizeOuterOrigins = (nodeId: string, seen = new Set<string>()) => {
    if (assignedSlotRoots.has(nodeId) || seen.has(nodeId)) return
    seen.add(nodeId)
    const current = draft.nodes[nodeId]
    if (!current) return
    if (current.instanceOrigin && current.instanceOrigin.owner !== instanceNode.id) {
      current.instanceOrigin = { ...current.instanceOrigin, owner: instanceNode.id }
    }
    for (const childId of current.children) normalizeOuterOrigins(childId, seen)
  }
  for (const childId of instanceNode.children) normalizeOuterOrigins(childId)

  const slots: Record<string, { name: string; targetKey: string }> = {}
  const preservedSlotContents: Record<string, string[]> = {}
  for (const [slotId, roots] of Object.entries(instanceNode.instance?.slotContents ?? {})) {
    const firstRoot = roots[0]
    const hostNode = Object.values(draft.nodes).find(
      candidate => candidate.instanceOrigin?.owner === instanceNode.id && candidate.children.includes(firstRoot),
    )
    const targetKey = hostNode?.instanceOrigin?.key
    if (targetKey && slotHostsByKey.has(targetKey)) {
      slots[slotId] = { name: hostNode.name || slotId, targetKey }
      preservedSlotContents[slotId] = [...roots]
    }
  }
  main.componentKey = '$root'
  main.component = {
    variants: {},
    properties: {},
    ...(Object.keys(slots).length ? { slots } : {}),
  }
  draft.nodes[main.id] = main
  stampKeys(draft, main.id)

  const nextInstance: ComponentInstance = {
    componentId: main.id,
    overrides: {},
    propertyValues: {},
    ...(Object.keys(preservedSlotContents).length ? { slotContents: preservedSlotContents } : {}),
  }
  draft.nodes[instanceNode.id] = { ...instanceNode, instance: nextInstance }
  pruneVariantAxisBindings(draft, instanceNode.id, new Set())
  return main.id
}

/** Pure document transformation for `Restore Main Component`.
 * Returns the restored Main Component node ID, or `undefined` if fail-closed. */
export function restoreMainComponentInDoc(
  draft: DesignDocument,
  pageId: string,
  instanceId: string,
  locale: InterfaceLocale = 'en',
): string | undefined {
  if (isProtectedPage(draft, pageId)) return undefined
  const parents = allParents(draft)
  const check = canRestoreMainComponent(draft, [instanceId], parents, pageId)
  if (!check.ok) return undefined
  const targetPage = draft.pages.find(page => page.id === pageId)
  const instanceNode = draft.nodes[instanceId]
  if (!targetPage || !instanceNode?.instance) return undefined
  const anchorBox = nodeWorldBounds(draft, instanceId, parents) ?? {
    x: instanceNode.transform[4],
    y: instanceNode.transform[5],
    width: instanceNode.width,
    height: instanceNode.height,
  }

  if (check.mode === 'move-hidden' || check.mode === 'attach-unattached') {
    const main = draft.nodes[check.componentId]
    if (!main?.component) return undefined
    const beforeDoc = isDraft(draft) ? current(draft) : cloneValue(draft)
    const oldTransform: Matrix = [...main.transform]
    const effectiveProps = effectiveComponentProperties(draft, main.id, parents)
    const oldParentId = parents.get(main.id)
    let enclosingSet: DesignNode | undefined
    for (let at = oldParentId; at && draft.nodes[at]; at = parents.get(at)) {
      if (draft.nodes[at].componentSet) {
        enclosingSet = draft.nodes[at]
        break
      }
    }
    if (oldParentId) {
      const parentNode = draft.nodes[oldParentId]
      if (parentNode) {
        parentNode.children = parentNode.children.filter(id => id !== main.id)
      } else {
        const oldPage = draft.pages.find(page => page.id === oldParentId)
        if (oldPage) oldPage.children = oldPage.children.filter(id => id !== main.id)
      }
    }
    if (enclosingSet) {
      main.component = {
        ...cloneValue(main.component),
        variants: {},
        properties: cloneValue(effectiveProps),
      }
      if (enclosingSet.componentSetProperties) {
        for (const prop of Object.values(enclosingSet.componentSetProperties)) {
          if (prop.variantValues && Object.hasOwn(prop.variantValues, main.id)) {
            delete prop.variantValues[main.id]
          }
          if (prop.variantTargets && Object.hasOwn(prop.variantTargets, main.id)) {
            delete prop.variantTargets[main.id]
          }
        }
      }
      migrateVariantAxisBindings(draft, new Map([
        [main.id, { renames: new Map(), removed: new Set(), validAxes: new Set() }],
      ]))
      if (enclosingSet.children.length === 0) {
        const enclosingSetId = enclosingSet.id
        const setParentId = parents.get(enclosingSetId)
        if (setParentId) {
          const setParentNode = draft.nodes[setParentId]
          if (setParentNode) {
            setParentNode.children = setParentNode.children.filter(id => id !== enclosingSetId)
          } else {
            const setPage = draft.pages.find(page => page.id === setParentId)
            if (setPage) setPage.children = setPage.children.filter(id => id !== enclosingSetId)
          }
        }
        delete draft.nodes[enclosingSetId]
        const removedSet = new Set([enclosingSetId])
        cleanupDeletedPatternSources(draft, removedSet)
        cleanupDeletedNodeMetadata(draft, removedSet)
        pruneDeletedSliceIncludedLayerIds(draft, removedSet, beforeDoc)
        pruneAnimations(draft)
        prunePrototypeReferences(beforeDoc, draft)
      }
    }
    const [x, y] = findNonOverlappingAdjacentOrigin(draft, pageId, anchorBox, main.width, main.height, main.id)
    main.transform = [1, 0, 0, 1, x, y]
    if (main.sizing) {
      const cleaned = clearNonLayoutSizing(main.sizing)
      if (cleaned) main.sizing = cleaned
    }
    if (!targetPage.children.includes(main.id)) targetPage.children.push(main.id)
    if (draft.animations?.length) {
      const invOld = tryInverse(oldTransform)
      const rebase: Matrix = invOld
        ? multiply(main.transform, invOld)
        : [1, 0, 0, 1, x - oldTransform[4], y - oldTransform[5]]
      rebaseNodeAnimations(draft, [main.id], rebase)
    }
    migrateCrossPageReparent(beforeDoc, draft, parents, [main.id], pageId)
    return main.id
  }

  if (check.mode === 'clone-library') {
    const main = draft.nodes[check.componentId]
    if (!main?.component) return undefined
    const restoredId = cloneLocalMainComponent(draft, main.id)
    const restored = draft.nodes[restoredId]
    if (!restored) return undefined
    const [x, y] = findNonOverlappingAdjacentOrigin(draft, pageId, anchorBox, restored.width, restored.height, restoredId)
    restored.transform = [1, 0, 0, 1, x, y]
    if (restored.sizing) {
      const cleaned = clearNonLayoutSizing(restored.sizing)
      if (cleaned) restored.sizing = cleaned
    }
    targetPage.children.push(restoredId)
    draft.nodes[instanceId] = {
      ...instanceNode,
      instance: {
        ...cloneValue(instanceNode.instance),
        componentId: restoredId,
      },
    }
    pruneVariantAxisBindings(draft, instanceId, new Set())
    return restoredId
  }

  const restoredId = recreateMissingMainComponent(draft, instanceNode, locale)
  const restored = draft.nodes[restoredId]
  if (!restored) return undefined
  const [x, y] = findNonOverlappingAdjacentOrigin(draft, pageId, anchorBox, restored.width, restored.height, restoredId)
  restored.transform = [1, 0, 0, 1, x, y]
  targetPage.children.push(restoredId)
  return restoredId
}

export function restoreSelectionMainComponent(editor: Editor): string | undefined {
  if (isReadOnlyEditor(editor) || !commitPendingEdits(editor)) return undefined
  const doc = editor.state.doc
  if (isProtectedPage(doc, editor.state.page)) return undefined
  const parents = editor.parentMap(doc)
  const check = canRestoreMainComponent(doc, editor.state.selection, parents, editor.state.page)
  if (!check.ok) {
    if (check.reason === 'locked') {
      editor.notify('请先解锁选中的图层及其父级', { key: 'lockedLayerEditBlocked' })
    }
    return undefined
  }
  const locale = interfacePreference.getSnapshot().locale
  let restoredId: string | undefined
  const result = editor.change('恢复主组件', draft => {
    restoredId = restoreMainComponentInDoc(draft, editor.state.page, check.instanceId, locale)
  })
  if (result.status !== 'committed' || !restoredId) return undefined
  editor.select([restoredId])
  return restoredId
}

/* -------------------------------------------------------------------------- */
/* Suggest Auto Layout                                                        */
/* -------------------------------------------------------------------------- */

export function canSuggestAutoLayout(
  doc: DesignDocument,
  selection: readonly string[],
  parents: ParentMap = allParents(doc),
): ObjectCommandCheck<{ frameId: string }> {
  if (selection.length !== 1) return { ok: false, reason: 'select-one-container' }
  const frameId = selection[0]
  const target = doc.nodes[frameId]
  if (!target || !container(target) || target.kind === 'section' || target.instance || target.instanceOrigin) {
    return { ok: false, reason: 'not-layout-container' }
  }
  const scope = createProtectedNodeScope(doc, parents)
  if (protectedNodeReason(doc, frameId, scope) !== null) return { ok: false, reason: 'protected-page' }
  if (isEffectivelyLocked(doc, frameId, parents)) return { ok: false, reason: 'locked' }
  return { ok: true, frameId }
}

export function suggestAutoLayoutForSelection(editor: Editor): boolean {
  if (isReadOnlyEditor(editor) || !commitPendingEdits(editor)) return false
  const doc = editor.state.doc
  if (isProtectedPage(doc, editor.state.page)) return false
  const parents = editor.parentMap(doc)
  const check = canSuggestAutoLayout(doc, editor.topSelection(true), parents)
  if (!check.ok) {
    if (check.reason === 'locked') {
      editor.notify('请先解锁选中的图层及其父级', { key: 'lockedLayerEditBlocked' })
    }
    return false
  }
  try {
    const preview = editor.previewSuggestedLayout(check.frameId)
    if (preview.suggestions.length > 0) {
      const outcome = editor.applySuggestedLayout(preview, preview.suggestions[0].id)
      return outcome.status === 'committed'
    }
    requestLayoutSuggestion(editor)
    return false
  } catch (error) {
    void error
    requestLayoutSuggestion(editor)
    return false
  }
}

/* -------------------------------------------------------------------------- */
/* Remove All Auto Layout                                                     */
/* -------------------------------------------------------------------------- */

function collectNestedAutoLayoutTargets(
  doc: DesignDocument,
  rootIds: readonly string[],
  parents: ParentMap,
): ObjectCommandCheck<{ targetIds: string[] }> {
  if (!rootIds.length) return { ok: false, reason: 'no-selection' }
  const scope = createProtectedNodeScope(doc, parents)
  const targetIds: string[] = []
  const visited = new Set<string>()
  for (const rootId of rootIds) {
    const root = doc.nodes[rootId]
    if (!root) return { ok: false, reason: 'no-selection' }
    if (protectedNodeReason(doc, rootId, scope) !== null) return { ok: false, reason: 'protected-page' }
    if (root.instanceOrigin || root.instance) return { ok: false, reason: 'instance-structure' }
    if (isEffectivelyLocked(doc, rootId, parents)) return { ok: false, reason: 'locked' }
    const stack = [rootId]
    while (stack.length) {
      const id = stack.pop()
      if (!id || visited.has(id)) continue
      visited.add(id)
      const n = doc.nodes[id]
      if (!n || n.instance || n.instanceOrigin) continue
      if (n.layout && n.layout.mode !== 'none') {
        if (protectedNodeReason(doc, id, scope) !== null) return { ok: false, reason: 'protected-page' }
        if (isEffectivelyLocked(doc, id, parents)) return { ok: false, reason: 'locked' }
        for (const childId of n.children) {
          if (doc.nodes[childId]?.locked) return { ok: false, reason: 'locked' }
        }
        targetIds.push(id)
      }
      for (const childId of n.children) stack.push(childId)
    }
  }
  if (!targetIds.length) return { ok: false, reason: 'no-auto-layout' }
  return { ok: true, targetIds }
}

export function canRemoveAllAutoLayout(
  doc: DesignDocument,
  selection: readonly string[],
  parents: ParentMap = allParents(doc),
): ObjectCommandCheck<{ targetIds: string[] }> {
  return collectNestedAutoLayoutTargets(doc, selection, parents)
}

export function removeAllAutoLayoutInDoc(draft: DesignDocument, targetIds: readonly string[]): string[] {
  const parents = allParents(draft)
  const scope = createProtectedNodeScope(draft, parents)
  if (targetIds.some(id => protectedNodeReason(draft, id, scope) !== null)) return []
  const stripped = new Set(targetIds)
  const changed: string[] = []
  for (const id of targetIds) {
    const n = draft.nodes[id]
    const layout = n?.layout
    if (!n || !layout || layout.mode === 'none') continue
    delete n.layout
    if (n.bindings) {
      for (const path of Object.keys(n.bindings)) {
        if (path === 'layout' || path.startsWith('layout.') || path === 'sketchStack') {
          delete n.bindings[path]
        }
      }
      if (!Object.keys(n.bindings).length) delete n.bindings
    }
    const parentId = parents.get(id)
    const parent = parentId ? draft.nodes[parentId] : undefined
    const inSurvivingLayout = Boolean(
      parent && !stripped.has(parent.id) && parent.layout && parent.layout.mode !== 'none',
    )
    if (n.sizing) {
      const prev = n.sizing
      const next: Sizing = {
        ...defaultSizing(),
        ...prev,
        width: inSurvivingLayout && (prev.width === 'fill' || prev.width === 'relative') ? prev.width : 'fixed',
        height: inSurvivingLayout && (prev.height === 'fill' || prev.height === 'relative') ? prev.height : 'fixed',
      }
      if (next.width !== 'relative') delete next.widthRatio
      if (next.height !== 'relative') delete next.heightRatio
      if (!inSurvivingLayout) {
        next.absolute = false
        next.alignSelf = null
        clearGridPlacement(next)
      }
      n.sizing = next
    }
    for (const childId of n.children) {
      const child = draft.nodes[childId]
      if (!child) continue
      if (child.sizing) {
        const sizing = child.sizing
        const inFlow = child.visible && !sizing.absolute
        const stretched = inFlow && (sizing.alignSelf ?? layout.align) === 'stretch'
        const [a, b, c, d] = child.transform.map(Math.abs)
        const xSwapped = c > a + 1e-9
        const ySwapped = b > d + 1e-9
        const xFit = (inFlow && sizing.width === 'fill' || stretched && sizing.width !== 'relative' && (layout.mode === 'vertical' || layout.mode === 'grid')) &&
          (xSwapped ? c : a) > 1e-9
        const yFit = (inFlow && sizing.height === 'fill' || stretched && sizing.height !== 'relative' && (layout.mode === 'horizontal' || layout.mode === 'grid')) &&
          (ySwapped ? b : d) > 1e-9
        const paired = Boolean(child.constrainProportions && (xFit && sizing.height !== 'fill' || yFit && sizing.width !== 'fill'))
        const widthAssigned = paired || (xFit && !xSwapped) || (yFit && ySwapped)
        const heightAssigned = paired || (xFit && xSwapped) || (yFit && !ySwapped)
        const childStillHasLayout = Boolean(child.layout && child.layout.mode !== 'none' && !stripped.has(child.id))
        const keepChildHug = child.kind === 'text' || childStillHasLayout
        const nextChild: Sizing = {
          ...sizing,
          width: sizing.width === 'fill' || sizing.width === 'relative' || (sizing.width === 'hug' && (widthAssigned || !keepChildHug)) ? 'fixed' : sizing.width,
          height: sizing.height === 'fill' || sizing.height === 'relative' || (sizing.height === 'hug' && (heightAssigned || !keepChildHug)) ? 'fixed' : sizing.height,
          absolute: false,
          alignSelf: null,
        }
        delete nextChild.widthRatio
        delete nextChild.heightRatio
        clearGridPlacement(nextChild)
        child.sizing = nextChild
      }
      if (child.constraints) {
        child.constraints = { ...child.constraints, referenceWidth: n.width, referenceHeight: n.height }
      }
    }
    changed.push(id)
  }
  return changed
}

export function removeAllAutoLayoutForSelection(editor: Editor): boolean {
  if (isReadOnlyEditor(editor) || !commitPendingEdits(editor)) return false
  const doc = editor.state.doc
  if (isProtectedPage(doc, editor.state.page)) return false
  const parents = editor.parentMap(doc)
  const check = canRemoveAllAutoLayout(doc, editor.topSelection(true), parents)
  if (!check.ok) {
    if (check.reason === 'locked') {
      editor.notify('请先解锁选中的图层及其父级', { key: 'lockedLayerEditBlocked' })
    }
    return false
  }
  const result = editor.change('移除全部自动布局', draft => {
    removeAllAutoLayoutInDoc(draft, check.targetIds)
  }, editor.state.selection)
  return result.status === 'committed'
}

/* -------------------------------------------------------------------------- */
/* Delete Contents                                                            */
/* -------------------------------------------------------------------------- */

function slotHostAssignment(
  doc: DesignDocument,
  hostId: string,
): { instanceId: string; slotId: string; roots: string[] } | undefined {
  if (!isSlotHost(doc, hostId)) return undefined
  const host = doc.nodes[hostId]
  const origin = host?.instanceOrigin
  const inst = origin ? doc.nodes[origin.owner]?.instance : undefined
  const slots = inst ? doc.nodes[inst.componentId]?.component?.slots : undefined
  if (!origin || !inst || !slots) return undefined
  for (const [slotId, decl] of Object.entries(slots)) {
    if (decl.targetKey === origin.key) {
      return { instanceId: origin.owner, slotId, roots: [...(inst.slotContents?.[slotId] ?? [])] }
    }
  }
  return undefined
}

function collectRemovedSubtree(doc: DesignDocument, roots: readonly string[]): Set<string> {
  const removed = new Set<string>()
  const stack = [...roots]
  while (stack.length) {
    const id = stack.pop()
    if (!id || removed.has(id)) continue
    removed.add(id)
    const children = doc.nodes[id]?.children
    if (children) stack.push(...children)
  }
  return removed
}

export function canDeleteContents(
  doc: DesignDocument,
  selection: readonly string[],
  parents: ParentMap = allParents(doc),
): ObjectCommandCheck<{ containerIds: string[]; childRootIds: string[]; slotHostClears: { hostId: string; instanceId: string; slotId: string; roots: string[] }[] }> {
  if (!selection.length) return { ok: false, reason: 'no-selection' }
  const scope = createProtectedNodeScope(doc, parents)
  const containerIds: string[] = []
  const childRootIds: string[] = []
  const slotHostClears: { hostId: string; instanceId: string; slotId: string; roots: string[] }[] = []
  for (const id of selection) {
    const n = doc.nodes[id]
    if (!n || !container(n) || n.componentSet || n.booleanOperation) {
      return { ok: false, reason: 'not-container' }
    }
    if (protectedNodeReason(doc, id, scope) !== null) {
      return { ok: false, reason: 'protected-page' }
    }
    if (n.instance && !n.instanceOrigin) {
      return { ok: false, reason: 'instance-structure' }
    }
    if (isEffectivelyLocked(doc, id, parents)) return { ok: false, reason: 'locked' }
    if (n.instanceOrigin) {
      const assignment = slotHostAssignment(doc, id)
      if (!assignment) return { ok: false, reason: 'instance-structure' }
      if (protectedNodeReason(doc, assignment.instanceId, scope) !== null) return { ok: false, reason: 'protected-page' }
      if (isEffectivelyLocked(doc, assignment.instanceId, parents)) return { ok: false, reason: 'locked' }
      if (assignment.roots.length) {
        slotHostClears.push({ hostId: id, ...assignment })
        childRootIds.push(...assignment.roots)
      }
      containerIds.push(id)
      continue
    }
    containerIds.push(id)
    childRootIds.push(...n.children)
  }
  if (!childRootIds.length) return { ok: false, reason: 'empty-container' }
  const removed = collectRemovedSubtree(doc, childRootIds)
  for (const id of removed) {
    if (protectedNodeReason(doc, id, scope) !== null) return { ok: false, reason: 'protected-page' }
    if (doc.nodes[id]?.locked) return { ok: false, reason: 'locked' }
  }
  // Fail closed if deleting descendants would remove a Main Component still
  // referenced by any surviving external instance (directly or via swapComponent).
  for (const id of removed) {
    if (!doc.nodes[id]?.component) continue
    const hasSurvivingInstance = Object.values(doc.nodes).some(candidate => {
      if (removed.has(candidate.id) || !candidate.instance) return false
      if (candidate.instance.componentId === id) return true
      return Object.values(candidate.instance.overrides ?? {}).some(
        fields => !!fields && typeof fields === 'object' && fields.swapComponent === id,
      )
    })
    if (hasSurvivingInstance) return { ok: false, reason: 'referenced-main-component' }
  }
  // Fail closed if deleting descendants inside a Main Component would remove a
  // declared slot whose slotId is currently assigned on any instance.
  for (const id of containerIds) {
    const ownerId = definitionOwner(doc, id, parents)
    const slots = ownerId ? doc.nodes[ownerId]?.component?.slots : undefined
    if (!ownerId || !slots) continue
    const targets = templateMap(doc, ownerId)
    for (const [slotId, slot] of Object.entries(slots)) {
      const slotNodeId = targets.get(slot.targetKey)
      if (slotNodeId && removed.has(slotNodeId)) {
        const assigned = Object.values(doc.nodes).some(
          candidate => candidate.instance?.componentId === ownerId && Object.hasOwn(candidate.instance.slotContents ?? {}, slotId),
        )
        if (assigned) return { ok: false, reason: 'assigned-slot-descendant' }
      }
    }
  }
  return { ok: true, containerIds, childRootIds, slotHostClears }
}

/** Pure document transformation for `Delete Contents`: clears all children of
 * the selected container(s), preserves the container itself and its styling &
 * geometry, and cleans up removed descendants' animations, bindings, reviews,
 * connectors, metadata, pattern sources, and prototype references. */
export function deleteContainerContentsInDoc(
  before: DesignDocument,
  draft: DesignDocument,
  containerIds: readonly string[],
): Set<string> {
  const parents = allParents(draft)
  const check = canDeleteContents(draft, containerIds, parents)
  if (!check.ok) return new Set()
  const removed = collectRemovedSubtree(draft, check.childRootIds)

  // Prune any slot declarations in enclosing main components whose target node is deleted.
  const prunedOwners = new Set<string>()
  for (const id of check.containerIds) {
    const ownerId = definitionOwner(draft, id, parents)
    if (!ownerId || prunedOwners.has(ownerId)) continue
    prunedOwners.add(ownerId)
    const comp = draft.nodes[ownerId]?.component
    if (!comp?.slots) continue
    const targets = templateMap(draft, ownerId)
    for (const [slotId, slot] of Object.entries(comp.slots)) {
      const slotNodeId = targets.get(slot.targetKey)
      if (slotNodeId && removed.has(slotNodeId)) delete comp.slots[slotId]
    }
    if (!Object.keys(comp.slots).length) delete comp.slots
  }

  for (const clear of check.slotHostClears) {
    const host = draft.nodes[clear.hostId]
    const clearSet = new Set(clear.roots)
    if (host) host.children = host.children.filter(childId => !clearSet.has(childId))
    const inst = draft.nodes[clear.instanceId]?.instance
    if (inst?.slotContents && Object.hasOwn(inst.slotContents, clear.slotId)) {
      inst.slotContents[clear.slotId] = []
    }
  }

  const slotHostIds = new Set(check.slotHostClears.map(entry => entry.hostId))
  for (const id of check.containerIds) {
    if (slotHostIds.has(id)) continue
    const target = draft.nodes[id]
    if (target) target.children = []
  }

  for (const id of removed) {
    delete draft.nodes[id]
  }

  // Detach connector endpoints referencing removed descendants.
  for (const candidate of Object.values(draft.nodes)) {
    const conn = candidate.connector
    if (!conn) continue
    for (const side of ['from', 'to'] as const) {
      const ep = conn[side]
      if (!ep.nodeId || !removed.has(ep.nodeId)) continue
      const old = before.nodes[ep.nodeId]
      if (old && ep.anchor) {
        const point = clampConnectorPoint(
          apply(worldMatrix(before, ep.nodeId), { x: old.width * ep.anchor.x, y: old.height * ep.anchor.y }),
        )
        if (point) ep.point = point
      }
      delete ep.nodeId
      delete ep.anchor
    }
  }

  // Clean reviews/annotations bound to removed descendants.
  if (draft.reviews?.length) {
    draft.reviews = draft.reviews.filter(
      review => !(review.kind === 'annotation' && review.nodeId && removed.has(review.nodeId)),
    )
    for (const review of draft.reviews) {
      if (review.nodeId && removed.has(review.nodeId)) {
        if (before.nodes[review.nodeId]) {
          review.position = apply(worldMatrix(before, review.nodeId), review.position)
        }
        delete review.nodeId
      }
    }
  }

  // Prune removed descendants from every surviving Sketch slice's includedLayerIds.
  const removedUpper = new Set<string>()
  for (const id of removed) {
    removedUpper.add(id.toUpperCase())
    const beforeNode = before.nodes[id]
    if (!beforeNode) continue
    for (const aliasKey of ['sketchObjectId', 'sketchLayerFromLibraryObjectID', 'sketchInstalledWireID'] as const) {
      const alias = readSketchNodeBinding(before, beforeNode, aliasKey)
      if (alias) removedUpper.add(alias.toUpperCase())
    }
  }
  for (const candidate of Object.values(draft.nodes)) {
    if (candidate.kind !== 'slice') continue
    const included = readSliceIncludedLayerIds(draft, candidate)
    if (!included.length) continue
    const kept = included.filter(entry => !removed.has(entry) && !removedUpper.has(entry.toUpperCase()))
    if (kept.length !== included.length) setSliceIncludedLayerIds(draft, candidate, kept)
  }

  // Clear surviving text-on-path bindings referencing removed descendants.
  for (const candidate of Object.values(draft.nodes)) {
    const sourceId = readSketchNodeBinding(draft, candidate, 'sketchTextPathSource')
    if (sourceId && removed.has(sourceId)) {
      deleteSketchNodeBinding(draft, candidate, 'sketchTextPathSource')
    }
  }
  const rawMetadata = draft.designSystem?.sketchContainers?.nodeMetadata
  if (rawMetadata && typeof rawMetadata === 'object' && !Array.isArray(rawMetadata)) {
    const nodeMetadata = rawMetadata as Record<string, unknown>
    for (const [id, entry] of Object.entries(nodeMetadata)) {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue
      const bindings = (entry as { bindings?: Record<string, unknown> }).bindings
      if (!bindings || typeof bindings !== 'object' || Array.isArray(bindings)) continue
      if (typeof bindings.sketchTextPathSource === 'string' && removed.has(bindings.sketchTextPathSource)) {
        delete bindings.sketchTextPathSource
        if (!Object.keys(bindings).length) delete (entry as { bindings?: unknown }).bindings
        if (!Object.keys(entry).length) delete nodeMetadata[id]
      }
    }
  }

  // Clean animations, prototype refs, pattern sources, dev measures, and sketch metadata.
  pruneAnimations(draft)
  cleanupDeletedPatternSources(draft, removed)
  cleanupDeletedNodeMetadata(draft, removed)
  pruneDevMeasures(draft)
  prunePrototypeReferences(before, draft)
  return removed
}

export function deleteSelectionContents(editor: Editor): boolean {
  if (isReadOnlyEditor(editor) || !commitPendingEdits(editor)) return false
  const before = editor.state.doc
  if (isProtectedPage(before, editor.state.page)) return false
  const parents = editor.parentMap(before)
  const roots = editor.topSelection(true)
  const check = canDeleteContents(before, roots, parents)
  if (!check.ok) {
    if (check.reason === 'locked') {
      editor.notify('请先解锁选中的图层及其父级', { key: 'lockedLayerEditBlocked' })
    }
    return false
  }
  const result = editor.change('删除内容', draft => {
    deleteContainerContentsInDoc(before, draft, check.containerIds)
  }, check.containerIds)
  return result.status === 'committed'
}

/* -------------------------------------------------------------------------- */
/* Localized Quick Actions availability reasons                               */
/* -------------------------------------------------------------------------- */

export function figmaObjectCommandReason(
  command: FigmaObjectCommandId,
  editor: Editor,
  locale: InterfaceLocale,
): string | undefined {
  const doc = editor.state.doc
  const parents = editor.parentMap(doc)
  if (editor.readOnly) {
    return localeText(locale, '文档处于只读模式，无法修改', 'Document is read-only and cannot be modified')
  }
  const protectedReason = localeText(locale, '受保护页面为只读，无法修改', 'Protected or read-only pages cannot be modified')
  if (isProtectedPage(doc, editor.state.page)) return protectedReason
  if (command === 'push-instance-changes') {
    const check = canPushChangesToMainComponent(doc, editor.state.selection, parents)
    if (check.ok) return undefined
    if (check.reason === 'protected-page') return protectedReason
    if (check.reason === 'locked') return localeText(locale, '实例或主组件已锁定', 'The instance or main component is locked')
    if (check.reason === 'external-library') return localeText(locale, '外部组件库的主组件为只读', 'External library main components are read-only')
    if (check.reason === 'no-changes') return localeText(locale, '当前实例没有可推送的更改', 'This instance has no changes to push')
    return localeText(locale, '请选择一个组件实例', 'Select one component instance')
  }
  if (command === 'restore-main-component') {
    const check = canRestoreMainComponent(doc, editor.state.selection, parents, editor.state.page)
    if (check.ok) return undefined
    if (check.reason === 'protected-page') return protectedReason
    if (check.reason === 'locked') return localeText(locale, '实例或主组件已锁定', 'The instance or main component is locked')
    if (check.reason === 'already-visible') return localeText(locale, '主组件已存在于可见页面中', 'The main component is already on a visible page')
    return localeText(locale, '请选择主组件已缺失或归档的组件实例', 'Select an instance whose main component is archived or missing')
  }
  if (command === 'suggest-auto-layout') {
    const check = canSuggestAutoLayout(doc, editor.topSelection(true), parents)
    if (check.ok) return undefined
    if (check.reason === 'protected-page') return protectedReason
    if (check.reason === 'locked') return localeText(locale, '所选图层已锁定', 'The selection is locked')
    return localeText(locale, '请选择单个非分区的画框或编组', 'Select one frame or group (not a section)')
  }
  if (command === 'remove-all-auto-layout') {
    const check = canRemoveAllAutoLayout(doc, editor.topSelection(true), parents)
    if (check.ok) return undefined
    if (check.reason === 'protected-page') return protectedReason
    if (check.reason === 'locked') return localeText(locale, '选区或其嵌套自动布局图层已锁定', 'The selection or a nested auto-layout layer is locked')
    if (check.reason === 'instance-structure') return localeText(locale, '请先分离实例再移除自动布局', 'Detach the instance before removing auto layout')
    return localeText(locale, '所选图层及其子级没有自动布局', 'No auto layout found in selection or descendants')
  }
  const check = canDeleteContents(doc, editor.topSelection(true), parents)
  if (check.ok) return undefined
  if (check.reason === 'protected-page') return protectedReason
  if (check.reason === 'locked') return localeText(locale, '所选容器或其子图层已锁定', 'The container or a child layer is locked')
  if (check.reason === 'instance-structure') return localeText(locale, '实例内部结构由主组件控制，请先分离实例', 'Detach the instance before deleting its contents')
  if (check.reason === 'referenced-main-component') return localeText(locale, '容器内包含仍被外部实例引用的主组件，请先分离或删除相关实例', 'Container holds a main component still referenced by external instances')
  if (check.reason === 'assigned-slot-descendant') return localeText(locale, '请先重置或分离已使用内部插槽的实例', 'Reset or detach instances using nested slots first')
  if (check.reason === 'empty-container') return localeText(locale, '所选容器为空', 'The selected container has no contents')
  return localeText(locale, '请选择包含子图层的画框、编组、分区或插槽', 'Select a frame, group, section, or slot with contents')
}
