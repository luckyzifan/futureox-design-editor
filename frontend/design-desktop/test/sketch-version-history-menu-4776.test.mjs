// Pure native menu template/localization contract for #4776.
// Not a live macOS Electron GUI acceptance test.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { buildApplicationMenuTemplate } from '../src/app-menu-template.mjs'
import { buildViewMenu } from '../src/application-menu.mjs'

const dir = path.dirname(fileURLToPath(import.meta.url))
const preloadSource = fs.readFileSync(path.join(dir, '../src/preload.cjs'), 'utf8')
const sketchView = {
  prototyping: false, selection: true, highlight: true, guides: true, rulers: false,
  grid: false, layout: false, minimap: false, comments: false, resolved: false,
  commandBar: 'Mod+K', renameFormat: false,
}

function buildSketchMenu(interfaceLocale) {
  const sent = []
  const sendCommand = command => sent.push(command)
  const viewMenu = buildViewMenu({
    platform: 'darwin', guiTest: false, captureGuiScreenshot: () => {},
    figmaMenu: false, sketchMenu: true, sketchView, figmaPropertyLabels: false, sendCommand,
  })
  const full = buildApplicationMenuTemplate({
    platform: 'darwin',
    interfaceMode: 'sketch',
    interfaceLocale,
    figmaKeyboardLayout: 'us-qwerty',
    sketchMenu: true,
    figmaMenu: false,
    sketchView,
    pendingFiles: [],
    editHistory: { canUndo: true, canRedo: true },
    sketchLibrarySwap: 'none',
    sketchPrototypeMenu: {},
    sketchLibraryEdit: 'none',
    sketchFrameOrder: 'ltr',
    sketchSmartLayoutPause: null,
    sketchPathAction: 'close',
    viewMenu,
    localPlugins: [],
    launchDeclaredPlugin: () => {},
    automationMenu: { label: 'Automation', submenu: [] },
    sendCommand,
    openFromFileMenu: async () => {},
    onNewWindow: () => {},
    onCloseTab: () => {},
    onCloseWindow: () => {},
  })
  return { full, sent }
}

test('#4776 Sketch native File menu exposes Show Version History and routes show-version-history', () => {
  const { full, sent } = buildSketchMenu('en')
  const file = full.find(menu => menu.label === 'File')
  assert.ok(file, 'Sketch File menu is missing')
  const item = file.submenu.find(entry => entry.label === 'Show Version History')
  assert.ok(item, 'Sketch File menu is missing Show Version History')
  item.click()
  assert.deepEqual(sent, ['show-version-history'])
  assert.ok(preloadSource.includes("'show-version-history'"), 'preload.cjs allowlist must include show-version-history')
  // Sketch does not gain the Figma-only save-to-version-history command.
  assert.equal(file.submenu.find(entry => entry.label === 'Save to Version History'), undefined)
})

test('#4776 Sketch native File menu localizes the version history entry in zh-CN', () => {
  const { full } = buildSketchMenu('zh-CN')
  const file = full.find(menu => menu.label === '文件' || menu.label === 'File')
  assert.ok(file, 'Sketch localized File menu is missing')
  const labels = (file.submenu ?? []).map(entry => entry.label).filter(Boolean)
  assert.ok(labels.includes('显示版本历史记录'))
  assert.ok(!labels.includes('Show Version History'))
})
