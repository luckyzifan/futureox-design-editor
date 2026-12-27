import { Fragment, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type MouseEvent as ReactMouseEvent, type ReactNode } from 'react'
import { createPortal, flushSync } from 'react-dom'
import { AlignLeft, Command as CommandGlyph, Component, Copy, Eye, FileText, Layers, LayoutGrid, Orbit, Palette, Puzzle, Search, Shapes, Sparkles, Type, Undo2 } from 'lucide-react'
import { commandSearchEntries, commandSearchCopy, commandSearchGroupLabel, commandSearchTabForEntry, filterCommandSearch, quickInsertEntries, quickInsertSwapTarget, runCommandSearch, type CommandSearchEntry, type CommandSearchTab } from './command-search'
import { commandRecentRank } from './command-recent'
import { SelectionAiOptionsHost } from './design-ai/SelectionAiOptionsDialog'
import { LocalComponentSearchHost } from './design-ai/LocalComponentSearchDialog'
import { FirstDraftHost } from './design-ai/FirstDraftDialog'
import { AnnotationQueueHost } from './design-ai/AnnotationQueueHost'
import { closeCommandSearch, commandSearchInitialQuery, commandSearchReplacement, commandSearchReturnTarget, commandSearchScope, commandSearchSnapshot, requestCommandSearch, subscribeCommandSearch, type CommandSearchReplaceKind, type CommandSearchScope } from './command-search-session'
import { desktopBridge } from './desktop'
import { acceptedDeclaredPlugins, PLUGIN_HOST_EDITOR_TYPES, pluginMatchesLayout, type DeclaredPlugin } from './plugins/catalog'
import type { Editor } from './engine'
import { useEditorReadOnly } from './editor-selectors'
import { interfacePreference, useInterfacePreferences } from './interface-preference'
import { useModalEscape, useModalOwnership, wrapModalTabFocus } from './modal-keyboard'
import { hasPendingEdits } from './pending-edits'
import { beginComponentDrag, endComponentDrag } from './component-drag'
import { formatShortcutCombo, shortcutPlatform } from './shortcut-profiles'
import { useFigmaDrawMode } from './figma-toolbelt'
import { useFigmaDevMode } from './figma-dev-mode'
import { useShortcutProfile, useShortcutProfileMode } from './shortcut-preference'
import { SketchAssetPreview } from './SketchAssetPreview'
import { SketchCategoryGlyph, type SketchComponentCategory } from './sketch-component-categories'
import { highlightSearchMatch, searchMatchTokens } from './search-highlight'
import type { DesignDocument } from './model'
import './command-search.css'

const RECENTS_SECTION_LABELS = {
  en: 'Recents',
  'zh-CN': '最近使用',
} as const

/** Global command search. Query, highlight and focus live in the shell, not the document. */
export function CommandSearch({ editor }: { editor: Editor }) {
  const token = useSyncExternalStore(subscribeCommandSearch, commandSearchSnapshot, () => 0)
  return <>
    {token ? createPortal(<CommandSearchDialog key={token} editor={editor} scope={commandSearchScope()} />, document.body) : null}
    <SelectionAiOptionsHost editor={editor} />
    <LocalComponentSearchHost editor={editor} />
    <FirstDraftHost editor={editor} />
    <AnnotationQueueHost editor={editor} />
  </>
}

function CommandSearchDialog({ editor, scope }: { editor: Editor; scope: CommandSearchScope }) {
  const replaceKind = commandSearchReplacement()
  const { locale, uiMode, figmaSimplifyActionsFocus, sketchCommandBarHideNested } = useInterfacePreferences()
  const figmaDraw = useFigmaDrawMode()
  const figmaDev = useFigmaDevMode()
  const profile = useShortcutProfile()
  const profileMode = useShortcutProfileMode()
  const inserting = scope === 'components'
  const commandText = commandSearchCopy(uiMode, locale)
  const text = inserting ? {
    ...commandText,
    title: replaceKind ? commandText.replaceTitle : commandText.quickInsertTitle,
    search: locale === 'en' ? 'Search components' : '搜索可插入组件',
    placeholder: locale === 'en' ? 'Find a component or library…' : '搜索组件或组件库…',
    empty: locale === 'en' ? 'No matching components' : '没有匹配的组件',
  } : commandText
  const listId = useId()
  const dialog = useRef<HTMLElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const tabList = useRef<HTMLDivElement>(null)
  const filterTrigger = useRef<HTMLButtonElement>(null)
  const filterMenu = useRef<HTMLDivElement>(null)
  const running = useRef(false)
  const lastPointer = useRef<{ x: number; y: number } | null>(null)
  const keyboardNavigation = useRef(false)
  const [query, setQuery] = useState(() => commandSearchInitialQuery())
  const [active, setActive] = useState(0)
  const [tab, setTab] = useState<CommandSearchTab>('all')
  const [group, setGroup] = useState<string | null>(null)
  const [filterOpen, setFilterOpen] = useState(false)
  const [plugins, setPlugins] = useState<DeclaredPlugin[]>([])
  useEffect(() => {
    let alive = true
    const host = desktopBridge()?.plugins
    const listPlugins = host?.list
    if (!listPlugins || inserting) return
    let generation = 0
    const refresh = () => {
      const request = ++generation
      void listPlugins().then(res => {
        if (!alive || request !== generation) return
        setPlugins(res.status === 'ok' ? acceptedDeclaredPlugins(res.plugins, PLUGIN_HOST_EDITOR_TYPES).filter(plugin => pluginMatchesLayout(plugin, uiMode)) : [])
      }).catch(error => { if (alive && request === generation) setPlugins([]); void error })
    }
    refresh()
    const off = host?.onChanged?.(refresh)
    return () => { alive = false; off?.() }
  }, [inserting, uiMode])
  const readOnly = useEditorReadOnly(editor)
  const revision = useSyncExternalStore(editor.subscribe, () => [
    editor.sessionGeneration, editor.state.version, editor.state.selection.join('\n'), editor.state.tool, editor.state.page,
    editor.state.busy, editor.interactionActive, editor.canUndo, editor.canRedo, editor.readOnly,
  ].join('|'), () => '')
  const context = useMemo(() => ({ profile, platform: shortcutPlatform(), desktop: !!desktopBridge(), uiMode, figmaDraw: uiMode === 'figma' && figmaDraw, figmaDev: uiMode === 'figma' && figmaDev, profileExplicit: profileMode !== 'follow-layout' }), [profile, profileMode, uiMode, figmaDraw, figmaDev])
  const entries = useMemo(() => inserting ? quickInsertEntries(editor, locale) : commandSearchEntries(editor, context, locale, { plugins }),
    [editor, context, locale, revision, readOnly, inserting, plugins, sketchCommandBarHideNested])
  const hideDisabledInFigma = uiMode === 'figma' && !inserting && !query.trim()
  const showTabs = !inserting && uiMode === 'figma'
  const visiblePool = useMemo(() => hideDisabledInFigma ? entries.filter(entry => !entry.disabled) : entries, [entries, hideDisabledInFigma])
  const tabPool = useMemo(() => showTabs && tab !== 'all' ? visiblePool.filter(entry => commandSearchTabForEntry(entry) === tab) : visiblePool, [visiblePool, showTabs, tab])
  const groups = useMemo(() => [...new Set(tabPool.map(entry => entry.group))], [tabPool])
  const effectiveGroup = group && groups.includes(group) ? group : null
  const scoped = useMemo(() => effectiveGroup ? tabPool.filter(entry => entry.group === effectiveGroup) : tabPool, [tabPool, effectiveGroup])
  const filtered = useMemo(() => filterCommandSearch(scoped, query), [scoped, query])
  const results = useMemo(() => {
    if (!showTabs || effectiveGroup) return filtered
    const trimmed = query.trim().toLowerCase()
    const aiQuery = /(^|\s)ai(\s|$)/.test(trimmed)
    if (!aiQuery) return filtered
    const aiEntries = filtered.filter(entry => entry.group === 'ai')
    if (!aiEntries.length) return filtered
    return [...aiEntries, ...filtered.filter(entry => entry.group !== 'ai')]
  }, [filtered, showTabs, effectiveGroup, query])
  const enabledIndices = useMemo(() => results.flatMap((entry, entryIndex) => entry.disabled ? [] : [entryIndex]), [results])
  const index = useMemo(() => {
    if (!results.length) return 0
    const clamped = Math.min(active, results.length - 1)
    if (!enabledIndices.length) return clamped
    if (enabledIndices.includes(clamped)) return clamped
    return enabledIndices.find(entryIndex => entryIndex >= clamped) ?? enabledIndices[0]
  }, [active, enabledIndices, results.length])
  const selected = results[index]
  const moveActive = (direction: 1 | -1 | 'home' | 'end') => {
    keyboardNavigation.current = true
    if (!results.length) return
    if (!enabledIndices.length) {
      setActive(direction === 'home' ? 0 : direction === 'end' ? results.length - 1 : current => {
        const start = Math.min(current, results.length - 1)
        return direction === 1 ? (start + 1) % results.length : (start - 1 + results.length) % results.length
      })
      return
    }
    if (direction === 'home') { setActive(enabledIndices[0]); return }
    if (direction === 'end') { setActive(enabledIndices.at(-1)!); return }
    const position = enabledIndices.indexOf(index)
    const next = position < 0 ? 0 : (position + direction + enabledIndices.length) % enabledIndices.length
    setActive(enabledIndices[next])
  }
  const closeFilter = () => {
    setFilterOpen(false)
    input.current?.focus()
  }
  useModalOwnership(dialog, input, commandSearchReturnTarget())
  useModalEscape(true, () => {
    if (filterOpen) closeFilter()
    else closeCommandSearch()
  })
  useEffect(() => {
    if (!filterOpen) return
    filterMenu.current?.querySelector<HTMLButtonElement>('button')?.focus()
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null
      if (!target) return
      if (filterMenu.current?.contains(target) || filterTrigger.current?.contains(target)) return
      setFilterOpen(false)
    }
    const onBlur = () => setFilterOpen(false)
    document.addEventListener('pointerdown', onPointerDown, true)
    window.addEventListener('blur', onBlur)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true)
      window.removeEventListener('blur', onBlur)
    }
  }, [filterOpen])
  const chooseGroup = (next: string | null) => {
    // Switching a group narrows the same query; it never discards typed words.
    setGroup(next); setActive(0); closeFilter()
  }
  const chooseTab = (next: CommandSearchTab) => {
    setTab(next); setGroup(null); setActive(0)
  }
  const tabs: readonly (readonly [CommandSearchTab, string])[] = [
    ['all', text.tabAll],
    ['assets', text.tabAssets],
    ['plugins', text.tabPlugins],
    ['actions', text.tabActions],
  ]
  const activate = async (entry: CommandSearchEntry | undefined, swap = false) => {
    if (!entry || entry.disabled || running.current) return
    // In Sketch the unified Command Bar swaps a selected component instance
    // when its component result is chosen; Option/Command+Enter still selects
    // replace explicitly in the component picker on either layout.
    const sketchSwap = uiMode === 'sketch' && scope === 'commands' && entry.action.kind === 'insert-component'
    const swapTarget = swap || sketchSwap ? quickInsertSwapTarget(editor) : undefined
    if (swap && !swapTarget) return
    running.current = true
    const before = editor.state.doc
    const pending = hasPendingEdits(editor)
    const reopen = commandSearchReturnTarget()
    const replace = replaceKind
    // Drop the modal before dispatch. The shared command path refuses work while a dialog owns the keyboard.
    flushSync(() => closeCommandSearch())
    try { await runCommandSearch(editor, entry, context, swapTarget, replace) }
    finally { running.current = false }
    if (pending && hasPendingEdits(editor) && editor.state.doc === before) requestCommandSearch(reopen, scope)
  }
  const swapModifier = (event: { altKey: boolean; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean }) =>
    inserting && !event.metaKey && !event.shiftKey &&
    (context.platform === 'mac' ? event.altKey && !event.ctrlKey : event.ctrlKey && !event.altKey)
  return <div className="command-search-backdrop" data-ui-mode={uiMode}
    onPointerDownCapture={event => {
      if (event.target !== event.currentTarget) return
      event.stopPropagation()
      event.preventDefault()
      if (event.button !== 0 || event.isPrimary === false) return
      // A backdrop click dismisses only the innermost layer.
      if (filterOpen) closeFilter()
      else closeCommandSearch()
    }}
    onPointerDown={event => {
      event.stopPropagation()
    }}>
    <section ref={dialog} className="command-search-dialog" data-ui-mode={uiMode} data-command-group={group ?? undefined}
      data-has-preview={uiMode === 'sketch' && selected?.asset ? 'true' : undefined}
      role="dialog" aria-modal="true" aria-label={text.title} tabIndex={-1}
      onKeyDown={event => {
        event.stopPropagation()
        if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
        const primary = shortcutPlatform() === 'mac' ? event.metaKey : event.ctrlKey
        if (primary && !event.shiftKey && !event.altKey && event.key.toLowerCase() === 'f') {
          event.preventDefault()
          if (!event.repeat) {
            if (inserting || (!filterOpen && document.activeElement !== input.current)) {
              input.current?.focus()
              input.current?.select()
            } else if (filterOpen) closeFilter()
            else setFilterOpen(true)
          }
          return
        }
        // Sketch Command Bar: ⌘↑ enters the selected group or goes back to all
        // commands; ⌥⌘↑ returns to all commands / current library; ⌃⌥⌘↑ always
        // returns to all commands/components and jumps to the top row.
        if (!inserting && event.ctrlKey && event.altKey && event.key === 'ArrowUp' && primary) {
          event.preventDefault()
          if (event.repeat) return
          keyboardNavigation.current = true
          setGroup(null); setActive(0); closeFilter()
          return
        }
        if (inserting && primary && event.altKey && !event.ctrlKey && event.key === 'ArrowUp') {
          event.preventDefault()
          if (event.repeat) return
          keyboardNavigation.current = true
          setGroup(null); setActive(0); closeFilter()
          return
        }
        if (inserting && event.ctrlKey && event.altKey && primary && event.key === 'ArrowUp') {
          event.preventDefault()
          if (event.repeat) return
          keyboardNavigation.current = true
          setGroup(null); setActive(0); closeFilter()
          return
        }
        if (!inserting && primary && event.altKey && event.key === 'ArrowUp') {
          event.preventDefault()
          if (event.repeat) return
          keyboardNavigation.current = true
          setGroup(null); setActive(0); closeFilter()
          return
        }
        if (!inserting && primary && !event.altKey && event.key === 'ArrowUp') {
          event.preventDefault()
          if (event.repeat) return
          keyboardNavigation.current = true
          setGroup(current => current ? null : selected?.group ?? current)
          setActive(0)
          closeFilter()
          return
        }
        if (!inserting && primary && !event.altKey && event.key === 'ArrowDown') {
          event.preventDefault()
          if (event.repeat) return
          if (filterOpen) closeFilter()
          else setFilterOpen(true)
          return
        }
        if (inserting && primary && !event.shiftKey && !event.altKey && event.key.toLowerCase() === 'p') {
          event.preventDefault()
          if (event.repeat) return
          interfacePreference.set({ sketchPreserveInstanceSize: !interfacePreference.getSnapshot().sketchPreserveInstanceSize })
          return
        }
        if (inserting && primary && event.shiftKey && !event.altKey && event.key.toLowerCase() === 'h') {
          event.preventDefault()
          if (event.repeat) return
          interfacePreference.set({ sketchCommandBarHideNested: !interfacePreference.getSnapshot().sketchCommandBarHideNested })
          return
        }
        if (filterOpen && (event.key === 'ArrowDown' || event.key === 'ArrowUp' || event.key === 'Home' || event.key === 'End')) {
          event.preventDefault()
          const buttons = [...(filterMenu.current?.querySelectorAll<HTMLButtonElement>('button') ?? [])]
          if (!buttons.length) return
          const at = Math.max(0, buttons.indexOf(document.activeElement as HTMLButtonElement))
          const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1
            : event.key === 'ArrowDown' ? (at + 1) % buttons.length : (at - 1 + buttons.length) % buttons.length
          buttons[next]?.focus()
          return
        }
        if (event.key === 'Escape') {
          event.preventDefault(); if (!event.repeat) { if (filterOpen) closeFilter(); else closeCommandSearch() }
          return
        }
        if (event.key === 'Tab') {
          wrapModalTabFocus(event, dialog.current)
          return
        }
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault()
          moveActive(event.key === 'ArrowDown' ? 1 : -1)
          if (event.target !== input.current) input.current?.focus()
          return
        }
        if (event.key === 'Home' || event.key === 'End') {
          if (event.target === input.current || event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) return
          event.preventDefault()
          moveActive(event.key === 'Home' ? 'home' : 'end')
          return
        }
        const targetEl = event.target as HTMLElement | null
        const activeTabTarget = !!targetEl?.closest?.('[role="tab"]') && targetEl.getAttribute('aria-selected') === 'true'
        if (event.key === 'Enter' && (event.target === input.current || (!filterOpen && activeTabTarget))) {
          event.preventDefault()
          if (!event.repeat) void activate(selected, swapModifier(event))
        }
      }}>
      <div className="command-search-bar">
        <Search size={15} className="command-search-icon" aria-hidden="true" />
        <input ref={input} role="combobox" aria-autocomplete="list" aria-expanded="true" aria-controls={listId}
          aria-activedescendant={selected ? `${listId}-${selected.id}` : undefined} aria-label={text.search}
          placeholder={text.placeholder} value={query} onFocus={() => setFilterOpen(false)}
          onChange={event => { setQuery(event.target.value); setActive(0) }} />
        <div className="command-search-bar-actions">
          {!showTabs && !inserting && group && <button type="button" className="command-search-parent"
            tabIndex={figmaSimplifyActionsFocus ? -1 : undefined}
            aria-label={text.allCommands} title={`${text.allCommands} (${formatShortcutCombo('Mod+ArrowUp', shortcutPlatform())})`}
            onClick={() => { setGroup(null); setActive(0); closeFilter() }}>
            ← {text.allCommands}
          </button>}
          {!showTabs && !inserting && <button ref={filterTrigger} type="button" className="command-search-filter" aria-haspopup="menu" aria-expanded={filterOpen}
            tabIndex={figmaSimplifyActionsFocus ? -1 : undefined}
            aria-label={text.filter} onClick={() => setFilterOpen(open => !open)}>
            {group ? commandSearchGroupLabel(group, locale) : text.filter}
          </button>}
          <button type="button" className="command-search-close" tabIndex={figmaSimplifyActionsFocus ? -1 : undefined}
            aria-label={text.close} title={text.close} onClick={() => closeCommandSearch()}>×</button>
        </div>
      </div>
      {showTabs && <div className="command-search-tabs-bar">
        <div ref={tabList} className="command-search-tabs" role="tablist" aria-label={text.tabsLabel}
          onKeyDown={event => {
            if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
            if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
            if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight' && event.key !== 'Home' && event.key !== 'End') return
            const targetTab = (event.target as HTMLElement | null)?.closest<HTMLButtonElement>('[role="tab"]')
            if (!targetTab) return
            event.preventDefault()
            event.stopPropagation()
            const currentValue = targetTab.dataset.commandTab as CommandSearchTab | undefined
            const currentIndex = Math.max(0, tabs.findIndex(([value]) => value === (currentValue ?? tab)))
            const nextIndex = event.key === 'Home' ? 0
              : event.key === 'End' ? tabs.length - 1
                : event.key === 'ArrowRight' ? (currentIndex + 1) % tabs.length
                  : (currentIndex - 1 + tabs.length) % tabs.length
            const nextValue = tabs[nextIndex][0]
            chooseTab(nextValue)
            tabList.current?.querySelector<HTMLButtonElement>(`[data-command-tab="${nextValue}"]`)?.focus()
          }}>
          {tabs.map(([value, label]) => (
            <button key={value} type="button" role="tab" data-command-tab={value} aria-selected={tab === value}
              tabIndex={figmaSimplifyActionsFocus ? -1 : tab === value ? 0 : -1} onClick={() => chooseTab(value)}>{label}</button>
          ))}
        </div>
        <div className="command-search-tabs-actions">
          {group && <button type="button" className="command-search-parent"
            tabIndex={figmaSimplifyActionsFocus ? -1 : undefined}
            aria-label={text.allCommands} title={`${text.allCommands} (${formatShortcutCombo('Mod+ArrowUp', shortcutPlatform())})`}
            onClick={() => { setGroup(null); setActive(0); closeFilter() }}>
            ← {text.allCommands}
          </button>}
          <button ref={filterTrigger} type="button" className="command-search-filter" aria-haspopup="menu" aria-expanded={filterOpen}
            tabIndex={figmaSimplifyActionsFocus ? -1 : undefined}
            aria-label={text.filter} onClick={() => setFilterOpen(open => !open)}>
            {group ? commandSearchGroupLabel(group, locale) : text.filter}
          </button>
        </div>
      </div>}
      {!inserting && filterOpen && <div ref={filterMenu} className="command-search-filter-menu" role="menu" aria-label={text.resultGroup}
        onKeyDown={event => {
          if (event.nativeEvent.isComposing || event.keyCode === 229) return
          if (event.key !== 'Escape') return
          event.preventDefault(); event.stopPropagation(); closeFilter()
        }}>
        <button type="button" role="menuitemradio" aria-checked={!group} onClick={() => chooseGroup(null)}>{text.allCommands}</button>
        {groups.map(item => <button type="button" role="menuitemradio" key={item} aria-checked={group === item}
          onClick={() => chooseGroup(item)}>{commandSearchGroupLabel(item, locale)}</button>)}
      </div>}
      {results.length ? <div className="command-search-body">
        <CommandSearchOptions
          listId={listId}
          label={text.search}
          doc={editor.state.doc}
          editor={editor}
          query={query}
          entries={results}
          activeIndex={index}
          aiSectionLabel={showTabs ? text.aiSection : ''}
          recentsSectionLabel={showTabs && !query.trim() && !effectiveGroup ? RECENTS_SECTION_LABELS[locale] : ''}
          onActivate={(entry, event) => void activate(entry, swapModifier(event))}
          onHover={(event, entryIndex) => {
            const previous = lastPointer.current
            lastPointer.current = { x: event.clientX, y: event.clientY }
            if (keyboardNavigation.current) {
              const moved = !!(event.movementX || event.movementY) ||
                !!(previous && (previous.x !== event.clientX || previous.y !== event.clientY))
              if (!moved) return
              keyboardNavigation.current = false
            }
            setActive(entryIndex)
          }} />
        {uiMode === 'sketch' && selected?.asset ? <CommandSearchAssetPreview
          doc={editor.state.doc} entry={selected} previewLabel={text.assetPreview} query={query} /> : null}
      </div> : <p className="command-search-empty" role="status">{text.empty}</p>}
    </section>
  </div>
}

const COMMAND_ROW_HEIGHT = 46
const COMMAND_ROW_HEIGHT_DETAIL = 62
const COMMAND_SECTION_HEIGHT = 26
const COMMAND_VIRTUALIZE_AFTER = 70
const COMMAND_OVERSCAN = 8

function rowHasDetail(entry: CommandSearchEntry | undefined): boolean {
  return !!(entry?.reason || entry?.detail)
}
function rowHeight(entry: CommandSearchEntry | undefined): number {
  return rowHasDetail(entry) ? COMMAND_ROW_HEIGHT_DETAIL : COMMAND_ROW_HEIGHT
}

function commandGroupGlyph(group: string): ReactNode {
  switch (group) {
    case 'history': return <Undo2 size={16} />
    case 'clipboard': return <Copy size={16} />
    case 'component': return <Component size={16} />
    case 'visibility':
    case 'view': return <Eye size={16} />
    case 'naming':
    case 'pages':
    case 'panels': return <FileText size={16} />
    case 'order':
    case 'structure': return <Layers size={16} />
    case 'layout': return <LayoutGrid size={16} />
    case 'geometry':
    case 'selection': return <Shapes size={16} />
    case 'text':
    case 'typography': return <Type size={16} />
    case 'arrange': return <AlignLeft size={16} />
    case 'prototype': return <Orbit size={16} />
    case 'effects':
    case 'style': return <Palette size={16} />
    case 'plugins':
    case 'libraries': return <Puzzle size={16} />
    case 'variables':
    case 'templates': return <LayoutGrid size={16} />
    case 'ai': return <Sparkles size={16} />
    default: return <CommandGlyph size={16} />
  }
}

function CommandSearchThumb({ doc, entry }: { doc: DesignDocument; entry: CommandSearchEntry }) {
  if (!entry.asset) {
    return <span className="command-search-glyph" aria-hidden="true">{commandGroupGlyph(entry.group)}</span>
  }
  const { category, id, name } = entry.asset
  return <span className="command-search-thumb" data-command-thumb={category} aria-hidden="true">
    <SketchAssetPreview doc={doc} item={{ id, name }} category={category}
      icon={<SketchCategoryGlyph category={category} size={18} />} />
  </span>
}

function matchedCommandAlias(entry: CommandSearchEntry, query: string): string | undefined {
  const tokens = searchMatchTokens(query)
  if (!tokens.length) return
  const label = entry.label.toLocaleLowerCase()
  if (tokens.every(token => label.includes(token))) return
  const aliases = entry.aliases.filter(alias => alias.trim().length > 0)
  return aliases.find(alias => {
    const lower = alias.toLocaleLowerCase()
    return tokens.every(token => lower.includes(token))
  })
}

function CommandSearchMeta({ entry, query }: { entry: CommandSearchEntry; query: string }) {
  const alias = matchedCommandAlias(entry, query)
  if (alias) {
    return <span className="command-search-path command-search-alias" title={alias}>
      {highlightSearchMatch(alias, query, 'search-match command-search-match')}
    </span>
  }
  const path = entry.menuPath?.join(' > ')
  if (path) return <span className="command-search-path" title={path}>{path}</span>
  return null
}

function CommandSearchAssetPreview({ doc, entry, previewLabel, query }: {
  doc: DesignDocument
  entry: CommandSearchEntry
  previewLabel: string
  query: string
}) {
  const asset = entry.asset
  if (!asset) return null
  return <aside className="command-search-preview" data-command-preview={asset.category}
    aria-label={previewLabel}>
    <div className="command-search-preview-frame">
      <SketchAssetPreview doc={doc} item={{ id: asset.id, name: asset.name }} category={asset.category}
        icon={<SketchCategoryGlyph category={asset.category} size={44} />} />
    </div>
    <div className="command-search-preview-meta">
      <strong>{highlightSearchMatch(entry.label, query, 'search-match command-search-match')}</strong>
      {entry.detail ? <span>{entry.detail}</span> : null}
      {entry.menuPath?.length ? <span className="command-search-path">{entry.menuPath.join(' > ')}</span> : null}
    </div>
  </aside>
}

function CommandSearchOptions({ listId, label, doc, editor, query, entries, activeIndex, aiSectionLabel, recentsSectionLabel, onActivate, onHover }: {
  listId: string
  label: string
  doc: DesignDocument
  query: string
  entries: readonly CommandSearchEntry[]
  editor: Editor
  activeIndex: number
  aiSectionLabel: string
  recentsSectionLabel: string
  onActivate(entry: CommandSearchEntry, event: ReactMouseEvent<HTMLButtonElement>): void
  onHover(event: ReactMouseEvent<HTMLButtonElement>, entryIndex: number): void
}) {
  const listRef = useRef<HTMLDivElement>(null)
  const draggingComponentRef = useRef(false)
  useEffect(() => () => {
    if (draggingComponentRef.current) {
      draggingComponentRef.current = false
      endComponentDrag()
    }
  }, [])
  const [scrollTop, setScrollTop] = useState(0)
  const [viewport, setViewport] = useState(360)
  const virtualized = entries.length > COMMAND_VIRTUALIZE_AFTER
  const sectionAt = (entryIndex: number): { key: string; label: string } | null => {
    const entry = entries[entryIndex]
    if (!entry) return null
    if (recentsSectionLabel && entryIndex === 0 && !entry.disabled && commandRecentRank(entry.id) < Number.MAX_SAFE_INTEGER) {
      return { key: 'recents', label: recentsSectionLabel }
    }
    if (aiSectionLabel && entry.group === 'ai' && entries[entryIndex - 1]?.group !== 'ai') {
      return { key: 'ai', label: aiSectionLabel }
    }
    return null
  }
  const offsets = useMemo(() => {
    const next = [0]
    for (let entryIndex = 0; entryIndex < entries.length; entryIndex += 1) {
      const entry = entries[entryIndex]
      const heading = sectionAt(entryIndex) ? COMMAND_SECTION_HEIGHT : 0
      const base = next[next.length - 1] ?? 0
      next.push(base + heading + rowHeight(entry))
    }
    return next
  }, [entries, aiSectionLabel, recentsSectionLabel])
  const rowHeightAt = (entryIndex: number) => (sectionAt(entryIndex) ? COMMAND_SECTION_HEIGHT : 0) +
    rowHeight(entries[entryIndex])
  useEffect(() => {
    setScrollTop(0)
    if (listRef.current) listRef.current.scrollTop = 0
  }, [entries])
  useEffect(() => {
    const element = listRef.current
    if (!element || !virtualized) return
    const measure = () => setViewport(element.clientHeight || 360)
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [virtualized])
  const findIndex = (offset: number) => {
    let lo = 0, hi = entries.length
    while (lo < hi) {
      const mid = (lo + hi) >>> 1
      if (offsets[mid + 1] <= offset) lo = mid + 1
      else hi = mid
    }
    return Math.min(lo, entries.length - 1)
  }
  useLayoutEffect(() => {
    const list = listRef.current
    if (!entries.length) return
    if (!virtualized) {
      if (!list) return
      const activeEl = list.querySelector<HTMLElement>(`[data-command-index="${activeIndex}"]`)
      if (!activeEl) return
      if (typeof activeEl.scrollIntoView === 'function') activeEl.scrollIntoView({ block: 'nearest' })
      const top = activeEl.offsetTop
      const bottom = top + activeEl.offsetHeight
      if (top < list.scrollTop) list.scrollTop = top
      else if (list.clientHeight > 0 && bottom > list.scrollTop + list.clientHeight) {
        list.scrollTop = bottom - list.clientHeight + 8
      }
      return
    }
    const top = offsets[activeIndex] ?? 0
    const height = rowHeightAt(activeIndex)
    const visible = list?.clientHeight || viewport
    setScrollTop(previous => {
      let next = previous
      if (top < previous) next = top
      else if (top + height > previous + visible) next = top + height - visible + 12
      if (next !== previous && listRef.current) listRef.current.scrollTop = next
      return next
    })
  }, [activeIndex, entries, offsets, viewport, virtualized])
  const start = virtualized ? Math.max(0, findIndex(Math.max(0, scrollTop)) - COMMAND_OVERSCAN) : 0
  const end = virtualized ? Math.min(entries.length, findIndex(scrollTop + viewport) + COMMAND_OVERSCAN + 1) : entries.length
  return <div ref={listRef} id={listId} className="command-search-list" role="listbox" aria-label={label}
    onScroll={event => { if (virtualized) setScrollTop(event.currentTarget.scrollTop) }}>
    {virtualized && start > 0 && <div className="command-search-list-spacer" style={{ height: offsets[start] }} aria-hidden="true" />}
    {entries.slice(start, end).map((entry, localIndex) => {
      const entryIndex = start + localIndex
      const detail = rowHasDetail(entry)
      const section = sectionAt(entryIndex)
      return <Fragment key={entry.id}>
        {section && <div className="command-search-section-heading" role="presentation" data-command-section={section.key}>{section.label}</div>}
        <button type="button" id={`${listId}-${entry.id}`} role="option" tabIndex={-1} data-command-index={entryIndex}
          className="command-search-option" data-command={entry.id} data-command-group={entry.group} aria-selected={entryIndex === activeIndex}
          data-command-menu-path={entry.menuPath?.join(' > ')}
          data-command-asset={entry.asset ? `${entry.asset.category}:${entry.asset.id}` : undefined}
          aria-disabled={entry.disabled || undefined} onMouseMove={event => onHover(event, entryIndex)}
          draggable={!entry.disabled && entry.action.kind === 'insert-component'}
          onDragStart={event => {
            if (entry.action.kind !== 'insert-component' || !event.dataTransfer) return
            beginComponentDrag(editor, entry.action.id)
            draggingComponentRef.current = true
            event.dataTransfer.setData('application/x-forma-component', entry.action.id)
            event.dataTransfer.effectAllowed = 'copy'
          }}
          onDragEnd={() => {
            if (entry.action.kind === 'insert-component') {
              draggingComponentRef.current = false
              endComponentDrag()
            }
          }}
          onClick={event => onActivate(entry, event)}
          style={virtualized ? { height: rowHeight(entry) } : undefined}>
          <CommandSearchThumb doc={doc} entry={entry} />
          <span className="command-search-primary">
            <b>{highlightSearchMatch(entry.label, query, 'search-match command-search-match')}</b>
            <CommandSearchMeta entry={entry} query={query} />
          </span>
          {entry.shortcut ? <kbd>{entry.shortcut}</kbd> : <span />}
          {detail ? <span className="command-search-reason">{entry.reason || entry.detail}</span> : null}
        </button>
      </Fragment>
    })}
    {virtualized && end < entries.length && <div className="command-search-list-spacer" style={{ height: offsets[entries.length] - offsets[end] }} aria-hidden="true" />}
  </div>
}
