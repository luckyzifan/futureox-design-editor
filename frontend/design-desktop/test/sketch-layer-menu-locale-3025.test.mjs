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

function applicationMenu(interfaceLocale, platform = 'linux', sent = []) {
  const viewMenu = buildViewMenu({
    platform, guiTest: false, captureGuiScreenshot: () => {}, figmaMenu: false,
    sketchMenu: true, sketchView, figmaPropertyLabels: false, sendCommand: () => {},
  })
  return buildApplicationMenuTemplate({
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
}

function layerMenu(interfaceLocale, platform = 'linux', sent = []) {
  const template = applicationMenu(interfaceLocale, platform, sent)
  const layer = template.find(entry => entry.label === (interfaceLocale === 'en' ? 'Layer' : '图层'))
  assert.ok(layer, `${interfaceLocale} Layer menu should exist`)
  return layer.submenu
}

test('Chinese Sketch Layer menu localizes Data, its rows and Clip Content', () => {
  const rows = layerMenu('zh-CN')
  const data = rows.find(row => row.label === '数据')
  assert.ok(data, 'Layer > 数据 should exist')
  assert.deepEqual(data.submenu.filter(row => row.label).map(row => row.label), ['姓名', '职位', '城市', '本地头像', '平铺图案', '团队成员卡片 (JSON)', '刷新数据', '断开数据源', '数据源…'])
  assert.equal(rows.find(row => row.label === '裁剪内容')?.click !== undefined, true)
  for (const english of ['Data', 'Refresh Data', 'Data Source…', 'Clip Content'])
    assert.equal(rows.some(row => row.label === english), false, `${english} should not leak into the Chinese Layer menu`)
})

test('English Sketch Layer menu keeps the original Data and Clip Content labels', () => {
  const rows = layerMenu('en')
  const data = rows.find(row => row.label === 'Data')
  assert.ok(data, 'Layer > Data should exist in English')
  assert.deepEqual(data.submenu.filter(row => row.label).map(row => row.label), ['Names', 'Roles', 'Cities', 'Local Avatars', 'Tile Patterns', 'Team Member Cards (JSON)', 'Refresh Data', 'Disconnect from Data Source', 'Data Source…'])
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
    data.submenu.find(row => row.label === (interfaceLocale === 'en' ? 'Refresh Data' : '刷新数据')).click()
    data.submenu.find(row => row.label === (interfaceLocale === 'en' ? 'Data Source…' : '数据源…')).click()
    clip.click()
    assert.deepEqual(sent, ['sketch-refresh-data', 'sketch-data-populate', 'sketch-clip-content'], interfaceLocale)
  }
})

test('#3274 Linux Sketch Copy submenu uses consistent terminology without changing command IDs', () => {
  const template = applicationMenu('zh-CN')
  const copy = template.find(row => row.label === '编辑').submenu.find(row => row.label === '拷贝')
  assert.ok(copy)
  assert.deepEqual(copy.submenu.filter(row => row.label).map(row => row.label), ['拷贝', '拷贝属性', '拷贝 CSS 代码', '拷贝为 HTML', '拷贝 Tailwind CSS', '拷贝 SwiftUI 代码', '拷贝 Compose 代码', '拷贝 SVG 代码', '拷贝为 PNG'])
  assert.equal(copy.submenu[0].id, 'editor-copy')
  assert.equal(copy.submenu[1].id, 'editor-copy-properties')
  const english = applicationMenu('en').find(row => row.label === 'Edit').submenu.find(row => row.label === 'Copy')
  assert.deepEqual(english.submenu.filter(row => row.label).map(row => row.label), ['Copy', 'Copy Properties', 'Copy CSS Code', 'Copy as HTML', 'Copy Tailwind CSS', 'Copy SwiftUI Code', 'Copy Compose Code', 'Copy SVG Code', 'Copy as PNG'])
})

test('#3275 Chinese Sketch sizing, style and pin submenus have no English labels', () => {
  const rows = layerMenu('zh-CN')
  for (const name of ['宽度', '高度']) {
    const sizing = rows.find(row => row.label === name)
    assert.deepEqual(sizing.submenu.filter(row => row.label).map(row => row.label), [
      '固定', '适应', '填充', '相对', '调整尺寸以适应', '调整为填充',
    ])
  }
  const style = rows.find(row => row.label === '样式').submenu
  for (const label of ['将填充移到色调', '将填充复制到色调', '设为默认样式']) assert.ok(style.some(row => row.label === label), label)
  const pin = rows.find(row => row.label === '固定').submenu
  assert.deepEqual(pin.filter(row => row.label).map(row => row.label), [
    '自动固定', '自动固定内容', '固定到左侧', '固定到右侧', '固定到顶部', '固定到底部', '固定到全部', '不固定', '将固定恢复为默认值',
  ])
})
