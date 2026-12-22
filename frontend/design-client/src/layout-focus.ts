import type { UiMode } from './interface-preference'

/** Focus handoff for the header layout switch (#5258). The Sketch and Figma
 * header switches live in different containers, so a mode change remounts the
 * focused button. The request is consumed by the newly mounted switch. */
let pendingLayoutSwitchFocus: UiMode | null = null

export function requestLayoutSwitchFocus(mode: UiMode) {
  pendingLayoutSwitchFocus = mode
}

export function takeLayoutSwitchFocus(): UiMode | null {
  const mode = pendingLayoutSwitchFocus
  pendingLayoutSwitchFocus = null
  return mode
}

export function clearLayoutSwitchFocus() {
  pendingLayoutSwitchFocus = null
}

export function layoutSwitchOwnsFocus(target: EventTarget | null): boolean {
  if (typeof Element === 'undefined' || !(target instanceof Element)) return false
  return !!target.closest('.ui-mode-switch')
}

export function focusLayoutSwitchButton(button: HTMLButtonElement | null): boolean {
  if (!button || button.disabled) return false
  button.focus({ preventScroll: true })
  return typeof document === 'undefined' || document.activeElement === button
}

/** Visible focus target when the matching layout button is hidden or disabled
 * (for example the narrow Sketch header hides its left switch). */
export function focusLayoutSwitchFallback(): void {
  if (typeof document === 'undefined') return
  const candidates = Array.from(document.querySelectorAll<HTMLElement>(
    '.local-home input:not([disabled]), .local-home button:not(:disabled), [data-testid="canvas"], .editor-header button:not(:disabled)',
  ))
  for (const candidate of candidates) {
    if (candidate.closest('[inert]')) continue
    candidate.focus({ preventScroll: true })
    if (document.activeElement === candidate) return
  }
}
