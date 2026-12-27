// Windows desktop shell helpers: native theme window background sync and
// taskbar Jump List tasks (Issue #2023). Pure functions so Node unit tests
// can verify policy without an Electron display server.

export const LIGHT_WINDOW_BACKGROUND = '#e8eaee'
export const DARK_WINDOW_BACKGROUND = '#1e1e1e'
export const HIGH_CONTRAST_DARK_BACKGROUND = '#000000'
export const HIGH_CONTRAST_LIGHT_BACKGROUND = '#ffffff'

export function windowBackgroundColor(theme) {
  if (theme?.shouldUseHighContrastColors) {
    return theme.shouldUseDarkColors ? HIGH_CONTRAST_DARK_BACKGROUND : HIGH_CONTRAST_LIGHT_BACKGROUND
  }
  return theme?.shouldUseDarkColors ? DARK_WINDOW_BACKGROUND : LIGHT_WINDOW_BACKGROUND
}

export function windowsJumpListTasks({ execPath, locale = 'zh-CN' } = {}) {
  if (!execPath || typeof execPath !== 'string') return []
  const en = typeof locale === 'string' && /^en(?:[-_]|$)/i.test(locale.trim())
  return [
    {
      program: execPath,
      arguments: '--jump-new',
      iconPath: execPath,
      iconIndex: 0,
      title: en ? 'New Design' : '新建设计',
      description: en ? 'Create a new design document' : '创建新的设计文档',
    },
    {
      program: execPath,
      arguments: '--jump-open',
      iconPath: execPath,
      iconIndex: 0,
      title: en ? 'Open Design File…' : '打开设计文件…',
      description: en ? 'Open an existing design file' : '打开已有设计文件',
    },
  ]
}

export function jumpListCommandFromArgv(argv) {
  if (!Array.isArray(argv)) return undefined
  if (argv.includes('--jump-new')) return 'new'
  if (argv.includes('--jump-open')) return 'open'
  return undefined
}
