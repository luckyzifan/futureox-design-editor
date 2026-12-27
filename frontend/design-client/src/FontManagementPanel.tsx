import { usePropertyText, fontEditStatus, propertyStatusText, type PropertyStatus } from './property-interface-messages'
import { useMemo, useRef, useState } from 'react'
import { useEditorInteractionActive, useEditorPanelSlice, useEditorReadOnly } from './editor-selectors'
import type { Editor } from './engine'
import { useFigmaDevMode } from './figma-dev-mode'
import { useInterfacePreferences } from './interface-preference'
import { SystemFontPicker } from './SystemFontPicker'
import { AppSelect } from './AppSelect'
import { resolveFontStyleResource, useHostLocalFonts } from './FigmaFontPicker'
import {
  applySelectionFont,
  auditDocumentFonts,
  base64DecodedByteLength,
  documentFontChoices,
  embedSourceFont,
  formatFontByteSize,
  matchSourceFontsInDocument,
  missingEditableSourceFontUsage,
  pruneUnusedEmbeddedFonts,
  removeEmbeddedFont,
  replaceFontReferences,
  searchFontChoices,
  unembedFont,
  unmatchedEditableSourceFontUsage,
  type DocumentFontAuditEntry,
} from './font-management'
import { abeezeeAbsentFaceDiagnosis, resolveListedFace } from './font-catalog'
import { bundledImportFonts, loadBundledCjkTypeface, loadBundledTypeface } from './bundled-import-fonts'
import { bundledCjkFaceById, documentFontBudgetAllows } from './bundled-cjk-fonts'
import { suggestDocumentFont, substituteMissingFonts, suggestionNote, type FontDecision } from './font-substitution'
import { commitPendingEdits } from './pending-edits'
import { sourceFonts, type FontResource } from './font-matching'
import type { LocalFontItem } from './font-family-groups'
import { fontAccessStatus } from './SystemFontPicker'

const LOCAL_FONT_PREFIX = 'local:'
const BUNDLED_FONT_PREFIX = 'bundled:'
const MAX_DOCUMENT_FONT_OPTIONS = 16
const MAX_LOCAL_FONT_OPTIONS = 12
const MAX_BUNDLED_FONT_OPTIONS = 12
const MAX_MISSING_ROWS = 8
const localFontChoice = (font: LocalFontItem) => `${LOCAL_FONT_PREFIX}${font.id}`
const localFontLabel = (font: LocalFontItem) => `${font.family}${font.style ? ` · ${font.style}` : ''}`
const bundledFontChoice = (sha: string) => `${BUNDLED_FONT_PREFIX}${sha}-0`
const bundledSearchEntries = bundledImportFonts.map(face => ({
  choice: bundledFontChoice(face.sha),
  fontId: `${face.sha}-0`,
  label: `${face.family} · ${face.style}`,
  search: `${face.family} ${face.style} ${face.postscript}`.toLowerCase(),
}))
const localFontSearchCache = new WeakMap<LocalFontItem, { fields: string; text: string }>()
function localFontSearchText(font: LocalFontItem): string {
  const fields = `${font.family}\u0000${font.style ?? ''}\u0000${font.postscript ?? ''}`
  const cached = localFontSearchCache.get(font)
  if (cached && cached.fields === fields) return cached.text
  const text = `${font.family} ${font.style} ${font.postscript}`.toLowerCase()
  localFontSearchCache.set(font, { fields, text })
  return text
}

/** Metadata-only panel: no eager font loading, glyph previews, or camera subscriptions. */
export function FontManagementPanel({ editor, ids, includeNative = true, detachSharedStyle, onDetachSharedStyleChange }: { editor: Editor; ids?: string[]; includeNative?: boolean; detachSharedStyle?: boolean; onDetachSharedStyleChange?: (value: boolean) => void }) {
  const { locale, tr } = usePropertyText()
  const { uiMode } = useInterfacePreferences()
  const devMode = useFigmaDevMode()
  const { doc, selection, busy } = useEditorPanelSlice(
    editor,
    panel => ({ doc: panel.doc, selection: ids ? undefined : panel.selection, busy: panel.busy }),
    undefined,
    [Boolean(ids)],
  )
  const editorReadOnly = useEditorReadOnly(editor)
  const interactionActive = useEditorInteractionActive(editor)
  const readOnly = editorReadOnly || editor.readOnly || (uiMode === 'figma' && devMode)
  const writeBlocked = readOnly || busy || editor.state.busy || interactionActive || editor.interactionActive
  const selected = ids || selection || []
  const choices = useMemo(() => documentFontChoices(doc, locale), [doc.fonts, locale])
  const [query, setQuery] = useState(''), [target, setTarget] = useState('default'), [source, setSource] = useState('default')
  const [scope, setScope] = useState('selection'), [fallbacks, setFallbacks] = useState(false), [localDetach, setLocalDetach] = useState(false)
  const [auditOpen, setAuditOpen] = useState(false)
  const detach = detachSharedStyle ?? localDetach
  const setDetach = onDetachSharedStyleChange || setLocalDetach
  const [message, setMessage] = useState<PropertyStatus>('')
  const [missingOverrides, setMissingOverrides] = useState<Record<string, string>>({})
  const [embeddingSource, setEmbeddingSource] = useState<string | null>(null)
  const [missingQuery, setMissingQuery] = useState('')
  const filtered = useMemo(() => searchFontChoices(choices, query), [choices, query])
  const confirming = useRef(false)
  const embeddingRef = useRef(false)
  const rawMissingUsage = useMemo(() => unmatchedEditableSourceFontUsage(doc), [doc])
  const localFonts = useHostLocalFonts(rawMissingUsage.length > 0 || auditOpen)
  const visibleLocalFonts = useMemo(
    () => localFonts.filter(font => !font.family.startsWith('.') && !font.postscript?.startsWith('.')),
    [localFonts],
  )
  const bundledChoices = useMemo(() => {
    const q = missingQuery.trim().toLowerCase()
    if (!q) return bundledSearchEntries
    return bundledSearchEntries.filter(entry => entry.search.includes(q))
  }, [missingQuery])
  const filteredLocalFonts = useMemo(() => {
    const q = missingQuery.trim().toLowerCase()
    if (!q) return visibleLocalFonts
    return visibleLocalFonts.filter(font => localFontSearchText(font).includes(q))
  }, [missingQuery, visibleLocalFonts])
  const localChoices = useMemo(() => filteredLocalFonts.slice(0, MAX_LOCAL_FONT_OPTIONS), [filteredLocalFonts])
  const bundledChoiceOptions = useMemo(
    () => bundledChoices.slice(0, MAX_BUNDLED_FONT_OPTIONS),
    [bundledChoices],
  )
  const documentChoices = useMemo(() => choices.slice(0, MAX_DOCUMENT_FONT_OPTIONS), [choices])
  const documentChoicesFor = (...preferred: string[]) => {
    const extras = preferred
      .map(id => choices.find(font => font.id === id))
      .filter((font): font is (typeof choices)[number] => !!font && !documentChoices.includes(font))
    return extras.length ? [...extras, ...documentChoices] : documentChoices
  }
  const localChoiceFor = (choice: string) => {
    if (!choice.startsWith(LOCAL_FONT_PREFIX)) return localChoices
    const selected = localFonts.find(font => localFontChoice(font) === choice)
    if (selected && !localChoices.includes(selected)) return [selected, ...localChoices]
    return localChoices
  }
  const bundledChoicesFor = (choice: string) => {
    if (!choice.startsWith(BUNDLED_FONT_PREFIX) || bundledChoiceOptions.some(entry => entry.choice === choice)) {
      return bundledChoiceOptions
    }
    const face = bundledImportFonts.find(item => bundledFontChoice(item.sha) === choice)
    if (!face) return bundledChoiceOptions
    return [{
      choice,
      fontId: `${face.sha}-0`,
      label: `${face.family} · ${face.style}`,
      search: bundledSearchEntries.find(entry => entry.choice === choice)?.search ??
        `${face.family} ${face.style} ${face.postscript}`.toLowerCase(),
    }, ...bundledChoiceOptions]
  }
  const faces = useMemo(
    () => choices.map(font => ({ id: font.id, family: font.family, style: font.style, postscript: font.postscript })),
    [choices],
  )
  const missing = useMemo(() => {
    const rows: { name: string; references: number; requiresDigest: boolean; suggestion: ReturnType<typeof suggestDocumentFont> }[] = []
    for (const usage of missingEditableSourceFontUsage(doc, localFonts)) {
      rows.push({
        name: usage.name,
        references: usage.references,
        requiresDigest: usage.requiresDigest,
        suggestion: suggestDocumentFont(usage.name, faces),
      })
    }
    return rows
  }, [doc, faces, localFonts])
  // Keep the active layer's missing family accessible even when a reverse
  // tree walk encounters hundreds of unrelated text nodes first.
  const visibleMissing = useMemo(() => {
    const top = missing.slice(0, MAX_MISSING_ROWS)
    const primary = selected.length === 1 ? doc.nodes[selected[0]] : undefined
    if (missing.length > top.length && primary?.kind === 'text') {
      const family = sourceFonts(doc, primary).style
      const row = family && missing.find(item => item.name === family)
      if (row && !top.includes(row)) return [row, ...top.slice(0, -1)]
    }
    return top
  }, [missing, selected, doc])
  const hiddenMissing = missing.length - visibleMissing.length
  const fontTotals = useMemo(() => {
    let bytes = 0
    const fonts = Object.values(doc.fonts ?? {})
    for (const font of fonts) bytes += base64DecodedByteLength(font.data)
    return { count: fonts.length, bytes }
  }, [doc.fonts])
  const fontAudit = useMemo(
    () => (auditOpen ? auditDocumentFonts(doc, localFonts) : undefined),
    [auditOpen, doc.fonts, doc.nodes, doc.designSystem, localFonts],
  )
  const localFontForChoice = (choice: string) => {
    if (!choice.startsWith(LOCAL_FONT_PREFIX)) return undefined
    return localFonts.find(font => localFontChoice(font) === choice)
  }
  const bundledFontIdForChoice = (choice: string) => {
    if (!choice.startsWith(BUNDLED_FONT_PREFIX)) return undefined
    const id = choice.slice(BUNDLED_FONT_PREFIX.length)
    return bundledImportFonts.some(face => `${face.sha}-0` === id) ? id : undefined
  }
  const replacementFor = (item: (typeof missing)[number]) => {
    const custom = missingOverrides[item.name]
    const suggested = item.suggestion.fontId || 'default'
    if (custom && (custom === suggested || choices.some(font => font.id === custom) || localFontForChoice(custom) || bundledFontIdForChoice(custom))) return custom
    return suggested
  }
  const confirmMissing = async (items: typeof missing) => {
    if (readOnly || editor.readOnly || editor.state.busy || editor.interactionActive || confirming.current || !commitPendingEdits(editor)) return
    if (editor.readOnly || editor.state.busy || editor.interactionActive) return
    confirming.current = true
    const source = editor.state.doc
    const session = editor.sessionGeneration
    const stillCurrent = () =>
      editor.sessionGeneration === session &&
      editor.state.doc === source &&
      !editor.readOnly &&
      !editor.state.busy &&
      !editor.interactionActive
    const signal = new AbortController().signal
    try {
      const decisions: FontDecision[] = []
      const loaded = new Map<string, FontResource>()
      const localLoaded = new Map<string, { fontId: string; resource: FontResource; weight?: number; italic?: boolean }>()
      let pendingBytes = 0
      const budgetMessage = { zh: '替换所需的字体超出文档容量。请分次或选择其他字体。', en: 'The replacement exceeds the document font capacity. Select fewer faces or use different fonts.' }
      for (const item of items) {
        const choice = replacementFor(item)
        const localFont = localFontForChoice(choice)
        if (localFont) {
          const cached = localLoaded.get(localFont.id)
          if (cached) {
            decisions.push({ name: item.name, fontId: cached.fontId, resource: cached.resource, weight: cached.weight, italic: cached.italic })
            continue
          }
          try {
            const resolved = await resolveFontStyleResource({
              key: localFont.id,
              label: localFontLabel(localFont),
              weight: localFont.weight ?? 400,
              italic: !!localFont.italic,
              source: 'local',
              localFont,
              postscript: localFont.postscript,
              variable: localFont.variable,
            }, undefined, source.fonts)
            if (!stillCurrent()) return
            const resource = resolved.resource
            if (!resource) {
              decisions.push({ name: item.name, fontId: resolved.fontId })
              continue
            }
            const existing = !!source.fonts && Object.hasOwn(source.fonts, resolved.fontId)
            const bytes = base64DecodedByteLength(resource.data)
            if (!existing && !loaded.has(resolved.fontId)) {
              if (!documentFontBudgetAllows(source.fonts, { bytes }, pendingBytes, loaded.size)) {
                setMessage(budgetMessage)
                return
              }
              loaded.set(resolved.fontId, resource)
              pendingBytes += bytes
            }
            const entry = { fontId: resolved.fontId, resource, weight: resolved.weight, italic: resolved.italic }
            localLoaded.set(localFont.id, entry)
            decisions.push({ name: item.name, fontId: entry.fontId, resource: entry.resource, weight: entry.weight, italic: entry.italic })
          } catch (error) {
            if (stillCurrent()) setMessage(fontAccessStatus(error))
            return
          }
          continue
        }
        const bundledId = bundledFontIdForChoice(choice)
        if (bundledId) {
          if (Object.hasOwn(source.fonts ?? {}, bundledId) || loaded.has(bundledId)) {
            decisions.push({ name: item.name, fontId: bundledId })
            continue
          }
          try {
            const resource = await loadBundledTypeface(bundledId, signal)
            if (!stillCurrent()) return
            const bytes = base64DecodedByteLength(resource.data)
            if (!documentFontBudgetAllows(source.fonts, { bytes }, pendingBytes, loaded.size)) {
              setMessage(budgetMessage)
              return
            }
            decisions.push({ name: item.name, fontId: bundledId, resource })
            loaded.set(bundledId, resource)
            pendingBytes += bytes
          } catch {
            if (stillCurrent()) setMessage({ zh: '无法验证内置字体，未替换文档字体。', en: 'The bundled font could not be verified. Document fonts were kept.' })
            return
          }
          continue
        }
        const fontId = choice
        const face = bundledCjkFaceById(fontId)
        if (!face || Object.hasOwn(source.fonts ?? {}, fontId) || loaded.has(fontId)) {
          decisions.push({ name: item.name, fontId })
          continue
        }
        if (!documentFontBudgetAllows(source.fonts, face, pendingBytes, loaded.size)) {
          setMessage(budgetMessage)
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
      const result = substituteMissingFonts(editor, decisions, { detachSharedStyle: detach })
      setMessage(result.status === 'blocked' || result.status === 'rejected' ? result.message : {
        zh: result.message,
        en: `Confirmed ${result.changedReferences} missing-font ${result.changedReferences === 1 ? 'reference' : 'references'} in ${result.changedNodes} text ${result.changedNodes === 1 ? 'layer' : 'layers'}.`,
      })
    } finally {
      confirming.current = false
    }
  }
  const embedInstalledFont = async (entry: DocumentFontAuditEntry) => {
    if (readOnly || editor.readOnly || editor.state.busy || editor.interactionActive || embeddingRef.current) return
    const name = entry.sourceName ?? entry.family
    const localFont = resolveListedFace(name, localFonts)
    if (!localFont) {
      setMessage({ zh: '未找到本机字体文件', en: 'The local font file was not found.' })
      return
    }
    if (!commitPendingEdits(editor)) return
    if (editor.readOnly || editor.state.busy || editor.interactionActive) return
    const sourceDoc = editor.state.doc, session = editor.sessionGeneration
    embeddingRef.current = true
    setEmbeddingSource(name)
    try {
      const resolved = await resolveFontStyleResource({
        key: localFont.id,
        label: localFontLabel(localFont),
        weight: localFont.weight ?? 400,
        italic: !!localFont.italic,
        source: 'local',
        localFont,
        postscript: localFont.postscript ?? entry.postscript,
        variable: localFont.variable,
      }, undefined, sourceDoc.fonts)
      if (editor.sessionGeneration !== session || editor.state.doc !== sourceDoc || editor.readOnly || editor.state.busy || editor.interactionActive) return
      if (!resolved.resource) {
        setMessage({ zh: '本机字体没有可嵌入的字形文件', en: 'The local font has no embeddable font file.' })
        return
      }
      const bytes = base64DecodedByteLength(resolved.resource.data)
      if (!documentFontBudgetAllows(sourceDoc.fonts, { bytes }, 0, 1)) {
        setMessage({ zh: '嵌入字体超出文档容量', en: 'The embedded font exceeds the document capacity.' })
        return
      }
      if (!commitPendingEdits(editor)) return
      if (editor.sessionGeneration !== session || editor.state.doc !== sourceDoc || editor.readOnly || editor.state.busy || editor.interactionActive) return
      const res = embedSourceFont(editor, name, resolved.fontId, resolved.resource)
      setMessage(
        res.status === 'committed'
          ? { zh: res.message, en: `Embedded "${entry.family}" (${formatFontByteSize(bytes)}).` }
          : res.message,
      )
    } catch (error) {
      if (editor.sessionGeneration === session) setMessage(fontAccessStatus(error))
    } finally {
      embeddingRef.current = false
      setEmbeddingSource(current => current === name ? null : current)
    }
  }
  const textIds = useMemo(() => selected.filter(id => doc.nodes[id]?.kind === 'text'), [doc.nodes, selected])
  const available = (id: string) => choices.some(font => font.id === id)
  const targetId = available(target) ? target : 'default', sourceId = available(source) ? source : 'default'
  const options = filtered.some(font => font.id === targetId) ? filtered : [...filtered, choices.find(font => font.id === targetId)!]
  return <section aria-label={tr("字体管理")} className="font-management-panel">
    <label className="font-management-search">{tr("搜索文档字体")}<input aria-label={tr("搜索文档字体")} placeholder={tr("名称、样式或 PostScript")} value={query} onChange={event => setQuery(event.target.value)} /></label>
    <label className="labeled-select">{tr("目标字体")}<AppSelect
      ariaLabel={tr("目标字体")}
      disabled={writeBlocked}
      value={targetId}
      options={options.map(font => ({ value: font.id, label: `${font.family}${font.style ? ` · ${font.style}` : ''}` }))}
      onChange={value => setTarget(value)}
    /></label>
    <label><input type="checkbox" disabled={writeBlocked} checked={detach} onChange={event => setDetach(event.target.checked)} />{tr("转为本地文字样式")}</label>
    <button type="button" disabled={writeBlocked || !textIds.length} onClick={() => { if (writeBlocked || editor.readOnly || editor.state.busy || editor.interactionActive) return; setMessage(fontEditStatus(applySelectionFont(editor, textIds, targetId, { detachSharedStyle: detach }), 'apply')) }}>{locale === 'en' ? `Apply to selected text (${textIds.length})` : `应用所选文字（${textIds.length}）`}</button>
    <small>{tr("应用后将统一所选文字的字体，保留字号、字重和颜色。")}</small>
    {/* Row keeps the two local-font buttons on one line; the picker status and
        list drop below via .font-management-picker-row (#4727). */}
    {includeNative && <div className="font-management-picker-row"><SystemFontPicker editor={editor} ids={textIds} detachSharedStyle={detach} /></div>}
    {missing.length > 0 && <details open><summary>{tr('缺失字体')} ({missing.length})</summary>
      <small>{tr('下列原字体没有对应的字体文件。确认后才替换，不会下载或安装字体。本机若已安装同名字体，用「匹配文档原字体」。')}</small>
      <input
        type="search"
        aria-label={({ en: 'Search replacement fonts', 'zh-CN': '搜索替换字体' } as const)[locale]}
        placeholder={({ en: 'Filter built-in or local fonts…', 'zh-CN': '搜索内置或本机字体…' } as const)[locale]}
        value={missingQuery}
        onChange={event => setMissingQuery(event.currentTarget.value)}
      />
      {visibleMissing.map(item => {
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
        const rowDocumentChoices = documentChoicesFor(selectedReplacement, suggestedId)
        const rowHasSuggestedChoice = rowDocumentChoices.some(font => font.id === suggestedId)
        const rowLocalChoices = localChoiceFor(selectedReplacement)
        const rowBundledChoices = bundledChoicesFor(selectedReplacement)
        return <div key={item.name} style={{ display: 'flex', justifyContent: 'space-between', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          <span style={{ overflowWrap: 'anywhere' }}>{item.name}<br /><small>{label}</small><br />
            <small>{locale === 'en'
              ? `${item.references} editable ${item.references === 1 ? 'reference' : 'references'}. Fallback can change line breaks and text bounds.`
              : `${item.references} 处可编辑引用。回退字体可能改变换行和文字边界。`}</small>
            {item.requiresDigest && <small>{locale === 'en'
              ? ' The original font file has not been verified. A matching name alone is insufficient.'
              : ' 原字体文件尚未校验，只有名称相同不能确认匹配。'}</small>}
          </span>
          <AppSelect
            ariaLabel={locale === 'en' ? `Replacement font for ${item.name}` : `替换 ${item.name} 的字体`}
            disabled={writeBlocked}
            value={selectedReplacement}
            options={[
              ...(!rowHasSuggestedChoice ? [{
                value: suggestedId,
                label: `${suggestion.family || suggestedId}${locale === 'en' ? ' (Suggested)' : '（建议）'}`,
              }] : []),
              ...rowDocumentChoices.map(font => ({
                value: font.id,
                label: `${font.family}${font.style ? ` · ${font.style}` : ''}`,
              })),
              ...rowBundledChoices.map(entry => ({
                value: entry.choice,
                label: entry.label,
                group: ({ en: 'Built-in fonts', 'zh-CN': '内置字体' } as const)[locale],
              })),
              ...rowLocalChoices.map(font => ({
                value: localFontChoice(font),
                label: localFontLabel(font),
                group: tr('本机字体'),
              })),
            ]}
            onChange={nextFontId => {
              setMissingOverrides(prev => ({ ...prev, [item.name]: nextFontId }))
            }}
          />
          <button type="button" disabled={writeBlocked} onClick={() => void confirmMissing([item])}>{tr('替换这一项')}</button>
        </div>
      })}
      {hiddenMissing > 0 && <small>{locale === 'en'
        ? `Showing ${visibleMissing.length} of ${missing.length} missing fonts. Use Replace all with suggestions to confirm the rest.`
        : `仅显示前 ${visibleMissing.length} 项，共 ${missing.length} 项缺失字体；可使用「用建议字体替换全部」确认其余项。`}</small>}
      <button type="button" disabled={writeBlocked} onClick={() => void confirmMissing(missing)}>{tr('用建议字体替换全部')}</button>
    </details>}
    <details data-testid="embedded-fonts-audit" open={auditOpen}>
      <summary className="embedded-fonts-audit-summary" onClick={event => { event.preventDefault(); setAuditOpen(value => !value) }}>
        {locale === 'en'
          ? `Document & embedded fonts (${fontTotals.count} embedded · ${formatFontByteSize(fontTotals.bytes)})`
          : `文档与嵌入字体审计（${fontTotals.count} 已嵌入 · ${formatFontByteSize(fontTotals.bytes)}）`}
      </summary>
      {auditOpen && fontAudit && <div className="embedded-fonts-audit-body" style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 6 }}>
        <small role="note" data-testid="font-license-notice">
          {locale === 'en'
            ? 'License notice: only embed fonts you are licensed to redistribute in .fd / .sketch files.'
            : '许可提示：嵌入 .fd / .sketch 文档前，请确认您拥有对应字体的嵌入与再分发授权。'}
        </small>
        {fontAudit.unusedEmbeddedIds.length > 0 && (
          <button
            type="button"
            data-testid="prune-unused-embedded-fonts"
            disabled={writeBlocked}
            onClick={() => {
              if (writeBlocked || editor.readOnly || editor.state.busy || editor.interactionActive) return
              const res = pruneUnusedEmbeddedFonts(editor)
              setMessage(
                res.status === 'committed'
                  ? {
                      zh: res.message,
                      en: `Pruned ${res.removedCount} unused embedded font(s) (${formatFontByteSize(res.freedBytes)} freed).`,
                    }
                  : res.message,
              )
            }}
          >
            {locale === 'en'
              ? `Prune unused embedded (${fontAudit.unusedEmbeddedIds.length} · ${formatFontByteSize(fontAudit.unusedEmbeddedBytes)})`
              : `清理未引用嵌入字体（${fontAudit.unusedEmbeddedIds.length} 项 · ${formatFontByteSize(fontAudit.unusedEmbeddedBytes)}）`}
          </button>
        )}
        {fontAudit.entries.length === 0 ? (
          <small>{locale === 'en' ? 'No fonts used or embedded in this document.' : '当前文档暂未使用或嵌入字体。'}</small>
        ) : (
          fontAudit.entries.map(entry => {
            const weightText = entry.weights.length ? entry.weights.join('/') : ''
            const statusText =
              entry.status === 'missing'
                ? (locale === 'en' ? 'Missing' : '缺失')
                : entry.status === 'builtin'
                  ? (locale === 'en' ? 'Built-in' : '内置')
                  : entry.status === 'installed'
                    ? tr('本机已安装 · 未嵌入')
                    : entry.unused
                      ? (locale === 'en' ? 'Embedded · Unused' : '已嵌入 · 未引用')
                      : (locale === 'en' ? 'Embedded' : '已嵌入')
            return (
              <div
                key={entry.key}
                data-testid="font-audit-row"
                data-font-status={entry.status}
                data-font-id={entry.fontId ?? ''}
                style={{ display: 'flex', flexDirection: 'column', gap: 4, padding: '6px 8px', border: '1px solid var(--workspace-border, #e2e4ea)', borderRadius: 6 }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 6, alignItems: 'center' }}>
                  <strong className="font-audit-family">{entry.family}{entry.postscript && entry.postscript !== entry.family ? ` (${entry.postscript})` : ''}</strong>
                  <small className="font-audit-status">{statusText}</small>
                </div>
                <small>
                  {locale === 'en'
                    ? `${entry.layerCount} layer(s)${entry.styleCount > 0 ? ` · ${entry.styleCount} style(s)` : ''}${weightText ? ` · Weight ${weightText}` : ''}${entry.embedded ? ` · ${formatFontByteSize(entry.byteSize)}` : ''}`
                    : `${entry.layerCount} 个图层${entry.styleCount > 0 ? ` · ${entry.styleCount} 个样式` : ''}${weightText ? ` · 字重 ${weightText}` : ''}${entry.embedded ? ` · ${formatFontByteSize(entry.byteSize)}` : ''}`}
                </small>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
                  {((entry.embedded && entry.fontId) || entry.status === 'installed') && (
                    <>
                      <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 11 }}>
                        <input
                          type="checkbox"
                          data-testid="font-embed-toggle"
                          checked={entry.embedded}
                          disabled={writeBlocked || embeddingSource !== null}
                          aria-label={locale === 'en' ? `Embed ${entry.family}` : `嵌入 ${entry.family}`}
                          onChange={() => {
                            if (writeBlocked || editor.readOnly || editor.state.busy || editor.interactionActive) return
                            if (entry.embedded && entry.fontId) {
                              const res = unembedFont(editor, entry.fontId)
                              setMessage(
                                res.status === 'committed'
                                  ? {
                                      zh: res.message,
                                      en: `Unembedded font "${entry.family}" (${formatFontByteSize(res.freedBytes)} freed; local reference kept).`,
                                    }
                                  : res.message,
                              )
                            } else if (entry.status === 'installed') {
                              void embedInstalledFont(entry)
                            }
                          }}
                        />
                        {locale === 'en' ? 'Embed in file' : '嵌入文档'}
                      </label>
                      {entry.embedded && entry.fontId && (
                        <button
                          type="button"
                          disabled={writeBlocked}
                          onClick={() => {
                            if (writeBlocked || editor.readOnly || editor.state.busy || editor.interactionActive) return
                            const res = removeEmbeddedFont(editor, entry.fontId!, 'default')
                            setMessage(
                              res.status === 'committed'
                                ? {
                                    zh: res.message,
                                    en: `Removed embedded font "${entry.family}" (${formatFontByteSize(res.freedBytes)} freed).`,
                                  }
                                : res.message,
                            )
                          }}
                        >
                          {locale === 'en' ? 'Remove binary' : '移除嵌入'}
                        </button>
                      )}
                    </>
                  )}
                  {entry.fontId && entry.layerCount > 0 && entry.fontId !== targetId && (
                    <button
                      type="button"
                      disabled={writeBlocked}
                      onClick={() => {
                        if (writeBlocked || editor.readOnly || editor.state.busy || editor.interactionActive) return
                        setMessage(
                          fontEditStatus(
                            replaceFontReferences(editor, { kind: 'document' }, entry.fontId!, targetId, {
                              includeFallbacks: fallbacks,
                              detachSharedStyle: detach,
                            }),
                            'replace',
                          ),
                        )
                      }}
                    >
                      {locale === 'en' ? 'Replace in document' : '文档内批量替换'}
                    </button>
                  )}
                  {entry.status === 'missing' && (() => {
                    const found = missing.find(m => m.name === entry.family)
                    return found ? (
                      <button type="button" disabled={writeBlocked} onClick={() => void confirmMissing([found])}>
                        {tr('替换这一项')}
                      </button>
                    ) : null
                  })()}
                </div>
              </div>
            )
          })
        )}
      </div>}
    </details>
    <details><summary>{tr("按原字体批量替换")}</summary>
      <label className="labeled-select">{tr("范围")}<AppSelect<'selection' | 'document'>
        ariaLabel={tr("字体替换范围")}
        disabled={writeBlocked}
        value={scope === 'document' ? 'document' : 'selection'}
        options={[
          { value: 'selection', label: tr("所选文字") },
          { value: 'document', label: tr("整个文档") },
        ]}
        onChange={value => setScope(value)}
      /></label>
      <label className="labeled-select">{tr("原字体")}<AppSelect
        ariaLabel={tr("原字体")}
        disabled={writeBlocked}
        value={sourceId}
        options={choices.map(font => ({ value: font.id, label: `${font.family}${font.style ? ` · ${font.style}` : ''}` }))}
        onChange={value => setSource(value)}
      /></label>
      <label><input aria-label={tr("同时替换后备字体")} type="checkbox" disabled={writeBlocked} checked={fallbacks} onChange={event => setFallbacks(event.target.checked)} />{tr("同时替换后备字体")}</label>
      <button type="button" disabled={writeBlocked || sourceId === targetId || (scope === 'selection' && !textIds.length)} onClick={() => { if (writeBlocked || editor.readOnly || editor.state.busy || editor.interactionActive) return; setMessage(fontEditStatus(replaceFontReferences(editor, scope === 'document' ? { kind: 'document' } : { kind: 'selection', ids: textIds }, sourceId, targetId, { includeFallbacks: fallbacks, detachSharedStyle: detach }), 'replace')) }}>{tr("替换匹配的字体")}</button>
      <small>{tr("仅替换匹配引用，保留混排。文档范围跳过锁定图层；组件继承继续跟随主组件。共享样式默认保留，勾选后才转为本地覆盖。")}</small>
    </details>
    <small>{tr("未覆盖的字形由已有后备字体和内置字体处理；内置与导入字体仅保留在本机，不会联网下载。")}</small>
    {message && <p role="status">{propertyStatusText(message, locale)}</p>}
  </section>
}
