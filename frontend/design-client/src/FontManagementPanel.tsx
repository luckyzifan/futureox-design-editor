import { usePropertyText, fontEditStatus, propertyStatusText, type PropertyStatus } from './property-interface-messages'
import { useMemo, useRef, useState, useSyncExternalStore } from 'react'
import type { Editor } from './engine'
import type { DesignDocument } from './model'
import { documentTransitionNodeIds } from './document-patch'
import { immutableDocument } from './immutable-document'
import { SystemFontPicker } from './SystemFontPicker'
import { useHostLocalFonts } from './FigmaFontPicker'
import { applySelectionFont, documentFontChoices, replaceFontReferences, searchFontChoices, unmatchedEditableSourceFontRequests } from './font-management'
import { abeezeeAbsentFaceDiagnosis, resolveListedFace } from './font-catalog'
import { loadBundledCjkTypeface } from './bundled-import-fonts'
import { bundledCjkFaceById, documentFontBudgetAllows } from './bundled-cjk-fonts'
import { suggestDocumentFont, substituteMissingFonts, suggestionNote, type FontDecision } from './font-substitution'
import { commitPendingEdits } from './pending-edits'
import type { FontResource, SourceFontRequest } from './font-matching'

function hasFontSourceRelevantChange(before: DesignDocument, after: DesignDocument, changed: ReadonlySet<string>): boolean {
  for (const id of changed) {
    const a = before.nodes[id], b = after.nodes[id]
    if (!a || !b) return true
    if (a.kind !== b.kind || a.locked !== b.locked || a.children !== b.children ||
        a.styleRefs !== b.styleRefs || a.instance !== b.instance || a.instanceOrigin !== b.instanceOrigin ||
        a.textStyle !== b.textStyle || a.textRuns !== b.textRuns) return true
  }
  return false
}

/** Metadata-only panel: no eager font loading, glyph previews, or camera subscriptions. */
export function FontManagementPanel({ editor, ids, includeNative = true, detachSharedStyle, onDetachSharedStyleChange }: { editor: Editor; ids?: string[]; includeNative?: boolean; detachSharedStyle?: boolean; onDetachSharedStyleChange?: (value: boolean) => void }) {
  const { locale, tr } = usePropertyText()
  const { doc, selection } = useSyncExternalStore(editor.subscribe, editor.panelSnapshot)
  const selected = ids || selection
  const choices = useMemo(() => documentFontChoices(doc, locale), [doc.fonts, locale])
  const [query, setQuery] = useState(''), [target, setTarget] = useState('default'), [source, setSource] = useState('default')
  const [scope, setScope] = useState('selection'), [fallbacks, setFallbacks] = useState(false), [localDetach, setLocalDetach] = useState(false)
  const detach = detachSharedStyle ?? localDetach
  const setDetach = onDetachSharedStyleChange || setLocalDetach
  const [message, setMessage] = useState<PropertyStatus>('')
  const [missingOverrides, setMissingOverrides] = useState<Record<string, string>>({})
  const filtered = useMemo(() => searchFontChoices(choices, query), [choices, query])
  const confirming = useRef(false)
  const missingRequestsCache = useRef<{ doc: DesignDocument; requests: SourceFontRequest[] } | null>(null)
  const rawMissingRequests = useMemo(() => {
    const prev = missingRequestsCache.current
    if (prev && prev.doc === doc) return prev.requests
    if (prev && import.meta.env.VITE_DESIGN_EARLY_AUTHORITATIVE_SYNC !== '0' &&
        prev.doc.id === doc.id && prev.doc.pages === doc.pages && prev.doc.designSystem === doc.designSystem &&
        immutableDocument(prev.doc) && immutableDocument(doc)) {
      const changed = documentTransitionNodeIds(prev.doc, doc) ?? documentTransitionNodeIds(doc, prev.doc)
      if (changed && !hasFontSourceRelevantChange(prev.doc, doc, changed)) {
        missingRequestsCache.current = { doc, requests: prev.requests }
        return prev.requests
      }
    }
    const requests = unmatchedEditableSourceFontRequests(doc)
    missingRequestsCache.current = { doc, requests }
    return requests
  }, [doc])
  const localFonts = useHostLocalFonts(rawMissingRequests.some(req => !req.digest))
  const missingNames = useMemo(() => {
    const names = new Set<string>()
    for (const req of rawMissingRequests) {
      if (req.digest || !resolveListedFace(req.name, localFonts)) names.add(req.name)
    }
    return [...names]
  }, [localFonts, rawMissingRequests])
  const missing = useMemo(() => {
    const faces = choices.map(font => ({ id: font.id, family: font.family, style: font.style, postscript: font.postscript }))
    return missingNames.map(name => ({ name, suggestion: suggestDocumentFont(name, faces) }))
  }, [choices, missingNames])
  const replacementFor = (item: (typeof missing)[number]) => {
    const custom = missingOverrides[item.name]
    const suggested = item.suggestion.fontId || 'default'
    if (custom && (custom === suggested || choices.some(font => font.id === custom))) return custom
    return suggested
  }
  const confirmMissing = async (items: typeof missing) => {
    if (confirming.current || !commitPendingEdits(editor)) return
    confirming.current = true
    const source = editor.state.doc
    const session = editor.sessionGeneration
    const stillCurrent = () => editor.sessionGeneration === session && editor.state.doc === source
    const signal = new AbortController().signal
    try {
      const decisions: FontDecision[] = []
      const loaded = new Map<string, FontResource>()
      let pendingBytes = 0
      for (const item of items) {
        const fontId = replacementFor(item)
        const face = bundledCjkFaceById(fontId)
        if (!face || Object.hasOwn(source.fonts ?? {}, fontId) || loaded.has(fontId)) {
          decisions.push({ name: item.name, fontId })
          continue
        }
        if (!documentFontBudgetAllows(source.fonts, face, pendingBytes, loaded.size)) {
          setMessage({ zh: '替换所需的字体超出文档容量。请分次或选择其他字体。', en: 'The replacement exceeds the document font capacity. Select fewer faces or use different fonts.' })
          return
        }
        try {
          const resource = await loadBundledCjkTypeface(fontId, signal)
          if (!stillCurrent()) return
          decisions.push({ name: item.name, fontId, resource })
          loaded.set(fontId, resource)
          pendingBytes += face.bytes
        } catch {
          if (stillCurrent()) setMessage({ zh: '无法验证内置字体，未替换文档字体。', en: 'The bundled font could not be verified. Document fonts were kept.' })
          return
        }
      }
      if (!stillCurrent()) return
      const result = substituteMissingFonts(editor, decisions)
      setMessage(result.status === 'blocked' || result.status === 'rejected' ? result.message : {
        zh: result.message,
        en: `Confirmed ${result.changedReferences} missing-font ${result.changedReferences === 1 ? 'reference' : 'references'} in ${result.changedNodes} text ${result.changedNodes === 1 ? 'layer' : 'layers'}.`,
      })
    } finally {
      confirming.current = false
    }
  }
  const textIds = useMemo(() => selected.filter(id => doc.nodes[id]?.kind === 'text'), [doc.nodes, selected])
  const available = (id: string) => choices.some(font => font.id === id)
  const targetId = available(target) ? target : 'default', sourceId = available(source) ? source : 'default'
  const options = filtered.some(font => font.id === targetId) ? filtered : [...filtered, choices.find(font => font.id === targetId)!]
  return <section aria-label={tr("字体管理")} className="font-management-panel">
    <label className="font-management-search">{tr("搜索文档字体")}<input aria-label={tr("搜索文档字体")} placeholder={tr("名称、样式或 PostScript")} value={query} onChange={event => setQuery(event.target.value)} /></label>
    <label className="labeled-select">{tr("目标字体")}<select aria-label={tr("目标字体")} value={targetId} onChange={event => setTarget(event.target.value)}>
      {options.map(font => <option key={font.id} value={font.id}>{font.family}{font.style ? ` · ${font.style}` : ''}</option>)}
    </select></label>
    <label><input type="checkbox" checked={detach} onChange={event => setDetach(event.target.checked)} />{tr("转为本地文字样式")}</label>
    <button type="button" disabled={!textIds.length} onClick={() => setMessage(fontEditStatus(applySelectionFont(editor, textIds, targetId, { detachSharedStyle: detach }), 'apply'))}>{locale === 'en' ? `Apply to selected text (${textIds.length})` : `应用所选文字（${textIds.length}）`}</button>
    <small>{tr("应用后将统一所选文字的字体，保留字号、字重和颜色。")}</small>
    {includeNative && <SystemFontPicker editor={editor} ids={textIds} detachSharedStyle={detach} />}
    {missing.length > 0 && <details open><summary>{tr('缺失字体')} ({missing.length})</summary>
      <small>{tr('下列原字体没有对应的字体文件。确认后才替换，不会下载或安装字体。本机若已安装同名字体，用「匹配文档原字体」。')}</small>
      {missing.map(item => {
        const suggestion = item.suggestion
        const note = suggestionNote(suggestion.kind, suggestion.scripts)
        const absent = abeezeeAbsentFaceDiagnosis(item.name)
        const bundledFamily = suggestion.family
        const label = absent
          ? (locale === 'en' ? `ABeeZee does not include ${item.name}. Regular line breaks are not this request.` : absent)
          : note === 'exact' ? tr('与文档中的字体一致') : note === 'nearest' ? tr('同一家族里最接近的字重')
          : bundledFamily ? (locale === 'en' ? `Script-matched bundled ${bundledFamily}.` : `按脚本使用内置 ${bundledFamily}。`)
          : note === 'han-variant' ? tr('内置 Noto Sans SC。繁体、日文或韩文可能显示简体字形') : tr('没有同名字体。内置 Noto Sans SC 能显示文字，但字宽和字形会不同')
        const selectedReplacement = replacementFor(item)
        const suggestedId = suggestion.fontId || 'default'
        const hasSuggestedChoice = choices.some(font => font.id === suggestedId)
        return <div key={item.name} style={{ display: 'flex', justifyContent: 'space-between', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          <span>{item.name}<br /><small>{label}</small></span>
          <select
            aria-label={locale === 'en' ? `Replacement font for ${item.name}` : `替换 ${item.name} 的字体`}
            value={selectedReplacement}
            onChange={event => {
              const nextFontId = event.currentTarget.value
              setMissingOverrides(prev => ({ ...prev, [item.name]: nextFontId }))
            }}
          >
            {!hasSuggestedChoice && (
              <option value={suggestedId}>
                {suggestion.family || suggestedId}{locale === 'en' ? ' (Suggested)' : '（建议）'}
              </option>
            )}
            {choices.map(font => (
              <option key={font.id} value={font.id}>
                {font.family}{font.style ? ` · ${font.style}` : ''}
              </option>
            ))}
          </select>
          <button type="button" onClick={() => void confirmMissing([item])}>{tr('替换这一项')}</button>
        </div>
      })}
      <button type="button" onClick={() => void confirmMissing(missing)}>{tr('用建议字体替换全部')}</button>
    </details>}
    <details><summary>{tr("按原字体批量替换")}</summary>
      <label className="labeled-select">{tr("范围")}<select aria-label={tr("字体替换范围")} value={scope} onChange={event => setScope(event.target.value)}>
        <option value="selection">{tr("所选文字")}</option><option value="document">{tr("整个文档")}</option>
      </select></label>
      <label className="labeled-select">{tr("原字体")}<select aria-label={tr("原字体")} value={sourceId} onChange={event => setSource(event.target.value)}>
        {choices.map(font => <option key={font.id} value={font.id}>{font.family}{font.style ? ` · ${font.style}` : ''}</option>)}
      </select></label>
      <label><input aria-label={tr("同时替换后备字体")} type="checkbox" checked={fallbacks} onChange={event => setFallbacks(event.target.checked)} />{tr("同时替换后备字体")}</label>
      <button type="button" disabled={sourceId === targetId || (scope === 'selection' && !textIds.length)} onClick={() => setMessage(fontEditStatus(replaceFontReferences(editor, scope === 'document' ? { kind: 'document' } : { kind: 'selection', ids: textIds }, sourceId, targetId, { includeFallbacks: fallbacks, detachSharedStyle: detach }), 'replace'))}>{tr("替换匹配的字体")}</button>
      <small>{tr("仅替换匹配引用，保留混排。文档范围跳过锁定图层；组件继承继续跟随主组件。共享样式默认保留，勾选后才转为本地覆盖。")}</small>
    </details>
    <small>{tr("未覆盖的字形由已有后备字体和内置字体处理；内置与导入字体仅保留在本机，不会联网下载。")}</small>
    {message && <p role="status">{propertyStatusText(message, locale)}</p>}
  </section>
}
