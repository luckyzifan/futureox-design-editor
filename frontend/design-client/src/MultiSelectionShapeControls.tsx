import { useState, type ReactNode } from 'react'
import { Settings } from 'lucide-react'
import { MixedNumberField } from './MixedNumberField'
import { AppSelect } from './AppSelect'
import { usePropertyText } from './property-interface-messages'
import { propertyExpression } from './numeric-expression'
import { MAX_SHAPE_POINTS, type DesignNode } from './model'
import type { PropertyUnitReader } from './property-units'
import { commonValue } from './selection-properties'
import { prepareRadiusEdit, clearNodeBindings } from './node-binding-cleanup'

const CORNER_LABELS = ['左上', '右上', '右下', '左下'] as const
const CORNER_CAPTIONS = ['⌜', '⌝', '⌟', '⌞'] as const

type MultiUpdate = (label: string, change: (node: DesignNode, units: PropertyUnitReader) => void) => void

function canSmoothNode(node: DesignNode, sketch: boolean) {
  return !sketch || !node.cornerStyles || node.cornerStyles.some(style => style === null)
}

function setSmoothing(node: DesignNode, value: number, sketch: boolean) {
  if (sketch) {
    if (!canSmoothNode(node, sketch)) return
    delete node.autoCorners
    if (!node.cornerStyles) delete node.cornerStyle
  }
  node.smoothing = Math.max(0, Math.min(1, value / 100))
}

const SKETCH_CORNER_COPY = {
  en: { corners: 'Corners', settings: 'Corner settings' },
  'zh-CN': { corners: '角', settings: '圆角设置' },
} as const

function SmoothingDisclosure({
  active,
  manualOpen,
  onManualOpenChange,
  testId,
  children,
}: {
  active: boolean
  manualOpen?: boolean
  onManualOpenChange?: (open: boolean) => void
  testId: string
  children: ReactNode
}) {
  const { locale } = usePropertyText()
  const [localManual, setLocalManual] = useState<boolean>()
  const manual = onManualOpenChange ? manualOpen : localManual
  const setManual = onManualOpenChange ?? setLocalManual
  return <details className="layout-options figma-appearance-more" data-testid={testId}
    open={manual ?? active} onToggle={event => {
      if (event.currentTarget.open !== (manual ?? active)) setManual(event.currentTarget.open)
    }}>
    <summary>{{ en: 'Corner smoothing', 'zh-CN': '圆角平滑' }[locale]}</summary>
    <div className="geometry-primitive-smoothing">{children}</div>
  </details>
}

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
  const selectionKey = nodes.map(node => node.id).join(',')
  const [toggleState, setToggleState] = useState<{ key: string; open: boolean } | null>(null)
  const [smoothingManual, setSmoothingManual] = useState<{ key: string; open: boolean } | null>(null)
  const [sketchSettingsState, setSketchSettingsState] = useState<{ key: string; open: boolean } | null>(null)
  const cornerRadii = nodes.map(node => node.radii.map(radius => radius * readUnits(node.id).style))
  const uniformCornerRadius = commonValue(cornerRadii.map(values => commonValue(values)))
  const anyNonUniform = nodes.some(node => node.radii.some(radius => radius !== node.radii[0]))
  const automatic = nodes.some(node => !!node.autoCorners)
  const independent = !automatic && (toggleState?.key === selectionKey ? toggleState.open : anyNonUniform)
  const smoothings = nodes.map(node => (node.smoothing ?? 0) * 100)
  const hasSmoothing = smoothings.some(value => value > 0)
  const hasCornerStyles = nodes.some(node => !!node.cornerStyles)
  const sharedSmoothing = commonValue(smoothings)
  const sketchSettingsOpen = sketchSettingsState?.key === selectionKey && sketchSettingsState.open
  const showSketchSmoothing = hasSmoothing || hasCornerStyles || sketchSettingsOpen
  const showFigmaSmoothing = hasSmoothing || independent
  const manualSmoothing = smoothingManual?.key === selectionKey ? smoothingManual.open : undefined
  const cornerOrder = [0, 1, 3, 2] as const
  const styleOf = (node: DesignNode) => node.autoCorners ? 'auto'
    : node.cornerStyles ? 'mixed'
      : node.cornerStyle ?? (node.smoothing > 0 ? 'smooth' : 'rounded')
  const sharedStyle = commonValue(nodes.map(styleOf))
  const styleLabels = locale === 'en'
    ? { auto: 'Auto', rounded: 'Rounded', smooth: 'Smooth', angled: 'Angled', 'inside-square': 'Inside Square', 'inside-arc': 'Inside Arc' }
    : { auto: '自动', rounded: '圆角', smooth: '平滑', angled: '成角度的', 'inside-square': '内直角', 'inside-arc': '内弧' }
  const smoothingDisabled = sketch && nodes.every(node => !canSmoothNode(node, sketch))
  const smoothingField = <MixedNumberField
    disabled={smoothingDisabled}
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
      setSmoothing(node,next,sketch)
    })}
    onChange={value => update('修改所选图层圆角平滑', node => {
      setSmoothing(node,value,sketch)
    })}
  />

  return (
    <>
      {sketch && <div className="sketch-corner-heading">
        <h4>{SKETCH_CORNER_COPY[locale].corners}</h4>
        <button
          type="button"
          data-testid="multi-sketch-corner-settings"
          disabled={smoothingDisabled}
          aria-label={SKETCH_CORNER_COPY[locale].settings}
          title={SKETCH_CORNER_COPY[locale].settings}
          aria-expanded={sketchSettingsOpen}
          onClick={() => setSketchSettingsState({ key: selectionKey, open: !sketchSettingsOpen })}
        >
          <Settings size={14} aria-hidden="true" />
        </button>
      </div>}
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
            prepareRadiusEdit(node)
            const scale = units(node.id).style
            node.radii = node.radii.map(radius => Math.max(0, propertyExpression(expr, radius * scale, 'length') / scale)) as DesignNode['radii']
          })}
          onChange={radius => update('修改所选图层圆角', (node, units) => {
            prepareRadiusEdit(node)
            const value = Math.max(0, radius / units(node.id).style)
            node.radii = [value, value, value, value]
          })}
        />
        <button
          type="button"
          className="corner-independence"
          data-testid="multi-independent-corners-toggle"
          disabled={automatic}
          aria-pressed={independent}
          aria-label={tr('独立圆角')}
          title={tr('独立圆角')}
          onClick={() => setToggleState({ key: selectionKey, open: !independent })}
        >
          <span /><span /><span /><span />
        </button>
      </div>
      {sketch && <label className="labeled-select multi-corner-style">
        <span>{locale === 'en' ? 'Corner style' : '圆角样式'}</span>
        <AppSelect<string>
          ariaLabel={locale === 'en' ? 'Corner style' : '圆角样式'}
          minMenuWidth={140}
          value={sharedStyle ?? 'mixed'}
          options={[
            ...(sharedStyle === undefined || sharedStyle === 'mixed'
              ? [{ value: 'mixed', label: tr('混合'), disabled: true }] : []),
            ...(['auto', 'rounded', 'smooth', 'angled', 'inside-square', 'inside-arc'] as const)
              .map(value => ({ value, label: styleLabels[value] })),
          ]}
          onChange={value => {
            if (value === 'mixed') return
            update('更改圆角样式', node => {
              delete node.cornerStyles
              if (value === 'auto') {
                delete node.cornerStyle
                node.autoCorners = true
                return
              }
              delete node.autoCorners
              if (value === 'smooth' || value === 'rounded') delete node.cornerStyle
              else node.cornerStyle = value as DesignNode['cornerStyle']
              node.smoothing = value === 'smooth' ? node.smoothing || 0.6 : 0
            })
          }}
        />
      </label>}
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
                  prepareRadiusEdit(node,index)
                  const scale = units(node.id).style
                  const current = (node.radii[index] ?? 0) * scale
                  node.radii[index] = Math.max(0, propertyExpression(expr, current, 'length') / scale)
                })}
                onChange={radius => update('修改所选图层圆角', (node, units) => {
                  prepareRadiusEdit(node,index)
                  node.radii[index] = Math.max(0, radius / units(node.id).style)
                })}
              />
            )
          })}
        </div>
      )}
      {sketch ? (showSketchSmoothing && <div className="geometry-primitive-smoothing" data-testid="multi-corner-smoothing">
        {smoothingField}
      </div>) : (showFigmaSmoothing && <SmoothingDisclosure
        key={selectionKey}
        testId="multi-corner-smoothing"
        active={hasSmoothing}
        manualOpen={manualSmoothing}
        onManualOpenChange={open => setSmoothingManual({ key: selectionKey, open })}
      >{smoothingField}</SmoothingDisclosure>)}
    </>
  )
}

export function MultiSelectionPrimitiveFields({
  nodes,
  readUnits,
  tr,
  update,
  sketch = false,
}: {
  nodes: DesignNode[]
  readUnits: PropertyUnitReader
  tr: (source: string) => string
  update: MultiUpdate
  sketch?: boolean
}) {
  if (nodes.some(node => node.network || node.vectorGeometry)) return null
  const pointCounts = nodes.map(node => node.points)
  const allStars = nodes.every(node => node.kind === 'star')
  const ratios = allStars ? nodes.map(node => node.innerRadius * 100) : []
  const cornerRadii = nodes.map(node => (node.cornerRadius ?? 0) * readUnits(node.id).style)
  const smoothings = nodes.map(node => (node.smoothing ?? 0) * 100)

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
            clearNodeBindings(node, ['cornerRadius'])
            const scale = units(node.id).style
            const current = (node.cornerRadius ?? 0) * scale
            node.cornerRadius = Math.max(0, propertyExpression(expr, current, 'length') / scale)
          })}
          onChange={value => update('修改所选图层顶点圆角', (node, units) => {
            clearNodeBindings(node, ['cornerRadius'])
            node.cornerRadius = Math.max(0, value / units(node.id).style)
          })}
        />
      </div>
      {(() => {
        const field = <MixedNumberField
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
            setSmoothing(node,next,sketch)
          })}
          onChange={value => update('修改所选图层圆角平滑', node => {
            setSmoothing(node,value,sketch)
          })}
        />
        return sketch ? <div className="geometry-primitive-smoothing">{field}</div>
          : <SmoothingDisclosure key={nodes.map(node => node.id).join(',')} testId="multi-primitive-smoothing"
              active={smoothings.some(value => value > 0)}>{field}</SmoothingDisclosure>
      })()}
    </div>
  )
}
