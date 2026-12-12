/** A focused inspector paint row owns single-paint keys, so the canvas command
 * dispatcher must not also copy/paste/delete the whole layer. */
export function paintRowOwnsKeyboard(target: EventTarget | null): boolean {
  return !!(target as Element | null)?.closest?.('[data-paint-row]')
}