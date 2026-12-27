import { memo, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { BookOpen, ChevronDown, ChevronLeft, ChevronRight, ChevronsDownUp, ChevronsUpDown, File, LayoutTemplate, Pencil, CirclePlus, X } from 'lucide-react'
import type { DesktopSession } from './desktop-session'
import { interfacePreference, useInterfacePreferences } from './interface-preference'
import type { Editor } from './engine'
import { useEditorReadOnly } from './editor-selectors'
import { shortcutTargetOwnsKeyboard } from './editor-shortcuts'
import { editableOwnsKeyboard, modalOwnsKeyboard } from './modal-keyboard'
import { paintRowOwnsKeyboard } from './paint-row-keyboard'
import { shortcutPlatform } from './shortcut-profiles'
import { commitPendingEdits } from './pending-edits'
import { DraftInput } from './DraftInput'
import { blankForLocale } from './model'
import { ActionContextMenu } from './ActionContextMenu'
import { deferBlurForEditableContextMenu } from './EditableContextMenuHost'
import { desktopBridge } from './desktop'
import { alignedTabScrollLeft } from './workspace-tab-scroll'
import { sketchDocumentType } from './sketch-document-settings'

const sketchOrders = new WeakMap<DesktopSession, string[]>()
const figmaOrders = new WeakMap<DesktopSession, string[]>()
const closedTabsBySession = new WeakMap<DesktopSession, { id: string; name: string }[]>()
const TAB_SELECTOR = '.workspace-tab'
type TabSpan = { left: number; width: number }
type WorkspaceTabKind = 'local' | 'library' | 'template'
type WorkspaceTabMetadata = { kind?: WorkspaceTabKind; folder?: string }
type WorkspaceTabsSession = DesktopSession & {
  tabDocumentKind?: (id: string) => WorkspaceTabKind | undefined
  tabDocumentMetadata?: (id: string) => WorkspaceTabMetadata | undefined
  tabFolderFor?: (id: string) => string | undefined
  workspaceFolderName?: () => string | undefined
}
function tabKindIcon(kind: WorkspaceTabKind) {
  return kind === 'library' ? BookOpen : kind === 'template' ? LayoutTemplate : File
}
type TabMetrics = {
  elements: HTMLElement[]
  widths: number[]
  spans: TabSpan[]
  total: number
  viewportWidth: number
  measured: boolean
}
function buildTabSpans(widths: readonly number[]): TabSpan[] {
  let left = 0
  return widths.map(width => {
    const span = { left, width }
    left += width
    return span
  })
}
function layoutScale(element?: HTMLElement | null) {
  if (typeof document === 'undefined') return 1
  const root = document.documentElement
  const declared = root?.getAttribute('data-interface-scale')
  const raw = root?.style.getPropertyValue('--workspace-ui-scale') || declared
  const parsed = Number(raw)
  if (Number.isFinite(parsed) && parsed > 0) return parsed
  if (element && typeof getComputedStyle === 'function') {
    const shell = element.closest<HTMLElement>('.editor-shell')
    if (shell) {
      const zoom = Number.parseFloat(getComputedStyle(shell).zoom)
      if (Number.isFinite(zoom) && zoom > 0) return zoom
    }
  }
  const preferenceScale = interfacePreference.getSnapshot().interfaceScale
  if (Number.isFinite(preferenceScale) && preferenceScale > 0) return preferenceScale
  return 1
}
/** Widths used by layout reads (`clientWidth`, `scrollLeft`, tail width) are in
 * unzoomed CSS layout pixels, while getBoundingClientRect is scaled by the
 * editor shell's CSS zoom. Prefer offsetWidth and only convert a rect fallback. */
function layoutWidth(element: HTMLElement, observedWidth?: number) {
  const width = element.offsetWidth
  if (Number.isFinite(width) && width > 0) return width
  const rectWidth = element.getBoundingClientRect().width
  if (Number.isFinite(rectWidth) && rectWidth > 0) return rectWidth / layoutScale(element)
  return typeof observedWidth === 'number' && Number.isFinite(observedWidth) && observedWidth > 0 ? observedWidth : 0
}
export const REOPEN_CLOSED_TAB_EVENT = 'futureox-reopen-closed-tab'
export function requestReopenClosedTab() {
  if (typeof window !== 'undefined') window.dispatchEvent(new window.CustomEvent(REOPEN_CLOSED_TAB_EVENT))
}
/** Record a successfully closed tab in the shared reopen history. A discarded
 * local draft was moved to the trash and can never be reopened. */
export function recordClosedWorkspaceTab(session: DesktopSession, tab: { id: string; name: string }) {
  const stack = closedTabsBySession.get(session) ?? []
  if (session.consumeDiscardedLocalDraft?.(tab.id)) {
    if (stack.some(item => item.id === tab.id)) closedTabsBySession.set(session, stack.filter(item => item.id !== tab.id))
    return 'discarded' as const
  }
  const next = [...stack.filter(item => item.id !== tab.id), { id: tab.id, name: tab.name }].slice(-20)
  closedTabsBySession.set(session, next)
  return 'recorded' as const
}

function revealSourceLabel(platform: ReturnType<typeof shortcutPlatform>, en: boolean) {
  if (platform === 'mac') return en ? 'Show source file in Finder' : '在访达中显示源文件'
  if (platform === 'windows') return en ? 'Show source file in File Explorer' : '在文件资源管理器中显示源文件'
  return en ? 'Show source file in File Manager' : '在文件管理器中显示源文件'
}

function revealWorkspaceLabel(platform: ReturnType<typeof shortcutPlatform>, en: boolean) {
  if (platform === 'mac') return en ? 'Show workspace folder in Finder' : '在访达中显示工作区目录'
  if (platform === 'windows') return en ? 'Show workspace folder in File Explorer' : '在文件资源管理器中显示工作区目录'
  return en ? 'Show workspace folder in File Manager' : '在文件管理器中显示工作区目录'
}

function revealWorkspaceError(platform: ReturnType<typeof shortcutPlatform>, en: boolean) {
  if (platform === 'mac') return en ? 'Could not show the workspace in Finder' : '无法在访达中显示工作副本'
  if (platform === 'windows') return en ? 'Could not show the workspace in File Explorer' : '无法在文件资源管理器中显示工作副本'
  return en ? 'Could not show the workspace in File Manager' : '无法在文件管理器中显示工作副本'
}

function revealSourceError(platform: ReturnType<typeof shortcutPlatform>, en: boolean) {
  if (platform === 'mac') return en ? 'Could not show the source file in Finder' : '无法在访达中显示源文件'
  if (platform === 'windows') return en ? 'Could not show the source file in File Explorer' : '无法在文件资源管理器中显示源文件'
  return en ? 'Could not show the source file in File Manager' : '无法在文件管理器中显示源文件'
}

export const WorkspaceTabs = memo(function WorkspaceTabs({ session, activeId, sidebar = false, editor, onOpenNewTab, newDocumentTab, onActivateDocument, homeSelected = false, titleBar = false }: {
  session: DesktopSession; activeId: string; sidebar?: boolean; editor?: Editor; onOpenNewTab?: () => void
  newDocumentTab?: { selected: boolean; select: () => void; close: () => void }
  onActivateDocument?: () => void
  homeSelected?: boolean
  titleBar?: boolean
}) {
  const tabs = useSyncExternalStore(session.subscribeTabs, session.tabsSnapshot)
  const editorReadOnly = useEditorReadOnly(editor)
  const subscribeEditorGuard = useMemo(
    () => (editor?.subscribe ? editor.subscribe : () => () => {}),
    [editor],
  )
  useSyncExternalStore(
    subscribeEditorGuard,
    () => (editor ? `${editor.state.busy ? 1 : 0}:${editor.interactionActive ? 1 : 0}` : ''),
    () => '',
  )
  const { locale } = useInterfacePreferences()
  const en = locale === 'en'
  const [busy, setBusy] = useState(false)
  const busyRef = useRef(false)
  const [expanded, setExpanded] = useState(true)
  const [compactOpen, setCompactOpen] = useState(false)
  const compactTrigger = useRef<HTMLButtonElement>(null)
  const compactMenu = useRef<HTMLDivElement>(null)
  const [menu, setMenu] = useState<{ id: string; x: number; y: number } | null>(null)
  const [overflow, setOverflow] = useState({ left: false, right: false })
  const tablistRef = useRef<HTMLDivElement>(null)
  const metrics = useRef<TabMetrics>({ elements: [], widths: [], spans: [], total: 0, viewportWidth: 0, measured: false })
  const frame = useRef<number | null>(null)
  const listId = useId()
  async function open(work: () => Promise<boolean>) {
    if (busyRef.current) return false
    busyRef.current = true
    setBusy(true)
    try { return await work() }
    finally { busyRef.current = false; setBusy(false) }
  }
  const [closedVersion, setClosedVersion] = useState(0)
  const closedTabs = closedTabsBySession.get(session) ?? []
  const closeTabWithHistory = async (tab: { id: string; name: string }) => {
    const ok = await session.closeWorkspaceTab(tab.id)
    if (ok) {
      recordClosedWorkspaceTab(session, tab)
      setClosedVersion(v => v + 1)
    }
    return ok
  }
  const reopenClosedTab = async () => {
    if (busyRef.current || !closedTabsBySession.get(session)?.length) return false
    const opened = await open(async () => {
      while (true) {
        const stack = closedTabsBySession.get(session)
        if (!stack?.length) return false
        const last = stack[stack.length - 1]
        // A queued BUSY retry can open the tab outside this loop; drop the
        // stale history entry and continue to the next closed document.
        if (session.tabsSnapshot().some(tab => tab.id === last.id)) {
          closedTabsBySession.set(session, stack.slice(0, -1))
          setClosedVersion(v => v + 1)
          continue
        }
        let success = false, failed = false
        try { success = await session.requestWorkspaceTab(last.id) } catch { failed = true }
        if (success) {
          closedTabsBySession.set(session, stack.slice(0, -1))
          setClosedVersion(v => v + 1)
          onActivateDocument?.()
          return true
        }
        // Busy/cancelled/validation failures and queued BUSY retries keep the
        // closed entry intact so a retry or later attempt can reopen it.
        if (session.status?.busy || session.hasPendingWorkspaceTab?.(last.id)) return false
        if (!failed && session.consumeUnavailableWorkspaceTab?.(last.id)) {
          closedTabsBySession.set(session, stack.slice(0, -1))
          setClosedVersion(v => v + 1)
          continue
        }
        return false
      }
    })
    return !!opened
  }
  useEffect(() => {
    const onReopen = () => { void reopenClosedTab() }
    window.addEventListener(REOPEN_CLOSED_TAB_EVENT, onReopen)
    return () => window.removeEventListener(REOPEN_CLOSED_TAB_EVENT, onReopen)
  }, [session, busy, closedVersion])
  useEffect(() => {
    if (!sidebar || expanded || !compactOpen) return
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null
      if (compactTrigger.current?.contains(target) || compactMenu.current?.contains(target)) return
      setCompactOpen(false)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing || event.keyCode === 229) return
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      setCompactOpen(false)
      compactTrigger.current?.focus({ preventScroll: true })
    }
    const onBlur = () => setCompactOpen(false)
    document.addEventListener('pointerdown', onPointerDown, true)
    window.addEventListener('keydown', onKeyDown, true)
    window.addEventListener('blur', onBlur)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true)
      window.removeEventListener('keydown', onKeyDown, true)
      window.removeEventListener('blur', onBlur)
    }
  }, [sidebar, expanded, compactOpen])
  useEffect(() => {
    if (expanded) setCompactOpen(false)
  }, [expanded])
  useLayoutEffect(() => {
    if (!compactOpen) return
    const selected = compactMenu.current?.querySelector<HTMLElement>('[role="option"][aria-selected="true"]')
      ?? compactMenu.current?.querySelector<HTMLElement>('[role="option"]')
    selected?.focus({ preventScroll: true })
  }, [compactOpen])
  const newDocument = () => void open(() => {
    const prefs = interfacePreference.getSnapshot()
    const blank = blankForLocale(prefs.locale, undefined, prefs.uiMode === 'sketch' ? prefs.sketchNewDocumentColorProfile : undefined)
    return typeof session.newDocument === 'function' ? session.newDocument(blank) : session.replace(blank)
  })
  const switchToTab = async (id: string) => {
    if (id === activeId) { void session.requestWorkspaceTab(id); onActivateDocument?.(); return true }
    const switched = await session.requestWorkspaceTab(id)
    if (switched) onActivateDocument?.()
    return switched
  }
  const activateDocument = (id: string) => {
    if (id === activeId) return switchToTab(id)
    return open(() => switchToTab(id))
  }
  const [renaming, rename] = useState<string>()
  const pendingRename = useRef<string | null>(null)
  useEffect(() => {
    if (pendingRename.current === activeId) {
      pendingRename.current = null
      if (editor && !editor.readOnly && !editor.state.busy && !editor.interactionActive && commitPendingEdits(editor)) rename(activeId)
      else rename(undefined)
      return
    }
    rename(undefined)
  }, [activeId, editor])
  useEffect(() => {
    if (!editorReadOnly) return
    pendingRename.current = null
    rename(undefined)
  }, [editorReadOnly])
  const drag = useRef<string | null>(null)
  // Each layout keeps its own order. Reordering the Sketch document list does not rearrange Figma's tab strip.
  const orders = sidebar ? sketchOrders : figmaOrders
  const [order, setOrder] = useState(() => orders.get(session) ?? [])
  const shown = useMemo(() => {
    if (!order.length) return tabs
    const rank = new Map(order.map((id, i) => [id, i]))
    return [...tabs].sort((a, b) => (rank.get(a.id) ?? order.length) - (rank.get(b.id) ?? order.length))
  }, [order, tabs])
  const currentShown = () => {
    const latest = session.tabsSnapshot()
    const currentOrder = orders.get(session) ?? []
    if (!currentOrder.length) return latest
    const rank = new Map(currentOrder.map((id, i) => [id, i]))
    return [...latest].sort((a, b) => (rank.get(a.id) ?? currentOrder.length) - (rank.get(b.id) ?? currentOrder.length))
  }
  const measureTabs = (list: HTMLDivElement) => {
    const elements = [...list.querySelectorAll<HTMLElement>(TAB_SELECTOR)]
    const widths = elements.map(tab => layoutWidth(tab))
    const spans = buildTabSpans(widths)
    const last = spans[spans.length - 1]
    const total = last ? last.left + last.width : 0
    const next: TabMetrics = { elements, widths, spans, total, viewportWidth: list.clientWidth, measured: true }
    metrics.current = next
    return next
  }
  const scheduleFrame = (work: () => void) => {
    if (typeof requestAnimationFrame !== 'function') { work(); return }
    if (frame.current !== null) cancelAnimationFrame(frame.current)
    frame.current = requestAnimationFrame(() => {
      frame.current = null
      work()
    })
  }
  // Reads are batched before any write. `forceMeasure` is only used for a
  // changed tab DOM order/count; scroll and ResizeObserver updates reuse the
  // cached widths and never call getBoundingClientRect over every tab.
  const applyLayout = (list: HTMLDivElement, reveal: boolean, forceMeasure: boolean) => {
    let current = metrics.current
    if (forceMeasure || !current.measured) current = measureTabs(list)
    const viewportWidth = current.viewportWidth > 0 ? current.viewportWidth : list.clientWidth
    const overflow = current.total > viewportWidth + 1
    const scrollLeft = list.scrollLeft
    const activeTab = reveal ? list.querySelector<HTMLElement>(`${TAB_SELECTOR}.active`) : null
    const activeIndex = activeTab ? current.elements.indexOf(activeTab) : -1
    const tail = list.querySelector<HTMLElement>('.workspace-tab-tail')
    const targetSpan = activeIndex >= 0 ? current.spans[activeIndex] : undefined
    const nextScroll = reveal && targetSpan
      ? alignedTabScrollLeft(scrollLeft, viewportWidth, current.spans, targetSpan)
      : scrollLeft
    // Write phase: no layout reads below this line.
    if (tail) tail.style.width = overflow && current.widths.length
      ? `${Math.max(0, viewportWidth - current.widths[current.widths.length - 1])}px`
      : '0px'
    if (reveal && viewportWidth > 0 && targetSpan) {
      if (nextScroll !== scrollLeft) list.scrollLeft = nextScroll
    } else if (reveal && activeTab) {
      activeTab.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
    }
    const next = {
      left: overflow && nextScroll > 1,
      right: overflow && nextScroll + viewportWidth < current.total - 1,
    }
    setOverflow(prev => (prev.left === next.left && prev.right === next.right ? prev : next))
  }
  const scrollTabIntoView = (element: HTMLElement | null) => {
    const list = tablistRef.current
    if (!list || !element) return
    if (sidebar) {
      element.scrollIntoView?.({ block: 'nearest' })
      return
    }
    if (!metrics.current.measured || !metrics.current.elements.includes(element))
      measureTabs(list)
    const current = metrics.current
    const index = current.elements.indexOf(element)
    const targetSpan = index >= 0 ? current.spans[index] : undefined
    const viewportWidth = current.viewportWidth > 0 ? current.viewportWidth : list.clientWidth
    if (viewportWidth > 0 && targetSpan) {
      // Align to a tab edge rather than scrolling by the raw overflow. The
      // container then starts on a tab boundary and cannot clip a label from
      // the left with no ellipsis (#2957).
      const next = alignedTabScrollLeft(list.scrollLeft, viewportWidth, current.spans, targetSpan)
      scheduleFrame(() => { list.scrollLeft = next })
    } else {
      element.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
    }
  }
  useLayoutEffect(() => {
    if (sidebar) return
    const list = tablistRef.current
    if (!list) return
    const currentElements = [...list.querySelectorAll<HTMLElement>(TAB_SELECTOR)]
    const cached = metrics.current
    const forceMeasure = !cached.measured || currentElements.length !== cached.elements.length ||
      currentElements.some((element, index) => element !== cached.elements[index])
    // Initial mount/reveal is a single read batch followed by writes; scroll and
    // resize updates are coalesced into rAF and reuse cached widths.
    applyLayout(list, true, forceMeasure)
    const onScroll = () => {
      scheduleFrame(() => {
        const metricsNow = metrics.current
        if (!metricsNow.measured) return
        const viewportWidth = metricsNow.viewportWidth > 0 ? metricsNow.viewportWidth : list.clientWidth
        const scrollLeft = list.scrollLeft
        const overflow = metricsNow.total > viewportWidth + 1
        const next = {
          left: overflow && scrollLeft > 1,
          right: overflow && scrollLeft + viewportWidth < metricsNow.total - 1,
        }
        setOverflow(prev => (prev.left === next.left && prev.right === next.right ? prev : next))
      })
    }
    list.addEventListener('scroll', onScroll, { passive: true })
    const ro = typeof ResizeObserver === 'function'
      ? new ResizeObserver(entries => {
          const current = metrics.current
          for (const entry of entries) {
            const target = entry.target as HTMLElement
            if (target === list) {
              const width = target.clientWidth > 0
                ? target.clientWidth
                : entry.borderBoxSize?.[0]?.inlineSize ?? entry.contentRect.width
              if (Number.isFinite(width) && width > 0) current.viewportWidth = width
            } else {
              const index = current.elements.indexOf(target)
              if (index < 0) continue
              const width = layoutWidth(target, entry.borderBoxSize?.[0]?.inlineSize ?? entry.contentRect.width)
              if (!Number.isFinite(width)) continue
              current.widths[index] = width
              current.spans = buildTabSpans(current.widths)
              const last = current.spans[current.spans.length - 1]
              current.total = last ? last.left + last.width : 0
            }
          }
          scheduleFrame(() => {
            if (list.isConnected) applyLayout(list, true, false)
          })
        })
      : null
    if (ro) {
      ro.observe(list)
      for (const element of metrics.current.elements) ro.observe(element)
    }
    return () => {
      list.removeEventListener('scroll', onScroll)
      ro?.disconnect()
      if (frame.current !== null) {
        cancelAnimationFrame(frame.current)
        frame.current = null
      }
    }
  }, [sidebar, activeId, newDocumentTab?.selected, shown])
  useEffect(() => {
    const switchDocument = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat || event.isComposing || event.keyCode === 229 ||
          busyRef.current || editor?.state.busy || editor?.interactionActive) return
      if (shortcutTargetOwnsKeyboard(event.target) &&
          (!editableOwnsKeyboard(event.target) || modalOwnsKeyboard(event.target) || paintRowOwnsKeyboard(event.target))) return
      const available = shown.filter(tab => tab.id === activeId || tab.persisted)
      if (event.key === 'Tab' && event.ctrlKey && !event.altKey && !event.metaKey) {
        // Include the visible new-design chooser, even with only one document.
        // Home itself is outside the cycle and enters it from the nearer end.
        const chooser = titleBar && !sidebar ? newDocumentTab : undefined
        const count = available.length + Number(!!chooser)
        const index = chooser?.selected ? available.length : available.findIndex(tab => tab.id === activeId)
        if (!count || (!homeSelected && (index < 0 || count < 2))) return
        event.preventDefault()
        const next = homeSelected ? (event.shiftKey ? count - 1 : 0)
          : (index + (event.shiftKey ? -1 : 1) + count) % count
        if (next === available.length) chooser?.select()
        else void activateDocument(available[next].id)
        return
      }
      const mac = shortcutPlatform() === 'mac'
      if (mac ? (!event.metaKey || event.ctrlKey) : (!event.ctrlKey || event.metaKey)) return
      if (event.shiftKey && !event.altKey && (event.code === 'KeyT' || event.key.toLowerCase() === 't')) {
        if ((closedTabsBySession.get(session)?.length ?? 0) > 0) {
          event.preventDefault()
          void reopenClosedTab()
        }
        return
      }
      // The document sidebar has no horizontal tab strip, so bracket-digit and
      // number chords stay disabled; reopening a closed document still works.
      if (sidebar) return
      if (event.shiftKey && !event.altKey &&
          (event.code === 'BracketLeft' || event.code === 'BracketRight' || event.key === '{' || event.key === '}')) {
        const index = available.findIndex(tab => tab.id === activeId)
        if (index < 0 || available.length < 2) return
        event.preventDefault()
        const step = (event.code === 'BracketLeft' || event.key === '{') ? -1 : 1
        void activateDocument(available[(index + step + available.length) % available.length].id)
        return
      }
      if (event.shiftKey || event.altKey) return
      const digit = /^Digit([1-9])$/.exec(event.code)
      if (!digit) return
      const index = Number(digit[1]) - 1
      if (index >= available.length) return
      event.preventDefault()
      void activateDocument(available[index].id)
    }
    window.addEventListener('keydown', switchDocument)
    return () => window.removeEventListener('keydown', switchDocument)
  }, [activeId, busy, editor, session, shown, sidebar, homeSelected, newDocumentTab, titleBar, onActivateDocument])
  const newLabel = en ? (sidebar ? 'New document' : 'New document tab') : (sidebar ? '新建文档' : '新建文档标签')
  const tabLabel = onOpenNewTab ? (en ? 'Open new tab' : '打开新标签页') : newLabel
  const chooserLabel = en ? 'New design' : '新建设计'
  const closeChooserLabel = en ? 'Close new design tab' : '关闭新建设计标签'
  const docsLabel = en ? 'Documents' : '文档'
  const disclosureLabel = en ? (expanded ? 'Hide Document List' : 'Show Document List') : (expanded ? '隐藏文档列表' : '显示文档列表')
  const menuTab = menu ? shown.find(tab => tab.id === menu.id) : undefined
  const menuTabIndex = menuTab ? shown.findIndex(tab => tab.id === menuTab.id) : -1
  // Only documents opened from a disk file this session expose source actions.
  const menuSource = menuTab ? session.sourceNameFor?.(menuTab.id) : undefined
  function beginRename(id: string) {
    setMenu(null)
    if (!editor || editor.readOnly || busyRef.current || editor.state.busy || editor.interactionActive || !commitPendingEdits(editor)) return
    if (id === activeId) { rename(id); return }
    pendingRename.current = id
    void activateDocument(id).then(ok => { if (!ok) pendingRename.current = null })
  }
  async function closeOtherTabs(id: string) {
    setMenu(null)
    if (busyRef.current) return
    await open(async () => {
      if (id !== activeId) {
        const switched = await switchToTab(id)
        if (!switched) return false
      }
      const others = session.tabsSnapshot().filter(tab => tab.id !== id)
      for (const tab of others) {
        if (!await closeTabWithHistory(tab)) break
      }
      return true
    })
  }
  async function closeTabsToRight(id: string) {
    setMenu(null)
    if (busyRef.current) return
    await open(async () => {
      let ordered = currentShown()
      let index = ordered.findIndex(tab => tab.id === id)
      if (index < 0 || index >= ordered.length - 1) return false
      let toClose = ordered.slice(index + 1)
      if (!toClose.length) return false
      if (toClose.some(tab => tab.id === activeId)) {
        const switched = await switchToTab(id)
        if (!switched) return false
        ordered = currentShown()
        index = ordered.findIndex(tab => tab.id === id)
        if (index < 0 || index >= ordered.length - 1) return false
        toClose = ordered.slice(index + 1)
      }
      for (const tab of toClose) {
        if (!await closeTabWithHistory(tab)) break
      }
      return true
    })
  }
  async function closeAllTabs() {
    setMenu(null)
    if (busyRef.current) return
    await open(async () => {
      // Close every open tab, including the right-clicked one. A real session
      // falls back to a fresh blank document after the final tab closes.
      for (const tab of session.tabsSnapshot()) {
        if (!await closeTabWithHistory(tab)) break
      }
      return true
    })
  }
  async function duplicateTab(id: string) {
    setMenu(null)
    if (!editor || busyRef.current || editor.state.busy || editor.interactionActive) return
    await open(async () => {
      if (id !== activeId) {
        pendingRename.current = null
        const switched = await switchToTab(id)
        if (!switched) return false
      }
      return session.duplicateDocument()
    })
  }
  async function revealWorkspace() {
    setMenu(null)
    const reveal = desktopBridge()?.workspace?.reveal
    if (!reveal) return
    const result = await reveal()
    if (result.status === 'error') editor?.notify(revealWorkspaceError(shortcutPlatform(), en))
  }
  async function revealSource(id: string) {
    setMenu(null)
    const revealed = await open(() => session.revealSource(id))
    if (revealed === false) editor?.notify(revealSourceError(shortcutPlatform(), en))
  }
  async function revertToSaved(id: string) {
    setMenu(null)
    if (busyRef.current || editor?.readOnly || editor?.state.busy || editor?.interactionActive) return
    await open(async () => {
      if (id !== activeId) {
        const switched = await switchToTab(id)
        if (!switched) return false
      }
      if (editor?.readOnly || editor?.state.busy || editor?.interactionActive) return false
      return session.revert()
    })
  }
  const sessionMeta = session as WorkspaceTabsSession
  const tabMetadata = (tab: { id: string; name: string }): { kind: WorkspaceTabKind; folder?: string; dirty: boolean } => {
    const raw = sessionMeta.tabDocumentMetadata?.(tab.id)
    const rawTab = tab as typeof tab & { kind?: string; documentType?: string; folder?: string }
    const active = tab.id === activeId && editor
    const activeType = active ? sketchDocumentType(editor.state.doc) : undefined
    const candidate = raw?.kind ?? sessionMeta.tabDocumentKind?.(tab.id) ?? rawTab.kind ??
      (rawTab.documentType === 'library' || rawTab.documentType === 'template' ? rawTab.documentType : undefined) ??
      (activeType === 'library' ? 'library' : activeType === 'template' ? 'template' : 'local')
    const kind: WorkspaceTabKind = candidate === 'library' || candidate === 'template' ? candidate : 'local'
    const sourceName = session.sourceNameFor?.(tab.id)
    const sourceFolder = sourceName && /[\\/]/.test(sourceName)
      ? sourceName.slice(0, Math.max(sourceName.lastIndexOf('/'), sourceName.lastIndexOf('\\'))).split(/[\\/]/).filter(Boolean).at(-1)
      : undefined
    const folder = raw?.folder ?? rawTab.folder ?? sessionMeta.tabFolderFor?.(tab.id) ??
      sourceFolder ?? (sourceName ? (en ? 'Local files' : '本地文件') : undefined) ??
      (session.supportsWorkspace ? (sessionMeta.workspaceFolderName?.() ?? (en ? 'Local workspace' : '本地工作区')) : undefined)
    const known = shown.find(item => item.id === tab.id)
    return { kind, folder, dirty: !!known?.dirty }
  }
  const tabTooltip = (tab: { id: string; name: string }, dirty: boolean) => {
    const base = dirty ? `${tab.name} (${en ? 'unsaved changes' : '有未保存更改'})` : tab.name
    const folder = tabMetadata(tab).folder
    return folder ? `${base} · ${folder}` : base
  }
  const activeCompactTab = shown.find(tab => tab.id === activeId)
  const activeCompactMeta = activeCompactTab ? tabMetadata(activeCompactTab) : undefined
  return <nav className={sidebar ? 'workspace-tabs sketch-document-list' : 'workspace-tabs'}
    data-workspace-tabs data-document-chooser-strip={newDocumentTab?.selected || undefined}
    aria-label={sidebar ? docsLabel : en ? 'Design document tabs' : '设计文档标签'}>
    {sidebar && <div className="sketch-documents-header">
      <button type="button" aria-label={disclosureLabel} title={disclosureLabel} aria-expanded={expanded} aria-controls={listId}
        onClick={() => setExpanded(value => !value)}>{docsLabel}{expanded ? <ChevronsDownUp size={15} /> : <ChevronsUpDown size={15} />}</button>
      <button type="button" title={newLabel} aria-label={newLabel} disabled={busy} onClick={newDocument}><CirclePlus size={16} /></button>
    </div>}
    {sidebar && !expanded && <div className="sketch-documents-compact" data-testid="sketch-documents-compact">
      <button ref={compactTrigger} type="button" role="combobox" className="sketch-document-compact-trigger"
        aria-label={docsLabel} aria-haspopup="listbox" aria-expanded={compactOpen}
        title={activeCompactTab ? tabTooltip(activeCompactTab, !!activeCompactTab.dirty) : undefined}
        onClick={() => setCompactOpen(value => !value)}
        onKeyDown={event => {
          if (event.nativeEvent.isComposing || event.keyCode === 229) return
          if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp' && event.key !== 'Enter' && event.key !== ' ') return
          event.preventDefault(); event.stopPropagation()
          setCompactOpen(true)
        }}>
        {(() => { const Icon = tabKindIcon(activeCompactMeta?.kind ?? 'local'); return <Icon size={13} aria-hidden="true" data-document-kind={activeCompactMeta?.kind ?? 'local'} /> })()}
        <span>{activeCompactTab?.name ?? chooserLabel}</span>
        <ChevronDown size={12} aria-hidden="true" />
      </button>
      {compactOpen && <div ref={compactMenu} className="sketch-document-compact-menu" role="listbox" aria-label={docsLabel}
        onKeyDown={event => {
          if (event.nativeEvent.isComposing || event.keyCode === 229) return
          if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp' && event.key !== 'Home' && event.key !== 'End') return
          const options = [...(compactMenu.current?.querySelectorAll<HTMLElement>('[role="option"]:not(:disabled)') ?? [])]
          if (!options.length) return
          event.preventDefault(); event.stopPropagation()
          const at = options.indexOf(document.activeElement as HTMLElement)
          const next = event.key === 'Home' ? 0 : event.key === 'End' ? options.length - 1
            : (at + (event.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length
          options[next]?.focus({ preventScroll: true })
        }}>
        {shown.map(tab => {
          const meta = tabMetadata(tab)
          const Icon = tabKindIcon(meta.kind)
          const selected = tab.id === activeId
          const dirty = !!tab.dirty
          return <button type="button" key={tab.id} role="option" aria-selected={selected}
            className={selected ? 'selected' : undefined} data-document-id={tab.id} data-document-kind={meta.kind}
            data-tab-folder={meta.folder} title={tabTooltip(tab, dirty)}
            onClick={() => { setCompactOpen(false); void activateDocument(tab.id) }}
            onKeyDown={event => {
              if (event.key !== 'Enter' && event.key !== ' ') return
              event.preventDefault(); event.stopPropagation()
              setCompactOpen(false); void activateDocument(tab.id)
            }}>
            <Icon size={13} aria-hidden="true" />
            <span>{tab.name}</span>
            {dirty && <Pencil className="workspace-tab-dirty" size={11} data-tab-dirty="true" aria-hidden="true" />}
          </button>
        })}
        {newDocumentTab && <button type="button" role="option" aria-selected={newDocumentTab.selected}
          onClick={() => { setCompactOpen(false); newDocumentTab.select() }}>
          <CirclePlus size={13} aria-hidden="true" /><span>{chooserLabel}</span>
        </button>}
      </div>}
    </div>}
    {!sidebar && (overflow.left || overflow.right) && (
      <button
        type="button"
        className="workspace-tab-scroll"
        aria-label={en ? 'Scroll tabs left' : '向左滚动标签'}
        disabled={!overflow.left}
        onClick={() => { tablistRef.current?.scrollBy?.({ left: -140, behavior: 'smooth' }) }}
      >
        <ChevronLeft size={13} aria-hidden="true" />
      </button>
    )}
    <div ref={tablistRef} role="tablist" id={listId} aria-label={sidebar ? docsLabel : undefined} aria-orientation={sidebar ? 'vertical' : 'horizontal'}
      onKeyDown={event => {
        const navKeys = sidebar
          ? ['ArrowUp', 'ArrowDown', 'Home', 'End']
          : ['ArrowLeft', 'ArrowRight', 'Home', 'End']
        if (!navKeys.includes(event.key) ||
            !(event.target instanceof HTMLButtonElement) || event.target.getAttribute('role') !== 'tab') return
        const enabled = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]:not(:disabled)'))
        const at = enabled.indexOf(event.target)
        if (at < 0) return
        event.preventDefault()
        event.stopPropagation()
        const forwardKey = sidebar ? 'ArrowDown' : 'ArrowRight'
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? enabled.length - 1 :
          (at + (event.key === forwardKey ? 1 : -1) + enabled.length) % enabled.length
        const targetBtn = enabled[next]
        targetBtn?.focus()
        scrollTabIntoView(targetBtn?.closest<HTMLElement>('.workspace-tab') ?? targetBtn ?? null)
      }}
      hidden={sidebar && !expanded}>
      {shown.map(tab => {
        const selected = tab.id === activeId && !newDocumentTab?.selected && !homeSelected
        const canRename = selected && !!editor && !editorReadOnly && !editor.readOnly && !editor.state.busy && !editor.interactionActive && !busy
        const meta = tabMetadata(tab)
        const TabKindIcon = tabKindIcon(meta.kind)
        return <div key={tab.id} className={selected ? 'workspace-tab active' : 'workspace-tab'}
          data-dirty={tab.dirty ? 'true' : undefined}
          draggable={!renaming || undefined}
          onContextMenu={event => {
            // Let the shared editable text menu own right-clicks inside inline rename.
            if ((event.target as Element | null)?.closest?.('.sketch-document-rename input')) return
            event.preventDefault()
            event.stopPropagation()
            const rect = event.currentTarget.getBoundingClientRect()
            const x = event.clientX || rect.left
            const y = event.clientY || rect.bottom
            setMenu({ id: tab.id, x, y })
          }}
          onKeyDown={event => {
            if (event.repeat || event.nativeEvent.isComposing || event.keyCode === 229) return
            if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return
            event.preventDefault()
            event.stopPropagation()
            const rect = event.currentTarget.getBoundingClientRect()
            setMenu({ id: tab.id, x: rect.left, y: rect.bottom })
          }}
          onAuxClick={event => {
            if (event.button !== 1 || busyRef.current) return
            event.preventDefault()
            event.stopPropagation()
            void open(() => closeTabWithHistory(tab))
          }}
          onDragStart={event => {
            drag.current = tab.id
            event.dataTransfer.setData('application/x-futureox-document-tab', tab.id)
            event.dataTransfer.effectAllowed = 'move'
          }}
          onDragOver={event => { if (drag.current) event.preventDefault() }}
          onDragEnd={() => { drag.current = null }}
          onDrop={event => {
            const id = drag.current
            if (!id || id === tab.id || !shown.some(item => item.id === id)) return
            event.preventDefault(); drag.current = null
            const rect = event.currentTarget.getBoundingClientRect()
            const after = sidebar ? event.clientY >= rect.top + rect.height / 2 : event.clientX >= rect.left + rect.width / 2
            const ids = shown.map(item => item.id).filter(item => item !== id)
            ids.splice(ids.indexOf(tab.id) + Number(after), 0, id)
            orders.set(session, ids)
            setOrder(ids)
          }}>
          {editor && !editorReadOnly && !editor.readOnly && selected && renaming === tab.id
            ? <span className="sketch-document-rename"
                onBlur={(event) => {
                  const finishRename = () => { if (commitPendingEdits(editor)) rename(undefined) }
                  if (deferBlurForEditableContextMenu(event, finishRename)) return
                  finishRename()
                }}
                onKeyDown={event => {
                  if (event.key === 'Escape' && event.defaultPrevented && !event.nativeEvent.isComposing) {
                    event.stopPropagation(); rename(undefined)
                  }
                }}>
                <DraftInput editor={editor} autoFocus revertOnInvalid onFocus={event => event.currentTarget.select()}
                  aria-label={en ? 'Document name' : '文档名称'} value={editor.state.doc.name} maxLength={200}
                  normalize={value => value.trim().replace(/[\u0000-\u001f\u007f]/g, '')}
                  validate={value => { const name = value.trim(); return !!name && Array.from(name).length <= 200 && !/[\u0000-\u001f\u007f]/.test(name) && editor.state.doc.id === tab.id }}
                  onCommit={name => { const result = editor.change('重命名文档', draft => { draft.name = name }); if (result?.status === 'rejected') editor.notify(result.message) }} />
              </span>
            : <button type="button" role="tab" aria-selected={selected} disabled={busy || (!tab.persisted && tab.id !== activeId)}
            tabIndex={sidebar && tab.id !== activeId ? -1 : undefined}
            data-document-kind={sidebar ? meta.kind : undefined}
            data-tab-folder={sidebar ? meta.folder : undefined}
            title={sidebar || titleBar ? tabTooltip(tab, !!tab.dirty) : tab.dirty ? `${tab.name} (${en ? 'unsaved changes' : '有未保存更改'})` : tab.name}
            onClick={() => void activateDocument(tab.id)}
            onDoubleClick={canRename ? () => beginRename(tab.id) : undefined}>
            {(sidebar || titleBar) && <TabKindIcon size={13} aria-hidden="true" data-document-kind={meta.kind} />}
            {tab.dirty && <Pencil className="workspace-tab-dirty" size={11} data-tab-dirty="true" aria-hidden="true" />}
            <span>{tab.name}</span>
          </button>}
          <button type="button" className="workspace-tab-close" aria-label={en ? `Close ${tab.name}` : `关闭文档 ${tab.name}`}
            disabled={busy} onClick={() => void open(() => closeTabWithHistory(tab))}>{sidebar || titleBar ? <X size={13} /> : '×'}</button>
        </div>
      })}
      {newDocumentTab && <div className={newDocumentTab.selected ? 'workspace-tab active' : 'workspace-tab'}>
        <button type="button" role="tab" aria-selected={newDocumentTab.selected} disabled={busy}
          onClick={newDocumentTab.select}>{chooserLabel}</button>
        <button type="button" className="workspace-tab-close" aria-label={closeChooserLabel}
          disabled={busy} onClick={newDocumentTab.close}>×</button>
      </div>}
      {!sidebar && <span className="workspace-tab-tail" aria-hidden="true" />}
    </div>
    {!sidebar && (overflow.left || overflow.right) && (
      <button
        type="button"
        className="workspace-tab-scroll"
        aria-label={en ? 'Scroll tabs right' : '向右滚动标签'}
        disabled={!overflow.right}
        onClick={() => { tablistRef.current?.scrollBy?.({ left: 140, behavior: 'smooth' }) }}
      >
        <ChevronRight size={13} aria-hidden="true" />
      </button>
    )}
    {!sidebar && <button type="button" className="workspace-tab-new" aria-label={tabLabel} title={tabLabel}
      disabled={busy} onClick={onOpenNewTab ?? newDocument}>＋</button>}
    {menu && menuTab && <ActionContextMenu className="document-tab-menu" point={{ x: menu.x, y: menu.y }}
      label={en ? 'Document tab' : '文档标签'} onClose={() => setMenu(null)}>
      <button type="button" role="menuitem" data-menu-command="close-tab" disabled={busy}
        onClick={() => { setMenu(null); void open(() => closeTabWithHistory(menuTab)) }}>{en ? 'Close' : '关闭'}</button>
      <button type="button" role="menuitem" data-menu-command="close-other-tabs" disabled={busy || shown.length < 2}
        onClick={() => void closeOtherTabs(menuTab.id)}>{sidebar ? (en ? 'Close other documents' : '关闭其他文档') : (en ? 'Close other tabs' : '关闭其他标签')}</button>
      <button type="button" role="menuitem" data-menu-command="close-tabs-to-right"
        disabled={busy || menuTabIndex < 0 || menuTabIndex >= shown.length - 1}
        onClick={() => void closeTabsToRight(menuTab.id)}>
        {sidebar ? (en ? 'Close documents below' : '关闭下方文档') : (en ? 'Close tabs to the right' : '关闭右侧标签')}
      </button>
      <button type="button" role="menuitem" data-menu-command="close-all-tabs" disabled={busy || shown.length < 1}
        onClick={() => void closeAllTabs()}>{sidebar ? (en ? 'Close all documents' : '关闭全部文档') : (en ? 'Close all tabs' : '关闭全部标签')}</button>
      {closedTabs.length > 0 && <button type="button" role="menuitem" data-menu-command="reopen-closed-tab" disabled={busy}
        onClick={() => { setMenu(null); void reopenClosedTab() }}>{en ? 'Reopen closed tab' : '重新打开已关闭标签页'}</button>}
      <button type="button" role="menuitem" data-menu-command="rename-tab"
        disabled={!editor || editorReadOnly || editor.readOnly || busy || editor.state.busy || editor.interactionActive}
        onClick={() => beginRename(menuTab.id)}>{en ? 'Rename' : '重命名'}</button>
      <button type="button" role="menuitem" data-menu-command="duplicate-document"
        disabled={!editor || busy || editor.state.busy || editor.interactionActive}
        onClick={() => void duplicateTab(menuTab.id)}>{en ? 'Duplicate document' : '复制文档'}</button>
      {menuSource && <button type="button" role="menuitem" data-menu-command="revert-source"
        disabled={busy || editorReadOnly || !!editor?.readOnly || !!editor?.state.busy || !!editor?.interactionActive}
        onClick={() => void revertToSaved(menuTab.id)}>{en ? 'Revert to Saved' : '恢复到上次保存的版本'}</button>}
      {menuSource && <button type="button" role="menuitem" data-menu-command="reveal-source" disabled={busy}
        onClick={() => void revealSource(menuTab.id)}>{revealSourceLabel(shortcutPlatform(), en)}</button>}
      <button type="button" role="menuitem" data-menu-command="reveal-workspace" disabled={!desktopBridge()?.workspace?.reveal}
        onClick={() => void revealWorkspace()}>{revealWorkspaceLabel(shortcutPlatform(), en)}</button>
    </ActionContextMenu>}
  </nav>
})
