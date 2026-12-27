import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { useEditorPanelSlice } from './editor-selectors'
import { createPortal } from 'react-dom'
import { Check, Crosshair, X } from 'lucide-react'
import type { DesignCheckScope, DesignCheckVisual } from './check-designs-request'
import type { Editor } from './engine'
import { AppSelect } from './AppSelect'
import { useFigmaDevMode } from './figma-dev-mode'
import { kernelLayout } from './kernel/picking'
import { useInterfacePreferences } from './interface-preference'
import { hasPendingEdits } from './pending-edits'
import { isProtectedPage } from './protected-node'
import { shortcutPlatform } from './shortcut-profiles'
import {
  applyDesignCheckFixes, checkDesigns, designCheckCategories, draftDesignCheckPreview,
  type DesignCheckCategory, type DesignCheckChoice, type DesignCheckReport, type DesignCheckRow,
} from './design-ai/check-designs'
import './check-designs.css'

const categories = {
  colors: ['颜色', 'Colors'],
  dimensions: ['尺寸', 'Dimensions'],
  typography: ['文字', 'Typography'],
  components: ['组件', 'Components'],
} as const
const reasons = {
  'excluded-library': ['来源库未加入本次检查', 'Source library is excluded from this check'],
  'missing-library': ['来源库未加入文件', 'Source library is missing from this document'],
  'detached-component': ['组件已与来源库分离', 'Component detached from its source library'],
} as const
const fields: Record<string, readonly [string, string]> = {
  width: ['宽度', 'Width'], height: ['高度', 'Height'], opacity: ['不透明度', 'Opacity'],
  cornerRadius: ['圆角', 'Corner radius'], fontSize: ['字号', 'Font size'], textStyle: ['文字样式', 'Text style'],
  'layout.gap': ['间距', 'Gap'], 'layout.lineGap': ['换行间距', 'Line gap'],
  'textStyle.weight': ['字重', 'Weight'], 'textStyle.lineHeight': ['行高', 'Line height'],
  'textStyle.letterSpacing': ['字间距', 'Letter spacing'], 'textStyle.paragraphSpacing': ['段间距', 'Paragraph spacing'],
  'textStyle.paragraphIndent': ['段落缩进', 'Paragraph indent'],
  'sizing.minWidth': ['最小宽度', 'Minimum width'], 'sizing.maxWidth': ['最大宽度', 'Maximum width'],
  'sizing.minHeight': ['最小高度', 'Minimum height'], 'sizing.maxHeight': ['最大高度', 'Maximum height'],
  fills: ['填充样式', 'Fill style'], strokes: ['描边样式', 'Stroke style'], effects: ['效果样式', 'Effect style'],
  Source: ['组件来源', 'Component source'], Contrast: ['对比度', 'Contrast'],
}
const pageSize = 50

function fieldText(field: string, language: 0 | 1) {
  if (fields[field]) return fields[field][language]
  const index = Number(field.split('.').find(part => /^\d+$/.test(part))) + 1
  if (!Number.isFinite(index)) return field
  const english = language === 1
  if (field.startsWith('layout.padding.')) return english ? `Padding ${index}` : `内边距 ${index}`
  if (field.startsWith('radii.')) return english ? `Corner ${index}` : `圆角 ${index}`
  if (field.startsWith('fills.')) return field.endsWith('color')
    ? (english ? `Fill ${index}` : `填充 ${index}`)
    : (english ? `Fill ${index} opacity` : `填充 ${index} 不透明度`)
  if (field.startsWith('strokeWeights.')) {
    const sides = english
      ? ['Top stroke', 'Right stroke', 'Bottom stroke', 'Left stroke']
      : ['上描边宽度', '右描边宽度', '下描边宽度', '左描边宽度']
    return sides[index - 1] ?? (english ? `Stroke weight ${index}` : `描边宽度 ${index}`)
  }
  return field.endsWith('color') ? (english ? `Stroke ${index}` : `描边 ${index}`)
    : (english ? `Stroke ${index} width` : `描边 ${index} 宽度`)
}

function formatRowMessage(row: DesignCheckRow, language: 0 | 1): string {
  if (row.reason) return reasons[row.reason][language]
  const raw = String(row.current)
  if (language === 0 && row.field === 'Contrast') {
    const match = /^Contrast ratio ([\d.]+):1 fails WCAG (AA|AAA) \(([\d.]+):1 required\)\.$/.exec(raw)
    if (match) return `对比度 ${match[1]}:1 未达到 WCAG ${match[2]} 标准（需要 ${match[3]}:1）。`
  }
  return raw
}

export function CheckDesignsPanel({ editor, scope, close, onVisual }: {
  editor: Editor
  scope: DesignCheckScope
  close: () => void
  onVisual: (value: DesignCheckVisual | undefined) => void
}) {
  const { locale, uiMode } = useInterfacePreferences()
  const devMode = useFigmaDevMode()
  const language = locale === 'en' ? 1 : 0
  const en = language === 1
  const title = en ? 'Check designs' : '检查设计'
  const doc = useEditorPanelSlice(editor, panel => panel.doc, Object.is)
  const readOnly = editor.readOnly || (uiMode === 'figma' && devMode) || isProtectedPage(doc, scope.pageId)
  const [excludedLibraries, setExcludedLibraries] = useState<ReadonlySet<string>>(() => new Set())
  const libraries = useMemo(() => {
    const active = new Set<string>()
    for (const id of Object.keys(doc.designSystem?.libraries ?? {})) {
      if (!excludedLibraries.has(id)) active.add(id)
    }
    return active
  }, [doc.designSystem?.libraries, excludedLibraries])
  const [contrast, setContrast] = useState<'AA' | 'AAA' | null>(null)
  const [tab, setTab] = useState<DesignCheckCategory>()
  const [more, setMore] = useState(1)
  const [error, setError] = useState('')
  const [chosen, setChosen] = useState<{ report: DesignCheckReport; ids: Map<number, string> }>()
  const [roots, setRoots] = useState(scope.nodeIds)
  const dialog = useRef<HTMLElement>(null)
  const closeButton = useRef<HTMLButtonElement>(null)
  const raf = useRef(0)
  const uid = useId()
  useEffect(() => {
    const opener = scope.opener
    closeButton.current?.focus({ preventScroll: true })
    return () => {
      if (opener?.isConnected && !opener.closest('[inert]')) opener.focus({ preventScroll: true })
    }
  }, [scope.opener])
  useEffect(() => () => {
    cancelAnimationFrame(raf.current)
    onVisual(undefined)
  }, [doc, roots, libraries, contrast, onVisual])
  const report = useMemo(() => checkDesigns(doc, { pageId: scope.pageId, nodeIds: roots, libraries, contrast }),
    [doc, scope.pageId, roots, libraries, contrast])
  const active = tab ?? (report.status === 'ok' && designCheckCategories.find(item => report.rows[item].length) || 'colors')
  const rows = report.status === 'ok' ? report.rows[active] : []
  const choiceFor = (row: DesignCheckRow) =>
    (chosen?.report === report ? row.choices.find(c => c.id === chosen.ids.get(row.id)) : undefined) ?? row.choices[0]
  const current = () => editor.sessionGeneration === scope.session && editor.state.page === scope.pageId &&
    editor.state.doc === doc && !editor.state.busy && !editor.interactionActive && !hasPendingEdits(editor)
  const clearVisual = () => { cancelAnimationFrame(raf.current); onVisual(undefined) }
  const showRow = (row: DesignCheckRow, choice?: DesignCheckChoice) => {
    clearVisual()
    if (!current()) return
    const ids = new Set(row.nodeIds)
    onVisual({ base: doc, ids })
    if (readOnly || !choice || !row.editable) return
    raf.current = requestAnimationFrame(() => {
      if (readOnly || editor.readOnly || !current()) return
      try {
        const draft = draftDesignCheckPreview(doc, { row, choice })
        onVisual({ base: doc, ids, preview: kernelLayout(draft) })
      } catch {
        setError(en ? 'This value could not be previewed.' : '无法预览此值。')
      }
    })
  }
  const apply = (items: readonly DesignCheckRow[]) => {
    clearVisual()
    if (readOnly || editor.readOnly) {
      setError(en ? 'Read-only mode cannot apply changes.' : '只读模式下无法应用更改。')
      return
    }
    if (!current()) {
      setError(en ? 'The document changed. Refresh the check and try again.' : '文档已更改，请重新检查后重试。')
      return
    }
    const fixes = items.flatMap(row => {
      const choice = choiceFor(row)
      return row.editable && choice ? [{ row, choice }] : []
    })
    if (!fixes.length) return
    setTab(active)
    const result = editor.change(title, draft => applyDesignCheckFixes(draft, fixes))
    setError(result.status === 'rejected' ? (en ? 'The selected values could not be applied together.' : '选定的值无法一起应用。') : '')
  }
  const recenter = (row: DesignCheckRow) => {
    if (!current()) return
    const ids = row.nodeIds.filter(id => Boolean(doc.nodes[id]))
    if (!ids.length) return
    editor.select(ids)
    const canvas = document.querySelector<HTMLElement>('[data-testid="canvas"]')
    if (!canvas) return
    const entries = editor.entries()
    const matched = ids.flatMap(id => {
      const entry = entries.find(item => item.id === id)
      return entry ? [entry] : []
    })
    if (!matched.length) return
    const left = Math.min(...matched.map(item => item.bounds.x))
    const top = Math.min(...matched.map(item => item.bounds.y))
    const right = Math.max(...matched.map(item => item.bounds.x + item.bounds.width))
    const bottom = Math.max(...matched.map(item => item.bounds.y + item.bounds.height))
    const view = editor.flushPendingView()
    editor.set({ view: { ...view, x: canvas.clientWidth / 2 - view.zoom * ((left + right) / 2),
      y: canvas.clientHeight / 2 - view.zoom * ((top + bottom) / 2) } })
  }
  const refresh = () => {
    clearVisual(); setChosen(undefined); setError(''); setMore(1); setTab(undefined)
    setRoots([...editor.state.selection])
  }
  const appliedRows = readOnly ? [] : rows.filter(row => row.editable && row.choices.length > 0)
  const libraryList = Object.entries(doc.designSystem?.libraries ?? {})
  return createPortal(<div className="check-designs-backdrop">
    <section className="check-designs-panel" ref={dialog} role="dialog" aria-modal="false" aria-labelledby={uid}
      onKeyDown={event => {
        event.stopPropagation()
        if ((shortcutPlatform() === 'mac' ? event.metaKey : event.ctrlKey) && !event.altKey &&
            event.key.toLowerCase() === 'z' && !event.nativeEvent.isComposing) {
          event.preventDefault()
          clearVisual()
          if (!readOnly && !editor.readOnly) {
            if (event.shiftKey) editor.redo(); else editor.undo()
          }
          return
        }
        if (event.key === 'Escape' && !event.defaultPrevented && !event.nativeEvent.isComposing && event.nativeEvent.keyCode !== 229) {
          event.preventDefault()
          if (!event.repeat) close()
        }
      }}>
      <header>
        <h2 id={uid}>{title}</h2>
        <button type="button" ref={closeButton} aria-label={en ? 'Close design check' : '关闭设计检查'} onClick={close}><X size={17} /></button>
      </header>
      <div className="check-designs-settings">
        <button type="button" onClick={refresh}>{en ? 'Refresh selection' : '重新检查选区'}</button>
        <details><summary>{en ? 'Settings' : '设置'}</summary>
          <div className="check-designs-contrast">
            <label htmlFor={`${uid}-contrast`}>{en ? 'Contrast' : '对比度'}</label>
            <AppSelect<'AA' | 'AAA' | ''>
              id={`${uid}-contrast`}
              value={contrast ?? ''}
              ariaLabel={en ? 'Contrast' : '对比度'}
              options={[
                { value: '', label: en ? 'Off' : '关闭' },
                { value: 'AA', label: 'AA' },
                { value: 'AAA', label: 'AAA' },
              ]}
              onChange={value => {
                clearVisual(); setMore(1); setContrast(value === 'AA' || value === 'AAA' ? value : null)
              }}
            />
          </div>
          {libraryList.length > 0 && <fieldset><legend>{en ? 'Libraries' : '组件库'}</legend>
            {libraryList.map(([id, library]) => <label key={id}><input type="checkbox" checked={libraries.has(id)}
              onChange={event => {
                const next = new Set(excludedLibraries)
                if (event.target.checked) next.delete(id); else next.add(id)
                clearVisual(); setMore(1); setExcludedLibraries(next)
              }} /> {library.name}</label>)}
          </fieldset>}
        </details>
      </div>
      {report.status === 'ok' ? <>
        <div className="check-designs-tabs" role="tablist" aria-label={en ? 'Finding categories' : '检查结果分类'}>
          {designCheckCategories.map(category => <button key={category} type="button" role="tab" id={`${uid}-${category}`}
            aria-selected={active === category} aria-controls={`${uid}-findings`}
            onClick={() => { clearVisual(); setMore(1); setTab(category) }}>
            {categories[category][language]} <span>{report.rows[category].length}</span>
          </button>)}
        </div>
        <div className="check-designs-results" id={`${uid}-findings`} role="tabpanel" aria-labelledby={`${uid}-${active}`}>
          {rows.length === 0 && <p className="check-designs-status" role="status"><Check size={16}/>{en ? 'No findings in this category' : '此类别没有待处理项'}</p>}
          {rows.slice(0, more * pageSize).map(row => {
            const choice = choiceFor(row)
            const name = doc.nodes[row.nodeIds[0]]?.name ?? ''
            const label = fieldText(row.field, language)
            const previewLabel = en ? `Preview ${label}` : `预览${label}`
            return <article key={row.id} className="check-designs-row" data-check-field={row.field} data-check-reason={row.reason}
              onPointerEnter={() => showRow(row)} onPointerLeave={clearVisual}>
              <button type="button" className="check-designs-target" onClick={() => recenter(row)} onFocus={() => showRow(row)}>
                <Crosshair size={13} aria-hidden="true"/><span>{label}</span>
                <small title={name}>{name}{row.nodeIds.length > 1 ? ` +${row.nodeIds.length - 1}` : ''}</small>
              </button>
              <p>{formatRowMessage(row, language)}</p>
              {choice && <div className="check-designs-actions">
                <AppSelect
                  ariaLabel={en ? `Suggestion for ${label}` : `${label}的建议`}
                  value={choice.id}
                  disabled={readOnly || !row.editable}
                  options={row.choices.map(item => ({
                    value: item.id,
                    label: `${item.name}${item.name === item.value ? '' : ` · ${item.value}`}${item.exact ? (en ? ' · Match' : ' · 完全匹配') : ''}`,
                  }))}
                  onChange={next => {
                    if (readOnly) return
                    const ids = new Map(chosen?.report === report ? chosen.ids : undefined)
                    ids.set(row.id, next)
                    setChosen({ report, ids })
                    clearVisual()
                  }}
                />
                <button type="button" disabled={readOnly || !row.editable} aria-label={previewLabel}
                  onPointerEnter={() => { if (!readOnly) showRow(row, choice) }} onPointerLeave={() => showRow(row)}
                  onFocus={() => { if (!readOnly) showRow(row, choice) }} onBlur={clearVisual}>{en ? 'Preview' : '预览'}</button>
                <button type="button" disabled={readOnly || !row.editable} onClick={() => apply([row])}>{en ? 'Apply' : '应用'}</button>
              </div>}
            </article>
          })}
          {rows.length > more * pageSize && <button type="button" onClick={() => setMore(count => count + 1)}>{en ? 'Show more' : '显示更多'}</button>}
          {active === 'colors' && report.contrastTruncated && <p role="status">{en ? 'Select fewer layers to review the rest of the contrast findings.' : '请缩小选区以查看其余对比度问题。'}</p>}
        </div>
        <footer>
          <small>{en ? (report.scanned === 1 ? '1 layer checked' : `${report.scanned.toLocaleString(locale)} layers checked`)
            : `已检查 ${report.scanned.toLocaleString(locale)} 个图层`}</small>
          <button type="button" className="primary" disabled={readOnly || !appliedRows.length} onClick={() => apply(appliedRows)}>{en ? 'Apply all' : '全部应用'}</button>
        </footer>
      </> : <p className="check-designs-status" role="alert">{report.status === 'too-many-layers'
        ? (en ? 'Select 25,000 layers or fewer.' : '请选择不超过 25,000 个图层。')
        : (en ? 'Select layers on the current page and refresh.' : '请选择当前页面的图层，然后重新检查。')}</p>}
      {error && <p className="check-designs-error" role="alert">{error}</p>}
    </section>
  </div>, document.body)
}
