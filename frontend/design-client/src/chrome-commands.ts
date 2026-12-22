/** Shell chrome commands (UI visibility, panels, interface scale) live in the
 * mounted App, not in the document model. Keyboard, native menu and ⌘K share
 * this one bridge so each chord runs exactly once. */
export type ChromeCommand = 'toggle-ui' | 'minimize-ui' |
  'toggle-left-sidebar' | 'toggle-right-inspector' | 'toggle-both-sidebars' |
  'sketch-design-tab' | 'sketch-prototype-tab' |
  'show-layers-panel' | 'show-assets-panel' | 'show-libraries-panel' |
  'show-design-panel' | 'show-prototype-panel' | 'show-inspect-panel' |
  'interface-scale-in' | 'interface-scale-out' | 'interface-scale-reset' |
  'figma-run-last-plugin'
type ChromeHandlers = Readonly<Record<ChromeCommand, () => boolean>>

let handlers: ChromeHandlers | undefined

export function registerChromeCommands(next: ChromeHandlers | undefined) {
  handlers = next
}

export function runChromeCommand(command: ChromeCommand): boolean {
  return handlers?.[command]() ?? false
}

const chromeCommands = new Set<string>([
  'toggle-ui', 'minimize-ui',
  'toggle-left-sidebar', 'toggle-right-inspector', 'toggle-both-sidebars',
  'sketch-design-tab', 'sketch-prototype-tab',
  'show-layers-panel', 'show-assets-panel', 'show-libraries-panel',
  'show-design-panel', 'show-prototype-panel', 'show-inspect-panel',
  'interface-scale-in', 'interface-scale-out', 'interface-scale-reset',
  'figma-run-last-plugin',
])

export function isChromeCommand(command: string): command is ChromeCommand {
  return chromeCommands.has(command)
}
