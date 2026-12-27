import { NumericDraftControl } from './NumericDraftControl'
import { useEditorReadOnly } from './editor-selectors'
import { useEffect, useId, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { Editor } from './engine'
import { useInterfacePreferences } from './interface-preference'
import { pxToRulerUnit, rulerUnitToPx, useRulerUnit } from './ruler-units'
import { dismissModalBackdrop, modalKeyDown, useModalOwnership } from './modal-keyboard'
import { ColorSwatchPicker } from './ColorInput'
import { opaqueHexColor } from './color-field'
import type { DesignDocument } from './model'
import { commitPendingEdits } from './pending-edits'
import { createProtectedNodeScope, isProtectedPage, protectedNodeReason } from './protected-node'
import {
  bindSketchGridDialog, layoutColumnWidth, setSketchGridDefault, sketchGridDefaults, sketchGridFor, sketchGridMap,
  sketchGridTarget, validSketchLayout, validSquareGrid, writeSketchGrid, type SketchGridDialog, type SketchLayoutGrid,
} from './sketch-canvas-grids'
import './sketch-grid-settings.css'

type OwnedDialog = SketchGridDialog & { document: DesignDocument; session: number }

export function SketchGridSettingsDialog({ editor, available }: { editor: Editor; available: boolean }) {
  const [active, setActive] = useState<OwnedDialog>()
  useEffect(() => {
    if (!available) { setActive(undefined); return }
    return bindSketchGridDialog(editor, request => {
      const doc = editor.state.doc
      if (editor.readOnly || isProtectedPage(doc, request.target.pageId) ||
          editor.state.busy || editor.interactionActive || !commitPendingEdits(editor)) return
      const targetIds = request.target.frameIds ?? (request.target.frame ? [request.target.frame.id] : [])
      if (targetIds.length) {
        const protectedScope = createProtectedNodeScope(doc, editor.parentMap(doc))
        if (targetIds.some(id => protectedNodeReason(doc, id, protectedScope) !== null)) return
      }
      setActive({ ...request, document: editor.state.doc, session: editor.sessionGeneration })
    })
  }, [editor, available])
  return available && active && <GridSettings key={`${active.session}:${active.target.frameIds?.join(',') ?? active.target.id}:${active.kind}`}
    editor={editor} active={active} close={() => setActive(undefined)} />
}

function asDraft(active: OwnedDialog) {
  const defaults = sketchGridDefaults()
  const existing = sketchGridFor(sketchGridMap(active.document), active.target.id)
  const frame = active.target.frame
  const grids = frame?.layoutGrids ?? (frame?.layoutGrid ? [frame.layoutGrid] : [])
  const uniform = grids.find(grid => grid.axis === 'uniform')
  const column = grids.find(grid => grid.axis === 'column')
  const row = grids.find(grid => grid.axis === 'row')
  const square = existing.square ?? (uniform && frame ? {
    ...defaults.square,
    blockSize: Math.max(1, Math.min(1024, uniform.sectionSize ?? (frame.width - uniform.margin * 2) / Math.max(1, uniform.count))),
  } : defaults.square)
  let layout = existing.layout ?? defaults.layout
  if (frame && !existing.layout && (column || row)) {
    let width = column?.sectionSize === undefined ? frame.width - (column?.margin ?? 0) * 2
      : Math.max(1, column.count) * column.sectionSize + Math.max(0, column.count - 1) * column.gutter
    if (width <= 0) width = frame.width
    const migrated = {
      ...defaults.layout, columnsEnabled: !!column?.visible, rowsEnabled: !!row?.visible,
      totalWidth: width, offset: column?.margin ?? 0, columns: column?.count || defaults.layout.columns,
      gutterWidth: column?.gutter ?? 0, outsideGutter: false,
      rowHeight: Math.max(1, row?.sectionSize ?? (row ? (frame.height - 2 * row.margin - Math.max(0, row.count - 1) * row.gutter) / Math.max(1, row.count) : defaults.layout.rowHeight)),
      gutterHeight: row?.gutter ?? defaults.layout.gutterHeight,
      light: column?.color ?? row?.color ?? defaults.layout.light,
      dark: column?.color ?? row?.color ?? defaults.layout.dark,
    }
    if (validSketchLayout(migrated)) layout = migrated
  }
  if (!existing.layout && !column && !row && frame && frame.width < layout.totalWidth) {
    const totalWidth = Math.max(frame.width, 1)
    layout = { ...layout, totalWidth, gutterWidth: Math.min(layout.gutterWidth, totalWidth / (layout.columns * 2)) }
  }
  return { square, layout }
}

type GridDraftKey =
  | 'blockSize' | 'thickEvery' | 'totalWidth' | 'offset' | 'columns'
  | 'gutterWidth' | 'columnWidth' | 'rowHeight' | 'gutterHeight'

const gridNumber = (value: number) => Number.isFinite(value) ? String(Number(value.toFixed(4))) : ''
const layoutUsesRowMultiplier = (value: SketchLayoutGrid) => value.gutterHeight > 0
const rowHeightDraftValue = (value: SketchLayoutGrid) =>
  gridNumber(layoutUsesRowMultiplier(value) ? value.rowHeight / value.gutterHeight : value.rowHeight)

function GridSettings({ editor, active, close }: { editor: Editor; active: OwnedDialog; close: () => void }) {
  const { locale } = useInterfacePreferences()
  const rulerUnit = useRulerUnit()
  const en = locale === 'en'
  const t = (zh: string, english: string) => en ? english : zh
  const initial = asDraft(active)
  const [square, setSquare] = useState(initial.square)
  const [layout, setLayout] = useState(initial.layout)
  const [drafts, setDrafts] = useState<Record<GridDraftKey, string>>(() => ({
    blockSize: gridNumber(pxToRulerUnit(initial.square.blockSize, rulerUnit)),
    thickEvery: String(initial.square.thickEvery),
    totalWidth: gridNumber(initial.layout.totalWidth),
    offset: gridNumber(initial.layout.offset),
    columns: String(initial.layout.columns),
    gutterWidth: gridNumber(initial.layout.gutterWidth),
    columnWidth: gridNumber(layoutColumnWidth(initial.layout)),
    rowHeight: rowHeightDraftValue(initial.layout),
    gutterHeight: gridNumber(initial.layout.gutterHeight),
  }))
  const [draftErrors, setDraftErrors] = useState<Partial<Record<GridDraftKey, boolean>>>({})
  const [centerEachFrame, setCenterEachFrame] = useState(false)
  const [saveAsDefault, setSaveAsDefault] = useState(false)
  const [message, setMessage] = useState('')
  const dialog = useRef<HTMLDivElement>(null)
  const first = useRef<HTMLInputElement>(null)
  const closeButton = useRef<HTMLButtonElement>(null)
  const id = useId()
  const isSquare = active.kind === 'square'
  useModalOwnership(dialog, isSquare ? first : closeButton, active.opener)
  const title = isSquare ? t('网格设置', 'Grid settings') : t('布局设置', 'Layout settings')
  const hasDraftError = Object.values(draftErrors).some(Boolean)
  const valid = (isSquare ? validSquareGrid(square) : validSketchLayout(layout)) && !hasDraftError
  const target = active.target
  const readOnly = useEditorReadOnly(editor)
  const pointerDismissed = useRef(false)
  const blocked = () => editor.readOnly || editor.state.busy || editor.interactionActive ||
    editor.sessionGeneration !== active.session || editor.state.doc !== active.document ||
    editor.state.page !== target.pageId || isProtectedPage(editor.state.doc,target.pageId)
  const clearDraftError = (key: GridDraftKey) => {
    setDraftErrors(prev => {
      if (!prev[key]) return prev
      const next = { ...prev }
      delete next[key]
      return next
    })
  }
  const update = (patch: Partial<SketchLayoutGrid>) => {
    const next = { ...layout, ...patch }
    setLayout(next)
    setDrafts(prev => ({
      ...prev,
      ...('totalWidth' in patch ? { totalWidth: gridNumber(next.totalWidth) } : {}),
      ...('offset' in patch ? { offset: gridNumber(next.offset) } : {}),
      ...('columns' in patch ? { columns: String(next.columns) } : {}),
      ...('gutterWidth' in patch ? { gutterWidth: gridNumber(next.gutterWidth) } : {}),
      ...('rowHeight' in patch || 'gutterHeight' in patch ? { rowHeight: rowHeightDraftValue(next) } : {}),
      ...('gutterHeight' in patch ? { gutterHeight: gridNumber(next.gutterHeight) } : {}),
      ...(('totalWidth' in patch || 'columns' in patch || 'gutterWidth' in patch || 'outsideGutter' in patch)
        ? { columnWidth: gridNumber(layoutColumnWidth(next)) }
        : {}),
    }))
  }
  const currentDraftValue = (key: GridDraftKey): string => {
    switch (key) {
      case 'blockSize': return gridNumber(pxToRulerUnit(square.blockSize, rulerUnit))
      case 'thickEvery': return String(square.thickEvery)
      case 'totalWidth': return gridNumber(layout.totalWidth)
      case 'offset': return gridNumber(layout.offset)
      case 'columns': return String(layout.columns)
      case 'gutterWidth': return gridNumber(layout.gutterWidth)
      case 'columnWidth': return gridNumber(layoutColumnWidth(layout))
      case 'rowHeight': return rowHeightDraftValue(layout)
      case 'gutterHeight': return gridNumber(layout.gutterHeight)
    }
  }
  const resolveField = (key: GridDraftKey, raw: string, baseSquare: typeof square, baseLayout: typeof layout):
    { square: typeof square; layout: typeof layout } | null => {
    const trimmed = raw.trim()
    const value = trimmed === '' ? NaN : Number(trimmed)
    const integer = key === 'thickEvery' || key === 'columns'
    if (!Number.isFinite(value) || (integer && !Number.isInteger(value))) return null
    let nextSquare = baseSquare
    let nextLayout = baseLayout
    switch (key) {
      case 'blockSize': {
        nextSquare = { ...baseSquare, blockSize: rulerUnitToPx(value, rulerUnit) }
        if (!validSquareGrid(nextSquare)) return null
        break
      }
      case 'thickEvery': {
        nextSquare = { ...baseSquare, thickEvery: value }
        if (!validSquareGrid(nextSquare)) return null
        break
      }
      case 'totalWidth': {
        nextLayout = { ...baseLayout, totalWidth: value }
        if (!validSketchLayout(nextLayout)) return null
        break
      }
      case 'offset': {
        nextLayout = { ...baseLayout, offset: value }
        if (!validSketchLayout(nextLayout)) return null
        break
      }
      case 'columns': {
        nextLayout = { ...baseLayout, columns: value }
        if (!validSketchLayout(nextLayout)) return null
        break
      }
      case 'gutterWidth': {
        nextLayout = { ...baseLayout, gutterWidth: value }
        if (!validSketchLayout(nextLayout)) return null
        break
      }
      case 'columnWidth': {
        if (!(value >= 0.01 && value <= 1e6)) return null
        const totalWidth = value * baseLayout.columns + baseLayout.gutterWidth * (baseLayout.columns - Number(!baseLayout.outsideGutter))
        nextLayout = { ...baseLayout, totalWidth }
        if (!validSketchLayout(nextLayout)) return null
        break
      }
      case 'rowHeight': {
        if (!(value > 0)) return null
        const rowHeightPx = layoutUsesRowMultiplier(baseLayout) ? value * baseLayout.gutterHeight : value
        nextLayout = { ...baseLayout, rowHeight: rowHeightPx }
        if (!validSketchLayout(nextLayout)) return null
        break
      }
      case 'gutterHeight': {
        const nextRowHeight = baseLayout.gutterHeight > 0 && value > 0
          ? (baseLayout.rowHeight / baseLayout.gutterHeight) * value
          : baseLayout.rowHeight
        nextLayout = { ...baseLayout, gutterHeight: value, rowHeight: nextRowHeight }
        if (!validSketchLayout(nextLayout)) return null
        break
      }
    }
    return { square: nextSquare, layout: nextLayout }
  }
  const refreshDrafts = (nextSquare: typeof square, nextLayout: typeof layout) => {
    setDrafts({
      blockSize: gridNumber(pxToRulerUnit(nextSquare.blockSize, rulerUnit)),
      thickEvery: String(nextSquare.thickEvery),
      totalWidth: gridNumber(nextLayout.totalWidth),
      offset: gridNumber(nextLayout.offset),
      columns: String(nextLayout.columns),
      gutterWidth: gridNumber(nextLayout.gutterWidth),
      columnWidth: gridNumber(layoutColumnWidth(nextLayout)),
      rowHeight: rowHeightDraftValue(nextLayout),
      gutterHeight: gridNumber(nextLayout.gutterHeight),
    })
  }
  const commitField = (key: GridDraftKey, raw: string): { square: typeof square; layout: typeof layout } | null => {
    const committed = resolveField(key, raw, square, layout)
    if (!committed) {
      setDraftErrors(prev => ({ ...prev, [key]: true }))
      return null
    }
    setSquare(committed.square)
    setLayout(committed.layout)
    if (key === 'offset') setCenterEachFrame(false)
    setDrafts(prev => {
      const next = { ...prev }
      switch (key) {
        case 'blockSize': next.blockSize = gridNumber(pxToRulerUnit(committed.square.blockSize, rulerUnit)); break
        case 'thickEvery': next.thickEvery = String(committed.square.thickEvery); break
        case 'totalWidth': next.totalWidth = gridNumber(committed.layout.totalWidth); next.columnWidth = gridNumber(layoutColumnWidth(committed.layout)); break
        case 'offset': next.offset = gridNumber(committed.layout.offset); break
        case 'columns': next.columns = String(committed.layout.columns); next.columnWidth = gridNumber(layoutColumnWidth(committed.layout)); break
        case 'gutterWidth': next.gutterWidth = gridNumber(committed.layout.gutterWidth); next.columnWidth = gridNumber(layoutColumnWidth(committed.layout)); break
        case 'columnWidth': next.columnWidth = gridNumber(layoutColumnWidth(committed.layout)); next.totalWidth = gridNumber(committed.layout.totalWidth); break
        case 'rowHeight': next.rowHeight = rowHeightDraftValue(committed.layout); break
        case 'gutterHeight':
          next.gutterHeight = gridNumber(committed.layout.gutterHeight)
          next.rowHeight = rowHeightDraftValue(committed.layout)
          break
      }
      return next
    })
    clearDraftError(key)
    setMessage('')
    return committed
  }
  const commitPendingDrafts = (): { square: typeof square; layout: typeof layout } | null => {
    let nextSquare = square
    let nextLayout = layout
    const keys: GridDraftKey[] = [
      'blockSize', 'thickEvery', 'totalWidth', 'offset', 'columns',
      'gutterWidth', 'columnWidth', 'gutterHeight', 'rowHeight',
    ]
    for (const key of keys) {
      if (drafts[key] === currentDraftValue(key)) continue
      const committed = resolveField(key, drafts[key], nextSquare, nextLayout)
      if (!committed) {
        setDraftErrors(prev => ({ ...prev, [key]: true }))
        return null
      }
      nextSquare = committed.square
      nextLayout = committed.layout
    }
    setSquare(nextSquare)
    setLayout(nextLayout)
    refreshDrafts(nextSquare, nextLayout)
    setDraftErrors({})
    setMessage('')
    return { square: nextSquare, layout: nextLayout }
  }
  const save = (
    nextSquare = square,
    nextLayout = layout,
    allowedError?: GridDraftKey | 'all',
    centerFrames = centerEachFrame,
  ) => {
    if (!(isSquare ? validSquareGrid(nextSquare) : validSketchLayout(nextLayout))) return
    if (allowedError !== 'all' && Object.entries(draftErrors).some(([key, flagged]) => flagged && key !== allowedError)) return
    const doc = editor.state.doc
    const targetIds = target.frameIds ?? [target.id]
    const protectedScope = createProtectedNodeScope(doc, editor.parentMap(doc))
    if (editor.readOnly || isProtectedPage(doc, target.pageId) ||
        targetIds.some(targetId => targetId !== target.pageId && protectedNodeReason(doc, targetId, protectedScope) !== null)) {
      setMessage(t('无法保存网格设置。', 'The grid settings could not be saved.'))
      return
    }
    const latest = sketchGridTarget(editor)
    const latestIds = latest?.frameIds ?? (latest ? [latest.id] : [])
    const sameTarget = !!latest && latest.pageId === target.pageId && latestIds.length === targetIds.length &&
      targetIds.every(id => latestIds.includes(id))
    if (editor.sessionGeneration !== active.session || doc !== active.document ||
        !sameTarget || editor.state.busy || editor.interactionActive) {
      setMessage(t('目标已更改。请关闭后重新打开设置。', 'The target changed. Close and reopen settings.'))
      return
    }
    const perFrameLayouts = !isSquare && centerFrames && target.frameIds && target.frameIds.length > 1
      ? new Map(targetIds.map(frameId => {
          const frameNode = doc.nodes[frameId]
          const centered = frameNode?.kind === 'frame'
            ? { ...nextLayout, offset: (frameNode.width - nextLayout.totalWidth) / 2 }
            : nextLayout
          return [frameId, centered] as const
        }))
      : null
    if (perFrameLayouts && [...perFrameLayouts.values()].some(entry => !validSketchLayout(entry))) {
      setMessage(t('无法保存网格设置。', 'The grid settings could not be saved.'))
      return
    }
    const result = editor.change(title, draft => {
      for (const id of targetIds) {
        if (isSquare) writeSketchGrid(draft, id, 'square', nextSquare)
        else writeSketchGrid(draft, id, 'layout', perFrameLayouts?.get(id) ?? nextLayout)
      }
    })
    if (result.status !== 'committed' && result.status !== 'unchanged') {
      setMessage(t('无法保存网格设置。', 'The grid settings could not be saved.'))
      return
    }
    if (saveAsDefault) {
      try {
        if (isSquare) setSketchGridDefault('square', nextSquare)
        else setSketchGridDefault('layout', nextLayout)
      } catch {
        setMessage(t('无法保存默认设置。', 'The default settings could not be saved.'))
        return
      }
    }
    if (isSquare) editor.set({ grid: true })
    else editor.set({ showAuthoredLayout: true })
    close()
  }
  const center = () => {
    if (readOnly || blocked()) return
    const committed = commitPendingDrafts()
    if (!committed) return
    const activeSquare = committed.square
    const activeLayout = committed.layout
    const frameWidth = target.frame?.width
    if (target.frameIds && target.frameIds.length > 1) {
      setCenterEachFrame(true)
      if (frameWidth !== undefined) {
        const next = { ...activeLayout, offset: (frameWidth - activeLayout.totalWidth) / 2 }
        setLayout(next)
        refreshDrafts(activeSquare, next)
      }
      return
    }
    setCenterEachFrame(false)
    if (frameWidth !== undefined) {
      const next = { ...activeLayout, offset: (frameWidth - activeLayout.totalWidth) / 2 }
      setLayout(next)
      refreshDrafts(activeSquare, next)
    } else {
      const width = document.querySelector<HTMLElement>('[data-testid="canvas"]')?.clientWidth
      const view = editor.effectiveView()
      if (width) {
        const next = { ...activeLayout, offset: (width / 2 - view.x) / view.zoom - activeLayout.totalWidth / 2 }
        setLayout(next)
        refreshDrafts(activeSquare, next)
      }
    }
  }
  const inputDraftProps = (key: GridDraftKey, focus = false) => ({
    ref: focus ? first : undefined,
    value: drafts[key],
    onValue: (value: string) => {
      setDrafts(prev => ({ ...prev, [key]: value }))
      if (key === 'offset') setCenterEachFrame(false)
      clearDraftError(key)
      setMessage('')
    },
    onBlur: (event: { currentTarget: HTMLInputElement }) => { commitField(key, event.currentTarget.value) },
    onKeyDown: (event: {
      key: string
      nativeEvent: { isComposing: boolean; keyCode: number }
      preventDefault: () => void
      currentTarget: HTMLInputElement
    }) => {
      if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
      if (event.key !== 'Enter') return
      event.preventDefault()
      const committed = commitField(key, event.currentTarget.value)
      if (committed) save(committed.square, committed.layout, key, key === 'offset' ? false : centerEachFrame)
    },
  })
  const number = (key: GridDraftKey, name: string, label: string, min: number, max: number,
    integer = false, focus = false, unitSuffix?: string) =>
    <label className="sketch-grid-field"><span>{label}</span>
      <span className="sketch-grid-field-input">
        <NumericDraftControl disabled={readOnly} name={name} {...inputDraftProps(key, focus)}
          min={min} max={max} step={integer ? 1 : 0.01} />
        {unitSuffix && <span className="sketch-grid-unit">{unitSuffix}</span>}
      </span>
    </label>
  const check = (label: string, checked: boolean, onChange: (value: boolean) => void) =>
    <label className="sketch-grid-check"><input type="checkbox" disabled={readOnly} checked={checked} onChange={event => { if (!readOnly) onChange(event.target.checked) }} />{label}</label>
  const toggleSwitch = (label: string, checked: boolean, onChange: (value: boolean) => void, testId?: string) =>
    <label className="sketch-grid-switch">
      <input
        type="checkbox"
        role="switch"
        data-testid={testId}
        disabled={readOnly}
        checked={checked}
        onChange={event => { if (!readOnly) onChange(event.target.checked) }}
      />
      <span>{label}</span>
    </label>
  const field = (key: 'totalWidth' | 'offset' | 'columns' | 'gutterWidth' | 'rowHeight' | 'gutterHeight',
    label: string, min: number, max: number, integer = false, unitSuffix?: string) =>
    number(key, key, label, min, max, integer, false, unitSuffix)
  const palette = isSquare ? square : layout
  const usesRowMultiplier = layoutUsesRowMultiplier(layout)
  return createPortal(<div className="sketch-grid-backdrop" onPointerDown={event => dismissModalBackdrop(event,close,pointerDismissed)}>
    <div ref={dialog} role="dialog" aria-modal="true" aria-labelledby={id} tabIndex={-1}
      className="sketch-grid-dialog" data-testid={isSquare ? 'sketch-grid-settings' : 'sketch-layout-settings'}
      onKeyDown={event => modalKeyDown(event, close)}>
      <header><h2 id={id}>{title}</h2><button type="button" ref={closeButton} aria-label={t('关闭', 'Close')} onClick={close}>×</button></header>
      <p className="sketch-grid-target">{target.frameIds && target.frameIds.length > 1
        ? t(`${target.frameIds.length} 个画框`, `${target.frameIds.length} frames`)
        : target.frame?.name ?? active.document.pages.find(page => page.id === target.pageId)?.name}</p>
      {isSquare ? <section className="sketch-grid-section">
        <div className="sketch-grid-fields">
          {number('blockSize', 'blockSize', t(`网格块尺寸 (${rulerUnit})`, `Grid block size (${rulerUnit})`),
            pxToRulerUnit(1, rulerUnit), pxToRulerUnit(1024, rulerUnit), false, true)}
          {number('thickEvery', 'thickEvery', t('粗线间隔（格）', 'Thick lines every (blocks)'), 1, 64, true)}
        </div>
      </section> : <>
        <section className="sketch-grid-section">
          <div className="sketch-grid-section-head">
            {toggleSwitch(t('列', 'Columns'), layout.columnsEnabled, columnsEnabled => update({ columnsEnabled }), 'sketch-layout-columns-switch')}
          </div>
          <div className="sketch-grid-fields">
            {field('totalWidth', t('总宽度', 'Total width'), 1, 1e6, false, 'px')}
            {field('offset', t('偏移', 'Offset'), -1e7, 1e7, false, 'px')}
            <button type="button" disabled={readOnly} onClick={center}>{t('居中', 'Center')}</button>
            {field('columns', t('列数', 'Number of columns'), 1, 64, true)}
            {field('gutterWidth', t('槽宽', 'Gutter width'), 0, 1e5, false, 'px')}
            {number('columnWidth', 'columnWidth', t('列宽', 'Column width'), .01, 1e6, false, false, 'px')}
            {check(t('外侧槽宽', 'Gutter on outside'), layout.outsideGutter, outsideGutter => update({ outsideGutter }))}
          </div>
        </section>
        <section className="sketch-grid-section" data-testid="sketch-layout-rows-section">
          <div className="sketch-grid-section-head">
            {toggleSwitch(t('行', 'Rows'), layout.rowsEnabled, rowsEnabled => update({ rowsEnabled }), 'sketch-layout-rows-switch')}
          </div>
          <div className="sketch-grid-fields sketch-grid-rows-fields">
            {field('gutterHeight', t('间距高度', 'Gutter height'), 0, 1e5, false, 'px')}
            <label className="sketch-grid-field">
              <span>{t('行高', 'Row height')}</span>
              <span className="sketch-grid-field-input">
                <NumericDraftControl
                  disabled={readOnly}
                  name="rowHeight"
                  {...inputDraftProps('rowHeight', false)}
                  min={usesRowMultiplier ? 0.01 : 1}
                  max={1e5}
                  step={0.01}
                />
                <span className="sketch-grid-unit" data-testid="sketch-layout-row-multiplier-suffix">
                  {usesRowMultiplier ? t('× 间距高度', '× gutter height') : 'px'}
                </span>
              </span>
            </label>
            {toggleSwitch(t('绘制所有水平线', 'Draw all horizontal lines'), layout.horizontalLines, horizontalLines => update({ horizontalLines }), 'sketch-layout-horizontal-lines-switch')}
          </div>
        </section>
        <section className="sketch-grid-section sketch-grid-visuals-section">
          <span className="sketch-grid-section-label">{t('显示样式', 'Visuals')}</span>
          <div className="sketch-grid-visuals-options">
            <label className="sketch-grid-check"><input type="radio" name="gridVisuals" value="fill" disabled={readOnly} checked={layout.style === 'fill'} onChange={() => { if (!readOnly) update({ style: 'fill' }) }} />{t('填充网格', 'Fill grid')}</label>
            <label className="sketch-grid-check"><input type="radio" name="gridVisuals" value="outline" disabled={readOnly} checked={layout.style === 'outline'} onChange={() => { if (!readOnly) update({ style: 'outline' }) }} />{t('描边轮廓', 'Stroke outline')}</label>
          </div>
        </section>
      </>}
      <section className="sketch-grid-section sketch-grid-color-section" data-testid="sketch-grid-colors">
        <span className="sketch-grid-section-label">{t('颜色', 'Colors')}</span>
        <div className="sketch-grid-color-swatches">
          {(['dark', 'light'] as const).map(role => {
            const label = role === 'dark' ? t('暗', 'Dark') : t('亮', 'Light')
            return (
              <label className="sketch-grid-color-option" key={role} data-grid-color-role={role}>
                <ColorSwatchPicker
                  disabled={readOnly}
                  label={label}
                  value={palette[role]}
                  onChange={value => {
                    if (readOnly) return
                    // The picker emits color(srgb … / a) when opacity is lowered.
                    // Sketch grids store opaque #rrggbb, so normalize instead of
                    // rejecting every value that is not a six-digit hex.
                    const color = opaqueHexColor(value)
                    if (!color) return
                    if (isSquare) setSquare(previous => ({ ...previous, [role]: color }))
                    else update({ [role]: color })
                  }}
                />
                <span>{label}</span>
              </label>
            )
          })}
        </div>
      </section>
      {!valid && <p role="alert">{t('请检查尺寸范围，布局列宽必须大于零。', 'Check the input ranges and keep the column width positive.')}</p>}
      {message && <p role="status">{message}</p>}
      <footer>
        <label className="sketch-grid-switch sketch-grid-default-switch">
          <input
            type="checkbox"
            role="switch"
            data-testid="sketch-grid-save-default"
            disabled={!valid || readOnly}
            checked={saveAsDefault}
            onChange={event => { if (!readOnly) setSaveAsDefault(event.target.checked) }}
          />
          <span>{t('保存为默认设置', 'Save as default settings')}</span>
        </label>
        <button type="button" onClick={close}>{t('取消', 'Cancel')}</button>
        <button type="button" className="primary" disabled={!valid || readOnly} onClick={() => {
          const committed = commitPendingDrafts()
          if (committed) save(committed.square, committed.layout, 'all')
        }}>{t('确认', 'OK')}</button>
      </footer>
    </div>
  </div>, document.body)
}
