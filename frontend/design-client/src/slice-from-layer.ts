import { selectionLocalBounds, selectionParentBounds } from './canvas-view'
import type { Editor } from './engine'
import {
  readLayerExportOptions,
  readSketchExportAffixMode,
  readSketchExportSize,
  setLayerExportOptions,
  setSketchExportAffixMode,
  setSketchExportSize,
  sketchTrimsExport,
  setSketchExportTrim,
} from './export-metadata'
import { isProtectedPage, pageDivider } from './fig-document'
import { apply, bounds, boxPoints, allParents, multiply, worldMatrix, type ParentMap } from './geometry'
import { isEffectivelyLocked } from './layer-lock'
import { container, defaultLayerExportSetting, identity, node as createNode, uid, type DesignDocument, type DesignNode } from './model'
import { commitPendingEdits } from './pending-edits'
import { breakOpenPageMaskChain, hasOpenSiblingMaskChain } from './shape-creation'

function owningPageId(doc: DesignDocument, nodeId: string, parents: ParentMap): string | undefined {
  let at: string | undefined = nodeId
  const seen = new Set<string>()
  while (at) {
    if (seen.has(at)) return undefined
    seen.add(at)
    const parent = parents.get(at)
    if (!parent) break
    at = parent
  }
  return at && doc.pages.some(page => page.id === at) ? at : undefined
}

function isOwnedSlotRoot(doc: DesignDocument, childId: string, hostNode: DesignNode | undefined): boolean {
  const origin = hostNode?.instanceOrigin
  if (!origin || doc.nodes[childId]?.instanceOrigin) return false
  const spec = doc.nodes[origin.owner]?.instance
  if (!spec?.slotContents) return false
  const componentSlots = doc.nodes[spec.componentId]?.component?.slots
  for (const [slotId, roots] of Object.entries(spec.slotContents)) {
    if (componentSlots?.[slotId]?.targetKey === origin.key && roots.includes(childId)) return true
  }
  return false
}

function canHostSlice(node: DesignNode): boolean {
  return (
    container(node) &&
    !node.booleanOperation &&
    (!node.layout || node.layout.mode === 'none') &&
    !node.componentSet &&
    !node.instance &&
    !node.instanceOrigin
  )
}

/** Slices cannot be created from existing slices or live inside component
 * instances (except user-authored slotContents trees), component sets, or
 * protected/divider/orphan pages. */
export function slicePlacementBlocked(
  doc: DesignDocument,
  nodeId: string,
  parents: ParentMap = allParents(doc),
): boolean {
  const target = doc.nodes[nodeId]
  if (!target || target.kind === 'slice') return true
  const pageId = owningPageId(doc, nodeId, parents)
  if (!pageId) return true
  const page = doc.pages.find(entry => entry.id === pageId)
  if (!page || isProtectedPage(doc, pageId) || (page as { internalOnly?: unknown }).internalOnly === true || pageDivider(page)) {
    return true
  }
  const seen = new Set<string>()
  let at: string | undefined = nodeId
  let childId: string | undefined
  while (at && doc.nodes[at]) {
    if (seen.has(at)) return true
    seen.add(at)
    const current = doc.nodes[at]
    if (current.componentSet) return true
    if (at === nodeId) {
      if (current.instanceOrigin) return true
    } else if (current.instanceOrigin) {
      if (childId && isOwnedSlotRoot(doc, childId, current)) {
        const ownerId = current.instanceOrigin.owner
        let cursor: string | undefined = parents.get(at)
        let reachedOwner = false
        while (cursor && doc.nodes[cursor]) {
          if (seen.has(cursor)) return true
          seen.add(cursor)
          if (doc.nodes[cursor].componentSet) return true
          if (cursor === ownerId) {
            reachedOwner = true
            break
          }
          cursor = parents.get(cursor)
        }
        if (!reachedOwner) return true
        childId = ownerId
        at = parents.get(ownerId)
        continue
      }
      return true
    } else if (current.instance) {
      return true
    }
    childId = at
    at = parents.get(at)
  }
  return false
}

/** Create one slice wrapping the given layer, copying its export presets. */
export function createSliceFromLayer(editor: Editor, nodeId: string): string | undefined {
  if (editor.readOnly || editor.state.busy || editor.interactionActive || !commitPendingEdits(editor)) return
  let sliceId = ''
  const currentDoc = editor.state.doc
  const currentParents = editor.parentMap(currentDoc)
  if (!currentDoc.nodes[nodeId] ||
      currentDoc.nodes[nodeId].kind === 'slice' ||
      owningPageId(currentDoc, nodeId, currentParents) !== editor.state.page ||
      slicePlacementBlocked(currentDoc, nodeId, currentParents)) return
  const result = editor.change('创建切片', draft => {
    const current = draft.nodes[nodeId]
    const parents = editor.parentMap(draft)
    if (!current ||
        current.kind === 'slice' ||
        owningPageId(draft, current.id, parents) !== editor.state.page ||
        slicePlacementBlocked(draft, current.id, parents) ||
        isEffectivelyLocked(draft, current.id, parents)) return
    const parentId = parents.get(current.id)
    const parentNode = parentId ? draft.nodes[parentId] : undefined
    const inSlotHost = !!parentNode && isOwnedSlotRoot(draft, current.id, parentNode)
    if (parentNode && !inSlotHost && (parentNode.componentSet || parentNode.instance || parentNode.instanceOrigin)) return
    let anchorId = current.id
    let cursorId = parentId
    let hostNode: DesignNode | undefined
    const chain: string[] = [current.id]
    const seen = new Set<string>([current.id])
    while (cursorId && draft.nodes[cursorId]) {
      if (seen.has(cursorId)) break
      seen.add(cursorId)
      const candidate = draft.nodes[cursorId]
      if (canHostSlice(candidate)) {
        hostNode = candidate
        break
      }
      anchorId = cursorId
      chain.push(cursorId)
      cursorId = parents.get(cursorId)
    }
    let slice: DesignNode
    if (hostNode) {
      let box
      if (hostNode.id === parentId) {
        box = selectionParentBounds(draft, current.id)
      } else {
        let matrix = identity()
        for (let i = chain.length - 1; i >= 0; i--) {
          matrix = multiply(matrix, draft.nodes[chain[i]].transform)
        }
        box = bounds(boxPoints(selectionLocalBounds(draft, current.id)).map(point => apply(matrix, point)))
      }
      slice = createNode('slice', box.x, box.y, Math.max(1, box.width), Math.max(1, box.height))
      const at = hostNode.children.indexOf(anchorId)
      let insertAt = at < 0 ? hostNode.children.length : at + 1
      if (hasOpenSiblingMaskChain(draft, hostNode.children.slice(0, insertAt))) {
        while (insertAt < hostNode.children.length) {
          const next = draft.nodes[hostNode.children[insertAt]]
          if (!next || (next.mask && (next.maskType === 'shape' || next.visible || !!next.sketchFade?.enabled)) ||
              next.maskChain === 'break') break
          insertAt++
        }
      }
      hostNode.children.splice(insertAt, 0, slice.id)
      breakOpenPageMaskChain(draft, hostNode.children, slice)
    } else {
      const matrix = worldMatrix(draft, current.id, parents)
      const box = bounds(boxPoints(selectionLocalBounds(draft, current.id)).map(point => apply(matrix, point)))
      slice = createNode('slice', box.x, box.y, Math.max(1, box.width), Math.max(1, box.height))
      const page = draft.pages.find(entry => entry.id === editor.state.page)
      if (!page) return
      page.children.push(slice.id)
      breakOpenPageMaskChain(draft, page.children, slice)
    }
    slice.name = current.name
    slice.exportSettings = current.exportSettings?.length
      ? current.exportSettings.map(item => ({ ...item, id: uid() }))
      : [defaultLayerExportSetting()]
    draft.nodes[slice.id] = slice
    if (sketchTrimsExport(draft, current)) setSketchExportTrim(draft, slice, true)
    if (current.exportSettings?.length) {
      slice.exportSettings.forEach((_, i) => {
        const size = readSketchExportSize(draft, current, i)
        if (size.unit !== 'x') setSketchExportSize(draft, slice, i, size)
        if (readSketchExportAffixMode(draft, current, i) === 'prefix') setSketchExportAffixMode(draft, slice, i, 'prefix')
        setLayerExportOptions(draft, slice, i, readLayerExportOptions(draft, current, i))
      })
    }
    if (draft.schemaVersion < 10) draft.schemaVersion = 10
    sliceId = slice.id
  })
  if (result.status === 'committed' && sliceId) {
    editor.select([sliceId])
    return sliceId
  }
  return undefined
}
