import { useState } from 'react'
import { usePropertyText } from './property-interface-messages'
import { UnitNumberField } from './UnitNumberField'

function dashTokens(dash: string) {
  const tokens = dash.trim() ? dash.trim().split(/[\s,]+/).filter(Boolean) : []
  const values = tokens.map(token => Number(token)).filter(Number.isFinite)
  return { tokens, values }
}

/** Sketch 2026.4 keeps dash length and gap length as independent fields and
 * offers an automatic equal-gap mode when both are authored together. */
export function SketchDashGapControls({ dash, unitScale, description, onChange }: {
  dash: string
  unitScale: number
  description?: string
  onChange: (dash: string) => void
}) {
  const { tr, locale } = usePropertyText()
  const en = locale === 'en'
  const { tokens, values } = dashTokens(dash)
  const dashValue = values[0] ?? 0
  const gapValue = values[1] ?? values[0] ?? 0
  const [autoOverride, setAutoOverride] = useState<boolean | null>(null)
  const autoGap = autoOverride ?? (tokens.length < 2 || values[1] === values[0])
  const rest = tokens.slice(2)
  const commit = (nextDash: number, nextGap: number, keepAuto = autoGap) => {
    setAutoOverride(keepAuto)
    const d = Math.max(0, Math.min(1e7, Number.isFinite(nextDash) ? nextDash : 0))
    const g = keepAuto ? d : Math.max(0, Math.min(1e7, Number.isFinite(nextGap) ? nextGap : 0))
    const next = [d, g, ...rest.map(Number).filter(Number.isFinite)]
    onChange(next.map(value => String(Number(value.toFixed(6)))).join(' '))
  }
  const dashLabel = en ? 'Dash' : '虚线'
  const gapLabel = en ? 'Gap' : '间隙'
  return <>
    <UnitNumberField unitDescription={description} historyLabel="虚线" diagnosticFamily={2} unit="length"
      unitScale={unitScale} label={dashLabel} value={dashValue} min={0} max={1e7} step={1}
      onChange={value => commit(value, autoGap ? value : gapValue, autoGap)} />
    <UnitNumberField unitDescription={description} historyLabel="间隙" diagnosticFamily={2} unit="length"
      unitScale={unitScale} label={gapLabel} value={gapValue} min={0} max={1e7} step={1}
      onChange={value => commit(dashValue, value, false)} />
    <label className="check-row" title={en ? 'Match the gap to the dash length' : '让间隙与虚线长度相同'}>
      <input type="checkbox" aria-label={en ? 'Equal gap' : '自动等宽间隙'} checked={autoGap}
        onChange={event => {
          if (event.currentTarget.checked) commit(dashValue, dashValue, true)
          else commit(dashValue, gapValue, false)
        }} />
      {en ? 'Equal gap' : '自动等宽间隙'}
    </label>
  </>
}
