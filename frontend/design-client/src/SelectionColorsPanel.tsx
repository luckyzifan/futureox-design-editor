import { usePropertyText } from './property-interface-messages'
import { parseHex, paintReadout, rgbToHsl } from './color-field'
import { GamutBadge } from './ColorPickerPopover'
import { displayColorHex } from './color'
import { useEffect, useMemo, useState } from 'react'
import { ChevronDown, ChevronRight, ListFilter } from 'lucide-react'
import type { Editor } from './engine'
import { DraftInput } from './DraftInput'
import { ColorInput } from './ColorInput'
import { commitPendingEdits } from './pending-edits'
import { useInterfacePreferences } from './interface-preference'
import { selectionColors, replaceSelectionColor, selectionColorLayerIds, selectionColorOpacity, updateSelectionColorOpacity, type SelectionColor } from './selection-colors'

export function SelectionColorsPanel({ editor }: { editor: Editor }) {
  const { locale, tr } = usePropertyText()
  const { uiMode } = useInterfacePreferences()
  const { doc, selection } = editor.state
  const sketch = uiMode === 'sketch', en = locale === 'en'
  const [expanded, setExpanded] = useState(true)
  const [sort, setSort] = useState('frequency')
  const clearHover = () => {
    if (editor.state.sketchColorHover) editor.set({ sketchColorHover: undefined })
  }
  useEffect(() => {
    if (!sketch) return
    window.addEventListener('blur', clearHover)
    return () => { window.removeEventListener('blur', clearHover); clearHover() }
  }, [editor, sketch])
  const pathOf = (group: SelectionColor) => {
    const variable = group.variable && doc.designSystem?.variables[group.variable]
    return variable ? [doc.designSystem?.collections[variable.collection]?.name, variable.name].filter(Boolean).join(' / ') : ''
  }
  const groups = useMemo(() => {
    const colors = selectionColors(doc, selection, sketch)
    if (!sketch) return colors
    // Sketch shows the section for one container with colors inside it, or
    // for several layers. One plain layer edits its own colors in its style list.
    if (selection.length === 1) {
      const only = doc.nodes[selection[0]]
      if (!only?.children.length || !colors.some(group => group.uses.some(use => use.id !== only.id)))
        return colors.filter(group => group.variable)
    }
    const hue = (value: string) => {
      const rgb = parseHex(displayColorHex(value) || '')
      return rgb ? rgbToHsl(...rgb).h : -1
    }
    return colors.sort((a, b) =>
      Number(!!b.variable) - Number(!!a.variable) ||
      (sort === 'path' ? pathOf(a).localeCompare(pathOf(b)) :
        sort === 'hue' ? hue(a.color) - hue(b.color) : 0) ||
      b.uses.length - a.uses.length)
  }, [doc, selection, sketch, sort])
  if (!groups.length) return null
  return <section aria-label={tr("选区颜色")}><h3>{tr("选区颜色")}<small>{groups.length}</small>
      {sketch && <span className="sketch-color-options">
        <label className="sketch-selection-sort" title={en ? 'Sort colors' : '颜色排序'}>
          <ListFilter size={14} aria-hidden />
          <select value={sort} aria-label={en ? 'Sort colors' : '颜色排序'} onChange={event => { clearHover(); setSort(event.target.value) }}>
            <option value="frequency">{en ? 'Frequency' : '使用频率'}</option>
            <option value="hue">{en ? 'Hue' : '色相'}</option>
            <option value="path">{en ? 'Variable path' : '变量路径'}</option>
          </select>
        </label>
        <button type="button" aria-label={en ? 'Show selection colors' : '显示选区颜色'} aria-expanded={expanded}
          onClick={() => { clearHover(); setExpanded(value => !value) }}>
          {expanded ? <ChevronDown size={14}/> : <ChevronRight size={14}/>}
        </button>
      </span>}
    </h3>
    {(!sketch || expanded) && groups.map((group, index) => {
      const linked = group.uses.some(use => use.linked)
      const opacity = sketch && !linked ? selectionColorOpacity(doc, group) : undefined
      const count = group.uses.length
      const references = locale === 'en' ? `${count} ${count === 1 ? 'reference' : 'references'}` : `${count} 处`
      return <div className="selection-color-row" data-selection-color={group.color} key={JSON.stringify([group.color, group.variable])}
        onPointerEnter={sketch ? () => editor.set({ sketchColorHover: selectionColorLayerIds(group) }) : undefined}
        onPointerLeave={sketch ? clearHover : undefined}>
        {linked ? <span className="linked-color" title={pathOf(group) || `${paintReadout(group.color)} (${group.color})`}>
          {!pathOf(group) && <GamutBadge color={group.color} />}
          {pathOf(group) || paintReadout(group.color)}
        </span> :
          <ColorInput editableHex label={`${tr("选区颜色")} ${index + 1}`} value={group.color} onChange={color => editor.updateProperties(
            [...new Set(group.uses.map(use => use.id))], node => replaceSelectionColor(node, group.uses, color), '修改选区颜色')} />}
        {opacity !== undefined && <label className="sketch-selection-opacity" title={references}>
          <DraftInput aria-label={en ? 'Selection color opacity' : '选区颜色不透明度'} inputMode="decimal"
            placeholder={en ? 'Mixed' : '混合'} onFocus={event => event.currentTarget.select()}
            value={opacity === 'mixed' ? '' : String(Number((100 * opacity).toFixed(2)))}
            normalize={text => text.trim().replace(/%$/, '').trim()}
            validate={text => /^(?:[0-9]+(?:[.][0-9]*)?|[.][0-9]+)$/.test(text) && Number(text) <= 100}
            onCommit={text => editor.updateProperties(selectionColorLayerIds(group),
              node => updateSelectionColorOpacity(node, group, Number(text) / 100), '修改选区颜色不透明度')} />
          <span aria-hidden="true">%</span>
        </label>}
        <span className={opacity === undefined ? "selection-color-count" : "sr-only selection-color-count"} title={references} aria-label={references}>{uiMode === 'figma' ? count : references}</span>
        <button type="button" className="selection-color-select" aria-label={tr("选择使用此颜色的图层")} title={tr("选择使用此颜色的图层")}
          onClick={() => selectLayersUsingColor(editor, group)}>
          <ChevronRight size={13} />
        </button>
        {linked && <button type="button" title={tr("保留当前外观；所在填充、描边或效果列表的共享样式将转为本地属性")} onClick={() => editor.updateProperties(
          [...new Set(group.uses.map(use => use.id))], node => replaceSelectionColor(node, group.uses, group.color, true), '将选区颜色转为本地覆盖')}>{tr("转为本地颜色")}</button>}
      </div>
    })}
  </section>
}

function selectLayersUsingColor(editor: Editor, group: SelectionColor) {
  if (!commitPendingEdits(editor)) return
  const ids = selectionColorLayerIds(group)
  if (ids.length) editor.select(ids)
}
