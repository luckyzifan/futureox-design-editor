// @vitest-environment jsdom
// Regression coverage for #6098, #6103 and #6104. jsdom + real Editor/React
// production components; no real-GPU Electron acceptance is claimed.
import { readFileSync } from 'node:fs'
import { URL as FileURL } from 'node:url'
import { act, useRef, useSyncExternalStore } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { CanvasSelectionFloatingActions } from './CanvasSelectionFloatingActions'
import { ComponentPanel } from './ComponentPanel'
import { Editor } from './engine'
import { Inspector } from './Inspector'
import { TextStylePanel } from './TextStylePanel'
import { blank, defaultTextStyle, effect, node, paint, stroke, validateDocument, type DesignDocument, type DesignNode } from './model'
import { emptySystem } from './design-system'
import { insertInstance, stampKeys } from './components'
import { worldMatrix, bounds, boxPoints, apply } from './geometry'
import { PendingEditContext } from './pending-edit-context'
import { interfacePreference } from './interface-preference'
import { shortcutPreference } from './shortcut-preference'
import { useCanvasColorPicker, pickSelectionColor } from './canvas-color-picker'
import { setVectorBranchArmed, isVectorBranchArmed } from './vector-editing-depth'
import { resetUiModeRuntime } from './ui-mode-switch-cleanup'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | undefined
let host: HTMLDivElement | undefined
let editor: Editor | undefined

beforeEach(() => {
  localStorage.clear()
  interfacePreference.reset()
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
  shortcutPreference.set('figma-like')
})

afterEach(async () => {
  if (root) await act(async () => root!.unmount())
  root = undefined
  editor?.dispose()
  editor = undefined
  host?.remove()
  host = undefined
  interfacePreference.reset()
  shortcutPreference.reset()
  document.body.replaceChildren()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

async function mount(element: React.ReactNode, setup?: (editor: Editor) => void) {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => root!.render(element))
  setup?.(editor!)
  return host
}

function setInput(input: HTMLInputElement | HTMLSelectElement, value: string) {
  const proto = input instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype
  Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(input, value)
  input.dispatchEvent(new Event(input instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }))
}

function commitInput(input: HTMLInputElement, value: string) {
  act(() => {
    setInput(input, value)
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  })
}

async function renderInspector(doc: DesignDocument, id: string) {
  editor = new Editor(doc)
  editor.select([id])
  const current = editor
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => root!.render(<PendingEditContext.Provider value={current}><Inspector editor={current} /></PendingEditContext.Provider>))
  return host
}

describe('#6098 Figma component/instance, italic and eyedropper details', () => {
  test('add-variant button clears the selection size pill', async () => {
    const doc = blank('Variant button offset')
    const set = node('frame', 40, 40, 240, 120)
    set.componentSet = true
    const variant = node('frame', 16, 16, 80, 40)
    variant.component = { variants: { State: 'Default' }, properties: {} }
    const variant2 = node('frame', 112, 16, 80, 40)
    variant2.component = { variants: { State: 'Hover' }, properties: {} }
    set.children = [variant.id, variant2.id]
    doc.nodes[set.id] = set
    doc.nodes[variant.id] = variant
    doc.nodes[variant2.id] = variant2
    doc.pages[0].children = [set.id]
    editor = new Editor(doc)
    editor.select([set.id])
    const current = editor
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    await act(async () => root!.render(<CanvasSelectionFloatingActions editor={current} node={set}
      matrix={[1, 0, 0, 1, 40, 40]} uiMode="figma" locale="zh-CN" displayView={{ x: 0, y: 0, zoom: 1 }}
      size={{ width: 800, height: 600 }} onRestoreFocus={() => {}} />))
    const button = host.querySelector<HTMLButtonElement>('[data-testid="canvas-add-variant-btn"]')!
    expect(button).not.toBeNull()
    const match = /translate3d\(([-\d.]+)px,\s*([-\d.]+)px/.exec(button.style.transform)!
    const top = Number(match[2])
    // Selection bottom edge is y=160; size pill extends to 186, so the add
    // variant control must start at least 8px below it (y >= 194).
    expect(top).toBeGreaterThanOrEqual(160 + 34)
  })

  test('swap component uses one wide trigger and puts search inside the dropdown menu', async () => {
    const doc = blank('Swap layout')
    const rot = node('frame', 0, 0, 160, 80)
    rot.name = 'RotMaster长名称组件'
    rot.component = { variants: {}, properties: {} }
    const icon = node('frame', 0, 140, 80, 80)
    icon.name = 'IconMaster'
    icon.component = { variants: {}, properties: {} }
    doc.nodes[rot.id] = rot
    doc.nodes[icon.id] = icon
    doc.pages[0].children = [rot.id, icon.id]
    const instanceId = insertInstance(doc, rot.id, doc.pages[0].id, { x: 240, y: 0 })
    editor = new Editor(doc)
    editor.select([instanceId])
    await mount(<ComponentPanel editor={editor} node={editor.state.doc.nodes[instanceId]} ids={[instanceId]} />)
    expect(host!.querySelector('.component-swap-field .labeled-select')).toBeNull()
    const trigger = () => document.querySelector<HTMLButtonElement>('button[role="combobox"][aria-label="替换组件"]')!
    expect(trigger().textContent).toContain('RotMaster长名称组件')
    expect(document.querySelector('[data-testid="instance-swap-search"]')).toBeNull()
    await act(async () => trigger().click())
    const menu = document.querySelector<HTMLElement>('[role="listbox"][aria-label="替换组件"]')!
    const search = menu.querySelector<HTMLInputElement>('[data-testid="instance-swap-search"]')!
    expect(search).not.toBeNull()
    await act(async () => setInput(search, 'Icon'))
    const options = [...document.querySelectorAll<HTMLButtonElement>('[role="listbox"][aria-label="替换组件"] [role="option"]')]
    expect(options.map(option => option.textContent)).toEqual(['IconMaster'])
    await act(async () => options[0]!.click())
    expect(editor.state.doc.nodes[instanceId].instance?.componentId).toBe(icon.id)
    const css = readFileSync(new FileURL('./styles.css', import.meta.url), 'utf8')
    expect(css).toContain('.component-swap-field .app-select-trigger { width: 100%; min-width: 0; }')
  })

  test('pasting a copied variant lands clear of its component set', () => {
    const doc = blank('Variant paste')
    const set = node('frame', 40, 40, 240, 120)
    set.componentSet = true
    const v1 = node('frame', 16, 16, 80, 40)
    v1.component = { variants: { State: 'Default' }, properties: {} }
    set.children = [v1.id]
    doc.nodes = { [set.id]: set, [v1.id]: v1 }
    doc.pages[0].children = [set.id]
    stampKeys(doc, v1.id)
    editor = new Editor(doc)
    editor.select([v1.id])
    editor.copy()
    editor.select([])
    editor.pasteToSelection()
    const pasted = editor.state.selection[0]!
    expect(editor.state.doc.nodes[pasted].instance?.componentId).toBe(v1.id)
    const matrix = worldMatrix(editor.state.doc, pasted)
    const pastedBox = bounds(boxPoints({ x: 0, y: 0, width: editor.state.doc.nodes[pasted].width, height: editor.state.doc.nodes[pasted].height }).map(point => apply(matrix, point)))
    const setMatrix = worldMatrix(editor.state.doc, set.id)
    const setBox = bounds(boxPoints({ x: 0, y: 0, width: set.width, height: set.height }).map(point => apply(setMatrix, point)))
    const overlaps = pastedBox.x < setBox.x + setBox.width && pastedBox.x + pastedBox.width > setBox.x &&
      pastedBox.y < setBox.y + setBox.height && pastedBox.y + pastedBox.height > setBox.y
    expect(overlaps).toBe(false)
    expect(pastedBox.x).toBeGreaterThanOrEqual(setBox.x + setBox.width)
  })

  test('synthetic italic is shown and toggleable in the typography inspector', async () => {
    interfacePreference.set({ locale: 'en', uiMode: 'figma' })
    const doc = blank('Italic inspector')
    const text = node('text', 20, 20, 180, 40)
    text.text = 'Italic Test'
    text.textStyle = { ...defaultTextStyle(), italic: true }
    doc.nodes[text.id] = text
    doc.pages[0].children = [text.id]
    editor = new Editor(doc)
    editor.select([text.id])
    const current = editor
    function LivePanel() {
      const snap = useSyncExternalStore(current.subscribe, current.panelSnapshot)
      return <TextStylePanel editor={current} ids={[text.id]} node={snap.doc.nodes[text.id]} />
    }
    await mount(<PendingEditContext.Provider value={current}><LivePanel /></PendingEditContext.Provider>)
    const trigger = () => document.querySelector<HTMLButtonElement>('[data-testid="figma-font-style-select"]')!
    const italic = () => document.querySelector<HTMLButtonElement>('[data-testid="figma-text-italic-toggle"]')!
    expect(trigger().textContent).toContain('Italic')
    expect(italic().getAttribute('aria-pressed')).toBe('true')
    await act(async () => italic().click())
    expect(editor.state.doc.nodes[text.id].textStyle?.italic).toBe(false)
    expect(italic().getAttribute('aria-pressed')).toBe('false')
    await act(async () => italic().click())
    expect(editor.state.doc.nodes[text.id].textStyle?.italic).toBe(true)
    expect(trigger().textContent).toContain('Italic')
  })

  test('Shift+click eyedropper binds target color variable or style and never silently overwrites an unstroked fill', async () => {
    interfacePreference.set({ locale: 'en', uiMode: 'figma' })
    const build = (reference: 'variable' | 'style' | 'plain', strokeSelected: boolean) => {
      const doc = blank('Shift eyedropper')
      doc.schemaVersion = 6
      const system = emptySystem()
      system.collections.theme = { name: 'Theme', defaultMode: 'Light', modes: ['Light'] }
      system.variables.brand = { name: 'Brand', kind: 'color', collection: 'theme', values: { Light: '#0000ff' } }
      system.styles.accent = { name: 'Accent', kind: 'paint', value: [paint('#0000ff')] }
      doc.designSystem = system
      const selected = node('rectangle', 120, 10, 40, 40)
      selected.fills = [paint('#111111')]
      if (strokeSelected) selected.strokes = [stroke('#333333', 2)]
      const target = node('rectangle', 10, 10, 80, 80)
      target.fills = [paint('#0000ff')]
      if (reference === 'variable') target.bindings = { 'fills.0.color': 'brand' }
      if (reference === 'style') target.styleRefs = { fills: 'accent' }
      doc.nodes[selected.id] = selected
      doc.nodes[target.id] = target
      doc.pages[0].children = [selected.id, target.id]
      const ed = new Editor(doc)
      ed.select([selected.id])
      ed.set({ view: { x: 0, y: 0, zoom: 1 } })
      return { ed, selected, target }
    }
    const pointer = (target: EventTarget, type: string, x: number, y: number, shiftKey: boolean) => {
      const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, shiftKey })
      Object.defineProperties(event, { pointerId: { value: 1 }, isPrimary: { value: true }, pointerType: { value: 'mouse' } })
      target.dispatchEvent(event)
    }
    const run = async (reference: 'variable' | 'style' | 'plain', strokeSelected = false) => {
      const { ed, selected } = build(reference, strokeSelected)
      editor?.dispose()
      editor = ed
      function Harness() {
        const ref = useRef<HTMLDivElement>(null)
        useCanvasColorPicker(ed, ref)
        return <div ref={ref} data-testid="eye-host"><canvas width={200} height={200} /></div>
      }
      host?.remove()
      host = document.createElement('div')
      document.body.append(host)
      root = createRoot(host)
      await act(async () => root!.render(<Harness />))
      const surface = host.querySelector<HTMLDivElement>('[data-testid="eye-host"]')!
      const canvas = surface.querySelector('canvas')!
      surface.getBoundingClientRect = () => ({ left: 0, top: 0, right: 200, bottom: 200, width: 200, height: 200, x: 0, y: 0, toJSON() {} }) as DOMRect
      surface.style.opacity = '1'; surface.style.display = 'block'; surface.style.visibility = 'visible'
      canvas.style.opacity = '1'; canvas.style.display = 'block'; canvas.style.visibility = 'visible'
      const pick = pickSelectionColor(ed).catch(error => error)
      await act(async () => {
        pointer(canvas, 'pointerdown', 30, 30, true)
        pointer(window, 'pointerup', 30, 30, true)
        for (let i = 0; i < 8; i++) await Promise.resolve()
      })
      const result = await pick
      await act(async () => { await result })
      return { ed, selected }
    }
    try {
      {
        const { ed, selected } = await run('variable')
        expect(ed.authoredDocument.nodes[selected.id].bindings?.['fills.0.color']).toBe('brand')
      }
      {
        const { ed, selected } = await run('style')
        expect(ed.authoredDocument.nodes[selected.id].styleRefs?.fills).toBe('accent')
      }
      {
        const { ed, selected } = await run('plain')
        expect(ed.authoredDocument.nodes[selected.id].fills[0].color).toBe('#111111')
        expect(ed.state.message).toContain('No color variable or style')
        expect(ed.state.tool).toBe('select')
      }
    } finally {
      await act(async () => root?.unmount())
      root = undefined
    }
  })
})

describe('#6103 layout isolation', () => {
  test('mode switch clears Sketch grid/vector branch state and blank hidden footer is not painted', () => {
    const doc = blank('Layout state cleanup')
    editor = new Editor(doc)
    editor.set({ grid: true, tool: 'vector' })
    setVectorBranchArmed(editor, true)
    expect(editor.state.grid).toBe(true)
    expect(isVectorBranchArmed(editor)).toBe(true)
    resetUiModeRuntime(editor, 'figma')
    expect(editor.state.grid).toBe(false)
    expect(isVectorBranchArmed(editor)).toBe(false)
    const css = readFileSync(new FileURL('./styles.css', import.meta.url), 'utf8')
    expect(css).toContain('footer[hidden] { display: none !important; }')
  })
})

describe('#6104 dual-layout inspector parity', () => {
  test('Figma inspector bridges stroke.sideWeights, max radius, autoCorners, tint, noise density and texture opacity', async () => {
    interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
    const doc = blank('Inspector parity')
    doc.schemaVersion = 38
    const shape = node('rectangle', 0, 0, 120, 80)
    shape.fills = [paint('#ffffff'), { ...paint('#007aff'), id: 'sketch-instance-tint' }]
    shape.strokes = [{ ...stroke('#112233', 2), sideWeights: [8, 0, 0, 0] }]
    shape.radii = [1e7, 1e7, 1e7, 1e7]
    shape.autoCorners = true
    const noise = effect('noise')
    noise.noise = { mode: 'monotone', density: 0.5, noiseSize: [4, 4], seed: 1 }
    noise.amount = 0.5
    const texture = effect('texture')
    texture.opacity = 0.35
    shape.effects = [noise, texture]
    doc.nodes[shape.id] = shape
    doc.pages[0].children = [shape.id]
    validateDocument(doc)
    await renderInspector(doc, shape.id)
    expect(host!.querySelector<HTMLButtonElement>('[role="combobox"][aria-label="四边描边"]')?.dataset.value).toBe('top')
    const width = host!.querySelector<HTMLInputElement>('input[aria-label="粗细"]')!
    commitInput(width, '12')
    expect(editor!.authoredDocument.nodes[shape.id].strokes[0].sideWeights).toEqual([12, 0, 0, 0])
    expect(editor!.authoredDocument.nodes[shape.id].strokeWeights).toBeUndefined()
    // Maximum radius is displayed as Max, never raw 10000000.
    const radius = host!.querySelector<HTMLInputElement>('input[aria-label="圆角"]')
    expect(radius).not.toBeNull()
    expect(radius!.value !== '10000000').toBe(true)
    expect(radius!.value).toContain('最大')
    expect(host!.querySelector('[data-testid="figma-auto-corners-note"]')).not.toBeNull()
    commitInput(radius!, '12')
    expect(editor!.authoredDocument.nodes[shape.id].autoCorners).toBeUndefined()
    expect(editor!.authoredDocument.nodes[shape.id].radii).toEqual([12, 12, 12, 12])
    // Sketch container tint is visible with an editable color control in Figma.
    const tintRow = host!.querySelector('[data-testid="figma-sketch-tint-row"]')
    expect(tintRow).not.toBeNull()
    expect(tintRow!.querySelector('button')).not.toBeNull()
    // Noise density uses the same 0..1 scale as Sketch.
    const density = host!.querySelector<HTMLInputElement>('input[aria-label="颗粒密度"]')!
    expect(density).not.toBeNull()
    expect(density.value).toBe('0.5')
    expect(density.getAttribute('aria-valuemax')).toBe('1')
    // Texture opacity field is rendered and writes opacity.
    const opacities = [...host!.querySelectorAll<HTMLInputElement>('input[aria-label="强度 %"]')]
    const opacity = opacities.find(input => input.value === '35')
    expect(opacity).toBeTruthy()
    commitInput(opacity!, '45')
    expect(editor!.authoredDocument.nodes[shape.id].effects[1].opacity).toBeCloseTo(0.45, 6)
  })
})
