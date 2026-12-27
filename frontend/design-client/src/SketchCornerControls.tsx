import { isCompositionKey, isPlainKey } from './modal-keyboard'
import { prepareRadiusEdit } from './node-binding-cleanup'
import { Maximize, Settings, SquareRoundCorner } from 'lucide-react'
import { useRef, useState } from 'react'
import { MAX_SKETCH_RADIUS, toggleSketchMaxRadius } from './canvas-material-handles'
import { radiiAreUniform, uniformRadii } from './corner-radius-fields'
import { ActionContextMenu } from './ActionContextMenu'
import { AppSelect, type AppSelectOption } from './AppSelect'
import { NumberField } from './fields'
import { MixedNumberField } from './MixedNumberField'
import { propertyExpression } from './numeric-expression'
import type { CornerStyle, DesignNode } from './model'
import { usePropertyText } from './property-interface-messages'
import { UnitNumberField } from './UnitNumberField'
import './sketch-corner-controls.css'

const styles = [
  ['auto', 'Auto', '自动'], ['rounded', 'Rounded', '圆角'], ['smooth', 'Smooth', '平滑'],
  ['angled', 'Angled', '成角度的'], ['inside-square', 'Inside Square', '内直角'],
  ['inside-arc', 'Inside Arc', '内弧'],
] as const
type Style = (typeof styles)[number][0]
const labels = ['左上', '右上', '右下', '左下'] as const

function changeCornerStyle(node: DesignNode, corner: number, next: CornerStyle | 'rounded' | 'smooth') {
  const base = node.cornerStyle ?? null
  const styles: NonNullable<DesignNode['cornerStyles']> = node.cornerStyles
    ? [...node.cornerStyles]
    : [base, base, base, base]
  if (next === 'rounded') {
    styles[corner] = 'rounded'
    if (styles.every(style => style === 'rounded' || (style === null && node.smoothing === 0))) {
      delete node.cornerStyles
      delete node.cornerStyle
      node.smoothing = 0
      return
    }
    node.cornerStyles = styles
    delete node.cornerStyle
    if (styles.every(style => style !== null)) node.smoothing = 0
    return
  }
  if (next === 'smooth') {
    if (node.smoothing === 0) {
      // Preserve currently rounded corners while making only the chosen corner
      // smooth; otherwise raising global smoothing would change all four.
      for (let i = 0; i < 4; i++) {
        if (i !== corner && (styles[i] === null || styles[i] === 'rounded')) styles[i] = 'rounded'
      }
      node.smoothing = 0.6
    }
    styles[corner] = null
    if (styles.every(style => style === null)) {
      delete node.cornerStyles
      delete node.cornerStyle
    } else {
      node.cornerStyles = styles
      delete node.cornerStyle
    }
    return
  }
  styles[corner] = next
  if (styles.every(style => style === next)) {
    delete node.cornerStyles
    node.cornerStyle = next
    node.smoothing = 0
  } else {
    node.cornerStyles = styles
    delete node.cornerStyle
    if (styles.every(style => style !== null)) node.smoothing = 0
  }
}

type SketchCornerProps = {
  node: DesignNode
  update: (fn: (target: DesignNode) => void, label: string) => void
  unitDescription?: string
  unitScale: number
  /** Combined shapes expose one outer-contour radius, not per-corner styles. */
  uniformOnly?: boolean
}

export function SketchCornerControls(props: SketchCornerProps) {
  return <CornerControls key={props.node.id} {...props} />
}

function CornerControls({ node, update, unitDescription, unitScale, uniformOnly = false }: SketchCornerProps) {
  const { locale, tr } = usePropertyText()
  const en = locale === 'en'
  const [showCorners, setShowCorners] = useState<boolean>()
  const [settings, setSettings] = useState(false)
  const [menu, setMenu] = useState<{
    index: number; point: { x: number; y: number }; trigger: HTMLElement; source: DesignNode
  }>()
  const [focused, setFocused] = useState<number>()
  const focusedNow = useRef<number | undefined>(undefined)
  const focus = (index?: number) => {
    // Max may be activated before React has published the focus event.
    focusedNow.current = index
    setFocused(index)
  }
  const uniform = radiiAreUniform(node.radii)
  const resultUniformOnly = uniformOnly || !!node.booleanOperation
  const separate = !resultUniformOnly && !node.autoCorners && (showCorners ?? !uniform)
  const style = node.autoCorners ? 'auto' : node.cornerStyles ? 'mixed' : node.cornerStyle ?? (node.smoothing > 0 || settings ? 'smooth' : 'rounded')
  // Mixed corner styles can still own smooth corners (null entries are smooth
  // once smoothing > 0, or become smooth when smoothing is raised from zero).
  const hasSmoothSettings = style === 'smooth' ||
    (style === 'mixed' && !!node.cornerStyles?.some(corner => corner === null))
  const canChangePoint = !resultUniformOnly && separate && (node.kind === 'rectangle' || node.kind === 'frame') && !node.network && !node.vectorGeometry
  const activeMenu = canChangePoint && menu?.source === node ? menu : undefined
  const cornerMenuHint = en ? 'Right-click to change this corner style' : '右键更改此角的样式'
  const maxLabel = en ? 'Toggle maximum corner radius' : '切换最大圆角'
  const settingsLabel = en ? 'Corner settings' : '圆角设置'
  const max = separate && focused !== undefined ? node.radii[focused] === MAX_SKETCH_RADIUS
    : node.radii.every(value => value === MAX_SKETCH_RADIUS)
  const format = (value: number) => value === MAX_SKETCH_RADIUS * unitScale
    ? (en ? 'Max' : '最大') : String(+value.toFixed(2))
  const styleOptions: AppSelectOption<Style | 'mixed'>[] = [
    ...(style === 'mixed' ? [{ value: 'mixed' as const, label: tr('混合'), disabled: true }] : []),
    ...styles.map(([value, english, chinese]) => ({ value, label: en ? english : chinese })),
  ]
  return (
    <div className="sketch-corner-controls" data-uniform-only={resultUniformOnly || undefined} onKeyDown={event => {
      if (!isPlainKey(event)) return
      if (settings && event.key === 'Escape') {
        event.preventDefault()
        setSettings(false)
        event.stopPropagation()
      }
    }}>
      <div className="sketch-corner-heading">
        <h4>{en ? 'Corners' : '角'}</h4>
        {!resultUniformOnly && <button type="button" disabled={!hasSmoothSettings} title={settingsLabel} aria-label={settingsLabel}
          aria-expanded={settings} onClick={() => setSettings(!settings)}><Settings size={14} /></button>}
        <button type="button" title={maxLabel} aria-label={maxLabel} aria-pressed={max}
          onPointerDown={event => event.preventDefault()}
          onClick={() => {
            const index = separate ? focusedNow.current : undefined
            update(target => toggleSketchMaxRadius(target, index), '最大圆角')
          }}><SquareRoundCorner size={15} /></button>
        {!resultUniformOnly && <button type="button" disabled={node.autoCorners} title={tr('独立圆角')} aria-label={tr('独立圆角')} aria-pressed={separate}
          onClick={() => setShowCorners(!separate)}><Maximize size={14} /></button>}
      </div>
      <div className="sketch-corner-main">
        {!resultUniformOnly && <AppSelect<Style | 'mixed'>
          ariaLabel={en ? 'Corner style' : '圆角样式'}
          value={style}
          minMenuWidth={140}
          options={styleOptions}
          onChange={next => {
            if (next === 'mixed') return
            setSettings(false)
            update(target => {
              delete target.cornerStyles
              if (next === 'auto') {
                delete target.cornerStyle
                target.autoCorners = true
                return
              }
              delete target.autoCorners
              if (next === 'smooth' || next === 'rounded') delete target.cornerStyle
              else target.cornerStyle = next
              target.smoothing = next === 'smooth' ? target.smoothing || 0.6 : 0
            }, '圆角样式')
          }}
        />}
        {node.autoCorners && <UnitNumberField key="auto" label={tr('圆角')} caption="⌜" historyLabel="圆角"
          min={0} max={MAX_SKETCH_RADIUS} unitScale={unitScale} value={node.radii[0]} commitEqualValue
          unitDescription={unitDescription} unit="length" diagnosticFamily={2}
          placeholder={format(node.radii[0] * unitScale)} formatValue={() => ''}
          onChange={v => update(target => {
            prepareRadiusEdit(target)
            target.radii = uniformRadii(v)
          }, '圆角')} />}
        {!separate && !node.autoCorners && <MixedNumberField label={tr('圆角')} historyLabel="圆角" caption="⌜"
          diagnosticFamily={2} min={0} max={MAX_SKETCH_RADIUS * unitScale} unit="length"
          unitDescription={unitDescription} formatValue={format}
          bases={node.radii.map(r => r * unitScale)}
          value={uniform ? node.radii[0] * unitScale : undefined}
          onExpression={expr => update(target => {
            prepareRadiusEdit(target)
            target.radii = target.radii.map(r => Math.max(0, Math.min(MAX_SKETCH_RADIUS, propertyExpression(expr, r * unitScale, 'length') / unitScale))) as DesignNode['radii']
          }, '圆角')}
          onList={values => update(target => {
            prepareRadiusEdit(target)
            target.radii = values.map(v => Math.max(0, Math.min(MAX_SKETCH_RADIUS, v / unitScale))) as DesignNode['radii']
          }, '圆角')}
          onChange={v => update(target => { prepareRadiusEdit(target); target.radii = uniformRadii(v / unitScale) }, '圆角')} />}
      </div>
      <input type="range" className="sketch-corner-slider"
        aria-label={en ? 'Corner radius slider' : '圆角滑块'}
        min={0} max={Math.max(100, Math.max(...node.radii) * unitScale * 2)} step={1}
        value={Math.max(...node.radii) * unitScale}
        onChange={event => {
          const next = Math.max(0, Math.min(MAX_SKETCH_RADIUS, Number(event.currentTarget.value) / unitScale))
          update(target => {
            prepareRadiusEdit(target)
            const skipZeros = target.radii.some(r => r !== 0)
            target.radii = target.radii.map(r => skipZeros && r === 0 ? 0 : next) as DesignNode['radii']
          }, '圆角滑块')
        }} />
      {separate && <div className="sketch-corner-values">
        {[0, 1, 3, 2].map(i => (
          <div key={i} onFocusCapture={() => focus(i)} onBlurCapture={() => focus()}
            title={canChangePoint ? cornerMenuHint : undefined}
            onContextMenu={event => {
              if (!canChangePoint || event.currentTarget.closest('fieldset[disabled]') || !event.currentTarget.querySelector('input:enabled')) return
              event.preventDefault()
              event.stopPropagation()
              setMenu({ index: i, point: { x: event.clientX, y: event.clientY },
                trigger: event.currentTarget.querySelector('input')!, source: node })
            }}
            onKeyDown={event => {
              if (event.defaultPrevented || isCompositionKey(event.nativeEvent) || event.altKey || event.metaKey || event.ctrlKey) return
              if (!canChangePoint || event.currentTarget.closest('fieldset[disabled]') || !event.currentTarget.querySelector('input:enabled') || !(event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10'))) return
              event.preventDefault()
              event.stopPropagation()
              const bounds = event.currentTarget.getBoundingClientRect()
              setMenu({ index: i, point: { x: bounds.left, y: bounds.bottom },
                trigger: event.currentTarget.querySelector('input')!, source: node })
            }}>
            <UnitNumberField label={tr(labels[i])} caption={['⌜', '⌝', '⌟', '⌞'][i]} historyLabel={labels[i]}
              unit="length" unitScale={unitScale} min={0} max={MAX_SKETCH_RADIUS} diagnosticFamily={2}
              formatValue={format} unitDescription={unitDescription} value={node.radii[i]}
              onChange={v => update(target => { prepareRadiusEdit(target,i); target.radii[i] = v }, labels[i])} />
          </div>
        ))}
      </div>}
      {activeMenu && <ActionContextMenu point={activeMenu.point}
        label={en ? 'Style of this corner' : '此角的样式'}
        returnFocus={activeMenu.trigger} onClose={() => setMenu(undefined)}>
        {styles.map(([key, english, chinese]) => {
          if (key === 'auto') return null
          const currentRaw = node.cornerStyles ? node.cornerStyles[activeMenu.index] : node.cornerStyle ?? null
          const currentKey = currentRaw === 'rounded' ? 'rounded'
            : currentRaw ?? (node.smoothing > 0 ? 'smooth' : 'rounded')
          const name = en ? english : chinese
          return <button key={key} role="menuitem" aria-label={name} type="button"
            onClick={() => {
              setMenu(undefined)
              if (!activeMenu.trigger.isConnected || activeMenu.trigger.matches(':disabled') ||
                  activeMenu.trigger.closest('fieldset[disabled]')) return
              activeMenu.trigger.focus({ preventScroll: true })
              update(target => changeCornerStyle(target, activeMenu.index, key), '更改此角的样式')
            }}>
            {name}{currentKey === key && <span aria-hidden="true"> ✓</span>}
          </button>
        })}
      </ActionContextMenu>}
      {!resultUniformOnly && settings && hasSmoothSettings && <NumberField historyLabel="圆角平滑 %" diagnosticFamily={2}
        unit="percent" label={tr('圆角平滑 %')} caption="%" min={0} max={100}
        sliderLabel={en ? 'Smoothing' : '平滑度'} sliderResetValue={0} value={node.smoothing * 100}
        sliderMarks={[0, 20, 40, 60, 80, 100]}
        onChange={v => update(target => { target.smoothing = v / 100 }, '圆角平滑 %')} />}
    </div>
  )
}
