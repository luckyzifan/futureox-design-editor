import { useState, type ReactNode } from 'react'
import { MixedNumberField } from './MixedNumberField'
import { propertyExpression } from './numeric-expression'
import { UnitNumberField } from './UnitNumberField'
import { useInterfacePreferences } from './interface-preference'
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
  const [toggleState, setToggleState] = useState<{ nodeId: string; open: boolean } | null>(null)
  const uniform = radiiAreUniform(radii)
  const independent = toggleState?.nodeId === nodeId ? toggleState.open : !uniform
  const preferences = useInterfacePreferences()
  const showPropertyLabels = preferences.uiMode === 'figma' && preferences.figmaPropertyLabels
  const toggleBtn = (
    <button type="button" className="corner-independence" aria-pressed={independent} aria-label={tr('独立圆角')} title={tr('独立圆角')}
      onClick={() => setToggleState({ nodeId, open: !independent })}>
      <span /><span /><span /><span />
      {showPropertyLabels && <small className="property-control-caption" aria-hidden="true">{tr('独立圆角')}</small>}
    </button>
  )
  const uniformInput = uniform ? (
    <UnitNumberField unitDescription={unitDescription} historyLabel="圆角" unit="length" diagnosticFamily={2} unitScale={unitScale}
      label={tr('圆角')} caption={leadingField ? '⌜' : undefined} value={radii[0]} min={0}
      onChange={value => update(node => { node.radii = uniformRadii(value) }, '圆角')} />
  ) : (
    <MixedNumberField unitDescription={unitDescription} historyLabel="圆角" unit="length" diagnosticFamily={2}
      label={tr('圆角')} caption={leadingField ? '⌜' : undefined} value={undefined} min={0}
      bases={radii.map(r => r * unitScale)}
      onExpression={expr => update(node => {
        node.radii = node.radii.map(r => Math.max(0, propertyExpression(expr, r * unitScale, 'length') / unitScale)) as [number, number, number, number]
      }, '圆角')}
      onChange={value => update(node => { node.radii = uniformRadii(value / unitScale) }, '圆角')} />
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
