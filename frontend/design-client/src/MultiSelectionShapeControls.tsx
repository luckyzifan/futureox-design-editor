import { useState, type ReactNode } from 'react'
import { AppSelect, type AppSelectOption } from './AppSelect'
import { MAX_SKETCH_RADIUS, toggleSketchMaxRadius } from './canvas-material-handles'
import { MixedNumberField } from './MixedNumberField'
import { propertyExpression } from './numeric-expression'
import { MAX_SHAPE_POINTS, type CornerStyle, type DesignNode } from './model'
import type { PropertyUnitReader } from './property-units'
import { commonValue } from './selection-properties'
import { usePropertyText } from './property-interface-messages'

const SKETCH_CORNER_STYLES = [
  ['auto', 'Auto', '自动'],
  ['rounded', 'Rounded', '圆角'],
  ['smooth', 'Smooth', '平滑'],
  ['angled', 'Angled', '成角度的'],
  ['inside-square', 'Inside Square', '内直角'],
  ['inside-arc', 'Inside Arc', '内弧'],
] as const
type SketchCornerStyleOption = (typeof SKETCH_CORNER_STYLES)[number][0]

const CORNER_LABELS = ['左上', '右上', '右下', '左下'] as const
const CORNER_CAPTIONS = ['⌜', '⌝', '⌟', '⌞'] as const

type MultiUpdate = (label: string, change: (node: DesignNode, units: PropertyUnitReader) => void) => void

export function MultiSelectionCornerControls({
  nodes,
  readUnits,
  sketch,
  tr,
  update,
  leadingField,
}: {
  nodes: DesignNode[]
  readUnits: PropertyUnitReader
  sketch: boolean
  tr: (source: string) => string
  update: MultiUpdate
  leadingField: ReactNode
}) {
  const { locale } = usePropertyText()
  const en = locale === 'en'
  const selectionKey = nodes.map(node => node.id).join(',')
  const [toggleState, setToggleState] = useState<{ key: string; open: boolean } | null>(null)
  const cornerRadii = nodes.map(node => node.radii.map(radius => radius * readUnits(node.id).style))
  const uniformCornerRadius = commonValue(cornerRadii.map(values => commonValue(values)))
  const anyNonUniform = nodes.some(node => node.radii.some(radius => radius !== node.radii[0]))
  const independent = toggleState?.key === selectionKey ? toggleState.open : anyNonUniform
  const smoothings = nodes.map(node => (node.smoothing ?? 0) * 100)
  const sharedSmoothing = commonValue(smoothings)
  const cornerOrder = sketch ? ([0, 1, 2, 3] as const) : ([0, 1, 3, 2] as const)
  const nodeCornerStyle = (node: DesignNode): SketchCornerStyleOption | 'mixed' =>
    node.autoCorners ? 'auto' : node.cornerStyles ? 'mixed' : (node.cornerStyle ?? (node.smoothing > 0 ? 'smooth' : 'rounded'))
  const sharedCornerStyle = commonValue(nodes.map(nodeCornerStyle)) ?? 'mixed'
  const sketchCornerStyleOptions: AppSelectOption<SketchCornerStyleOption | 'mixed'>[] = [
    ...(sharedCornerStyle === 'mixed' ? [{ value: 'mixed' as const, label: tr('混合'), disabled: true }] : []),
    ...SKETCH_CORNER_STYLES.map(([value, english, chinese]) => ({ value, label: en ? english : chinese })),
  ]
  const allMaxRadius = nodes.every(node => node.radii.every(radius => radius >= MAX_SKETCH_RADIUS))

  return (
    <>
      {sketch && (
        <div className="sketch-multi-corner-style" data-testid="multi-sketch-corner-style">
          <AppSelect<SketchCornerStyleOption | 'mixed'>
            ariaLabel={en ? 'Corner style' : '圆角样式'}
            value={sharedCornerStyle}
            minMenuWidth={140}
            options={sketchCornerStyleOptions}
            onChange={next => {
              if (next === 'mixed') return
              update('批量修改圆角样式', node => {
                delete node.cornerStyles
                if (next === 'auto') {
                  node.autoCorners = true
                  return
                }
                delete node.autoCorners
                if (next === 'smooth' || next === 'rounded') delete node.cornerStyle
                else node.cornerStyle = next as CornerStyle
                node.smoothing = next === 'smooth' ? (node.smoothing || 0.6) : 0
              })
            }}
          />
          <button
            type="button"
            data-testid="multi-sketch-max-radius"
            aria-label={en ? 'Toggle maximum corner radius' : '切换最大圆角'}
            aria-pressed={allMaxRadius}
            onClick={() => update('最大圆角', node => { toggleSketchMaxRadius(node) })}
          >
            {en ? 'Max' : '最大'}
          </button>
        </div>
      )}
      <div className={sketch ? undefined : 'figma-appearance-row multi-appearance-row'}>
        {leadingField}
        <MixedNumberField
          label={tr('圆角')}
          caption="⌜"
          historyLabel="圆角"
          unit="length"
          diagnosticFamily={2}
          value={uniformCornerRadius}
          bases={cornerRadii.flat()}
          min={0}
          onExpression={expr => update('修改所选图层圆角', (node, units) => {
            const scale = units(node.id).style
            node.radii = node.radii.map(radius => Math.max(0, propertyExpression(expr, radius * scale, 'length') / scale)) as DesignNode['radii']
          })}
          onChange={radius => update('修改所选图层圆角', (node, units) => {
            const value = Math.max(0, radius / units(node.id).style)
            node.radii = [value, value, value, value]
          })}
        />
        <button
          type="button"
          className="corner-independence"
          data-testid="multi-independent-corners-toggle"
          aria-pressed={independent}
          aria-label={tr('独立圆角')}
          title={tr('独立圆角')}
          onClick={() => setToggleState({ key: selectionKey, open: !independent })}
        >
          <span /><span /><span /><span />
        </button>
      </div>
      {independent && (
        <div className="field-grid figma-independent-corners" data-testid="multi-independent-corners">
          {cornerOrder.map(index => {
            const values = nodes.map(node => (node.radii[index] ?? 0) * readUnits(node.id).style)
            const cornerLabel = CORNER_LABELS[index]
            return (
              <MixedNumberField
                key={cornerLabel}
                label={tr(cornerLabel)}
                caption={sketch ? undefined : CORNER_CAPTIONS[index]}
                historyLabel={cornerLabel}
                unit="length"
                diagnosticFamily={2}
                value={commonValue(values)}
                bases={values}
                min={0}
                onExpression={expr => update('修改所选图层圆角', (node, units) => {
                  const scale = units(node.id).style
                  const current = (node.radii[index] ?? 0) * scale
                  node.radii[index] = Math.max(0, propertyExpression(expr, current, 'length') / scale)
                })}
                onChange={radius => update('修改所选图层圆角', (node, units) => {
                  node.radii[index] = Math.max(0, radius / units(node.id).style)
                })}
              />
            )
          })}
        </div>
      )}
      <div className="geometry-primitive-smoothing" data-testid="multi-corner-smoothing">
        <MixedNumberField
          historyLabel="圆角平滑 %"
          diagnosticFamily={2}
          unit="percent"
          label={tr('圆角平滑 %')}
          caption={tr('平滑')}
          value={sharedSmoothing}
          bases={smoothings}
          min={0}
          max={100}
          onExpression={expr => update('修改所选图层圆角平滑', node => {
            const next = Math.max(0, Math.min(100, propertyExpression(expr, (node.smoothing ?? 0) * 100, 'percent')))
            node.smoothing = next / 100
          })}
          onChange={value => update('修改所选图层圆角平滑', node => {
            node.smoothing = Math.max(0, Math.min(1, value / 100))
          })}
        />
      </div>
    </>
  )
}

export function MultiSelectionPrimitiveFields({
  nodes,
  readUnits,
  tr,
  update,
}: {
  nodes: DesignNode[]
  readUnits: PropertyUnitReader
  tr: (source: string) => string
  update: MultiUpdate
}) {
  const pointCounts = nodes.map(node => node.points)
  const allStars = nodes.every(node => node.kind === 'star')
  const noNetwork = nodes.every(node => !node.network)
  const ratios = allStars ? nodes.map(node => node.innerRadius * 100) : []
  const cornerRadii = noNetwork ? nodes.map(node => (node.cornerRadius ?? 0) * readUnits(node.id).style) : []
  const smoothings = noNetwork ? nodes.map(node => (node.smoothing ?? 0) * 100) : []

  return (
    <div className="geometry-primitive-fields" role="group" aria-label={tr('形状')} data-testid="multi-primitive-shape-fields">
      <MixedNumberField
        historyLabel="顶点数量"
        diagnosticFamily={2}
        unit="number"
        label={tr('顶点数量')}
        value={commonValue(pointCounts)}
        bases={pointCounts}
        min={3}
        max={MAX_SHAPE_POINTS}
        onExpression={expr => update('修改所选图层顶点数量', node => {
          node.points = Math.max(3, Math.min(MAX_SHAPE_POINTS, Math.round(propertyExpression(expr, node.points, 'number'))))
        })}
        onChange={value => update('修改所选图层顶点数量', node => {
          node.points = Math.max(3, Math.min(MAX_SHAPE_POINTS, Math.round(value)))
        })}
      />
      {allStars && (
        <MixedNumberField
          historyLabel="内半径 %"
          diagnosticFamily={2}
          unit="percent"
          label={tr('内半径 %')}
          value={commonValue(ratios)}
          bases={ratios}
          min={0}
          max={100}
          onExpression={expr => update('修改所选图层内半径', node => {
            const next = Math.max(0, Math.min(100, propertyExpression(expr, node.innerRadius * 100, 'percent')))
            node.innerRadius = next / 100
          })}
          onChange={value => update('修改所选图层内半径', node => {
            node.innerRadius = Math.max(0, Math.min(1, value / 100))
          })}
        />
      )}
      {noNetwork && (
        <div className="geometry-primitive-corner">
          <MixedNumberField
            historyLabel="顶点圆角"
            diagnosticFamily={2}
            unit="length"
            label={tr('顶点圆角')}
            value={commonValue(cornerRadii)}
            bases={cornerRadii}
            min={0}
            onExpression={expr => update('修改所选图层顶点圆角', (node, units) => {
              const scale = units(node.id).style
              const current = (node.cornerRadius ?? 0) * scale
              node.cornerRadius = Math.max(0, propertyExpression(expr, current, 'length') / scale)
            })}
            onChange={value => update('修改所选图层顶点圆角', (node, units) => {
              node.cornerRadius = Math.max(0, value / units(node.id).style)
            })}
          />
        </div>
      )}
      {noNetwork && (
        <div className="geometry-primitive-smoothing">
          <MixedNumberField
            historyLabel="圆角平滑 %"
            diagnosticFamily={2}
            unit="percent"
            label={tr('圆角平滑 %')}
            caption={tr('平滑')}
            value={commonValue(smoothings)}
            bases={smoothings}
            min={0}
            max={100}
            onExpression={expr => update('修改所选图层圆角平滑', node => {
              const next = Math.max(0, Math.min(100, propertyExpression(expr, (node.smoothing ?? 0) * 100, 'percent')))
              node.smoothing = next / 100
            })}
            onChange={value => update('修改所选图层圆角平滑', node => {
              node.smoothing = Math.max(0, Math.min(1, value / 100))
            })}
          />
        </div>
      )}
    </div>
  )
}
