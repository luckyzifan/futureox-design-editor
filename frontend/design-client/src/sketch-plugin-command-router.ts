import type { DesktopBridge, DesktopCommand } from './desktop'
import type { Editor } from './engine'
import type { UiMode } from './interface-preference'
import { lastPluginLaunch } from './plugins/last-plugin'
import { requestSketchRunScript } from './sketch-run-script-session'
import { requestSketchWorkspaceAction } from './sketch-workspace-actions'
import { copySketchLayerIds, showSketchPluginsFolder } from './sketch-plugin-actions'
import { requestOpenCodeConnect } from './code-connect'
import { requestOpenWidgetCatalog, type PluginDevAction } from './plugins/open-plugins'
import { selectAllWidgets } from './plugins/widgets'

type PluginLaunch = { grant?: string; pluginId?: string; command?: string; token: number }
type PluginDevRequest = { action: PluginDevAction; token: number }
type PluginLaunchState = {
  setMenu: (open: boolean) => void
  setPluginPanelView: (view: 'plugins' | 'widgets' | null) => void
  setPluginLaunch: (value: PluginLaunch | null) => void
  pluginLaunchToken: { current: number }
  setPluginDevAction?: (value: PluginDevRequest | null) => void
  pluginDevToken?: { current: number }
}

/** Runs the last locally remembered plugin in the active layout's plugin panel. */
export function launchLastPlugin(options: PluginLaunchState & { uiMode?: UiMode }): boolean {
  const last = lastPluginLaunch(options.uiMode)
  if (!last) return false
  options.pluginLaunchToken.current += 1
  options.setMenu(false)
  options.setPluginPanelView('plugins')
  options.setPluginLaunch({ ...last, token: options.pluginLaunchToken.current })
  return true
}

function requestPluginDev(options: PluginLaunchState, action: PluginDevAction): boolean {
  options.setMenu(false)
  options.setPluginPanelView('plugins')
  const token = options.pluginDevToken ?? options.pluginLaunchToken
  if (options.setPluginDevAction && token) {
    token.current += 1
    options.setPluginDevAction({ action, token: token.current })
  }
  return true
}

/** Routes plugin menu commands to the existing local panel/editor actions. */
export function handleSketchPluginCommand(name: DesktopCommand | 'figma-code-connect', options: PluginLaunchState & {
  editor: Editor
  desktop?: DesktopBridge
  uiMode: UiMode
}): boolean {
  if (name === 'plugins') {
    options.setMenu(false)
    options.setPluginPanelView('plugins')
    return true
  }
  if (name === 'figma-run-last-plugin') {
    if (options.uiMode !== 'figma') return true
    launchLastPlugin(options)
    return true
  }
  if (name === 'figma-show-plugins-folder') {
    if (options.uiMode !== 'figma') return true
    void showSketchPluginsFolder(options.desktop)
    return true
  }
  if (name === 'figma-code-connect') {
    if (options.uiMode !== 'figma') return true
    options.setMenu(false)
    requestOpenCodeConnect()
    return true
  }
  if (name === 'figma-import-plugin' || name === 'figma-import-widget') {
    if (options.uiMode !== 'figma') return true
    return requestPluginDev(options, 'import-plugin')
  }
  if (name === 'figma-hot-reload-plugin') {
    if (options.uiMode !== 'figma') return true
    return requestPluginDev(options, 'hot-reload')
  }
  if (name === 'figma-toggle-plugin-console') {
    if (options.uiMode !== 'figma') return true
    return requestPluginDev(options, 'toggle-console')
  }
  if (name === 'figma-manage-widgets') {
    if (options.uiMode !== 'figma') return true
    options.setMenu(false)
    requestOpenWidgetCatalog()
    return true
  }
  if (name === 'figma-select-all-widgets') {
    if (options.uiMode !== 'figma') return true
    options.setMenu(false)
    selectAllWidgets(options.editor)
    return true
  }
  if (name !== 'sketch-run-script' && name !== 'sketch-run-last-plugin' && name !== 'sketch-show-plugins-folder' &&
      name !== 'sketch-start-mcp-server' && name !== 'sketch-copy-layer-id') return false
  if (options.uiMode !== 'sketch') return true
  if (name === 'sketch-run-script') {
    options.setMenu(false)
    requestSketchRunScript(options.editor)
  } else if (name === 'sketch-run-last-plugin') {
    launchLastPlugin(options)
  } else if (name === 'sketch-show-plugins-folder') {
    void showSketchPluginsFolder(options.desktop)
  } else if (name === 'sketch-start-mcp-server') {
    requestSketchWorkspaceAction(options.editor, 'start-mcp-server')
  } else if (name === 'sketch-copy-layer-id') {
    void copySketchLayerIds(options.editor, options.desktop)
  }
  return true
}
