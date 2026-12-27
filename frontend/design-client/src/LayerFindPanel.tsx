import { useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useEditorInteractionActive, useEditorPanelSlice, useEditorReadOnly } from './editor-selectors'
import { Search, SlidersHorizontal, X } from 'lucide-react'
import type { Editor } from './engine'
import { useInterfacePreferences, useInterfaceText } from './interface-preference'
import {
  adjacentLayerFindResult, canReplaceLayerFindTarget, createLayerFindIndex, layerFindExclusions, layerFindRegexStatus, layerFindResultsFromIndex, layerFindTextExcerpt, layerFindTextSpans, layerFindTypes, locateLayerFindResult, replaceLayerFindTextDetailed,
  type LayerFindScope, type LayerFindType,
} from './layer-find'
import { matchesSketchLayerFilter, type SketchLayerFilter } from './layer-tree'
import { closeLayerFind, layerFindMode, layerFindStepSnapshot, subscribeLayerFind } from './layer-find-session'
import { clearLayerFindHighlight, setLayerFindHighlight } from './layer-find-highlight'
import { useFigmaDevMode } from './figma-dev-mode'
import { canvasStatusLabel } from './canvas-status-label'
import { isEffectivelyLocked } from './layer-lock'
import { createProtectedNodeScope, isProtectedPage, protectedNodeReason } from './protected-node'
import { translateProfessional } from './professional-dialog-messages'

const findReplaceNotices = {
  'zh-CN': {
    selectedLocked: '所选文字图层已锁定，无法替换。',
    selectedProtected: '所选文字图层位于受保护或外部组件库页面，无法替换。',
    selectedNonEditable: '所选文字图层受保护或已禁用文字覆盖，无法替换。',
    allLocked: '所有匹配文字图层均已锁定。',
    allProtected: '所有匹配文字图层均位于受保护或外部组件库页面，无法替换。',
    allLockedOrProtected: '所有匹配文字图层均已锁定或受保护，无法替换。',
  },
  en: {
    selectedLocked: 'Selected text layer is locked and cannot be replaced.',
    selectedProtected: 'Selected text layer is on a protected or external library page and cannot be replaced.',
    selectedNonEditable: 'Selected text layer is protected or has text overrides disabled and cannot be replaced.',
    allLocked: 'All matching text layers are locked.',
    allProtected: 'All matching text layers are on protected or external library pages.',
    allLockedOrProtected: 'All matching text layers are locked or protected.',
  },
} as const

const typeTextKey = {
  text: 'findTypeText', frame: 'findTypeFrame', group: 'findTypeGroup', component: 'findTypeComponent',
  instance: 'findTypeInstance', shape: 'findTypeShape', image: 'findTypeImage', video: 'findTypeVideo', section: 'findTypeSection', other: 'findTypeOther',
} as const

function clearNonTextFindTypes(current: ReadonlySet<LayerFindType>): ReadonlySet<LayerFindType> {
  if (!current.size) return current
  if (current.size === 1 && current.has('text')) return current
  return current.has('text') ? new Set<LayerFindType>(['text']) : new Set<LayerFindType>()
}

type FindRow = { kind: 'heading'; key: string; label: string } | { kind: 'hit'; key: string; resultIndex: number }

/** Figma-layout Find. Replaces the layer tree while open; it does not edit the document. */
export function LayerFindPanel({
  editor,
  generation,
  refocus,
  externalTypeFilters,
  onActiveSearchChange,
  onOptionsOpenChange,
}: {
  editor: Editor
  generation: number
  refocus: number
  externalTypeFilters?: ReadonlySet<SketchLayerFilter>
  onActiveSearchChange?: (active: boolean) => void
  onOptionsOpenChange?: (open: boolean) => void
}) {
  const text = useInterfaceText()
  const { locale, uiMode } = useInterfacePreferences()
  const en = locale === 'en'
  const figmaDev = useFigmaDevMode() && uiMode === 'figma'
  const editorReadOnly = useEditorReadOnly(editor)
  const interactionActive = useEditorInteractionActive(editor)
  const readOnly = editorReadOnly || editor.readOnly || figmaDev
  const s = useEditorPanelSlice(editor, panel => ({
    doc: panel.doc,
    page: panel.page,
    selection: panel.selection,
    busy: panel.busy,
  }))
  const interactionBlocked = s.busy || interactionActive
  const input = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const [query, setQuery] = useState('')
  const deferredQuery = useDeferredValue(query)
  const [mode, setMode] = useState<'find' | 'replace'>(() => readOnly ? 'find' : layerFindMode())
  const activeMode: 'find' | 'replace' = readOnly ? 'find' : mode
  const [replacement, setReplacement] = useState('')
  const replaceInput = useRef<HTMLInputElement>(null)
  const pendingReplaceFocus = useRef(false)
  const [scope, setScope] = useState<LayerFindScope>('page')
  const [matchCase, setMatchCase] = useState(false)
  const [wholeWords, setWholeWords] = useState(false)
  const [useRegex, setUseRegex] = useState(false)
  const [types, setTypes] = useState<ReadonlySet<LayerFindType>>(() => new Set())
  const compact = uiMode === 'figma'
  const [optionsOpen, setOptionsOpen] = useState(activeMode === 'replace')
  useEffect(() => {
    if (activeMode === 'replace') setOptionsOpen(true)
  }, [activeMode])
  const hasActiveSearch = Boolean(query || types.size || externalTypeFilters?.size || activeMode === 'replace')
  useEffect(() => {
    onActiveSearchChange?.(hasActiveSearch)
    return () => { onActiveSearchChange?.(false) }
  }, [hasActiveSearch, onActiveSearchChange])
  useEffect(() => {
    onOptionsOpenChange?.(optionsOpen)
    return () => { onOptionsOpenChange?.(false) }
  }, [optionsOpen, onOptionsOpenChange])
  const [filterOpen, setFilterOpen] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [scroll, setScroll] = useState(0)
  const [height, setHeight] = useState(480)
  const rowHeight = 32
  // Build the lowercase name/text index once per document (and page while the
  // panel opens) so the first keystroke never re-walks the tree.
  const findIndex = useMemo(() => createLayerFindIndex(s.doc), [s.doc])
  useMemo(() => {
    findIndex.entries('page', s.page)
  }, [findIndex, s.page])
  const regexStatus = useMemo(
    () => layerFindRegexStatus(deferredQuery, matchCase, wholeWords, useRegex),
    [deferredQuery, matchCase, wholeWords, useRegex],
  )
  const results = useMemo(() => {
    const base = layerFindResultsFromIndex(findIndex, {
      query: deferredQuery, scope, pageId: s.page, matchCase, wholeWords, useRegex,
      types,
      textOnly: activeMode === 'replace',
    })
    if (!externalTypeFilters?.size) return base
    const filters = [...externalTypeFilters]
    return base.filter(result => {
      const node = s.doc.nodes[result.id]
      return !!node && filters.some(filter => matchesSketchLayerFilter(s.doc, node, filter))
    })
  }, [findIndex, s.doc, s.page, deferredQuery, scope, matchCase, wholeWords, useRegex, types, activeMode, externalTypeFilters])
  const rows = useMemo(() => {
    const built: FindRow[] = []
    let lastPage = ''
    results.forEach((result, resultIndex) => {
      if (result.pageId !== lastPage) {
        lastPage = result.pageId
        built.push({
          kind: 'heading', key: `page:${result.pageId}`,
          label: scope === 'page' ? text.findThisPage : result.pageName,
        })
      }
      built.push({ kind: 'hit', key: result.id, resultIndex })
    })
    return built
  }, [results, scope, text.findThisPage])
  const selected = s.selection.length === 1 ? { id: s.selection[0], pageId: s.page } : null
  const selectedIndex = selected ? results.findIndex(result => result.id === selected.id && result.pageId === selected.pageId) : -1
  useLayoutEffect(() => {
    const requested = readOnly ? 'find' : layerFindMode()
    setMode(requested)
    if (requested === 'replace') {
      setFilterOpen(false)
      setTypes(clearNonTextFindTypes)
    }
    if (requested === 'replace' && input.current?.value) {
      pendingReplaceFocus.current = true
      replaceInput.current?.focus()
      replaceInput.current?.select()
      return
    }
    const field = input.current
    field?.focus()
    field?.select()
  }, [generation, refocus, readOnly])
  useLayoutEffect(() => {
    if (activeMode !== 'replace' || !pendingReplaceFocus.current) return
    pendingReplaceFocus.current = false
    replaceInput.current?.focus()
    replaceInput.current?.select()
  }, [activeMode, generation, refocus])
  useEffect(() => {
    const node = list.current
    if (!node || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(([entry]) => setHeight(entry.contentRect.height || node.clientHeight || 480))
    observer.observe(node)
    return () => observer.disconnect()
  }, [])
  useEffect(() => {
    const host = list.current
    if (!host) return
    const index = rows.findIndex(row => row.kind === 'hit' && row.resultIndex === selectedIndex)
    if (index < 0) return
    const top = index * rowHeight
    const bottom = top + rowHeight
    if (top < host.scrollTop) host.scrollTop = top
    else if (bottom > host.scrollTop + height) host.scrollTop = bottom - height
    setScroll(host.scrollTop)
  }, [rows, selectedIndex, height])
  // Only a new search should reposition the selection. Navigating across
  // pages, undoing an edit or revealing a hit must not restart the search.
  const externalTypeFiltersKey = externalTypeFilters?.size ? [...externalTypeFilters].sort().join(',') : ''
  const search = useMemo(() => ({ query: deferredQuery, scope, types, externalTypeFiltersKey, matchCase, wholeWords, useRegex, mode: activeMode }),
    [deferredQuery, scope, types, externalTypeFiltersKey, matchCase, wholeWords, useRegex, activeMode])
  const previousSearch = useRef(search)
  useLayoutEffect(() => {
    if (previousSearch.current === search) return
    previousSearch.current = search
    if (deferredQuery && results.length && !editor.state.busy && !editor.interactionActive) locateLayerFindResult(editor, results[0])
  }, [editor, search, results, deferredQuery])
  const exclusions = useMemo(() => layerFindExclusions(s.doc), [s.doc])
  const parents = useMemo(() => editor.parentMap(s.doc), [editor, s.doc])
  const protectedScope = useMemo(() => createProtectedNodeScope(s.doc, parents), [s.doc, parents])
  const isProtectedResult = (result: { id: string; pageId: string }) =>
    isProtectedPage(s.doc, result.pageId) ||
    exclusions.hiddenPageIds.has(result.pageId) ||
    exclusions.readOnlyLibraryNodes.has(result.id) ||
    protectedNodeReason(s.doc, result.id, protectedScope) !== null
  const selectedResult = selectedIndex >= 0 ? results[selectedIndex] : null
  const selectedEditable = useMemo(
    () => !!selectedResult && canReplaceLayerFindTarget(s.doc, selectedResult.id, parents, exclusions, readOnly),
    [s.doc, selectedResult, parents, exclusions, readOnly],
  )
  const editableCount = useMemo(
    () => activeMode === 'replace' ? results.filter(result => canReplaceLayerFindTarget(s.doc, result.id, parents, exclusions, readOnly)).length : 0,
    [activeMode, results, s.doc, parents, exclusions, readOnly],
  )
  const protectedSummary = useMemo(() => {
    if (activeMode !== 'replace' || editableCount > 0 || !results.length) return 'locked' as const
    let anyProtected = false
    let allProtected = true
    let allLocked = true
    for (const result of results) {
      const hitProtected = isProtectedResult(result)
      const hitLocked = isEffectivelyLocked(s.doc, result.id, parents)
      if (hitProtected) anyProtected = true
      else allProtected = false
      if (!hitLocked) allLocked = false
    }
    if (allProtected) return 'protected' as const
    if (anyProtected || !allLocked) return 'mixed' as const
    return 'locked' as const
  }, [activeMode, editableCount, results, s.doc, parents, exclusions, protectedScope])
  const [replaceNotice, setReplaceNotice] = useState('')
  const replaceCursorRef = useRef<{ nodeId: string; offset: number } | null>(null)
  const [replaceCursorOffset, setReplaceCursorOffset] = useState<number | null>(null)
  const selectedTextNode = selectedResult?.type === 'text' && selectedResult ? s.doc.nodes[selectedResult.id] : undefined
  const selectedTextSpans = useMemo(() => {
    if (selectedResult?.type !== 'text' || selectedTextNode?.kind !== 'text') return []
    return layerFindTextSpans(selectedTextNode.text, deferredQuery, matchCase, wholeWords, useRegex)
  }, [selectedResult?.type, selectedTextNode, deferredQuery, matchCase, wholeWords, useRegex])
  const occurrenceIndex = useMemo(() => {
    if (!selectedTextSpans.length) return -1
    const offset = replaceCursorOffset ?? 0
    const index = selectedTextSpans.findIndex(([start]) => start >= offset)
    return index >= 0 ? index : 0
  }, [selectedTextSpans, replaceCursorOffset])
  const currentSpan = occurrenceIndex >= 0 ? selectedTextSpans[occurrenceIndex] : null
  const setReplaceCursor = (cursor: { nodeId: string; offset: number } | null) => {
    replaceCursorRef.current = cursor
    setReplaceCursorOffset(cursor?.offset ?? null)
  }
  useEffect(() => { setReplaceNotice('') }, [query, replacement, activeMode, selectedIndex, s.doc, readOnly])
  useEffect(() => { setReplaceCursor(null) }, [query, matchCase, wholeWords, useRegex, activeMode])
  useEffect(() => {
    if (replaceCursorRef.current && replaceCursorRef.current.nodeId !== selectedResult?.id) {
      setReplaceCursor(null)
    }
  }, [selectedResult?.id])
  useEffect(() => {
    if (!deferredQuery || !results.length) {
      clearLayerFindHighlight(editor)
      return
    }
    setLayerFindHighlight(editor, {
      pageId: s.page,
      query: deferredQuery,
      matchCase,
      wholeWords,
      useRegex,
      results: results.map(result => ({ id: result.id, pageId: result.pageId })),
      current: selectedResult ? { id: selectedResult.id, pageId: selectedResult.pageId } : null,
      currentSpan: currentSpan ? [currentSpan[0], currentSpan[1]] as const : null,
    })
  }, [editor, deferredQuery, results, s.page, matchCase, wholeWords, useRegex, selectedResult?.id, selectedResult?.pageId, currentSpan?.[0], currentSpan?.[1]])
  useEffect(() => () => { clearLayerFindHighlight(editor) }, [editor])
  function move(direction: 1 | -1) {
    if (!results.length || editor.state.busy || editor.interactionActive) return
    if (selectedResult && selectedTextSpans.length > 1 && occurrenceIndex >= 0) {
      const nextOccurrence = occurrenceIndex + direction
      if (nextOccurrence >= 0 && nextOccurrence < selectedTextSpans.length) {
        setReplaceCursor({ nodeId: selectedResult.id, offset: selectedTextSpans[nextOccurrence][0] })
        return
      }
    }
    const result = adjacentLayerFindResult(results, selectedResult, direction)
    if (!result) return
    if (direction < 0 && result.type === 'text') {
      const targetNode = s.doc.nodes[result.id]
      const targetSpans = targetNode?.kind === 'text'
        ? layerFindTextSpans(targetNode.text, deferredQuery, matchCase, wholeWords, useRegex)
        : []
      if (targetSpans.length > 1) {
        setReplaceCursor({ nodeId: result.id, offset: targetSpans[targetSpans.length - 1][0] })
      } else {
        setReplaceCursor(null)
      }
    } else {
      setReplaceCursor(null)
    }
    locateLayerFindResult(editor, result)
  }
  const moveRef = useRef(move)
  moveRef.current = move
  const lastStepNonce = useRef(layerFindStepSnapshot().nonce)
  useEffect(() => subscribeLayerFind(() => {
    const step = layerFindStepSnapshot()
    if (step.nonce === lastStepNonce.current) return
    lastStepNonce.current = step.nonce
    moveRef.current(step.direction)
  }), [])
  function selectAllMatches() {
    if (!results.length || editor.state.busy || editor.interactionActive) return
    const pageId = results.some(result => result.pageId === s.page) ? s.page : results[0].pageId
    if (editor.state.page !== pageId && !editor.switchPage(pageId)) return
    const ids = results
      .filter(result => result.pageId === pageId && editor.state.doc.nodes[result.id])
      .map(result => result.id)
    if (!ids.length) return
    editor.select(ids)
    editor.requestReveal(ids)
    setReplaceCursor(null)
  }
  function replaceMatches(which: 'one' | 'all') {
    if (readOnly || editor.readOnly) {
      setMode('find')
      return
    }
    if (!query || !deferredQuery || editor.state.busy || editor.interactionActive) return
    if (which === 'one' && !selectedEditable) return
    if (which === 'all' && editableCount === 0) return
    const selected = selectedIndex >= 0 ? results[selectedIndex] : null
    const targets = which === 'all' ? results : selected?.type === 'text' ? [selected] : []
    if (!targets.length) return
    const next = which === 'one' ? adjacentLayerFindResult(results, selected, 1) : null
    const fromOffset = which === 'one' && selected && replaceCursorRef.current?.nodeId === selected.id
      ? replaceCursorRef.current.offset
      : 0
    const outcome = replaceLayerFindTextDetailed(editor, targets, deferredQuery, replacement, matchCase, wholeWords, which, fromOffset, useRegex)
    if (outcome.rejection) {
      // A transaction rejected by grapheme protection is not a lock. Keep the
      // editor's structured reason instead of mislabeling it as locked, and
      // localize it through the shared runtime/chrome catalog.
      setReplaceNotice(translateProfessional(canvasStatusLabel(outcome.rejection), locale))
    } else if (outcome.changed === 0 && outcome.editable === 0) {
      setReplaceNotice(en ? 'Locked or read-only text layers cannot be replaced.' : '锁定或只读文字图层无法替换。')
    } else {
      setReplaceNotice('')
      if (which === 'one' && selected) {
        if (outcome.changed > 0 && outcome.nextOffset !== undefined) {
          const target = editor.state.doc.nodes[selected.id]
          const remainingAfter = target?.kind === 'text'
            ? layerFindTextSpans(target.text, deferredQuery, matchCase, wholeWords, useRegex).some(([start]) => start >= outcome.nextOffset!)
            : false
          if (remainingAfter) {
            setReplaceCursor({ nodeId: selected.id, offset: outcome.nextOffset })
          } else if (next && next.id !== selected.id) {
            setReplaceCursor(null)
            locateLayerFindResult(editor, next)
          } else {
            // Keep the cursor past the just-replaced span so a superstring
            // replacement (e.g. "Button" -> "Primary Button") does not loop.
            setReplaceCursor({ nodeId: selected.id, offset: outcome.nextOffset })
          }
        } else if (next && next.id !== selected.id) {
          setReplaceCursor(null)
          locateLayerFindResult(editor, next)
        }
      } else {
        setReplaceCursor(null)
      }
    }
  }
  function toggleType(type: LayerFindType) {
    setTypes(current => {
      const next = new Set(current)
      if (next.has(type)) next.delete(type)
      else next.add(type)
      return next
    })
  }
  const start = Math.max(0, Math.floor(scroll / rowHeight) - 4)
  const end = Math.min(rows.length, start + Math.ceil(height / rowHeight) + 8)
  const searchField = <label className="layer-search">
      <Search size={13} />
      <input ref={input} aria-label={text.searchLayers} placeholder={text.searchLayersPlaceholder} value={query}
        onChange={event => { setQuery(event.target.value); setScroll(0); if (list.current) list.current.scrollTop = 0 }} />
    </label>
  return <div className="layer-find" data-layer-find="open" data-windows-find={compact ? (optionsOpen ? 'expanded' : 'compact') : undefined}
    data-find-empty={compact && !hasActiveSearch || undefined} onKeyDown={event => {
    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229 || event.nativeEvent.getModifierState?.('AltGraph')) return
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      if (filterOpen || settingsOpen) { setFilterOpen(false); setSettingsOpen(false); return }
      closeLayerFind()
      return
    }
    if (event.target === replaceInput.current && event.key === 'Enter' && !event.shiftKey && !event.metaKey && !event.ctrlKey && !event.altKey) {
      event.preventDefault()
      event.stopPropagation()
      if (!event.repeat && !readOnly && query && selectedEditable && !interactionBlocked) replaceMatches('one')
      return
    }
    if (event.key === 'Enter' || event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      // Buttons, toggles and result rows keep their native Enter/Space
      // activation. Only the search input maps arrows and Enter navigation.
      if (event.target !== input.current) return
      if (event.metaKey || event.ctrlKey || event.altKey) return
      if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && event.shiftKey) return
      event.preventDefault()
      event.stopPropagation()
      move(event.key === 'ArrowUp' || (event.key === 'Enter' && event.shiftKey) ? -1 : 1)
    }
    if ((event.key === 'Backspace' || event.key === 'Delete') && !(event.target instanceof Element && event.target.closest('input, textarea, select, [contenteditable="true"]'))) {
      event.preventDefault()
      event.stopPropagation()
      return
    }
    if ((event.metaKey || event.ctrlKey) && event.altKey && !event.shiftKey && (event.code === 'KeyF' || event.key.toLowerCase() === 'f')) {
      event.preventDefault()
      event.stopPropagation()
      if (readOnly) {
        input.current?.focus()
        input.current?.select()
        return
      }
      pendingReplaceFocus.current = true
      setFilterOpen(false)
      setTypes(clearNonTextFindTypes)
      if (activeMode === 'replace') {
        replaceInput.current?.focus()
        replaceInput.current?.select()
      } else {
        setMode('replace')
      }
      return
    }
    if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && (event.code === 'KeyF' || event.key.toLowerCase() === 'f')) {
      event.preventDefault()
      event.stopPropagation()
      input.current?.focus()
      input.current?.select()
    }
  }}>
    {compact ? <div className="windows-find-bar">
      {searchField}
      <button type="button" aria-label={text.findFilterGroup} title={text.findFilterGroup} aria-expanded={optionsOpen}
        onClick={() => { setOptionsOpen(open => !open); setFilterOpen(false); setSettingsOpen(false) }}>
        <SlidersHorizontal size={15} />
      </button>
      <button type="button" aria-label={text.close} title={text.close} onClick={() => closeLayerFind()}><X size={16} /></button>
    </div> : searchField}
    {activeMode === 'replace' && <label className="layer-search layer-find-replace">
      <input ref={replaceInput} aria-label={text.findReplaceWith} placeholder={text.findReplaceWith} value={replacement}
        onChange={event => setReplacement(event.target.value)} />
    </label>}
    {(!compact || optionsOpen || activeMode === 'replace') && <div className="layer-find-toolbar">
      <div role="group" aria-label={text.findModeGroup} className="layer-find-group layer-find-mode-group">
        <button type="button" data-find-mode="find" aria-pressed={activeMode === 'find'} onClick={() => setMode('find')}>{text.findMode}</button>
        <button type="button" data-find-mode="replace" disabled={readOnly} aria-pressed={activeMode === 'replace'} onClick={() => { if (readOnly) return; pendingReplaceFocus.current = true; setMode('replace'); setFilterOpen(false); setTypes(clearNonTextFindTypes); if (activeMode === 'replace') replaceInput.current?.focus() }}>{text.findReplace}</button>
      </div>
      {(!compact || optionsOpen) && <>
        <div role="group" aria-label={text.findScopeGroup} className="layer-find-group layer-find-scope-group">
          <button type="button" aria-pressed={scope === 'page'} onClick={() => setScope('page')}>{text.findThisPage}</button>
          <button type="button" aria-pressed={scope === 'file'} onClick={() => setScope('file')}>{text.findAllPages}</button>
        </div>
        <div role="group" aria-label={text.findFilterGroup} className="layer-find-group layer-find-filter-group">
          <button type="button" aria-expanded={filterOpen} aria-controls="layer-find-types" onClick={() => { setFilterOpen(open => !open); setSettingsOpen(false) }}>{text.findFilterTypes}</button>
          <button type="button" aria-expanded={settingsOpen} aria-controls="layer-find-settings" onClick={() => { setSettingsOpen(open => !open); setFilterOpen(false) }}>{text.findSettings}</button>
        </div>
      </>}
    </div>}
    {filterOpen && <div id="layer-find-types" className="layer-find-options">
      {layerFindTypes.map(type => <label key={type}>
        <input type="checkbox" checked={types.has(type)} onChange={() => toggleType(type)} />
        {text[typeTextKey[type]]}
      </label>)}
    </div>}
    {settingsOpen && <div id="layer-find-settings" className="layer-find-options">
      <label><input type="checkbox" checked={matchCase} onChange={() => setMatchCase(value => !value)} />{text.findMatchCase}</label>
      <label><input type="checkbox" checked={wholeWords} onChange={() => setWholeWords(value => !value)} />{text.findWholeWords}</label>
      <label><input type="checkbox" data-find-option="regex" checked={useRegex} onChange={() => setUseRegex(value => !value)} />{text.findRegex}</label>
    </div>}
    {activeMode === 'replace' && <div className="layer-find-nav" data-find-actions>
      <button type="button" data-find-action="replace" disabled={readOnly || !query || !selectedEditable || interactionBlocked}
        onMouseDown={event => event.preventDefault()} onClick={() => replaceMatches('one')}>{text.findReplaceOne}</button>
      <button type="button" data-find-action="replace-all" disabled={readOnly || !query || editableCount === 0 || interactionBlocked}
        onMouseDown={event => event.preventDefault()} onClick={() => replaceMatches('all')}>{text.findReplaceAll}</button>
    </div>}
    {activeMode === 'replace' && (replaceNotice || (query && selectedResult && !selectedEditable) || (query && results.length > 0 && editableCount === 0)) && (
      <p className="layer-find-locked-notice" role="status" style={{ margin: '2px 8px', fontSize: 11, color: 'var(--workspace-muted)' }}>
        {replaceNotice || (selectedResult && !selectedEditable
          ? (isProtectedResult(selectedResult)
            ? findReplaceNotices[locale].selectedProtected
            : isEffectivelyLocked(s.doc, selectedResult.id, parents)
              ? findReplaceNotices[locale].selectedLocked
              : findReplaceNotices[locale].selectedNonEditable)
          : protectedSummary === 'protected'
            ? findReplaceNotices[locale].allProtected
            : protectedSummary === 'mixed'
              ? findReplaceNotices[locale].allLockedOrProtected
              : findReplaceNotices[locale].allLocked)}
      </p>
    )}
    {(!compact || hasActiveSearch) && <>
    <div className="layer-find-nav">
      <button type="button" aria-label={text.findPrevious} disabled={!results.length || interactionBlocked} onMouseDown={event => event.preventDefault()} onClick={() => move(-1)}>{text.findPrevious}</button>
      <button type="button" aria-label={text.findNext} disabled={!results.length || interactionBlocked} onMouseDown={event => event.preventDefault()} onClick={() => move(1)}>{text.findNext}</button>
      <span role="status">{regexStatus === 'invalid'
        ? text.findInvalidRegex
        : regexStatus === 'unsafe'
          ? text.findUnsafeRegex
          : query ? (results.length ? (selectedIndex >= 0 ? `${selectedIndex + 1} / ${results.length}` : `${results.length}`) : text.findEmpty) : text.findPrompt}
        {selectedTextSpans.length > 1 && occurrenceIndex >= 0 && <span className="layer-find-occurrence" data-find-occurrence={occurrenceIndex + 1}>
          {en ? ` · Match ${occurrenceIndex + 1} / ${selectedTextSpans.length}` : ` · 第 ${occurrenceIndex + 1} / ${selectedTextSpans.length} 处`}
        </span>}
      </span>
    </div>
    <div className="layer-find-nav layer-find-select-all-nav">
      <button type="button" data-find-action="select-all" disabled={!results.length || interactionBlocked}
        onMouseDown={event => event.preventDefault()} onClick={selectAllMatches}>{text.findSelectAll}</button>
    </div>
    <div className="layer-list" role="listbox" aria-label={text.findResults} ref={list} onScroll={event => setScroll(event.currentTarget.scrollTop)}>
      <div style={{ height: rows.length * rowHeight, position: 'relative' }}>
        {rows.slice(start, end).map((row, offset) => {
          const index = start + offset
          const top = index * rowHeight
          if (row.kind === 'heading') return <div key={row.key} className="layer-find-page" style={{ position: 'absolute', top: 0, left: 0, right: 0, height: rowHeight, transform: `translate3d(0, ${top}px, 0)` }}>{row.label}</div>
          const result = results[row.resultIndex]
          const node = s.doc.nodes[result.id]
          // Text layers show a one-line excerpt with the keyword highlighted,
          // so same-named hits stay distinguishable at a glance.
          const excerpt = result.type === 'text'
            ? layerFindTextExcerpt(node?.kind === 'text' ? node.text : '', deferredQuery, matchCase, wholeWords, 120, useRegex)
            : undefined
          const excerptText = excerpt?.map(segment => segment.text).join('')
          return <button key={row.key} type="button" role="option" className="layer-row" data-find-type={result.type} data-find-id={result.id}
            aria-selected={row.resultIndex === selectedIndex} style={{ position: 'absolute', top: 0, left: 0, right: 0, height: rowHeight, transform: `translate3d(0, ${top}px, 0)` }}
            onMouseDown={event => event.preventDefault()} onClick={() => { if (!editor.state.busy && !editor.interactionActive) locateLayerFindResult(editor, result) }}>
            <span className="layer-find-kind">{text[typeTextKey[result.type]]}</span>
            <span className="layer-name">{result.name}</span>
            {excerpt && excerptText !== result.name && <span className="layer-find-excerpt">
              {excerpt.map((segment, index) => segment.hit
                ? <mark key={index}>{segment.text}</mark>
                : <span key={index}>{segment.text}</span>)}
            </span>}
          </button>
        })}
      </div>
    </div>
    </>}
  </div>
}
