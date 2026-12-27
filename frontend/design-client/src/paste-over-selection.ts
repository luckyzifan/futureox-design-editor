import { assertDocumentStructure } from './document-capacity'
import { cloneValue, produceDraft } from './draft'
import { isProtectedPage } from './fig-document'
import { container, defaultSizing, node, uid, validateDocument, validateStructure, type DesignDocument, type DesignNode } from './model'
import { allParents, apply, bounds, boxPoints, tryInverse, multiply, unionBounds, worldMatrix } from './geometry'
import { selectionLocalBounds } from './canvas-view'
import { canReparentRoots } from './layer-drop'
import { interactivePath } from './selection-hierarchy'
import { activateDocumentFonts, prepareDocumentForEditing } from './kernel/picking'
import { applyClipboardSemantics, captureClipboardSemantics, clipboardDependencyNodes, dropCrossPageClipboardTargets, pruneClipboardTargets } from './clipboard-semantics'
import { importClipboardDependencies, importDefinitions, insertInstance, remapReferences, stripCopiedComponentKeys } from './components'
import { absoluteSizing, clearGridPlacement, clearNonLayoutSizing, relativeSizingForParent } from './layout-sizing'
import type { Editor } from './engine'
import { interfacePreference } from './interface-preference'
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

const messagesByLocale = {
  'zh-CN': {
    readonlyPage: '不能向只读外部库页、内部隐藏页或辅助页覆盖粘贴',
    emptySelection: '请选择覆盖粘贴的目标图层',
    tooMany: `一次覆盖粘贴最多支持 ${MAX_TARGETS} 个目标`,
    invalidSelection: '粘贴目标包含隐藏、锁定或无效图层',
    instance: '不能向组件实例内部粘贴新结构',
    invalidDestination: '无法将所选内容粘贴到目标容器中（存在组件循环或容器不支持该图层类型）',
    tooLarge: `覆盖粘贴展开内容超过 ${Math.round(MAX_BYTES / 1024 / 1024)} MiB，请减少目标或剪贴板内容`,
    invalidPacket: '不支持的图层剪贴板',
    invalidRoot: '剪贴板根图层无效',
    mask: '覆盖粘贴独立蒙版会改变目标容器的蒙版范围；请先将蒙版与内容编组后复制',
    externalTarget: '所选图层的原型指向选区外目标，请一并选择目标后再复制；原图层已保留',
    pageMissing: '粘贴页面不存在',
    singular: '目标容器的变换不可逆，无法覆盖粘贴',
    command: '覆盖粘贴',
    wrapper: '动画变换',
    properties: '覆盖粘贴需要图层、图片或文字内容，不支持属性剪贴板',
    emptyClipboard: '剪贴板中没有可覆盖粘贴的图层；请先复制内容',
    stale: '读取剪贴板期间设计已变化，请重新粘贴',
  },
  en: {
    readonlyPage: 'Cannot paste over layers on a read-only library, hidden internal or auxiliary page.',
    emptySelection: 'Select the layers to paste over.',
    tooMany: `Select at most ${MAX_TARGETS} layers to paste over.`,
    invalidSelection: 'The selection contains hidden, locked or invalid layers.',
    instance: 'Cannot paste a new structure inside a component instance.',
    invalidDestination: 'Cannot paste the clipboard contents into the selected destination container.',
    tooLarge: `Pasted content exceeds ${Math.round(MAX_BYTES / 1024 / 1024)} MiB. Copy or select fewer layers.`,
    invalidPacket: 'Unsupported layer clipboard data.',
    invalidRoot: 'Invalid clipboard root layer.',
    mask: 'Group the mask with its contents before copying to preserve the destination mask range.',
    externalTarget: 'Select and copy the prototype destinations together with their source layers.',
    pageMissing: 'The destination page no longer exists.',
    singular: 'Cannot invert the destination transform to paste over this selection.',
    command: 'Paste Over Selection',
    wrapper: 'Animation Transform',
    properties: 'Copy layers, an image or text to paste over a selection. Layer properties alone cannot be pasted here.',
    emptyClipboard: 'Copy layers before pasting over a selection.',
    stale: 'The design changed while reading the clipboard. Paste again.',
  },
}

export function pasteOverMessages() {
  return messagesByLocale[interfacePreference.getSnapshot().locale]
}

function pasteError(message: string, code = 'invalid_input') {
  return Object.assign(new Error(message), { code })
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

export function planPasteOverSelection(before: DesignDocument, pageId: string, selection: readonly string[], serialized: string, profile: ShortcutProfile, editor?: Editor) {
  try { return buildPlan(before, pageId, selection, serialized, profile, editor) }
  finally { activateDocumentFonts(before) }
}
function buildPlan(before: DesignDocument, pageId: string, selection: readonly string[], serialized: string, _profile: ShortcutProfile, editor?: Editor) {
  const messages = pasteOverMessages()
  if (isProtectedPage(before, pageId)) throw pasteError(messages.readonlyPage)
  const parents = allParents(before), unique = [...new Set(selection)]
  if (!unique.length) throw pasteError(messages.emptySelection)
  if (unique.length > MAX_TARGETS) throw pasteError(messages.tooMany)
  const paths = new Map<string, string[]>()
  for (const id of unique) {
    const path = interactivePath(before, pageId, id, false, parents)
    if (!path.length) throw pasteError(messages.invalidSelection)
    if (isInheritedInstanceSublayer(before, id, parents)) throw pasteError(messages.instance)
    paths.set(id, path)
  }
  const uniqueSet = new Set(unique)
  const targets = unique.filter(id => !paths.get(id)!.slice(0, -1).some(parent => uniqueSet.has(parent)))
  // Figma paste-over expands to every outer selected target, as Sketch does.
  const bytes = utf8ByteLength(serialized)
  if (bytes * targets.length > MAX_BYTES) throw pasteError(messages.tooLarge)
  // The OS packet intentionally omits links to uncopied layers. Only the
  // editor that exported this exact packet can recover the original graph.
  const session = editor?.state.doc === before ? editor.matchingSessionGraph(serialized) : undefined
  const internal = !!session
  const invalidPacket = () => pasteError(messages.invalidPacket)
  let source: DesignDocument, roots: string[]
  if (session) {
    source = session.document
    roots = session.roots
  } else {
    let value
    try { value = JSON.parse(serialized) } catch { throw invalidPacket() }
    if (value?.format !== 'forma-nodes' || value.version !== 1 || !Array.isArray(value.roots) || !value.roots.length || value.roots.some((id: unknown) => typeof id !== 'string')) throw invalidPacket()
    try { source = prepareDocumentForEditing(value.document) } catch { throw invalidPacket() }
    roots = [...new Set(value.roots as string[])]
    if (roots.some(id => !source.nodes[id] || !source.pages.some(page => page.children.includes(id)))) throw pasteError(messages.invalidRoot)
  }
  const nodes = session?.nodes ?? source.nodes
  if (roots.some(id => !nodes[id])) throw pasteError(messages.invalidRoot)
  if (roots.some(id => nodes[id].mask)) throw pasteError(messages.mask)
  const copied: DesignNode[] = [], masters: DesignNode[] = []
  const definitionChildren = new Set<string>()
  const visit = (id: string, definition: boolean) => {
    const n = nodes[id]
    if (definition) definitionChildren.add(id)
    else copied.push(n)
    for (const child of n.children) visit(child, definition)
  }
  for (const root of roots) {
    const n = nodes[root]
    if (n.component) {
      masters.push(n)
      for (const child of n.children) visit(child, true)
    } else visit(root, false)
  }
  const includedIds = new Set([...copied, ...masters].map(n => n.id))
  assertDocumentStructure(Object.keys(before.nodes).length + (includedIds.size + definitionChildren.size) * targets.length, before.pages.length)
  // Definition children are regenerated by the kernel. Exclude their tracks,
  // events and references, including nested else-if and override actions.
  const semantics = captureClipboardSemantics(source, [...copied, ...masters], roots,
    { external: source.id !== before.id, rejectExternalTargets: false })
  pruneClipboardTargets(semantics, definitionChildren)
  if (internal) dropCrossPageClipboardTargets(semantics, before, pageId)
  else if (semantics.retainedTargets.size) throw pasteError(messages.externalTarget)
  const inserted: string[] = []
  const planned = produceDraft(before, draft => {
    const d = draft as DesignDocument, page = d.pages.find(page => page.id === pageId)
    if (!page) throw pasteError(messages.pageMissing)
    d.schemaVersion = Math.max(d.schemaVersion, source.schemaVersion) as DesignDocument['schemaVersion']
    const definitions = new Map(masters.map(n => [n.id, importDefinitions(d, source, n.id)]))
    for (const [targetIndex, target] of targets.entries()) {
      const ids = new Map<string, string>(copied.map(n => [n.id, uid()]))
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
      // Existing instances still point to their definitions. Only after those
      // references are mapped do prototype and motion targets use the new ids.
      for (const [root, definition] of definitions) {
        const id = insertInstance(d, definition, pageId, { x: 0, y: 0 })
        d.nodes[id].transform = cloneValue(nodes[root].transform)
        ids.set(root, id)
        dependencies.nodeIds.set(root, id)
      }
      page.children.push(...roots.filter(root => !definitions.has(root)).map(id => ids.get(id)!))
      const keepStartNode = targetIndex === 0 && !before.prototype?.startNode
      const targetSemantics = keepStartNode || !semantics.prototype?.startNode
        ? semantics
        : { ...semantics, prototype: { ...(semantics.prototype.flows?.length ? { flows: semantics.prototype.flows } : {}), interactions: semantics.prototype.interactions } }
      const semanticRoots = applyClipboardSemantics(d, source, roots, dependencies.nodeIds, dependencies.designSystem,
        targetSemantics, pageId, 0, {
          internal, wrapAnimatedRoots: true, wrapMotionRoots: true,
          wrapperLabel: messages.wrapper,
        })
      const output = roots.map(root => semanticRoots.get(root)!)
      const targetNode = before.nodes[target]
      const draftParents = allParents(d)
      let pasteIntoFrame = _profile === 'figma-like' &&
        (targetNode.kind === 'frame' || targetNode.kind === 'section') && !targetNode.instance && !targetNode.instanceOrigin &&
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
          throw pasteError(messages.invalidDestination)
        }
      }
      const parent = before.nodes[destination]
      const basis = parent ? tryInverse(worldMatrix(before, destination, parents)) : [1, 0, 0, 1, 0, 0] as const
      if (!basis) throw pasteError(messages.singular, 'non_invertible_transform')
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
      if (copied.length) {
        // The destination parent may be rotated or scaled: the local placement
        // translation `dx/dy` is a pure world translation through that parent.
        const parentWorld = parent ? worldMatrix(before, destination, parents) : [1, 0, 0, 1, 0, 0] as const
        const worldDelta = {
          x: parentWorld[0] * dx + parentWorld[2] * dy,
          y: parentWorld[1] * dx + parentWorld[3] * dy,
        }
        for (const original of copied) {
          const n = d.nodes[ids.get(original.id)!]
          if (n) remapCopiedConnector(n, source, includedIds, ids, worldDelta)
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
