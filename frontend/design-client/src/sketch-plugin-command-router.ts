import type { DesktopBridge, DesktopCommand } from './desktop'
import type { Editor } from './engine'
import type { UiMode } from './interface-preference'
import { lastPluginLaunch } from './plugins/last-plugin'
import { requestSketchRunScript } from './sketch-run-script-session'
import { requestSketchWorkspaceAction } from './sketch-workspace-actions'
import { copySketchLayerIds, showSketchPluginsFolder } from './sketch-plugin-actions'

export { SketchRunScriptDialog } from './SketchRunScriptDialog'

type PluginLaunch = { grant?: string; pluginId?: string; command?: string; token: number }

/** Routes Sketch plugin menu commands to the existing local panel/editor actions. */
export function handleSketchPluginCommand(name: DesktopCommand, options: {
  editor: Editor
  desktop?: DesktopBridge
  uiMode: UiMode
  setMenu: (open: boolean) => void
  setPluginPanelView: (view: 'plugins' | null) => void
  setPluginLaunch: (value: PluginLaunch | null) => void
  pluginLaunchToken: { current: number }
}): boolean {
  if (name === 'plugins') {
    options.setMenu(false)
    options.setPluginPanelView('plugins')
    return true
  }
  if (name !== 'sketch-run-script' && name !== 'sketch-run-last-plugin' && name !== 'sketch-show-plugins-folder' &&
      name !== 'sketch-start-mcp-server' && name !== 'sketch-copy-layer-id') return false
  if (options.uiMode !== 'sketch') return true
  if (name === 'sketch-run-script') {
    options.setMenu(false)
    requestSketchRunScript()
  } else if (name === 'sketch-run-last-plugin') {
    const last = lastPluginLaunch()
    if (!last) return true
    options.pluginLaunchToken.current += 1
    options.setMenu(false)
    options.setPluginPanelView('plugins')
    options.setPluginLaunch({ ...last, token: options.pluginLaunchToken.current })
  } else if (name === 'sketch-show-plugins-folder') {
    void showSketchPluginsFolder(options.desktop)
  } else if (name === 'sketch-start-mcp-server') {
    requestSketchWorkspaceAction(options.editor, 'start-mcp-server')
  } else if (name === 'sketch-copy-layer-id') {
    void copySketchLayerIds(options.editor, options.desktop)
  }
  return true
}
