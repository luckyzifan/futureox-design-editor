import { assertDocumentStructure } from './document-capacity'
import { cloneValue, produceDraft } from './draft'
import { isProtectedPage } from './fig-document'
import { container, defaultSizing, node, uid, validateDocument, validateStructure, type DesignDocument, type DesignNode } from './model'
import { allParents, apply, bounds, boxPoints, inverse, multiply, unionBounds, worldMatrix } from './geometry'
import { selectionLocalBounds } from './canvas-view'
import { canReparentRoots } from './layer-drop'
import { interactivePath } from './selection-hierarchy'
import { activateDocumentFonts, prepareDocumentForEditing } from './kernel/picking'
import { applyClipboardSemantics, captureClipboardSemantics, clipboardDependencyNodes, hasClipboardSemantics, type ClipboardSemantics } from './clipboard-semantics'
import { importClipboardDependencies, importDefinitions, insertInstance, remapReferences, stripCopiedComponentKeys } from './components'
import { absoluteSizing, clearGridPlacement, clearNonLayoutSizing, relativeSizingForParent } from './layout-sizing'
import type { Interaction, PrototypeAction } from './prototype'
import { setNodeTransformWithRepeat, translateNodeWithRepeat } from './repeat-transforms'
import { remapDesignDependencies } from './design-system'
import { copyReferencedRasterAssets } from './raster-assets'
import { remapCopiedConnector } from './clipboard-core'
import { copySketchNodeMetadata, copySketchOrdinaryGroupBinding } from './sketch-node-bindings'
import { findSlotAssignmentForRoot, isInheritedInstanceSublayer, resolveSlotHost } from './slot-content-ancestry'
import { sanitizeDocumentColorsForUnmanaged } from './unmanaged-colors'
import type { ShortcutProfile } from './shortcut-profiles'
import { utf8ByteLength } from './shared/encoding'
import { resourceLimits } from './resource-budget'

const MAX_BYTES = resourceLimits().maxClipboardPacketBytes, MAX_TARGETS = resourceLimits().maxBatchPasteRoots
const NODE_TARGET_ACTIONS = new Set(['navigate', 'swap-with', 'overlay', 'swap-overlay', 'change-to', 'scroll-to', 'set-visibility', 'media'])

function scopeSemanticsToComponentInstance(
  semantics: ClipboardSemantics,
  rootId: string,
  includedIds: ReadonlySet<string>,
  targetIndex: number,
): ClipboardSemantics {
  const pruneActions = (actions: PrototypeAction[]): PrototypeAction[] => actions.flatMap(action => {
    if (NODE_TARGET_ACTIONS.has(action.kind) && action.target && includedIds.has(action.target) && action.target !== rootId) {
      return []
    }
    const next: PrototypeAction = { ...action }
    if (action.thenActions) next.thenActions = pruneActions(action.thenActions)
    if (action.elseActions) next.elseActions = pruneActions(action.elseActions)
    return [next]
  })
  const pruneEvents = (events: Interaction[]): Interaction[] => events.flatMap(event => {
    const actions = pruneActions(event.actions)
    const endActions = event.endActions ? pruneActions(event.endActions) : undefined
    if (!actions.length && !endActions?.length) return []
    const next: Interaction = { ...event, actions }
    if (endActions?.length) next.endActions = endActions
    else delete next.endActions
    return [next]
  })
  const startNode = targetIndex === 0 && semantics.prototype?.startNode === rootId ? rootId : undefined
  const flows = semantics.prototype?.flows?.filter(flow => flow.startNode === rootId)
  const rawRootInteractions = semantics.prototype?.interactions[rootId]
  const rootInteractions = rawRootInteractions ? pruneEvents(cloneValue(rawRootInteractions)) : []
  const prototype = startNode || flows?.length || rootInteractions.length
    ? {
      ...(startNode ? { startNode } : {}),
      ...(flows?.length ? { flows: cloneValue(flows) } : {}),
      interactions: rootInteractions.length ? { [rootId]: rootInteractions } : {},
    }
    : undefined
  const animations = semantics.animations.flatMap(clip => {
    const tracks = clip.tracks.filter(track => track.nodeId === rootId)
    const pathTrims = clip.motion?.pathTrims?.filter(track => track.nodeId === rootId) ?? []
    const textAnimations = clip.motion?.textAnimations?.filter(track => track.nodeId === rootId) ?? []
    if (!tracks.length && !pathTrims.length && !textAnimations.length) return []
    const copied = cloneValue(clip)
    copied.tracks = cloneValue(tracks)
    if (copied.motion) {
      if (pathTrims.length) copied.motion.pathTrims = cloneValue(pathTrims)
      else delete copied.motion.pathTrims
      if (textAnimations.length) copied.motion.textAnimations = cloneValue(textAnimations)
      else delete copied.motion.textAnimations
      const hasAudio = (copied.motion.audio?.length ?? 0) > 0
      if (!hasAudio) {
        delete copied.motion.audio
        delete copied.motion.audioAssets
      }
      if (!pathTrims.length && !textAnimations.length && !hasAudio) delete copied.motion
    }
    return [copied]
  })
  return {
    prototype,
    overrideInteractions: [],
    animations,
    variables: new Set(semantics.variables),
    collectionModes: new Map(semantics.collectionModes),
    retainedTargets: new Set(semantics.retainedTargets),
  }
}

function isInsideComponentSlot(
  doc: DesignDocument,
  nodeId: string,
  parents: ReadonlyMap<string, string>,
): boolean {
  if (resolveSlotHost(doc, nodeId)) return true
  if (isInheritedInstanceSublayer(doc, nodeId, parents)) return false
  const seen = new Set<string>([nodeId])
  let childId = nodeId
  let at = parents.get(nodeId)
  while (at && doc.nodes[at] && !seen.has(at)) {
    seen.add(at)
    if (findSlotAssignmentForRoot(doc, childId, at)) return true
    childId = at
    at = parents.get(at)
  }
  return false
}

function canPasteIntoSlotDestination(
  doc: DesignDocument,
  destination: string,
  roots: readonly string[],
  parents: ReadonlyMap<string, string>,
): boolean {
  const destNode = doc.nodes[destination]
  if (!destNode || !container(destNode) || !roots.length) return false
  const isSlotHostNode = !!resolveSlotHost(doc, destination)
  if (!isSlotHostNode && (destNode.instance || destNode.instanceOrigin || destNode.component || destNode.componentSet)) {
    return false
  }
  if (!isInsideComponentSlot(doc, destination, parents)) return false
  const destAncestors = new Set<string>()
  for (let at: string | undefined = destination; at && doc.nodes[at] && !destAncestors.has(at); at = parents.get(at)) {
    destAncestors.add(at)
  }
  const visited = new Set<string>()
  const inspect = (id: string, depth: number): boolean => {
    if (depth > 64 || visited.has(id) || destAncestors.has(id)) return false
    visited.add(id)
    const item = doc.nodes[id]
    if (!item || item.component || item.componentSet || item.kind === 'section') return false
    return item.children.every(child => inspect(child, depth + 1))
  }
  for (const id of roots) {
    const root = doc.nodes[id]
    if (!root || root.instanceOrigin || root.kind === 'section' || root.kind === 'slice') return false
    if (!inspect(id, 0)) return false
  }
  return true
}

export function planPasteOverSelection(before: DesignDocument, pageId: string, selection: readonly string[], serialized: string, profile: ShortcutProfile) {
  try { return buildPlan(before, pageId, selection, serialized, profile) }
  finally { activateDocumentFonts(before) }
}
function buildPlan(before: DesignDocument, pageId: string, selection: readonly string[], serialized: string, _profile: ShortcutProfile) {
  if (isProtectedPage(before, pageId)) throw Error('不能向只读外部库页、内部隐藏页或辅助页覆盖粘贴')
  const parents = allParents(before), unique = [...new Set(selection)]
  if (!unique.length) throw Error('请选择覆盖粘贴的目标图层')
  if (unique.length > MAX_TARGETS) throw Error(`一次覆盖粘贴最多支持 ${MAX_TARGETS} 个目标`)
  const paths = new Map<string, string[]>()
  for (const id of unique) {
    const path = interactivePath(before, pageId, id, false, parents)
    if (!path.length) throw Error('粘贴目标包含隐藏、锁定或无效图层')
    if (isInheritedInstanceSublayer(before, id, parents)) throw Error('不能向组件实例内部粘贴新结构')
    paths.set(id, path)
  }
  const uniqueSet = new Set(unique)
  const targets = unique.filter(id => !paths.get(id)!.slice(0, -1).some(parent => uniqueSet.has(parent)))
  // Figma paste-over expands to every outer selected target, as Sketch does.
  if (targets.length > MAX_TARGETS) throw Error(`一次覆盖粘贴最多支持 ${MAX_TARGETS} 个目标`)
  const bytes = utf8ByteLength(serialized)
  if (bytes * targets.length > MAX_BYTES) throw Error(`覆盖粘贴展开内容超过 ${Math.round(MAX_BYTES / 1024 / 1024)} MiB，请减少目标或剪贴板内容`)
  const value = JSON.parse(serialized)
  if (value?.format !== 'forma-nodes' || value.version !== 1 || !Array.isArray(value.roots) || !value.roots.length || value.roots.some((id: unknown) => typeof id !== 'string')) throw Error('不支持的图层剪贴板')
  const source = prepareDocumentForEditing(value.document), roots = [...new Set(value.roots as string[])]
  if (roots.some(id => !source.pages.some(page => page.children.includes(id)))) throw Error('剪贴板根图层无效')
  if (roots.some(id => source.nodes[id].mask)) throw Error('覆盖粘贴独立蒙版会改变目标容器的蒙版范围；请先将蒙版与内容编组后复制')
  const copied: DesignNode[] = []
  const visit = (id: string) => { copied.push(source.nodes[id]); source.nodes[id].children.forEach(visit) }
  roots.forEach(visit)
  const includedIds = new Set(copied.map(n => n.id))
  // A lower bound before any target expansion, followed by exact validation below.
  assertDocumentStructure(Object.keys(before.nodes).length + copied.length * targets.length, before.pages.length)
  const sameDocument = source.id === before.id
  const semantics = captureClipboardSemantics(source, copied, roots, { external: !sameDocument, rejectExternalTargets: true })
  const animated = new Set(semantics.animations.flatMap(clip => clip.tracks.map(track => track.nodeId)))
  const inserted: string[] = []
  const planned = produceDraft(before, draft => {
    const d = draft as DesignDocument, page = d.pages.find(page => page.id === pageId)
    if (!page) throw Error('粘贴页面不存在')
    d.schemaVersion = Math.max(d.schemaVersion, source.schemaVersion) as DesignDocument['schemaVersion']
    for (const [targetIndex, target] of targets.entries()) {
      let output: string[]
      let connectorIds: Map<string, string> | undefined
      if (roots.length === 1 && source.nodes[roots[0]].component) {
        const rootId = roots[0]
        const component = importDefinitions(d, source, rootId)
        const id = insertInstance(d, component, pageId, { x: 0, y: 0 })
        d.nodes[id].transform = cloneValue(source.nodes[rootId].transform)
        if (hasClipboardSemantics(semantics)) {
          const instanceSemantics = scopeSemanticsToComponentInstance(semantics, rootId, includedIds, targetIndex)
          if (hasClipboardSemantics(instanceSemantics)) {
            const rootIds = new Map([[rootId, id]])
            const dependencies = importClipboardDependencies(
              d,
              source,
              clipboardDependencyNodes([], instanceSemantics),
              rootIds,
            )
            copyReferencedRasterAssets(d, source, [], [], instanceSemantics.animations)
            const semanticRoots = applyClipboardSemantics(
              d,
              source,
              [rootId],
              dependencies.nodeIds,
              dependencies.designSystem,
              instanceSemantics,
              pageId,
              0,
            )
            const resolvedId = semanticRoots.get(rootId) ?? id
            const instanceAnimated = instanceSemantics.animations.some(clip =>
              clip.tracks.some(track => track.nodeId === rootId),
            )
            if (instanceAnimated && resolvedId === id) {
              const n = d.nodes[id], wrapper = node('group', 0, 0, n.width, n.height)
              wrapper.name = `${n.name} · 动画变换`.slice(0, 200); wrapper.children = [id]
              wrapper.fills = []; wrapper.strokes = []; wrapper.effects = []; wrapper.blend = 'pass-through'
              d.nodes[wrapper.id] = wrapper
              const at = page.children.indexOf(id)
              if (at >= 0) page.children[at] = wrapper.id
              output = [wrapper.id]
            } else {
              output = [resolvedId]
            }
          } else {
            output = [id]
          }
        } else {
          output = [id]
        }
      } else {
        const ids = new Map(copied.map(n => [n.id, uid()]))
        connectorIds = ids
        const dependencies = importClipboardDependencies(d, source, clipboardDependencyNodes(copied, semantics), ids)
        copyReferencedRasterAssets(d, source, copied, [], semantics.animations)
        for (const original of copied) {
          const n = cloneValue(original)
          remapReferences(n, dependencies.nodeIds, source); remapDesignDependencies(n, dependencies.designSystem)
          if (n.instanceOrigin && original.instanceOrigin) n.instanceOrigin.owner = ids.get(original.instanceOrigin.owner) || n.instanceOrigin.owner
          n.id = ids.get(original.id)!; n.children = n.children.map(id => ids.get(id)!)
          copySketchNodeMetadata(source, original, d, n)
          copySketchOrdinaryGroupBinding(source, original, d, n)
          d.nodes[n.id] = n
        }
        page.children.push(...roots.map(id => ids.get(id)!))
        const targetSemantics = targetIndex === 0 || !semantics.prototype?.startNode
          ? semantics
          : {
            ...semantics,
            prototype: semantics.prototype.flows?.length || Object.keys(semantics.prototype.interactions).length
              ? {
                ...(semantics.prototype.flows?.length ? { flows: semantics.prototype.flows } : {}),
                interactions: semantics.prototype.interactions,
              }
              : undefined,
          }
        const semanticRoots = applyClipboardSemantics(d, source, roots, dependencies.nodeIds, dependencies.designSystem, targetSemantics, pageId, 0)
        output = roots.map(root => {
          const id = semanticRoots.get(root)!
          // Even identity source placement needs a static wrapper before moving
          // an animated root. Authored keyframes are never rewritten.
          if (!animated.has(root) || id !== ids.get(root)) return id
          const n = d.nodes[id], wrapper = node('group', 0, 0, n.width, n.height)
          wrapper.name = `${n.name} · 动画变换`.slice(0, 200); wrapper.children = [id]
          wrapper.fills = []; wrapper.strokes = []; wrapper.effects = []; wrapper.blend = 'pass-through'
          d.nodes[wrapper.id] = wrapper; page.children[page.children.indexOf(id)] = wrapper.id
          return wrapper.id
        })
      }
      const targetNode = before.nodes[target]
      const draftParents = allParents(d)
      let pasteIntoFrame = _profile === 'figma-like' &&
        targetNode.kind === 'frame' && !targetNode.instance && !targetNode.instanceOrigin &&
        !targetNode.component && !targetNode.componentSet && !targetNode.locked
      const targetParent = parents.get(target) ?? pageId
      const canPasteInto = (dest: string) =>
        canReparentRoots(d, dest, output, draftParents) || canPasteIntoSlotDestination(d, dest, output, draftParents)
      let destination = pasteIntoFrame ? target : targetParent
      if (!canPasteInto(destination)) {
        if (pasteIntoFrame && canPasteInto(targetParent)) {
          pasteIntoFrame = false
          destination = targetParent
        } else {
          pasteIntoFrame = false
          destination = pageId
        }
      }
      const parent = before.nodes[destination]
      const basis = parent ? inverse(worldMatrix(before, destination, parents)) : [1, 0, 0, 1, 0, 0] as const
      let enclosingComponent = false
      for (let at: string | undefined = destination; at && before.nodes[at]; at = parents.get(at))
        if (before.nodes[at].component) { enclosingComponent = true; break }
      if (enclosingComponent) stripCopiedComponentKeys(d.nodes, output)
      for (const id of output) setNodeTransformWithRepeat(d.nodes[id], multiply([...basis], d.nodes[id].transform))
      activateDocumentFonts(d)
      const sourceBox = unionBounds(output.map(id => bounds(boxPoints(selectionLocalBounds(d, id)).map(point => apply(d.nodes[id].transform, point)))))
      const targetMatrix = destination === targetParent
        ? targetNode.transform
        : multiply([...basis], worldMatrix(before, target, parents))
      const targetBox = pasteIntoFrame
        ? { x: 0, y: 0, width: targetNode.width, height: targetNode.height }
        : bounds(boxPoints(selectionLocalBounds(before, target)).map(point => apply(targetMatrix, point)))
      const dx = targetBox.x - sourceBox.x, dy = targetBox.y - sourceBox.y
      for (const id of output) {
        const n = d.nodes[id]; translateNodeWithRepeat(n, dx, dy)
        if (n.constraints) n.constraints = { ...n.constraints, referenceWidth: null, referenceHeight: null }
        if (parent?.layout && parent.layout.mode !== 'none') {
          const forceAbsolute = pasteIntoFrame
            ? n.kind === 'slice' || !!n.sizing?.absolute
            : !(n.sizing && !n.sizing.absolute &&
              (n.sizing.width === 'fill' || n.sizing.width === 'hug' || n.sizing.height === 'fill' || n.sizing.height === 'hug'))
          if (forceAbsolute) {
            const next = absoluteSizing({ ...defaultSizing(), ...n.sizing })
            delete next.widthRatio
            delete next.heightRatio
            clearGridPlacement(next)
            n.sizing = next
          } else if (n.sizing) {
            const next = (n.sizing.width === 'relative' || n.sizing.height === 'relative')
              ? relativeSizingForParent(d, n, parent, n.sizing)
              : { ...defaultSizing(), ...n.sizing }
            if (next.width !== 'relative') delete next.widthRatio
            if (next.height !== 'relative') delete next.heightRatio
            if (parent.layout.mode !== 'grid') clearGridPlacement(next)
            n.sizing = next
          }
        } else if (n.sizing) {
          if (parent?.kind === 'frame' && (n.sizing.width === 'relative' || n.sizing.height === 'relative')) {
            const next = relativeSizingForParent(d, n, parent, n.sizing)
            clearGridPlacement(next)
            n.sizing = next
          } else {
            const sizing = clearNonLayoutSizing(n.sizing)
            if (sizing) n.sizing = sizing
          }
        }
      }
      if (connectorIds) {
        // The destination parent may be rotated or scaled: the local placement
        // translation `dx/dy` is a pure world translation through that parent.
        const parentWorld = parent ? worldMatrix(before, destination, parents) : [1, 0, 0, 1, 0, 0] as const
        const worldDelta = {
          x: parentWorld[0] * dx + parentWorld[2] * dy,
          y: parentWorld[1] * dx + parentWorld[3] * dy,
        }
        for (const original of copied) {
          const n = d.nodes[connectorIds.get(original.id)!]
          if (n) remapCopiedConnector(n, source, includedIds, connectorIds, worldDelta)
        }
      }
      const removedAt = page.children.length - output.length
      if (removedAt >= 0 && output.every((id, index) => page.children[removedAt + index] === id))
        page.children.splice(removedAt)
      else {
        const outputSet = new Set(output)
        page.children = page.children.filter(id => !outputSet.has(id))
      }
      const siblings = parent ? d.nodes[destination].children : page.children
      if (pasteIntoFrame) siblings.push(...output)
      else {
        let anchor = target
        while (anchor && !siblings.includes(anchor)) anchor = parents.get(anchor) ?? ''
        const anchorIndex = anchor ? siblings.indexOf(anchor) : -1
        if (anchorIndex >= 0) siblings.splice(anchorIndex + 1, 0, ...output)
        else siblings.push(...output)
      }
      const slotHost = resolveSlotHost(d, destination)
      if (slotHost) {
        const owner = d.nodes[slotHost.ownerId]
        const spec = owner?.instance
        if (spec) {
          const slotContents = (spec.slotContents ??= {})
          const existing = new Set(slotContents[slotHost.slotId] ?? [])
          for (const id of output) existing.add(id)
          slotContents[slotHost.slotId] = siblings.filter(id => existing.has(id))
        }
      }
      inserted.push(...output)
    }
    assertDocumentStructure(Object.keys(d.nodes).length, d.pages.length)
    if (!d.colorManagement) sanitizeDocumentColorsForUnmanaged(d, false)
  }) as DesignDocument
  // Includes schema/resource/reference/depth validation before the first write.
  validateStructure(planned); validateDocument(planned)
  return { document: planned, selection: inserted }
}

/** Editor normalizers mutate freshly assigned external branches without Immer
 * drafting them. Detach the complete bounded candidate before publication, so
 * every pre-edit branch stays immutable; Editor sharing recovers unchanged node
 * identities after layout. Clipboard correctness takes priority over clone cost. */
export function applyPasteOverPlan(draft: DesignDocument, _before: DesignDocument, planned: DesignDocument) {
  Object.assign(draft, cloneValue(planned))
}
