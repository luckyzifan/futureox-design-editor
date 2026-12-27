import type { Editor } from './engine'
import { menuPlacementScale } from './menu-placement-scale'
import { hasPendingEdits } from './pending-edits'

export type PopoverScale = {
  scale: number
  zoom: boolean
  toCss: (visualPx: number) => number
  toSizeCss: (visualPx: number) => number
}

/** Read the UI scale factor applying to an inspector popover inside `.editor-shell`
 * or `document.body`. Visual viewport coordinates (`getBoundingClientRect()`,
 * `window.innerWidth/Height`) are converted to CSS layout lengths once (#6520). */
export function inspectorPopoverScale(panel: HTMLElement | null): PopoverScale {
  const { scale, zoom } = menuPlacementScale(panel, null)
  const safeScale = Number.isFinite(scale) && scale > 0 ? scale : 1
  return {
    scale: safeScale,
    zoom,
    toCss: (visualPx: number) => (zoom ? visualPx / safeScale : visualPx),
    toSizeCss: (visualPx: number) => visualPx / safeScale,
  }
}

/** Visual dimensions of an inspector popover in viewport pixels.
 * `offsetWidth`/`offsetHeight`/`scrollHeight` stay in unscaled CSS layout units
 * under CSS `zoom`; multiply by `scale` once to compare against viewport rects. */
export function inspectorPopoverVisualSize(panel: HTMLElement, scale: number) {
  const rect = panel.getBoundingClientRect()
  const layoutWidth = panel.offsetWidth
  const layoutHeight = Math.max(panel.scrollHeight, panel.offsetHeight)
  const width = layoutWidth > 0 ? layoutWidth * scale : rect.width
  const height = layoutHeight > 0 ? layoutHeight * scale : rect.height
  return { width, height }
}

/** True when a higher-priority modal, color picker, context menu, or open
 * popup menu/listbox owns Escape ahead of an inspector settings popover. */
export function hasBlockingInspectorEscapeOverlay(): boolean {
  if (typeof document === 'undefined') return false
  if (document.querySelector('[aria-modal="true"], .property-color-popover, .editable-context-menu, .canvas-context-menu')) {
    return true
  }
  const popups = document.querySelectorAll('[role="menu"], [role="listbox"]')
  for (const el of popups) {
    if (el.classList.contains('gradient-stop-bar')) continue
    if (el.closest('[hidden], details:not([open])')) continue
    return true
  }
  return false
}

/** Shared Escape precedence guard for inspector settings popovers. Returns true
 * when this popover must NOT close and must NOT swallow the Escape event. */
export function shouldYieldInspectorPopoverEscape(
  event: KeyboardEvent,
  options: { editor?: Editor | null; panel?: HTMLElement | null; ownedMenu?: HTMLElement | null } = {},
): boolean {
  if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing || event.keyCode === 229 ||
      event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return true
  if (options.ownedMenu || hasBlockingInspectorEscapeOverlay()) return true
  if (options.editor?.interactionActive) return true
  if (options.editor && options.panel && hasPendingEdits(options.editor)) {
    const target = event.target
    if (target instanceof Node && options.panel.contains(target)) return true
  }
  return false
}
