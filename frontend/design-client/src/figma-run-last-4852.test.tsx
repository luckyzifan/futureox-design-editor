// @vitest-environment jsdom
// Issue #4852: Figma Plugins menu exposes Run Last Plugin and Alt+Ctrl+P routes
// to the remembered local plugin. Sketch keeps its existing Ctrl+Shift+R command.
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { buildAppMenuBarModel } from './app-menu-bar'
import { registerChromeCommands, type ChromeCommand } from './chrome-commands'
import { dispatchEditorShortcut } from './editor-shortcuts'
import { Editor } from './engine'
import { blank } from './model'
import { clearLastPlugin, lastPluginLaunch, rememberLastPlugin } from './plugins/last-plugin'
import { parsePluginLaunchCommand } from './plugins/open-plugins'
import { handleSketchPluginCommand } from './sketch-plugin-command-router'
import { resolveShortcut, shortcutLabel, type ShortcutContext, type ShortcutKey } from './shortcut-profiles'

beforeEach(() => {
  localStorage.clear()
  registerChromeCommands(undefined)
})
afterEach(() => {
  clearLastPlugin()
  localStorage.clear()
  registerChromeCommands(undefined)
  vi.restoreAllMocks()
})

const key = (value: string, code: string, modifiers: Partial<ShortcutKey> = {}): ShortcutKey => ({
  key: value, code, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false,
  repeat: false, isComposing: false, defaultPrevented: false, ...modifiers,
})

function launchOptions(uiMode: 'figma' | 'sketch', editor: Editor) {
  const state = {
    setMenu: vi.fn(),
    setPluginPanelView: vi.fn(),
    setPluginLaunch: vi.fn(),
    pluginLaunchToken: { current: 0 },
    uiMode,
    editor,
    desktop: undefined,
  }
  return state
}

test('#4852 Figma app menu carries Run Last Plugin without changing Sketch', () => {
  const figma = buildAppMenuBarModel('figma').find(menu => menu.id === 'plugins')!
  expect(figma.items.filter(item => item.type === 'command').map(item => [item.command, item.label.en, item.label['zh-CN']])).toEqual([
    ['plugins', 'Open plugin host…', '打开插件宿主…'],
    ['figma-run-last-plugin', 'Run Last Plugin', '运行上一个插件'],
    ['figma-show-plugins-folder', 'Show Plugins Folder', '显示插件文件夹'],
    ['figma-code-connect', 'Code Connect…', 'Code Connect…'],
    ['figma-import-plugin', 'Import plugin from manifest…', '从清单导入插件…'],
    ['figma-hot-reload-plugin', 'Hot reload plugin', '热重载插件'],
    ['figma-toggle-plugin-console', 'Show/Hide console', '显示/隐藏控制台'],
  ])
  const sketch = buildAppMenuBarModel('sketch').find(menu => menu.id === 'plugins')!
  const sketchCommands = sketch.items.flatMap(item => item.type === 'command' ? [item.command] : [])
  expect(sketchCommands).toContain('sketch-run-last-plugin')
  expect(sketchCommands).not.toContain('figma-run-last-plugin')
})

test('#4852 Alt+Ctrl+P resolves to Figma Run Last Plugin on Windows/Linux and Option+Command+P on macOS', async () => {
  for (const platform of ['windows', 'linux'] as const) {
    const context: ShortcutContext = { profile: 'figma-like', platform, desktop: true, uiMode: 'figma' }
    const chord = key('p', 'KeyP', { ctrlKey: true, altKey: true })
    expect(resolveShortcut(chord, context)?.command).toBe('figma-run-last-plugin')
    expect(shortcutLabel('figma-run-last-plugin', context)).toBe('Alt+Ctrl+P')
  }
  const mac: ShortcutContext = { profile: 'figma-like', platform: 'mac', desktop: true, uiMode: 'figma' }
  expect(resolveShortcut(key('π', 'KeyP', { metaKey: true, altKey: true }), mac)?.command).toBe('figma-run-last-plugin')
  expect(shortcutLabel('figma-run-last-plugin', mac)).toBe('⌥⌘P')

  const sketch: ShortcutContext = { profile: 'sketch-like', platform: 'windows', desktop: true, uiMode: 'sketch' }
  expect(resolveShortcut(key('p', 'KeyP', { ctrlKey: true, altKey: true }), sketch)?.command).toBe('sketch-show-prototyping')

  const called: string[] = []
  registerChromeCommands(new Proxy({}, {
    get: (_target, property) => () => { called.push(String(property)); return true },
  }) as Record<ChromeCommand, () => boolean>)
  const editor = new Editor(blank('Run Last Plugin shortcut'))
  try {
    const windows: ShortcutContext = { profile: 'figma-like', platform: 'windows', desktop: true, uiMode: 'figma' }
    const event = { ...key('p', 'KeyP', { ctrlKey: true, altKey: true }), target: null, preventDefault: vi.fn() }
    expect(await dispatchEditorShortcut(editor, event, windows)).toBe(true)
    expect(called).toEqual(['figma-run-last-plugin'])
    expect(event.preventDefault).toHaveBeenCalled()
  } finally { editor.dispose() }
})

test('#6101 plugin-launch commands validate grants and encoded command identifiers', () => {
  const grant = '44444444-4444-4444-8444-444444444610'
  expect(parsePluginLaunchCommand(`plugin-launch:${grant}`)).toEqual({ grant })
  expect(parsePluginLaunchCommand(`plugin-launch:${grant}|${encodeURIComponent('运行 / 命令')}`))
    .toEqual({ grant, command: '运行 / 命令' })
  expect(parsePluginLaunchCommand(`plugin-launch:${grant}|`)).toBeNull()
  expect(parsePluginLaunchCommand(`plugin-launch:${grant}|${encodeURIComponent('bad\u0007command')}`)).toBeNull()
  expect(parsePluginLaunchCommand(`plugin-launch:${grant}|${'x'.repeat(81)}`)).toBeNull()
  expect(parsePluginLaunchCommand('plugin-launch:not-a-grant')).toBeNull()
  expect(parsePluginLaunchCommand('figma-run-last-plugin')).toBeNull()
})

test('#6100 last-plugin accepts spaces, /, @ and CJK identifiers', () => {
  const grant = '33333333-3333-4333-8333-333333333610'
  const pluginId = '插件 / 名称 @ 团队'
  const command = '运行 / 命令 @ 测试'
  rememberLastPlugin({ grant, pluginId, command }, 'sketch')
  expect(lastPluginLaunch('sketch')).toEqual({ grant, pluginId, command })
  expect(lastPluginLaunch('figma')).toBeNull()
  rememberLastPlugin({ grant: 'not-a-grant', pluginId: 'bad\u0007control' }, 'sketch')
  expect(lastPluginLaunch('sketch')).toEqual({ grant, pluginId, command })
})

test('#4852 Figma and Sketch Run Last Plugin keep separate per-layout records', () => {
  const grant = '11111111-1111-4111-8111-111111111111'
  const sketchGrant = '22222222-2222-4222-8222-222222222222'
  rememberLastPlugin({ grant, pluginId: 'com.example.last', command: 'run' }, 'figma')
  expect(lastPluginLaunch('figma')).toEqual({ grant, pluginId: 'com.example.last', command: 'run' })
  expect(lastPluginLaunch('sketch')).toBeNull()
  const editor = new Editor(blank('Run Last Plugin commands'))
  try {
    const figma = launchOptions('figma', editor)
    expect(handleSketchPluginCommand('figma-run-last-plugin', figma)).toBe(true)
    expect(figma.setMenu).toHaveBeenCalledWith(false)
    expect(figma.setPluginPanelView).toHaveBeenCalledWith('plugins')
    expect(figma.setPluginLaunch).toHaveBeenCalledWith({ grant, pluginId: 'com.example.last', command: 'run', token: 1 })
    expect(figma.pluginLaunchToken.current).toBe(1)

    const figmaWithSketchCommand = launchOptions('figma', editor)
    expect(handleSketchPluginCommand('sketch-run-last-plugin', figmaWithSketchCommand)).toBe(true)
    expect(figmaWithSketchCommand.setPluginLaunch).not.toHaveBeenCalled()

    const sketchWithFigmaCommand = launchOptions('sketch', editor)
    expect(handleSketchPluginCommand('figma-run-last-plugin', sketchWithFigmaCommand)).toBe(true)
    expect(sketchWithFigmaCommand.setPluginLaunch).not.toHaveBeenCalled()

    // A Figma launch must not become Sketch's Run Last Plugin target.
    const sketchWithoutRecord = launchOptions('sketch', editor)
    expect(handleSketchPluginCommand('sketch-run-last-plugin', sketchWithoutRecord)).toBe(true)
    expect(sketchWithoutRecord.setPluginLaunch).not.toHaveBeenCalled()

    rememberLastPlugin({ grant: sketchGrant, pluginId: 'com.example.sketch', command: 'ask' }, 'sketch')
    const sketch = launchOptions('sketch', editor)
    expect(handleSketchPluginCommand('sketch-run-last-plugin', sketch)).toBe(true)
    expect(sketch.setMenu).toHaveBeenCalledWith(false)
    expect(sketch.setPluginPanelView).toHaveBeenCalledWith('plugins')
    expect(sketch.setPluginLaunch).toHaveBeenCalledWith({ grant: sketchGrant, pluginId: 'com.example.sketch', command: 'ask', token: 1 })

    const figmaStillOwnRecord = launchOptions('figma', editor)
    expect(handleSketchPluginCommand('figma-run-last-plugin', figmaStillOwnRecord)).toBe(true)
    expect(figmaStillOwnRecord.setPluginLaunch).toHaveBeenCalledWith({ grant, pluginId: 'com.example.last', command: 'run', token: 1 })
  } finally { editor.dispose() }
})
