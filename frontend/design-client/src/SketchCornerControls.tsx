import { Maximize, Settings, SquareRoundCorner } from 'lucide-react'
import { useRef, useState } from 'react'
import { MAX_SKETCH_RADIUS, toggleSketchMaxRadius } from './canvas-material-handles'
import { radiiAreUniform, uniformRadii } from './corner-radius-fields'
import { NumberField } from './fields'
import { MixedNumberField } from './MixedNumberField'
import type { DesignNode } from './model'
import { usePropertyText } from './property-interface-messages'
import { UnitNumberField } from './UnitNumberField'
import './sketch-corner-controls.css'

const styles = [
  ['auto', 'Auto', '自动'], ['rounded', 'Rounded', '圆角'], ['smooth', 'Smooth', '平滑'],
  ['angled', 'Angled', '切角'], ['inside-square', 'Inside Square', '内直角'],
  ['inside-arc', 'Inside Arc', '内圆弧'],
] as const
type Style = (typeof styles)[number][0]
const labels = ['左上', '右上', '右下', '左下'] as const

export function SketchCornerControls({ node, update, unitDescription, unitScale }: {
  node: DesignNode
  update: (fn: (target: DesignNode) => void, label: string) => void
  unitDescription?: string
  unitScale: number
}) {
  const { locale, tr } = usePropertyText()
  const en = locale === 'en'
  const [showCorners, setShowCorners] = useState<boolean>()
  const [settings, setSettings] = useState(false)
  const [focused, setFocused] = useState<number>()
  const focusedNow = useRef<number | undefined>(undefined)
  const focus = (index?: number) => {
    // Max may be activated before React has published the focus event.
    focusedNow.current = index
    setFocused(index)
  }
  const uniform = radiiAreUniform(node.radii)
  const separate = !node.autoCorners && (showCorners ?? !uniform)
  const style = node.autoCorners ? 'auto' : node.cornerStyles ? 'mixed' : node.cornerStyle ?? (node.smoothing > 0 || settings ? 'smooth' : 'rounded')
  const maxLabel = en ? 'Toggle maximum corner radius' : '切换最大圆角'
  const settingsLabel = en ? 'Corner settings' : '圆角设置'
  const max = separate && focused !== undefined ? node.radii[focused] === MAX_SKETCH_RADIUS
    : node.radii.every(value => value === MAX_SKETCH_RADIUS)
  const format = (value: number) => value === MAX_SKETCH_RADIUS * unitScale
    ? (en ? 'Max' : '最大') : String(+value.toFixed(2))
  return (
    <div className="sketch-corner-controls" onKeyDown={event => {
      if (settings && event.key === 'Escape') {
        setSettings(false)
        event.stopPropagation()
      }
    }}>
      <div className="sketch-corner-heading">
        <h4>{en ? 'Corners' : '圆角'}</h4>
        <button type="button" disabled={style !== 'smooth'} title={settingsLabel} aria-label={settingsLabel}
          aria-expanded={settings} onClick={() => setSettings(!settings)}><Settings size={14} /></button>
        <button type="button" title={maxLabel} aria-label={maxLabel} aria-pressed={max}
          onPointerDown={event => event.preventDefault()}
          onClick={() => {
            const index = separate ? focusedNow.current : undefined
            update(target => toggleSketchMaxRadius(target, index), '最大圆角')
          }}><SquareRoundCorner size={15} /></button>
        <button type="button" disabled={node.autoCorners} title={tr('独立圆角')} aria-label={tr('独立圆角')} aria-pressed={separate}
          onClick={() => setShowCorners(!separate)}><Maximize size={14} /></button>
      </div>
      <div className="sketch-corner-main">
        <select aria-label={en ? 'Corner style' : '圆角样式'} value={style} onChange={event => {
          const next = event.currentTarget.value as Style
          setSettings(false)
          update(target => {
            delete target.cornerStyles
            if (next === 'auto') {
              target.autoCorners = true
              return
            }
            delete target.autoCorners
            if (next === 'smooth' || next === 'rounded') delete target.cornerStyle
            else target.cornerStyle = next
            target.smoothing = next === 'smooth' ? target.smoothing || 0.6 : 0
          }, '圆角样式')
        }}>
          {style === 'mixed' && <option value="mixed" disabled>{tr('混合')}</option>}
          {styles.map(([value, english, chinese]) => <option key={value} value={value}>{en ? english : chinese}</option>)}
        </select>
        {node.autoCorners && <UnitNumberField key="auto" label={tr('圆角')} caption="⌜" historyLabel="圆角"
          min={0} max={MAX_SKETCH_RADIUS} unitScale={unitScale} value={node.radii[0]}
          unitDescription={unitDescription} unit="length" diagnosticFamily={2}
          placeholder={format(node.radii[0] * unitScale)} formatValue={() => ''}
          onChange={v => update(target => {
            delete target.autoCorners
            target.radii = uniformRadii(v)
          }, '圆角')} />}
        {!separate && !node.autoCorners && <MixedNumberField label={tr('圆角')} historyLabel="圆角" caption="⌜"
          diagnosticFamily={2} min={0} max={MAX_SKETCH_RADIUS * unitScale} unit="length"
          unitDescription={unitDescription} formatValue={format}
          value={uniform ? node.radii[0] * unitScale : undefined}
          onChange={v => update(target => { target.radii = uniformRadii(v / unitScale) }, '圆角')} />}
      </div>
      {separate && <div className="sketch-corner-values">
        {[0, 1, 3, 2].map(i => (
          <div key={i} onFocusCapture={() => focus(i)} onBlurCapture={() => focus()}>
            <UnitNumberField label={tr(labels[i])} caption={['⌜', '⌝', '⌟', '⌞'][i]} historyLabel={labels[i]}
              unit="length" unitScale={unitScale} min={0} max={MAX_SKETCH_RADIUS} diagnosticFamily={2}
              formatValue={format} unitDescription={unitDescription} value={node.radii[i]}
              onChange={v => update(target => { target.radii[i] = v }, labels[i])} />
          </div>
        ))}
      </div>}
      {settings && style === 'smooth' && <NumberField historyLabel="圆角平滑 %" diagnosticFamily={2}
        unit="percent" label={tr('圆角平滑 %')} caption="%" min={0} max={100}
        sliderLabel={en ? 'Smoothing' : '平滑度'} value={node.smoothing * 100}
        onChange={v => update(target => { target.smoothing = v / 100 }, '圆角平滑 %')} />}
    </div>
  )
}
