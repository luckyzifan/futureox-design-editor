import { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Users } from 'lucide-react'
import { AnchoredMenu } from './anchored-menu'
import { sanitizeCursorChatText } from './CursorChat'
import type { Editor } from './engine'
import type { DesktopSession } from './desktop-session'
import { desktopBridge, type LocalCursorChat, type LocalPeer, type WorkspaceDocument } from './desktop'
import { followLabel, localLinkStatus, localWindowTitle, stripInternalErrorPrefix, useProfessionalDialogText } from './professional-dialog-messages'

function cleanCaughtError(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error)
  return stripInternalErrorPrefix(raw)
}

export function useLocalWindows(editor: Editor, session: DesktopSession | undefined, ready: boolean) {
  const [peers, setPeers] = useState<LocalPeer[]>([]),
    [error, setError] = useState(''),
    [following, setFollowing] = useState<string | null>(null),
    [multiWindowActive, setMultiWindowActive] = useState(false)
  const [cursorChats, setCursorChats] = useState(() => new Map<string, LocalCursorChat>())
  const chat = desktopBridge()?.cursorChat
  const syncedViewRef = useRef<{ documentId: string; pageId: string } | null>(null)
  const syncViewRef = useRef<((force?: boolean) => Promise<void>) | null>(null)
  const postSeqRef = useRef(0)
  const postCursorChat = useCallback((rawText: string) => {
    if (!chat) return
    const text = sanitizeCursorChatText(rawText)
    const seq = ++postSeqRef.current
    const { doc, page } = editor.state
    const documentId = doc.id
    const pageId = page
    const isCurrent = () =>
      postSeqRef.current === seq && editor.state.doc.id === documentId && editor.state.page === pageId
    void (async () => {
      const synced = syncedViewRef.current
      if (syncViewRef.current && (!synced || synced.documentId !== documentId || synced.pageId !== pageId)) {
        await syncViewRef.current()
        if (!isCurrent()) return
      }
      const outcome = await chat.post({ text, documentId, pageId })
      if (outcome?.status === 'cancelled' && syncViewRef.current && isCurrent()) {
        await syncViewRef.current(true)
        if (!isCurrent()) return
        await chat.post({ text, documentId, pageId })
      }
    })().catch(() => {})
  }, [chat, editor])
  useEffect(() => {
    setCursorChats(previous => previous.size ? new Map() : previous)
    if (!ready || !session || !chat) return
    const timers = new Map<string, ReturnType<typeof setTimeout>>()
    const remove = (id: string) => {
      timers.delete(id)
      setCursorChats(previous => {
        if (!previous.has(id)) return previous
        const next = new Map(previous)
        next.delete(id)
        return next
      })
    }
    const unsubscribe = chat.onMessage(message => {
      const remaining = message.expiresAt - Date.now()
      if (message.documentId !== editor.state.doc.id || message.pageId !== editor.state.page ||
          remaining <= 0 || remaining > 5000) return
      const id = message.sessionId
      clearTimeout(timers.get(id))
      if (!message.text) { remove(id); return }
      if (timers.size >= 8 && !timers.has(id)) return
      timers.set(id, setTimeout(() => remove(id), remaining))
      setCursorChats(previous => new Map(previous).set(id, message))
    })
    return () => {
      unsubscribe()
      for (const timer of timers.values()) clearTimeout(timer)
    }
  }, [chat, editor, ready, session])
  const followingRef = useRef(following)
  followingRef.current = following
  const multiWindowRef = useRef(multiWindowActive)
  multiWindowRef.current = multiWindowActive
  useEffect(() => {
    const stop = (event: Event) => {
      if (
        followingRef.current &&
        event.target instanceof Element &&
        event.target.closest('[data-testid="canvas"],.properties-zoom,.figma-view-tools')
      )
        setFollowing(null)
    }
    document.addEventListener('pointerdown', stop, true)
    document.addEventListener('wheel', stop, true)
    return () => {
      document.removeEventListener('pointerdown', stop, true)
      document.removeEventListener('wheel', stop, true)
    }
  }, [])
  useEffect(() => {
    const bridge = desktopBridge()?.live
    if (!ready || !session || !bridge) {
      syncedViewRef.current = null
      syncViewRef.current = null
      return
    }
    let stopped = false,
      timer: ReturnType<typeof setTimeout> | undefined,
      viewHash = '',
      heads: WorkspaceDocument[] = [],
      inFlight: Promise<void> | null = null,
      inFlightView: { documentId: string; pageId: string } | null = null,
      rerun = false,
      lastDocId = editor.state.doc.id,
      lastPageId = editor.state.page
    const tick = async () => {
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
        const screen = editor.pointerScreen
        const p = screen
          ? { x: (screen.x - camera.x) / camera.zoom, y: (screen.y - camera.y) / camera.zoom }
          : null
        const result = await bridge.observe({
          documentId: s.doc.id,
          pageId: s.page,
          view,
          cursor: p ? [p.x, p.y] : null,
          selection: s.selection,
          viewHash,
        })
        if (stopped) return
        if (result.status !== 'ok')
          throw new Error(result.status === 'cancelled' ? '本机联动已取消' : result.message)
        syncedViewRef.current = { documentId: s.doc.id, pageId: s.page }
        viewHash = result.viewHash
        if (result.documents) heads = result.documents
        if (editor.state.doc.id !== s.doc.id) return
        setPeers(result.peers)
        if (typeof result.writable === 'boolean') session.noteWorkspaceLease(result.writable)
        setMultiWindowActive(result.peers.length > 0)
        setError('')
        const head = heads.find((d) => d.id === editor.state.doc.id)
        if (head) await session.refreshLocalHead(head.id, head.revision)
        if (stopped) return
        const follow = result.peers.find((p) => p.id === followingRef.current)
        if (follow && !editor.interactionActive && editor.state.doc.pages.some((p) => p.id === follow.pageId))
          editor.set({
            page: follow.pageId,
            view: {
              x: width / 2 - follow.view[0] * follow.view[2],
              y: height / 2 - follow.view[1] * follow.view[2],
              zoom: follow.view[2],
            },
          })
        else if (followingRef.current && !follow) setFollowing(null)
      } catch (e) {
        if (!stopped) {
          setError(cleanCaughtError(e))
          viewHash = ''
        }
      }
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
          const synced = syncedViewRef.current
          if (!force && synced?.documentId === editor.state.doc.id && synced?.pageId === editor.state.page) return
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
        } else {
          timer = setTimeout(() => void triggerSync(false), document.hasFocus() ? 1000 : 3000)
        }
      })
      inFlight = run
      return run
    }
    syncViewRef.current = triggerSync
    const unsubscribeEditor = editor.subscribe(() => {
      const nextDocId = editor.state.doc.id
      const nextPageId = editor.state.page
      if (nextDocId === lastDocId && nextPageId === lastPageId) return
      lastDocId = nextDocId
      lastPageId = nextPageId
      setCursorChats(previous => previous.size ? new Map() : previous)
      void triggerSync(false)
    })
    void triggerSync(false)
    return () => {
      stopped = true
      unsubscribeEditor()
      syncViewRef.current = null
      syncedViewRef.current = null
      clearTimeout(timer)
    }
  }, [editor, session, ready])
  return { peers, error, following, setFollowing, multiWindowActive: multiWindowActive || peers.length > 0,
    cursorChats, postCursorChat: ready && session && chat ? postCursorChat : undefined }
}
export function LocalWindowControl({
  editor,
  session,
  live,
}: {
  editor: Editor
  session: DesktopSession
  live: ReturnType<typeof useLocalWindows>
}) {
  const { locale, tr } = useProfessionalDialogText()
  const [open, setOpen] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('')
  const trigger = useRef<HTMLButtonElement>(null)
  const bridge = desktopBridge()?.live
  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target
      if (!(target instanceof Element)) return
      if (trigger.current?.contains(target) || target.closest('.local-window-popover')) return
      setOpen(false)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || document.querySelector('[aria-modal="true"]')) return
      event.preventDefault()
      event.stopPropagation()
      setOpen(false)
      trigger.current?.focus({ preventScroll: true })
    }
    // If hosted inside Sketch's `.workspace-actions` <details>, close the portal
    // automatically if the parent disclosure closes so it never floats orphaned.
    const parentDetails = trigger.current?.closest('details')
    const onDetailsToggle = () => {
      if (parentDetails && !parentDetails.open) setOpen(false)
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
    if (editor.interactionActive || busy) return
    setBusy(true)
    setError('')
    try {
      if (!(await session.save())) return
      const result = await bridge!.openWindow({ id: editor.state.doc.id })
      if (result.status !== 'ok') throw new Error(result.status === 'cancelled' ? '已取消' : result.message)
      setOpen(false)
      const parentDetails = trigger.current?.closest('details')
      if (parentDetails) parentDetails.open = false
    } catch (e) {
      setError(cleanCaughtError(e))
    } finally {
      setBusy(false)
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
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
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
    <div className="local-window-control" data-local-peers={live.peers.length}>
      <button
        ref={trigger}
        type="button"
        aria-label={tr('本机窗口')}
        title={localWindowTitle(live.peers.length + 1, locale)}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={event => {
          event.stopPropagation()
          setOpen(v => !v)
        }}
        onKeyDown={event => {
          if (!open) return
          if (event.key === 'Escape') {
            event.preventDefault()
            event.stopPropagation()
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
        <Users size={16} aria-hidden="true"/><span>{live.peers.length + 1}</span>
      </button>
      {open && createPortal(
        <AnchoredMenu anchor={trigger.current} className="local-window-popover" prefer="below" role="dialog" label={tr('本机多窗口')} onKeyDown={onPopoverKeyDown}>
          <div className="local-window-popover-header">
            <strong>{tr('本机窗口')}</strong>
            <button type="button" className="dialog-close-btn" style={{ width: 22, height: 22, minWidth: 22, fontSize: 14 }} aria-label={tr('关闭')} onClick={() => setOpen(false)}>×</button>
          </div>
          <button
            type="button"
            className="dialog-btn primary"
            style={{ width: '100%', justifyContent: 'center' }}
            disabled={busy || session.status.busy || editor.interactionActive}
            onClick={() => void newWindow()}
          >
            {tr('在新窗口打开此设计')}
          </button>
          {live.peers.map((p) => (
            <button
              type="button"
              className="dialog-btn"
              style={{ width: '100%', justifyContent: 'space-between' }}
              key={p.id}
              aria-pressed={live.following === p.id}
              onClick={() => live.setFollowing(live.following === p.id ? null : p.id)}
            >
              {followLabel(p.name, live.following === p.id, locale)}
            </button>
          ))}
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
