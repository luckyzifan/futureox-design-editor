/** Shell chrome commands (UI visibility, panels, interface scale) live in the
 * mounted App, not in the document model. Keyboard, native menu and ⌘K share
 * this one bridge so each chord runs exactly once. */
export type ChromeCommand = 'toggle-ui' | 'minimize-ui' |
  'toggle-left-sidebar' | 'toggle-right-inspector' | 'toggle-both-sidebars' |
  'sketch-design-tab' | 'sketch-prototype-tab' |
  'show-layers-panel' | 'show-assets-panel' | 'show-libraries-panel' |
  'show-design-panel' | 'show-prototype-panel' | 'show-inspect-panel' |
  'interface-scale-in' | 'interface-scale-out' | 'interface-scale-reset' |
  'figma-run-last-plugin' | 'save-version-history' | 'sketch-run-script' | 'sketch-run-last-plugin'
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
  'figma-run-last-plugin', 'save-version-history', 'sketch-run-script', 'sketch-run-last-plugin',
])

export function isChromeCommand(command: string): command is ChromeCommand {
  return chromeCommands.has(command)
}

export interface SidebarChromeContext {
  uiMode: 'figma' | 'sketch'
  ready: () => boolean
  propertyPreviewActive: () => boolean
  commitPendingEdits: () => boolean
  uiHidden: boolean
  uiMinimized: boolean
  showLayers: boolean
  showInspector: boolean
  setUiHidden: (v: boolean) => void
  setUiMinimized: (v: boolean) => void
  setShowLayers: (v: boolean) => void
  setShowInspector: (v: boolean) => void
  togglePanel: (side: 'left' | 'right') => void
  onShowSketchTab: (tab: 'design' | 'prototype') => void
}

export function createSidebarChromeCommands(ctx: SidebarChromeContext) {
  const toggleSidebar = (side: 'left' | 'right') => {
    if (!ctx.ready() || (ctx.uiMode === 'sketch' && ctx.propertyPreviewActive())) return false
    if (ctx.uiMode === 'figma') {
      if (ctx.uiHidden) ctx.setUiHidden(false)
      if (ctx.uiMinimized) {
        ctx.setUiMinimized(false)
        ;(side === 'left' ? ctx.setShowLayers : ctx.setShowInspector)(true)
      } else ctx.togglePanel(side)
      return true
    }
    if (!ctx.commitPendingEdits()) return false
    if (ctx.uiMinimized) {
      ctx.setUiMinimized(false)
      ;(side === 'left' ? ctx.setShowLayers : ctx.setShowInspector)(true)
    } else ctx.togglePanel(side)
    return true
  }
  const toggleBothSidebars = () => {
    if (!ctx.ready() || (ctx.uiMode === 'sketch' && ctx.propertyPreviewActive())) return false
    if (ctx.uiMode === 'figma' && ctx.uiHidden) ctx.setUiHidden(false)
    if (ctx.uiMode === 'sketch' && !ctx.commitPendingEdits()) return false
    if (ctx.uiMode === 'sketch' && ctx.uiMinimized) {
      ctx.setUiMinimized(false); ctx.setShowLayers(true); ctx.setShowInspector(true)
    } else {
      const show = !(ctx.showLayers && ctx.showInspector)
      ctx.setShowLayers(show); ctx.setShowInspector(show)
    }
    return true
  }
  const showSketchTab = (tab: 'design' | 'prototype') => {
    if (ctx.uiMode !== 'sketch' || !ctx.ready() || ctx.propertyPreviewActive() || !ctx.commitPendingEdits()) return false
    ctx.onShowSketchTab(tab)
    ctx.setShowInspector(true)
    ctx.setUiMinimized(false)
    return true
  }
  return {
    'toggle-left-sidebar': () => toggleSidebar('left'),
    'toggle-right-inspector': () => toggleSidebar('right'),
    'toggle-both-sidebars': toggleBothSidebars,
    'sketch-design-tab': () => showSketchTab('design'),
    'sketch-prototype-tab': () => showSketchTab('prototype'),
  }
}
