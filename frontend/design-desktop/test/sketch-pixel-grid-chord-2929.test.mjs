// Regression tests for #2929: Linux and Windows print macOS ⌃ and ⌘ as Ctrl, so
// the Sketch View menu showed Ctrl+X for Toggle Pixel Grid beside Cut. The
// native templates and the renderer binding are checked per platform without
// opening an Electron window.
import test from 'node:test'
import assert from 'node:assert/strict'
import { buildApplicationMenuTemplate } from '../src/app-menu-template.mjs'
import { buildViewMenu } from '../src/application-menu.mjs'

const sketchView = {
  commandBar: 'Mod+K', selection: true, highlight: true, guides: true,
  comments: true, resolved: false, prototyping: false, renameFormat: false,
  grid: false, rulers: false, layout: false, minimap: false,
}

function menuTemplate(platform) {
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
    sendCommand: () => {}, openFromFileMenu: async () => {},
    reportWindowError: () => {}, onCloseWindow: () => {},
  })
}

function collect(items, trail = []) {
  const found = []
  for (const item of items) {
    const path = [...trail, item.label || item.role || '']
    found.push({ item, path: path.join(' > ') })
    if (Array.isArray(item.submenu)) found.push(...collect(item.submenu, path))
  }
  return found
}

/** Read an accelerator the way Linux and Windows display it. */
function displayedChord(accelerator, platform) {
  if (!accelerator) return null
  const names = {
    CmdOrCtrl: platform === 'darwin' ? 'Cmd' : 'Ctrl', CommandOrControl: platform === 'darwin' ? 'Cmd' : 'Ctrl',
    Command: 'Cmd', Control: 'Ctrl', Ctrl: 'Ctrl', Option: 'Alt', Alt: 'Alt', Shift: 'Shift',
  }
  const parts = accelerator.split('+')
  const key = parts.pop()
  const order = ['Ctrl', 'Cmd', 'Alt', 'Shift']
  const modifiers = parts.map(part => names[part] ?? part).sort((a, b) => order.indexOf(a) - order.indexOf(b))
  return [...modifiers, key].join('+')
}

function byChord(entries, platform) {
  const grouped = new Map()
  for (const { item, path } of entries) {
    const chord = displayedChord(item.accelerator, platform)
    if (!chord) continue
    grouped.set(chord, [...(grouped.get(chord) ?? []), path])
  }
  return grouped
}

const itemAt = (entries, path) => {
  const entry = entries.find(candidate => candidate.path === path)
  assert.ok(entry, `missing ${path}`)
  return entry.item
}

test('#2929: Ctrl+X names only Cut in the Sketch menus on Linux and Windows', () => {
  for (const platform of ['linux', 'win32']) {
    const all = collect(menuTemplate(platform))
    const grouped = byChord(all, platform)
    assert.deepEqual(grouped.get('Ctrl+X'), ['Edit > Cut'], `${platform} Ctrl+X`)
    const grid = itemAt(all, 'View > Toggle Pixel Grid')
    assert.equal(displayedChord(grid.accelerator, platform), 'Alt+X', `${platform} Toggle Pixel Grid`)
    assert.equal(grid.registerAccelerator, false)
    assert.deepEqual(grouped.get('Alt+X'), ['View > Toggle Pixel Grid'], `${platform} Alt+X`)
    // Cut keeps the only registered Ctrl+X accelerator.
    const registered = all.filter(({ item }) => item.registerAccelerator !== false &&
      displayedChord(item.accelerator, platform) === 'Ctrl+X')
    assert.deepEqual(registered.map(({ path }) => path), ['Edit > Cut'])
  }
  // macOS keeps ⌃X beside Cut's ⌘X.
  const mac = collect(menuTemplate('darwin'))
  assert.equal(displayedChord(itemAt(mac, 'View > Toggle Pixel Grid').accelerator, 'darwin'), 'Ctrl+X')
  assert.equal(displayedChord(itemAt(mac, 'Edit > Cut').accelerator, 'darwin'), 'Cmd+X')
})
