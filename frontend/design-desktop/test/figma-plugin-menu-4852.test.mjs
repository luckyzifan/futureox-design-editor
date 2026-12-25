// Native Figma plugin menu and accelerator contracts for #4852.
// Not a live Electron GUI acceptance test.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { buildApplicationMenuTemplate, linuxCommandMenu } from '../src/app-menu-template.mjs'
import { buildViewMenu } from '../src/application-menu.mjs'
import { nativeShortcutRoute } from '../src/keyboard-shortcuts.mjs'

const dir = path.dirname(fileURLToPath(import.meta.url))
const preloadSource = fs.readFileSync(path.join(dir, '../src/preload.cjs'), 'utf8')
const sketchView = {
  prototyping: false, selection: true, highlight: true, guides: true, rulers: false,
  grid: false, layout: false, minimap: false, comments: false, resolved: false,
  commandBar: 'Mod+K', renameFormat: false,
}

function buildMenu(interfaceMode, interfaceLocale = 'en', platform = 'darwin') {
  const sent = []
  const sendCommand = command => sent.push(command)
  const sketchMenu = interfaceMode === 'sketch'
  const figmaMenu = interfaceMode === 'figma'
  const viewMenu = buildViewMenu({
    platform, guiTest: false, captureGuiScreenshot: () => {}, figmaMenu, sketchMenu, sketchView,
    figmaPropertyLabels: false, sendCommand,
  })
  const templates = buildApplicationMenuTemplate({
    platform, interfaceMode, interfaceLocale, figmaKeyboardLayout: 'us-qwerty',
    sketchMenu, figmaMenu, sketchView, pendingFiles: [],
    editHistory: { canUndo: true, canRedo: true }, sketchLibrarySwap: 'none',
    sketchPrototypeMenu: {}, sketchLibraryEdit: 'none', sketchFrameOrder: 'ltr',
    sketchSmartLayoutPause: null, sketchPathAction: 'close', viewMenu,
    localPlugins: [], launchDeclaredPlugin: grant => sent.push(`launch:${grant}`),
    automationMenu: { label: 'Automation', submenu: [] },
    sendCommand, openFromFileMenu: async () => {}, onCloseTab: () => {}, onCloseWindow: () => {},
  })
  return { templates, sent }
}

function itemByPath(templates, pathParts) {
  let items = templates
  let found
  for (const part of pathParts) {
    found = items.find(item => item.label === part)
    assert.ok(found, `Missing menu path ${pathParts.join(' > ')}`)
    items = found.submenu
  }
  return found
}

test('#4852 Figma Plugins menu exposes Run Last Plugin with the platform accelerator and routes it through preload', () => {
  for (const [platform, accelerator] of [
    ['darwin', 'Alt+Command+P'],
    ['win32', 'Alt+Ctrl+P'],
    ['linux', 'Alt+Ctrl+P'],
  ]) {
    const { templates, sent } = buildMenu('figma', 'en', platform)
    const plugins = templates.find(item => item.label === 'Plugins')
    assert.ok(plugins)
    assert.deepEqual(plugins.submenu.filter(item => item.type !== 'separator').map(item => item.label), ['Open plugin host…', 'Run Last Plugin', 'Show Plugins Folder', 'Code Connect…', 'Development'])
    const item = itemByPath(templates, ['Plugins', 'Run Last Plugin'])
    assert.equal(item.accelerator, accelerator)
    assert.equal(item.registerAccelerator, false)
    item.click()
    assert.deepEqual(sent, ['figma-run-last-plugin'])
    const codeConnect = itemByPath(templates, ['Plugins', 'Code Connect…'])
    codeConnect.click()
    assert.deepEqual(sent, ['figma-run-last-plugin', 'figma-code-connect'])
  }
  assert.ok(preloadSource.includes("'figma-run-last-plugin'"), 'preload must allowlist figma-run-last-plugin')
  assert.ok(preloadSource.includes("'figma-code-connect'"), 'preload must allowlist figma-code-connect')
})

test('#4852 Figma zh-CN Plugins menu localizes Run Last Plugin and Linux app menu exposes the shortcut', () => {
  const { templates } = buildMenu('figma', 'zh-CN', 'linux')
  assert.equal(itemByPath(templates, ['插件', '运行上一个插件']).label, '运行上一个插件')
  assert.equal(itemByPath(templates, ['插件', '打开插件宿主…']).label, '打开插件宿主…')
  const groups = linuxCommandMenu({
    interfaceMode: 'figma', interfaceLocale: 'zh-CN', figmaKeyboardLayout: 'us-qwerty',
    sketchView, figmaPropertyLabels: false, editHistory: { canUndo: false, canRedo: false },
    sketchLibrarySwap: 'none', sketchPrototypeMenu: {}, sketchLibraryEdit: 'none',
    sketchFrameOrder: 'ltr', sketchSmartLayoutPause: null, sketchPathAction: 'close',
  })
  const rows = groups.flat()
  const row = rows.find(entry => entry.command === 'figma-run-last-plugin')
  assert.ok(row, 'Linux app menu should expose figma-run-last-plugin')
  assert.equal(row.label, '运行上一个插件')
  assert.equal(row.shortcut, 'Alt+Ctrl+P')
  assert.ok(rows.find(entry => entry.command === 'figma-code-connect'), 'Linux app menu should expose figma-code-connect')
})

test('#4852 Windows/Linux Alt+Ctrl+P stays renderer-owned while macOS has no competing native command', () => {
  const input = (key, code, extra = {}) => ({
    type: 'keyDown', key, code, control: false, meta: false, alt: false, shift: false,
    isAutoRepeat: false, isComposing: false, ...extra,
  })
  for (const platform of ['win32', 'linux']) {
    assert.deepEqual(nativeShortcutRoute(input('p', 'KeyP', { control: true, alt: true }), platform, 'figma'), { suppressMenu: true, consume: false })
  }
  const mac = nativeShortcutRoute(input('π', 'KeyP', { meta: true, alt: true }), 'darwin', 'figma')
  assert.equal(mac.command, undefined)
  assert.equal(mac.consume, false)
})

test('#4852 Sketch keeps its existing Run Last Plugin accelerator and command', () => {
  const { templates, sent } = buildMenu('sketch', 'en', 'darwin')
  const item = itemByPath(templates, ['Plugins', 'Run Last Plugin'])
  assert.equal(item.accelerator, 'Control+Shift+R')
  item.click()
  assert.deepEqual(sent, ['sketch-run-last-plugin'])
  assert.equal(templates.find(menu => menu.label === 'Plugins').submenu.some(entry => entry.label === 'Run Last Plugin' && entry.accelerator === 'Alt+Ctrl+P'), false)
})
