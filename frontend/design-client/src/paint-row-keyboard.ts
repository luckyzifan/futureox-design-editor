import { shortcutPlatform } from './shortcut-profiles'

type PaintRowShortcut = Pick<KeyboardEvent, 'key' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey'>

/** A focused inspector paint row owns single-paint keys, so the canvas command
 * dispatcher must not also copy/paste/delete the whole layer. Other canvas
 * shortcuts (tools, nudge arrows, Space pan, command search) still pass through. */
export function paintRowOwnsKeyboard(target: EventTarget | null, event?: PaintRowShortcut | null): boolean {
  if (!event) return false
  const element = target as Element | null
  if (!element?.closest?.('[data-paint-row]')) return false
  if (element.closest?.('input,textarea,select,[contenteditable]:not([contenteditable="false"])')) return false
  const primary = shortcutPlatform() === 'mac' ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey
  if (primary && !event.altKey && event.key.toLowerCase() === 'z') return true
  const rowCommand = primary && !event.altKey && !event.shiftKey ? event.key.toLowerCase() : ''
  if (rowCommand === 'c' || rowCommand === 'v' || rowCommand === 'd') return true
  return !event.metaKey && !event.ctrlKey && !event.altKey && (event.key === 'Backspace' || event.key === 'Delete')
}
