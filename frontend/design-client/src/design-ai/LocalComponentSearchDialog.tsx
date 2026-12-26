import { useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import type { Editor } from '../engine'
import { useFigmaDevMode } from '../figma-dev-mode'
import { useInterfacePreferences, type InterfaceLocale } from '../interface-preference'
import { aiWriteBlocked } from './write-access'
import { useEditorReadOnly } from '../editor-selectors'
import { modalBackdropProps, modalKeyDown, useModalEscape, useModalOwnership } from '../modal-keyboard'
import { commitPendingEdits } from '../pending-edits'
import { searchLocalComponents, type LocalComponentMatch } from './local-visual-search'
import {
  closeLocalComponentSearch,
  localComponentSearchOpen,
  localComponentSearchSnapshot,
  subscribeLocalComponentSearch,
} from './local-component-search'

const COPY: Readonly<Record<InterfaceLocale, {
  title: string
  search: string
  placeholder: string
  localOnly: string
  insert: string
  close: string
  empty: string
  hint: string
  readOnly: string
  devModeReadOnly: string
}>> = {
  'zh-CN': {
    title: '本地相似组件检索',
    search: '搜索本地组件',
    placeholder: '按名称、颜色、圆角或结构搜索本地组件…',
    localOnly: '仅搜索当前文档与已启用的本地组件库，不会联网或修改文档。',
    insert: '插入组件',
    close: '关闭本地组件检索',
    empty: '没有匹配的本地组件',
    hint: '例如：蓝色圆角按钮、card、#2563eb、自动布局列表',
    readOnly: '只读文档无法修改',
    devModeReadOnly: '开发模式只能查看，不能修改文档',
  },
  en: {
    title: 'Local visual component search',
    search: 'Search local components',
    placeholder: 'Search local components by name, color, radius, or structure…',
    localOnly: 'Searches only the current document and enabled local libraries. No network requests or document edits.',
    insert: 'Insert component',
    close: 'Close local component search',
    empty: 'No matching local components',
    hint: 'Try: blue rounded button, card, #2563eb, auto layout list',
    readOnly: 'Read-only document cannot be modified',
    devModeReadOnly: 'Dev Mode is view-only; documents cannot be modified',
  },
}

const LOCALE_KEY: Readonly<Record<InterfaceLocale, 'zh' | 'en'>> = { 'zh-CN': 'zh', en: 'en' }

function copyFor(locale: InterfaceLocale) {
  return COPY[locale] ?? COPY['zh-CN']
}

export function LocalComponentSearchDialog({ editor, onClose }: { editor: Editor; onClose(): void }) {
  const { locale, uiMode } = useInterfacePreferences()
  const figmaDev = useFigmaDevMode()
  const text = copyFor(locale)
  const modal = useRef<HTMLElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const [query, setQuery] = useState('')
  const [status, setStatus] = useState('')
  useModalEscape(true, onClose)
  useEditorReadOnly(editor)
  useModalOwnership(modal, input)
  const revision = useSyncExternalStore(editor.subscribe, () => [
    editor.sessionGeneration, editor.state.version, editor.state.page, editor.state.busy, editor.interactionActive,
  ].join('|'), () => '')
  const readOnlyReason = uiMode === 'figma' && figmaDev
    ? text.devModeReadOnly
    : aiWriteBlocked(editor)
      ? text.readOnly
      : ''
  const results = useMemo(
    () => searchLocalComponents(editor, query, locale, 30),
    [editor, query, locale, revision],
  )
  const insert = (match: LocalComponentMatch) => {
    if (readOnlyReason) {
      setStatus(readOnlyReason)
      return
    }
    const node = editor.state.doc.nodes[match.id]
    if (!node?.component || editor.state.busy || editor.interactionActive || !commitPendingEdits(editor)) {
      setStatus(text.insert)
      return
    }
    if (aiWriteBlocked(editor) || !editor.state.doc.nodes[match.id]?.component || editor.state.busy || editor.interactionActive) return
    const before = editor.state.version
    editor.insertComponent(match.id)
    if (editor.state.version !== before) onClose()
  }
  return createPortal(
    <div className="local-component-search-backdrop" role="presentation"
      {...modalBackdropProps(onClose)}>
      <section ref={modal} className="local-component-search-dialog" role="dialog" aria-modal="true"
        aria-label={text.title} data-testid="local-component-search" tabIndex={-1}
        onKeyDown={event => modalKeyDown(event, onClose)}>
        <header>
          <div>
            <h2>{text.title}</h2>
            <p>{text.localOnly}</p>
          </div>
          <button type="button" aria-label={text.close} onClick={onClose}>×</button>
        </header>
        <input ref={input} type="search" role="searchbox" aria-label={text.search}
          placeholder={text.placeholder} value={query}
          onChange={event => { setQuery(event.target.value); setStatus('') }} />
        <p className="local-component-search-hint">{text.hint}</p>
        {results.length ? (
          <div className="local-component-search-results" role="listbox" aria-label={text.title}>
            {results.map(match => (
              <button key={match.id} type="button" role="option" data-local-component={match.id}
                aria-selected="false" disabled={!!readOnlyReason || editor.state.busy || editor.interactionActive} onClick={() => insert(match)}>
                <span className="local-component-search-thumb" aria-hidden="true">
                  {match.colors.slice(0, 3).map(color => (
                    <i key={color} style={{ background: color }} />
                  ))}
                </span>
                <span className="local-component-search-meta">
                  <strong>{match.name}</strong>
                  <small>{match.sourceName} · {LOCALE_KEY[locale] === 'en' ? match.detailEn : match.detailZh}</small>
                  <small>{(LOCALE_KEY[locale] === 'en' ? match.tagsEn : match.tagsZh).slice(0, 5).join(' · ')}</small>
                </span>
                <span className="local-component-search-insert">{text.insert}</span>
              </button>
            ))}
          </div>
        ) : <p role="status" className="local-component-search-empty">{text.empty}</p>}
        {(readOnlyReason || status) && <p role="alert">{readOnlyReason || status}</p>}
      </section>
    </div>,
    document.body,
  )
}

/** Mounted with CommandSearch so ⌘K can open the local-only search surface. */
export function LocalComponentSearchHost({ editor }: { editor: Editor }) {
  useSyncExternalStore(subscribeLocalComponentSearch, localComponentSearchSnapshot, () => 0)
  const open = localComponentSearchOpen()
  if (!open) return null
  return <LocalComponentSearchDialog editor={editor} onClose={closeLocalComponentSearch} />
}
