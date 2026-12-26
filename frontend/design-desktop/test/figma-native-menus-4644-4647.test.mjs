// Pure native menu template/localization contracts for #4643, #4644, #4647.
// Not a live macOS Electron GUI acceptance test.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { buildApplicationMenuTemplate } from '../src/app-menu-template.mjs'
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

function buildMenuTree(interfaceMode, interfaceLocale = 'en') {
  const sent = []
  const sendCommand = command => sent.push(command)
  const sketchMenu = interfaceMode === 'sketch'
  const figmaMenu = interfaceMode === 'figma'
  const viewMenu = buildViewMenu({
    platform: 'darwin',
    guiTest: false,
    captureGuiScreenshot: () => {},
    figmaMenu,
    sketchMenu,
    sketchView,
    figmaPropertyLabels: false,
    sendCommand,
  })
  const full = buildApplicationMenuTemplate({
    platform: 'darwin',
    interfaceMode,
    interfaceLocale,
    figmaKeyboardLayout: 'us-qwerty',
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
    onNewWindow: () => {},
    onCloseTab: () => {},
    onCloseWindow: () => {},
  })
  return { full, sent }
}

test('#4644/#4647: macOS Figma native menu exposes File version history, Edit, Object, Arrange, Text, and View local commands and allowlists every command in preload.cjs', () => {
  const { full, sent } = buildMenuTree('figma', 'en')
  const leaves = flattenMenu(full)
  const byPath = new Map()
  for (const { item, trail } of leaves) {
    if (item.click) {
      const before = sent.length
      item.click({ enabled: true })
      const cmd = sent.slice(before).at(-1)
      if (cmd) byPath.set(trail.join(' > '), { cmd, accelerator: item.accelerator })
    }
  }

  const expectedCommands = [
    // #4647 / #4644 File
    ['File > Show Version History', 'show-version-history'],
    ['File > Save to Version History', 'save-version-history'],
    // #4644 Edit
    ['Edit > Copy as Text', 'copy-as-text'],
    ['Edit > Set Default Properties', 'set-default-properties'],
    ['Edit > Pick Color', 'set-tool-eyedropper'],
    ['Edit > Find…', 'open-layer-find'],
    ['Edit > Find and Replace…', 'find-and-replace'],
    ['Edit > Select None', 'select-none'],
    ['Edit > Select All with > Same Variant', 'select-variant'],
    // #4644 Object
    ['Object > Add Auto Layout', 'auto-layout'],
    ['Object > Remove Auto Layout', 'remove-auto-layout'],
    ['Object > More Layout Options > Resize to Fit', 'fit-frame-content'],
    ['Object > More Layout Options > Set Width to Hug', 'figma-width-hug'],
    ['Object > More Layout Options > Set Width to Fill', 'figma-width-fill'],
    ['Object > More Layout Options > Set Height to Hug', 'figma-height-hug'],
    ['Object > More Layout Options > Set Height to Fill', 'figma-height-fill'],
    ['Object > More Layout Options > Lock/Unlock Aspect Ratio', 'toggle-aspect-ratio-lock'],
    ['Object > Wrap in New Section', 'section-selection'],
    ['Object > Convert to Section', 'convert-section'],
    ['Object > Convert to Frame', 'convert-frame'],
    ['Object > Rotate 180°', 'rotate-180'],
    ['Object > Rotate 90° Left', 'rotate-90-left'],
    ['Object > Rotate 90° Right', 'rotate-90-right'],
    ['Object > Flatten', 'flatten'],
    ['Object > Create Component Set', 'combine-variants'],
    ['Object > Main Component > Go to Main Component', 'go-to-main-component'],
    ['Object > Reset All Changes', 'reset-instance'],
    ['Object > Rasterize Selection', 'flatten-to-bitmap'],
    ['Object > Remove Fill', 'remove-fill'],
    ['Object > Remove Stroke', 'remove-stroke'],
    ['Object > Swap Fill and Stroke', 'swap-fills-and-strokes'],
    ['Object > Hide Other Layers', 'hide-other-layers'],
    ['Object > Collapse Layers', 'collapse-layers'],
    ['Object > Remove Interactions', 'remove-prototype-links'],
    // #4643 / #4644 Arrange
    ['Arrange > Round to Pixel', 'round-to-pixel'],
    ['Arrange > Pack Horizontal', 'pack-horizontal'],
    ['Arrange > Pack Vertical', 'pack-vertical'],
    ['Arrange > Distribute Left', 'distribute-left'],
    ['Arrange > Distribute Horizontal Centers', 'distribute-horizontal-centers'],
    ['Arrange > Distribute Right', 'distribute-right'],
    ['Arrange > Distribute Top', 'distribute-top'],
    ['Arrange > Distribute Vertical Centers', 'distribute-vertical-centers'],
    ['Arrange > Distribute Bottom', 'distribute-bottom'],
    // #4644 Text
    ['Text > Create Link', 'text-create-link'],
    ['Text > List Type: None', 'text-list-none'],
    ['Text > Bulleted List', 'text-bullet-list'],
    ['Text > Numbered List', 'text-numbered-list'],
    ['Text > Text Align Justified', 'text-align-justify'],
    ['Text > Text Align Top', 'text-align-top'],
    ['Text > Text Align Middle', 'text-align-middle'],
    ['Text > Text Align Bottom', 'text-align-bottom'],
    ['Text > Case > Original', 'text-case-none'],
    ['Text > Case > Uppercase', 'text-case-upper'],
    ['Text > Case > Lowercase', 'text-case-lower'],
    ['Text > Adjust > Increase Font Size', 'increase-font-size'],
    ['Text > Adjust > Decrease Font Size', 'decrease-font-size'],
    ['Text > Adjust > Increase Font Weight', 'increase-font-weight'],
    ['Text > Adjust > Decrease Font Weight', 'decrease-font-weight'],
    ['Text > Adjust > Increase Line Height', 'increase-line-height'],
    ['Text > Adjust > Decrease Line Height', 'decrease-line-height'],
    ['Text > Adjust > Kern: Use Default', 'text-kern-default'],
    ['Text > Adjust > Increase Letter Spacing', 'increase-letter-spacing'],
    ['Text > Adjust > Decrease Letter Spacing', 'decrease-letter-spacing'],
    ['Text > Text Direction > Left to Right', 'text-direction-ltr'],
    ['Text > Text Direction > Right to Left', 'text-direction-rtl'],
    ['Text > Reverse Writing Direction', 'toggle-text-direction'],
    // #4644 View
    ['View > Show Slices', 'toggle-show-slices'],
    ['View > Frame Outlines', 'toggle-frame-outlines'],
    ['View > Minimize UI', 'minimize-ui'],
    ['View > Switch to Dev Mode', 'toggle-dev-mode'],
  ]

  for (const [menuPath, expectedCommand] of expectedCommands) {
    const entry = byPath.get(menuPath)
    assert.ok(entry, `Missing Figma menu item: ${menuPath}`)
    assert.equal(entry.cmd, expectedCommand, `Command mismatch for ${menuPath}`)
    assert.ok(
      preloadSource.includes(`'${expectedCommand}'`) || expectedCommand.startsWith('set-tool-'),
      `preload.cjs allowlist must include command '${expectedCommand}'`,
    )
  }

  assert.equal(byPath.get('File > Save to Version History')?.accelerator, 'CmdOrCtrl+Alt+S')
})

test('#4644/#4647: zh-CN Figma native menus localize every added item and keep Sketch menus untouched', () => {
  const { full: zhFigma } = buildMenuTree('figma', 'zh-CN')
  const zhLabels = flattenMenu(zhFigma).map(({ item }) => item.label ?? '')
  for (const localized of [
    '显示版本历史记录',
    '保存到版本历史记录',
    '复制为文本',
    '设为默认属性',
    '舍入到像素',
    '水平紧贴排列',
    '垂直紧贴排列',
    '折叠图层',
    '显示切片',
    '画框轮廓',
    '最小化界面',
    '切换开发模式',
  ]) {
    assert.ok(zhLabels.includes(localized), `Expected zh-CN Figma menu label "${localized}"`)
  }
  for (const untranslated of [
    'Show Version History',
    'Save to Version History',
    'Copy as Text',
    'Set Default Properties',
    'Pack Horizontal',
    'Pack Vertical',
    'Frame Outlines',
    'Show Slices',
    'Minimize UI',
    'Switch to Dev Mode',
  ]) {
    assert.ok(!zhLabels.includes(untranslated), `Unexpected English leak in zh-CN Figma menu: "${untranslated}"`)
  }

  // Sketch non-conflict negative control: Figma-only File/View items do not leak into Sketch menus.
  const { full: sketchEn } = buildMenuTree('sketch', 'en')
  const sketchFile = sketchEn.find(menu => menu.label === 'File')
  const sketchFileLabels = flattenMenu(sketchFile?.submenu ?? []).map(({ item }) => item.label ?? '')
  assert.ok(!sketchFileLabels.includes('Save to Version History'))
  const sketchView = sketchEn.find(menu => menu.label === 'View')
  const sketchViewLabels = flattenMenu(sketchView?.submenu ?? []).map(({ item }) => item.label ?? '')
  assert.ok(!sketchViewLabels.includes('Switch to Dev Mode'))
  assert.ok(!sketchViewLabels.includes('Minimize UI'))
})
