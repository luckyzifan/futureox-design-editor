// Pure native menu template/localization contracts for #3318, #3322, #3323,
// #3324 and #3333. Not a Linux Electron GUI acceptance test.
import test from 'node:test'
import assert from 'node:assert/strict'
import { buildApplicationMenuTemplate, linuxCommandMenu } from '../src/app-menu-template.mjs'
import { buildViewMenu } from '../src/application-menu.mjs'

const sketchView = {
  prototyping: false, selection: true, highlight: true, guides: true, rulers: false,
  grid: false, layout: false, minimap: false, comments: false, resolved: false,
  commandBar: 'Mod+K', renameFormat: false,
}

function applicationMenu({
  platform = 'linux', interfaceMode = 'sketch', interfaceLocale = 'zh-CN', sent = [],
} = {}) {
  const sketchMenu = interfaceMode === 'sketch', figmaMenu = interfaceMode === 'figma'
  const viewMenu = buildViewMenu({
    platform, guiTest: false, captureGuiScreenshot: () => {}, figmaMenu, sketchMenu,
    sketchView, figmaPropertyLabels: false, sendCommand: command => sent.push(command),
  })
  return buildApplicationMenuTemplate({
    platform, interfaceMode, interfaceLocale, figmaKeyboardLayout: 'us-qwerty',
    sketchMenu, figmaMenu, sketchView, pendingFiles: [],
    editHistory: { canUndo: false, canRedo: false },
    sketchLibrarySwap: 'none', sketchPrototypeMenu: {}, sketchLibraryEdit: 'none',
    sketchFrameOrder: 'ltr', sketchSmartLayoutPause: null, sketchPathAction: 'close',
    viewMenu, localPlugins: [], launchDeclaredPlugin: () => {},
    automationMenu: { label: 'Automation', submenu: [] },
    sendCommand: command => sent.push(command), openFromFileMenu: async () => {},
    reportWindowError: () => {}, onCloseWindow: () => {},
  })
}

const submenuOf = (template, label) => template.find(item => item.label === label)?.submenu
const click = (item, sent) => { sent.length = 0; item.click(); return [...sent] }

test('#3318 Linux Chinese Figma View menu localizes Mask Outlines and Accessibility Settings', () => {
  const sent = []
  const view = submenuOf(applicationMenu({ interfaceMode: 'figma', interfaceLocale: 'zh-CN', sent }), '视图')
  assert.ok(view)
  const mask = view.find(item => item.label === '蒙版轮廓')
  const accessibility = view.find(item => item.label === '无障碍设置…')
  assert.ok(mask, '蒙版轮廓 should be localized')
  assert.ok(accessibility, '无障碍设置… should be localized')
  assert.equal(view.some(item => item.label === 'Mask Outlines' || item.label === 'Accessibility Settings…'), false)
  assert.deepEqual(click(mask, sent), ['toggle-mask-outlines'])
  assert.deepEqual(click(accessibility, sent), ['accessibility-settings'])

  const english = submenuOf(applicationMenu({ interfaceMode: 'figma', interfaceLocale: 'en' }), 'View')
  assert.equal(english.find(item => item.label === 'Mask Outlines')?.click !== undefined, true)
  assert.equal(english.find(item => item.label === 'Accessibility Settings…')?.click !== undefined, true)
  assert.equal(english.some(item => item.label === '蒙版轮廓' || item.label === '无障碍设置…'), false)
})

test('#3322 Linux Sketch Document Settings keeps its shortcut in the accelerator column without a tab arrow', () => {
  for (const [interfaceLocale, label] of [['zh-CN', '文档设置…'], ['en', 'Document Settings…']]) {
    const sent = []
    const file = submenuOf(applicationMenu({ interfaceLocale, sent }), interfaceLocale === 'en' ? 'File' : '文件')
    assert.ok(file)
    assert.equal(file.some(item => typeof item.label === 'string' && item.label.includes('\t')), false)
    assert.equal(file.some(item => typeof item.label === 'string' && item.label.includes('Ctrl+Shift+,')), false)
    const settings = file.find(item => item.label === label)
    assert.ok(settings, label)
    assert.equal(settings.accelerator, 'CmdOrCtrl+Shift+,')
    assert.equal(settings.registerAccelerator, false)
    assert.deepEqual(click(settings, sent), ['sketch-document-settings'])
  }
  const mac = submenuOf(applicationMenu({ platform: 'darwin', interfaceLocale: 'en' }), 'File')
  assert.equal(mac.find(item => item.label === 'Document Settings…').accelerator, 'Shift+Command+,')
})

test('#3323 Linux Edit Settings uses the right-hand accelerator column instead of an inline label', () => {
  for (const interfaceMode of ['sketch', 'figma']) {
    for (const [interfaceLocale, menuLabel, itemLabel] of [
      ['zh-CN', '编辑', '设置…'], ['en', 'Edit', 'Settings…'],
    ]) {
      const sent = []
      const edit = submenuOf(applicationMenu({ interfaceMode, interfaceLocale, sent }), menuLabel)
      assert.ok(edit, `${interfaceMode} ${menuLabel}`)
      assert.equal(edit.some(item => typeof item.label === 'string' && item.label.includes('Ctrl+,')), false)
      const settings = edit.find(item => item.label === itemLabel)
      assert.ok(settings, `${interfaceMode} ${itemLabel}`)
      assert.equal(settings.accelerator, 'CmdOrCtrl+,')
      assert.equal(settings.registerAccelerator, false)
      assert.deepEqual(click(settings, sent), ['settings'])
    }
  }
})

test('#3324 Linux Chinese Sketch Show/Hide UI shows literal Ctrl+. without the English Period key name', () => {
  const sent = []
  const view = submenuOf(applicationMenu({ interfaceLocale: 'zh-CN', sent }), '视图')
  const toggle = view.find(item => item.label === '显示/隐藏界面  Ctrl+.')
  assert.ok(toggle, 'literal Ctrl+. should stay with the label')
  assert.equal(toggle.accelerator, undefined)
  assert.equal(toggle.registerAccelerator, false)
  assert.deepEqual(click(toggle, sent), ['toggle-ui'])

  const englishView = submenuOf(applicationMenu({ interfaceLocale: 'en' }), 'View')
  const englishToggle = englishView.find(item => item.label === 'Show/Hide UI')
  assert.ok(englishToggle)
  assert.equal(englishToggle.accelerator, 'CmdOrCtrl+.')
  assert.equal(englishView.some(item => typeof item.label === 'string' && item.label.includes('Ctrl+.')), false)

  const windowsView = submenuOf(applicationMenu({ platform: 'win32', interfaceLocale: 'zh-CN' }), '视图')
  const windowsToggle = windowsView.find(item => item.label === '显示/隐藏界面')
  assert.equal(windowsToggle?.accelerator, 'CmdOrCtrl+.')
})

test('#3333 Linux/Windows Sketch comments use platform accelerators and keep clean label spacing', () => {
  const view = submenuOf(applicationMenu({ interfaceLocale: 'zh-CN' }), '视图')
  const comments = view.find(item => item.label === '评论')?.submenu
  assert.ok(comments)
  const show = comments.find(item => item.label === '显示评论')
  const include = comments.find(item => item.label.startsWith('包括已解决项目'))
  assert.ok(show && include)
  assert.equal(show.accelerator, 'Alt+N')
  assert.equal(include.accelerator, 'Alt+Shift+N')
  assert.equal(include.label, '包括已解决项目')

  const englishComments = submenuOf(applicationMenu({ interfaceLocale: 'en' }), 'View')
    .find(item => item.label === 'Comments')?.submenu
  assert.equal(englishComments.find(item => item.label === 'Include Resolved')?.accelerator, 'Alt+Shift+N')

  const windowsComments = submenuOf(applicationMenu({ platform: 'win32', interfaceLocale: 'zh-CN' }), '视图')
    .find(item => item.label === '评论')?.submenu
  assert.equal(windowsComments.find(item => item.label === '包括已解决项目')?.accelerator, 'Alt+Shift+N')

  const macComments = submenuOf(applicationMenu({ platform: 'darwin', interfaceLocale: 'en' }), 'View')
    .find(item => item.label === 'Comments')?.submenu
  assert.equal(macComments.find(item => item.label === 'Show Comments')?.accelerator, 'Control+N')
  assert.equal(macComments.find(item => item.label === 'Include Resolved')?.accelerator, 'Control+Shift+N')
})

test('Linux app menu covers every renderer command from the native templates in both locales', () => {
  for (const interfaceMode of ['figma', 'sketch']) for (const interfaceLocale of ['zh-CN', 'en']) {
    const sent = []
    const template = applicationMenu({ interfaceMode, interfaceLocale, sent })
    function visit(items) {
      for (const item of items) {
        if (Array.isArray(item.submenu)) visit(item.submenu)
        else if (item.click) item.click({ enabled: true })
      }
    }
    visit(template)
    const groups = linuxCommandMenu({
      interfaceMode, interfaceLocale, figmaKeyboardLayout: 'us-qwerty', sketchView,
      figmaPropertyLabels: false, editHistory: { canUndo: false, canRedo: false },
      sketchLibrarySwap: 'none', sketchPrototypeMenu: {}, sketchLibraryEdit: 'none',
      sketchFrameOrder: 'ltr', sketchSmartLayoutPause: null, sketchPathAction: 'close',
    })
    assert.equal(groups.length, template.length)
    const commands = new Set(groups.flat().map(row => row.command))
    assert.ok(commands.has('open'))
    assert.deepEqual([...new Set(sent)].filter(command => !commands.has(command)), [])
    assert.ok(groups.flat().filter(row => row.shortcut).length > 60)
  }
})
