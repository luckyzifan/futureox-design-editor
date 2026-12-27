import { useEditorReadOnly } from './editor-selectors'
import { useContext, useEffect, useState, type ReactNode } from 'react'
import { MixedNumberField } from './MixedNumberField'
import { AppSelect, type AppSelectOption } from './AppSelect'
import { useInterfacePreferences } from './interface-preference'
import { isEffectivelyLocked } from './layer-lock'
import { type DesignNode, type Stroke, supportsIndividualStrokes } from './model'
import { clearNodeBindings } from './node-binding-cleanup'
import { propertyExpression } from './numeric-expression'
import { PendingEditContext } from './pending-edit-context'
import { usePropertyText } from './property-interface-messages'
import { createProtectedNodeScope, isProtectedPage, protectedNodeReason } from './protected-node'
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

function clearBorderWidthBindings(n: DesignNode, index: number, side?: number) {
  const paths = [`strokes.${index}.width`]
  if (index === 0) {
    if (side !== undefined) paths.push(`strokeWeights.${side}`)
    else paths.push('strokeWeights.0', 'strokeWeights.1', 'strokeWeights.2', 'strokeWeights.3')
  }
  clearNodeBindings(n, paths)
}

function mode(n: DesignNode, index: number): IndividualStrokeSide {
  const s = n.strokes[index]
  // An explicit uniform row masks a layer-wide Figma setting. Leave the
  // other rows and any bound Figma variables alone.
  if (n.strokeWeights && s.sideWeights?.every(w => w === s.width)) return 'all'
  return individualStrokeSideOf(individualStrokeWeights(n, s), s.strokeSide)
}

function setPreset(n: DesignNode, index: number, s: Stroke, side: IndividualStrokeSide, width: number) {
  const weights = individualStrokePresetWeights(side, width, individualStrokeWeights(n, s))
  if (weights) s.sideWeights = weights
  else if (n.strokeWeights) s.sideWeights = [width, width, width, width]
  else delete s.sideWeights
  syncExplicitStrokeSide(s, side)
  s.width = width
  clearBorderWidthBindings(n, index)
}

export function setSketchBorderWidth(n: DesignNode, index: number, width: number) {
  const s = n.strokes[index]
  if (!s) return
  if (supportsIndividualStrokes(n)) setPreset(n, index, s, mode(n, index), width)
  else {
    s.width = width
    clearBorderWidthBindings(n, index)
  }
}

export function SketchBorderControls({ nodes, index, update, scale, widthField, positionField, description, positionFirst = false }: {
  nodes: DesignNode[]
  index: number
  update: (change: (node: DesignNode) => void, label: string) => void
  scale: (node: DesignNode) => number
  widthField: ReactNode
  positionField: ReactNode
  description?: string
  positionFirst?: boolean
}) {
  const { tr, locale } = usePropertyText()
  const { uiMode } = useInterfacePreferences()
  const editor = useContext(PendingEditContext)
  const targetKey = `${index}\0${nodes.map(n => n.id).join('\0')}`
  const [expandedFor, setExpandedFor] = useState<string | null>(null)
  const expanded = expandedFor === targetKey
  useEffect(() => {
    setExpandedFor(current => (current === targetKey ? current : null))
  }, [targetKey])
  const readOnly = useEditorReadOnly(editor)
  const doc = editor?.state.doc
  const parents = editor && doc ? editor.parentMap(doc) : undefined
  const protectedScope = doc && parents ? createProtectedNodeScope(doc, parents) : undefined
  const hasDocumentNode = !!doc && nodes.some(n => !!doc.nodes[n.id])
  const hasProtectedNode = !!editor && !!doc && !!protectedScope && hasDocumentNode && (
    isProtectedPage(doc, editor.state.page) ||
    nodes.some(n => !!doc.nodes[n.id] && protectedNodeReason(doc, n.id, protectedScope) !== null)
  )
  const hasLockedNode = uiMode === 'sketch' && nodes.some(n =>
    doc && parents && doc.nodes[n.id] ? isEffectivelyLocked(doc, n.id, parents) : !!n.locked,
  )
  const editBlocked = Boolean(readOnly || editor?.state.busy || editor?.interactionActive || hasProtectedNode || hasLockedNode)
  const rows = nodes.filter(n => n.strokes[index])
  if (!rows.length) return null
  if (!rows.every(supportsIndividualStrokes)) {
    return (
      <fieldset className="sketch-locked-fieldset" disabled={editBlocked}>
        <div className={positionFirst ? 'sketch-border-main' : 'field-grid'}>
          {positionFirst ? <>{positionField}{widthField}</> : <>{widthField}{positionField}</>}
        </div>
      </fieldset>
    )
  }
  const modes = rows.map(n => mode(n, index))
  const custom = modes.includes('custom') ||
    (expanded && rows.every(n => !!individualStrokeWeights(n, n.strokes[index])))
  const active = custom && expanded ? 'custom' : commonValue(modes)
  const label = locale === 'en' ? `Border ${index + 1} sides` : `边框 ${index + 1} 边`
  const sideOptions: AppSelectOption<IndividualStrokeSide | ''>[] = [
    ...(!active ? [{ value: '' as const, label: tr('混合'), disabled: true }] : []),
    ...sides.map(([key, text]) => ({ value: key, label: tr(text) })),
  ]
  return (
    <fieldset className="sketch-locked-fieldset" disabled={editBlocked}>
      <div className="sketch-border-controls">
        <div className="sketch-border-main">
          {positionFirst ? <>
            {positionField}
            {!custom && widthField}
          </> : <>
            {!custom && widthField}
            {positionField}
          </>}
          <label className="sketch-border-picker" title={label}>
            <span data-side={active ?? 'mixed'} aria-hidden="true" />
            <AppSelect<IndividualStrokeSide | ''>
              ariaLabel={label}
              disabled={editBlocked}
              value={active ?? ''}
              options={sideOptions}
              minMenuWidth={120}
              onChange={next => {
                if (editBlocked || !next) return
                const side = next as IndividualStrokeSide
                setExpandedFor(side === 'custom' ? targetKey : null)
                update(n => {
                  const stroke = n.strokes[index]
                  if (!stroke || !supportsIndividualStrokes(n)) return
                  const weights = individualStrokeWeights(n, stroke)
                  setPreset(n, index, stroke, side, weights ? Math.max(...weights) : stroke.width)
                }, '修改四边描边')
              }}
            />
          </label>
        </div>
        {custom && <div className="sketch-border-weights">
          {fieldSides.map((side, order) => {
            const key = INDIVIDUAL_STROKE_SIDE_LABELS[side]
            const values = rows.map(n => {
              const stroke = n.strokes[index]
              return (individualStrokeWeights(n, stroke)?.[side] ?? stroke.width) * scale(n)
            })
            return <MixedNumberField key={key} unit="length" diagnosticFamily={2}
              disabled={editBlocked}
              unitDescription={description} historyLabel={key} label={tr(key)}
              caption={(locale === 'en' ? ['T', 'L', 'B', 'R'] : ['上', '左', '下', '右'])[order]}
              value={commonValue(values)} bases={values} min={0} max={10000 * Math.min(...rows.map(scale))}
              onExpression={expr => {
                if (editBlocked) return
                update(n => {
                  const stroke = n.strokes[index]
                  if (!stroke || !supportsIndividualStrokes(n)) return
                  const nodeScale = scale(n)
                  const next = individualStrokePresetWeights('custom', stroke.width, individualStrokeWeights(n, stroke))
                  if (!next) return
                  const evaluated = Math.max(0, Math.min(10000 * nodeScale, propertyExpression(expr, next[side] * nodeScale, 'length')))
                  next[side] = evaluated / nodeScale
                  stroke.sideWeights = next
                  syncExplicitStrokeSideFromWeights(stroke, next)
                  stroke.width = Math.max(...next)
                  clearBorderWidthBindings(n, index, side)
                }, key)
              }}
              onChange={value => {
                if (editBlocked) return
                update(n => {
                  const stroke = n.strokes[index]
                  if (!stroke || !supportsIndividualStrokes(n)) return
                  const next = individualStrokePresetWeights('custom', stroke.width, individualStrokeWeights(n, stroke))
                  if (!next) return
                  next[side] = value / scale(n)
                  stroke.sideWeights = next
                  syncExplicitStrokeSideFromWeights(stroke, next)
                  stroke.width = Math.max(...next)
                  clearBorderWidthBindings(n, index, side)
                }, key)
              }} />
          })}
        </div>}
      </div>
    </fieldset>
  )
}
