// @vitest-environment jsdom
// Regression contracts for #6228: heterogeneous multi-selection states,
// rotated layout/grid cursors, typography unit ordering, vector-toolbar
// clearance and platform-aware shortcut presentation. DOM/geometry checks
// only; no native Electron or visual pixel acceptance is claimed.
import { readFileSync } from 'node:fs'
import { URL as FileURL } from 'node:url'
import postcss from 'postcss'
import { act, useSyncExternalStore } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { CanvasLayoutHandles } from './CanvasLayoutHandles'
import { Editor } from './engine'
import { Inspector } from './Inspector'
import { MultiSelectionInspector } from './MultiSelectionInspector'
import { PendingEditContext } from './pending-edit-context'
import { SketchDisplayPreview } from './SketchDisplayPreview'
import { ViewControls } from './ViewControls'
import { emptySystem } from './design-system'
import { multiply, rotate } from './geometry'
import { interfacePreference } from './interface-preference'
import { blank, defaultLayout, defaultTextStyle, node, type DesignNode } from './model'
import { rotatedResizeCursor } from './rotated-cursor'
import { shortcutPreference } from './shortcut-preference'

vi.mock('./kernel/Surface', async () => {
  const { useLayoutEffect } = await import('react')
  return {
    KernelSurface(props: import('./kernel/Surface').SurfaceProps) {
      useLayoutEffect(() => {
        props.onPresentation?.({
          ...props,
          epoch: props.presentationEpoch ?? 0,
          pixelRatio: 1,
          managed: false,
        })
      }, [props.document, props.pageId, props.view, props.width, props.height, props.presentationEpoch, props.onPresentation])
      return <div data-testid="surface-boundary" />
    },
  }
})

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let roots: Root[] = []
let editors: Editor[] = []
let clears: (() => void)[] = []

beforeEach(() => {
  if (!globalThis.ResizeObserver) {
    Object.defineProperty(globalThis, 'ResizeObserver', {
      configurable: true,
      writable: true,
      value: class { observe() {} disconnect() {} },
    })
  }
  if (!window.matchMedia) {
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    })
  }
  localStorage.clear()
  interfacePreference.reset()
  shortcutPreference.reset()
})

afterEach(async () => {
  for (const root of roots.splice(0)) await act(async () => root.unmount())
  for (const editor of editors.splice(0)) editor.dispose()
  for (const clear of clears.splice(0)) clear()
  document.body.replaceChildren()
  interfacePreference.reset()
  shortcutPreference.reset()
  localStorage.clear()
  vi.restoreAllMocks()
})

function newEditor(doc = blank('6228 test')) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

function mount(element: React.ReactNode, host = document.createElement('div')) {
  if (!host.isConnected) document.body.append(host)
  const root = createRoot(host)
  roots.push(root)
  return { host, render: (next: React.ReactNode) => act(async () => { root.render(next) }) }
}

function setPlatform(value: string) {
  const previous = Object.getOwnPropertyDescriptor(navigator, 'platform')
  Object.defineProperty(navigator, 'platform', { configurable: true, value })
  clears.push(() => {
    if (previous) Object.defineProperty(navigator, 'platform', previous)
    else delete (navigator as unknown as Record<string, unknown>).platform
  })
}

function InspectorHarness({ editor, ids }: { editor: Editor; ids: string[] }) {
  const { doc } = useSyncExternalStore(editor.subscribe, editor.panelSnapshot)
  const nodes = ids.map(id => doc.nodes[id]).filter(Boolean)
  return <MultiSelectionInspector editor={editor} nodes={nodes} />
}

function triggerByTestId(host: HTMLElement, testId: string) {
  const button = host.querySelector<HTMLButtonElement>(`button[data-testid="${testId}"]`)
  expect(button, `${testId} trigger`).not.toBeNull()
  return button!
}

function listbox(label: string) {
  return document.body.querySelector<HTMLElement>(`[role="listbox"][aria-label="${label}"]`)
}

async function chooseOption(trigger: HTMLButtonElement, label: string, value: string) {
  await act(async () => { trigger.click() })
  const menu = listbox(label)
  expect(menu, `${label} listbox`).not.toBeNull()
  const option = menu!.querySelector<HTMLButtonElement>(`[role="option"][data-value="${value}"]`)
  expect(option, `${label}=${value} option`).not.toBeNull()
  await act(async () => { option!.click() })
}

test('#6228 Sketch mixed character style, list style and line-height mode keep Mixed instead of coercing to empty/%', async () => {
  interfacePreference.set({ locale: 'en' })
  const doc = blank('Sketch mixed text')
  doc.schemaVersion = 43
  doc.designSystem = emptySystem()
  doc.designSystem.styles.body = {
    name: 'Body', kind: 'text',
    value: { ...defaultTextStyle(), fontSize: 16, weight: 400, align: 'start', letterSpacing: 0 } as never,
  }
  doc.designSystem.styles.title = {
    name: 'Title', kind: 'text',
    value: { ...defaultTextStyle(), fontSize: 24, weight: 700, align: 'start', letterSpacing: 0 } as never,
  }
  const a = node('text', 0, 0, 160, 40)
  const b = node('text', 0, 60, 160, 40)
  a.textStyle = { ...defaultTextStyle(), list: 'bullet', lineHeightAuto: true }
  b.textStyle = { ...defaultTextStyle(), list: 'ordered', lineHeightAuto: false, lineHeightPixels: 24 }
  a.styleRefs = { textStyle: 'body' }
  b.styleRefs = { textStyle: 'title' }
  doc.nodes = { [a.id]: a, [b.id]: b }
  doc.pages[0].children = [a.id, b.id]
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  const editor = newEditor(doc)
  editor.select([a.id, b.id])
  const mounted = mount(
    <PendingEditContext.Provider value={editor}>
      <InspectorHarness editor={editor} ids={[a.id, b.id]} />
    </PendingEditContext.Provider>,
  )
  const { host } = mounted
  await mounted.render(
    <PendingEditContext.Provider value={editor}>
      <InspectorHarness editor={editor} ids={[a.id, b.id]} />
    </PendingEditContext.Provider>,
  )

  const styleTrigger = triggerByTestId(host, 'multi-sketch-text-style-select')
  expect(styleTrigger.querySelector('.app-select-label')?.textContent).toBe('Mixed')
  await act(async () => { styleTrigger.click() })
  const styleMenu = listbox('Text Style')!
  const styleMixed = styleMenu.querySelector<HTMLButtonElement>('[role="option"][data-value="mixed"]')!
  expect(styleMixed.textContent).toBe('Mixed')
  expect(styleMixed.disabled).toBe(true)
  expect(styleMixed.getAttribute('aria-selected')).toBe('true')
  await act(async () => { styleMenu.querySelector<HTMLButtonElement>('[role="option"][data-value="body"]')!.click() })
  expect(editor.state.doc.nodes[a.id].styleRefs?.textStyle).toBe('body')
  expect(editor.state.doc.nodes[b.id].styleRefs?.textStyle).toBe('body')

  await act(async () => {
    editor.update([a.id], n => { n.textStyle = { ...n.textStyle!, list: 'bullet' } }, 'mixed list')
    editor.update([b.id], n => { n.textStyle = { ...n.textStyle!, list: 'ordered' } }, 'mixed list')
  })
  const listTrigger = triggerByTestId(host, 'data-layer-list-type')
  expect(listTrigger.querySelector('.app-select-label')?.textContent).toBe('Mixed')
  await act(async () => { listTrigger.click() })
  const listMenu = listbox('List style')!
  const listMixed = listMenu.querySelector<HTMLButtonElement>('[role="option"][data-value="mixed"]')!
  expect(listMixed.textContent).toBe('Mixed')
  expect(listMixed.disabled).toBe(true)
  await act(async () => { listMenu.querySelector<HTMLButtonElement>('[role="option"][data-value=""]')!.click() })
  expect(editor.state.doc.nodes[a.id].textStyle?.list).toBeUndefined()
  expect(editor.state.doc.nodes[b.id].textStyle?.list).toBeUndefined()

  // Restore heterogeneous line-height modes through the editor, then verify
  // the select remains Mixed and no percent-only number field is invented.
  await act(async () => {
    editor.update([a.id], n => { n.textStyle = { ...n.textStyle!, lineHeightAuto: true } }, 'mixed line height')
    editor.update([b.id], n => { n.textStyle = { ...n.textStyle!, lineHeightAuto: false, lineHeightPixels: 24 } }, 'mixed line height')
  })
  const modeTrigger = triggerByTestId(host, 'multi-line-height-mode')
  expect(modeTrigger.querySelector('.app-select-label')?.textContent).toBe('Mixed')
  expect(host.querySelector('[data-testid="multi-line-height"] input[aria-label^="Line height"]')).toBeNull()
  await act(async () => { modeTrigger.click() })
  const modeMenu = listbox('Line height mode')!
  const modeMixed = modeMenu.querySelector<HTMLButtonElement>('[role="option"][data-value="mixed"]')!
  expect(modeMixed.disabled).toBe(true)
  expect(modeMixed.getAttribute('aria-selected')).toBe('true')
  await act(async () => { modeMenu.querySelector<HTMLButtonElement>('[role="option"][data-value="auto"]')!.click() })
  expect(editor.state.doc.nodes[a.id].textStyle?.lineHeightAuto).toBe(true)
  expect(editor.state.doc.nodes[b.id].textStyle?.lineHeightAuto).toBe(true)
})

test('#6228 Figma line height is Mixed for auto vs explicit and differing pixel line heights, but stays Auto when uniform', async () => {
  const doc = blank('Figma line heights')
  const a = node('text', 0, 0, 160, 40)
  const b = node('text', 0, 60, 160, 40)
  a.textStyle = { ...defaultTextStyle(), lineHeight: 1.35, lineHeightAuto: true }
  b.textStyle = { ...defaultTextStyle(), lineHeight: 1.35, lineHeightAuto: false }
  doc.nodes = { [a.id]: a, [b.id]: b }
  doc.pages[0].children = [a.id, b.id]
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  const editor = newEditor(doc)
  editor.select([a.id, b.id])
  const mounted = mount(
    <PendingEditContext.Provider value={editor}>
      <InspectorHarness editor={editor} ids={[a.id, b.id]} />
    </PendingEditContext.Provider>,
  )
  const { host } = mounted
  await mounted.render(
    <PendingEditContext.Provider value={editor}>
      <InspectorHarness editor={editor} ids={[a.id, b.id]} />
    </PendingEditContext.Provider>,
  )
  let input = host.querySelector<HTMLInputElement>('input[aria-label="行高"]')!
  expect(input).not.toBeNull()
  expect(input.value).toBe('')
  expect(input.placeholder).toBe('混合')

  await act(async () => {
    editor.update([a.id], n => { n.textStyle = { ...n.textStyle!, lineHeightAuto: true, lineHeight: 1.35 } }, 'auto line height')
    editor.update([b.id], n => { n.textStyle = { ...n.textStyle!, lineHeightAuto: true, lineHeight: 1.35 } }, 'auto line height')
  })
  input = host.querySelector<HTMLInputElement>('input[aria-label="行高"]')!
  expect(input.value).toBe('自动')

  // Same stored ratio but different pixel-line-height values must still be
  // treated as mixed rather than showing 1.35 as if both matched.
  await act(async () => {
    editor.update([a.id], n => { n.fontSize = 20; n.textStyle = { ...n.textStyle!, lineHeightAuto: false, lineHeight: 1.35, lineHeightPixels: 27 } }, 'pixel line height')
    editor.update([b.id], n => { n.fontSize = 40; n.textStyle = { ...n.textStyle!, lineHeightAuto: false, lineHeight: 1.35, lineHeightPixels: 54 } }, 'pixel line height')
  })
  input = host.querySelector<HTMLInputElement>('input[aria-label="行高"]')!
  expect(input.value).toBe('')
  expect(input.placeholder).toBe('混合')
})

function gridFrameDoc(transform: DesignNode['transform']) {
  const doc = blank('Rotated grid')
  doc.schemaVersion = 39
  const frame = node('frame', 0, 0, 320, 240)
  frame.transform = transform
  frame.layout = {
    ...defaultLayout(), mode: 'grid', columns: 2, gap: 10, lineGap: 10,
    padding: [10, 10, 10, 10], gridRows: [{ mode: 'fixed', value: 90 }, { mode: 'fixed', value: 90 }],
  }
  const children = [node('rectangle', 0, 0, 60, 60), node('rectangle', 0, 0, 60, 60), node('rectangle', 0, 0, 60, 60)]
  frame.children = children.map(child => child.id)
  doc.nodes = Object.fromEntries([frame, ...children].map(item => [item.id, item]))
  doc.pages[0].children = [frame.id]
  return { doc, frame }
}

async function mountLayoutHandles(transform: DesignNode['transform']) {
  const { doc, frame } = gridFrameDoc(transform)
  const editor = newEditor(doc)
  editor.select([frame.id])
  const mounted = mount(<CanvasLayoutHandles editor={editor} view={{ x: 0, y: 0, zoom: 1 }} size={{ width: 800, height: 600 }} visible />)
  await mounted.render(<CanvasLayoutHandles editor={editor} view={{ x: 0, y: 0, zoom: 1 }} size={{ width: 800, height: 600 }} visible />)
  return { ...mounted, editor, frame }
}

test('#6228 rotated layout handles and grid dividers use the transformed axis instead of folded/hardcoded cursors', async () => {
  // A -45° axis points up-right: the old Math.abs(atan2) fold returned
  // nwse-resize (↖↘), 90° away from the actual drag direction.
  const diagonal = multiply(rotate(-45), [1, 0, 0, 1, 100, 80])
  expect(rotatedResizeCursor(1, 0, diagonal)).toBe('nesw-resize')
  expect(rotatedResizeCursor(0, 1, diagonal)).toBe('nwse-resize')
  const diagonalHandles = await mountLayoutHandles(diagonal)
  expect(diagonalHandles.host.querySelector<SVGGElement>('[data-testid="layout-handle-left"]')!.style.cursor).toBe('nesw-resize')
  expect(diagonalHandles.host.querySelector<SVGGElement>('[data-testid="layout-handle-top"]')!.style.cursor).toBe('nwse-resize')

  // A 90° rotation swaps the column and row divider drag axes.
  const quarter = multiply(rotate(90), [1, 0, 0, 1, 100, 80])
  const rotated = await mountLayoutHandles(quarter)
  expect(rotated.host.querySelector<SVGGElement>('[data-testid="grid-col-divider-0"]')!.style.cursor).toBe('ns-resize')
  expect(rotated.host.querySelector<SVGGElement>('[data-testid="grid-row-divider-0"]')!.style.cursor).toBe('ew-resize')
  expect(rotated.host.querySelector<SVGGElement>('[data-testid="layout-handle-left"]')!.style.cursor).toBe('ns-resize')
  expect(rotated.host.querySelector<SVGGElement>('[data-testid="layout-handle-top"]')!.style.cursor).toBe('ew-resize')
})

async function mountTypography(mode: 'figma' | 'sketch') {
  interfacePreference.set({ locale: 'zh-CN', uiMode: mode })
  const doc = blank('Typography order')
  const text = node('text', 40, 60, 260, 80)
  text.text = 'Typography'
  text.fontSize = 28
  text.textStyle = { ...defaultTextStyle(), lineHeight: 1.35, letterSpacing: 1 }
  doc.nodes[text.id] = text
  doc.pages[0].children = [text.id]
  const editor = newEditor(doc)
  editor.select([text.id])
  const host = document.createElement('div')
  host.className = 'editor-shell'
  host.dataset.uiMode = mode
  const workspace = document.createElement('div')
  workspace.className = 'properties-workspace'
  const content = document.createElement('div')
  content.className = 'properties-content'
  const inspector = document.createElement('div')
  inspector.className = 'inspector'
  workspace.append(content)
  content.append(inspector)
  host.append(workspace)
  document.body.append(host)
  const mounted = mount(<Inspector editor={editor} />, inspector)
  await mounted.render(<Inspector editor={editor} />)
  return inspector
}

test('#6228 line-height and letter-spacing rows share the unit-then-value order in both layouts', async () => {
  for (const mode of ['figma', 'sketch'] as const) {
    const inspector = await mountTypography(mode)
    const lineHeight = inspector.querySelector<HTMLElement>('.figma-line-height-cell')!
    const letterSpacing = inspector.querySelector<HTMLElement>('.letter-spacing-field-group')!
    expect(lineHeight, `${mode} line height row`).not.toBeNull()
    expect(letterSpacing, `${mode} letter spacing row`).not.toBeNull()
    expect(lineHeight.children[0].matches('button[aria-label="行高模式"]')).toBe(true)
    expect(lineHeight.children[1].classList.contains('number-field')).toBe(true)
    expect(letterSpacing.children[0].matches('button[data-testid="letter-spacing-unit"]')).toBe(true)
    expect(letterSpacing.children[1].classList.contains('number-field')).toBe(true)
  }
})

test('#6228 compact Figma vector-edit toolbar reserves the help-trigger gutter above 1180px and compacts below it', () => {
  const css = postcss.parse(readFileSync(new FileURL('./figma-editor-workspace.css', import.meta.url), 'utf8'))
  const normalize = (selector: string) => selector.replace(/\s+/g, ' ').trim()
  const target = '.editor-shell[data-ui-mode="figma"] .canvas-workspace > .figma-workspace-tools.figma-vector-edit-toolbar'
  const declarations = (rule: postcss.Rule) => Object.fromEntries(rule.nodes
    .filter((item): item is postcss.Declaration => item.type === 'decl')
    .map(item => [item.prop, item.value]))
  let base: Record<string, string> | undefined
  let compact: Record<string, string> | undefined
  css.walkRules(rule => {
    if (normalize(rule.selector) !== target) return
    const parent = rule.parent
    if (parent?.type === 'atrule' && parent.name === 'media' && parent.params === '(max-width: 1180px)') compact = declarations(rule)
    else base = declarations(rule)
  })
  expect(base).toMatchObject({ 'flex-wrap': 'nowrap', width: 'max-content', 'max-width': 'calc(100% - 112px)' })
  expect(compact).toMatchObject({ 'max-width': 'calc(100% - 16px)' })
})

test('#6228 ViewControls comments fallback follows the platform when a custom shortcut profile leaves it unbound', async () => {
  setPlatform('Win32')
  interfacePreference.set({ uiMode: 'figma', locale: 'en' })
  shortcutPreference.setMode('sketch-like')
  const editor = newEditor()
  const mounted = mount(<ViewControls editor={editor} size={{ width: 1000, height: 700 }} fit={() => {}} />)
  await mounted.render(<ViewControls editor={editor} size={{ width: 1000, height: 700 }} fit={() => {}} />)
  const commentLabel = [...mounted.host.querySelectorAll('label')].find(label => label.textContent?.includes('Comments'))
  expect(commentLabel).toBeTruthy()
  expect(commentLabel!.querySelector('kbd')?.textContent).toBe('Shift+C')
  expect(commentLabel!.querySelector('kbd')?.textContent).not.toContain('⇧')
})

test('#6228 SketchDisplayPreview status uses platformModifierText for each platform and locale', async () => {
  const status = async (platform: 'mac' | 'windows', locale: 'zh-CN' | 'en') => {
    setPlatform(platform === 'mac' ? 'MacIntel' : 'Win32')
    interfacePreference.set({ locale, uiMode: 'sketch' })
    const doc = blank('Sketch Preview')
    const board = node('frame', 0, 0, 200, 200)
    doc.nodes[board.id] = board
    doc.pages[0].children = [board.id]
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    roots.push(root)
    await act(async () => {
      root.render(
        <SketchDisplayPreview snapshot={{
          owner: { kernel_id: 'sketch', document_schema: 'sketch-native-v1', document_id: 'd1', session_epoch: 1 },
          revision: 1,
          pageId: doc.pages[0].id,
          document: doc,
          assets: {},
          warnings: [],
          sourceFonts: [],
          artboards: [board.id],
        }} />,
      )
      for (let i = 0; i < 8; i++) await Promise.resolve()
    })
    await act(async () => { for (let i = 0; i < 8; i++) await Promise.resolve() })
    return host.querySelector('[role="status"]')?.textContent ?? ''
  }
  expect(await status('windows', 'zh-CN')).toBe('原生图层已完成绘制；拖动平移，滚轮导航，Ctrl＋滚轮缩放')
  expect(await status('mac', 'zh-CN')).toBe('原生图层已完成绘制；拖动平移，滚轮导航，⌘＋滚轮缩放')
  expect(await status('windows', 'en')).toBe('Native layers are drawn. Drag to pan, scroll to navigate, and Ctrl + scroll to zoom.')
  expect(await status('mac', 'en')).toBe('Native layers are drawn. Drag to pan, scroll to navigate, and ⌘ + scroll to zoom.')
})
