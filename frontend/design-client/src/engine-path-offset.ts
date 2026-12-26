import { clearPrimitiveVectorProperties } from './vector-geometry-bindings'
import { cloneValue } from './draft'
import { isProtectedPage } from './fig-document'
import { multiply, translate } from './geometry'
import { interfacePreference } from './interface-preference'
import { kernelPrepareVectorOffset } from './kernel/picking'
import { copyName, uid, type DesignDocument } from './model'
import { interactivePath } from './selection-hierarchy'
import { copySketchNodeMetadata } from './sketch-node-bindings'
import { withEditableCornerSource } from './vector-point-corners'

export type PathOffsetBakeOutcome =
  | { ok: true }
  | { ok: false; notice?: string }

const offsetLabels = {
  en: { label: 'Bake path offset', suffix: ' / Offset' },
  'zh-CN': { label: '烘焙路径偏移', suffix: ' / 偏移' },
} as const

function owningPageIdForOffset(doc: DesignDocument, nodeId: string, parents: ReadonlyMap<string, string>): string | undefined {
  let at: string | undefined = nodeId
  const seen = new Set<string>()
  while (at && !seen.has(at)) {
    seen.add(at)
    if (doc.pages.some(page => page.id === at)) return at
    at = parents.get(at)
  }
  return doc.pages.find(page => page.children.includes(nodeId))?.id
}

function hasValidOffsetSlotAncestry(doc: DesignDocument, nodeId: string, parents: ReadonlyMap<string, string>): boolean {
  let current = nodeId
  let parentId = parents.get(current)
  const seen = new Set<string>([current])
  while (parentId && doc.nodes[parentId]) {
    if (seen.has(parentId)) return false
    seen.add(parentId)
    const ancestor = doc.nodes[parentId]
    if (ancestor.instanceOrigin) {
      const slotOwnerId = ancestor.instanceOrigin.owner
      const slotOwner = doc.nodes[slotOwnerId]
      const spec = slotOwner?.instance
      const compSlots = spec ? doc.nodes[spec.componentId]?.component?.slots : undefined
      const inSlot = !!(spec?.slotContents && compSlots && Object.entries(spec.slotContents).some(
        ([slotId, roots]) => compSlots[slotId]?.targetKey === ancestor.instanceOrigin?.key && roots.includes(current),
      ))
      if (!inSlot) return false
      current = slotOwnerId
      parentId = parents.get(current)
      continue
    }
    if (ancestor.instance) return false
    current = parentId
    parentId = parents.get(current)
  }
  return true
}

export function executeBakePathOffset(
  context: {
    disposed: boolean
    readOnly?: boolean
    busy: boolean
    interactionActive: boolean
    doc: DesignDocument
    page: string
    selection: readonly string[]
    parentMap: (doc: DesignDocument) => ReadonlyMap<string, string>
    change: (label: string, fn: (draft: DesignDocument) => void, selection?: string[]) => { status: string }
    setSelectTool: () => void
  },
  id: string,
  offset: number,
  createNewLayer: boolean,
): PathOffsetBakeOutcome {
  const { doc, page, selection } = context
  if (context.disposed || context.readOnly || context.busy || context.interactionActive ||
      selection.length !== 1 || selection[0] !== id) return { ok: false }
  if (isProtectedPage(doc, page)) return { ok: false }
  if (!Number.isFinite(offset) || Math.abs(offset) > 10000) {
    return { ok: false, notice: '路径偏移距离无效' }
  }
  const source = doc.nodes[id], parents = context.parentMap(doc)
  const parent = parents.get(id)
  const ownerPage = owningPageIdForOffset(doc, id, parents)
  if (ownerPage && isProtectedPage(doc, ownerPage)) return { ok: false }
  if (!source || !parent || !interactivePath(doc, page, id, false, parents).length ||
      !hasValidOffsetSlotAncestry(doc, id, parents) ||
      source.instanceOrigin || source.instance || source.component || source.componentSet ||
      !['vector', 'rectangle', 'ellipse', 'polygon', 'star', 'line'].includes(source.kind)) {
    return { ok: false, notice: '请选择可偏移的矢量图层' }
  }
  const copy = offsetLabels[interfacePreference.getSnapshot().locale]
  try {
    if (!offset) {
      const result = context.change(copy.label, draft => { delete draft.nodes[id].pathOffset }, [id])
      if (result.status !== 'committed' && result.status !== 'unchanged') return { ok: false }
      context.setSelectTool()
      return { ok: true }
    }
    if (source.repeat ||
        createNewLayer && (source.mask || source.maskChain)) return { ok: false }
    const { bounds: box, geometry } = kernelPrepareVectorOffset(source, offset, 'round')
    const baked = cloneValue(source)
    clearPrimitiveVectorProperties(baked, { extent: true })
    // A horizontal or vertical line offsets to a zero-extent axis; the
    // document validator requires strictly positive frame extents.
    baked.width = Math.max(box.width, 1e-6)
    baked.height = Math.max(box.height, 1e-6)
    baked.transform = multiply(source.transform, translate(box.x, box.y))
    baked.vectorGeometry = withEditableCornerSource(geometry) // #5833 keep the contour point-editable
    delete baked.network
    if (createNewLayer) {
      baked.id = uid()
      baked.name = copyName(source.name, copy.suffix)
    }
    const result = context.change(copy.label, draft => {
      draft.nodes[baked.id] = baked
      if (createNewLayer) {
        copySketchNodeMetadata(doc, source, draft, baked)
        delete draft.nodes[id].pathOffset
        const parentNode = draft.nodes[parent]
        const children = parentNode?.children ?? draft.pages.find(item => item.id === parent)?.children
        if (!children || !children.includes(id)) throw new Error('原图层已移动')
        children.splice(children.indexOf(id) + 1, 0, baked.id)
        const origin = parentNode?.instanceOrigin
        if (origin) {
          const owner = draft.nodes[origin.owner]
          const spec = owner?.instance
          const compSlots = spec ? draft.nodes[spec.componentId]?.component?.slots : undefined
          if (!spec?.slotContents || !compSlots) throw new Error('插槽上下文无效')
          let synced = false
          for (const [slotId, roots] of Object.entries(spec.slotContents)) {
            if (compSlots[slotId]?.targetKey === origin.key && roots.includes(id)) {
              const nextRoots = [...roots]
              nextRoots.splice(nextRoots.indexOf(id) + 1, 0, baked.id)
              spec.slotContents[slotId] = nextRoots
              synced = true
              break
            }
          }
          if (!synced) throw new Error('插槽内容归属无效')
        }
      }
    }, [baked.id])
    if (result.status !== 'committed') return { ok: false }
    context.setSelectTool()
    return { ok: true }
  } catch (error) {
    return { ok: false, notice: error instanceof Error ? error.message : String(error) }
  }
}
