import { useProfessionalDialogText, shapeRegionLabel, shapeSelectionSummary } from './professional-dialog-messages'
import { AppSelect } from './AppSelect'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { Editor } from './engine'
import { bounds, networkD } from './geometry'
import { applyShapeBuilder, previewShapeBuilder, type ShapeBuilderMode } from './shape-builder'
import { shapeBuilderSegmentRegions } from './shape-builder-picking'
import type { Point } from './model'
import { hasPendingEdits } from './pending-edits'
import { useEditorReadOnly } from './editor-selectors'
import { isPlainKey, primaryBackdropPress, modalKeyDown, modalPopoverOwnsNode } from './modal-keyboard'
import './shape-builder.css'

/** Shared Web/Electron dialog host retained alongside the main-canvas tool.
 * Hover and drag act on connected curve regions; source document stays intact until Apply. */
export function ShapeBuilderDialog({ editor, onClose }: { editor: Editor; onClose: () => void }) {
  const { tr, locale } = useProfessionalDialogText()
  const snapshot = useRef({ doc: editor.state.doc, page: editor.state.page, session: editor.sessionGeneration })
  const readOnly = useEditorReadOnly(editor)
  const preview = useMemo(() => {
    if (readOnly) return { value:null, error:'只读文档无法使用形状构建器' }
    try {
      return { value: previewShapeBuilder(snapshot.current.doc, editor.state.selection), error: '' }
    } catch (e) {
      return { value: null, error: String(e instanceof Error ? e.message : e) }
    }
  }, [editor, readOnly])
  const [selected, setSelected] = useState<string[]>([])
  const [hover, setHover] = useState<string | null>(null)
  const [error, setError] = useState('')
  const [mode, setMode] = useState<ShapeBuilderMode>('merge')
  const [gestureMode, setGestureMode] = useState<ShapeBuilderMode | null>(null)
  const [altHeld, setAltHeld] = useState(false)
  const activeMode: ShapeBuilderMode = gestureMode ?? (altHeld ? 'erase' : mode)
  const dragging = useRef<number | null>(null)
  const dialog = useRef<HTMLElement>(null)
  const svg = useRef<SVGSVGElement>(null)
  const lastPointer = useRef<Point | null>(null)

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Alt') setAltHeld(true)
    }
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.key === 'Alt' || !event.altKey) setAltHeld(false)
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
  }, [])

  useLayoutEffect(() => {
    const previous = document.activeElement as HTMLElement | null
    const background = Array.from(document.body.children)
      .filter((e) => !e.contains(dialog.current))
      .map((e) => ({ e, inert: e.getAttribute('inert') }))
    background.forEach(({ e }) => e.setAttribute('inert', ''))
    const retain = (e: FocusEvent) => {
      if (e.target instanceof Node && !dialog.current?.contains(e.target) && !modalPopoverOwnsNode(e.target)) dialog.current?.focus()
    }
    document.addEventListener('focusin', retain)
    dialog.current?.focus()
    return () => {
      document.removeEventListener('focusin', retain)
      background.forEach(({ e, inert }) => {
        if (inert === null) e.removeAttribute('inert')
        else e.setAttribute('inert', inert)
      })
      if (previous?.isConnected) previous.focus()
    }
  }, [])

  const regionBounds = preview.value
    ? bounds(
        preview.value.regions.flatMap((r) => [
          ...r.network.vertices,
          ...r.network.edges.flatMap((e) =>
            [e.c1, e.c2].filter((p): p is NonNullable<typeof p> => !!p),
          ),
        ]),
      )
    : { x: 0, y: 0, width: 100, height: 100 }
  const padding = Math.max(regionBounds.width, regionBounds.height) * 0.05 || 1

  const pointerPoint = (e: { clientX: number; clientY: number }): Point | null => {
    const matrix = svg.current?.getScreenCTM?.()
    if (matrix) {
      try {
        const inv = matrix.inverse()
        const x = inv.a * e.clientX + inv.c * e.clientY + inv.e
        const y = inv.b * e.clientX + inv.d * e.clientY + inv.f
        return Number.isFinite(x) && Number.isFinite(y) ? { x, y } : null
      } catch { return null }
    }
    const box = svg.current?.getBoundingClientRect()
    if (!box || box.width <= 0 || box.height <= 0) return null
    const width = regionBounds.width + padding * 2
    const height = regionBounds.height + padding * 2
    const scale = Math.min(box.width / width, box.height / height)
    return {
      x: regionBounds.x - padding + (e.clientX - box.left - (box.width - width * scale) / 2) / scale,
      y: regionBounds.y - padding + (e.clientY - box.top - (box.height - height * scale) / 2) / scale,
    }
  }

  const sweep = (e: { clientX: number; clientY: number }) => {
    const point = pointerPoint(e)
    if (!point) { finish(); return }
    if (editor.readOnly || !preview.value) return
    try {
      const hit = shapeBuilderSegmentRegions(
        preview.value.regions,
        lastPointer.current || point,
        point,
        preview.value.cacheId,
      )
      setSelected((ids) => [...new Set([...ids, ...hit])])
      lastPointer.current = point
    } catch (e) {
      dragging.current = null
      lastPointer.current = null
      setError(e instanceof Error ? e.message : String(e))
    }
  }

  const finish = () => {
    const pointerId = dragging.current
    dragging.current = null
    lastPointer.current = null
    setGestureMode(null)
    if (pointerId !== null && svg.current?.hasPointerCapture?.(pointerId)) {
      try { svg.current.releasePointerCapture(pointerId) } catch (error) { void error }
    }
  }

  useLayoutEffect(() => {
    if (readOnly) {
      finish()
      setAltHeld(false)
      setSelected([])
      setHover(null)
    }
  }, [readOnly])

  useEffect(() => () => finish(), [])

  const activeSelected = preview.value ? selected : []

  const commit = () => {
    if (editor.readOnly || !preview.value) return
    if (editor.interactionActive || editor.state.busy || hasPendingEdits(editor)) {
      setError('请先结束当前编辑再应用形状构建')
      return
    }
    if (
      editor.state.doc !== snapshot.current.doc ||
      editor.state.page !== snapshot.current.page ||
      editor.sessionGeneration !== snapshot.current.session
    ) {
      setError('文档已变化，请关闭后重新打开')
      return
    }
    const created: string[] = []
    const result = editor.change(
      activeMode === 'merge' ? '形状构建：合并区域' : '形状构建：删除区域',
      (draft) => {
        created.push(...applyShapeBuilder(draft, preview.value!, activeSelected, activeMode))
      },
      created,
    )
    if (result.status === 'committed') onClose()
    else setError(result.status === 'rejected' ? result.message : '请先结束当前编辑')
  }

  return createPortal(
    <div
      className="shape-builder-backdrop"
      onPointerDown={event => primaryBackdropPress(event, onClose)}
      onPointerUp={event => { if (dragging.current === event.pointerId) finish() }}
    >
      <section
        ref={dialog}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby="shape-builder-title"
        className="shape-builder-dialog"
        onKeyDown={(e) => modalKeyDown(e, onClose)}
      >
        <header>
          <h2 id="shape-builder-title">{tr('形状构建器')}</h2>
          <button type="button" className="dialog-close-btn" aria-label={tr('关闭形状构建器')} onClick={onClose}>
            ×
          </button>
        </header>
        <div className="shape-builder-body">
          <p>{tr('拖过要合并的区域，或按住 Alt / Option 拖选要删除的区域。应用时可一次撤销。')}</p>
          {!!preview.value?.warnings.length && (
            <ul className="shape-builder-notes" data-testid="shape-builder-warnings">
              {preview.value.warnings.map((w) => (
                <li key={w}>{tr(w)}</li>
              ))}
            </ul>
          )}
          <svg
            ref={svg}
            role="group"
            aria-label={tr('可选择的形状区域')}
            viewBox={`${regionBounds.x - padding} ${regionBounds.y - padding} ${regionBounds.width + 2 * padding} ${regionBounds.height + 2 * padding}`}
            onPointerDown={(e) => {
              if (editor.readOnly || e.button !== 0 || e.isPrimary === false || dragging.current !== null) return
              e.preventDefault()
              dragging.current = e.pointerId
              lastPointer.current = null
              setAltHeld(e.altKey)
              if (e.altKey) setGestureMode('erase')
              svg.current?.setPointerCapture?.(e.pointerId)
              sweep(e)
            }}
            onPointerMove={(e) => {
              if (dragging.current === e.pointerId && e.isPrimary !== false) {
                setAltHeld(e.altKey)
                const samples = e.nativeEvent.getCoalescedEvents?.() || []
                for (const sample of samples) sweep(sample)
                if (dragging.current === e.pointerId) sweep(e)
              }
            }}
            onPointerUp={(e) => {
              if (dragging.current !== e.pointerId) return
              setAltHeld(e.altKey)
              if (e.isPrimary !== false) sweep(e)
              finish()
            }}
            onPointerCancel={e => { if (dragging.current === e.pointerId) { setAltHeld(false); finish() } }}
            onLostPointerCapture={e => { if (dragging.current === e.pointerId) { setAltHeld(false); finish() } }}
            onPointerLeave={() => setHover(null)}
          >
            {preview.value?.regions.map((r) => (
              <path
                key={r.id}
                data-region-id={r.id}
                role="button"
                tabIndex={0}
                aria-label={shapeRegionLabel(r.id, locale)}
                aria-pressed={activeSelected.includes(r.id)}
                d={networkD(r.network)}
                fillRule="evenodd"
                fill={
                  activeSelected.includes(r.id)
                    ? activeMode === 'erase'
                      ? '#fda4af'
                      : '#93c5fd'
                    : hover === r.id
                      ? '#c4b5fd'
                      : '#e2e8f0'
                }
                stroke="#475569"
                strokeWidth={1}
                vectorEffect="non-scaling-stroke"
                onPointerEnter={() => setHover(r.id)}
                onFocus={() => setHover(r.id)}
                onKeyDown={(e) => {
                  if (!editor.readOnly && isPlainKey(e) && (e.key === ' ' || e.key === 'Enter')) {
                    e.preventDefault()
                    e.stopPropagation()
                    setSelected((ids) =>
                      ids.includes(r.id) ? ids.filter((id) => id !== r.id) : [...ids, r.id],
                    )
                  }
                }}
              />
            ))}
          </svg>
          <p role="status">
            {shapeSelectionSummary(activeSelected.length, preview.value?.regions.length || 0, locale)}
          </p>
          {(preview.error || error) && <p role="alert">{tr(preview.error || error)}</p>}
        </div>
        <footer>
          <div className="dialog-footer-start">
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <span>{tr('操作')}</span>
              <AppSelect
                disabled={readOnly} ariaLabel={tr('操作')}
                value={activeMode}
                options={[
                  { value: 'merge', label: tr('合并所选区域') },
                  { value: 'erase', label: tr('删除所选区域') },
                ]}
                onChange={next => { setGestureMode(null); setMode(next as ShapeBuilderMode) }}
              />
            </label>
            <button type="button" disabled={readOnly} onClick={() => setSelected([])}>{tr('清除选择')}</button>
          </div>
          <div className="dialog-footer-end">
            <button type="button" onClick={onClose}>{tr('取消')}</button>
            <button type="button" className="primary" disabled={readOnly || !activeSelected.length || !preview.value} onClick={commit}>
              {tr('应用')}
            </button>
          </div>
        </footer>
      </section>
    </div>,
    document.body,
  )
}
