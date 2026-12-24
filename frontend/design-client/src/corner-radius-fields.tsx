import { useState, type ReactNode } from 'react'
import { MixedNumberField } from './MixedNumberField'
import { propertyExpression } from './numeric-expression'
import type { Editor } from './engine'
import { PropertyVariableSlot } from './PropertyVariableSlot'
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
export function CornerRadiusFields({ editor, nodeId, radii, tr, update, unitDescription, unitScale, leadingField, uniformOnly = false }: {
  editor?: Editor
  nodeId: string
  radii: [number, number, number, number]
  tr: (text: string) => string
  update: (fn: (node: DesignNode) => void, label?: string) => void
  unitDescription?: string
  unitScale: number
  leadingField?: ReactNode
  /** Boolean/vector results only expose one result-wide radius. */
  uniformOnly?: boolean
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
  const rawUniformInput = uniform ? (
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
  const uniformInput = editor ? (
    <PropertyVariableSlot editor={editor} nodeId={nodeId} path="cornerRadius" kinds={['number']}
      applyLabel="应用圆角变量" boundPrefix={{ zh: '圆角变量', en: 'Corner radius variable' }} unbindLabel="解除圆角变量"
      searchLabel="搜索圆角变量" filterLabel="圆角变量集合" listLabel="圆角变量" emptyLabel="没有匹配的数值变量">
      {rawUniformInput}
    </PropertyVariableSlot>
  ) : rawUniformInput
  const renderCorner = (radius: number, index: number) => {
    const field = (
      <UnitNumberField unitDescription={unitDescription} historyLabel={cornerLabels[index]} unit="length" diagnosticFamily={2} unitScale={unitScale}
        key={cornerLabels[index]} label={tr(cornerLabels[index])} caption={leadingField ? cornerShortCaptions[index] : undefined} value={radius} min={0}
        onChange={value => update(node => { node.radii[index] = value }, cornerLabels[index])} />
    )
    return editor ? (
      <PropertyVariableSlot key={cornerLabels[index]} editor={editor} nodeId={nodeId} path={`radii.${index}`} kinds={['number']}
        applyLabel={`应用${cornerLabels[index]}圆角变量`} boundPrefix={{ zh: `${cornerLabels[index]}圆角变量`, en: `Corner ${index + 1} variable` }}
        unbindLabel={`解除${cornerLabels[index]}圆角变量`} searchLabel="搜索圆角变量" filterLabel="圆角变量集合"
        listLabel="圆角变量" emptyLabel="没有匹配的数值变量">
        {field}
      </PropertyVariableSlot>
    ) : field
  }
  if (leadingField) {
    return <>
      <div className="figma-appearance-row">
        {leadingField}
        {uniformInput}
        {!uniformOnly && toggleBtn}
      </div>
      {!uniformOnly && independent && <div className="field-grid figma-independent-corners">
        {/* The grid reads visually (top-left, top-right, bottom-left,
            bottom-right) while radii are stored clockwise, so the bottom row
            swaps indices onto their canvas quadrants. */}
        {[0, 1, 3, 2].map(index => renderCorner(radii[index], index))}
      </div>}
    </>
  }
  return <>
    <div className="corner-radius-row">
      <h4>{tr('圆角')}</h4>
      {!uniformOnly && toggleBtn}
    </div>
    {!uniformOnly && independent ? <div className="field-grid">
      {radii.map((radius, index) => renderCorner(radius, index))}
    </div> : uniformInput}
  </>
}
