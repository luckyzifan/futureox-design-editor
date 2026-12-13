import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { cloneValue } from './draft'
import type { Editor } from './engine'
import { allParents, networkD } from './geometry'
import type { DesignDocument, Point } from './model'
import { pendingEditsChanged, registerPendingEdit } from './pending-edits'
import {
  shapeRegionLabel,
  shapeSelectionSummary,
  useProfessionalDialogText,
} from './professional-dialog-messages'
import {
  createShapeBuilderSession,
  previewShapeBuilder,
  ShapeBuilderCancelledError,
  type ShapeBuilderMode,
  type ShapeBuilderPreview,
  type ShapeBuilderRegion,
  type ShapeBuilderTransport,
} from './shape-builder'
import { shapeBuilderSegmentRegions } from './shape-builder-picking'
import './shape-builder.css'

interface WorkingSessionState {
  doc: DesignDocument
  ids: string[]
  dirty: boolean
  lastMode: ShapeBuilderMode
}

function ownsTextInput(target: EventTarget | null): boolean {
  return (
    target instanceof Element &&
    !!target.closest('input,textarea,select,[contenteditable="true"],[role="textbox"],[role="dialog"]')
  )
}

function regionPreviewFill(doc: DesignDocument, preview: ShapeBuilderPreview, region: ShapeBuilderRegion): string {
  const style = region.styleSource
  const source = style ? preview.nodes[style.node] : preview.nodes[Math.max(...region.sources)]
  if (!source) return 'rgba(59, 130, 246, 0.22)'
  if (style?.stroke !== undefined && source.strokes[style.stroke]?.paint.visible) {
    return source.strokes[style.stroke].paint.color || '#334155'
  }
  const topFill = [...source.fills].reverse().find((p) => p.visible)
  if (!topFill) return 'rgba(59, 130, 246, 0.22)'
  if (topFill.kind === 'solid') return topFill.color
  if (topFill.stops?.length) return topFill.stops[0].color
  return topFill.color || 'rgba(59, 130, 246, 0.28)'
  void doc
}

/** Direct main-canvas Shape Builder tool overlay (G9 compliant).
 * Operates in live world/camera space while preserving surrounding artboards,
 * layers, pan, and zoom. Commits as one atomic Editor undo entry on Enter or
 * tool exit; Escape cancels with zero document mutation. */
export function ShapeBuilderCanvasOverlay({
  editor,
  view,
  size,
  spaceHeld = false,
  transport,
}: {
  editor: Editor
  view: { x: number; y: number; zoom: number }
  size: { width: number; height: number }
  spaceHeld?: boolean
  transport?: ShapeBuilderTransport
}) {
  const { tr, locale } = useProfessionalDialogText()
  const en = locale === 'en'
  const svgRef = useRef<SVGSVGElement>(null)
  const sessionRef = useRef<ReturnType<typeof createShapeBuilderSession> | null>(null)
  if (!sessionRef.current) {
    sessionRef.current = createShapeBuilderSession(transport)
  }

  const originRef = useRef({
    doc: editor.state.doc,
    ids: editor.state.selection,
    page: editor.state.page,
    session: editor.sessionGeneration,
  })

  const [working, setWorking] = useState<WorkingSessionState>(() => ({
    doc: editor.state.doc,
    ids: editor.state.selection,
    dirty: false,
    lastMode: 'merge',
  }))
  const workingRef = useRef(working)
  workingRef.current = working
  const draftHistoryRef = useRef<{ past: WorkingSessionState[]; future: WorkingSessionState[] }>({
    past: [],
    future: [],
  })

  const initialPreviewRef = useRef<{ value: ShapeBuilderPreview | null; error: string } | null>(null)
  if (!initialPreviewRef.current) {
    if (!editor.state.selection.length) {
      initialPreviewRef.current = { value: null, error: '请选择 1–64 个不重复的形状' }
    } else if (editor.state.selection.length <= 16 && !transport) {
      try {
        initialPreviewRef.current = {
          value: previewShapeBuilder(editor.state.doc, editor.state.selection),
          error: '',
        }
      } catch (e) {
        initialPreviewRef.current = {
          value: null,
          error: e instanceof Error ? e.message : String(e),
        }
      }
    } else {
      initialPreviewRef.current = { value: null, error: '' }
    }
  }

  const [preview, setPreview] = useState<ShapeBuilderPreview | null>(
    () => initialPreviewRef.current!.value,
  )
  const previewRef = useRef(preview)
  previewRef.current = preview

  const [computing, setComputing] = useState(false)
  const [error, setError] = useState<string>(() => initialPreviewRef.current!.error)

  const [hoverId, setHoverId] = useState<string | null>(null)
  const [sweptIds, setSweptIds] = useState<string[]>([])
  const sweptRef = useRef<string[]>([])
  sweptRef.current = sweptIds

  const [trail, setTrail] = useState<Point[]>([])
  const [altHeld, setAltHeld] = useState(false)
  const [gestureMode, setGestureMode] = useState<ShapeBuilderMode | null>(null)
  const gestureModeRef = useRef<ShapeBuilderMode | null>(null)
  const draggingRef = useRef(false)
  const lastWorldPointRef = useRef<Point | null>(null)

  const activeMode: ShapeBuilderMode = gestureMode ?? (altHeld ? 'erase' : 'merge')
  const zoom = Number.isFinite(view.zoom) && view.zoom > 0 ? view.zoom : 1

  // Re-sync origin when selection or document changes while no uncommitted edits exist.
  useEffect(() => {
    return editor.subscribe(() => {
      if (workingRef.current.dirty) return
      const cur = originRef.current
      if (
        cur.doc === editor.state.doc &&
        cur.page === editor.state.page &&
        cur.session === editor.sessionGeneration &&
        cur.ids.length === editor.state.selection.length &&
        cur.ids.every((id, i) => id === editor.state.selection[i])
      ) {
        return
      }
      originRef.current = {
        doc: editor.state.doc,
        ids: editor.state.selection,
        page: editor.state.page,
        session: editor.sessionGeneration,
      }
      draftHistoryRef.current = { past: [], future: [] }
      setWorking({
        doc: editor.state.doc,
        ids: editor.state.selection,
        dirty: false,
        lastMode: 'merge',
      })
    })
  }, [editor])

  // Cancellable region decomposition whenever working doc/ids change.
  useEffect(() => {
    const session = sessionRef.current!
    if (!working.ids.length) {
      session.cancel()
      setComputing(false)
      setPreview(null)
      setHoverId(null)
      setSweptIds([])
      setError(working.dirty ? '' : '请选择 1–64 个不重复的形状')
      return
    }
    let active = true
    setComputing(true)
    session
      .preview(working.doc, working.ids)
      .then((next) => {
        if (!active) return
        setPreview(next)
        setError('')
        setComputing(false)
      })
      .catch((err) => {
        if (!active || err instanceof ShapeBuilderCancelledError) return
        setPreview(null)
        setError(err instanceof Error ? err.message : String(err))
        setComputing(false)
      })
    return () => {
      active = false
    }
  }, [working.doc, working.ids, working.dirty])

  useEffect(() => {
    const session = sessionRef.current
    return () => {
      session?.dispose()
    }
  }, [])

  const commitToEditor = useCallback((): boolean => {
    const state = workingRef.current
    if (!state.dirty) return true
    const origin = originRef.current
    if (
      editor.state.doc !== origin.doc ||
      editor.state.page !== origin.page ||
      editor.sessionGeneration !== origin.session
    ) {
      setError('文档已变化，请关闭后重新打开')
      return false
    }
    if (editor.interactionActive || editor.state.busy) {
      setError('请先结束当前编辑再应用形状构建')
      return false
    }
    const parents = allParents(origin.doc)
    const parent = parents.get(origin.ids[0])
    if (!parent) {
      setError('形状构建需要同一容器中的图层')
      return false
    }
    const originSiblings =
      origin.doc.nodes[parent]?.children ||
      origin.doc.pages.find((p) => p.id === parent)?.children
    if (!originSiblings) {
      setError('形状构建需要同一容器中的图层')
      return false
    }
    const orderedOriginIds = [...origin.ids].sort(
      (a, b) => originSiblings.indexOf(a) - originSiblings.indexOf(b),
    )
    const insertAt = Math.min(...orderedOriginIds.map((id) => originSiblings.indexOf(id)))
    const finalNodes = state.ids.map((id) => cloneValue(state.doc.nodes[id])).filter(Boolean)
    const targetSchema = state.doc.schemaVersion
    const label =
      state.lastMode === 'erase' ? '形状构建：删除区域' : '形状构建：合并区域'

    const result = editor.change(
      label,
      (draft) => {
        if (targetSchema > draft.schemaVersion) {
          draft.schemaVersion = targetSchema
        }
        const siblings =
          draft.nodes[parent]?.children ||
          draft.pages.find((p) => p.id === parent)!.children
        const keep = siblings.filter((id) => !orderedOriginIds.includes(id))
        keep.splice(
          Math.max(0, Math.min(insertAt, keep.length)),
          0,
          ...finalNodes.map((n) => n.id),
        )
        siblings.splice(0, siblings.length, ...keep)
        for (const id of orderedOriginIds) delete draft.nodes[id]
        for (const n of finalNodes) draft.nodes[n.id] = n
      },
      finalNodes.map((n) => n.id),
    )

    if (result.status !== 'committed') {
      setError(result.status === 'rejected' ? result.message : '请先结束当前编辑')
      return false
    }

    originRef.current = {
      doc: editor.state.doc,
      ids: editor.state.selection,
      page: editor.state.page,
      session: editor.sessionGeneration,
    }
    workingRef.current = {
      doc: editor.state.doc,
      ids: editor.state.selection,
      dirty: false,
      lastMode: state.lastMode,
    }
    draftHistoryRef.current = { past: [], future: [] }
    setWorking(workingRef.current)
    pendingEditsChanged(editor)
    return true
  }, [editor])

  const undoDraft = useCallback(() => {
    const history = draftHistoryRef.current
    if (!history.past.length) return
    sessionRef.current?.cancel()
    draggingRef.current = false
    lastWorldPointRef.current = null
    gestureModeRef.current = null
    setGestureMode(null)
    sweptRef.current = []
    setSweptIds([])
    setTrail([])
    setHoverId(null)
    setError('')
    const previous = history.past.pop()!
    history.future.push(workingRef.current)
    workingRef.current = previous
    setWorking(previous)
    pendingEditsChanged(editor)
  }, [editor])

  const redoDraft = useCallback(() => {
    const history = draftHistoryRef.current
    if (!history.future.length) return
    sessionRef.current?.cancel()
    draggingRef.current = false
    lastWorldPointRef.current = null
    gestureModeRef.current = null
    setGestureMode(null)
    sweptRef.current = []
    setSweptIds([])
    setTrail([])
    setHoverId(null)
    setError('')
    const next = history.future.pop()!
    history.past.push(workingRef.current)
    workingRef.current = next
    setWorking(next)
    pendingEditsChanged(editor)
  }, [editor])

  const cancelSession = useCallback(() => {
    sessionRef.current?.cancel()
    draggingRef.current = false
    lastWorldPointRef.current = null
    setGestureMode(null)
    setSweptIds([])
    setTrail([])
    setHoverId(null)
    draftHistoryRef.current = { past: [], future: [] }
    const origin = originRef.current
    workingRef.current = {
      doc: origin.doc,
      ids: origin.ids,
      dirty: false,
      lastMode: 'merge',
    }
    setWorking(workingRef.current)
    pendingEditsChanged(editor)
    editor.set({ tool: 'select' })
  }, [editor])

  const commitAndExit = useCallback(() => {
    if (commitToEditor()) {
      editor.set({ tool: 'select' })
    }
  }, [commitToEditor, editor])

  // Register pending edit so tool switches (e.g. pressing V) and save/export commit atomically!
  useLayoutEffect(() => {
    return registerPendingEdit(editor, {
      dirty: () => workingRef.current.dirty,
      commit: () => commitToEditor(),
    })
  }, [editor, commitToEditor])

  // Capture-phase keyboard handler for Escape, Enter, and Alt modifier indicator.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Alt') {
        setAltHeld(true)
        if (draggingRef.current) setGestureMode('erase')
        return
      }
      if (e.key === 'Escape') {
        if (e.defaultPrevented || ownsTextInput(e.target)) return
        const upperModal = document.querySelector('[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"], .command-search, .feature-backdrop, .canvas-context-menu')
        if (upperModal) return
        e.preventDefault()
        e.stopImmediatePropagation()
        cancelSession()
        return
      }
      if (e.key === 'Enter' && !e.metaKey && !e.ctrlKey && !e.shiftKey && !ownsTextInput(e.target)) {
        e.preventDefault()
        e.stopImmediatePropagation()
        commitAndExit()
        return
      }
      // Intercept Mod+Z / Shift+Mod+Z / Ctrl+Y so undo/redo acts on the Shape
      // Builder gesture draft stack and never leaks through to outer editor.undo().
      if ((e.metaKey || e.ctrlKey) && !e.altKey && !ownsTextInput(e.target)) {
        const key = e.key.toLowerCase()
        if (key === 'z' && !e.shiftKey) {
          e.preventDefault()
          e.stopImmediatePropagation()
          undoDraft()
          return
        }
        if ((key === 'z' && e.shiftKey) || (key === 'y' && !e.shiftKey && e.ctrlKey && !e.metaKey)) {
          e.preventDefault()
          e.stopImmediatePropagation()
          redoDraft()
          return
        }
      }
    }
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key === 'Alt') {
        setAltHeld(false)
        if (draggingRef.current) setGestureMode('merge')
      }
    }
    const onBlur = () => setAltHeld(false)
    window.addEventListener('keydown', onKeyDown, true)
    window.addEventListener('keyup', onKeyUp, true)
    window.addEventListener('blur', onBlur)
    return () => {
      window.removeEventListener('keydown', onKeyDown, true)
      window.removeEventListener('keyup', onKeyUp, true)
      window.removeEventListener('blur', onBlur)
    }
  }, [cancelSession, commitAndExit, undoDraft, redoDraft])

  const clientToWorld = (e: { clientX: number; clientY: number }): Point | null => {
    const rect = svgRef.current?.getBoundingClientRect()
    if (!rect) return null
    const x = (e.clientX - rect.left - view.x) / zoom
    const y = (e.clientY - rect.top - view.y) / zoom
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null
    return { x, y }
  }

  const sweepSample = (sample: { clientX: number; clientY: number }) => {
    const curPreview = previewRef.current
    const pt = clientToWorld(sample)
    if (!curPreview || !pt) return
    try {
      const from = lastWorldPointRef.current ?? pt
      const hits = shapeBuilderSegmentRegions(curPreview.regions, from, pt, curPreview.cacheId)
      lastWorldPointRef.current = pt
      setTrail((prev) => (prev.length > 512 ? [...prev.slice(-511), pt] : [...prev, pt]))
      if (hits.length) {
        const next = [...new Set([...sweptRef.current, ...hits])]
        sweptRef.current = next
        setSweptIds(next)
      }
    } catch (err) {
      draggingRef.current = false
      lastWorldPointRef.current = null
      setGestureMode(null)
      setSweptIds([])
      setTrail([])
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  const finishGesture = async (finalAltKey: boolean) => {
    if (!draggingRef.current) return
    const chosen = sweptRef.current
    const mode: ShapeBuilderMode = finalAltKey ? 'erase' : (gestureModeRef.current ?? 'merge')
    const curPreview = previewRef.current
    const curWorking = workingRef.current

    draggingRef.current = false
    lastWorldPointRef.current = null
    gestureModeRef.current = null
    setGestureMode(null)
    sweptRef.current = []
    setSweptIds([])
    setTrail([])

    if (!chosen.length || !curPreview) return

    try {
      setComputing(true)
      const applied = await sessionRef.current!.apply(curWorking.doc, curPreview, chosen, mode)
      const nextState: WorkingSessionState = {
        doc: applied.doc,
        ids: applied.ids,
        dirty: true,
        lastMode: mode,
      }
      const history = draftHistoryRef.current
      history.past.push(curWorking)
      if (history.past.length > 64) history.past.shift()
      history.future = []
      workingRef.current = nextState
      setWorking(nextState)
      pendingEditsChanged(editor)
      setError('')
    } catch (err) {
      if (err instanceof ShapeBuilderCancelledError) return
      setComputing(false)
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  const sweptSet = new Set(sweptIds)

  return (
    <div className="shape-builder-canvas-overlay" data-testid="shape-builder-canvas-overlay">
      <svg
        ref={svgRef}
        className="shape-builder-canvas-svg"
        data-testid="shape-builder-canvas-svg"
        data-erase={activeMode === 'erase' ? 'true' : undefined}
        data-panning={spaceHeld ? 'true' : undefined}
        width={size.width > 0 ? size.width : '100%'}
        height={size.height > 0 ? size.height : '100%'}
        aria-label={tr('可选择的形状区域')}
        onPointerDown={(e) => {
          if (spaceHeld || e.button !== 0) return
          e.stopPropagation()
          e.preventDefault()
          const mode: ShapeBuilderMode = e.altKey ? 'erase' : 'merge'
          setAltHeld(e.altKey)
          gestureModeRef.current = mode
          setGestureMode(mode)
          setError('')
          draggingRef.current = true
          lastWorldPointRef.current = null
          sweptRef.current = []
          setSweptIds([])
          setTrail([])
          svgRef.current?.setPointerCapture?.(e.pointerId)
          sweepSample(e)
        }}
        onPointerMove={(e) => {
          setAltHeld(e.altKey)
          if (draggingRef.current) {
            e.stopPropagation()
            const nextMode: ShapeBuilderMode = e.altKey ? 'erase' : 'merge'
            gestureModeRef.current = nextMode
            setGestureMode(nextMode)
            const coalesced = e.nativeEvent.getCoalescedEvents?.() ?? []
            for (const sample of coalesced) sweepSample(sample)
            if (draggingRef.current) sweepSample(e)
            return
          }
          const curPreview = previewRef.current
          const pt = clientToWorld(e)
          if (!curPreview || !pt) {
            setHoverId(null)
            return
          }
          try {
            const hits = shapeBuilderSegmentRegions(curPreview.regions, pt, pt, curPreview.cacheId)
            setHoverId(hits[0] ?? null)
          } catch {
            setHoverId(null)
          }
        }}
        onPointerUp={(e) => {
          if (!draggingRef.current) return
          e.stopPropagation()
          sweepSample(e)
          if (svgRef.current?.hasPointerCapture?.(e.pointerId)) {
            svgRef.current.releasePointerCapture(e.pointerId)
          }
          void finishGesture(e.altKey)
        }}
        onPointerCancel={() => {
          draggingRef.current = false
          lastWorldPointRef.current = null
          setGestureMode(null)
          setSweptIds([])
          setTrail([])
        }}
        onPointerLeave={() => {
          if (!draggingRef.current) setHoverId(null)
        }}
      >
        <g
          data-testid="shape-builder-world-group"
          transform={`translate(${view.x} ${view.y}) scale(${zoom})`}
        >
          {preview?.regions.map((region) => {
            const isSwept = sweptSet.has(region.id)
            const isHovered = hoverId === region.id
            const baseFill = working.dirty
              ? regionPreviewFill(working.doc, preview, region)
              : 'rgba(148, 163, 184, 0.08)'
            const fill = isSwept
              ? activeMode === 'erase'
                ? 'rgba(244, 63, 94, 0.44)'
                : 'rgba(59, 130, 246, 0.40)'
              : isHovered
                ? activeMode === 'erase'
                  ? 'rgba(244, 63, 94, 0.28)'
                  : 'rgba(37, 99, 235, 0.24)'
                : baseFill
            const stroke = isSwept || isHovered
              ? activeMode === 'erase'
                ? '#e11d48'
                : '#2563eb'
              : '#0d99ff'
            return (
              <path
                key={region.id}
                data-region-id={region.id}
                data-region-hovered={isHovered ? 'true' : undefined}
                data-region-swept={isSwept ? 'true' : undefined}
                aria-label={shapeRegionLabel(region.id, locale)}
                d={networkD(region.network)}
                fillRule="evenodd"
                fill={fill}
                fillOpacity={working.dirty && !isSwept && !isHovered ? 0.78 : 1}
                stroke={stroke}
                strokeWidth={(isSwept || isHovered ? 2 : 1.15) / zoom}
                strokeDasharray={
                  !working.dirty && !isSwept && !isHovered
                    ? `${4 / zoom} ${3 / zoom}`
                    : undefined
                }
              />
            )
          })}
          {trail.length > 1 && (
            <polyline
              data-testid="shape-builder-sweep-trail"
              points={trail.map((p) => `${p.x},${p.y}`).join(' ')}
              fill="none"
              stroke={activeMode === 'erase' ? '#e11d48' : '#2563eb'}
              strokeWidth={2 / zoom}
              strokeLinecap="round"
              strokeLinejoin="round"
              pointerEvents="none"
            />
          )}
        </g>
      </svg>

      <div
        className="shape-builder-canvas-hud"
        data-testid="shape-builder-hud"
        onPointerDown={(e) => e.stopPropagation()}
        onDoubleClick={(e) => e.stopPropagation()}
      >
        <strong>{tr('形状构建器')}</strong>
        <span data-badge={activeMode} data-testid="shape-builder-mode-badge">
          {activeMode === 'erase'
            ? en
              ? 'Erase (Alt)'
              : '擦除 (Alt)'
            : en
              ? 'Merge'
              : '合并'}
        </span>
        <span role="status" data-testid="shape-builder-status">
          {computing
            ? en
              ? 'Computing regions…'
              : '正在分解区域…'
            : shapeSelectionSummary(sweptIds.length, preview?.regions.length ?? 0, locale)}
        </span>
        {!!preview?.warnings.length && (
          <div className="shape-builder-canvas-warnings" data-testid="shape-builder-warnings">
            {preview.warnings.map((w) => (
              <span key={w}>{tr(w)}</span>
            ))}
          </div>
        )}
        {error && <span role="alert">{tr(error)}</span>}
        <button
          type="button"
          data-testid="shape-builder-cancel"
          onClick={cancelSession}
        >
          {tr('取消')} (Esc)
        </button>
        <button
          type="button"
          data-testid="shape-builder-commit"
          data-primary="true"
          disabled={!working.dirty || computing}
          onClick={commitAndExit}
        >
          {tr('完成')} (Enter)
        </button>
      </div>
    </div>
  )
}
