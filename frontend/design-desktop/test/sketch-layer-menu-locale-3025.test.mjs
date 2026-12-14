// #3025: the Sketch Layer menu's Data submenu and Clip Content row were still
// drawn in English under a Chinese interface. The native template is
// English-sourced and localized by native-locale.mjs, so pin both locales here.
// This is a pure menu-template contract, not an Electron or Linux GUI check.
import test from 'node:test'
import assert from 'node:assert/strict'
import { buildApplicationMenuTemplate } from '../src/app-menu-template.mjs'
import { buildViewMenu } from '../src/application-menu.mjs'

const sketchView = {
  prototyping: false, selection: true, highlight: true, guides: true, rulers: false,
  grid: false, layout: false, minimap: false, comments: false, resolved: false,
  commandBar: 'Mod+K', renameFormat: false,
}

function layerMenu(interfaceLocale, platform = 'linux', sent = []) {
  const viewMenu = buildViewMenu({
    platform, guiTest: false, captureGuiScreenshot: () => {}, figmaMenu: false,
    sketchMenu: true, sketchView, figmaPropertyLabels: false, sendCommand: () => {},
  })
  const template = buildApplicationMenuTemplate({
    platform, interfaceMode: 'sketch', interfaceLocale, figmaKeyboardLayout: 'us-qwerty',
    sketchMenu: true, figmaMenu: false, sketchView, pendingFiles: [],
    editHistory: { canUndo: false, canRedo: false },
    sketchLibrarySwap: 'none', sketchPrototypeMenu: {}, sketchLibraryEdit: 'none',
    sketchFrameOrder: 'ltr', sketchSmartLayoutPause: null, sketchPathAction: 'close',
    viewMenu, localPlugins: [], launchDeclaredPlugin: () => {},
    automationMenu: { label: 'Automation', submenu: [] },
    sendCommand: command => sent.push(command), openFromFileMenu: async () => {},
    reportWindowError: () => {}, onCloseWindow: () => {},
  })
  const layer = template.find(entry => entry.label === (interfaceLocale === 'en' ? 'Layer' : '图层'))
  assert.ok(layer, `${interfaceLocale} Layer menu should exist`)
  return layer.submenu
}

test('Chinese Sketch Layer menu localizes Data, its rows and Clip Content', () => {
  const rows = layerMenu('zh-CN')
  const data = rows.find(row => row.label === '数据')
  assert.ok(data, 'Layer > 数据 should exist')
  assert.deepEqual(data.submenu.map(row => row.label), ['刷新数据', '数据源…'])
  assert.equal(rows.find(row => row.label === '裁剪内容')?.click !== undefined, true)
  for (const english of ['Data', 'Refresh Data', 'Data Source…', 'Clip Content'])
    assert.equal(rows.some(row => row.label === english), false, `${english} should not leak into the Chinese Layer menu`)
})

test('English Sketch Layer menu keeps the original Data and Clip Content labels', () => {
  const rows = layerMenu('en')
  const data = rows.find(row => row.label === 'Data')
  assert.ok(data, 'Layer > Data should exist in English')
  assert.deepEqual(data.submenu.map(row => row.label), ['Refresh Data', 'Data Source…'])
  assert.equal(rows.some(row => row.label === 'Clip Content'), true)
  for (const chinese of ['数据', '刷新数据', '数据源…', '裁剪内容'])
    assert.equal(rows.some(row => row.label === chinese), false, `${chinese} should not leak into the English Layer menu`)
})

test('localized Data and Clip Content rows keep sending the same commands', () => {
  for (const interfaceLocale of ['zh-CN', 'en']) {
    const sent = []
    const rows = layerMenu(interfaceLocale, 'linux', sent)
    const data = rows.find(row => row.label === (interfaceLocale === 'en' ? 'Data' : '数据'))
    const clip = rows.find(row => row.label === (interfaceLocale === 'en' ? 'Clip Content' : '裁剪内容'))
    assert.ok(data && clip, `${interfaceLocale} rows should exist`)
    data.submenu[0].click()
    data.submenu[1].click()
    clip.click()
    assert.deepEqual(sent, ['sketch-refresh-data', 'sketch-data-populate', 'sketch-clip-content'], interfaceLocale)
  }
})
