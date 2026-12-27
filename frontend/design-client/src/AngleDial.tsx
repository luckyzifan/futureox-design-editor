import { useContext, useEffect, useRef, useSyncExternalStore } from 'react'
import { useEditorReadOnly } from './editor-selectors'
import { isProtectedPage } from './fig-document'
import { isCompositionKey } from './modal-keyboard'
import { commitPendingEdits } from './pending-edits'
import type { Editor } from './engine'
import { PendingEditContext } from './pending-edit-context'

type DialDrag = {
  pointerId: number
  target: SVGSVGElement
  startValue: number
  lastAngle: number
  changed: boolean
  editor: Editor | null
  session?: number
  cleanup: () => void
}

const noSubscription = () => () => {}
function editBlocked(editor: Editor | null | undefined) {
  return !!editor && (editor.readOnly || !!editor.state.busy || isProtectedPage(editor.state.doc, editor.state.page))
}

const normalizeAngle = (angle: number) => ((Math.round(angle) % 360) + 360) % 360

/** Compact circular angle dial for gradient, motion-blur, and glass light angles.
 * `angle = 0` points along `+X` (3 o'clock) unless `zeroOffsetDeg` is set (e.g. `90` for glass light pointing down). */
export function AngleDial({ value, onChange, label, zeroOffsetDeg = 0, size = 24, editor: editorProp, historyLabel, disabled = false }: {
  value: number
  onChange: (angle: number) => void
  label: string
  /** Visual rotation added to `value` in SVG clockwise degrees from `+X`. */
  zeroOffsetDeg?: number
  size?: number
  editor?: Editor | null
  historyLabel?: string
  disabled?: boolean
}) {
  const contextEditor = useContext(PendingEditContext)
  const editor = editorProp ?? contextEditor
  const drag = useRef<DialDrag | null>(null)
  const onChangeRef = useRef(onChange)
  onChangeRef.current = onChange
  const readOnly = useEditorReadOnly(editor)
  const blocked = useSyncExternalStore(editor?.subscribe ?? noSubscription, () => editBlocked(editor))
  const inUse = useSyncExternalStore(editor?.subscribe ?? noSubscription, () => !!editor?.interactionActive)
  const unavailable = disabled || readOnly || blocked
  const inactive = unavailable || (inUse && !drag.current)
  const begin = () => {
    if (disabled || drag.current || editBlocked(editor) || editor?.interactionActive) return false
    if (!editor) return true
    const session = editor.sessionGeneration, page = editor.state.page
    if (!commitPendingEdits(editor) || session !== editor.sessionGeneration || page !== editor.state.page ||
        editBlocked(editor) || editor.interactionActive) return false
    return editor.begin(historyLabel ? '调整 ' + historyLabel : '调整 ' + label)
  }

  const finish = (outcome: 'commit' | 'cancel', restoreStandalone = true) => {
    const active = drag.current
    if (!active) return
    drag.current = null
    active.cleanup()
    try {
      if (active.target.hasPointerCapture?.(active.pointerId)) {
        active.target.releasePointerCapture(active.pointerId)
      }
    } catch (error) { void error }
    if (active.editor) {
      if (active.editor.sessionGeneration === active.session && active.editor.interactionActive) {
        if (outcome === 'cancel') active.editor.cancel()
        else active.editor.commit()
      }
    } else if (outcome === 'cancel' && restoreStandalone && active.changed) {
      onChangeRef.current(active.startValue)
    }
  }
  const finishRef = useRef(finish)
  finishRef.current = finish
  useEffect(() => () => finishRef.current('cancel', false), [editor])

  useEffect(() => {
    if (unavailable) finishRef.current('cancel', false)
  }, [unavailable])

  const rad = ((value + zeroOffsetDeg) * Math.PI) / 180
  const half = size / 2
  const r = half - 2
  const tipX = half + Math.cos(rad) * (r - 2)
  const tipY = half + Math.sin(rad) * (r - 2)

  const updateFromPointer = (event: React.PointerEvent<SVGSVGElement>) => {
    const active = drag.current
    if (disabled || editBlocked(editor) || (active?.editor && (active.editor.sessionGeneration !== active.session || !active.editor.interactionActive))) {
      finish('cancel', false)
      return
    }
    const rect = event.currentTarget.getBoundingClientRect()
    const cx = rect.left + rect.width / 2
    const cy = rect.top + rect.height / 2
    const dx = event.clientX - cx
    const dy = event.clientY - cy
    if (dx === 0 && dy === 0) return
    let angle = (Math.atan2(dy, dx) * 180) / Math.PI - zeroOffsetDeg
    if (event.shiftKey) angle = Math.round(angle / 15) * 15
    else angle = Math.round(angle)
    angle = ((angle % 360) + 360) % 360
    if (active && angle === active.lastAngle) return
    if (active) {
      active.lastAngle = angle
      active.changed = true
    }
    onChange(angle)
  }

  return (
    <svg
      className="angle-dial"
      width={size}
      height={size}
      viewBox={`0 0 ${size} ${size}`}
      role="slider"
      tabIndex={inactive ? -1 : 0}
      aria-disabled={inactive}
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={360}
      aria-valuenow={normalizeAngle(value)}
      onPointerDown={event => {
        if (event.button !== 0 || !event.isPrimary || drag.current) return
        event.preventDefault()
        event.stopPropagation()
        if (!begin()) return
        event.currentTarget.focus({ preventScroll: true })
        const onEscape = (key: KeyboardEvent) => {
          if (key.key !== 'Escape' || key.defaultPrevented || key.isComposing || key.keyCode === 229 ||
              key.ctrlKey || key.metaKey || key.altKey || key.shiftKey) return
          key.preventDefault()
          key.stopPropagation()
          key.stopImmediatePropagation?.()
          finishRef.current('cancel')
        }
        const onBlur = () => finishRef.current('cancel')
        const cleanup = () => {
          window.removeEventListener('keydown', onEscape, true)
          window.removeEventListener('blur', onBlur)
        }
        drag.current = {
          pointerId: event.pointerId,
          target: event.currentTarget,
          startValue: value,
          lastAngle: normalizeAngle(value),
          changed: false,
          editor: editor ?? null,
          session: editor?.sessionGeneration,
          cleanup,
        }
        window.addEventListener('keydown', onEscape, true)
        window.addEventListener('blur', onBlur)
        try { event.currentTarget.setPointerCapture?.(event.pointerId) } catch (error) { void error }
        updateFromPointer(event)
      }}
      onPointerMove={event => {
        if (!drag.current || drag.current.pointerId !== event.pointerId) return
        event.stopPropagation()
        updateFromPointer(event)
      }}
      onPointerUp={event => {
        if (!drag.current || drag.current.pointerId !== event.pointerId) return
        event.stopPropagation()
        finish(disabled || editBlocked(editor) ? 'cancel' : 'commit')
      }}
      onPointerCancel={event => {
        if (!drag.current || drag.current.pointerId !== event.pointerId) return
        event.stopPropagation()
        finish('cancel')
      }}
      onLostPointerCapture={event => {
        if (event.currentTarget.hasPointerCapture?.(event.pointerId)) return
        if (!drag.current || drag.current.pointerId !== event.pointerId) return
        finish('cancel')
      }}
      onKeyDown={event => {
        if (event.defaultPrevented || isCompositionKey(event.nativeEvent) || event.altKey || event.metaKey || event.ctrlKey) return
        if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown' && event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
        event.preventDefault()
        event.stopPropagation()
        const step = event.shiftKey ? 15 : 1
        const dir = event.key === 'ArrowUp' || event.key === 'ArrowRight' ? 1 : -1
        if (!begin()) return
        const session = editor?.sessionGeneration
        let success = false
        try {
          onChange((((value + dir * step) % 360) + 360) % 360)
          success = true
        } finally {
          if (editor && editor.sessionGeneration === session && editor.interactionActive) {
            if (success && !editBlocked(editor)) editor.commit()
            else editor.cancel()
          }
        }
      }}
    >
      <title>{label}</title>
      <circle cx={half} cy={half} r={r} fill="var(--workspace-field, #f3f3f3)" stroke="var(--angle-dial-border, #6f6f7a)" strokeWidth="1.25" />
      <line x1={half} y1={half} x2={tipX} y2={tipY} stroke="var(--workspace-accent, #0d99ff)" strokeWidth="1.6" strokeLinecap="round" />
      <circle cx={half} cy={half} r={1.6} fill="var(--workspace-accent, #0d99ff)" />
    </svg>
  )
}
