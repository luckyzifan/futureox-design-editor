/** Shell chrome commands (UI visibility/minimize) live in the mounted App, not
 * in the document model. Keyboard, native menu and ⌘K share this one bridge so
 * each chord runs exactly once. */
export type ChromeCommand = 'toggle-ui' | 'minimize-ui'
type ChromeHandlers = Readonly<Record<ChromeCommand, () => boolean>>

let handlers: ChromeHandlers | undefined

export function registerChromeCommands(next: ChromeHandlers | undefined) {
  handlers = next
}

export function runChromeCommand(command: ChromeCommand): boolean {
  return handlers?.[command]() ?? false
}

export function isChromeCommand(command: string): command is ChromeCommand {
  return command === 'toggle-ui' || command === 'minimize-ui'
}