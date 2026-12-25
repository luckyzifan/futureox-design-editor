// Pure native menu template, IPC validation, preload allowlist, and zh-CN
// localization contracts for #5821 (Figma Preferences) and #5820 (View Outlines,
// Panels, Minimize Left Nav, Frame jump, Memory Usage, Edit Find Next/Previous,
// Copy As, Text Indentation, and local Spell Check).
// Pure template/IPC checks; no live macOS/Win/Linux Electron GUI claim.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { buildApplicationMenuTemplate, linuxCommandMenu } from '../src/app-menu-template.mjs'
import { applyFigmaMenuState, buildViewMenu } from '../src/application-menu.mjs'
import { DEFAULT_FIGMA_VIEW, parseFigmaViewOptions } from '../src/interface-menu-state.mjs'

const dir = path.dirname(fileURLToPath(import.meta.url))
const preloadSource = fs.readFileSync(path.join(dir, '../src/preload.cjs'), 'utf8')
const mainSource = fs.readFileSync(path.join(dir, '../src/main.mjs'), 'utf8')

const sketchView = {
  prototyping: false, selection: true, highlight: true, guides: true, rulers: false,
  grid: false, layout: false, minimap: false, comments: false, resolved: false,
  commandBar: 'Mod+K', renameFormat: false,
}

function buildMenuTree({ platform = 'darwin', interfaceMode = 'figma', interfaceLocale = 'en', figmaView = DEFAULT_FIGMA_VIEW } = {}) {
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
    figmaView,
    figmaPropertyLabels: false,
    sendCommand,
  })
  const full = buildApplicationMenuTemplate({
    platform,
    interfaceMode,
    interfaceLocale,
    figmaKeyboardLayout: 'us-qwerty',
    sketchMenu,
    figmaMenu,
    sketchView,
    figmaView,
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

function flattenMenu(items, trail = []) {
  const out = []
  for (const item of items ?? []) {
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

test('#5820/#5821 macOS Figma native menu exposes all new View/Edit/Text/Preferences items and allowlists every command in preload.cjs', () => {
  const { full, sent } = buildMenuTree({ platform: 'darwin', interfaceMode: 'figma', interfaceLocale: 'en' })
  const leaves = flattenMenu(full)
  const byPath = new Map()
  for (const { item, trail } of leaves) {
    if (typeof item.click === 'function') {
      const before = sent.length
      item.click({ enabled: true })
      const cmd = sent.slice(before).at(-1)
      if (cmd) byPath.set(trail.join(' > '), { cmd, item })
    }
  }

  const expected = [
    // #5820 View
    ['View > Outlines > Show Outlines', 'toggle-outlines', 'Command+Y'],
    ['View > Outlines > Include Hidden Layers', 'toggle-outline-hidden-layers', undefined],
    ['View > Outlines > Include Object Bounds', 'toggle-outline-object-bounds', undefined],
    ['View > Panels > Open Layers Panel', 'show-layers-panel', 'Alt+1'],
    ['View > Panels > Open Assets Panel', 'show-assets-panel', 'Alt+2'],
    ['View > Panels > Open Design Panel', 'show-design-panel', 'Alt+8'],
    ['View > Panels > Open Prototype Panel', 'show-prototype-panel', 'Alt+9'],
    ['View > Panels > Toggle Variables', 'toggle-variables-panel', undefined],
    ['View > Minimize Left Navigation Bar', 'toggle-minimize-left-nav', undefined],
    ['View > Find Previous Frame', 'zoom-previous-frame', 'Home'],
    ['View > Find Next Frame', 'zoom-next-frame', 'End'],
    ['View > Memory Usage', 'toggle-memory-usage', undefined],
    // #5820 Edit
    ['Edit > Find Next', 'find-next', 'CmdOrCtrl+Shift+F'],
    ['Edit > Find Previous', 'find-previous', 'CmdOrCtrl+Shift+D'],
    ['Edit > Copy As > CSS (all Layers)', 'copy-as-css-all', undefined],
    ['Edit > Copy As > Copy as Animated SVG', 'copy-as-animated-svg', undefined],
    // #5820 Text
    ['Text > Adjust > Increase Indentation', 'increase-text-indentation', 'CmdOrCtrl+]'],
    ['Text > Adjust > Decrease Indentation', 'decrease-text-indentation', 'CmdOrCtrl+['],
    ['Text > Spell Check', 'toggle-spell-check', undefined],
    // #5821 macOS appMenu > Preferences (all 15 pure-local switches)
    ['appMenu > Preferences > Keep Tool Selected After Use', 'toggle-keep-tool-selected', undefined],
    ['appMenu > Preferences > Right-Click and Drag to Pan', 'toggle-right-click-pan', undefined],
    ['appMenu > Preferences > Invert Zoom Direction', 'toggle-figma-invert-zoom', undefined],
    ['appMenu > Preferences > Keyboard Zooms into Selection', 'toggle-figma-keyboard-zoom-selection', undefined],
    ['appMenu > Preferences > Snap to Geometry', 'toggle-figma-snap-geometry', undefined],
    ['appMenu > Preferences > Snap to Objects', 'toggle-figma-snap-objects', undefined],
    ['appMenu > Preferences > Highlight Layers on Hover', 'toggle-figma-highlight-hover', undefined],
    ['appMenu > Preferences > Show Dimensions on Objects', 'toggle-figma-show-dimensions', undefined],
    ['appMenu > Preferences > Hide Canvas UI During Changes', 'toggle-figma-hide-ui-changes', undefined],
    ['appMenu > Preferences > Rename Duplicated Layers', 'toggle-figma-rename-duplicates', undefined],
    ['appMenu > Preferences > Flip Objects While Resizing', 'toggle-figma-flip-resizing', undefined],
    ['appMenu > Preferences > Use Smart Quotes / Symbols', 'toggle-figma-smart-quotes', undefined],
    ['appMenu > Preferences > Use Number Keys for Opacity', 'toggle-figma-number-opacity', undefined],
    ['appMenu > Preferences > Use Old Shortcuts for Outlines', 'toggle-figma-old-outlines-shortcut', undefined],
    ['appMenu > Preferences > Use ⌘⌥↑/↓ to Rotate Layers', 'toggle-figma-arrow-rotate', undefined],
  ]

  for (const [menuPath, command, expectedAccelerator] of expected) {
    const found = byPath.get(menuPath)
    assert.ok(found, `Missing Figma menu path: ${menuPath}`)
    assert.equal(found.cmd, command, `Command mismatch for ${menuPath}`)
    if (expectedAccelerator !== undefined) {
      assert.equal(found.item.accelerator, expectedAccelerator, `Accelerator mismatch for ${menuPath}`)
      assert.equal(found.item.registerAccelerator, false, `Renderer-owned accelerator for ${menuPath}`)
    }
    assert.ok(preloadSource.includes(`'${command}'`), `preload.cjs must allowlist '${command}'`)
  }
})

test('#5820/#5821 parseFigmaViewOptions, applyFigmaMenuState, and main.mjs spellchecker sync work fail-closed', () => {
  const parsed = parseFigmaViewOptions({
    outlineHiddenLayers: false,
    outlineObjectBounds: true,
    minimizeLeftNav: true,
    spellCheck: false,
    invertZoom: true,
    smartQuotes: true,
    arrowRotate: true,
  }, DEFAULT_FIGMA_VIEW)
  assert.equal(parsed.changed, true)
  assert.equal(parsed.state.outlineHiddenLayers, false)
  assert.equal(parsed.state.outlineObjectBounds, true)
  assert.equal(parsed.state.minimizeLeftNav, true)
  assert.equal(parsed.state.spellCheck, false)
  assert.equal(parsed.state.invertZoom, true)
  assert.equal(parsed.state.smartQuotes, true)
  assert.equal(parsed.state.arrowRotate, true)

  // Fail closed on unknown keys or non-boolean values
  assert.throws(() => parseFigmaViewOptions({ unknownFlag: true }, DEFAULT_FIGMA_VIEW), TypeError)
  assert.throws(() => parseFigmaViewOptions({ spellCheck: 'yes' }, DEFAULT_FIGMA_VIEW), TypeError)

  const { full } = buildMenuTree({ platform: 'darwin', interfaceMode: 'figma', interfaceLocale: 'en' })
  assert.equal(applyFigmaMenuState(full, { figmaView: parsed.state }), true)
  const byId = new Map(flattenMenu(full).filter(({ item }) => item.id).map(({ item }) => [item.id, item]))
  assert.equal(byId.get('figma-view-outline-hidden')?.checked, false)
  assert.equal(byId.get('figma-view-outline-bounds')?.checked, true)
  assert.equal(byId.get('figma-view-minimize-left-nav')?.checked, true)
  assert.equal(byId.get('figma-text-spell-check')?.checked, false)
  assert.equal(byId.get('figma-pref-invert-zoom')?.checked, true)
  assert.equal(byId.get('figma-pref-smart-quotes')?.checked, true)
  assert.equal(byId.get('figma-pref-arrow-rotate')?.checked, true)

  // main.mjs forwards spellCheck to Electron session.setSpellCheckerEnabled
  assert.match(mainSource, /setSpellCheckerEnabled\?\.\(figmaView\.spellCheck !== false\)/)
})

test('#5820/#5821 zh-CN localization has zero English leaks, Linux menu matches, and Sketch stays isolated', () => {
  const { full: zhFigma } = buildMenuTree({ platform: 'darwin', interfaceMode: 'figma', interfaceLocale: 'zh-CN' })
  const zhLabels = flattenMenu(zhFigma).map(({ item }) => item.label ?? '')
  for (const expectedZh of [
    '显示轮廓', '包含隐藏图层', '包含对象边界',
    '打开图层面板', '打开资源面板', '打开设计面板', '打开原型面板', '切换变量面板',
    '最小化左侧导航栏', '查找上一画框', '查找下一画框', '内存占用',
    '查找下一个', '查找上一个', 'CSS（全部图层）', '复制为动态 SVG',
    '增加缩进', '减少缩进', '拼写检查',
    '反转缩放方向', '键盘缩放聚焦到选区', '复制图层时自动重命名',
    '吸附到几何顶点', '吸附到对象', '调整大小时允许翻转对象',
    '悬停高亮图层', '在对象上显示尺寸', '更改期间隐藏画布界面',
    '使用智能引号与符号', '使用数字键调节不透明度', '使用旧版轮廓视图快捷键', '使用 ⌘⌥↑/↓ 旋转图层',
  ]) {
    assert.ok(zhLabels.includes(expectedZh), `Missing zh-CN menu label "${expectedZh}"`)
  }
  for (const leakedEn of [
    'Show Outlines', 'Include Hidden Layers', 'Include Object Bounds',
    'Open Layers Panel', 'Toggle Variables', 'Minimize Left Navigation Bar',
    'Find Previous Frame', 'Find Next Frame', 'Memory Usage',
    'Find Next', 'Find Previous', 'CSS (all Layers)', 'Copy as Animated SVG',
    'Increase Indentation', 'Decrease Indentation', 'Spell Check',
    'Invert Zoom Direction', 'Use Smart Quotes / Symbols',
  ]) {
    assert.ok(!zhLabels.includes(leakedEn), `Unexpected English leak in zh-CN menu: "${leakedEn}"`)
  }

  // Linux command menu carries all new Figma commands in zh-CN
  const linuxRows = linuxCommandMenu({
    platform: 'linux', interfaceMode: 'figma', interfaceLocale: 'zh-CN',
    figmaKeyboardLayout: 'us-qwerty', sketchView, figmaView: DEFAULT_FIGMA_VIEW,
    figmaPropertyLabels: false, editHistory: { canUndo: false, canRedo: false },
    sketchLibrarySwap: 'none', sketchPrototypeMenu: {}, sketchLibraryEdit: 'none',
    sketchFrameOrder: 'ltr', sketchSmartLayoutPause: null, sketchPathAction: 'close',
  }).flat()
  for (const command of [
    'toggle-outline-hidden-layers', 'toggle-outline-object-bounds',
    'show-layers-panel', 'show-assets-panel', 'show-design-panel', 'show-prototype-panel',
    'toggle-variables-panel', 'toggle-minimize-left-nav', 'toggle-memory-usage',
    'find-next', 'find-previous', 'copy-as-css-all', 'copy-as-animated-svg',
    'increase-text-indentation', 'decrease-text-indentation', 'toggle-spell-check',
  ]) {
    assert.ok(linuxRows.some(row => row.command === command), `Linux menu missing command ${command}`)
  }

  // Sketch negative control: Figma-only menus and Preferences submenu never leak into Sketch
  const { full: sketchEn } = buildMenuTree({ platform: 'darwin', interfaceMode: 'sketch', interfaceLocale: 'en' })
  const sketchPaths = new Set(flattenMenu(sketchEn).map(({ trail }) => trail.join(' > ')))
  assert.equal(sketchPaths.has('appMenu > Preferences > Invert Zoom Direction'), false)
  assert.equal(sketchPaths.has('View > Memory Usage'), false)
  assert.equal(sketchPaths.has('View > Minimize Left Navigation Bar'), false)
  assert.equal(sketchPaths.has('Text > Spell Check'), false)
})
