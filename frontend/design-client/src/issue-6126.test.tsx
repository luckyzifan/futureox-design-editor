// Focused mounted/Editor/WASM regressions for #6126:
// - selected 2-stop canvas gradient Backspace/Delete must not delete the layer
// - solid -> gradient keeps the authored solid color
// - gradient popover inline HEX, wrapping kind toolbar and radial angle row
// - dark-mode contrast uses the canvas paper background
// jsdom has no layout or GPU engine; no real-GPU Electron acceptance is claimed.
import { installDom, installTestGlobals } from './test-dom'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { URL as FileURL } from 'node:url'
import { Canvas } from './Canvas'
import { Editor } from './engine'
import { beginGradientCanvasEdit, endGradientCanvasEdit, selectGradientCanvasStop, tryDeleteActiveGradientStop } from './gradient-canvas-edit'
import { Inspector } from './Inspector'
import { blank, node, paint } from './model'
import { PendingEditContext } from './pending-edit-context'
import { interfacePreference } from './interface-preference'
import { preparePaintForKind } from './PaintEditor'
import { contrastAgainst, effectiveContrastBackgroundRgb, parsePickerColor } from './color-field'
import { paperDocument } from './sketch-appearance'

const bootstrap = await vi.hoisted(async () => {
  const { installDom } = await import('./test-dom')
  const d = installDom(['window', 'document', 'navigator'], '<!doctype html><html><body></body></html>', 'about:blank')
  return d
})
bootstrap.window.close()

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

let dom: any, root: Root, mount: HTMLDivElement, editor: Editor

beforeEach(() => {
  dom = installDom([
    'window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'HTMLButtonElement',
    'HTMLTextAreaElement', 'HTMLSelectElement', 'HTMLCanvasElement', 'SVGElement', 'Element', 'Node',
    'Event', 'MouseEvent', 'KeyboardEvent', 'CompositionEvent', 'FocusEvent', 'WheelEvent', 'localStorage',
    'getComputedStyle',
  ], '<!doctype html><html><body></body></html>', 'https://design.invalid/')
  installTestGlobals({
    IS_REACT_ACT_ENVIRONMENT: true,
    PointerEvent: dom.window.MouseEvent,
    devicePixelRatio: 1,
    ResizeObserver: class { observe() {} disconnect() {} },
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
    CSS: { escape: (value: string) => value.replace(/[^a-zA-Z0-9_-]/g, character => `\\${character}`) },
  })
  dom.window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
  Object.defineProperties(dom.window.HTMLElement.prototype, {
    clientWidth: { configurable: true, get: () => 1000 },
    clientHeight: { configurable: true, get: () => 800 },
  })
  vi.spyOn(dom.window.HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
    left: 0, top: 0, right: 1000, bottom: 800, width: 1000, height: 800, x: 0, y: 0, toJSON() {},
  })
  dom.window.HTMLElement.prototype.setPointerCapture = () => {}
  dom.window.HTMLElement.prototype.hasPointerCapture = () => false
  dom.window.HTMLElement.prototype.releasePointerCapture = () => {}
  vi.spyOn(dom.window.HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  interfacePreference.reset()
  endGradientCanvasEdit()
  mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
})

afterEach(async () => {
  await act(async () => root.unmount())
  endGradientCanvasEdit()
  editor?.dispose()
  interfacePreference.reset()
  dom.window.close()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function button(label: string, scope: ParentNode = document) {
  return [...scope.querySelectorAll<HTMLButtonElement>('button')].find(item =>
    item.textContent === label || item.getAttribute('aria-label') === label)
}

async function click(element: Element | undefined) {
  expect(element, 'click target').toBeTruthy()
  await act(async () => { element!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })) })
}

async function key(target: EventTarget, value: string, options: KeyboardEventInit = {}) {
  const event = new KeyboardEvent('keydown', { key: value, code: value.length === 1 ? `Key${value.toUpperCase()}` : value, bubbles: true, cancelable: true, ...options })
  await act(async () => { target.dispatchEvent(event) })
  return event
}

async function type(input: HTMLInputElement, value: string) {
  await act(async () => {
    input.focus()
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

function field(label: string, scope: ParentNode = document) {
  return scope.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)
}

function dialog() {
  return document.querySelector<HTMLElement>('.property-color-popover')
}

async function mountInspector(doc = blank('Issue 6126'), selected?: string) {
  editor = new Editor(doc)
  if (selected) editor.select([selected])
  await act(async () => {
    root.render(<PendingEditContext.Provider value={editor}><Inspector editor={editor} /></PendingEditContext.Provider>)
  })
  return editor
}

function canvasHost() {
  return mount.querySelector<HTMLElement>('[data-testid="canvas"]')!
}

test('Backspace/Delete with a selected 2-stop canvas gradient stop is consumed without deleting the layer', async () => {
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  const shape = node('rectangle', 20, 20, 120, 80)
  shape.fills = [{
    ...paint('#ff0000', 'linear'), color: '#ff0000', angle: 0,
    stops: [{ offset: 0, color: '#ff0000' }, { offset: 1, color: '#0000ff' }],
  }]
  const doc = blank('Canvas gradient stop delete')
  doc.nodes[shape.id] = shape
  doc.pages[0].children = [shape.id]
  editor = new Editor(doc)
  editor.set({ view: { x: 0, y: 0, zoom: 1 }, snap: false, snapPixels: false })
  await act(async () => {
    root.render(<Canvas editor={editor} />)
    for (let index = 0; index < 6; index++) await Promise.resolve()
  })
  canvasHost().focus()
  editor.select([shape.id])
  await act(async () => { beginGradientCanvasEdit(editor, shape.id, shape.fills[0].id) })
  expect(mount.querySelector('[data-testid="gradient-stop-0"]')).not.toBeNull()
  await act(async () => {
    const stop = mount.querySelector<SVGElement>('[data-testid="gradient-stop-0"]')!
    const point = { x: Number(stop.getAttribute('cx')), y: Number(stop.getAttribute('cy')) }
    for (const type of ['pointerdown', 'pointerup']) {
      const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: point.x, clientY: point.y, button: 0 })
      Object.defineProperties(event, { pointerId: { value: 1 }, isPrimary: { value: true } })
      stop.dispatchEvent(event)
    }
  })
  // Pointer events may not carry isPrimary in every jsdom path; select the stop explicitly.
  await act(async () => { selectGradientCanvasStop(0) })
  const before = editor.state.doc
  const version = editor.state.version
  expect(tryDeleteActiveGradientStop(editor)).toBe(true)
  expect(editor.state.doc).toBe(before)

  for (const value of ['Backspace', 'Delete']) {
    const event = await key(canvasHost(), value)
    expect(event.defaultPrevented).toBe(true)
    expect(editor.state.doc).toBe(before)
    expect(editor.state.doc.nodes[shape.id]).toBeTruthy()
    expect(editor.state.doc.nodes[shape.id].fills[0].stops).toHaveLength(2)
    expect(editor.state.version).toBe(version)
  }

  // A third stop still deletes the active stop without deleting the layer.
  await act(async () => {
    editor.updateProperties([shape.id], target => {
      target.fills[0].stops = [
        { offset: 0, color: '#ff0000' },
        { offset: 0.5, color: '#00ff00' },
        { offset: 1, color: '#0000ff' },
      ]
    }, '添加色标')
    selectGradientCanvasStop(1)
  })
  const withThree = editor.state.doc
  const event = await key(canvasHost(), 'Delete')
  expect(event.defaultPrevented).toBe(true)
  expect(editor.state.doc.nodes[shape.id]).toBeTruthy()
  expect(editor.state.doc.nodes[shape.id].fills[0].stops).toHaveLength(2)
  await act(async () => { editor.undo() })
  expect(editor.state.doc).toEqual(withThree)
})

test('solid fill conversion keeps the authored color for gradients and preserves existing gradient stops', () => {
  const stale = { ...paint('#818cf8'), color: '#3b82f6' }
  const converted = preparePaintForKind(stale, 'linear')
  expect(converted.kind).toBe('linear')
  expect(converted.id).toBe(stale.id)
  expect(converted.stops).toEqual([
    { offset: 0, color: '#3b82f6' },
    { offset: 1, color: '#3b82f6' },
  ])
  expect(converted.stops.every(stop => !/#818cf8|#f5b8dc/i.test(stop.color))).toBe(true)
  const customStops = [
    { offset: 0, color: '#ff0000' },
    { offset: 0.4, color: '#00ff00' },
    { offset: 1, color: '#0000ff' },
  ]
  const gradient = { ...converted, stops: customStops }
  expect(preparePaintForKind(gradient, 'radial').stops).toEqual(customStops)
})

test('mounted solid picker color edit then gradient switch preserves the edited color', async () => {
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  const doc = blank('Solid to gradient')
  const shape = node('rectangle', 0, 0, 120, 80)
  shape.fills = [paint('#818cf8')]
  doc.nodes[shape.id] = shape
  doc.pages[0].children = [shape.id]
  await mountInspector(doc, shape.id)
  await click(button('颜色'))
  const hex = field('填充颜色值')
  expect(hex).toBeTruthy()
  await type(hex!, '#3B82F6')
  await click(button('渐变', dialog()!))
  expect(dialog()).not.toBeNull()
  const fill = editor.authoredDocument.nodes[shape.id].fills[0]
  expect(fill.kind).toBe('linear')
  expect(fill.stops).toEqual([
    { offset: 0, color: '#3b82f6' },
    { offset: 1, color: '#3b82f6' },
  ])
})

test('mounted gradient popover exposes inline HEX controls, accessible labels, wrapped kind toolbar and radial angle hiding', async () => {
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  const doc = blank('Gradient popover UI')
  const shape = node('rectangle', 0, 0, 160, 90)
  shape.fills = [{
    ...paint('#ff0000', 'linear'), color: '#ff0000', angle: 90,
    stops: [
      { offset: 0, color: '#ff0000' },
      { offset: 0.5, color: '#00ff00' },
      { offset: 1, color: '#0000ff' },
    ],
  }]
  doc.nodes[shape.id] = shape
  doc.pages[0].children = [shape.id]
  await mountInspector(doc, shape.id)
  const swatch = mount.querySelector<HTMLButtonElement>('.paint-color-row .color-swatch-trigger')!
  await click(swatch)
  const popover = dialog()!
  expect(popover).not.toBeNull()

  const kinds = [...popover.querySelectorAll<HTMLButtonElement>('.property-color-kinds button')]
  expect(kinds).toHaveLength(7)
  expect(kinds.every(item => !!item.getAttribute('aria-label'))).toBe(true)
  expect(kinds.every(item => !!item.getAttribute('title'))).toBe(true)
  const gradientKinds = [...popover.querySelectorAll<HTMLButtonElement>('.property-color-gradient-kinds button')]
  expect(gradientKinds.map(item => item.getAttribute('aria-label'))).toEqual([
    '线性渐变', '径向渐变', '角度渐变', '菱形渐变', '网格渐变',
  ])
  const styles = readFileSync(new FileURL('./styles.css', import.meta.url), 'utf8')
  expect(styles).toContain('.property-color-gradient-kinds')
  expect(styles).toContain('.popover-gradient-stop-hex')
  expect(styles).toContain('.popover-gradient-angle-field')

  const rows = () => [...popover.querySelectorAll<HTMLElement>('[data-testid="gradient-stop-row"]')]
  expect(rows()).toHaveLength(3)
  for (let index = 0; index < rows().length; index++) {
    const row = rows()[index]
    expect(row.querySelector(`input[aria-label="偏移 % ${index + 1}"]`)).not.toBeNull()
    expect(row.querySelector(`input[aria-label="色标 HEX ${index + 1}"]`)).not.toBeNull()
    expect(row.querySelector(`button[aria-label="色标 ${index + 1}"]`)).not.toBeNull()
    expect(row.querySelector(`input[aria-label="不透明度 % ${index + 1}"]`)).not.toBeNull()
    expect(row.querySelector(`button[aria-label="删除色标 ${index + 1}"]`)).not.toBeNull()
  }
  const hex = rows()[0].querySelector<HTMLInputElement>('.popover-gradient-stop-hex')!
  expect(hex.value).toBe('FF0000')
  await type(hex, '123456')
  await key(hex, 'Enter')
  expect(editor.authoredDocument.nodes[shape.id].fills[0].stops[0].color).toBe('#123456')

  expect(popover.querySelector('.popover-gradient-angle')).not.toBeNull()
  expect(field('渐变角度', popover)).not.toBeNull()
  await click(button('径向渐变', popover))
  expect(editor.authoredDocument.nodes[shape.id].fills[0].kind).toBe('radial')
  expect(popover.querySelector('.popover-gradient-angle')).toBeNull()
  expect(field('渐变角度', popover)).toBeNull()
  expect(popover.textContent).not.toContain('°')
  await click(button('线性渐变', popover))
  expect(popover.querySelector('.popover-gradient-angle')).not.toBeNull()
})

test('dark-mode picker contrast uses the paper canvas background and keeps the light backdrop negative control', async () => {
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN', sketchAppearance: 'dark' })
  const doc = blank('Dark contrast')
  const shape = node('frame', 0, 0, 160, 120)
  shape.fills = [paint('#ffffff')]
  doc.nodes[shape.id] = shape
  doc.pages[0].children = [shape.id]
  expect(doc.pages[0].background.toLowerCase()).toBe('#f5f5f5')

  // Direct helper check with the canvas paper projection.
  const paper = paperDocument(doc, doc.pages[0].id, '#1e1e1e')
  const backdrop = effectiveContrastBackgroundRgb(paper, doc.pages[0].id, shape.id, 0)!
  expect(backdrop.againstLayer).toBe(false)
  expect(contrastAgainst(parsePickerColor('#ffffff')!, backdrop.rgb).ratio).toBeCloseTo(16.67, 1)

  await mountInspector(doc, shape.id)
  await click(button('颜色'))
  // #8118: contrast starts collapsed by default on solid fills and opens on toggle click.
  expect(dialog()!.querySelector('.property-color-contrast')).toBeNull()
  const toggle = dialog()!.querySelector<HTMLButtonElement>('[data-testid="color-contrast-toggle"]')!
  expect(toggle.getAttribute('aria-pressed')).toBe('false')
  await click(toggle)
  const note = dialog()!.querySelector<HTMLElement>('.property-color-contrast')!
  expect(note).not.toBeNull()
  expect(note.dataset.grade).toBe('aaa')
  expect(note.textContent).toContain('16.67')
  expect(note.textContent).toContain('AAA')
  expect(note.textContent).toContain('相对页面背景')
  expect(note.textContent).not.toContain('1.09')
  expect(note.textContent).not.toContain('不足')

  await act(async () => { interfacePreference.set({ sketchAppearance: 'light' }) })
  const lightNote = dialog()!.querySelector<HTMLElement>('.property-color-contrast')!
  expect(lightNote.dataset.grade).toBe('fail')
  expect(lightNote.textContent).toContain('1.09')
  expect(lightNote.textContent).toContain('不足')
})
