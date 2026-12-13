import { documentPatch, equalValue, shareDocument, type DocumentPatch } from './document-patch'
import type { DesignDocument, DesignNode } from './model'
import type { DesignSystem } from './design-system'

export type WorkspacePatch = DocumentPatch & { deletedFields?: string[] }
const fields = new Set([
  'fdCompatibility', 'schemaVersion', 'name', 'pages', 'fonts', 'animations',
  'rasterProfile', 'colorManagement', 'designSystem', 'prototype', 'reviews',
])
const uuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i
const object = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value)

export function workspacePatch(before: DesignDocument, after: DesignDocument): WorkspacePatch {
  const shared = shareDocument(before, after)
  const patch = documentPatch(before, shared)
  const deletedFields = Object.keys(patch.fields).filter(key => !Object.hasOwn(shared, key) ||
    (shared as unknown as Record<string, unknown>)[key] === undefined)
  for (const key of deletedFields) delete patch.fields[key]
  return deletedFields.length ? { ...patch, deletedFields } : patch
}

export function hasWorkspaceChanges(patch: WorkspacePatch) {
  return !!(Object.keys(patch.nodes).length || Object.keys(patch.fields).length || patch.deletedFields?.length)
}

export function readWorkspacePatch(value: unknown): WorkspacePatch {
  if (!object(value) || !object(value.fields) || !object(value.nodes) ||
      Object.keys(value.fields).some(key => !fields.has(key)) ||
      Object.entries(value.nodes).some(([key, node]) => !uuid.test(key) ||
        node !== null && (!object(node) || node.id !== key)) ||
      (value.deletedFields !== undefined && (!Array.isArray(value.deletedFields) ||
        value.deletedFields.some(key => typeof key !== 'string' || !fields.has(key) || Object.hasOwn(value.fields as object, key)))))
    throw Error('服务器编辑增量无效')
  return value as WorkspacePatch
}

export function applyWorkspacePatch(document: DesignDocument, patch: WorkspacePatch): DesignDocument {
  if (!hasWorkspaceChanges(patch)) return document
  const next = { ...document, ...patch.fields, nodes: document.nodes }
  for (const key of patch.deletedFields || []) delete (next as unknown as Record<string, unknown>)[key]
  if (Object.keys(patch.nodes).length) {
    next.nodes = { ...document.nodes }
    for (const [id, node] of Object.entries(patch.nodes)) {
      if (node === null) delete next.nodes[id]
      else next.nodes[id] = node
    }
  }
  return next
}

function collectPrototypeRefs(proto: unknown, nodeIds: Set<string>, variableIds: Set<string>, collectionIds: Set<string>) {
  if (!object(proto)) return
  const scanAction = (action: unknown) => {
    if (!object(action)) return
    for (const key of ['destination', 'target', 'targetNode', 'nodeId', 'scrollTo']) {
      if (typeof action[key] === 'string') {
        if (action.kind === 'set-variable' && key === 'target') variableIds.add(action[key])
        else nodeIds.add(action[key])
      }
    }
    for (const key of ['targetVariable', 'transitionDurationVar', 'transitionEasingVar']) {
      if (typeof action[key] === 'string') variableIds.add(action[key])
    }
    if (object(action.targetVariableData) && typeof action.targetVariableData.id === 'string') {
      variableIds.add(action.targetVariableData.id)
    }
    if (typeof action.targetVariableSetId === 'string') collectionIds.add(action.targetVariableSetId)
    if (Array.isArray(action.thenActions)) action.thenActions.forEach(scanAction)
    if (Array.isArray(action.elseActions)) action.elseActions.forEach(scanAction)
    if (Array.isArray(action.actions)) action.actions.forEach(scanAction)
  }
  if (object(proto.interactions)) {
    for (const [id, events] of Object.entries(proto.interactions)) {
      nodeIds.add(id)
      if (!Array.isArray(events)) continue
      for (const event of events) {
        if (!object(event)) continue
        if (object(event.condition) && typeof event.condition.variable === 'string') {
          variableIds.add(event.condition.variable)
        }
        if (Array.isArray(event.actions)) event.actions.forEach(scanAction)
      }
    }
  }
  if (Array.isArray(proto.flows)) {
    for (const flow of proto.flows) {
      if (object(flow) && typeof flow.startingNode === 'string') nodeIds.add(flow.startingNode)
    }
  }
  if (typeof proto.start === 'string') nodeIds.add(proto.start)
}

function crossEntityConflict(changer: WorkspacePatch, consumer: WorkspacePatch): boolean {
  // 1. Nodes deleted in `changer` referenced by `consumer` (nodes, pages, reviews, animations, prototype, libraries).
  const deletedNodes = new Set<string>()
  for (const [id, node] of Object.entries(changer.nodes)) {
    if (node === null) deletedNodes.add(id)
  }
  const protoNodes = new Set<string>()
  const protoVars = new Set<string>()
  const protoCols = new Set<string>()
  if (Object.hasOwn(consumer.fields, 'prototype')) {
    collectPrototypeRefs(consumer.fields.prototype, protoNodes, protoVars, protoCols)
  }
  if (deletedNodes.size > 0) {
    for (const node of Object.values(consumer.nodes)) {
      if (!node) continue
      if (Array.isArray(node.children) && node.children.some(child => deletedNodes.has(child))) return true
      if (node.instance?.componentId && deletedNodes.has(node.instance.componentId)) return true
      if (node.instance?.overrides) {
        for (const override of Object.values(node.instance.overrides)) {
          if (typeof override?.swapComponent === 'string' && deletedNodes.has(override.swapComponent)) return true
        }
      }
      if (node.connector?.from?.nodeId && deletedNodes.has(node.connector.from.nodeId)) return true
      if (node.connector?.to?.nodeId && deletedNodes.has(node.connector.to.nodeId)) return true
    }
    const pages = consumer.fields.pages as DesignDocument['pages'] | undefined
    if (Array.isArray(pages) && pages.some(page => Array.isArray(page?.children) && page.children.some(id => deletedNodes.has(id)))) {
      return true
    }
    const reviews = consumer.fields.reviews as DesignDocument['reviews'] | undefined
    if (Array.isArray(reviews) && reviews.some(review => typeof review?.nodeId === 'string' && deletedNodes.has(review.nodeId))) {
      return true
    }
    const animations = consumer.fields.animations as DesignDocument['animations'] | undefined
    if (Array.isArray(animations) && animations.some(clip =>
      Array.isArray(clip?.tracks) && clip.tracks.some(track => typeof track?.nodeId === 'string' && deletedNodes.has(track.nodeId)),
    )) {
      return true
    }
    for (const id of protoNodes) if (deletedNodes.has(id)) return true
    const ds = consumer.fields.designSystem as DesignSystem | undefined
    if (ds?.libraries) {
      for (const lib of Object.values(ds.libraries)) {
        if (lib.componentIds?.some(id => deletedNodes.has(id))) return true
        if (lib.nodeMap && Object.values(lib.nodeMap).some(id => deletedNodes.has(id))) return true
      }
    }
  }

  // 2. DesignSystem modified or deleted in `changer` missing resources referenced by `consumer`.
  const dsDeleted = changer.deletedFields?.includes('designSystem') ?? false
  const dsChanged = dsDeleted || Object.hasOwn(changer.fields, 'designSystem')
  if (dsChanged) {
    const ds = dsDeleted ? undefined : (changer.fields.designSystem as DesignSystem | undefined)
    const missingVar = (id: string) => !ds?.variables || !Object.hasOwn(ds.variables, id)
    const missingStyle = (id: string) => !ds?.styles || !Object.hasOwn(ds.styles, id)
    const missingMode = (colId: string, mode: string) =>
      !ds?.collections || !Object.hasOwn(ds.collections, colId) || !ds.collections[colId]?.modes?.includes(mode)
    const checkRefs = (refs: { bindings?: Record<string, string>; styleRefs?: Record<string, string>; variableModes?: Record<string, string> }) => {
      if (refs.bindings && Object.values(refs.bindings).some(missingVar)) return true
      if (refs.styleRefs && Object.values(refs.styleRefs).some(missingStyle)) return true
      if (refs.variableModes && Object.entries(refs.variableModes).some(([colId, mode]) => missingMode(colId, mode))) return true
      return false
    }
    for (const node of Object.values(consumer.nodes) as Array<DesignNode | null>) {
      if (!node) continue
      if (checkRefs(node)) return true
      if (node.instance?.overrides) {
        for (const override of Object.values(node.instance.overrides)) {
          if (object(override) && checkRefs(override as Parameters<typeof checkRefs>[0])) return true
        }
      }
      const datasetId = node.sketchData?.datasetId
      if (datasetId && !datasetId.startsWith('builtin-') && (!ds?.sketchDatasets || !Object.hasOwn(ds.sketchDatasets, datasetId))) {
        return true
      }
    }
    for (const id of protoVars) if (missingVar(id)) return true
    for (const colId of protoCols) if (!ds?.collections || !Object.hasOwn(ds.collections, colId)) return true
  }

  // 3. Pages changed in `changer` missing page IDs referenced by `consumer` reviews or animations.
  if (Object.hasOwn(changer.fields, 'pages') && Array.isArray(changer.fields.pages)) {
    const pageIds = new Set((changer.fields.pages as DesignDocument['pages']).map(page => page.id))
    const reviews = consumer.fields.reviews as DesignDocument['reviews'] | undefined
    if (Array.isArray(reviews) && reviews.some(review => !pageIds.has(review.pageId))) return true
    const animations = consumer.fields.animations as DesignDocument['animations'] | undefined
    if (Array.isArray(animations) && animations.some(clip => !pageIds.has(clip.pageId))) return true
  }

  // 4. Fonts changed or deleted in `changer` missing custom fonts referenced by `consumer` text nodes.
  const fontsDeleted = changer.deletedFields?.includes('fonts') ?? false
  if (fontsDeleted || Object.hasOwn(changer.fields, 'fonts')) {
    const fonts = fontsDeleted ? undefined : (changer.fields.fonts as Record<string, unknown> | undefined)
    const missingFont = (id: string | undefined) =>
      typeof id === 'string' && id !== 'default' && (!fonts || !Object.hasOwn(fonts, id))
    for (const node of Object.values(consumer.nodes) as Array<DesignNode | null>) {
      if (!node) continue
      if (missingFont(node.textStyle?.fontId)) return true
      if (node.textStyle?.fallbacks?.some(missingFont)) return true
      if (node.textRuns?.some(run => missingFont(run.fontId))) return true
    }
  }

  return false
}

export function workspacePatchesConflict(local: WorkspacePatch, remote: WorkspacePatch) {
  for (const [id, node] of Object.entries(local.nodes))
    if (Object.hasOwn(remote.nodes, id) && !equalValue(node, remote.nodes[id])) return true
  for (const [key, value] of Object.entries(local.fields))
    if (remote.deletedFields?.includes(key) ||
        Object.hasOwn(remote.fields, key) && !equalValue(value, remote.fields[key])) return true
  if (local.deletedFields?.some(key => Object.hasOwn(remote.fields, key))) return true
  return crossEntityConflict(local, remote) || crossEntityConflict(remote, local)
}
