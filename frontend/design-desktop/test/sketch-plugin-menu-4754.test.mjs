// Native menu template contracts for Sketch plugin menu alignment (#4754).
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { buildApplicationMenuTemplate } from '../src/app-menu-template.mjs'
import { buildViewMenu } from '../src/application-menu.mjs'

const dir = path.dirname(fileURLToPath(import.meta.url))
const preloadSource = fs.readFileSync(path.join(dir, '../src/preload.cjs'), 'utf8')

function buildMenu(interfaceMode, interfaceLocale = 'en', localPlugins = []) {
  const sent = []
  const sendCommand = command => sent.push(command)
  const sketchMenu = interfaceMode === 'sketch'
  const figmaMenu = interfaceMode === 'figma'
  const sketchView = {
    prototyping: false, selection: true, highlight: true, guides: true, rulers: false,
    grid: false, layout: false, minimap: false, comments: false, resolved: false,
    commandBar: 'Mod+K', renameFormat: false,
  }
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
    localPlugins, launchDeclaredPlugin: grant => sent.push(`launch:${grant}`),
    automationMenu: { label: 'Automation', submenu: [{ label: 'Enable local automation (read-only)…', click: () => sendCommand('automation') }] },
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

test('#4754 Sketch Plugins menu exposes Run Script/Run Last/Manage/Show Folder/MCP/Developer Copy Layer ID with shortcuts and routes', () => {
  const { templates, sent } = buildMenu('sketch', 'en')
  const plugins = templates.find(item => item.label === 'Plugins')
  assert.ok(plugins)
  assert.deepEqual(plugins.submenu.filter(item => item.type !== 'separator').map(item => item.label), ['Run Script…', 'Run Last Plugin', 'Manage Plugins…', 'Show Plugins Folder', 'MCP', 'Developer'])
  assert.equal(itemByPath(templates, ['Plugins', 'Run Script…']).accelerator, 'Control+Shift+K')
  assert.equal(itemByPath(templates, ['Plugins', 'Run Last Plugin']).accelerator, 'Control+Shift+R')
  assert.equal(itemByPath(templates, ['Plugins', 'MCP', 'Start MCP Server']).label, 'Start MCP Server')
  assert.equal(itemByPath(templates, ['Plugins', 'Developer', 'Copy Layer ID']).label, 'Copy Layer ID')

  const expected = [
    [['Plugins', 'Run Script…'], 'sketch-run-script'],
    [['Plugins', 'Run Last Plugin'], 'sketch-run-last-plugin'],
    [['Plugins', 'Manage Plugins…'], 'plugins'],
    [['Plugins', 'Show Plugins Folder'], 'sketch-show-plugins-folder'],
    [['Plugins', 'MCP', 'Start MCP Server'], 'sketch-start-mcp-server'],
    [['Plugins', 'Developer', 'Copy Layer ID'], 'sketch-copy-layer-id'],
  ]
  for (const [parts, command] of expected) {
    const before = sent.length
    itemByPath(templates, parts).click()
    assert.equal(sent.at(-1), command)
    assert.equal(sent.length, before + 1)
    assert.ok(preloadSource.includes(`'${command}'`), `preload must allowlist ${command}`)
  }
  assert.equal(templates.some(item => item.label === 'Automation'), false, 'Sketch has no extra top-level Automation menu')
})

test('#4754 Figma mode retains Open plugin host and top-level Automation while Sketch localizes the new plugin items', () => {
  const { templates: figma } = buildMenu('figma', 'en')
  assert.equal(itemByPath(figma, ['Plugins', 'Open plugin host…']).label, 'Open plugin host…')
  assert.ok(figma.some(item => item.label === 'Automation'))

  const { templates: zh } = buildMenu('sketch', 'zh-CN')
  assert.equal(itemByPath(zh, ['插件', '运行脚本…']).label, '运行脚本…')
  assert.equal(itemByPath(zh, ['插件', '运行上一个插件']).label, '运行上一个插件')
  assert.equal(itemByPath(zh, ['插件', '管理插件…']).label, '管理插件…')
  assert.equal(itemByPath(zh, ['插件', '显示插件文件夹']).label, '显示插件文件夹')
  assert.equal(itemByPath(zh, ['插件', 'MCP', '启动 MCP 服务器']).label, '启动 MCP 服务器')
  assert.equal(itemByPath(zh, ['插件', '开发者', '拷贝图层 ID']).label, '拷贝图层 ID')
})
