import test from 'node:test'
import assert from 'node:assert/strict'
import { buildApplicationMenuTemplate } from '../src/app-menu-template.mjs'
import { applySketchMenuState, buildViewMenu } from '../src/application-menu.mjs'

const initialView = {
  commandBar: 'Mod+K', selection: true, highlight: true, guides: true, comments: true, resolved: false,
  prototyping: false, renameFormat: false, grid: false, rulers: false, layout: false, minimap: false,
  pixelFitting: false, pixelPreview: false,
}

function templateFor({ interfaceLocale = 'en', sketchView = initialView } = {}) {
  const viewMenu = buildViewMenu({
    platform: 'darwin', guiTest: false, captureGuiScreenshot: () => {}, figmaMenu: false, sketchMenu: true,
    sketchView, figmaPropertyLabels: false, sendCommand: () => {},
  })
  return buildApplicationMenuTemplate({
    platform: 'darwin', interfaceMode: 'sketch', interfaceLocale, figmaKeyboardLayout: 'us-qwerty',
    sketchMenu: true, figmaMenu: false, sketchView, pendingFiles: [],
    editHistory: { canUndo: false, canRedo: false },
    sketchLibrarySwap: 'none', sketchPrototypeMenu: {}, sketchLibraryEdit: 'none',
    sketchFrameOrder: 'ltr', sketchSmartLayoutPause: null, sketchPathAction: 'none',
    sketchThumbnailChecked: false, sketchStackState: null, sketchSharedStyleState: null,
    viewMenu, localPlugins: [], launchDeclaredPlugin: () => {},
    automationMenu: { label: 'Automation', submenu: [] },
    sendCommand: () => {}, openFromFileMenu: async () => {}, reportWindowError: () => {}, onCloseWindow: () => {},
  })
}

function byId(menu) {
  const map = new Map()
  const visit = items => {
    for (const item of items ?? []) {
      if (item.id) map.set(item.id, item)
      if (item.submenu) visit(item.submenu)
    }
  }
  visit(menu)
  return map
}

test('#5156 applySketchMenuState updates existing view, stack, style, thumbnail, library and shortcut items in place', () => {
  const menu = templateFor()
  const items = byId(menu)
  assert.ok(items.get('sketch-view-selection'))
  assert.equal(items.get('sketch-view-selection').checked, true)
  assert.equal(items.get('sketch-replace-library').enabled, false)
  assert.equal(items.get('sketch-edit-source').label, 'Edit')

  const nextView = {
    ...initialView,
    commandBar: 'Mod+Shift+K', selection: false, highlight: false, guides: false, comments: false, resolved: true,
    prototyping: true, renameFormat: true, grid: true, rulers: true, layout: true, minimap: true,
    pixelFitting: true, pixelPreview: true,
  }
  const applied = applySketchMenuState(menu, {
    interfaceLocale: 'en',
    sketchView: nextView,
    sketchThumbnailChecked: true,
    sketchStackState: {
      active: true, direction: 'horizontal', justify: 'space-between', align: 'stretch', wrap: true,
      wrapAlignment: 'space-around', includeBorders: true, layering: 'first-on-top',
    },
    sketchSharedStyleState: { kind: 'text', linked: true, includeCorners: false, includeColor: false, includeAlignment: true },
    sketchLibrarySwap: 'selection',
    sketchLibraryEdit: 'available',
    sketchFrameOrder: 'rtl',
  })
  assert.equal(applied, true)
  assert.equal(items.get('sketch-view-selection').checked, false)
  assert.equal(items.get('sketch-view-highlight').checked, false)
  assert.equal(items.get('sketch-view-guides').checked, false)
  assert.equal(items.get('sketch-view-comments').checked, false)
  assert.equal(items.get('sketch-view-resolved').checked, true)
  assert.equal(items.get('sketch-view-prototyping').checked, true)
  assert.equal(items.get('sketch-view-grid').checked, true)
  assert.equal(items.get('sketch-view-rulers').checked, true)
  assert.equal(items.get('sketch-view-layout').checked, true)
  assert.equal(items.get('sketch-view-minimap').checked, true)
  assert.equal(items.get('sketch-view-pixel-fitting').checked, true)
  assert.equal(items.get('sketch-view-pixel-preview').checked, true)
  assert.equal(items.get('sketch-set-thumbnail').checked, true)
  assert.equal(items.get('sketch-stack-direction-horizontal').checked, true)
  assert.equal(items.get('sketch-stack-direction-vertical').checked, false)
  assert.equal(items.get('sketch-stack-justify-between').checked, true)
  assert.equal(items.get('sketch-stack-align-stretch').checked, true)
  assert.equal(items.get('sketch-stack-wrap').checked, true)
  assert.equal(items.get('sketch-stack-wrap-around').checked, true)
  assert.equal(items.get('sketch-stack-include-borders').checked, true)
  assert.equal(items.get('sketch-stack-layering-first').checked, true)
  assert.equal(items.get('sketch-shared-style-corners').checked, false)
  assert.equal(items.get('sketch-shared-style-color').checked, false)
  assert.equal(items.get('sketch-shared-style-alignment').checked, true)
  assert.equal(items.get('sketch-replace-selected-library').enabled, true)
  assert.equal(items.get('sketch-replace-library').enabled, true)
  assert.equal(items.get('sketch-edit-source').enabled, true)
  assert.equal(items.get('sketch-edit-source').label, 'Edit in Library')
  assert.equal(items.get('sketch-auto-link-right').label, 'Auto Link to Left Frame')
  assert.equal(items.get('sketch-rename-last-format').enabled, true)
  assert.equal(items.get('sketch-view-command-bar').accelerator, 'CmdOrCtrl+Shift+K')
})

test('#5156 applySketchMenuState localizes in-place labels and falls back when items are absent', () => {
  const menu = templateFor({ interfaceLocale: 'zh-CN' })
  const items = byId(menu)
  assert.equal(applySketchMenuState(menu, {
    interfaceLocale: 'zh-CN', sketchView: initialView, sketchLibraryEdit: 'available', sketchFrameOrder: 'rtl',
    sketchLibrarySwap: 'all',
  }), true)
  assert.equal(items.get('sketch-edit-source').label, '在组件库中编辑')
  assert.equal(items.get('sketch-auto-link-right').label, '自动链接到左侧的画框')
  assert.equal(items.get('sketch-replace-selected-library').enabled, false)
  assert.equal(items.get('sketch-replace-library').enabled, true)
  assert.equal(applySketchMenuState(undefined, { sketchView: initialView }), false)
  assert.equal(applySketchMenuState([], { sketchView: initialView }), false)
})
