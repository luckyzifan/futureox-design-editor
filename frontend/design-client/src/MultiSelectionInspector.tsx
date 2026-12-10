import { usePropertyText, propertyLayerCount, blendModeLabel, booleanOperationLabel } from './property-interface-messages'
import { FontManagementPanel } from './FontManagementPanel'
import { MultiStylePanel } from './MultiStylePanel'
import {smartSelection,smartSpacing} from './smart-selection'
import { AlignmentControls, FlipControls } from './AlignmentControls'
import { CalculatedDimension } from './fields'
import { propertyUnitReader, styleUnitDescription, type PropertyUnitReader } from './property-units'
import { propertyExpression } from './numeric-expression'
import { SelectionColorsPanel } from './SelectionColorsPanel'
import type { Editor } from './engine'
import { type DesignNode, type NodeBlend, type TextStyle, blendModes } from './model'
import { applyWholeTextStyle, setWholeTextFontSize } from './text'
import { commonValue, resizeNodeDimension, selectionMetric, setNodePosition, type SelectionMetric } from './selection-properties'
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import { clampAnchoredMenu } from './anchored-menu'
import { selectionLocalBounds, rotateNode } from './canvas-view'
import { formatAngleDegrees } from './selection-handles'
import { figmaRotationDegrees, nodeDegreesForFigmaAngle } from './rotation-field'
import { MixedNumberField } from './MixedNumberField'
import { TextSizingControls } from './TextSizingControls'
import { useInterfacePreferences } from './interface-preference'
import { canAutoPinChild } from './layout-constraints'
import { commitPendingEdits } from './pending-edits'
import {
  applySketchExportPreset,
  defaultLayerExportSetting,
  readSketchExportSize,
  setSketchExportSize,
  type SketchExportPresetId,
} from './export-metadata'
import {
  FIGMA_EXPORT_SCALE_PRESETS,
  exportScalePresetId,
  nextFigmaExportSuffix,
} from './layer-export-choices'
import { isEffectivelyLocked } from './layer-lock'
import { dispatchEditorCommand } from './editor-commands'
import { LayoutTemplate } from 'lucide-react'
import { LayerVariableModes } from './LayerVariableModes'
import { applyMultiEditText, isMultiFrameSelection } from './multi-edit'

export function MultiSelectionInspector({ editor, nodes }: { editor: Editor; nodes: DesignNode[] }) {
  const { locale, tr } = usePropertyText()
  const { uiMode } = useInterfacePreferences()
  const sketch = uiMode === 'sketch'
  const en = locale === 'en'
  const [booleanMenu, setBooleanMenu] = useState<{ left: number; top: number } | null>(null)
  const booleanOpen = !!booleanMenu
  const booleanTriggerRef = useRef<HTMLButtonElement>(null)
  const booleanMenuRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!booleanOpen) return
    const first = booleanMenuRef.current?.querySelector<HTMLButtonElement>('button:not(:disabled)')
    first?.focus({ preventScroll: true })
    const dismiss = (event: PointerEvent) => {
      const target = event.target as Node | null
      if (booleanMenuRef.current?.contains(target) || booleanTriggerRef.current?.contains(target)) return
      setBooleanMenu(null)
    }
    const close = () => setBooleanMenu(null)
    document.addEventListener('pointerdown', dismiss, true)
    window.addEventListener('blur', close)
    window.addEventListener('resize', close)
    return () => {
      document.removeEventListener('pointerdown', dismiss, true)
      window.removeEventListener('blur', close)
      window.removeEventListener('resize', close)
    }
  }, [booleanOpen])
  const live = useSyncExternalStore(editor.subscribeLiveRotation, () => editor.liveRotation)
  const ids = nodes.map((node) => node.id)
  const readUnits = propertyUnitReader(editor.state.doc)
  const styleDescription = styleUnitDescription(editor.state.doc, nodes.filter(n => n.kind === 'text' || n.strokes.length || n.effects.length).map(n => n.id), editor.parentMap())
  const update = (label: string, change: (node: DesignNode, units: PropertyUnitReader) => void, targets = ids) => {
    // Read the current published snapshot when an edit commits, rather than
    // closing over the possibly older panel render or an evolving Immer draft.
    const units = propertyUnitReader(editor.state.doc)
    editor.updateProperties(targets, node => change(node, units), label)
  }
  const metric = (field: SelectionMetric, input: number | string) => update('修改所选图层属性', (node, units) => {
    const resolved = field === 'rotation' || field === 'opacity' ? undefined : units(node.id)
    const value = typeof input === 'string' ? propertyExpression(input, selectionMetric(node, field, editor.state.doc, resolved), field === 'opacity' ? 'percent' : field === 'rotation' ? 'angle' : 'length') : input
    if (field === 'x' || field === 'y') setNodePosition(node, field, value, editor.state.doc, resolved)
    else if (field === 'rotation') rotateNode(node, nodeDegreesForFigmaAngle(value), selectionLocalBounds(editor.state.doc, node.id))
    else if (field === 'opacity') node.opacity = value / 100
    else {
      const doc = editor.state.doc
      const parent = sketch ? doc.nodes[editor.parentMap(doc).get(node.id) ?? ''] : undefined
      const pins = parent && canAutoPinChild(parent, node) ? node.constraints : undefined
      resizeNodeDimension(node, field, value, doc, resolved, pins)
    }
  })
  const parents = editor.parentMap()
  const anyLocked = nodes.some(node => isEffectivelyLocked(editor.state.doc, node.id, parents))
  const structureDisabled = editor.state.busy || editor.interactionActive || anyLocked
  const smartIds = anyLocked ? [] : editor.topSelection()
  const smart = smartIds.length >= 2 && smartIds.length <= 256
    ? smartSelection(editor.state.doc, editor.state.page, smartIds, editor.entries(), sketch)
    : null
  const spacingBesideTidy = !!smart && sketch && (smart.x.length === 1 || smart.y.length === 1)
  const spacingFields = smart && <div className="selection-spacing-fields field-grid">
    {(['x', 'y'] as const).filter(axis => smart[axis].length > 1).map(axis => {
      const label = axis === 'x' ? '水平间距' : '垂直间距'
      return <MixedNumberField key={axis} historyLabel={label} unit="length" diagnosticFamily={2}
        label={tr(label)} value={smart.unevenAxis === axis ? undefined : axis === 'x' ? smart.gapX : smart.gapY}
        onChange={value => {
          const doc = editor.state.doc
          const map = editor.parentMap(doc)
          if (editor.state.selection.some(id => isEffectivelyLocked(doc, id, map))) return
          const current = smartSelection(doc, editor.state.page, editor.topSelection(), editor.entries(), sketch)
          if (!current || current[axis].length < 2) return
          const patches = smartSpacing(doc, current, axis, value)
          editor.change('调整智能选区间距', draft => {
            for (const [id, patch] of Object.entries(patches)) Object.assign(draft.nodes[id], patch)
          })
        }} />
    })}
  </div>
  const blend = commonValue(nodes.map((node) => node.blend))
  const visible = commonValue(nodes.map((node) => node.visible)), locked = commonValue(nodes.map((node) => node.locked))
  const metricField = (field: SelectionMetric, label: string) => {
    const rotation = field === 'rotation', opacity = field === 'opacity'
    const dimension = field === 'width' || field === 'height'
    const liveOn = rotation && live && editor.interactionActive && live.session === editor.sessionGeneration &&
      live.page === editor.state.page && live.documentId === editor.state.doc.id
    const values = nodes.map(node => {
      const liveValue = liveOn ? live.textById[node.id] : undefined
      if (liveValue !== undefined) return Number(liveValue)
      return selectionMetric(node, field, editor.state.doc, rotation || opacity ? undefined : readUnits(node.id))
    })
    const shared = rotation ? commonValue(values.map(value => Number(formatAngleDegrees(value)))) : commonValue(values)
    if (!sketch && dimension && nodes.some(node => node.kind === 'text' && node.sizing?.[field] === 'hug')) {
      return <CalculatedDimension label={field === 'width' ? 'W' : 'H'} value={shared} />
    }
    const shortCaption = rotation ? '∠' : opacity && !sketch ? (locale === 'en' ? 'Opacity' : '不透明') : undefined
    return <MixedNumberField historyLabel={label} unit={opacity ? 'percent' : rotation ? 'angle' : 'length'}
      diagnosticFamily={opacity ? 10 : field === 'width' ? 3 : field === 'height' ? 4 : 2}
      label={tr(label)} caption={shortCaption} formatValue={rotation ? formatAngleDegrees : undefined} value={shared}
      min={dimension ? 0.01 : opacity ? 0 : -1e6} max={opacity ? 100 : 1e6}
      bases={values} onExpression={value => metric(field, value)} onChange={value => metric(field, value)} />
  }
  const rotation = metricField('rotation', '旋转 °')
  const position = <div className="geometry-position">{metricField('x', 'X')}{metricField('y', 'Y')}{sketch && rotation}</div>
  const dimensions = <div className="geometry-dimensions geometry-multiple-dimensions">{metricField('width', 'W')}{metricField('height', 'H')}</div>
  const textNodes = nodes.filter(node => node.kind === 'text'), textIds = textNodes.map(node => node.id)
  const multiFrame = isMultiFrameSelection(editor.state.doc, ids, parents)
  const sharedTextValue = textNodes.length >= 2 ? commonValue(textNodes.map(n => n.text)) : undefined
  const [multiTextDraft, setMultiTextDraft] = useState(sharedTextValue ?? '')
  useEffect(() => {
    setMultiTextDraft(sharedTextValue ?? '')
  }, [sharedTextValue, textIds.join(',')])
  const textSizing = textNodes.length === nodes.length && <TextSizingControls editor={editor} nodes={textNodes} sketch={sketch} />
  const roundedLayers = !sketch && nodes.every(node => ['rectangle', 'frame', 'section'].includes(node.kind))
  const cornerRadius = roundedLayers ? commonValue(nodes.map(node => commonValue(node.radii.map(radius => radius * readUnits(node.id).style)))) : undefined
  return <aside className="inspector" aria-label={tr("多选属性")} data-geometry-mode={uiMode} data-sketch-locked={sketch && anyLocked || undefined}>
    <fieldset className="inspector-edit-scope" disabled={sketch && anyLocked} data-testid="inspector-edit-scope">
    {sketch && <div className="sketch-inspector-alignment"><AlignmentControls editor={editor} compact />
      {spacingBesideTidy && spacingFields}</div>}
    <div className={sketch ? 'panel-tabs' : 'panel-tabs property-selection-context'}>
      {sketch ? <span>{propertyLayerCount(nodes.length, locale)}</span> : <>
        <div className="property-selection-title">
          <h2>{locale === 'en' ? `${nodes.length} selected` : `已选中 ${nodes.length} 个图层`}</h2>
          {multiFrame && (
            <span className="multi-edit-badge" data-testid="multi-edit-frames-badge">
              {locale === 'en' ? 'Multi-edit' : '跨画框同步编辑'}
            </span>
          )}
        </div>
        <div className="property-context-actions">
          <button
            type="button"
            data-testid="figma-quick-create-component"
            disabled={structureDisabled}
            aria-label={tr('创建组件')}
            title={tr('创建组件')}
            onClick={() => void dispatchEditorCommand(editor, 'create-component')}
          >
            <span aria-hidden="true">◇</span>
          </button>
          <button
            type="button"
            data-testid="figma-quick-mask"
            disabled={structureDisabled}
            aria-label={tr('用作蒙版')}
            title={tr('用作蒙版')}
            onClick={() => void dispatchEditorCommand(editor, 'mask-selection')}
          >
            <span aria-hidden="true">◐</span>
          </button>
          {nodes.length >= 2 && (
            <span className="multi-boolean-popover">
              <button
                ref={booleanTriggerRef}
                type="button"
                data-testid="figma-quick-boolean"
                disabled={structureDisabled}
                aria-label={locale === 'en' ? 'Boolean groups' : '布尔组合'}
                title={locale === 'en' ? 'Boolean groups' : '布尔组合'}
                aria-haspopup="menu"
                aria-expanded={booleanOpen}
                onClick={event => {
                  if (booleanOpen) { setBooleanMenu(null); return }
                  const box = event.currentTarget.getBoundingClientRect()
                  const pos = clampAnchoredMenu(box, { width: 148, height: 148 }, { prefer: 'below' })
                  setBooleanMenu({ left: pos.left, top: pos.top })
                }}
              >
                <span aria-hidden="true">◫</span>
              </button>
              {booleanMenu && createPortal(
                <div
                  ref={booleanMenuRef}
                  className="multi-boolean-menu"
                  role="menu"
                  aria-label={locale === 'en' ? 'Boolean groups' : '布尔组合'}
                  style={{ position: 'fixed', left: booleanMenu.left, top: booleanMenu.top, right: 'auto' }}
                  onKeyDown={event => {
                    if (event.key === 'Escape') {
                      event.preventDefault(); event.stopPropagation()
                      setBooleanMenu(null)
                      booleanTriggerRef.current?.focus({ preventScroll: true })
                      return
                    }
                    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return
                    const items = [...(booleanMenuRef.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? [])]
                    if (!items.length) return
                    event.preventDefault(); event.stopPropagation()
                    const index = items.indexOf(document.activeElement as HTMLButtonElement)
                    const next = event.key === 'Home' ? 0
                      : event.key === 'End' ? items.length - 1
                      : event.key === 'ArrowDown' ? (index + 1 + items.length) % items.length
                      : (index - 1 + items.length) % items.length
                    items[next]?.focus({ preventScroll: true })
                  }}
                >
                  {(['union', 'subtract', 'intersect', 'exclude'] as const).map(op => (
                    <button
                      key={op}
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setBooleanMenu(null)
                        void editor.geometry(op)
                      }}
                    >
                      {booleanOperationLabel(op, locale)}
                    </button>
                  ))}
                </div>,
                document.body,
              )}
            </span>
          )}
        </div>
      </>}
    </div>
    <div className="inspector-scroll">
      {styleDescription && <p role="note" className="property-unit-notice">{tr('＊ 最大缩放系数换算。')}{tr(styleDescription)}</p>}
      <fieldset className="inspector-edit-scope" disabled={!sketch && anyLocked}>
      <section className="geometry-position-section" data-property-section="position">
        {!sketch && <><h3>{tr('位置')}</h3><AlignmentControls editor={editor} compact /></>}
        {position}
        {sketch ? <>{dimensions}{textSizing}</> : <div className="geometry-rotation">
          {rotation}<div className="geometry-actions"><FlipControls editor={editor} /></div>
        </div>}
      </section>
      {!sketch && <section className="layout-panel" data-property-section="layout">
        <h3>{tr('布局')}<button type="button" disabled={structureDisabled}
          aria-label={tr('添加自动布局')} title={tr('添加自动布局')}
          onClick={() => void dispatchEditorCommand(editor, 'auto-layout')}><LayoutTemplate size={15} /></button></h3>
        {dimensions}{textSizing}
      </section>}
      </fieldset>
      <section data-property-section="appearance">
        <h3>{tr('外观')}</h3>
        {uiMode === 'figma' && <LayerVariableModes editor={editor} ids={ids} />}
        <div className={sketch ? undefined : 'field-grid'}>
          {metricField('opacity', '透明度 %')}
          {roundedLayers && <MixedNumberField label={tr('圆角')} historyLabel="圆角" unit="length" diagnosticFamily={2}
            value={cornerRadius} min={0} onChange={radius => update('修改所选图层圆角', (node, units) => {
              const value = radius / units(node.id).style
              node.radii = [value, value, value, value]
            })} />}
        </div>
        <label className="labeled-select">{tr("混合模式")}<select aria-label={tr("混合模式")} value={blend ?? 'mixed'} onChange={(event) => update('批量修改混合模式', (node) => { node.blend = event.target.value as NodeBlend })}>
          {blend === undefined && <option value="mixed" disabled>{tr("混合")}</option>}<option value="pass-through">{blendModeLabel('pass-through', locale)}</option>{blendModes.map((value) => <option key={value} value={value}>{blendModeLabel(value, locale)}</option>)}
        </select></label>
        <div className="selection-actions">
          <button type="button" onClick={() => update('切换可见性', (node) => { node.visible = visible !== true })}>{tr(visible === true ? '隐藏所选图层' : '显示所选图层')}</button>
          <button type="button" onClick={() => update('切换锁定', (node) => { node.locked = locked !== true })}>{tr(locked === true ? '解锁所选图层' : '锁定所选图层')}</button>
        </div>
      </section>
      {smart && !spacingBesideTidy && <section><h3>{tr("智能选择")}</h3>{spacingFields}</section>}
      <SelectionColorsPanel editor={editor} />
      {!!textNodes.length && <FontManagementPanel editor={editor} ids={textIds} />}
      {!!textNodes.length && <section aria-label={tr("多选文字")}><h3>{tr(sketch ? '字符' : '排版')}</h3>
        {textNodes.length >= 2 && (
          <label className="multi-edit-text-field">
            <span>{locale === 'en' ? 'Multi-edit text' : '同步编辑文字'}</span>
            <textarea
              data-testid="multi-edit-text-input"
              aria-label={locale === 'en' ? 'Multi-edit text' : '同步编辑文字'}
              rows={2}
              placeholder={sharedTextValue === undefined ? tr('混合') : ''}
              value={multiTextDraft}
              onChange={(event) => {
                const nextVal = event.currentTarget.value
                setMultiTextDraft(nextVal)
                applyMultiEditText(editor, textIds, nextVal)
              }}
            />
          </label>
        )}
        <MixedNumberField unitDescription={styleUnitDescription(editor.state.doc, textIds, editor.parentMap())} historyLabel="字号" diagnosticFamily={2} unit="length" label={tr("字号")} min={1} max={4096}
          value={commonValue(textNodes.map(n => n.fontSize * readUnits(n.id).style))}
          onChange={v => update('批量修改字号', (n, units) => setWholeTextFontSize(n, v / units(n.id).style), textIds)}/>
        <MixedNumberField historyLabel="字重" diagnosticFamily={2} unit="number" label={tr("字重")} min={1} max={1000} value={commonValue(textNodes.map(n => n.textStyle?.weight ?? 400))}
          onChange={weight => update('批量修改字重', n => applyWholeTextStyle(n, { weight }), textIds)}/>
        <label className="labeled-select">{tr("文字对齐")}<select aria-label={tr("文字对齐")} value={commonValue(textNodes.map(n => n.textStyle?.align ?? 'start')) ?? ''}
          onChange={e => update('批量修改文字对齐', n => applyWholeTextStyle(n, { align: e.target.value as TextStyle['align'] }), textIds)}>
          <option value="" disabled>{tr("混合")}</option><option value="start">{tr("起始")}</option><option value="center">{tr("居中")}</option><option value="end">{tr("末尾")}</option><option value="justify">{locale === 'en' ? 'Justify' : tr("两端对齐")}</option>
        </select></label>
      </section>}
      {(['fills', 'strokes', 'effects'] as const).map(field => <MultiStylePanel key={field} editor={editor} nodes={nodes} field={field} readUnits={readUnits}/>)}
      <section><h3>{tr("布局与组件")}</h3><div className="selection-actions">
        {sketch && <button type="button" disabled={structureDisabled} onClick={() => editor.autoLayout()}>{tr("添加自动布局")}</button>}
        <button type="button" data-testid="suggest-nested-auto-layout" disabled={structureDisabled} onClick={() => editor.autoLayout()}>{tr("建议自动布局")}</button>
        {nodes.some(n => n.repeat !== undefined) && <button type="button" disabled={structureDisabled} onClick={() => editor.bakeSelectionRepeats()}>{tr("烘焙重复变换")}</button>}
        <button type="button" disabled={structureDisabled} onClick={() => editor.group()}>{tr("编组")}</button>
        <button type="button" disabled={structureDisabled} onClick={() => editor.createComponent()}>{tr("创建组件")}</button>
        {nodes.every((node) => node.component) && <button type="button" disabled={structureDisabled} onClick={() => editor.combineVariants()}>{tr("组合为变体")}</button>}
      </div></section>
      <section aria-label={tr('图层导出设置')} data-property-section="export">
        <h3>{tr('导出')}</h3>
        <div className="selection-actions">
          {sketch && <select
            aria-label={en ? 'Export presets for selection' : '所选图层导出预设'}
            value=""
            onChange={event => {
              const preset = event.currentTarget.value as SketchExportPresetId | ''
              if (!preset || !commitPendingEdits(editor)) return
              editor.updateProperties(ids, (node, doc) => applySketchExportPreset(doc, node, preset), '应用导出预设')
            }}
          >
            <option value="">{en ? 'Presets…' : '预设…'}</option>
            <option value="ios">iOS (@1x/@2x/@3x)</option>
            <option value="android">Android (mdpi–xxxhdpi)</option>
            <option value="web">Web (1x/2x)</option>
          </select>}
          <select
            aria-label={en ? 'Export scale for selection' : '所选图层导出倍率'}
            value=""
            onChange={event => {
              const preset = FIGMA_EXPORT_SCALE_PRESETS.find(item => exportScalePresetId(item) === event.currentTarget.value)
              if (!preset || !commitPendingEdits(editor)) return
              editor.updateProperties(ids, (node, doc) => {
                node.exportSettings ??= []
                if (!node.exportSettings.length) node.exportSettings.push(defaultLayerExportSetting())
                const previous = readSketchExportSize(doc, node, 0)
                setSketchExportSize(doc, node, 0, preset)
                if (!sketch) {
                  const item = node.exportSettings[0]
                  if (item) item.suffix = nextFigmaExportSuffix(item.suffix, previous, preset)
                }
              }, '修改图层导出设置')
            }}
          >
            <option value="">{en ? 'Scale…' : '倍率…'}</option>
            {FIGMA_EXPORT_SCALE_PRESETS.map(preset => {
              const id = exportScalePresetId(preset)
              return <option key={id} value={id}>{id}</option>
            })}
          </select>
          <button
            type="button"
            aria-label={en ? 'Add export setting to selection' : '为所选图层添加导出设置'}
            disabled={!nodes.some(node => (node.exportSettings?.length ?? 0) < 16)}
            onClick={() => {
              if (!commitPendingEdits(editor)) return
              editor.updateProperties(ids, node => {
                node.exportSettings ??= []
                if (node.exportSettings.length < 16) node.exportSettings.push(defaultLayerExportSetting())
              }, '添加图层导出设置')
            }}
          >＋</button>
        </div>
      </section>
    </div>
    </fieldset>
  </aside>
}
