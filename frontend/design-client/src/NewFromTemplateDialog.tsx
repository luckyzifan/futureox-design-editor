import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { designTemplateSummaries } from './design-templates'
import { figmaTemplateSectionLabels, figmaTemplateSummaries } from './figma-templates'
import { homeTemplates } from './home-templates'
import { useInterfacePreferences } from './interface-preference'
import { modalBackdropProps, modalKeyDown, useModalOwnership } from './modal-keyboard'
import './frame-presets.css'
import './sketch-variants.css'

const starterNames: Record<'zh-CN' | 'en', Record<string, string>> = {
  'zh-CN': { ios: 'iOS', macos: 'macOS', web: '网页', presentation: '演示文稿', 'icon-grid': '图标网格' },
  en: { ios: 'iOS', macos: 'macOS', web: 'Web', presentation: 'Presentation', 'icon-grid': 'Icon grid' },
}

export function NewFromTemplateDialog({
  onClose,
  onChoose,
}: {
  onClose: () => void
  onChoose: (id: string) => Promise<boolean> | boolean
}) {
  const { locale, uiMode } = useInterfacePreferences()
  const en = locale === 'en'
  const [query, setQuery] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const dialog = useRef<HTMLElement>(null)
  const backdrop = useRef<HTMLDivElement>(null)
  const search = useRef<HTMLInputElement>(null)
  const needle = query.trim().toLocaleLowerCase()
  const matches = (name: string, description = '') => !needle ||
    name.toLocaleLowerCase().includes(needle) || description.toLocaleLowerCase().includes(needle)
  const design = useMemo(
    () => designTemplateSummaries(locale).filter(item => matches(item.name, item.description)),
    [locale, needle],
  )
  const starters = homeTemplates.filter(template => matches(starterNames[locale][template.id] ?? template.name))
  const library = useMemo(
    () => uiMode === 'sketch' ? [] : figmaTemplateSummaries(locale).filter(item => matches(item.name, item.description)),
    [locale, needle, uiMode],
  )
  const labels = figmaTemplateSectionLabels(locale)
  const title = en ? 'New from Template' : '从模板新建'
  const active = useRef<symbol | null>(null)
  useModalOwnership(backdrop, search)
  useEffect(() => () => { active.current = null }, [])
  const dismiss = () => { if (!active.current) onClose() }
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.target !== window && event.target !== document.body) return
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing || event.keyCode === 229 ||
          event.ctrlKey || event.metaKey || event.altKey || event.shiftKey ||
          event.repeat || active.current || backdrop.current?.closest('[inert]')) return
      event.preventDefault()
      onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])
  const choose = async (id: string) => {
    if (active.current) return
    const token = Symbol()
    active.current = token
    setError('')
    setBusy(true)
    try {
      const opened = await onChoose(id)
      if (active.current === token && opened !== false) onClose()
    } catch {
      if (active.current === token) setError(en ? 'Could not open this template.' : '无法打开该模板。')
    } finally {
      if (active.current === token) {
        active.current = null
        setBusy(false)
      }
    }
  }
  const card = (item: { id: string; name: string; description: string }, category: string) => (
    <button key={item.id} type="button" data-new-from-template={item.id} data-template-category={category} disabled={busy}
      onClick={() => void choose(item.id)}>
      <span>{item.name}</span><small>{item.description}</small>
    </button>
  )
  return createPortal(
    <div className="frame-preset-backdrop" ref={backdrop} {...modalBackdropProps(dismiss)} onWheel={event => event.stopPropagation()}>
      <section role="dialog" aria-modal="true" aria-label={title} className="frame-preset-panel new-from-template-panel" ref={dialog}
        onKeyDown={event => modalKeyDown(event, dismiss)}>
        <header>
          <strong>{title}</strong>
          <button type="button" className="dialog-close-btn" disabled={busy} onClick={dismiss}>{en ? 'Close' : '关闭'}</button>
        </header>
        <div className="frame-preset-body">
          <div className="frame-preset-toolbar">
            <input ref={search} aria-label={en ? 'Search templates' : '搜索模板'} placeholder={en ? 'Search templates' : '搜索模板'}
              value={query} onChange={event => setQuery(event.target.value)} />
          </div>
          {error && <p role="alert">{error}</p>}
          {design.length > 0 && <section className="sketch-frame-template-list" data-new-template-group="design">
            <h3>{en ? 'Ready-made templates' : '成品设计模板'}</h3>
            {design.map(item => card(item, 'design'))}
          </section>}
          {starters.length > 0 && <section className="sketch-frame-template-list" data-new-template-group="starter">
            <h3>{en ? 'Starter frames' : '起步画框'}</h3>
            {starters.map(template => card({
              id: template.id,
              name: starterNames[locale][template.id] ?? template.name,
              description: 'sizes' in template ? template.sizes.join(' · ') : `${template.width} × ${template.height}`,
            }, 'starter'))}
          </section>}
          {library.length > 0 && <section className="sketch-frame-template-list" data-new-template-group="library">
            <h3>{labels.library}</h3>
            {library.map(item => card(item, item.category))}
          </section>}
          {!design.length && !starters.length && !library.length &&
            <p className="sketch-template-empty">{en ? 'No matching templates' : '没有匹配的模板'}</p>}
        </div>
      </section>
    </div>,
    document.body,
  )
}
