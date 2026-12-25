import { useState, type ReactNode } from 'react'
import { MixedNumberField } from './MixedNumberField'
import { AppSelect, type AppSelectOption } from './AppSelect'
import { type DesignNode, type Stroke, supportsIndividualStrokes } from './model'
import { usePropertyText } from './property-interface-messages'
import { commonValue } from './selection-properties'
import { individualStrokeWeights } from './stroke-profile'
import {
  INDIVIDUAL_STROKE_SIDE_LABELS,
  individualStrokePresetWeights,
  individualStrokeSideOf,
  syncExplicitStrokeSide,
  syncExplicitStrokeSideFromWeights,
  type IndividualStrokeSide,
} from './StrokeProfilePanel'
import './sketch-border-controls.css'

// Sketch lists border sides top, left, bottom and right, and the per-side
// fields below the menu follow the same order. sideWeights itself stays
// [top, right, bottom, left].
const sides = [['all', '全部'], ['top', '上'], ['left', '左'], ['bottom', '下'], ['right', '右'], ['custom', '自定义']] as const
const fieldSides = [0, 3, 2, 1]

function mode(n: DesignNode, index: number): IndividualStrokeSide {
  const s = n.strokes[index]
  // An explicit uniform row masks a layer-wide Figma setting. Leave the
  // other rows and any bound Figma variables alone.
  if (n.strokeWeights && s.sideWeights?.every(w => w === s.width)) return 'all'
  return individualStrokeSideOf(individualStrokeWeights(n, s), s.strokeSide)
}

function setPreset(n: DesignNode, s: Stroke, side: IndividualStrokeSide, width: number) {
  const weights = individualStrokePresetWeights(side, width, individualStrokeWeights(n, s))
  if (weights) s.sideWeights = weights
  else if (n.strokeWeights) s.sideWeights = [width, width, width, width]
  else delete s.sideWeights
  syncExplicitStrokeSide(s, side)
  s.width = width
}

export function setSketchBorderWidth(n: DesignNode, index: number, width: number) {
  const s = n.strokes[index]
  if (!s) return
  if (supportsIndividualStrokes(n)) setPreset(n, s, mode(n, index), width)
  else s.width = width
}

export function SketchBorderControls({ nodes, index, update, scale, widthField, positionField, description }: {
  nodes: DesignNode[]
  index: number
  update: (change: (node: DesignNode) => void, label: string) => void
  scale: (node: DesignNode) => number
  widthField: ReactNode
  positionField: ReactNode
  description?: string
}) {
  const { tr, locale } = usePropertyText()
  const [expanded, setExpanded] = useState(false)
  if (!nodes.every(supportsIndividualStrokes)) {
    return <div className="field-grid">{widthField}{positionField}</div>
  }
  const modes = nodes.map(n => mode(n, index))
  const custom = modes.includes('custom') ||
    (expanded && nodes.every(n => !!individualStrokeWeights(n, n.strokes[index])))
  const active = custom && expanded ? 'custom' : commonValue(modes)
  const label = locale === 'en' ? `Border ${index + 1} sides` : `边框 ${index + 1} 边`
  const sideOptions: AppSelectOption<IndividualStrokeSide | ''>[] = [
    ...(!active ? [{ value: '' as const, label: tr('混合'), disabled: true }] : []),
    ...sides.map(([key, text]) => ({ value: key, label: tr(text) })),
  ]
  return (
    <div className="sketch-border-controls">
      <div className="sketch-border-main">
        {!custom && widthField}
        {positionField}
        <label className="sketch-border-picker" title={label}>
          <span data-side={active ?? 'mixed'} aria-hidden="true" />
          <AppSelect<IndividualStrokeSide | ''>
            ariaLabel={label}
            value={active ?? ''}
            options={sideOptions}
            minMenuWidth={120}
            onChange={next => {
              if (!next) return
              const side = next as IndividualStrokeSide
              setExpanded(side === 'custom')
              update(n => {
                const stroke = n.strokes[index]
                if (!stroke || !supportsIndividualStrokes(n)) return
                const weights = individualStrokeWeights(n, stroke)
                setPreset(n, stroke, side, weights ? Math.max(...weights) : stroke.width)
              }, '修改四边描边')
            }}
          />
        </label>
      </div>
      {custom && <div className="sketch-border-weights">
        {fieldSides.map((side, order) => {
          const key = INDIVIDUAL_STROKE_SIDE_LABELS[side]
          const values = nodes.map(n => {
            const stroke = n.strokes[index]
            return (individualStrokeWeights(n, stroke)?.[side] ?? stroke.width) * scale(n)
          })
          return <MixedNumberField key={key} unit="length" diagnosticFamily={2}
            unitDescription={description} historyLabel={key} label={tr(key)}
            caption={(locale === 'en' ? ['T', 'L', 'B', 'R'] : ['上', '左', '下', '右'])[order]}
            value={commonValue(values)} min={0} max={10000 * Math.min(...nodes.map(scale))}
            onChange={value => update(n => {
              const stroke = n.strokes[index]
              if (!stroke || !supportsIndividualStrokes(n)) return
              const next = individualStrokePresetWeights('custom', stroke.width, individualStrokeWeights(n, stroke))!
              next[side] = value / scale(n)
              stroke.sideWeights = next
              syncExplicitStrokeSideFromWeights(stroke, next)
              stroke.width = Math.max(...next)
            }, key)} />
        })}
      </div>}
    </div>
  )
}
