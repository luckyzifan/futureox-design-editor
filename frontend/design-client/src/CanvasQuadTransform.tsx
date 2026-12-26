import { SKETCH_SELECTION } from './selection-blue'
import { useEditorReadOnly } from './editor-selectors'
import { useEffect, useRef, useSyncExternalStore } from 'react'
import { isProtectedPage } from './fig-document'
import { screenToWorld, worldToScreen, type CanvasCamera } from './canvas-camera'
import type { Editor } from './engine'
import { interfacePreference, useInterfacePreferences } from './interface-preference'
import { shortcutPlatform } from './shortcut-profiles'
import type { Point } from './model'
import { quadEdgeMidpoint } from './quad-transform'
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

export function CanvasQuadTransform({ editor, view, paused = false }: { editor: Editor; view: CanvasCamera; paused?: boolean }) {
  const { uiMode } = useInterfacePreferences()
  const state = useSyncExternalStore(subscribeQuadTransform, quadTransformSnapshot, quadTransformSnapshot)
  const drag = useRef<{ pointerId: number; kind: 'corner' | 'edge'; index: number; hadButtons: boolean } | null>(null)
  useEditorReadOnly(editor)
  const locked = useSyncExternalStore(editor.subscribe, () => editor.readOnly || isProtectedPage(editor.state.doc, editor.state.page))
  const active = !locked && !paused && uiMode === 'sketch' && !!state && state.session === editor.sessionGeneration &&
    state.document === editor.state.doc.id && state.page === editor.state.page

  useEffect(() => {
    if ((uiMode !== 'sketch' || paused || locked) && quadTransformSnapshot()?.document === editor.state.doc.id) cancelQuadTransform(editor)
  }, [editor, paused, uiMode, locked, state])

  useEffect(() => {
    if (!active) { drag.current = null; return }
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return
      if (typeof document !== 'undefined' && document.querySelector('.local-home')) return
      if (event.target instanceof Element && event.target.closest('input,textarea,select,[contenteditable="true"],[role="dialog"],[role="alertdialog"],[role="menu"],[role="listbox"]')) return
      if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return
      if (event.key === 'Escape') {
        event.preventDefault(); event.stopImmediatePropagation()
        cancelQuadTransform(editor)
      } else if (event.key === 'Enter' && !event.repeat) {
        event.preventDefault(); event.stopImmediatePropagation()
        endQuadTransform(editor)
      }
    }
    const onBlur = () => {
      if (!drag.current) return
      drag.current = null
      finishQuadDrag(editor)
    }
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('blur', onBlur)
    return () => {
      window.removeEventListener('keydown', onKey, true)
      window.removeEventListener('blur', onBlur)
      drag.current = null
    }
  }, [active, editor])

  useEffect(() => () => { if (quadTransformSnapshot()) cancelQuadTransform(editor) }, [editor])
  if (!active || !state) return null

  const screenCorners = state.corners.map(corner => worldToScreen(view, quadTransformWorldPoint(editor, corner)))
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
  const stopDrag = () => {
    if (!drag.current) return
    drag.current = null
    finishQuadDrag(editor)
  }
  const begin = (event: React.PointerEvent<SVGElement>, kind: 'corner' | 'edge', index: number) => {
    if (event.button !== 0 || editor.readOnly) return
    event.preventDefault(); event.stopPropagation()
    drag.current = { pointerId: event.pointerId, kind, index, hadButtons: (event.buttons & 1) !== 0 }
    event.currentTarget.setPointerCapture?.(event.pointerId)
  }
  const move = (event: React.PointerEvent<SVGElement>) => {
    const current = drag.current
    if (!current || current.pointerId !== event.pointerId) return
    if (editor.readOnly || isProtectedPage(editor.state.doc, editor.state.page)) { drag.current = null; cancelQuadTransform(editor); return }
    if (current.hadButtons && (event.buttons & 1) === 0) {
      stopDrag()
      return
    }
    event.preventDefault(); event.stopPropagation()
    if (current.kind === 'edge') moveQuadEdge(editor, current.index, localPoint(event))
    else moveQuadCorner(editor, current.index, localPoint(event), {
      singleCorner: event.metaKey || event.ctrlKey,
    })
  }
  const finish = (event: React.PointerEvent<SVGElement>) => {
    if (drag.current?.pointerId !== event.pointerId) return
    event.preventDefault(); event.stopPropagation()
    drag.current = null
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId)
    finishQuadDrag(editor)
  }
  const lostCapture = (event: React.PointerEvent<SVGElement>) => {
    if (!drag.current) return
    if (event.pointerId !== undefined && drag.current.pointerId !== event.pointerId) return
    stopDrag()
  }
  const en = interfacePreference.getSnapshot().locale === 'en'
  const modKey = shortcutPlatform() === 'mac' ? '⌘' : 'Ctrl'
  return (
    <svg className="canvas-quad-transform" data-testid="quad-transform-overlay"
      style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', overflow: 'visible', pointerEvents: 'none', zIndex: 15 }}
      aria-label={en ? 'Four-corner transform' : '四角变换'}>
      <polygon data-testid="quad-transform-outline"
        points={screenCorners.map(point => `${point.x},${point.y}`).join(' ')}
        fill="none" stroke={SKETCH_SELECTION} strokeWidth={1.5} strokeDasharray="4 3" vectorEffect="non-scaling-stroke" />
      {screenCorners.map((point, index) => (
        <rect key={index} data-testid={`quad-transform-handle-${index}`}
          x={point.x - 5} y={point.y - 5} width={10} height={10} rx={1.5}
          fill="#ffffff" stroke={SKETCH_SELECTION} strokeWidth={1.5} style={{ pointerEvents: 'all', cursor: 'crosshair' }}
          onPointerDown={event => begin(event, 'corner', index)}
          onPointerMove={move} onPointerUp={finish} onPointerCancel={finish} onLostPointerCapture={lostCapture} />
      ))}
      {([0, 1, 2, 3] as const).map(index => {
        const world = quadEdgeMidpoint(state.corners, index)
        const point = worldToScreen(view, quadTransformWorldPoint(editor, world))
        return (
          <g key={`edge-${index}`} data-testid={`quad-transform-edge-handle-${index}`} data-quad-edge={index}
            style={{ pointerEvents: 'all', cursor: 'alias' }}
            onPointerDown={event => begin(event, 'edge', index)}
            onPointerMove={move} onPointerUp={finish} onPointerCancel={finish} onLostPointerCapture={lostCapture}>
            <rect data-testid={`quad-transform-handle-${4 + index}`} data-quad-edge={index}
              x={point.x - 4} y={point.y - 4} width={8} height={8} rx={1}
              transform={`rotate(45 ${point.x} ${point.y})`}
              fill="#ffffff" stroke={SKETCH_SELECTION} strokeWidth={1.5} style={{ pointerEvents: 'all' }} />
          </g>
        )
      })}
      <text x={screenCorners[0].x} y={screenCorners[0].y - 12} fill={SKETCH_SELECTION} fontSize={11}>
        {en ? `Transform · ${modKey} single corner · Enter apply · Esc cancel` : `四角变换 · ${modKey} 移动单角 · Enter 确认 · Esc 取消`}
      </text>
      {state.error && <text x={screenCorners[0].x} y={screenCorners[0].y - 26} fill="#bf3d34" fontSize={11}>{state.error}</text>}
    </svg>
  )
}
