import { useLayoutEffect, useState } from 'react'
import { usePropertyText } from './property-interface-messages'
import { UnitNumberField } from './UnitNumberField'

function dashTokens(dash: string) {
  const tokens = dash.trim() ? dash.trim().split(/[\s,]+/).filter(Boolean) : []
  const values = tokens.map(token => Number(token)).filter(Number.isFinite)
  return { tokens, values }
}

/** Sketch 2026.4 keeps dash length and gap length as independent fields and
 * offers an automatic equal-gap mode when both are authored together. */
export function SketchDashGapControls({ dash, unitScale, description, onChange, disabled = false }: {
  dash: string
  unitScale: number
  description?: string
  disabled?: boolean
  onChange: (dash: string) => void
}) {
  const { tr, locale } = usePropertyText()
  const en = locale === 'en'
  const { tokens, values } = dashTokens(dash)
  const dashValue = values[0] ?? 0
  const gapValue = values[1] ?? values[0] ?? 0
  const [override, setOverride] = useState<{dash: string; auto: boolean} | null>(null)
  const autoGap = override?.dash === dash ? override.auto : tokens.length < 2 || values[1] === values[0]
  useLayoutEffect(() => {
    setOverride(previous => previous?.dash === dash ? previous : null)
  }, [dash])
  const rest = tokens.slice(2)
  const commit = (nextDash: number, nextGap: number, keepAuto = autoGap) => {
    if (disabled) return
    const d = Math.max(0, Math.min(1e7, Number.isFinite(nextDash) ? nextDash : 0))
    const g = keepAuto ? d : Math.max(0, Math.min(1e7, Number.isFinite(nextGap) ? nextGap : 0))
    const next = [d, g, ...rest.map(Number).filter(Number.isFinite)]
    const rounded = next.map(value => Number(value.toFixed(6)))
    const pattern = rounded.some(value=>value !== 0) ? rounded.join(' ') : ''
    setOverride({dash:pattern, auto:keepAuto})
    if (pattern !== dash) onChange(pattern)
  }
  const dashLabel = en ? 'Dash' : '虚线'
  const gapLabel = en ? 'Gap' : '间隙'
  return <>
    <UnitNumberField disabled={disabled} unitDescription={description} historyLabel="虚线" diagnosticFamily={2} unit="length"
      unitScale={unitScale} label={dashLabel} value={dashValue} min={0} max={1e7} step={1}
      onChange={value => commit(value, autoGap ? value : gapValue, autoGap)} />
    <UnitNumberField disabled={disabled} unitDescription={description} historyLabel="间隙" diagnosticFamily={2} unit="length"
      unitScale={unitScale} label={gapLabel} value={gapValue} min={0} max={1e7} step={1}
      onChange={value => commit(dashValue, value, false)} />
    <label className="check-row" title={en ? 'Match the gap to the dash length' : '让间隙与虚线长度相同'}>
      <input type="checkbox" disabled={disabled} aria-label={en ? 'Equal gap' : '自动等宽间隙'} checked={autoGap}
        onChange={event => {
          if (event.currentTarget.checked) commit(dashValue, dashValue, true)
          else commit(dashValue, gapValue, false)
        }} />
      {en ? 'Equal gap' : '自动等宽间隙'}
    </label>
  </>
}
