import { assertFdAppendSupported } from './fd-extensions'
import { isProtectedPage, protectedPageIds } from './fig-document'
import { copySketchOrdinaryGroupBinding } from './sketch-node-bindings'
import { cloneValue } from './draft'
import { equalValue } from './document-patch'
import { defaultColorSettings } from './color'
import { node, uid, type Bounds, type DesignDocument, type DesignNode, type Page, type LocalReview } from './model'
import { scene, unionBounds } from './geometry'
import { importClipboardDependencies, remapReferences } from './components'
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

/**
 * A whole-document append imports local reusable catalogs, not only the
 * dependencies of selected nodes. Plan before touching the destination so a
 * capacity error cannot leave a partially imported catalog.
 */
function planLocalCatalogs(target: DesignDocument, source: DesignDocument) {
  const incoming = source.designSystem
  const categories = [...(target.designSystem?.annotationCategories ?? [])]
  const categoryIds = new Map<string, string>()
  for (const category of incoming?.annotationCategories ?? []) {
    const same = categories.find(item => item.id === category.id)
    const match = same && equalValue(same, category) ? same :
      categories.find(item => item.label === category.label && item.color === category.color)
    if (match) { categoryIds.set(category.id, match.id); continue }
    const id = same ? uid() : category.id
    categories.push({ ...cloneValue(category), id }); categoryIds.set(category.id, id)
  }
  const motion = new Map(Object.entries(target.designSystem?.motionTextStyles ?? {}))
  for (const [id, style] of Object.entries(incoming?.motionTextStyles ?? {})) {
    if (equalValue(motion.get(id), style) || [...motion.values()].some(existing => equalValue(existing, style))) continue
    motion.set(motion.has(id) ? uid() : id, cloneValue(style))
  }
  if (categories.length > 200 && categories.length > (target.designSystem?.annotationCategories?.length ?? 0))
    throw new Error('标注分类数量超限')
  if (motion.size > 64 && motion.size > Object.keys(target.designSystem?.motionTextStyles ?? {}).length)
    throw new Error('文字动画样式数量超限')
  return {
    categories: incoming?.annotationCategories?.length ? categories : undefined,
    motion: Object.keys(incoming?.motionTextStyles ?? {}).length ? Object.fromEntries(motion) : undefined,
    reviewCategory(category: LocalReview['category']) {
      return typeof category === 'object' && category ? { ...category, id: categoryIds.get(category.id) ?? category.id } : category
    },
  }
}

function collectUnstampedTemplateIds(source: DesignDocument, nodes: readonly DesignNode[]): Set<string> {
  const unstamped = new Set<string>()
  const visited = new Set<string>()
  for (const definition of nodes) {
    if (!definition.component || definition.instanceOrigin) continue
    if (!definition.componentKey) unstamped.add(definition.id)
    const stack: Array<{ id: string; depth: number }> = definition.children.map(id => ({ id, depth: 1 }))
    while (stack.length) {
      const next = stack.pop()
      if (!next || next.depth > 64 || visited.has(next.id)) continue
      visited.add(next.id)
      const child = source.nodes[next.id]
      if (!child || child.instanceOrigin) continue
      if (!child.componentKey) unstamped.add(child.id)
      if (!child.instance) {
        for (const grand of child.children) stack.push({ id: grand, depth: next.depth + 1 })
      }
    }
  }
  return unstamped
}

/** One atomic append. A static group per source page keeps authored coordinates,
 * clips and animation keyframes intact, and makes each import easy to move.
 * `origin` places the first group at an explicit world point (canvas drops). */
export function appendDocument(target: DesignDocument, source: DesignDocument, pageId: string, origin?: { x: number; y: number }) {
  assertFdAppendSupported(source)
  const page = target.pages.find(p => p.id === pageId)
  if (!page) throw new Error('追加导入的页面已不存在')
  if (isProtectedPage(target, pageId)) throw new Error('不能向受保护或只读页面追加导入图层')
  const hiddenSourcePages = protectedPageIds(source)
  const sourcePages = source.pages.filter(p => !hiddenSourcePages.has(p.id) && p.children.length)
  if (!sourcePages.length) throw new Error('文件没有可导入的图层')
  const localCatalogs = planLocalCatalogs(target, source)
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
  const roots = sourcePages.flatMap(p => p.children)
  const nodes = [...sourcePageOf.keys()]
    .map(id => source.nodes[id])
    .filter((entry): entry is DesignNode => entry !== undefined)
  const includedIds = new Set(nodes.map(n => n.id))
  const semantics = captureClipboardSemantics(source, nodes, roots)
  // A canvas has one default prototype start; keep it when appending another
  // flow, while retaining every imported interaction and its local targets.
  if (target.prototype?.startNode && semantics.prototype) delete semantics.prototype.startNode
  const ids = new Map(nodes.map(n => [n.id, uid()]))
  const pageModeScopes: DesignNode[] = []
  for (const sourcePage of sourcePages) {
    if (sourcePage.variableModes && Object.keys(sourcePage.variableModes).length) {
      const scope = node('group')
      scope.fills = []
      scope.variableModes = cloneValue(sourcePage.variableModes)
      pageModeScopes.push(scope)
    }
  }
  const dependencies = importClipboardDependencies(
    target,
    source,
    [...clipboardDependencyNodes(nodes, semantics), ...pageModeScopes],
    ids,
  )
  if (localCatalogs.categories !== undefined || localCatalogs.motion !== undefined) {
    const system = target.designSystem ??= emptySystem()
    if (localCatalogs.categories !== undefined) system.annotationCategories = localCatalogs.categories
    if (localCatalogs.motion !== undefined) system.motionTextStyles = localCatalogs.motion
  }
  copyReferencedRasterAssets(target, source, nodes, [], semantics.animations)
  // An unstamped component template uses its source UUID as the semantic key.
  // Keep that key when its actual target node ID changes without overwriting
  // an explicit componentKey already present on the template node.
  const sourceKeys = collectUnstampedTemplateIds(source, nodes)
  for (const original of nodes) {
    const n = cloneValue(original)
    remapReferences(n, dependencies.nodeIds, source, 'source')
    remapDesignDependencies(n, dependencies.designSystem)
    if (n.instanceOrigin) n.instanceOrigin.owner = ids.get(original.instanceOrigin!.owner)!
    n.id = ids.get(original.id)!
    if (sourceKeys.has(original.id) && !n.componentKey) n.componentKey = original.id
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
  applyClipboardSemantics(target, source, roots, dependencies.nodeIds, dependencies.designSystem, semantics, pageId, 0, { templateKeyPolicy: 'source' })
  page.children = page.children.filter(id => !importedRoots.has(id))
  for (const sourcePage of sourcePages) {
    const { offset, width, height } = placements.get(sourcePage.id)!
    const group = node('group', offset.x, offset.y, width, height)
    group.name = (sourcePages.length === 1 ? source.name : `${source.name} · ${sourcePage.name}`).slice(0, 200)
    group.fills = []; group.strokes = []; group.effects = []; group.blend = 'pass-through'
    if (sourcePage.variableModes && Object.keys(sourcePage.variableModes).length) {
      group.variableModes = Object.fromEntries(
        Object.entries(sourcePage.variableModes).map(([colId, mode]) => [
          dependencies.designSystem.collections.get(colId) || colId,
          mode,
        ]),
      )
      if (target.schemaVersion < 6) target.schemaVersion = 6
    }
    group.children = sourcePage.children.map(id => ids.get(id)!)
    page.children.push(group.id); target.nodes[group.id] = group; groups.push(group.id)
    if (source.reviews?.length) {
      target.reviews ??= []
      target.reviews.push(...source.reviews.filter(r => r.pageId === sourcePage.id).map(r => {
        const mappedNodeId = r.nodeId ? ids.get(r.nodeId) : undefined
        return {
          ...cloneValue(r), id: uid(), pageId, nodeId: mappedNodeId,
          ...(r.category !== undefined ? { category: localCatalogs.reviewCategory(r.category) } : {}),
          position: mappedNodeId
            ? { x: r.position.x, y: r.position.y }
            : { x: r.position.x + group.transform[4], y: r.position.y + group.transform[5] },
          messages: r.messages.map(message => ({ ...message, id: uid() })),
        }
      }))
    }
  }
  return groups
}
