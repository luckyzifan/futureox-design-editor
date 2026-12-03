import { sketchPreviewSnapshot } from './prototype-snapshot'
import { useEffect, useRef } from 'react'
import type { Editor } from './engine'
import type { InterfaceLocale } from './interface-preference'
import { jumpToNode } from './canvas-navigation'
import { outerPrototypeFrame } from './prototype-flows'
import type { PrototypeHost, PrototypePreferences } from './prototype-window-contract'
import { commitPendingEdits } from './pending-edits'
import { interactivePath } from './selection-hierarchy'
import { setSketchStart, sketchFrameTargets } from './sketch-prototype-actions'

const preferencesKey = 'futureox.sketch.preview'
function preferences(): PrototypePreferences {
  try {
    const value = JSON.parse(localStorage.getItem(preferencesKey) || '{}')
    return { follow: value?.follow !== false, floating: value?.floating === true }
  } catch { return { follow: true, floating: false } }
}

/** Keep the independent window bound to one editor session. Selection
 * updates send an ID only. Never serialize a gesture or property preview. */
export function SketchDesktopPreview({ editor, host, locale, sequence, start, close }: {
  editor: Editor
  host: PrototypeHost
  locale: InterfaceLocale
  sequence: number
  start: string
  close: () => void
}) {
  const active = useRef<{ key: string; request: number; version?: number } | undefined>(undefined)
  const onClose = useRef(close)
  onClose.current = close
  const { doc, page, selection, version, busy } = editor.state
  const selected = selection.length ? outerPrototypeFrame(doc, selection[0], editor.parentMap()) ?? null : null
  const paused = busy || editor.interactionActive || editor.propertyPreviewActive
  useEffect(() => {
    const owner = crypto.randomUUID(), session = editor.sessionGeneration
    active.current = { key: owner, request: 0 }
    const stop = host.subscribe(event => {
      if (owner !== event.owner || session !== editor.sessionGeneration) return
      if (event.kind === 'closed') onClose.current()
      if (event.kind === 'settings') {
        try { localStorage.setItem(preferencesKey, JSON.stringify({ follow: event.follow, floating: event.floating })) }
        catch { editor.notify('无法保存预览偏好设置') }
      }
      if (event.kind === 'flag') {
        const { state } = editor
        if (state.busy || editor.interactionActive || editor.propertyPreviewActive || state.version !== event.revision ||
            state.page !== event.page || !interactivePath(state.doc, state.page, event.id, false, editor.parentMap()).length ||
            !sketchFrameTargets(state.doc).some(group => group.page.id === state.page && group.frames.some(n => n.id === event.id)) ||
            !commitPendingEdits(editor) || editor.sessionGeneration !== session || editor.state !== state) return
        editor.change('设置原型起点', doc => setSketchStart(doc, state.page, event.id, event.enabled))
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
  }, [editor, host])
  useEffect(() => {
    const state = active.current
    if (!state || paused) return
    const request = { owner: state.key, revision: version, locale, start, page, selection: selected }
    const opening = state.request !== sequence
    const snapshot = opening || version !== state.version ? JSON.stringify(sketchPreviewSnapshot(editor.authoredDocument, start)) : undefined
    state.version = version
    state.request = sequence
    const fail = (error: unknown) => {
      if (active.current !== state || state.version !== version) return
      editor.notify(String(error))
      onClose.current()
    }
    const result = opening ? host.open({ ...request, snapshot: snapshot!, ...preferences() })
      : host.update({ ...request, snapshot })
    void result.then(reply => {
      if (reply.status === 'error' || reply.status === 'conflict') fail(reply.message)
      if (reply.status === 'cancelled' && active.current === state) onClose.current()
    }).catch(fail)
  }, [editor, host, sequence, version, locale, start, page, selected, paused])
  return null
}
