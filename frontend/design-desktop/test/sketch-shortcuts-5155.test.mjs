// Pure native menu/shortcut and preload allowlist checks for issue #5155.
// These are source/template checks, not Windows/Linux Electron GUI runs.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { buildApplicationMenuTemplate } from '../src/app-menu-template.mjs'
import { buildSketchMenus, buildViewMenu } from '../src/application-menu.mjs'
import { isSketchCommandBarShortcut } from '../src/keyboard-shortcuts.mjs'

const sketchView = {
  prototyping: false, selection: true, highlight: true, guides: true, rulers: false,
  grid: false, layout: false, minimap: false, comments: false, resolved: false,
  commandBar: 'Mod+K', renameFormat: false,
}

const leaf = (menuOrItems, label) => (Array.isArray(menuOrItems) ? menuOrItems : menuOrItems.submenu).find(item => item.label === label)
const submenu = (menu, label) => leaf(menu, label)?.submenu
const itemByPath = (template, path) => {
  let items = template
  let item
  for (const label of path.split(' > ')) {
    item = items?.find(entry => entry.label === label)
    items = item?.submenu
  }
  return item
}

test('#5155.2 desktop accepts canonical Sketch command bar digits, punctuation and Space', () => {
  for (const combo of ['Mod+K', 'Mod+/', 'Mod+1', 'Mod+Space', 'Mod+Alt+Shift+/', "Mod+'", 'Mod+\\', 'Mod+=', 'Mod+-', 'Mod+,'])
    assert.equal(isSketchCommandBarShortcut(combo), true, combo)
  assert.equal(isSketchCommandBarShortcut('Mod+Ctrl+W', 'darwin'), true)
  assert.equal(isSketchCommandBarShortcut('Mod+Ctrl+W', 'win32'), false)
  assert.equal(isSketchCommandBarShortcut('Mod+Ctrl+W', 'linux'), false)
  for (const combo of ['Mod+.', 'Mod+;', 'Mod+`', 'Mod+ArrowUp', 'Mod+', 'Ctrl+K', 'Mod+Ctrl+Ctrl+W', 'Mod+Shift+Alt+W', 'mod+k', 'Mod+KK'])
    assert.equal(isSketchCommandBarShortcut(combo), false, combo)
})

test('#5155.5 Sketch native menus use platform accelerators without Windows/Linux collisions or macOS-only hints', () => {
  for (const platform of ['win32', 'linux']) {
    const view = buildViewMenu({
      platform, guiTest: false, captureGuiScreenshot: () => {}, figmaMenu: false, sketchMenu: true,
      sketchView, figmaPropertyLabels: false, sendCommand: () => {},
    })
    const sidebar = submenu(view, 'Sidebar')
    assert.equal(leaf(sidebar, 'Focus Layer List').accelerator, 'Alt+Shift+F')
    assert.equal(leaf(sidebar, 'Collapse All Groups').accelerator, 'CmdOrCtrl+Alt+Shift+C')
    const display = submenu(view, 'Canvas Display')
    const displayAccelerators = { Rulers: 'Alt+R', 'Show Grid': 'Alt+G', 'Show Layout': 'Alt+L', 'Show Minimap': 'Alt+M' }
    for (const [label, accelerator] of Object.entries(displayAccelerators)) {
      assert.equal(leaf(display, label).accelerator, accelerator, `${platform} ${label}`)
    }
    assert.equal(leaf(display, 'Grid Settings…').accelerator, 'CmdOrCtrl+Alt+Shift+G')
    assert.equal(leaf(display, 'Layout Settings…').accelerator, 'CmdOrCtrl+Alt+Shift+P')
    const comments = submenu(view, 'Comments')
    assert.equal(leaf(comments, 'Show Comments').accelerator, 'Alt+N')
    assert.equal(leaf(comments, 'Include Resolved').accelerator, 'Alt+Shift+N')

    const menus = buildSketchMenus({
      platform, interfaceLocale: 'en', sketchPrototypeMenu: {}, sketchPathAction: 'none',
      sketchView, sendCommand: () => {},
    })
    const layer = menus.find(menu => menu.label === 'Layer')
    const style = submenu(layer, 'Style')
    assert.equal(leaf(style, 'Pick Color').accelerator, 'Shift+I')
    assert.notEqual(leaf(style, 'Pick Color').accelerator, 'Control+C')
    const shared = submenu(layer, 'Shared Style')
    assert.equal(leaf(shared, 'Reset Overrides').accelerator, 'CmdOrCtrl+Alt+Shift+R')
    const combine = submenu(layer, 'Combine')
    assert.equal(leaf(combine, 'Subtract').accelerator, 'CmdOrCtrl+Alt+S')
    const text = menus.find(menu => menu.label === 'Text')
    const kern = submenu(text, 'Kern')
    assert.equal(leaf(kern, 'Tighten').accelerator, 'CmdOrCtrl+Shift+Alt+T')
    assert.equal(leaf(kern, 'Loosen').accelerator, 'CmdOrCtrl+Shift+Alt+L')
    const transform = submenu(layer, 'Transform')
    assert.equal(leaf(transform, 'Transform').accelerator, 'CmdOrCtrl+Alt+T')
    const arrange = menus.find(menu => menu.label === 'Arrange')
    const stack = submenu(arrange, 'Stack')
    assert.equal(leaf(stack, 'Remove Stack Layout').accelerator, 'CmdOrCtrl+Alt+L')
    assert.equal(leaf(arrange, 'Move Forward').accelerator, 'CmdOrCtrl+]')
    assert.equal(leaf(arrange, 'Move to Front').accelerator, 'CmdOrCtrl+Alt+]')
    assert.equal(leaf(arrange, 'Move to Parent').accelerator, 'CmdOrCtrl+Alt+Shift+Up')
    assert.equal(leaf(arrange, 'Ignore Stack').accelerator, 'CmdOrCtrl+Shift+I')
    assert.equal(leaf(arrange, 'Group as Section').accelerator, 'Alt+Shift+G')

    const template = buildApplicationMenuTemplate({
      platform, interfaceMode: 'sketch', interfaceLocale: 'en', figmaKeyboardLayout: 'us-qwerty',
      sketchMenu: true, figmaMenu: false, sketchView, pendingFiles: [],
      editHistory: { canUndo: false, canRedo: false },
      sketchLibrarySwap: 'none', sketchPrototypeMenu: {}, sketchLibraryEdit: 'none',
      sketchFrameOrder: 'ltr', sketchSmartLayoutPause: null, sketchPathAction: 'none',
      viewMenu: view, localPlugins: [], launchDeclaredPlugin: () => {},
      automationMenu: { label: 'Automation', submenu: [] },
      sendCommand: () => {}, openFromFileMenu: async () => {},
      reportWindowError: () => {}, onCloseWindow: () => {},
    })
    assert.equal(itemByPath(template, 'Layer > Style > Pick Color').accelerator, 'Shift+I')
    assert.equal(itemByPath(template, 'Layer > Shared Style > Reset Overrides').accelerator, 'CmdOrCtrl+Alt+Shift+R')
  }

  const macView = buildViewMenu({
    platform: 'darwin', guiTest: false, captureGuiScreenshot: () => {}, figmaMenu: false, sketchMenu: true,
    sketchView, figmaPropertyLabels: false, sendCommand: () => {},
  })
  const macDisplay = submenu(macView, 'Canvas Display')
  assert.equal(leaf(macDisplay, 'Rulers').accelerator, 'Control+R')
  assert.equal(leaf(macDisplay, 'Show Grid').accelerator, 'Control+G')
  assert.equal(leaf(macDisplay, 'Show Layout').accelerator, 'Control+L')
  assert.equal(leaf(macDisplay, 'Show Minimap').accelerator, 'Control+M')
  assert.equal(leaf(submenu(macView, 'Comments'), 'Show Comments').accelerator, 'Control+N')

  const macMenus = buildSketchMenus({
    platform: 'darwin', interfaceLocale: 'en', sketchPrototypeMenu: {}, sketchPathAction: 'none',
    sketchView, sendCommand: () => {},
  })
  const macLayer = macMenus.find(menu => menu.label === 'Layer')
  assert.equal(leaf(submenu(macLayer, 'Style'), 'Pick Color').accelerator, 'Control+C')
  assert.equal(leaf(submenu(macLayer, 'Shared Style'), 'Reset Overrides').accelerator, 'Control+Alt+S')
  const macKern = submenu(macMenus.find(menu => menu.label === 'Text'), 'Kern')
  assert.equal(leaf(macKern, 'Tighten').accelerator, 'Control+Alt+T')
  assert.equal(leaf(macKern, 'Loosen').accelerator, 'Control+Alt+L')
  const macArrange = macMenus.find(menu => menu.label === 'Arrange')
  assert.equal(leaf(macArrange, 'Ignore Stack').accelerator, 'CmdOrCtrl+Shift+I')
  assert.equal(leaf(macArrange, 'Group as Section').accelerator, 'Control+S')
})

test('#5155 preload allowlist admits the Sketch insert and chrome commands', () => {
  const preload = readFileSync(fileURLToPath(new URL('../src/preload.cjs', import.meta.url)), 'utf8')
  for (const command of ['insert-rounded-rectangle', 'insert-triangle', 'toggle-left-sidebar', 'toggle-right-inspector', 'sketch-style-reset', 'sketch-move-up'])
    assert.ok(preload.includes(`'${command}'`), `preload allowlist missing ${command}`)
})
