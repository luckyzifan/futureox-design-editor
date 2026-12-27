import { useEffect, useId, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { DesktopBridge } from '../desktop'
import { useInterfacePreferences } from '../interface-preference'
import { dismissModalBackdrop, modalKeyDown, useModalEscape, useModalOwnership } from '../modal-keyboard'
import { acceptedDeclaredPlugins, pluginMatchesLayout } from './catalog'
import './plugin-panel.css'

const labels = {
  en: { title: 'Plugins & widgets', plugins: 'Plugins', widgets: 'Widgets', close: 'Close', run: 'Run', clear: 'Clear search',
    search: 'Search local widgets', loading: 'Loading widgets…', empty: 'No local widgets found.',
    noMatch: 'No matching widgets.', unavailable: 'Could not load the local widget catalog.' },
  'zh-CN': { title: '插件与小组件', plugins: '插件', widgets: '小组件', close: '关闭', run: '运行', clear: '清除搜索',
    search: '搜索本机小组件', loading: '正在加载小组件…', empty: '本机目录中没有小组件。',
    noMatch: '没有匹配的小组件。', unavailable: '无法加载本机小组件目录。' },
} as const

export function WidgetCatalog({ desktop, onOpenPlugins, onRunWidget, onClose, returnFocus }: {
  desktop?: DesktopBridge
  onOpenPlugins: () => void
  onRunWidget?: (grant: string) => void
  onClose: () => void
  returnFocus?: HTMLElement | null
}) {
  const { locale, uiMode } = useInterfacePreferences(), copy = labels[locale]
  const isFigma = uiMode === 'figma'
  const title = useId()
  const backdrop = useRef<HTMLDivElement>(null)
  const search = useRef<HTMLInputElement>(null)
  const pointerDismissed = useRef(false)
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose
  const [query, setQuery] = useState('')
  const [widgets, setWidgets] = useState<{ grant: string; id: string; name: string }[] | 'unavailable' | null>(null)
  useModalOwnership(backdrop, search, returnFocus, isFigma)
  useModalEscape(isFigma, onClose)

  useEffect(() => {
    if (!isFigma) onCloseRef.current()
  }, [isFigma])

  useEffect(() => {
    if (!isFigma) return
    const host = desktop?.plugins
    if (!host?.list) { setWidgets('unavailable'); return }
    let current = true
    let generation = 0
    const refresh = () => {
      const request = ++generation
      void host.list().then(result => {
        if (!current || request !== generation) return
        if (result.status !== 'ok') { setWidgets('unavailable'); return }
        setWidgets(acceptedDeclaredPlugins(result.plugins).filter(plugin => pluginMatchesLayout(plugin, 'figma')).flatMap(plugin => {
          try {
            const manifest = JSON.parse(plugin.manifestText)
            return manifest.containsWidget === true && typeof manifest.widgetApi === 'string' && manifest.widgetApi.length
              ? [{ grant: plugin.grant, id: plugin.id, name: plugin.name }] : []
          } catch { return [] }
        }))
      }).catch(() => { if (current && request === generation) setWidgets('unavailable') })
    }
    refresh()
    const off = host.onChanged?.(refresh)
    return () => { current = false; off?.() }
  }, [desktop, isFigma])

  if (!isFigma) return null

  const filter = query.trim().toLocaleLowerCase(locale)
  const matches = Array.isArray(widgets) ? widgets.filter(widget =>
    widget.name.toLocaleLowerCase(locale).includes(filter)) : []
  const status = widgets === null ? copy.loading : widgets === 'unavailable' ? copy.unavailable :
    widgets.length === 0 ? copy.empty : matches.length === 0 ? copy.noMatch : ''

  return createPortal(<div ref={backdrop} className="plugin-panel-backdrop is-modal"
    onPointerDownCapture={event => {
      if (event.target === event.currentTarget) dismissModalBackdrop(event, onClose, pointerDismissed)
    }}
    onPointerDown={event => event.stopPropagation()}
    onClick={event => dismissModalBackdrop(event, onClose, pointerDismissed)}>
    <section className="plugin-panel" role="dialog" aria-modal="true" aria-labelledby={title}
      tabIndex={-1} onKeyDown={event => modalKeyDown(event, onClose)}>
      <header>
        <h2 id={title}>{copy.title}</h2>
        <button type="button" className="dialog-close-btn" onClick={onClose}>{copy.close}</button>
      </header>
      <section>
        <label className="widget-catalog-search">{copy.search}
          <input ref={search} type="search" value={query} maxLength={100}
            onChange={event => setQuery(event.currentTarget.value)} />
        </label>
        {status && <div className="widget-catalog-empty">
          <p role="status">{status}</p>
          {widgets !== null && <div className="plugin-empty-actions">
            {!!filter && <button type="button" onClick={() => setQuery('')}>{copy.clear}</button>}
            <button type="button" onClick={onOpenPlugins}>{copy.plugins}</button>
          </div>}
        </div>}
        {matches.length > 0 && <ul className="plugin-local-list" aria-label={copy.widgets}>
          {matches.map((widget, index) => <li key={`${widget.grant}:${index}`}>
            <span>{widget.name}</span>
            <button type="button" onClick={() => onRunWidget ? onRunWidget(widget.grant) : onOpenPlugins()}>
              {copy.run}
            </button>
          </li>)}
        </ul>}
      </section>
      <footer><button type="button" onClick={onOpenPlugins}>{copy.plugins}</button></footer>
    </section>
  </div>, document.body)
}
