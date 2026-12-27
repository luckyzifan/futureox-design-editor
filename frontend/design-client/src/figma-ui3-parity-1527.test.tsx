import { readFileSync } from 'node:fs'
// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import { act } from 'react'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import App from './App'
import { AssetsPanel } from './AssetsPanel'
import { Inspector } from './Inspector'
import { Editor } from './engine'
import { PendingEditContext } from './pending-edit-context'
import { interfacePreference } from './interface-preference'
import { shortcutPreference } from './shortcut-preference'
import { blank, defaultLayout, effect, node, paint, stroke } from './model'
import { emptySystem } from './design-system'
import { dispatchEditorCommand } from './editor-commands'
import type { DesktopBridge, DesktopCommand } from './desktop'
import * as localStore from './local-store'
import * as startupPreview from './startup-preview'

vi.mock('./kernel/Surface', async () => {
  const { useLayoutEffect } = await import('react')
  return {
    KernelSurface(props: import('./kernel/Surface').SurfaceProps) {
      useLayoutEffect(() => {
        props.onPresentation?.({ ...props, epoch: props.presentationEpoch!, pixelRatio: 1, managed: false })
      }, [props.document, props.pageId, props.view, props.width, props.height, props.presentationEpoch, props.onPresentation])
      return <div data-testid="surface-boundary" />
    },
  }
})

const stylesCss = readFileSync(new URL('./styles.css', import.meta.url), 'utf8')
const polishCss = readFileSync(new URL('./chrome-polish.css', import.meta.url), 'utf8')
const figmaWorkspaceCss = readFileSync(new URL('./figma-editor-workspace.css', import.meta.url), 'utf8')

let dom: any
let root: Root
let mount: HTMLDivElement
let capturedEditor: Editor | undefined
let errors: unknown[][]

beforeEach(async () => {
  dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://design.invalid/' })
  for (const name of [
    'window', 'document', 'navigator', 'HTMLElement', 'HTMLButtonElement', 'HTMLInputElement',
    'HTMLSelectElement', 'HTMLTextAreaElement', 'HTMLCanvasElement', 'Element', 'Node',
    'Event', 'MouseEvent', 'PointerEvent', 'KeyboardEvent', 'localStorage', 'getComputedStyle',
  ]) {
    vi.stubGlobal(name, name === 'window' ? dom.window : dom.window[name] ?? dom.window.MouseEvent)
  }
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('devicePixelRatio', 1)
  vi.stubGlobal('CSS', { escape: (value: string) => value.replace(/[^a-zA-Z0-9_-]/g, ch => `\\${ch}`) })
  dom.window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { cb(0); return 1 })
  vi.stubGlobal('cancelAnimationFrame', () => {})
  dom.window.HTMLElement.prototype.scrollTo = function () {}
  dom.window.HTMLElement.prototype.scrollIntoView = function () {}
  Object.defineProperties(dom.window.HTMLElement.prototype, {
    clientWidth: { configurable: true, get: () => 1280 },
    clientHeight: { configurable: true, get: () => 840 },
  })
  vi.spyOn(dom.window.HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
    left: 100, top: 100, right: 300, bottom: 260, width: 200, height: 160, x: 100, y: 100, toJSON() {},
  })
  vi.spyOn(dom.window.HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  vi.spyOn(localStore, 'localOpen').mockResolvedValue(null)
  vi.spyOn(localStore, 'localList').mockResolvedValue([])
  vi.spyOn(localStore.SaveCoordinator.prototype, 'save').mockResolvedValue()
  vi.spyOn(localStore, 'localSelect').mockResolvedValue()
  vi.spyOn(startupPreview, 'readStartupPreview').mockResolvedValue(undefined)

  const style = document.createElement('style')
  style.textContent = `${stylesCss}\n${polishCss}\n${figmaWorkspaceCss}`
  document.head.append(style)

  const originalSet = Editor.prototype.set
  capturedEditor = undefined
  vi.spyOn(Editor.prototype, 'set').mockImplementation(function (this: Editor, patch) {
    capturedEditor ??= this
    return originalSet.call(this, patch)
  })
  errors = []
  vi.spyOn(console, 'error').mockImplementation((...args) => errors.push(args))
  interfacePreference.reset()
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  shortcutPreference.set('figma-like')
  mount = document.createElement('div')
  document.body.append(mount)
  root = (await import('react-dom/client')).createRoot(mount)
})

afterEach(async () => {
  await act(async () => root.unmount())
  capturedEditor?.dispose()
  interfacePreference.reset()
  shortcutPreference.set('figma-like')
  dom.window.close()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  expect(errors).toEqual([])
})

async function typeInput(input: HTMLInputElement, value: string) {
  await act(async () => {
    input.focus()
    Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

async function commitEnter(input: HTMLInputElement) {
  await act(async () => {
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
  })
}

test('Figma UI3 CSS tokens use neutral surfaces, #0d99ff accent, and dark #1e1e1e context menu while keeping #3459d4 base contract', () => {
  expect(polishCss).toMatch(/--workspace-accent:\s*#3459d4;/)
  expect(figmaWorkspaceCss).toMatch(/--workspace-panel:\s*#ffffff;/)
  expect(figmaWorkspaceCss).toMatch(/--workspace-field:\s*#f5f5f5;/)
  expect(figmaWorkspaceCss).toMatch(/--workspace-border:\s*#e6e6e6;/)
  expect(figmaWorkspaceCss).toMatch(/--workspace-text:\s*#1e1e1e;/)
  expect(figmaWorkspaceCss).toMatch(/--workspace-muted:\s*#666666;/)
  expect(figmaWorkspaceCss).toMatch(/--workspace-accent:\s*#0b74d1;/)
  expect(figmaWorkspaceCss).toMatch(/--chrome-action:\s*#0d99ff;/)
  expect(figmaWorkspaceCss).toMatch(/--context-menu-surface:\s*#1e1e1e;/)
  expect(figmaWorkspaceCss).toMatch(/--context-menu-highlight:\s*#0d99ff;/)
  expect(figmaWorkspaceCss).not.toMatch(/#fcfbf7|#216a5e|#233632/i)
})

test('Mounted Figma App hides idle shortcut footer, removes unavailable tool dump, and handles toggle-ui command', async () => {
  let sendNativeCommand: ((cmd: DesktopCommand) => void) | undefined
  Object.defineProperty(window, 'coreDesktop', {
    configurable: true,
    value: {
      version: 1,
      renderPolicy: { cpuOnly: true },
      onCommand: (cb: (cmd: DesktopCommand) => void) => { sendNativeCommand = cb; return () => {} },
      onCloseRequested: () => () => {},
      setDirty: async () => {},
      readRecovery: async () => ({ status: 'cancelled' }),
      writeRecovery: async () => ({ status: 'ok' }),
      clearRecovery: async () => ({ status: 'ok' }),
      saveDocument: async () => ({ status: 'cancelled' }),
    } as unknown as DesktopBridge,
  })
  await act(async () => {
    root.render(<App />)
    for (let i = 0; i < 40; i++) await Promise.resolve()
  })
  const resume = [...document.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.includes('继续编辑'))
  if (resume) await act(async () => resume.click())

  const footer = document.querySelector<HTMLElement>('.editor-shell > footer')!
  expect(footer).not.toBeNull()
  expect(footer.hidden).toBe(true)
  expect(footer.textContent).not.toContain('空格拖动画布')

  // The docked sidebar keeps utility tools available without a second toolbar menu.
  expect(document.querySelector('.figma-workspace-tools button[aria-label="实用工具"]')).toBeNull()
  const tools = document.querySelector<HTMLButtonElement>('.workspace-rail button[aria-label="工具"]')!
  expect(tools).not.toBeNull()
  await act(async () => tools.click())
  const menu = document.querySelector<HTMLElement>('.workspace-tool-panel section[aria-label="实用工具"]')!
  expect(menu).not.toBeNull()
  expect(menu.textContent).not.toContain('已解码但尚未提供')
  expect(menu.textContent).not.toContain('未提供')
  await act(async () => tools.click())

  // Native Show/Hide UI menu command toggles chrome-hidden cleanly.
  const shell = document.querySelector<HTMLElement>('.editor-shell')!
  expect(shell.classList.contains('chrome-hidden')).toBe(false)
  await act(async () => sendNativeCommand?.('toggle-ui'))
  expect(shell.classList.contains('chrome-hidden')).toBe(true)
  await act(async () => sendNativeCommand?.('toggle-ui'))
  expect(shell.classList.contains('chrome-hidden')).toBe(false)
})

test('AssetsPanel groups Component Set variants and slash-prefixed sets with variant badges and mini SVG previews', async () => {
  const doc = blank('Assets grouping')
  const set = node('frame', 0, 0, 240, 120)
  set.name = 'Button'
  set.componentSet = true
  const primary = node('frame', 10, 10, 96, 36)
  primary.name = 'Variant=Primary'
  primary.component = { properties: {}, variants: { Variant: 'Primary' } }
  const secondary = node('frame', 120, 10, 96, 36)
  secondary.name = 'Variant=Secondary'
  secondary.component = { properties: {}, variants: { Variant: 'Secondary' } }
  set.children = [primary.id, secondary.id]

  const iconA = node('frame', 0, 160, 24, 24)
  iconA.name = 'Icon/Search'
  iconA.component = { properties: {}, variants: {} }
  const iconB = node('frame', 40, 160, 24, 24)
  iconB.name = 'Icon/Close'
  iconB.component = { properties: {}, variants: {} }

  const solo = node('frame', 100, 160, 80, 40)
  solo.name = 'Badge'
  solo.component = { properties: {}, variants: {} }

  for (const item of [set, primary, secondary, iconA, iconB, solo]) doc.nodes[item.id] = item
  doc.pages[0].children = [set.id, iconA.id, iconB.id, solo.id]
  const editor = new Editor(doc)
  try {
    await act(async () => {
      root.render(<PendingEditContext.Provider value={editor}><AssetsPanel editor={editor} /></PendingEditContext.Provider>)
    })
    const groups = [...mount.querySelectorAll<HTMLElement>('[data-testid="component-set-group"]')]
    expect(groups).toHaveLength(1)
    expect(groups[0].textContent).toContain('❖ Button')
    expect(groups[0].querySelector('[data-testid="component-variant-badge"]')?.textContent).toBe('2 个变体')

    const folders = [...mount.querySelectorAll<HTMLElement>('[data-testid="component-folder-group"]')]
    expect(folders).toHaveLength(1)
    expect(folders[0].textContent).toContain('Icon')
    expect(folders[0].querySelector('.component-folder-count')?.textContent).toBe('2 个组件')
    // 1 representative Component Set card + 2 folder components + 1 standalone component = 4 previews
    expect(mount.querySelectorAll('[data-testid="component-asset-preview"] svg').length).toBe(4)

    // Collapsing a slash-grouped folder hides its component cards and re-expanding restores them.
    const header = folders[0].querySelector<HTMLButtonElement>('.component-set-header')!
    expect(header.getAttribute('aria-expanded')).toBe('true')
    await act(async () => header.click())
    expect(header.getAttribute('aria-expanded')).toBe('false')
    expect(folders[0].querySelectorAll('.component-asset')).toHaveLength(0)
    await act(async () => header.click())
    expect(folders[0].querySelectorAll('.component-asset')).toHaveLength(2)
  } finally {
    editor.dispose()
  }
})

test('Inspector quick actions (◇, ◐, ◫) and MultiSelectionInspector localized blend modes work in Figma mode', async () => {
  const doc = blank('Quick actions')
  const a = node('rectangle', 20, 20, 80, 80)
  const b = node('ellipse', 60, 40, 80, 80)
  doc.nodes[a.id] = a
  doc.nodes[b.id] = b
  doc.pages[0].children = [a.id, b.id]
  const editor = new Editor(doc)
  try {
    editor.select([a.id])
    await act(async () => {
      root.render(<PendingEditContext.Provider value={editor}><Inspector editor={editor} /></PendingEditContext.Provider>)
    })
    const maskBtn = mount.querySelector<HTMLButtonElement>('[data-testid="figma-quick-mask"]')!
    expect(maskBtn).not.toBeNull()
    await act(async () => maskBtn.click())
    expect(editor.state.doc.nodes[a.id].mask).toBe(true)
    await act(async () => editor.undo())
    expect(editor.state.doc.nodes[a.id].mask).toBe(false)

    // Multi-selection: blend mode localized labels + Boolean Union quick action.
    await act(async () => {
      editor.select([a.id, b.id])
      root.render(<PendingEditContext.Provider value={editor}><Inspector editor={editor} /></PendingEditContext.Provider>)
    })
    expect(mount.querySelector('select[aria-label="混合模式"]')).toBeNull()
    const blendTrigger = mount.querySelector<HTMLButtonElement>('button[aria-label="混合模式"]')!
    expect(blendTrigger.classList.contains('app-select-trigger')).toBe(true)
    await act(async () => blendTrigger.click())
    const blendMenu = document.querySelector<HTMLElement>('[role="listbox"][aria-label="混合模式"]')!
    const optionTexts = [...blendMenu.querySelectorAll('[role="option"]')].map(o => o.textContent)
    expect(optionTexts).toContain('正片叠底')
    expect(optionTexts).toContain('滤色')
    expect(optionTexts).toContain('线性减淡（添加）')
    expect(optionTexts).not.toContain('multiply')
    await act(async () => blendMenu.querySelector<HTMLButtonElement>('[data-value="multiply"]')!.click())
    expect(editor.state.doc.nodes[a.id].blend).toBe('multiply')
    expect(editor.state.doc.nodes[b.id].blend).toBe('multiply')

    const booleanTrigger = mount.querySelector<HTMLButtonElement>('[data-testid="figma-quick-boolean"]')!
    await act(async () => booleanTrigger.click())
    const unionItem = [...document.querySelectorAll<HTMLButtonElement>('.multi-boolean-menu [role="menuitem"]')].find(el => el.textContent === '联集')!
    expect(unionItem).toBeDefined()
    await act(async () => unionItem.click())
    for (let i = 0; i < 10; i++) await Promise.resolve()
    const createdId = editor.state.selection[0]
    expect(editor.state.doc.nodes[createdId]?.booleanOperation).toBe('union')
  } finally {
    editor.dispose()
  }
})

test('4-dot Shared Style Picker (∷) creates, applies, and detaches shared styles on Fill, Stroke, Typography, and Effects', async () => {
  const doc = blank('Shared styles')
  doc.schemaVersion = 12
  doc.designSystem = emptySystem()
  const rect = node('rectangle', 0, 0, 100, 80)
  rect.fills = [paint('#0d99ff')]
  rect.strokes = [stroke('#ff4400', 2)]
  rect.effects = [effect('shadow')]
  const second = node('rectangle', 140, 0, 100, 80)
  const label = node('text', 0, 120, 120, 32)
  label.text = 'Hello UI3'
  for (const item of [rect, second, label]) doc.nodes[item.id] = item
  doc.pages[0].children = [rect.id, second.id, label.id]
  const editor = new Editor(doc)
  try {
    editor.select([rect.id])
    await act(async () => {
      root.render(<PendingEditContext.Provider value={editor}><Inspector editor={editor} /></PendingEditContext.Provider>)
    })
    for (const field of ['fills', 'strokes', 'effects'] as const) {
      const trigger = mount.querySelector<HTMLButtonElement>(`[data-testid="shared-style-trigger-${field}"]`)!
      expect(trigger).not.toBeNull()
      await act(async () => trigger.click())
      const nameInput = document.querySelector<HTMLInputElement>('.figma-shared-style-popover input[aria-label="新样式名称"]')!
      await typeInput(nameInput, `Brand ${field}`)
      await act(async () => {
        document.querySelector<HTMLButtonElement>('[data-testid="shared-style-create-btn"]')!.click()
      })
      expect(editor.state.doc.nodes[rect.id].styleRefs?.[field], editor.state.message).toBeTruthy()
    }

    // Apply existing Fill style to second rectangle, then detach it.
    await act(async () => {
      editor.select([second.id])
      root.render(<PendingEditContext.Provider value={editor}><Inspector editor={editor} /></PendingEditContext.Provider>)
    })
    await act(async () => mount.querySelector<HTMLButtonElement>('[data-testid="shared-style-trigger-fills"]')!.click())
    const option = [...document.querySelectorAll<HTMLButtonElement>('.figma-shared-style-option')].find(b => b.textContent?.includes('Brand fills'))!
    expect(option).toBeDefined()
    await act(async () => option.click())
    expect(editor.state.doc.nodes[second.id].fills[0].color.toLowerCase()).toBe('#0d99ff')
    expect(editor.state.doc.nodes[second.id].styleRefs?.fills).toBeTruthy()

    // The visible linked style name opens the same picker as the 4-dot
    // trigger. Opening and searching never edits the document.
    const linkedDoc = editor.state.doc
    const linkedName = mount.querySelector<HTMLElement>('[data-testid="linked-style-fills"] [role="button"]')!
    expect(linkedName).not.toBeNull()
    await act(async () => linkedName.click())
    expect(document.querySelector('.figma-shared-style-popover')).not.toBeNull()
    await act(async () => linkedName.click())
    expect(document.querySelector('.figma-shared-style-popover')).toBeNull()
    // A Figma shared style owns the paint: the swatch states that before and
    // after the click instead of attempting an unowned color transaction.
    const swatch = mount.querySelector<HTMLButtonElement>('[data-property-section="fill"] .color-swatch-trigger')!
    expect(swatch.getAttribute('data-style-bound')).toBe('true')
    expect(swatch.getAttribute('title')).toContain('共享样式')
    await act(async () => swatch.click())
    expect(document.querySelector('[role="alert"]')?.textContent).toContain('共享样式')
    expect(editor.state.doc).toBe(linkedDoc)

    const detachBtn = mount.querySelector<HTMLButtonElement>('[data-testid="linked-style-fills"] button')!
    await act(async () => detachBtn.click())
    expect(editor.state.doc.nodes[second.id].styleRefs?.fills).toBeUndefined()
    expect(editor.state.doc.nodes[second.id].fills[0].color.toLowerCase()).toBe('#0d99ff')

    // Typography shared style on text node.
    await act(async () => {
      editor.select([label.id])
      root.render(<PendingEditContext.Provider value={editor}><Inspector editor={editor} /></PendingEditContext.Provider>)
    })
    const textTrigger = mount.querySelector<HTMLButtonElement>('[data-testid="shared-style-trigger-textStyle"]')!
    expect(textTrigger).not.toBeNull()
    await act(async () => textTrigger.click())
    const textStyleName = document.querySelector<HTMLInputElement>('.figma-shared-style-popover input[aria-label="新样式名称"]')!
    await typeInput(textStyleName, 'Heading 1')
    await act(async () => {
      document.querySelector<HTMLButtonElement>('[data-testid="shared-style-create-btn"]')!.click()
    })
    expect(editor.state.doc.nodes[label.id].styleRefs?.textStyle, editor.state.message).toBeTruthy()
  } finally {
    editor.dispose()
  }
})

test('Stroke row renders inline Hex, live preview without Cancel/Apply, variable binding, and miterLimit input', async () => {
  const doc = blank('Stroke parity')
  doc.schemaVersion = 6
  const sys = doc.designSystem = emptySystem()
  sys.collections.c = { name: 'Tokens', defaultMode: 'Light', modes: ['Light'] }
  sys.variables.accent = { name: 'StrokeAccent', kind: 'color', collection: 'c', scopes: ['STROKE_COLOR'], values: { Light: '#00aa88' } }

  const rect = node('rectangle', 0, 0, 120, 80)
  const st = stroke('#223344', 3)
  st.join = 'miter'
  rect.strokes = [st]
  doc.nodes[rect.id] = rect
  doc.pages[0].children = [rect.id]
  const editor = new Editor(doc)
  try {
    editor.select([rect.id])
    await act(async () => {
      root.render(<PendingEditContext.Provider value={editor}><Inspector editor={editor} /></PendingEditContext.Provider>)
    })
    // Inline stroke hex input commits cleanly.
    const strokeHex = mount.querySelector<HTMLInputElement>('input[aria-label="描边颜色"]')!
    expect(strokeHex.value).toBe('223344')
    await typeInput(strokeHex, 'ff5500')
    await commitEnter(strokeHex)
    expect(editor.authoredDocument.nodes[rect.id].strokes[0].paint.color.toLowerCase()).toBe('#ff5500')

    // Miter angle input lives inside the floating Stroke settings popover when join === 'miter',
    // converts degrees <-> SVG miterLimit, and omits default 4 (~28.96°).
    const advancedToggle = mount.querySelector<HTMLButtonElement>('[data-testid="figma-stroke-advanced-toggle"]')!
    expect(advancedToggle).not.toBeNull()
    await act(async () => advancedToggle.click())
    const miterInput = mount.querySelector<HTMLInputElement>('input[aria-label="尖角角度"]')!
    expect(miterInput).not.toBeNull()
    expect(miterInput.value).toBe('28.96')
    await typeInput(miterInput, '15')
    await commitEnter(miterInput)
    expect(editor.authoredDocument.nodes[rect.id].strokes[0].miterLimit).toBeCloseTo(7.6613, 3)
    await typeInput(miterInput, '28.96')
    await commitEnter(miterInput)
    expect(editor.authoredDocument.nodes[rect.id].strokes[0].miterLimit).toBeUndefined()
    await act(async () => advancedToggle.click())

    // Stroke color popover previews live without Cancel/Apply buttons and binds color variable.
    const strokeSection = mount.querySelector<HTMLElement>('[data-property-section="stroke"]')!
    const swatch = strokeSection.querySelector<HTMLButtonElement>('button[aria-label="颜色"]')!
    await act(async () => swatch.click())
    const dialog = document.querySelector<HTMLElement>('.property-color-popover[role="dialog"]')!
    expect(dialog).not.toBeNull()
    expect(dialog.querySelector('.property-color-actions')).toBeNull()
    const hexField = dialog.querySelector<HTMLInputElement>('input[aria-label="填充颜色值"]')!
    await typeInput(hexField, '#7744ff')
    expect(editor.state.doc.nodes[rect.id].strokes[0].paint.color.toLowerCase()).toBe('#7744ff')

    const varBtn = dialog.querySelector<HTMLButtonElement>('button[aria-label="变量"]')!
    expect(varBtn.disabled).toBe(false)
    await act(async () => varBtn.click())
    const varOption = [...dialog.querySelectorAll<HTMLElement>('[role="option"]')].find(el => el.textContent?.includes('StrokeAccent'))!
    expect(varOption).toBeDefined()
    await act(async () => varOption.click())
    expect(editor.authoredDocument.nodes[rect.id].bindings?.['strokes.0.paint.color']).toBe('accent')
    expect(editor.state.doc.nodes[rect.id].strokes[0].paint.color.toLowerCase()).toBe('#00aa88')
  } finally {
    editor.dispose()
  }
})

test('Auto Layout defaults to compact 2-axis padding and expands via Individual padding toggle', async () => {
  const doc = blank('Padding toggle')
  const frame = node('frame', 0, 0, 200, 120)
  frame.layout = { ...defaultLayout(), padding: [12, 24, 12, 24] }
  doc.nodes[frame.id] = frame
  doc.pages[0].children = [frame.id]
  const editor = new Editor(doc)
  try {
    editor.select([frame.id])
    await act(async () => {
      root.render(<PendingEditContext.Provider value={editor}><Inspector editor={editor} /></PendingEditContext.Provider>)
    })
    expect(mount.querySelector('input[aria-label="水平内边距"]')).not.toBeNull()
    expect(mount.querySelector('input[aria-label="垂直内边距"]')).not.toBeNull()
    expect(mount.querySelector('input[aria-label="上内边距"]')).toBeNull()

    const toggle = mount.querySelector<HTMLButtonElement>('[data-testid="toggle-individual-padding"]')!
    expect(toggle.getAttribute('aria-pressed')).toBe('false')
    await act(async () => toggle.click())
    expect(toggle.getAttribute('aria-pressed')).toBe('true')
    expect(mount.querySelector('input[aria-label="上内边距"]')).not.toBeNull()
    expect(mount.querySelector('input[aria-label="右内边距"]')).not.toBeNull()
    expect(mount.querySelector('input[aria-label="下内边距"]')).not.toBeNull()
    expect(mount.querySelector('input[aria-label="左内边距"]')).not.toBeNull()
  } finally {
    editor.dispose()
  }
})

test('Figma Desktop menu commands execute text styling, view toggles, lock/visibility, and tidy-up', async () => {
  const doc = blank('Menu commands')
  const t = node('text', 0, 0, 120, 32)
  t.text = 'Menu Text'
  const r1 = node('rectangle', 0, 60, 40, 40)
  const r2 = node('rectangle', 55, 60, 40, 40)
  const r3 = node('rectangle', 140, 60, 40, 40)
  for (const item of [t, r1, r2, r3]) doc.nodes[item.id] = item
  doc.pages[0].children = [t.id, r1.id, r2.id, r3.id]
  const editor = new Editor(doc)
  try {
    await dispatchEditorCommand(editor, 'toggle-rulers')
    expect(editor.state.rulers).toBe(true)
    await dispatchEditorCommand(editor, 'toggle-layout-grids')
    expect(editor.state.showAuthoredLayout).toBe(false)

    editor.select([t.id])
    await dispatchEditorCommand(editor, 'text-bold')
    expect(editor.state.doc.nodes[t.id].textStyle?.weight).toBe(700)
    await dispatchEditorCommand(editor, 'text-italic')
    expect(editor.state.doc.nodes[t.id].textStyle?.italic).toBe(true)
    await dispatchEditorCommand(editor, 'text-underline')
    expect(editor.state.doc.nodes[t.id].textRuns?.[0]?.underline).toBe(true)
    await dispatchEditorCommand(editor, 'text-strikethrough')
    expect(editor.state.doc.nodes[t.id].textRuns?.[0]?.strikethrough).toBe(true)
    await dispatchEditorCommand(editor, 'text-align-center')
    expect(editor.state.doc.nodes[t.id].textStyle?.align).toBe('center')

    await dispatchEditorCommand(editor, 'toggle-visibility')
    expect(editor.state.doc.nodes[t.id].visible).toBe(false)
    await dispatchEditorCommand(editor, 'toggle-visibility')
    expect(editor.state.doc.nodes[t.id].visible).toBe(true)

    await dispatchEditorCommand(editor, 'toggle-lock')
    expect(editor.state.doc.nodes[t.id].locked).toBe(true)
    await dispatchEditorCommand(editor, 'toggle-lock')
    expect(editor.state.doc.nodes[t.id].locked).toBe(false)

    editor.select([r1.id, r2.id, r3.id])
    await dispatchEditorCommand(editor, 'tidy-up')
    const xs = [r1.id, r2.id, r3.id].map(id => editor.state.doc.nodes[id].transform[4])
    expect(Math.abs((xs[1] - xs[0]) - (xs[2] - xs[1]))).toBeLessThan(1e-3)
  } finally {
    editor.dispose()
  }
})

test('Figma UI3 compact Inspector eliminates duplicate constraints, flattens Fill/Stroke rows, and fixes multi-boolean font size', async () => {
  const doc = blank('UI3 compaction')
  const parent = node('frame', 0, 0, 360, 240)
  const child = node('rectangle', 24, 24, 120, 64)
  child.fills = [paint('#0d99ff')]
  child.strokes = [stroke('#1e1e1e', 2)]
  const sibling = node('ellipse', 180, 24, 80, 64)
  sibling.opacity = 0.5
  parent.children = [child.id, sibling.id]
  for (const item of [parent, child, sibling]) doc.nodes[item.id] = item
  doc.pages[0].children = [parent.id]
  const editor = new Editor(doc)
  try {
    editor.select([child.id])
    await act(async () => {
      root.render(
        <div className="editor-shell" data-ui-mode="figma">
          <div className="properties-workspace">
            <div className="properties-content">
              <PendingEditContext.Provider value={editor}><Inspector editor={editor} /></PendingEditContext.Provider>
            </div>
          </div>
        </div>,
      )
    })
    // Single-line kind header in Figma mode.
    expect(mount.querySelector('.property-selection-title h2')?.textContent).toBe('矩形')
    expect(mount.querySelector('.property-selection-title > span')).toBeNull()

    // Collapsible constraints disclosure in Position, and NO duplicate constraints select in LayoutPanel.
    expect(mount.querySelector('details.figma-constraints-disclosure')).not.toBeNull()
    expect(mount.querySelectorAll('select[aria-label="水平约束"], select[aria-label="垂直约束"]')).toHaveLength(0)
    expect(mount.querySelectorAll('button[aria-label="水平约束"][aria-haspopup="listbox"]')).toHaveLength(1)
    expect(mount.querySelectorAll('button[aria-label="垂直约束"][aria-haspopup="listbox"]')).toHaveLength(1)

    // 1-row Appearance with Opacity + Corner radius side-by-side.
    const appearanceRow = mount.querySelector('.figma-appearance-row')!
    expect(appearanceRow).not.toBeNull()
    expect(appearanceRow.querySelector('input[aria-label="透明度 %"]')).not.toBeNull()
    expect(appearanceRow.querySelector('input[aria-label="圆角"]')).not.toBeNull()

    // Flat Fill & Stroke items (no .property-title header or card border).
    const fillSection = mount.querySelector('[data-property-section="fill"]')!
    const fillItem = fillSection.querySelector<HTMLElement>('.figma-paint-item')!
    expect(fillItem).not.toBeNull()
    expect(fillSection.querySelector('.property-title')).toBeNull()
    expect(getComputedStyle(fillItem).borderTopWidth).toBe('0px')
    expect(fillSection.textContent).not.toContain('填充1')

    const strokeSection = mount.querySelector('[data-property-section="stroke"]')!
    const strokeItem = strokeSection.querySelector<HTMLElement>('.figma-paint-item')!
    expect(strokeItem).not.toBeNull()
    expect(strokeSection.querySelector('.figma-stroke-primary-grid')).not.toBeNull()
    expect(strokeSection.querySelector('details.figma-stroke-advanced')).toBeNull()
    expect(strokeSection.querySelector('[data-testid="figma-stroke-advanced-toggle"]')).not.toBeNull()
    expect(strokeSection.querySelector('.property-title')).toBeNull()
    expect(getComputedStyle(strokeItem).borderTopWidth).toBe('0px')

    // Multi-selection boolean menu button keeps 11px font size instead of inheriting 20px from .panel-tabs button.
    await act(async () => {
      editor.select([child.id, sibling.id])
    })
    await act(async () => {
      mount.querySelector<HTMLButtonElement>('[data-testid="figma-quick-boolean"]')!.click()
    })
    const menuBtn = document.querySelector<HTMLButtonElement>('.multi-boolean-menu button')!
    expect(getComputedStyle(menuBtn).fontSize).toBe('11px')
  } finally {
    editor.dispose()
  }
})

test('AssetsPanel strips redundant Component Set prefix and Figma App wires sidebar collapse + ? shortcut button', async () => {
  const doc = blank('Variant card labels')
  const iconA = node('frame', 0, 0, 24, 24)
  iconA.name = 'Button / Primary'
  iconA.component = { properties: {}, variants: {} }
  const iconB = node('frame', 40, 0, 24, 24)
  iconB.name = 'Button / Secondary'
  iconB.component = { properties: {}, variants: {} }
  doc.nodes[iconA.id] = iconA
  doc.nodes[iconB.id] = iconB
  doc.pages[0].children = [iconA.id, iconB.id]
  const editor = new Editor(doc)
  try {
    await act(async () => {
      root.render(<PendingEditContext.Provider value={editor}><AssetsPanel editor={editor} /></PendingEditContext.Provider>)
    })
    const cards = [...mount.querySelectorAll<HTMLButtonElement>('.component-set-variants .component-asset')]
    expect(cards).toHaveLength(2)
    expect(cards[0].getAttribute('aria-label')).toBe('Button / Primary')
    expect(cards[0].querySelector('strong')?.textContent).toBe('❖ Primary')
    expect(cards[1].querySelector('strong')?.textContent).toBe('❖ Secondary')
  } finally {
    editor.dispose()
  }

  let sendNativeCommand: ((cmd: DesktopCommand) => void) | undefined
  Object.defineProperty(window, 'coreDesktop', {
    configurable: true,
    value: {
      version: 1,
      renderPolicy: { cpuOnly: true },
      onCommand: (cb: (cmd: DesktopCommand) => void) => { sendNativeCommand = cb; return () => {} },
      onCloseRequested: () => () => {},
      setDirty: async () => {},
      readRecovery: async () => ({ status: 'cancelled' }),
      writeRecovery: async () => ({ status: 'ok' }),
      clearRecovery: async () => ({ status: 'ok' }),
      saveDocument: async () => ({ status: 'cancelled' }),
    } as unknown as DesktopBridge,
  })
  await act(async () => {
    root.render(<App />)
    for (let i = 0; i < 40; i++) await Promise.resolve()
  })
  const resume = [...document.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.includes('继续编辑'))
  if (resume) await act(async () => resume.click())

  // Sidebar document title hosts the single UI collapse button, and PageList starts expanded in rail mode.
  expect(document.querySelector('.layers-document-title .ui-collapse-toggle')).not.toBeNull()
  expect(document.querySelector('.editor-header .document-title .ui-collapse-toggle')).toBeNull()
  expect(document.querySelector('.layers-pages')?.getAttribute('data-pages-expanded')).toBe('true')

  // Bottom-right ? button and native Help > Keyboard Shortcuts command toggle ShortcutReference.
  const helpBtn = document.querySelector<HTMLButtonElement>('[data-testid="figma-help-trigger"]')!
  expect(helpBtn).not.toBeNull()
  await act(async () => helpBtn.click())
  expect(document.querySelector('.shortcut-reference')).not.toBeNull()
  await act(async () => sendNativeCommand?.('shortcut-reference'))
  expect(document.querySelector('.shortcut-reference')).toBeNull()
})
