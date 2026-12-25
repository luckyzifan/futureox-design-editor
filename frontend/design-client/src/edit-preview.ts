import type { DesignDocument } from './model'
import { allParents, worldMatrix } from './geometry'
import { createProjectedSubsetDocument, hasSharedRoster, pagedDocument, patchProjectedRows, projectedChanges, projectedIds, projectedNode } from './immutable-document'
import { imageAdjustActive } from './kernel/gpu/image-adjust'

/** Canvas's support result belongs to one immutable published document/page. */
export type EditPreviewSupport = { document: DesignDocument; pageId: string; supported: boolean }

/** Only the existing vector presentation's supported subset can supply live
 * editing pixels. Exact GPU/CPU output remains authoritative after settling. */
export function supportsEditPreview(doc: DesignDocument, pageId?: string): boolean {
  // Scene uses SVG's sRGB paint/filter/blend semantics and does not implement
  // the managed float/HDR pipeline. Allow only SDR sRGB working-space documents
  // as transient interactive feedback (exact kernel frames stay authoritative);
  // wider/HDR spaces still fail closed and stay on their renderer.
  if (doc.colorManagement && (doc.colorManagement.documentSpace !== 'srgb' || doc.colorManagement.compositingSpace)) return false
  // Only the displayed page can affect this preview. Hidden ancestors also
  // hide their descendants; unrelated pages must not disable a local gesture.
  const nodes: DesignDocument['nodes'][string][] = []
  const seen = new Set<string>()
  const visit = (id: string) => {
    const n = projectedNode(doc, id)
    if (!n?.visible || seen.has(id)) return
    seen.add(id); nodes.push(n); n.children.forEach(visit)
  }
  for (const page of doc.pages) if (!pageId || page.id === pageId) page.children.forEach(visit)
  // Scene culls definitions to the viewport, so large pages still get live
  // editing feedback on CPU reference surfaces while exact frames render.
  // Keep the paint-semantics gate; node count alone must not disable preview.
  return nodes.every(n => !n.visible || (
    !['linear-burn', 'linear-dodge'].includes(n.blend) &&
    n.effects.every(e => !e.visible || (!e.gradientBlur && ['blur', 'gaussian-blur', 'shadow', 'inner-shadow', 'background-blur'].includes(e.kind))) &&
    [...n.fills, ...n.strokes.filter(s => s.visible).map(s => s.paint)].every(p => !p.visible || (
      ['solid', 'linear', 'radial', 'image'].includes(p.kind) &&
      !['linear-burn', 'linear-dodge'].includes(p.blend) &&
      // SVG Color has no color-managed adjustment or pattern-addressing
      // implementation. Keep the exact/retained pixels rather than dropping
      // authored parameters for the duration of a drag.
      (p.kind !== 'image' || (!imageAdjustActive(p.adjust) && (!p.tile || p.tile.mode === 'none') && !p.transform))
    ))
  ))
}

/** A retained SVG definition can translate or rotate without reconstructing the
 * React document. Backdrop effects embed world-space captures, and derived
 * layout or boolean geometry must keep the regular transactional preview. */
export function retainedSvgMove(document: DesignDocument, pageId: string, ids: readonly string[], support?: EditPreviewSupport) {
  if (ids.length !== 1) return null
  const supported = support?.document === document && support.pageId === pageId
    ? support.supported : supportsEditPreview(document, pageId)
  if (!supported) return null
  const id = ids[0], root = projectedNode(document, id)
  if (!root?.visible || root.mask || root.kind === 'slice') return null
  const parents = allParents(document)
  for (let at: string | undefined = id; at && at !== pageId; at = parents.get(at)) {
    const n = projectedNode(document, at)
    if (!n || n.booleanOperation || n.instance || n.instanceOrigin || n.component || n.componentSet ||
      (n.layout && n.layout.mode !== 'none') || Object.keys(n.bindings || {}).length || Object.keys(n.variableModes || {}).length) return null
  }
  // Only a backdrop INSIDE the moved subtree changes its world-to-local
  // capture transform. Stationary backdrops reference the retained visual
  // definition and follow it automatically (Scene keeps that capture source).
  // Rotation also stays off nodes whose SVG filter/fade depends on inverse(matrix).
  let rotatable = true
  const pending = [id], seen = new Set<string>()
  while (pending.length) {
    const at = pending.pop()
    if (!at || seen.has(at)) continue
    const n = projectedNode(document, at)
    if (!n?.visible) continue
    seen.add(at)
    if (n.effects.some(e => e.visible && ['background-blur', 'glass'].includes(e.kind))) return null
    if (n.sketchFade?.enabled || n.effects.some(e => e.visible &&
      (e.kind === 'shadow' || e.kind === 'inner-shadow') && ((e.x || 0) !== 0 || (e.y || 0) !== 0))) {
      rotatable = false
    }
    pending.push(...n.children)
  }
  const parentId = parents.get(id)
  return { id, source: document, matrix: worldMatrix(document, id, parents),
    parentMatrix: parentId ? worldMatrix(document, parentId, parents) : [1, 0, 0, 1, 0, 0] as const,
    rotatable }
}

/** Whether a direct-DOM retained SVG drag can keep moving `id` in its starting
 * parent and defer reparenting into `moveTarget.target` until pointer release
 * (which commits the exact reparented placement). Fails closed whenever either
 * parent clips, reflows layout, alters compositing/effects/masks, or belongs
 * to a component/instance/boolean container. */
export function canDeferRetainedMoveReparent(
  document: DesignDocument,
  pageId: string,
  id: string,
  moveTarget: { target: string; moving: readonly string[] } | undefined,
  parents: ReadonlyMap<string, string>,
  force = false,
): boolean {
  if (force || !moveTarget || moveTarget.moving.length !== 1 || moveTarget.moving[0] !== id) return false
  const transparentContainer = (containerId: string | undefined): boolean => {
    if (!containerId || containerId === pageId) return true
    const container = projectedNode(document, containerId)
    if (!container?.visible) return false
    if (container.kind !== 'section' && container.kind !== 'frame' && container.kind !== 'group') return false
    if (container.clip || container.mask || container.booleanOperation || container.opacity !== 1 ||
        !['normal', 'pass-through'].includes(container.blend) ||
        (container.layout && container.layout.mode !== 'none') ||
        container.instance || container.instanceOrigin || container.component || container.componentSet ||
        container.repeat || container.spatial || container.sketchFade ||
        container.effects.some(effect => effect.visible) ||
        Object.keys(container.bindings || {}).length || Object.keys(container.variableModes || {}).length) return false
    return !container.children.some(childId => {
      const child = projectedNode(document, childId)
      return !!child?.visible && !!child.mask
    })
  }
  return transparentContainer(parents.get(id)) && transparentContainer(moveTarget.target)
}

export function movePreviewPlan(document: DesignDocument, pageId: string, ids: readonly string[]) {
  if (ids.length !== 1) return null
  const id = ids[0], root = projectedNode(document, id), page = document.pages.find(p => p.id === pageId)
  if (!root || !page || root.mask || !root.visible || !['normal', 'pass-through'].includes(root.blend)) return null
  const parents = allParents(document)
  // A separated topmost subtree cannot cover siblings that should be above it.
  // Ancestor clips/effects/opacity and backdrop-dependent subtrees stay on the
  // full live scene; their compositing cannot be split into independent layers.
  for (let at = id; at !== pageId;) {
    const parentId = parents.get(at), parent = parentId ? projectedNode(document, parentId) : undefined
    const siblings = parent?.children || page.children
    if ([...siblings].reverse().find(child => projectedNode(document, child)?.visible) !== at) return null
    if (!parentId) return null
    if (parent && (parent.clip || parent.mask || parent.booleanOperation || parent.children.some(child => projectedNode(document, child)?.visible && projectedNode(document, child)?.mask) || parent.opacity !== 1 || parent.effects.some(e => e.visible) ||
      !['normal', 'pass-through'].includes(parent.blend))) return null
    at = parentId
  }
  const subtree: DesignDocument['nodes'] = {}
  const collect = (child: string): boolean => {
    const n = projectedNode(document, child)
    if (!['normal', 'pass-through'].includes(n.blend) || [...n.fills, ...n.strokes.map(s => s.paint)].some(p => p.visible && p.blend !== 'normal')) return false
    if (n.effects.some(e => e.visible && ['background-blur', 'glass'].includes(e.kind))) return false
    subtree[child] = n
    return n.children.every(collect)
  }
  if (!collect(id)) return null
  const matrix = worldMatrix(document, id, parents)
  subtree[id] = { ...root, transform: matrix }
  return { id, matrix, source: document,
    background: patchProjectedRows(document, [[id, { ...root, visible: false }]]),
    // Review pins live in the canvas overlay. Their anchors can be siblings or
    // pages outside the foreground subtree and must not enter spatial validation.
    // Prototype flows and animation tracks also reference pruned nodes; keeping
    // them made the isolated preview fail validation and crashed the workspace.
    foreground: createProjectedSubsetDocument(document, { reviews: undefined, prototype: undefined, animations: undefined, pages: [{ ...page, children: [id] }], nodes: subtree }),
  }
}

export function movePreviewOffset(plan: NonNullable<ReturnType<typeof movePreviewPlan>>, document: DesignDocument) {
  const source = plan.source, id = plan.id
  if (document.pages !== source.pages || document.fonts !== source.fonts || document.designSystem !== source.designSystem) return null
  const verifyOnlyTranslated = (key: string) => {
    if (key !== id) return false
    const old = projectedNode(source, key), node = projectedNode(document, key)
    if (!old || !node) return false
    if (Object.keys(node).some(k => k !== 'transform' && node[k as keyof typeof node] !== old[k as keyof typeof old])) return false
    if (node.transform.slice(0, 4).some((v, i) => v !== old.transform[i])) return false
    return true
  }
  if (hasSharedRoster(source, document)) {
    const changed = projectedChanges(source, document)
    if (!changed) return null
    for (const key of changed) if (!verifyOnlyTranslated(key)) return null
  } else if (pagedDocument(document) || pagedDocument(source)) {
    const docIds = projectedIds(document), srcIds = projectedIds(source)
    if (docIds.length !== srcIds.length) return null
    for (const key of docIds) {
      if (projectedNode(document, key) === projectedNode(source, key)) continue
      if (!verifyOnlyTranslated(key)) return null
    }
  } else {
    if (Object.keys(document.nodes).length !== Object.keys(source.nodes).length) return null
    for (const [key, node] of Object.entries(document.nodes)) {
      if (node === source.nodes[key]) continue
      if (!verifyOnlyTranslated(key)) return null
    }
  }
  const matrix = worldMatrix(document, id)
  return { x: matrix[4] - plan.matrix[4], y: matrix[5] - plan.matrix[5] }
}
