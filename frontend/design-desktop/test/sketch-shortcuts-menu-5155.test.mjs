import assert from 'node:assert/strict'
import test from 'node:test'
import { buildSketchMenus, buildViewMenu } from '../src/application-menu.mjs'
import { buildApplicationMenuTemplate } from '../src/app-menu-template.mjs'

function flattenItems(items, out = []) {
  for (const item of items ?? []) {
    out.push(item)
    if (Array.isArray(item.submenu)) flattenItems(item.submenu, out)
  }
  return out
}

test('#5155: Windows/Linux Sketch native menus avoid Control+C/S/R/G/L/M and Ctrl+Alt+S/T/L collisions while macOS keeps native chords', () => {
  const sendCommand = () => {}
  for (const platform of ['linux', 'win32']) {
    const sketchMenus = flattenItems(buildSketchMenus({
      platform,
      interfaceLocale: 'en',
      sketchPrototypeMenu: {},
      sketchLibraryEdit: 'none',
      sketchFrameOrder: 'ltr',
      sketchSmartLayoutPause: null,
      sendCommand,
    }))
    const viewMenu = flattenItems([buildViewMenu({
      sketchMenu: true,
      figmaMenu: false,
      platform,
      sketchView: {},
      guidesLocked: false,
      appearance: 'system',
      sendCommand,
    })])

    const byLabel = (list, label) => list.find(item => item.label === label)
    const sharedStyleItems = flattenItems([sketchMenus.find(item => item.label === 'Shared Style')])
    assert.equal(byLabel(sketchMenus, 'Pick Color')?.accelerator, 'Shift+I')
    assert.equal(byLabel(sharedStyleItems, 'Reset Overrides')?.accelerator, 'CmdOrCtrl+Alt+Shift+R')
    assert.equal(byLabel(sketchMenus, 'Tighten')?.accelerator, 'CmdOrCtrl+Alt+Shift+T')
    assert.equal(byLabel(sketchMenus, 'Loosen')?.accelerator, 'CmdOrCtrl+Alt+Shift+L')
    assert.equal(byLabel(sketchMenus, 'Ignore Stack')?.accelerator, undefined)
    assert.equal(byLabel(sketchMenus, 'Group as Section')?.accelerator, undefined)
    assert.equal(byLabel(viewMenu, 'Rulers')?.accelerator, undefined)
    assert.equal(byLabel(viewMenu, 'Show Grid')?.accelerator, undefined)
    assert.equal(byLabel(viewMenu, 'Show Layout')?.accelerator, undefined)
    assert.equal(byLabel(viewMenu, 'Show Minimap')?.accelerator, undefined)
  }

  // macOS retains native Sketch chords
  const macSketchMenus = flattenItems(buildSketchMenus({
    platform: 'darwin',
    interfaceLocale: 'en',
    sketchPrototypeMenu: {},
    sketchLibraryEdit: 'none',
    sketchFrameOrder: 'ltr',
    sketchSmartLayoutPause: null,
    sendCommand,
  }))
  const macViewMenu = flattenItems([buildViewMenu({
    sketchMenu: true,
    figmaMenu: false,
    platform: 'darwin',
    sketchView: {},
    guidesLocked: false,
    appearance: 'system',
    sendCommand,
  })])
  const macSharedStyleItems = flattenItems([macSketchMenus.find(item => item.label === 'Shared Style')])
  assert.equal(macSketchMenus.find(item => item.label === 'Pick Color')?.accelerator, 'Control+C')
  assert.equal(macSharedStyleItems.find(item => item.label === 'Reset Overrides')?.accelerator, 'Control+Alt+S')
  assert.equal(macSketchMenus.find(item => item.label === 'Tighten')?.accelerator, 'Control+Alt+T')
  assert.equal(macSketchMenus.find(item => item.label === 'Loosen')?.accelerator, 'Control+Alt+L')
  assert.equal(macSketchMenus.find(item => item.label === 'Group as Section')?.accelerator, 'Control+S')
  assert.equal(macViewMenu.find(item => item.label === 'Rulers')?.accelerator, 'Control+R')
  assert.equal(macViewMenu.find(item => item.label === 'Show Grid')?.accelerator, 'Control+G')
})

test('#5155: Command Bar template formats punctuation and Control chords cleanly for Electron macOS menu', () => {
  const base = {
    platform: 'darwin',
    interfaceMode: 'sketch',
    interfaceLocale: 'en',
    figmaKeyboardLayout: 'us-qwerty',
    figmaPropertyLabels: false,
    figmaReview: { comments: false, annotations: false },
    guidesLocked: false,
    appearance: 'system',
    editHistory: { canUndo: false, canRedo: false },
    sketchLibrarySwap: 'none',
    sketchLibraryEdit: 'none',
    sketchPrototypeMenu: {},
    sketchFrameOrder: 'ltr',
    sketchSmartLayoutPause: null,
    sketchPathAction: 'none',
    sketchThumbnailChecked: false,
    sketchStackState: null,
    sketchSharedStyleState: null,
    pendingFiles: [],
    sendCommand: () => {},
    openFromFileMenu: async () => {},
    reportWindowError: () => {},
    windowMenuItems: [],
    pluginMenuItems: [],
    pluginGrants: [],
    localPlugins: [],
    launchDeclaredPlugin: () => {},
    viewMenu: { label: 'View', submenu: [] },
    automationMenu: { label: 'Automation', submenu: [] },
    recentItems: [],
    recentItemLabel: p => p,
    onOpenRecent: () => {},
    onClearRecent: () => {},
  }
  for (const [input, expected] of [
    ['Mod+/', 'CmdOrCtrl+/'],
    ['Mod+Ctrl+W', 'CmdOrCtrl+Control+W'],
    ['Mod+Space', 'CmdOrCtrl+Space'],
    ['Mod+Alt+S', 'CmdOrCtrl+Alt+S'],
  ]) {
    const template = buildApplicationMenuTemplate({ ...base, sketchView: { commandBar: input } })
    const item = flattenItems(template).find(entry => entry.label === 'Command Bar')
    assert.equal(item?.accelerator, expected)
  }
})
