import { useState, type PointerEvent } from 'react'
import { formatHex, hsbToRgb, rgbToHsb } from './color-field'
import type { colorFields } from './sketch-assets'

type Color = NonNullable<ReturnType<typeof colorFields>>
type Part = 'area' | 'hue' | 'alpha'
type Value = { h: number; s: number; b: number; alpha: number }
type Drag = { pointer: number; value: Value; submit: (part: Part, value: Value) => void }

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
  const [greyHue, setGreyHue] = useState(0)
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
    if (part === 'alpha') commit(4, String(+(v.alpha * 100).toFixed(2)))
    else {
      setGreyHue(v.h)
      commit(3, formatHex(hsbToRgb(v.h, v.s, v.b)))
    }
  }
  const clamp = (n: number) => Math.min(1, Math.max(0, n))
  function control(part: Part) {
    function location(e: PointerEvent<HTMLDivElement>) {
      const r = e.currentTarget.getBoundingClientRect()
      const inset = part === 'area' ? 0 : 6
      const x = clamp((e.clientX - r.left - inset) / (r.width - 2 * inset))
      const y = clamp((e.clientY - r.top) / r.height)
      return part === 'area'
        ? { ...value, s: x, b: 1 - y }
        : part === 'alpha'
          ? { ...value, alpha: x }
          : { ...value, h: x * 360 }
    }
    return {
      tabIndex: disabled ? -1 : 0,
      'aria-disabled': disabled,
      onPointerDown: (e: PointerEvent<HTMLDivElement>) => {
        if (disabled || e.button || drag) return
        e.currentTarget.focus()
        e.currentTarget.setPointerCapture(e.pointerId)
        setDrag({ pointer: e.pointerId, value: location(e), submit })
      },
      onPointerMove: (e: PointerEvent<HTMLDivElement>) => {
        if (e.pointerId === drag?.pointer) setDrag({ ...drag, value: location(e) })
      },
      onPointerUp: (e: PointerEvent<HTMLDivElement>) => {
        if (e.pointerId === drag?.pointer) {
          setDrag(undefined)
          drag.submit(part, location(e))
        }
      },
      onLostPointerCapture: () => setDrag(undefined),
      onBlur: () => setDrag(undefined),
      onKeyDown: (e: React.KeyboardEvent) => {
        if (drag && e.key === 'Escape') {
          setDrag(undefined)
          e.preventDefault()
          e.stopPropagation()
          return
        }
        if (disabled || drag || e.altKey || e.metaKey || e.ctrlKey || !e.key.startsWith('Arrow')) return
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
