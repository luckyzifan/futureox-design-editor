import { nodeFromKernel } from './document-patch'
import { isDocumentUuid, uid, type DesignDocument } from './model'
import type { PrototypeAction } from './prototype'

/** This graph is owned by the Sketch import worker, before publication.
 * Third-party writers can use short layer IDs. Keep their symbol identities,
 * component keys and override paths separate from the editor's node IDs. */
export function prepareSketchLayers(doc: DesignDocument) {
  const remap = new Map<string, string>()
  for (const id of Object.keys(doc.nodes)) {
    const value = doc.nodes[id]
    if (id !== value.id || !id) throw new Error('Sketch 图层标识不一致')
    if (!isDocumentUuid(id)) remap.set(id, uid())
    doc.nodes[id] = nodeFromKernel(value)
  }
  if (!remap.size) return
  const mapped = (id: string) => remap.get(id) ?? id
  const rekey = <T>(table: Record<string, T>) => {
    for (const [from, to] of remap) {
      if (!Object.hasOwn(table, from)) continue
      if (Object.hasOwn(table, to)) throw new Error('Sketch 图层标识重复')
      table[to] = table[from]
      delete table[from]
    }
  }
  for (const page of doc.pages) page.children = page.children.map(mapped)
  for (const node of Object.values(doc.nodes)) {
    node.id = mapped(node.id)
    if (node.children.length) node.children = node.children.map(mapped)
    const instance = node.instance
    if (instance) {
      instance.componentId = mapped(instance.componentId)
      for (const fields of Object.values(instance.overrides ?? {})) {
        if (typeof fields.swapComponent === 'string') fields.swapComponent = mapped(fields.swapComponent)
      }
      if (instance.slotContents) for (const [key, roots] of Object.entries(instance.slotContents))
        instance.slotContents[key] = roots.map(mapped)
    }
    if (node.instanceOrigin) {
      node.instanceOrigin.source = mapped(node.instanceOrigin.source)
      node.instanceOrigin.owner = mapped(node.instanceOrigin.owner)
    }
  }
  rekey(doc.nodes)
  const containers = doc.designSystem?.sketchContainers
  for (const table of [containers?.nodeMetadata, containers?.textSourceLayouts, doc.designSystem?.fontSources])
    if (table && typeof table === 'object') rekey(table as Record<string, unknown>)
  for (const review of doc.reviews ?? []) if (review.nodeId) review.nodeId = mapped(review.nodeId)
  for (const clip of doc.animations ?? []) for (const track of clip.tracks) track.nodeId = mapped(track.nodeId)
  const proto = doc.prototype
  if (!proto) return
  if (proto.startNode) proto.startNode = mapped(proto.startNode)
  for (const flow of proto.flows ?? []) flow.startNode = mapped(flow.startNode)
  rekey(proto.interactions)
  const pending: PrototypeAction[] = []
  const enqueue = (actions?: PrototypeAction[]) => {
    if (actions) for (const item of actions) pending.push(item)
  }
  for (const events of Object.values(proto.interactions)) for (const event of events) {
    enqueue(event.actions)
    enqueue(event.endActions)
  }
  while (pending.length) {
    const action = pending.pop()
    if (!action) continue
    if (action.target && action.kind !== 'set-variable') action.target = mapped(action.target)
    if (action.kind === 'if') { enqueue(action.thenActions); enqueue(action.elseActions) }
  }
}
