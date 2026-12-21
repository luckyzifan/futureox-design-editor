// Mounted Canvas brush chrome. jsdom + Editor/WASM. The GPU surface is replaced.
// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import { readFileSync } from 'node:fs'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Canvas } from './Canvas'
import { DrawPencilToolbar } from './FigmaDrawTools'
import { translateProfessional } from './professional-dialog-messages'
import { Editor } from './engine'
import { blank } from './model'
import { interfacePreference } from './interface-preference'
import { dispatchEditorCommand } from './editor-commands'
import { setFigmaDrawMode } from './figma-toolbelt'

const bootstrapDom = await vi.hoisted(async () => {
  // @ts-expect-error jsdom is a test-only runtime dependency.
  const { JSDOM } = await import('jsdom')
  const initial = new JSDOM('<!doctype html><html><body></body></html>')
  for (const name of ['window', 'document', 'navigator'])
    vi.stubGlobal(name, name === 'window' ? initial.window : initial.window[name])
  return initial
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

let dom: JSDOM, root: Root, editor: Editor, errors: unknown[][], frames: Map<number, FrameRequestCallback>
beforeEach(() => {
  dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://design.invalid/' })
  for (const name of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'HTMLSelectElement', 'HTMLTextAreaElement', 'HTMLCanvasElement', 'Element', 'Node', 'Event', 'MouseEvent', 'KeyboardEvent', 'FocusEvent', 'localStorage'])
    vi.stubGlobal(name, name === 'window' ? dom.window : dom.window[name as 'document'])
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'MacIntel' })
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('devicePixelRatio', 1)
  vi.stubGlobal('CSS', { escape: (value: string) => value.replace(/[^a-zA-Z0-9_-]/g, character => `\\${character}`) })
  dom.window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
  frames = new Map()
  let frameId = 0
  vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => { frames.set(++frameId, fn); return frameId })
  vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id))
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  Object.defineProperties(dom.window.HTMLElement.prototype, {
    clientWidth: { configurable: true, get: () => 1000 },
    clientHeight: { configurable: true, get: () => 800 },
  })
  vi.spyOn(dom.window.HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, right: 1000, bottom: 800, width: 1000, height: 800, x: 0, y: 0, toJSON() {} })
  dom.window.HTMLElement.prototype.setPointerCapture = () => {}
  dom.window.HTMLElement.prototype.hasPointerCapture = () => false
  dom.window.HTMLElement.prototype.releasePointerCapture = () => {}
  vi.spyOn(dom.window.HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  errors = []
  vi.spyOn(console, 'error').mockImplementation((...args) => { errors.push(args) })
  interfacePreference.reset()
  setFigmaDrawMode(false)
  editor = new Editor(blank())
  editor.set({ view: { x: 0, y: 0, zoom: 1 }, snap: false, snapPixels: false })
  const mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
})
afterEach(async () => {
  await act(async () => root.unmount())
  editor.dispose()
  interfacePreference.reset()
  setFigmaDrawMode(false)
  dom.window.close()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  expect(errors).toEqual([])
})

const host = () => document.querySelector<HTMLElement>('[data-testid="canvas"]')!
function styleSelect() {
  return document.querySelector<HTMLButtonElement>('button[role="combobox"][aria-label="笔触样式"], button[role="combobox"][aria-label="Brush style"]')
}
function directionSelect() {
  return document.querySelector<HTMLButtonElement>('button[role="combobox"][aria-label="笔刷方向"], button[role="combobox"][aria-label="Brush direction"]')
}
function listbox(label: string) {
  return document.body.querySelector<HTMLElement>(`[role="listbox"][aria-label="${label}"]`)
}
function menuRows(menu: HTMLElement) {
  return [...menu.children].map(child => (
    child.classList.contains('app-select-group')
      ? ['group', child.textContent]
      : ['option', (child as HTMLElement).dataset.value, child.textContent]
  ))
}
async function openListbox(trigger: HTMLButtonElement) {
  await act(async () => { trigger.click() })
  const menu = listbox(trigger.getAttribute('aria-label')!)
  expect(menu).not.toBeNull()
  return menu!
}
async function chooseOption(trigger: HTMLButtonElement, value: string) {
  const menu = await openListbox(trigger)
  const option = menu.querySelector<HTMLButtonElement>(`[role="option"][data-value="${value}"]`)
  expect(option).not.toBeNull()
  await act(async () => { option!.click() })
  expect(listbox(trigger.getAttribute('aria-label')!)).toBeNull()
}
async function show() {
  await act(async () => { root.render(<Canvas editor={editor} />); for (let i = 0; i < 8; i++) await Promise.resolve() })
  host().focus()
}
async function choose(value: '' | import('./draw-brush-style').DrawBrushStyle) {
  const select = styleSelect()
  expect(select).not.toBeNull()
  const doc = editor.state.doc
  const undo = editor.canUndo
  await chooseOption(select!, value)
  expect(editor.state.brush.style ?? '').toBe(value)
  expect(editor.state.doc).toBe(doc)
  expect(editor.canUndo).toBe(undo)
}
function pointer(type: string, x: number, y: number, options: MouseEventInit = {}) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, ...options })
  Object.defineProperties(event, { pointerId: { value: 7 }, isPrimary: { value: true }, pointerType: { value: 'mouse' } })
  host().dispatchEvent(event)
}
async function flushFrames() {
  const pending = [...frames.entries()]
  frames.clear()
  for (const [, fn] of pending) await act(async () => { fn(16) })
}
async function draw(points: Array<[number, number]>, shift = false) {
  const [start, ...rest] = points
  await act(async () => pointer('pointerdown', start[0], start[1], { shiftKey: shift }))
  for (const [x, y] of rest.slice(0, -1)) await act(async () => pointer('pointermove', x, y, { shiftKey: shift }))
  await flushFrames()
  const end = rest.at(-1)!
  await act(async () => pointer('pointerup', end[0], end[1], { shiftKey: shift }))
}

test('Figma brush toolbar lists measured Stretch and Scatter presets plus direction; Sketch and pencil do not', async () => {
  await show()
  await act(async () => { await dispatchEditorCommand(editor, 'set-tool-brush') })
  const select = styleSelect()
  expect(select).not.toBeNull()
  expect(directionSelect()).toBeNull()
  // #3587: the brush style list is an app-owned listbox, never a native <select>.
  expect(document.querySelector('select[aria-label="笔触样式"], select[aria-label="Brush style"]')).toBeNull()
  expect(select!.getAttribute('aria-haspopup')).toBe('listbox')
  expect(select!.getAttribute('aria-expanded')).toBe('false')
  const menu = await openListbox(select!)
  expect(menuRows(menu)).toEqual([
    ['option', '', '基本'],
    ['group', 'Stretch 笔触'],
    ['option', 'heist', 'Heist'],
    ['option', 'noir', 'Noir'],
    ['option', 'slasher', 'Slasher'],
    ['option', 'blockbuster', 'Blockbuster'],
    ['group', 'Scatter 笔触'],
    ['option', 'bubblegum', 'Bubblegum'],
    ['option', 'shoegaze', 'Shoegaze'],
    ['option', 'honky-tonk', 'Honky Tonk'],
    ['option', 'screamo', 'Screamo'],
  ])
  expect(menu.querySelector('[role="option"][aria-selected="true"]')?.getAttribute('data-value')).toBe('')
  await act(async () => { select!.click() })
  expect(listbox('笔触样式')).toBeNull()
  expect(select!.querySelector('.app-select-label')!.textContent).toBe('基本')
  await act(async () => { interfacePreference.set({ locale: 'en' }) })
  expect(styleSelect()!.getAttribute('aria-label')).toBe('Brush style')
  expect(menuRows(await openListbox(styleSelect()!)).filter(row => row[0] === 'group').map(row => row[1]))
    .toEqual(['Stretch brushes', 'Scatter brushes'])
  await act(async () => { styleSelect()!.click() })
  await choose('heist')
  expect(directionSelect()!.getAttribute('aria-label')).toBe('Brush direction')
  expect(document.querySelector('select[aria-label="笔刷方向"], select[aria-label="Brush direction"]')).toBeNull()
  await chooseOption(directionSelect()!, 'backward')
  expect(editor.state.brush.direction).toBe('backward')
  await chooseOption(directionSelect()!, 'forward')
  expect(editor.state.brush.direction).toBeUndefined()
  await act(async () => { interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' }) })
  expect(styleSelect()).toBeNull()
  expect(directionSelect()).toBeNull()
  expect(document.querySelector('input[aria-label="笔宽"]')).not.toBeNull()
  expect(editor.state.brush.style).toBe('heist')
  await act(async () => { interfacePreference.set({ uiMode: 'figma' }) })
  await act(async () => { await dispatchEditorCommand(editor, 'set-tool-pencil') })
  expect(styleSelect()).toBeNull()
  expect(editor.state.brush.style).toBe('heist')
  expect(editor.canUndo).toBe(false)
})

test('#3072 Escape during a stroke keeps the tool armed only in Figma Draw mode and returns to select in Sketch mode', async () => {
  await show()

  // Figma Draw mode: mid-stroke Escape cancels only the stroke and keeps the active Draw tool armed (brush & pencil).
  await act(async () => {
    interfacePreference.set({ uiMode: 'figma' })
    setFigmaDrawMode(true)
  })
  for (const [command, tool] of [['set-tool-brush', 'brush'], ['set-tool-pencil', 'pencil']] as const) {
    await act(async () => { await dispatchEditorCommand(editor, command) })
    if (tool === 'brush') await act(async () => editor.set({ brush: { ...editor.state.brush, style: 'heist' } }))
    const before = editor.state.doc
    await act(async () => pointer('pointerdown', 140, 220))
    await act(async () => pointer('pointermove', 200, 220))
    await flushFrames()
    expect(editor.interactionActive).toBe(true)

    const first = new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true })
    await act(async () => { window.dispatchEvent(first) })
    expect(first.defaultPrevented).toBe(true)
    expect(editor.state.tool).toBe(tool)
    expect(editor.state.doc).toBe(before)
    expect(editor.interactionActive).toBe(false)

    // A held key never exits the tool in Figma Draw; a second discrete press does.
    const repeated = new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true, repeat: true })
    await act(async () => { window.dispatchEvent(repeated) })
    expect(editor.state.tool).toBe(tool)

    await act(async () => pointer('pointerup', 200, 220))
    const second = new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true })
    await act(async () => { window.dispatchEvent(second) })
    expect(editor.state.tool).toBe('select')
    expect(editor.state.doc).toBe(before)
  }

  // Sketch mode: mid-stroke Escape cancels the stroke AND switches back to select (matching baseline),
  // even if figmaDrawMode state was left enabled from a previous mode.
  for (const staleDraw of [false, true]) {
    await act(async () => {
      interfacePreference.set({ uiMode: 'sketch' })
      setFigmaDrawMode(staleDraw)
      await dispatchEditorCommand(editor, 'set-tool-pencil')
    })
    const beforeSketch = editor.state.doc
    await act(async () => pointer('pointerdown', 140, 220))
    await act(async () => pointer('pointermove', 200, 220))
    await flushFrames()
    expect(editor.interactionActive).toBe(true)
    expect(editor.state.tool).toBe('pencil')

    const sketchEsc = new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true })
    await act(async () => { window.dispatchEvent(sketchEsc) })
    expect(sketchEsc.defaultPrevented).toBe(true)
    expect(editor.state.doc).toBe(beforeSketch)
    expect(editor.interactionActive).toBe(false)
    expect(editor.state.tool).toBe('select')
    await act(async () => pointer('pointerup', 200, 220))
  }

  // Figma Design mode (not Draw): pencil mid-stroke Escape also cancels the stroke and returns to select.
  await act(async () => {
    interfacePreference.set({ uiMode: 'figma' })
    setFigmaDrawMode(false)
    await dispatchEditorCommand(editor, 'set-tool-pencil')
  })
  const beforeDesign = editor.state.doc
  await act(async () => pointer('pointerdown', 140, 220))
  await act(async () => pointer('pointermove', 200, 220))
  await flushFrames()
  expect(editor.interactionActive).toBe(true)

  const designEsc = new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true })
  await act(async () => { window.dispatchEvent(designEsc) })
  expect(designEsc.defaultPrevented).toBe(true)
  expect(editor.state.doc).toBe(beforeDesign)
  expect(editor.interactionActive).toBe(false)
  expect(editor.state.tool).toBe('select')
  await act(async () => pointer('pointerup', 200, 220))
})

test('pointer strokes use the style chosen before drawing, preview stays a centerline, and sampling keeps that style', async () => {
  await show()
  await act(async () => { await dispatchEditorCommand(editor, 'set-tool-brush') })
  await act(async () => editor.set({ brush: { ...editor.state.brush, color: '#aa0000', width: 8 } }))
  await draw([[120, 160], [180, 160], [260, 160]], true)
  const basicId = editor.state.selection[0]
  const basic = editor.state.doc.nodes[basicId]
  expect(basic.kind).toBe('vector')
  expect(basic.vectorBrush).toBeUndefined()
  expect(basic.strokes[0].paint.color).toBe('#aa0000')
  expect(basic.strokes[0].width).toBe(8)
  expect(basic.network!.edges.length).toBeGreaterThan(0)

  await choose('heist')
  await act(async () => { interfacePreference.set({ uiMode: 'sketch' }) })
  await draw([[400, 80], [480, 80], [560, 90]], true)
  const sketchStroke = editor.state.doc.nodes[editor.state.selection[0]]
  expect(sketchStroke.vectorBrush).toBeUndefined()
  expect(sketchStroke.network!.edges.length).toBeGreaterThan(0)
  expect(editor.state.brush.style).toBe('heist')
  await act(async () => { interfacePreference.set({ uiMode: 'figma' }) })
  expect(styleSelect()!.querySelector('.app-select-label')!.textContent).toBe('Heist')
  await act(async () => editor.set({ brush: { ...editor.state.brush, color: '#00aa00', width: 3 } }))
  expect(editor.state.brush.style).toBe('heist')
  const beforeSample = editor.state.doc
  await act(async () => pointer('pointerdown', 190, 160, { metaKey: true }))
  expect(editor.state.doc).toBe(beforeSample)
  expect(editor.state.message).toContain('已取样')
  expect(editor.state.brush).toMatchObject({ style: 'heist', color: '#aa0000', width: 8 })

  await draw([[80, 240], [140, 180], [210, 250], [280, 190]])
  const styledId = editor.state.selection[0]
  const styled = editor.state.doc.nodes[styledId]
  expect(styledId).not.toBe(basicId)
  expect(styled.vectorBrush).toMatchObject({ mode: 'stretch', width: 8 })
  expect(styled.name).toBe('Heist')
  expect(styled.fills[0].color).toBe('#aa0000')
  expect(styled.strokes[0].width).toBe(8)
  expect(styled.network!.edges.length).toBeGreaterThan(0)
  expect(editor.state.doc.nodes[basicId]).toEqual(basic)

  await choose('bubblegum')
  await draw([[80, 320], [150, 300], [230, 360]], true)
  const scatteredId = editor.state.selection[0]
  const scattered = editor.state.doc.nodes[scatteredId]
  expect(scattered.vectorBrush!.mode).toBe('scatter')
  expect(scattered.name).toBe('Bubblegum')
  expect(editor.state.doc.nodes[styledId].vectorBrush).toEqual(styled.vectorBrush)
  expect(scattered.network!.edges.length).toBeGreaterThan(0)

  await choose('')
  await draw([[40, 420], [110, 400], [190, 440]])
  const cleared = editor.state.doc.nodes[editor.state.selection[0]]
  expect(cleared.vectorBrush).toBeUndefined()
  expect(cleared.strokes[0].visible).toBe(true)
  expect(cleared.network!.edges.length).toBeGreaterThan(0)
  expect(editor.state.doc.nodes[scatteredId].vectorBrush!.mode).toBe('scatter')
  expect(editor.state.doc.nodes[styledId].vectorBrush!.mode).toBe('stretch')
})


test('#4744 pencil toolbar uses localized labels and an adaptive numeric field that does not collide with the slider', async () => {
  await act(async () => { interfacePreference.set({ locale: 'en', uiMode: 'figma' }) })
  await act(async () => { root.render(<DrawPencilToolbar editor={editor} />) })
  const bar = document.querySelector<HTMLElement>('.draw-pencil-tools')!
  expect(bar).not.toBeNull()
  const field = bar.querySelector<HTMLElement>('.number-field')!
  expect(field.querySelector('span')?.textContent).toBe('Stroke weight')
  const value = field.querySelector<HTMLInputElement>('input[role="spinbutton"]')!
  expect(value.getAttribute('aria-label')).toBe('Stroke weight')
  expect(value.value).toBe('1')
  const slider = bar.querySelector<HTMLInputElement>('input[type="range"]')!
  expect(slider.getAttribute('aria-label')).toBe('Stroke weight slider')
  const css = readFileSync(new URL('./styles.css', import.meta.url), 'utf8')
  const fieldRule = css.match(/\.draw-pencil-tools \.number-field\s*\{([^}]*)\}/)?.[1] ?? ''
  expect(fieldRule).not.toMatch(/(?:^|;)\s*width:\s*62px/)
  expect(fieldRule).toMatch(/width:\s*auto/)
  expect(fieldRule).toMatch(/min-width:\s*132px/)
  expect(css).toMatch(/\.draw-pencil-tools \.number-field input\s*\{[^}]*flex:\s*1 1 42px;/)
  expect(css).toMatch(/\.draw-pencil-tools input\[type="range"\]\s*\{[^}]*flex:\s*0 0 88px;/)
  await act(async () => { interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' }) })
  expect(document.querySelector('.draw-pencil-tools .number-field span')?.textContent).toBe('描边粗细')
  expect(document.querySelector('.draw-pencil-tools input[role="spinbutton"]')?.getAttribute('aria-label')).toBe('描边粗细')
})

test('#4744 brush stroke commits a brush action label, history entry and localized toast', async () => {
  await show()
  await act(async () => { interfacePreference.set({ uiMode: 'figma' }) })
  await act(async () => { await dispatchEditorCommand(editor, 'set-tool-brush') })
  expect(editor.state.tool).toBe('brush')
  await draw([[140, 160], [200, 160], [260, 170]])
  expect(editor.state.message).toBe('绘制画笔路径')
  expect(editor.undoLabel).toBe('绘制画笔路径')
  expect(translateProfessional(editor.state.message, 'en')).toBe('Draw brush path')
  await act(async () => { editor.undo() })
  expect(editor.state.message).toBe('撤销：绘制画笔路径')
  expect(translateProfessional(editor.state.message, 'en')).toBe('Undo: Draw brush path')

  await act(async () => { await dispatchEditorCommand(editor, 'set-tool-pencil') })
  await draw([[120, 260], [180, 270], [240, 260]])
  expect(editor.state.message).toBe('绘制铅笔路径')
  expect(editor.undoLabel).toBe('绘制铅笔路径')
  expect(translateProfessional(editor.state.message, 'en')).toBe('Draw pencil path')
})
