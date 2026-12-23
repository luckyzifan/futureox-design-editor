// #2956: on Linux the Sketch View menu hangs from the window. At 1440×940 it ran
// past the bottom edge and drew "Interface Scale" and "Toggle Full Screen" on the
// desktop. #2902 folded the eight asset rows into one submenu; this pins the
// resulting row count to the window it was reported in.
import test from 'node:test'
import assert from 'node:assert/strict'
import { buildViewMenu } from '../src/application-menu.mjs'

// GTK dropdown pitch derived from the report, not measured here: at b6420c6a1 the
// menu had 31 items and 4 separators and spilled over by two items and a
// separator in a 940 px window below a 37 px menu bar, which puts one item at
// 30-31 px. Separators take about 10 px.
const ITEM_PITCH = 31, SEPARATOR_PITCH = 10, MENU_BAR = 37, WINDOW_HEIGHT = 940
const sketchView = { prototyping: false, selection: true, highlight: true, guides: true, rulers: false, grid: false, layout: false, minimap: false, comments: false, resolved: false, commandBar: 'Mod+K' }
const ASSET_ROWS = ['Components', 'Text Styles', 'Layer Styles', 'Colors', 'Frame Templates', 'Graphic Templates', 'Show as Grid', 'Show as List']
const ASSET_COMMANDS = ['sketch-assets-symbols', 'sketch-assets-text', 'sketch-assets-layer', 'sketch-assets-color', 'sketch-assets-frames', 'sketch-assets-graphics', 'sketch-assets-view-grid', 'sketch-assets-view-list']

function sketchViewMenu(platform, sent = []) {
  return buildViewMenu({ platform, guiTest: false, captureGuiScreenshot() {}, figmaMenu: false, sketchMenu: true, sketchView, figmaPropertyLabels: false, sendCommand: command => sent.push(command) }).submenu
}
function measure(rows) {
  const items = rows.filter(row => row.type !== 'separator').length
  const separators = rows.length - items
  return { items, separators, height: items * ITEM_PITCH + separators * SEPARATOR_PITCH + MENU_BAR }
}

test('the Linux Sketch View menu stays inside a 940 px window at the reported row pitch', () => {
  const { items, separators, height } = measure(sketchViewMenu('linux'))
  assert.equal(items, 25)
  assert.ok(sketchViewMenu('linux').find(row => row.label === 'Canvas Display')?.submenu.some(row => row.label === 'Lock Guides'))
  assert.equal(separators, 4)
  assert.ok(height <= WINDOW_HEIGHT, `${items} items and ${separators} separators draw ${height} px including the menu bar`)
})

test('Linux keeps the eight asset rows in one submenu and every row still sends its command', () => {
  const sent = []
  const view = sketchViewMenu('linux', sent)
  for (const label of ASSET_ROWS) assert.ok(!view.some(row => row.label === label), `${label} is no longer a top-level View row`)
  const browse = view.find(row => row.label === 'Browse Assets')
  assert.deepEqual(browse.submenu.map(row => row.label), ASSET_ROWS)
  browse.submenu.forEach(row => row.click())
  assert.deepEqual(sent, ASSET_COMMANDS)
  assert.ok(view.at(-2).type === 'separator' && view.at(-3).label === 'Interface Scale')
})

test('the row count that overflowed the window exceeds the budget, so the budget is not vacuous', () => {
  // Before the submenu the eight asset rows were top-level rows.
  const { items, separators } = measure(sketchViewMenu('linux'))
  const before = { items: items - 1 + ASSET_ROWS.length, separators }
  assert.ok(before.items * ITEM_PITCH + before.separators * SEPARATOR_PITCH + MENU_BAR > WINDOW_HEIGHT)
  // Windows still shows those rows at the top level; its native menu is shorter per row.
  assert.equal(measure(sketchViewMenu('win32')).items, before.items)
})
