import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type PointerEvent as ReactPointerEvent } from 'react'
import { GitBranch, Lasso, Scissors, Spline, X } from 'lucide-react'
import { toolGlyph, type GlyphIcon } from './chrome-icons'
import { useEditorPanelSlice, useEditorReadOnly } from './editor-selectors'
import './figma-vector-edit.css'
import type { Editor, Tool } from './engine'
import { editablePointNetwork } from './editable-network'
import { rebaseMatrix } from './canvas-rebase'
import { add, matrixString, sub, worldMatrix } from './geometry'
import { kernelSvgPaths } from './kernel/picking'
import type { DesignNode, Matrix, Point } from './model'
import { isCompositionKey } from './modal-keyboard'
import { commitPendingEdits } from './pending-edits'
import { createProtectedNodeScope, isProtectedPage, protectedNodeReason } from './protected-node'
import { rotateCopiesTargetIsCurrent } from './sketch-rotate-copies'
import { interfacePreference } from './interface-preference'
import {
  adjustMakeGridPreview, computeMakeGridPreviewRects, getMakeGridPreview, makeGridTargetIsCurrent, subscribeMakeGridPreview,
  type MakeGridOptions, type MakeGridPreviewState,
} from './sketch-make-grid'
import {
  computeRotateCopyPreviewOutlines,
  findScissorsAnchor,
  findPaintBucketHoverFace,
  findScissorsHoverSegment,
  getRotateCopiesPreview,
  isVectorBranchArmed,
  isVectorEditableNode,
  setVectorBranchArmed,
  subscribeRotateCopiesPreview,
  subscribeVectorBranch,
  updateRotateCopiesCenter,
  vectorNetworkStats,
  type PaintBucketHover,
  type RotateCopiesPreviewState,
  type ScissorsAnchorHit,
  type ScissorsHoverHit,
} from './vector-editing-depth'
import { useInterfacePreferences } from './interface-preference'

export function useRotateCopiesPreview(editor: Editor): RotateCopiesPreviewState | null {
  const [preview, setPreview] = useState<RotateCopiesPreviewState | null>(() => getRotateCopiesPreview(editor))
  useEffect(() => {
    setPreview(getRotateCopiesPreview(editor))
    return subscribeRotateCopiesPreview(editor, () => setPreview(getRotateCopiesPreview(editor)))
  }, [editor])
  return preview
}

export function useMakeGridPreview(editor: Editor): MakeGridPreviewState | null {
  const [preview, setPreview] = useState<MakeGridPreviewState | null>(() => getMakeGridPreview(editor))
  useEffect(() => {
    setPreview(getMakeGridPreview(editor))
    return subscribeMakeGridPreview(editor, () => setPreview(getMakeGridPreview(editor)))
  }, [editor])
  return preview
}

export function useVectorBranchArmed(editor: Editor): boolean {
  const [armed, setArmed] = useState(() => isVectorBranchArmed(editor))
  useEffect(() => {
    setArmed(isVectorBranchArmed(editor))
    return subscribeVectorBranch(editor, () => setArmed(isVectorBranchArmed(editor)))
  }, [editor])
  return armed
}

export function VectorEditBar({
  editor,
  node,
  tool,
  locale,
  mode = 'figma',
  embedded = false, disabled = false, onTool, onDone,
}: {
  editor: Editor
  node: DesignNode
  tool: Tool
  locale: 'zh-CN' | 'en'
  /** The Sketch layout edits anchors through the Sketch inspector and must not
   * expose the Figma network sub-tools that close that inspector section. */
  mode?: 'figma' | 'sketch'
  /** Embedded bars live inside the docking toolbelt instead of floating. */
  embedded?: boolean
  disabled?: boolean
  onTool?: (tool: Tool) => void
  onDone?: () => void
}) {
  const en = locale === 'en'
  const readOnly = useEditorReadOnly(editor)
  const panelState = useEditorPanelSlice(
    editor,
    panel => ({ doc: panel.doc, page: panel.page, busy: panel.busy, interactionActive: editor.interactionActive }),
  )
  const protectedTarget = useMemo(() => {
    if (isProtectedPage(panelState.doc, panelState.page)) return true
    const parents = editor.parentMap(panelState.doc)
    return protectedNodeReason(panelState.doc, node.id, createProtectedNodeScope(panelState.doc, parents)) !== null
  }, [editor, panelState.doc, panelState.page, node.id])
  const editBlocked = disabled || readOnly || protectedTarget || panelState.busy || panelState.interactionActive
  const doneDisabled = disabled || panelState.busy || panelState.interactionActive
  const canMutateVector = () => {
    if (disabled || editor.readOnly || editor.interactionActive || editor.state.busy) return false
    const liveDoc = editor.state.doc
    if (isProtectedPage(liveDoc, editor.state.page)) return false
    const parents = editor.parentMap(liveDoc)
    return protectedNodeReason(liveDoc, node.id, createProtectedNodeScope(liveDoc, parents)) === null
  }
  const armed = useVectorBranchArmed(editor)
  const stats = useMemo(() => {
    try { return vectorNetworkStats(editablePointNetwork(node)) } catch { return null }
  }, [node])
  useEffect(() => {
    if (tool !== 'vector' || mode === 'sketch' || editBlocked) setVectorBranchArmed(editor, false)
  }, [editor, tool, mode, editBlocked])

  const switchTool = (next: Tool) => {
    if (next === 'select') {
      if (disabled || editor.interactionActive || editor.state.busy) return
    } else if (!canMutateVector()) {
      return
    }
    if (!commitPendingEdits(editor)) return
    if (next !== 'select' && !canMutateVector()) return
    setVectorBranchArmed(editor, false)
    if (next === 'select' && onDone) return onDone()
    if (onTool) return onTool(next)
    if (next === 'select') editor.set({ tool: 'select', editingVertex: null, editingVertices: [] })
    else editor.set({ tool: next })
  }
  const armBranch = () => {
    if (!canMutateVector()) return
    if (!commitPendingEdits(editor)) return
    if (!canMutateVector()) return
    editor.set({ tool: 'vector' })
    if (!editor.state.editingVertex) {
      editor.notify(en ? 'Select an anchor, then click the canvas to branch a new edge.' : '请先选择锚点，再在画布上点击以分叉新边')
    }
    setVectorBranchArmed(editor, true)
  }
  const figmaTools: { id: Tool | 'branch'; label: string; title: string; icon: GlyphIcon }[] = [
    { id: 'vector', label: en ? 'Move' : '移动', title: en ? 'Edit anchors and handles (V)' : '编辑锚点与手柄 (V)', icon: toolGlyph.select },
    { id: 'vector-lasso', label: en ? 'Lasso' : '套索', title: en ? 'Lasso select anchors (Q)' : '套索选择 (Q)', icon: Lasso },
    { id: 'pen', label: en ? 'Pen' : '钢笔', title: en ? 'Add path points with the pen (P)' : '用钢笔添加路径点 (P)', icon: toolGlyph.pen },
    { id: 'paint-bucket', label: en ? 'Paint' : '油漆桶', title: en ? 'Fill or clear a closed face (B)' : '为闭合面独立填色或清除 (B)', icon: toolGlyph['paint-bucket'] },
    { id: 'bend', label: en ? 'Bend' : '弯折', title: en ? 'Bend a path segment' : '拖弯路径边', icon: Spline },
    { id: 'cut', label: en ? 'Cut' : '剪刀', title: en ? 'Cut the hovered path edge' : '剪断悬停的路径边', icon: Scissors },
    { id: 'eraser', label: en ? 'Erase' : '橡皮擦', title: en ? 'Erase path or layer (E)' : '橡皮擦 (E)', icon: toolGlyph.eraser },
    { id: 'branch', label: en ? 'Branch' : '分叉', title: en ? 'Pull a new edge from the selected anchor' : '从所选锚点拉出新的一条边', icon: GitBranch },
  ]
  // Sketch edits anchor types in the right inspector; only the point-edit
  // session and its completion belong on a Sketch-adapted bar.
  const sketchTools: { id: Tool | 'branch'; label: string; title: string; icon: GlyphIcon }[] = [
    { id: 'vector', label: en ? 'Edit points' : '编辑锚点', title: en ? 'Edit anchor points and curves' : '编辑锚点与曲线', icon: toolGlyph.select },
    { id: 'paint-bucket', label: en ? 'Bucket' : '油漆桶', title: en ? 'Fill or clear a closed face' : '为闭合面独立填色或清除', icon: toolGlyph['paint-bucket'] },
    { id: 'cut', label: en ? 'Scissors' : '剪刀', title: en ? 'Cut the hovered path edge' : '剪断悬停的路径边', icon: Scissors },
  ]
  const tools = mode === 'sketch' ? sketchTools : figmaTools
  return (
    <div
      className={`vector-edit-bar${embedded ? ' vector-edit-bar-embedded' : ''}`}
      data-testid="vector-edit-toolbar"
      data-ui-mode={mode}
      data-branch-armed={armed ? 'true' : 'false'}
      role={embedded ? 'group' : 'toolbar'}
      aria-label={en ? 'Vector network editing' : '矢量网络编辑'}
      onPointerDown={event => event.stopPropagation()}
    >
      <div className="vector-edit-bar-tools">
        {tools.map(item => {
          const Icon = item.icon
          const active = item.id === 'branch' ? armed : tool === item.id
          return (
            <button
              key={item.id}
              type="button"
              data-tool={item.id} disabled={editBlocked}
              data-testid={`vector-edit-${item.id}`}
              aria-label={item.label}
              className={active ? 'active' : undefined}
              aria-pressed={active}
              title={item.title}
              onClick={() => item.id === 'branch' ? armBranch() : switchTool(item.id)}
            >
              <Icon size={15} aria-hidden="true" />
              <span>{item.label}</span>
            </button>
          )
        })}
      </div>
      {armed && <span className="vector-edit-bar-stats" data-testid="vector-branch-hint">{en ? 'Click to branch' : '点击分叉'}</span>}
      {stats && !armed && (
        <span className="vector-edit-bar-stats" data-testid="vector-network-stats">
          {en
            ? `${stats.vertexCount}V · ${stats.edgeCount}E${stats.hubVertexIds.length ? ` · ${stats.hubVertexIds.length} hub` : ''}`
            : `${stats.vertexCount} 点 · ${stats.edgeCount} 边${stats.hubVertexIds.length ? ` · ${stats.hubVertexIds.length} 分叉` : ''}`}
        </span>
      )}
      <button type="button" className="vector-edit-bar-done" data-tool="done" data-testid="vector-edit-done"
        aria-label={en ? 'Done' : '完成'} title={en ? 'Done (Esc / Enter)' : '完成 (Esc / Enter)'}
        disabled={doneDisabled} onClick={() => switchTool('select')}>
        <X size={14} aria-hidden="true" />
        <span>{en ? 'Done' : '完成'}</span>
      </button>
    </div>
  )
}

export type VectorHoverProbe = {
  zoom: number
  worldFromClient: (clientX: number, clientY: number) => Point | null
  hit: (world: Point) => string | null
  node: (id: string) => DesignNode | undefined
  matrix: (id: string) => Matrix | null
  cutMatrix: (id: string) => Matrix | null
}

type ScissorsHit = ScissorsHoverHit | ScissorsAnchorHit

function sameScissors(a: ScissorsHit | null, b: ScissorsHit | null) {
  if (a === b) return true
  if (!a || !b || a.nodeId !== b.nodeId ||
      Math.abs(a.cutPointWorld.x - b.cutPointWorld.x) >= 0.5 || Math.abs(a.cutPointWorld.y - b.cutPointWorld.y) >= 0.5) return false
  if ('vertexId' in a) return 'vertexId' in b && a.vertexId === b.vertexId
  return 'edgeId' in b && a.edgeId === b.edgeId && Math.abs(a.parameter - b.parameter) < 0.004
}

export function VectorPathHover({
  editor,
  hostRef,
  probeRef,
  zoom,
  origin,
}: {
  editor: Editor
  hostRef: { readonly current: HTMLElement | null }
  probeRef: { readonly current: VectorHoverProbe }
  zoom: number
  origin?: Point
}) {
  const ox = origin?.x ?? 0, oy = origin?.y ?? 0
  const [scissors, setScissors] = useState<ScissorsHit | null>(null)
  const [bucket, setBucket] = useState<PaintBucketHover | null>(null)
  const [bendHover, setBendHover] = useState<ScissorsHoverHit | null>(null)
  const tool = editor.state.tool
  const { uiMode } = useInterfacePreferences()
  useEffect(() => {
    if (uiMode === 'sketch' && tool === 'cut') return editor.subscribeEdits(() => setScissors(null))
  }, [editor, uiMode, tool])
  useEffect(() => {
    if (tool !== 'cut') setScissors(null)
    if (tool !== 'paint-bucket') setBucket(null)
    if (tool !== 'bend') setBendHover(null)
  }, [tool])
  useEffect(() => {
    const host = hostRef.current
    if (!host) return
    let frame = 0
    let alive = true
    let lastX = Number.NaN
    let lastY = Number.NaN
    const publish = (
      nextScissors: ScissorsHit | null,
      nextBucket: PaintBucketHover | null,
      nextBend: ScissorsHoverHit | null = null,
    ) => {
      if (!alive) return
      setScissors(previous => sameScissors(previous, nextScissors) ? previous : nextScissors)
      setBucket(previous => previous?.nodeId === nextBucket?.nodeId && previous?.d === nextBucket?.d ? previous : nextBucket)
      setBendHover(previous => sameScissors(previous, nextBend) ? previous : nextBend)
    }
    const sample = () => {
      frame = 0
      const tool = editor.state.tool
      const probe = probeRef.current
      if (!probe || (tool !== 'cut' && tool !== 'paint-bucket' && tool !== 'bend')) { publish(null, null, null); return }
      if (editor.readOnly || editor.state.busy || editor.interactionActive || isProtectedPage(editor.state.doc, editor.state.page)) {
        publish(null, null, null)
        return
      }
      const world = probe.worldFromClient(lastX, lastY)
      if (!world) { publish(null, null, null); return }
      const doc = editor.state.doc
      const scope = createProtectedNodeScope(doc, editor.parentMap(doc))
      const isAllowedNode = (candidate: DesignNode | undefined): candidate is DesignNode =>
        !!candidate && isVectorEditableNode(candidate) && protectedNodeReason(doc, candidate.id, scope) === null
      if (tool === 'cut') {
        const anchor = interfacePreference.getSnapshot().uiMode === 'figma'
          ? findScissorsAnchor(editor, world, probe.zoom, probe.cutMatrix) : null
        if (anchor) { publish(anchor.hit, null, null); return }
        const chosen = editor.state.selection.length === 1 ? probe.node(editor.state.selection[0]) : undefined
        const id = isAllowedNode(chosen) ? chosen.id : probe.hit(world)
        const node = id ? probe.node(id) : undefined
        const matrix = id ? probe.matrix(id) : null
        publish(isAllowedNode(node) && matrix ? findScissorsHoverSegment(node, matrix, world, probe.zoom) : null, null, null)
        return
      }
      if (tool === 'bend') {
        const selected = editor.state.selection.length === 1 ? editor.state.selection[0] : probe.hit(world)
        const node = selected ? probe.node(selected) : undefined
        const matrix = selected ? probe.matrix(selected) : null
        publish(null, null, isAllowedNode(node) && matrix ? findScissorsHoverSegment(node, matrix, world, probe.zoom) : null)
        return
      }
      const selected = editor.state.selection.length === 1 ? editor.state.selection[0] : probe.hit(world)
      const node = selected ? probe.node(selected) : undefined
      const matrix = selected ? probe.matrix(selected) : null
      publish(null, isAllowedNode(node) && matrix ? findPaintBucketHoverFace(node, matrix, world, probe.zoom) : null, null)
    }
    const onMove = (event: PointerEvent) => {
      if (event.buttons !== 0) return
      const tool = editor.state.tool
      if (tool !== 'cut' && tool !== 'paint-bucket' && tool !== 'bend') return
      if (Math.hypot(event.clientX - lastX, event.clientY - lastY) < 2) return
      lastX = event.clientX
      lastY = event.clientY
      if (!frame) frame = requestAnimationFrame(sample)
    }
    const clear = () => {
      cancelAnimationFrame(frame)
      frame = 0
      publish(null, null, null)
    }
    host.addEventListener('pointermove', onMove)
    host.addEventListener('pointerleave', clear)
    // Window blur, wheel zoom, and a live pan invalidate the cached screen
    // sample just like leaving the host.
    window.addEventListener('blur', clear)
    host.addEventListener('wheel', clear, { passive: true })
    return () => {
      alive = false
      cancelAnimationFrame(frame)
      host.removeEventListener('pointermove', onMove)
      host.removeEventListener('pointerleave', clear)
      window.removeEventListener('blur', clear)
      host.removeEventListener('wheel', clear)
    }
  }, [editor, hostRef, probeRef, tool])
  return (
    <>
      {scissors && (
        <g data-testid={'edgeId' in scissors ? 'scissors-hover-edge' : 'scissors-hover-anchor'}
          data-node-id={scissors.nodeId} data-edge-id={'edgeId' in scissors ? scissors.edgeId : undefined} pointerEvents="none">
          {'edgeId' in scissors && <g transform={matrixString(rebaseMatrix(scissors.matrix, ox, oy))}>
            <path d={scissors.d} fill="none" stroke="#ef4444" strokeWidth={3 / zoom} strokeLinecap="round" />
          </g>}
          <circle data-testid="scissors-cut-marker" cx={scissors.cutPointWorld.x - ox} cy={scissors.cutPointWorld.y - oy} r={5 / zoom} fill="#ffffff" stroke="#ef4444" strokeWidth={1.75 / zoom} />
        </g>
      )}
      {bendHover && (
        <g data-testid="bend-hover-edge" data-node-id={bendHover.nodeId} data-edge-id={bendHover.edgeId} pointerEvents="none">
          <g transform={matrixString(rebaseMatrix(bendHover.matrix, ox, oy))}>
            <path d={bendHover.d} fill="none" stroke="#0d99ff" strokeWidth={2.5 / zoom} strokeLinecap="round" />
          </g>
          <circle data-testid="bend-midpoint-preview" cx={bendHover.cutPointWorld.x - ox} cy={bendHover.cutPointWorld.y - oy} r={4 / zoom} fill="#ffffff" stroke="#0d99ff" strokeWidth={1.5 / zoom} />
        </g>
      )}
      {bucket && (
        <g data-testid="paint-bucket-hover" data-node-id={bucket.nodeId} pointerEvents="none" transform={matrixString(rebaseMatrix(bucket.matrix, ox, oy))}>
          <path d={bucket.d} fill="#0d99ff33" stroke="#0d99ff" strokeWidth={1.5 / zoom} />
        </g>
      )}
    </>
  )
}

/** Offset Path keeps the source contour visible while the inspected layer
 * previews the offset result: a dashed overlay of the geometry without
 * `pathOffset`, in the same place and transform as the live layer. */
export function OffsetPathOriginalPreview({ editor, zoom, origin }: { editor: Editor; zoom: number; origin?: Point }) {
  const ox = origin?.x ?? 0, oy = origin?.y ?? 0
  const state = useSyncExternalStore(editor.subscribe, editor.snapshot)
  const node = state.selection.length === 1 ? state.doc.nodes[state.selection[0]] : undefined
  const original = useMemo(() => {
    if (!node || !node.pathOffset) return null
    const clone: DesignNode = { ...node }
    delete clone.pathOffset
    return clone
  }, [node])
  if (!node || !original) return null
  const paths = kernelSvgPaths(original)
  const d = paths?.stroke || paths?.fill
  if (!d) return null
  let matrix: Matrix
  try { matrix = worldMatrix(state.doc, node.id) } catch { return null }
  if (!matrix.every(Number.isFinite)) return null
  return (
    <g data-testid="offset-path-original-preview" transform={matrixString(rebaseMatrix(matrix, ox, oy))} pointerEvents="none">
      <path d={d} fill="none" stroke="#0d99ff" strokeOpacity={0.7}
        strokeWidth={1 / zoom} strokeDasharray={`${3 / zoom} ${3 / zoom}`} />
    </g>
  )
}

export function MakeGridCanvasPreview({ editor, zoom, locale, origin }: {
  editor: Editor
  zoom: number
  locale: 'zh-CN' | 'en'
  origin?: Point
}) {
  const ox = origin?.x ?? 0, oy = origin?.y ?? 0
  const preview = useMakeGridPreview(editor)
  const current = !!preview && makeGridTargetIsCurrent(editor, preview.target)
  const rects = useMemo(
    () => preview && current ? computeMakeGridPreviewRects(preview.target, preview.options) : [],
    [preview, current],
  )
  type DragMode = 'columns' | 'rows' | 'corner'
  const drag = useRef<{
    pointerId: number; mode: DragMode; startX: number; startY: number
    options: MakeGridOptions; matrix: Matrix
    cellWidth: number; cellHeight: number
    target: SVGGElement; detach: () => void
  } | null>(null)
  const finishGridDrag = (revert: boolean) => {
    const active = drag.current
    if (!active) return
    drag.current = null
    active.detach()
    try {
      if (active.target.hasPointerCapture?.(active.pointerId)) active.target.releasePointerCapture(active.pointerId)
    } catch (error) { void error }
    if (revert) adjustMakeGridPreview(editor, active.options)
  }
  const finishGridDragRef = useRef(finishGridDrag)
  finishGridDragRef.current = finishGridDrag
  useEffect(() => () => { finishGridDragRef.current(false) }, [])
  if (!preview || !current || !rects.length) return null
  const added = rects.filter(rect => !rect.existing).length
  const matrix = rects[0].transform
  const pureTranslation = matrix[0] === 1 && matrix[1] === 0 && matrix[2] === 0 && matrix[3] === 1
  const scale = ((Math.hypot(matrix[0], matrix[1]) + Math.hypot(matrix[2], matrix[3])) / 2) || 1
  const strokeScale = pureTranslation ? zoom : zoom * scale
  const minX = Math.min(...rects.map(rect => rect.x)), maxX = Math.max(...rects.map(rect => rect.x + rect.width))
  const minY = Math.min(...rects.map(rect => rect.y)), maxY = Math.max(...rects.map(rect => rect.y + rect.height))
  const { existing, cellWidth, cellHeight } = preview.target.source
  const begin = (event: ReactPointerEvent<SVGGElement>, mode: DragMode) => {
    if (event.button !== 0 || event.isPrimary === false || drag.current) return
    event.preventDefault()
    event.stopPropagation()
    const target = event.currentTarget
    const onBlur = () => finishGridDragRef.current(false)
    const onKeyDown = (keyEvent: KeyboardEvent) => {
      if (keyEvent.key !== 'Escape' || isCompositionKey(keyEvent) || !drag.current) return
      keyEvent.preventDefault()
      keyEvent.stopPropagation()
      keyEvent.stopImmediatePropagation()
      finishGridDragRef.current(true)
    }
    window.addEventListener('blur', onBlur)
    window.addEventListener('keydown', onKeyDown, true)
    const detach = () => {
      window.removeEventListener('blur', onBlur)
      window.removeEventListener('keydown', onKeyDown, true)
    }
    drag.current = {
      pointerId: event.pointerId, mode, startX: event.clientX, startY: event.clientY,
      options: { ...preview.options }, matrix, cellWidth, cellHeight, target, detach,
    }
    target.setPointerCapture?.(event.pointerId)
  }
  const move = (event: ReactPointerEvent<SVGGElement>) => {
    const active = drag.current
    if (!active || active.pointerId !== event.pointerId) return
    event.preventDefault()
    event.stopPropagation()
    // Screen -> world -> parent-local. A rotated parent still derives the
    // lattice step in its own axes, not from screen x/y alone.
    const dxWorld = (event.clientX - active.startX) / zoom
    const dyWorld = (event.clientY - active.startY) / zoom
    const [a, b, c, d] = active.matrix
    const determinant = a * d - b * c
    if (!Number.isFinite(determinant) || Math.abs(determinant) < 1e-9) return
    const localDX = (dxWorld * d - dyWorld * c) / determinant
    const localDY = (a * dyWorld - b * dxWorld) / determinant
    const columnsStep = Math.max(1, active.cellWidth + active.options.gapX)
    const rowsStep = Math.max(1, active.cellHeight + active.options.gapY)
    const columnDelta = Math.round(localDX / columnsStep)
    const rowDelta = Math.round(localDY / rowsStep)
    const next: MakeGridOptions = { ...active.options }
    if (event.altKey) {
      if (active.mode !== 'rows') next.gapX = Math.max(-1e6, Math.min(1e6, Math.round((active.options.gapX + localDX) * 100) / 100))
      if (active.mode !== 'columns') next.gapY = Math.max(-1e6, Math.min(1e6, Math.round((active.options.gapY + localDY) * 100) / 100))
    } else {
      if (active.mode !== 'rows') next.columns = Math.max(existing.columns, active.options.columns + columnDelta)
      if (active.mode !== 'columns') next.rows = Math.max(existing.rows, active.options.rows + rowDelta)
    }
    adjustMakeGridPreview(editor, next)
  }
  const end = (event: ReactPointerEvent<SVGGElement>, revert = false) => {
    if (drag.current?.pointerId !== event.pointerId) return
    finishGridDrag(revert)
  }
  const handle = (mode: DragMode, x: number, y: number, cursor: string, testId: string) =>
    <g data-testid={testId} data-make-grid-handle={mode} pointerEvents="all" style={{ cursor }}
      onPointerDown={event => begin(event, mode)} onPointerMove={move}
      onPointerUp={event => end(event, false)} onPointerCancel={event => end(event, true)}
      onLostPointerCapture={event => end(event, false)}>
      <circle cx={x} cy={y} r={11 / zoom} fill="transparent" />
      <circle cx={x} cy={y} r={4 / zoom} fill="#ffffff" stroke="#0d99ff" strokeWidth={1 / zoom} />
      <title>{mode === 'corner'
        ? (locale === 'en' ? 'Drag rows and columns; Option-drag spacing' : '拖拽调整行列；按住 Option 调整间距')
        : mode === 'columns'
          ? (locale === 'en' ? 'Drag columns; Option-drag horizontal spacing' : '拖拽调整列数；按住 Option 调整水平间距')
          : (locale === 'en' ? 'Drag rows; Option-drag vertical spacing' : '拖拽调整行数；按住 Option 调整垂直间距')}</title>
    </g>
  return (
    <g data-testid="make-grid-preview-overlay" data-added-copies={added} pointerEvents="none">
      <g transform={pureTranslation ? undefined : matrixString(rebaseMatrix(matrix, ox, oy))}>
        {rects.map(rect => rect.existing ? (
          <rect key={`${rect.row}:${rect.column}`} data-testid="make-grid-existing" data-row={rect.row} data-column={rect.column}
            x={pureTranslation ? rect.x - ox : rect.localX} y={pureTranslation ? rect.y - oy : rect.localY}
            width={pureTranslation ? rect.width : rect.localWidth} height={pureTranslation ? rect.height : rect.localHeight}
            fill="none" stroke="#0d99ff88" strokeWidth={1 / strokeScale} />
        ) : (
          <rect key={`${rect.row}:${rect.column}`} data-testid="make-grid-ghost" data-row={rect.row} data-column={rect.column}
            x={pureTranslation ? rect.x - ox : rect.localX} y={pureTranslation ? rect.y - oy : rect.localY}
            width={pureTranslation ? rect.width : rect.localWidth} height={pureTranslation ? rect.height : rect.localHeight}
            fill="#0d99ff14" stroke="#0d99ff" strokeWidth={1.25 / strokeScale} strokeDasharray={`${4 / strokeScale} ${2.5 / strokeScale}`} />
        ))}
      </g>
      <text x={rects[0].x - ox} y={rects[0].y - oy - 6 / zoom} fontSize={11 / zoom} fill="#0d99ff">
        {locale === 'en' ? `${preview.options.rows} × ${preview.options.columns} · ${added} new` : `${preview.options.rows} × ${preview.options.columns} · 新增 ${added}`}
      </text>
      {handle('columns', maxX - ox, (minY + maxY) / 2 - oy, 'ew-resize', 'make-grid-handle-columns')}
      {handle('rows', (minX + maxX) / 2 - ox, maxY - oy, 'ns-resize', 'make-grid-handle-rows')}
      {handle('corner', maxX - ox, maxY - oy, 'nwse-resize', 'make-grid-handle-corner')}
    </g>
  )
}

export function RotateCopiesCanvasPreview({
  editor,
  zoom,
  worldFromEvent,
  locale,
  origin,
}: {
  editor: Editor
  zoom: number
  worldFromEvent: (event: { clientX: number; clientY: number }) => Point
  locale: 'zh-CN' | 'en'
  origin?: Point
}) {
  const ox = origin?.x ?? 0, oy = origin?.y ?? 0
  const preview = useRotateCopiesPreview(editor)
  const pivotDrag = useRef<{ pointer: number; center: Point; grab: Point; target: SVGGElement; detach: () => void } | null>(null)
  const pendingDragPoint = useRef<{ clientX: number; clientY: number } | null>(null)
  const dragFrame = useRef(0)
  const finishPivotDrag = (revert: boolean) => {
    const active = pivotDrag.current
    if (dragFrame.current) {
      cancelAnimationFrame(dragFrame.current)
      dragFrame.current = 0
    }
    pendingDragPoint.current = null
    if (!active) return
    pivotDrag.current = null
    active.detach()
    try {
      if (active.target.hasPointerCapture?.(active.pointer)) active.target.releasePointerCapture(active.pointer)
    } catch (error) { void error }
    if (revert) updateRotateCopiesCenter(editor, active.center)
  }
  const finishPivotDragRef = useRef(finishPivotDrag)
  finishPivotDragRef.current = finishPivotDrag
  useEffect(() => () => { finishPivotDragRef.current(false) }, [])
  const current = !!preview && rotateCopiesTargetIsCurrent(editor, preview.target)
  const items = useMemo(
    () => preview && current ? computeRotateCopyPreviewOutlines(preview.target, preview.copies, preview.center) : [],
    [preview, current],
  )
  if (!preview || !current || !items.length) return null
  const center = preview.center
  const applyDragPoint = (coords: { clientX: number; clientY: number }) => {
    const active = pivotDrag.current
    if (!active) return
    const point = add(active.center, sub(worldFromEvent(coords), active.grab))
    if (Number.isFinite(point.x) && Number.isFinite(point.y)) updateRotateCopiesCenter(editor, point)
  }
  const flushDrag = (coords?: { clientX: number; clientY: number }) => {
    if (dragFrame.current) {
      cancelAnimationFrame(dragFrame.current)
      dragFrame.current = 0
    }
    const target = coords ?? pendingDragPoint.current
    pendingDragPoint.current = null
    if (target) applyDragPoint(target)
  }
  const scheduleDrag = (event: ReactPointerEvent<SVGGElement>) => {
    pendingDragPoint.current = { clientX: event.clientX, clientY: event.clientY }
    if (typeof requestAnimationFrame !== 'function') {
      flushDrag()
      return
    }
    if (!dragFrame.current) {
      dragFrame.current = requestAnimationFrame(() => {
        dragFrame.current = 0
        const next = pendingDragPoint.current
        pendingDragPoint.current = null
        if (next) applyDragPoint(next)
      })
    }
  }
  return (
    <g data-testid="rotate-copies-preview-overlay">
      {items.map(item => (
        <g key={item.copyIndex} data-testid="rotate-copies-ghost" data-copy-index={item.copyIndex} pointerEvents="none">
          <line x1={center.x - ox} y1={center.y - oy} x2={item.centroid.x - ox} y2={item.centroid.y - oy} stroke="#0d99ff" strokeWidth={1 / zoom} strokeDasharray={`${3 / zoom} ${3 / zoom}`} />
          {item.polygons.map((poly, index) => (
            <polygon key={index} points={poly.map(point => `${point.x - ox},${point.y - oy}`).join(' ')} fill="#0d99ff18" stroke="#0d99ff" strokeWidth={1.25 / zoom} strokeDasharray={`${4 / zoom} ${2.5 / zoom}`} />
          ))}
        </g>
      ))}
      <g
        data-testid="rotate-copies-pivot"
        transform={`translate(${center.x - ox} ${center.y - oy})`}
        style={{ cursor: 'move' }}
        onPointerDown={event => {
          event.stopPropagation()
          event.preventDefault()
          if (event.button !== 0 || !event.isPrimary || pivotDrag.current) return
          const target = event.currentTarget
          const onBlur = () => finishPivotDragRef.current(false)
          const onKeyDown = (keyEvent: KeyboardEvent) => {
            if (keyEvent.key !== 'Escape' || isCompositionKey(keyEvent) || !pivotDrag.current) return
            keyEvent.preventDefault()
            keyEvent.stopPropagation()
            keyEvent.stopImmediatePropagation()
            finishPivotDragRef.current(true)
          }
          window.addEventListener('blur', onBlur)
          window.addEventListener('keydown', onKeyDown, true)
          const detach = () => {
            window.removeEventListener('blur', onBlur)
            window.removeEventListener('keydown', onKeyDown, true)
          }
          target.setPointerCapture?.(event.pointerId)
          pivotDrag.current = { pointer: event.pointerId, center: { ...center }, grab: worldFromEvent(event), target, detach }
        }}
        onPointerMove={event => {
          if (pivotDrag.current?.pointer !== event.pointerId) return
          event.stopPropagation()
          scheduleDrag(event)
        }}
        onPointerUp={event => {
          if (pivotDrag.current?.pointer !== event.pointerId) return
          event.stopPropagation()
          flushDrag({ clientX: event.clientX, clientY: event.clientY })
          finishPivotDrag(false)
        }}
        onPointerCancel={event => {
          if (pivotDrag.current?.pointer !== event.pointerId) return
          event.stopPropagation()
          finishPivotDrag(true)
        }}
        onLostPointerCapture={event => {
          if (pivotDrag.current?.pointer !== event.pointerId) return
          finishPivotDrag(false)
        }}
      >
        <circle r={12 / zoom} fill="transparent" pointerEvents="all" />
        <circle r={5 / zoom} fill="#ffffff" stroke="#0d99ff" strokeWidth={1.5 / zoom} />
        <path d={`M${-9 / zoom} 0 H${9 / zoom} M0 ${-9 / zoom} V${9 / zoom}`} fill="none" stroke="#0d99ff" strokeWidth={1.25 / zoom} />
        <title>{locale === 'en' ? 'Drag the Rotate Copies center' : '拖动旋转副本中心点'}</title>
      </g>
    </g>
  )
}
