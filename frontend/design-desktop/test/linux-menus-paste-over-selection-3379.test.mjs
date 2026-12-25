// Pure native menu template/localization contract for #3379. Not a Linux
// Electron GUI acceptance test: Chromium views menus size the widest
// label+accelerator row to the same column width, so Paste Over Selection in
// the Chinese Figma Edit menu reserves trailing non-breaking spaces to keep
// Ctrl+Shift+V separated from the localized Paste Over Selection label.
import test from 'node:test'
import assert from 'node:assert/strict'
import { buildApplicationMenuTemplate } from '../src/app-menu-template.mjs'
import { buildViewMenu } from '../src/application-menu.mjs'

const sketchView = {
  prototyping: false, selection: true, highlight: true, guides: true, rulers: false,
  grid: false, layout: false, minimap: false, comments: false, resolved: false,
  commandBar: 'Mod+K', renameFormat: false,
}
const RESERVED_LABEL = '粘贴到所选图层上方\u00a0\u00a0'

function applicationMenu({ platform = 'linux', interfaceMode = 'figma', interfaceLocale = 'zh-CN', sent = [] } = {}) {
  const sketchMenu = interfaceMode === 'sketch', figmaMenu = interfaceMode === 'figma'
  const viewMenu = buildViewMenu({
    platform, guiTest: false, captureGuiScreenshot: () => {}, figmaMenu, sketchMenu,
    sketchView, figmaPropertyLabels: false, sendCommand: command => sent.push(command),
  })
  return buildApplicationMenuTemplate({
    platform, interfaceMode, interfaceLocale, figmaKeyboardLayout: 'us-qwerty',
    sketchMenu, figmaMenu, sketchView, pendingFiles: [],
    editHistory: { canUndo: false, canRedo: false },
    sketchLibrarySwap: 'none', sketchPrototypeMenu: {}, sketchLibraryEdit: 'none',
    sketchFrameOrder: 'ltr', sketchSmartLayoutPause: null, sketchPathAction: 'close',
    viewMenu, localPlugins: [], launchDeclaredPlugin: () => {},
    automationMenu: { label: 'Automation', submenu: [] },
    sendCommand: command => sent.push(command), openFromFileMenu: async () => {},
    reportWindowError: () => {}, onCloseWindow: () => {},
  })
}

const editMenu = (template, label = '编辑') => template.find(item => item.label === label)?.submenu

test('#3379 Linux Chinese Figma Edit menu reserves space before Ctrl+Shift+V without changing other rows', () => {
  const sent = []
  const edit = editMenu(applicationMenu({ platform: 'linux', interfaceLocale: 'zh-CN', sent }))
  assert.ok(edit)
  const paste = edit.find(item => item.label === RESERVED_LABEL)
  assert.ok(paste, 'Paste Over Selection should keep the reserved label spacing')
  assert.equal(paste.label, RESERVED_LABEL)
  assert.equal(paste.label.trimEnd(), '粘贴到所选图层上方')
  assert.equal(paste.accelerator, 'CmdOrCtrl+Shift+V')
  assert.equal(paste.preserveLabel, undefined)
  assert.equal(edit.some(item => item.label === '粘贴到所选图层上方'), false)
  assert.equal(edit.filter(item => typeof item.label === 'string' && item.label.endsWith('\u00a0')).length, 1)
  assert.equal(edit.find(item => item.label === '粘贴并替换')?.accelerator, 'CmdOrCtrl+Shift+R')
  assert.equal(edit.find(item => item.label === '创建副本')?.accelerator, 'CmdOrCtrl+D')
  assert.equal(edit.find(item => item.label === '全选')?.accelerator, 'CmdOrCtrl+A')
  sent.length = 0
  paste.click()
  assert.deepEqual(sent, ['paste-over-selection'])
})

test('#3379 other platforms and English keep the plain Paste Over Selection label', () => {
  for (const [platform, interfaceLocale, menuLabel, label] of [
    ['darwin', 'zh-CN', '编辑', '粘贴到所选图层上方'],
    ['win32', 'zh-CN', '编辑', '粘贴到所选图层上方'],
    ['linux', 'en', 'Edit', 'Paste Over Selection'],
    ['darwin', 'en', 'Edit', 'Paste Over Selection'],
  ]) {
    const edit = editMenu(applicationMenu({ platform, interfaceLocale }), menuLabel)
    assert.ok(edit, `${platform} ${interfaceLocale}`)
    const item = edit.find(entry => entry.label === label)
    assert.ok(item, `${platform} ${interfaceLocale} Paste Over Selection`)
    assert.equal(item.accelerator, 'CmdOrCtrl+Shift+V')
    assert.equal(edit.some(entry => typeof entry.label === 'string' && entry.label.includes('\u00a0')), false)
  }
})

test('#3379 Sketch Paste submenu keeps its unreserved label on Linux Chinese', () => {
  const edit = editMenu(applicationMenu({ interfaceMode: 'sketch', platform: 'linux', interfaceLocale: 'zh-CN' }))
  assert.ok(edit)
  const pasteMenu = edit.find(item => item.label === '粘贴')?.submenu
  assert.ok(pasteMenu)
  const item = pasteMenu.find(entry => entry.label === '粘贴到所选图层上方')
  assert.ok(item)
  assert.equal(item.accelerator, 'CmdOrCtrl+Shift+V')
  assert.equal(pasteMenu.some(entry => typeof entry.label === 'string' && entry.label.includes('\u00a0')), false)
})
