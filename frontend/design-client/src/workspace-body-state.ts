import { useLayoutEffect } from 'react'

/** Mirror the editor-shell's workspace state onto <body> as data attributes.
 * Body-portaled backdrops live outside .editor-shell and cannot inherit its
 * mode attributes; modal-system.css used to recover them with document-wide
 * body:has(...) selectors, which re-resolve against the whole document on
 * every style recalc. Syncing the same values here keeps those rules local
 * (body[data-ui-mode=...] ...) with identical show/hide behavior. */
export function useBodyWorkspaceState(
  state: { uiMode: string; insetWindowControls: boolean; colorPicking: boolean }, ownsEditorShell = true,
) {
  useLayoutEffect(() => {
    if (!ownsEditorShell || typeof document === 'undefined') return
    const body = document.body, root = document.documentElement
    body.dataset.uiMode = state.uiMode
    if (root) root.dataset.uiMode = state.uiMode
    if (state.insetWindowControls) body.dataset.windowControls = 'inset'
    else delete body.dataset.windowControls
    body.dataset.colorPicking = state.colorPicking ? 'true' : 'false'
    return () => {
      delete body.dataset.uiMode
      if (root) delete root.dataset.uiMode
      delete body.dataset.windowControls
      delete body.dataset.colorPicking
    }
  }, [ownsEditorShell, state.uiMode, state.insetWindowControls, state.colorPicking])
}

const bodyOverlayCounts = new Map<string, number>()

/** Mirror a body-portaled overlay's presence onto <body> so modal-system.css
 * can keep its stacking/hiding rules attribute-local instead of using
 * document-wide body:has(...) selectors. Reference-counted for nested mounts. */
export function useBodyOverlayPresence(flag: string, active = true) {
  useLayoutEffect(() => {
    if (!active || typeof document === 'undefined') return
    const body = document.body
    const count = (bodyOverlayCounts.get(flag) ?? 0) + 1
    bodyOverlayCounts.set(flag, count)
    body.dataset[flag] = 'true'
    return () => {
      const remaining = (bodyOverlayCounts.get(flag) ?? 1) - 1
      if (remaining > 0) bodyOverlayCounts.set(flag, remaining)
      else {
        bodyOverlayCounts.delete(flag)
        delete body.dataset[flag]
      }
    }
  }, [flag, active])
}
