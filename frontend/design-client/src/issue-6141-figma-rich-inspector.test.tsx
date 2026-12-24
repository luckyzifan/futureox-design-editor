// Mounted production Canvas + Inspector + real Editor/WASM regression for #6141.
// Only the render-device boundary is doubled; no native browser/GPU/pixel claim.
import { installDom, installTestGlobals } from './test-dom'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Canvas } from './Canvas'
import { Inspector } from './Inspector'
import { PendingEditContext } from './pending-edit-context'
import { Editor } from './engine'
import { blank, defaultTextStyle, node, paint, stroke, type DesignDocument } from './model'
import { interfacePreference } from './interface-preference'
import { shortcutPreference } from './shortcut-preference'
import { nudgePreference } from './nudge-preference'
import { supportsStrokeAlignment } from './stroke-profile'

// React must detect DOM input event support before its module is evaluated.
const bootstrapDom = await vi.hoisted(async () => {
  const { installDom } = await import('./test-dom')
  return installDom(['window', 'document', 'navigator'])
})
bootstrapDom.window.close()

vi.mock('./kernel/Surface', async () => {
  const { useLayoutEffect } = await import('react')
  return { KernelSurface(props: import('./kernel/Surface').SurfaceProps) {
    useLayoutEffect(() => {
      props.onPresentation?.({ ...props, epoch: props.presentationEpoch!, pixelRatio: 1, managed: false })
    }, [props.document, props.pageId, props.view, props.width, props.height, props.presentationEpoch, props.onPresentation])
    return <div data-testid="surface-boundary" />
  } }
})

let dom: any, root: Root, mount: HTMLDivElement, editor: Editor, errors: unknown[][]
let editText: { current: ((id: string) => void) | null }

beforeEach(() => {
  dom = installDom(['window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'HTMLTextAreaElement', 'HTMLSelectElement', 'HTMLButtonElement', 'HTMLCanvasElement', 'SVGElement', 'Element', 'Node', 'Event', 'MouseEvent', 'WheelEvent', 'KeyboardEvent', 'FocusEvent', 'CompositionEvent', 'localStorage'])
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'MacIntel' })
  installTestGlobals({
    IS_REACT_ACT_ENVIRONMENT: true,
    devicePixelRatio: 1,
    CSS: { escape: (value: string) => value.replace(/[^a-zA-Z0-9_-]/g, character => `\\${character}`) },
    ResizeObserver: class { observe() {} disconnect() {} },
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
  })
  dom.window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
  Object.defineProperties(dom.window.HTMLElement.prototype, {
    clientWidth: { configurable: true, get: () => 1000 }, clientHeight: { configurable: true, get: () => 800 },
  })
  vi.spyOn(dom.window.HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, right: 1000, bottom: 800, width: 1000, height: 800, x: 0, y: 0, toJSON() {} })
  dom.window.HTMLElement.prototype.setPointerCapture = () => {}
  dom.window.HTMLElement.prototype.hasPointerCapture = () => false
  dom.window.HTMLElement.prototype.releasePointerCapture = () => {}
  vi.spyOn(dom.window.HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  errors = []
  const error = console.error.bind(console)
  vi.spyOn(console, 'error').mockImplementation((...args) => { errors.push(args); error(...args) })
  localStorage.clear()
  shortcutPreference.set('figma-like')
  interfacePreference.reset()
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  nudgePreference.reset()
  editor = new Editor(blank('Issue 6141'))
  editor.set({ view: { x: 0, y: 0, zoom: 1 }, snap: false, snapPixels: false })
  mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
  editText = { current: null }
})

afterEach(async () => {
  await act(async () => root.unmount())
  editor.dispose()
  interfacePreference.reset()
  document.body.replaceChildren()
  dom.window.close()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  expect(errors).toEqual([])
})

const host = () => mount.querySelector<HTMLElement>('[data-testid="canvas"]')!

async function renderApp(doc: DesignDocument, ids: string[]) {
  editor.load(doc)
  editor.select(ids)
  await act(async () => {
    root.render(<PendingEditContext.Provider value={editor}><Canvas editor={editor} editTextRef={editText} /><Inspector editor={editor} /></PendingEditContext.Provider>)
    for (let i = 0; i < 8; i++) await Promise.resolve()
  })
  host().focus()
}

function field<T extends HTMLElement = HTMLInputElement>(name: string) {
  const element = [...mount.querySelectorAll<HTMLElement>('[aria-label]')].find(item => item.getAttribute('aria-label') === name)
  expect(element, `Missing ${name}`).toBeTruthy()
  return element as T
}

function setInputValue(input: HTMLInputElement, value: string) {
  const proto = input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

async function openTextEditor(textId: string) {
  await act(async () => {
    editText.current?.(textId)
    for (let i = 0; i < 8; i++) await Promise.resolve()
  })
  const area = mount.querySelector<HTMLTextAreaElement>('textarea[data-canvas-text-editor]')
  expect(area).not.toBeNull()
  return area!
}

async function selectRange(area: HTMLTextAreaElement, start: number, end: number) {
  await act(async () => {
    area.focus()
    area.setSelectionRange(start, end)
    area.dispatchEvent(new Event('select', { bubbles: true }))
    document.dispatchEvent(new Event('selectionchange', { bubbles: true }))
  })
}

async function key(target: EventTarget, value: string, options: KeyboardEventInit = {}) {
  await act(async () => {
    target.dispatchEvent(new KeyboardEvent('keydown', { key: value, bubbles: true, cancelable: true, ...options }))
  })
}

function textFixture() {
  const doc = blank('Issue 6141 rich text')
  const text = node('text', 40, 40, 240, 50)
  text.text = 'Hello Bold'
  text.fontSize = 12
  text.textStyle = defaultTextStyle()
  text.fills = [paint('#000000')]
  doc.nodes[text.id] = text
  doc.pages[0].children = [text.id]
  return { doc, text }
}

test('#6141 Inspector font size and fill edits target the active rich-text subrange, preserve undo/geometry, and mixed weight reads Mixed', async () => {
  const { doc, text } = textFixture()
  await renderApp(doc, [text.id])
  const area = await openTextEditor(text.id)
  await selectRange(area, 6, 10)
  await key(area, 'b', { code: 'KeyB', metaKey: true })
  expect(mount.querySelector('.rich-text-editor')).not.toBeNull()

  const inspector = mount.querySelector<HTMLElement>('aside.inspector')!
  expect(inspector).not.toBeNull()
  const sizeInput = field<HTMLInputElement>('字号')
  await act(async () => {
    sizeInput.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, cancelable: true, button: 0 }))
    sizeInput.focus()
    setInputValue(sizeInput, '28')
  })
  // The inspector boundary settles the pending shortcut draft first.
  expect(editor.state.doc.nodes[text.id].textRuns).toEqual([expect.objectContaining({ start: 6, end: 10, weight: 700 })])
  const fillInput = field<HTMLInputElement>('填充颜色')
  await act(async () => { fillInput.focus() })
  expect(mount.querySelector('.rich-text-editor')).not.toBeNull()
  expect(editor.state.doc.nodes[text.id].textRuns).toEqual([
    expect.objectContaining({ start: 6, end: 10, weight: 700, fontSize: 28 }),
  ])
  await act(async () => {
    fillInput.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, cancelable: true, button: 0 }))
    setInputValue(fillInput, '#E53935')
  })
  expect(mount.querySelector('.rich-text-editor')).not.toBeNull()
  const styleTrigger = document.querySelector<HTMLButtonElement>('[data-testid="figma-font-style-select"]')!
  await act(async () => { styleTrigger.focus() })

  expect(mount.querySelector('.rich-text-editor')).not.toBeNull()
  const edited = editor.state.doc.nodes[text.id]
  expect(edited.text).toBe('Hello Bold')
  expect(edited.fontSize).toBe(12)
  expect(edited.fills[0].color).toBe('#000000')
  expect(edited.transform).toEqual(text.transform)
  expect(edited.width).toBe(text.width)
  expect(edited.height).toBe(text.height)
  expect(edited.textRuns).toHaveLength(1)
  expect(edited.textRuns![0]).toMatchObject({ start: 6, end: 10, weight: 700, fontSize: 28 })
  expect(edited.textRuns![0].color?.toLowerCase()).toBe('#e53935')

  await key(area, 'Escape')
  expect(mount.querySelector('.rich-text-editor')).toBeNull()
  const committed = editor.state.doc.nodes[text.id]
  expect(committed.text).toBe('Hello Bold')
  expect(committed.textRuns).toEqual([expect.objectContaining({ start: 6, end: 10, weight: 700, fontSize: 28 })])
  expect(committed.textRuns![0].color?.toLowerCase()).toBe('#e53935')
  expect(styleTrigger.querySelector('.figma-font-style-label')?.textContent).toBe('混合')
  const weightInput = field<HTMLInputElement>('字重')
  expect(weightInput.getAttribute('placeholder')).toBe('混合')

  await act(async () => { interfacePreference.set({ locale: 'en' }) })
  expect(mount.querySelector('[data-testid="figma-font-style-select"] .figma-font-style-label')?.textContent).toBe('Mixed')

  // Undo/redo keeps each subrange edit isolated and never rewrites the prefix.
  await act(async () => editor.undo())
  expect(editor.state.doc.nodes[text.id].textRuns?.[0].color).toBeUndefined()
  expect(editor.state.doc.nodes[text.id].textRuns?.[0]).toMatchObject({ start: 6, end: 10, weight: 700, fontSize: 28 })
  await act(async () => editor.undo())
  expect(editor.state.doc.nodes[text.id].textRuns?.[0]).toMatchObject({ start: 6, end: 10, weight: 700 })
  expect(editor.state.doc.nodes[text.id].textRuns?.[0].fontSize).toBeUndefined()
  await act(async () => editor.undo())
  expect(editor.state.doc.nodes[text.id]).toEqual(text)
  await act(async () => { editor.redo(); editor.redo(); editor.redo() })
  expect(editor.state.doc.nodes[text.id].textRuns?.[0].color?.toLowerCase()).toBe('#e53935')
})

test('#6141 Inspector fill color swatch dialog also targets the active rich-text subrange', async () => {
  const { doc, text } = textFixture()
  await renderApp(doc, [text.id])
  const area = await openTextEditor(text.id)
  await selectRange(area, 6, 10)

  const swatch = mount.querySelector<HTMLButtonElement>('[data-property-section="fill"] button[aria-label="颜色"]')!
  expect(swatch).not.toBeNull()
  await act(async () => {
    swatch.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, cancelable: true, button: 0 }))
    swatch.click()
  })
  const colorInput = document.querySelector<HTMLInputElement>('input[aria-label="填充颜色值"]')
  expect(colorInput).not.toBeNull()
  await act(async () => {
    colorInput!.focus()
    setInputValue(colorInput!, '#00AAFF')
  })
  const applyButton = [...document.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent?.trim() === '应用')
  expect(applyButton).toBeTruthy()
  await act(async () => { applyButton!.click() })

  expect(mount.querySelector('.rich-text-editor')).not.toBeNull()
  expect(editor.state.doc.nodes[text.id].fills[0].color).toBe('#000000')
  expect(editor.state.doc.nodes[text.id].textRuns).toEqual([
    expect.objectContaining({ start: 6, end: 10, color: '#00aaff' }),
  ])
  await key(area, 'Escape')
  expect(editor.state.doc.nodes[text.id].textRuns).toEqual([
    expect.objectContaining({ start: 6, end: 10, color: '#00aaff' }),
  ])
})

test('#6141 stroke alignment is locked to center for lines, arrows, connectors and open vector paths', async () => {
  const line = node('line', 40, 40, 200, 1)
  line.strokes = [{ ...line.strokes[0], endMarker: 'arrow' }]
  const openNetwork = node('vector', 0, 0, 120, 20)
  openNetwork.network = {
    fillRule: 'nonzero',
    vertices: [{ id: 'a', x: 0, y: 0 }, { id: 'b', x: 60, y: 12 }, { id: 'c', x: 120, y: 0 }],
    edges: [{ id: 'ab', from: 'a', to: 'b' }, { id: 'bc', from: 'b', to: 'c' }],
  }
  const openCurve = node('vector', 0, 120, 120, 20)
  openCurve.vectorGeometry = {
    fillRule: 'nonzero',
    fill: [],
    stroke: [{ move: [0, 0] }, { line: [60, 12] }, { line: [120, 0] }],
  }
  const closedRect = node('rectangle', 200, 0, 80, 60)
  closedRect.strokes = [stroke('#000000', 2)]
  const closedVector = node('vector', 200, 120, 80, 60)
  closedVector.network = {
    fillRule: 'nonzero',
    vertices: [{ id: 'a', x: 0, y: 0 }, { id: 'b', x: 80, y: 0 }, { id: 'c', x: 80, y: 60 }, { id: 'd', x: 0, y: 60 }],
    edges: [
      { id: 'ab', from: 'a', to: 'b' }, { id: 'bc', from: 'b', to: 'c' },
      { id: 'cd', from: 'c', to: 'd' }, { id: 'da', from: 'd', to: 'a' },
    ],
  }
  expect(supportsStrokeAlignment(line)).toBe(false)
  expect(supportsStrokeAlignment(openNetwork)).toBe(false)
  expect(supportsStrokeAlignment(openCurve)).toBe(false)
  expect(supportsStrokeAlignment(closedRect)).toBe(true)
  expect(supportsStrokeAlignment(closedVector)).toBe(true)

  const doc = blank('Issue 6141 stroke alignment')
  doc.schemaVersion = 16
  const nodes = [line, openNetwork, openCurve, closedRect, closedVector]
  for (const item of nodes) { doc.nodes[item.id] = item; doc.pages[0].children.push(item.id) }
  await renderApp(doc, [line.id])
  const trigger = mount.querySelector<HTMLButtonElement>('button[role="combobox"][aria-label="描边位置"]')!
  expect(trigger).not.toBeNull()
  await act(async () => { trigger.click() })
  const options = [...document.querySelectorAll<HTMLButtonElement>('[role="listbox"][aria-label="描边位置"] [role="option"]')]
  expect(options.map(option => [option.dataset.value, option.disabled])).toEqual([
    ['center', false], ['inside', true], ['outside', true],
  ])
  await act(async () => { options[1].click() })
  expect(editor.state.doc.nodes[line.id].strokes[0].align).toBe('center')
  await act(async () => { trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })) })
  for (const openPath of [openNetwork, openCurve]) {
    await act(async () => { editor.select([openPath.id]) })
    const openTrigger = mount.querySelector<HTMLButtonElement>('button[role="combobox"][aria-label="描边位置"]')!
    await act(async () => { openTrigger.click() })
    const openOptions = [...document.querySelectorAll<HTMLButtonElement>('[role="listbox"][aria-label="描边位置"] [role="option"]')]
    expect(openOptions.map(option => [option.dataset.value, option.disabled])).toEqual([
      ['center', false], ['inside', true], ['outside', true],
    ])
    await act(async () => { openTrigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })) })
  }

  await act(async () => { editor.select([closedRect.id]) })
  const closedTrigger = mount.querySelector<HTMLButtonElement>('button[role="combobox"][aria-label="描边位置"]')!
  await act(async () => { closedTrigger.click() })
  const closedOptions = [...document.querySelectorAll<HTMLButtonElement>('[role="listbox"][aria-label="描边位置"] [role="option"]')]
  expect(closedOptions.map(option => [option.dataset.value, option.disabled])).toEqual([
    ['center', false], ['inside', false], ['outside', false],
  ])
})
