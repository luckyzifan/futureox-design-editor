import type { Editor } from './engine'
import { ExportOwner } from './export-ownership'
import { allParents, inverse, multiply, worldMatrix, type ParentMap } from './geometry'
import { node, paint, type DesignDocument, type Matrix } from './model'
import { commitPendingEdits } from './pending-edits'

const IMAGE_LIMIT = 12 * 1024 * 1024

export type BitmapFlattenBlock = 'none' | 'locked' | 'parent' | 'component' | 'hidden'

type BitmapPlan = { ids: string[]; parent: string; name: string }

function selectionLocked(doc: DesignDocument, ids: readonly string[], parents: ParentMap) {
  for (const selected of ids) {
    let id: string | undefined = selected
    while (id && doc.nodes[id]) {
      if (doc.nodes[id].locked) return true
      id = parents.get(id)
    }
  }
  return false
}

/** Sketch Layer > Flatten Selection to Bitmap replaces the selection with one
 * image of its composited pixels. Component sources stay editable. */
export function bitmapFlattenPlan(doc: DesignDocument, pageId: string, ids: readonly string[], parents: ParentMap = new Map()): BitmapPlan | BitmapFlattenBlock {
  if (!ids.length) return 'none'
  if (selectionLocked(doc, ids, parents)) return 'locked'
  if (ids.some(id => doc.nodes[id]?.component || doc.nodes[id]?.componentSet)) return 'component'
  const parent = parents.get(ids[0])
  if (!parent || ids.some(id => parents.get(id) !== parent)) return 'parent'
  const siblings = doc.nodes[parent]?.children || doc.pages.find(page => page.id === parent)?.children
  if (!siblings || !doc.pages.some(page => page.id === pageId)) return 'none'
  const ordered = [...ids].filter(id => doc.nodes[id]?.visible).sort((a, b) => siblings.indexOf(a) - siblings.indexOf(b))
  if (!ordered.length) return 'hidden'
  return { ids: ordered, parent, name: doc.nodes[ordered[ordered.length - 1]]?.name || 'Bitmap' }
}

export function canFlattenSelectionToBitmap(editor: Editor) {
  if (editor.state.busy || editor.interactionActive) return false
  const plan = bitmapFlattenPlan(editor.state.doc, editor.state.page, editor.topSelection(), editor.parentMap())
  return typeof plan !== 'string'
}

async function pngDataUrl(blob: Blob) {
  if (blob.size > IMAGE_LIMIT) throw new Error('拼合图像超过大小限制')
  const bytes = new Uint8Array(await blob.arrayBuffer())
  let binary = ''
  for (let index = 0; index < bytes.length; index += 32768)
    binary += String.fromCharCode(...bytes.subarray(index, index + 32768))
  return `data:image/png;base64,${btoa(binary)}`
}

function removeTree(doc: DesignDocument, id: string) {
  for (const child of [...(doc.nodes[id]?.children || [])]) removeTree(doc, child)
  delete doc.nodes[id]
}

/** One undo restores the layers. The pixels come from the existing CPU PNG export. */
export async function flattenSelectionToBitmap(editor: Editor) {
  if (editor.state.busy || editor.interactionActive || !commitPendingEdits(editor)) return false
  if (editor.state.busy || editor.interactionActive) return false
  const owner = new ExportOwner()
  owner.activate(editor)
  const request = owner.begin(editor, 'sketch-bitmap-flatten')
  if (!request) {
    owner.dispose()
    return false
  }
  editor.set({ busy: true, message: '正在拼合为图像…' })
  try {
    const parents = allParents(request.document)
    const chosen = new Set(request.selection)
    const tops = request.selection.filter(id => {
      for (let parent = parents.get(id); parent; parent = parents.get(parent)) if (chosen.has(parent)) return false
      return !!request.document.nodes[id]
    })
    const plan = bitmapFlattenPlan(request.document, request.page, tops, parents)
    if (typeof plan === 'string') {
      editor.notify(plan === 'locked' ? '选区或父级已锁定'
        : plan === 'parent' ? '拼合需要选择同一容器内的图层'
        : plan === 'component' ? '组件源不能拼合为图像'
        : plan === 'hidden' ? '没有可拼合的可见图层'
        : '没有可拼合为图像的图层')
      return false
    }
    const { exportImage, rasterExportBounds } = await import('./export')
    const target = { kind: 'selection' as const, nodeIds: plan.ids }
    const box = rasterExportBounds(request.document, request.page, target)
    if (![box.x, box.y, box.width, box.height].every(Number.isFinite) || box.width <= 0 || box.height <= 0)
      throw new Error('拼合没有产生图像')
    const asset = await exportImage(request.document, request.page, 'png', 1, undefined, request.signal, target)
    if (!request.isCurrent()) {
      editor.notify('拼合已取消：文档或选区已变化')
      return false
    }
    const href = await pngDataUrl(asset.blob)
    const local = multiply(inverse(worldMatrix(request.document, plan.parent, parents)), [1, 0, 0, 1, box.x, box.y] as Matrix)
    const layer = node('rectangle', box.x, box.y, box.width, box.height)
    layer.name = plan.name
    layer.transform = local
    layer.strokes = []
    layer.fills = [{ ...paint('#ffffff', 'image'), image: href, fit: 'stretch' }]
    const result = editor.change('拼合选中图像', draft => {
      const list = draft.nodes[plan.parent]?.children || draft.pages.find(page => page.id === plan.parent)?.children
      if (!list || plan.ids.some(id => !draft.nodes[id])) return
      const position = list.indexOf(plan.ids[plan.ids.length - 1])
      draft.nodes[layer.id] = layer
      list.splice(Math.max(position, 0), 0, layer.id)
      for (const id of plan.ids) {
        const at = list.indexOf(id)
        if (at >= 0) list.splice(at, 1)
        removeTree(draft, id)
      }
    }, [layer.id])
    return result.status === 'committed' && editor.state.doc.nodes[layer.id]?.fills[0]?.kind === 'image'
  } catch (error) {
    if (request.isCurrent()) editor.notify(error instanceof Error ? error.message : String(error))
    return false
  } finally {
    owner.dispose()
    editor.set({ busy: false })
  }
}
