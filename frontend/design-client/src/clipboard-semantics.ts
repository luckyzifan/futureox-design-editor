import { allActions, expressionVariables } from './prototype-logic'
import { cloneValue } from './draft'
import { node, uid, type DesignDocument, type DesignNode, type Matrix, type Point } from './model'
import { allParents, multiply, translate, worldMatrix } from './geometry'
import { instanceReferences } from './components'
import type { DesignDependencyMap } from './design-system'
import { normalizedOverrideInteractions, type Interaction, type Prototype, type PrototypeAction } from './prototype'
import type { AnimationClip } from './animation'
import { MOTION_TRACKS_SCHEMA, supportsPathTrim } from './motion-tracks'
import { remapPrototypeClipIds } from './prototype-clip-remap'
import { copyPrototypeExtendedKeys, migratePrototypeExtendedKeys, resolvePrototypeInteractionKey } from './prototype-key-bindings'
import { bumpPrototypeSchemaVersion } from './schema-features'
import { isSketchHotspot } from './sketch-hotspot'
import { remapDuplicatedSliceIncludedLayerIds } from './slice-export-layers'
import { remapLinkedTextPathSource } from './text-path-link'

export type ClipboardSemantics = {
  prototype?: Prototype
  overrideInteractions: { owner: string; path: string; events: Interaction[] }[]
  animations: AnimationClip[]
  variables: Set<string>
  collectionModes: Map<string, string>
  retainedTargets: Set<string>
}
/** Every action whose `target` is a node reference, not a variable id. */
const nodeActions = new Set(['navigate', 'swap-with', 'overlay', 'swap-overlay', 'change-to', 'scroll-to', 'set-visibility', 'media'])
/** `set-variable` accepts three historical spellings of its variable id. */
const variableTarget = (action: { target?: string; targetVariable?: string; targetVariableData?: { id?: string } }) =>
  action.targetVariable || action.targetVariableData?.id || action.target
const actionLists = (event: { actions: PrototypeAction[]; endActions?: PrototypeAction[] }) =>
  event.endActions?.length ? [event.actions, event.endActions] : [event.actions]

/** Actions that target any layer kind (unlike frame/screen/variant targets). */
const anyKindTargetActions = new Set<PrototypeAction['kind']>(['scroll-to', 'set-visibility', 'media'])

function pasteReplaceActionCompatible(action: PrototypeAction, oldNode: DesignNode, newNode: DesignNode): boolean {
  return oldNode.kind === newNode.kind || anyKindTargetActions.has(action.kind)
}

/** A one-to-one paste replacement has an unambiguous root successor. Both
 * top-level interactions and component-instance prototype overrides are
 * remapped; cross-kind replacements remap generic layer targets (scroll-to,
 * set-visibility, media) while keeping screen/variant targets kind-matched. */
export function remapPasteReplacePrototypeTarget(doc: DesignDocument, oldId: string, newId: string) {
  const oldNode = doc.nodes[oldId], newNode = doc.nodes[newId]
  if (!oldNode || !newNode) return
  const sameKind = oldNode.kind === newNode.kind
  const remapEvents = (events: Interaction[]) => {
    for (const event of events) for (const list of actionLists(event)) for (const action of allActions(list)) {
      if (nodeActions.has(action.kind) && action.target === oldId && pasteReplaceActionCompatible(action, oldNode, newNode))
        action.target = newId
      if (action.kind === 'set-variable' && action.targetNodeId === oldId)
        action.targetNodeId = newId
    }
  }
  const p = doc.prototype
  if (p) {
    if (sameKind && p.startNode === oldId) p.startNode = newId
    if (sameKind) for (const flow of p.flows ?? []) if (flow.startNode === oldId) flow.startNode = newId
    for (const events of Object.values(p.interactions)) remapEvents(events)
  }
  for (const candidate of Object.values(doc.nodes)) {
    if (!candidate.instance) continue
    for (const fields of Object.values(candidate.instance.overrides)) {
      const events = normalizedOverrideInteractions(fields)
      if (events?.length) remapEvents(events)
    }
  }
}

function interactionTriggerIdentity(doc: DesignDocument, nodeId: string, event: Interaction, index: number): string {
  if (event.trigger !== 'key') return event.trigger
  const resolved = resolvePrototypeInteractionKey(doc, nodeId, event, index)
  if (resolved) return `key:${resolved}`
  return `key:${typeof event.key === 'string' ? event.key : ''}`
}

/** One-to-one Paste to Replace (⇧⌘R) transfers prototype links, connector
 * attachments, animation tracks, pattern paint sources, and mask semantics
 * atomically from `oldId` to `newId` before `oldId` is removed (#6998). */
export function applyPasteReplaceSemantics(doc: DesignDocument, oldId: string, newId: string) {
  remapPasteReplacePrototypeTarget(doc, oldId, newId)
  const oldNode = doc.nodes[oldId], newNode = doc.nodes[newId]
  if (!oldNode || !newNode) return

  // 0. Migrate outbound prototype interactions from `oldId` to `newId` (for
  // non-slice replacements) without clobbering interactions already carried by
  // the pasted replacement node.
  const oldInteractions = doc.prototype?.interactions?.[oldId]
  if (doc.prototype && oldInteractions?.length && newNode.kind !== 'slice') {
    const clonedOld = cloneValue(oldInteractions)
    const existing = doc.prototype.interactions[newId]
    if (!existing?.length) {
      doc.prototype.interactions[newId] = clonedOld
      migratePrototypeExtendedKeys(doc, oldId, newId)
    } else {
      const existingTriggers = new Set(
        existing.map((event, index) => interactionTriggerIdentity(doc, newId, event, index)),
      )
      const inherited: Interaction[] = []
      const keptOldIndices: number[] = []
      clonedOld.forEach((event, oldIndex) => {
        const triggerKey = interactionTriggerIdentity(doc, oldId, event, oldIndex)
        if (!existingTriggers.has(triggerKey)) {
          existingTriggers.add(triggerKey)
          inherited.push(event)
          keptOldIndices.push(oldIndex)
        }
      })
      if (inherited.length) {
        doc.prototype.interactions[newId] = [...cloneValue(existing), ...inherited]
      }
      migratePrototypeExtendedKeys(doc, oldId, newId, {
        existingCount: existing.length,
        keptOldIndices,
      })
    }
    delete doc.prototype.interactions[oldId]
  }

  // 1. Preserve mask role & mask chain boundaries when replacement kind supports masking.
  if (oldNode.mask) {
    const canMask =
      !newNode.repeat &&
      newNode.kind !== 'slice' &&
      newNode.kind !== 'section' &&
      !newNode.componentSet &&
      !newNode.instanceOrigin &&
      !isSketchHotspot(doc, newNode)
    if (canMask) {
      newNode.mask = true
      if (oldNode.maskType !== undefined) {
        newNode.maskType = oldNode.maskType
        if (doc.schemaVersion < 4) doc.schemaVersion = 4
      } else {
        delete newNode.maskType
      }
      if (oldNode.maskChain !== undefined) {
        newNode.maskChain = oldNode.maskChain
        if (doc.schemaVersion < 4) doc.schemaVersion = 4
      }
    }
  } else if (oldNode.maskChain === 'break' && !newNode.mask) {
    newNode.maskChain = 'break'
    if (doc.schemaVersion < 4) doc.schemaVersion = 4
  }

  // 2. Remap attached connector endpoints (`from.nodeId` / `to.nodeId`).
  if (!newNode.connector && newNode.kind !== 'slice') {
    for (const candidate of Object.values(doc.nodes)) {
      if (!candidate.connector || candidate.id === oldId || candidate.id === newId) continue
      if (candidate.connector.from.nodeId === oldId) candidate.connector.from.nodeId = newId
      if (candidate.connector.to.nodeId === oldId) candidate.connector.to.nodeId = newId
    }
  }

  // 3. Remap animation timeline tracks & motion sub-tracks.
  for (const clip of doc.animations ?? []) {
    if (newNode.kind === oldNode.kind && !clip.tracks.some(track => track.nodeId === newId)) {
      for (const track of clip.tracks) {
        if (track.nodeId === oldId && track.keyframes.every(kf => kf.value.kind === newNode.kind)) {
          track.nodeId = newId
        }
      }
    }
    if (clip.motion?.pathTrims && !clip.motion.pathTrims.some(track => track.nodeId === newId)) {
      const keyTrack = clip.tracks.find(track => track.nodeId === newId)
      if (supportsPathTrim(newNode, keyTrack)) {
        for (const trim of clip.motion.pathTrims) {
          if (trim.nodeId === oldId) trim.nodeId = newId
        }
      }
    }
    if (clip.motion?.textAnimations && newNode.kind === 'text' && !clip.motion.textAnimations.some(track => track.nodeId === newId)) {
      for (const textAnim of clip.motion.textAnimations) {
        if (textAnim.nodeId === oldId) textAnim.nodeId = newId
      }
    }
  }

  // 4. Remap pattern fill/stroke `sourceNodeId` references (nodes, instance overrides, shared styles) without creating cycles.
  if (newNode.kind !== 'slice') {
    const remapPatternPaints = (value: unknown) => {
      if (!Array.isArray(value)) return
      for (const item of value) {
        if (item && typeof item === 'object' && item.kind === 'pattern' && item.sourceNodeId === oldId) {
          item.sourceNodeId = newId
        }
      }
    }
    const remapPatternStrokes = (value: unknown) => {
      if (!Array.isArray(value)) return
      for (const item of value) {
        if (item && typeof item === 'object' && item.paint && typeof item.paint === 'object' &&
            item.paint.kind === 'pattern' && item.paint.sourceNodeId === oldId) {
          item.paint.sourceNodeId = newId
        }
      }
    }
    const blocked = new Set<string>([oldId, newId])
    const stack = [...newNode.children]
    while (stack.length) {
      const cur = stack.pop()
      if (!cur || blocked.has(cur)) continue
      blocked.add(cur)
      const nodeItem = doc.nodes[cur]
      if (nodeItem) stack.push(...nodeItem.children)
    }
    const parents = allParents(doc)
    for (let at = parents.get(newId); at && !blocked.has(at) && doc.nodes[at]; at = parents.get(at)) blocked.add(at)
    for (const candidate of Object.values(doc.nodes)) {
      if (blocked.has(candidate.id)) continue
      remapPatternPaints(candidate.fills)
      remapPatternStrokes(candidate.strokes)
      for (const fields of Object.values(candidate.instance?.overrides ?? {})) {
        remapPatternPaints(fields.fills)
        remapPatternStrokes(fields.strokes)
      }
    }
    const blockedStyles = new Set<string>()
    const recordStyleRefs = (refs: unknown) => {
      if (!refs || typeof refs !== 'object') return
      const record = refs as Record<string, unknown>
      if (typeof record.fills === 'string') blockedStyles.add(record.fills)
      if (typeof record.strokes === 'string') blockedStyles.add(record.strokes)
    }
    for (const id of blocked) {
      if (id === oldId) continue
      const blockedNode = doc.nodes[id]
      if (!blockedNode) continue
      recordStyleRefs(blockedNode.styleRefs)
      for (const fields of Object.values(blockedNode.instance?.overrides ?? {})) {
        recordStyleRefs(fields.styleRefs)
      }
    }
    for (const [styleId, style] of Object.entries(doc.designSystem?.styles ?? {})) {
      if (blockedStyles.has(styleId)) continue
      if (style.kind === 'paint') remapPatternPaints(style.value)
      remapPatternStrokes(style.strokes)
    }
  }

  // 5. Remap attached reviews (Dev Mode annotations & node-pinned comments) to `newId`.
  if (doc.reviews?.length) {
    for (const review of doc.reviews) {
      if (review.nodeId === oldId) review.nodeId = newId
    }
  }

  // 6. Remap same-page linked text-on-path source bindings when `newId` is a valid path shape.
  remapLinkedTextPathSource(doc, oldId, newId)
}

/** Renderable native reaction records, never raw imported FIG action records. */
export function normalizedClipboardOverrideInteractions(value: unknown): Interaction[] | undefined {
  const validActions = (actions: unknown, depth = 0): boolean =>
    depth <= 128 && Array.isArray(actions) && actions.every(action => {
      if (!action || typeof action !== 'object' || Array.isArray(action)) return false
      const candidate = action as { kind?: unknown; thenActions?: unknown; elseIf?: unknown; elseActions?: unknown }
      return typeof candidate.kind === 'string'
        && (candidate.thenActions === undefined || validActions(candidate.thenActions, depth + 1))
        && (candidate.elseIf === undefined || (Array.isArray(candidate.elseIf) && candidate.elseIf.every(branch => {
          if (!branch || typeof branch !== 'object' || Array.isArray(branch)) return false
          const item = branch as { condition?: unknown; actions?: unknown }
          return !!item.condition && typeof item.condition === 'object' && !Array.isArray(item.condition)
            && typeof (item.condition as { kind?: unknown }).kind === 'string'
            && validActions(item.actions, depth + 1)
        })))
        && (candidate.elseActions === undefined || validActions(candidate.elseActions, depth + 1))
    })
  if (!Array.isArray(value) || !value.every(event => {
    if (!event || typeof event !== 'object') return false
    const candidate = event as { trigger?: unknown; actions?: unknown; endActions?: unknown }
    return typeof candidate.trigger === 'string'
      && validActions(candidate.actions)
      && (candidate.endActions === undefined || validActions(candidate.endActions))
  })) return undefined
  return value as Interaction[]
}

function collectEventVariableDependencies(
  events: Interaction[],
  variables: Set<string>,
  collectionModes: Map<string, string>,
) {
  for (const event of events) {
    if (event.condition) variables.add(event.condition.variable)
    for (const list of actionLists(event)) for (const action of allActions(list)) {
      if (action.kind === 'set-variable') {
        const id = variableTarget(action)
        if (id) variables.add(id)
        const collectionId = action.targetVariableSetId || action.targetVariableSetKey
        const modeId = action.targetVariableModeId || action.targetVariableData?.modeId
        if (!id && action.value === undefined && action.expression === undefined && collectionId && modeId)
          collectionModes.set(collectionId, modeId)
      }
      for (const key of [action.targetVariable, action.targetVariableData?.id, action.transitionDurationVar, action.transitionEasingVar])
        if (typeof key === 'string' && key) variables.add(key)
      for (const ref of expressionVariables(action.expression)) variables.add(ref.id)
      for (const ref of expressionVariables(action.linkParam)) variables.add(ref.id)
      for (const branch of action.elseIf ?? []) {
        for (const ref of expressionVariables(branch.condition)) variables.add(ref.id)
      }
    }
  }
}

/** Mirrors the authored component dependency closure used by importDependencies,
 * without copying unrelated pages or resource dictionaries to the clipboard. */
function componentDependencies(source: DesignDocument, selected: DesignNode[]) {
  const parents = allParents(source), included = new Set(selected.map(n => n.id))
  const selectedComponents = new Set(selected.filter(n => n.component).map(n => n.id))
  const pending: string[] = []
  const reference = (id: string) => {
    if (selectedComponents.has(id)) return
    if (!source.nodes[id]?.component) throw new Error('剪贴板缺少组件定义')
    const parent = parents.get(id)
    pending.push(parent && source.nodes[parent]?.componentSet ? parent : id)
  }
  const references = (n: DesignNode) => {
    instanceReferences(source, n).forEach(reference)
    for (const property of Object.values(n.component?.properties || {})) {
      if (property.kind === 'instance-swap' && typeof property.defaultValue === 'string' && property.defaultValue) {
        reference(property.defaultValue)
      }
    }
  }
  selected.forEach(references)
  const visited = new Set<string>()
  while (pending.length) {
    const id = pending.pop()!
    if (visited.has(id)) continue
    visited.add(id)
    const n = source.nodes[id]
    if (!n) throw new Error('剪贴板缺少组件定义')
    if (n.instanceOrigin) continue
    included.add(id); pending.push(...n.children); references(n)
  }
  return included
}

/** Reject semantics that cannot be represented in the selected closed graph.
 * This must execute before a system clipboard write (and before Cut removes it). */
export function captureClipboardSemantics(
  source: DesignDocument, nodes: DesignNode[], roots: string[],
  { cut = false, external = true, rejectExternalTargets = external, replaceRootTargets }:
    { cut?: boolean; external?: boolean; rejectExternalTargets?: boolean; replaceRootTargets?: ReadonlySet<string> | ReadonlyMap<string, DesignNode> } = {},
): ClipboardSemantics {
  const selected = new Set(nodes.map(n => n.id)), variables = new Set<string>(), collectionModes = new Map<string, string>(), retainedTargets = new Set<string>()
  const canReplaceTarget = (targetId: string, action?: PrototypeAction): boolean => {
    if (!replaceRootTargets) return false
    if (!('get' in replaceRootTargets)) return replaceRootTargets.has(targetId)
    const replacement = replaceRootTargets.get(targetId), oldNode = source.nodes[targetId]
    if (!replacement || !oldNode) return false
    if (action?.kind === 'set-variable') return true
    return action ? pasteReplaceActionCompatible(action, oldNode, replacement) : oldNode.kind === replacement.kind
  }
  if (cut) {
    for (const n of Object.values(source.nodes)) if (!selected.has(n.id) && instanceReferences(source,n).some(id => selected.has(id)))
      throw new Error('仍有选区外实例依赖所选主组件，剪切会断开组件关系；请一并选择实例或改用复制')
    if (replaceRootTargets) {
      const start = source.prototype?.startNode
      if (start && selected.has(start) && !canReplaceTarget(start))
        throw new Error('选区外的原型交互仍指向这些图层，剪切会破坏原型；请一并选择关联图层或改用复制')
      if (source.prototype?.flows?.some(flow => selected.has(flow.startNode) && !canReplaceTarget(flow.startNode)))
        throw new Error('选区外的原型交互仍指向这些图层，剪切会破坏原型；请一并选择关联图层或改用复制')
    }
  }
  const hasBlockedExternalTarget = (events: readonly Interaction[]) => events.some(event => actionLists(event).some(list =>
    allActions(list).some(action =>
      (nodeActions.has(action.kind) && !!action.target && selected.has(action.target) && !canReplaceTarget(action.target, action)) ||
      (action.kind === 'set-variable' && !!action.targetNodeId && selected.has(action.targetNodeId) && !canReplaceTarget(action.targetNodeId, action)))))
  const interactions: NonNullable<DesignDocument['prototype']>['interactions'] = {}
  const overrideInteractions: ClipboardSemantics['overrideInteractions'] = []
  const captureEvents = (events: Interaction[]) => {
    collectEventVariableDependencies(events, variables, collectionModes)
    for (const event of events)
      for (const list of actionLists(event)) for (const action of allActions(list)) {
        const target = action.target
        if (nodeActions.has(action.kind) && target && !selected.has(target)) {
          if (rejectExternalTargets) throw new Error('所选图层的原型指向选区外目标，请一并选择目标后再复制；原图层已保留')
          retainedTargets.add(target)
        }
        if (action.kind === 'set-variable' && action.targetNodeId && !selected.has(action.targetNodeId)) {
          if (rejectExternalTargets) throw new Error('所选图层的原型指向选区外目标，请一并选择目标后再复制；原图层已保留')
          retainedTargets.add(action.targetNodeId)
        }
      }
  }
  const checkIncoming = (events: Interaction[]) => {
    if (cut && hasBlockedExternalTarget(events)) {
      throw new Error('选区外的原型交互仍指向这些图层，剪切会破坏原型；请一并选择关联图层或改用复制')
    }
  }
  for (const [id, events] of Object.entries(source.prototype?.interactions || {})) {
    if (selected.has(id)) {
      captureEvents(events)
      interactions[id] = cloneValue(events)
    } else checkIncoming(events)
  }
  for (const current of nodes) for (const [path, fields] of Object.entries(current.instance?.overrides ?? {})) {
    const events = normalizedClipboardOverrideInteractions(fields.prototypeInteractions)
    if (!events) continue
    captureEvents(events)
    overrideInteractions.push({ owner: current.id, path, events: cloneValue(events) })
  }
  if (cut) for (const current of Object.values(source.nodes)) {
    if (selected.has(current.id)) continue
    for (const fields of Object.values(current.instance?.overrides ?? {})) {
      const events = normalizedClipboardOverrideInteractions(fields.prototypeInteractions)
      if (events) checkIncoming(events)
    }
  }
  // An internal duplicate does not create or replace a document-wide start.
  // Portable copies retain that semantic and still reject conflicting starts.
  const startNode = external && source.prototype?.startNode && selected.has(source.prototype.startNode) ? source.prototype.startNode : undefined
  const flows = source.prototype?.flows?.filter(flow => selected.has(flow.startNode))
  const prototype = startNode || flows?.length || Object.keys(interactions).length ?
    { ...(startNode ? { startNode } : {}), ...(flows?.length ? { flows: cloneValue(flows) } : {}), interactions } : undefined
  const animations = (source.animations || []).flatMap(clip => {
    const tracks = clip.tracks.filter(track => selected.has(track.nodeId))
    const pathTrims = clip.motion?.pathTrims?.filter(track => selected.has(track.nodeId)) ?? []
    const textAnimations = clip.motion?.textAnimations?.filter(track => selected.has(track.nodeId)) ?? []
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
  const parents = allParents(source)
  const animated = new Set((source.animations || []).flatMap(clip => [
    ...clip.tracks.map(track => track.nodeId),
    ...(clip.motion?.pathTrims?.map(track => track.nodeId) ?? []),
    ...(clip.motion?.textAnimations?.map(track => track.nodeId) ?? []),
  ]))
  for (const root of roots) {
    const seen = new Set<string>([root])
    let parent = parents.get(root)
    while (parent && !seen.has(parent) && source.nodes[parent]) {
      seen.add(parent)
      if (!selected.has(parent) && animated.has(parent))
        throw new Error('选中图层位于动画父级内，无法独立保留运动；请连同动画父级一起复制')
      parent = parents.get(parent)
    }
  }
  if (external) {
    const dependencies = componentDependencies(source, nodes)
    for (const id of dependencies) if (!selected.has(id) && (
      source.prototype?.startNode === id || source.prototype?.flows?.some(flow => flow.startNode === id) ||
      source.prototype?.interactions[id]?.length ||
      Object.values(source.nodes[id]?.instance?.overrides ?? {}).some(fields => normalizedClipboardOverrideInteractions(fields.prototypeInteractions)?.length) ||
      animated.has(id)
    )) throw new Error('依赖的主组件带有原型或动画，请将主组件一并选中以保真复制')
  }
  return { prototype, overrideInteractions, animations, variables, collectionModes, retainedTargets }
}

function pageNodeIds(doc: DesignDocument, pageId: string): Set<string> {
  const ids = new Set<string>()
  const page = doc.pages.find(candidate => candidate.id === pageId)
  if (!page) return ids
  const stack = [...page.children]
  while (stack.length) {
    const id = stack.pop()
    if (!id || ids.has(id)) continue
    ids.add(id)
    const current = doc.nodes[id]
    if (current) stack.push(...current.children)
  }
  return ids
}

export function pruneClipboardTargets(semantics: ClipboardSemantics, droppedTargets: ReadonlySet<string>): ClipboardSemantics {
  if (!droppedTargets.size) return semantics
  const prune = (actions: PrototypeAction[]): PrototypeAction[] => actions.flatMap(action => {
    if (
      (nodeActions.has(action.kind) && action.target && droppedTargets.has(action.target)) ||
      (action.kind === 'set-variable' && action.targetNodeId && droppedTargets.has(action.targetNodeId))
    ) return []
    const next: PrototypeAction = { ...action }
    const hadBranches = !!action.thenActions?.length
      || !!action.elseIf?.some(branch => branch.actions?.length)
      || !!action.elseActions?.length
    if (action.thenActions) next.thenActions = prune(action.thenActions)
    if (action.elseIf) {
      const prunedElseIf = action.elseIf
        .map(branch => ({ ...branch, actions: prune(branch.actions ?? []) }))
        .filter(branch => branch.actions.length > 0)
      if (prunedElseIf.length) next.elseIf = prunedElseIf
      else delete next.elseIf
    }
    if (action.elseActions) next.elseActions = prune(action.elseActions)
    if (next.kind === 'if' && hadBranches && !next.thenActions?.length && !next.elseIf?.length && !next.elseActions?.length) return []
    return [next]
  })
  const pruneEvents = (events: Interaction[]) => events.flatMap(event => {
    const actions = prune(event.actions)
    const endActions = event.endActions ? prune(event.endActions) : undefined
    if (!actions.length && !endActions?.length) return []
    const next = { ...event, actions }
    if (endActions?.length) next.endActions = endActions
    else delete next.endActions
    return [next]
  })
  if (semantics.prototype) {
    for (const [id, events] of Object.entries(semantics.prototype.interactions)) {
      const kept = pruneEvents(events)
      if (kept.length) semantics.prototype.interactions[id] = kept
      else delete semantics.prototype.interactions[id]
    }
    if (!Object.keys(semantics.prototype.interactions).length && !semantics.prototype.startNode && !semantics.prototype.flows?.length)
      semantics.prototype = undefined
  }
  let writeOverride = 0
  for (const override of semantics.overrideInteractions) {
    const kept = pruneEvents(override.events)
    if (!kept.length) continue
    override.events = kept
    semantics.overrideInteractions[writeOverride++] = override
  }
  semantics.overrideInteractions.length = writeOverride
  for (const id of droppedTargets) semantics.retainedTargets.delete(id)
  semantics.variables.clear()
  semantics.collectionModes.clear()
  for (const events of Object.values(semantics.prototype?.interactions ?? {}))
    collectEventVariableDependencies(events, semantics.variables, semantics.collectionModes)
  for (const override of semantics.overrideInteractions)
    collectEventVariableDependencies(override.events, semantics.variables, semantics.collectionModes)
  return semantics
}

/** An ordinary external copy cannot carry a link to a node that is not in the
 * copied graph. Figma copies the layer and drops that link; only Cut, which
 * would destroy the interaction, is rejected. */
export function dropUnavailableClipboardTargets(semantics: ClipboardSemantics): ClipboardSemantics {
  if (!semantics.retainedTargets.size) return semantics
  return pruneClipboardTargets(semantics, new Set(semantics.retainedTargets))
}

/** Figma prototype links are page-scoped: pasting a same-document copy onto
 * another page strips outbound links whose uncopied targets live on another
 * page, while preserving same-page links and internal copied links (#7342). */
export function dropCrossPageClipboardTargets(
  semantics: ClipboardSemantics,
  targetDoc: DesignDocument,
  destinationPageId: string,
): ClipboardSemantics {
  if (!semantics.retainedTargets.size) return semantics
  const pageNodes = pageNodeIds(targetDoc, destinationPageId)
  const crossPage = new Set<string>()
  for (const id of semantics.retainedTargets) {
    if (targetDoc.nodes[id] && !pageNodes.has(id)) crossPage.add(id)
  }
  return pruneClipboardTargets(semantics, crossPage)
}

/** An ephemeral dependency carrier; it is never inserted into the authored graph.
 * Importing variables together with node bindings ensures both use the same map. */
export function clipboardDependencyNodes(nodes: DesignNode[], semantics: ClipboardSemantics): DesignNode[] {
  if (!semantics.variables.size && !semantics.collectionModes.size) return nodes
  const carrier = node('rectangle')
  carrier.fills = []; carrier.strokes = []
  if (semantics.variables.size)
    carrier.bindings = Object.fromEntries([...semantics.variables].map((id, index) => [`prototype.${index}`, id]))
  if (semantics.collectionModes.size)
    carrier.variableModes = Object.fromEntries(semantics.collectionModes)
  return [...nodes, carrier]
}

export function hasClipboardSemantics(semantics: ClipboardSemantics) {
  return !!semantics.prototype || semantics.overrideInteractions.some(o => o.events.length) || semantics.animations.length > 0
}

/** Append behavior in the same Editor transaction as the pasted nodes. Keeping
 * a static transform wrapper around animated roots preserves the interpolation
 * curve; multiplying a general affine parent into each keyframe does not. */
export function applyClipboardSemantics(
  target: DesignDocument, source: DesignDocument, roots: string[], ids: Map<string, string>,
  design: DesignDependencyMap, semantics: ClipboardSemantics, pageId: string, offset: number | Point,
  { internal = false, wrapAnimatedRoots = false, wrapMotionRoots = false, wrapperLabel = '动画变换', templateKeyPolicy = 'clone' }:
    { internal?: boolean; wrapAnimatedRoots?: boolean; wrapMotionRoots?: boolean; wrapperLabel?: string; templateKeyPolicy?: 'clone' | 'source' } = {},
) {
  for (const id of semantics.retainedTargets) {
    if (!internal) throw new Error('外部剪贴板不能引用未复制的原型目标')
    if (!target.nodes[id]) throw new Error('原型目标已不存在，请重新复制所需图层；当前设计已保留')
  }
  remapDuplicatedSliceIncludedLayerIds(target, ids, source)
  const rootIds = new Map(roots.map(id => [id, ids.get(id)!]))
  const delta = typeof offset === 'number' ? { x: offset, y: offset } : offset
  let importedInteractions: Record<string, Interaction[]> | undefined
  const remapEvent = (event: Interaction): Interaction => {
    if (event.condition) event.condition.variable = design.variables.get(event.condition.variable) || event.condition.variable
    for (const list of actionLists(event)) for (const action of allActions(list)) {
      if (nodeActions.has(action.kind) && action.target && !semantics.retainedTargets.has(action.target)) action.target = ids.get(action.target) || action.target
      else if (action.kind === 'set-variable') {
        if (action.target) action.target = design.variables.get(action.target) || action.target
        if (action.targetNodeId && !semantics.retainedTargets.has(action.targetNodeId))
          action.targetNodeId = ids.get(action.targetNodeId) || action.targetNodeId
        if (action.targetVariableSetId) action.targetVariableSetId = design.collections.get(action.targetVariableSetId) || action.targetVariableSetId
        if (action.targetVariableSetKey) action.targetVariableSetKey = design.collections.get(action.targetVariableSetKey) || action.targetVariableSetKey
      }
      if (action.targetVariable) action.targetVariable = design.variables.get(action.targetVariable) || action.targetVariable
      if (action.targetVariableData?.id) action.targetVariableData.id = design.variables.get(action.targetVariableData.id) || action.targetVariableData.id
      if (action.transitionDurationVar) action.transitionDurationVar = design.variables.get(action.transitionDurationVar) || action.transitionDurationVar
      if (action.transitionEasingVar) action.transitionEasingVar = design.variables.get(action.transitionEasingVar) || action.transitionEasingVar
      for (const ref of expressionVariables(action.expression)) ref.id = design.variables.get(ref.id) || ref.id
      for (const ref of expressionVariables(action.linkParam)) ref.id = design.variables.get(ref.id) || ref.id
      for (const branch of action.elseIf ?? []) {
        for (const ref of expressionVariables(branch.condition)) ref.id = design.variables.get(ref.id) || ref.id
      }
    }
    return event
  }
  const importedOverrides: Interaction[][] = []
  for (const override of semantics.overrideInteractions) {
    const mappedOwnerId = ids.get(override.owner)
    const owner = mappedOwnerId ? target.nodes[mappedOwnerId] : undefined
    const path = templateKeyPolicy === 'source'
      ? override.path
      : override.path.split('/').map(part => ids.get(part) || part).join('/')
    const fields = owner?.instance?.overrides[path]
    if (!fields) throw new Error('复制的实例原型覆写缺失')
    const events = cloneValue(override.events).map(remapEvent)
    fields.prototypeInteractions = events
    importedOverrides.push(events)
  }
  if (semantics.prototype) {
    const remapped = cloneValue(semantics.prototype)
    if (remapped.startNode) {
      remapped.startNode = ids.get(remapped.startNode)!
      if (target.prototype?.startNode && target.prototype.startNode !== remapped.startNode)
        throw new Error('目标设计已有原型起点，无法同时保留两个起点；请粘贴到新设计')
    }
    if (remapped.flows?.length) remapped.flows = [
      ...(target.prototype?.flows ?? []),
      ...remapped.flows.map(flow => ({ ...flow, id: uid(), startNode: ids.get(flow.startNode)! })),
    ]
    remapped.interactions = Object.fromEntries(Object.entries(remapped.interactions).map(([id, events]) => [ids.get(id)!, events.map(remapEvent)]))
    target.prototype = { ...target.prototype, ...remapped, interactions: { ...target.prototype?.interactions, ...remapped.interactions } }
    for (const sourceId of Object.keys(semantics.prototype.interactions)) {
      const mappedId = ids.get(sourceId)
      if (mappedId) copyPrototypeExtendedKeys(source, sourceId, target, mappedId)
    }
    importedInteractions = remapped.interactions
  }
  if (semantics.prototype || importedOverrides.length) {
    bumpPrototypeSchemaVersion(target, importedOverrides.flat())
  }
  if (!semantics.animations.length) return rootIds
  const page = target.pages.find(page => page.id === pageId)
  if (!page) throw new Error('粘贴动画的目标页面不存在')
  const animated = new Set(semantics.animations.flatMap(clip => clip.tracks.map(track => track.nodeId)))
  if (wrapMotionRoots) for (const clip of semantics.animations) {
    for (const track of clip.motion?.pathTrims ?? []) animated.add(track.nodeId)
    for (const track of clip.motion?.textAnimations ?? []) animated.add(track.nodeId)
  }
  const parents = allParents(source)
  for (const root of roots) if (animated.has(root)) {
    const parent = parents.get(root)
    const parentWorld: Matrix = parent && source.nodes[parent] ? worldMatrix(source, parent, parents) : [1, 0, 0, 1, 0, 0]
    const transform = multiply(translate(delta.x, delta.y), parentWorld)
    if (!wrapAnimatedRoots && transform.every((value, index) => value === [1, 0, 0, 1, 0, 0][index])) continue
    const localId = ids.get(root)!, local = target.nodes[localId]
    const wrapper = node('group', 0, 0, local.width, local.height)
    wrapper.name = `${local.name} · ${wrapperLabel}`.slice(0, 200)
    wrapper.transform = transform; wrapper.children = [localId]
    wrapper.fills = []; wrapper.strokes = []; wrapper.effects = []; wrapper.blend = 'pass-through'
    let hostChildren: string[] | undefined
    let at = page.children.indexOf(localId)
    if (at >= 0) {
      hostChildren = page.children
    } else {
      const visited = new Set<string>()
      const stack = [...page.children]
      while (stack.length) {
        const containerId = stack.pop()
        if (!containerId || visited.has(containerId)) continue
        visited.add(containerId)
        const container = target.nodes[containerId]
        if (!container) continue
        const idx = container.children.indexOf(localId)
        if (idx >= 0) {
          hostChildren = container.children
          at = idx
          break
        }
        for (const childId of container.children) stack.push(childId)
      }
    }
    if (!hostChildren || at < 0) throw new Error('动画根图层不在粘贴页面中')
    hostChildren[at] = wrapper.id
    target.nodes[wrapper.id] = wrapper
    local.transform = cloneValue(source.nodes[root].transform)
    rootIds.set(root, wrapper.id)
  }
  target.animations ??= []
  let hasMotion = false
  const clipIdMap = new Map<string, string>()
  for (const clip of semantics.animations) {
    const imported = cloneValue(clip)
    imported.id = uid(); imported.pageId = pageId
    for (const track of imported.tracks) track.nodeId = ids.get(track.nodeId)!
    if (imported.motion) {
      if (imported.motion.pathTrims) {
        imported.motion.pathTrims = imported.motion.pathTrims
          .filter(track => ids.has(track.nodeId))
          .map(track => ({ ...track, nodeId: ids.get(track.nodeId)! }))
        if (!imported.motion.pathTrims.length) delete imported.motion.pathTrims
      }
      if (imported.motion.textAnimations) {
        imported.motion.textAnimations = imported.motion.textAnimations
          .filter(track => ids.has(track.nodeId))
          .map(track => ({ ...track, nodeId: ids.get(track.nodeId)! }))
        if (!imported.motion.textAnimations.length) delete imported.motion.textAnimations
      }
      if (imported.motion.audio?.length) {
        imported.motion.audio = imported.motion.audio.map(track => ({ ...track, id: uid() }))
      } else {
        delete imported.motion.audio
        delete imported.motion.audioAssets
      }
      if (imported.motion.pathTrims?.length || imported.motion.textAnimations?.length || imported.motion.audio?.length) {
        hasMotion = true
      } else {
        delete imported.motion
      }
    }
    if (imported.tracks.length || imported.motion) {
      target.animations.push(imported)
      clipIdMap.set(clip.id, imported.id)
    }
  }
  if (clipIdMap.size) {
    if (importedInteractions) for (const events of Object.values(importedInteractions)) remapPrototypeClipIds(events, clipIdMap)
    for (const events of importedOverrides) remapPrototypeClipIds(events, clipIdMap)
  }
  if (hasMotion && target.schemaVersion < MOTION_TRACKS_SCHEMA) {
    target.schemaVersion = MOTION_TRACKS_SCHEMA
  }
  return rootIds
}
