import { useEditorReadOnly } from './editor-selectors'
import { isProtectedPage } from './fig-document'
import { useState, type ReactNode } from 'react'
import { MixedNumberField } from './MixedNumberField'
import { propertyExpression } from './numeric-expression'
import type { Editor } from './engine'
import { PropertyVariableSlot } from './PropertyVariableSlot'
import { UnitNumberField } from './UnitNumberField'
import { useInterfacePreferences } from './interface-preference'
import type { DesignNode } from './model'
import { MAX_SKETCH_RADIUS } from './canvas-material-handles'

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
export function CornerRadiusFields({ editor, nodeId, radii, tr, update, unitDescription, unitScale, leadingField, uniformOnly = false, autoCorners = false, disabled = false, smoothingControl, smoothingActive = false }: {
  disabled?: boolean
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
  /** Sketch concentric (Auto) corners resolve from the parent during layout;
   * a Figma radius edit must detach them or the kernel snaps the authored value back. */
  autoCorners?: boolean
  smoothingControl?: ReactNode
  smoothingActive?: boolean
}) {
  const [toggleState, setToggleState] = useState<{ nodeId: string; open: boolean } | null>(null)
  const readOnly = useEditorReadOnly(editor)
  const blocked = disabled || readOnly || !!(editor && isProtectedPage(editor.state.doc, editor.state.page))
  const uniform = radiiAreUniform(radii)
  const independent = toggleState?.nodeId === nodeId ? toggleState.open : !uniform
  const preferences = useInterfacePreferences()
  const showPropertyLabels = preferences.uiMode === 'figma' && preferences.figmaPropertyLabels
  const formatCornerValue = (value: number) => value >= MAX_SKETCH_RADIUS * unitScale
    ? tr('最大') : String(+value.toFixed(2))
  const editRadii = (mutate: (node: DesignNode) => void) => !blocked && update(node => {
    delete node.autoCorners
    mutate(node)
  }, '圆角')
  const toggleBtn = (
    <button type="button" disabled={blocked} className="corner-independence" aria-pressed={independent} aria-label={tr('独立圆角')} title={tr('独立圆角')}
      onClick={() => setToggleState({ nodeId, open: !independent })}>
      <span /><span /><span /><span />
      {showPropertyLabels && <small className="property-control-caption" aria-hidden="true">{tr('独立圆角')}</small>}
    </button>
  )
  const rawUniformInput = uniform ? (
    <UnitNumberField disabled={blocked} unitDescription={unitDescription} historyLabel="圆角" unit="length" diagnosticFamily={2} unitScale={unitScale}
      label={tr('圆角')} caption={leadingField ? '⌜' : undefined} value={radii[0]} min={0} max={MAX_SKETCH_RADIUS}
      formatValue={formatCornerValue}
      onChange={value => editRadii(node => { node.radii = uniformRadii(value) })} />
  ) : (
    <MixedNumberField disabled={blocked} unitDescription={unitDescription} historyLabel="圆角" unit="length" diagnosticFamily={2}
      label={tr('圆角')} caption={leadingField ? '⌜' : undefined} value={undefined} min={0} max={MAX_SKETCH_RADIUS * unitScale}
      formatValue={formatCornerValue}
      bases={radii.map(r => r * unitScale)}
      onExpression={expr => editRadii(node => {
        node.radii = node.radii.map(r => Math.min(MAX_SKETCH_RADIUS, Math.max(0, propertyExpression(expr, r * unitScale, 'length') / unitScale))) as [number, number, number, number]
      })}
      onChange={value => editRadii(node => { node.radii = uniformRadii(value / unitScale) })} />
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
      <UnitNumberField disabled={blocked} unitDescription={unitDescription} historyLabel={cornerLabels[index]} unit="length" diagnosticFamily={2} unitScale={unitScale}
        key={cornerLabels[index]} label={tr(cornerLabels[index])} caption={leadingField ? cornerShortCaptions[index] : undefined} value={radius} min={0} max={MAX_SKETCH_RADIUS}
        formatValue={formatCornerValue}
        onChange={value => editRadii(node => { node.radii[index] = value })} />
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
  const autoCornersNote = autoCorners && <div className="figma-auto-corners-note" data-testid="figma-auto-corners-note">
    <span>{tr('同心自动圆角 · 修改圆角将断开')}</span>
    <button type="button" disabled={blocked} onClick={() => !blocked && update(node => { delete node.autoCorners }, '断开同心圆角')}>
      {tr('断开')}
    </button>
  </div>
  if (leadingField) {
    return <>
      <div className="figma-appearance-row">
        {leadingField}
        {uniformInput}
        {!uniformOnly && toggleBtn}
      </div>
      {autoCornersNote}
      {!uniformOnly && independent && <div className="field-grid figma-independent-corners">
        {/* The grid reads visually (top-left, top-right, bottom-left,
            bottom-right) while radii are stored clockwise, so the bottom row
            swaps indices onto their canvas quadrants. */}
        {[0, 1, 3, 2].map(index => renderCorner(radii[index], index))}
      </div>}
      {smoothingControl && (independent || smoothingActive) && (
        <div className="figma-corner-smoothing-row" data-testid="figma-corner-smoothing-row">
          {smoothingControl}
        </div>
      )}
    </>
  }
  return <>
    <div className="corner-radius-row">
      <h4>{tr('圆角')}</h4>
      {!uniformOnly && toggleBtn}
    </div>
    {autoCornersNote}
    {!uniformOnly && independent ? <div className="field-grid">
      {[0, 1, 3, 2].map(index => renderCorner(radii[index], index))}
    </div> : uniformInput}
  </>
}
