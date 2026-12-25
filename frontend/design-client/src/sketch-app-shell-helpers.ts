/** Small shell bridges extracted from App to keep the existing renderer file
 * within its ratchet line budget. Presentation and local preferences only. */
import { desktopBridge, type DesktopBridge } from './desktop'
import type { DesktopSession } from './desktop-session'
import type { Editor } from './engine'
import { interfacePreference, type UiMode } from './interface-preference'
import { modalOwnsKeyboard } from './modal-keyboard'
import { pluginLaunchGrant } from './plugins/open-plugins'
import { requestCommandSearch } from './command-search-session'
import type { SketchReplacementTarget } from './SketchReplacementDialog'
import { handleSketchPluginCommand } from './sketch-plugin-command-router'

type Launch = { grant?: string; pluginId?: string; command?: string; token: number }
type PluginChromeContext = {
  editor: Editor
  desktop?: DesktopBridge
  uiMode: UiMode
  showHome: boolean
  menu: boolean
  ready: boolean
  switching: boolean
  largeDocument: unknown
  source?: unknown
  setMenu: (open: boolean) => void
  setPluginPanelView: (view: 'plugins' | 'widgets' | null) => void
  setPluginLaunch: (value: Launch | null) => void
  pluginLaunchToken: { current: number }
}

export function pluginChromeHandlers(context: PluginChromeContext) {
  const guarded = (command: 'figma-run-last-plugin' | 'sketch-run-script' | 'sketch-run-last-plugin', mode: UiMode) => () =>
    context.uiMode === mode && !context.showHome && !context.menu && context.ready &&
    !context.switching && !context.largeDocument && !context.source &&
    !modalOwnsKeyboard(document.activeElement) &&
    handleSketchPluginCommand(command, {
      editor: context.editor,
      desktop: context.desktop,
      uiMode: context.uiMode,
      setMenu: context.setMenu,
      setPluginPanelView: context.setPluginPanelView,
      setPluginLaunch: context.setPluginLaunch,
      pluginLaunchToken: context.pluginLaunchToken,
    })
  return {
    'figma-run-last-plugin': guarded('figma-run-last-plugin', 'figma'),
    'sketch-run-script': guarded('sketch-run-script', 'sketch'),
    'sketch-run-last-plugin': guarded('sketch-run-last-plugin', 'sketch'),
  } as const
}

export function pluginLaunchDetail(detail: { grant?: string; command?: string; view?: string } | undefined) {
  const widgets = detail?.view === 'widgets'
  const grant = widgets ? undefined : pluginLaunchGrant(detail?.grant)
  const command = typeof detail?.command === 'string' && detail.command.length > 0 && detail.command.length <= 80 &&
    !/[\u0000-\u001f\u007f]/.test(detail.command) ? detail.command : undefined
  return { widgets, grant, command }
}

export async function openHomeDocumentInPreferredWindow(
  id: string,
  desktopSession: DesktopSession | null | undefined,
  fallback: (id: string) => Promise<boolean | 'pending'>,
): Promise<boolean | 'pending'> {
  const live = desktopBridge()?.live
  if (desktopSession && interfacePreference.getSnapshot().documentWindows === 'separate' && live?.openWindow) {
    if (typeof desktopSession.save === 'function' && !(await desktopSession.save())) return false
    const result = await live.openWindow({ id })
    if (result.status === 'ok') return 'pending'
    if (result.status === 'cancelled') return false
    throw new Error(result.message)
  }
  return fallback(id)
}

export function requestSketchReplacementFlow(
  current: SketchReplacementTarget,
  setReplacement: (value: SketchReplacementTarget | null) => void,
) {
  if (interfacePreference.getSnapshot().commandBarReplacesComponents) {
    requestCommandSearch(document.activeElement, 'components', current.kind === 'symbol' ? 'component' : current.kind)
    setReplacement(null)
  } else setReplacement(current)
}
