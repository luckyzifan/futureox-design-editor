import { useRef, type ComponentPropsWithRef, type PointerEvent } from 'react'

type DraftProps = Omit<ComponentPropsWithRef<'input'>, 'onChange'|'value'|'type'|'min'|'max'|'step'> & {
  value: string
  onValue(value: string): void
  min: number
  max: number
  step?: number
}

const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(max, n))

/** Keep the raw draft (including incomplete signs and empty values) until
 * the owning form decides whether it may commit. */
export function NumericDraftControl({value, onValue, min, max, step = 1, onKeyDown, ...props}: DraftProps) {
  const current = value.trim() ? Number(value) : NaN
  return <input {...props} type="text" inputMode={step === 1 ? 'numeric' : 'decimal'} role="spinbutton" min={min} max={max} step={step}
    aria-valuemin={min} aria-valuemax={max} aria-valuenow={Number.isFinite(current) ? current : undefined}
    value={value} onInput={event=>onValue(event.currentTarget.value)}
    onChange={event=>{ if (event.nativeEvent.type === 'change') onValue(event.currentTarget.value) }}
    onKeyDown={event=>{
      onKeyDown?.(event)
      if (event.defaultPrevented || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229 ||
          event.ctrlKey || event.metaKey || event.altKey || props.readOnly) return
      if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return
      event.preventDefault()
      const base = Number.isFinite(current) ? current : 0
      const delta = step * (event.shiftKey ? 10 : 1) * (event.key === 'ArrowUp' ? 1 : -1)
      onValue(String(clamp(Number((base + delta).toFixed(8)), min, max)))
    }}/>
}

export function DraftSlider({label,value,min,max,step,onValue}: {
  label:string; value:number; min:number; max:number; step:number; onValue(value:string):void
}) {
  const drag = useRef<{id:number; start:number; left:number; width:number} | null>(null)
  const safeStep = Number.isFinite(step) && step > 0 ? step : 1
  function move(event: PointerEvent<HTMLDivElement>) {
    const state = drag.current
    if (!state || state.id !== event.pointerId) return
    if (max <= min) { onValue(String(min)); return }
    const ratio = clamp((event.clientX - state.left) / state.width, 0, 1)
    onValue(String(clamp(min + Math.round((max-min)*ratio/safeStep)*safeStep,min,max)))
  }
  function releaseCapture(target: HTMLDivElement, pointerId: number) {
    try {
      if (target.hasPointerCapture?.(pointerId)) target.releasePointerCapture(pointerId)
    } catch (error) { void error }
  }
  function cancel(event:PointerEvent<HTMLDivElement>) {
    const state = drag.current
    if (!state || event.pointerId !== state.id) return
    drag.current = null
    releaseCapture(event.currentTarget, event.pointerId)
    onValue(String(state.start))
  }
  const span = max - min
  const percent = span > 0 ? clamp(((value - min) / span) * 100, 0, 100) : 0
  return <div role="slider" aria-label={label} tabIndex={0} aria-valuenow={value} aria-valuemin={min} aria-valuemax={max}
    onPointerDown={event=>{
      if (drag.current || event.button !== 0 || event.isPrimary === false) return
      const {width,left} = event.currentTarget.getBoundingClientRect()
      if (width <= 0) return
      event.currentTarget.setPointerCapture?.(event.pointerId)
      drag.current = {id:event.pointerId, start:value, left, width}
      move(event)
    }}
    onPointerMove={move} onLostPointerCapture={cancel} onPointerCancel={cancel}
    onPointerUp={event=>{
      if (!drag.current || drag.current.id !== event.pointerId) return
      move(event)
      drag.current = null
      releaseCapture(event.currentTarget, event.pointerId)
    }}
    onKeyDown={event=>{
      if (event.defaultPrevented || event.nativeEvent.isComposing || event.nativeEvent.keyCode===229 ||
          event.ctrlKey || event.metaKey || event.altKey) return
      if (event.shiftKey && !['ArrowLeft', 'ArrowDown', 'ArrowRight', 'ArrowUp'].includes(event.key)) return
      const delta = safeStep * (event.shiftKey ? 10 : 1)
      const next = {ArrowLeft:value-delta,ArrowDown:value-delta,ArrowRight:value+delta,ArrowUp:value+delta,
        PageUp:value+10*safeStep,PageDown:value-10*safeStep,Home:min,End:max}
      if (!Object.hasOwn(next,event.key)) return
      event.preventDefault()
      onValue(String(clamp(next[event.key as keyof typeof next],min,max)))
    }}>
    <span style={{left:`${percent}%`}}/>
  </div>
}
