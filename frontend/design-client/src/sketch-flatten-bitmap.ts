import { pageOfNode } from './canvas-navigation'
import { editableNetwork } from './editable-network'
import type { Editor } from './engine'
import { bounds, inverse, multiply, worldMatrix } from './geometry'
import { interfacePreference } from './interface-preference'
import { activateDocumentFonts, kernelSvgPaths, kernelTextLayout } from './kernel/picking'
import { container, node, paint, type DesignNode, type Matrix, type Network, type Point } from './model'
import { pathNetwork } from './path-network'
import { sketchLayerPreference } from './sketch-layer-preference'

function hasLockedAncestorOrSelf(editor: Editor): boolean {
  const { doc, selection } = editor.state
  const parents = editor.parentMap(doc)
  for (const selected of selection) {
    let id: string | undefined = selected
    while (id && doc.nodes[id]) {
      if (doc.nodes[id].locked) return true
      id = parents.get(id)
    }
  }
  return false
}

/** Sketch Layer > Flatten Selection to Bitmap: rasterizes 1..64 unlocked,
 * visible sibling layers on the active page into a single bitmap image layer. */
export function canFlattenSelectionToBitmap(editor: Editor): boolean {
  if (editor.state.busy || editor.interactionActive || hasLockedAncestorOrSelf(editor)) return false
  const ids = editor.topSelection()
  if (!ids.length || ids.length > 64) return false
  const { doc, page } = editor.state
  const parents = editor.parentMap(doc)
  const parentId = parents.get(ids[0])
  if (!parentId || ids.some(id => parents.get(id) !== parentId)) return false
  const parent = doc.nodes[parentId]
  if (parent && (parent.locked || parent.booleanOperation || parent.instance || parent.instanceOrigin)) return false
  return ids.every(id => {
    const layer = doc.nodes[id]
    return !!layer && layer.visible && layer.kind !== 'slice' &&
      !layer.component && !layer.componentSet && !layer.instanceOrigin &&
      pageOfNode(doc, id) === page
  })
}

async function blobToPngDataUrl(blob: Blob): Promise<string> {
  if (blob.size > 24 * 1024 * 1024) throw new Error('位图尺寸超过上限，请使用导出功能')
  const bytes = new Uint8Array(await blob.arrayBuffer())
  let binary = ''
  for (let index = 0; index < bytes.length; index += 32768) {
    binary += String.fromCharCode(...bytes.subarray(index, index + 32768))
  }
  return `data:image/png;base64,${btoa(binary)}`
}

export async function flattenSelectionToBitmap(editor: Editor): Promise<boolean> {
  if (!canFlattenSelectionToBitmap(editor)) return false
  const before = editor.state.doc
  const epoch = editor.sessionGeneration
  const version = editor.state.version
  const page = editor.state.page
  const selectionKey = editor.state.selection.join('\n')
  const parents = editor.parentMap(before)
  const ids = editor.topSelection()
  const parentId = parents.get(ids[0])!
  const siblings = before.nodes[parentId]?.children ?? before.pages.find(item => item.id === page)?.children
  if (!siblings) return false
  const ordered = [...ids].sort((a, b) => siblings.indexOf(a) - siblings.indexOf(b))
  const current = () =>
    editor.state.doc === before &&
    editor.sessionGeneration === epoch &&
    editor.state.version === version &&
    editor.state.page === page &&
    editor.state.selection.join('\n') === selectionKey &&
    !editor.state.busy &&
    !editor.interactionActive

  const { exportImage, rasterExportBounds } = await import('./export')
  if (!current()) return false
  const target = { kind: 'selection' as const, nodeIds: ordered }
  const box = rasterExportBounds(before, page, target, 'png')
  const colorOutput = before.colorManagement
    ? { space: before.colorManagement.documentSpace, toneMap: 'none' as const }
    : undefined
  const asset = await exportImage(before, page, 'png', sketchLayerPreference.getSnapshot().flattenBitmapScale, colorOutput, undefined, target)
  const image = await blobToPngDataUrl(asset.blob)
  if (!current()) return false

  const locale = interfacePreference.getSnapshot().locale
  const bitmap = node('rectangle', 0, 0, Math.max(1, box.width), Math.max(1, box.height))
  bitmap.name = ordered.length === 1
    ? before.nodes[ordered[0]].name
    : locale === 'en' ? 'Bitmap' : '位图'
  bitmap.fills = [{ ...paint('#ffffff'), kind: 'image', image, fit: 'stretch' }]
  bitmap.strokes = []
  const parentMatrix: Matrix = parentId === page
    ? [1, 0, 0, 1, 0, 0]
    : worldMatrix(before, parentId, parents)
  bitmap.transform = multiply(inverse(parentMatrix), [1, 0, 0, 1, box.x, box.y])

  const result = editor.change('拼合选中图像', draft => {
    const list = draft.nodes[parentId]?.children ?? draft.pages.find(item => item.id === page)!.children
    const slot = Math.min(...ordered.map(id => list.indexOf(id)).filter(index => index >= 0))
    const removeSubtree = (id: string) => {
      for (const child of draft.nodes[id]?.children ?? []) removeSubtree(child)
      delete draft.nodes[id]
    }
    draft.nodes[bitmap.id] = bitmap
    const safeSlot = Number.isFinite(slot) ? slot : list.length
    if (parentId === page) {
      const hadBreak = ordered.some(id => draft.nodes[id]?.maskChain === 'break')
      let openMaskBefore = false
      for (let i = 0; i < safeSlot; i++) {
        const sibling = draft.nodes[list[i]]
        if (!sibling) continue
        if (sibling.maskChain === 'break') openMaskBefore = false
        if (sibling.mask) openMaskBefore = true
      }
      if (hadBreak || openMaskBefore) bitmap.maskChain = 'break'
    }
    list.splice(safeSlot, 0, bitmap.id)
    for (const id of ordered) {
      const at = list.indexOf(id)
      if (at >= 0) list.splice(at, 1)
      removeSubtree(id)
    }
  }, [bitmap.id])
  return result.status === 'committed'
}

function rebaseNetwork(network: Network): { network: Network; offset: Point; width: number; height: number } | null {
  const points: Point[] = [
    ...network.vertices,
    ...network.edges.flatMap(edge => [edge.c1, edge.c2].filter((point): point is Point => point !== undefined)),
  ]
  if (!points.length) return null
  const box = bounds(points)
  const shift = (point: Point): Point => ({ x: point.x - box.x, y: point.y - box.y })
  return {
    offset: { x: box.x, y: box.y },
    width: Math.max(0.01, box.width),
    height: Math.max(0.01, box.height),
    network: {
      ...network,
      vertices: network.vertices.map(vertex => ({ ...vertex, ...shift(vertex) })),
      edges: network.edges.map(edge => ({
        ...edge,
        ...(edge.c1 ? { c1: shift(edge.c1) } : {}),
        ...(edge.c2 ? { c2: shift(edge.c2) } : {}),
      })),
    },
  }
}

function canOutlineSingleInSketch(layer: DesignNode | undefined): boolean {
  if (!layer || container(layer) || layer.kind === 'slice' || layer.instanceOrigin) return false
  if (layer.strokes.some(stroke => stroke.visible && stroke.width > 0) && layer.kind !== 'text') return true
  if (layer.kind === 'text') return layer.text.trim().length > 0
  return layer.kind !== 'vector'
}

/** Sketch Layer/Text > Convert to Outlines (⌥⌘O): outlines stroked paths via the
 * geometry kernel, converts text layers to glyph Bezier vectors, and converts
 * primitive shapes to editable Bezier networks. */
export function canSketchConvertToOutlines(editor: Editor): boolean {
  if (editor.state.busy || editor.interactionActive || hasLockedAncestorOrSelf(editor)) return false
  const ids = editor.topSelection()
  if (!ids.length) return false
  const { doc } = editor.state
  const parents = editor.parentMap(doc)
  if (ids.some(id => !parents.get(id))) return false
  return ids.every(id => canOutlineSingleInSketch(doc.nodes[id]))
}

export async function sketchConvertToOutlines(editor: Editor): Promise<void> {
  if (!canSketchConvertToOutlines(editor)) return
  const { doc } = editor.state
  const ids = editor.topSelection()
  const layers = ids.map(id => doc.nodes[id]).filter(Boolean)
  if (layers.every(layer => layer.kind !== 'text') &&
      layers.some(layer => layer.strokes.some(stroke => stroke.visible && stroke.width > 0))) {
    await editor.geometry('outline')
    return
  }
  activateDocumentFonts(doc)
  const converted = new Map<string, { network: Network; width: number; height: number; transform: Matrix; fillColor?: string }>()
  for (const layer of layers) {
    if (layer.kind === 'text') {
      const layout = kernelTextLayout(layer)
      const pathData = layout.spans.map(span => span.path).filter(Boolean).join(' ') || kernelSvgPaths(layer)?.fill || ''
      if (!pathData.trim()) continue
      const rebased = rebaseNetwork(pathNetwork(pathData))
      if (!rebased) continue
      const runColors = [...new Set(layout.spans.map(span => span.color).filter((color): color is string => !!color))]
      converted.set(layer.id, {
        network: rebased.network,
        width: rebased.width,
        height: rebased.height,
        transform: multiply(layer.transform, [1, 0, 0, 1, rebased.offset.x, rebased.offset.y]),
        fillColor: runColors.length === 1 ? runColors[0] : undefined,
      })
    } else if (layer.kind !== 'vector') {
      converted.set(layer.id, {
        network: editableNetwork(layer),
        width: layer.width,
        height: layer.height,
        transform: [...layer.transform] as Matrix,
      })
    }
  }
  if (!converted.size) return
  editor.update(ids, draft => {
    const plan = converted.get(draft.id)
    if (!plan) return
    draft.kind = 'vector'
    draft.network = plan.network
    draft.width = plan.width
    draft.height = plan.height
    draft.transform = plan.transform
    if (plan.fillColor && draft.fills.length) draft.fills = [{ ...draft.fills[0], kind: 'solid', color: plan.fillColor, visible: true }]
    draft.text = ''
    delete draft.textStyle
    delete draft.textRuns
    delete draft.vectorGeometry
    delete draft.arc
    delete draft.cornerRadius
  }, '转换为轮廓')
}
