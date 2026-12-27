import { fitsPreviewWindow, sketchPreviewSnapshot } from './prototype-snapshot'
import { useEffect, useRef, useState } from 'react'
import { DeferredPanel } from './deferred-panel'
import { loadPrototypePlayer } from './design-tools-loaders'
import type { Editor } from './engine'
import { useInterfacePreferences, type InterfaceLocale } from './interface-preference'
import { jumpToNode } from './canvas-navigation'
import { outerPrototypeFrame } from './prototype-flows'
import type { PrototypeHost, PrototypePreferences } from './prototype-window-contract'
import { commitPendingEdits } from './pending-edits'
import { isCompositionKey } from './modal-keyboard'
import { interactivePath } from './selection-hierarchy'
import { setSketchStart, sketchFrameTargets, sketchPreviewStart } from './sketch-prototype-actions'
import { sketchOverlay } from './sketch-overlay'

const preferencesKey = 'futureox.sketch.preview'
function preferences(): PrototypePreferences {
  try {
    const value = JSON.parse(localStorage.getItem(preferencesKey) || '{}')
    return { follow: value?.follow !== false, floating: value?.floating === true }
  } catch { return { follow: true, floating: false } }
}
export function resetSketchPreviewPreferences(): boolean {
  try {
    if (typeof localStorage === 'undefined') return false
    localStorage.removeItem(preferencesKey)
    return true
  } catch { return false }
}

/** Keep the independent window bound to one editor session. Selection
 * updates send an ID only. Never serialize a gesture or property preview. */
export function SketchDesktopPreview({ editor, host, locale, sequence, start, restart, close }: {
  editor: Editor
  host: PrototypeHost
  locale: InterfaceLocale
  sequence: number
  start: string
  restart: boolean
  close: () => void
}) {
  const active = useRef<{ key: string; request: number; version?: number } | undefined>(undefined)
  const [inlineStart,setInlineStart] = useState<string>()
  const { sketchFrameOrder: frameOrder, sketchAppearance, reducedMotion } = useInterfacePreferences()
  const onClose = useRef(close)
  onClose.current = close
  useEffect(()=>{
    if (!inlineStart) return
    // Navigating replaces the focused hotspot. Esc must still close this
    // modal when Chromium restores focus to the now-inert editor body.
    // The inline PrototypePlayer answers Escape first on the same window
    // capture target and marks the event with preventDefault(); skipping
    // claimed events keeps close() from firing twice (#5817).
    const dismiss=(event:KeyboardEvent)=>{
      if (event.defaultPrevented) return
      if (event.key!=='Escape' || isCompositionKey(event) || event.repeat ||
          event.metaKey || event.shiftKey || event.ctrlKey || event.altKey) return
      event.preventDefault()
      event.stopPropagation()
      onClose.current()
    }
    window.addEventListener('keydown',dismiss,true)
    return ()=>window.removeEventListener('keydown',dismiss,true)
  },[inlineStart])
  const { doc, page, selection, version, busy } = editor.state
  const selected = selection.length ? outerPrototypeFrame(doc, selection[0], editor.parentMap()) ?? null : null
  const paused = busy || editor.interactionActive || editor.propertyPreviewActive
  useEffect(() => {
    if(inlineStart)return
    const owner = crypto.randomUUID(), session = editor.sessionGeneration
    active.current = { key: owner, request: 0 }
    const stop = host.subscribe(event => {
      if (owner !== event.owner || owner!==active.current?.key || session !== editor.sessionGeneration) return
      if (event.kind === 'closed') onClose.current()
      if (event.kind === 'settings') {
        try { localStorage.setItem(preferencesKey, JSON.stringify({ follow: event.follow, floating: event.floating })) }
        catch { editor.notify('无法保存预览偏好设置') }
      }
      if (event.kind === 'flag') {
        const { state } = editor
        const page = event.page
        if (editor.readOnly || state.busy || editor.interactionActive || editor.propertyPreviewActive || state.version !== event.revision ||
            !interactivePath(state.doc, page, event.id, false, editor.parentMap()).length ||
            !sketchFrameTargets(state.doc).some(group => group.page.id === page && group.frames.some(n => n.id === event.id)) ||
            (event.enabled && !!sketchOverlay(state.doc, state.doc.nodes[event.id])) ||
            !commitPendingEdits(editor) || editor.readOnly || editor.sessionGeneration !== session || editor.state !== state) return
        editor.change('设置原型起点', doc => setSketchStart(doc, page, event.id, event.enabled))
      }
      if (event.kind === 'reveal') {
        const canvas = document.querySelector<HTMLElement>('[data-testid="canvas"]')
        if (!canvas || editor.state.busy || editor.interactionActive || !commitPendingEdits(editor) ||
            editor.sessionGeneration !== session || editor.state.version !== event.revision ||
            !sketchFrameTargets(editor.state.doc).some(group => group.frames.some(n => n.id === event.id))) return
        jumpToNode(editor, event.id, { width: canvas.clientWidth, height: canvas.clientHeight })
        canvas.focus({ preventScroll: true })
      }
    })
    return () => {
      stop()
      active.current = undefined
      void host.close(owner).catch(error => editor.notify(String(error)))
    }
  }, [editor, host,inlineStart])
  useEffect(() => {
    const state = active.current
    if (!state || paused) return
    const opening = state.request !== sequence
    const prefs = opening ? preferences() : null
    const initial = prefs && !prefs.follow && !restart
      ? sketchPreviewStart(doc, page, selected ?? undefined, false) ?? start : start
    const request = { owner: state.key, revision: version, locale, frameOrder, sketchAppearance, reducedMotion, start: initial, page, selection: selected }
    const snapshot = opening || version !== state.version ? JSON.stringify(sketchPreviewSnapshot(editor.authoredDocument, initial)) : undefined
    if(snapshot!==undefined && !fitsPreviewWindow(snapshot)) {
      // Retire an earlier reader before playing the full document locally.
      // The first effect unsubscribes and closes only this session's owner.
      // No oversized payload or partial graph crosses the desktop bridge.
      active.current=undefined
      setInlineStart(initial)
      return
    }
    state.version = version
    state.request = sequence
    const fail = (error: unknown) => {
      if (active.current !== state || state.version !== version || state.request !== sequence) return
      editor.notify(String(error))
      onClose.current()
    }
    const result = prefs ? host.open({ ...request, snapshot: snapshot!, restart, ...prefs })
      : host.update({ ...request, snapshot })
    void result.then(reply => {
      if (reply.status === 'error' || reply.status === 'conflict') fail(reply.message)
      if (reply.status === 'cancelled' && active.current === state && state.version === version && state.request === sequence) onClose.current()
    }).catch(fail)
  }, [editor, host, sequence, version, locale, frameOrder, sketchAppearance, reducedMotion, start, restart, page, selected, paused])
  return inlineStart ? <DeferredPanel key={sequence} load={loadPrototypePlayer} locale={locale} component="prototype-player"
    panelProps={{ sketch: true, document: doc, pageId: page, startNode: inlineStart,
    onClose: close, previewNotice: locale==='en'
      ? 'This preview exceeds the 64 MiB separate-window limit. Playing in the editor. Press Esc to close.'
      : '原型超出独立窗口的 64 MiB 上限，正在编辑器中预览。按 Esc 退出。' }} fallback={null} /> : null
}
