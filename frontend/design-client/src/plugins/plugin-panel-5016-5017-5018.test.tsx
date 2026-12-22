// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { DesktopBridge } from '../desktop'
import { Editor } from '../engine'
import { interfacePreference } from '../interface-preference'
import { blank, node } from '../model'
import { handleSketchPluginCommand } from '../sketch-plugin-command-router'
import { clearLastPlugin, lastPluginLaunch, rememberLastPlugin } from './last-plugin'
import { PluginPanel } from './PluginPanel'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | undefined
let mount: HTMLDivElement | undefined
const editors: Editor[] = []

function makeEditor(title: string): Editor {
  const editor = new Editor(blank(title))
  editors.push(editor)
  return editor
}

beforeEach(() => {
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
  localStorage.clear()
  mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
})

afterEach(async () => {
  if (root) await act(async () => { root?.unmount() })
  root = undefined
  mount?.remove()
  for (const editor of editors.splice(0)) editor.dispose()
  clearLastPlugin()
  interfacePreference.reset()
  localStorage.clear()
  document.body.replaceChildren()
  vi.restoreAllMocks()
})

test('#5016 PluginPanel surfaces bilingual wildcard allowedDomains ["*"] diagnostic on listing, launch, and runtime block', async () => {
  const grant = '11111111-1111-4111-8111-111111111516'
  const manifestText = JSON.stringify({
    name: 'Metacards',
    id: 'local.metacards',
    api: '1.0.0',
    main: 'code.js',
    ui: 'ui.html',
    editorType: ['figma'],
    networkAccess: { allowedDomains: ['*'] },
  })
  let noticeCb: ((notice: { kind: 'network-blocked' | 'network-wildcard-unsupported' | 'message-rejected' | 'download-saved' | 'download-cancelled' | 'download-rejected' | 'dismiss-host'; filename?: string }) => void) | null = null
  const desktop = {
    plugins: {
      list: async () => ({ status: 'ok' as const, plugins: [{ grant, manifestText }] }),
      read: async () => ({
        status: 'ok' as const,
        files: {
          'code.js': "figma.showUI(__html__, { width: 240, height: 180 }); figma.closePlugin('Error processing 1 meta cards.')",
          'ui.html': '<p>Metacards UI</p>',
        },
      }),
      openUi: async () => ({ status: 'ok' as const, warning: 'PLUGIN_NETWORK_WILDCARD_UNSUPPORTED' }),
      postUi: async () => ({ status: 'ok' as const }),
      closeUi: async () => ({ status: 'ok' as const }),
      resizeUi: async () => ({ status: 'ok' as const }),
      setUiVisible: async () => ({ status: 'ok' as const }),
      onUiMessage: () => () => {},
      onUiClosed: () => () => {},
      onUiNotice: (cb: NonNullable<typeof noticeCb>) => { noticeCb = cb; return () => { noticeCb = null } },
      onLaunch: () => () => {},
    },
  } as unknown as DesktopBridge

  const editor = makeEditor('Wildcard Diagnostic ZH')
  await act(async () => { root?.render(<PluginPanel editor={editor} desktop={desktop} onClose={() => {}} />) })
  await vi.waitFor(() => {
    expect(document.querySelector('[data-testid="plugin-wildcard-network-local.metacards"]')?.textContent).toContain('不支持通配域名 ["*"]')
  })

  const runBtn = [...document.querySelectorAll('button')].find(btn => btn.textContent === '运行')
  expect(runBtn).toBeTruthy()
  await act(async () => { runBtn?.click() })
  await vi.waitFor(() => {
    const warnings = [...document.querySelectorAll('[data-testid="plugin-warning"]')].map(el => el.textContent ?? '')
    expect(warnings.some(text => text.includes('allowedDomains ["*"]') && text.includes('不支持通配域名'))).toBe(true)
  })
  // Even after the plugin closes with its own opaque error message, the host policy warning remains visible.
  await vi.waitFor(() => {
    expect(document.body.textContent).toContain('Error processing 1 meta cards.')
    expect(document.querySelector('[data-testid="plugin-warning"]')?.textContent).toContain('allowedDomains ["*"]')
  })

  // Runtime notice in English locale renders clear English diagnostic without leaking URLs.
  await act(async () => { interfacePreference.set({ locale: 'en', uiMode: 'figma' }) })
  await act(async () => { noticeCb?.({ kind: 'network-wildcard-unsupported' }) })
  await vi.waitFor(() => {
    const warnings = [...document.querySelectorAll('[data-testid="plugin-warning"]')].map(el => el.textContent ?? '')
    expect(warnings.some(text => text.includes('wildcard network access allowedDomains ["*"]') && text.includes('not supported by the local host policy'))).toBe(true)
  })
})

test('#5018 Figma layout exposes local plugin Remove flow with safe confirmation and Show Plugins Folder', async () => {
  const grant = '11111111-1111-4111-8111-111111111518'
  const manifestText = JSON.stringify({
    name: 'Component Page',
    id: 'local.component-page',
    api: '1.0.0',
    main: 'code.js',
    editorType: ['figma'],
  })
  rememberLastPlugin({ grant, pluginId: 'local.component-page' })
  let installed = [{ grant, manifestText }]
  const removeCalls: Array<{ grant: string }> = []
  let showFolderCalls = 0

  const desktop = {
    plugins: {
      list: async () => ({ status: 'ok' as const, plugins: installed }),
      remove: async (req: { grant: string }) => {
        removeCalls.push(req)
        installed = []
        return { status: 'ok' as const, id: 'local.component-page', name: 'Component Page' }
      },
      showFolder: async () => { showFolderCalls += 1; return { status: 'ok' as const } },
      read: async () => ({ status: 'ok' as const, files: { 'code.js': 'figma.closePlugin()' } }),
      openUi: async () => ({ status: 'ok' as const }),
      postUi: async () => ({ status: 'ok' as const }),
      closeUi: async () => ({ status: 'ok' as const }),
      resizeUi: async () => ({ status: 'ok' as const }),
      setUiVisible: async () => ({ status: 'ok' as const }),
      onUiMessage: () => () => {},
      onUiClosed: () => () => {},
      onLaunch: () => () => {},
    },
  } as unknown as DesktopBridge

  const editor = makeEditor('Figma Plugin Removal')
  await act(async () => { root?.render(<PluginPanel editor={editor} desktop={desktop} onClose={() => {}} />) })
  await vi.waitFor(() => {
    expect(document.querySelector('[data-testid="plugin-remove-local.component-page"]')).toBeTruthy()
  })

  // Footer Show Plugins Folder button works in Figma layout.
  const folderBtn = document.querySelector<HTMLButtonElement>('[data-testid="plugin-show-folder"]')
  expect(folderBtn?.textContent).toBe('显示插件文件夹')
  await act(async () => { folderBtn?.click() })
  expect(showFolderCalls).toBe(1)

  // Figma menu command routes figma-show-plugins-folder only in Figma layout.
  const routerState = {
    editor,
    desktop,
    setMenu: vi.fn(),
    setPluginPanelView: vi.fn(),
    setPluginLaunch: vi.fn(),
    pluginLaunchToken: { current: 0 },
  }
  expect(handleSketchPluginCommand('figma-show-plugins-folder', { ...routerState, uiMode: 'sketch' })).toBe(true)
  expect(showFolderCalls).toBe(1)
  expect(handleSketchPluginCommand('figma-show-plugins-folder', { ...routerState, uiMode: 'figma' })).toBe(true)
  await vi.waitFor(() => expect(showFolderCalls).toBe(2))

  // Clicking Remove opens confirmation first; Cancel does not remove.
  const removeBtn = document.querySelector<HTMLButtonElement>('[data-testid="plugin-remove-local.component-page"]')
  await act(async () => { removeBtn?.click() })
  expect(document.querySelector('[data-testid="plugin-remove-confirm-dialog"]')).toBeTruthy()
  await act(async () => { document.querySelector<HTMLButtonElement>('[data-testid="plugin-remove-cancel"]')?.click() })
  expect(document.querySelector('[data-testid="plugin-remove-confirm-dialog"]')).toBeNull()
  expect(removeCalls).toHaveLength(0)

  // Confirming Remove invokes desktop.plugins.remove, clears last plugin, and refreshes list.
  await act(async () => { removeBtn?.click() })
  await act(async () => { document.querySelector<HTMLButtonElement>('[data-testid="plugin-remove-confirm"]')?.click() })
  await vi.waitFor(() => {
    expect(removeCalls).toEqual([{ grant }])
    expect(document.querySelector('[data-testid="plugin-remove-local.component-page"]')).toBeNull()
    expect(document.body.textContent).toContain('已移除插件：Component Page')
  })
  expect(lastPluginLaunch()).toBeNull()
})

test('#5017 PluginPanel renders interactive bounded NSView/NSComboBox/NSMatrix config dialog and applies confirmed settings', async () => {
  interfacePreference.set({ locale: 'en', uiMode: 'sketch' })
  const doc = blank('Symbols Sorter Panel')
  doc.pages[0].name = 'Symbols'
  const symB = node('frame', 400, 300, 120, 60)
  symB.name = 'Icon/Close'
  symB.component = { variants: {}, properties: {}, description: '' }
  const symA = node('frame', 50, 10, 100, 40)
  symA.name = 'Button/Primary'
  symA.component = { variants: {}, properties: {}, description: '' }
  doc.nodes[symB.id] = symB
  doc.nodes[symA.id] = symA
  doc.pages[0].children = [symB.id, symA.id]
  const editor = new Editor(doc)
  editors.push(editor)

  const grant = '11111111-1111-4111-8111-111111111517'
  const sketchManifest = JSON.stringify({
    name: 'Sketch Symbols Sorter',
    identifier: 'com.sketchplugins.symbols-sorter',
    version: '0.0.6',
    commands: [{ name: 'Organize & Sort Symbols', identifier: 'run-symbols-sorter', script: 'script.js', handler: 'config' }],
  })
  const sketchScript = `
    const sketch = require('sketch')
    function config() {
      const page = sketch.Document.getSelectedDocument().selectedPage
      const alert = NSAlert.alloc().init()
      const view = NSView.alloc().init()
      alert.setMessageText('Sketch Symbols Sorter')
      alert.setInformativeText('Organize your symbols page.')
      const label = NSTextField.alloc().initWithFrame(NSMakeRect(0, 10, 120, 16))
      label.setStringValue('Group Space'); label.setEditable(false); view.addSubview(label)
      const gPad = NSTextField.alloc().initWithFrame(NSMakeRect(120, 10, 60, 22))
      gPad.setStringValue('200'); view.addSubview(gPad)
      const dirLabel = NSTextField.alloc().initWithFrame(NSMakeRect(0, 40, 120, 16))
      dirLabel.setStringValue('Layout Direction'); dirLabel.setEditable(false); view.addSubview(dirLabel)
      const cell = NSButtonCell.alloc().init(); cell.setButtonType(4)
      const matrix = NSMatrix.alloc().initWithFrame_mode_prototype_numberOfRows_numberOfColumns(NSMakeRect(120, 40, 200, 40), 0, cell, 2, 1)
      matrix.cellAtRow_column(0, 0).setTitle('Horizontal'); matrix.cellAtRow_column(0, 0).setTag(0)
      matrix.cellAtRow_column(1, 0).setTitle('Vertical'); matrix.cellAtRow_column(1, 0).setTag(1)
      matrix.selectCellAtRow_column(0, 0); view.addSubview(matrix)
      const check = NSButton.alloc().initWithFrame(NSMakeRect(120, 90, 200, 16))
      check.setButtonType(3); check.setTitle('Zoom after organizing'); check.setState(0); view.addSubview(check)
      alert.accessoryView = view
      alert.addButtonWithTitle('Organize')
      alert.addButtonWithTitle('Cancel')
      if (alert.runModal() !== 1000) return
      const syms = page.layers.filter(l => l.type === 'SymbolMaster').sort((a, b) => a.name.localeCompare(b.name))
      const gap = parseInt(gPad.stringValue(), 10)
      const vertical = matrix.selectedCell().tag() === 1
      syms[0].index = 0; syms[1].index = 1
      syms[0].frame.x = 0; syms[0].frame.y = 0
      syms[1].frame.x = vertical ? 0 : syms[0].frame.width + gap
      syms[1].frame.y = vertical ? syms[0].frame.height + gap : 0
      sketch.UI.message('Organized:' + vertical + ':' + gap + ':' + check.state())
    }
    exports.config = config
  `
  const desktop = {
    plugins: {
      list: async () => ({
        status: 'ok' as const,
        plugins: [{ grant, manifestText: sketchManifest, manifestPath: 'Contents/Sketch/manifest.json', sketchFiles: ['script.js'] }],
      }),
      read: async () => ({ status: 'ok' as const, files: { 'script.js': sketchScript } }),
      openUi: async () => ({ status: 'ok' as const }),
      postUi: async () => ({ status: 'ok' as const }),
      closeUi: async () => ({ status: 'ok' as const }),
      resizeUi: async () => ({ status: 'ok' as const }),
      setUiVisible: async () => ({ status: 'ok' as const }),
      onUiMessage: () => () => {},
      onUiClosed: () => () => {},
      onLaunch: () => () => {},
    },
  } as unknown as DesktopBridge

  await act(async () => { root?.render(<PluginPanel editor={editor} desktop={desktop} onClose={() => {}} />) })
  await vi.waitFor(() => {
    expect(document.body.textContent).toContain('Sketch Symbols Sorter')
  })

  // Launch -> interactive config form opens instead of failing on NSView or auto-confirming.
  const runBtn = [...document.querySelectorAll('button')].find(btn => btn.textContent === 'Run')
  await act(async () => { runBtn?.click() })
  await vi.waitFor(() => {
    expect(document.querySelector('[data-testid="plugin-input-prompt"]')).toBeTruthy()
    expect(document.querySelector('[data-testid="plugin-prompt-confirm"]')?.textContent).toBe('Organize')
  })

  // Edit Group Space -> "150", select Vertical radio (index 1), check checkbox, and confirm!
  const textInput = document.querySelector<HTMLInputElement>('[data-testid="plugin-prompt-field-field_0"]')
  const verticalRadio = document.querySelector<HTMLInputElement>('[data-testid="plugin-prompt-field-field_1-1"]')
  const checkbox = document.querySelector<HTMLInputElement>('[data-testid="plugin-prompt-field-field_2"]')
  expect(textInput?.value).toBe('200')
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
    setter?.call(textInput, '150')
    textInput?.dispatchEvent(new Event('input', { bubbles: true }))
    verticalRadio?.click()
    checkbox?.click()
  })
  await act(async () => {
    document.querySelector<HTMLButtonElement>('[data-testid="plugin-prompt-confirm"]')?.click()
  })

  await vi.waitFor(() => {
    expect(document.body.textContent).toContain('Organized:true:150:1')
  })
  expect(editor.authoredDocument.pages[0].children).toEqual([symA.id, symB.id])
  expect(editor.authoredDocument.nodes[symB.id].transform[4]).toBe(0)
  expect(editor.authoredDocument.nodes[symB.id].transform[5]).toBe(190)
})
