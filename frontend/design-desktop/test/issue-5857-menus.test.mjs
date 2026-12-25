// Focused pure menu/template contracts for #5857 (Widgets + Plugins Development).
// Mock templates only; not a live Electron GUI acceptance test.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { buildApplicationMenuTemplate, linuxCommandMenu } from '../src/app-menu-template.mjs'
import { buildViewMenu } from '../src/application-menu.mjs'

const dir = path.dirname(fileURLToPath(import.meta.url))
const preloadSource = fs.readFileSync(path.join(dir, '../src/preload.cjs'), 'utf8')
const sketchView = {
  prototyping: false, selection: true, highlight: true, guides: true, rulers: false,
  grid: false, layout: false, minimap: false, comments: false, resolved: false,
  commandBar: 'Mod+K', renameFormat: false,
}

function build(interfaceMode = 'figma', interfaceLocale = 'en') {
  const sent = []
  const sendCommand = command => sent.push(command)
  const sketchMenu = interfaceMode === 'sketch'
  const figmaMenu = interfaceMode === 'figma'
  const viewMenu = buildViewMenu({
    platform: 'darwin', guiTest: false, captureGuiScreenshot: () => {}, figmaMenu, sketchMenu, sketchView,
    figmaPropertyLabels: false, sendCommand,
  })
  const templates = buildApplicationMenuTemplate({
    platform: 'darwin', interfaceMode, interfaceLocale, figmaKeyboardLayout: 'us-qwerty',
    sketchMenu, figmaMenu, sketchView, pendingFiles: [],
    editHistory: { canUndo: true, canRedo: true }, sketchLibrarySwap: 'none',
    sketchPrototypeMenu: {}, sketchLibraryEdit: 'none', sketchFrameOrder: 'ltr',
    sketchSmartLayoutPause: null, sketchPathAction: 'close', viewMenu,
    localPlugins: [], launchDeclaredPlugin: () => {},
    automationMenu: { label: 'Automation', submenu: [] },
    sendCommand, openFromFileMenu: async () => {}, onCloseTab: () => {}, onCloseWindow: () => {},
  })
  return { templates, sent, sendCommand }
}

function menu(templates, label) {
  const found = templates.find(item => item.label === label)
  assert.ok(found, `missing menu ${label}`)
  return found
}

function leaf(items, label) {
  const found = items.find(item => item.label === label)
  assert.ok(found, `missing menu item ${label}`)
  return found
}

test('#5857 Figma Widgets menu exposes manifest import, management and select-all widgets', () => {
  const { templates, sent } = build('figma', 'en')
  const widgets = menu(templates, 'Widgets')
  assert.deepEqual(widgets.submenu.filter(item => item.type !== 'separator').map(item => item.label),
    ['Import widget from manifest…', 'Manage widgets…', 'Select all widgets'])
  const expected = [
    ['Import widget from manifest…', 'figma-import-widget'],
    ['Manage widgets…', 'figma-manage-widgets'],
    ['Select all widgets', 'figma-select-all-widgets'],
  ]
  for (const [label, command] of expected) {
    leaf(widgets.submenu, label).click()
    assert.equal(sent.at(-1), command)
    assert.ok(preloadSource.includes(`'${command}'`), `preload must allowlist ${command}`)
  }
})

test('#5857 Figma Plugins Development submenu exposes manifest import, hot reload and console', () => {
  const { templates, sent } = build('figma', 'en')
  const plugins = menu(templates, 'Plugins')
  const development = leaf(plugins.submenu, 'Development')
  assert.deepEqual(development.submenu.map(item => item.label),
    ['Import plugin from manifest…', 'Hot reload plugin', 'Show/Hide console'])
  const expected = [
    ['Import plugin from manifest…', 'figma-import-plugin'],
    ['Hot reload plugin', 'figma-hot-reload-plugin'],
    ['Show/Hide console', 'figma-toggle-plugin-console'],
  ]
  for (const [label, command] of expected) {
    leaf(development.submenu, label).click()
    assert.equal(sent.at(-1), command)
    assert.ok(preloadSource.includes(`'${command}'`), `preload must allowlist ${command}`)
  }
})

test('#5857 Figma zh-CN localizes Widgets and Development entries; Sketch keeps its existing plugin menus', () => {
  const { templates: zh } = build('figma', 'zh-CN')
  const widgets = menu(zh, '小组件')
  assert.deepEqual(widgets.submenu.map(item => item.label),
    ['从清单导入小组件…', '管理小组件…', '选择所有小组件'])
  const plugins = menu(zh, '插件')
  const development = leaf(plugins.submenu, '开发')
  assert.deepEqual(development.submenu.map(item => item.label),
    ['从清单导入插件…', '热重载插件', '显示/隐藏控制台'])
  const { templates: sketch } = build('sketch', 'en')
  assert.equal(sketch.some(item => item.label === 'Widgets'), false)
  const sketchPlugins = menu(sketch, 'Plugins')
  assert.equal(sketchPlugins.submenu.some(item => item.label === 'Development'), false)
  assert.equal(sketchPlugins.submenu.some(item => item.label === 'Import plugin from manifest…'), false)
})

test('#5857 Linux command menu carries the same local Widgets and plugin development commands', () => {
  const rows = linuxCommandMenu({
    interfaceMode: 'figma', interfaceLocale: 'en', figmaKeyboardLayout: 'us-qwerty',
    sketchView, figmaPropertyLabels: false, editHistory: { canUndo: false, canRedo: false },
    sketchLibrarySwap: 'none', sketchPrototypeMenu: {}, sketchLibraryEdit: 'none',
    sketchFrameOrder: 'ltr', sketchSmartLayoutPause: null, sketchPathAction: 'close',
  }).flat()
  for (const [command, group] of [
    ['figma-import-widget', ''],
    ['figma-manage-widgets', ''],
    ['figma-select-all-widgets', ''],
    ['figma-import-plugin', 'Development'],
    ['figma-hot-reload-plugin', 'Development'],
    ['figma-toggle-plugin-console', 'Development'],
  ]) {
    const row = rows.find(entry => entry.command === command)
    assert.ok(row, `Linux menu missing ${command}`)
    assert.equal(row.group, group)
  }
})
