import { startTransition, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { Editor, EditorState } from './engine'
import { isOptInFlagEnabled } from './kernel/render-flag-policy'

type PanelSnapshot = Omit<EditorState, 'view'>

/** The snapshot a panel reads. It is exactly editor.panelSnapshot, except under
 * the opt-in VITE_DESIGN_DEFERRED_PANEL_RELEASE flag: there a canvas gesture
 * release is adopted in a transition. The render on the release commit keeps
 * the pre-release snapshot, so the canvas takes the committed state and can
 * paint before the panel renders the release, and that render stays
 * interruptible by the next input. Every other change, including a property
 * commit typed into a panel, is adopted by the render that observed it.
 *
 * The flag is a build-time constant, so a component always takes one path.
 * With the flag off this is the plain store subscription and nothing else. */
export const usePanelSnapshot: (editor: Editor) => PanelSnapshot = isOptInFlagEnabled(
  import.meta.env, 'VITE_DESIGN_DEFERRED_PANEL_RELEASE') ? useDeferredRelease : useCommitted

function useCommitted(editor: Editor): PanelSnapshot {
  return useSyncExternalStore(editor.subscribe, editor.panelSnapshot)
}

function useDeferredRelease(editor: Editor): PanelSnapshot {
  const snapshot = useSyncExternalStore(editor.subscribe, editor.panelSnapshot)
  const release = editor.isPanelRelease(snapshot)
  // What a release shows until its transition lands: the last snapshot that
  // was not a release still waiting for it.
  const settled = useRef<PanelSnapshot>(snapshot)
  if (!release || settled.current === snapshot) settled.current = snapshot
  const [, land] = useState(0)
  useEffect(() => {
    if (!editor.isPanelRelease(snapshot) || settled.current === snapshot) return
    startTransition(() => {
      // A newer change may have been adopted meanwhile; land only this release.
      if (editor.isPanelRelease(snapshot) && settled.current !== snapshot) {
        settled.current = snapshot
        land(count => count + 1)
      }
    })
  }, [editor, snapshot])
  return release ? settled.current : snapshot
}
