import { usePropertyText, fontEditStatus, propertyStatusText, type PropertyStatus } from './property-interface-messages'
import { useMemo, useRef, useState, useSyncExternalStore } from 'react'
import type { Editor } from './engine'
import type { DesignDocument } from './model'
import { documentTransitionNodeIds } from './document-patch'
import { immutableDocument } from './immutable-document'
import { SystemFontPicker } from './SystemFontPicker'
import {
  applySelectionFont,
  auditDocumentFonts,
  documentFontChoices,
  formatFontByteSize,
  pruneUnusedEmbeddedFonts,
  removeEmbeddedFont,
  replaceFontReferences,
  searchFontChoices,
  unmatchedEditableSourceFonts,
} from './font-management'
import { abeezeeAbsentFaceDiagnosis } from './font-catalog'
import { suggestDocumentFont, substituteMissingFonts, suggestionNote } from './font-substitution'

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
  const [auditOpen, setAuditOpen] = useState(false)
  const detach = detachSharedStyle ?? localDetach
  const setDetach = onDetachSharedStyleChange || setLocalDetach
  const [message, setMessage] = useState<PropertyStatus>('')
  const filtered = useMemo(() => searchFontChoices(choices, query), [choices, query])
  const missingNamesCache = useRef<{ doc: DesignDocument; names: string[] } | null>(null)
  const missingNames = useMemo(() => {
    const prev = missingNamesCache.current
    if (prev && prev.doc === doc) return prev.names
    if (prev && import.meta.env.VITE_DESIGN_EARLY_AUTHORITATIVE_SYNC !== '0' &&
        prev.doc.id === doc.id && prev.doc.pages === doc.pages && prev.doc.designSystem === doc.designSystem &&
        immutableDocument(prev.doc) && immutableDocument(doc)) {
      const changed = documentTransitionNodeIds(prev.doc, doc) ?? documentTransitionNodeIds(doc, prev.doc)
      if (changed && !hasFontSourceRelevantChange(prev.doc, doc, changed)) {
        missingNamesCache.current = { doc, names: prev.names }
        return prev.names
      }
    }
    const names = unmatchedEditableSourceFonts(doc)
    missingNamesCache.current = { doc, names }
    return names
  }, [doc])
  const missing = useMemo(() => {
    const faces = choices.map(font => ({ id: font.id, family: font.family, style: font.style, postscript: font.postscript }))
    return missingNames.map(name => ({ name, suggestion: suggestDocumentFont(name, faces) }))
  }, [choices, missingNames])
  const fontAudit = useMemo(() => auditDocumentFonts(doc), [doc.fonts, doc.nodes, doc.designSystem, missingNames])
  const confirmMissing = (items: typeof missing) => {
    const result = substituteMissingFonts(editor, items.map(item => ({ name: item.name, fontId: item.suggestion.fontId || 'default' })))
    setMessage(result.status === 'blocked' || result.status === 'rejected' ? result.message : { zh: result.message, en: `Confirmed ${result.changedReferences} missing-font references in ${result.changedNodes} text layers.` })
  }
  const textIds = useMemo(() => selected.filter(id => doc.nodes[id]?.kind === 'text'), [doc.nodes, selected])
  const available = (id: string) => choices.some(font => font.id === id)
  const targetId = available(target) ? target : 'default', sourceId = available(source) ? source : 'default'
  const options = filtered.some(font => font.id === targetId) ? filtered : [...filtered, choices.find(font => font.id === targetId)!]
  return <section aria-label={tr("字体管理")} className="font-management-panel">
    <label>{tr("搜索文档字体")}<input aria-label={tr("搜索文档字体")} placeholder={tr("字体名称、样式或 PostScript 名称")} value={query} onChange={event => setQuery(event.target.value)} /></label>
    <label className="labeled-select">{tr("目标字体")}<select aria-label={tr("目标字体")} value={targetId} onChange={event => setTarget(event.target.value)}>
      {options.map(font => <option key={font.id} value={font.id}>{font.family}{font.style ? ` · ${font.style}` : ''}</option>)}
    </select></label>
    <label><input type="checkbox" checked={detach} onChange={event => setDetach(event.target.checked)} />{tr("转为本地文字样式")}</label>
    <button type="button" disabled={!textIds.length} onClick={() => setMessage(fontEditStatus(applySelectionFont(editor, textIds, targetId, { detachSharedStyle: detach }), 'apply'))}>{locale === 'en' ? `Apply to selected text (${textIds.length})` : `应用所选文字（${textIds.length}）`}</button>
    <small>{tr("应用会统一所选文字的字体，保留字号、字重和颜色。")}</small>
    {includeNative && <SystemFontPicker editor={editor} ids={textIds} detachSharedStyle={detach} />}
    {missing.length > 0 && <details open><summary>{tr('缺失字体')} ({missing.length})</summary>
      <small>{tr('下列原字体没有对应的字体文件。确认后才替换，不会下载或安装字体。本机若已安装同名字体，用「匹配文档原字体」。')}</small>
      {missing.map(item => {
        const note = suggestionNote(item.suggestion.kind, item.suggestion.scripts)
        const absent = abeezeeAbsentFaceDiagnosis(item.name)
        const label = absent
          ? (locale === 'en' ? `ABeeZee does not include ${item.name}. Regular line breaks are not this request.` : absent)
          : note === 'exact' ? tr('与文档中的字体一致') : note === 'nearest' ? tr('同一家族里最接近的字重') : note === 'han-variant' ? tr('内置 Noto Sans SC。繁体、日文或韩文可能显示简体字形') : tr('没有同名字体。内置 Noto Sans SC 能显示文字，但字宽和字形会不同')
        return <div key={item.name} style={{ display: 'flex', justifyContent: 'space-between', gap: 8, alignItems: 'center' }}>
          <span>{item.name}<br /><small>{label}</small></span>
          <button type="button" onClick={() => confirmMissing([item])}>{tr('替换这一项')}</button>
        </div>
      })}
      <button type="button" onClick={() => confirmMissing(missing)}>{tr('用建议字体替换全部')}</button>
    </details>}
    <details data-testid="embedded-fonts-audit" open={auditOpen}>
      <summary onClick={event => { event.preventDefault(); setAuditOpen(value => !value) }}>
        {locale === 'en'
          ? `Document & embedded fonts (${fontAudit.totalEmbeddedCount} embedded · ${formatFontByteSize(fontAudit.totalEmbeddedBytes)})`
          : `文档与嵌入字体审计（${fontAudit.totalEmbeddedCount} 已嵌入 · ${formatFontByteSize(fontAudit.totalEmbeddedBytes)}）`}
      </summary>
      {auditOpen && <div className="embedded-fonts-audit-body" style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 6 }}>
        <small role="note" data-testid="font-license-notice">
          {locale === 'en'
            ? 'License notice: only embed fonts you are licensed to redistribute in .fd / .sketch files.'
            : '许可提示：嵌入 .fd / .sketch 文档前，请确认您拥有对应字体的嵌入与再分发授权。'}
        </small>
        {fontAudit.unusedEmbeddedIds.length > 0 && (
          <button
            type="button"
            data-testid="prune-unused-embedded-fonts"
            onClick={() => {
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
            const replacement = entry.fontId && entry.fontId === targetId ? 'default' : targetId
            const weightText = entry.weights.length ? entry.weights.join('/') : ''
            const statusText =
              entry.status === 'missing'
                ? (locale === 'en' ? 'Missing' : '缺失')
                : entry.status === 'builtin'
                  ? (locale === 'en' ? 'Built-in' : '内置')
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
                  <strong>{entry.family}{entry.postscript && entry.postscript !== entry.family ? ` (${entry.postscript})` : ''}</strong>
                  <small>{statusText}</small>
                </div>
                <small>
                  {locale === 'en'
                    ? `${entry.layerCount} layer(s)${weightText ? ` · Weight ${weightText}` : ''}${entry.embedded ? ` · ${formatFontByteSize(entry.byteSize)}` : ''}`
                    : `${entry.layerCount} 个图层${weightText ? ` · 字重 ${weightText}` : ''}${entry.embedded ? ` · ${formatFontByteSize(entry.byteSize)}` : ''}`}
                </small>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
                  {entry.embedded && entry.fontId && (
                    <>
                      <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 11 }}>
                        <input
                          type="checkbox"
                          checked
                          aria-label={locale === 'en' ? `Embed ${entry.family}` : `嵌入 ${entry.family}`}
                          onChange={() => {
                            const res = removeEmbeddedFont(editor, entry.fontId!, replacement)
                            setMessage(
                              res.status === 'committed'
                                ? {
                                    zh: res.message,
                                    en: `Removed embedded font "${entry.family}" (${formatFontByteSize(res.freedBytes)} freed).`,
                                  }
                                : res.message,
                            )
                          }}
                        />
                        {locale === 'en' ? 'Embed in file' : '嵌入文档'}
                      </label>
                      <button
                        type="button"
                        onClick={() => {
                          const res = removeEmbeddedFont(editor, entry.fontId!, replacement)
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
                    </>
                  )}
                  {entry.fontId && entry.layerCount > 0 && entry.fontId !== targetId && (
                    <button
                      type="button"
                      onClick={() =>
                        setMessage(
                          fontEditStatus(
                            replaceFontReferences(editor, { kind: 'document' }, entry.fontId!, targetId, {
                              includeFallbacks: fallbacks,
                              detachSharedStyle: detach,
                            }),
                            'replace',
                          ),
                        )
                      }
                    >
                      {locale === 'en' ? 'Replace in document' : '文档内批量替换'}
                    </button>
                  )}
                  {entry.status === 'missing' && (() => {
                    const found = missing.find(m => m.name === entry.family)
                    return found ? (
                      <button type="button" onClick={() => confirmMissing([found])}>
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
    <small>{tr("未覆盖的字形由已有后备字体和内置字体处理；不会下载或安装字体。")}</small>
    {message && <p role="status">{propertyStatusText(message, locale)}</p>}
  </section>
}
