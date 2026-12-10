import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Users } from 'lucide-react'
import { AnchoredMenu } from './anchored-menu'
import type { Editor } from './engine'
import type { DesktopSession } from './desktop-session'
import { desktopBridge, type LocalPeer, type WorkspaceDocument } from './desktop'
import { followLabel, localLinkStatus, localWindowTitle, stripInternalErrorPrefix, useProfessionalDialogText } from './professional-dialog-messages'

/** Structural equality for peer lists so idle observe polls keep the same array
 * reference and never trigger unnecessary App/Canvas re-renders. */
export function sameLocalPeers(a: readonly LocalPeer[], b: readonly LocalPeer[]): boolean {
  if (a === b) return true
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    const x = a[i], y = b[i]
    if (
      x.id !== y.id ||
      x.name !== y.name ||
      x.documentId !== y.documentId ||
      x.pageId !== y.pageId ||
      x.view[0] !== y.view[0] ||
      x.view[1] !== y.view[1] ||
      x.view[2] !== y.view[2]
    ) return false
    if ((x.cursor === null) !== (y.cursor === null)) return false
    if (x.cursor && y.cursor && (x.cursor[0] !== y.cursor[0] || x.cursor[1] !== y.cursor[1])) return false
    if (x.selection.length !== y.selection.length) return false
    for (let j = 0; j < x.selection.length; j++) {
      if (x.selection[j] !== y.selection[j]) return false
    }
  }
  return true
}

function cleanCaughtError(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error)
  return stripInternalErrorPrefix(raw)
}

export function useLocalWindows(editor: Editor, session: DesktopSession | undefined, ready: boolean) {
  const [peers, setPeers] = useState<LocalPeer[]>([]),
    [error, setError] = useState(''),
    [following, setFollowing] = useState<string | null>(null),
    [multiWindowActive, setMultiWindowActive] = useState(false)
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
    if (!ready || !session || !bridge) return
    let stopped = false,
      timer: ReturnType<typeof setTimeout> | undefined,
      viewHash = '',
      heads: WorkspaceDocument[] = []
    const tick = async () => {
      try {
        const s = editor.state,
          canvas = document.querySelector<HTMLElement>('[data-testid="canvas"]'),
          presented = document.querySelector<HTMLElement>('.kernel-presentation')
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
        viewHash = result.viewHash
        if (result.documents) heads = result.documents
        if (editor.state.doc.id !== s.doc.id) return
        setPeers(prev => (sameLocalPeers(prev, result.peers) ? prev : result.peers))
        setMultiWindowActive(result.peers.length > 0)
        setError(prev => (prev === '' ? prev : ''))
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
      } finally {
        if (!stopped) timer = setTimeout(tick, document.hasFocus() ? 1000 : 3000)
      }
    }
    void tick()
    return () => {
      stopped = true
      clearTimeout(timer)
    }
  }, [editor, session, ready])
  return { peers, error, following, setFollowing, multiWindowActive: multiWindowActive || peers.length > 0 }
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
    document.addEventListener('pointerdown', onPointerDown, true)
    document.addEventListener('keydown', onKeyDown)
    return () => {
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
    } catch (e) {
      setError(cleanCaughtError(e))
    } finally {
      setBusy(false)
    }
  }
  const rawAlert = error || (live.multiWindowActive ? live.error : '')
  const alertText = rawAlert ? localLinkStatus(rawAlert, locale) : ''
  return (
    <div className="local-window-control" data-local-peers={live.peers.length}>
      <button ref={trigger} type="button" aria-label={tr('本机窗口')} title={localWindowTitle(live.peers.length + 1, locale)} aria-expanded={open} onClick={() => setOpen(!open)}>
        <Users size={16} aria-hidden="true"/><span>{live.peers.length + 1}</span>
      </button>
      {open && createPortal(
        <AnchoredMenu anchor={trigger.current} className="local-window-popover" prefer="below" role="dialog" label={tr('本机多窗口')}>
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
