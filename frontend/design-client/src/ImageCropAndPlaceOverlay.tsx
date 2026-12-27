import { useCallback, useEffect, useId, useRef, useState, useSyncExternalStore } from 'react'
import { useEditorReadOnly } from './editor-selectors'
import type { Editor } from './engine'
import { apply, inverse, matrixString, worldMatrix } from './geometry'
import { rotatedResizeCursor } from './rotated-cursor'
import { screenToWorld, type CanvasCamera, type CanvasSize } from './canvas-camera'
import { imageCursorMatrix, imagePixelMatrix, panImageTransform, resizeImageTransform } from './image-crop'
import type { Bounds, DesignNode, Matrix, Point } from './model'
import { isProtectedPage } from './protected-node'
import {
  canFillNodeWithPlacedImage,
  clearPlaceImageQueue,
  commitNextPlaceImage,
  fillNodeWithPlacedImage,
  placeImageAtPoint,
  placeImageInRect,
  restorePlaceImageItem,
  type CropHandle,
  type PlaceImageItem,
  type PlaceImageState,
} from './image-editing'

/** Constrain a placed-image drag box to the source aspect ratio. `aspect` null
 * keeps a free drag; otherwise the box grows to the larger pointer extent so it
 * keeps following the cursor while matching the image proportions. */
export function boxFromPoints(a: Point, b: Point, aspect: number | null): Bounds {
  if (!Number.isFinite(a.x) || !Number.isFinite(a.y) || !Number.isFinite(b.x) || !Number.isFinite(b.y)) {
    return { x: 0, y: 0, width: 0, height: 0 }
  }
  const dx = b.x - a.x
  const dy = b.y - a.y
  if (!Number.isFinite(dx) || !Number.isFinite(dy)) {
    return { x: 0, y: 0, width: 0, height: 0 }
  }
  if (!aspect || !Number.isFinite(aspect) || aspect <= 0) {
    return {
      x: dx >= 0 ? a.x : a.x + dx,
      y: dy >= 0 ? a.y : a.y + dy,
      width: Math.abs(dx),
      height: Math.abs(dy),
    }
  }
  const height = Math.max(Math.abs(dy), Math.abs(dx) / aspect)
  const width = height * aspect
  if (!Number.isFinite(width) || !Number.isFinite(height)) {
    return { x: 0, y: 0, width: 0, height: 0 }
  }
  return {
    x: dx >= 0 ? a.x : a.x - width,
    y: dy >= 0 ? a.y : a.y - height,
    width,
    height,
  }
}

const CROP_HANDLES: readonly { id: Exclude<CropHandle, 'move'>; rx: number; ry: number; cursor: string }[] = [
  { id: 'nw', rx: 0, ry: 0, cursor: 'nwse-resize' },
  { id: 'n', rx: 0.5, ry: 0, cursor: 'ns-resize' },
  { id: 'ne', rx: 1, ry: 0, cursor: 'nesw-resize' },
  { id: 'e', rx: 1, ry: 0.5, cursor: 'ew-resize' },
  { id: 'se', rx: 1, ry: 1, cursor: 'nwse-resize' },
  { id: 's', rx: 0.5, ry: 1, cursor: 'ns-resize' },
  { id: 'sw', rx: 0, ry: 1, cursor: 'nesw-resize' },
  { id: 'w', rx: 0, ry: 0.5, cursor: 'ew-resize' },
]

export function InteractiveCropSvg({
  node,
  world,
  zoom,
  imageHref,
  transform,
  viewport,
  panActive = false,
  onTransform,
  onGestureStart,
  onGestureEnd,
  onGestureCancel,
  onApply,
  screenToWorldPoint,
}: {
  node: DesignNode
  world: ReturnType<typeof worldMatrix>
  zoom: number
  imageHref: string
  transform: Matrix
  viewport: Bounds
  panActive?: boolean
  onTransform: (next: Matrix) => void
  onGestureStart?: () => void
  onGestureEnd: () => void
  /** Called when an active crop gesture is cancelled (pointercancel, lostpointercapture, blur). */
  onGestureCancel?: () => void
  /** A click on the canvas outside the crop box applies the pending crop. */
  onApply: () => void
  screenToWorldPoint: (clientX: number, clientY: number) => Point
}) {
  const maskId = `image-crop-overflow-${useId().replace(/:/g, '')}`
  const drag = useRef<{ pointerId: number; target: SVGElement; handle: CropHandle; startLocal: Point; startTransform: Matrix } | null>(null)
  const onGestureCancelRef = useRef(onGestureCancel)
  onGestureCancelRef.current = onGestureCancel
  const inv = inverse(world)
  const pixels = imagePixelMatrix(transform, node.width, node.height)
  // Crop handle axes follow the placed image transform, then the node world
  // matrix, so a 90-degree image rotation swaps edge/corner cursors honestly.
  const cursorMatrix = imageCursorMatrix(world, transform, node.width, node.height)
  const pointAt = (u: number, v: number) => ({
    x: pixels[0] * u + pixels[2] * v + pixels[4],
    y: pixels[1] * u + pixels[3] * v + pixels[5],
  })
  const corners = [pointAt(0, 0), pointAt(1, 0), pointAt(1, 1), pointAt(0, 1)]
  const minX = Math.min(...corners.map(point => point.x))
  const minY = Math.min(...corners.map(point => point.y))
  const maxX = Math.max(...corners.map(point => point.x))
  const maxY = Math.max(...corners.map(point => point.y))
  const cancelDrag = useCallback(() => {
    const active = drag.current
    if (!active) return
    drag.current = null
    try {
      if (active.target.hasPointerCapture?.(active.pointerId)) active.target.releasePointerCapture(active.pointerId)
    } catch (error) {
      void error
    }
    onGestureCancelRef.current?.()
  }, [])
  useEffect(() => {
    if (typeof window === 'undefined') return
    window.addEventListener('blur', cancelDrag)
    return () => {
      window.removeEventListener('blur', cancelDrag)
      cancelDrag()
    }
  }, [cancelDrag])
  const begin = (event: React.PointerEvent<SVGElement>, handle: CropHandle) => {
    if (panActive || event.button !== 0 || drag.current) return
    event.preventDefault()
    event.stopPropagation()
    const startLocal = apply(inv, screenToWorldPoint(event.clientX, event.clientY))
    drag.current = { pointerId: event.pointerId, target: event.currentTarget, handle, startLocal, startTransform: transform }
    onGestureStart?.()
    event.currentTarget.setPointerCapture?.(event.pointerId)
  }
  const move = (event: React.PointerEvent<SVGElement>) => {
    const active = drag.current
    if (!active || active.pointerId !== event.pointerId) return
    event.stopPropagation()
    const current = apply(inv, screenToWorldPoint(event.clientX, event.clientY))
    const dx = current.x - active.startLocal.x
    const dy = current.y - active.startLocal.y
    if (dx === 0 && dy === 0) return
    const next = active.handle === 'move'
      ? panImageTransform(active.startTransform, dx, dy, node.width, node.height)
      : resizeImageTransform(active.startTransform, active.handle, dx, dy, node.width, node.height, !event.shiftKey)
    onTransform(next)
  }
  const finish = (event: React.PointerEvent<SVGElement>) => {
    if (drag.current?.pointerId !== event.pointerId) return
    event.stopPropagation()
    drag.current = null
    try {
      if (event.currentTarget.hasPointerCapture?.(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId)
    } catch (error) {
      void error
    }
    onGestureEnd()
  }
  const cancel = (event: React.PointerEvent<SVGElement>) => {
    if (drag.current?.pointerId !== event.pointerId) return
    event.stopPropagation()
    cancelDrag()
  }
  const safeZoom = Number.isFinite(zoom) && zoom > 0 ? Math.max(1e-4, zoom) : 1
  const hs = 8 / safeZoom
  const events = {
    onPointerMove: move,
    onPointerUp: finish,
    onPointerCancel: cancel,
    onLostPointerCapture: cancel,
  }
  return (
    <>
      <rect
        data-testid="image-crop-shield"
        x={viewport.x}
        y={viewport.y}
        width={viewport.width}
        height={viewport.height}
        fill="transparent"
        pointerEvents={panActive ? 'none' : undefined}
        onPointerDown={event => {
          if (panActive || event.button !== 0) return
          event.preventDefault()
          event.stopPropagation()
          onApply()
        }}
      />
      <g data-testid="interactive-crop-box" transform={matrixString(world)}>
        <defs>
          <mask id={maskId} maskUnits="userSpaceOnUse" maskContentUnits="userSpaceOnUse">
            <rect x={minX} y={minY} width={Math.max(0, maxX - minX)} height={Math.max(0, maxY - minY)} fill="#ffffff" />
            <rect x={0} y={0} width={node.width} height={node.height} fill="#000000" />
          </mask>
        </defs>
        <image
          href={imageHref}
          data-testid="image-crop-overflow"
          x={0}
          y={0}
          width={1}
          height={1}
          preserveAspectRatio="none"
          transform={matrixString(pixels)}
          mask={`url(#${maskId})`}
          opacity={0.5}
          pointerEvents="none"
        />
        <rect
          x={0}
          y={0}
          width={node.width}
          height={node.height}
          fill="none"
          stroke="#0d99ff"
          strokeWidth={1.5}
          vectorEffect="non-scaling-stroke"
          pointerEvents="none"
        />
        <g pointerEvents="none" stroke="#ffffffaa" strokeWidth={1} vectorEffect="non-scaling-stroke" strokeDasharray="3 3">
          <line x1={node.width / 3} y1={0} x2={node.width / 3} y2={node.height} />
          <line x1={(node.width * 2) / 3} y1={0} x2={(node.width * 2) / 3} y2={node.height} />
          <line x1={0} y1={node.height / 3} x2={node.width} y2={node.height / 3} />
          <line x1={0} y1={(node.height * 2) / 3} x2={node.width} y2={(node.height * 2) / 3} />
        </g>
        <rect
          data-testid="image-crop-image-bounds"
          x={0}
          y={0}
          width={1}
          height={1}
          transform={matrixString(pixels)}
          fill="transparent"
          stroke="#ffffff"
          strokeWidth={1.5}
          vectorEffect="non-scaling-stroke"
          style={{ cursor: 'move' }}
          onPointerDown={event => begin(event, 'move')}
          {...events}
        />
        {CROP_HANDLES.map(handle => {
          const at = pointAt(handle.rx, handle.ry)
          return (
            <rect
              key={handle.id}
              data-testid={`crop-handle-${handle.id}`}
              x={at.x - hs / 2}
              y={at.y - hs / 2}
              width={hs}
              height={hs}
              rx={1.5 / safeZoom}
              fill="#ffffff"
              stroke="#0d99ff"
              strokeWidth={1.25 / safeZoom}
              style={{ cursor: rotatedResizeCursor(handle.rx - 0.5, handle.ry - 0.5, cursorMatrix) }}
              onPointerDown={event => begin(event, handle.id)}
              {...events}
            />
          )
        })}
      </g>
    </>
  )
}

export function InteractiveCropBar({
  box,
  locale,
  onApply,
  onCancel,
  onRotate,
  onFlip,
}: {
  box: Bounds
  locale: 'zh-CN' | 'en'
  onApply: () => void
  onCancel: () => void
  /** Quarter turns and mirrors are applied to the image placement, not the
   * crop frame, so the frame and its Apply/Cancel session stay unchanged. */
  onRotate?: (clockwise: boolean) => void
  onFlip?: (axis: 'horizontal' | 'vertical') => void
}) {
  const en = locale === 'en'
  return (
    <div className="interactive-crop-bar" data-testid="interactive-crop-bar" role="region" aria-label={en ? 'Image crop controls' : '图片裁剪控制'}
      onPointerDown={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()}>
      <span>{en ? `Crop ${Math.round(box.width)} × ${Math.round(box.height)}` : `裁剪 ${Math.round(box.width)} × ${Math.round(box.height)}`}</span>
      <button type="button" data-testid="crop-rotate-left" aria-label={en ? 'Rotate image 90° counterclockwise' : '逆时针旋转图片 90°'}
        title={en ? 'Rotate 90° counterclockwise' : '逆时针旋转 90°'} disabled={!onRotate}
        onClick={() => onRotate?.(false)}>⟲</button>
      <button type="button" data-testid="crop-rotate-right" aria-label={en ? 'Rotate image 90° clockwise' : '顺时针旋转图片 90°'}
        title={en ? 'Rotate 90° clockwise' : '顺时针旋转 90°'} disabled={!onRotate}
        onClick={() => onRotate?.(true)}>⟳</button>
      <button type="button" data-testid="crop-flip-horizontal" aria-label={en ? 'Flip image horizontally' : '水平翻转图片'}
        title={en ? 'Flip horizontally' : '水平翻转'} disabled={!onFlip}
        onClick={() => onFlip?.('horizontal')}>⇋</button>
      <button type="button" data-testid="crop-flip-vertical" aria-label={en ? 'Flip image vertically' : '垂直翻转图片'}
        title={en ? 'Flip vertically' : '垂直翻转'} disabled={!onFlip}
        onClick={() => onFlip?.('vertical')}>⇅</button>
      <button type="button" className="crop-apply-btn" onClick={onApply}>{en ? 'Apply' : '应用裁剪'}</button>
      <button type="button" onClick={onCancel}>{en ? 'Cancel' : '取消'}</button>
    </div>
  )
}

export function PlaceImageStage({
  editor,
  placeState,
  view,
  size,
  locale,
  hitNodeAt,
  hostRect,
  panActive,
}: {
  editor: Editor
  placeState: PlaceImageState
  view: CanvasCamera
  size: CanvasSize
  locale: 'zh-CN' | 'en'
  hitNodeAt: (worldPoint: Point) => string | undefined
  hostRect: () => DOMRect | null
  panActive?: boolean
}) {
  const en = locale === 'en'
  const editorReadOnly = useEditorReadOnly(editor)
  const protectedPage = useSyncExternalStore(
    editor.subscribe,
    () => isProtectedPage(editor.state.doc, editor.state.page),
    () => isProtectedPage(editor.state.doc, editor.state.page),
  )
  const readOnly = editorReadOnly || protectedPage
  const [pointer, setPointer] = useState<Point | null>(null)
  const [dragBox, setDragBox] = useState<Bounds | null>(null)
  const drag = useRef<{ pointerId: number; target: HTMLDivElement; startScreen: Point; startWorld: Point } | null>(null)
  const lastPlaced = useRef<{ id: string; item: PlaceImageItem; queue: PlaceImageState } | null>(null)
  const current = placeState.items[0]
  const placedIndex = placeState.total - placeState.items.length + 1

  const cancelDrag = useCallback(() => {
    const active = drag.current
    if (!active) return
    drag.current = null
    setDragBox(null)
    try {
      if (active.target.hasPointerCapture?.(active.pointerId)) {
        active.target.releasePointerCapture(active.pointerId)
      }
    } catch (error) {
      void error
    }
  }, [])

  useEffect(() => {
    if (readOnly) {
      cancelDrag()
      clearPlaceImageQueue()
    }
  }, [readOnly, cancelDrag])

  useEffect(() => {
    if (typeof window === 'undefined') return
    window.addEventListener('blur', cancelDrag)
    return () => {
      window.removeEventListener('blur', cancelDrag)
      cancelDrag()
    }
  }, [cancelDrag])

  useEffect(() => {
    return editor.subscribe(() => {
      const placed = lastPlaced.current
      if (!placed) return
      if (editor.state.doc.nodes[placed.id]) return
      // The created layer was undone. Requeue its image at the head while the
      // batch is still active so the progress bar and queue stay in sync.
      if (restorePlaceImageItem(placed.queue, placed.item)) lastPlaced.current = null
    })
  }, [editor])

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat || event.isComposing || event.keyCode === 229) return
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      if (drag.current) {
        cancelDrag()
        return
      }
      clearPlaceImageQueue()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [cancelDrag])

  if (!current || readOnly) return null

  const toScreen = (event: React.PointerEvent) => {
    const r = hostRect()
    return { x: event.clientX - (r?.left ?? 0), y: event.clientY - (r?.top ?? 0) }
  }

  return (
    <div
      className="place-image-stage"
      data-testid="place-image-stage"
      onPointerDown={event => {
        if (event.button !== 0 || drag.current) return
        // Space/hand panning keeps the stage transparent so the canvas camera
        // can move between queue items.
        if (panActive) return
        if (editor.readOnly || isProtectedPage(editor.state.doc, editor.state.page)) return
        event.preventDefault()
        event.stopPropagation()
        const screen = toScreen(event)
        const worldPt = screenToWorld(view, screen)
        setPointer(screen)
        drag.current = { pointerId: event.pointerId, target: event.currentTarget, startScreen: screen, startWorld: worldPt }
        setDragBox(null)
        event.currentTarget.setPointerCapture?.(event.pointerId)
      }}
      onPointerMove={event => {
        const screen = toScreen(event)
        setPointer(screen)
        const active = drag.current
        if (!active || active.pointerId !== event.pointerId) return
        const dist = Math.hypot(screen.x - active.startScreen.x, screen.y - active.startScreen.y)
        if (dist >= 6) {
          setDragBox(boxFromPoints(active.startScreen, screen, event.shiftKey ? null : current.width / current.height))
        }
      }}
      onPointerUp={event => {
        const active = drag.current
        if (!active || active.pointerId !== event.pointerId) return
        event.stopPropagation()
        drag.current = null
        setDragBox(null)
        if (event.currentTarget.hasPointerCapture?.(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId)
        if (editor.readOnly || isProtectedPage(editor.state.doc, editor.state.page)) return
        const endScreen = toScreen(event)
        const endWorld = screenToWorld(view, endScreen)
        const dist = Math.hypot(endScreen.x - active.startScreen.x, endScreen.y - active.startScreen.y)
        const before = editor.state.doc
        const queued = placeState
        const item = queued.items[0]
        const placed = commitNextPlaceImage(editor, queued, nextItem => {
          const aspect = event.shiftKey ? null : nextItem.width / nextItem.height
          if (dist >= 6) return !!placeImageInRect(editor, nextItem, boxFromPoints(active.startWorld, endWorld, aspect))
          const hitId = hitNodeAt(endWorld)
          return hitId && canFillNodeWithPlacedImage(editor.state.doc.nodes[hitId])
            ? fillNodeWithPlacedImage(editor, hitId, nextItem)
            : !!placeImageAtPoint(editor, nextItem, endWorld)
        })
        if (placed && item) {
          const created = editor.state.selection[0]
          if (created && !before.nodes[created]) lastPlaced.current = { id: created, item, queue: queued }
        }
      }}
      onPointerCancel={event => {
        if (drag.current?.pointerId === event.pointerId) cancelDrag()
      }}
      onLostPointerCapture={event => {
        if (drag.current?.pointerId === event.pointerId) cancelDrag()
      }}
      onLostPointerCaptureCapture={event => {
        if (drag.current?.pointerId === event.pointerId) cancelDrag()
      }}
      onPointerLeave={() => {
        if (!drag.current) setPointer(null)
      }}
    >
      {dragBox && (
        <div
          className="place-image-preview-rect"
          data-testid="place-image-preview-rect"
          style={{ left: dragBox.x, top: dragBox.y, width: dragBox.width, height: dragBox.height }}
        />
      )}
      {pointer && (
        <div
          className="place-image-cursor"
          data-testid="place-image-cursor"
          style={{
            left: Math.max(8, Math.min(size.width - 92, pointer.x + 16)),
            top: Math.max(8, Math.min(size.height - 92, pointer.y + 16)),
          }}
        >
          <img src={current.uri} alt={current.name || 'image'} />
          <span className="place-image-badge">{placedIndex} / {placeState.total}</span>
        </div>
      )}
      <div className="interactive-crop-bar" data-testid="place-image-bar" onPointerDown={e => e.stopPropagation()}>
        {/* Announce placement only once the lazy overlay can accept the first click. */}
        <span role="status">
          {en
            ? `Place image (${placedIndex}/${placeState.total}) · Click or drag · Click shape to fill · Esc to cancel`
            : `置入图片 (${placedIndex}/${placeState.total}) · 单击或拖拽落图 · 点击图形直接填充 · Esc 取消`}
        </span>
        <button type="button" onClick={() => clearPlaceImageQueue()}>{en ? 'Cancel' : '取消置入'}</button>
      </div>
    </div>
  )
}
