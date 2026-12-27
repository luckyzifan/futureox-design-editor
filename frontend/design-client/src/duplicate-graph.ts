import { rebaseAnimationTracksForReparent } from './animation-rebase'
import { cloneValue } from './draft'
import { repeatAfterLocalTransform, transformRepeatPivot, translateRepeatPivot } from './repeat-transforms'
import { adoptDuplicatedVariant, insertInstance, remapReferences, stripCopiedComponentKeys } from './components'
import { clonePageDevMeasures } from './dev-measures'
import { allParents, apply, clampConnectorPoint, inverse, multiply, tryInverse, worldMatrix, type ParentMap } from './geometry'
import { defaultNodeNames, identity, node, uid, type DesignDocument, type DesignNode, type Matrix } from './model'
import { MOTION_TRACKS_SCHEMA } from './motion-tracks'
import { allActions } from './prototype-logic'
import { prototypeFlowsOnPage } from './prototype-flows'
import { copyPrototypeExtendedKeys } from './prototype-key-bindings'
import type { Interaction } from './prototype'
import { bumpPrototypeSchemaVersion } from './schema-features'
import { copySourceTextLayout, readSketchNodeBinding, setSketchNodeBinding, sketchInheritedCopyBindings } from './sketch-node-bindings'
import { remapDuplicatedSliceIncludedLayerIds } from './slice-export-layers'
import { remapPrototypeClipIds } from './prototype-clip-remap'
import { clearNonLayoutSizing } from './layout-sizing'
import { unbindNodeBindings } from './node-binding-unbind'


const NODE_TARGET_ACTION_KINDS = new Set([
  'navigate', 'swap-with', 'overlay', 'swap-overlay', 'change-to', 'scroll-to', 'set-visibility', 'media',
])

function remapCopiedPrototypeTargets(events: Interaction[], ids: Map<string, string>) {
  for (const event of events) {
    for (const action of [...allActions(event.actions), ...allActions(event.endActions || [])]) {
      if (action.target && NODE_TARGET_ACTION_KINDS.has(action.kind)) {
        action.target = ids.get(action.target) || action.target
      }
      if (action.targetNodeId) {
        action.targetNodeId = ids.get(action.targetNodeId) || action.targetNodeId
      }
    }
  }
}

function allocateUniqueFlowName(preferred: string, usedNames: Set<string>): string {
  if (!usedNames.has(preferred)) {
    usedNames.add(preferred)
    return preferred
  }
  let sequence = 1
  while (usedNames.has(`Flow ${sequence}`)) sequence++
  const next = `Flow ${sequence}`
  usedNames.add(next)
  return next
}

/** Imported raw FIG override records must remain opaque; only normalized
 * editor-owned reactions are remapped. Omit explicitly clears either form. */
function copiedOverrideInteractions(copy: DesignNode, ids: Map<string, string>, omit: boolean): Interaction[][] {
  const retained: Interaction[][] = []
  if (!copy.instance) return retained
  for (const fields of Object.values(copy.instance.overrides)) {
    const events = fields.prototypeInteractions
    if (!Array.isArray(events)) continue
    if (omit) {
      fields.prototypeInteractions = []
      continue
    }
    const validActions = (actions: unknown, depth = 0): boolean =>
      depth <= 128 && Array.isArray(actions) && actions.every(action => action && typeof action.kind === 'string'
        && (action.thenActions === undefined || validActions(action.thenActions, depth + 1))
        && (action.elseIf === undefined || (Array.isArray(action.elseIf)
          && action.elseIf.every((branch: unknown) => branch !== null && typeof branch === 'object'
            && 'actions' in branch && validActions(branch.actions, depth + 1))))
        && (action.elseActions === undefined || validActions(action.elseActions, depth + 1)))
    if (!events.every(event => event && typeof event.trigger === 'string' && validActions(event.actions)
      && (event.endActions === undefined || validActions(event.endActions)))) continue
    const normalized = events as Interaction[]
    remapCopiedPrototypeTargets(normalized, ids)
    retained.push(normalized)
  }
  return retained
}

function owningComponentSet(doc: DesignDocument, parentId: string | undefined, parents: ParentMap) {
  let at = parentId
  for (let depth = 0; at && doc.nodes[at] && depth < 128; depth++) {
    const n = doc.nodes[at]
    if (n.componentSet) return n
    if (n.kind !== 'section' || n.component || n.instance) return undefined
    at = parents.get(at)
  }
  return undefined
}
export type GraphCopy = { nodes: Record<string, DesignNode>; roots: string[]; document: DesignDocument; parents?: ParentMap }
export type Duplication = { roots: string[]; ids: Map<string, string>; sourceRoots: string[]; reference: Map<string, Matrix>; referenceSizes?: Map<string, {width: number; height: number}> }

/** Lift generated instance children in a detached copy graph, never the source.
 * Plain descendants become independent layers; an extracted nested instance
 * retains its component and inherits the outer instance's relative overrides. */
export function liftGeneratedCopyRoots(nodes: Record<string, DesignNode>, roots: readonly string[], source: DesignDocument) {
  let parents: ReturnType<typeof allParents> | undefined
  const insideComponent = (id: string) => {
    parents ??= allParents(source)
    for (let at = parents.get(id); at && source.nodes[at]; at = parents.get(at))
      if (source.nodes[at].component) return true
    return false
  }
  for (const root of roots) {
    const original = nodes[root],
      origin = original.instanceOrigin
    if (!origin) {
      if (!original.component && !original.componentSet && insideComponent(root))
        stripCopiedComponentKeys(nodes, [root])
      continue
    }
    if (original.instance) {
      // A generated nested root includes template/override modes. On lifting
      // it to an authored root retain only its source placement selections;
      // the instance specification and lifted overrides supply the defaults.
      original.variableModes = cloneValue(source.nodes[origin.source]?.variableModes)
      if (!original.variableModes) delete original.variableModes
      const outer = source.nodes[origin.owner].instance!
      for (const [k, v] of Object.entries(outer.overrides))
        if (k === origin.key || k.startsWith(origin.key + '/'))
          original.instance.overrides[
            k === origin.key ? '$root' : k.slice(origin.key.length + 1)
          ] = {
            ...original.instance.overrides[
              k === origin.key ? '$root' : k.slice(origin.key.length + 1)
            ],
            ...cloneValue(v),
          }
      delete original.instanceOrigin
      for (const n of Object.values(nodes))
        if (
          n.instanceOrigin?.owner === origin.owner &&
          n.instanceOrigin.key.startsWith(origin.key + '/')
        )
          n.instanceOrigin = {
            ...n.instanceOrigin,
            owner: root,
            key: n.instanceOrigin.key.slice(origin.key.length + 1),
          }
    } else {
      const clear = (id: string) => {
        const n = nodes[id]
        delete n.instanceOrigin
        delete n.instance
        delete n.componentKey
        n.children.forEach(clear)
      }
      clear(root)
    }
  }
}

function numberedLayer(node: DesignNode) {
  if (node.instance || node.component || node.componentSet || node.instanceOrigin) return
  if (node.kind === 'frame' && /^[1-9]\d*$/.test(node.name)) {
    const number = Number(node.name)
    if (Number.isSafeInteger(number)) return { stem: '', number }
  }
  const match = /^(.+) ([1-9]\d*)$/.exec(node.name)
  if (!match || (match[1].toLowerCase() !== node.kind && match[1] !== defaultNodeNames[node.kind])) return
  const number = Number(match[2])
  if (Number.isSafeInteger(number)) return { stem: match[1], number }
}

/** Figma numbers a copied default layer in its own container. The same layer
 * pasted into another frame keeps its name for matching and Smart Animate. */
export function numberFigmaSiblingCopies(doc: DesignDocument, sources: readonly string[], copies: readonly string[]) {
  let parents: ReturnType<typeof allParents> | undefined
  const maxima = new Map<string, Map<string, number>>()
  sources.forEach((id, index) => {
    const original = doc.nodes[id], copy = doc.nodes[copies[index]]
    if (!original || !copy || copy.name !== original.name) return
    const name = numberedLayer(copy)
    if (!name) return
    parents ??= allParents(doc)
    const parent = parents.get(id)
    if (!parent || parents.get(copy.id) !== parent) return
    let numbers = maxima.get(parent)
    if (!numbers) {
      numbers = new Map()
      const children = doc.nodes[parent]?.children ?? doc.pages.find(page => page.id === parent)!.children
      for (const child of children) {
        const parsed = numberedLayer(doc.nodes[child])
        if (parsed) numbers.set(parsed.stem, Math.max(parsed.number, numbers.get(parsed.stem) ?? 0))
      }
      maxima.set(parent, numbers)
    }
    const next = (numbers.get(name.stem) ?? name.number) + 1
    if (Number.isSafeInteger(next)) {
      copy.name = name.stem ? name.stem + ' ' + next : String(next)
      numbers.set(name.stem, next)
    }
  })
}

/** Copy inside one native document. Existing resource/variable references stay
 * local, copied component/interaction targets are remapped together. */
export function duplicateGraph(target: DesignDocument, content: GraphCopy,
  options: { page?: string; sourcePageId?: string; wrapAnimated?: boolean; transforms?: Map<string, Matrix>; behindSource?: boolean; batchSiblingCopies?: boolean; numberFigmaCopies?: boolean; omitInteractions?: boolean; preserveComponents?: boolean; ownedNodes?: boolean } = {}): Duplication {
  const source = content.document, parents = content.parents ?? allParents(source)
  const siblingOffset = options.behindSource ? 0 : 1
  const master = content.roots.length === 1 ? source.nodes[content.roots[0]] : undefined
  const masterInSet = !!master && !!owningComponentSet(source, parents.get(master.id), parents)
  const masterBehavior = () => (!options.omitInteractions && (
    Object.keys(source.prototype?.interactions || {}).some(id => content.nodes[id]) ||
    source.prototype?.flows?.some(flow => content.nodes[flow.startNode])
  )) ||
    source.animations?.some(clip =>
      clip.tracks.some(track => content.nodes[track.nodeId]) ||
      clip.motion?.pathTrims?.some(track => content.nodes[track.nodeId]) ||
      clip.motion?.textAnimations?.some(track => content.nodes[track.nodeId]),
    )
  // Duplicating an ordinary master creates a linked instance. A page copy, a
  // set member duplicate, an explicit node clone, or a master carrying authored
  // motion/behavior keeps its complete component definition.
  if (!options.page && !options.preserveComponents && master?.component && !masterInSet && !masterBehavior()) {
    const parent = parents.get(master.id)!, page = source.pages.find(page => page.children.includes(parent) || page.id === parent)
    const created = insertInstance(target, master.id, page?.id || source.pages[0].id,
      { x: 0, y: 0 }, target.nodes[parent] ? parent : undefined)
    const delta = options.transforms?.get(master.id) || identity()
    target.nodes[created].transform = delta.every((v, i) => v === identity()[i]) ? [...master.transform]
      : multiply(inverse(worldMatrix(target, parent)), multiply(delta, worldMatrix(source, master.id)))
    const list = target.nodes[parent]?.children || target.pages.find(page => page.id === parent)!.children
    list.splice(list.indexOf(created), 1)
    list.splice(list.indexOf(master.id) + siblingOffset, 0, created)
    return { roots: [created], ids: new Map([[master.id, created]]), sourceRoots: [master.id], reference: new Map([[created, worldMatrix(source, master.id)]]) }
  }
  const ids = new Map(Object.keys(content.nodes).map(id => [id, uid()]))
  const rootSet = new Set(content.roots)
  // A copied descendant of a main component is an independent sibling layer,
  // never another template node with the source layer's key. Deleting the key
  // lets the kernel use the fresh copied node id as a unique template key.
  const clearKeyIds = new Set<string>()
  {
    for (const root of content.roots) {
      const original = source.nodes[root]
      if (!original || original.component || original.componentSet) continue
      let inside = false
      for (let at = parents.get(root); at && source.nodes[at]; at = parents.get(at))
        if (source.nodes[at].component) { inside = true; break }
      if (!inside) continue
      const stack = [root]
      while (stack.length) {
        const id = stack.pop()!
        if (clearKeyIds.has(id)) continue
        const sourceNode = content.nodes[id] ?? source.nodes[id]
        if (!sourceNode || sourceNode.component || sourceNode.componentSet) continue
        clearKeyIds.add(id)
        for (const child of sourceNode.children ?? []) stack.push(child)
      }
    }
  }
  const animated = new Set<string>()
  for (const clip of source.animations ?? []) for (const track of clip.tracks)
    if (rootSet.has(track.nodeId)) animated.add(track.nodeId)
  let copiedConnector = false
  const copiedOverrideEvents: Interaction[][] = []
  const ownedNodes = options.ownedNodes === true
  for (const [id, value] of Object.entries(content.nodes)) {
    const inheritedBindings = ownedNodes
      ? sketchInheritedCopyBindings.map(key => readSketchNodeBinding(source, value, key)) : undefined
    const copy = ownedNodes ? value : cloneValue(value)
    remapReferences(copy, ids, source)
    if (copy.instance) for (const events of copiedOverrideInteractions(copy, ids, options.omitInteractions === true))
      copiedOverrideEvents.push(events)
    if(copy.connector){
      copiedConnector = true
      for(const endpoint of [copy.connector.from,copy.connector.to])if(endpoint.nodeId){
        const n=source.nodes[endpoint.nodeId];if(n&&endpoint.anchor)endpoint.point=apply(worldMatrix(source,n.id,parents),{x:n.width*endpoint.anchor.x,y:n.height*endpoint.anchor.y})
        if(ids.has(endpoint.nodeId))endpoint.nodeId=ids.get(endpoint.nodeId)!
        else if(source.id!==target.id || options.page){delete endpoint.nodeId;delete endpoint.anchor}
      }
    }
    copy.id = ids.get(id)!
    copy.children = copy.children.map(child => ids.get(child)!)
    if (clearKeyIds.has(id)) delete copy.componentKey
    if (copy.instanceOrigin) copy.instanceOrigin.owner = ids.get(copy.instanceOrigin.owner) || copy.instanceOrigin.owner
    // Clipboard roots are in world coordinates; an in-document duplicate keeps
    // the original parent coordinate system, including animated ancestors.
    if (rootSet.has(id)) {
      copy.transform = [...source.nodes[id].transform]
      if (source.nodes[id].repeat) copy.repeat = cloneValue(source.nodes[id].repeat)
    }
    for (let index = 0; index < sketchInheritedCopyBindings.length; index++) {
      const binding = inheritedBindings
        ? inheritedBindings[index]
        : readSketchNodeBinding(source, value, sketchInheritedCopyBindings[index])
      if (binding !== undefined) setSketchNodeBinding(target, copy, sketchInheritedCopyBindings[index], binding)
    }
    if (copy.kind === 'text') copySourceTextLayout(source, id, target, copy.id)
    target.nodes[copy.id] = copy
  }
  remapDuplicatedSliceIncludedLayerIds(target, ids, source)
  let targetParents: Map<string, string> | undefined
  const targetParentMap = () => targetParents ??= allParents(target)
  const sourcePageIds = new Set(source.pages.map(page => page.id))
  const targetPagesById = new Map(target.pages.map(page => [page.id, page]))
  const matchesSourceParents = (id: string) => {
    let at: string | undefined = id
    for (; at && source.nodes[at]; at = parents.get(at)) {
      const next = target.nodes[at], previous = source.nodes[at]
      if (!next || !previous.transform.every((value, index) => Object.is(value, next.transform[index]))) return false
    }
    return !!at && sourcePageIds.has(at) && targetPagesById.has(at)
  }
  const targetWorld = (id: string) => !target.nodes[id] ? identity()
    : source.id === target.id && matchesSourceParents(id)
      ? worldMatrix(source, id, parents)
      : worldMatrix(target, id, targetParentMap())
  const roots: string[] = [], reference = new Map<string, Matrix>()
  const animationRebase = new Map<string, Matrix>()
  const pendingLists = new Map<string[], { sourceId?: string; root: string }[]>()
  const listMembers = content.roots.length > 8 ? new Map<string[], Set<string>>() : undefined
  const containsRoot = (list: string[], id: string) => {
    if (!listMembers) return list.includes(id)
    let set = listMembers.get(list)
    if (!set) listMembers.set(list, set = new Set(list))
    return set.has(id)
  }
  const queueRoot = (list: string[], sourceId: string | undefined, root: string) => {
    let entries = pendingLists.get(list)
    if (!entries) pendingLists.set(list, entries = [])
    entries.push({ sourceId, root })
  }
  const appendAll = (list: string[], values: readonly string[]) => {
    for (let i = 0; i < values.length; i++) list.push(values[i])
  }
  const flushList = (list: string[]) => {
    const entries = pendingLists.get(list)
    if (!entries) return
    pendingLists.delete(list)
    const after = new Map<string, string[]>()
    const missing: string[] = []
    for (const entry of entries) {
      if (entry.sourceId === undefined) missing.push(entry.root)
      else {
        const values = after.get(entry.sourceId)
        if (values) values.push(entry.root)
        else after.set(entry.sourceId, [entry.root])
      }
    }
    if (!after.size) {
      appendAll(list, missing)
      return
    }
    if (options.batchSiblingCopies) {
      const batch: string[] = []
      let firstIndex = -1
      let lastIndex = -1
      for (let i = 0; i < list.length; i++) {
        const copies = after.get(list[i])
        if (!copies) continue
        if (firstIndex === -1) firstIndex = i
        lastIndex = i
        appendAll(batch, copies)
      }
      if (batch.length) {
        const insertAt = siblingOffset === 0 ? firstIndex : lastIndex + 1
        const next: string[] = []
        for (let i = 0; i < insertAt; i++) next.push(list[i])
        appendAll(next, batch)
        for (let i = insertAt; i < list.length; i++) next.push(list[i])
        appendAll(next, missing)
        list.length = 0
        appendAll(list, next)
        return
      }
      appendAll(list, missing)
      return
    }
    const next: string[] = []
    for (const item of list) {
      const copies = after.get(item)
      if (copies && siblingOffset === 0) next.push(...copies)
      next.push(item)
      if (copies && siblingOffset === 1) next.push(...copies)
    }
    next.push(...missing)
    list.length = 0
    appendAll(list, next)
  }
  for (const id of content.roots) {
    const copied = ids.get(id)!, original = source.nodes[id]
    const parent = options.page || parents.get(id)!
    const list = target.nodes[parent]?.children || targetPagesById.get(parent)?.children
    if (!list) throw new Error('复制目标容器不存在')
    const transform = options.transforms?.get(id) || identity()
    const unchanged = transform.every((value, i) => value === identity()[i])
    const sourceParent = parents.get(id)!
    const sameParentSpace = parent === sourceParent ||
      (sourcePageIds.has(sourceParent) && targetPagesById.has(parent))
    let root: string = copied
    const parentNode = target.nodes[parent]
    const copySet = original.component && !options.page ? owningComponentSet(target, parent, targetParentMap()) : undefined
    const parentFlows = !!parentNode?.layout && parentNode.layout.mode !== 'none'
    let wrappedAnimated = false
    if (animated.has(id) && (options.wrapAnimated || options.transforms?.has(id)) && !copySet) {
      wrappedAnimated = true
      const wrapper = node('group', 0, 0, original.width, original.height)
      wrapper.name = `${original.name} · 运动位置`.slice(0, 200)
      wrapper.fills = []; wrapper.strokes = []; wrapper.effects = []; wrapper.blend = 'pass-through'
      wrapper.children = [copied]
      const copiedNode = target.nodes[copied]
      if (original.sizing) {
        const inherited = cloneValue(original.sizing)
        if (inherited.width === 'hug') inherited.width = 'fixed'
        if (inherited.height === 'hug') inherited.height = 'fixed'
        wrapper.sizing = parentFlows ? inherited : (clearNonLayoutSizing(inherited) ?? inherited)
        const cleanedChild = clearNonLayoutSizing(copiedNode?.sizing)
        if (copiedNode && cleanedChild) copiedNode.sizing = cleanedChild
      }
      const sourceParentWorld = worldMatrix(source, sourceParent, parents)
      wrapper.transform = unchanged && sameParentSpace ? identity() : multiply(inverse(targetWorld(parent)), multiply(transform, sourceParentWorld))
      let wrapperRef = sourceParentWorld
      // Plain flow groups are refitted by kernel layout (shifting the child to
      // (0, 0) inside the group without rewriting keyframes). Normalize the
      // flow-wrapped child and rebase its keyframes up front so t=0 matches
      // the new Auto Layout / Grid slot without double-offsetting.
      if (parentFlows && !original.sizing?.absolute && copiedNode) {
        const [a, b, c, d, tx, ty] = copiedNode.transform
        const x0 = tx + Math.min(a * copiedNode.width, 0) + Math.min(c * copiedNode.height, 0)
        const x1 = tx + Math.max(a * copiedNode.width, 0) + Math.max(c * copiedNode.height, 0)
        const y0 = ty + Math.min(b * copiedNode.width, 0) + Math.min(d * copiedNode.height, 0)
        const y1 = ty + Math.max(b * copiedNode.width, 0) + Math.max(d * copiedNode.height, 0)
        if ([x0, x1, y0, y1].every(Number.isFinite)) {
          if (x1 - x0 > 0) wrapper.width = Math.max(0.01, x1 - x0)
          if (y1 - y0 > 0) wrapper.height = Math.max(0.01, y1 - y0)
          if (Math.abs(x0) > 1e-9 || Math.abs(y0) > 1e-9) {
            copiedNode.transform = [a, b, c, d, tx - x0, ty - y0]
            if (copiedNode.repeat) copiedNode.repeat = translateRepeatPivot(copiedNode.repeat, -x0, -y0)
            const shiftIn: Matrix = [1, 0, 0, 1, x0, y0]
            wrapper.transform = multiply(wrapper.transform, shiftIn)
            wrapperRef = multiply(sourceParentWorld, shiftIn)
            animationRebase.set(copied, [1, 0, 0, 1, -x0, -y0])
          }
        }
      }
      target.nodes[wrapper.id] = wrapper; root = wrapper.id
      reference.set(root, wrapperRef)
    } else {
      const sourceWorld = worldMatrix(source, id, parents)
      const copiedNode = target.nodes[copied]
      const nextTransform: Matrix = unchanged && sameParentSpace ? ([...original.transform] as Matrix)
        : multiply(inverse(targetWorld(parent)), multiply(transform, sourceWorld))
      if (copiedNode.repeat && !(unchanged && sameParentSpace)) {
        const sourceParentWorld = worldMatrix(source, sourceParent, parents)
        const repeatSpaceTransform = multiply(inverse(targetWorld(parent)), multiply(transform, sourceParentWorld))
        copiedNode.repeat = transformRepeatPivot(copiedNode.repeat, repeatSpaceTransform)
      }
      copiedNode.transform = nextTransform
      reference.set(root, sourceWorld)
    }
    queueRoot(list, options.page || !containsRoot(list, id) ? undefined : id, root)
    roots.push(root)
    if (!options.page && copySet && original.component && target.nodes[root]?.component) {
      flushList(list)
      adoptDuplicatedVariant(target, copySet.id, id, root)
      const copy = target.nodes[root]
      if (unchanged && sameParentSpace) {
        const dx = original.width + 32
        copy.transform[4] += dx
        if (copy.repeat) copy.repeat = translateRepeatPivot(copy.repeat, dx, 0)
      }
      if (parentNode?.componentSet) {
        const right = copy.transform[4] + copy.width
        if (Number.isFinite(right) && right + 24 > parentNode.width) {
          parentNode.width = right + 24
          unbindNodeBindings(parentNode, ['width'])
        }
      }
    }
    if (!wrappedAnimated && animated.has(id)) {
      const copiedNode = target.nodes[copied]
      if (copiedNode && copiedNode.transform.some((value, index) => Math.abs(value - original.transform[index]) > 1e-9)) {
        const invOriginal = tryInverse(original.transform)
        const rebase: Matrix = invOriginal
          ? multiply(copiedNode.transform, invOriginal)
          : [1, 0, 0, 1, copiedNode.transform[4] - original.transform[4], copiedNode.transform[5] - original.transform[5]]
        if (rebase.every(Number.isFinite)) animationRebase.set(copied, rebase)
      }
    }
  }
  for (const list of [...pendingLists.keys()]) flushList(list)
  let finalTargetParents: ParentMap | undefined
  const getFinalTargetParents = () => finalTargetParents ??= allParents(target)
  const resolveTargetPageId = (id: string | undefined): string | undefined => {
    if (!id) return undefined
    if (targetPagesById.has(id)) return id
    const map = getFinalTargetParents()
    let current: string | undefined = id
    for (let depth = 0; current && target.nodes[current] && depth < 512; depth++) {
      current = map.get(current)
    }
    return current && targetPagesById.has(current) ? current : undefined
  }
  // Synchronize free (and newly detached) connector world endpoints to match
  // the copied connector's translated/transformed world pose so subsequent
  // `connectors::resolve` never snaps duplicated connectors back to the source.
  if (copiedConnector) {
    const afterTargetParents = getFinalTargetParents()
    for (const [origId, copiedId] of ids) {
      const copy = target.nodes[copiedId]
      if (!copy?.connector) continue
      const beforeWorld = worldMatrix(source, origId, parents)
      const afterWorld = worldMatrix(target, copiedId, afterTargetParents)
      if (beforeWorld.every((v, i) => Math.abs(v - afterWorld[i]) <= 1e-9)) continue
      const deltaWorld = multiply(afterWorld, inverse(beforeWorld))
      for (const endpoint of [copy.connector.from, copy.connector.to]) {
        if (!endpoint.nodeId) {
          const point = clampConnectorPoint(apply(deltaWorld, endpoint.point))
          if (point) endpoint.point = point
        }
      }
    }
  }
  if (options.numberFigmaCopies) numberFigmaSiblingCopies(target, content.roots, roots)
  const copiedBehaviorIds: string[] = []
  if (source.prototype && !options.omitInteractions) {
    const copiedFlows: NonNullable<DesignDocument['prototype']>['flows'] = []
    if (source.prototype.flows?.length) {
      const usedFlowNamesByPage = new Map<string, Set<string>>()
      const flowNamesForPage = (pageId: string | undefined) => {
        const key = pageId ?? ''
        let names = usedFlowNamesByPage.get(key)
        if (!names) {
          names = new Set(
            pageId
              ? prototypeFlowsOnPage(target, pageId).map(existing => existing.name)
              : (target.prototype?.flows ?? []).map(existing => existing.name),
          )
          usedFlowNamesByPage.set(key, names)
        }
        return names
      }
      for (const flow of source.prototype.flows) {
        const startNode = ids.get(flow.startNode)
        if (!startNode) continue
        const flowPageId = resolveTargetPageId(startNode)
        const name = allocateUniqueFlowName(flow.name, flowNamesForPage(flowPageId))
        copiedFlows.push({ ...cloneValue(flow), id: uid(), name, startNode })
      }
    }
    const copiedInteractions: [string, string, Interaction[]][] = []
    for (const [id, events] of Object.entries(source.prototype.interactions)) {
      if (!ids.has(id)) continue
      const copiedId = ids.get(id)
      if (!copiedId) continue
      const copiedEvents = cloneValue(events)
      remapCopiedPrototypeTargets(copiedEvents, ids)
      copiedInteractions.push([id, copiedId, copiedEvents])
    }
    if (copiedFlows.length || copiedInteractions.length) {
      target.prototype ??= { interactions: {} }
      if (copiedFlows.length) (target.prototype.flows ??= []).push(...copiedFlows)
      for (const [, copiedId, copiedEvents] of copiedInteractions) {
        copiedBehaviorIds.push(copiedId)
        target.prototype.interactions[copiedId] = copiedEvents
      }
    }
    for (const [origId, copiedId] of ids) {
      copyPrototypeExtendedKeys(source, origId, target, copiedId)
    }
  }
  if ((source.prototype && !options.omitInteractions && target.prototype) || copiedOverrideEvents.length) {
    bumpPrototypeSchemaVersion(target, copiedOverrideEvents.flat())
  }
  const clipIdMap = new Map<string, string>()
  if (source.animations?.length) {
    target.animations ??= []
    let hasMotion = false
    const animationTargetPageId = options.page ? resolveTargetPageId(options.page) : undefined
    for (const clip of source.animations) {
      const tracks = clip.tracks
        .filter(track => ids.has(track.nodeId))
        .map(track => ({ ...cloneValue(track), nodeId: ids.get(track.nodeId)! }))
      const pathTrims = (clip.motion?.pathTrims ?? [])
        .filter(track => ids.has(track.nodeId))
        .map(track => ({ ...cloneValue(track), nodeId: ids.get(track.nodeId)! }))
      const textAnimations = (clip.motion?.textAnimations ?? [])
        .filter(track => ids.has(track.nodeId))
        .map(track => ({ ...cloneValue(track), nodeId: ids.get(track.nodeId)! }))
      if (options.page) {
        const sameSourcePage = options.sourcePageId
          ? clip.pageId === options.sourcePageId
          : source.pages.some(page => page.id === clip.pageId && content.roots.some(root => page.children.includes(root)))
        const audio = sameSourcePage && clip.motion?.audio?.length
          ? clip.motion.audio.map(track => ({ ...cloneValue(track), id: uid() }))
          : []
        const audioAssets = audio.length && clip.motion?.audioAssets
          ? cloneValue(clip.motion.audioAssets)
          : undefined
        if (!tracks.length && !pathTrims.length && !textAnimations.length && !audio.length) continue
        const copiedPageId = animationTargetPageId
          ?? (targetPagesById.has(clip.pageId) ? clip.pageId : target.pages[0]?.id)
        if (!copiedPageId || !targetPagesById.has(copiedPageId)) continue
        const copiedId = uid()
        const copiedClip = { ...cloneValue(clip), id: copiedId, pageId: copiedPageId, tracks }
        clipIdMap.set(clip.id, copiedId)
        if (pathTrims.length || textAnimations.length || audio.length) {
          copiedClip.motion = {
            ...(pathTrims.length ? { pathTrims } : {}),
            ...(textAnimations.length ? { textAnimations } : {}),
            ...(audio.length ? { audio, audioAssets } : {}),
          }
          hasMotion = true
        } else {
          delete copiedClip.motion
        }
        target.animations.push(copiedClip)
      } else {
        if (!tracks.length && !pathTrims.length && !textAnimations.length) continue
        const existing = target.animations.find(value => value.id === clip.id)
        if (!existing) continue
        if (tracks.length) existing.tracks.push(...tracks)
        if (pathTrims.length || textAnimations.length) {
          existing.motion ??= {}
          if (pathTrims.length) (existing.motion.pathTrims ??= []).push(...pathTrims)
          if (textAnimations.length) (existing.motion.textAnimations ??= []).push(...textAnimations)
          hasMotion = true
        }
      }
    }
    if (hasMotion && target.schemaVersion < MOTION_TRACKS_SCHEMA) {
      target.schemaVersion = MOTION_TRACKS_SCHEMA
    }
    if (animationRebase.size) {
      rebaseAnimationTracksForReparent(target, animationRebase)
    }
  }
  if (clipIdMap.size) {
    if (target.prototype) for (const id of copiedBehaviorIds)
      remapPrototypeClipIds(target.prototype.interactions[id] ?? [], clipIdMap)
    for (const events of copiedOverrideEvents) remapPrototypeClipIds(events, clipIdMap)
  }
  if (options.page && options.sourcePageId) {
    clonePageDevMeasures(source, target, options.sourcePageId, options.page)
  }
  if (source.reviews?.length) {
    const sourceReviews = [...source.reviews]
    const existingReviews = target.reviews ?? []
    const usedReviewIds = new Set<string>()
    for (const review of existingReviews) {
      usedReviewIds.add(review.id)
      for (const message of review.messages) usedReviewIds.add(message.id)
    }
    const freshReviewId = () => {
      let id = uid()
      while (usedReviewIds.has(id)) id = uid()
      usedReviewIds.add(id)
      return id
    }
    const pageForCopiedNode = (nodeId: string, fallbackPageId: string) => {
      if (options.page && targetPagesById.has(options.page)) return options.page
      return resolveTargetPageId(nodeId) ?? (targetPagesById.has(fallbackPageId) ? fallbackPageId : target.pages[0]?.id)
    }
    let clonedAnnotations = false
    for (const review of sourceReviews) {
      if (review.kind !== 'annotation') continue
      if (target.reviews && target.reviews.length >= 2000) break
      let nextNodeId: string | undefined
      let nextPageId: string | undefined
      if (review.nodeId) {
        const mapped = ids.get(review.nodeId)
        if (!mapped || !target.nodes[mapped]) continue
        nextNodeId = mapped
        nextPageId = pageForCopiedNode(mapped, review.pageId)
      } else if (options.page && options.sourcePageId && review.pageId === options.sourcePageId) {
        nextPageId = options.page
      } else {
        continue
      }
      if (!nextPageId || !targetPagesById.has(nextPageId)) continue
      const copy = cloneValue(review)
      copy.id = freshReviewId()
      copy.pageId = nextPageId
      if (nextNodeId) copy.nodeId = nextNodeId
      else delete copy.nodeId
      copy.messages = copy.messages.map(message => ({ ...message, id: freshReviewId() }))
      ;(target.reviews ??= []).push(copy)
      clonedAnnotations = true
    }
    if (clonedAnnotations && target.schemaVersion < 10) target.schemaVersion = 10
  }
  return { roots, ids, sourceRoots: [...content.roots], reference }
}
