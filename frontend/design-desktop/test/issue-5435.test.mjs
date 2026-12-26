// Focused host contracts for #5435: host Rust kernel flag reporting, shortcut
// profile validation, and decoupled native menu accelerators. No live Electron.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import vm from 'node:vm'
import { buildApplicationMenuTemplate } from '../src/app-menu-template.mjs'
import { buildViewMenu } from '../src/application-menu.mjs'
import { parseSketchViewOptions, parseEditHistory, parseInterfaceModeUpdate, parseShortcutOverrides, parseShortcutProfile } from '../src/interface-menu-state.mjs'
import { hostRustKernelFlagArguments, selectHostRustKernelFlags } from '../src/render-host-flags.mjs'

const sketchView = {
  commandBar: 'Mod+K', selection: true, highlight: true, guides: true, comments: true, resolved: false,
  prototyping: false, renameFormat: false, grid: false, rulers: false, layout: false, minimap: false,
  pixelFitting: false, pixelPreview: false,
}
const figmaView = { pixelGrid: false, layoutGrids: false, rulers: false, outlines: false, pixelPreview: false }

function templateFor(platform, interfaceMode, shortcutProfile) {
  const sketchMenu = interfaceMode === 'sketch', figmaMenu = interfaceMode === 'figma'
  const sendCommand = () => {}
  const viewMenu = buildViewMenu({
    platform, guiTest: false, captureGuiScreenshot: () => {}, figmaMenu, sketchMenu, sketchView, figmaView,
    figmaPropertyLabels: false, figmaReview: { comments: true, annotations: true, maskOutlines: false, frameOutlines: false, showSlices: true },
    guidesLocked: false, appearance: 'system', sendCommand,
  })
  return buildApplicationMenuTemplate({
    platform, interfaceMode, interfaceLocale: 'en', figmaKeyboardLayout: 'us-qwerty', shortcutProfile,
    sketchMenu, figmaMenu, sketchView, pendingFiles: [], editHistory: { canUndo: false, canRedo: false },
    sketchLibrarySwap: 'none', sketchPrototypeMenu: {}, sketchLibraryEdit: 'none', sketchFrameOrder: 'ltr',
    sketchSmartLayoutPause: null, sketchPathAction: 'none', viewMenu, localPlugins: [],
    launchDeclaredPlugin: () => {}, automationMenu: { label: 'Automation', submenu: [] }, sendCommand,
    openFromFileMenu: async () => {}, reportWindowError: () => {}, onCloseWindow: () => {},
  })
}

const find = (items, label) => {
  for (const item of items ?? []) {
    if (!item) continue
    if (item.label === label) return item
    if (Array.isArray(item.submenu)) {
      const found = find(item.submenu, label)
      if (found) return found
    }
  }
}

test('#5435 host Rust kernel flags are strict host env opt-ins', () => {
  assert.deepEqual(selectHostRustKernelFlags({}), [])
  assert.deepEqual(selectHostRustKernelFlags({ FUTUREOX_CUDA_PREVIEW: 'true', FUTUREOX_LINE_BASIS_STRICT: '1' }), ['FUTUREOX_LINE_BASIS_STRICT'])
  assert.deepEqual(hostRustKernelFlagArguments(['FUTUREOX_LINE_BASIS_STRICT']), ['--desktop-rust-kernel-flag=FUTUREOX_LINE_BASIS_STRICT'])
  assert.throws(() => hostRustKernelFlagArguments(['NOT_ALLOWED']), /Invalid host Rust kernel flag/)
  assert.throws(() => hostRustKernelFlagArguments(['FUTUREOX_CUDA_PREVIEW', 'FUTUREOX_CUDA_PREVIEW']), /Invalid host Rust kernel flag/)
})

test('#5435 preload pins host Rust kernel flags immutably and rejects malformed input', async () => {
  const source = await readFile(new URL('../src/preload.cjs', import.meta.url), 'utf8')
  const load = argv => {
    let api
    const context = vm.createContext({
      process: { argv }, window: undefined,
      require: () => ({
        ipcRenderer: { invoke: async () => ({ status: 'ok' }) },
        contextBridge: { exposeInMainWorld: (_name, value) => { api = value } },
        webUtils: {},
      }),
    })
    vm.runInContext(source, context, { filename: 'preload.cjs', timeout: 1000 })
    return api
  }
  assert.equal(Object.hasOwn(load([]).renderPolicy, 'rustKernelFlags'), false)
  const argv = ['--desktop-rust-kernel-flag=FUTUREOX_CUDA_PREVIEW']
  const api = load(argv)
  assert.equal(api.renderPolicy.rustKernelFlags.FUTUREOX_CUDA_PREVIEW, true)
  assert.equal(api.renderPolicy.rustKernelFlags.FUTUREOX_LINE_BASIS_STRICT, false)
  assert.equal(Object.isFrozen(api.renderPolicy.rustKernelFlags), true)
  argv[0] = '--desktop-rust-kernel-flag=FUTUREOX_LINE_BASIS_STRICT'
  assert.equal(api.renderPolicy.rustKernelFlags.FUTUREOX_CUDA_PREVIEW, true, 'launch policy is pinned')
  for (const invalid of [
    ['--desktop-rust-kernel-flag'],
    ['--desktop-rust-kernel-flag=FUTUREOX_UNKNOWN'],
    ['--desktop-rust-kernel-flag=FUTUREOX_CUDA_PREVIEW', '--desktop-rust-kernel-flag=FUTUREOX_CUDA_PREVIEW'],
  ]) assert.throws(() => load(invalid), /desktop-rust-kernel-flag/, invalid.join(' '))
  const main = await readFile(new URL('../src/main.mjs', import.meta.url), 'utf8')
  assert.match(main, /const hostRustKernelFlags = selectHostRustKernelFlags\(process\.env\)/)
  assert.match(main, /\.\.\.hostRustKernelFlagArguments\(hostRustKernelFlags\)/)
})

test('#5435 native menu accelerators follow decoupled shortcut profiles', () => {
  // Default follow-layout templates remain untouched.
  assert.equal(find(templateFor('darwin', 'sketch'), 'Create Component').accelerator, 'CmdOrCtrl+Y')
  // Sketch layout + Figma shortcuts: Mac Create Component uses the Figma chord.
  const sketchFigma = templateFor('darwin', 'sketch', 'figma-like')
  assert.equal(find(sketchFigma, 'Create Component').accelerator, 'CmdOrCtrl+Alt+K')
  assert.equal(find(sketchFigma, 'Toggle Pixel Grid').accelerator, "Shift+'")
  assert.equal(find(sketchFigma, 'Add Stack Layout').accelerator, 'Shift+A')
  assert.equal(find(sketchFigma, 'Slice').accelerator, 'Control+Shift+S')
  assert.equal(find(sketchFigma, 'Show or Hide Agents').accelerator, undefined)
  const linuxSketchFigma = templateFor('linux', 'sketch', 'figma-like')
  assert.equal(find(linuxSketchFigma, 'Slice').accelerator, 'CmdOrCtrl+Alt+Shift+S')
  // Figma layout + Sketch shortcuts: Mac Add Auto Layout uses the Sketch chord.
  const figmaSketch = templateFor('darwin', 'figma', 'sketch-like')
  assert.equal(find(figmaSketch, 'Add Auto Layout').accelerator, 'CmdOrCtrl+L')
  assert.equal(find(figmaSketch, 'Detach Instance').accelerator, 'CmdOrCtrl+Shift+Y')
  assert.equal(find(figmaSketch, 'Pixel Grid').accelerator, 'Control+X')
  // Locale localization still happens after accelerator selection.
  const zh = buildApplicationMenuTemplate({
    platform: 'darwin', interfaceMode: 'sketch', interfaceLocale: 'zh-CN', figmaKeyboardLayout: 'us-qwerty',
    shortcutProfile: 'figma-like', sketchMenu: true, figmaMenu: false, sketchView, pendingFiles: [],
    editHistory: { canUndo: false, canRedo: false }, sketchLibrarySwap: 'none', sketchPrototypeMenu: {},
    sketchLibraryEdit: 'none', sketchFrameOrder: 'ltr', sketchSmartLayoutPause: null, sketchPathAction: 'none',
    viewMenu: buildViewMenu({ platform: 'darwin', guiTest: false, captureGuiScreenshot: async () => {}, figmaMenu: false, sketchMenu: true, sketchView, figmaPropertyLabels: false, sendCommand: () => {} }),
    localPlugins: [], launchDeclaredPlugin: () => {}, automationMenu: { label: '自动化', submenu: [] },
    sendCommand: () => {}, openFromFileMenu: async () => {}, reportWindowError: () => {}, onCloseWindow: () => {},
  })
  assert.ok(zh.some(item => item.label === '文件'))
})

test('#5435 shortcut profile updates are part of the validated atomic interface payload', () => {
  assert.equal(parseShortcutProfile('figma-like'), 'figma-like')
  assert.equal(parseShortcutProfile('sketch-like'), 'sketch-like')
  for (const invalid of ['follow-layout', 'figma', '', null, 1])
    assert.throws(() => parseShortcutProfile(invalid), /Unsupported shortcut profile/)
  const current = {
    sketchView, sketchThumbnailChecked: false, sketchStackState: null, sketchSharedStyleState: null,
    sketchFrameOrder: 'ltr', sketchLibrarySwap: 'none', sketchLibraryEdit: 'none', sketchPause: null,
    figmaView, figmaReview: { comments: true, annotations: true, maskOutlines: false, frameOutlines: false, showSlices: true },
    editHistory: { canUndo: false, canRedo: false },
  }
  const update = parseInterfaceModeUpdate({ mode: 'sketch', shortcutProfile: 'figma-like' }, current)
  assert.equal(update.mode, 'sketch')
  assert.equal(update.shortcutProfile, 'figma-like')
  assert.throws(() => parseInterfaceModeUpdate({ mode: 'figma', shortcutProfile: 'bogus' }, current), /Unsupported shortcut profile/)
  const main = readFile(new URL('../src/main.mjs', import.meta.url), 'utf8')
  return main.then(source => {
    assert.match(source, /let shortcutProfile = 'figma-like'/)
    assert.match(source, /const nextProfile = update\.shortcutProfile \?\? \(modeChanged \? layoutProfile\(update\.mode\) : shortcutProfile\)/)
    assert.match(source, /const profileChanged = nextProfile !== shortcutProfile/)
    assert.match(source, /shortcutProfile = nextProfile/)
    assert.match(source, /if \(modeChanged \|\| profileChanged \|\| update\.changed\) rebuildApplicationMenu\(\)/)
    assert.match(source, /figmaKeyboardLayout,\s*shortcutProfile,\s*sketchMenu,\s*figmaMenu,/)
  })
})

test('#6104 decoupled native menus cover Figma layout grids, create component, select matching/inverse, collapse layers and UI chords', () => {
  const figmaSketch = templateFor('darwin', 'figma', 'sketch-like')
  assert.equal(find(figmaSketch, 'Layout Grids').accelerator, 'Control+L')
  assert.equal(find(figmaSketch, 'Create Component').accelerator, 'CmdOrCtrl+Y')
  assert.equal(find(figmaSketch, 'Select Matching').accelerator, 'CmdOrCtrl+Shift+M')
  assert.equal(find(figmaSketch, 'Select Inverse').accelerator, undefined)
  assert.equal(find(figmaSketch, 'Collapse Layers').accelerator, undefined)
  assert.equal(find(figmaSketch, 'Show/Hide UI').accelerator, 'CmdOrCtrl+.')
  assert.equal(find(figmaSketch, 'Minimize UI').accelerator, undefined)
  assert.equal(find(figmaSketch, 'Align Left').accelerator, undefined)
  const linuxFigmaSketch = templateFor('linux', 'figma', 'sketch-like')
  assert.equal(find(linuxFigmaSketch, 'Layout Grids').accelerator, 'Alt+L')
  assert.equal(find(linuxFigmaSketch, 'Collapse Layers').accelerator, undefined)
  assert.equal(find(linuxFigmaSketch, 'Rulers').accelerator, 'Alt+R')
  assert.equal(find(linuxFigmaSketch, 'Show/Hide UI').accelerator, 'CmdOrCtrl+.')
  assert.equal(find(linuxFigmaSketch, 'Minimize UI').accelerator, undefined)
  const sketchFigma = templateFor('linux', 'sketch', 'figma-like')
  assert.equal(find(sketchFigma, 'Show Layout').accelerator, 'Shift+G')
  assert.equal(find(sketchFigma, 'Select Matching Layers').accelerator, undefined)
  assert.equal(find(sketchFigma, 'Show Grid').accelerator, undefined)
  assert.equal(find(sketchFigma, 'Grid Settings…').accelerator, undefined)
  assert.equal(find(sketchFigma, 'Layout Settings…').accelerator, undefined)
  assert.equal(find(sketchFigma, 'Show Minimap').accelerator, undefined)
  assert.equal(find(sketchFigma, 'Rulers').accelerator, 'Shift+R')
  assert.equal(find(sketchFigma, 'Focus Layer List').accelerator, undefined)
  assert.equal(find(sketchFigma, 'Collapse All Groups').accelerator, undefined)
  assert.equal(find(sketchFigma, 'Reveal Selection in Layer List').accelerator, undefined)
  assert.equal(find(sketchFigma, 'Paste as Rich Text').accelerator, undefined)
  assert.equal(find(sketchFigma, 'Fit Layers to Pixel Bounds').accelerator, "CmdOrCtrl+Shift+'")
  const macSketchFigma = templateFor('darwin', 'sketch', 'figma-like')
  assert.equal(find(macSketchFigma, 'Show Grid').accelerator, undefined)
  assert.equal(find(macSketchFigma, 'Focus Layer List').accelerator, undefined)
  assert.equal(find(macSketchFigma, 'Collapse All Groups').accelerator, undefined)
  assert.equal(find(macSketchFigma, 'Reveal Selection in Layer List').accelerator, undefined)
  assert.equal(find(macSketchFigma, 'Show/Hide UI').accelerator, 'CmdOrCtrl+\\')
})

test('#6104 interface mode updates validate and apply layout shortcutOverrides atomically', async () => {
  const current = {
    sketchView, sketchThumbnailChecked: false, sketchStackState: null, sketchSharedStyleState: null,
    sketchFrameOrder: 'ltr', sketchLibrarySwap: 'none', sketchLibraryEdit: 'none', sketchPause: null,
    figmaView, figmaReview: { comments: true, annotations: true, maskOutlines: false, frameOutlines: false, showSlices: true },
    editHistory: { canUndo: false, canRedo: false },
  }
  const update = parseInterfaceModeUpdate({ mode: 'sketch', shortcutOverrides: { rename: 'Mod+Alt+R' } }, current)
  assert.deepEqual(update.shortcutOverrides, { rename: 'Mod+Alt+R' })
  assert.throws(() => parseInterfaceModeUpdate({ mode: 'sketch', shortcutOverrides: { rename: 'bad chord' } }, current), /Invalid shortcut override/)
  assert.throws(() => parseShortcutOverrides({ '../bad': 'Mod+R' }), /Invalid shortcut override/)
  assert.throws(() => parseInterfaceModeUpdate({ mode: 'sketch', extra: true }, current), /Unsupported interface mode/)
  const main = await readFile(new URL('../src/main.mjs', import.meta.url), 'utf8')
  assert.match(main, /shortcutOverrides = update\.shortcutOverrides !== undefined \? update\.shortcutOverrides : modeChanged \? \{\} : shortcutOverrides/)
})

test('Sketch menu input is detached and restricted to declared fields', () => {
  const current = { sketchView }
  const stack = { active: true, wrap: false, direction: 'horizontal', justify: 'space-around' }
  const sharedStyle = { kind: 'text', linked: true, includeColor: false }
  const { state } = parseSketchViewOptions({ ...sketchView, stack, sharedStyle }, current)
  stack.wrap = true
  sharedStyle.linked = false
  assert.equal(state.sketchStackState.wrap, false)
  assert.equal(state.sketchSharedStyleState.linked, true)
  for (const extra of [{ bogus: true }, { stack: Object.assign([], { active: true }) },
    { stack: { active: true, direction: 1n } }, { stack: { active: true, nested: 1n } },
    { sharedStyle: { kind: 'text', includeColor: 'false' } }, { sharedStyle: { kind: 'text', other: true } }]) {
    assert.throws(() => parseSketchViewOptions({ ...sketchView, ...extra }, current), /Unsupported Sketch/)
  }
  const history = { canUndo: true, canRedo: false, undoLabel: 'Move \u202e\u0007layer' }
  assert.throws(() => parseEditHistory(Object.assign([], history)))
  assert.equal(parseEditHistory(history).undoLabel, 'Move layer')
  assert.throws(() => parseShortcutOverrides({ constructor: 'Mod+K' }), /Invalid shortcut/)
})
