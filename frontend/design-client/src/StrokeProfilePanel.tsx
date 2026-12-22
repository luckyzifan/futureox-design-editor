import { useEffect, useState } from 'react'
import { supportsIndividualStrokes, type DesignNode, type WidthPoint } from './model'
import { NumberField } from './fields'
import { AppSelect } from './AppSelect'
import { UnitNumberField } from './UnitNumberField'
import { PropertyVariableSlot } from './PropertyVariableSlot'
import { propertyUnits, styleUnitDescription } from './property-units'
import { useInterfacePreferences } from './interface-preference'
import { usePropertyText } from './property-interface-messages'
import { profilePreset, profilePresetName, profileTopology, syncProfileSeamAt } from './stroke-profile'
import type { Editor } from './engine'
import { useProfessionalDialogText } from './professional-dialog-messages'

export type IndividualStrokeSide = 'all' | 'top' | 'bottom' | 'left' | 'right' | 'custom'

export const INDIVIDUAL_STROKE_SIDE_LABELS = ['上边粗细', '右边粗细', '下边粗细', '左边粗细'] as const

export function individualStrokeSideOf(weights: readonly number[] | undefined): IndividualStrokeSide {
  if (!weights || weights.length !== 4) return 'all'
  const [t, r, b, l] = weights
  if (t > 0 && r === 0 && b === 0 && l === 0) return 'top'
  if (r > 0 && t === 0 && b === 0 && l === 0) return 'right'
  if (b > 0 && t === 0 && r === 0 && l === 0) return 'bottom'
  if (l > 0 && t === 0 && r === 0 && b === 0) return 'left'
  return 'custom'
}

export function individualStrokePresetWeights(
  side: IndividualStrokeSide,
  baseWidth: number,
  current?: readonly number[],
): [number, number, number, number] | undefined {
  const w = Number.isFinite(baseWidth) && baseWidth >= 0 ? Math.min(10000, baseWidth) : 1
  if (side === 'all') return undefined
  if (side === 'top') return [w, 0, 0, 0]
  if (side === 'right') return [0, w, 0, 0]
  if (side === 'bottom') return [0, 0, w, 0]
  if (side === 'left') return [0, 0, 0, w]
  return current && current.length === 4
    ? [current[0], current[1], current[2], current[3]]
    : [w, w, w, w]
}

export function syncSingleSideStrokeWeight(node: DesignNode, width: number) {
  if (!node.strokeWeights || !supportsIndividualStrokes(node)) return
  const side = individualStrokeSideOf(node.strokeWeights)
  if (side === 'top') node.strokeWeights = [width, 0, 0, 0]
  else if (side === 'right') node.strokeWeights = [0, width, 0, 0]
  else if (side === 'bottom') node.strokeWeights = [0, 0, width, 0]
  else if (side === 'left') node.strokeWeights = [0, 0, 0, width]
}

export function clearIndividualStrokeBindings(node: DesignNode) {
  if (!node.bindings) return
  const next = Object.fromEntries(Object.entries(node.bindings).filter(([key]) => !key.startsWith('strokeWeights.')))
  if (Object.keys(next).length) node.bindings = next
  else delete node.bindings
}

export function clearZeroedIndividualStrokeBindings(
  node: DesignNode,
  weights: readonly [number, number, number, number] | undefined,
) {
  if (!node.bindings || !weights) return
  const next = Object.fromEntries(
    Object.entries(node.bindings).filter(([key]) => {
      if (!key.startsWith('strokeWeights.')) return true
      const idx = Number(key.slice('strokeWeights.'.length))
      return !Number.isInteger(idx) || idx < 0 || idx > 3 || weights[idx] !== 0
    }),
  )
  if (Object.keys(next).length) node.bindings = next
  else delete node.bindings
}

export function StrokeProfilePanel({
  n,
  index,
  editor,
  update,
}: {
  n: DesignNode
  index: number
  editor: Editor
  update: (fn: (n: DesignNode) => void, label?: string) => void
}) {
  const { tr } = useProfessionalDialogText()
  const { locale, tr: trProp } = usePropertyText()
  const en = locale === 'en'
  const { uiMode } = useInterfacePreferences()
  const [customExpandedId, setCustomExpandedId] = useState<string | null>(null)
  const [sideSelection, setSideSelection] = useState<IndividualStrokeSide | null>(null)
  const s = n.strokes[index],
    ps = s.widthProfile || [],
    topology = profileTopology(n)
  const canUseIndividual = uiMode === 'figma' && index === 0 && supportsIndividualStrokes(n)
  const detectedSide = individualStrokeSideOf(n.strokeWeights)
  const detectedSideIdx = detectedSide === 'top' ? 0 : detectedSide === 'right' ? 1 : detectedSide === 'bottom' ? 2 : detectedSide === 'left' ? 3 : -1
  const hasSideBindings = Object.keys(n.bindings || {}).some(k => {
    if (!k.startsWith('strokeWeights.')) return false
    const idx = Number(k.slice('strokeWeights.'.length))
    return detectedSideIdx < 0 || idx !== detectedSideIdx
  })
  const customOpen = customExpandedId === n.id || detectedSide === 'custom' || (hasSideBindings && n.strokeWeights !== undefined)
  const activeSide: IndividualStrokeSide = sideSelection
    ?? (customOpen && n.strokeWeights !== undefined ? 'custom' : detectedSide)
  // The chosen side owns the panel even while its weight is temporarily 0,
  // where value inference alone would expand the four-side grid.
  useEffect(() => { setSideSelection(null) }, [n.id, n.strokeWeights === undefined])
  const units = canUseIndividual ? propertyUnits(editor.state.doc, n.id, editor.parentMap()) : undefined
  const unitScale = units?.style ?? 1
  const unitDescription = canUseIndividual ? styleUnitDescription(editor.state.doc, [n.id], editor.parentMap()) : undefined
  const selectSide = (nextSide: IndividualStrokeSide) => {
    setSideSelection(nextSide)
    if (nextSide === 'custom') setCustomExpandedId(n.id)
    else setCustomExpandedId(null)
    update((target) => {
      if (!supportsIndividualStrokes(target)) return
      const prevMax = target.strokeWeights ? Math.max(0, ...target.strokeWeights) : 0
      const baseW = prevMax > 0 ? prevMax : (target.strokes[0]?.width ?? 1) || 1
      if (nextSide === 'all') {
        if (target.strokes[0] && target.strokes[0].width === 0 && prevMax > 0) target.strokes[0].width = prevMax
        delete target.strokeWeights
        clearIndividualStrokeBindings(target)
      } else {
        const nextWeights = individualStrokePresetWeights(nextSide, baseW, target.strokeWeights)
        target.strokeWeights = nextWeights
        if (nextSide !== 'custom') {
          clearZeroedIndividualStrokeBindings(target, nextWeights)
          if (target.strokes[0]) target.strokes[0].width = baseW
        }
      }
    }, '修改四边描边')
  }
  const changeSideWeight = (sideIdx: 0 | 1 | 2 | 3, value: number) => {
    update((target) => {
      if (!supportsIndividualStrokes(target)) return
      const fallback = target.strokes[0]?.width ?? 1
      const next: [number, number, number, number] = target.strokeWeights
        ? [...target.strokeWeights]
        : [fallback, fallback, fallback, fallback]
      next[sideIdx] = value
      target.strokeWeights = next
    }, INDIVIDUAL_STROKE_SIDE_LABELS[sideIdx])
  }
  const replace = (points?: WidthPoint[]) =>
    update((target) => {
      if (!target.strokes[index]) return
      const { closed, branched } = profileTopology(target)
      if (points?.length && (branched || target.kind === 'text'))
        throw new Error('请先将分叉路径拆分，文字转为矢量轮廓后再设置宽度')
      const copy = structuredClone(points)
      if (closed && copy?.length && copy[0].position === 0 && copy.at(-1)!.position === 1) {
        copy[copy.length - 1] = { ...copy[0], position: 1 }
      }
      target.strokes[index].widthProfile = copy
    }, '调整描边宽度轮廓')
  const change = (i: number, patch: Partial<WidthPoint>) => {
    const next = structuredClone(ps)
    next[i] = { ...next[i], ...patch }
    if (topology.closed) syncProfileSeamAt(next, i)
    replace(next)
  }
  const add = () => {
    const next = structuredClone(ps),
      gaps = [0, ...ps.map((p) => p.position), 1]
    let a = 0,
      b = 0
    for (let i = 1; i < gaps.length; i++)
      if (gaps[i] - gaps[i - 1] > b - a) [a, b] = [gaps[i - 1], gaps[i]]
    if (b - a < 0.000002) return
    const left = ps.find((p) => p.position === a),
      right = ps.find((p) => p.position === b)
    next.push({
      position: (a + b) / 2,
      left: ((left?.left ?? right?.left ?? 1) + (right?.left ?? left?.left ?? 1)) / 2,
      right: ((left?.right ?? right?.right ?? 1) + (right?.right ?? left?.right ?? 1)) / 2,
    })
    replace(next.sort((a, b) => a.position - b.position))
  }
  return (
    <div className="stroke-profile">
      {canUseIndividual && (
        <div className="individual-strokes">
          <label className="labeled-select">
            {trProp('四边描边')}
            <select
              aria-label={trProp('四边描边')}
              value={activeSide}
              onChange={(e) => selectSide(e.target.value as IndividualStrokeSide)}
            >
              <option value="all">{trProp('全部')}</option>
              <option value="top">{trProp('上')}</option>
              <option value="bottom">{trProp('下')}</option>
              <option value="left">{trProp('左')}</option>
              <option value="right">{trProp('右')}</option>
              <option value="custom">{trProp('自定义')}</option>
            </select>
          </label>
          {activeSide === 'custom' && n.strokeWeights && (
            <div className="field-grid">
              {([0, 1, 2, 3] as const).map((sideIdx) => {
                const labelKey = INDIVIDUAL_STROKE_SIDE_LABELS[sideIdx]
                const field = (
                  <UnitNumberField
                    key={labelKey}
                    unitDescription={unitDescription}
                    historyLabel={labelKey}
                    diagnosticFamily={2}
                    unit="length"
                    unitScale={unitScale}
                    label={trProp(labelKey)}
                    caption={uiMode === 'figma' ? (['T', 'R', 'B', 'L'] as const)[sideIdx] : undefined}
                    value={n.strokeWeights![sideIdx]}
                    min={0}
                    max={10000}
                    onChange={(v) => changeSideWeight(sideIdx, v)}
                  />
                )
                return uiMode === 'figma' ? (
                  <PropertyVariableSlot
                    key={labelKey}
                    editor={editor}
                    nodeId={n.id}
                    path={`strokeWeights.${sideIdx}`}
                    kinds={['number']}
                    preserveField
                    applyLabel={en ? `Apply ${trProp(labelKey)} variable` : `应用${labelKey}变量`}
                    boundPrefix={{ zh: `${labelKey}变量`, en: `${trProp(labelKey)} variable` }}
                    unbindLabel={en ? `Detach ${trProp(labelKey)} variable` : `解除${labelKey}变量`}
                    searchLabel="搜索描边变量"
                    filterLabel="描边变量集合"
                    listLabel="描边变量"
                    emptyLabel="没有匹配的描边变量"
                  >
                    {field}
                  </PropertyVariableSlot>
                ) : field
              })}
            </div>
          )}
        </div>
      )}
      <label>
        {tr('宽度轮廓')}
        <AppSelect<string>
          ariaLabel={tr('宽度轮廓')}
          value={profilePresetName(ps, topology.closed)}
          disabled={topology.branched || n.kind === 'text'}
          options={[
            { value: 'uniform', label: tr('等宽') },
            { value: 'spindle', label: tr('两端收尖') },
            ...(!topology.closed ? [
              { value: 'taper', label: tr('末端收尖') },
              { value: 'grow', label: tr('起点收尖') },
            ] : []),
            { value: 'wave', label: tr('起伏') },
            { value: 'one-side', label: tr('单侧收尖') },
            { value: 'custom', label: tr('自定义控制点') },
          ]}
          onChange={(preset) => replace(profilePreset(preset, topology.closed))}
        />
      </label>
      {topology.branched && <small>{tr('分叉路径需先拆分为独立路径')}</small>}
      {!['text', 'slice'].includes(n.kind) && !n.booleanOperation && <details className="dynamic-stroke" data-testid="dynamic-stroke">
        <summary>{trProp('动态描边')}</summary>
        <label className="check-row">
          <input type="checkbox" aria-label={trProp('启用动态描边')} checked={!!n.dynamicStroke}
            onChange={event => update(target => {
              if (['text', 'slice'].includes(target.kind) || target.booleanOperation) return
              if (event.target.checked) target.dynamicStroke = { frequency: 4, wiggle: 2, smoothen: 0.5 }
              else delete target.dynamicStroke
            }, '动态描边')} />
          {trProp('启用动态描边')}
        </label>
        {n.dynamicStroke && <div className="field-grid">
          <NumberField label={trProp('频率')} value={n.dynamicStroke.frequency} min={0} max={100} step={1}
            onChange={value => update(target => { if (target.dynamicStroke) target.dynamicStroke.frequency = value }, '动态描边频率')} />
          <NumberField label={trProp('波动')} value={n.dynamicStroke.wiggle} min={0} max={100} step={1}
            onChange={value => update(target => { if (target.dynamicStroke) target.dynamicStroke.wiggle = value }, '动态描边波动')} />
          <NumberField label={trProp('平滑')} value={n.dynamicStroke.smoothen} min={0} max={1} step={0.05}
            onChange={value => update(target => { if (target.dynamicStroke) target.dynamicStroke.smoothen = value }, '动态描边平滑')} />
        </div>}
      </details>}
      {!!ps.length && (
        <>
          <small>
            {tr('位置沿路径长度计算；两侧宽度为基础粗细的一半 × 倍率。')}
            {topology.closed ? tr('闭合接缝两端联动。') : ''}
          </small>
          <button onClick={() => editor.set({ tool: 'width', widthStroke: index })}>
            {tr('在画布调整宽度')}
          </button>
          {ps.map((p, i) => (
            <div className="profile-point" key={`${i}-${p.position}`}>
              <div className="field-grid">
                <NumberField
                  label={en ? `Position ${i + 1} (%)` : `位置 ${i + 1} (%)`}
                  caption={en ? `Pos ${i + 1} (%)` : undefined}
                  hideUnitSuffix={en}
                  value={p.position * 100}
                  min={i ? ps[i - 1].position * 100 + 0.001 : 0}
                  max={i + 1 < ps.length ? ps[i + 1].position * 100 - 0.001 : 100}
                  step={0.1}
                  onChange={(v) => change(i, { position: v / 100 })}
                />
                <NumberField
                  label={en ? `Left width ${i + 1}` : `左宽 ${i + 1}`}
                  caption={en ? `Left ${i + 1}` : undefined}
                  value={p.left}
                  min={0}
                  max={4}
                  step={0.1}
                  onChange={(v) => change(i, { left: v })}
                />
                <NumberField
                  label={en ? `Right width ${i + 1}` : `右宽 ${i + 1}`}
                  caption={en ? `Right ${i + 1}` : undefined}
                  value={p.right}
                  min={0}
                  max={4}
                  step={0.1}
                  onChange={(v) => change(i, { right: v })}
                />
                <button
                  aria-label={tr(`删除宽度点 ${i + 1}`)}
                  onClick={() => replace(ps.filter((_, at) => at !== i))}
                >
                  {tr('删除点')}
                </button>
              </div>
            </div>
          ))}
          <button disabled={ps.length >= 512} onClick={add}>
            {tr('＋ 添加宽度点')}
          </button>
        </>
      )}
    </div>
  )
}
