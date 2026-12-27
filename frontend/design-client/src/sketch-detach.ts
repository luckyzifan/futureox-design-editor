import { parentRebaseMatrix, rebaseAnimationTracksForReparent } from './animation-rebase'
import { definitionOwner, detach, effectiveComponentProperties, instanceReferences } from './components'
import { cloneValue } from './draft'
import { detachMissing } from './components'
import type { Editor } from './engine'
import { allParents, apply, inverse, multiply, worldMatrix } from './geometry'
import { interfacePreference, type InterfaceLocale } from './interface-preference'
import { clearGridPlacement, clearNonLayoutSizing } from './layout-sizing'
import type { ComponentInstance, DesignDocument, DesignNode, Matrix } from './model'
import { isEffectivelyHidden, isEffectivelyLocked } from './layer-lock'
import { createProtectedNodeScope, isProtectedPage, protectedNodeReason, type ProtectedNodeScope } from './protected-node'
import { repeatAfterLocalTransform } from './repeat-transforms'
import { deleteSketchNodeBinding, readSketchNodeBinding, setSketchNodeBinding } from './sketch-node-bindings'
import { variantMembers } from './sketch-variants'
import { readSliceIncludedLayerIds, setSliceIncludedLayerIds } from './slice-export-layers'

export type SketchDetachMode = 'instance' | 'contents'

function hasBlockedDependentInstances(
  doc: DesignDocument,
  sources: ReadonlySet<string>,
  all: boolean,
  parents: ReadonlyMap<string, string>,
  protectedScope: ProtectedNodeScope,
): boolean {
  if (!sources.size) return false
  for (const candidate of Object.values(doc.nodes)) {
    if (!candidate.instance) continue
    const dependsOnSource = sources.has(candidate.instance.componentId) ||
      instanceReferences(doc, candidate).some(refId => sources.has(refId))
    if (!dependsOnSource) continue
    if (isEffectivelyLocked(doc, candidate.id, parents) ||
        protectedNodeReason(doc, candidate.id, protectedScope) !== null) {
      return true
    }
  }
  if (all) {
    const visited = new Set<string>()
    const checkNested = (id: string): boolean => {
      if (visited.has(id)) return false
      visited.add(id)
      const n = doc.nodes[id]
      if (!n) return false
      if (n.instance && !n.instanceOrigin) {
        return isEffectivelyLocked(doc, n.id, parents) ||
          protectedNodeReason(doc, n.id, protectedScope) !== null
      }
      return n.children.some(checkNested)
    }
    for (const sourceId of sources) {
      if (checkNested(sourceId)) return true
    }
  }
  return false
}

function selectedRoots(editor: Editor, ids: readonly string[], mode: SketchDetachMode = 'instance') {
  const {doc,busy} = editor.state
  if (busy || editor.interactionActive || editor.readOnly || !ids.length) return
  const parents = editor.parentMap()
  const protectedScope = createProtectedNodeScope(doc, parents)
  const roots = new Set<string>()
  for (const id of ids) {
    const selected = doc.nodes[id]
    if (!selected?.instance && !selected?.component) return
    if (protectedNodeReason(doc, id, protectedScope) !== null) return
    const root = doc.nodes[selected.instanceOrigin?.owner ?? id]
    if (!root || protectedNodeReason(doc, root.id, protectedScope) !== null) return
    if (root.component && (
        readSketchNodeBinding(doc,root,'sketchForeignLibraryID') ||
        Object.values(doc.designSystem?.libraries ?? {}).some(lib => lib.componentIds.includes(root.id)))) return
    if (isEffectivelyLocked(doc, id, parents) || isEffectivelyLocked(doc, root.id, parents)) return
    if (isEffectivelyHidden(doc, id, parents) || isEffectivelyHidden(doc, root.id, parents)) return
    roots.add(root.id)
  }
  const sources = new Set([...roots].filter(id => !!doc.nodes[id]?.component))
  if (hasBlockedDependentInstances(doc, sources, mode === 'contents', parents, protectedScope)) return
  return [...roots]
}

export function canDetachSketchSymbols(editor: Editor, ids = editor.state.selection, mode: SketchDetachMode = 'instance') {
  return !!selectedRoots(editor, ids, mode)
}

function clearSymbol(doc: DesignDocument, layer: DesignNode) {
  delete layer.component
  delete layer.instance
  for (const key of ['symbolID','instanceOf','sketchResponsiveSymbolMaster','sketchResponsiveSymbolInstance','sketchOverrideProperties'])
    deleteSketchNodeBinding(doc,layer,key)
}

/** Generated layers use source metadata during layout. Once promoted, the
 * placement needs its own receipts, particularly for resizing and scale. */
function copyLayout(doc: DesignDocument, before: DesignDocument, layer: DesignNode, source: DesignNode, instance: boolean) {
  const keys = ['sketchFixedUnpinnedAxes','sketchStack','sketchLegacyConstraints','sketchModernLayout','sketchModernLayoutModeled',
    'sketchLayerFlags','sketchContainerCorners','sketchSourceRoundedFill','sketchSourceRoundedFillImplicit',
    'sketchInferredGroupLayout','sketchSmartLayout']
  if (instance) keys.push('instanceOf','sketchResponsiveSymbolInstance')
  for (const key of keys) {
    const value = readSketchNodeBinding(before,source,key)
    if (value !== undefined) setSketchNodeBinding(doc,layer,key,value)
  }
}

function promoteNodeOutOfComponentSet(
  node: DesignNode,
  world: Matrix,
  oldParentWorld: Matrix,
  targetParent: DesignNode | undefined,
  targetParentWorld: Matrix,
  animRebase: Map<string, Matrix>,
) {
  const beforeTransform: Matrix = [...node.transform]
  node.transform = multiply(inverse(targetParentWorld), world)
  if (node.repeat) {
    node.repeat = repeatAfterLocalTransform(beforeTransform, node.transform, node.repeat)
  }
  const rebase = parentRebaseMatrix(oldParentWorld, targetParentWorld)
  if (rebase) animRebase.set(node.id, rebase)
  const targetLayoutMode = targetParent?.layout?.mode
  if (node.sizing) {
    if (!targetLayoutMode || targetLayoutMode === 'none') {
      const cleaned = clearNonLayoutSizing(node.sizing)
      if (cleaned) node.sizing = cleaned
    } else if (targetLayoutMode !== 'grid') {
      const nextSizing = { ...node.sizing }
      if (clearGridPlacement(nextSizing)) node.sizing = nextSizing
    }
  }
  if (node.constraints) {
    node.constraints = { ...node.constraints, referenceWidth: null, referenceHeight: null }
  }
}

/** A detached variant source is an ordinary frame outside its variant set:
 * Sketch variant sets only contain component sources and nested sections. */
function detachVariantSource(doc: DesignDocument, id: string): string | undefined {
  const parents = allParents(doc)
  let set: DesignNode | undefined
  for (let at = parents.get(id); at && doc.nodes[at]; at = parents.get(at)) {
    if (doc.nodes[at].componentSet) { set = doc.nodes[at]; break }
  }
  if (!set) return undefined
  const node = doc.nodes[id]
  if (!node) return undefined
  const immediateParent = doc.nodes[parents.get(id) ?? '']
  if (!immediateParent) return undefined
  const oldParentWorld = worldMatrix(doc, immediateParent.id, parents)
  const world = worldMatrix(doc, id, parents)
  immediateParent.children = immediateParent.children.filter(child => child !== id)
  const setParentId = parents.get(set.id)
  const setParent = setParentId ? doc.nodes[setParentId] : undefined
  const list = setParent?.children ?? doc.pages.find(page => page.children.includes(set.id))?.children
  if (!list) return undefined
  const parentMatrix = setParent ? worldMatrix(doc, setParent.id, parents) : [1, 0, 0, 1, 0, 0] as DesignNode['transform']
  const animRebase = new Map<string, Matrix>()
  promoteNodeOutOfComponentSet(node, world, oldParentWorld, setParent, parentMatrix, animRebase)
  if (animRebase.size) rebaseAnimationTracksForReparent(doc, animRebase)
  const at = list.indexOf(set.id)
  list.splice(at < 0 ? list.length : at + 1, 0, id)
  return set.id
}

function removeSketchNodeMetadata(doc: DesignDocument, id: string) {
  const meta = doc.designSystem?.sketchContainers?.nodeMetadata as Record<string, unknown> | undefined
  if (meta && Object.hasOwn(meta, id)) delete meta[id]
}

function pruneDeletedSliceIncludedLayerIds(
  doc: DesignDocument,
  before: DesignDocument,
  deletedIds: ReadonlySet<string>,
) {
  if (!deletedIds.size) return
  const deletedUpper = new Set<string>()
  for (const id of deletedIds) {
    deletedUpper.add(id.toUpperCase())
    const previous = before.nodes[id]
    if (!previous) continue
    for (const key of ['sketchObjectId', 'sketchLayerFromLibraryObjectID', 'sketchInstalledWireID'] as const) {
      const bound = readSketchNodeBinding(before, previous, key)
      if (bound) deletedUpper.add(bound.toUpperCase())
    }
  }
  for (const candidate of Object.values(doc.nodes)) {
    if (candidate.kind !== 'slice') continue
    const included = readSliceIncludedLayerIds(doc, candidate)
    if (!included.length) continue
    const next = included.filter(layerId => !deletedIds.has(layerId) && !deletedUpper.has(layerId.toUpperCase()))
    if (next.length !== included.length) {
      setSliceIncludedLayerIds(doc, candidate, next)
    }
  }
}

function migrateDissolvedComponentSetReviews(
  doc: DesignDocument,
  before: DesignDocument,
  deletedIds: ReadonlySet<string>,
  anchorId: string | undefined,
) {
  if (!deletedIds.size || !doc.reviews?.length) return
  const beforeParents = allParents(before)
  const afterParents = allParents(doc)
  let invAnchorWorld: Matrix | undefined
  if (anchorId && doc.nodes[anchorId]) {
    try {
      const candidate = inverse(worldMatrix(doc, anchorId, afterParents))
      if (candidate.every(Number.isFinite)) invAnchorWorld = candidate
    } catch {
      invAnchorWorld = undefined
    }
  }
  for (const review of doc.reviews) {
    if (!review.nodeId || !deletedIds.has(review.nodeId)) continue
    const oldWorld = before.nodes[review.nodeId]
      ? worldMatrix(before, review.nodeId, beforeParents)
      : ([1, 0, 0, 1, 0, 0] as Matrix)
    const worldPos = apply(oldWorld, review.position)
    if (anchorId && invAnchorWorld) {
      review.nodeId = anchorId
      const localPos = apply(invAnchorWorld, worldPos)
      if (Number.isFinite(localPos.x) && Number.isFinite(localPos.y)) {
        review.position = localPos
      }
    } else if (review.kind !== 'annotation') {
      if (Number.isFinite(worldPos.x) && Number.isFinite(worldPos.y)) {
        review.position = worldPos
      }
      delete review.nodeId
    }
  }
}

/** Prune empty nested sections inside a component set and dissolve the set if
 * no component variants remain so detaching the last variant never leaves a
 * zero-child zombie componentSet container (#7088). */
function dissolveEmptyComponentSet(
  doc: DesignDocument,
  before: DesignDocument,
  setId: string,
  replacementAnchorId?: string,
) {
  const set = doc.nodes[setId]
  if (!set?.componentSet) return
  const hasVariant = variantMembers(doc, set).some(memberId => {
    const member = doc.nodes[memberId]
    return !!member?.component && !member.instanceOrigin
  })
  if (hasVariant) return
  const deletedIds = new Set<string>()
  const pruneSections = (container: DesignNode) => {
    const kept: string[] = []
    for (const childId of container.children) {
      const child = doc.nodes[childId]
      if (!child) continue
      if (child.kind === 'section' && !child.component && !child.componentSet && !child.instance) {
        pruneSections(child)
        if (!child.children.length) {
          deletedIds.add(childId)
          delete doc.nodes[childId]
          removeSketchNodeMetadata(doc, childId)
          continue
        }
      }
      kept.push(childId)
    }
    container.children = kept
  }
  pruneSections(set)
  const parents = allParents(doc)
  const setParentId = parents.get(set.id)
  const setParent = setParentId ? doc.nodes[setParentId] : undefined
  const list = setParent?.children ?? doc.pages.find(page => page.children.includes(set.id))?.children
  if (!list) return
  const at = list.indexOf(set.id)
  const setWorld = worldMatrix(doc, set.id, parents)
  const parentMatrix = setParent ? worldMatrix(doc, setParent.id, parents) : [1, 0, 0, 1, 0, 0] as DesignNode['transform']
  const animRebase = new Map<string, Matrix>()
  const lifted: string[] = []
  for (const childId of set.children) {
    const child = doc.nodes[childId]
    if (!child) continue
    promoteNodeOutOfComponentSet(
      child,
      worldMatrix(doc, childId, parents),
      setWorld,
      setParent,
      parentMatrix,
      animRebase,
    )
    lifted.push(childId)
  }
  if (animRebase.size) rebaseAnimationTracksForReparent(doc, animRebase)
  if (at >= 0) list.splice(at, 1, ...lifted)
  else list.push(...lifted)
  deletedIds.add(set.id)
  delete doc.nodes[set.id]
  removeSketchNodeMetadata(doc, set.id)
  pruneDeletedSliceIncludedLayerIds(doc, before, deletedIds)
  migrateDissolvedComponentSetReviews(doc, before, deletedIds, lifted[0] ?? replacementAnchorId)
}

/** A resolved nested instance already knows its effective symbol and
 * properties. Layer overrides on its former owner still use full paths. */
function promote(before: DesignDocument, owner: ComponentInstance, child: DesignNode) {
  const result = cloneValue(child.instance!)
  const prefix = child.instanceOrigin!.key
  const merge = (path: string, fields: Record<string,unknown>) => {
    if (path !== prefix && !path.startsWith(prefix+'/')) return
    const local = path === prefix ? '$root' : path.slice(prefix.length+1)
    const values = cloneValue(fields)
    if (local === '$root') {
      // These are represented by the new instance's own symbol and values.
      delete values.swapComponent
      delete values.propertyValues
    }
    if (Object.keys(values).length)
      result.overrides[local] = {...result.overrides[local],...values}
  }
  const family = before.nodes[owner.componentId]?.component
  if (!family) return result
  const properties = effectiveComponentProperties(before, owner.componentId)
  for (const [id,p] of Object.entries(properties)) {
    if (p.unbound) continue
    const field = p.kind === 'text' ? 'text' : p.kind === 'boolean' ? 'visible' : 'swapComponent'
    const value = owner.propertyValues[id] ?? p.defaultValue
    for (const key of [p.targetKey,...p.alsoTargets ?? []]) merge(key,{[field]:value})
  }
  for (const [key,fields] of Object.entries(owner.overrides)) merge(key,fields)
  return result
}

function detachPlacement(doc: DesignDocument, before: DesignDocument, id: string, all: boolean, sources: Set<string>) {
  const root = doc.nodes[id]
  const owner = before.nodes[id]?.instance
  if (!root.instance || !owner) return
  detach(doc,id,before)
  clearSymbol(doc,root)
  const master = before.nodes[owner.componentId]
  if (master) copyLayout(doc,before,root,master,false)
  // Restore just the first surviving instance on each branch. The kernel
  // regenerates its descendants, with paths relative to their new owner.
  const reveal = (child: string, retained?: DesignNode) => {
    const old = before.nodes[child], layer = doc.nodes[child]
    const origin = old.instanceOrigin
    if (origin?.owner !== id) {
      if (all && layer.instance && !layer.instanceOrigin) detachPlacement(doc,before,child,true,sources)
      return
    }
    if (retained) {
      layer.instanceOrigin = {...origin,owner:retained.id,key:origin.key.slice(retained.instanceOrigin!.key.length+1)}
      delete layer.componentKey
      if (old.instance) layer.instance = cloneValue(old.instance)
    } else {
      const keep = !all && !!old.instance && !sources.has(old.instance.componentId)
      const template = before.nodes[origin.source]
      if (template) copyLayout(doc,before,layer,template,keep)
      if (keep) {
        layer.instance = promote(before,owner,old)
        retained = old
      } else if (old.instance) clearSymbol(doc,layer)
    }
    for (const key of old.children) reveal(key,retained)
  }
  for (const child of before.nodes[id].children) reveal(child)
}

export type SketchDetachPrompt = { title:string; body:string; confirm?:string; remove: () => void }
const prompts = new WeakMap<Editor, (prompt:SketchDetachPrompt)=>void>()
export function bindSketchDetachPrompt(editor:Editor, show:(prompt:SketchDetachPrompt)=>void) {
  prompts.set(editor,show)
  return () => { if (prompts.get(editor) === show) prompts.delete(editor) }
}

const DETACH_HISTORY_LABELS: Record<InterfaceLocale, { contents: string; component: string; instance: string }> = {
  'zh-CN': { contents: '分离全部内容', component: '分离组件', instance: '分离实例' },
  en: { contents: 'Detach All Contents', component: 'Detach Component', instance: 'Detach Instance' },
}

const DETACH_CONFIRM_UNAVAILABLE: Record<InterfaceLocale, string> = {
  'zh-CN': '无法显示分离确认，请重新选择组件来源。',
  en: 'The detach confirmation could not be shown. Select the source again.',
}

/** One history entry for the entire selection, including every placement
 * of a selected local source. Detaching a source keeps the frame in place. */
export function detachSketchSymbols(editor: Editor, mode: SketchDetachMode, ids = editor.state.selection) {
  const { uiMode, locale } = interfacePreference.getSnapshot()
  if (uiMode !== 'sketch') return
  const en = locale === 'en'
  const roots = selectedRoots(editor, ids, mode)
  if (!roots) {
    const { doc, busy } = editor.state
    if (!busy && !editor.interactionActive && !editor.readOnly && ids.length) {
      const parents = editor.parentMap()
      const protectedScope = createProtectedNodeScope(doc, parents)
      const directSources = new Set<string>()
      for (const id of ids) {
        const selected = doc.nodes[id]
        if (!selected?.component) continue
        if (protectedNodeReason(doc, id, protectedScope) !== null) continue
        if (isEffectivelyLocked(doc, id, parents) || isEffectivelyHidden(doc, id, parents)) continue
        directSources.add(id)
      }
      if (hasBlockedDependentInstances(doc, directSources, mode === 'contents', parents, protectedScope)) {
        editor.notify(
          en
            ? 'Unlock or unprotect dependent instances before detaching this component source.'
            : '存在已锁定或受保护的依赖实例，请先解锁后再分离组件来源。',
          { key: 'lockedLayerEditBlocked' },
        )
      }
    }
    return
  }
  const before = editor.state.doc
  const all = mode === 'contents'
  const sources = new Set(roots.filter(id => before.nodes[id].component))
  const placements = new Set(roots.filter(id => before.nodes[id].instance))
  const addNested = (id: string) => {
    const n = before.nodes[id]
    if (n.instance && !n.instanceOrigin) placements.add(id)
    else for (const child of n.children) addNested(child)
  }
  if (sources.size) {
    for (const n of Object.values(before.nodes))
      if (n.instance && !n.instanceOrigin && sources.has(n.instance.componentId)) placements.add(n.id)
    if (all) for (const id of sources) addNested(id)
  }
  const historyLabels = DETACH_HISTORY_LABELS[locale]
  const label = all ? historyLabels.contents : sources.size ? historyLabels.component : historyLabels.instance
  const applyDetach = () => editor.change(label, doc => {
    for (const id of placements) detachPlacement(doc, before, id, all, sources)
    // A selected source can also occur inside another master. Its
    // generated copies remain owned by that other instance; they must
    // drop the obsolete reference before the kernel rebuilds the tree.
    if (sources.size) {
      for (const n of Object.values(doc.nodes))
        if (n.instanceOrigin && n.instance && sources.has(n.instance.componentId)) delete n.instance
      const touchedSets = new Map<string, string>()
      for (const id of sources) {
        clearSymbol(doc, doc.nodes[id])
        const setId = detachVariantSource(doc, id)
        if (setId && !touchedSets.has(setId)) touchedSets.set(setId, id)
      }
      for (const [setId, replacementAnchorId] of touchedSets) {
        dissolveEmptyComponentSet(doc, before, setId, replacementAnchorId)
      }
      detachMissing(before, doc)
    }
  }, roots)
  if (!sources.size) return applyDetach()
  const show = prompts.get(editor)
  if (!show) {
    editor.notify(DETACH_CONFIRM_UNAVAILABLE[locale], { key: 'sketchDetachConfirmationUnavailable' })
    return
  }
  const { version, page, selection } = editor.state
  const session = editor.sessionGeneration
  const single = sources.size === 1
  show({
    title: single
      ? (en ? 'Are you sure you want to remove this component source?' : '您确定要移除这个组件来源吗？')
      : (en ? 'Are you sure you want to remove these component sources?' : '您确定要移除这些组件来源吗？'),
    body: single
      ? (en ? 'The component source will be converted to a frame and all its instances will be detached.'
        : '该组件来源将转换为画框，其所有实例将被分离。')
      : (en ? 'The component sources will become frames and all their instances will be detached.'
        : '这些组件来源将转换为画框，其所有实例将被分离。'),
    remove() {
      const now = editor.state
      if (editor.readOnly || editor.sessionGeneration !== session || now.version !== version || now.doc !== before ||
          now.page !== page || now.selection.length !== selection.length ||
          now.selection.some((id, i) => id !== selection[i]) || !selectedRoots(editor, roots, mode) ||
          interfacePreference.getSnapshot().uiMode !== 'sketch') {
        editor.notify(en ? 'The selection changed. Select the source again.' : '选区已变化，请重新选择组件来源。')
        return
      }
      applyDetach()
    },
  })
}

export type SketchDeleteInstance = { id:string; page:string; nested:boolean; locked:boolean }
export type SketchDeleteImpact = { sources:string[]; instances:SketchDeleteInstance[] }
/** Every component definition removed by this selection. Component-set roots
 * remove their child definitions, so both are collected from the subtree. */
function selectedComponentSources(doc: DesignDocument, roots: readonly string[]) {
  const sources = new Set<string>()
  const visit = (id: string) => {
    const node = doc.nodes[id]
    if (!node) return
    if (node.component || node.componentSet) sources.add(id)
    for (const child of node.children) visit(child)
  }
  for (const root of roots) visit(root)
  return sources
}
/** Instances outside the deleted subtree that reference one of these sources.
 * Reads only authored node fields; it never mutates the document. */
export function sketchDeleteImpact(doc: DesignDocument, roots: readonly string[],
  parents = allParents(doc)): SketchDeleteImpact {
  const sources = selectedComponentSources(doc, roots)
  if (!sources.size) return { sources: [], instances: [] }
  const removed = new Set<string>()
  const collect = (id: string) => { removed.add(id); doc.nodes[id]?.children.forEach(collect) }
  for (const root of roots) collect(root)
  // Read the page membership from the current page lists. The geometry parent
  // cache may still describe an immutable predecessor after a move.
  const pageByNode = new Map<string, string>()
  const assignPage = (pageId: string, id: string) => {
    pageByNode.set(id, pageId)
    for (const child of doc.nodes[id]?.children ?? []) assignPage(pageId, child)
  }
  for (const page of doc.pages) for (const child of page.children) assignPage(page.id, child)
  const instances: SketchDeleteInstance[] = []
  for (const node of Object.values(doc.nodes)) {
    if (!node.instance || removed.has(node.id)) continue
    if (!instanceReferences(doc, node).some(id => sources.has(id))) continue
    instances.push({ id: node.id, page: pageByNode.get(node.id) ?? '',
      nested: !!node.instanceOrigin || !!definitionOwner(doc, parents.get(node.id) ?? '', parents),
      locked: isEffectivelyLocked(doc, node.id, parents) })
  }
  return { sources: [...sources], instances }
}

/** Sketch deletes a component source through a confirmation when any authored
 * instance still depends on it. Keyboard, canvas/layer context menus and the
 * native menu all dispatch `delete`, so they share this guard. A selection with
 * no dependent instance keeps the direct delete path. */
export function deleteSketchSelection(editor: Editor) {
  if (editor.readOnly || editor.state.busy || editor.interactionActive) return
  if (interfacePreference.getSnapshot().uiMode !== 'sketch') { editor.remove(); return }
  const before = editor.state.doc
  if (isProtectedPage(before, editor.state.page)) return
  const roots = editor.topSelection()
  if (!roots.length) return
  const impact = sketchDeleteImpact(before, roots)
  if (!impact.sources.length || !impact.instances.length) { editor.remove(); return }
  const { version, page, selection } = editor.state
  const session = editor.sessionGeneration
  const en = interfacePreference.getSnapshot().locale === 'en'
  const count = impact.instances.length
  const otherPages = new Set(impact.instances.map(instance => instance.page).filter(pageId => pageId && pageId !== page)).size
  const nested = impact.instances.filter(instance => instance.nested).length
  const locked = impact.instances.filter(instance => instance.locked).length
  const scopes = [
    otherPages ? (en ? `${otherPages} other page${otherPages === 1 ? '' : 's'}` : `${otherPages} 个其他页面`) : '',
    nested ? (en ? `${nested} nested` : `${nested} 个嵌套实例`) : '',
    locked ? (en ? `${locked} locked` : `${locked} 个锁定实例`) : '',
  ].filter(Boolean)
  const singularSource = impact.sources.length === 1
  const message = en ? `${singularSource ? 'Deleting it detaches' : 'Deleting them detaches'} ${count} instance${count === 1 ? '' : 's'}${scopes.length ? ` (${scopes.join(', ')})` : ''}. They will no longer stay linked to the source.`
    : `删除后，${count} 个实例将分离${scopes.length ? `（${scopes.join('，')}）` : ''}，不再与来源联动。`
  const show = prompts.get(editor)
  if (!show) {
    editor.notify(en ? 'The delete confirmation could not be shown. Select the source again.' : '无法显示删除确认，请重新选择组件来源。')
    return
  }
  show({
    title: singularSource
      ? (en ? 'Delete this component source?' : '您确定要删除这个组件来源吗？')
      : (en ? 'Delete these component sources?' : '您确定要删除这些组件来源吗？'),
    body: singularSource ? message
      : (en ? `These component sources will be deleted. ${message}` : `这些组件来源将被删除。${message}`),
    confirm: en ? 'Delete' : '删除',
    remove() {
      const now = editor.state
      if (editor.readOnly || now.busy || editor.interactionActive || editor.sessionGeneration !== session || now.version !== version || now.doc !== before ||
          now.page !== page || isProtectedPage(now.doc, now.page) || now.selection.length !== selection.length ||
          now.selection.some((id, index) => id !== selection[index]) ||
          interfacePreference.getSnapshot().uiMode !== 'sketch') {
        editor.notify(en ? 'The selection changed. Select the source again.' : '选区已变化，请重新选择组件来源。')
        return
      }
      const current = sketchDeleteImpact(now.doc, roots)
      if (!current.sources.length || !current.instances.length) {
        editor.notify(en ? 'The component dependency changed. Select the source again.' : '组件依赖已变化，请重新选择组件来源。')
        return
      }
      editor.remove()
    },
  })
}

/** Sketch page deletion shares the component-source confirmation dialog.
 * Deleting a page that owns sources still referenced by surviving instances
 * would silently detach them, so keep the page (and every dependency) until
 * the user confirms. */
export function deleteSketchPages(editor: Editor, pageIds: readonly string[], remove: () => void) {
  if (editor.readOnly || editor.state.busy || editor.interactionActive) return
  const ids = [...new Set(pageIds)]
  if (!ids.length) return
  const before = editor.state.doc
  if (ids.some(id => isProtectedPage(before, id))) return
  const roots = ids.flatMap(id => before.pages.find(page => page.id === id)?.children ?? [])
  const impact = sketchDeleteImpact(before, roots)
  const en = interfacePreference.getSnapshot().locale === 'en'
  if (interfacePreference.getSnapshot().uiMode !== 'sketch' || !impact.sources.length || !impact.instances.length) {
    remove()
    return
  }
  const show = prompts.get(editor)
  if (!show) {
    editor.notify(
      en ? 'The delete confirmation could not be shown. Select the page again.' : '无法显示删除确认，请重新选择页面。',
      { key: 'sketchPageDeleteConfirmationUnavailable' },
    )
    return
  }
  const { version, page, selection } = editor.state
  const session = editor.sessionGeneration
  const count = impact.instances.length
  const otherPages = new Set(impact.instances
    .map(instance => instance.page)
    .filter(pageId => pageId && !ids.includes(pageId))).size
  const locked = impact.instances.filter(instance => instance.locked).length
  const scopes = [
    otherPages ? (en ? `${otherPages} other page${otherPages === 1 ? '' : 's'}` : `${otherPages} 个其他页面`) : '',
    locked ? (en ? `${locked} locked` : `${locked} 个锁定实例`) : '',
  ].filter(Boolean)
  const singular = ids.length === 1
  const message = en
    ? `${singular ? 'Deleting this page detaches' : 'Deleting these pages detaches'} ${count} instance${count === 1 ? '' : 's'}${scopes.length ? ` (${scopes.join(', ')})` : ''}. They will no longer stay linked to the component source.`
    : `删除后，${count} 个实例将分离${scopes.length ? `（${scopes.join('，')}）` : ''}，不再与组件来源联动。`
  show({
    title: singular
      ? (en ? 'Delete this page?' : '您确定要删除这个页面吗？')
      : (en ? 'Delete these pages?' : '您确定要删除这些页面吗？'),
    body: singular ? message
      : (en ? `These pages will be deleted. ${message}` : `这些页面将被删除。${message}`),
    confirm: en ? 'Delete' : '删除',
    remove() {
      const now = editor.state
      if (editor.readOnly || now.busy || editor.interactionActive || editor.sessionGeneration !== session || now.version !== version || now.doc !== before ||
          now.page !== page || ids.some(id => isProtectedPage(now.doc, id)) || now.selection.length !== selection.length ||
          now.selection.some((id, index) => id !== selection[index]) ||
          interfacePreference.getSnapshot().uiMode !== 'sketch') {
        editor.notify(
          en ? 'The document changed. Select the page again.' : '文档已变化，请重新选择页面。',
          { key: 'sketchPageDeleteChanged' },
        )
        return
      }
      const current = sketchDeleteImpact(now.doc, roots)
      if (!current.sources.length || !current.instances.length) {
        editor.notify(
          en ? 'The component dependency changed. Select the page again.' : '组件依赖已变化，请重新选择页面。',
          { key: 'sketchPageDependencyChanged' },
        )
        return
      }
      remove()
    },
  })
}
