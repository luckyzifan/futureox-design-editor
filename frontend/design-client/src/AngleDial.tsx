import { useRef } from 'react'

/** Compact circular angle dial for gradient, motion-blur, and glass light angles.
 * `angle = 0` points along `+X` (3 o'clock) unless `zeroOffsetDeg` is set (e.g. `90` for glass light pointing down). */
export function AngleDial({ value, onChange, label, zeroOffsetDeg = 0, size = 24 }: {
  value: number
  onChange: (angle: number) => void
  label: string
  /** Visual rotation added to `value` in SVG clockwise degrees from `+X`. */
  zeroOffsetDeg?: number
  size?: number
}) {
  const dragging = useRef<number | null>(null)
  const rad = ((value + zeroOffsetDeg) * Math.PI) / 180
  const half = size / 2
  const r = half - 2
  const tipX = half + Math.cos(rad) * (r - 2)
  const tipY = half + Math.sin(rad) * (r - 2)

  const updateFromPointer = (event: React.PointerEvent<SVGSVGElement>) => {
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
    onChange(angle)
  }

  return (
    <svg
      className="angle-dial"
      width={size}
      height={size}
      viewBox={`0 0 ${size} ${size}`}
      role="slider"
      tabIndex={0}
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={360}
      aria-valuenow={Math.round(((value % 360) + 360) % 360)}
      onPointerDown={event => {
        if (event.button !== 0 || !event.isPrimary) return
        event.preventDefault()
        event.stopPropagation()
        dragging.current = event.pointerId
        event.currentTarget.setPointerCapture?.(event.pointerId)
        updateFromPointer(event)
      }}
      onPointerMove={event => {
        if (dragging.current !== event.pointerId) return
        event.stopPropagation()
        updateFromPointer(event)
      }}
      onPointerUp={event => {
        if (dragging.current !== event.pointerId) return
        event.stopPropagation()
        dragging.current = null
        if (event.currentTarget.hasPointerCapture?.(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId)
      }}
      onPointerCancel={() => { dragging.current = null }}
      onKeyDown={event => {
        if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown' && event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
        event.preventDefault()
        event.stopPropagation()
        const step = event.shiftKey ? 15 : 1
        const dir = event.key === 'ArrowUp' || event.key === 'ArrowRight' ? 1 : -1
        onChange((((value + dir * step) % 360) + 360) % 360)
      }}
    >
      <title>{label}</title>
      <circle cx={half} cy={half} r={r} fill="var(--workspace-field, #f3f3f3)" stroke="var(--angle-dial-border, #6f6f7a)" strokeWidth="1.25" />
      <line x1={half} y1={half} x2={tipX} y2={tipY} stroke="var(--workspace-accent, #0d99ff)" strokeWidth="1.6" strokeLinecap="round" />
      <circle cx={half} cy={half} r={1.6} fill="var(--workspace-accent, #0d99ff)" />
    </svg>
  )
}
