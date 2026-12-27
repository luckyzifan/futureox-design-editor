import { nodeFromKernel } from './document-patch'
import { isDocumentUuid, uid, type DesignDocument } from './model'
import type { PrototypeAction } from './prototype'
import { localizedRuntimeError } from './runtime-error-i18n'

const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/
const FORBIDDEN_RECORD_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

function allocateUniqueUuid(reserved: Set<string>): string {
  let candidate = uid()
  while (reserved.has(candidate) || reserved.has(candidate.toUpperCase())) candidate = uid()
  reserved.add(candidate)
  reserved.add(candidate.toUpperCase())
  return candidate
}

/** This graph is owned by the Sketch import worker, before publication.
 * Legacy and third-party Sketch writers can use short or non-UUID page and
 * layer IDs. Normalize them consistently to local UUIDs while keeping symbol
 * identities, component keys and override paths separate from editor IDs. */
export function prepareSketchLayers(doc: DesignDocument) {
  const remap = new Map<string, string>()
  const pageRemap = new Map<string, string>()
  const reserved = new Set<string>()
  for (const id of Object.keys(doc.nodes)) {
    reserved.add(id)
    reserved.add(id.toUpperCase())
  }
  if (Array.isArray(doc.pages)) {
    for (const page of doc.pages) {
      if (page && typeof page.id === 'string' && page.id) {
        reserved.add(page.id)
        reserved.add(page.id.toUpperCase())
      }
    }
  }
  const seenPages = new Set<string>()
  if (Array.isArray(doc.pages)) {
    for (const page of doc.pages) {
      if (
        !page ||
        typeof page.id !== 'string' ||
        !page.id ||
        CONTROL_CHAR_RE.test(page.id) ||
        FORBIDDEN_RECORD_KEYS.has(page.id) ||
        seenPages.has(page.id)
      ) {
        throw localizedRuntimeError('页面数据无效')
      }
      seenPages.add(page.id)
      if (!isDocumentUuid(page.id)) {
        pageRemap.set(page.id, allocateUniqueUuid(reserved))
      }
    }
  }
  for (const id of Object.keys(doc.nodes)) {
    const value = doc.nodes[id]
    if (id !== value.id || !id) throw new Error('Sketch 图层标识不一致')
    if (!isDocumentUuid(id)) remap.set(id, allocateUniqueUuid(reserved))
    doc.nodes[id] = nodeFromKernel(value)
  }
  if (!remap.size && !pageRemap.size) return
  const mapped = (id: string) => remap.get(id) ?? id
  const mappedPage = (id: string) => pageRemap.get(id) ?? id
  const rekey = <T>(table: Record<string, T>, map: Map<string, string>, duplicateError: string) => {
    for (const [from, to] of map) {
      if (!Object.hasOwn(table, from)) continue
      if (Object.hasOwn(table, to)) throw new Error(duplicateError)
      table[to] = table[from]
      delete table[from]
    }
  }
  for (const page of doc.pages) {
    page.id = mappedPage(page.id)
    if (remap.size) page.children = page.children.map(mapped)
  }
  if (remap.size) {
    for (const node of Object.values(doc.nodes)) {
      node.id = mapped(node.id)
      if (node.children.length) node.children = node.children.map(mapped)
      const instance = node.instance
      if (instance) {
        instance.componentId = mapped(instance.componentId)
        for (const fields of Object.values(instance.overrides ?? {})) {
          if (typeof fields.swapComponent === 'string') fields.swapComponent = mapped(fields.swapComponent)
        }
        if (instance.slotContents) {
          for (const [key, roots] of Object.entries(instance.slotContents)) {
            instance.slotContents[key] = roots.map(mapped)
          }
        }
      }
      if (node.instanceOrigin) {
        node.instanceOrigin.source = mapped(node.instanceOrigin.source)
        node.instanceOrigin.owner = mapped(node.instanceOrigin.owner)
      }
    }
    rekey(doc.nodes, remap, 'Sketch 图层标识重复')
  }
  const containers = doc.designSystem?.sketchContainers
  if (containers && typeof containers === 'object') {
    if (pageRemap.size) {
      if (typeof containers.sketchCurrentPageId === 'string') {
        containers.sketchCurrentPageId = mappedPage(containers.sketchCurrentPageId)
      }
      const figDoc = containers.figDocument
      if (figDoc && typeof figDoc === 'object' && !Array.isArray(figDoc)) {
        const record = figDoc as Record<string, unknown>
        if (Array.isArray(record.internalPages)) {
          record.internalPages = record.internalPages.map(id => typeof id === 'string' ? mappedPage(id) : id)
        }
      }
      for (const table of [containers.sketchPageMetadata, containers.sketchAuxiliaryPages]) {
        if (table && typeof table === 'object' && !Array.isArray(table)) {
          rekey(table as Record<string, unknown>, pageRemap, 'Sketch 页面标识重复')
        }
      }
      if (containers.sketchUser && typeof containers.sketchUser === 'object' && !Array.isArray(containers.sketchUser)) {
        const userTable = containers.sketchUser as Record<string, unknown>
        for (const [from, to] of pageRemap) {
          if (from === 'document' || !Object.hasOwn(userTable, from)) continue
          const upper = to.toUpperCase()
          if (!Object.hasOwn(userTable, upper)) {
            userTable[upper] = userTable[from]
            delete userTable[from]
          }
        }
      }
    }
    for (const table of [containers.rulerData, containers.sketchCanvasGrids]) {
      if (table && typeof table === 'object' && !Array.isArray(table)) {
        if (pageRemap.size) rekey(table as Record<string, unknown>, pageRemap, 'Sketch 页面标识重复')
        if (remap.size) rekey(table as Record<string, unknown>, remap, 'Sketch 图层标识重复')
      }
    }
    if (remap.size) {
      for (const table of [containers.nodeMetadata, containers.textSourceLayouts]) {
        if (table && typeof table === 'object' && !Array.isArray(table)) {
          rekey(table as Record<string, unknown>, remap, 'Sketch 图层标识重复')
        }
      }
    }
  }
  if (remap.size && doc.designSystem?.fontSources && typeof doc.designSystem.fontSources === 'object') {
    rekey(doc.designSystem.fontSources as Record<string, unknown>, remap, 'Sketch 图层标识重复')
  }
  for (const review of doc.reviews ?? []) {
    if (pageRemap.size && review.pageId) review.pageId = mappedPage(review.pageId)
    if (remap.size && review.nodeId) review.nodeId = mapped(review.nodeId)
  }
  if (!remap.size) return
  for (const clip of doc.animations ?? []) for (const track of clip.tracks) track.nodeId = mapped(track.nodeId)
  const proto = doc.prototype
  if (!proto) return
  if (proto.startNode) proto.startNode = mapped(proto.startNode)
  for (const flow of proto.flows ?? []) flow.startNode = mapped(flow.startNode)
  rekey(proto.interactions, remap, 'Sketch 图层标识重复')
  const pending: PrototypeAction[] = []
  const enqueue = (actions?: PrototypeAction[]) => {
    if (actions) for (const item of actions) pending.push(item)
  }
  for (const events of Object.values(proto.interactions)) {
    for (const event of events) {
      enqueue(event.actions)
      enqueue(event.endActions)
    }
  }
  while (pending.length) {
    const action = pending.pop()
    if (!action) continue
    if (action.target && action.kind !== 'set-variable') action.target = mapped(action.target)
    if (action.kind === 'if') {
      enqueue(action.thenActions)
      enqueue(action.elseActions)
    }
  }
}
