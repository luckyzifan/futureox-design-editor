import { shortcutPlatform, type ShortcutKey, type ShortcutPlatform } from './shortcut-profiles'

export function matchesTypefaceShortcut(event: ShortcutKey): boolean {
  const primary = shortcutPlatform() === 'mac' ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey
  return primary && !event.altKey && !event.shiftKey && !event.defaultPrevented && !event.repeat &&
    !event.isComposing && event.keyCode !== 229 && event.key.toLowerCase() === 't'
}

export function openTypefaceSelect(select: HTMLElement | null): boolean {
  if (!select) return false
  if (select instanceof HTMLSelectElement) {
    if (select.disabled) return false
    select.focus()
    if (document.activeElement !== select) return false
    try { select.showPicker?.() }
    catch (error) {
      // Embedded or less capable browsers can still navigate the focused select
      // even when the native popup requires a different activation context.
      if (!(error instanceof DOMException)) throw error
    }
    return true
  }
  const trigger = select.matches('button') ? select as HTMLButtonElement
    : select.querySelector<HTMLButtonElement>('button.app-select-trigger, button.menu-select-trigger')
  if (!trigger || trigger.disabled) return false
  trigger.focus({ preventScroll: true })
  if (document.activeElement !== trigger) return false
  trigger.click()
  return true
}

/** macOS Sketch inserts text styles with Control+T. Windows/Linux use Ctrl+T
 * for Change Typeface while a text layer is selected, so reserve that chord
 * for the typeface menu there and insert a text style when no text layer owns
 * it. This keeps both actions reachable without a Win-only Meta requirement. */
export function sketchTextStyleInsertionChord(
  event: Pick<ShortcutKey, 'code' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'>,
  platform: ShortcutPlatform = shortcutPlatform(),
  hasTextSelection = false,
): boolean {
  if (event.code !== 'KeyT' || !event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return false
  return platform === 'mac' || !hasTextSelection
}
