import { createContext, useCallback, useLayoutEffect, useState } from 'react'
import { createClip, scaleClipDuration } from './animation'
import type { Editor } from './engine'
import { setFigmaDrawMode } from './figma-toolbelt'
import type { InterfaceLocale } from './interface-preference'
import { publishLiveAnimationSample } from './live-animation-preview'
import { changeMotion, motionReadOnly } from './motion-editing'
import { canEditMenuSelection } from './canvas-menu-model'

export const OpenSelectionMotion = createContext<((locale: InterfaceLocale) => void) | null>(null)

export function motionForSelection(editor: Editor, locale: InterfaceLocale) {
  const { doc, page, selection } = editor.state
  if (!canEditMenuSelection(editor) ||
      motionReadOnly(editor, page) || selection.some(id => !doc.nodes[id])) return
  // Reopening the same layers must not create a duplicate animation or undo entry.
  const existing = doc.animations?.find(clip => {
    if (clip.pageId !== page) return false
    const tracked = new Set(clip.tracks.map(track => track.nodeId))
    return selection.every(id => tracked.has(id))
  })
  if (existing) return existing.id
  const clip = createClip(doc, page, selection, false, locale)
  if (!clip.tracks.length) return
  // Match the two-second Windows timeline, including its endpoint poses.
  scaleClipDuration(clip, 2000, doc)
  const result = changeMotion(editor, page, '创建动画', draft => {
    draft.animations = [...(draft.animations ?? []), clip]
  })
  if (result.status === 'committed') return clip.id
}

export function useMotionMenu(editor: Editor, allowed: boolean, visible: boolean, show: (visible: boolean) => void) {
  const [request, setRequest] = useState<{ id: string }>()
  useLayoutEffect(() => {
    if (visible && !allowed) {
      publishLiveAnimationSample(editor, null)
      show(false)
    }
    if (!visible || !allowed) setRequest(undefined)
  }, [editor, allowed, visible, show])
  const open = useCallback((locale: InterfaceLocale) => {
    if (!allowed) return
    try {
      const id = motionForSelection(editor, locale)
      if (!id) return
      setFigmaDrawMode(false)
      setRequest({ id })
      show(true)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      editor.notify(message, { key: 'operationFailedCanvasRetained', error: message })
    }
  }, [editor, allowed, show])
  return { open: allowed ? open : null, request }
}
