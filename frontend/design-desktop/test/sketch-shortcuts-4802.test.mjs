import test from 'node:test'
import assert from 'node:assert/strict'
import { buildApplicationMenuTemplate } from '../src/app-menu-template.mjs'
import { buildSketchMenus, buildViewMenu } from '../src/application-menu.mjs'

const sketchView = {
  commandBar: 'Mod+K', selection: true, highlight: true, guides: true,
  comments: true, resolved: false, prototyping: false, renameFormat: false,
  grid: false, rulers: false, layout: false, minimap: false,
}

function templateFor(platform, sent = []) {
  const viewMenu = buildViewMenu({
    platform, guiTest: false, captureGuiScreenshot: () => {}, figmaMenu: false, sketchMenu: true,
    sketchView, figmaPropertyLabels: false, sendCommand: () => {},
  })
  return buildApplicationMenuTemplate({
    platform, interfaceMode: 'sketch', interfaceLocale: 'en', figmaKeyboardLayout: 'us-qwerty',
    sketchMenu: true, figmaMenu: false, sketchView, pendingFiles: [],
    editHistory: { canUndo: false, canRedo: false },
    sketchLibrarySwap: 'none', sketchPrototypeMenu: {}, sketchLibraryEdit: 'none',
    sketchFrameOrder: 'ltr', sketchSmartLayoutPause: null, sketchPathAction: 'none',
    viewMenu, localPlugins: [], launchDeclaredPlugin: () => {},
    automationMenu: { label: 'Automation', submenu: [] },
    sendCommand: command => sent.push(command), openFromFileMenu: async () => {},
    reportWindowError: () => {}, onCloseWindow: () => {},
  })
}

for (const platform of ['darwin', 'win32', 'linux']) {
  test(`${platform}: Sketch File > Open is display-only so native menus do not hijack renderer chords`, () => {
    const template = templateFor(platform)
    const file = template.find(item => item.label === 'File').submenu
    const open = file.find(item => item.label === 'Open…')
    assert.equal(open.accelerator, platform === 'darwin' ? 'Shift+Command+O' : 'CmdOrCtrl+Shift+O')
    assert.equal(open.registerAccelerator, false)
    const layer = template.find(item => item.label === 'Layer').submenu
    const outline = layer.flatMap(item => item.submenu ?? [item]).find(item => item.label === 'Convert to Outlines')
    assert.equal(outline.accelerator, platform === 'darwin' ? 'Alt+Command+O' : 'CmdOrCtrl+Alt+O')
    assert.equal(outline.registerAccelerator, false)
  })

  test(`${platform}: Sketch Edit Parent Component and Reset Overrides dispatch dedicated commands`, () => {
    const sent = []
    const menus = buildSketchMenus({
      platform,
      interfaceLocale: 'en',
      sketchPrototypeMenu: {},
      sketchLibraryEdit: 'none',
      sketchFrameOrder: 'ltr',
      sketchSmartLayoutPause: null,
      sketchPathAction: 'none',
      sketchView,
      sendCommand: command => sent.push(command),
    })
    const layer = menus.find(menu => menu.label === 'Layer').submenu
    const editParent = layer.find(item => item.label === 'Edit Parent Component')
    assert.equal(editParent.accelerator, platform === 'darwin' ? 'Shift+Command+Return' : 'CmdOrCtrl+Shift+Enter')
    assert.equal(editParent.registerAccelerator, false)
    editParent.click()
    assert.equal(sent.at(-1), 'edit-parent-component')
    const sharedStyle = layer.find(item => item.label === 'Shared Style').submenu
    const reset = sharedStyle.find(item => item.label === 'Reset Overrides')
    assert.equal(reset.accelerator, platform === 'darwin' ? 'Control+Alt+S' : 'CmdOrCtrl+Alt+Shift+R')
    assert.equal(reset.registerAccelerator, false)
    reset.click()
    assert.equal(sent.at(-1), 'sketch-style-reset')
  })
}
