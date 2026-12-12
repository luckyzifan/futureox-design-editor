import { pageOfNode } from './canvas-navigation'
import { editableNetwork } from './editable-network'
import type { Editor } from './engine'
import { bounds, inverse, multiply, worldMatrix } from './geometry'
import { interfacePreference } from './interface-preference'
import { activateDocumentFonts, kernelTextLayout } from './kernel/picking'
import { container, node, paint, uid, type DesignNode, type Matrix, type Network, type Paint, type Point } from './model'
import { pathNetwork } from './path-network'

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
  const asset = await exportImage(before, page, 'png', 2, colorOutput, undefined, target)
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

type OutlinePlan = { network: Network; width: number; height: number; transform: Matrix; fillColor?: string }

function outlineFill(base: Paint | undefined, color: string): Paint {
  const fill = paint(color)
  if (base) {
    fill.opacity = base.opacity
    fill.blend = base.blend
  }
  return fill
}

function applyOutlinePlan(target: DesignNode, plan: OutlinePlan) {
  target.kind = 'vector'
  target.network = plan.network
  target.width = plan.width
  target.height = plan.height
  target.transform = plan.transform
  if (plan.fillColor !== undefined) target.fills = [outlineFill(target.fills[0], plan.fillColor)]
  target.text = ''
  delete target.textStyle
  delete target.textRuns
  // A vector has no text baseline. Leaving the binding behind makes the kernel
  // reject the converted node as a text-on-path layer.
  delete target.textPath
  delete target.vectorGeometry
  delete target.arc
  delete target.cornerRadius
}

/** Rich text spans are already grouped by effective fill color. One vector
 * node can carry only one fill, so a multicolor run becomes several siblings
 * instead of flattening every glyph into the last override color. */
function textOutlinePlans(layer: DesignNode): OutlinePlan[] | null {
  const layout = kernelTextLayout(layer)
  const base = layer.fills.find(fill => fill.visible && fill.kind === 'solid')?.color
  const groups = new Map<string, { color?: string; explicit: boolean; paths: string[] }>()
  for (const span of layout.spans) {
    if (!span.path.trim()) continue
    const explicit = span.color !== undefined
    const color = span.color ?? base
    const key = `${explicit ? 'run' : 'base'}:${color?.toLowerCase() ?? ''}`
    const group = groups.get(key)
    if (group) group.paths.push(span.path)
    else groups.set(key, { color, explicit, paths: [span.path] })
  }
  if (!groups.size) return null
  const plans: OutlinePlan[] = []
  for (const group of groups.values()) {
    const rebased = rebaseNetwork(pathNetwork(group.paths.join(' ')))
    if (!rebased) continue
    const color = group.color
    plans.push({
      network: rebased.network,
      width: rebased.width,
      height: rebased.height,
      transform: multiply(layer.transform, [1, 0, 0, 1, rebased.offset.x, rebased.offset.y]),
      // The base fill may be a gradient or carry opacity. Keep it intact when
      // this segment inherits the layer fill and only replace it for explicit
      // run overrides.
      fillColor: color !== undefined && (group.explicit || color.toLowerCase() !== base?.toLowerCase()) ? color : undefined,
    })
  }
  return plans.length ? plans : null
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
  const parents = editor.parentMap(doc)
  const converted = new Map<string, OutlinePlan[]>()
  for (const layer of layers) {
    if (layer.kind === 'text') {
      const plans = textOutlinePlans(layer)
      if (plans) converted.set(layer.id, plans)
    } else if (layer.kind !== 'vector') {
      converted.set(layer.id, [{
        network: editableNetwork(layer),
        width: layer.width,
        height: layer.height,
        transform: [...layer.transform] as Matrix,
      }])
    }
  }
  if (!converted.size) return
  const extras = new Map<string, { id: string; node: DesignNode }[]>()
  for (const [id, plans] of converted) {
    if (plans.length < 2) continue
    const source = layers.find(layer => layer.id === id)
    if (!source) continue
    const siblings: { id: string; node: DesignNode }[] = []
    for (const plan of plans.slice(1)) {
      const extra = structuredClone(source)
      extra.id = uid()
      extra.name = `${source.name} ${siblings.length + 2}`
      applyOutlinePlan(extra, plan)
      siblings.push({ id: extra.id, node: extra })
    }
    extras.set(id, siblings)
  }
  const createdIds = [...extras.values()].flatMap(list => list.map(extra => extra.id))
  const nextSelection = [...ids, ...createdIds]
  editor.change('转换为轮廓', draft => {
    for (const [id, plans] of converted) {
      const target = draft.nodes[id]
      if (!target) continue
      applyOutlinePlan(target, plans[0])
      const siblings = extras.get(id)
      if (!siblings?.length) continue
      for (const extra of siblings) draft.nodes[extra.id] = extra.node
      const parentId = parents.get(id)
      const list = parentId
        ? draft.nodes[parentId]?.children ?? draft.pages.find(page => page.id === parentId)?.children
        : undefined
      if (!list) continue
      const at = list.indexOf(id)
      if (at >= 0) list.splice(at + 1, 0, ...siblings.map(extra => extra.id))
      else list.push(...siblings.map(extra => extra.id))
    }
  }, nextSelection, nextSelection)
}
