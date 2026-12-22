import { useEffect, useRef, useSyncExternalStore } from 'react'
import { screenToWorld, worldToScreen, type CanvasCamera } from './canvas-camera'
import type { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import type { Point } from './model'
import {
  cancelQuadTransform,
  endQuadTransform,
  finishQuadDrag,
  moveQuadCorner,
  moveQuadEdge,
  quadTransformSnapshot,
  quadTransformWorldPoint,
  subscribeQuadTransform,
} from './quad-transform-session'

export function CanvasQuadTransform({ editor, view }: { editor: Editor; view: CanvasCamera }) {
  const state = useSyncExternalStore(subscribeQuadTransform, quadTransformSnapshot, quadTransformSnapshot)
  const drag = useRef<{ pointerId: number; kind: 'corner' | 'edge'; index: number } | null>(null)
  const active = !!state && state.session === editor.sessionGeneration &&
    state.document === editor.state.doc.id && state.page === editor.state.page

  useEffect(() => {
    if (!active) return
    const onKey = (event: KeyboardEvent) => {
      if (event.target instanceof Element && event.target.closest('input,textarea,select,[contenteditable="true"]')) return
      if (event.key === 'Escape') {
        event.preventDefault(); event.stopImmediatePropagation()
        cancelQuadTransform(editor)
      } else if (event.key === 'Enter') {
        event.preventDefault(); event.stopImmediatePropagation()
        endQuadTransform(editor)
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [active, editor])

  useEffect(() => () => { if (quadTransformSnapshot()) cancelQuadTransform(editor) }, [editor])
  if (!active || !state) return null

  const screenCorners = state.corners.map(corner => worldToScreen(view, quadTransformWorldPoint(editor, corner)))
  const screenEdges = screenCorners.map((point, index) => {
    const next = screenCorners[(index + 1) % 4]
    return { x: (point.x + next.x) / 2, y: (point.y + next.y) / 2 }
  })
  const localPoint = (event: React.PointerEvent<SVGElement>): Point => {
    const svg = event.currentTarget.ownerSVGElement
    const rect = svg?.getBoundingClientRect()
    const at = rect ? { x: event.clientX - rect.left, y: event.clientY - rect.top } : { x: event.clientX, y: event.clientY }
    const world = screenToWorld(view, at)
    return {
      x: state.toParent[0] * world.x + state.toParent[2] * world.y + state.toParent[4],
      y: state.toParent[1] * world.x + state.toParent[3] * world.y + state.toParent[5],
    }
  }
  const begin = (event: React.PointerEvent<SVGElement>, kind: 'corner' | 'edge', index: number) => {
    if (event.button !== 0) return
    event.preventDefault(); event.stopPropagation()
    drag.current = { pointerId: event.pointerId, kind, index }
    event.currentTarget.setPointerCapture?.(event.pointerId)
  }
  const move = (event: React.PointerEvent<SVGElement>) => {
    const current = drag.current
    if (!current || current.pointerId !== event.pointerId) return
    event.preventDefault(); event.stopPropagation()
    const pt = localPoint(event)
    if (current.kind === 'edge') moveQuadEdge(editor, current.index, pt)
    else moveQuadCorner(editor, current.index, pt)
  }
  const finish = (event: React.PointerEvent<SVGElement>) => {
    if (drag.current?.pointerId !== event.pointerId) return
    event.preventDefault(); event.stopPropagation()
    drag.current = null
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId)
    finishQuadDrag(editor)
  }
  const en = interfacePreference.getSnapshot().locale === 'en'
  return (
    <svg className="canvas-quad-transform" data-testid="quad-transform-overlay"
      style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', overflow: 'visible', pointerEvents: 'none' }}
      aria-label={en ? 'Four-corner transform' : '四角变换'}>
      <polygon data-testid="quad-transform-outline"
        points={screenCorners.map(point => `${point.x},${point.y}`).join(' ')}
        fill="none" stroke="#0d99ff" strokeWidth={1.5} strokeDasharray="4 3" vectorEffect="non-scaling-stroke" />
      {screenEdges.map((point, index) => (
        <circle key={`edge-${index}`} data-testid={`quad-transform-edge-${index}`}
          cx={point.x} cy={point.y} r={4}
          fill="#ffffff" stroke="#0d99ff" strokeWidth={1.5} style={{ pointerEvents: 'all', cursor: 'move' }}
          onPointerDown={event => begin(event, 'edge', index)}
          onPointerMove={move} onPointerUp={finish} onPointerCancel={finish} />
      ))}
      {screenCorners.map((point, index) => (
        <rect key={index} data-testid={`quad-transform-handle-${index}`}
          x={point.x - 5} y={point.y - 5} width={10} height={10} rx={1.5}
          fill="#ffffff" stroke="#0d99ff" strokeWidth={1.5} style={{ pointerEvents: 'all', cursor: 'crosshair' }}
          onPointerDown={event => begin(event, 'corner', index)}
          onPointerMove={move} onPointerUp={finish} onPointerCancel={finish} />
      ))}
      <text x={screenCorners[0].x} y={screenCorners[0].y - 12} fill="#0d99ff" fontSize={11}>
        {en ? 'Transform · Enter apply · Esc cancel' : '四角变换 · Enter 确认 · Esc 取消'}
      </text>
      {state.error && <text x={screenCorners[0].x} y={screenCorners[0].y - 26} fill="#bf3d34" fontSize={11}>{state.error}</text>}
    </svg>
  )
}
