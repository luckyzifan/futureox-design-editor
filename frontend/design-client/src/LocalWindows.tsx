import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { AppWindow } from 'lucide-react'
import { AnchoredMenu } from './anchored-menu'
import type { Editor } from './engine'
import type { DesktopSession } from './desktop-session'
import { desktopBridge, type WorkspaceDocument } from './desktop'
import { localLinkStatus, localWindowTitle, stripInternalErrorPrefix, useProfessionalDialogText } from './professional-dialog-messages'

function cleanCaughtError(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error)
  return stripInternalErrorPrefix(raw)
}

const PERSISTENT_STORAGE_FAILURE_CODES = new Set(['STORAGE_ERROR', 'WORKSPACE_UNAVAILABLE', 'BACKEND_UNAVAILABLE', 'NOT_FOUND'])
const BACKGROUND_CIRCUIT_THRESHOLD = 5
const PERSISTENT_CIRCUIT_THRESHOLD = 6

export function useLocalWindows(editor: Editor, session: DesktopSession | undefined, ready: boolean) {
  const [windowCount, setWindowCount] = useState(1),
    [error, setError] = useState(''),
    [multiWindowActive, setMultiWindowActive] = useState(false)
  const retryRef = useRef<(() => void) | null>(null)
  useEffect(() => {
    const bridge = desktopBridge()?.live
    if (!ready || !session || !bridge) return
    let stopped = false,
      timer: ReturnType<typeof setTimeout> | undefined,
      viewHash = '',
      heads: WorkspaceDocument[] = [],
      inFlight: Promise<void> | null = null,
      inFlightView: { documentId: string; pageId: string } | null = null,
      rerun = false,
      consecutiveFailures = 0,
      persistentStorageFailures = 0,
      circuitOpen = false,
      lastDocId = editor.state.doc.id,
      lastPageId = editor.state.page
    const tick = async () => {
      // Editor.state can mutate in place, including an A -> B -> A reopen.
      const id = editor.state.doc.id, generation = editor.sessionGeneration
      let lease = session.workspaceLeaseVersion
      const current = () => !stopped && editor.state.doc.id === id &&
        editor.sessionGeneration === generation && session.workspaceLeaseVersion === lease
      try {
        const s = editor.state,
          canvas = document.querySelector<HTMLElement>('[data-testid="canvas"]'),
          presented = document.querySelector<HTMLElement>('.kernel-presentation')
        inFlightView = { documentId: s.doc.id, pageId: s.page }
        let camera = presented
          ? {
              x: Number(presented.dataset.cameraX),
              y: Number(presented.dataset.cameraY),
              zoom: Number(presented.dataset.cameraZoom),
            }
          : s.view
        if (![camera.x, camera.y, camera.zoom].every(Number.isFinite) || camera.zoom <= 0) camera = s.view
        const width = canvas?.clientWidth || 1000,
          height = canvas?.clientHeight || 800
        const view: [number, number, number] = [
          (width / 2 - camera.x) / camera.zoom,
          (height / 2 - camera.y) / camera.zoom,
          camera.zoom,
        ]
        const result = await bridge.observe({
          documentId: s.doc.id,
          pageId: s.page,
          view,
          cursor: null,
          selection: [],
          viewHash,
        })
        if (!current()) return
        if (result.status !== 'ok') {
          const failure = Object.assign(
            new Error(result.status === 'cancelled' ? '本机联动已取消' : result.message),
            result.status === 'error' ? { code: result.code } : undefined,
          )
          throw failure
        }
        viewHash = result.viewHash
        if (result.documents) heads = result.documents
        const peerCount = Array.isArray(result.peers) ? result.peers.length : 0
        setWindowCount(peerCount + 1)
        if (typeof result.writable === 'boolean') {
          session.noteWorkspaceLease(result.writable)
          lease = session.workspaceLeaseVersion
        }
        setMultiWindowActive(peerCount > 0)
        setError('')
        consecutiveFailures = 0
        persistentStorageFailures = 0
        circuitOpen = false
        const head = heads.find((d) => d.id === editor.state.doc.id)
        if (head) await session.refreshLocalHead(head.id, head.revision)
      } catch (e) {
        if (current()) {
          consecutiveFailures = Math.min(consecutiveFailures + 1, 8)
          const code = typeof (e as { code?: unknown } | null)?.code === 'string'
            ? (e as { code: string }).code : ''
          if (PERSISTENT_STORAGE_FAILURE_CODES.has(code)) {
            persistentStorageFailures = Math.min(persistentStorageFailures + 1, 8)
          } else {
            persistentStorageFailures = 0
          }
          setError(cleanCaughtError(e))
          viewHash = ''
        }
      }
    }
    const isWindowUnfocused = () => document.visibilityState === 'hidden' || !document.hasFocus()
    const shouldPausePolling = () => {
      if (persistentStorageFailures >= PERSISTENT_CIRCUIT_THRESHOLD) return true
      if (consecutiveFailures >= BACKGROUND_CIRCUIT_THRESHOLD && isWindowUnfocused()) return true
      return false
    }
    const triggerSync = (force = false): Promise<void> => {
      if (stopped) return Promise.resolve()
      clearTimeout(timer)
      timer = undefined
      const currentDocId = editor.state.doc.id
      const currentPageId = editor.state.page
      if (inFlight) {
        if (!force && inFlightView?.documentId === currentDocId && inFlightView?.pageId === currentPageId) {
          return inFlight
        }
        rerun = true
        return inFlight.then(() => {
          if (stopped) return
          return triggerSync(false)
        })
      }
      const run = tick().finally(() => {
        inFlight = null
        inFlightView = null
        if (stopped) return
        if (rerun) {
          rerun = false
          void triggerSync(false)
        } else if (shouldPausePolling()) {
          circuitOpen = true
        } else {
          const baseDelayMs = document.hasFocus() ? 1000 : 3000
          const delayMs = consecutiveFailures > 0
            ? Math.min(30_000, 3000 * (2 ** (consecutiveFailures - 1)))
            : baseDelayMs
          timer = setTimeout(() => void triggerSync(false), delayMs)
        }
      })
      inFlight = run
      return run
    }
    const resumeFromCircuit = () => {
      if (stopped || !circuitOpen) return
      circuitOpen = false
      consecutiveFailures = 0
      persistentStorageFailures = 0
      void triggerSync(false)
    }
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible' && document.hasFocus()) resumeFromCircuit()
    }
    retryRef.current = resumeFromCircuit
    window.addEventListener('focus', resumeFromCircuit)
    document.addEventListener('visibilitychange', onVisibilityChange)
    const unsubscribeEditor = editor.subscribe(() => {
      const nextDocId = editor.state.doc.id
      const nextPageId = editor.state.page
      if (nextDocId === lastDocId && nextPageId === lastPageId) return
      lastDocId = nextDocId
      lastPageId = nextPageId
      circuitOpen = false
      consecutiveFailures = 0
      persistentStorageFailures = 0
      void triggerSync(false)
    })
    void triggerSync(false)
    return () => {
      stopped = true
      retryRef.current = null
      window.removeEventListener('focus', resumeFromCircuit)
      document.removeEventListener('visibilitychange', onVisibilityChange)
      unsubscribeEditor()
      clearTimeout(timer)
    }
  }, [editor, session, ready])
  return {
    windowCount,
    error,
    multiWindowActive: multiWindowActive || windowCount > 1,
    retry: () => { retryRef.current?.() },
  }
}

export function LocalWindowControl({
  editor,
  session,
  live,
}: {
  editor: Editor
  session: DesktopSession
  live: Omit<ReturnType<typeof useLocalWindows>, 'retry'> & { retry?: () => void }
}) {
  const { locale, tr } = useProfessionalDialogText()
  const [open, setOpen] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('')
  const trigger = useRef<HTMLButtonElement>(null)
  const mountedRef = useRef(true)
  const busyRef = useRef(busy)
  busyRef.current = busy
  const bridge = desktopBridge()?.live
  useEffect(() => {
    mountedRef.current = true
    return () => { mountedRef.current = false }
  }, [])
  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: PointerEvent) => {
      if (busyRef.current) return
      const target = event.target
      if (!(target instanceof Element)) return
      if (trigger.current?.contains(target) || target.closest('.local-window-popover')) return
      setOpen(false)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.repeat || event.isComposing || event.keyCode === 229 || document.querySelector('[aria-modal="true"]')) return
      event.preventDefault()
      event.stopPropagation()
      if (busyRef.current) return
      setOpen(false)
      trigger.current?.focus({ preventScroll: true })
    }
    const parentDetails = trigger.current?.closest('details')
    const onDetailsToggle = () => {
      if (!busyRef.current && parentDetails && !parentDetails.open) setOpen(false)
    }
    parentDetails?.addEventListener('toggle', onDetailsToggle)
    document.addEventListener('pointerdown', onPointerDown, true)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      parentDetails?.removeEventListener('toggle', onDetailsToggle)
      document.removeEventListener('pointerdown', onPointerDown, true)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [open])
  if (!bridge) return null
  async function newWindow() {
    const liveBridge = bridge
    if (!liveBridge || session.canOpenWindow === false || editor.interactionActive || busyRef.current) return
    busyRef.current = true
    setBusy(true)
    setError('')
    try {
      if (!(await session.save())) return
      if (!mountedRef.current) return
      const id = editor.state.doc.id
      const source = session.workspaceSourceForTransfer?.(id)
      const result = await liveBridge.openWindow({ id, ...(source ? { source } : {}) })
      if (!mountedRef.current) return
      if (result.status !== 'ok') throw new Error(result.status === 'cancelled' ? '已取消' : result.message)
      setOpen(false)
      const parentDetails = trigger.current?.closest('details')
      if (parentDetails) parentDetails.open = false
    } catch (e) {
      if (mountedRef.current) setError(cleanCaughtError(e))
    } finally {
      busyRef.current = false
      if (mountedRef.current) setBusy(false)
    }
  }
  const focusPopoverItem = (which: 'first' | 'last') => {
    const popover = document.querySelector<HTMLElement>('.local-window-popover')
    if (!popover) return
    const buttons = [...popover.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')]
    if (!buttons.length) return
    ;(which === 'first' ? buttons[0] : buttons[buttons.length - 1])?.focus({ preventScroll: true })
  }
  const onPopoverKeyDown: React.KeyboardEventHandler<HTMLDivElement> = (event) => {
    if (event.defaultPrevented || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      if (busyRef.current) return
      setOpen(false)
      trigger.current?.focus({ preventScroll: true })
      return
    }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return
    const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')]
    if (!buttons.length) return
    event.preventDefault()
    event.stopPropagation()
    const active = document.activeElement as HTMLButtonElement | null
    const idx = active ? buttons.indexOf(active) : -1
    const next = event.key === 'Home' ? 0
      : event.key === 'End' ? buttons.length - 1
      : idx < 0
        ? (event.key === 'ArrowDown' ? 0 : buttons.length - 1)
        : (idx + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length
    buttons[next]?.focus({ preventScroll: true })
  }
  const rawAlert = error || (live.multiWindowActive ? live.error : '')
  const alertText = rawAlert ? localLinkStatus(rawAlert, locale) : ''
  return (
    <div className="local-window-control" data-local-peers={Math.max(0, live.windowCount - 1)}>
      <button
        ref={trigger}
        type="button"
        aria-label={tr('本机窗口')}
        title={localWindowTitle(live.windowCount, locale)}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={event => {
          event.stopPropagation()
          if (busy) return
          live.retry?.()
          setOpen(v => !v)
        }}
        onKeyDown={event => {
          if (!open || event.defaultPrevented || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
          if (event.key === 'Escape') {
            event.preventDefault()
            event.stopPropagation()
            if (busy) return
            setOpen(false)
            return
          }
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault()
            event.stopPropagation()
            focusPopoverItem(event.key === 'ArrowDown' ? 'first' : 'last')
          }
        }}
      >
        {/* AppWindow reads as a local window; Users suggested multi-user presence (#4731). */}
        <AppWindow size={16} aria-hidden="true"/><span className="local-window-count">{live.windowCount}</span>
        <span className="local-window-control-label" aria-hidden="true">{localWindowTitle(live.windowCount, locale)}</span>
      </button>
      {open && createPortal(
        <AnchoredMenu anchor={trigger.current} className="local-window-popover" prefer="below" role="dialog" label={tr('本机多窗口')} onKeyDown={onPopoverKeyDown}>
          <div className="local-window-popover-header">
            <strong>{tr('本机窗口')}</strong>
            <button type="button" className="dialog-close-btn" style={{ width: 22, height: 22, minWidth: 22, fontSize: 14 }} aria-label={tr('关闭')} disabled={busy} onClick={() => { if (!busy) setOpen(false) }}>×</button>
          </div>
          <button
            type="button"
            className="dialog-btn primary"
            style={{ width: '100%', justifyContent: 'center' }}
            disabled={busy || session.status.busy || editor.interactionActive || session.canOpenWindow === false}
            onClick={() => void newWindow()}
          >
            {tr('在新窗口打开此设计')}
          </button>
          <p className="dialog-status-note" style={{ margin: '2px 0 0' }}>{tr('共用本机文档库。未保存的编辑保留在各自窗口，版本冲突时可保存副本。')}</p>
        </AnchoredMenu>,
        document.body,
      )}
      {alertText && (
        <span role="alert" title={alertText}>
          {alertText}
        </span>
      )}
    </div>
  )
}
