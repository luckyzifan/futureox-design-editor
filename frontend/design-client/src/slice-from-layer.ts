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
import { apply, bounds, boxPoints, allParents, worldMatrix, type ParentMap } from './geometry'
import { isEffectivelyLocked } from './layer-lock'
import { container, defaultLayerExportSetting, node as createNode, uid, type DesignDocument, type DesignNode } from './model'
import { commitPendingEdits } from './pending-edits'
import { breakOpenPageMaskChain, hasOpenSiblingMaskChain } from './shape-creation'

/** Slices cannot live inside component instances or component sets. */
export function slicePlacementBlocked(
  doc: DesignDocument,
  nodeId: string,
  parents: ParentMap = allParents(doc),
): boolean {
  for (let at: string | undefined = nodeId; at && doc.nodes[at]; at = parents.get(at)) {
    const current = doc.nodes[at]
    if (at === nodeId ? !!current.instanceOrigin : !!(current.instance || current.instanceOrigin)) return true
    if (current.componentSet) return true
  }
  return false
}

/** Create one slice wrapping the given layer, copying its export presets. */
export function createSliceFromLayer(editor: Editor, nodeId: string): string | undefined {
  if (editor.state.busy || editor.interactionActive || !commitPendingEdits(editor)) return
  let sliceId = ''
  const currentDoc = editor.state.doc
  if (!currentDoc.nodes[nodeId] || slicePlacementBlocked(currentDoc, nodeId, editor.parentMap(currentDoc))) return
  const result = editor.change('创建切片', draft => {
    const current = draft.nodes[nodeId]
    if (!current || isEffectivelyLocked(draft, current.id, editor.parentMap(draft))) return
    const parents = editor.parentMap(draft)
    const parentId = parents.get(current.id)
    const parentNode = parentId ? draft.nodes[parentId] : undefined
    if (parentNode?.componentSet || parentNode?.instance || parentNode?.instanceOrigin) return
    let slice: DesignNode
    if (parentNode && container(parentNode) && (!parentNode.layout || parentNode.layout.mode === 'none')) {
      const box = selectionParentBounds(draft, current.id)
      slice = createNode('slice', box.x, box.y, Math.max(1, box.width), Math.max(1, box.height))
      const at = parentNode.children.indexOf(current.id)
      let insertAt = at < 0 ? parentNode.children.length : at + 1
      if (hasOpenSiblingMaskChain(draft, parentNode.children.slice(0, insertAt))) {
        while (insertAt < parentNode.children.length) {
          const next = draft.nodes[parentNode.children[insertAt]]
          if (!next || (next.mask && (next.maskType === 'shape' || next.visible || !!next.sketchFade?.enabled)) ||
              next.maskChain === 'break') break
          insertAt++
        }
      }
      parentNode.children.splice(insertAt, 0, slice.id)
      breakOpenPageMaskChain(draft, parentNode.children, slice)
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
