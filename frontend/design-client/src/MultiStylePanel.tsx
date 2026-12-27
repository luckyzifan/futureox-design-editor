import { SketchSelect } from './SketchSelect'
import { canAddSketchEffect } from './blur-settings'
import { useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { Eye, EyeOff, Minus, Trash2 } from 'lucide-react'
import { SketchBorderControls, setSketchBorderWidth } from './SketchBorderControls'
import { useEditorReadOnly } from './editor-selectors'
import { usePropertyText, stylePropertyLabel, blendModeLabel } from './property-interface-messages'
import type { Editor } from './engine'
import { createProtectedNodeScope, isProtectedPage, protectedNodeReason } from './protected-node'
import { blendModes, defaultColorControls, paint, sketchDefaultStroke, stroke, supportsIndividualStrokes, effect, type DesignDocument, type DesignNode, type Effect, type Paint, type Stroke } from './model'
import { propertyUnitReader, styleUnitDescription, type PropertyUnitReader } from './property-units'
import { commonValue } from './selection-properties'
import { MixedNumberField } from './MixedNumberField'
import { AppSelect } from './AppSelect'
import { DraftInput } from './DraftInput'
import { gradientPreview, isEditableGradient } from './ColorPickerPopover'
import { gradientInterpolationMode, gradientInterpolationValue, type GradientInterpolationMode } from './gradient-paint-editing'
import { rememberGradientInterpolation } from './gradient-presets'
import { createGlassEffect, prepareGlassFill } from './GlassEffectPanel'
import { setGradientAngle } from './canvas-material-handles'
import { propertyExpression, type NumericUnit } from './numeric-expression'
import { validColor } from './color'
import { isEffectivelyLocked } from './layer-lock'
import { commitPendingEdits } from './pending-edits'
import { clearWholeTextRunColor } from './text'
import { moveEffectRow, movePaintRow, prependEffectRow, pruneInvalidIndexedBindings, removeEffectRow, removePaintRow } from './paint-row-clipboard'
import { clearChangedStrokeWeightBindings, clearNodeBindings, styleSlotBindingPaths } from './node-binding-cleanup'
import { beginSharedStyleEdit, detachEditedSharedStyles } from './inspector-style-edit'
import { FigmaMultiSharedStylePicker } from './FigmaSharedStylePicker'
import { clearStyleStack, styleKind, styleSlots, editStyleSlot, styleValue, setStyleValue, type StyleField, type StyleItem } from './style-stack'
import { isSketchInstanceTintPaint } from './sketch-tint-fills'
import { SketchMultiColorAdjustFields, SketchMultiGlassFields } from './SketchMultiEffectFields'
import { MultiFillRow, MultiStrokeColorField, paintNames } from './MultiPaintFields'
import {
  clearIndividualStrokeBindings,
  clearZeroedIndividualStrokeBindings,
  INDIVIDUAL_STROKE_SIDE_LABELS,
  individualStrokePresetWeights,
  individualStrokeSideOf,
  syncExplicitStrokeSide,
  syncExplicitStrokeSideFromWeights,
  syncSingleSideStrokeWeight,
  type IndividualStrokeSide,
} from './StrokeProfilePanel'

const effectNames: Record<Effect['kind'], string> = { shadow: '投影', 'inner-shadow': '内阴影', blur: '图层模糊', 'background-blur': '背景模糊', glass: '玻璃', noise: '噪声', texture: '纹理', 'color-controls': '颜色调整', 'gaussian-blur': '高斯模糊', 'motion-blur': '运动模糊', 'zoom-blur':'缩放模糊', shader: '着色器' }
const figmaMultiEffectKinds: readonly Effect['kind'][] = ['shadow', 'inner-shadow', 'blur', 'background-blur', 'glass', 'noise', 'texture']
const sketchMultiEffectKinds: readonly Effect['kind'][] = ['shadow', 'inner-shadow', 'background-blur', 'glass', 'noise', 'texture', 'color-controls', 'gaussian-blur', 'motion-blur']
const strokeMarkerOptions = [
  ['none', '无'],
  ['arrow', '线条箭头'],
  ['triangle', '实心三角'],
  ['reversed-triangle', '反向三角'],
  ['circle', '实心圆'],
  ['open-circle', '空心圆'],
  ['diamond', '实心菱形'],
  ['square', '实心方形'],
  ['open-square', '空心方形'],
  ['bar', '垂线'],
] as const
const names = { fills: '填充', strokes: '描边', effects: '效果' }
const sketchNames = { fills: '填充', strokes: '边框', effects: '效果' }
function supportsStyleField(node: DesignNode, field: StyleField): boolean {
  if (node.kind === 'slice') return false
  if (node.kind === 'group') return field === 'effects'
  if (node.kind === 'line') return field !== 'fills'
  return true
}
export function MultiStylePanel({ editor, nodes: inputNodes, field, readUnits = propertyUnitReader(editor.state.doc), removeStacks = false }: {
  editor: Editor; nodes: DesignNode[]; field: StyleField; readUnits?: PropertyUnitReader; removeStacks?: boolean
}) {
  const doc = useSyncExternalStore(editor.subscribe, () => editor.state.doc)
  const readOnly = useEditorReadOnly(editor)
  const nodes = useMemo(() => inputNodes.map(node => doc.nodes[node.id] ?? node), [doc, inputNodes])
  const { locale, uiMode, tr } = usePropertyText()
  const sketch = uiMode === 'sketch'
  const fieldNames = sketch ? sketchNames : names
  const parents = useMemo(() => editor.parentMap(doc), [editor, doc])
  const protectedScope = useMemo(() => createProtectedNodeScope(doc, parents), [doc, parents])
  const protectedSelection = isProtectedPage(doc, editor.state.page) ||
    nodes.some(n => !!doc.nodes[n.id] && protectedNodeReason(doc, n.id, protectedScope) !== null)
  const editBlocked = readOnly || protectedSelection
  const canMutateTargets = (targets: readonly string[]) => {
    if (editor.readOnly) return false
    const liveDoc = editor.state.doc
    if (isProtectedPage(liveDoc, editor.state.page)) return false
    const liveParents = editor.parentMap(liveDoc)
    const liveScope = createProtectedNodeScope(liveDoc, liveParents)
    return !targets.some(id => !!liveDoc.nodes[id] && protectedNodeReason(liveDoc, id, liveScope) !== null)
  }
  const editTargets = (targets: string[], edit: (node: DesignNode, document: DesignDocument) => void, label: string) => {
    if (!canMutateTargets(targets)) return
    editor.updateProperties(targets, (node, document) => {
      const styleEdit = sketch ? undefined : beginSharedStyleEdit(node)
      edit(node, document)
      if (styleEdit) detachEditedSharedStyles(node, styleEdit)
      pruneInvalidIndexedBindings(node)
    }, label)
  }
  const [customSidesOpen, setCustomSidesOpen] = useState(false)
  const dragSlotRef = useRef<{ field: StyleField; index: number; kind: string; ids: string[] } | null>(null)
  const managed = !!editor.authoredDocument.colorManagement
  const add = (kind: Effect['kind'] = 'shadow') => {
    if (editBlocked || !canMutateTargets(nodes.map(n => n.id))) return
    const eligible = nodes.filter(n => supportsStyleField(n, field))
    if (!eligible.length) return
    const open = eligible.filter(n => n[field].length < 16 &&
      (field !== 'effects' || !sketch || canAddSketchEffect(kind, n.effects, n)))
    if (!open.length) { editor.notify(tr('每层最多支持 16 项样式')); return }
    editTargets(open.map(n => n.id), (n, document) => {
      if (n[field].length >= 16) return
      if (field === 'fills') { n.fills.push(paint()); clearWholeTextRunColor(n) }
      else if (field === 'strokes') n.strokes.push(sketch ? sketchDefaultStroke() : stroke())
      else {
        const mode = sketch ? 'sketch' : 'figma'
        const added = kind === 'glass' ? createGlassEffect(mode) : effect(kind)
        if (!sketch && kind === 'shadow') added.showShadowBehindNode = false
        if (sketch && kind === 'background-blur') added.sketchBackdrop = true
        if (sketch && kind === 'shadow') {
          added.shadowKnockout = true
          added.sketchShadowOffset = true
        }
        if (sketch && kind === 'color-controls') {
          added.colorControls = {
            ...(added.colorControls ?? defaultColorControls()),
            space: document.colorManagement?.documentSpace === 'display-p3' ? 'display-p3' : 'srgb',
          }
          prependEffectRow(n, added)
          return
        }
        if (added.glass) {
          prepareGlassFill(n, mode)
          if (document.schemaVersion < 5) document.schemaVersion = 5
        }
        n.effects.push(added)
      }
    }, `批量添加${fieldNames[field]}`)
  }
  const styleTargets = nodes.filter(node => supportsStyleField(node, field))
  return <section aria-label={locale === 'en' ? `Multi-selection ${tr(fieldNames[field]).toLowerCase()}` : `多选${fieldNames[field]}`}><h3>{tr(fieldNames[field])}
    {/* #5838: the Sketch layout carries one shared layer style menu in the
        multi-select inspector instead of the per-field Figma picker. */}
    {!sketch && styleTargets.length > 0 && <FigmaMultiSharedStylePicker editor={editor} nodes={styleTargets} field={field} />}
    {sketch && removeStacks ? <button type="button" aria-label={tr(`移除全部${fieldNames[field]}`)}
      disabled={editBlocked || !nodes.some(node => node[field].length || node.styleRefs?.[field])}
      onClick={() => {
        if (!editBlocked && commitPendingEdits(editor))
          editTargets(nodes.map(node => node.id), node => {
            if (node[field].length || node.styleRefs?.[field]) clearStyleStack(node, field)
          }, `移除全部${fieldNames[field]}`)
      }}>−</button> : field === 'effects' ? <AppSelect
      ariaLabel={tr("添加效果")}
      disabled={editBlocked}
      value=""
      placeholder={tr("＋ 添加")}
      triggerTestId="multi-effect-add"
      menuTestId="multi-effect-add-menu"
      options={(sketch ? sketchMultiEffectKinds : figmaMultiEffectKinds).map(kind => ({
        value: kind,
        label: tr(sketch && kind === 'motion-blur' ? '运动和缩放模糊' : sketch && kind === 'gaussian-blur' ? effectNames.blur : effectNames[kind]),
        disabled: sketch && !nodes.some(n => canAddSketchEffect(kind, n.effects, n)),
      }))}
      onChange={next => { if (next) add(next as Effect['kind']) }}
    /> : <button type="button" disabled={editBlocked} aria-label={locale === 'en' ? `Add ${tr(fieldNames[field]).toLowerCase()} to selection` : `批量添加${fieldNames[field]}`} onClick={() => add()}>{tr("＋ 添加")}</button>}
  </h3>{(() => { const slots = styleSlots(nodes, field, field === 'fills' ? isSketchInstanceTintPaint : undefined); return slots.map(slot => {
    const slotIds = new Set(slot.ids), selected = nodes.filter(n => slotIds.has(n.id)), items = selected.map(n => n[field][slot.index])
    const title = `${fieldNames[field]} ${slot.index + 1}`, displayTitle = `${tr(fieldNames[field])} ${slot.index + 1}`, prefix = field === 'strokes' ? 'paint.' : ''
    const displayLabel = (label: string) => stylePropertyLabel(field, slot.index, label.slice(title.length), locale, uiMode)
    const update = (path: string, value: unknown, scaled = false) => {
      const units = propertyUnitReader(editor.state.doc)
      const clearedBindings = styleSlotBindingPaths(field, slot.index, path)
      editTargets(slot.ids, n =>
      editStyleSlot(n, field, slot, item => {
        const nextVal = scaled && typeof value === 'number' ? value / units(n.id).style : value
        const prevWeights = field === 'strokes' && path === 'width' && n.strokeWeights ? [...n.strokeWeights] : undefined
        if (clearedBindings.length) clearNodeBindings(n, clearedBindings)
        if (sketch && field === 'strokes' && path === 'width' && typeof nextVal === 'number') {
          setSketchBorderWidth(n, slot.index, nextVal)
          clearChangedStrokeWeightBindings(n, prevWeights)
          return
        }
        if ((path === 'angle' || path === 'paint.angle') && typeof nextVal === 'number') {
          const targetPaint = field === 'strokes' ? (item as Stroke).paint : (item as Paint)
          const rotated = setGradientAngle(targetPaint, nextVal, { width: n.width, height: n.height })
          Object.assign(targetPaint, rotated)
          if (!rotated.transform) delete targetPaint.transform
          if (field === 'fills') clearWholeTextRunColor(n)
          return
        }
        const changed = setStyleValue(item, path, nextVal)
        if (changed && field === 'effects' && path === 'amount' && typeof nextVal === 'number') {
          const current = item as Effect
          if (current.kind === 'noise') {
            const density = Math.max(0, Math.min(1, nextVal > 1 ? nextVal / 100 : nextVal))
            current.amount = density
            current.noise = {
              mode: current.noise?.mode ?? 'monotone',
              noiseSize: current.noise?.noiseSize ? [...current.noise.noiseSize] : [4, 4],
              seed: current.noise?.seed ?? 1,
              ...(current.noise?.secondaryColor !== undefined ? { secondaryColor: current.noise.secondaryColor } : {}),
              density,
            }
          }
        }
        if (changed && field === 'fills' && path !== 'visible') clearWholeTextRunColor(n)
        if (changed && field === 'strokes' && path === 'width' && slot.index === 0 && typeof nextVal === 'number') {
          syncSingleSideStrokeWeight(n, nextVal)
          clearChangedStrokeWeightBindings(n, prevWeights)
        }
      }), `批量修改${title}`)
    }
    const number = (path: string, label: string, min = 0, max = 10000, scaled = false, percent = false) => {
      const values = items.map((item, i) => {
        const v = styleValue(item, path)
        return typeof v === 'number' ? v * (scaled ? readUnits(selected[i].id).style : 1) * (percent ? 100 : 1) : undefined
      })
      if (values.every(v => v === undefined)) return null
      const fieldUnit: NumericUnit = percent ? 'percent' : path === 'angle' || path.endsWith('.angle') || path === 'glass.lightAngle' || path === 'motionAngle' ? 'angle' : field === 'strokes' || path === 'glass.bevelSize' || path.startsWith('texture.noiseSize.') ? 'length' : 'number'
      const definedBases = values.filter((v): v is number => typeof v === 'number')
      return <MixedNumberField key={path} disabled={editBlocked} unitDescription={scaled ? styleUnitDescription(editor.state.doc, selected.map(n => n.id), editor.parentMap()) : undefined} historyLabel={label} diagnosticFamily={2} unit={fieldUnit} label={displayLabel(label)} value={commonValue(values)} min={min} max={max} clampRelative={percent}
        bases={definedBases}
        onExpression={expr => {
          const units = propertyUnitReader(editor.state.doc)
          const clearedBindings = styleSlotBindingPaths(field, slot.index, path)
          editTargets(slot.ids, n =>
            editStyleSlot(n, field, slot, item => {
              const raw = styleValue(item, path)
              if (typeof raw !== 'number') return
              const scale = (scaled ? units(n.id).style : 1) * (percent ? 100 : 1)
              const evaluated = Math.max(min, Math.min(max, propertyExpression(expr, raw * scale, fieldUnit)))
              const nextVal = evaluated / scale
              const prevWeights = field === 'strokes' && path === 'width' && n.strokeWeights ? [...n.strokeWeights] : undefined
              if (clearedBindings.length) clearNodeBindings(n, clearedBindings)
              if (sketch && field === 'strokes' && path === 'width') {
                setSketchBorderWidth(n, slot.index, nextVal)
                clearChangedStrokeWeightBindings(n, prevWeights)
                return
              }
              if (path === 'angle' || path === 'paint.angle') {
                const targetPaint = field === 'strokes' ? (item as Stroke).paint : (item as Paint)
                const rotated = setGradientAngle(targetPaint, nextVal, { width: n.width, height: n.height })
                Object.assign(targetPaint, rotated)
                if (!rotated.transform) delete targetPaint.transform
                if (field === 'fills') clearWholeTextRunColor(n)
                return
              }
              const changed = setStyleValue(item, path, nextVal)
              if (changed && field === 'effects' && path === 'amount' && typeof nextVal === 'number') {
                const current = item as Effect
                if (current.kind === 'noise') {
                  const density = Math.max(0, Math.min(1, nextVal > 1 ? nextVal / 100 : nextVal))
                  current.amount = density
                  current.noise = {
                    mode: current.noise?.mode ?? 'monotone',
                    noiseSize: current.noise?.noiseSize ? [...current.noise.noiseSize] : [4, 4],
                    seed: current.noise?.seed ?? 1,
                    ...(current.noise?.secondaryColor !== undefined ? { secondaryColor: current.noise.secondaryColor } : {}),
                    density,
                  }
                }
              }
              if (changed && field === 'fills' && path !== 'visible') clearWholeTextRunColor(n)
              if (changed && field === 'strokes' && path === 'width' && slot.index === 0) {
                syncSingleSideStrokeWeight(n, nextVal)
                clearChangedStrokeWeightBindings(n, prevWeights)
              }
            }), `批量修改${title}`)
        }}
        onChange={v => update(path, percent ? v / 100 : v, scaled)}/>
    }
    const choice = (path: string, label: string, options: readonly (readonly [string, string])[]) => {
      const value = commonValue(items.map(item => styleValue(item, path)))
      return <label className="labeled-select" key={path}><span>{displayLabel(label)}</span><SketchSelect disabled={editBlocked} aria-label={displayLabel(label)} value={typeof value === 'string' ? value : ''} onChange={e => update(path, e.target.value)}>
        <option value="" disabled>{tr("混合")}</option>{options.map(([v, text]) => <option key={v} value={v}>{tr(text)}</option>)}
      </SketchSelect></label>
    }
    const appChoice = (path: string, label: string, options: readonly (readonly [string, string])[]) => {
      const value = commonValue(items.map(item => styleValue(item, path)))
      const ariaLabel = displayLabel(label)
      return <label className="labeled-select" key={path}><span>{ariaLabel}</span><AppSelect
        ariaLabel={ariaLabel}
        disabled={editBlocked}
        value={typeof value === 'string' ? value : ''}
        minMenuWidth={140}
        options={[
          { value: '', label: tr("混合"), disabled: true },
          ...options.map(([v, text]) => ({ value: v, label: tr(text) })),
        ]}
        onChange={next => update(path, next)}
      /></label>
    }
    const color = (path: string, label: string) => {
      const value = commonValue(items.map(item => styleValue(item, path)))
      return <label className="labeled-select" key={path}><span>{displayLabel(label)}</span><DraftInput disabled={editBlocked} aria-label={displayLabel(label)} value={typeof value === 'string' ? value : ''} placeholder={tr("混合")}
        normalize={v => v.trim()} validate={v => !v || validColor(v, managed)} onCommit={v => { if (v) update(path, v) }}/></label>
    }
    const updatePaintColor = (nextColor: string, nextOpacity?: number) => {
      const hasOpacity = typeof nextOpacity === 'number' && Number.isFinite(nextOpacity)
      const clearedBindings = [
        ...styleSlotBindingPaths(field, slot.index, `${prefix}color`),
        ...(hasOpacity ? styleSlotBindingPaths(field, slot.index, `${prefix}opacity`) : []),
      ]
      editTargets(slot.ids, n => editStyleSlot(n, field, slot, item => {
        if (clearedBindings.length) clearNodeBindings(n, clearedBindings)
        setStyleValue(item, `${prefix}color`, nextColor)
        if (hasOpacity)
          setStyleValue(item, `${prefix}opacity`, Math.max(0, Math.min(1, nextOpacity)))
        if (field === 'fills') clearWholeTextRunColor(n)
      }), `批量修改${title}颜色`)
    }
    const remove = () => editTargets(slot.ids, (n, doc) => {
      editStyleSlot(n, field, slot, () => {
        if (field === 'effects') removeEffectRow(n, slot.index)
        else removePaintRow(n, field, slot.index, doc)
      })
    }, `删除${title}`)
    const reorder = (delta: number) => editTargets(slot.ids, (n, doc) => {
      editStyleSlot(n, field, slot, () => {
        const target = slot.index + delta
        if (field === 'effects') moveEffectRow(n, slot.index, target)
        else movePaintRow(n, field, slot.index, target, doc)
      })
    }, `排列${title}`)
    const visibleCount = items.filter(item => item.visible).length
    const visible = visibleCount === items.length
    const visibleMixed = visibleCount > 0 && visibleCount < items.length
    const fillRow = field === 'fills' && (slot.kind === 'solid' || isEditableGradient(slot.kind))
    const solidStroke = field === 'strokes' && slot.kind === 'solid'
    const sharedPaintColor = fillRow || solidStroke
      ? commonValue(items.map(item => styleValue(item, `${prefix}color`)))
      : undefined
    const opacityValues = items.map(item => {
      const value = styleValue(item, `${prefix}opacity`)
      return typeof value === 'number' ? value * 100 : undefined
    })
    const sharedPaintOpacity = commonValue(opacityValues)
    const gradientSource = isEditableGradient(slot.kind) ? styleValue(items[0], `${prefix}stops`) : undefined
    const sharedInterpolation = isEditableGradient(slot.kind)
      ? commonValue(items.map(item => gradientInterpolationMode((field === 'strokes' ? (item as Stroke).paint : item as Paint))))
      : undefined
    const updateInterpolation = (mode: GradientInterpolationMode) => {
      rememberGradientInterpolation(mode)
      editTargets(slot.ids, n => editStyleSlot(n, field, slot, item => {
        const targetPaint = field === 'strokes' ? (item as Stroke).paint : item as Paint
        const next = gradientInterpolationValue(targetPaint.stops, mode, sketch)
        if (next) targetPaint.colorInterpolation = next
        else delete targetPaint.colorInterpolation
        if (field === 'fills') clearWholeTextRunColor(n)
      }), `批量修改${title}渐变插值`)
    }
    const hideLabel = locale === 'en' ? `${visible ? 'Hide' : 'Show'} ${displayTitle}` : `${tr(visible ? '隐藏' : '显示')}${title}`
    const removeLabel = locale === 'en' ? `Remove ${displayTitle}` : `删除${title}`
    return <div className="property-card" key={`${slot.index}:${slot.kind}`}
      draggable={!editBlocked && slots.length > 1}
      onDragStart={event => {
        if (editBlocked) { event.preventDefault(); return }
        const payload = { field, index: slot.index, kind: slot.kind, ids: slot.ids }
        dragSlotRef.current = payload
        event.dataTransfer.setData('application/x-forma-multi-style', JSON.stringify(payload))
        event.dataTransfer.effectAllowed = 'move'
      }}
      onDragEnd={() => { dragSlotRef.current = null }}
      onDragOver={event => {
        if (!editBlocked && event.dataTransfer.types.includes('application/x-forma-multi-style')) {
          event.preventDefault()
          event.dataTransfer.dropEffect = 'move'
        }
      }}
      onDrop={event => {
        if (editBlocked) return
        const raw = event.dataTransfer.getData('application/x-forma-multi-style')
        const activeDrag = dragSlotRef.current
        dragSlotRef.current = null
        let dragField: string | undefined
        let from = Number.NaN
        let dragKind: string | undefined
        let dragIds: string[] | undefined
        if (raw.startsWith('{')) {
          try {
            const parsed = JSON.parse(raw) as { field?: unknown; index?: unknown; kind?: unknown; ids?: unknown }
            if (typeof parsed.field === 'string') dragField = parsed.field
            if (typeof parsed.index === 'number') from = parsed.index
            if (typeof parsed.kind === 'string') dragKind = parsed.kind
            if (Array.isArray(parsed.ids) && parsed.ids.every((id): id is string => typeof id === 'string')) dragIds = parsed.ids
          } catch {
            return
          }
        } else {
          const [rawField, fromStr, rawKind] = raw.split(':')
          dragField = rawField
          from = Number(fromStr)
          if (rawKind) dragKind = rawKind
          if (activeDrag && activeDrag.field === dragField && activeDrag.index === from && (!dragKind || activeDrag.kind === dragKind)) {
            dragKind = activeDrag.kind
            dragIds = activeDrag.ids
          } else {
            const matching = slots.filter(candidate => candidate.index === from && (!dragKind || candidate.kind === dragKind))
            if (matching.length === 1) {
              dragKind = matching[0].kind
              dragIds = matching[0].ids
            }
          }
        }
        if (dragField !== field || !Number.isInteger(from) || from === slot.index || !dragIds?.length) return
        event.preventDefault()
        const liveIds = new Set(nodes.map(node => node.id))
        const targets = dragIds.filter(id => liveIds.has(id))
        if (!targets.length) return
        editTargets(targets, (n, doc) => {
          const list = n[field] as StyleItem[]
          if (from < 0 || from >= list.length || slot.index < 0 || slot.index >= list.length) return
          if (dragKind && styleKind(field, list[from]) !== dragKind) return
          if (field === 'fills' && (isSketchInstanceTintPaint(list[from] as Paint) || isSketchInstanceTintPaint(list[slot.index] as Paint))) return
          if (field === 'effects') moveEffectRow(n, from, slot.index)
          else movePaintRow(n, field, from, slot.index, doc)
        }, `拖拽调整${fieldNames[field]} ${from + 1}顺序`)
      }}>
      <div className="property-title"><b>{displayTitle} · {tr(field === 'effects' ? effectNames[slot.kind as Effect['kind']] : paintNames[slot.kind])}</b><small>{locale === 'en' ? `${slot.ids.length}/${nodes.length} layers` : `${slot.ids.length}/${nodes.length} 层`}</small></div>
      {fillRow && <div className="selection-actions multi-fill-order">
        <button type="button" aria-label={locale === 'en' ? `Move up ${displayTitle}` : `上移${title}`} disabled={editBlocked || slot.index === 0} onClick={() => reorder(-1)}>↑</button>
        <button type="button" aria-label={locale === 'en' ? `Move down ${displayTitle}` : `下移${title}`} disabled={editBlocked || selected.every(n => n[field].length <= slot.index + 1)} onClick={() => reorder(1)}>↓</button>
      </div>}
      {fillRow ? <MultiFillRow editor={editor} disabled={editBlocked} title={title} displayTitle={displayTitle} kind={slot.kind}
        sketch={sketch}
        managed={!!editor.authoredDocument.colorManagement}
        color={typeof sharedPaintColor === 'string' ? sharedPaintColor : undefined}
        gradient={isEditableGradient(slot.kind) ? gradientPreview({ kind: slot.kind, angle: typeof styleValue(items[0], `${prefix}angle`) === 'number' ? styleValue(items[0], `${prefix}angle`) as number : undefined, transform: Array.isArray(styleValue(items[0], `${prefix}transform`)) ? styleValue(items[0], `${prefix}transform`) as Paint['transform'] : undefined, stops: Array.isArray(gradientSource) ? gradientSource as { offset: number; color: string }[] : undefined, colorInterpolation: (items[0] as Paint).colorInterpolation }) : undefined}
        opacity={sharedPaintOpacity}
        opacityBases={opacityValues.filter((v): v is number => typeof v === 'number')}
        opacityLabel={displayLabel(`${title}不透明度 %`)} colorLabel={displayLabel(`${title}颜色`)}
        visible={visible} visibleMixed={visibleMixed} hideLabel={hideLabel}
        removeLabel={removeLabel}
        onColor={updatePaintColor} onOpacity={value => update(`${prefix}opacity`, value / 100)}
        onOpacityExpression={expr => {
          const clearedBindings = styleSlotBindingPaths(field, slot.index, `${prefix}opacity`)
          editTargets(slot.ids, n => editStyleSlot(n, field, slot, item => {
            const raw = styleValue(item, `${prefix}opacity`)
            if (typeof raw !== 'number') return
            const evaluated = Math.max(0, Math.min(100, propertyExpression(expr, raw * 100, 'percent')))
            if (clearedBindings.length) clearNodeBindings(n, clearedBindings)
            setStyleValue(item, `${prefix}opacity`, evaluated / 100)
            if (field === 'fills') clearWholeTextRunColor(n)
          }), `批量修改${title}不透明度`)
        }}
        onVisible={() => update('visible', !visible)} onRemove={remove} /> : <div className="selection-actions">
        <button type="button" aria-label={locale === 'en' ? `Move up ${displayTitle}` : `上移${title}`} disabled={editBlocked || slot.index === 0} onClick={() => reorder(-1)}>↑</button>
        <button type="button" aria-label={locale === 'en' ? `Move down ${displayTitle}` : `下移${title}`} disabled={editBlocked || selected.every(n => n[field].length <= slot.index + 1)} onClick={() => reorder(1)}>↓</button>
        {sketch ? <input type="checkbox" role="switch" className="sketch-style-check"
          ref={el => { if (el) el.indeterminate = visibleMixed }}
          aria-label={hideLabel} title={hideLabel}
          disabled={editBlocked}
          aria-checked={visibleMixed ? 'mixed' : visible} checked={visible}
          onChange={() => update('visible', !visible)} />
          : <button type="button" disabled={editBlocked} aria-label={hideLabel} title={hideLabel}
            aria-pressed={visibleMixed ? 'mixed' : !visible}
            onClick={() => update('visible', !visible)}>{visible ? <Eye size={14} /> : <EyeOff size={14} />}</button>}
        <button type="button" disabled={editBlocked} aria-label={removeLabel} title={removeLabel} onClick={remove}>
          {sketch ? <Trash2 size={14} /> : <Minus size={14} />}
        </button>
      </div>}
      {field !== 'effects' && <>
        {solidStroke && <MultiStrokeColorField editor={editor} disabled={editBlocked} title={title} displayTitle={displayTitle}
          colorLabel={displayLabel(`${title}颜色`)}
          color={typeof sharedPaintColor === 'string' ? sharedPaintColor : undefined}
          opacity={sharedPaintOpacity}
          managed={!!editor.authoredDocument.colorManagement}
          onColor={updatePaintColor} />}
        {!fillRow && number(`${prefix}opacity`, `${title}不透明度 %`, 0, 100, false, true)}
        {appChoice(`${prefix}blend`, `${title}混合模式`, blendModes.map(v => [v, blendModeLabel(v, locale)]))}
        {['linear', 'radial', 'angular', 'diamond'].includes(slot.kind) && <>
          {sketch && <label className="labeled-select"><span>{displayLabel(`${title}渐变插值`)}</span><AppSelect<GradientInterpolationMode | ''>
            ariaLabel={displayLabel(`${title}渐变插值`)}
            disabled={editBlocked}
            value={sharedInterpolation ?? ''}
            minMenuWidth={140}
            options={[
              ...(sharedInterpolation === undefined ? [{ value: '' as const, label: tr('混合'), disabled: true }] : []),
              { value: 'classic' as const, label: tr('经典') },
              { value: 'oklab' as const, label: tr('感知') },
              { value: 'oklch' as const, label: tr('鲜艳') },
            ]}
            onChange={next => { if (next) updateInterpolation(next) }}
          /></label>}
          {number(`${prefix}angle`, `${title}渐变角度`, -360, 360)}
          {Array.from({ length: Math.max(...items.map(item => (styleValue(item, `${prefix}stops`) as unknown[]).length)) }, (_, i) => <div key={i}>
            {color(`${prefix}stops.${i}.color`, `${title}色标 ${i + 1}`)}{number(`${prefix}stops.${i}.offset`, `${title}色标位置 ${i + 1} %`, 0, 100, false, true)}
          </div>)}
        </>}
        {slot.kind === 'image' && choice(`${prefix}fit`, `${title}图片适配`, [['cover', '填满'], ['contain', '适应'], ['stretch', '拉伸']])}
      </>}
      {field === 'strokes' && <>
        {sketch ? <SketchBorderControls key={slot.ids.join(',')} nodes={selected} index={slot.index}
          update={(change, label) => editTargets(slot.ids, n => editStyleSlot(n, field, slot, () => change(n)), label)}
          scale={n => readUnits(n.id).style}
          description={styleUnitDescription(editor.state.doc, slot.ids, editor.parentMap())}
          widthField={number('width', `${title}粗细`, 0, 10000, true)}
          positionField={choice('align', `${title}位置`, [['inside', '内部'], ['center', '居中'], ['outside', '外部']])}
        /> : number('width', `${title}粗细`, 0, 10000, true)}
        {!sketch && slot.index === 0 && selected.every(supportsIndividualStrokes) && (() => {
          const sideModes = selected.map(n => individualStrokeSideOf(n.strokeWeights, n.strokes[0]?.strokeSide))
          const sharedSide = customSidesOpen && selected.every(n => n.strokeWeights !== undefined) ? 'custom' : commonValue(sideModes)
          const showCustomInputs = customSidesOpen || sideModes.includes('custom')
          const applySidePreset = (nextSide: IndividualStrokeSide) => {
            setCustomSidesOpen(nextSide === 'custom')
            editTargets(slot.ids, n => {
              if (!supportsIndividualStrokes(n)) return
              const prevMax = n.strokeWeights ? Math.max(0, ...n.strokeWeights) : 0
              const baseW = prevMax > 0 ? prevMax : (n.strokes[0]?.width ?? 1) || 1
              if (nextSide === 'all') {
                if (n.strokes[0] && n.strokes[0].width === 0 && prevMax > 0) n.strokes[0].width = prevMax
                delete n.strokeWeights
                if (n.strokes[0]) syncExplicitStrokeSide(n.strokes[0], 'all')
                clearIndividualStrokeBindings(n)
              } else {
                n.strokeWeights = individualStrokePresetWeights(nextSide, baseW, n.strokeWeights)
                if (n.strokes[0]) syncExplicitStrokeSide(n.strokes[0], nextSide)
                if (nextSide !== 'custom') {
                  clearZeroedIndividualStrokeBindings(n, n.strokeWeights)
                  if (n.strokes[0]) n.strokes[0].width = baseW
                }
              }
            }, `批量修改${title}四边`)
          }
          return <>
            <label className="labeled-select">{displayLabel(`${title}四边`)}<SketchSelect disabled={editBlocked} aria-label={displayLabel(`${title}四边`)} value={typeof sharedSide === 'string' ? sharedSide : ''} onChange={e => applySidePreset(e.target.value as IndividualStrokeSide)}>
              <option value="" disabled>{tr("混合")}</option>
              {([['all', '全部'], ['top', '上'], ['left', '左'], ['bottom', '下'], ['right', '右'], ['custom', '自定义']] as const).map(([v, text]) => <option key={v} value={v}>{tr(text)}</option>)}
            </SketchSelect></label>
            {showCustomInputs && ([0, 1, 2, 3] as const).map(sideIdx => {
              const sideSuffix = INDIVIDUAL_STROKE_SIDE_LABELS[sideIdx]
              const sideLabel = `${title}${sideSuffix}`
              const values = selected.map(n => {
                const raw = n.strokeWeights ? n.strokeWeights[sideIdx] : (n.strokes[0]?.width ?? 0)
                return raw * readUnits(n.id).style
              })
              return <MixedNumberField key={`strokeWeights.${sideIdx}`}
                disabled={editBlocked}
                unitDescription={styleUnitDescription(editor.state.doc, selected.map(n => n.id), editor.parentMap())}
                historyLabel={sideLabel}
                diagnosticFamily={2}
                unit="length"
                label={displayLabel(sideLabel)}
                value={commonValue(values)}
                bases={values}
                min={0}
                max={10000}
                onExpression={expr => {
                  const units = propertyUnitReader(editor.state.doc)
                  editTargets(slot.ids, n => {
                    if (!supportsIndividualStrokes(n)) return
                    clearNodeBindings(n, [`strokeWeights.${sideIdx}`])
                    const fallback = n.strokes[0]?.width ?? 1
                    const next: [number, number, number, number] = n.strokeWeights ? [...n.strokeWeights] : [fallback, fallback, fallback, fallback]
                    const scale = units(n.id).style
                    const evaluated = Math.max(0, Math.min(10000, propertyExpression(expr, next[sideIdx] * scale, 'length')))
                    next[sideIdx] = evaluated / scale
                    n.strokeWeights = next
                    if (n.strokes[0]) syncExplicitStrokeSideFromWeights(n.strokes[0], next)
                  }, `批量修改${sideLabel}`)
                }}
                onChange={v => {
                  const units = propertyUnitReader(editor.state.doc)
                  editTargets(slot.ids, n => {
                    if (!supportsIndividualStrokes(n)) return
                    clearNodeBindings(n, [`strokeWeights.${sideIdx}`])
                    const fallback = n.strokes[0]?.width ?? 1
                    const next: [number, number, number, number] = n.strokeWeights ? [...n.strokeWeights] : [fallback, fallback, fallback, fallback]
                    next[sideIdx] = v / units(n.id).style
                    n.strokeWeights = next
                    if (n.strokes[0]) syncExplicitStrokeSideFromWeights(n.strokes[0], next)
                  }, `批量修改${sideLabel}`)
                }} />
            })}
          </>
        })()}
        {!sketch && choice('align', `${title}位置`, [['inside', '内部'], ['center', '居中'], ['outside', '外部']])}
        {choice('cap', `${title}端点`, [['butt', '平头'], ['round', '圆头'], ['square', '方头']])}
        {choice('join', `${title}连接`, [['miter', '尖角'], ['round', '圆角连接'], ['bevel', '斜角']])}
        {selected.every(n => n.kind === 'line' || n.kind === 'vector') && (
          <div className="field-grid stroke-marker-fields" data-testid="multi-stroke-marker-fields">
            {(['startMarker', 'endMarker'] as const).map(markerField => {
              const markerValue = commonValue(items.map(item => (item as Stroke)[markerField] ?? 'none'))
              const markerLabel = tr(markerField === 'startMarker' ? '起点箭头' : '终点箭头')
              return (
                <label className="labeled-select" key={markerField}>
                  <span>{markerLabel}</span>
                  <SketchSelect
                    disabled={editBlocked}
                    aria-label={markerLabel}
                    data-testid={`multi-stroke-${markerField}`}
                    value={typeof markerValue === 'string' ? markerValue : ''}
                    onChange={e => update(markerField, e.target.value)}
                  >
                    <option value="" disabled>{tr('混合')}</option>
                    {strokeMarkerOptions.map(([v, text]) => <option key={v} value={v}>{tr(text)}</option>)}
                  </SketchSelect>
                </label>
              )
            })}
            <button
              type="button"
              disabled={editBlocked}
              className="stroke-marker-swap"
              aria-label={tr('交换起点终点箭头')}
              title={tr('交换起点终点箭头')}
              onClick={() => editTargets(slot.ids, n => editStyleSlot(n, field, slot, item => {
                const st = item as Stroke
                const start = st.startMarker
                const end = st.endMarker
                if (end && end !== 'none') st.startMarker = end
                else delete st.startMarker
                if (start && start !== 'none') st.endMarker = start
                else delete st.endMarker
              }), `交换${title}箭头`)}
            >⇄</button>
          </div>
        )}
      </>}
      {field === 'effects' && <>
        {slot.kind === 'glass' && number('radius', sketch ? `${title}模糊` : `${title}磨砂`, 0, 1000, true)}
        {/* #5838: Sketch multi-select cards carry the native color adjust
            sliders and glass material/tint/optical depth, not an empty card
            or the Figma bevel/splay/raw-depth parameter set. */}
        {sketch && slot.kind === 'color-controls' &&
          <fieldset className="sketch-locked-fieldset" disabled={editBlocked}><SketchMultiColorAdjustFields editor={editor} slot={slot} selected={selected} label={suffix => displayLabel(`${title}${suffix}`)} /></fieldset>}
        {sketch && slot.kind === 'glass' &&
          <fieldset className="sketch-locked-fieldset" disabled={editBlocked}><SketchMultiGlassFields editor={editor} slot={slot} selected={selected} label={suffix => displayLabel(`${title}${suffix}`)}
            styleScale={selected.length ? readUnits(selected[0].id).style : 1} /></fieldset>}
        {!['zoom-blur', 'glass', 'noise', 'color-controls'].includes(slot.kind) && number('radius', `${title}模糊`, 0, 1000, true)}
        {slot.kind === 'motion-blur' && number('motionAngle', `${title}角度`, -360, 360)}
        {['shadow', 'inner-shadow'].includes(slot.kind) && <>{color('color', `${title}阴影颜色`)}{number('x', `${title}偏移 X`, -1000, 1000, true)}{number('y', `${title}偏移 Y`, -1000, 1000, true)}{number('spread', `${title}扩展`, -1000, 1000, true)}</>}
        {!['zoom-blur', 'glass', 'color-controls'].includes(slot.kind) && number('opacity', `${title}${['shadow', 'inner-shadow'].includes(slot.kind) ? '不透明度 %' : '强度 %'}`, 0, 100, false, true)}
        {slot.kind === 'texture' && number('amount', `${title}幅度`, 0, 1000)}
        {slot.kind === 'noise' && number('amount', `${title}幅度`, 0, 100, false, true)}
        {number('zoomBlur.amount', `${title}缩放模糊强度`, 0, 1000)}
        {number('zoomBlur.center.0', `${title}焦点 X %`, -1e8, 1e8, false, true)}
        {number('zoomBlur.center.1', `${title}焦点 Y %`, -1e8, 1e8, false, true)}
        {(['refraction', 'depth', 'dispersion', 'lightAngle', 'lightIntensity', 'bevelSize', 'splay'] as const)
          .filter(key => !sketch || key === 'lightIntensity').map(key => {
          const percent = ['refraction', 'dispersion', 'lightIntensity', 'splay'].includes(key)
          const label = {depth:'深度',bevelSize:'倒角宽度',refraction:'折射',dispersion:'色散',lightAngle:'光线角度',lightIntensity:'照明',splay:'光线扩散'}[key]
          return number(`glass.${key}`, `${title}${label}${percent ? ' %' : ''}`, key === 'lightAngle' ? -360 : key === 'depth' ? 1 : key === 'bevelSize' ? .001 : 0, percent ? 100 : key === 'lightAngle' ? 360 : 1000, ['depth', 'bevelSize'].includes(key), percent)
        })}
        {number('texture.noiseSize.0', `${title}纹理宽`, .001, 10000, true)}{number('texture.noiseSize.1', `${title}纹理高`, .001, 10000, true)}
      </>}
    </div>
  })})()}
  {field === 'effects' && nodes.some(n => n.spatial?.pose) && (() => {
    const withPose = nodes.filter(n => n.spatial?.pose)
    const keys = [
      ['rotateX', '3D 旋转 X °', -36000, 36000],
      ['rotateY', '3D 旋转 Y °', -36000, 36000],
      ['rotateZ', '3D 旋转 Z °', -36000, 36000],
      ['depth', '3D 深度 Z', -1e6, 1e6],
    ] as const
    const updatePoseField = (
      label: string,
      applyPose: (pose: NonNullable<NonNullable<DesignNode['spatial']>['pose']>) => void,
    ) => {
      const allPoseIds = withPose.map(target => target.id)
      if (editBlocked || !canMutateTargets(allPoseIds)) return
      const currentDoc = editor.state.doc
      const liveParents = editor.parentMap(currentDoc)
      const unlockedPoseIds = allPoseIds.filter(id => !isEffectivelyLocked(currentDoc, id, liveParents))
      if (unlockedPoseIds.length < allPoseIds.length) {
        if (sketch) {
          editor.updateProperties(allPoseIds, () => {}, `批量修改 ${label}`)
        } else {
          editor.notify('请先解锁选中的图层及其父级', { key: 'lockedLayerEditBlocked' })
        }
        return
      }
      editor.updateProperties(allPoseIds, (target, draft) => {
        if (isEffectivelyLocked(draft, target.id)) return
        const pose = target.spatial?.pose
        if (pose) applyPose(pose)
      }, `批量修改 ${label}`)
    }
    return <div className="style-row multi-style-slot">
      <span className="style-name">{tr('3D 变换')}</span>
      {keys.map(([k, label, min, max]) => {
        const vals = withPose.map(n => n.spatial?.pose?.[k] ?? 0)
        const same = vals.every(v => Math.abs(v - vals[0]) < 1e-6)
        const fieldUnit: NumericUnit = k === 'depth' ? 'number' : 'angle'
        return <MixedNumberField key={k} disabled={editBlocked} historyLabel={label} diagnosticFamily={2}
          unit={fieldUnit} label={tr(label)} value={same ? vals[0] : undefined}
          bases={vals} min={min} max={max}
          onExpression={expr => {
            updatePoseField(label, pose => {
              pose[k] = Math.max(min, Math.min(max, propertyExpression(expr, pose[k], fieldUnit)))
            })
          }}
          onChange={value => {
            const clamped = Math.max(min, Math.min(max, value))
            updatePoseField(label, pose => {
              pose[k] = clamped
            })
          }} />
      })}
    </div>
  })()}
  </section>
}


