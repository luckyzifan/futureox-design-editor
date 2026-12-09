import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { Editor } from './engine'
import { useInterfacePreferences } from './interface-preference'
import {
  applySketchRotateCopies,
  bindRotateCopiesDialog,
  DEFAULT_ROTATE_COPIES,
  MAX_ROTATE_COPIES,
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

export function SketchRotateCopiesDialog({ editor }: { editor: Editor }) {
  const [target, setTarget] = useState<SketchRotateCopiesTarget | null>(null)
  useEffect(() => bindRotateCopiesDialog(editor, setTarget), [editor])
  useEffect(() => {
    if (!target) clearRotateCopiesPreview(editor)
    return () => clearRotateCopiesPreview(editor)
  }, [editor, target])
  return target && <RotateCopies editor={editor} target={target} onClose={() => {
    clearRotateCopiesPreview(editor)
    setTarget(null)
  }} />
}

function RotateCopies({ editor, target, onClose }: { editor: Editor; target: SketchRotateCopiesTarget; onClose: () => void }) {
  const { locale } = useInterfacePreferences()
  const text = (zh: string, en: string) => locale === 'en' ? en : zh
  const title = text('旋转副本', 'Rotate Copies')
  const dialog = useRef<HTMLElement>(null), first = useRef<HTMLInputElement>(null)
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
  const preview = useRotateCopiesPreview(editor)
  const copies = Number(raw)
  const current = rotateCopiesTargetIsCurrent(editor, target)
  const valid = current && validRotateCopies(copies)
  const center = preview && preview.target === target ? preview.center : target.center

  useEffect(() => {
    if (!current || !validRotateCopies(copies)) {
      clearRotateCopiesPreview(editor)
      return
    }
    const existing = getRotateCopiesPreview(editor)
    const nextCenter = existing && existing.target === target ? existing.center : target.center
    setRotateCopiesPreview(editor, { target, copies, center: nextCenter })
  }, [editor, target, copies, current])

  const validation = !current ? text('选区已变化，请重新打开旋转副本。', 'The selection changed. Reopen Rotate Copies.')
    : !valid ? text(`请输入 1–${MAX_ROTATE_COPIES} 之间的副本数量。`, `Enter a copy count from 1 to ${MAX_ROTATE_COPIES}.`)
      : failure
  const centerChanged = Math.hypot(center.x - target.center.x, center.y - target.center.y) > 0.5
  return createPortal(<div className="rotate-copies-floating-layer">
    <section ref={dialog} tabIndex={-1} className="frame-preset-panel sketch-replacement-panel rotate-copies-floating-hud" role="dialog"
      aria-modal="false" aria-label={title} data-testid="rotate-copies-dialog" onKeyDown={event => {
        if (event.key !== 'Escape' || event.nativeEvent.isComposing) return
        event.preventDefault()
        event.stopPropagation()
        if (!event.repeat) onClose()
      }}>
      <header>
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
        <p className="dialog-status-note">{text('画布上的虚线是副本预览。拖动蓝色十字，或改下面的中心。', 'Dashed outlines on the canvas are the copies. Drag the blue cross, or edit the center below.')}</p>
        <label>{text('副本数量：', 'Copies:')}
          <input ref={first} type="number" min={1} max={MAX_ROTATE_COPIES} step={1} aria-label={text('副本数量', 'Copies')}
            value={raw} disabled={!current} onChange={event => { setRaw(event.target.value); setFailure('') }} />
        </label>
        <div className="rotate-copies-center-row">
          <label>{text('中心 X', 'Center X')}
            <input type="number" step={1} aria-label={text('旋转中心 X', 'Rotation center X')}
              value={Number.isFinite(center.x) ? String(Math.round(center.x * 10) / 10) : ''} disabled={!current}
              onChange={event => {
                const value = Number(event.target.value)
                if (Number.isFinite(value)) updateRotateCopiesCenter(editor, { x: value, y: center.y })
              }} />
          </label>
          <label>{text('中心 Y', 'Center Y')}
            <input type="number" step={1} aria-label={text('旋转中心 Y', 'Rotation center Y')}
              value={Number.isFinite(center.y) ? String(Math.round(center.y * 10) / 10) : ''} disabled={!current}
              onChange={event => {
                const value = Number(event.target.value)
                if (Number.isFinite(value)) updateRotateCopiesCenter(editor, { x: center.x, y: value })
              }} />
          </label>
          {centerChanged && (
            <button type="button" className="dialog-btn" onClick={() => updateRotateCopiesCenter(editor, target.center)}>
              {text('重置', 'Reset')}
            </button>
          )}
        </div>
        {validation ? <p role="alert">{validation}</p>
          : <p role="status" className="dialog-status-note">{text(`将生成共 ${copies + 1} 个图层。`, `This creates ${copies + 1} layers in total.`)}</p>}
        <div className="sketch-dialog-actions">
          <button type="button" className="dialog-btn" onClick={onClose}>{text('取消', 'Cancel')}</button>
          <button type="submit" className="dialog-btn primary" disabled={!valid}>{text('旋转', 'Rotate')}</button>
        </div>
      </form>
    </section>
  </div>, document.body)
}
