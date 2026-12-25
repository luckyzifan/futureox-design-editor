import { useLayoutEffect, useRef } from 'react'
import { nativeEditorMenuAvailability } from './canvas-menu-model'
import type { DesktopBridge, DesktopEditorMenuState } from './desktop'
import type { Editor } from './engine'
import type { UiMode } from './interface-preference'
import { editableOwnsKeyboard, modalOwnsKeyboard } from './modal-keyboard'
import { sketchMenuCapabilities } from './sketch-menu-capabilities'
import { sketchPathAction } from './sketch-path-commands'

export function useNativeEditorMenu(editor: Editor, desktop: DesktopBridge | undefined, mode: UiMode,
  ownsCommands: boolean, canvasReady: boolean, textReady: boolean) {
  const sent = useRef<string | undefined>(undefined)
  useLayoutEffect(() => {
    if (!ownsCommands || !desktop?.setEditorMenuState) return
    let disposed = false
    let observed: { document: object; selection: readonly string[]; flags: string } | undefined
    const update = () => {
      if (disposed) return
      const active = document.activeElement
      const text = textReady && editableOwnsKeyboard(active)
      const canvas = canvasReady && !text && !modalOwnsKeyboard(active)
      const state = editor.state
      const flags = `${text}:${canvas}:${state.page}:${editor.readOnly}:${state.busy}:${editor.interactionActive}:${editor.canUndo}:${editor.canRedo}`
      if (observed?.document === state.doc && observed.selection === state.selection && observed.flags === flags) return
      observed = { document: state.doc, selection: state.selection, flags }
      const enabled = nativeEditorMenuAvailability(editor, mode, canvas)
      if (text) Object.assign(enabled, { cut: true, copy: true, delete: true, undo: true, redo: true })
      const next: DesktopEditorMenuState = {
        mode,
        enabled,
        ...(mode === 'sketch' && {
          sketchPathAction: canvas ? sketchPathAction(editor) : 'none',
          sketchCapabilities: sketchMenuCapabilities(editor, canvas),
        }),
      }
      const serialized = JSON.stringify(next)
      if (serialized === sent.current) return
      sent.current = serialized
      const retryOnNextChange = () => {
        if (sent.current === serialized) sent.current = undefined
      }
      void desktop.setEditorMenuState!(next).then(result => {
        if (result.status !== 'ok') retryOnNextChange()
      }, retryOnNextChange)
    }
    const afterFocus = () => queueMicrotask(update)
    const unsubscribe = editor.subscribe(update)
    document.addEventListener('focusin', update)
    document.addEventListener('focusout', afterFocus)
    update()
    return () => {
      disposed = true
      unsubscribe()
      document.removeEventListener('focusin', update)
      document.removeEventListener('focusout', afterFocus)
    }
  }, [editor, desktop, mode, ownsCommands, canvasReady, textReady])
  useLayoutEffect(() => {
    const setPixelPreview = desktop?.setPixelPreview
    if (!ownsCommands || !setPixelPreview) return
    let disposed = false
    let sent: boolean | undefined
    const publish = () => {
      if (disposed) return
      const active = editor.state.pixelPreview > 0
      if (sent === active) return
      sent = active
      const retry = () => { if (sent === active) sent = undefined }
      void setPixelPreview(active).then(result => { if (result.status !== 'ok') retry() }, retry)
    }
    const unsubscribe = editor.subscribe(publish)
    publish()
    return () => {
      disposed = true
      unsubscribe()
    }
  }, [editor, desktop, ownsCommands])
}
