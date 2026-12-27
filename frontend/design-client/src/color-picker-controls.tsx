import { useEffect, useRef, useState } from 'react'
import type { ColorNotation } from './color-field'

/** Channel fields keep an editable string draft so Backspace can clear a
 * value and 16-bit decimals survive the first `.` keystroke. Derived values
 * still win whenever the field is not focused (undo/external changes). */
export function ChannelInput({ label, value, onCommit, inputMode, min = 0, max = 360, step = 1 }: {
  label: string; value: number | string; onCommit: (value: number) => void; inputMode: 'decimal' | 'numeric'
  min?: number; max?: number; step?: number
}) {
  const [draft, setDraft] = useState<string | null>(null)
  const input = useRef<HTMLInputElement>(null)
  const text = draft ?? String(value)
  useEffect(() => {
    if (document.activeElement !== input.current) setDraft(null)
  }, [value])
  return <input ref={input} aria-label={label} inputMode={inputMode} value={text}
    onChange={event => {
      const next = event.target.value
      setDraft(next)
      if (next.trim() === '') return
      const parsed = Number(next)
      if (Number.isFinite(parsed)) onCommit(parsed)
    }}
    onBlur={() => setDraft(null)}
    onKeyDown={event => {
      if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
      if (event.key === 'Enter') {
        event.preventDefault()
        event.stopPropagation()
        if (draft !== null && draft.trim() !== String(value).trim()) {
          const parsed = Number(draft.trim())
          if (draft.trim() !== '' && Number.isFinite(parsed)) onCommit(parsed)
        }
        setDraft(null)
        event.currentTarget.blur()
        return
      }
      if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
        event.preventDefault()
        event.stopPropagation()
        const current = Number(text.trim())
        const base = Number.isFinite(current) ? current : Number(value) || 0
        const delta = (event.key === 'ArrowUp' ? 1 : -1) * step * (event.shiftKey ? 10 : event.altKey ? 0.1 : 1)
        const next = Math.max(min, Math.min(max, Math.round((base + delta) * 10000) / 10000))
        setDraft(String(next))
        onCommit(next)
      }
    }} />
}

export const notationLabel: Record<ColorNotation, string> = { HEX: 'Hex', RGB: 'RGB', CSS: 'CSS', HSL: 'HSL', HSB: 'HSB', OKLCH: 'OKLCH' }

export const kindLabel = { solid: '纯色', linear: '线性渐变', radial: '径向渐变', angular: '角度渐变', diamond: '菱形渐变', mesh: '网格渐变', image: '图片', pattern: '图案', shader: '着色器' } as const

export function typeIcon(id: string) {
  const common = { width: 16, height: 16, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.2 }
  if (id === 'solid') return <svg {...common}><rect x="2.5" y="2.5" width="11" height="11" rx="1.5" /></svg>
  if (id === 'linear') return <svg {...common}><rect x="2.5" y="2.5" width="11" height="11" rx="1.5" /><path d="M4 12 12 4" /></svg>
  if (id === 'radial') return <svg {...common}><circle cx="8" cy="8" r="5.2" /><circle cx="8" cy="8" r="1.4" fill="currentColor" stroke="none" /></svg>
  if (id === 'angular') return <svg {...common}><path d="M8 2.8A5.2 5.2 0 1 1 2.8 8" /><path d="M8 8h5.2" /></svg>
  if (id === 'diamond') return <svg {...common}><path d="M8 2.2 13.8 8 8 13.8 2.2 8Z" /></svg>
  if (id === 'mesh') return <svg {...common}><rect x="2.5" y="2.5" width="11" height="11" rx="1.5" /><path d="M2.5 8h11M8 2.5v11" /><circle cx="8" cy="8" r="1.3" fill="currentColor" stroke="none" /></svg>
  if (id === 'image') return <svg {...common}><rect x="2.5" y="3" width="11" height="10" rx="1.5" /><path d="m4 11 2.4-2.4L9 11l1.4-1.4L13 11" /><circle cx="6" cy="6.2" r=".8" fill="currentColor" stroke="none" /></svg>
  if (id === 'pattern') return <svg {...common}><rect x="2.5" y="2.5" width="4.5" height="4.5" rx=".8" fill="currentColor" stroke="none" /><rect x="9" y="2.5" width="4.5" height="4.5" rx=".8" /><rect x="2.5" y="9" width="4.5" height="4.5" rx=".8" /><rect x="9" y="9" width="4.5" height="4.5" rx=".8" fill="currentColor" stroke="none" /></svg>
  if (id === 'video') return <svg {...common}><rect x="2.2" y="4" width="8.2" height="8" rx="1.2" /><path d="M10.4 6.5 13.8 5v6l-3.4-1.5Z" /></svg>
  if (id === 'blend') return <svg {...common}><path d="M8 2.4c2.8 3.6 4.4 5.7 4.4 7.4a4.4 4.4 0 1 1-8.8 0c0-1.7 1.6-3.8 4.4-7.4Z" /></svg>
  if (id === 'variables') return <svg {...common}><circle cx="8" cy="8" r="5.2" /><path d="M8 2.8v10.4" /></svg>
  return <svg {...common}><circle cx="8" cy="8" r="5.2" /><path d="m4.4 11.6 7.2-7.2" /></svg>
}

export function dropperIcon() {
  return <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.2"><path d="m9.2 2.6 4.2 4.2M8.2 3.6 3.4 8.4a2 2 0 0 0 0 2.8l.4.4-2.2 2.2M6.6 8.8 10.8 4.6" /></svg>
}
