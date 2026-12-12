import { useState, type ReactNode } from 'react'
import { DraftInput } from './DraftInput'
import { UnitNumberField } from './UnitNumberField'
import type { DesignNode } from './model'

const cornerLabels = ['左上', '右上', '右下', '左下'] as const
const cornerShortCaptions = ['⌜', '⌝', '⌟', '⌞'] as const
export function radiiAreUniform(radii: readonly number[]) {
  return radii.length === 4 && radii.every(value => value === radii[0])
}
export function uniformRadii(value: number): [number, number, number, number] {
  return [value, value, value, value]
}

/** Figma Mac shows one corner-radius field until corners differ or the
 * independent-corners control is on. Smoothing stays with the rectangle. */
export function CornerRadiusFields({ nodeId, radii, tr, update, unitDescription, unitScale, leadingField }: {
  nodeId: string
  radii: [number, number, number, number]
  tr: (text: string) => string
  update: (fn: (node: DesignNode) => void, label?: string) => void
  unitDescription?: string
  unitScale: number
  leadingField?: ReactNode
}) {
  const [expandedId, setExpandedId] = useState<string | null>(null)
  const expanded = expandedId === nodeId
  const independent = expanded || !radiiAreUniform(radii)
  const toggleBtn = (
    <button type="button" className="corner-independence" aria-pressed={independent} aria-label={tr('独立圆角')} title={tr('独立圆角')}
      onClick={() => { if (radiiAreUniform(radii)) setExpandedId(expanded ? null : nodeId) }}>
      <span /><span /><span /><span />
    </button>
  )
  const uniform = radiiAreUniform(radii)
  const uniformInput = uniform ? (
    <UnitNumberField unitDescription={unitDescription} historyLabel="圆角" unit="length" diagnosticFamily={2} unitScale={unitScale}
      label={tr('圆角')} caption={leadingField ? '⌜' : undefined} value={radii[0]} min={0}
      onChange={value => update(node => { node.radii = uniformRadii(value) }, '圆角')} />
  ) : (
    <label className="number-field">
      <span title={tr('圆角')}>{leadingField ? '⌜' : tr('圆角')}</span>
      <DraftInput aria-label={tr('圆角')} placeholder={tr('混合')} value="" inputMode="decimal"
        validate={text => text.trim() !== '' && Number.isFinite(Number(text)) && Number(text) >= 0}
        onCommit={text => update(node => { node.radii = uniformRadii(Number(text) / unitScale) }, '圆角')} />
    </label>
  )
  if (leadingField) {
    return <>
      <div className="figma-appearance-row">
        {leadingField}
        {uniformInput}
        {toggleBtn}
      </div>
      {independent && <div className="field-grid figma-independent-corners">
        {radii.map((radius, index) => <UnitNumberField unitDescription={unitDescription} historyLabel={cornerLabels[index]} unit="length" diagnosticFamily={2} unitScale={unitScale}
          key={cornerLabels[index]} label={tr(cornerLabels[index])} caption={cornerShortCaptions[index]} value={radius} min={0}
          onChange={value => update(node => { node.radii[index] = value }, cornerLabels[index])} />)}
      </div>}
    </>
  }
  return <>
    <div className="corner-radius-row">
      <h4>{tr('圆角')}</h4>
      {toggleBtn}
    </div>
    {independent ? <div className="field-grid">
      {radii.map((radius, index) => <UnitNumberField unitDescription={unitDescription} historyLabel={cornerLabels[index]} unit="length" diagnosticFamily={2} unitScale={unitScale}
        key={cornerLabels[index]} label={tr(cornerLabels[index])} value={radius} min={0}
        onChange={value => update(node => { node.radii[index] = value }, cornerLabels[index])} />)}
    </div> : uniformInput}
  </>
}
