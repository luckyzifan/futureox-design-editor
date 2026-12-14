import { useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { createPortal, flushSync } from 'react-dom'
import { commandSearchEntries, commandSearchCopy, commandSearchGroupLabel, filterCommandSearch, quickInsertEntries, quickInsertSwapTarget, runCommandSearch, type CommandSearchEntry } from './command-search'
import { closeCommandSearch, commandSearchReturnTarget, commandSearchScope, commandSearchSnapshot, requestCommandSearch, subscribeCommandSearch, type CommandSearchScope } from './command-search-session'
import { desktopBridge } from './desktop'
import { acceptedDeclaredPlugins, PLUGIN_HOST_EDITOR_TYPES, type DeclaredPlugin } from './plugins/catalog'
import type { Editor } from './engine'
import { interfacePreference, useInterfacePreferences } from './interface-preference'
import { useModalOwnership } from './modal-keyboard'
import { hasPendingEdits } from './pending-edits'
import { formatShortcutCombo, shortcutPlatform } from './shortcut-profiles'
import { useFigmaDrawMode } from './figma-toolbelt'
import { useShortcutProfile, useShortcutProfileMode } from './shortcut-preference'
import './command-search.css'

/** Global command search. Query, highlight and focus live in the shell, not the document. */
export function CommandSearch({ editor }: { editor: Editor }) {
  const token = useSyncExternalStore(subscribeCommandSearch, commandSearchSnapshot, () => 0)
  if (!token) return null
  return createPortal(<CommandSearchDialog key={token} editor={editor} scope={commandSearchScope()} />, document.body)
}

function CommandSearchDialog({ editor, scope }: { editor: Editor; scope: CommandSearchScope }) {
  const { locale, uiMode } = useInterfacePreferences()
  const figmaDraw = useFigmaDrawMode()
  const profile = useShortcutProfile()
  const profileMode = useShortcutProfileMode()
  const inserting = scope === 'components'
  const commandText = commandSearchCopy(uiMode, locale)
  const text = inserting ? {
    ...commandText,
    title: locale === 'en' ? 'Quick insert' : '快速插入组件',
    search: locale === 'en' ? 'Search components' : '搜索可插入组件',
    placeholder: locale === 'en' ? 'Find a component or library…' : '搜索组件或组件库…',
    empty: locale === 'en' ? 'No matching components' : '没有匹配的组件',
  } : commandText
  const listId = useId()
  const dialog = useRef<HTMLElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const filterTrigger = useRef<HTMLButtonElement>(null)
  const filterMenu = useRef<HTMLDivElement>(null)
  const running = useRef(false)
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const [group, setGroup] = useState<string | null>(null)
  const [filterOpen, setFilterOpen] = useState(false)
  const [plugins, setPlugins] = useState<DeclaredPlugin[]>([])
  useEffect(() => {
    let alive = true
    const listPlugins = desktopBridge()?.plugins?.list
    if (!listPlugins || inserting) return
    void listPlugins().then((res) => {
      if (!alive || res.status !== 'ok') return
      setPlugins(acceptedDeclaredPlugins(res.plugins, PLUGIN_HOST_EDITOR_TYPES))
    }).catch(() => {})
    return () => { alive = false }
  }, [inserting])
  const revision = useSyncExternalStore(editor.subscribe, () => [
    editor.sessionGeneration, editor.state.version, editor.state.selection.join('\n'), editor.state.tool, editor.state.page,
    editor.state.busy, editor.interactionActive, editor.canUndo, editor.canRedo,
  ].join('|'), () => '')
  const context = useMemo(() => ({ profile, platform: shortcutPlatform(), desktop: !!desktopBridge(), uiMode, figmaDraw: uiMode === 'figma' && figmaDraw, profileExplicit: profileMode !== 'follow-layout' }), [profile, profileMode, uiMode, figmaDraw])
  const entries = useMemo(() => inserting ? quickInsertEntries(editor, locale) : commandSearchEntries(editor, context, locale, { plugins }),
    [editor, context, locale, revision, inserting, plugins])
  const groups = useMemo(() => [...new Set(entries.map(entry => entry.group))], [entries])
  const scoped = useMemo(() => group ? entries.filter(entry => entry.group === group) : entries, [entries, group])
  const filtered = useMemo(() => {
    const list = filterCommandSearch(scoped, query)
    // Figma Actions prioritize runnable rows: an empty query never pours out
    // the catalog's disabled noise (Paste here, Ungroup, …).
    if (uiMode === 'figma' && !inserting && !query.trim()) return list.filter(entry => !entry.disabled)
    return list
  }, [scoped, query, uiMode, inserting])
  const index = filtered.length ? Math.min(active, filtered.length - 1) : 0
  const selected = filtered[index]
  useModalOwnership(dialog, input, commandSearchReturnTarget())
  useEffect(() => {
    const option = selected ? document.getElementById(`${listId}-${selected.id}`) : null
    option?.scrollIntoView?.({ block: 'nearest' })
  }, [selected, listId])
  useEffect(() => {
    if (!filterOpen) return
    filterMenu.current?.querySelector<HTMLButtonElement>('button')?.focus()
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null
      if (!target) return
      if (filterMenu.current?.contains(target) || filterTrigger.current?.contains(target)) return
      setFilterOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    return () => document.removeEventListener('pointerdown', onPointerDown, true)
  }, [filterOpen])
  const closeFilter = () => {
    setFilterOpen(false)
    input.current?.focus()
  }
  const chooseGroup = (next: string | null) => {
    // Switching a group narrows the same query; it never discards typed words.
    setGroup(next); setActive(0); closeFilter()
  }
  const activate = async (entry: CommandSearchEntry | undefined, swap = false) => {
    if (!entry || entry.disabled || running.current) return
    const swapTarget = swap ? quickInsertSwapTarget(editor) : undefined
    if (swap && !swapTarget) return
    running.current = true
    const before = editor.state.doc
    const pending = hasPendingEdits(editor)
    const reopen = commandSearchReturnTarget()
    // Drop the modal before dispatch. The shared command path refuses work while a dialog owns the keyboard.
    flushSync(() => closeCommandSearch())
    try { await runCommandSearch(editor, entry, context, swapTarget) }
    finally { running.current = false }
    if (pending && hasPendingEdits(editor) && editor.state.doc === before) requestCommandSearch(reopen, scope)
  }
  const swapModifier = (event: { altKey: boolean; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean }) =>
    inserting && uiMode === 'figma' && !event.metaKey && !event.shiftKey &&
    (context.platform === 'mac' ? event.altKey && !event.ctrlKey : event.ctrlKey && !event.altKey)
  return <div className="command-search-backdrop" data-ui-mode={uiMode} onPointerDown={event => {
    if (event.target !== event.currentTarget) return
    event.preventDefault()
    // A backdrop click dismisses only the innermost layer.
    if (filterOpen) closeFilter()
    else closeCommandSearch()
  }}>
    <section ref={dialog} className="command-search-dialog" data-ui-mode={uiMode} data-command-group={group ?? undefined}
      role="dialog" aria-modal="true" aria-labelledby={`${listId}-title`} tabIndex={-1}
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
        // commands; ⌥⌘↑ always returns to all commands and jumps to the top row.
        if (!inserting && primary && event.altKey && event.key === 'ArrowUp') {
          event.preventDefault()
          if (event.repeat) return
          setGroup(null); setActive(0); closeFilter()
          return
        }
        if (!inserting && primary && !event.altKey && event.key === 'ArrowUp') {
          event.preventDefault()
          if (event.repeat) return
          setGroup(current => current ? null : selected?.group ?? current)
          setActive(0)
          closeFilter()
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
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault()
          if (!filtered.length) return
          setActive(current => {
            const start = Math.min(current, filtered.length - 1)
            return event.key === 'ArrowDown' ? (start + 1) % filtered.length : (start - 1 + filtered.length) % filtered.length
          })
          return
        }
        if (event.key === 'Home' || event.key === 'End') {
          event.preventDefault()
          if (filtered.length) setActive(event.key === 'Home' ? 0 : filtered.length - 1)
          return
        }
        if (event.key === 'Enter' && event.target === input.current) {
          event.preventDefault()
          if (!event.repeat) void activate(selected, swapModifier(event))
        }
      }}>
      <header>
        <h2 id={`${listId}-title`}>{text.title}</h2>
        {!inserting && group && <button type="button" className="command-search-parent"
          tabIndex={interfacePreference.getSnapshot().figmaSimplifyActionsFocus ? -1 : undefined}
          aria-label={text.allCommands} title={`${text.allCommands} (${formatShortcutCombo('Mod+ArrowUp', shortcutPlatform())})`}
          onClick={() => { setGroup(null); setActive(0); closeFilter() }}>
          ← {text.allCommands}
        </button>}
        {!inserting && <button ref={filterTrigger} type="button" className="command-search-filter" aria-haspopup="menu" aria-expanded={filterOpen}
          tabIndex={interfacePreference.getSnapshot().figmaSimplifyActionsFocus ? -1 : undefined}
          aria-label={text.filter} onClick={() => setFilterOpen(open => !open)}>
          {group ? commandSearchGroupLabel(group, locale) : text.filter}
        </button>}
        <button type="button" aria-label={text.close} onClick={() => closeCommandSearch()}>×</button>
      </header>
      {filterOpen && <div ref={filterMenu} className="command-search-filter-menu" role="menu" aria-label={text.resultGroup}
        onKeyDown={event => {
          if (event.key !== 'Escape') return
          event.preventDefault(); event.stopPropagation(); closeFilter()
        }}>
        <button type="button" role="menuitemradio" aria-checked={!group} onClick={() => chooseGroup(null)}>{text.allCommands}</button>
        {groups.map(item => <button type="button" role="menuitemradio" key={item} aria-checked={group === item}
          onClick={() => chooseGroup(item)}>{commandSearchGroupLabel(item, locale)}</button>)}
      </div>}
      <input ref={input} role="combobox" aria-autocomplete="list" aria-expanded="true" aria-controls={listId}
        aria-activedescendant={selected ? `${listId}-${selected.id}` : undefined} aria-label={text.search}
        placeholder={text.placeholder} value={query} onFocus={() => setFilterOpen(false)}
        onChange={event => { setQuery(event.target.value); setActive(0) }} />
      {filtered.length ? <div id={listId} className="command-search-list" role="listbox" aria-label={text.search}>
        {filtered.map((entry, entryIndex) => <button type="button" key={entry.id} id={`${listId}-${entry.id}`} role="option" tabIndex={-1}
          className="command-search-option" data-command={entry.id} aria-selected={entryIndex === index}
          aria-disabled={entry.disabled || undefined} onMouseMove={() => setActive(entryIndex)}
          onClick={event => void activate(entry, swapModifier(event))}>
          <b>{entry.label}</b>
          {entry.shortcut ? <kbd>{entry.shortcut}</kbd> : <span />}
          {entry.reason || entry.detail ? <span className="command-search-reason">{entry.reason || entry.detail}</span> : null}
        </button>)}
      </div> : <p className="command-search-empty" role="status">{text.empty}</p>}
    </section>
  </div>
}
