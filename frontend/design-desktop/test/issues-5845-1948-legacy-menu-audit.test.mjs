// Regression tests for #5845 (Sketch native menu dynamic gating, Edit > Rename id,
// Assets view disabling, and decoupled shortcut profile preserving user overrides)
// and #1948 (Futureox Design spelling in sketchDiscardDetail).
import assert from 'node:assert/strict'
import test from 'node:test'
import { buildApplicationMenuTemplate, linuxCommandMenu } from '../src/app-menu-template.mjs'
import { applySketchMenuState, buildViewMenu, editorMenuCommands, indexEditorMenuItems } from '../src/application-menu.mjs'
import { parseEditorMenuState } from '../src/interface-menu-state.mjs'
import { desktopText } from '../src/native-locale.mjs'
import { applySketchMenuCapabilities, SKETCH_MENU_CAPABILITIES } from '../src/sketch-menu-gating.mjs'
import sketchPrototypeMenu from '../src/sketch-prototype-menu.json' with { type: 'json' }

const sketchView = {
  prototyping: false, selection: true, highlight: true, guides: true, rulers: false,
  grid: false, layout: false, minimap: false, comments: false, resolved: false,
  commandBar: 'Mod+K', renameFormat: true,
}

function buildTemplate({
  platform = 'darwin',
  interfaceMode = 'sketch',
  interfaceLocale = 'en',
  shortcutProfile,
  shortcutOverrides = {},
  sketchPathAction = 'none',
} = {}) {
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
    shortcutProfile, sketchMenu, figmaMenu, sketchView, pendingFiles: [],
    editHistory: { canUndo: false, canRedo: false }, sketchLibrarySwap: 'none',
    sketchPrototypeMenu, sketchLibraryEdit: 'none', sketchFrameOrder: 'ltr',
    sketchSmartLayoutPause: null, sketchPathAction, shortcutOverrides, viewMenu,
    localPlugins: [], launchDeclaredPlugin: () => {}, automationMenu: { label: 'Automation', submenu: [] },
    sendCommand, openFromFileMenu: async () => {}, reportWindowError: () => {},
    onCloseTab: () => {}, onCloseWindow: () => {},
  })
  return { template, sent }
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

function allCapabilities(overrides = {}) {
  return Object.fromEntries(SKETCH_MENU_CAPABILITIES.map(key => [key, Boolean(overrides[key])]))
}

test('#5845 Sketch Edit > Rename carries editor-rename id and obeys editor menu enabled state', () => {
  const { template, sent } = buildTemplate({ platform: 'darwin', interfaceMode: 'sketch', interfaceLocale: 'en' })
  const rename = itemAt(template, 'Edit > Rename')
  assert.equal(rename.id, 'editor-rename')
  const indexed = indexEditorMenuItems(template)
  const entry = indexed.find(item => item.command === 'rename')
  assert.ok(entry, 'Edit > Rename must be indexed by indexEditorMenuItems')
  assert.equal(entry.item, rename)

  // Disabled item ignores click through sendIfEnabled guard.
  rename.enabled = false
  rename.click(rename)
  assert.deepEqual(sent, [])
  rename.enabled = true
  rename.click(rename)
  assert.deepEqual(sent, ['rename'])
})

test('#5845 Sketch native menu dynamically disables 250+ selection/type items on empty selection and Assets view in both locales', () => {
  for (const interfaceLocale of ['en', 'zh-CN']) {
    const { template } = buildTemplate({ platform: 'darwin', interfaceMode: 'sketch', interfaceLocale })
    const emptyCanvasCaps = allCapabilities({ canvas: true, canInsert: true, hasPageLayers: true, canRenameAll: true })
    const changed = applySketchMenuCapabilities(template, emptyCanvasCaps, {
      active: true, sketchLibraryEdit: 'none', sketchRenameFormat: true,
    })
    assert.ok(changed >= 200, `expected 200+ Sketch items disabled on empty selection (${interfaceLocale}), got ${changed}`)

    if (interfaceLocale === 'en') {
      assert.equal(itemAt(template, 'Layer > Edit').enabled, false)
      assert.equal(itemAt(template, 'Layer > Combine > Union').enabled, false)
      assert.equal(itemAt(template, 'Arrange > Align > Left').enabled, false)
      assert.equal(itemAt(template, 'Prototype > Convert to Hotspot Layer').enabled, false)
      assert.equal(itemAt(template, 'Text > Bold').enabled, false)
      assert.equal(itemAt(template, 'Edit > Rename with Last Format').enabled, false)
      assert.equal(itemAt(template, 'Plugins > Developer > Copy Layer ID').enabled, false)
      // Insertion and page-level Select All stay enabled on an editable canvas with no selection.
      assert.equal(itemAt(template, 'Insert > Rectangle').enabled, true)
      assert.equal(itemAt(template, 'Edit > Select > Select All').enabled, true)

      // Selecting two rectangles enables boolean, align, hotspot, rename-last-format, and Copy Layer ID, while keeping Text > Bold disabled.
      const twoRectCaps = allCapabilities({
        canvas: true, hasPageLayers: true, hasSelection: true, mutable: true,
        canEditSelection: true, canBoolean: true, canAlign: true, canConvertToHotspot: true,
      })
      applySketchMenuCapabilities(template, twoRectCaps, {
        active: true, sketchLibraryEdit: 'none', sketchRenameFormat: true,
      })
      assert.equal(itemAt(template, 'Layer > Edit').enabled, true)
      assert.equal(itemAt(template, 'Layer > Combine > Union').enabled, true)
      assert.equal(itemAt(template, 'Arrange > Align > Left').enabled, true)
      assert.equal(itemAt(template, 'Prototype > Convert to Hotspot Layer').enabled, true)
      assert.equal(itemAt(template, 'Edit > Rename with Last Format').enabled, true)
      assert.equal(itemAt(template, 'Plugins > Developer > Copy Layer ID').enabled, true)
      assert.equal(itemAt(template, 'Text > Bold').enabled, false)

      // Switching to Assets view (canvas: false) disables ALL canvas tools & selection menus while keeping Assets navigation enabled.
      const assetsCaps = allCapabilities({})
      applySketchMenuCapabilities(template, assetsCaps, {
        active: true, sketchLibraryEdit: 'none', sketchRenameFormat: true,
      })
      applySketchMenuState(template, {
        sketchView, sketchLibrarySwap: 'none', sketchLibraryEdit: 'none',
        sketchFrameOrder: 'ltr', interfaceLocale: 'en', sketchCapabilities: assetsCaps,
      })
      assert.equal(itemAt(template, 'Insert > Rectangle').enabled, false)
      assert.equal(itemAt(template, 'Edit > Select > Select All').enabled, false)
      assert.equal(itemAt(template, 'Layer > Combine > Union').enabled, false)
      assert.equal(itemAt(template, 'Arrange > Align > Left').enabled, false)
      assert.equal(itemAt(template, 'Layer > Edit').enabled, false)
      assert.equal(itemAt(template, 'Edit > Rename with Last Format').enabled, false)
      assert.notEqual(itemAt(template, 'View > Canvas').enabled, false)
      assert.notEqual(itemAt(template, 'View > Assets').enabled, false)
      assert.notEqual(itemAt(template, 'View > Frame Templates').enabled, false)
      assert.notEqual(itemAt(template, 'View > Graphic Templates').enabled, false)
    }
  }
})

test('#5845 parseEditorMenuState validates optional sketchCapabilities fail-closed and preserves legacy callers', () => {
  const enabled = Object.fromEntries(editorMenuCommands.map(command => [command, false]))
  const legacy = parseEditorMenuState({ mode: 'sketch', enabled }, editorMenuCommands)
  assert.equal(legacy.sketchCapabilities, undefined)

  const valid = parseEditorMenuState({
    mode: 'sketch', enabled, sketchPathAction: 'none', sketchCapabilities: allCapabilities({ canvas: true }),
  }, editorMenuCommands)
  assert.equal(valid.sketchCapabilities.canvas, true)
  assert.equal(valid.sketchCapabilities.canBoolean, false)

  const previous = allCapabilities({ canvas: true })
  delete previous.canInsert
  assert.equal(parseEditorMenuState({ mode: 'sketch', enabled, sketchCapabilities: previous }, editorMenuCommands).sketchCapabilities.canInsert, false)

  assert.throws(() => parseEditorMenuState({
    mode: 'figma', enabled, sketchCapabilities: allCapabilities({}),
  }, editorMenuCommands), TypeError)

  assert.throws(() => parseEditorMenuState({
    mode: 'sketch', enabled, sketchCapabilities: { canvas: true },
  }, editorMenuCommands), TypeError)

  assert.throws(() => parseEditorMenuState({
    mode: 'sketch', enabled, sketchCapabilities: { ...allCapabilities({}), unknownCap: true },
  }, editorMenuCommands), Error)
})

test('#7643 Windows Sketch keeps navigation available and gates insertion on writable pages', () => {
  const { template } = buildTemplate({ platform: 'win32' })
  const insert = [
    'Insert > Frame', 'Insert > Rectangle', 'Insert > Text Style…',
    'Edit > Paste > Paste', 'Edit > Paste > Paste as Rich Text', 'Edit > Paste > Paste in Place', 'Text > Insert Text',
  ]
  for (const canInsert of [false, true]) {
    applySketchMenuCapabilities(template, allCapabilities({ canvas: true, hasPageLayers: true, canInsert }))
    for (const path of insert) assert.equal(itemAt(template, path).enabled, canInsert, path)
    assert.equal(itemAt(template, 'Edit > Select > Select All').enabled, true)
  }
})

test('#7643 Windows native menu shortcuts follow the selected shortcut scheme', () => {
  const { template: figma } = buildTemplate({ platform: 'win32', interfaceMode: 'figma', shortcutProfile: 'sketch-like' })
  for (const name of ['Left', 'Horizontal Centers', 'Right', 'Top', 'Vertical Centers', 'Bottom']) {
    assert.equal(itemAt(figma, `Arrange > Align ${name}`).accelerator, undefined)
  }
  const { template: sketch } = buildTemplate({ platform: 'win32', interfaceMode: 'sketch', shortcutProfile: 'figma-like' })
  assert.equal(itemAt(sketch, 'View > Outlines').accelerator, 'CmdOrCtrl+Y')
})

test('#5845 decoupled shortcut profiles preserve user custom shortcutOverrides in native menus and linuxCommandMenu', () => {
  const overrides = {
    'edit-selection': 'Mod+Shift+Enter',
    'outline-stroke': 'Mod+Alt+Shift+O',
    'set-tool-eyedropper': 'Alt+Shift+I',
    'open-layer-find': 'Mod+Alt+F',
    'figma-run-last-plugin': 'Mod+Alt+Shift+P',
    rename: 'Mod+Alt+R',
  }
  for (const platform of ['darwin', 'win32', 'linux']) {
    // Sketch UI + Figma-like shortcuts (decoupled): DECOUPLED_COMBOS sets edit-selection=null and outline-stroke=Mod+Shift+O,
    // but user overrides must win over both null deletions and profile remappings.
    const sketchDecoupled = buildTemplate({
      platform, interfaceMode: 'sketch', shortcutProfile: 'figma-like', shortcutOverrides: overrides,
    })
    assert.equal(itemAt(sketchDecoupled.template, 'Layer > Edit').accelerator, 'CmdOrCtrl+Shift+Enter', `${platform} sketch Layer > Edit`)
    const outlinePath = platform === 'linux' ? 'Layer > Rasterize & Convert > Convert to Outlines' : 'Layer > Convert to Outlines'
    assert.equal(itemAt(sketchDecoupled.template, outlinePath).accelerator, 'CmdOrCtrl+Alt+Shift+O', `${platform} sketch Convert to Outlines`)
    assert.equal(itemAt(sketchDecoupled.template, 'Layer > Style > Pick Color').accelerator, 'Alt+Shift+I', `${platform} sketch Pick Color`)
    assert.equal(itemAt(sketchDecoupled.template, 'Edit > Rename').accelerator, 'CmdOrCtrl+Alt+R', `${platform} sketch Rename`)
    // Un-overridden commands still adopt the decoupled Figma-like profile.
    assert.equal(itemAt(sketchDecoupled.template, 'Insert > Pen').accelerator, 'P', `${platform} sketch decoupled Pen`)

    // Figma UI + Sketch-like shortcuts (decoupled): DECOUPLED_COMBOS sets open-layer-find=null & figma-run-last-plugin=null,
    // but user overrides must survive.
    const figmaDecoupled = buildTemplate({
      platform, interfaceMode: 'figma', shortcutProfile: 'sketch-like', shortcutOverrides: overrides,
    })
    assert.equal(itemAt(figmaDecoupled.template, 'Edit > Find…').accelerator, 'CmdOrCtrl+Alt+F', `${platform} figma Find`)
    assert.equal(itemAt(figmaDecoupled.template, 'Plugins > Run Last Plugin').accelerator, 'CmdOrCtrl+Alt+Shift+P', `${platform} figma Run Last Plugin`)
    assert.equal(itemAt(figmaDecoupled.template, 'Edit > Pick Color').accelerator, 'Alt+Shift+I', `${platform} figma Pick Color`)
    assert.equal(itemAt(figmaDecoupled.template, 'Object > Outline Stroke').accelerator, 'CmdOrCtrl+Alt+Shift+O', `${platform} figma Outline Stroke`)
  }

  // linuxCommandMenu reflects both decoupled overrides and sketchCapabilities.
  const rows = linuxCommandMenu({
    interfaceMode: 'sketch', interfaceLocale: 'en', figmaKeyboardLayout: 'us-qwerty',
    shortcutProfile: 'figma-like', sketchView, figmaPropertyLabels: false,
    editHistory: { canUndo: false, canRedo: false }, sketchLibrarySwap: 'none',
    sketchPrototypeMenu, sketchLibraryEdit: 'none', sketchFrameOrder: 'ltr',
    sketchSmartLayoutPause: null, sketchPathAction: 'none', shortcutOverrides: overrides,
    enabled: Object.fromEntries(editorMenuCommands.map(cmd => [cmd, false])),
    sketchCapabilities: allCapabilities({ canvas: true }),
  }).flat()
  assert.equal(rows.find(row => row.command === 'edit-selection')?.shortcut, 'Ctrl+Shift+Enter')
  assert.equal(rows.find(row => row.command === 'outline-stroke')?.shortcut, 'Ctrl+Alt+Shift+O')
  assert.equal(rows.find(row => row.command === 'rename')?.disabled, true)
  assert.equal(rows.find(row => row.command === 'boolean-union')?.disabled, true)
  assert.equal(rows.find(row => row.command === 'align-left')?.disabled, true)
  assert.equal(rows.find(row => row.command === 'convert-to-hotspot')?.disabled, true)
})

test('#1948 native sketchDiscardDetail uses Futureox Design without desgin typo', () => {
  assert.match(desktopText.en.sketchDiscardDetail, /Futureox Design/)
  assert.doesNotMatch(desktopText.en.sketchDiscardDetail, /desgin/i)
  assert.match(desktopText['zh-CN'].sketchDiscardDetail, /Futureox Design/)
  assert.doesNotMatch(desktopText['zh-CN'].sketchDiscardDetail, /desgin/i)
})
