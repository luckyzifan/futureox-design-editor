// Focused native menu/shortcut contracts for issue #5438.
// Pure template checks; no live Windows/Linux/macOS Electron window is opened.
import assert from 'node:assert/strict'
import test from 'node:test'
import { buildApplicationMenuTemplate, linuxCommandMenu } from '../src/app-menu-template.mjs'
import { buildViewMenu } from '../src/application-menu.mjs'
import {
  nativeAcceleratorFromShortcut,
  nativeShortcutRoute,
  resolveNativeAccelerator,
  sketchPixelPreviewShortcut,
} from '../src/keyboard-shortcuts.mjs'

const sketchView = {
  prototyping: false, selection: true, highlight: true, guides: true, rulers: false,
  grid: false, layout: false, minimap: false, comments: false, resolved: false,
  commandBar: 'Mod+K', renameFormat: false,
}

function build(platform, interfaceMode, { interfaceLocale = 'en', shortcutOverrides = {} } = {}) {
  const sent = []
  const sendCommand = command => sent.push(command)
  const sketchMenu = interfaceMode === 'sketch'
  const figmaMenu = interfaceMode === 'figma'
  const viewMenu = buildViewMenu({
    platform, guiTest: false, captureGuiScreenshot: () => {}, figmaMenu, sketchMenu,
    sketchView, figmaPropertyLabels: false, shortcutOverrides, sendCommand,
  })
  const template = buildApplicationMenuTemplate({
    platform, interfaceMode, interfaceLocale, figmaKeyboardLayout: 'us-qwerty',
    sketchMenu, figmaMenu, sketchView, pendingFiles: [],
    editHistory: { canUndo: true, canRedo: true }, sketchLibrarySwap: 'none',
    sketchPrototypeMenu: {}, sketchLibraryEdit: 'none', sketchFrameOrder: 'ltr',
    sketchSmartLayoutPause: null, sketchPathAction: 'close', shortcutOverrides, viewMenu,
    localPlugins: [], launchDeclaredPlugin: () => {}, automationMenu: { label: 'Automation', submenu: [] },
    sendCommand, openFromFileMenu: async () => {}, reportWindowError: () => {},
    onCloseTab: () => {}, onCloseWindow: () => {},
  })
  return { template, viewMenu, sent }
}

function itemAt(items, path) {
  let found
  for (const label of path.split(' > ')) {
    found = items?.find(item => item.label === label)
    assert.ok(found, `missing menu path ${path}`)
    items = found.submenu
  }
  return found
}

function leaves(items, trail = []) {
  const out = []
  for (const item of items) {
    if (!item || item.type === 'separator') continue
    const next = [...trail, item.label]
    if (Array.isArray(item.submenu)) out.push(...leaves(item.submenu, next))
    else out.push({ item, path: next.join(' > ') })
  }
  return out
}

test('#5438/#6101 Win/Linux Sketch Plugins use non-colliding Run Script/Run Last chords', () => {
  for (const platform of ['win32', 'linux']) {
    const { template, sent } = build(platform, 'sketch')
    const expected = { 'Run Script…': 'Alt+Shift+K', 'Run Last Plugin': 'Alt+Shift+L' }
    for (const [label, accelerator] of Object.entries(expected)) {
      const item = itemAt(template, `Plugins > ${label}`)
      assert.equal(item.accelerator, accelerator, `${platform} ${label} accelerator`)
      assert.notEqual(item.accelerator, 'Control+Shift+K')
      assert.notEqual(item.accelerator, 'Control+Shift+R')
      sent.length = 0
      item.click()
      assert.equal(sent.length, 1)
    }
    assert.equal(itemAt(template, 'File > New Page').accelerator, undefined)
    // Place Image and Paste and Replace keep their own Win/Linux renderer chords.
    const file = leaves(template).find(entry => entry.item.label === 'Insert' || entry.path.startsWith('Edit > Paste'))
    assert.ok(file)
  }
  const { template: mac } = build('darwin', 'sketch')
  assert.equal(itemAt(mac, 'Plugins > Run Script…').accelerator, 'Control+Shift+K')
  assert.equal(itemAt(mac, 'Plugins > Run Last Plugin').accelerator, 'Control+Shift+R')
})

test('#5438 Win/Linux Ctrl+P belongs to Print / Preview Prototype, not pixel preview', () => {
  for (const platform of ['win32', 'linux']) {
    const sketch = build(platform, 'sketch')
    assert.equal(itemAt(sketch.template, 'Prototype > Preview Prototype…').accelerator, 'CmdOrCtrl+P')
    const sketchPixels = itemAt(sketch.template, 'View > Show Pixels on Zoom')
    assert.equal(sketchPixels.accelerator, 'Alt+Shift+P')
    assert.equal(sketchPixels.registerAccelerator, false)

    const figma = build(platform, 'figma')
    assert.equal(itemAt(figma.template, 'File > Print…').accelerator, 'CmdOrCtrl+P')
    const figmaPixels = itemAt(figma.template, 'View > Show Pixels on Zoom')
    assert.equal(figmaPixels.accelerator, platform === 'win32' ? 'CmdOrCtrl+Shift+P' : 'Alt+Shift+P')
    if (platform === 'win32') {
      for (const [path, combo] of [
        ['View > Outlines > Show Outlines', 'CmdOrCtrl+Shift+O'], ['Object > Outline Stroke', 'CmdOrCtrl+Alt+O'],
        ['Object > Flatten', 'Alt+Shift+F'], ['Object > Remove Fill', 'Alt+/'],
      ]) {
        const row = itemAt(figma.template, path)
        assert.equal(row.accelerator, combo, path)
        assert.equal(row.registerAccelerator, false, path)
      }
    }
    assert.equal(figmaPixels.registerAccelerator, false)
  }
  const { template: mac } = build('darwin', 'sketch')
  assert.equal(itemAt(mac, 'View > Show Pixels on Zoom').accelerator, 'Control+P')
  const input = (key, extra = {}) => ({
    type: 'keyDown', key, code: `Key${key.toUpperCase()}`, control: false, meta: false, alt: false,
    shift: false, isAutoRepeat: false, isComposing: false, ...extra,
  })
  for (const platform of ['win32', 'linux']) {
    assert.equal(sketchPixelPreviewShortcut(input('p', { control: true }), 'sketch', platform), false)
    const route = nativeShortcutRoute(input('p', { control: true }), platform, 'sketch')
    assert.equal(route.suppressMenu, false)
    assert.equal(route.consume, false)
    assert.equal(route.command, undefined)
  }
})

test('#5438 native menu accelerators follow Settings > Shortcuts overrides', () => {
  const overrides = {
    rename: 'Mod+Alt+R',
    'edit-selection': 'Mod+Shift+Enter',
    'toggle-pixel-preview': 'Mod+Shift+J',
    'preview-prototype': 'Mod+Alt+Shift+P',
    'place-image': 'Mod+Shift+I',
    'paste-to-replace': 'Mod+Alt+Shift+R',
    'figma-run-last-plugin': 'Alt+Shift+P',
  }
  for (const platform of ['darwin', 'win32', 'linux']) {
    const figma = build(platform, 'figma', { shortcutOverrides: overrides })
    assert.equal(itemAt(figma.template, 'File > Place Image…').accelerator, 'CmdOrCtrl+Shift+I')
    assert.equal(itemAt(figma.template, 'File > Place Image…').registerAccelerator, false)
    assert.equal(itemAt(figma.template, 'Edit > Paste to Replace').accelerator, 'CmdOrCtrl+Alt+Shift+R')
    assert.equal(itemAt(figma.template, 'Edit > Paste to Replace').registerAccelerator, false)
    assert.equal(itemAt(figma.template, 'Edit > Rename').accelerator, 'CmdOrCtrl+Alt+R')
    assert.equal(itemAt(figma.template, 'Edit > Rename').registerAccelerator, false)
    assert.equal(itemAt(figma.template, 'View > Show Pixels on Zoom').accelerator, 'CmdOrCtrl+Shift+J')
    assert.equal(itemAt(figma.template, 'View > Show Pixels on Zoom').registerAccelerator, false)
    assert.equal(itemAt(figma.template, 'Plugins > Run Last Plugin').accelerator, 'Alt+Shift+P')

    const sketch = build(platform, 'sketch', { shortcutOverrides: overrides })
    assert.equal(itemAt(sketch.template, 'Edit > Rename').accelerator, 'CmdOrCtrl+Alt+R')
    assert.equal(itemAt(sketch.template, 'Edit > Rename').registerAccelerator, false)
    assert.equal(itemAt(sketch.template, 'Layer > Edit').accelerator, 'CmdOrCtrl+Shift+Enter')
    assert.equal(itemAt(sketch.template, 'Layer > Edit').registerAccelerator, false)
    assert.equal(itemAt(sketch.template, 'Edit > Paste > Paste and Replace').accelerator, 'CmdOrCtrl+Alt+Shift+R')
    assert.equal(itemAt(sketch.template, 'Edit > Paste > Paste and Replace').registerAccelerator, false)
    assert.equal(itemAt(sketch.template, 'Prototype > Preview Prototype…').accelerator, 'CmdOrCtrl+Alt+Shift+P')
    assert.equal(itemAt(sketch.template, 'Prototype > Preview Prototype…').registerAccelerator, false)
    assert.equal(itemAt(sketch.template, 'View > Show Pixels on Zoom').accelerator, 'CmdOrCtrl+Shift+J')
  }

  // Linux command menu rows are derived from the same override-aware template.
  const rows = linuxCommandMenu({
    interfaceMode: 'sketch', interfaceLocale: 'en', figmaKeyboardLayout: 'us-qwerty', sketchView,
    figmaPropertyLabels: false, editHistory: { canUndo: false, canRedo: false },
    sketchLibrarySwap: 'none', sketchPrototypeMenu: {}, sketchLibraryEdit: 'none',
    sketchFrameOrder: 'ltr', sketchSmartLayoutPause: null, sketchPathAction: 'close', shortcutOverrides: overrides,
  }).flat()
  assert.equal(rows.find(row => row.command === 'rename')?.shortcut, 'Ctrl+Alt+R')
  assert.equal(rows.find(row => row.command === 'edit-selection')?.shortcut, 'Ctrl+Shift+Enter')
  assert.equal(rows.find(row => row.command === 'toggle-pixel-preview')?.shortcut, 'Ctrl+Shift+J')
  assert.equal(rows.find(row => row.command === 'preview-prototype')?.shortcut, 'Ctrl+Alt+Shift+P')
})

test('#5438 invalid override text fails closed to platform defaults', () => {
  assert.equal(nativeAcceleratorFromShortcut('Mod+Alt+R', 'win32'), 'CmdOrCtrl+Alt+R')
  assert.equal(nativeAcceleratorFromShortcut('Ctrl+P', 'darwin'), 'Control+P')
  assert.equal(nativeAcceleratorFromShortcut('not a chord', 'win32'), undefined)
  assert.equal(resolveNativeAccelerator('rename', 'CmdOrCtrl+R', {
    platform: 'win32', shortcutOverrides: { rename: 'Mod+Alt+++' },
  }), 'CmdOrCtrl+R')
  const { template } = build('win32', 'sketch', { shortcutOverrides: { rename: 'Mod+Alt+++' } })
  assert.equal(itemAt(template, 'Edit > Rename').accelerator, 'CmdOrCtrl+R')
})
