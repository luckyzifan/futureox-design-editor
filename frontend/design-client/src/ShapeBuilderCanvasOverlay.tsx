import { useEditorReadOnly } from './editor-selectors'
import { isProtectedPage } from './fig-document'
import { editableOwnsKeyboard, modalOwnsKeyboard } from './modal-keyboard'
import { useSyncExternalStore, useCallback, useEffect, useRef, useState } from 'react'
import { cloneValue } from './draft'
import type { Editor } from './engine'
import { allParents, networkD } from './geometry'
import type { DesignDocument, Point } from './model'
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
  type ShapeBuilderTransport,
} from './shape-builder'
import { shapeBuilderSegmentRegions } from './shape-builder-picking'
import './shape-builder.css'

interface LiveTargetState {
  doc: DesignDocument
  ids: string[]
}

function eventPointerId(event: { pointerId?: number }): number {
  return typeof event.pointerId === 'number' ? event.pointerId : 0
}

function ownsTextInput(target: EventTarget | null): boolean {
  return (
    target instanceof Element &&
    !!target.closest('input,textarea,select,[contenteditable="true"],[role="textbox"],[role="dialog"]')
  )
}

/** Direct main-canvas Shape Builder tool overlay (Figma Draw live-commit model).
 * Operates in live world/camera space while preserving surrounding artboards,
 * layers, pan, and zoom. Each completed merge/erase gesture commits immediately
 * as one atomic undoable Editor edit; Escape cancels an active drag trail or
 * exits cleanly to Select keeping all completed work. */
interface ShapeBuilderCanvasProps {
  editor: Editor
  view: { x: number; y: number; zoom: number }
  size: { width: number; height: number }
  spaceHeld?: boolean
  transport?: ShapeBuilderTransport
}

export function ShapeBuilderCanvasOverlay(props: ShapeBuilderCanvasProps) {
  const { editor } = props
  useEditorReadOnly(editor)
  const blocked = useSyncExternalStore(editor.subscribe, () => editor.readOnly || isProtectedPage(editor.state.doc, editor.state.page))
  return blocked ? null : <EditableShapeBuilder {...props} />
}

function EditableShapeBuilder({ editor, view, size, spaceHeld = false, transport }: ShapeBuilderCanvasProps) {
  const { tr, locale } = useProfessionalDialogText()
  const en = locale === 'en'
  const svgRef = useRef<SVGSVGElement>(null)
  const sessionRef = useRef<ReturnType<typeof createShapeBuilderSession> | null>(null)
  if (!sessionRef.current) {
    sessionRef.current = createShapeBuilderSession(transport)
  }

  const aliveRef = useRef(true)
  const committingRef = useRef(false)
  const originRef = useRef({
    page: editor.state.page,
    session: editor.sessionGeneration,
  })
  const sessionStepsRef = useRef(0)
  const sessionRedoRef = useRef(0)
  const [sessionSteps, setSessionSteps] = useState(0)

  const [target, setTarget] = useState<LiveTargetState>(() => ({
    doc: editor.state.doc,
    ids: editor.state.selection,
  }))
  const targetRef = useRef(target)
  targetRef.current = target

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
  const computingRef = useRef(false)
  const computeSeqRef = useRef(0)
  const setComputingState = useCallback((next: boolean) => {
    computingRef.current = next
    setComputing(next)
  }, [])
  const [error, setError] = useState<string>(() => initialPreviewRef.current?.error ?? '')

  const [hoverId, setHoverId] = useState<string | null>(null)
  const [sweptIds, setSweptIds] = useState<string[]>([])
  const sweptRef = useRef<string[]>([])
  sweptRef.current = sweptIds

  const [trail, setTrail] = useState<Point[]>([])
  const [altHeld, setAltHeld] = useState(false)
  const [gestureMode, setGestureMode] = useState<ShapeBuilderMode | null>(null)
  const gestureModeRef = useRef<ShapeBuilderMode | null>(null)
  const draggingRef = useRef(false)
  const activePointerIdRef = useRef<number | null>(null)
  const rawPointerIdRef = useRef<number | null>(null)
  const lastWorldPointRef = useRef<Point | null>(null)

  const activeMode: ShapeBuilderMode = gestureMode ?? (altHeld ? 'erase' : 'merge')
  const zoom = Number.isFinite(view.zoom) && view.zoom > 0 ? view.zoom : 1

  const cancelActiveSweep = useCallback(() => {
    const pointerId = rawPointerIdRef.current
    draggingRef.current = false
    activePointerIdRef.current = null
    rawPointerIdRef.current = null
    lastWorldPointRef.current = null
    gestureModeRef.current = null
    setGestureMode(null)
    sweptRef.current = []
    setSweptIds([])
    setTrail([])
    if (pointerId !== null && svgRef.current?.hasPointerCapture?.(pointerId)) {
      svgRef.current.releasePointerCapture(pointerId)
    }
  }, [])

  useEffect(() => {
    if (!spaceHeld) return
    cancelActiveSweep()
    setHoverId(null)
  }, [spaceHeld, cancelActiveSweep])

  // Keep live target synced with editor doc/selection; external document/page/session changes reset session undo depth.
  useEffect(() => {
    return editor.subscribe(() => {
      if (committingRef.current) return
      const curOrigin = originRef.current
      const curTarget = targetRef.current
      const docChanged = curTarget.doc !== editor.state.doc
      const pageOrSessionChanged =
        curOrigin.page !== editor.state.page || curOrigin.session !== editor.sessionGeneration
      const selectionChanged =
        curTarget.ids.length !== editor.state.selection.length ||
        curTarget.ids.some((id, i) => id !== editor.state.selection[i])
      if (!docChanged && !pageOrSessionChanged && !selectionChanged) return
      if (docChanged || pageOrSessionChanged) {
        sessionStepsRef.current = 0
        sessionRedoRef.current = 0
        setSessionSteps(0)
        originRef.current = {
          page: editor.state.page,
          session: editor.sessionGeneration,
        }
      }
      const next = { doc: editor.state.doc, ids: editor.state.selection }
      targetRef.current = next
      setTarget(next)
    })
  }, [editor])

  // Cancellable region decomposition whenever live doc/selection changes.
  useEffect(() => {
    const session = sessionRef.current
    if (!session) return
    const seq = ++computeSeqRef.current
    if (!target.ids.length) {
      session.cancel()
      setComputingState(false)
      setPreview(null)
      setHoverId(null)
      setSweptIds([])
      setError(sessionStepsRef.current > 0 ? '' : '请选择 1–64 个不重复的形状')
      return
    }
    let active = true
    setComputingState(true)
    session
      .preview(target.doc, target.ids)
      .then((next) => {
        if (!active) return
        setPreview(next)
        setError('')
        if (computeSeqRef.current === seq) setComputingState(false)
      })
      .catch((err) => {
        if (!active) return
        if (err instanceof ShapeBuilderCancelledError) {
          if (computeSeqRef.current === seq) setComputingState(false)
          return
        }
        setPreview(null)
        setError(err instanceof Error ? err.message : String(err))
        if (computeSeqRef.current === seq) setComputingState(false)
      })
    return () => {
      active = false
    }
  }, [target.doc, target.ids, setComputingState])

  useEffect(() => {
    aliveRef.current = true
    const session = sessionRef.current
    return () => {
      aliveRef.current = false
      session?.dispose()
    }
  }, [])

  const undoSessionStep = useCallback(() => {
    if (sessionStepsRef.current <= 0 || !editor.canUndo) return
    sessionRef.current?.cancel()
    cancelActiveSweep()
    setHoverId(null)
    setError('')
    committingRef.current = true
    try {
      editor.undo()
      if (editor.state.tool !== 'shape-builder') editor.set({ tool: 'shape-builder' })
    } finally {
      committingRef.current = false
    }
    sessionStepsRef.current -= 1
    sessionRedoRef.current += 1
    setSessionSteps(sessionStepsRef.current)
    const next = { doc: editor.state.doc, ids: editor.state.selection }
    targetRef.current = next
    setTarget(next)
  }, [editor, cancelActiveSweep])

  const redoSessionStep = useCallback(() => {
    if (sessionRedoRef.current <= 0 || !editor.canRedo) return
    sessionRef.current?.cancel()
    cancelActiveSweep()
    setHoverId(null)
    setError('')
    committingRef.current = true
    try {
      editor.redo()
      if (editor.state.tool !== 'shape-builder') editor.set({ tool: 'shape-builder' })
    } finally {
      committingRef.current = false
    }
    sessionStepsRef.current += 1
    sessionRedoRef.current -= 1
    setSessionSteps(sessionStepsRef.current)
    const next = { doc: editor.state.doc, ids: editor.state.selection }
    targetRef.current = next
    setTarget(next)
  }, [editor, cancelActiveSweep])

  const exitKeepWork = useCallback(() => {
    sessionRef.current?.cancel()
    cancelActiveSweep()
    setHoverId(null)
    editor.set({ tool: 'select' })
  }, [editor, cancelActiveSweep])

  const revertAndExit = useCallback(() => {
    sessionRef.current?.cancel()
    cancelActiveSweep()
    setHoverId(null)
    setError('')
    const stepsToRevert = sessionStepsRef.current
    sessionStepsRef.current = 0
    sessionRedoRef.current = 0
    setSessionSteps(0)
    if (stepsToRevert > 0) {
      committingRef.current = true
      try {
        for (let i = 0; i < stepsToRevert && editor.canUndo; i++) {
          editor.undo()
        }
      } finally {
        committingRef.current = false
      }
    }
    editor.set({ tool: 'select' })
  }, [editor, cancelActiveSweep])

  // Capture-phase keyboard handler for Escape, Enter, session Cmd+Z/Shift+Cmd+Z, and Alt modifier indicator.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || e.keyCode === 229 || editor.readOnly ||
          editableOwnsKeyboard(e.target) || modalOwnsKeyboard(e.target)) return
      if (e.key === 'Alt') {
        setAltHeld(true)
        if (draggingRef.current) {
          gestureModeRef.current = 'erase'
          setGestureMode('erase')
        }
        return
      }
      if (e.code === 'Space' && !e.metaKey && !e.ctrlKey && !e.altKey && !ownsTextInput(e.target)) {
        if (draggingRef.current) {
          cancelActiveSweep()
          setHoverId(null)
        }
        return
      }
      if (e.key === 'Escape') {
        if (e.defaultPrevented || ownsTextInput(e.target)) return
        const upperModal = document.querySelector('[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"], .command-search, .feature-backdrop, .canvas-context-menu')
        if (upperModal) return
        e.preventDefault()
        e.stopImmediatePropagation()
        if (draggingRef.current) {
          cancelActiveSweep()
        } else {
          exitKeepWork()
        }
        return
      }
      if (e.key === 'Enter' && !e.metaKey && !e.ctrlKey && !e.shiftKey && !ownsTextInput(e.target)) {
        e.preventDefault()
        e.stopImmediatePropagation()
        exitKeepWork()
        return
      }
      // Intercept Mod+Z / Shift+Mod+Z / Ctrl+Y so undo/redo steps through Shape
      // Builder commits and never leaks into pre-session outer editor history.
      if ((e.metaKey || e.ctrlKey) && !e.altKey && !ownsTextInput(e.target)) {
        const key = e.key.toLowerCase()
        if (key === 'z' && !e.shiftKey) {
          e.preventDefault()
          e.stopImmediatePropagation()
          undoSessionStep()
          return
        }
        if ((key === 'z' && e.shiftKey) || (key === 'y' && !e.shiftKey && e.ctrlKey && !e.metaKey)) {
          e.preventDefault()
          e.stopImmediatePropagation()
          redoSessionStep()
          return
        }
      }
    }
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key === 'Alt') {
        setAltHeld(false)
        if (draggingRef.current) {
          gestureModeRef.current = 'merge'
          setGestureMode('merge')
        }
      }
    }
    const onBlur = () => {
      setAltHeld(false)
      cancelActiveSweep()
      setHoverId(null)
    }
    window.addEventListener('keydown', onKeyDown, true)
    window.addEventListener('keyup', onKeyUp, true)
    window.addEventListener('blur', onBlur)
    return () => {
      window.removeEventListener('keydown', onKeyDown, true)
      window.removeEventListener('keyup', onKeyUp, true)
      window.removeEventListener('blur', onBlur)
    }
  }, [cancelActiveSweep, exitKeepWork, undoSessionStep, redoSessionStep])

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
      cancelActiveSweep()
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  const finishGesture = async (finalAltKey: boolean) => {
    if (!draggingRef.current || computingRef.current) return
    const chosen = sweptRef.current
    const mode: ShapeBuilderMode = finalAltKey ? 'erase' : (gestureModeRef.current ?? 'merge')
    const curPreview = previewRef.current
    const beforeDoc = editor.state.doc
    const beforeIds = editor.state.selection
    const beforePage = editor.state.page
    const beforeSession = editor.sessionGeneration

    cancelActiveSweep()

    if (!chosen.length || !curPreview || !beforeIds.length) return
    if (editor.interactionActive || editor.state.busy) {
      setError('请先结束当前编辑再应用形状构建')
      return
    }
    const session = sessionRef.current
    if (!session) return

    const seq = ++computeSeqRef.current
    const clearComputing = () => {
      if (computeSeqRef.current === seq) setComputingState(false)
    }

    try {
      setComputingState(true)
      const applied = await session.apply(beforeDoc, curPreview, chosen, mode)
      if (!aliveRef.current) return
      if (
        editor.state.doc !== beforeDoc ||
        editor.state.page !== beforePage ||
        editor.sessionGeneration !== beforeSession
      ) {
        clearComputing()
        setError('文档已变化，请关闭后重新打开')
        return
      }
      if (editor.interactionActive || editor.state.busy) {
        clearComputing()
        setError('请先结束当前编辑再应用形状构建')
        return
      }
      const parents = allParents(beforeDoc)
      const parent = parents.get(beforeIds[0])
      const originSiblings = parent
        ? (beforeDoc.nodes[parent]?.children ||
            beforeDoc.pages.find((p) => p.id === parent)?.children)
        : undefined
      if (!parent || !originSiblings) {
        clearComputing()
        setError('形状构建需要同一容器中的图层')
        return
      }
      const orderedOriginIds = [...beforeIds].sort(
        (a, b) => originSiblings.indexOf(a) - originSiblings.indexOf(b),
      )
      const insertAt = Math.min(...orderedOriginIds.map((id) => originSiblings.indexOf(id)))
      const finalNodes = applied.ids.map((id) => cloneValue(applied.doc.nodes[id])).filter(Boolean)
      const targetSchema = applied.doc.schemaVersion
      const label = mode === 'erase' ? '形状构建：删除区域' : '形状构建：合并区域'

      committingRef.current = true
      let result: ReturnType<Editor['change']>
      try {
        result = editor.change(
          label,
          (draft) => {
            if (targetSchema > draft.schemaVersion) {
              draft.schemaVersion = targetSchema
            }
            const siblings =
              draft.nodes[parent]?.children ||
              draft.pages.find((p) => p.id === parent)?.children
            if (!siblings) return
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
      } finally {
        committingRef.current = false
      }

      if (result.status !== 'committed') {
        clearComputing()
        setError(result.status === 'rejected' ? result.message : '请先结束当前编辑')
        return
      }

      sessionStepsRef.current += 1
      sessionRedoRef.current = 0
      setSessionSteps(sessionStepsRef.current)
      const nextTarget = { doc: editor.state.doc, ids: editor.state.selection }
      targetRef.current = nextTarget
      setTarget(nextTarget)
      setError('')
    } catch (err) {
      if (err instanceof ShapeBuilderCancelledError) {
        clearComputing()
        return
      }
      clearComputing()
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
        data-inactive={!preview ? 'true' : undefined}
        width={size.width > 0 ? size.width : '100%'}
        height={size.height > 0 ? size.height : '100%'}
        aria-label={tr('可选择的形状区域')}
        onPointerDown={(e) => {
          if (editor.readOnly || spaceHeld || computingRef.current || draggingRef.current || e.button !== 0 || !previewRef.current) return
          e.stopPropagation()
          e.preventDefault()
          const mode: ShapeBuilderMode = e.altKey ? 'erase' : 'merge'
          setAltHeld(e.altKey)
          gestureModeRef.current = mode
          setGestureMode(mode)
          setError('')
          draggingRef.current = true
          activePointerIdRef.current = eventPointerId(e)
          rawPointerIdRef.current = typeof e.pointerId === 'number' ? e.pointerId : null
          lastWorldPointRef.current = null
          sweptRef.current = []
          setSweptIds([])
          setTrail([])
          if (typeof e.pointerId === 'number') svgRef.current?.setPointerCapture?.(e.pointerId)
          sweepSample(e)
        }}
        onPointerMove={(e) => {
          setAltHeld(e.altKey)
          if (draggingRef.current) {
            if (activePointerIdRef.current !== eventPointerId(e)) return
            if (spaceHeld || computingRef.current) {
              cancelActiveSweep()
              setHoverId(null)
              return
            }
            e.stopPropagation()
            const nextMode: ShapeBuilderMode = e.altKey ? 'erase' : 'merge'
            gestureModeRef.current = nextMode
            setGestureMode(nextMode)
            const coalesced = e.nativeEvent.getCoalescedEvents?.() ?? []
            for (const sample of coalesced) sweepSample(sample)
            if (draggingRef.current) sweepSample(e)
            return
          }
          if (computingRef.current) {
            setHoverId(null)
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
          if (!draggingRef.current || activePointerIdRef.current !== eventPointerId(e) || e.button !== 0) return
          e.stopPropagation()
          sweepSample(e)
          void finishGesture(e.altKey)
        }}
        onPointerCancel={(e) => {
          if (!draggingRef.current || activePointerIdRef.current !== eventPointerId(e)) return
          cancelActiveSweep()
        }}
        onLostPointerCapture={(e) => {
          if (!draggingRef.current || activePointerIdRef.current !== eventPointerId(e)) return
          cancelActiveSweep()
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
            const fill = isSwept
              ? activeMode === 'erase'
                ? 'rgba(244, 63, 94, 0.44)'
                : 'rgba(59, 130, 246, 0.40)'
              : isHovered
                ? activeMode === 'erase'
                  ? 'rgba(244, 63, 94, 0.28)'
                  : 'rgba(37, 99, 235, 0.24)'
                : 'rgba(148, 163, 184, 0.08)'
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
                fillOpacity={1}
                stroke={stroke}
                strokeWidth={(isSwept || isHovered ? 2 : 1.15) / zoom}
                strokeDasharray={
                  !isSwept && !isHovered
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
          disabled={computing}
          onClick={revertAndExit}
        >
          {sessionSteps > 0 ? (en ? 'Revert' : '撤销修改') : tr('取消')}
        </button>
        <button
          type="button"
          data-testid="shape-builder-commit"
          data-primary="true"
          disabled={computing}
          onClick={exitKeepWork}
        >
          {tr('完成')} (Enter / Esc)
        </button>
      </div>
    </div>
  )
}
