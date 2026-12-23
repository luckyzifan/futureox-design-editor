import type { DesignDocument, DesignNode } from '../../model'
import { documentTransitionNodeIds, equalValue } from '../../document-patch'
import { hasProjectedNode, hasSharedRoster, pagedDocument, projectedChanges, projectedIds, projectedNode, projectedOrder, tableIdentity } from '../../immutable-document'
import { figmaType } from './node-type'

export type PluginNodeChange =
  | { type: 'CREATE'; id: string }
  | { type: 'DELETE'; id: string; nodeType: string }
  | { type: 'PROPERTY_CHANGE'; id: string; properties: string[] }
export type PluginStyleChange =
  | { type: 'STYLE_CREATE' | 'STYLE_DELETE'; id: string }
  | { type: 'STYLE_PROPERTY_CHANGE'; id: string; properties: string[] }
export type PluginDocumentChanges = { documentChanges: (PluginNodeChange | PluginStyleChange)[]; truncated?: true }

const LIMIT = 256
const PROPERTIES = {
  name: 'name', visible: 'visible', locked: 'locked', opacity: 'opacity', width: 'width', height: 'height',
  fills: 'fills', strokes: 'strokes', effects: 'effects', blend: 'blendMode', clip: 'clipsContent',
  radii: 'cornerRadius', children: 'children', text: 'characters', fontSize: 'fontSize',
} satisfies Partial<Record<keyof DesignNode, string>>
const NODE_PROPERTIES = Object.entries(PROPERTIES) as [keyof typeof PROPERTIES, string][]

function changedProperties(previous: DesignNode, next: DesignNode) {
  const properties: string[] = []
  for (const [field, property] of NODE_PROPERTIES) {
    if (previous[field] !== next[field]) properties.push(property)
  }
  if (previous.transform.some((value, index) => value !== next.transform[index])) {
    properties.push('relativeTransform')
    if (previous.transform[4] !== next.transform[4]) properties.push('x')
    if (previous.transform[5] !== next.transform[5]) properties.push('y')
  }
  if (previous.layout?.mode !== next.layout?.mode) properties.push('layoutMode')
  if (previous.layout?.gap !== next.layout?.gap) properties.push('itemSpacing')
  if (previous.styleRefs?.fills !== next.styleRefs?.fills) properties.push('fillStyleId')
  if (previous.styleRefs?.strokes !== next.styleRefs?.strokes) properties.push('strokeStyleId')
  if (previous.styleRefs?.effects !== next.styleRefs?.effects) properties.push('effectStyleId')
  if (previous.styleRefs?.textStyle !== next.styleRefs?.textStyle) properties.push('textStyleId')
  if (previous.styleRefs?.layoutGrids !== next.styleRefs?.layoutGrids) properties.push('gridStyleId')
  return properties
}

function subtreeRoots(ids: string[], childrenOf: (id: string) => readonly string[]) {
  const roots = new Set(ids)
  for (const id of ids) {
    for (const child of childrenOf(id)) roots.delete(child)
  }
  return roots
}

function changedIds(previous: DesignDocument, next: DesignDocument): Iterable<string> {
  const witnessed = documentTransitionNodeIds(previous, next)
  if (witnessed) return witnessed
  if (hasSharedRoster(previous, next)) return projectedChanges(previous, next) ?? []
  const ids = new Set<string>()
  for (const id of projectedIds(next)) {
    if (!hasProjectedNode(previous, id) || projectedNode(previous, id) !== projectedNode(next, id)) ids.add(id)
  }
  for (const id of projectedIds(previous)) {
    if (!hasProjectedNode(next, id)) ids.add(id)
  }
  return ids
}

/** Diff immutable authored snapshots only when a plugin listens to documentchange. */
export function pluginDocumentChanges(previous: DesignDocument, next: DesignDocument): PluginDocumentChanges {
  const documentChanges: PluginDocumentChanges['documentChanges'] = []
  let truncated = false
  function record(change: PluginDocumentChanges['documentChanges'][number]) {
    if (documentChanges.length < LIMIT) documentChanges.push(change)
    else truncated = true
  }
  if (pagedDocument(previous) || pagedDocument(next)) {
    if (tableIdentity(previous) !== tableIdentity(next)) {
      const present: string[] = []
      const removed = new Set<string>()
      const seen = new Set<string>()
      for (const id of changedIds(previous, next)) {
        if (seen.has(id)) continue
        seen.add(id)
        if (hasProjectedNode(next, id)) present.push(id)
        else if (hasProjectedNode(previous, id)) removed.add(id)
      }
      const created: string[] = []
      for (const id of projectedOrder(next, present)) {
        const before = hasProjectedNode(previous, id) ? projectedNode(previous, id) : undefined
        const after = projectedNode(next, id)
        if (before === after) continue
        if (!before) created.push(id)
        else {
          const properties = changedProperties(before, after)
          if (properties.length) {
            record({ type: 'PROPERTY_CHANGE', id, properties })
            if (truncated) return { documentChanges, truncated: true }
          }
        }
      }
      const deleted = projectedOrder(previous, [...removed])
      for (const id of subtreeRoots(created, id => projectedNode(next, id).children)) record({ type: 'CREATE', id })
      for (const id of subtreeRoots(deleted, id => projectedNode(previous, id).children))
        record({ type: 'DELETE', id, nodeType: figmaType(projectedNode(previous, id)) })
    }
  } else if (previous.nodes !== next.nodes) {
    const created: string[] = []
    const deleted: string[] = []
    for (const id in next.nodes) {
      const before = previous.nodes[id]
      const after = next.nodes[id]
      if (before === after) continue
      if (!before) created.push(id)
      else {
        const properties = changedProperties(before, after)
        if (properties.length) {
          record({ type: 'PROPERTY_CHANGE', id, properties })
          if (truncated) return { documentChanges, truncated: true }
        }
      }
    }
    for (const id in previous.nodes) {
      if (!next.nodes[id]) deleted.push(id)
    }
    for (const id of subtreeRoots(created, id => next.nodes[id].children)) record({ type: 'CREATE', id })
    for (const id of subtreeRoots(deleted, id => previous.nodes[id].children))
      record({ type: 'DELETE', id, nodeType: figmaType(previous.nodes[id]) })
  }
  const previousStyles = previous.designSystem?.styles
  const nextStyles = next.designSystem?.styles
  if (previousStyles !== nextStyles) {
    for (const [id, style] of Object.entries(nextStyles ?? {})) {
      const prior = previousStyles?.[id]
      if (!prior) record({ type: 'STYLE_CREATE', id })
      else if (prior !== style) {
        const properties: string[] = []
        if (prior.name !== style.name) properties.push('name')
        if (prior.kind === 'paint' && style.kind === 'paint') {
          // PaintStyle.paints uses strokes only when the fill list is empty.
          const before = Array.isArray(prior.value) && prior.value.length ? prior.value : prior.strokes?.map(stroke => stroke.paint) ?? []
          const after = Array.isArray(style.value) && style.value.length ? style.value : style.strokes?.map(stroke => stroke.paint) ?? []
          if (!equalValue(before, after)) properties.push('paint')
        }
        if (properties.length) record({ type: 'STYLE_PROPERTY_CHANGE', id, properties })
      }
    }
    for (const id of Object.keys(previousStyles ?? {})) {
      if (!nextStyles?.[id]) record({ type: 'STYLE_DELETE', id })
    }
  }
  return truncated ? { documentChanges, truncated: true } : { documentChanges }
}
