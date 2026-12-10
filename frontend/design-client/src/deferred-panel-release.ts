import { startTransition, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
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
  const [adoptedVersion, adopt] = useState(snapshot.version)
  useLayoutEffect(() => {
    if (!release || adoptedVersion === snapshot.version) settled.current = snapshot
  }, [adoptedVersion, release, snapshot])
  useEffect(() => {
    if (!release || settled.current === snapshot) return
    const frame = requestAnimationFrame(() => {
      // Give pending input and the release frame a turn before work on the
      // stale layer list. Adoption itself is interruptible.
      if (editor.panelSnapshot() === snapshot && editor.isPanelRelease(snapshot))
        startTransition(() => adopt(snapshot.version))
    })
    return () => cancelAnimationFrame(frame)
  }, [editor, release, snapshot])
  return release && adoptedVersion !== snapshot.version ? settled.current : snapshot
}
