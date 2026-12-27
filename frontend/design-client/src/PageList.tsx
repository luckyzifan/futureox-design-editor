import { memo, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type RefObject } from 'react'
import { usePanelSnapshotSlice } from './deferred-panel-release'
import { useEditorReadOnly } from './editor-selectors'
import { deferBlurForEditableContextMenu } from './EditableContextMenuHost'
import type { Page } from './model'
import { useFigmaDevMode } from './figma-dev-mode'
import { createPortal } from 'react-dom'
import { ChevronDown, ChevronRight, ChevronsDownUp, ChevronsUpDown, CirclePlus, MoreHorizontal, Plus, Search } from 'lucide-react'
import type { Editor } from './engine'
import { type UiMode, useInterfacePreferences, useInterfaceText } from './interface-preference'
import { commitPendingEdits } from './pending-edits'
import { editableOwnsKeyboard, isCompositionKey, modalKeyDown } from './modal-keyboard'
import { duplicatePagesAtomic, removePagesAtomic } from './page-batch-commands'
import { canDeletePage, realPages, userPages, pageDivider } from './fig-document'
import { requestAgentTarget } from './design-ai/target-event'
import { deleteSketchPages } from './sketch-detach'
import { clampAnchoredMenu } from './anchored-menu'
import { clampContextMenu, wholeRowsHeight } from './canvas-menu-model'
import { bodyPortalScale } from './menu-placement-scale'
import { desktopBridge } from './desktop'
import { dispatchEditorCommand } from './editor-commands'
import { requestExportSelected } from './export-request'
import { pageMenuActions, type PageMenuAction } from './page-menu'

export type PageLinkResolver = (page: { id: string; name: string; children: string[] }) => string | undefined

/**
 * The page menu scrolls inside the room left below its trigger and ends on a
 * whole row, the same #2969 rule the canvas context menu uses. jsdom has no
 * layout engine, so an unmeasured menu keeps the room returned by the anchor
 * clamp.
 */
function useWholeRowMenuHeight(menu: RefObject<HTMLElement | null>, room: number | undefined, menuKey: string | undefined) {
  const [bound, setBound] = useState<number | null>(null)
  useLayoutEffect(() => {
    const element = menu.current
    if (!element || room === undefined) { setBound(null); return }
    let next: number | null = null
    if (element.scrollHeight > room) {
      const style = window.getComputedStyle(element)
      const frame = (parseFloat(style.paddingBottom) || 0) + (parseFloat(style.borderTopWidth) || 0) + (parseFloat(style.borderBottomWidth) || 0)
      const rows = Array.from(element.children, row => row instanceof HTMLElement ? { top: row.offsetTop, height: row.offsetHeight } : { top: 0, height: 0 })
      if (rows.some(row => row.height > 0)) next = wholeRowsHeight(rows, room - frame) + frame
    }
    setBound(old => old === next ? old : next)
  }, [menu, room, menuKey])
  return room === undefined ? undefined : (bound ?? room)
}

export const PageList = memo(function PageList({ editor, onRename, layerDropPage, hidden = false, defaultExpanded = false, pageLink, onCopyPageLink }: {
  editor: Editor; onRename: (id: string) => void; layerDropPage?: string; hidden?: boolean; defaultExpanded?: boolean
  /** Host-owned reopenable route for one page. Absent for local-only documents,
   * which must not publish an address that cannot be reopened. */
  pageLink?: PageLinkResolver
  onCopyPageLink?: (id: string) => void | Promise<void>
}) {
  const state = usePanelSnapshotSlice(
    editor,
    panel => ({ doc: panel.doc, page: panel.page, busy: panel.busy || editor.interactionActive }),
    (prev, next) =>
      prev.busy === next.busy &&
      prev.page === next.page &&
      prev.doc.id === next.doc.id &&
      prev.doc.pages === next.doc.pages &&
      prev.doc.designSystem?.libraries === next.doc.designSystem?.libraries &&
      prev.doc.designSystem?.sketchContainers?.figDocument === next.doc.designSystem?.sketchContainers?.figDocument &&
      prev.doc.designSystem?.sketchContainers?.sketchAuxiliaryPages === next.doc.designSystem?.sketchContainers?.sketchAuxiliaryPages,
  )
  const readOnly = useEditorReadOnly(editor)
  const doc = state.doc
  const figDocument = doc.designSystem?.sketchContainers?.figDocument
  const auxiliaryPages = doc.designSystem?.sketchContainers?.sketchAuxiliaryPages
  const libraries = doc.designSystem?.libraries
  const visiblePages = useMemo(
    () => userPages(doc),
    // `userPages` reads only `doc.pages` and hidden-page metadata; node-only edits
    // keep the same references and avoid re-rendering `PageListView`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [doc.pages, libraries, figDocument, auxiliaryPages],
  )
  return (
    <PageListView
      editor={editor}
      docId={doc.id}
      allPages={doc.pages}
      visiblePages={visiblePages}
      activePage={state.page}
      busy={state.busy}
      readOnly={readOnly}
      sessionGeneration={editor.sessionGeneration}
      onRename={onRename}
      layerDropPage={layerDropPage}
      hidden={hidden}
      defaultExpanded={defaultExpanded}
      pageLink={pageLink}
      onCopyPageLink={onCopyPageLink}
    />
  )
})

const PageListView = memo(function PageListView({
  editor,
  docId,
  allPages,
  visiblePages,
  activePage,
  busy,
  readOnly,
  sessionGeneration,
  onRename,
  layerDropPage,
  hidden = false,
  defaultExpanded = false,
  pageLink,
  onCopyPageLink,
}: {
  editor: Editor
  docId: string
  allPages: readonly Page[]
  visiblePages: readonly Page[]
  activePage: string
  /** Reactive panel/gesture busy snapshot; DOM disabled state follows this
   * value instead of reading transient editor state during a local rerender. */
  busy: boolean
  readOnly: boolean
  sessionGeneration: number
  onRename: (id: string) => void
  layerDropPage?: string
  hidden?: boolean
  defaultExpanded?: boolean
  pageLink?: PageLinkResolver
  onCopyPageLink?: (id: string) => void | Promise<void>
}) {
  const text = useInterfaceText()
  const { locale, uiMode, interfaceScale } = useInterfacePreferences()
  const en = locale === 'en'
  const devLock = useFigmaDevMode() && uiMode === 'figma'
  const locked = devLock || readOnly
  const listId = useId()
  const pageMenuId = useId()
  const [collapsed, setCollapsed] = useState<Record<UiMode, boolean>>(() => ({ figma: !defaultExpanded, sketch: false }))
  const [compactOpen, setCompactOpen] = useState(false)
  const compactTrigger = useRef<HTMLButtonElement>(null)
  const compactMenu = useRef<HTMLDivElement>(null)
  const [paneHeight, setPaneHeight] = useState<Record<UiMode, number>>(() => ({ figma: defaultExpanded ? 104 : 209, sketch: 104 }))
  const [paneResized, setPaneResized] = useState<Record<UiMode, boolean>>(() => ({ figma: false, sketch: false }))
  const [parentHeight, setParentHeight] = useState(600)
  const open = !collapsed[uiMode]
  const pane = useRef<HTMLElement>(null), list = useRef<HTMLElement>(null)
  useEffect(() => {
    const parent = pane.current?.parentElement
    if (!parent) return
    const update = () => { if (parent.clientHeight > 0) setParentHeight(parent.clientHeight) }
    update()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(update)
    observer.observe(parent)
    return () => observer.disconnect()
  }, [])
  const drag = useRef<{ mode: UiMode; pointer: number; y: number; height: number } | null>(null)
  const [hoverPage, setHoverPage] = useState<string | null>(null)
  const [pageDrop, setPageDrop] = useState<{ id: string; after: boolean } | null>(null)
  const [search, setSearch] = useState('')
  const [filterOpen, setFilterOpen] = useState(false)
  const filterInput = useRef<HTMLInputElement>(null), filterToggle = useRef<HTMLButtonElement>(null)
  const [menu, setMenu] = useState<{ id: string; session: number; document: string; x: number; y: number } | null>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const menuReturnFocus = useRef<HTMLElement | null>(null)
  const [renamingPage, setRenamingPage] = useState<{ id: string; session: number; document: string; draft: string } | null>(null)
  const renameInputRef = useRef<HTMLInputElement>(null)
  const renameComposingRef = useRef(false)
  const renameFinishedRef = useRef(false)
  // The body portal scales the menu visually, so the room below the fixed top
  // converts into the menu's unscaled layout pixels before row fitting (#4725).
  const pageMenuScale = bodyPortalScale()
  const pageMenuRoom = menu && typeof window !== 'undefined' ? Math.max(0, (window.innerHeight - menu.y - 8) / pageMenuScale) : undefined
  const pageMenuMaxHeight = useWholeRowMenuHeight(menuRef, pageMenuRoom, menu ? `${menu.id}:${uiMode}:${visiblePages.length}` : undefined)
  const closeMenu = (restoreFocus = false) => {
    setMenu(null)
    if (!restoreFocus) return
    const target = menuReturnFocus.current
    const pageButton = target?.closest('.page-row')?.querySelector<HTMLButtonElement>('button.page, button.page-divider')
    if (target?.isConnected && (target instanceof HTMLButtonElement || target.tabIndex >= 0)) target.focus({ preventScroll: true })
    else pageButton?.focus({ preventScroll: true })
  }
  const openMenu = (target: HTMLElement, value: { id: string; x: number; y: number }) => {
    menuReturnFocus.current = target
    setMenu({ id: value.id, session: editor.sessionGeneration, document: editor.state.doc.id, x: value.x, y: value.y })
  }
  const openRowContextMenu = (
    pageId: string,
    row: HTMLElement,
    focusSelector: string,
    point?: { x: number; y: number },
  ) => {
    if (!commitPendingEdits(editor)) return
    selectForMenu(pageId)
    const box = row.getBoundingClientRect()
    // Synthetic keyboard contextmenu events (Shift+F10 / ContextMenu key) arrive
    // at (0, 0); anchor them to the focused row instead of the top-left corner (#3098).
    const origin = point && (point.x !== 0 || point.y !== 0) ? point : { x: box.left, y: box.bottom }
    // Estimated menu sizes are layout pixels; the clamp reserves their scaled visual size (#4725).
    const scale = bodyPortalScale()
    const next = clampContextMenu(origin, { width: 180 * scale, height: 220 * scale }, { width: window.innerWidth, height: window.innerHeight })
    openMenu(row.querySelector<HTMLButtonElement>(focusSelector) ?? row, { id: pageId, ...next })
  }
  const dragging = useRef<{ id: string; session: number; document: string } | null>(null)
  const valid = (value: { session: number; document: string }) => value.session === editor.sessionGeneration && value.document === editor.state.doc.id
  // Pages support Shift+Click range and ⌘/Ctrl+Click additive selection for
  // batch duplicate/delete/move. The active page remains the canvas page.
  const [selectedPages, setSelectedPages] = useState<Set<string>>(() => new Set([editor.state.page]))
  const anchorPage = useRef(editor.state.page)
  useEffect(() => {
    setSelectedPages(new Set([activePage]))
    anchorPage.current = activePage
  }, [activePage, docId, sessionGeneration])
  useEffect(() => {
    if (!menu) return
    menuRef.current?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus()
    const outside = (event: PointerEvent) => { if (!menuRef.current?.contains(event.target as Node)) setMenu(null) }
    const blur = () => setMenu(null)
    const reposition = () => setMenu(null)
    document.addEventListener('pointerdown', outside, true); window.addEventListener('blur', blur)
    window.addEventListener('resize', reposition)
    document.addEventListener('scroll', reposition, true)
    return () => {
      document.removeEventListener('pointerdown', outside, true); window.removeEventListener('blur', blur)
      window.removeEventListener('resize', reposition); document.removeEventListener('scroll', reposition, true)
    }
  }, [menu])
  useEffect(() => {
    const blur = () => setHoverPage(null)
    window.addEventListener('blur', blur)
    return () => window.removeEventListener('blur', blur)
  }, [])
  useEffect(() => { setMenu(null); setRenamingPage(null); dragging.current = null }, [sessionGeneration, docId])
  useEffect(() => {
    setFilterOpen(false)
    setSearch('')
    setMenu(null)
    setRenamingPage(null)
    setCompactOpen(false)
    setHoverPage(null)
    setPageDrop(null)
    dragging.current = null
  }, [uiMode])
  useLayoutEffect(() => {
    if (!renamingPage) return
    renameFinishedRef.current = false
    renameComposingRef.current = false
    const input = renameInputRef.current
    if (!input) return
    input.focus({ preventScroll: true })
    input.setSelectionRange(0, input.value.length)
  }, [renamingPage?.id, renamingPage?.session, renamingPage?.document])
  useEffect(() => {
    if (open && filterOpen && uiMode === 'figma') filterInput.current?.focus()
  }, [open, filterOpen, uiMode])
  useEffect(() => {
    if (uiMode !== 'sketch' || open || !compactOpen) return
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null
      if (compactTrigger.current?.contains(target) || compactMenu.current?.contains(target)) return
      setCompactOpen(false)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || isCompositionKey(event)) return
      event.preventDefault(); event.stopPropagation()
      setCompactOpen(false)
      compactTrigger.current?.focus({ preventScroll: true })
    }
    const onDismiss = () => setCompactOpen(false)
    const onScroll = (event: Event) => {
      if (compactMenu.current && event.target instanceof Node && compactMenu.current.contains(event.target)) return
      setCompactOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    window.addEventListener('keydown', onKeyDown, true)
    window.addEventListener('blur', onDismiss)
    window.addEventListener('resize', onDismiss)
    document.addEventListener('scroll', onScroll, true)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true)
      window.removeEventListener('keydown', onKeyDown, true)
      window.removeEventListener('blur', onDismiss)
      window.removeEventListener('resize', onDismiss)
      document.removeEventListener('scroll', onScroll, true)
    }
  }, [uiMode, open, compactOpen])
  useEffect(() => {
    if (open) setCompactOpen(false)
  }, [open])
  useEffect(() => {
    setCompactOpen(false)
  }, [activePage, docId, sessionGeneration])
  useLayoutEffect(() => {
    if (!compactOpen) return
    const menuEl = compactMenu.current
    const trigger = compactTrigger.current
    if (menuEl && trigger) {
      const scale = bodyPortalScale()
      const box = trigger.getBoundingClientRect()
      const width = Math.max(180, Math.round((box.width > 0 ? box.width : 200) / scale))
      const next = clampAnchoredMenu(box, { width: width * scale, height: 190 * scale }, { prefer: 'below' })
      const room = Math.max(80, Math.floor((window.innerHeight - next.top - 8) / scale))
      menuEl.style.position = 'fixed'
      menuEl.style.left = `${next.left}px`
      menuEl.style.top = `${next.top}px`
      menuEl.style.right = 'auto'
      menuEl.style.width = `${width}px`
      menuEl.style.maxHeight = `${Math.min(190, room)}px`
      menuEl.style.zIndex = '940'
    }
    const selected = menuEl?.querySelector<HTMLElement>('[role="option"][aria-selected="true"]')
      ?? menuEl?.querySelector<HTMLElement>('[role="option"]')
    selected?.focus({ preventScroll: true })
  }, [compactOpen])
  useEffect(() => {
    const scroll = list.current, active = scroll?.querySelector('[aria-current="page"]')
    if (!open || !scroll || !active) return
    const bounds = scroll.getBoundingClientRect(), row = active.getBoundingClientRect()
    if (row.top < bounds.top) scroll.scrollTop += row.top - bounds.top
    else if (row.bottom > bounds.bottom) scroll.scrollTop += row.bottom - bounds.bottom
  }, [open, activePage, docId, uiMode])
  // Page topology cannot change underneath a captured Canvas transaction.
  // Recheck at the action boundary: begin() may not emit a React update yet.
  const canMutatePages = () => !devLock && !editor.readOnly && !editor.interactionActive && !editor.state.busy
  const focusPageRowButton = (pageId: string) => {
    const row = list.current?.querySelector<HTMLElement>(`[data-layer-drop-page="${pageId}"], [data-page-divider="${pageId}"]`)
    const button = row?.querySelector<HTMLButtonElement>('button.page, button.page-divider')
    button?.focus({ preventScroll: true })
  }
  const startInlineRename = (pageId: string): boolean => {
    if (!canMutatePages() || !commitPendingEdits(editor) || !canMutatePages()) return false
    const target = editor.state.doc.pages.find(candidate => candidate.id === pageId)
    if (!target) return false
    setMenu(null)
    setRenamingPage({
      id: pageId,
      session: editor.sessionGeneration,
      document: editor.state.doc.id,
      draft: target.name,
    })
    return true
  }
  const cancelInlineRename = (restoreFocus = true) => {
    const active = renamingPage
    renameFinishedRef.current = true
    setRenamingPage(null)
    if (restoreFocus && active) {
      queueMicrotask(() => focusPageRowButton(active.id))
    }
  }
  const commitInlineRename = (restoreFocus = true) => {
    if (renameFinishedRef.current) return
    const active = renamingPage
    if (!active) return
    const liveValue = renameInputRef.current?.value ?? active.draft
    renameFinishedRef.current = true
    setRenamingPage(null)
    const trimmed = liveValue.trim()
    const invalidChars = /[\u0000-\u001f\u007f]/.test(trimmed)
    const currentTarget = editor.state.doc.pages.find(candidate => candidate.id === active.id)
    if (valid(active) && canMutatePages() && currentTarget && trimmed && trimmed.length <= 200 && !invalidChars && trimmed !== currentTarget.name) {
      editor.renamePage(trimmed, active.id)
    }
    if (restoreFocus) {
      queueMicrotask(() => focusPageRowButton(active.id))
    }
  }
  const commitInlineRenameRef = useRef(commitInlineRename)
  commitInlineRenameRef.current = commitInlineRename
  const handleRowRenameShortcut = (event: ReactKeyboardEvent, pageId: string): boolean => {
    void onRename
    if (event.repeat || event.nativeEvent.isComposing || event.keyCode === 229 || editableOwnsKeyboard(event.target)) return false
    const isF2 = event.key === 'F2' && !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey
    const isModR = (event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'r'
    if (!isF2 && !isModR) return false
    event.preventDefault()
    event.stopPropagation()
    startInlineRename(pageId)
    return true
  }
  const renderInlineRenameForm = (page: Page) => (
    <form
      className="page-inline-rename"
      aria-label={text.renamePage}
      onSubmit={event => {
        event.preventDefault()
        event.stopPropagation()
        commitInlineRename(true)
      }}
    >
      <input
        ref={renameInputRef}
        type="text"
        data-testid="page-inline-rename-input"
        aria-label={text.renamePage}
        maxLength={200}
        value={renamingPage?.draft ?? page.name}
        onClick={event => event.stopPropagation()}
        onDoubleClick={event => event.stopPropagation()}
        onMouseDown={event => event.stopPropagation()}
        onCompositionStart={() => { renameComposingRef.current = true }}
        onCompositionEnd={() => { renameComposingRef.current = false }}
        onChange={event => {
          const nextValue = event.target.value
          setRenamingPage(current => current && current.id === page.id ? { ...current, draft: nextValue } : current)
        }}
        onInput={event => {
          const nextValue = event.currentTarget.value
          setRenamingPage(current => current && current.id === page.id ? { ...current, draft: nextValue } : current)
        }}
        onKeyDown={event => {
          event.stopPropagation()
          if (renameComposingRef.current || event.nativeEvent.isComposing || event.keyCode === 229) return
          if (event.key === 'Escape') {
            event.preventDefault()
            cancelInlineRename(true)
          } else if (event.key === 'Enter') {
            event.preventDefault()
            commitInlineRename(true)
          }
        }}
        onBlur={event => {
          if (deferBlurForEditableContextMenu(event, () => commitInlineRenameRef.current(false))) return
          commitInlineRename(false)
        }}
      />
    </form>
  )
  // Splitting the page pane is local view state; it stays available in the
  // read-only Figma Dev Mode and only pauses during an active canvas gesture.
  const canResizePane = () => !editor.interactionActive && !editor.state.busy
  const declaredScale = typeof document === 'undefined' ? NaN
    : Number(document.documentElement.style.getPropertyValue('--workspace-ui-scale') || document.documentElement.getAttribute('data-interface-scale'))
  const paneDragScale = Number.isFinite(declaredScale) && declaredScale > 0
    ? declaredScale
    : Number.isFinite(interfaceScale) && interfaceScale > 0 ? interfaceScale : 1
  const action = (fn: (id: string) => void | boolean, mutatesPages = false) => {
    if (mutatesPages && devLock) { closeMenu(); return }
    let actionFocused = false
    if (menu && valid(menu) && (!mutatesPages || canMutatePages()) && commitPendingEdits(editor) &&
        valid(menu) && (!mutatesPages || canMutatePages())) actionFocused = fn(menu.id) === true
    closeMenu(!actionFocused)
  }
  const copyPageLink = async (id: string) => {
    const page = editor.state.doc.pages.find(value => value.id === id)
    const link = page && pageLink?.(page)
    // Local-only documents and hosts without a route keep the item hidden.
    if (!page || !link) return
    try {
      await onCopyPageLink?.(id)
      const native = desktopBridge()?.clipboard
      if (native) {
        const result = await native.write({ text: link })
        if (result.status === 'cancelled') return
        if (result.status !== 'ok') throw new Error('clipboard-write-failed')
      } else if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(link)
      else throw new Error('clipboard-unavailable')
      editor.notify(en ? 'Page link copied' : '已复制页面链接')
    } catch (error) {
      void error
      editor.notify(en ? 'Could not copy page link.' : '无法复制页面链接。')
    }
  }
  const current = allPages.find(page => page.id === activePage)
  const query = uiMode === 'figma' && filterOpen ? search.trim().toLocaleLowerCase() : ''
  const pages = query ? visiblePages.filter(page => page.name.toLocaleLowerCase().includes(query)) : visiblePages
  const minimum = uiMode === 'sketch' ? 75 : (filterOpen ? 108 : 72)
  const compactSinglePage = uiMode === 'figma' && !filterOpen && !paneResized[uiMode] && allPages.length <= 1
  const effectivePaneHeight = compactSinglePage
    ? Math.max(32, pages.length * 32 + 6)
    : Math.max(minimum, paneHeight[uiMode])
  const maxPaneHeight = Math.max(minimum, Math.floor(parentHeight * 0.55))
  const maximum = () => Math.max(minimum, Math.floor((pane.current?.parentElement?.clientHeight || parentHeight) * 0.55))
  const resize = (height: number) => {
    setPaneResized(old => old[uiMode] ? old : { ...old, [uiMode]: true })
    setPaneHeight(old => ({
      ...old, [uiMode]: Math.max(minimum, Math.min(maximum(), height)),
    }))
  }
  const selectForMenu = (id: string) => {
    if (selectedPages.has(id)) return
    setSelectedPages(new Set([id]))
    anchorPage.current = id
  }
  const switchToPage = (id: string) => {
    const serial = editor.state.messageSerial
    let failure: unknown
    let switched = false
    try { switched = editor.switchPage(id) } catch (error) { failure = error }
    const reached = editor.state.page === id
    if (switched || reached) {
      anchorPage.current = id
      setSelectedPages(new Set([id]))
      if (failure && editor.state.messageSerial === serial) {
        editor.notify(en
          ? 'Page switched, but updating the workspace failed. Try again if the view looks stale.'
          : '页面已切换，但刷新视图失败。如画面未更新，请重试。')
      }
      return true
    }
    // A failed switch must not leave the optimistic row selection stuck on a
    // page that never became active, and must give the user a recoverable
    // reason instead of a silent no-op or an endless loading state.
    const active = editor.state.page
    anchorPage.current = active
    setSelectedPages(new Set([active]))
    if (editor.state.messageSerial === serial) {
      editor.notify(en
        ? 'Could not switch page. The current page was kept; finish the current input or operation and try again.'
        : '无法切换页面。已保留当前页面，请完成当前输入或操作后重试。')
    }
    return false
  }
  const selectPage = (id: string, event: { shiftKey: boolean; metaKey: boolean; ctrlKey: boolean }) => {
    const all = userPages(editor.state.doc)
    if (event.shiftKey) {
      const from = all.findIndex(page => page.id === anchorPage.current), to = all.findIndex(page => page.id === id)
      if (from >= 0 && to >= 0) {
        const [start, end] = from < to ? [from, to] : [to, from]
        setSelectedPages(new Set(all.slice(start, end + 1).map(page => page.id)))
        return
      }
    }
    if (event.metaKey || event.ctrlKey) {
      setSelectedPages(current => {
        const next = new Set(current)
        if (next.has(id)) next.delete(id); else next.add(id)
        return next
      })
      anchorPage.current = id
      return
    }
    switchToPage(id)
  }
  /** Menu commands apply to the whole multi-selection when the pressed page is part of it. */
  const batchTargets = (id: string) => {
    const all = userPages(editor.state.doc)
    const picked = selectedPages.has(id) ? all.filter(page => selectedPages.has(page.id)) : all.filter(page => page.id === id)
    return picked.length ? picked : all.filter(page => page.id === id)
  }
  const menuTargets = menu ? batchTargets(menu.id) : []
  return <section ref={pane} className="layers-pages" data-pages-expanded={open} hidden={hidden}
    onKeyDown={event => {
      // Native Sketch and Figma both switch pages with Fn↑/Fn↓; browsers report PageUp/PageDown.
      // Handling unmodified PageUp/PageDown here keeps the page list usable when focus is outside the canvas.
      if (event.defaultPrevented || event.nativeEvent.isComposing || event.keyCode === 229 ||
          event.metaKey || event.ctrlKey || event.altKey || event.shiftKey ||
          editableOwnsKeyboard(event.target) ||
          (event.key !== 'PageUp' && event.key !== 'PageDown')) return
      event.preventDefault(); event.stopPropagation()
      void dispatchEditorCommand(editor, event.key === 'PageDown' ? 'next-page' : 'previous-page')
    }}>
    <div className="pages-heading">
      <button ref={compactTrigger} type="button" className="pages-current"
        role={uiMode === 'sketch' && !open ? 'combobox' : undefined}
        aria-expanded={uiMode === 'sketch' ? (open ? true : compactOpen) : open}
        aria-haspopup={uiMode === 'sketch' && !open ? 'listbox' : undefined}
        aria-controls={open ? listId : undefined}
        aria-label={open ? text.collapsePages : uiMode === 'sketch' ? (current?.name || text.pages) : text.expandPages}
        onClick={() => {
          if (uiMode === 'sketch' && !open) { setCompactOpen(value => !value); return }
          setCompactOpen(false)
          setCollapsed(value => ({ ...value, [uiMode]: open }))
        }}
        onKeyDown={event => {
          if (uiMode !== 'sketch' || open) return
          if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp' && event.key !== 'Enter' && event.key !== ' ') return
          event.preventDefault(); event.stopPropagation()
          setCompactOpen(true)
        }}>
        {uiMode === 'figma' && (open ? <ChevronDown size={14} /> : <ChevronRight size={14} />)}
        {uiMode === 'sketch' && (open || compactOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />)}
        <span title={open ? text.pages : current?.name || text.pages}>{open ? text.pages : current?.name || text.pages}</span>
      </button>
      <button type="button" ref={filterToggle} className="pages-search-toggle" hidden={uiMode === 'sketch'} title={text.searchPages} aria-label={text.searchPages}
        aria-expanded={open && filterOpen} onClick={() => {
          if (open && filterOpen) { setFilterOpen(false); setSearch('') }
          else { setCollapsed(value => ({ ...value, [uiMode]: false })); setFilterOpen(true) }
        }}><Search size={16} /></button>
      <button type="button" className="pages-divider-add" data-testid="add-page-divider" hidden={uiMode === 'sketch'} disabled={locked || busy} title={en ? 'Add page divider (---)' : '添加页面分隔线 (---)'} aria-label={en ? 'Add page divider' : '添加页面分隔线'} onClick={() => { if (canMutatePages() && commitPendingEdits(editor) && canMutatePages()) { setSearch(''); editor.addPage({ divider: true }) } }}>―</button>
      {uiMode === 'sketch' && <button type="button" className="sketch-pages-toggle" data-testid="sketch-pages-toggle"
        title={open ? text.collapsePages : text.expandPages}
        aria-label={en ? (open ? 'Collapse page list' : 'Expand page list') : (open ? '折叠页面列表' : '展开页面列表')}
        aria-expanded={open} aria-controls={listId}
        onClick={() => { setCompactOpen(false); setCollapsed(value => ({ ...value, sketch: open })) }}>
        {open ? <ChevronsDownUp size={16} /> : <ChevronsUpDown size={16} />}
      </button>}
      <button type="button" disabled={locked || busy} title={text.addPage} aria-label={text.addPage} onClick={() => { if (canMutatePages() && commitPendingEdits(editor) && canMutatePages()) { setSearch(''); editor.addPage() } }}>{uiMode === 'sketch' ? <CirclePlus size={16}/> : <Plus size={16} />}</button>
    </div>
    {uiMode === 'sketch' && !open && compactOpen && createPortal(<div ref={compactMenu} className="sketch-pages-compact-menu" data-ui-mode={uiMode} role="listbox"
      aria-label={text.pageList}
      onKeyDown={event => {
        if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp' && event.key !== 'Home' && event.key !== 'End') return
        const options = [...(compactMenu.current?.querySelectorAll<HTMLElement>('[role="option"]:not(:disabled)') ?? [])]
        if (!options.length) return
        event.preventDefault(); event.stopPropagation()
        const at = options.indexOf(document.activeElement as HTMLElement)
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? options.length - 1
          : (at + (event.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length
        options[next]?.focus({ preventScroll: true })
      }}>
      {visiblePages.map(page => pageDivider(page)
        ? <div key={page.id} className="sketch-pages-compact-divider" role="separator" aria-hidden="true" />
        : <button type="button" key={page.id} role="option" aria-selected={activePage === page.id}
            className={activePage === page.id ? 'selected' : undefined} data-page-option={page.id}
            data-page-id={page.id} onClick={() => { setCompactOpen(false); switchToPage(page.id) }}
            onKeyDown={event => {
              if (event.key !== 'Enter' && event.key !== ' ') return
              event.preventDefault(); event.stopPropagation()
              setCompactOpen(false); switchToPage(page.id)
            }}>
            <span>{page.name}</span>
          </button>)}
    </div>, document.body)}
    <div id={listId} className="page-list-body" hidden={!open} style={{ height: effectivePaneHeight }}>
    {uiMode === 'figma' && filterOpen && <label className="layer-search page-search"><Search size={14} /><input ref={filterInput}
      aria-label={text.searchPages} placeholder={text.searchPagesPlaceholder} value={search}
      onChange={event => { if (commitPendingEdits(editor)) setSearch(event.target.value) }}
      onKeyDown={event => {
        if (event.key !== 'Escape' || event.defaultPrevented || isCompositionKey(event.nativeEvent)) return
        event.stopPropagation(); setFilterOpen(false); setSearch(''); filterToggle.current?.focus()
      }} /></label>}
    <nav ref={list} className="pages" aria-label={text.pageList}>
      {pages.map(page => {
        if (pageDivider(page)) return <div className="page-row page-divider-row" key={page.id} draggable={!locked && !busy && renamingPage?.id !== page.id} data-page-divider={page.id} data-testid="page-divider-row"
          data-page-drop={pageDrop?.id === page.id ? pageDrop.after ? 'after' : 'before' : undefined}
          onContextMenu={event => {
            if (renamingPage?.id === page.id || (event.target as { closest?: (selector: string) => unknown } | null)?.closest?.('input, textarea, [contenteditable="true"]')) return
            event.preventDefault()
            event.stopPropagation()
            openRowContextMenu(page.id, event.currentTarget, 'button.page-divider', { x: event.clientX, y: event.clientY })
          }}
          onKeyDown={event => {
            if (handleRowRenameShortcut(event, page.id)) return
            if (event.repeat || event.nativeEvent.isComposing || event.keyCode === 229 || editableOwnsKeyboard(event.target)) return
            if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return
            event.preventDefault()
            event.stopPropagation()
            openRowContextMenu(page.id, event.currentTarget, 'button.page-divider')
          }}
          onDragStart={event => {
            if (!canMutatePages() || !commitPendingEdits(editor) || !canMutatePages()) { event.preventDefault(); return }
            setHoverPage(null)
            dragging.current = { id: page.id, session: editor.sessionGeneration, document: editor.state.doc.id }
            event.dataTransfer.setData('application/x-forma-page', page.id); event.dataTransfer.effectAllowed = 'move'
          }} onDragEnd={() => { dragging.current = null; setPageDrop(null) }}
          onDragOver={event => {
            if (!dragging.current || !valid(dragging.current)) return
            const box = event.currentTarget.getBoundingClientRect()
            event.preventDefault()
            event.dataTransfer.dropEffect = 'move'
            setPageDrop({ id: page.id, after: event.clientY > box.y + box.height / 2 })
          }}
          onDragLeave={event => { if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setPageDrop(current => current?.id === page.id ? null : current) }}
          onDrop={event => {
            event.preventDefault(); const payload = dragging.current; dragging.current = null; setPageDrop(null)
            if (!payload || !valid(payload) || payload.id === page.id || !canMutatePages() ||
                !commitPendingEdits(editor) || !valid(payload) || !canMutatePages()) return
            const after = event.clientY > event.currentTarget.getBoundingClientRect().y + event.currentTarget.getBoundingClientRect().height / 2
            const at = editor.state.doc.pages.findIndex(value => value.id === page.id)
            editor.reorderPage(payload.id, after ? editor.state.doc.pages[at + 1]?.id : page.id)
          }}>
          {renamingPage?.id === page.id ? renderInlineRenameForm(page) : (
            <button type="button" className="page-divider" role="separator" aria-label={locale === 'en' ? 'Page divider' : '页面分隔符'}
              title={locale === 'en' ? 'Page divider' : '页面分隔符'} onDoubleClick={() => { startInlineRename(page.id) }} />
          )}
        </div>
        const selectedPage = selectedPages.has(page.id)
        const isRenamingRow = renamingPage?.id === page.id
        return <div className={`page-row${selectedPage ? ' selected' : ''}${isRenamingRow ? ' renaming' : ''}`} key={page.id} draggable={!locked && !busy && !isRenamingRow} data-layer-drop-page={page.id}
          data-page-selected={selectedPage || undefined}
          data-page-drop={pageDrop?.id === page.id ? pageDrop.after ? 'after' : 'before' : undefined}
          data-layer-drop-target={layerDropPage === page.id || undefined}
          onMouseOver={() => { if (!dragging.current) setHoverPage(page.id) }} onMouseLeave={() => setHoverPage(current => current === page.id ? null : current)}
          onContextMenu={event => {
            if (isRenamingRow || (event.target as { closest?: (selector: string) => unknown } | null)?.closest?.('input, textarea, [contenteditable="true"]')) return
            event.preventDefault()
            event.stopPropagation()
            openRowContextMenu(page.id, event.currentTarget, 'button.page', { x: event.clientX, y: event.clientY })
          }}
          onKeyDown={event => {
            if (handleRowRenameShortcut(event, page.id)) return
            if (event.repeat || event.nativeEvent.isComposing || event.keyCode === 229 || editableOwnsKeyboard(event.target)) return
            if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return
            event.preventDefault()
            event.stopPropagation()
            openRowContextMenu(page.id, event.currentTarget, 'button.page')
          }}
          onDragStart={event => {
            if (isRenamingRow || !canMutatePages() || !commitPendingEdits(editor) || !canMutatePages()) { event.preventDefault(); return }
            setHoverPage(null)
            dragging.current = { id: page.id, session: editor.sessionGeneration, document: editor.state.doc.id }
            event.dataTransfer.setData('application/x-forma-page', page.id); event.dataTransfer.effectAllowed = 'move'
          }} onDragEnd={() => { dragging.current = null; setPageDrop(null) }}
          onDragOver={event => {
            if (!dragging.current || !valid(dragging.current)) return
            const box = event.currentTarget.getBoundingClientRect()
            event.preventDefault()
            event.dataTransfer.dropEffect = 'move'
            setPageDrop({ id: page.id, after: event.clientY > box.y + box.height / 2 })
          }}
          onDragLeave={event => { if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setPageDrop(current => current?.id === page.id ? null : current) }}
          onDrop={event => {
            event.preventDefault(); const payload = dragging.current; dragging.current = null; setPageDrop(null)
            if (!payload || !valid(payload) || payload.id === page.id || !canMutatePages() ||
                !commitPendingEdits(editor) || !valid(payload) || !canMutatePages()) return
            const after = event.clientY > event.currentTarget.getBoundingClientRect().y + event.currentTarget.getBoundingClientRect().height / 2
            const at = editor.state.doc.pages.findIndex(value => value.id === page.id)
            editor.reorderPage(payload.id, after ? editor.state.doc.pages[at + 1]?.id : page.id)
          }}>
          {isRenamingRow ? renderInlineRenameForm(page) : (
            <button type="button" className={activePage === page.id ? 'page active' : 'page'} aria-current={activePage === page.id ? 'page' : undefined}
              onClick={event => selectPage(page.id, event)} onDoubleClick={() => { startInlineRename(page.id) }}>
              <span className="page-name" title={page.name}>{page.name}</span>{activePage === page.id && <span className="page-dot" />}
            </button>
          )}
          <button type="button" className={`page-ai${hoverPage === page.id ? ' visible' : ''}`} tabIndex={0} disabled={locked || busy} aria-label={`${en ? 'Edit with AI' : '用 AI 修改'} ${page.name}`} onMouseDown={event => event.stopPropagation()} onClick={event => {
            event.stopPropagation()
            if (!canMutatePages() || !commitPendingEdits(editor)) return
            const previousPageId = activePage
            if (previousPageId !== page.id && !switchToPage(page.id)) return
            requestAgentTarget({ pageId: page.id, previousPageId, prompt: locale === 'en' ? `Refine: edit “${page.name}”` : `细节调整：修改「${page.name}」`, send: false })
          }}>AI</button>
          <button type="button" className="page-options" aria-label={`${text.pageActions}${locale === 'en' ? ': ' : '：'}${page.name}`}
            aria-haspopup="menu" aria-expanded={menu?.id === page.id} aria-controls={menu?.id === page.id ? pageMenuId : undefined}
            onClick={event => {
            if (!commitPendingEdits(editor)) return
            selectForMenu(page.id)
            const box = event.currentTarget.getBoundingClientRect()
            const scale = bodyPortalScale()
            const next = clampAnchoredMenu(box, { width: 180 * scale, height: 180 * scale }, { prefer: 'below' })
            openMenu(event.currentTarget, { id: page.id, x: next.left, y: next.top })
          }}><MoreHorizontal size={14} /></button>
        </div>
      })}
      {!pages.length && <p className="muted">{text.noMatchingPages}</p>}
    </nav>
    </div>
    {open && <div className="page-list-divider" role="separator" aria-orientation="horizontal" aria-controls={listId} tabIndex={0}
      aria-label={locale === 'en' ? 'Resize page list' : '调整页面列表高度'}
      aria-valuemin={minimum} aria-valuemax={maxPaneHeight} aria-valuenow={Math.min(effectivePaneHeight, maxPaneHeight)}
      onPointerDown={event => {
        if (event.button !== 0 || !canResizePane() || !commitPendingEdits(editor)) return
        event.preventDefault()
        drag.current = { mode: uiMode, pointer: event.pointerId, y: event.clientY, height: list.current?.parentElement?.clientHeight || paneHeight[uiMode] }
        event.currentTarget.focus()
        event.currentTarget.setPointerCapture?.(event.pointerId)
      }}
      onPointerMove={event => {
        const active = drag.current
        const matches = typeof event.pointerId !== 'number' || !active || active.pointer === event.pointerId
        if (active && matches && active.mode === uiMode) resize(active.height + (event.clientY - active.y) / paneDragScale)
      }}
      onPointerUp={event => {
        const active = drag.current
        if (!active || (typeof event.pointerId === 'number' && active.pointer !== event.pointerId)) return
        drag.current = null
        try { event.currentTarget.releasePointerCapture?.(event.pointerId) } catch (error) { void error }
      }}
      onLostPointerCapture={event => {
        const active = drag.current
        if (active && (typeof event.pointerId !== 'number' || active.pointer === event.pointerId)) drag.current = null
      }}
      onPointerCancel={event => {
        const active = drag.current
        if (active && (typeof event.pointerId !== 'number' || active.pointer === event.pointerId)) drag.current = null
      }}
      onKeyDown={event => {
        if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key) || !canResizePane() || !commitPendingEdits(editor)) return
        event.preventDefault(); event.stopPropagation()
        const height = list.current?.parentElement?.clientHeight || paneHeight[uiMode]
        resize(event.key === 'Home' ? minimum : event.key === 'End' ? maximum() : height + (event.key === 'ArrowUp' ? -16 : 16))
      }} />}
    {menu && createPortal(<div ref={menuRef} id={pageMenuId} className="page-menu" data-ui-mode={uiMode} role="menu" aria-label={text.pageActions} tabIndex={-1}
      style={{ position: 'fixed', left: Math.max(8, Math.min(menu.x, (typeof window === 'undefined' ? menu.x : window.innerWidth) - 180 * pageMenuScale)), top: Math.max(8, Math.min(menu.y, (typeof window === 'undefined' ? menu.y : window.innerHeight) - 44 * pageMenuScale)), maxHeight: pageMenuMaxHeight, overflowY: 'auto' }} onKeyDown={event => {
        if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
          const items = [...(menuRef.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? [])]
          if (items.length) {
            event.preventDefault(); event.stopPropagation()
            const index = items.indexOf(document.activeElement as HTMLButtonElement)
            const next = event.key === 'Home' ? 0
              : event.key === 'End' ? items.length - 1
              : event.key === 'ArrowDown' ? (index + 1 + items.length) % items.length
              : (index - 1 + items.length) % items.length
            items[next]?.focus({ preventScroll: true })
            return
          }
        }
        modalKeyDown(event, () => closeMenu(true))
      }}>
      {(() => {
        const visible = visiblePages
        const at = visible.findIndex(page => page.id === menu.id)
        if (at < 0) return null
        const target = visible[at]
        const items = pageMenuActions(uiMode, at, visible.length, !!pageLink?.(target))
        const real = realPages(editor.state.doc)
        const deleteTargets = new Set(menuTargets.map(page => page.id))
        const label = (action: PageMenuAction) => action === 'copy-link' ? text.copyPageLink
          : action === 'rename' ? text.renamePage
          : action === 'duplicate' ? text.duplicatePage
          : action === 'add-divider' ? (locale === 'en' ? 'Add divider' : '添加分隔线')
          : action === 'export-page' ? (locale === 'en' ? 'Export page…' : '导出页面…')
          : action === 'move-up' ? text.movePageUp
          : action === 'move-down' ? text.movePageDown
          : action === 'move-to-top' ? text.movePageToTop
          : text.deletePage
        const run = (command: PageMenuAction) => {
          if (command === 'copy-link') action(id => { void copyPageLink(id) })
          else if (command === 'rename') action(id => startInlineRename(id), true)
          else if (command === 'add-divider') action(id => {
            setSearch('')
            editor.addPage({ divider: true, after: id })
          }, true)
          else if (command === 'export-page') action(id => {
            const targetPage = editor.state.doc.pages.find(p => p.id === id)
            if (!targetPage) return
            if (editor.state.page !== id && !editor.switchPage(id)) return
            requestExportSelected(editor, 'page')
          })
          else if (command === 'duplicate') action(id => {
            const targets = batchTargets(id)
            const duplicated = targets.length > 1
              ? duplicatePagesAtomic(editor, targets.map(item => item.id), uiMode)
              : targets.length === 1 && editor.duplicatePage(targets[0].id, uiMode)
            if (duplicated && uiMode === 'figma') {
              const canvas = pane.current?.closest('.editor-shell')?.querySelector<HTMLElement>('[data-testid="canvas"]')
              canvas?.focus({ preventScroll: true })
              return !!canvas && canvas === document.activeElement
            }
          }, true)
          else if (command === 'move-up') action(id => {
            const targets = batchTargets(id)
            if (targets.length <= 1) {
              const item = targets[0]
              if (!item) return
              const pages = userPages(editor.state.doc), index = pages.findIndex(page => page.id === item.id)
              if (index > 0) editor.reorderPage(item.id, pages[index - 1].id)
              return
            }
            const targetIds = new Set(targets.map(item => item.id))
            editor.change('调整页面顺序', d => {
              for (const item of targets) {
                const visiblePages = userPages(d), index = visiblePages.findIndex(page => page.id === item.id)
                if (index <= 0 || targetIds.has(visiblePages[index - 1].id)) continue
                const beforeId = visiblePages[index - 1].id
                const at = d.pages.findIndex(page => page.id === item.id)
                if (at < 0 || item.id === beforeId) continue
                const [moved] = d.pages.splice(at, 1)
                const dest = d.pages.findIndex(page => page.id === beforeId)
                d.pages.splice(dest >= 0 ? dest : 0, 0, moved)
              }
            })
          }, true)
          else if (command === 'move-down') action(id => {
            const targets = [...batchTargets(id)].reverse()
            if (targets.length <= 1) {
              const item = targets[0]
              if (!item) return
              const pages = userPages(editor.state.doc), index = pages.findIndex(page => page.id === item.id)
              if (index >= 0) editor.reorderPage(item.id, pages[index + 2]?.id)
              return
            }
            const targetIds = new Set(targets.map(item => item.id))
            editor.change('调整页面顺序', d => {
              for (const item of targets) {
                const visiblePages = userPages(d), index = visiblePages.findIndex(page => page.id === item.id)
                if (index < 0 || index >= visiblePages.length - 1 || targetIds.has(visiblePages[index + 1].id)) continue
                const beforeId = visiblePages[index + 2]?.id
                const at = d.pages.findIndex(page => page.id === item.id)
                if (at < 0 || item.id === beforeId) continue
                const [moved] = d.pages.splice(at, 1)
                const dest = beforeId ? d.pages.findIndex(page => page.id === beforeId) : d.pages.length
                d.pages.splice(dest >= 0 ? dest : d.pages.length, 0, moved)
              }
            })
          }, true)
          else if (command === 'move-to-top') action(id => {
            const targets = [...batchTargets(id)].reverse()
            if (targets.length <= 1) {
              const item = targets[0]
              if (!item) return
              const pages = userPages(editor.state.doc)
              if (pages[0] && pages[0].id !== item.id) editor.reorderPage(item.id, pages[0].id)
              return
            }
            editor.change('调整页面顺序', d => {
              for (const item of targets) {
                const visiblePages = userPages(d)
                const firstId = visiblePages[0]?.id
                if (!firstId || firstId === item.id) continue
                const at = d.pages.findIndex(page => page.id === item.id)
                if (at < 0) continue
                const [moved] = d.pages.splice(at, 1)
                const dest = d.pages.findIndex(page => page.id === firstId)
                d.pages.splice(dest >= 0 ? dest : 0, 0, moved)
              }
            })
          }, true)
          else action(id => {
            if (!valid(menu) || !canMutatePages()) return
            const targets = batchTargets(id)
            const deletePages = () => {
              if (targets.length > 1) removePagesAtomic(editor, targets.map(item => item.id))
              else if (targets.length === 1 && canDeletePage(editor.state.doc, targets[0].id)) editor.removePage(targets[0].id)
              if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => {
                const nextFocus = list.current?.querySelector<HTMLButtonElement>('button.page[aria-current="page"], button.page')
                  ?? pane.current?.querySelector<HTMLButtonElement>('button.pages-current')
                nextFocus?.focus({ preventScroll: true })
              })
            }
            deleteSketchPages(editor, targets.map(item => item.id), deletePages)
            return true
          }, true)
        }
        const canMoveUp = visible.some((page, index) => index > 0 && deleteTargets.has(page.id) && !deleteTargets.has(visible[index - 1].id))
        const canMoveDown = visible.some((page, index) => index < visible.length - 1 && deleteTargets.has(page.id) && !deleteTargets.has(visible[index + 1].id))
        return items.map(item => <button key={item} type="button" role="menuitem"
          data-page-menu-action={item} data-page-command={item}
          disabled={
            (item === 'rename' && (devLock || !canMutatePages() || menuTargets.length !== 1)) ||
            (item === 'duplicate' && (devLock || !canMutatePages())) ||
            (item === 'add-divider' && (devLock || !canMutatePages())) ||
            (item === 'export-page' && (pageDivider(target) || !(target.children.length > 0))) ||
            (item === 'move-up' && (devLock || !canMutatePages() || !canMoveUp)) ||
            (item === 'move-down' && (devLock || !canMutatePages() || !canMoveDown)) ||
            (item === 'move-to-top' && (devLock || !canMutatePages())) ||
            (item === 'delete' && (devLock || !canMutatePages() || real.every(page => deleteTargets.has(page.id))))
          } onClick={() => run(item)}>{label(item)}</button>)
      })()}
    </div>, document.body)}
  </section>
})
