import {
  defaultImageAdjust,
  defaultPatternTile,
  isIdentityImageAdjust,
  node as createNode,
  paint as createPaint,
  type Bounds,
  type DesignNode,
  type ImageAdjust,
  type Paint,
  type Point,
} from './model'
import type { Editor } from './engine'

export type ImageFillMode = 'fill' | 'fit' | 'crop' | 'tile'

export type CropHandle = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w' | 'move'

export const IMAGE_FILL_MODES: readonly { id: ImageFillMode; zh: string; en: string }[] = [
  { id: 'fill', zh: '填充', en: 'Fill' },
  { id: 'fit', zh: '适应', en: 'Fit' },
  { id: 'crop', zh: '裁剪', en: 'Crop' },
  { id: 'tile', zh: '平铺', en: 'Tile' },
]

export const IMAGE_ADJUST_FIELDS: readonly { key: keyof ImageAdjust; zh: string; en: string }[] = [
  { key: 'exposure', zh: '曝光', en: 'Exposure' },
  { key: 'contrast', zh: '对比度', en: 'Contrast' },
  { key: 'color', zh: '饱和度', en: 'Saturation' },
  { key: 'temperature', zh: '色温', en: 'Temperature' },
  { key: 'tint', zh: '色调', en: 'Tint' },
  { key: 'highlights', zh: '高光', en: 'Highlights' },
  { key: 'shadows', zh: '阴影', en: 'Shadows' },
]

/** Infer canonical 4-state image fill mode from an authored Paint. */
export function imageFillMode(p: Pick<Paint, 'fit' | 'tile' | 'transform'>, cropping = false): ImageFillMode {
  if (cropping) return 'crop'
  if (p.tile && p.tile.mode !== 'none') return 'tile'
  if (p.transform) return 'crop'
  if (p.fit === 'contain') return 'fit'
  return 'fill'
}

/** Return updated Paint when switching among Fill / Fit / Crop / Tile. */
export function applyImageFillMode(p: Paint, mode: ImageFillMode): Paint {
  if (mode === 'tile') {
    const { transform: _dropTransform, ...rest } = p
    return {
      ...rest,
      tile: p.tile && p.tile.mode !== 'none' ? p.tile : defaultPatternTile(),
    }
  }
  if (mode === 'crop') {
    const { tile: _dropTile, ...rest } = p
    return { ...rest }
  }
  const { tile: _dropTile, transform: _dropTransform, ...rest } = p
  return {
    ...rest,
    fit: mode === 'fit' ? 'contain' : 'cover',
  }
}

/** Update one image adjustment slider in percent [-100, 100]; removes identity object. */
export function updateImageAdjustField(
  current: ImageAdjust | undefined,
  key: keyof ImageAdjust,
  percent: number,
): ImageAdjust | undefined {
  const clamped = Math.max(-100, Math.min(100, Math.round(Number.isFinite(percent) ? percent : 0)))
  const next: ImageAdjust = { ...defaultImageAdjust(), ...current, [key]: clamped / 100 }
  return isIdentityImageAdjust(next) ? undefined : next
}

/** Resize or pan a node-local crop box clamped strictly inside [0, nodeWidth] × [0, nodeHeight]. */
export function resizeCropBounds(
  start: Bounds,
  handle: CropHandle,
  dx: number,
  dy: number,
  nodeWidth: number,
  nodeHeight: number,
  minSize = 4,
): Bounds {
  const nw = Math.max(minSize, nodeWidth)
  const nh = Math.max(minSize, nodeHeight)
  const minW = Math.min(minSize, nw)
  const minH = Math.min(minSize, nh)
  if (handle === 'move') {
    const w = Math.max(minW, Math.min(nw, start.width))
    const h = Math.max(minH, Math.min(nh, start.height))
    const x = Math.max(0, Math.min(nw - w, start.x + dx))
    const y = Math.max(0, Math.min(nh - h, start.y + dy))
    return { x, y, width: w, height: h }
  }
  let left = start.x
  let top = start.y
  let right = start.x + start.width
  let bottom = start.y + start.height
  if (handle.includes('w')) left = Math.max(0, Math.min(right - minW, left + dx))
  if (handle.includes('e')) right = Math.min(nw, Math.max(left + minW, right + dx))
  if (handle.includes('n')) top = Math.max(0, Math.min(bottom - minH, top + dy))
  if (handle.includes('s')) bottom = Math.min(nh, Math.max(top + minH, bottom + dy))
  return { x: left, y: top, width: right - left, height: bottom - top }
}

/** Interactive image crop shell session (never persisted into document or history). */
type Listener = () => void
const cropListeners = new Set<Listener>()
let activeCropTarget: { nodeId: string; paintId: string; session: number; docId: string; pageId: string } | null = null

function emitCrop() {
  for (const listener of [...cropListeners]) listener()
}

export function subscribeImageCrop(listener: Listener) {
  cropListeners.add(listener)
  return () => { cropListeners.delete(listener) }
}

export function imageCropSnapshot() {
  return activeCropTarget
}

export function requestImageCrop(editor: Editor, nodeId: string, paintId?: string): boolean {
  const n = editor.state.doc.nodes[nodeId]
  if (!n || n.locked || n.network) return false
  const fill = n.fills.find(f => f.kind === 'image' && f.visible && f.image && (paintId === undefined || f.id === paintId))
  if (!fill) return false
  activeCropTarget = {
    nodeId,
    paintId: fill.id,
    session: editor.sessionGeneration,
    docId: editor.state.doc.id,
    pageId: editor.state.page,
  }
  emitCrop()
  return true
}

export function closeImageCrop() {
  if (!activeCropTarget) return
  activeCropTarget = null
  emitCrop()
}

/** Multi-image batch placement shell session (⇧⌘K / Place Image). */
export type PlaceImageItem = { uri: string; width: number; height: number; name?: string }
export type PlaceImageState = {
  items: readonly PlaceImageItem[]
  total: number
  pickerGeneration: number
  session: number
  docId: string
  pageId: string
}

const placeListeners = new Set<Listener>()
let placeState: PlaceImageState = {
  items: [],
  total: 0,
  pickerGeneration: 0,
  session: -1,
  docId: '',
  pageId: '',
}

function emitPlace() {
  for (const listener of [...placeListeners]) listener()
}

export function subscribePlaceImage(listener: Listener) {
  placeListeners.add(listener)
  return () => { placeListeners.delete(listener) }
}

export function placeImageSnapshot(): PlaceImageState {
  return placeState
}

export function placeImagePickerGeneration() {
  return placeState.pickerGeneration
}

export function requestPlaceImagePicker() {
  placeState = { ...placeState, pickerGeneration: placeState.pickerGeneration + 1 }
  emitPlace()
}

export function enqueuePlaceImages(editor: Editor, items: PlaceImageItem[]) {
  if (!items.length || !items.every(item => !!item.uri && Number.isFinite(item.width) && item.width > 0 &&
    Number.isFinite(item.height) && item.height > 0)) return false
  closeImageCrop()
  placeState = {
    items: [...items],
    total: items.length,
    pickerGeneration: placeState.pickerGeneration,
    session: editor.sessionGeneration,
    docId: editor.state.doc.id,
    pageId: editor.state.page,
  }
  emitPlace()
  return true
}

export function consumeNextPlaceImage(expected = placeState): PlaceImageItem | null {
  if (expected !== placeState || !placeState.items.length) return null
  const [head, ...rest] = placeState.items
  placeState = rest.length
    ? { ...placeState, items: rest }
    : { ...placeState, items: [], total: 0 }
  emitPlace()
  return head
}

export function clearPlaceImageQueue() {
  if (!placeState.items.length && placeState.total === 0) return
  placeState = { ...placeState, items: [], total: 0 }
  emitPlace()
}

export function isPlaceQueueCurrent(editor: Editor, snapshot: PlaceImageState): boolean {
  return snapshot.items.length > 0 &&
    snapshot.session === editor.sessionGeneration &&
    snapshot.docId === editor.state.doc.id &&
    snapshot.pageId === editor.state.page
}

export function commitNextPlaceImage(editor: Editor, expected: PlaceImageState, place: (item: PlaceImageItem) => boolean): boolean {
  if (placeState !== expected || !isPlaceQueueCurrent(editor, expected) || editor.interactionActive || editor.state.busy) return false
  if (!place(expected.items[0])) return false
  consumeNextPlaceImage(expected)
  return true
}

const MAX_DEFAULT_PLACE_SIDE = 960
function defaultPlacementSize(item: PlaceImageItem): { width: number; height: number } {
  const maxSide = Math.max(item.width, item.height)
  if (maxSide <= MAX_DEFAULT_PLACE_SIDE) return { width: Math.round(item.width), height: Math.round(item.height) }
  const scale = MAX_DEFAULT_PLACE_SIDE / maxSide
  return {
    width: Math.max(1, Math.round(item.width * scale)),
    height: Math.max(1, Math.round(item.height * scale)),
  }
}

const FILLABLE_KINDS = new Set<DesignNode['kind']>(['rectangle', 'ellipse', 'polygon', 'star', 'vector', 'frame'])

export function canFillNodeWithPlacedImage(node: DesignNode | undefined): boolean {
  return !!node && !node.locked && node.visible && FILLABLE_KINDS.has(node.kind)
}

/** Place one queued image at a clicked world point (centered) atomically. */
export function placeImageAtPoint(editor: Editor, item: PlaceImageItem, point: Point): string | null {
  if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) return null
  const { width, height } = defaultPlacementSize(item)
  return placeImageInRect(editor, item, { x: point.x - width / 2, y: point.y - height / 2, width, height })
}

/** Place one queued image into an exact world rectangle atomically. */
export function placeImageInRect(editor: Editor, item: PlaceImageItem, rect: Bounds): string | null {
  if (![rect.x, rect.y, rect.width, rect.height].every(Number.isFinite) || rect.width < 1 || rect.height < 1) return null
  let createdId: string | null = null
  const pageId = editor.state.page
  const result = editor.change('置入图片', doc => {
    const page = doc.pages.find(p => p.id === pageId)
    if (!page) return
    const imageNode = createNode('rectangle', rect.x, rect.y, rect.width, rect.height)
    imageNode.name = item.name?.replace(/\.[^.]+$/, '') || '图片'
    imageNode.fills = [{ ...createPaint('#ffffff'), kind: 'image', image: item.uri, fit: 'cover' }]
    doc.nodes[imageNode.id] = imageNode
    page.children.push(imageNode.id)
    createdId = imageNode.id
  })
  if (result.status === 'committed' && createdId) {
    editor.select([createdId])
    return createdId
  }
  return null
}

/** Fill an existing unlocked shape/frame directly with a queued image atomically. */
export function fillNodeWithPlacedImage(editor: Editor, nodeId: string, item: PlaceImageItem): boolean {
  const existing = editor.state.doc.nodes[nodeId]
  if (!canFillNodeWithPlacedImage(existing)) return false
  const result = editor.change('置入图片到图层', doc => {
    const n = doc.nodes[nodeId]
    if (!canFillNodeWithPlacedImage(n)) return
    const nextPaint: Paint = { ...createPaint('#ffffff'), kind: 'image', image: item.uri, fit: 'cover' }
    const idx = n.fills.findIndex(f => f.kind === 'image' && f.visible)
    if (idx >= 0) n.fills[idx] = { ...n.fills[idx], ...nextPaint, id: n.fills[idx].id }
    else n.fills = [...n.fills, nextPaint]
  })
  if (result.status === 'committed') {
    editor.select([nodeId])
    return true
  }
  return false
}
