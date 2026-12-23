import { useLayoutEffect, useRef } from 'react'
import type { UiMode } from './interface-preference'
import { reducedMotionRequested } from './prototype-motion'

/** Matches the CSS layout-switch-enter duration in chrome-polish.css. */
export const LAYOUT_TRANSITION_MS = 200

/** Controlled visual transition for a completed layout switch (#5258).
 * All React/store/menu/theme updates commit first; this only tags the shell so
 * the new final state enters as one surface. Reduced motion skips the tag and
 * the stylesheet also disables the keyframes for both OS and in-app settings. */
export function useLayoutTransition(uiMode: UiMode, enabled = true) {
  const previousMode = useRef(uiMode)
  useLayoutEffect(() => {
    if (previousMode.current === uiMode) return
    previousMode.current = uiMode
    if (!enabled || typeof document === 'undefined') return
    const shell = document.querySelector<HTMLElement>('.editor-shell')
    if (!shell) return
    shell.removeAttribute('data-layout-transition')
    if (reducedMotionRequested()) return
    shell.setAttribute('data-layout-transition', uiMode)
    let timer: ReturnType<typeof setTimeout> | undefined
    if (typeof setTimeout === 'function') timer = setTimeout(() => {
      if (shell.getAttribute('data-layout-transition') === uiMode) shell.removeAttribute('data-layout-transition')
    }, LAYOUT_TRANSITION_MS)
    return () => {
      if (timer !== undefined) clearTimeout(timer)
      if (shell.getAttribute('data-layout-transition') === uiMode) shell.removeAttribute('data-layout-transition')
    }
  }, [uiMode, enabled])
  useLayoutEffect(() => () => {
    if (typeof document !== 'undefined') document.querySelector<HTMLElement>('.editor-shell')?.removeAttribute('data-layout-transition')
  }, [])
}
