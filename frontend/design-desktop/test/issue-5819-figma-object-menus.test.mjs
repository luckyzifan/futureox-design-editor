// Pure native desktop menu, localization, preload allowlist, decoupled shortcut
// profile, and Sketch isolation tests for Issue #5819.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { buildApplicationMenuTemplate, linuxCommandMenu } from '../src/app-menu-template.mjs'
import { buildViewMenu } from '../src/application-menu.mjs'

const dir = path.dirname(fileURLToPath(import.meta.url))
const preloadSource = fs.readFileSync(path.join(dir, '../src/preload.cjs'), 'utf8')

const sketchView = {
  prototyping: false, selection: true, highlight: true, guides: true, rulers: false,
  grid: false, layout: false, minimap: false, comments: false, resolved: false,
  commandBar: 'Mod+K', renameFormat: false,
}

function flattenMenu(items, trail = []) {
  const out = []
  for (const item of items) {
    if (!item || item.type === 'separator') continue
    const nextTrail = [...trail, item.label ?? item.role ?? '']
    if (Array.isArray(item.submenu)) {
      out.push(...flattenMenu(item.submenu, nextTrail))
    } else {
      out.push({ item, trail: nextTrail })
    }
  }
  return out
}

function buildMenuTree({ platform = 'darwin', interfaceMode = 'figma', interfaceLocale = 'en', shortcutProfile }) {
  const sent = []
  const sendCommand = command => sent.push(command)
  const sketchMenu = interfaceMode === 'sketch'
  const figmaMenu = interfaceMode === 'figma'
  const viewMenu = buildViewMenu({
    platform,
    guiTest: false,
    captureGuiScreenshot: () => {},
    figmaMenu,
    sketchMenu,
    sketchView,
    figmaPropertyLabels: false,
    sendCommand,
  })
  const full = buildApplicationMenuTemplate({
    platform,
    interfaceMode,
    interfaceLocale,
    figmaKeyboardLayout: 'us-qwerty',
    shortcutProfile,
    sketchMenu,
    figmaMenu,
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
  return { full, sent }
}

test('#5819: macOS & Win/Linux Figma native Object menu exposes Slots, Main Component, More Layout Options, and Delete Contents with preload allowlist parity', () => {
  for (const platform of ['darwin', 'linux', 'win32']) {
    const { full, sent } = buildMenuTree({ platform, interfaceMode: 'figma', interfaceLocale: 'en' })
    const leaves = flattenMenu(full)
    const byPath = new Map()
    for (const { item, trail } of leaves) {
      if (item.click) {
        const before = sent.length
        item.click({ enabled: true })
        const cmd = sent.slice(before).at(-1)
        if (cmd) byPath.set(trail.join(' > '), { cmd, item })
      }
    }

    const expected = [
      ['Object > Slots > Convert to Slot', 'convert-to-slot', 'CmdOrCtrl+Shift+S'],
      ['Object > Slots > Convert to Frame', 'convert-slot-to-frame', undefined],
      ['Object > Slots > Wrap in New Slot', 'wrap-in-new-slot', undefined],
      ['Object > Slots > Reset Slot', 'reset-slot', undefined],
      ['Object > Main Component > Go to Main Component', 'go-to-main-component', platform === 'darwin' ? 'Control+Alt+Command+K' : 'CmdOrCtrl+Alt+Shift+K'],
      ['Object > Main Component > Push Changes to Main Component', 'push-instance-changes', undefined],
      ['Object > Main Component > Restore Main Component', 'restore-main-component', undefined],
      ['Object > More Layout Options > Suggest Auto Layout', 'suggest-auto-layout', platform === 'darwin' ? 'Control+Shift+A' : 'CmdOrCtrl+Alt+Shift+A'],
      ['Object > More Layout Options > Remove All Auto Layout', 'remove-all-auto-layout', undefined],
      ['Object > Delete Contents', 'delete-contents', undefined],
    ]

    for (const [menuPath, expectedCommand, expectedAccelerator] of expected) {
      const entry = byPath.get(menuPath)
      assert.ok(entry, `${platform}: missing ${menuPath}`)
      assert.equal(entry.cmd, expectedCommand, `${platform}: command mismatch for ${menuPath}`)
      assert.equal(entry.item.accelerator, expectedAccelerator, `${platform}: accelerator mismatch for ${menuPath}`)
      if (expectedAccelerator) {
        assert.equal(entry.item.registerAccelerator, false, `${platform}: ${menuPath} must stay renderer-owned`)
      }
      assert.ok(preloadSource.includes(`'${expectedCommand}'`), `preload.cjs must allowlist '${expectedCommand}'`)
    }

    // #7377: Export design copy (.fd)… omits CmdOrCtrl+Shift+S in Figma mode
    // (matching official Figma Desktop Save local copy…) so CmdOrCtrl+Shift+S
    // maps 1:1 uniquely to Object > Slots > Convert to Slot with zero duplicates.
    const exportCopy = byPath.get('File > Export design copy (.fd)…')
    assert.ok(exportCopy, `${platform}: missing File > Export design copy (.fd)…`)
    assert.equal(exportCopy.cmd, 'saveAs')
    assert.equal(exportCopy.item.accelerator, undefined)
    const modShiftSItems = leaves.filter(({ item }) => item.accelerator === 'CmdOrCtrl+Shift+S')
    assert.deepEqual(
      modShiftSItems.map(({ trail }) => trail.join(' > ')),
      ['Object > Slots > Convert to Slot'],
      `${platform}: CmdOrCtrl+Shift+S must belong uniquely to Object > Slots > Convert to Slot in Figma mode`,
    )
  }
})

test('#5819: zh-CN Figma native menus localize every Slots / Main Component / Layout / Delete Contents label without English leaks', () => {
  const { full: zh } = buildMenuTree({ platform: 'darwin', interfaceMode: 'figma', interfaceLocale: 'zh-CN' })
  const objectMenu = zh.find(menu => menu.label === '对象')
  assert.ok(objectMenu, 'Expected 对象 top-level menu')
  const labels = []
  const collectLabels = items => {
    for (const item of items ?? []) {
      if (!item || item.type === 'separator') continue
      if (item.label) labels.push(item.label)
      if (Array.isArray(item.submenu)) collectLabels(item.submenu)
    }
  }
  collectLabels(objectMenu.submenu)

  for (const expectedZh of [
    '插槽',
    '转换为插槽',
    '转换为画框',
    '包裹到新插槽',
    '重置插槽',
    '主组件',
    '转到主组件',
    '将更改推送到主组件',
    '恢复主组件',
    '更多布局选项',
    '建议自动布局',
    '移除全部自动布局',
    '删除内容',
  ]) {
    assert.ok(labels.includes(expectedZh), `Missing zh-CN Object menu label "${expectedZh}"`)
  }

  for (const leakedEn of [
    'Slots',
    'Convert to Slot',
    'Wrap in New Slot',
    'Reset Slot',
    'Main Component',
    'Push Changes to Main Component',
    'Restore Main Component',
    'Suggest Auto Layout',
    'Remove All Auto Layout',
    'Delete Contents',
  ]) {
    assert.ok(!labels.includes(leakedEn), `Unexpected English leak in zh-CN Object menu: "${leakedEn}"`)
  }

  // #7377: zh-CN Figma native menu also has zero CmdOrCtrl+Shift+S duplicates.
  const zhModShiftS = flattenMenu(zh).filter(({ item }) => item.accelerator === 'CmdOrCtrl+Shift+S')
  assert.deepEqual(
    zhModShiftS.map(({ trail }) => trail.join(' > ')),
    ['对象 > 插槽 > 转换为插槽'],
  )
})

test('#5819: decoupled Sketch shortcut profile clears Figma-only accelerators and Sketch menus stay completely isolated', () => {
  for (const platform of ['darwin', 'linux']) {
    const { full } = buildMenuTree({
      platform,
      interfaceMode: 'figma',
      interfaceLocale: 'en',
      shortcutProfile: 'sketch-like',
    })
    const leaves = flattenMenu(full)
    const byPath = new Map(leaves.map(({ item, trail }) => [trail.join(' > '), item]))
    assert.equal(byPath.get('Object > Slots > Convert to Slot')?.accelerator, undefined)
    assert.equal(byPath.get('Object > More Layout Options > Suggest Auto Layout')?.accelerator, undefined)
    assert.equal(byPath.get('Object > Main Component > Go to Main Component')?.accelerator, undefined)
  }

  // Sketch menu isolation across native template and Linux command menu.
  const { full: sketchEn } = buildMenuTree({ platform: 'darwin', interfaceMode: 'sketch', interfaceLocale: 'en' })
  const sketchLabels = flattenMenu(sketchEn).map(({ item }) => item.label ?? '')
  for (const figmaOnly of [
    'Convert to Slot',
    'Wrap in New Slot',
    'Reset Slot',
    'Push Changes to Main Component',
    'Restore Main Component',
    'Suggest Auto Layout',
    'Remove All Auto Layout',
    'Delete Contents',
  ]) {
    assert.ok(!sketchLabels.includes(figmaOnly), `Figma-only item "${figmaOnly}" leaked into Sketch menu`)
  }

  const linuxSketchRows = linuxCommandMenu({
    platform: 'linux',
    interfaceMode: 'sketch',
    interfaceLocale: 'en',
    figmaKeyboardLayout: 'us-qwerty',
    shortcutProfile: 'sketch-like',
    sketchView,
    figmaView: {},
    figmaPropertyLabels: false,
    figmaReview: { comments: true, annotations: true },
    guidesLocked: false,
    editHistory: { canUndo: false, canRedo: false },
    sketchLibrarySwap: 'none',
    sketchPrototypeMenu: {},
    sketchLibraryEdit: 'none',
    sketchFrameOrder: 'ltr',
    sketchSmartLayoutPause: null,
    sketchPathAction: 'none',
    sketchThumbnailChecked: false,
    sketchStackState: null,
    sketchSharedStyleState: null,
  }).flat()
  for (const figmaCmd of [
    'convert-to-slot',
    'convert-slot-to-frame',
    'wrap-in-new-slot',
    'reset-slot',
    'push-instance-changes',
    'restore-main-component',
    'suggest-auto-layout',
    'remove-all-auto-layout',
    'delete-contents',
  ]) {
    assert.ok(!linuxSketchRows.some(row => row.command === figmaCmd), `Linux Sketch menu leaked ${figmaCmd}`)
  }
})
