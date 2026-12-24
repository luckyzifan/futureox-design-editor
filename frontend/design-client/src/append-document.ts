import { assertFdAppendSupported } from './fd-extensions'
import { copySketchOrdinaryGroupBinding } from './sketch-node-bindings'
import { cloneValue } from './draft'
import { defaultColorSettings } from './color'
import { node, uid, type Bounds, type DesignDocument, type Page } from './model'
import { scene, unionBounds } from './geometry'
import { importClipboardDependencies, remapReferences, templateMap } from './components'
import { emptySystem, remapDesignDependencies } from './design-system'
import { captureClipboardSemantics, clipboardDependencyNodes, applyClipboardSemantics } from './clipboard-semantics'
import { copyReferencedRasterAssets } from './raster-assets'
import { remapCopiedConnector } from './clipboard-core'

function authoredRootBounds(document: DesignDocument, page: Page) {
  const roots = new Set(page.children)
  const boxes: Bounds[] = []
  // Spatial projection can introduce entries. Measure only the authored roots
  // and keep the scene visitor's resolved bounds (including child unions).
  for (const entry of scene(document, page.id)) if (roots.has(entry.id)) boxes.push(entry.bounds)
  return boxes
}

/** One atomic append. A static group per source page keeps authored coordinates,
 * clips and animation keyframes intact, and makes each import easy to move.
 * `origin` places the first group at an explicit world point (canvas drops). */
export function appendDocument(target: DesignDocument, source: DesignDocument, pageId: string, origin?: { x: number; y: number }) {
  assertFdAppendSupported(source)
  const page = target.pages.find(p => p.id === pageId)
  if (!page) throw new Error('追加导入的页面已不存在')
  const sourcePages = source.pages.filter(p => p.children.length)
  if (!sourcePages.length) throw new Error('文件没有可导入的图层')
  const empty = !Object.keys(target.nodes).length
  const sourceColor = source.colorManagement || defaultColorSettings()
  const targetColor = target.colorManagement || defaultColorSettings()
  if (!empty && (sourceColor.documentSpace !== targetColor.documentSpace ||
      sourceColor.referenceWhiteNits !== targetColor.referenceWhiteNits || sourceColor.peakLuminanceNits !== targetColor.peakLuminanceNits))
    throw new Error('两个文件的色彩空间不同，请先统一色彩设置，或将文件打开为新设计')
  if (empty) {
    target.colorManagement = cloneValue(source.colorManagement)
    target.rasterProfile = source.rasterProfile
    page.background = sourcePages[0].background
  } else if (source.colorManagement && !target.colorManagement) {
    target.colorManagement = cloneValue(source.colorManagement)
    target.rasterProfile = source.rasterProfile
  }
  target.schemaVersion = Math.max(target.schemaVersion, source.schemaVersion) as DesignDocument['schemaVersion']
  // Measure the destination while every node is still attached to a page.
  const existing = authoredRootBounds(target, page)
  const occupied = unionBounds(existing)
  let x = origin ? origin.x : existing.length ? occupied.x + occupied.width + 120 : 0
  const y = origin ? origin.y : existing.length ? occupied.y : 0
  const placements = new Map<string, { offset: { x: number; y: number }; width: number; height: number }>()
  for (const sourcePage of sourcePages) {
    const box = unionBounds(authoredRootBounds(source, sourcePage))
    const width = Math.max(1, box.width), height = Math.max(1, box.height)
    placements.set(sourcePage.id, { offset: { x: x - box.x, y: y - box.y }, width, height })
    x += width + 120
  }
  const sourcePageOf = new Map<string, string>()
  for (const sourcePage of sourcePages) {
    const pending = [...sourcePage.children]
    while (pending.length) {
      const id = pending.pop()!
      if (sourcePageOf.has(id)) continue
      sourcePageOf.set(id, sourcePage.id)
      const n = source.nodes[id]
      if (n) pending.push(...n.children)
    }
  }
  const roots = sourcePages.flatMap(p => p.children), nodes = Object.values(source.nodes)
  const includedIds = new Set(nodes.map(n => n.id))
  const semantics = captureClipboardSemantics(source, nodes, roots)
  // A canvas has one default prototype start; keep it when appending another
  // flow, while retaining every imported interaction and its local targets.
  if (target.prototype?.startNode && semantics.prototype) delete semantics.prototype.startNode
  const ids = new Map(nodes.map(n => [n.id, uid()]))
  const dependencies = importClipboardDependencies(target, source, clipboardDependencyNodes(nodes, semantics), ids)
  copyReferencedRasterAssets(target, source, nodes, [], semantics.animations)
  // An unstamped component template uses its source UUID as the semantic key.
  // Keep that key when its actual target node ID changes.
  const sourceKeys = new Set<string>()
  for (const definition of nodes) if (definition.component) {
    for (const [key, id] of templateMap(source, definition.id)) if (key === id) sourceKeys.add(id)
  }
  for (const original of nodes) {
    const n = cloneValue(original)
    remapReferences(n, dependencies.nodeIds, source, 'source')
    remapDesignDependencies(n, dependencies.designSystem)
    if (n.instanceOrigin) n.instanceOrigin.owner = ids.get(original.instanceOrigin!.owner)!
    n.id = ids.get(original.id)!
    if (sourceKeys.has(original.id)) n.componentKey = original.id
    n.children = n.children.map(id => ids.get(id)!)
    copySketchOrdinaryGroupBinding(source, original, target, n)
    const sourcePageId = sourcePageOf.get(original.id)
    remapCopiedConnector(n, source, includedIds, ids, sourcePageId ? placements.get(sourcePageId)?.offset : undefined)
    target.nodes[n.id] = n
  }
  // Figma's measured Hug boxes are keyed by authored text or instance owner.
  // Occurrence paths within an instance use stable component keys.
  const sourceLayouts = source.designSystem?.sketchContainers?.textSourceLayouts as
    Record<string, { format?: string; instances?: Record<string, { format?: string }> }> | undefined
  if (sourceLayouts) {
    const copied: Record<string, unknown> = {}
    for (const [oldId, entry] of Object.entries(sourceLayouts)) {
      const newId = ids.get(oldId)
      if (!newId) continue
      if (entry?.format === 'fig') copied[newId] = cloneValue(entry)
      else if (entry?.instances) {
        const instances = Object.fromEntries(Object.entries(entry.instances).filter(([, box]) => box?.format === 'fig'))
        if (Object.keys(instances).length) copied[newId] = { instances: cloneValue(instances) }
      }
    }
    if (Object.keys(copied).length) {
      const containers = (target.designSystem ??= emptySystem()).sketchContainers ??= {}
      containers.textSourceLayouts = { ...(containers.textSourceLayouts as Record<string, unknown> | undefined), ...copied }
    }
  }
  const groups: string[] = []
  // Apply behavior while roots still belong to the destination page, then put
  // them under static groups. No keyframe is offset or re-interpolated.
  const importedRoots = new Set<string>()
  for (const id of roots) {
    const local = ids.get(id)!
    page.children.push(local)
    importedRoots.add(local)
  }
  applyClipboardSemantics(target, source, roots, dependencies.nodeIds, dependencies.designSystem, semantics, pageId, 0)
  page.children = page.children.filter(id => !importedRoots.has(id))
  for (const sourcePage of sourcePages) {
    const { offset, width, height } = placements.get(sourcePage.id)!
    const group = node('group', offset.x, offset.y, width, height)
    group.name = (sourcePages.length === 1 ? source.name : `${source.name} · ${sourcePage.name}`).slice(0, 200)
    group.fills = []; group.strokes = []; group.effects = []; group.blend = 'pass-through'
    group.children = sourcePage.children.map(id => ids.get(id)!)
    page.children.push(group.id); target.nodes[group.id] = group; groups.push(group.id)
    if (source.reviews?.length) {
      target.reviews ??= []
      target.reviews.push(...source.reviews.filter(r => r.pageId === sourcePage.id).map(r => ({
        ...cloneValue(r), id: uid(), pageId, nodeId: r.nodeId ? ids.get(r.nodeId) : undefined,
        position: { x: r.position.x + group.transform[4], y: r.position.y + group.transform[5] },
        messages: r.messages.map(message => ({ ...message, id: uid() })),
      })))
    }
  }
  return groups
}
