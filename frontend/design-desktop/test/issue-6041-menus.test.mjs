// Native Sketch File/Edit menu contracts for issue #6041.
// Pure template checks; no live Electron window is opened.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { buildApplicationMenuTemplate } from '../src/app-menu-template.mjs'
import { buildViewMenu } from '../src/application-menu.mjs'

const sketchView = {
  prototyping: false, selection: true, highlight: true, guides: true, rulers: false,
  grid: false, layout: false, minimap: false, comments: false, resolved: false,
  commandBar: 'Mod+K', renameFormat: false,
}

function build(interfaceLocale = 'en', sketchLibrarySwap = 'all') {
  const sent = []
  const sendCommand = command => sent.push(command)
  const viewMenu = buildViewMenu({
    platform: 'darwin', guiTest: false, captureGuiScreenshot: () => {},
    figmaMenu: false, sketchMenu: true, sketchView, figmaPropertyLabels: false, sendCommand,
  })
  const template = buildApplicationMenuTemplate({
    platform: 'darwin', interfaceMode: 'sketch', interfaceLocale, figmaKeyboardLayout: 'us-qwerty',
    sketchMenu: true, figmaMenu: false, sketchView, pendingFiles: [],
    editHistory: { canUndo: true, canRedo: true }, sketchLibrarySwap,
    sketchPrototypeMenu: {}, sketchLibraryEdit: 'none', sketchFrameOrder: 'ltr',
    sketchSmartLayoutPause: null, sketchPathAction: 'close', viewMenu,
    localPlugins: [], launchDeclaredPlugin: () => {}, automationMenu: { label: 'Automation', submenu: [] },
    sendCommand, openFromFileMenu: async () => {}, reportWindowError: () => {},
    onCloseTab: () => {}, onCloseWindow: () => {},
  })
  return { template, sent }
}

test('#6041 Sketch File menu exposes Add as Library and Enable Library', () => {
  const { template, sent } = build('en')
  const file = template.find(menu => menu.label === 'File')
  assert.ok(file, 'File menu missing')
  for (const [label, command] of [
    ['Add as Library…', 'sketch-add-as-library'],
    ['Enable Library…', 'sketch-enable-library'],
  ]) {
    const item = file.submenu.find(entry => entry.label === label)
    assert.ok(item, `File menu missing ${label}`)
    item.click()
    assert.equal(sent.at(-1), command)
  }
  const zh = build('zh-CN').template.find(menu => menu.label === '文件' || menu.label === 'File')
  const labels = (zh?.submenu ?? []).map(item => item.label).filter(Boolean)
  assert.ok(labels.includes('添加为组件库…'))
  assert.ok(labels.includes('启用组件库…'))
})

test('#6041 Sketch Edit menu keeps Replace Library for Selected Items enabled for a selection', () => {
  const { template, sent } = build('en', 'selection')
  const edit = template.find(menu => menu.label === 'Edit')
  assert.ok(edit, 'Edit menu missing')
  const item = edit.submenu.find(entry => entry.id === 'sketch-replace-selected-library')
  assert.ok(item, 'Edit menu missing Replace Library for Selected Items')
  assert.equal(item.enabled, true)
  item.click()
  assert.equal(sent.at(-1), 'sketch-replace-selected-library')
  const preload = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '../src/preload.cjs'), 'utf8')
  assert.ok(preload.includes("'sketch-add-as-library'"))
  assert.ok(preload.includes("'sketch-enable-library'"))
})
