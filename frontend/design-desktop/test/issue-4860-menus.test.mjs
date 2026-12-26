// Pure menu template checks for #4860 accelerator parity across platforms.
import assert from 'node:assert/strict'
import test from 'node:test'
import { buildApplicationMenuTemplate } from '../src/app-menu-template.mjs'
import { buildViewMenu } from '../src/application-menu.mjs'

const sketchView = {
  prototyping: false, selection: true, highlight: true, guides: true, rulers: false,
  grid: false, layout: false, minimap: false, comments: false, resolved: false,
  commandBar: 'Mod+K', renameFormat: false,
}

function build(platform, figmaKeyboardLayout = 'us-qwerty') {
  const sent = []
  const sendCommand = command => sent.push(command)
  const viewMenu = buildViewMenu({
    platform, guiTest: false, captureGuiScreenshot: () => {}, figmaMenu: true, sketchMenu: false,
    sketchView, figmaPropertyLabels: false, sendCommand,
  })
  return buildApplicationMenuTemplate({
    platform,
    interfaceMode: 'figma',
    interfaceLocale: 'en',
    figmaKeyboardLayout,
    sketchMenu: false,
    figmaMenu: true,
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
    onCloseTab: () => {},
    onCloseWindow: () => {},
  })
}

function flatten(items, trail = []) {
  const out = []
  for (const item of items) {
    if (!item || item.type === 'separator') continue
    const next = [...trail, item.label ?? item.role ?? '']
    if (Array.isArray(item.submenu)) out.push(...flatten(item.submenu, next))
    else out.push({ item, trail: next })
  }
  return out
}

function find(menu, path) {
  const entry = flatten(menu).find(({ trail }) => trail.join(' > ') === path)
  assert.ok(entry, `missing menu item ${path}`)
  return entry.item
}

test('#4860 Pick Color, Remove Fill and Select Parent accelerators follow platform shortcut profiles', () => {
  const mac = build('darwin')
  const win = build('win32')
  const linux = build('linux')
  assert.equal(find(mac, 'Edit > Pick Color').accelerator, 'Control+C')
  assert.equal(find(win, 'Edit > Pick Color').accelerator, 'I')
  assert.equal(find(linux, 'Edit > Pick Color').accelerator, 'I')
  assert.equal(find(mac, 'Object > Remove Fill').accelerator, 'Alt+/')
  assert.equal(find(win, 'Object > Remove Fill').accelerator, 'Alt+/')
  assert.equal(find(build('win32', 'zh-pinyin'), 'Object > Remove Fill').accelerator, 'Alt+/')
  assert.equal(find(build('win32', 'da-danish'), 'Object > Remove Fill').accelerator, 'Alt+,')
  assert.equal(find(linux, 'Object > Remove Fill').accelerator, 'Alt+,')
  for (const menu of [mac, win, linux]) {
    assert.equal(find(menu, 'Edit > Select Parent').accelerator, '\\')
  }
})
