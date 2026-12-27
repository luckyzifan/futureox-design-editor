import {
  defaultImageAdjust,
  defaultPatternTile,
  isIdentityImageAdjust,
  node as createNode,
  paint as createPaint,
  type Bounds,
  type DesignDocument,
  type DesignNode,
  type ImageAdjust,
  type Matrix,
  type Paint,
  type Point,
} from './model'
import { cloneValue } from './draft'
import type { CommittedEditReceipt, Editor } from './engine'
import { canvasDropFrame } from './canvas-drop'
import { apply, inverse, worldMatrix, type ParentMap } from './geometry'
import { isEffectivelyLocked } from './layer-lock'
import { unbindNodePropertiesWhere } from './node-bindings'
import { createProtectedNodeScope, isProtectedPage, protectedNodeReason } from './protected-node'
import { detachSharedStyleFieldInDraft } from './shared-style-apply'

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

type CenteredImageLinear = {
  a: number; b: number; c: number; d: number
  sx: number; sy: number; det: number
  diagonal: boolean; antiDiagonal: boolean
}

function centeredImageLinear(m: Paint['transform'] | undefined): CenteredImageLinear | undefined {
  if (!m || m.length !== 6 || !m.every(Number.isFinite)) return
  const [a, b, c, d, e, f] = m
  const diagonal = Math.abs(b) < 1e-4 && Math.abs(c) < 1e-4
  const antiDiagonal = Math.abs(a) < 1e-4 && Math.abs(d) < 1e-4
  if (!diagonal && !antiDiagonal) return
  const cx = a * 0.5 + c * 0.5 + e
  const cy = b * 0.5 + d * 0.5 + f
  if (Math.abs(cx - 0.5) > 1e-3 || Math.abs(cy - 0.5) > 1e-3) return
  const sx = Math.hypot(a, b), sy = Math.hypot(c, d)
  if (!(sx > 1e-6) || !(sy > 1e-6)) return
  return { a, b, c, d, sx, sy, det: a * d - b * c, diagonal, antiDiagonal }
}

function hasUnitImageAxis(linear: CenteredImageLinear): boolean {
  return Math.abs(linear.sx - 1) < 1e-3 || Math.abs(linear.sy - 1) < 1e-3
}

function hasContainedUnitAxis(linear: CenteredImageLinear): boolean {
  return (Math.abs(linear.sx - 1) < 1e-3 && linear.sy <= 1 + 1e-3) ||
    (Math.abs(linear.sy - 1) < 1e-3 && linear.sx <= 1 + 1e-3)
}

/** Detect a centered 90°/180°/270° rotation or mirror transform (as produced
 * by Rotate 90° / Flip on an uncropped Fill/Fit image) so it does not falsely
 * downgrade the image fill mode to Crop or trap flipped images in Crop mode.
 * Zoomed crops and positive single-axis enlargements remain Crop (#7464). */
export function isPureRotatedImageTransform(m: Paint['transform'] | undefined): boolean {
  const linear = centeredImageLinear(m)
  if (!linear) return false
  if (linear.antiDiagonal || linear.a < 0 || linear.d < 0) return hasUnitImageAxis(linear)
  // An unrotated Fit placement keeps one normalized axis at 1 while the other
  // stays contained (<=1); positive single-axis enlargement is a crop/stretch.
  return hasContainedUnitAxis(linear)
}

function cleanMatrixZero(value: number): number {
  return Math.abs(value) < 1e-12 ? 0 : value
}

/** Recalculate a centered quarter-turn / 180° / reflection transform to the
 * exact uniform Fill (`cover`) or Fit (`contain`) scale semantics while keeping
 * its orientation. Upright non-flipped transforms drop the explicit matrix so
 * native `fit` takes over cleanly (#7464). */
function reorientedImageTransform(m: Paint['transform'] | undefined, mode: 'fill' | 'fit'): Matrix | undefined {
  const linear = centeredImageLinear(m)
  if (!linear) return undefined
  if (!(linear.antiDiagonal || linear.a < 0 || linear.d < 0)) return undefined
  if (!hasUnitImageAxis(linear)) return undefined
  const scale = mode === 'fit'
    ? 1 / Math.max(linear.sx, linear.sy)
    : 1 / Math.min(linear.sx, linear.sy)
  if (Math.abs(scale - 1) < 1e-12 && m) return [...m] as Matrix
  const a = cleanMatrixZero(linear.a * scale)
  const b = cleanMatrixZero(linear.b * scale)
  const c = cleanMatrixZero(linear.c * scale)
  const d = cleanMatrixZero(linear.d * scale)
  const e = cleanMatrixZero(0.5 - 0.5 * (a + c))
  const f = cleanMatrixZero(0.5 - 0.5 * (b + d))
  const next: Matrix = [a, b, c, d, e, f]
  return next.every(Number.isFinite) ? next : undefined
}

/** Infer canonical 4-state image fill mode from an authored Paint.
 * Stretch is Sketch's extra placement and is not one of the four modes. */
export function imageFillMode(p: Pick<Paint, 'fit' | 'tile' | 'transform'>, cropping = false): ImageFillMode | 'stretch' {
  if (cropping) return 'crop'
  if (p.tile && p.tile.mode !== 'none') return 'tile'
  if (p.transform && !isPureRotatedImageTransform(p.transform)) return 'crop'
  if (p.fit === 'contain') return 'fit'
  if (p.fit === 'stretch') return 'stretch'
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
  const { tile: _dropTile, transform, ...rest } = p
  const orientation = reorientedImageTransform(transform, mode)
  return {
    ...rest,
    ...(orientation ? { transform: orientation } : {}),
    fit: mode === 'fit' ? 'contain' : 'cover',
  }
}

/** Replace the image payload while preserving Fit/Tile/Crop placement and all
 * authored adjustments; video-only fields are dropped for a still image. */
export function replaceImageFill(paint: Paint, imageUri: string): Paint {
  const { video: _video, videoSettings: _videoSettings, ...rest } = paint
  return { ...rest, kind: 'image', image: imageUri, fit: paint.fit ?? 'cover' }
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
  const nw = Number.isFinite(nodeWidth) ? Math.max(0, nodeWidth) : 0
  const nh = Number.isFinite(nodeHeight) ? Math.max(0, nodeHeight) : 0
  const safeMin = Number.isFinite(minSize) ? Math.max(0, minSize) : 4
  const minW = Math.min(safeMin, nw)
  const minH = Math.min(safeMin, nh)
  if (![start.x, start.y, start.width, start.height, dx, dy, nodeWidth, nodeHeight, minSize].every(Number.isFinite)) {
    const width = Number.isFinite(start.width) ? Math.max(minW, Math.min(nw, start.width)) : nw
    const height = Number.isFinite(start.height) ? Math.max(minH, Math.min(nh, start.height)) : nh
    const x = Number.isFinite(start.x) ? Math.max(0, Math.min(nw - width, start.x)) : 0
    const y = Number.isFinite(start.y) ? Math.max(0, Math.min(nh - height, start.y)) : 0
    return { x, y, width, height }
  }
  if (handle === 'move') {
    const w = Math.max(minW, Math.min(nw, start.width))
    const h = Math.max(minH, Math.min(nh, start.height))
    const x = Math.max(0, Math.min(nw - w, start.x + dx))
    const y = Math.max(0, Math.min(nh - h, start.y + dy))
    return { x, y, width: w, height: h }
  }
  let left = Math.max(0, Math.min(nw, start.x))
  let top = Math.max(0, Math.min(nh, start.y))
  let right = Math.max(left, Math.min(nw, start.x + start.width))
  let bottom = Math.max(top, Math.min(nh, start.y + start.height))
  if (handle.includes('w')) left = Math.max(0, Math.min(right - minW, left + dx))
  if (handle.includes('e')) right = Math.min(nw, Math.max(left + minW, right + dx))
  if (handle.includes('n')) top = Math.max(0, Math.min(bottom - minH, top + dy))
  if (handle.includes('s')) bottom = Math.min(nh, Math.max(top + minH, bottom + dy))
  if (right - left < minW) {
    if (handle.includes('w') && !handle.includes('e')) left = Math.max(0, right - minW)
    else right = Math.min(nw, left + minW)
    if (right - left < minW) left = Math.max(0, right - minW)
  }
  if (bottom - top < minH) {
    if (handle.includes('n') && !handle.includes('s')) top = Math.max(0, bottom - minH)
    else bottom = Math.min(nh, top + minH)
    if (bottom - top < minH) top = Math.max(0, bottom - minH)
  }
  return { x: left, y: top, width: right - left, height: bottom - top }
}

/** Interactive image crop shell session (never persisted into document or history). */
type Listener = () => void
const cropListeners = new Set<Listener>()
let activeCropTarget: { nodeId: string; paintId: string; session: number; docId: string; pageId: string } | null = null
let cropEditorUnsub: (() => void) | null = null
let cropLastSelection: readonly string[] = []

function detachCropEditor() {
  cropEditorUnsub?.()
  cropEditorUnsub = null
  cropLastSelection = []
}

function sameSelection(a: readonly string[], b: readonly string[]) {
  return a.length === b.length && a.every((id, index) => id === b[index])
}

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

function isCropBlocked(doc: DesignDocument, pageId: string, nodeId: string, parents: ParentMap): boolean {
  if (isProtectedPage(doc, pageId)) return true
  const scope = createProtectedNodeScope(doc, parents)
  if (protectedNodeReason(doc, nodeId, scope) !== null) return true
  return isEffectivelyLocked(doc, nodeId, parents)
}

export function requestImageCrop(editor: Editor, nodeId: string, paintId?: string): boolean {
  const doc = editor.state.doc
  const n = doc.nodes[nodeId]
  // Image fills crop in node-local space; vector networks are equally valid
  // fill hosts once the fill itself is an image.
  if (!n || editor.readOnly || isCropBlocked(doc, editor.state.page, nodeId, editor.parentMap(doc))) return false
  const fill = n.fills.find(f => f.kind === 'image' && f.visible && f.image && (paintId === undefined || f.id === paintId))
  if (!fill) return false
  if (!activeCropTarget || activeCropTarget.nodeId !== nodeId || activeCropTarget.paintId !== fill.id) {
    cropCommittedReceipts = []
  }
  rememberCropBaseline(nodeId, fill)
  activeCropTarget = {
    nodeId,
    paintId: fill.id,
    session: editor.sessionGeneration,
    docId: doc.id,
    pageId: editor.state.page,
  }
  detachCropEditor()
  cropLastSelection = editor.state.selection
  cropEditorUnsub = editor.subscribe(() => {
    const target = activeCropTarget
    if (!target) { detachCropEditor(); return }
    const s = editor.state
    const node = s.doc.nodes[target.nodeId]
    const validTarget = target.session === editor.sessionGeneration &&
      target.docId === s.doc.id &&
      target.pageId === s.page &&
      !editor.readOnly &&
      !!node && !isCropBlocked(s.doc, s.page, target.nodeId, editor.parentMap(s.doc)) &&
      node.fills.some(f => f.id === target.paintId && f.kind === 'image' && f.visible && !!f.image)
    const selectionChanged = !sameSelection(s.selection, cropLastSelection)
    const targetSelected = s.selection.length === 1 && s.selection[0] === target.nodeId
    if (targetSelected) cropLastSelection = s.selection
    if (!validTarget || (selectionChanged && !targetSelected)) {
      releaseImageCropSession(editor)
    }
  })
  emitCrop()
  return true
}

export function closeImageCrop() {
  cropCommittedReceipts = []
  cropBaseline = null
  detachCropEditor()
  if (!activeCropTarget) return
  activeCropTarget = null
  emitCrop()
}

/** True while Fill-mode Crop holds one history transaction. */
let cropEditOwned = false
let cropEditBaseDoc: DesignDocument | null = null
let cropCommittedReceipts: CommittedEditReceipt[] = []
type CropBaseline = { nodeId: string; paintId: string; fit: Paint['fit']; transform?: Matrix; tile?: Paint['tile'] }
let cropBaseline: CropBaseline | null = null

function rememberCropBaseline(nodeId: string, fill: Paint) {
  if (cropBaseline?.nodeId === nodeId && cropBaseline.paintId === fill.id) return
  cropBaseline = {
    nodeId,
    paintId: fill.id,
    fit: fill.fit,
    transform: fill.transform ? [...fill.transform] as Matrix : undefined,
    tile: fill.tile ? { ...fill.tile } : undefined,
  }
}

function fillMatchesBaseline(fill: Paint, baseline: CropBaseline) {
  const transformSame = baseline.transform ? sameTransform(fill.transform, baseline.transform) : !fill.transform
  const tileSame = (baseline.tile?.mode && baseline.tile.mode !== 'none')
    ? fill.tile?.mode === baseline.tile.mode
    : !fill.tile || fill.tile.mode === 'none'
  return fill.fit === baseline.fit && transformSame && tileSame
}

export function imageCropEditOwned() {
  return cropEditOwned
}

function releaseStaleCropEdit(editor: Editor) {
  if (cropEditOwned && !editor.interactionActive) {
    cropEditOwned = false
    cropEditBaseDoc = null
  }
}

/** Open the crop transaction for the current drag. Pointer release commits it. */
export function beginImageCropEdit(editor: Editor): boolean {
  releaseStaleCropEdit(editor)
  if (cropEditOwned) return editor.interactionActive
  if (editor.interactionActive || editor.state.busy) return false
  const baseDoc = editor.state.doc
  editor.begin('裁剪图片')
  cropEditOwned = editor.interactionActive
  cropEditBaseDoc = cropEditOwned ? baseDoc : null
  return cropEditOwned
}

function sameTransform(a: Matrix | undefined, b: Matrix) {
  return !!a && a.length === b.length && a.every((value, index) => value === b[index])
}

/** Live-update one image fill's transform. The node frame stays unchanged. */
export function previewImageCrop(editor: Editor, nodeId: string, paintId: string, transform: Matrix): boolean {
  if (!transform.every(Number.isFinite)) return false
  const preDoc = editor.state.doc
  const preNode = preDoc.nodes[nodeId]
  if (!preNode || editor.readOnly || isCropBlocked(preDoc, editor.state.page, nodeId, editor.parentMap(preDoc))) return false
  const preFill = preNode.fills.find(fill => fill.id === paintId && fill.kind === 'image' && fill.visible && fill.image)
  if (!preFill) return false
  if (!preFill.tile && sameTransform(preFill.transform, transform)) return true
  const wasOwned = cropEditOwned
  if (!beginImageCropEdit(editor)) return false
  const baseDoc = cropEditBaseDoc ?? editor.state.doc
  const currentDoc = editor.state.doc
  const node = currentDoc.nodes[nodeId]
  const baseNode = baseDoc.nodes[nodeId] ?? node
  if (!node || editor.readOnly || isCropBlocked(currentDoc, editor.state.page, nodeId, editor.parentMap(currentDoc))) {
    if (!wasOwned) cancelImageCropEdit(editor)
    return false
  }
  const current = node.fills.find(fill => fill.id === paintId && fill.kind === 'image' && fill.visible && fill.image)
  if (!current) {
    if (!wasOwned) cancelImageCropEdit(editor)
    return false
  }
  if (!current.tile && sameTransform(current.transform, transform)) {
    if (!wasOwned) cancelImageCropEdit(editor)
    return true
  }
  let found = false
  const fills = node.fills.map(fill => {
    if (fill.id !== paintId || fill.kind !== 'image' || !fill.visible || !fill.image) return fill
    found = true
    const next: Paint = { ...fill, transform: [...transform] as Matrix }
    delete next.tile
    return next
  })
  if (!found) {
    if (!wasOwned) cancelImageCropEdit(editor)
    return false
  }
  const patches: Record<string, Partial<DesignNode>> = { [nodeId]: { fills } }
  if (baseNode?.styleRefs?.fills) {
    const detachedNode = cloneValue(baseNode)
    const ownerId = detachedNode.instanceOrigin?.owner ?? (detachedNode.instance && !detachedNode.instanceOrigin ? detachedNode.id : undefined)
    const detachedDoc: DesignDocument = {
      ...baseDoc,
      nodes: {
        ...baseDoc.nodes,
        [nodeId]: detachedNode,
        ...(ownerId && baseDoc.nodes[ownerId] ? { [ownerId]: cloneValue(baseDoc.nodes[ownerId]) } : {}),
      },
    }
    detachSharedStyleFieldInDraft(detachedNode, 'fills', detachedDoc)
    detachedNode.fills = fills
    const owner = ownerId ? detachedDoc.nodes[ownerId] : undefined
    const ownerInstance = owner?.instance
    if (ownerId && owner && ownerInstance) {
      const key = detachedNode.instanceOrigin?.key ?? '$root'
      const overrides = { ...ownerInstance.overrides }
      overrides[key] = { ...overrides[key], fills: cloneValue(fills) } as (typeof overrides)[string]
      owner.instance = { ...ownerInstance, overrides }
      patches[ownerId] = { instance: owner.instance }
    }
    patches[nodeId] = {
      fills,
      ...(detachedNode.strokes !== baseNode.strokes ? { strokes: detachedNode.strokes } : {}),
      ...(detachedNode.effects !== baseNode.effects ? { effects: detachedNode.effects } : {}),
      ...(detachedNode.bindings !== baseNode.bindings ? { bindings: detachedNode.bindings } : {}),
      styleRefs: detachedNode.styleRefs,
      sketchLayerStyleOverridden: undefined,
    }
  }
  const ok = editor.preview(patches)
  if (!ok && !wasOwned) cancelImageCropEdit(editor)
  return ok
}

/** Commit the crop transaction as one history entry. */
export function commitImageCropEdit(editor: Editor): boolean {
  releaseStaleCropEdit(editor)
  if (!cropEditOwned) return false
  cropEditOwned = false
  cropEditBaseDoc = null
  if (!editor.interactionActive) return false
  const result = editor.commit()
  if (result?.status !== 'committed') return false
  const receipt = editor.committedEditReceipt(result)
  if (receipt) cropCommittedReceipts.push(receipt)
  return true
}

/** Drop an in-progress crop gesture without touching earlier committed pans. */
export function cancelImageCropEdit(editor: Editor) {
  releaseStaleCropEdit(editor)
  if (!cropEditOwned) return
  cropEditOwned = false
  cropEditBaseDoc = null
  if (editor.interactionActive) editor.cancel()
}

/** Keep the crop and leave the session. One history entry per drag. */
export function finishImageCropEdit(editor: Editor) {
  commitImageCropEdit(editor)
  cropBaseline = null
  closeImageCrop()
}

/** Leave the session and put the fill back to the placement from when Crop opened. */
export function cancelImageCropSession(editor: Editor) {
  cancelImageCropEdit(editor)
  const baseline = cropBaseline
  const receipts = cropCommittedReceipts
  cropBaseline = null
  closeImageCrop()
  // Rotations/flips checkpoint each quarter turn as its own undo entry. Roll
  // those exact entries back atomically so Esc leaves no crop history to
  // resurrect and preserves the undo stack from before Crop opened.
  if (receipts.length) editor.rollbackCommittedEdits(receipts)
  if (!baseline) return
  const node = editor.state.doc.nodes[baseline.nodeId]
  const fill = node?.fills.find(item => item.id === baseline.paintId)
  if (!fill || fillMatchesBaseline(fill, baseline)) return
  editor.update([baseline.nodeId], draft => {
    const target = draft.fills.find(item => item.id === baseline.paintId)
    if (!target) return
    target.fit = baseline.fit
    if (baseline.transform) target.transform = [...baseline.transform] as Matrix
    else delete target.transform
    if (baseline.tile && baseline.tile.mode !== 'none') target.tile = { ...baseline.tile }
    else delete target.tile
  }, '取消裁剪')
}

/** Close the session without restoring, so a mode switch can replace the fill. */
export function releaseImageCropSession(editor: Editor) {
  cancelImageCropEdit(editor)
  cropBaseline = null
  closeImageCrop()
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
let placeEditorUnsub: (() => void) | null = null
let placeState: PlaceImageState = {
  items: [],
  total: 0,
  pickerGeneration: 0,
  session: -1,
  docId: '',
  pageId: '',
}

function detachPlaceEditor() {
  placeEditorUnsub?.()
  placeEditorUnsub = null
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

type PlaceBatchLedger = {
  editor: Editor
  originalTotal: number
  consumed: PlaceImageItem[]
  lastPreConsumeState: PlaceImageState | null
}
let placeBatch: PlaceBatchLedger | null = null

function attachPlaceEditor(editor: Editor) {
  detachPlaceEditor()
  placeEditorUnsub = editor.subscribe(() => {
    if (!placeState.items.length) { detachPlaceEditor(); return }
    if (!isPlaceQueueCurrent(editor, placeState)) clearPlaceImageQueue()
  })
}

function samePlaceItem(a: PlaceImageItem, b: PlaceImageItem): boolean {
  return a === b || (a.uri === b.uri && a.width === b.width && a.height === b.height && a.name === b.name)
}

export function enqueuePlaceImages(editor: Editor, items: PlaceImageItem[]) {
  if (!items.length || !items.every(item => !!item.uri && Number.isFinite(item.width) && item.width > 0 &&
    Number.isFinite(item.height) && item.height > 0)) return false
  finishImageCropEdit(editor)
  placeState = {
    items: [...items],
    total: items.length,
    pickerGeneration: placeState.pickerGeneration,
    session: editor.sessionGeneration,
    docId: editor.state.doc.id,
    pageId: editor.state.page,
  }
  placeBatch = {
    editor,
    originalTotal: items.length,
    consumed: [],
    lastPreConsumeState: null,
  }
  attachPlaceEditor(editor)
  emitPlace()
  return true
}

export function consumeNextPlaceImage(expected = placeState): PlaceImageItem | null {
  if (expected !== placeState || !placeState.items.length) return null
  const prevState = placeState
  const [head, ...rest] = placeState.items
  if (placeBatch) {
    placeBatch.lastPreConsumeState = prevState
    placeBatch.consumed.push(head)
  }
  placeState = rest.length
    ? { ...placeState, items: rest }
    : { ...placeState, items: [], total: 0 }
  if (!rest.length) detachPlaceEditor()
  emitPlace()
  return head
}

/** Undoing a placed layer within an active batch puts its image back at the
 * head of the queue instead of permanently dropping it from the batch. */
export function restorePlaceImageItem(expected: PlaceImageState, item: PlaceImageItem): boolean {
  const batch = placeBatch
  if (!batch) return false
  if (expected !== placeState && expected !== batch.lastPreConsumeState) return false
  if (
    batch.editor.readOnly ||
    batch.editor.sessionGeneration !== placeState.session ||
    batch.editor.state.doc.id !== placeState.docId ||
    batch.editor.state.page !== placeState.pageId
  ) {
    placeBatch = null
    return false
  }
  let consumedIdx = -1
  for (let i = batch.consumed.length - 1; i >= 0; i--) {
    if (batch.consumed[i] === item) { consumedIdx = i; break }
  }
  if (consumedIdx < 0) {
    for (let i = batch.consumed.length - 1; i >= 0; i--) {
      if (samePlaceItem(batch.consumed[i], item)) { consumedIdx = i; break }
    }
  }
  if (consumedIdx < 0) return false
  batch.consumed.splice(consumedIdx, 1)
  batch.lastPreConsumeState = null
  const nextItems = [item, ...placeState.items]
  placeState = {
    ...placeState,
    items: nextItems,
    total: Math.max(batch.originalTotal, placeState.total, nextItems.length),
  }
  if (!placeEditorUnsub) attachPlaceEditor(batch.editor)
  emitPlace()
  return true
}

export function clearPlaceImageQueue() {
  detachPlaceEditor()
  placeBatch = null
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

/** Only explicit shape layers take a placed image as their fill. Frames and
 * sections are containers: a click inside them inserts an image child layer. */
const FILLABLE_KINDS = new Set<DesignNode['kind']>(['rectangle', 'ellipse', 'polygon', 'star', 'vector'])

export function canFillNodeWithPlacedImage(
  node: DesignNode | undefined,
  doc?: DesignDocument,
  parents?: ParentMap,
): boolean {
  if (!node || node.locked || !node.visible || !FILLABLE_KINDS.has(node.kind)) return false
  if (doc && isEffectivelyLocked(doc, node.id, parents)) return false
  return true
}

/** Place one queued image at a clicked world point (centered) atomically. */
export function placeImageAtPoint(editor: Editor, item: PlaceImageItem, point: Point): string | null {
  if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) return null
  const { width, height } = defaultPlacementSize(item)
  return placeImageInRect(editor, item, { x: point.x - width / 2, y: point.y - height / 2, width, height })
}

/** Place one queued image into an exact world rectangle atomically. A frame or
 * section under the rectangle receives the image as a child in local coordinates. */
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
    const containerId = canvasDropFrame(doc, pageId, [imageNode.id], { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }, true)
    const container = containerId ? doc.nodes[containerId] : undefined
    if (container) {
      const world = worldMatrix(doc, container.id)
      const inverseWorld = inverse(world)
      // Place the image in the container's own axes. Applying the full inverse
      // to the world rectangle baked a counter-rotation into a rotated frame
      // and a negative determinant into a flipped one; the child then stayed
      // visually axis-aligned instead of living upright in the frame.
      const centre = apply(inverseWorld, { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 })
      const scaleX = Math.hypot(world[0], world[1]) || 1
      const scaleY = Math.hypot(world[2], world[3]) || 1
      const width = Math.max(0.01, rect.width / scaleX)
      const height = Math.max(0.01, rect.height / scaleY)
      imageNode.width = width
      imageNode.height = height
      imageNode.transform = [1, 0, 0, 1, centre.x - width / 2, centre.y - height / 2]
      container.children.push(imageNode.id)
    } else page.children.push(imageNode.id)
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
  if (editor.readOnly) return false
  const baseDoc = editor.state.doc
  const existing = baseDoc.nodes[nodeId]
  const parents = editor.parentMap(baseDoc)
  if (isCropBlocked(baseDoc, editor.state.page, nodeId, parents)) return false
  if (!canFillNodeWithPlacedImage(existing, baseDoc, parents)) return false
  const result = editor.change('置入图片到图层', doc => {
    const n = doc.nodes[nodeId]
    if (!canFillNodeWithPlacedImage(n, doc)) return
    if (n.styleRefs?.fills) detachSharedStyleFieldInDraft(n, 'fills', doc)
    // Replacement starts from a clean placement. Carrying the old crop,
    // tile, video or colour adjustments stretched the new image.
    const nextPaint: Paint = { ...createPaint('#ffffff'), kind: 'image', image: item.uri, fit: 'cover' }
    const idx = n.fills.findIndex(f => f.kind === 'image' && f.visible)
    const targetIndex = idx >= 0 ? idx : n.fills.length
    if (idx >= 0) n.fills[idx] = { ...nextPaint, id: n.fills[idx].id }
    else n.fills = [...n.fills, nextPaint]
    unbindNodePropertiesWhere(n, path => path.startsWith(`fills.${targetIndex}.`))
  })
  if (result.status === 'committed') {
    editor.select([nodeId])
    return true
  }
  return false
}
