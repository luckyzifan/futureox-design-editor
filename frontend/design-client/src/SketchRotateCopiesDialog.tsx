import { ChevronRight, RotateCw } from 'lucide-react'
import { NumericDraftControl } from './NumericDraftControl'
import { useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import type { Editor } from './engine'
import { useInterfacePreferences } from './interface-preference'
import { menuOverlayOwnsEscape } from './modal-keyboard'
import {
  applySketchRotateCopies,
  bindRotateCopiesDialog,
  DEFAULT_ROTATE_COPIES,
  MAX_ROTATE_COPIES,
  rotateCopiesTarget,
  rotateCopiesTargetIsCurrent,
  validRotateCopies,
  type SketchRotateCopiesTarget,
} from './sketch-rotate-copies'
import {
  clearRotateCopiesPreview,
  getRotateCopiesPreview,
  setRotateCopiesPreview,
  updateRotateCopiesCenter,
} from './vector-editing-depth'
import { useRotateCopiesPreview } from './VectorEditOverlay'
import './frame-presets.css'
import { useFloatingPanelOffset } from './floating-panel-position'

export function SketchRotateCopiesDialog({ editor }: { editor: Editor }) {
  const { uiMode } = useInterfacePreferences()
  const [target, setTarget] = useState<SketchRotateCopiesTarget | null>(null)
  useEffect(() => {
    if (uiMode !== 'sketch') {
      clearRotateCopiesPreview(editor)
      setTarget(null)
      return
    }
    return bindRotateCopiesDialog(editor, setTarget)
  }, [editor, uiMode])
  useEffect(() => {
    if (!target || uiMode !== 'sketch') clearRotateCopiesPreview(editor)
    return () => clearRotateCopiesPreview(editor)
  }, [editor, target, uiMode])
  useEffect(() => {
    if (!target || uiMode !== 'sketch') return
    return editor.subscribe(() => {
      if (rotateCopiesTargetIsCurrent(editor, target)) return
      // Follow a new single valid selection instead of locking the panel to
      // the old layer; an empty/invalid selection still reports the change.
      const next = rotateCopiesTarget(editor)
      if (next && next.selection.join('\n') !== target.selection.join('\n')) setTarget(next)
    })
  }, [editor, target, uiMode])
  if (uiMode !== 'sketch' || !target) return null
  return <RotateCopies editor={editor} target={target} onClose={() => {
    clearRotateCopiesPreview(editor)
    setTarget(null)
  }} />
}

function RotateCopies({ editor, target, onClose }: { editor: Editor; target: SketchRotateCopiesTarget; onClose: () => void }) {
  useSyncExternalStore(editor.subscribe, editor.snapshot)
  const { locale } = useInterfacePreferences()
  const text = (zh: string, en: string) => locale === 'en' ? en : zh
  const title = text('旋转副本', 'Rotate Copies')
  const copiesId = useId()
  const dialog = useRef<HTMLElement>(null), first = useRef<HTMLInputElement>(null)
  const panelDrag = useFloatingPanelOffset('futureox.sketch.floating.rotate-copies')
  useLayoutEffect(() => {
    const panel = dialog.current
    const previous = document.activeElement
    first.current?.focus({ preventScroll: true })
    return () => {
      if (previous instanceof HTMLElement && previous.isConnected && panel?.contains(document.activeElement))
        previous.focus({ preventScroll: true })
    }
  }, [])
  const [raw, setRaw] = useState(String(DEFAULT_ROTATE_COPIES))
  const [failure, setFailure] = useState('')
  const [centerOpen, setCenterOpen] = useState(false)
  const preview = useRotateCopiesPreview(editor)
  const copies = Number(raw)
  const current = rotateCopiesTargetIsCurrent(editor, target)
  const lastCenter = useRef({ target, center: target.center })
  if (lastCenter.current.target !== target) lastCenter.current = { target, center: target.center }
  const center = preview && preview.target === target ? preview.center : lastCenter.current.center
  const formatCoordinate = (value: number) => Number.isFinite(value) ? String(Math.round(value * 10) / 10) : ''
  const [centerXRaw, setCenterXRaw] = useState(() => formatCoordinate(center.x))
  const [centerYRaw, setCenterYRaw] = useState(() => formatCoordinate(center.y))
  const syncedCenter = useRef({ x: center.x, y: center.y })

  useEffect(() => {
    if (preview && preview.target === target) lastCenter.current = { target, center: preview.center }
  }, [preview, target])

  useEffect(() => {
    if (center.x !== syncedCenter.current.x) {
      syncedCenter.current.x = center.x
      setCenterXRaw(formatCoordinate(center.x))
    }
    if (center.y !== syncedCenter.current.y) {
      syncedCenter.current.y = center.y
      setCenterYRaw(formatCoordinate(center.y))
    }
  }, [center.x, center.y])

  const parseCoordinateDraft = (textValue: string) => {
    const trimmed = textValue.trim()
    if (!trimmed || /^[-+]?\.?$/.test(trimmed)) return null
    const parsed = Number(trimmed)
    return Number.isFinite(parsed) && Math.abs(parsed) <= 1e7 ? parsed : null
  }

  const bounded = !centerOpen || (parseCoordinateDraft(centerXRaw) !== null && parseCoordinateDraft(centerYRaw) !== null)
  const valid = current && bounded && validRotateCopies(copies)
  useEffect(() => {
    if (!current || !validRotateCopies(copies)) {
      clearRotateCopiesPreview(editor)
      return
    }
    const existing = getRotateCopiesPreview(editor)
    const nextCenter = existing && existing.target === target ? existing.center : lastCenter.current.center
    setRotateCopiesPreview(editor, { target, copies, center: nextCenter })
  }, [editor, target, copies, current])

  useEffect(() => {
    const onEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing || event.keyCode === 229 || event.repeat) return
      if (document.querySelector('[aria-modal="true"]') || menuOverlayOwnsEscape()) return
      event.preventDefault()
      event.stopPropagation()
      onClose()
    }
    window.addEventListener('keydown', onEscape, true)
    return () => window.removeEventListener('keydown', onEscape, true)
  }, [onClose])

  const validation = !current ? text('选区已变化，请重新打开旋转副本。', 'The selection changed. Reopen Rotate Copies.')
    : !bounded ? text('旋转中心必须在 ±10000000 以内。', 'Keep the rotation center within ±10000000.')
    : !valid ? text(`请输入 1–${MAX_ROTATE_COPIES} 之间的副本数量。`, `Enter a copy count from 1 to ${MAX_ROTATE_COPIES}.`)
      : failure
  const centerChanged = Math.hypot(center.x - target.center.x, center.y - target.center.y) > 0.5
  return createPortal(<div className="rotate-copies-floating-layer sketch-compact-hud-layer">
    <section
      ref={dialog}
      tabIndex={-1}
      className="frame-preset-panel sketch-replacement-panel rotate-copies-floating-hud sketch-compact-hud"
      role="dialog"
      aria-modal="false"
      aria-label={title}
      data-testid="rotate-copies-dialog"
      data-panel-offset-x={panelDrag.offset.x || undefined}
      data-panel-offset-y={panelDrag.offset.y || undefined}
      style={{ transform: `translate(${panelDrag.offset.x}px, ${panelDrag.offset.y}px)` }}
      onKeyDown={event => {
        if (event.key !== 'Escape' || event.defaultPrevented || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
        event.preventDefault()
        event.stopPropagation()
        if (!event.repeat) onClose()
      }}
    >
      <header {...panelDrag.dragHandleProps}>
        <strong>{title}</strong>
        <button type="button" className="dialog-close-btn" aria-label={text('关闭', 'Close')} onClick={onClose}>×</button>
      </header>
      <form noValidate onSubmit={event => {
        event.preventDefault()
        if (!current || !valid) return
        const pivot = getRotateCopiesPreview(editor)
        const result = applySketchRotateCopies(editor, target, copies, pivot && pivot.target === target ? pivot.center : target.center)
        if (result?.status === 'committed' || result?.status === 'unchanged') onClose()
        else setFailure(result?.status === 'rejected' ? result.message : text('无法旋转副本。', 'Could not rotate copies.'))
      }}>
        <div className="sketch-hud-copies-row">
          <label htmlFor={copiesId} className="sketch-hud-row-label">{text('副本', 'Copies')}</label>
          <div className="sketch-hud-icon-field sketch-hud-copies-field">
            <span className="sketch-hud-field-icon" aria-hidden="true">
              <RotateCw size={13} />
            </span>
            <NumericDraftControl
              id={copiesId}
              ref={first}
              min={1}
              max={MAX_ROTATE_COPIES}
              step={1}
              aria-label={text('副本数量', 'Copies')}
              value={raw}
              disabled={!current}
              onValue={value => { setRaw(value); setFailure('') }}
            />
          </div>
        </div>
        {validation
          ? <p className="sketch-hud-alert" role="alert">{validation}</p>
          : <p role="status" className="sketch-hud-status">{text(`将生成共 ${copies + 1} 个图层。`, `This creates ${copies + 1} layers in total.`)}</p>}
        <div className="sketch-hud-center-section">
          <button
            type="button"
            className="sketch-hud-disclosure"
            data-testid="rotate-copies-center-toggle"
            aria-expanded={centerOpen}
            onClick={() => setCenterOpen(open => !open)}
          >
            <ChevronRight size={12} aria-hidden="true" className={centerOpen ? 'is-open' : undefined} />
            <span>{text('中心坐标', 'Center coordinates')}</span>
          </button>
          {centerOpen && (
            <div className="rotate-copies-center-row sketch-hud-center-row">
              <label>{text('中心 X', 'Center X')}
                <input
                  type="text"
                  inputMode="decimal"
                  aria-label={text('旋转中心 X', 'Rotation center X')}
                  aria-invalid={parseCoordinateDraft(centerXRaw) === null}
                  value={centerXRaw}
                  disabled={!current}
                  onChange={event => {
                    const next = event.target.value
                    setCenterXRaw(next)
                    const parsed = parseCoordinateDraft(next)
                    if (parsed !== null) {
                      syncedCenter.current.x = parsed
                      lastCenter.current = { target, center: { x: parsed, y: center.y } }
                      updateRotateCopiesCenter(editor, { x: parsed, y: center.y })
                    }
                  }}
                  onBlur={() => {
                    if (parseCoordinateDraft(centerXRaw) === null) setCenterXRaw(formatCoordinate(center.x))
                  }}
                />
              </label>
              <label>{text('中心 Y', 'Center Y')}
                <input
                  type="text"
                  inputMode="decimal"
                  aria-label={text('旋转中心 Y', 'Rotation center Y')}
                  aria-invalid={parseCoordinateDraft(centerYRaw) === null}
                  value={centerYRaw}
                  disabled={!current}
                  onChange={event => {
                    const next = event.target.value
                    setCenterYRaw(next)
                    const parsed = parseCoordinateDraft(next)
                    if (parsed !== null) {
                      syncedCenter.current.y = parsed
                      lastCenter.current = { target, center: { x: center.x, y: parsed } }
                      updateRotateCopiesCenter(editor, { x: center.x, y: parsed })
                    }
                  }}
                  onBlur={() => {
                    if (parseCoordinateDraft(centerYRaw) === null) setCenterYRaw(formatCoordinate(center.y))
                  }}
                />
              </label>
              {centerChanged && (
                <button
                  type="button"
                  className="dialog-btn"
                  disabled={!current}
                  onClick={() => {
                    if (!current) return
                    syncedCenter.current = { x: target.center.x, y: target.center.y }
                    lastCenter.current = { target, center: target.center }
                    setCenterXRaw(formatCoordinate(target.center.x))
                    setCenterYRaw(formatCoordinate(target.center.y))
                    updateRotateCopiesCenter(editor, target.center)
                  }}
                >
                  {text('重置', 'Reset')}
                </button>
              )}
            </div>
          )}
        </div>
        <button type="submit" className="dialog-btn primary sketch-hud-done-btn" disabled={!valid}>
          {text('完成', 'Done')}
        </button>
      </form>
    </section>
  </div>, document.body)
}
