import { Fragment, useEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { ChevronRight, Command, EyeOff, FolderClosed, Scaling } from 'lucide-react'
import { useInterfacePreferences } from './interface-preference'
import { modalKeyDown, useModalOwnership } from './modal-keyboard'
import { SketchAssetPreview } from './SketchAssetPreview'
import { SketchCategoryGlyph, type SketchComponentCategory } from './sketch-component-categories'
import { highlightSearchMatch } from './search-highlight'
import type { DesignDocument } from './model'
import { requestCommandSearch, type CommandSearchScope } from './command-search-session'
import { formatShortcutCombo, shortcutPlatform } from './shortcut-profiles'
import './frame-presets.css'
import './sketch-assets.css'

const pickerText = {
  en: { preview: 'Asset preview' },
  'zh-CN': { preview: '资源预览' },
} as const
export type SketchAssetPickerCandidate = {
  id: string
  name: string
  keywords?: string
  source?: string
  preview?: ReactNode
  color?: string
  group?: string
  variant?: boolean
  variantCount?: number
  variants?: readonly string[]
  disabled?: boolean
}

export type SketchAssetPickerGuidance = {
  kind?: 'disabled' | 'missing'
  message?: ReactNode
  allowLabel?: string
  settingsLabel?: string
  onAllow?: () => void
  onOpenSettings?: () => void
}

function candidateGroup(candidate: SketchAssetPickerCandidate): string {
  const raw = candidate.group ?? candidate.name.slice(0, Math.max(0, candidate.name.lastIndexOf('/')))
  return raw.replace(/^\/+|\/+$/g, '')
}

function parentGroup(path: string) {
  return path.slice(0, Math.max(0, path.lastIndexOf('/')))
}

type GroupNode = { path: string; label: string; entries: number[]; children: string[] }

export function SketchAssetPicker({
  title,
  searchLabel,
  emptyLabel,
  confirmLabel,
  candidates,
  doc,
  category,
  onChoose,
  onClose,
  floating = false,
  closeOnChoose = true,
  disableConfirm = false,
  headerControls,
  footerControls,
  commandBarScope = 'components',
  onOpenCommandBar,
  preserveSize,
  onPreserveSizeChange,
  hideNested,
  onHideNestedChange,
  guidance,
}: {
  title: string
  searchLabel: string
  emptyLabel: string
  confirmLabel: string
  candidates: readonly SketchAssetPickerCandidate[]
  doc?: DesignDocument
  category?: SketchComponentCategory
  onChoose: (id: string) => string | void
  onClose: () => void
  floating?: boolean
  closeOnChoose?: boolean
  disableConfirm?: boolean
  headerControls?: ReactNode
  footerControls?: ReactNode
  commandBarScope?: CommandSearchScope
  onOpenCommandBar?: () => void
  preserveSize?: boolean
  onPreserveSizeChange?: (next: boolean) => void
  hideNested?: boolean
  onHideNestedChange?: (next: boolean) => void
  guidance?: SketchAssetPickerGuidance
}) {
  const { locale, uiMode } = useInterfacePreferences()
  const en = locale === 'en'
  const platform = shortcutPlatform()
  const dialog = useRef<HTMLElement>(null), search = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLUListElement>(null)
  const optionRefs = useRef(new Map<string, HTMLButtonElement>())
  const [query, setQuery] = useState(''), [chosen, setChosen] = useState(''), [error, setError] = useState('')
  const [inspected, setInspected] = useState('')
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set())
  const [groupFilter, setGroupFilter] = useState<string>()
  const [libraryFilter, setLibraryFilter] = useState<string>()
  const [filterOpen, setFilterOpen] = useState(false)
  useModalOwnership(dialog, search)
  useEffect(() => {
    if (!filterOpen) return
    const dismiss = (event: PointerEvent) => {
      const target = event.target as Element | null
      if (!target) return
      if (target.closest('.sketch-asset-picker-filter-menu') || target.closest('[data-testid="sketch-asset-picker-group-filter"]')) return
      setFilterOpen(false)
    }
    const onBlur = () => setFilterOpen(false)
    document.addEventListener('pointerdown', dismiss, true)
    window.addEventListener('blur', onBlur)
    return () => {
      document.removeEventListener('pointerdown', dismiss, true)
      window.removeEventListener('blur', onBlur)
    }
  }, [filterOpen])
  const searchNeedle = query.trim().toLocaleLowerCase()
  const scoped = candidates.filter(candidate => {
    const group = candidateGroup(candidate)
    if (libraryFilter && candidate.source !== libraryFilter) return false
    if (groupFilter && group !== groupFilter && !group.startsWith(groupFilter + '/')) return false
    return true
  })
  const matching = scoped.filter(({ name, keywords, source, group }) =>
    (name + ' ' + (keywords ?? '') + ' ' + (source ?? '') + ' ' + (group ?? '')).toLocaleLowerCase().includes(searchNeedle))
  const groups = new Map<string, GroupNode>()
  const rootEntries: number[] = []
  const rootChildren: string[] = []
  for (let index = 0; index < matching.length; index++) {
    const candidate = matching[index]
    const full = candidateGroup(candidate)
    const relative = groupFilter && full === groupFilter ? '' : groupFilter ? full.slice(groupFilter.length + 1) : full
    const parts = relative.split('/').filter(Boolean)
    if (!parts.length) {
      rootEntries.push(index)
      continue
    }
    let parent = ''
    for (let partIndex = 0; partIndex < parts.length; partIndex++) {
      const path = parts.slice(0, partIndex + 1).join('/')
      let node = groups.get(path)
      if (!node) {
        node = { path, label: parts[partIndex], entries: [], children: [] }
        groups.set(path, node)
        if (parent) groups.get(parent)?.children.push(path)
        else rootChildren.push(path)
      }
      parent = path
    }
    groups.get(parent)?.entries.push(index)
  }
  const visibleOptions: SketchAssetPickerCandidate[] = []
  const collectVisibleGroup = (path: string) => {
    const node = groups.get(path)
    if (!node || collapsed.has(path)) return
    for (const index of node.entries) {
      const candidate = matching[index]
      if (candidate) visibleOptions.push(candidate)
    }
    for (const child of node.children) collectVisibleGroup(child)
  }
  for (const index of rootEntries) {
    const candidate = matching[index]
    if (candidate) visibleOptions.push(candidate)
  }
  for (const path of rootChildren) collectVisibleGroup(path)
  const selectableOptions = visibleOptions.filter(candidate => !candidate.disabled)
  const canConfirmHideOnly = !!onHideNestedChange && !!hideNested
  const choice = selectableOptions.find(({ id }) => id === chosen) ??
    (!canConfirmHideOnly && matching.length === 1 && selectableOptions.length === 1 ? selectableOptions[0] : undefined)
  const previewChoice = visibleOptions.find(({ id }) => id === inspected) ?? choice ?? visibleOptions[0] ?? matching[0]
  const assetPreview = (candidate: SketchAssetPickerCandidate, large = false): ReactNode => {
    if (candidate.preview) return candidate.preview
    if (!doc || !category) return undefined
    return <SketchAssetPreview doc={doc} item={{ id: candidate.id, name: candidate.name, ...(candidate.color ? { color: candidate.color } : {}) }}
      category={category} icon={<SketchCategoryGlyph category={category} size={large ? 36 : 16} />} />
  }
  const largePreview = previewChoice ? assetPreview(previewChoice, true) : undefined
  const choose = (id = choice?.id) => {
    if (disableConfirm) return
    if (id) {
      const candidate = selectableOptions.find(item => item.id === id)
      if (!candidate || candidate.disabled) return
      const failure = onChoose(candidate.id)
      if (failure) setError(String(failure))
      else if (closeOnChoose) onClose()
      return
    }
    if (!canConfirmHideOnly) return
    const failure = onChoose('')
    if (failure) setError(String(failure))
    else if (closeOnChoose) onClose()
  }
  const libraries = [...new Set(candidates.flatMap(candidate => candidate.source ? [candidate.source] : []))]
  const allGroupPaths = new Set<string>()
  for (const candidate of candidates) {
    const full = candidateGroup(candidate)
    const parts = full.split('/').filter(Boolean)
    let path = ''
    for (const part of parts) {
      path = path ? path + '/' + part : part
      allGroupPaths.add(path)
    }
  }
  const selectedIndex = choice ? selectableOptions.findIndex(candidate => candidate.id === choice.id) : -1
  const moveChoice = (delta: 1 | -1 | 'first' | 'last') => {
    if (!selectableOptions.length) return
    let next = selectedIndex
    if (delta === 'first') next = 0
    else if (delta === 'last') next = selectableOptions.length - 1
    else if (next < 0) next = delta > 0 ? 0 : selectableOptions.length - 1
    else next = (next + delta + selectableOptions.length) % selectableOptions.length
    const target = selectableOptions[next]
    if (!target) return
    setChosen(target.id)
    setInspected('')
    setError('')
    const targetElement = optionRefs.current.get(target.id)
    targetElement?.scrollIntoView?.({ block: 'nearest' })
    if (listRef.current && document.activeElement && listRef.current.contains(document.activeElement)) {
      targetElement?.focus()
    }
  }
  const handleNavigationKeyDown = (event: React.KeyboardEvent<HTMLElement>, allowHomeEnd = true) => {
    if (filterOpen || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229 ||
      event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return
    if (event.key === 'ArrowDown') { event.preventDefault(); moveChoice(1) }
    else if (event.key === 'ArrowUp') { event.preventDefault(); moveChoice(-1) }
    else if (allowHomeEnd && event.key === 'Home') { event.preventDefault(); moveChoice('first') }
    else if (allowHomeEnd && event.key === 'End') { event.preventDefault(); moveChoice('last') }
  }
  const toggleFilter = () => setFilterOpen(open => !open)
  const clearFilters = () => {
    setGroupFilter(undefined)
    setLibraryFilter(undefined)
  }
  const openCommandBar = () => {
    if (onOpenCommandBar) {
      onOpenCommandBar()
      return
    }
    requestCommandSearch(search.current ?? dialog.current, commandBarScope, { query })
    onClose()
  }
  const handleKeyDown = (event: React.KeyboardEvent<HTMLElement>) => {
    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
    const mod = event.metaKey || event.ctrlKey
    const key = event.key.toLowerCase()
    const code = event.code
    const matches = (letter: string, keyCode: string) => code === keyCode || key === letter
    if (mod && !event.altKey && !event.shiftKey && matches('p', 'KeyP') && onPreserveSizeChange) {
      event.preventDefault()
      event.stopPropagation()
      if (!event.repeat) onPreserveSizeChange(!preserveSize)
      return
    }
    if (mod && event.shiftKey && !event.altKey && matches('h', 'KeyH') && onHideNestedChange) {
      event.preventDefault()
      event.stopPropagation()
      if (!event.repeat) onHideNestedChange(!hideNested)
      return
    }
    if (mod && !event.shiftKey && !event.altKey && matches('f', 'KeyF')) {
      event.preventDefault()
      event.stopPropagation()
      if (!event.repeat) toggleFilter()
      return
    }
    if (mod && event.key === 'ArrowUp') {
      event.preventDefault()
      event.stopPropagation()
      if (event.repeat) return
      if (event.altKey) clearFilters()
      else if (groupFilter) setGroupFilter(parentGroup(groupFilter) || undefined)
      else if (libraryFilter) setLibraryFilter(undefined)
      return
    }
    if (event.key === 'Escape' && filterOpen) {
      event.preventDefault()
      event.stopPropagation()
      setFilterOpen(false)
      return
    }
    modalKeyDown(event, onClose)
  }
  const scopeLabel = groupFilter || libraryFilter || (en ? 'All Components' : '全部组件')
  const toggleCollapsed = (path: string) => {
    setCollapsed(current => {
      const next = new Set(current)
      if (next.has(path)) next.delete(path)
      else next.add(path)
      return next
    })
  }
  const renderOption = (index: number) => {
    const candidate = matching[index]
    if (!candidate) return null
    const { id, name, source } = candidate
    const preview = assetPreview(candidate)
    const variantCount = candidate.variantCount ?? candidate.variants?.length ?? (candidate.variant ? 2 : 0)
    const variants = candidate.variant || variantCount > 1 || (candidate.variants && candidate.variants.length > 1)
    const selected = choice?.id === id
    return (
      <li key={id} role="presentation">
        <button
          ref={element => {
            if (element) optionRefs.current.set(id, element)
            else optionRefs.current.delete(id)
          }}
          type="button"
          role="option"
          data-value={id}
          aria-selected={selected}
          disabled={candidate.disabled}
          className="sketch-asset-picker-option"
          onMouseEnter={() => setInspected(id)}
          onFocus={() => setInspected(id)}
          onClick={() => {
            if (candidate.disabled) return
            setChosen(id); setInspected(id); setError('')
          }}
          onDoubleClick={() => {
            if (candidate.disabled) return
            setChosen(id); setInspected(id); choose(id)
          }}
        >
          {preview && <span className="sketch-asset-picker-preview">{preview}</span>}
          <span className="sketch-asset-picker-text">
            <span className="sketch-asset-picker-name">{highlightSearchMatch(name, query, 'search-match sketch-asset-picker-match')}</span>
            {source && <small className="sketch-asset-picker-source">{source}</small>}
          </span>
          {variants && (
            <span
              className="sketch-asset-picker-variant asset-variant-badge"
              data-testid="sketch-asset-picker-variant-badge"
              data-variant-count={variantCount > 1 ? variantCount : undefined}
              title={en ? 'Component with variants' : '包含变体的组件'}
              aria-label={en ? 'Component with variants' : '包含变体的组件'}
            >
              {en ? 'Variants' : '变体'}
            </span>
          )}
        </button>
      </li>
    )
  }
  const renderGroup = (path: string): ReactNode => {
    const node = groups.get(path)
    if (!node) return null
    const isCollapsed = collapsed.has(path)
    const depth = path.split('/').length - 1
    return (
      <Fragment key={path}>
        <li role="presentation">
          <button
            type="button"
            className="sketch-asset-picker-group"
            data-group={path}
            aria-expanded={!isCollapsed}
            style={{ paddingInlineStart: 8 + depth * 12 }}
            onClick={() => toggleCollapsed(path)}
          >
            <ChevronRight size={12} aria-hidden="true" />
            <span>{node.label}</span>
          </button>
        </li>
        {!isCollapsed && <>
          {node.entries.map(renderOption)}
          {node.children.map(child => renderGroup(child))}
        </>}
      </Fragment>
    )
  }
  const toggleButton = (pressed: boolean, next: () => void, label: string, shortcut: string, testId: string, icon: ReactNode) => (
    <button
      type="button"
      role="switch"
      aria-label={label}
      aria-checked={pressed}
      data-testid={testId}
      className="sketch-asset-picker-toggle"
      title={`${label} (${shortcut})`}
      onClick={next}
    >
      {icon}
      <span>{label}</span>
      <kbd>{shortcut}</kbd>
    </button>
  )
  return createPortal(
    <div className={floating ? 'frame-preset-backdrop sketch-insert-window-backdrop' : 'frame-preset-backdrop'} onPointerDown={event => {
      event.stopPropagation()
      if (event.target === event.currentTarget && event.button === 0 && event.isPrimary !== false) onClose()
    }}>
      <section ref={dialog} tabIndex={-1}
        className={[floating ? 'frame-preset-panel sketch-replacement-panel sketch-insert-window' : 'frame-preset-panel sketch-replacement-panel',
          largePreview ? 'sketch-asset-picker-panel' : ''].filter(Boolean).join(' ')}
        data-ui-mode={uiMode} data-sketch-insert-window={floating ? 'true' : undefined}
        data-sketch-asset-picker-preview={largePreview ? previewChoice?.id : undefined}
        role="dialog" aria-modal="true" aria-label={title} onKeyDown={handleKeyDown}>
        <header>
          <strong>{title}</strong>
          <button type="button" className="dialog-close-btn" aria-label={en ? 'Close' : '关闭'} onClick={onClose}>×</button>
        </header>
        <form onSubmit={event => { event.preventDefault(); choose() }}>
          {headerControls}
          <div className="sketch-asset-picker-search-row">
            <input ref={search} type="search" aria-label={searchLabel} placeholder={searchLabel}
              value={query} onChange={event => { setQuery(event.target.value); setChosen(''); setInspected(''); setError('') }}
              onKeyDown={event => handleNavigationKeyDown(event, false)} />
            <button type="button" className="sketch-asset-picker-command" data-testid="sketch-asset-picker-command-bar"
              aria-label={en ? 'Open in Command Bar' : '在命令栏中打开'}
              title={`${en ? 'Open in Command Bar' : '在命令栏中打开'} (${formatShortcutCombo('Mod+K', platform)})`}
              onClick={openCommandBar}>
              <Command size={13} aria-hidden="true" />
              <span>{en ? 'Command Bar' : '命令栏'}</span>
            </button>
          </div>
          <div className="sketch-asset-picker-pathbar">
            <button type="button" className="sketch-asset-picker-filter-trigger" data-testid="sketch-asset-picker-group-filter"
              aria-haspopup="menu" aria-expanded={filterOpen}
              title={en ? 'Filter by group or library' : '按编组或组件库筛选'}
              onClick={toggleFilter}>
              <FolderClosed size={13} aria-hidden="true" />
              <span>{scopeLabel}</span>
            </button>
            {(groupFilter || libraryFilter) && (
              <button type="button" className="sketch-asset-picker-clear-filter" data-testid="sketch-asset-picker-clear-filter"
                aria-label={en ? 'Clear filter' : '清除筛选'} title={en ? 'Clear filter' : '清除筛选'}
                onClick={clearFilters}>×</button>
            )}
          </div>
          {filterOpen && (
            <div className="sketch-asset-picker-filter-menu" role="menu" data-testid="sketch-asset-picker-filter-menu"
              aria-label={en ? 'Component groups' : '组件编组'}>
              <button type="button" role="menuitemradio" aria-checked={!groupFilter && !libraryFilter}
                data-group="" onClick={() => { clearFilters(); setFilterOpen(false) }}>
                {en ? 'All Components' : '全部组件'}
              </button>
              {libraries.map(source => (
                <button key={'library:' + source} type="button" role="menuitemradio"
                  aria-checked={libraryFilter === source} data-library={source}
                  onClick={() => { setLibraryFilter(source); setGroupFilter(undefined); setFilterOpen(false) }}>
                  {source}
                </button>
              ))}
              {[...allGroupPaths].map(path => (
                <button key={'group:' + path} type="button" role="menuitemradio"
                  aria-checked={groupFilter === path} data-group={path}
                  style={{ paddingInlineStart: 8 + (path.split('/').length - 1) * 12 }}
                  onClick={() => { setGroupFilter(path); setLibraryFilter(undefined); setFilterOpen(false) }}>
                  {path}
                </button>
              ))}
            </div>
          )}
          <div className="sketch-asset-picker-options">
            {onPreserveSizeChange && toggleButton(!!preserveSize, () => onPreserveSizeChange(!preserveSize),
              en ? 'Preserve current dimensions' : '保留当前尺寸', formatShortcutCombo('Mod+P', platform),
              'sketch-asset-picker-preserve-size', <Scaling size={13} aria-hidden="true" />)}
            {onHideNestedChange && toggleButton(!!hideNested, () => onHideNestedChange(!hideNested),
              en ? 'Hide nested component' : '隐藏嵌套组件', formatShortcutCombo('Mod+Shift+H', platform),
              'sketch-asset-picker-hide-nested', <EyeOff size={13} aria-hidden="true" />)}
          </div>
          {guidance && (
            <div className="sketch-asset-picker-guidance" role="status" data-testid="sketch-asset-picker-guidance"
              data-kind={guidance.kind ?? 'disabled'}>
              <span>{guidance.message ?? (guidance.kind === 'missing'
                ? (en ? 'The source library for this asset is missing.' : '此资源的来源组件库缺失。')
                : (en ? 'Some assets are hidden because their library is disabled or missing.' : '部分资源已隐藏，因为其组件库已停用或缺失。'))}</span>
              <span className="sketch-asset-picker-guidance-actions">
                {guidance.onAllow && (
                  <button type="button" data-testid="sketch-asset-picker-allow" onClick={() => guidance.onAllow?.()}>
                    {guidance.allowLabel ?? (en ? 'Replace anyway' : '仍然替换')}
                  </button>
                )}
                {guidance.onOpenSettings && (
                  <button type="button" data-testid="sketch-asset-picker-open-settings" onClick={() => guidance.onOpenSettings?.()}>
                    {guidance.settingsLabel ?? (en ? 'Open settings' : '打开设置')}
                  </button>
                )}
              </span>
            </div>
          )}
          {matching.length ? <div className="sketch-asset-picker-body">
            <ul ref={listRef} className="sketch-asset-picker-list" role="listbox" aria-label={title} onKeyDown={event => handleNavigationKeyDown(event, true)}>
              {rootEntries.map(renderOption)}
              {rootChildren.map(path => renderGroup(path))}
            </ul>
            {largePreview && previewChoice ? <aside className="sketch-asset-picker-large"
              aria-label={pickerText[locale].preview} data-asset-id={previewChoice.id}>
              <div className="sketch-asset-picker-large-frame">{largePreview}</div>
              <strong>{highlightSearchMatch(previewChoice.name, query, 'search-match sketch-asset-picker-match')}</strong>
              {previewChoice.source && <small>{previewChoice.source}</small>}
              {previewChoice.keywords?.trim() && <p>{highlightSearchMatch(previewChoice.keywords, query, 'search-match sketch-asset-picker-match')}</p>}
            </aside> : null}
          </div> : <p role="status" className="dialog-status-note">{emptyLabel}</p>}
          {error && <p role="alert">{error}</p>}
          {footerControls}
          <div className="sketch-dialog-actions">
            <button type="button" className="dialog-btn" onClick={onClose}>{en ? 'Cancel' : '取消'}</button>
            <button type="submit" className="dialog-btn primary" disabled={disableConfirm || (!choice && !canConfirmHideOnly)}>{confirmLabel}</button>
          </div>
        </form>
      </section>
    </div>,
    document.body,
  )
}
