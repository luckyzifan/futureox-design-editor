import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { ErrorBoundary } from './ErrorBoundary'
import { interfacePreference } from './interface-preference'
import { ensureKernelLayoutEngine, prepareDocumentJsonForEditing } from './kernel/picking'
import { pageOfNode } from './canvas-navigation'
import { isCompositionKey, menuOverlayOwnsEscape } from './modal-keyboard'
import type { DesignDocument } from './model'
import { translateProfessional } from './professional-dialog-messages'
import { PrototypePlayer } from './PrototypePlayer'
import type { PrototypeWindowState, PrototypeWindowBridge } from './prototype-window-contract'
import { useSketchAppearance } from './sketch-appearance'
import { SharedTooltipHost } from './shared-tooltip'
import './styles.css'
import './chrome-polish.css'
import './sketch-prototyping.css'

declare global {
  interface Window { prototypeWindow?: PrototypeWindowBridge }
}
type Playback = Omit<PrototypeWindowState, 'snapshot'> & { doc: DesignDocument; initial: string; generation: number }

export function Preview({ host }: { host: PrototypeWindowBridge }) {
  // The standalone player owns its own document, so it must apply the Sketch
  // appearance preference itself instead of inheriting the editor's root.
  const { dark } = useSketchAppearance()
  useLayoutEffect(() => {
    const root = document.documentElement
    root.setAttribute('data-prototype-window', 'true')
    if (dark) root.setAttribute('data-sketch-appearance', 'dark')
    else root.removeAttribute('data-sketch-appearance')
    return () => {
      root.removeAttribute('data-sketch-appearance')
      root.removeAttribute('data-prototype-window')
    }
  }, [dark])
  // Browser-initiated key events may skip Electron's native accelerator
  // route. Cmd/Ctrl+W closes immediately; Escape closes overlays first via
  // PrototypePlayer and falls back to closing the window if unhandled.
  useEffect(() => {
    const closeShortcut = (event: KeyboardEvent) => {
      if (event.repeat || isCompositionKey(event) || event.shiftKey || event.altKey) return
      const mod = /Mac/.test(navigator.platform) ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey
      if (!(mod && event.code === 'KeyW')) return
      event.preventDefault()
      event.stopPropagation()
      void host.close()
    }
    const escapeFallback = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat || isCompositionKey(event) || event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) return
      if (event.key !== 'Escape') return
      if (menuOverlayOwnsEscape()) return
      const nestedDialog = [...document.querySelectorAll('[role="dialog"], [role="alertdialog"]')]
        .some(element => !element.classList.contains('prototype-player') &&
          !element.closest('details:not([open]), [hidden], [inert], [aria-hidden="true"]'))
      if (nestedDialog) return
      // Layered dismissal: the Preview Options disclosure (and any open
      // popover) closes first. The player keeps the current frame, history and
      // its own window close button for the next Escape.
      const details = document.querySelector<HTMLDetailsElement>('.prototype-player details[open]')
      if (details) {
        event.preventDefault()
        details.querySelectorAll<HTMLDetailsElement>('details[open]').forEach(nested => { nested.open = false })
        details.open = false
        details.querySelector<HTMLElement>('summary')?.focus({ preventScroll: true })
        return
      }
      const popover = document.querySelector<HTMLElement>('.prototype-player [popover]:popover-open')
      if (popover) {
        event.preventDefault()
        try { popover.hidePopover() } catch (error) { void error }
        return
      }
      event.preventDefault()
      void host.close()
    }
    window.addEventListener('keydown', closeShortcut, true)
    window.addEventListener('keydown', escapeFallback, false)
    return () => {
      window.removeEventListener('keydown', closeShortcut, true)
      window.removeEventListener('keydown', escapeFallback, false)
    }
  }, [host])
  const current = useRef<string | undefined>(undefined)
  const mountedRef = useRef(true)
  const retrySyncRef = useRef<() => void>(() => {})
  const [playback, setPlayback] = useState<Playback>()
  const [error, setError] = useState('')
  const [actionError, setActionError] = useState('')
  useEffect(() => {
    let mounted = true, waiting = false, dirty = true
    mountedRef.current = true
    let previous: Playback | undefined
    async function sync() {
      dirty = true
      if (waiting) return
      waiting = true
      try {
        while (dirty && mounted) {
          dirty = false
          try {
            const { snapshot, ...value } = await host.read(previous?.revision ?? null)
            if (!mounted) return
            interfacePreference.set({
              uiMode: 'sketch',
              locale: value.locale,
              sketchFrameOrder: value.frameOrder ?? 'ltr',
              sketchAppearance: value.sketchAppearance ?? 'system',
              reducedMotion: value.reducedMotion === true,
            })
            await ensureKernelLayoutEngine()
            if (!mounted) return
            const doc = snapshot === undefined ? previous?.doc : prepareDocumentJsonForEditing(snapshot)
            if (!doc || doc.nodes[value.start]?.kind !== 'frame') throw new Error('Missing prototype start frame')
            const replay = previous?.playbackRequest !== value.playbackRequest
            let target = replay ? value.start : current.current ?? value.start
            // A deliberate Play is independent of Follow Selection. A canvas
            // selection refresh must also switch back after the preview moved
            // to another screen, even when the selected frame id itself did not change.
            if (!replay && value.selection && previous && value.follow &&
                (!previous.follow || value.selection !== previous.selection || current.current !== value.selection)) {
              target = value.selection
            }
            if (doc.nodes[target]?.kind !== 'frame') target = value.start
            const frameName = doc.nodes[target]?.name?.trim()
            const suffix = value.locale === 'en' ? 'Preview' : '预览'
            document.title = frameName ? `${frameName} — ${suffix}` : suffix
            // Ordinary document edits update the mounted player in place so
            // navigation history, scroll offsets and open overlays survive.
            // Only an explicit replay or a changed/missing current frame
            // remounts the player.
            const restart = !previous || replay || target !== current.current
            current.current = target
            previous = { ...value, doc, initial: restart ? target : previous!.initial,
              generation: (previous?.generation ?? 0) + (restart ? 1 : 0) }
            setPlayback(previous)
            setError('')
            setActionError('')
          } catch (failure) {
            if (mounted) setError(String(failure))
          }
        }
      } catch (failure) { if (mounted) setError(String(failure)) }
      finally { waiting = false }
    }
    retrySyncRef.current = () => { void sync() }
    const stop = host.onChange(() => void sync())
    void sync()
    return () => { mounted = false; mountedRef.current = false; stop() }
  }, [host])
  const runHostAction = (action: Promise<unknown>) => {
    void action.then(
      () => { if (mountedRef.current) setActionError('') },
      failure => { if (mountedRef.current) setActionError(String(failure)) },
    )
  }
  const activeLocale = playback?.locale ?? interfacePreference.getSnapshot().locale
  if (error) return (
    <div role="alert" data-testid="prototype-window-fatal-error">
      <p>{error}</p>
      <button type="button" data-testid="prototype-window-retry" onClick={() => retrySyncRef.current()}>
        {translateProfessional('重试', activeLocale)}
      </button>
      <button type="button" data-testid="prototype-window-close" onClick={() => void host.close()}>
        {translateProfessional('关闭', activeLocale)}
      </button>
    </div>
  )
  if (!playback) return <progress aria-label={translateProfessional('正在载入', activeLocale)} />
  return <>
    {actionError && (
      <div role="alert" data-testid="prototype-window-action-error" className="prototype-window-action-error">
        <span>{actionError}</span>
        <button type="button" data-testid="prototype-window-dismiss-error" onClick={() => setActionError('')}>
          {translateProfessional('关闭', activeLocale)}
        </button>
      </div>
    )}
    <PrototypePlayer key={playback.generation} sketch document={playback.doc} pageId={playback.page} startNode={playback.initial}
    nativePreview={{
      follow: playback.follow, floating: playback.floating,
      onCurrent: id => {
        current.current = id
        const frameName = playback.doc.nodes[id]?.name?.trim()
        const suffix = playback.locale === 'en' ? 'Preview' : '预览'
        document.title = frameName ? `${frameName} — ${suffix}` : suffix
      },
      onFollow: enabled => runHostAction(host.follow(enabled)),
      onFloating: enabled => runHostAction(host.floating(enabled)),
      page: playback.page,
      onFlag: (id, enabled) => {
        const page = pageOfNode(playback.doc, id)
        if (!page) return
        runHostAction(host.flag(id, page, playback.revision, enabled))
      },
      onReveal: id => runHostAction(host.reveal(id, playback.revision)),
    }}
    onOpenExternalLink={({ url }) => {
      if (host.openExternalLink) {
        runHostAction(host.openExternalLink(url))
      }
    }}
    onClose={() => void host.close()} />
    <SharedTooltipHost />
  </>
}

const bridge = window.prototypeWindow
if (bridge) createRoot(document.getElementById('root')!).render(
  <ErrorBoundary variant="root">
    <Preview host={bridge} />
  </ErrorBoundary>,
)
