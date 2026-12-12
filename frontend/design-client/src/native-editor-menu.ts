import { useLayoutEffect, useRef } from 'react'
import { nativeEditorMenuAvailability } from './canvas-menu-model'
import type { DesktopBridge, DesktopEditorMenuState } from './desktop'
import type { Editor } from './engine'
import type { UiMode } from './interface-preference'
import { editableOwnsKeyboard, modalOwnsKeyboard } from './modal-keyboard'
import { shortcutPlatform } from './shortcut-profiles'
import { sketchPathAction } from './sketch-path-commands'

export function useNativeEditorMenu(editor: Editor, desktop: DesktopBridge | undefined, mode: UiMode,
  ownsCommands: boolean, canvasReady: boolean, textReady: boolean) {
  const sent = useRef<string | undefined>(undefined)
  useLayoutEffect(() => {
    if (!ownsCommands || !desktop?.setEditorMenuState || shortcutPlatform() !== 'mac') return
    let disposed = false
    let observed: { document: object; selection: readonly string[]; flags: string } | undefined
    const update = () => {
      if (disposed) return
      const active = document.activeElement
      const text = textReady && editableOwnsKeyboard(active)
      const canvas = canvasReady && !text && !modalOwnsKeyboard(active)
      const state = editor.state
      const flags = `${text}:${canvas}:${state.busy}:${editor.interactionActive}:${editor.canUndo}:${editor.canRedo}`
      if (observed?.document === state.doc && observed.selection === state.selection && observed.flags === flags) return
      observed = { document: state.doc, selection: state.selection, flags }
      const enabled = nativeEditorMenuAvailability(editor, mode, canvas)
      if (text) Object.assign(enabled, { cut: true, copy: true, delete: true, undo: true, redo: true })
      const next: DesktopEditorMenuState = {
        mode,
        enabled,
        ...(mode === 'sketch' && { sketchPathAction: canvas ? sketchPathAction(editor) : 'none' }),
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
}
