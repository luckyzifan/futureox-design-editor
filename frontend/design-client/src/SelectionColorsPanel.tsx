import { usePropertyText } from './property-interface-messages'
import { parseHex, paintReadout, rgbToHsl } from './color-field'
import { GamutBadge, GradientPaintDialog, gradientPreview, isEditableGradient } from './ColorPickerPopover'
import { displayColorHex } from './color'
import { opaqueHexColor, swatchPaint } from './color-field'
import { memo, useEffect, useMemo, useRef, useState } from 'react'
import { useEditorPanelSlice } from './editor-selectors'
import { ChevronDown, ChevronRight, Link2Off, ListFilter, Settings } from 'lucide-react'
import type { Editor } from './engine'
import { DraftInput } from './DraftInput'
import { AppSelect } from './AppSelect'
import { ColorInput } from './ColorInput'
import { commitPendingEdits } from './pending-edits'
import { interfacePreference, useInterfacePreferences } from './interface-preference'
import { isEffectivelyLocked } from './layer-lock'
import { disabledOverrideFields } from './disabled-override-fields'
import type { ParentMap } from './geometry'
import { paint as createPaint, type DesignDocument, type Paint } from './model'
import { capturePointerIds } from './pointer-gestures'
import { createProtectedNodeScope, isProtectedPage, protectedNodeReason, type ProtectedNodeScope } from './protected-node'
import {
  selectionColors,
  selectionGradients,
  resetSelectionColorOverrides,
  replaceSelectionColor,
  replaceSelectionGradient,
  selectionColorLayerIds,
  selectionColorOpacity,
  selectionColorOpacityAverage,
  captureSelectionColorOpacities,
  updateSelectionColorOpacity,
  shiftSelectionColorOpacity,
  type SelectionColor,
  type SelectionGradient,
} from './selection-colors'

function selectionColorOverrideLocked(
  doc: Parameters<typeof isEffectivelyLocked>[0],
  parents: ParentMap,
  nodeId: string,
  field: string,
): boolean {
  const disabled = disabledOverrideFields(doc, nodeId, parents)
  if (!disabled?.size) return false
  const fields = field === 'fills'
    ? ['fillColor', 'tintColor', 'fills']
    : field === 'textRuns'
      ? ['textStyle', 'fillColor', 'stringValue']
      : field === 'strokes'
        ? ['strokes', 'layerStyle']
        : field === 'effects'
          ? ['effects', 'layerStyle']
          : []
  return fields.some(name => disabled.has(name))
}

export const SelectionColorsPanel = memo(function SelectionColorsPanel({ editor }: { editor: Editor }) {
  const { locale, tr } = usePropertyText()
  const {
    uiMode,
    sketchSelectionColorsAutoCollapse,
    sketchSelectionColorsExpanded,
    sketchSelectionColorsCombineOpacity,
  } = useInterfacePreferences()
  const { doc, page, selection } = useEditorPanelSlice(
    editor,
    panel => ({ doc: panel.doc, page: panel.page, selection: panel.selection }),
  )
  const sketch = uiMode === 'sketch', en = locale === 'en'
  const panelReadOnly = editor.readOnly || isProtectedPage(doc, page)
  const combineOpacity = sketch && sketchSelectionColorsCombineOpacity
  const [showAllFor, setShowAllFor] = useState<readonly string[] | null>(null)
  const [settingsAnchor, setSettingsAnchor] = useState<{ top: number; right: number } | null>(null)
  const [hoveredRow, setHoveredRow] = useState<string | null>(null)
  const [altDown, setAltDown] = useState(false)
  const [sort, setSort] = useState<'frequency' | 'hue' | 'path'>('frequency')
  const settingsRef = useRef<HTMLDetailsElement>(null)
  const sliderDragRef = useRef<{
    rowKey: string; startSlider: number; baseline: Map<string, number>
    pointerId: number; session: number; target: HTMLInputElement
  } | null>(null)
  const cancelledSliderRef = useRef<{ rowKey: string; pointerId: number; startSlider: number } | null>(null)
  const finishSliderDrag = (cancel: boolean, suppressRemaining = false) => {
    const active = sliderDragRef.current
    if (!active) return
    sliderDragRef.current = null
    if (cancel && suppressRemaining) {
      cancelledSliderRef.current = { rowKey: active.rowKey, pointerId: active.pointerId, startSlider: active.startSlider }
      try {
        if (active.target.hasPointerCapture?.(active.pointerId)) active.target.releasePointerCapture(active.pointerId)
      } catch (error) { void error }
      active.target.value = String(active.startSlider)
    } else if (cancelledSliderRef.current?.pointerId === active.pointerId) {
      cancelledSliderRef.current = null
    }
    if (active.session !== editor.sessionGeneration) return
    if (cancel) editor.cancel()
    else editor.commit()
  }
  const clearHover = () => {
    if (editor.state.sketchColorHover) editor.set({ sketchColorHover: undefined })
  }
  useEffect(() => {
    const dismissSettings = () => { if (settingsRef.current?.open) settingsRef.current.open = false }
    const onPointerDown = (event: PointerEvent) => {
      if (settingsRef.current?.open && !settingsRef.current.contains(event.target as Node))
        settingsRef.current.open = false
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && sliderDragRef.current) {
        event.preventDefault()
        event.stopPropagation()
        finishSliderDrag(true, true)
        return
      }
      if (event.key !== 'Escape' || !settingsRef.current?.open) return
      event.preventDefault()
      event.stopPropagation()
      settingsRef.current.open = false
      settingsRef.current.querySelector<HTMLElement>('summary')?.focus()
    }
    const onPointerUp = (event: PointerEvent) => {
      if (cancelledSliderRef.current?.pointerId === event.pointerId) {
        cancelledSliderRef.current = null
        return
      }
      if (sliderDragRef.current?.pointerId === event.pointerId) finishSliderDrag(false)
    }
    const onPointerCancel = (event: PointerEvent) => {
      if (cancelledSliderRef.current?.pointerId === event.pointerId) {
        cancelledSliderRef.current = null
        return
      }
      if (sliderDragRef.current?.pointerId === event.pointerId) finishSliderDrag(true)
    }
    const onBlur = () => { finishSliderDrag(true, true); clearHover(); dismissSettings() }
    document.addEventListener('pointerdown', onPointerDown, true)
    window.addEventListener('keydown', onKeyDown, true)
    window.addEventListener('pointerup', onPointerUp, true)
    window.addEventListener('pointercancel', onPointerCancel, true)
    window.addEventListener('blur', onBlur)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true)
      window.removeEventListener('keydown', onKeyDown, true)
      window.removeEventListener('pointerup', onPointerUp, true)
      window.removeEventListener('pointercancel', onPointerCancel, true)
      window.removeEventListener('blur', onBlur)
      cancelledSliderRef.current = null
      finishSliderDrag(true, false)
      clearHover()
    }
  }, [editor])
  useEffect(() => {
    const down = (event: KeyboardEvent) => setAltDown(event.key === 'Alt' || (event.altKey && !event.getModifierState?.('AltGraph')))
    const up = (event: KeyboardEvent) => setAltDown(event.key === 'Alt' ? false : event.altKey && !event.getModifierState?.('AltGraph'))
    const blur = () => setAltDown(false)
    window.addEventListener('keydown', down, true)
    window.addEventListener('keyup', up, true)
    window.addEventListener('blur', blur)
    return () => {
      window.removeEventListener('keydown', down, true)
      window.removeEventListener('keyup', up, true)
      window.removeEventListener('blur', blur)
    }
  }, [])
  const parents = useMemo(() => editor.parentMap(doc), [editor, doc])
  const protectedScope = useMemo(() => createProtectedNodeScope(doc, parents), [doc, parents])
  const selectionLocked = sketch && selection.some(id => isEffectivelyLocked(doc, id, parents))
  const pathOf = (group: SelectionColor) => {
    const variable = group.variable && doc.designSystem?.variables[group.variable]
    if (variable) return [doc.designSystem?.collections[variable.collection]?.name, variable.name].filter(Boolean).join(' / ')
    const style = group.styleId ? doc.designSystem?.styles[group.styleId] : undefined
    return style?.name || ''
  }
  const rawGradients = useMemo(
    () => selectionGradients(doc, selection, { visibleOnly: !sketch }),
    [doc, selection, sketch],
  )
  const { groups, gradients } = useMemo(() => {
    const all = selectionColors(doc, selection, {
      separateVariables: true,
      separateStyles: true,
      splitOpacity: sketch && !sketchSelectionColorsCombineOpacity,
      splitVariableOpacity: sketch,
      visibleOnly: !sketch,
      excludeGradientStops: !sketch,
    })
    // A paint gradient renders as one gradient row below, never as separate
    // solid stop swatches. Figma excludes gradient stops from solid rows
    // completely; Sketch retains shared stops for Combine Opacity.
    const colors = all.filter(group =>
      !group.uses.length || !group.uses.every(use => /(?:^|\.)stops\.\d+\.color$/.test(use.path)))
    // Both Figma and Sketch show the section for a container with descendant
    // colors, multiple layers, or a single rich-text layer with run colors.
    // One plain leaf layer edits its own colors directly in Fill/Stroke (#4649).
    if (selection.length === 1) {
      const only = doc.nodes[selection[0]]
      const richText = only?.kind === 'text' && !!only.textRuns?.some(run => run.color !== undefined)
      const hasDescendant = Boolean(
        only?.children.length && (
          all.some(group => group.uses.some(use => use.id !== only.id)) ||
          rawGradients.some(gradient => gradient.uses.some(use => use.id !== only.id))
        ),
      )
      if (!richText && !hasDescendant) {
        return { groups: colors.filter(group => group.variable), gradients: [] as SelectionGradient[] }
      }
    }
    if (sort === 'hue') {
      const keyed = colors.map(group => {
        const rgb = parseHex(opaqueHexColor(group.color) ?? displayColorHex(group.color) ?? '')
        return { group, hasVar: Number(!!group.variable), hue: rgb ? rgbToHsl(...rgb).h : -1 }
      })
      keyed.sort((a, b) => b.hasVar - a.hasVar || a.hue - b.hue || b.group.uses.length - a.group.uses.length)
      return { groups: keyed.map(item => item.group), gradients: rawGradients }
    }
    if (sort === 'path') {
      const keyed = colors.map(group => ({ group, hasVar: Number(!!group.variable), path: pathOf(group) }))
      keyed.sort((a, b) => b.hasVar - a.hasVar || a.path.localeCompare(b.path) || b.group.uses.length - a.group.uses.length)
      return { groups: keyed.map(item => item.group), gradients: rawGradients }
    }
    return {
      groups: colors.sort((a, b) =>
        Number(!!b.variable) - Number(!!a.variable) ||
        b.uses.length - a.uses.length),
      gradients: rawGradients,
    }
  }, [doc, selection, sketch, sketchSelectionColorsCombineOpacity, sort, rawGradients])
  if (!groups.length && !gradients.length) return null
  const totalRows = groups.length + gradients.length
  const capped = totalRows > 15
  const expanded = sketchSelectionColorsExpanded ?? (!sketchSelectionColorsAutoCollapse || !capped)
  const showAll = showAllFor === selection
  const shown = capped && !showAll ? groups.slice(0, 15) : groups
  const headingLabel = en ? 'Selection colors' : '选区颜色'
  return <section aria-label={headingLabel}><h3 className="selection-colors-header"><span className="selection-colors-title">{headingLabel}</span>{' '}<small className="selection-colors-count">{totalRows}</small>
      <span className="sketch-color-options">
        <span className="sketch-selection-sort" title={en ? 'Sort colors' : '颜色排序'}>
          <ListFilter size={14} aria-hidden />
          <AppSelect<'frequency' | 'hue' | 'path'>
            ariaLabel={en ? 'Sort colors' : '颜色排序'}
            value={sort}
            minMenuWidth={132}
            options={[
              { value: 'frequency', label: en ? 'Frequency' : '使用频率' },
              { value: 'hue', label: en ? 'Hue' : '色相' },
              { value: 'path', label: en ? 'Variable path' : '变量路径' },
            ]}
            onChange={value => { clearHover(); setSort(value) }}
          />
        </span>
        <details ref={settingsRef} className="sketch-selection-color-settings" onToggle={event => {
          const open = event.currentTarget.open
          if (!open) { setSettingsAnchor(null); return }
          const rect = event.currentTarget.getBoundingClientRect()
          setSettingsAnchor({ top: rect.bottom + 4, right: Math.max(8, window.innerWidth - rect.right) })
        }}>
          <summary aria-label={en ? 'Selection color settings' : '选区颜色设置'}>
            <Settings size={14} aria-hidden />
          </summary>
          <div className="sketch-selection-color-settings-menu" style={settingsAnchor ? { position: 'fixed', top: settingsAnchor.top, right: settingsAnchor.right, zIndex: 1200, display: 'flex', flexDirection: 'column', gap: 4 } : undefined}>
            {sketch && <label>
              <input
                type="checkbox"
                aria-label={en ? 'Combine Opacity' : '合并不透明度'}
                checked={sketchSelectionColorsCombineOpacity}
                onChange={event => {
                  if (!commitPendingEdits(editor)) return
                  clearHover()
                  interfacePreference.set({ sketchSelectionColorsCombineOpacity: event.currentTarget.checked })
                  const settings = event.currentTarget.closest('details')
                  if (settings) settings.open = false
                }}
              />
              {en ? 'Combine Opacity' : '合并不透明度'}
            </label>}
            <label>
              <input type="checkbox" checked={sketchSelectionColorsAutoCollapse} onChange={event => {
                if (!commitPendingEdits(editor)) return
                clearHover()
                interfacePreference.set({ sketchSelectionColorsAutoCollapse: event.currentTarget.checked,
                  sketchSelectionColorsExpanded: null })
                const settings = event.currentTarget.closest('details')
                if (settings) settings.open = false
              }} />
              {en ? 'Automatically collapse large color lists' : '自动折叠较长的颜色列表'}
            </label>
          </div>
        </details>
        <button type="button" aria-label={en ? 'Show selection colors' : '显示选区颜色'} aria-expanded={expanded}
          onClick={() => {
            if (!commitPendingEdits(editor)) return
            clearHover()
            interfacePreference.set({ sketchSelectionColorsExpanded: !expanded })
          }}>
          {expanded ? <ChevronDown size={14}/> : <ChevronRight size={14}/>}
        </button>
      </span>
    </h3>
    {!expanded && <div className="sketch-selection-color-previews" aria-label={en ? 'Selection color previews' : '选区色板'}>
      {groups.slice(0, 15).map(group => <span key={`${group.color}\0${group.variable ?? ''}\0${group.styleId ?? ''}\0${group.opacityKey ?? ''}`}
        title={pathOf(group) || paintReadout(group.color)} style={{ backgroundColor: swatchPaint(group.color, doc.colorManagement?.documentSpace) ?? group.color }} />)}
      {gradients.slice(0, 15).map(gradient => <span key={gradient.key} title={gradient.kind}
        style={{ background: gradientPreview({ kind: gradient.kind, angle: gradient.angle, stops: gradient.stops }) }} />)}
    </div>}
    {expanded && shown.map((group, index) => {
      const linked = group.uses.some(use => use.linked)
      // When the panel is read-only or the selected layer itself is locked in
      // Sketch mode, disable editing wholesale. When an unlocked container is
      // selected, skip its locked or protected descendants instead of failing
      // the entire color batch.
      const editableUses = (panelReadOnly || selectionLocked)
        ? []
        : group.uses.filter(use =>
            !isEffectivelyLocked(doc, use.id, parents) &&
            !selectionColorOverrideLocked(doc, parents, use.id, use.field) &&
            protectedNodeReason(doc, use.id, protectedScope) === null)
      const editableIds = [...new Set(editableUses.map(use => use.id))]
      const allLocked = panelReadOnly || selectionLocked || editableIds.length === 0
      const editableGroup = editableUses.length === group.uses.length ? group : { ...group, uses: editableUses }
      const includeGradients = combineOpacity
      // Color-variable rows split by paint opacity still expose that opacity
      // readout/input even though editing the color itself stays linked.
      const linkedVariableOpacity = linked && !!group.variable && group.opacityKey !== undefined
      const opacity = !linked || linkedVariableOpacity
        ? selectionColorOpacity(doc, editableUses.length ? editableGroup : group, includeGradients)
        : undefined
      const avgOpacity = !linked && opacity === 'mixed' ? selectionColorOpacityAverage(doc, editableUses.length ? editableGroup : group, includeGradients) : undefined
      // Linked variables/styles on an instance can be replaced directly by a
      // local instance override instead of rendering a read-only label span.
      const instanceLinked = linked && group.uses.every(use => {
        const useNode = doc.nodes[use.id]
        return !!useNode && (!!useNode.instanceOrigin || !!useNode.instance)
      })
      const rowKey = `${group.color}\0${group.variable ?? ''}\0${group.styleId ?? ''}\0${group.opacityKey ?? ''}`
      const count = group.uses.length
      const references = en ? `${count} ${count === 1 ? 'reference' : 'references'}` : `${count} 处`
      const linkedLabel = linked ? <>
        <span className="linked-color-swatch" aria-hidden="true"
          style={{ background: swatchPaint(group.color, doc.colorManagement?.documentSpace) ?? group.color }} />
        <span className="linked-color" title={pathOf(group) || `${paintReadout(group.color)} (${group.color})`}>
          {!pathOf(group) && <GamutBadge color={group.color} />}
          {pathOf(group) || paintReadout(group.color)}
        </span>
      </> : null
      return <div className="selection-color-row" data-selection-color={group.color} data-selection-opacity={group.opacityKey} key={rowKey}
        onPointerEnter={event => { if (event.altKey) setAltDown(true); setHoveredRow(rowKey); editor.set({ sketchColorHover: selectionColorLayerIds(group, doc) }) }}
        onPointerMove={event => {
          if (event.altKey !== altDown) setAltDown(event.altKey)
          if (hoveredRow !== rowKey) setHoveredRow(rowKey)
        }}
        onPointerLeave={() => { setHoveredRow(null); clearHover() }}>
        {linked && !instanceLinked ? linkedLabel : <>
          {instanceLinked && linkedLabel}
          {allLocked ? <fieldset className="sketch-locked-fieldset" disabled>
            <ColorInput editableHex disabled label={`${tr("选区颜色")} ${index + 1}`} value={group.color}
              opacity={typeof opacity === 'number' ? opacity : undefined}
              opacityMixed={opacity === 'mixed'}
              onChange={() => {}} />
          </fieldset> :
            <ColorInput editableHex label={`${tr("选区颜色")} ${index + 1}`} value={group.color}
              opacity={typeof opacity === 'number' ? opacity : undefined}
              opacityMixed={opacity === 'mixed'}
              onChange={(color, nextOpacity) => {
                if (!editableIds.length) return
                editor.updateProperties(editableIds, (node, document) => {
                  if (nextOpacity !== undefined && Number.isFinite(nextOpacity)) updateSelectionColorOpacity(node, editableGroup, nextOpacity, includeGradients)
                  replaceSelectionColor(node, editableUses, color, instanceLinked, document)
                }, tr(instanceLinked ? '覆盖实例颜色' : '修改选区颜色'))
              }} />}
        </>}
        {opacity !== undefined && combineOpacity && !allLocked && (
          <input
            type="range"
            className="sketch-selection-opacity-slider"
            aria-label={en ? 'Selection color opacity slider' : '选区颜色不透明度滑块'}
            min={0}
            max={100}
            step={1}
            value={Math.round((typeof opacity === 'number' ? opacity : (avgOpacity ?? 0.5)) * 100)}
            onPointerDown={event => {
              if (event.button !== 0 || editor.state.busy || editor.interactionActive) return
              cancelledSliderRef.current = null
              if (!commitPendingEdits(editor)) return
              const currentSlider = Number(event.currentTarget.value)
              const baseline = captureSelectionColorOpacities(doc, editableGroup, includeGradients)
              editor.begin('调整选区颜色相对不透明度')
              if (!editor.interactionActive) return
              sliderDragRef.current = {
                rowKey, startSlider: currentSlider, baseline,
                pointerId: event.pointerId, session: editor.sessionGeneration, target: event.currentTarget,
              }
              capturePointerIds(event.currentTarget, [event.pointerId])
            }}
            onPointerUp={event => {
              if (cancelledSliderRef.current?.rowKey === rowKey && cancelledSliderRef.current.pointerId === event.pointerId) {
                cancelledSliderRef.current = null
                return
              }
              if (sliderDragRef.current?.rowKey === rowKey && sliderDragRef.current.pointerId === event.pointerId)
                finishSliderDrag(false)
            }}
            onPointerCancel={event => {
              if (cancelledSliderRef.current?.rowKey === rowKey && cancelledSliderRef.current.pointerId === event.pointerId) {
                cancelledSliderRef.current = null
                return
              }
              if (sliderDragRef.current?.rowKey === rowKey && sliderDragRef.current.pointerId === event.pointerId)
                finishSliderDrag(true)
            }}
            onLostPointerCapture={event => {
              if (sliderDragRef.current?.rowKey === rowKey && sliderDragRef.current.pointerId === event.pointerId)
                finishSliderDrag(true, true)
            }}
            onKeyDown={event => {
              if (cancelledSliderRef.current?.rowKey === rowKey && ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown'].includes(event.key)) {
                cancelledSliderRef.current = null
              }
            }}
            onBlur={() => { if (sliderDragRef.current?.rowKey === rowKey) finishSliderDrag(true, true) }}
            onChange={event => {
              if (cancelledSliderRef.current?.rowKey === rowKey) {
                event.currentTarget.value = String(cancelledSliderRef.current.startSlider)
                return
              }
              if (!editableIds.length) return
              const nextVal = Number(event.currentTarget.value)
              const activeDrag = sliderDragRef.current?.rowKey === rowKey ? sliderDragRef.current : null
              const baseline = activeDrag?.baseline ?? captureSelectionColorOpacities(doc, editableGroup, includeGradients)
              const startSlider = activeDrag?.startSlider ?? Math.round((typeof opacity === 'number' ? opacity : (avgOpacity ?? 0.5)) * 100)
              const delta = (nextVal - startSlider) / 100
              editor.updateProperties(
                editableIds,
                node => shiftSelectionColorOpacity(node, editableGroup, delta, baseline, includeGradients),
                '调整选区颜色相对不透明度',
              )
            }}
          />
        )}
        {opacity !== undefined && <label className="sketch-selection-opacity" title={references}>
          <DraftInput aria-label={en ? 'Selection color opacity' : '选区颜色不透明度'} inputMode="decimal" disabled={allLocked}
            placeholder={en ? 'Mixed' : '混合'} onFocus={event => event.currentTarget.select()}
            value={opacity === 'mixed' ? '' : String(Number((100 * opacity).toFixed(2)))}
            normalize={text => text.trim().replace(/%$/, '').trim()}
            validate={text => /^(?:[0-9]+(?:[.][0-9]*)?|[.][0-9]+)$/.test(text) && Number(text) <= 100}
            onCommit={text => {
              if (!editableIds.length) return
              sliderDragRef.current = null
              editor.updateProperties(editableIds,
                node => updateSelectionColorOpacity(node, editableGroup, Number(text) / 100, includeGradients), '修改选区颜色不透明度')
            }} />
          <span aria-hidden="true">%</span>
        </label>}
        <span className={opacity === undefined ? "selection-color-count" : "sr-only selection-color-count"} title={references} aria-label={references}>{uiMode === 'figma' ? count : references}</span>
        <button type="button" className="selection-color-select" aria-label={tr("选择使用此颜色的图层")} title={tr("选择使用此颜色的图层")}
          onClick={() => selectLayersUsingColor(editor, group)}>
          <ChevronRight size={14} />
        </button>
        {linked && altDown && hoveredRow === rowKey && editableIds.length > 0 && <button type="button"
          className="selection-color-reset-overrides"
          aria-label={en ? 'Reset Overrides' : '重置覆盖'}
          title={en ? 'Reset Overrides' : '重置覆盖'} onClick={() => {
            if (!editableIds.length) return
            editor.updateProperties(editableIds, (node, document) => resetSelectionColorOverrides(document, node, editableUses), tr('重置颜色覆盖'))
          }}>{en ? 'Reset Overrides' : '重置覆盖'}</button>}
        {linked && <button type="button" className="selection-color-convert" disabled={allLocked}
          aria-label={tr("转为本地颜色")}
          title={`${tr("转为本地颜色")} · ${tr("保留当前外观；所在填充、描边或效果列表的共享样式将转为本地属性")}`} onClick={() => {
          if (!editableIds.length) return
          editor.updateProperties(editableIds, (node, document) => replaceSelectionColor(node, editableUses, group.color, true, document), tr('将选区颜色转为本地覆盖'))
        }}><Link2Off size={14} aria-hidden="true" /></button>}
      </div>
    })}
    {expanded && gradients.map(gradient => {
      const slotKey = gradient.uses.map(use => `${use.id}:${use.path}`).sort().join('\0')
      return <SelectionGradientRow
        key={slotKey || gradient.key}
        editor={editor}
        doc={doc}
        gradient={gradient}
        parents={parents}
        protectedScope={protectedScope}
        panelReadOnly={panelReadOnly}
        selectionLocked={selectionLocked}
        uiMode={uiMode}
        en={en}
        tr={tr}
        clearHover={clearHover}
      />
    })}
    {expanded && capped && !showAll && <button type="button" className="sketch-selection-colors-show-all"
      onClick={() => { if (commitPendingEdits(editor)) setShowAllFor(selection) }}>{en ? 'Show All' : '显示全部'}</button>}
  </section>
})

function SelectionGradientRow({
  editor,
  doc,
  gradient,
  parents,
  protectedScope,
  panelReadOnly,
  selectionLocked,
  uiMode,
  en,
  tr,
  clearHover,
}: {
  editor: Editor
  doc: DesignDocument
  gradient: SelectionGradient
  parents: ParentMap
  protectedScope: ProtectedNodeScope
  panelReadOnly: boolean
  selectionLocked: boolean
  uiMode: 'figma' | 'sketch'
  en: boolean
  tr: (text: string) => string
  clearHover: () => void
}) {
  const triggerRef = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(false)
  const gradientIds = selectionColorLayerIds(gradient, doc)
  const count = gradient.uses.length
  const references = en ? `${count} ${count === 1 ? 'reference' : 'references'}` : `${count} 处`
  const kindLabel = gradient.kind === 'linear' ? (en ? 'Linear gradient' : '线性渐变')
    : gradient.kind === 'radial' ? (en ? 'Radial gradient' : '径向渐变')
    : gradient.kind === 'angular' ? (en ? 'Angular gradient' : '角度渐变')
    : (en ? 'Diamond gradient' : '菱形渐变')
  const preview = gradientPreview({
    kind: gradient.kind,
    angle: gradient.angle,
    transform: gradient.transform,
    stops: gradient.stops,
    colorInterpolation: gradient.colorInterpolation,
  })
  const linked = gradient.uses.some(use => use.linked)
  const editableUses = (panelReadOnly || selectionLocked)
    ? []
    : gradient.uses.filter(use =>
        !isEffectivelyLocked(doc, use.id, parents) &&
        !selectionColorOverrideLocked(doc, parents, use.id, use.field) &&
        protectedNodeReason(doc, use.id, protectedScope) === null)
  const editableIds = [...new Set(editableUses.map(use => use.id))]
  const allLocked = panelReadOnly || selectionLocked || editableIds.length === 0
  const instanceLinked = linked && gradient.uses.every(use => {
    const useNode = doc.nodes[use.id]
    return !!useNode && (!!useNode.instanceOrigin || !!useNode.instance)
  })
  const editDisabled = allLocked || (linked && !instanceLinked)
  const currentPaint: Paint = {
    ...createPaint(gradient.color, gradient.kind),
    angle: gradient.angle,
    stops: gradient.stops.map(stop => ({ ...stop })),
    opacity: gradient.opacity ?? 1,
    ...(gradient.transform ? { transform: [...gradient.transform] as Paint['transform'] } : {}),
    ...(gradient.colorInterpolation ? { colorInterpolation: gradient.colorInterpolation } : {}),
    ...(gradient.spreadMethod ? { spreadMethod: gradient.spreadMethod } : {}),
  }
  const applyGradient = (next: Paint, detach = instanceLinked) => {
    if (!editableIds.length) return
    editor.updateProperties(
      editableIds,
      (node, document) => replaceSelectionGradient(node, editableUses, next, detach, document),
      tr(detach ? '覆盖实例颜色' : '修改选区颜色'),
    )
  }
  useEffect(() => {
    if (editDisabled && open) setOpen(false)
  }, [editDisabled, open])
  return <div className="selection-color-row selection-gradient-row"
    data-selection-gradient={gradient.kind} data-selection-gradient-color={gradient.color} data-selection-color={`gradient:${gradient.kind}`}
    onPointerEnter={() => editor.set({ sketchColorHover: gradientIds })}
    onPointerLeave={clearHover}>
    <button
      ref={triggerRef}
      type="button"
      className="selection-gradient-swatch selection-gradient-trigger"
      aria-label={en ? `Edit ${kindLabel}` : `编辑${kindLabel}`}
      title={`${kindLabel} · ${gradient.stops.map(stop => stop.color).join(' → ')}`}
      aria-haspopup="dialog"
      aria-expanded={open}
      disabled={editDisabled}
      style={{ background: preview, width: 22, height: 14, borderRadius: 4 }}
      onClick={event => {
        event.preventDefault()
        if (editDisabled || event.currentTarget.matches(':disabled')) return
        if (editor.interactionActive || !commitPendingEdits(editor)) return
        setOpen(prev => !prev)
      }}
    />
    {open && !editDisabled && <GradientPaintDialog
      trigger={triggerRef}
      paint={currentPaint}
      onChange={next => applyGradient(next)}
      onKind={(kind, patch) => {
        if (isEditableGradient(kind)) {
          applyGradient({ ...currentPaint, ...patch, kind })
        } else if (kind === 'solid') {
          setOpen(false)
          applyGradient({ ...currentPaint, ...patch, kind: 'solid' })
        }
      }}
      onClose={() => setOpen(false)}
    />}
    <span className="selection-gradient-label" title={`${kindLabel} · ${gradient.stops.map(stop => stop.color).join(' → ')}`}>{kindLabel}</span>
    <span className="selection-color-count" title={references} aria-label={references}>{uiMode === 'figma' ? count : references}</span>
    <button type="button" className="selection-color-select"
      aria-label={tr("选择使用此颜色的图层")} title={tr("选择使用此颜色的图层")}
      onClick={() => { if (commitPendingEdits(editor) && gradientIds.length) editor.select(gradientIds) }}>
      <ChevronRight size={14} />
    </button>
    {linked && <button type="button" className="selection-color-convert" disabled={allLocked}
      aria-label={tr("转为本地颜色")}
      title={`${tr("转为本地颜色")} · ${tr("保留当前外观；所在填充、描边或效果列表的共享样式将转为本地属性")}`}
      onClick={() => {
        if (!editableIds.length) return
        editor.updateProperties(
          editableIds,
          (node, document) => replaceSelectionGradient(node, editableUses, currentPaint, true, document),
          tr('将选区颜色转为本地覆盖'),
        )
      }}><Link2Off size={14} aria-hidden="true" /></button>}
  </div>
}

function selectLayersUsingColor(editor: Editor, group: SelectionColor) {
  if (!commitPendingEdits(editor)) return
  const ids = selectionColorLayerIds(group, editor.state.doc)
  if (ids.length) editor.select(ids)
}
