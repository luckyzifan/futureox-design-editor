import { useEffect, useRef, useState } from 'react'
import type { Editor } from './engine'
import { apply, inverse, matrixString, worldMatrix } from './geometry'
import { screenToWorld, type CanvasCamera, type CanvasSize } from './canvas-camera'
import type { Bounds, DesignNode, Point } from './model'
import {
  canFillNodeWithPlacedImage,
  clearPlaceImageQueue,
  closeImageCrop,
  consumeNextPlaceImage,
  fillNodeWithPlacedImage,
  placeImageAtPoint,
  placeImageInRect,
  resizeCropBounds,
  type CropHandle,
  type PlaceImageState,
} from './image-editing'

function boxFromPoints(a: Point, b: Point, square: boolean): Bounds {
  let dx = b.x - a.x
  let dy = b.y - a.y
  if (square) {
    const side = Math.max(Math.abs(dx), Math.abs(dy))
    dx = Math.sign(dx || 1) * side
    dy = Math.sign(dy || 1) * side
  }
  return {
    x: dx >= 0 ? a.x : a.x + dx,
    y: dy >= 0 ? a.y : a.y + dy,
    width: Math.abs(dx),
    height: Math.abs(dy),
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
  box,
  onChange,
  screenToWorldPoint,
}: {
  node: DesignNode
  world: ReturnType<typeof worldMatrix>
  zoom: number
  box: Bounds
  onChange: (next: Bounds) => void
  screenToWorldPoint: (clientX: number, clientY: number) => Point
}) {
  const drag = useRef<{ pointerId: number; handle: CropHandle; startLocal: Point; startBox: Bounds } | null>(null)
  const inv = inverse(world)
  const begin = (event: React.PointerEvent<SVGElement>, handle: CropHandle) => {
    if (event.button !== 0) return
    event.preventDefault()
    event.stopPropagation()
    const startLocal = apply(inv, screenToWorldPoint(event.clientX, event.clientY))
    drag.current = { pointerId: event.pointerId, handle, startLocal, startBox: { ...box } }
    event.currentTarget.setPointerCapture?.(event.pointerId)
  }
  const move = (event: React.PointerEvent<SVGElement>) => {
    const active = drag.current
    if (!active || active.pointerId !== event.pointerId) return
    event.stopPropagation()
    const current = apply(inv, screenToWorldPoint(event.clientX, event.clientY))
    onChange(resizeCropBounds(active.startBox, active.handle, current.x - active.startLocal.x, current.y - active.startLocal.y, node.width, node.height))
  }
  const finish = (event: React.PointerEvent<SVGElement>) => {
    if (drag.current?.pointerId !== event.pointerId) return
    event.stopPropagation()
    drag.current = null
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId)
  }
  const hs = 8 / zoom
  return (
    <g data-testid="interactive-crop-box" transform={matrixString(world)}>
      <path
        d={`M0 0H${node.width}V${node.height}H0Z M${box.x} ${box.y}h${box.width}v${box.height}h${-box.width}Z`}
        fillRule="evenodd"
        fill="#00000077"
        pointerEvents="none"
      />
      <rect
        x={box.x}
        y={box.y}
        width={box.width}
        height={box.height}
        fill="transparent"
        stroke="#ffffff"
        strokeWidth={1.5 / zoom}
        style={{ cursor: 'move' }}
        onPointerDown={e => begin(e, 'move')}
        onPointerMove={move}
        onPointerUp={finish}
        onPointerCancel={finish}
      />
      <g pointerEvents="none" stroke="#ffffff66" strokeWidth={1 / zoom} strokeDasharray={`${3 / zoom} ${3 / zoom}`}>
        <line x1={box.x + box.width / 3} y1={box.y} x2={box.x + box.width / 3} y2={box.y + box.height} />
        <line x1={box.x + (box.width * 2) / 3} y1={box.y} x2={box.x + (box.width * 2) / 3} y2={box.y + box.height} />
        <line x1={box.x} y1={box.y + box.height / 3} x2={box.x + box.width} y2={box.y + box.height / 3} />
        <line x1={box.x} y1={box.y + (box.height * 2) / 3} x2={box.x + box.width} y2={box.y + (box.height * 2) / 3} />
      </g>
      {CROP_HANDLES.map(h => (
        <rect
          key={h.id}
          data-testid={`crop-handle-${h.id}`}
          x={box.x + box.width * h.rx - hs / 2}
          y={box.y + box.height * h.ry - hs / 2}
          width={hs}
          height={hs}
          rx={1.5 / zoom}
          fill="#ffffff"
          stroke="#0d99ff"
          strokeWidth={1.25 / zoom}
          style={{ cursor: h.cursor }}
          onPointerDown={e => begin(e, h.id)}
          onPointerMove={move}
          onPointerUp={finish}
          onPointerCancel={finish}
        />
      ))}
    </g>
  )
}

export function InteractiveCropBar({
  box,
  locale,
  onApply,
  onCancel,
}: {
  box: Bounds
  locale: 'zh-CN' | 'en'
  onApply: () => void
  onCancel: () => void
}) {
  const en = locale === 'en'
  return (
    <div className="interactive-crop-bar" data-testid="interactive-crop-bar" role="region" aria-label={en ? 'Image crop controls' : '图片裁剪控制'}>
      <span>{en ? `Crop ${Math.round(box.width)} × ${Math.round(box.height)}` : `裁剪 ${Math.round(box.width)} × ${Math.round(box.height)}`}</span>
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
}: {
  editor: Editor
  placeState: PlaceImageState
  view: CanvasCamera
  size: CanvasSize
  locale: 'zh-CN' | 'en'
  hitNodeAt: (worldPoint: Point) => string | undefined
  hostRect: () => DOMRect | null
}) {
  const en = locale === 'en'
  const [pointer, setPointer] = useState<Point | null>(null)
  const [dragBox, setDragBox] = useState<Bounds | null>(null)
  const drag = useRef<{ pointerId: number; startScreen: Point; startWorld: Point } | null>(null)
  const current = placeState.items[0]
  const placedIndex = placeState.total - placeState.items.length + 1

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        clearPlaceImageQueue()
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [])

  if (!current) return null

  const toScreen = (event: React.PointerEvent) => {
    const r = hostRect()
    return { x: event.clientX - (r?.left ?? 0), y: event.clientY - (r?.top ?? 0) }
  }

  return (
    <div
      className="place-image-stage"
      data-testid="place-image-stage"
      onPointerDown={event => {
        if (event.button !== 0) return
        event.preventDefault()
        event.stopPropagation()
        const screen = toScreen(event)
        const worldPt = screenToWorld(view, screen)
        setPointer(screen)
        drag.current = { pointerId: event.pointerId, startScreen: screen, startWorld: worldPt }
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
          setDragBox(boxFromPoints(active.startScreen, screen, event.shiftKey))
        }
      }}
      onPointerUp={event => {
        const active = drag.current
        if (!active || active.pointerId !== event.pointerId) return
        event.stopPropagation()
        drag.current = null
        setDragBox(null)
        if (event.currentTarget.hasPointerCapture?.(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId)
        const endScreen = toScreen(event)
        const endWorld = screenToWorld(view, endScreen)
        const dist = Math.hypot(endScreen.x - active.startScreen.x, endScreen.y - active.startScreen.y)
        const nextItem = consumeNextPlaceImage()
        if (!nextItem) return
        if (dist >= 6) {
          const worldRect = boxFromPoints(active.startWorld, endWorld, event.shiftKey)
          placeImageInRect(editor, nextItem, worldRect)
        } else {
          const hitId = hitNodeAt(endWorld)
          if (hitId && canFillNodeWithPlacedImage(editor.state.doc.nodes[hitId])) {
            fillNodeWithPlacedImage(editor, hitId, nextItem)
          } else {
            placeImageAtPoint(editor, nextItem, endWorld)
          }
        }
      }}
      onPointerCancel={() => {
        drag.current = null
        setDragBox(null)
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
        <span>
          {en
            ? `Place image (${placedIndex}/${placeState.total}) · Click or drag · Click shape to fill · Esc to cancel`
            : `置入图片 (${placedIndex}/${placeState.total}) · 单击或拖拽落图 · 点击图形直接填充 · Esc 取消`}
        </span>
        <button type="button" onClick={() => clearPlaceImageQueue()}>{en ? 'Cancel' : '取消置入'}</button>
      </div>
    </div>
  )
}
