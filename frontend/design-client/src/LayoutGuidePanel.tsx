import { useId, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { ChevronDown, Columns3, Eye, EyeOff, Grid3X3, Minus, Plus, Rows3, X } from 'lucide-react'
import { ColorInput } from './ColorInput'
import { useEditorReadOnly } from './editor-selectors'
import { hasCanvasColorPicker } from './canvas-color-picker'
import { FigmaLinkedStyleBadge, FigmaSharedStylePicker } from './FigmaSharedStylePicker'
import { beginSharedStyleEdit, detachEditedSharedStyles } from './inspector-style-edit'
import { MenuSelect } from './MenuSelect'
import type { Editor } from './engine'
import { NumberField } from './fields'
import { isEffectivelyLocked } from './layer-lock'
import { defaultLayoutGrid, MAX_LAYOUT_GRIDS, type DesignNode, type LayoutGrid } from './model'
import { createProtectedNodeScope, isProtectedPage, protectedNodeReason } from './protected-node'
import { getNumberFormat } from './intl-text'
import { commitPendingEdits } from './pending-edits'
import { usePropertyText } from './property-interface-messages'
import { propertyUnits } from './property-units'
import { UnitNumberField } from './UnitNumberField'
import { PropertyVariableSlot } from './PropertyVariableSlot'
import { pruneInvalidIndexedBindings } from './paint-row-clipboard'
import { clearLayoutGridEditBindings, remapLayoutGridBindings, type LayoutGridBindingField } from './node-binding-cleanup'
import { inspectorPopoverScale, shouldYieldInspectorPopoverEscape } from './inspector-popover-placement'
import './layout-guide-panel.css'

type LinearGridPreset = Pick<LayoutGrid, 'count' | 'gutter' | 'margin' | 'alignment' | 'sectionSize'>
const DEFAULT_UNIFORM_SECTION_SIZE = 10
const DEFAULT_LINEAR_COUNT = 12
const DEFAULT_LINEAR_GUTTER = 20

function layoutGridAxisOptions(tr: (key: string) => string, uniformFirst: boolean) {
  const uniform = { value: 'uniform' as const, label: tr('网格') }
  const column = { value: 'column' as const, label: tr('列') }
  const row = { value: 'row' as const, label: tr('行') }
  return uniformFirst ? [uniform, column, row] : [column, row, uniform]
}

function GridFields({ grid, update, onAxisChange, unitScale, editor, nodeId, nodeIds, index, showAxisSelect = true }: {
  grid: LayoutGrid
  update: (patch: Partial<LayoutGrid>, clearFields?: readonly LayoutGridBindingField[]) => void
  onAxisChange: (axis: LayoutGrid['axis']) => void
  unitScale: number
  editor: Editor; nodeId: string; nodeIds?: readonly string[]; index: number
  showAxisSelect?: boolean
}) {
  const { tr } = usePropertyText()
  const alignmentValue: NonNullable<LayoutGrid['alignment']> = grid.axis === 'uniform' && (grid.alignment === undefined || grid.alignment === 'stretch')
    ? 'start' : (grid.alignment ?? 'stretch')
  const path = (field: 'count' | 'sectionSize' | 'gutterSize' | 'offset' | 'color') => `layoutGrids.${index}.${field}`
  const numberSlot = (field: 'count' | 'sectionSize' | 'gutterSize' | 'offset', label: string, child: ReactNode) => (
    <PropertyVariableSlot editor={editor} nodeId={nodeId} nodeIds={nodeIds} path={path(field)} kinds={['number']}
      applyLabel={`应用${label}变量`} boundPrefix={{ zh: `${label}变量`, en: `${field} variable` }}
      unbindLabel={`解除${label}变量`} searchLabel="搜索布局网格变量" filterLabel="布局网格变量集合"
      listLabel="布局网格变量" emptyLabel="没有匹配的数值变量">{child}</PropertyVariableSlot>
  )
  const offsetLabel = alignmentValue === 'stretch' ? '边距' : '偏移'
  return <>
    {showAxisSelect && <label className="labeled-select">{tr('网格方向')}<MenuSelect
      label={tr('网格方向')}
      value={grid.axis}
      options={layoutGridAxisOptions(tr, false)}
      onChange={axis => {
        if (axis === grid.axis) return
        onAxisChange(axis)
      }} /></label>}
    {grid.axis !== 'uniform' && <label className="labeled-select">{tr('网格对齐')}<MenuSelect
      label={tr('网格对齐')}
      value={alignmentValue}
      options={[
        { value: 'start' as const, label: tr('起点') },
        { value: 'center' as const, label: tr('居中') },
        { value: 'end' as const, label: tr('终点') },
        { value: 'stretch' as const, label: tr('拉伸') },
      ]}
      onChange={alignment => {
        update(alignment === 'stretch'
          ? { alignment, sectionSize: undefined, count: grid.count || DEFAULT_LINEAR_COUNT }
          : { alignment, sectionSize: grid.sectionSize ?? DEFAULT_UNIFORM_SECTION_SIZE })
      }} /></label>}
    <div className="field-grid">
      {grid.axis !== 'uniform' && numberSlot('count', '数量',
        <NumberField historyLabel="数量" diagnosticFamily={2} unit="number"
          label={tr(grid.sectionSize === undefined ? '数量' : '数量（0 为自动）')} value={grid.count}
          min={grid.sectionSize === undefined ? 1 : 0} max={64} onChange={count => update({ count: Math.round(count) }, ['count'])} />)}
      {(grid.sectionSize !== undefined || grid.axis === 'uniform') && numberSlot('sectionSize', '区块尺寸',
        <UnitNumberField unitScale={unitScale}
          label={tr('区块尺寸')}
          caption={grid.axis === 'uniform' ? tr('大小') : undefined}
          value={grid.sectionSize ?? DEFAULT_UNIFORM_SECTION_SIZE} min={0.01} onChange={sectionSize => update({ sectionSize }, ['sectionSize'])} />)}
      {grid.axis !== 'uniform' && numberSlot('gutterSize', '间距',
        <UnitNumberField historyLabel="间距" unit="length" diagnosticFamily={2} unitScale={unitScale}
          label={tr('间距')} value={grid.gutter} min={0} max={1e5} onChange={gutter => update({ gutter }, ['gutterSize'])} />)}
      {grid.axis !== 'uniform' && alignmentValue !== 'center' && numberSlot('offset', offsetLabel,
        <UnitNumberField historyLabel={offsetLabel} unit="length" diagnosticFamily={2} unitScale={unitScale}
          label={tr(offsetLabel)} value={grid.margin} min={0} max={1e5} onChange={margin => update({ margin }, ['offset'])} />)}
    </div>
    <div className="layout-guide-color-row" data-testid="layout-guide-color-row">
      <PropertyVariableSlot editor={editor} nodeId={nodeId} nodeIds={nodeIds} path={path('color')} kinds={['color']}
        applyLabel="应用网格颜色变量" boundPrefix={{ zh: '网格颜色变量', en: 'Grid color variable' }}
        unbindLabel="解除网格颜色变量" searchLabel="搜索布局网格颜色变量" filterLabel="布局网格变量集合"
        listLabel="布局网格颜色变量" emptyLabel="没有匹配的颜色变量">
        <ColorInput
          label={tr('网格颜色')}
          value={grid.color}
          opacity={grid.opacity}
          onChange={(color, nextOpacity) => update(nextOpacity === undefined || !Number.isFinite(nextOpacity)
            ? { color }
            : { color, opacity: Math.max(0, Math.min(1, nextOpacity)) }, ['color'])}
        />
      </PropertyVariableSlot>
      <NumberField historyLabel="不透明度 %" diagnosticFamily={11} unit="percent" label={tr('不透明度 %')}
        caption="不透明度"
        value={grid.opacity * 100} min={0} max={100} onChange={v => update({ opacity: v / 100 })} />
    </div>
  </>
}

export function LayoutGuidePanel({ editor, frame, frames, ids, compact = false }: {
  editor: Editor; frame: DesignNode; frames?: DesignNode[]; ids: string[]; compact?: boolean
}) {
  const { tr, locale } = usePropertyText()
  const readOnly = useEditorReadOnly(editor)
  const doc = useSyncExternalStore(editor.subscribe, () => editor.state.doc)
  const page = useSyncExternalStore(editor.subscribe, () => editor.state.page)
  const targetFrames = (frames && frames.length ? frames : [frame]).map(item => doc.nodes[item.id] ?? item)
  const frameGrids = (node: DesignNode) => node.layoutGrids ?? (node.layoutGrid ? [node.layoutGrid] : [])
  const firstGrids = frameGrids(targetFrames[0])
  const firstSignature = targetFrames.length > 1 ? JSON.stringify(firstGrids) : ''
  const mixed = targetFrames.length > 1 && targetFrames.some(item => JSON.stringify(frameGrids(item)) !== firstSignature)
  const grids = mixed ? [] : firstGrids
  const parents = editor.parentMap(doc)
  const protectedScope = createProtectedNodeScope(doc, parents)
  const checkedIds = [...new Set([...targetFrames.map(item => item.id), ...ids])]
  const editingDisabled =
    readOnly ||
    editor.readOnly ||
    isProtectedPage(doc, page) ||
    checkedIds.some(
      id =>
        isEffectivelyLocked(doc, id, parents) ||
        protectedNodeReason(doc, id, protectedScope) !== null,
    )
  const units = propertyUnits(doc, frame.id, parents)
  const savedLinearRef = useRef<Map<number, LinearGridPreset>>(new Map())
  const savedLinearOwnerRef = useRef('')
  const selectionKey = `${editor.sessionGeneration}:${targetFrames.map(item => item.id).join(',')}`
  if (savedLinearOwnerRef.current !== selectionKey) {
    savedLinearOwnerRef.current = selectionKey
    savedLinearRef.current.clear()
  }
  const [active, setActive] = useState<{ index: number; trigger: HTMLButtonElement } | null>(null)
  const [pendingOpenIndex, setPendingOpenIndex] = useState<number | null>(null)
  const rowTriggersRef = useRef<Map<number, HTMLButtonElement>>(new Map())
  const popover = useRef<HTMLDivElement>(null)
  const popoverId = useId()
  const grid = active ? grids[active.index] : undefined
  const hasGrid = !!grid
  const close = (restoreFocus: boolean) => {
    if (!commitPendingEdits(editor)) return
    setActive(null)
    if (restoreFocus) active?.trigger.focus({ preventScroll: true })
  }
  useLayoutEffect(() => {
    setPendingOpenIndex(null)
  }, [selectionKey])
  useLayoutEffect(() => {
    if (pendingOpenIndex === null) return
    const trigger = rowTriggersRef.current.get(pendingOpenIndex)
    if (trigger && grids[pendingOpenIndex]) {
      setActive({ index: pendingOpenIndex, trigger })
      setPendingOpenIndex(null)
    } else if (pendingOpenIndex >= grids.length) {
      setPendingOpenIndex(null)
    }
  }, [pendingOpenIndex, grids.length, selectionKey])
  useLayoutEffect(() => {
    if (active && !hasGrid) {
      setActive(null)
      return
    }
    const panel = popover.current
    if (!active || !panel) return
    const { trigger } = active
    const place = () => {
      const rect = trigger.getBoundingClientRect()
      const host = trigger.closest('.properties-workspace')?.getBoundingClientRect()
      const { scale, toCss, toSizeCss } = inspectorPopoverScale(panel)
      const gap = 8
      const rightLimit = Math.min(rect.left, host?.left ?? rect.left) - gap
      const available = Math.max(120, rightLimit - gap)
      panel.style.maxWidth = `${toSizeCss(available)}px`
      // The popover reaches across the canvas bottom, so it must end above the
      // floating toolbar and the zoom pill there, and above the window edge,
      // instead of running flush into them (#4719). Longer content scrolls.
      const chrome = ['.canvas-workspace > .floating-toolbar', '.canvas-workspace .canvas-controls']
        .flatMap(selector => [...document.querySelectorAll<HTMLElement>(selector)])
        .filter(element => element.getClientRects().length)
        .map(element => element.getBoundingClientRect().top)
      const bottomLimit = Math.min(window.innerHeight - gap, ...(chrome.length ? [Math.min(...chrome) - gap] : []))
      panel.style.maxHeight = `${toSizeCss(Math.max(160, bottomLimit - gap))}px`
      const visualWidth = panel.offsetWidth * scale
      const visualHeight = panel.offsetHeight * scale
      panel.style.left = `${toCss(Math.max(gap, rightLimit - visualWidth))}px`
      panel.style.top = `${toCss(Math.max(gap, Math.min(rect.top, bottomLimit - visualHeight)))}px`
    }
    const outside = (event: PointerEvent) => {
      const target = event.target
      if (!(target instanceof Element) || panel.contains(target) || trigger.contains(target)) return
      // ColorInput, MenuSelect, and context menus mount under document.body.
      // Treat those overlays as part of this settings panel instead of closing it on click.
      if (target.closest('.property-color-popover, .editable-context-menu, .canvas-context-menu, .menu-select-menu, .app-select-menu')) return
      if (hasCanvasColorPicker(editor) && target.closest('[data-testid="canvas"]')) return
      if (commitPendingEdits(editor)) setActive(null)
    }
    const escape = (event: KeyboardEvent) => {
      if (shouldYieldInspectorPopoverEscape(event, { editor, panel })) return
      event.preventDefault()
      event.stopPropagation()
      close(true)
    }
    place()
    panel.focus({ preventScroll: true })
    document.addEventListener('pointerdown', outside, true)
    document.addEventListener('keydown', escape)
    const blur = () => close(false)
    window.addEventListener('blur', blur)
    window.addEventListener('resize', place)
    window.addEventListener('scroll', place, true)
    return () => {
      document.removeEventListener('pointerdown', outside, true)
      document.removeEventListener('keydown', escape)
      window.removeEventListener('blur', blur)
      window.removeEventListener('resize', place)
      window.removeEventListener('scroll', place, true)
    }
  }, [active, editor, hasGrid])
  const edit = (transform: (current: LayoutGrid[], target: DesignNode) => LayoutGrid[], label: string) => {
    if (editingDisabled) return
    return editor.updateProperties(ids, target => {
      if (target.kind !== 'frame') return
      const styleEdit = beginSharedStyleEdit(target)
      const current = target.layoutGrids ?? (target.layoutGrid ? [target.layoutGrid] : [])
      const next = transform(current, target)
      delete target.layoutGrid
      if (next.length === 1 && next[0].alignment === undefined) {
        target.layoutGrid = next[0]
        delete target.layoutGrids
      } else if (next.length) target.layoutGrids = next
      else delete target.layoutGrids
      pruneInvalidIndexedBindings(target)
      detachEditedSharedStyles(target, styleEdit)
    }, label)
  }
  const update = (index: number, patch: Partial<LayoutGrid>, clearFields?: readonly LayoutGridBindingField[]) =>
    edit((current, target) => {
      const prev = current[index]
      if (prev) clearLayoutGridEditBindings(target, index, prev, patch, clearFields)
      return current.map((value, i) => i === index ? { ...value, ...patch } : value)
    }, '修改布局网格')
  const changeAxis = (index: number, currentGrid: LayoutGrid, axis: LayoutGrid['axis']) => {
    if (axis === 'uniform') {
      if (currentGrid.axis !== 'uniform') {
        savedLinearRef.current.set(index, {
          count: currentGrid.count,
          gutter: currentGrid.gutter,
          margin: currentGrid.margin,
          alignment: currentGrid.alignment ?? 'stretch',
          sectionSize: currentGrid.sectionSize,
        })
      }
      // Uniform grids need a fixed square block size and never stretch across
      // unequal axes; initializing alignment + sectionSize + zero gutter/count keeps crisp square grid lines.
      update(index, {
        axis,
        alignment: currentGrid.alignment === 'stretch' ? 'start' : (currentGrid.alignment ?? 'start'),
        sectionSize: currentGrid.sectionSize ?? DEFAULT_UNIFORM_SECTION_SIZE,
        count: 0,
        gutter: 0,
      })
      return
    }
    if (currentGrid.axis === 'uniform') {
      const saved = savedLinearRef.current.get(index)
      if (saved && (saved.count > 0 || saved.gutter > 0 || saved.alignment === 'stretch')) {
        const restoredAlignment = saved.alignment ?? 'stretch'
        update(index, {
          axis,
          count: saved.count,
          gutter: saved.gutter,
          margin: saved.margin,
          alignment: restoredAlignment,
          sectionSize: restoredAlignment === 'stretch' ? undefined : saved.sectionSize,
        })
        return
      }
      update(index, {
        axis,
        count: currentGrid.count > 0 ? currentGrid.count : DEFAULT_LINEAR_COUNT,
        gutter: currentGrid.gutter > 0 ? currentGrid.gutter : DEFAULT_LINEAR_GUTTER,
        alignment: 'stretch',
        sectionSize: undefined,
      })
      return
    }
    update(index, { axis })
  }
  const remove = (index: number) => {
    const nextSaved = new Map<number, LinearGridPreset>()
    for (const [savedIndex, preset] of savedLinearRef.current.entries()) {
      if (savedIndex < index) nextSaved.set(savedIndex, preset)
      else if (savedIndex > index) nextSaved.set(savedIndex - 1, preset)
    }
    savedLinearRef.current = nextSaved
    setActive(current => !current ? null : current.index === index ? null : current.index > index ? { ...current, index: current.index - 1 } : current)
    edit((current, target) => {
      if (index < 0 || index >= current.length) return current
      remapLayoutGridBindings(target, at => at === index ? undefined : at > index ? at - 1 : at)
      return current.filter((_, i) => i !== index)
    }, '移除布局网格')
  }
  const addLabel = tr(compact ? '添加布局辅助线' : '添加布局网格')
  const add = <button type="button" aria-label={addLabel} title={addLabel} disabled={editingDisabled || targetFrames.every(item => frameGrids(item).length >= MAX_LAYOUT_GRIDS)}
    onClick={() => {
      const nextIndex = compact && !mixed && grids.length < MAX_LAYOUT_GRIDS ? grids.length : null
      const result = edit(current => current.length < MAX_LAYOUT_GRIDS ? [...current, defaultLayoutGrid()] : current, '添加布局网格')
      if (nextIndex !== null && result?.status === 'committed') setPendingOpenIndex(nextIndex)
    }}><Plus size={16} /></button>
  const targetIds = targetFrames.map(item => item.id)
  const fields = (value: LayoutGrid, index: number, showAxisSelect = true) => <GridFields grid={value}
    update={(patch, clearFields) => update(index, patch, clearFields)}
    onAxisChange={axis => changeAxis(index, value, axis)}
    unitScale={value.axis === 'row' ? units.y : units.x}
    editor={editor} nodeId={frame.id} nodeIds={targetIds} index={index} showAxisSelect={showAxisSelect} />
  if (!compact) return <div className="layout-grid-list">
    <h4 id="layout-grid-settings" tabIndex={-1}>{tr('布局网格')} {add}</h4>
    {grids.map((value, index) => <fieldset key={index} className="layout-grid-editor" data-testid="layout-grid-editor" disabled={editingDisabled}>
      <legend>{tr('布局网格')} {index + 1}</legend>
      <label className="check-row"><input type="checkbox" aria-label={tr('显示布局网格')}
        checked={value.visible} onChange={event => update(index, { visible: event.target.checked })} />{tr('显示网格')}</label>
      {fields(value, index)}
      <button type="button" onClick={() => remove(index)}>{tr('移除网格')}</button>
    </fieldset>)}
  </div>

  const settings = tr('布局辅助线设置')
  const formatter = getNumberFormat(locale === 'en' ? 'en' : 'zh-CN', { maximumFractionDigits: 2 })
  return <section className="layout-guide-section">
    <h3 id="layout-grid-settings" tabIndex={-1}>{tr('布局辅助线')}<span className="inspector-heading-actions"><FigmaSharedStylePicker editor={editor} nodes={targetFrames} field="layoutGrids" showBadge={targetFrames.length > 1} />{add}</span></h3>
    {targetFrames.length === 1 && <FigmaLinkedStyleBadge editor={editor} node={frame} field="layoutGrids" />}
    {mixed && <p className="figma-type-mixed" data-testid="layout-guide-mixed">{tr('混合')}</p>}
    {grids.map((value, index) => {
      const Icon = value.axis === 'column' ? Columns3 : value.axis === 'row' ? Rows3 : Grid3X3
      const type = tr(value.axis === 'column' ? '列' : value.axis === 'row' ? '行' : '网格')
      const count = value.axis === 'uniform' || !value.count ? '' : `${value.count} `
      const summary = value.axis === 'uniform' && value.sectionSize !== undefined
        ? `${type} ${formatter.format(value.sectionSize)}px`
        : `${count}${count && locale === 'en' ? type.toLowerCase() : type}${value.sectionSize === undefined ? '' : ` (${formatter.format(value.sectionSize)}px)`}`
      return <div key={index} className="layout-guide-row">
        <button
          ref={el => { if (el) rowTriggersRef.current.set(index, el); else rowTriggersRef.current.delete(index) }}
          type="button" className="layout-guide-trigger" aria-label={`${settings} · ${summary}`} aria-haspopup="dialog"
          aria-expanded={active?.index === index} aria-controls={active?.index === index ? popoverId : undefined}
          onClick={event => {
            if (active?.index === index) close(true)
            else if (commitPendingEdits(editor)) setActive({ index, trigger: event.currentTarget })
          }}>
          <Icon size={16} />
          <span title={summary}>{summary}</span>
          <ChevronDown size={12} className="layout-guide-trigger-chevron" aria-hidden="true" />
        </button>
        <button type="button" aria-label={`${tr('显示布局网格')} · ${summary}`} aria-pressed={value.visible}
          disabled={editingDisabled} onClick={() => update(index, { visible: !value.visible })}>{value.visible ? <Eye size={14} /> : <EyeOff size={14} />}</button>
        <button type="button" title={tr('移除网格')} aria-label={`${tr('移除网格')} · ${summary}`}
          disabled={editingDisabled} onClick={() => remove(index)}><Minus size={16} /></button>
      </div>
    })}
    {active && grid && <div ref={popover} id={popoverId} role="dialog" tabIndex={-1}
      aria-label={settings} className="layout-guide-popover"
      onKeyDown={event => {
        if (shouldYieldInspectorPopoverEscape(event.nativeEvent, { editor, panel: popover.current })) return
        event.preventDefault(); event.stopPropagation(); close(true)
      }}>
      <div className="layout-guide-popover-heading">
        <MenuSelect
          className="layout-guide-axis-select"
          label={tr('网格方向')}
          disabled={editingDisabled}
          value={grid.axis}
          options={layoutGridAxisOptions(tr, true)}
          onChange={axis => {
            if (axis === grid.axis) return
            changeAxis(active.index, grid, axis)
          }}
        />
        <button type="button" aria-label={tr('关闭')} onClick={() => close(true)}><X size={14} /></button>
      </div>
      <fieldset className="layout-grid-editor" data-testid="layout-grid-editor" disabled={editingDisabled}>{fields(grid, active.index, false)}</fieldset>
    </div>}
  </section>
}
