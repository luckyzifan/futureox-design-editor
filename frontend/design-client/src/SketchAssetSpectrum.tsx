import { useEffect, useRef, useState, type PointerEvent } from 'react'
import { formatHex, hsbToRgb, rgbToHsb } from './color-field'
import { isCompositionKey } from './modal-keyboard'
import type { colorFields } from './sketch-assets'

type Color = NonNullable<ReturnType<typeof colorFields>>
type Part = 'area' | 'hue' | 'alpha'
type Value = { h: number; s: number; b: number; alpha: number }
type Drag = { pointer: number; target: HTMLDivElement; value: Value; submit: (part: Part, value: Value) => void }

function releasePointer(target: HTMLElement | null | undefined, pointerId: number) {
  if (!target) return
  try {
    if (target.hasPointerCapture?.(pointerId)) target.releasePointerCapture?.(pointerId)
  } catch (error) { void error }
}

export function SketchAssetSpectrum({
  color,
  disabled,
  en,
  commit,
}: {
  color: Color
  disabled: boolean
  en: boolean
  commit: (field: number, value: string) => boolean
}) {
  const [drag, setDrag] = useState<Drag>()
  const dragRef = useRef<Drag | undefined>(undefined)
  dragRef.current = drag
  const [greyHue, setGreyHue] = useState(0)
  const cancelDrag = () => {
    const active = dragRef.current
    if (!active) return
    dragRef.current = undefined
    releasePointer(active.target, active.pointer)
    setDrag(undefined)
  }
  useEffect(() => {
    const onWindowBlur = () => cancelDrag()
    window.addEventListener('blur', onWindowBlur)
    return () => {
      window.removeEventListener('blur', onWindowBlur)
      cancelDrag()
    }
  }, [])
  const hsb = rgbToHsb(color.bytes[0], color.bytes[1], color.bytes[2])
  const value = drag?.value ?? { ...hsb, h: hsb.s ? hsb.h : greyHue, alpha: color.alpha }
  const { h, s, b, alpha } = value
  const percent = (n: number) => n * 100 + '%'
  const knob = (x: number) => 'calc(' + percent(x) + ' + ' + (6 - x * 12) + 'px)'
  const paint = (s: number, b: number) => {
    const rgb = hsbToRgb(h, s, b)
    return color.space === 'display-p3'
      ? 'color(display-p3 ' + rgb.map(x => x / 255).join(' ') + ')'
      : formatHex(rgb)
  }
  function submit(part: Part, v: Value) {
    if (part === 'alpha') {
      if (!Number.isFinite(v.alpha)) return
      commit(4, String(+(v.alpha * 100).toFixed(2)))
    } else {
      if (!Number.isFinite(v.h) || !Number.isFinite(v.s) || !Number.isFinite(v.b)) return
      setGreyHue(v.h)
      commit(3, formatHex(hsbToRgb(v.h, v.s, v.b)))
    }
  }
  const clamp = (n: number) => Math.min(1, Math.max(0, n))
  function control(part: Part) {
    function location(e: PointerEvent<HTMLDivElement>): Value | null {
      const r = e.currentTarget.getBoundingClientRect()
      const inset = part === 'area' ? 0 : 6
      const spanX = r.width - 2 * inset
      if (!(spanX > 0) || !Number.isFinite(spanX)) return null
      const rawX = (e.clientX - r.left - inset) / spanX
      if (!Number.isFinite(rawX)) return null
      const x = clamp(rawX)
      if (part === 'area') {
        if (!(r.height > 0) || !Number.isFinite(r.height)) return null
        const rawY = (e.clientY - r.top) / r.height
        if (!Number.isFinite(rawY)) return null
        return { ...value, s: x, b: 1 - clamp(rawY) }
      }
      return part === 'alpha'
        ? { ...value, alpha: x }
        : { ...value, h: x * 360 }
    }
    return {
      tabIndex: disabled ? -1 : 0,
      'aria-disabled': disabled,
      onPointerDown: (e: PointerEvent<HTMLDivElement>) => {
        if (disabled || e.button !== 0 || e.isPrimary === false || dragRef.current) return
        const next = location(e)
        if (!next) return
        e.currentTarget.focus()
        try { e.currentTarget.setPointerCapture?.(e.pointerId) } catch (error) { void error }
        const started: Drag = { pointer: e.pointerId, target: e.currentTarget, value: next, submit }
        dragRef.current = started
        setDrag(started)
      },
      onPointerMove: (e: PointerEvent<HTMLDivElement>) => {
        const active = dragRef.current
        if (!active || e.pointerId !== active.pointer) return
        const next = location(e)
        if (!next) return
        const updated = { ...active, value: next }
        dragRef.current = updated
        setDrag(updated)
      },
      onPointerUp: (e: PointerEvent<HTMLDivElement>) => {
        const active = dragRef.current
        if (!active || e.pointerId !== active.pointer) return
        dragRef.current = undefined
        setDrag(undefined)
        releasePointer(e.currentTarget, e.pointerId)
        active.submit(part, location(e) ?? active.value)
      },
      onPointerCancel: (e: PointerEvent<HTMLDivElement>) => {
        if (e.pointerId === dragRef.current?.pointer) cancelDrag()
      },
      onLostPointerCapture: (e: PointerEvent<HTMLDivElement>) => {
        if (e.pointerId === dragRef.current?.pointer) cancelDrag()
      },
      onBlur: () => cancelDrag(),
      onKeyDown: (e: React.KeyboardEvent) => {
        if (e.defaultPrevented || isCompositionKey(e.nativeEvent)) return
        if (dragRef.current && e.key === 'Escape') {
          cancelDrag()
          e.preventDefault()
          e.stopPropagation()
          return
        }
        if (disabled || dragRef.current || e.altKey || e.metaKey || e.ctrlKey || !e.key.startsWith('Arrow')) return
        e.preventDefault()
        e.stopPropagation()
        const delta = (e.shiftKey ? 10 : 1) * (['ArrowLeft', 'ArrowDown'].includes(e.key) ? -1 : 1)
        if (part === 'alpha') submit(part, { ...value, alpha: clamp(alpha + delta / 100) })
        else if (part === 'hue') submit(part, { ...value, h: (h + delta + 360) % 360 })
        else if (e.key === 'ArrowUp' || e.key === 'ArrowDown')
          submit(part, { ...value, b: clamp(b + delta / 100) })
        else submit(part, { ...value, s: clamp(s + delta / 100) })
      },
    }
  }
  return (
    <div className="asset-spectrum">
      <div
        {...control('area')}
        className="property-color-area"
        role="application"
        aria-label={en ? 'Saturation and brightness' : '饱和度与亮度'}
        style={{
          background:
            'linear-gradient(to top,black,transparent),linear-gradient(to right,white,' + paint(1, 1) + ')',
        }}
      >
        <i style={{ left: `clamp(8px, ${percent(s)}, calc(100% - 8px))`, top: `clamp(8px, ${percent(1 - b)}, calc(100% - 8px))` }} />
      </div>
      <div
        {...control('hue')}
        role="slider"
        aria-label={en ? 'Hue' : '色相'}
        className="property-color-area property-color-hue"
        aria-valuemax={360}
        aria-valuenow={Math.round(h)}
      >
        <i style={{ left: knob(h / 360), top: '50%', background: paint(1, 1) }} />
      </div>
      <div
        {...control('alpha')}
        role="slider"
        aria-label={en ? 'Alpha slider' : '透明度滑块'}
        className="property-color-area property-color-opacity"
        style={{ '--picker-swatch': paint(s, b) } as React.CSSProperties}
        aria-valuemax={100}
        aria-valuenow={Math.round(alpha * 100)}
      >
        <i style={{ left: knob(alpha), top: '50%', background: paint(s, b) }} />
      </div>
    </div>
  )
}
