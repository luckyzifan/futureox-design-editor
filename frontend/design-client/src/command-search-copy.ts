import type { InterfaceLocale, UiMode } from './interface-preference'

export const OPEN_PANEL_EVENT = 'futureox-open-panel'
export type CommandPanelTarget = 'variables' | 'history' | 'export' | 'dev-mode' | 'code-connect' | 'toggle-ui'
export function requestOpenPanel(panel: CommandPanelTarget) {
  if (typeof window === 'undefined') return
  window.dispatchEvent(new window.CustomEvent(OPEN_PANEL_EVENT, { detail: { panel } }))
}

/** Presentation only. Running a row always goes through the existing command routes. */
export const commandSearchText = {
  'zh-CN': {
    title: '运行…', label: '运行命令', search: '搜索命令', placeholder: '搜索命令…',
    empty: '没有匹配的命令', close: '关闭命令搜索', unavailable: '当前不能运行',
    filter: '筛选', allCommands: '全部命令', resultGroup: '命令分组',
  },
  en: {
    title: 'Run…', label: 'Run commands', search: 'Search for commands', placeholder: 'Search for commands…',
    empty: 'No matching commands', close: 'Close command search', unavailable: 'This command cannot run',
    filter: 'Filter', allCommands: 'All commands', resultGroup: 'Command groups',
  },
} as const

export function commandSearchCopy(mode: UiMode, locale: InterfaceLocale) {
  const base = commandSearchText[locale]
  if (mode === 'sketch') return base
  const title = locale === 'en' ? 'Quick actions' : '快速操作'
  return { ...base, title, label: title }
}
