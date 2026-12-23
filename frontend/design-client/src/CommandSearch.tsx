import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type MouseEvent as ReactMouseEvent } from 'react'
import { createPortal, flushSync } from 'react-dom'
import { commandSearchEntries, commandSearchCopy, commandSearchGroupLabel, filterCommandSearch, quickInsertEntries, quickInsertSwapTarget, runCommandSearch, type CommandSearchEntry } from './command-search'
import { closeCommandSearch, commandSearchReturnTarget, commandSearchScope, commandSearchSnapshot, requestCommandSearch, subscribeCommandSearch, type CommandSearchScope } from './command-search-session'
import { desktopBridge } from './desktop'
import { acceptedDeclaredPlugins, PLUGIN_HOST_EDITOR_TYPES, pluginMatchesLayout, type DeclaredPlugin } from './plugins/catalog'
import type { Editor } from './engine'
import { useInterfacePreferences } from './interface-preference'
import { useModalOwnership, wrapModalTabFocus } from './modal-keyboard'
import { hasPendingEdits } from './pending-edits'
import { formatShortcutCombo, shortcutPlatform } from './shortcut-profiles'
import { useFigmaDrawMode } from './figma-toolbelt'
import { useFigmaDevMode } from './figma-dev-mode'
import { useShortcutProfile, useShortcutProfileMode } from './shortcut-preference'
import './command-search.css'

/** Global command search. Query, highlight and focus live in the shell, not the document. */
export function CommandSearch({ editor }: { editor: Editor }) {
  const token = useSyncExternalStore(subscribeCommandSearch, commandSearchSnapshot, () => 0)
  if (!token) return null
  return createPortal(<CommandSearchDialog key={token} editor={editor} scope={commandSearchScope()} />, document.body)
}

function CommandSearchDialog({ editor, scope }: { editor: Editor; scope: CommandSearchScope }) {
  const { locale, uiMode, figmaSimplifyActionsFocus } = useInterfacePreferences()
  const figmaDraw = useFigmaDrawMode()
  const figmaDev = useFigmaDevMode()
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
  const lastPointer = useRef<{ x: number; y: number } | null>(null)
  const keyboardNavigation = useRef(false)
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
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
  const revision = useSyncExternalStore(editor.subscribe, () => [
    editor.sessionGeneration, editor.state.version, editor.state.selection.join('\n'), editor.state.tool, editor.state.page,
    editor.state.busy, editor.interactionActive, editor.canUndo, editor.canRedo,
  ].join('|'), () => '')
  const context = useMemo(() => ({ profile, platform: shortcutPlatform(), desktop: !!desktopBridge(), uiMode, figmaDraw: uiMode === 'figma' && figmaDraw, figmaDev: uiMode === 'figma' && figmaDev, profileExplicit: profileMode !== 'follow-layout' }), [profile, profileMode, uiMode, figmaDraw, figmaDev])
  const entries = useMemo(() => inserting ? quickInsertEntries(editor, locale) : commandSearchEntries(editor, context, locale, { plugins }),
    [editor, context, locale, revision, inserting, plugins])
  const hideDisabledInFigma = uiMode === 'figma' && !inserting && !query.trim()
  const visiblePool = useMemo(() => hideDisabledInFigma ? entries.filter(entry => !entry.disabled) : entries, [entries, hideDisabledInFigma])
  const groups = useMemo(() => [...new Set(visiblePool.map(entry => entry.group))], [visiblePool])
  const effectiveGroup = group && groups.includes(group) ? group : null
  const scoped = useMemo(() => effectiveGroup ? visiblePool.filter(entry => entry.group === effectiveGroup) : visiblePool, [visiblePool, effectiveGroup])
  const filtered = useMemo(() => filterCommandSearch(scoped, query), [scoped, query])
  const enabledIndices = useMemo(() => filtered.flatMap((entry, entryIndex) => entry.disabled ? [] : [entryIndex]), [filtered])
  const index = useMemo(() => {
    if (!filtered.length) return 0
    const clamped = Math.min(active, filtered.length - 1)
    if (!enabledIndices.length) return clamped
    if (enabledIndices.includes(clamped)) return clamped
    return enabledIndices.find(entryIndex => entryIndex >= clamped) ?? enabledIndices[0]
  }, [active, enabledIndices, filtered.length])
  const selected = filtered[index]
  const moveActive = (direction: 1 | -1 | 'home' | 'end') => {
    keyboardNavigation.current = true
    if (!filtered.length) return
    if (!enabledIndices.length) {
      setActive(direction === 'home' ? 0 : direction === 'end' ? filtered.length - 1 : current => {
        const start = Math.min(current, filtered.length - 1)
        return direction === 1 ? (start + 1) % filtered.length : (start - 1 + filtered.length) % filtered.length
      })
      return
    }
    if (direction === 'home') { setActive(enabledIndices[0]); return }
    if (direction === 'end') { setActive(enabledIndices.at(-1)!); return }
    const position = enabledIndices.indexOf(index)
    const next = position < 0 ? 0 : (position + direction + enabledIndices.length) % enabledIndices.length
    setActive(enabledIndices[next])
  }
  useModalOwnership(dialog, input, commandSearchReturnTarget())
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
          return
        }
        if (event.key === 'Home' || event.key === 'End') {
          event.preventDefault()
          moveActive(event.key === 'Home' ? 'home' : 'end')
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
          tabIndex={figmaSimplifyActionsFocus ? -1 : undefined}
          aria-label={text.allCommands} title={`${text.allCommands} (${formatShortcutCombo('Mod+ArrowUp', shortcutPlatform())})`}
          onClick={() => { setGroup(null); setActive(0); closeFilter() }}>
          ← {text.allCommands}
        </button>}
        {!inserting && <button ref={filterTrigger} type="button" className="command-search-filter" aria-haspopup="menu" aria-expanded={filterOpen}
          tabIndex={figmaSimplifyActionsFocus ? -1 : undefined}
          aria-label={text.filter} onClick={() => setFilterOpen(open => !open)}>
          {group ? commandSearchGroupLabel(group, locale) : text.filter}
        </button>}
        <button type="button" tabIndex={figmaSimplifyActionsFocus ? -1 : undefined} aria-label={text.close} onClick={() => closeCommandSearch()}>×</button>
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
      {filtered.length ? <CommandSearchOptions
        listId={listId}
        label={text.search}
        entries={filtered}
        activeIndex={index}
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
        }} /> : <p className="command-search-empty" role="status">{text.empty}</p>}
    </section>
  </div>
}

const COMMAND_ROW_HEIGHT = 36
const COMMAND_ROW_HEIGHT_DETAIL = 56
const COMMAND_VIRTUALIZE_AFTER = 70
const COMMAND_OVERSCAN = 8

function CommandSearchOptions({ listId, label, entries, activeIndex, onActivate, onHover }: {
  listId: string
  label: string
  entries: readonly CommandSearchEntry[]
  activeIndex: number
  onActivate(entry: CommandSearchEntry, event: ReactMouseEvent<HTMLButtonElement>): void
  onHover(event: ReactMouseEvent<HTMLButtonElement>, entryIndex: number): void
}) {
  const listRef = useRef<HTMLDivElement>(null)
  const [scrollTop, setScrollTop] = useState(0)
  const [viewport, setViewport] = useState(360)
  const virtualized = entries.length > COMMAND_VIRTUALIZE_AFTER
  const offsets = useMemo(() => {
    const next = [0]
    for (const entry of entries) next.push(next.at(-1)! + (entry.reason || entry.detail ? COMMAND_ROW_HEIGHT_DETAIL : COMMAND_ROW_HEIGHT))
    return next
  }, [entries])
  const rowHeightAt = (entryIndex: number) => entries[entryIndex]?.reason || entries[entryIndex]?.detail
    ? COMMAND_ROW_HEIGHT_DETAIL : COMMAND_ROW_HEIGHT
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
      const activeEl = list.children[activeIndex] as HTMLElement | undefined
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
      const detail = !!(entry.reason || entry.detail)
      return <button type="button" key={entry.id} id={`${listId}-${entry.id}`} role="option" tabIndex={-1}
        className="command-search-option" data-command={entry.id} aria-selected={entryIndex === activeIndex}
        aria-disabled={entry.disabled || undefined} onMouseMove={event => onHover(event, entryIndex)}
        onClick={event => onActivate(entry, event)}
        style={virtualized ? { height: detail ? COMMAND_ROW_HEIGHT_DETAIL : COMMAND_ROW_HEIGHT } : undefined}>
        <b>{entry.label}</b>
        {entry.shortcut ? <kbd>{entry.shortcut}</kbd> : <span />}
        {detail ? <span className="command-search-reason">{entry.reason || entry.detail}</span> : null}
      </button>
    })}
    {virtualized && end < entries.length && <div className="command-search-list-spacer" style={{ height: offsets[entries.length] - offsets[end] }} aria-hidden="true" />}
  </div>
}
