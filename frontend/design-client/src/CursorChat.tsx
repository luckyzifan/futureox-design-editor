import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { Point } from './model'
import './cursor-chat.css'

export function CursorChat({ canvas, point, label, placeholder, onText, onClose }: {
  canvas: HTMLElement
  point: Point
  label: string
  placeholder: string
  onText: (text: string) => void
  onClose: (restoreFocus: boolean) => void
}) {
  const field = useRef<HTMLInputElement>(null)
  const publish = useRef(onText)
  const close = useRef(onClose)
  publish.current = onText
  close.current = onClose
  const [draft, setDraft] = useState('')
  const [composing, setComposing] = useState(false)

  useLayoutEffect(() => {
    const input = field.current!
    const place = (x: number, y: number) => {
      const maxLeft = window.innerWidth - Math.min(240, window.innerWidth - 16) - 8
      input.style.left = `${Math.max(8, Math.min(maxLeft, x + 14))}px`
      input.style.top = `${Math.max(8, Math.min(window.innerHeight - 42, y + 14))}px`
    }
    place(point.x, point.y)
    input.focus({ preventScroll: true })
    const move = (event: PointerEvent) => place(event.clientX, event.clientY)
    const dismiss = () => close.current(false)
    const outside = (event: PointerEvent) => {
      if (event.target !== input) dismiss()
    }
    canvas.addEventListener('pointermove', move, { passive: true })
    document.addEventListener('pointerdown', outside, true)
    window.addEventListener('blur', dismiss)
    return () => {
      canvas.removeEventListener('pointermove', move)
      document.removeEventListener('pointerdown', outside, true)
      window.removeEventListener('blur', dismiss)
      publish.current('')
    }
  }, [canvas, point])

  useEffect(() => {
    if (composing) return
    const update = setTimeout(() => publish.current(draft), draft ? 45 : 0)
    const expire = draft ? setTimeout(() => setDraft(''), 5000) : undefined
    return () => { clearTimeout(update); clearTimeout(expire) }
  }, [composing, draft])

  return createPortal(<input ref={field} type="text" aria-label={label} placeholder={placeholder}
    className="cursor-chat-input" data-testid="cursor-chat-input" maxLength={104} autoComplete="off"
    value={draft} onChange={event => {
      const text = event.currentTarget.value
      setDraft(composing ? text : Array.from(text).slice(0, 52).join(''))
    }}
    onCompositionStart={() => setComposing(true)}
    onCompositionEnd={event => {
      setComposing(false)
      setDraft(Array.from(event.currentTarget.value).slice(0, 52).join(''))
    }}
    onKeyDown={event => {
      event.stopPropagation()
      if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
      if (event.key === 'Escape') { event.preventDefault(); close.current(true) }
      if (event.key === 'Enter') { event.preventDefault(); setDraft('') }
    }} />, document.body)
}
