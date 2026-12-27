// @vitest-environment jsdom
// Focused regressions for #6567 (eyedropper variables & Sketch tint/popup),
// #6592 (GlassEffectPanel specular undo sync, Top-Layer stacking, and outside-
// click context-menu whitelists), and #6593 (gradient angle draft/Esc, alpha &
// P3 stop interpolation, ColorPanel gradient/bound-variable editing, and alias
// token palette collection). Real WASM Editor + jsdom DOM contracts only; no
// real-GPU Electron acceptance is claimed here.
import { act, useRef, useSyncExternalStore } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { blank, node, paint, stroke, type Paint } from './model'
import { emptySystem } from './design-system'
import { defaultColorSettings } from './color'
import { interfacePreference } from './interface-preference'
import { PendingEditContext } from './pending-edit-context'
import { applySampledVariableToNode } from './eyedropper-variables'
import {
  applySampledColorToNode,
  requestCanvasColor,
  useCanvasColorPicker,
} from './canvas-color-picker'
import { ColorEditSession } from './color-edit-session'
import { rememberPaintChannel } from './eyedropper-target'
import { SKETCH_INSTANCE_TINT_ID } from './sketch-tint-fills'
import { GlassEffectPanel, createGlassEffect } from './GlassEffectPanel'
import { LayoutGuidePanel } from './LayoutGuidePanel'
import { EditableContextMenuHost } from './EditableContextMenuHost'
import { GradientPaintDialog } from './ColorPickerPopover'
import { gradientStopColor } from './canvas-material-handles'
import { ColorPanel } from './ColorPanel'
import { ExportOwner } from './export-ownership'
import { buildDocumentColorPalette } from './color-snap'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | undefined
let mount: HTMLDivElement | undefined
const editors: Editor[] = []
const restores: (() => void)[] = []

function track(editor: Editor) {
  editors.push(editor)
  return editor
}

function rect(left: number, top: number, width: number, height: number): DOMRect {
  return {
    x: left, y: top, left, top, width, height,
    right: left + width, bottom: top + height,
    toJSON() { return {} },
  } as DOMRect
}

function show(element: HTMLElement) {
  element.style.opacity = '1'
  element.style.display = 'block'
  element.style.visibility = 'visible'
}

function pointer(target: EventTarget, type: string, x: number, y: number, options: MouseEventInit = {}) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, ...options })
  Object.defineProperties(event, { pointerId: { value: 1 }, isPrimary: { value: true }, pointerType: { value: 'mouse' } })
  target.dispatchEvent(event)
  return event
}

function setInputValue(input: HTMLInputElement, value: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
  input.dispatchEvent(new Event('change', { bubbles: true }))
}

async function settle() {
  await act(async () => {
    for (let i = 0; i < 8; i++) await Promise.resolve()
    await new Promise(resolve => setTimeout(resolve, 0))
  })
}

function mockCanvasPixels(canvas: HTMLCanvasElement, pixel: () => number[]) {
  canvas.getContext = (() => ({
    getImageData: (_x: number, _y: number, width: number, height: number) => {
      const data = new Uint8ClampedArray(Math.max(1, width) * Math.max(1, height) * 4)
      const value = pixel()
      for (let at = 0; at < data.length; at += 4) data.set(value, at)
      return { data }
    },
  })) as unknown as typeof canvas.getContext
}

function installMockTopLayer() {
  const stack: HTMLElement[] = []
  const origShow = HTMLElement.prototype.showPopover
  const origHide = HTMLElement.prototype.hidePopover
  const origMatches = HTMLElement.prototype.matches
  const origQsa = Document.prototype.querySelectorAll
  const origQs = Document.prototype.querySelector
  HTMLElement.prototype.showPopover = function showPopover() {
    const idx = stack.indexOf(this)
    if (idx >= 0) stack.splice(idx, 1)
    stack.push(this)
    this.setAttribute('data-mock-popover-open', 'true')
  }
  HTMLElement.prototype.hidePopover = function hidePopover() {
    const idx = stack.indexOf(this)
    if (idx >= 0) stack.splice(idx, 1)
    this.removeAttribute('data-mock-popover-open')
  }
  HTMLElement.prototype.matches = (function matches(this: HTMLElement, selector: string) {
    if (selector === ':popover-open') return this.hasAttribute('data-mock-popover-open')
    return origMatches.call(this, selector)
  }) as typeof HTMLElement.prototype.matches
  Document.prototype.querySelectorAll = function querySelectorAll(selector: string) {
    if (selector === '[popover]:popover-open') {
      return stack.filter(el => el.isConnected && el.hasAttribute('popover')) as unknown as NodeListOf<Element>
    }
    return origQsa.call(this, selector)
  }
  Document.prototype.querySelector = function querySelector(selector: string) {
    if (selector === '[popover]:popover-open') {
      return stack.find(el => el.isConnected && el.hasAttribute('popover')) ?? null
    }
    return origQs.call(this, selector)
  }
  restores.push(() => {
    HTMLElement.prototype.showPopover = origShow
    HTMLElement.prototype.hidePopover = origHide
    HTMLElement.prototype.matches = origMatches
    Document.prototype.querySelectorAll = origQsa
    Document.prototype.querySelector = origQs
  })
  return stack
}

beforeEach(() => {
  interfacePreference.reset()
  localStorage.clear()
  document.documentElement.style.opacity = '1'
  document.body.style.opacity = '1'
  mount = document.createElement('div')
  mount.style.opacity = '1'
  document.body.append(mount)
  root = createRoot(mount)
})

afterEach(async () => {
  if (root) await act(async () => root?.unmount())
  root = undefined
  mount?.remove()
  mount = undefined
  for (const editor of editors.splice(0)) editor.dispose()
  while (restores.length) restores.pop()?.()
  interfacePreference.reset()
  localStorage.clear()
  vi.restoreAllMocks()
  document.body.replaceChildren()
})

describe('#6567 Color variable eyedropper defects', () => {
  test('Shift+Click on a gradient fill with bound stops clears stale stop bindings and commits cleanly', () => {
    const doc = blank('Gradient bound stops #6567')
    doc.schemaVersion = 8
    const ds = doc.designSystem = emptySystem()
    ds.collections.theme = { name: 'Theme', modes: ['Light'], defaultMode: 'Light' }
    ds.activeModes.theme = 'Light'
    ds.variables.vStart = { name: 'Start', collection: 'theme', kind: 'color', values: { Light: '#ff0000' } }
    ds.variables.vEnd = { name: 'End', collection: 'theme', kind: 'color', values: { Light: '#0000ff' } }
    ds.variables.vAccent = { name: 'Accent', collection: 'theme', kind: 'color', values: { Light: '#ff5500' } }
    ds.variables.vAlpha = { name: 'Alpha', collection: 'theme', kind: 'number', values: { Light: 0.8 } }

    const rectNode = node('rectangle', 0, 0, 100, 80)
    rectNode.fills = [{
      ...paint('#ff0000', 'linear'),
      opacity: 0.8,
      stops: [{ offset: 0, color: '#ff0000' }, { offset: 1, color: '#0000ff' }],
    }]
    rectNode.bindings = {
      'fills.0.stops.0.color': 'vStart',
      'fills.0.stops.1.color': 'vEnd',
      'fills.0.opacity': 'vAlpha',
    }
    doc.nodes[rectNode.id] = rectNode
    doc.pages[0].children = [rectNode.id]

    const editor = track(new Editor(doc))
    const result = editor.change('画布取色变量', draft => {
      const target = draft.nodes[rectNode.id]
      expect(applySampledVariableToNode(target, 'vAccent', '#ff5500', 'fill', null, draft)).toBe(true)
    })

    expect(result.status).toBe('committed')
    const updated = editor.authoredDocument.nodes[rectNode.id]
    expect(updated.fills[0].kind).toBe('solid')
    expect(updated.fills[0].stops).toEqual([])
    expect(updated.fills[0].color).toBe('#ff5500')
    expect(updated.bindings?.['fills.0.color']).toBe('vAccent')
    expect(updated.bindings?.['fills.0.opacity']).toBe('vAlpha')
    expect(updated.bindings?.['fills.0.stops.0.color']).toBeUndefined()
    expect(updated.bindings?.['fills.0.stops.1.color']).toBeUndefined()
  })

  test('stroke channel fallback updates existing fill without duplicating, clears textRuns, and detaches styleRefs.fills', () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
    const doc = blank('Stroke fallback #6567')
    doc.schemaVersion = 8
    const ds = doc.designSystem = emptySystem()
    ds.collections.theme = { name: 'Theme', modes: ['Light'], defaultMode: 'Light' }
    ds.activeModes.theme = 'Light'
    ds.variables.vGreen = { name: 'Green', collection: 'theme', kind: 'color', values: { Light: '#11aa22' } }
    ds.styles.fillStyle = { kind: 'paint', name: 'Gray Fill', value: [paint('#999999')] }

    const text = node('text', 0, 0, 120, 40)
    text.text = 'Hello'
    text.fills = [paint('#999999')]
    text.strokes = []
    text.textRuns = [{ start: 0, end: 5, color: '#999999' }]

    const styledRect = node('rectangle', 0, 60, 80, 60)
    styledRect.fills = [paint('#999999')]
    styledRect.strokes = []
    styledRect.styleRefs = { fills: 'fillStyle' }

    doc.nodes[text.id] = text
    doc.nodes[styledRect.id] = styledRect
    doc.pages[0].children = [text.id, styledRect.id]

    const editor = track(new Editor(doc))
    const result = editor.change('画布取色变量', draft => {
      applySampledVariableToNode(draft.nodes[text.id], 'vGreen', '#11aa22', 'stroke', null, draft)
      applySampledVariableToNode(draft.nodes[styledRect.id], 'vGreen', '#11aa22', 'stroke', null, draft)
    })

    expect(result.status).toBe('committed')
    const updatedText = editor.authoredDocument.nodes[text.id]
    expect(updatedText.fills).toHaveLength(1)
    expect(updatedText.fills[0].color).toBe('#11aa22')
    expect(updatedText.bindings?.['fills.0.color']).toBe('vGreen')
    expect(updatedText.textRuns?.[0]?.color).toBeUndefined()

    const updatedRect = editor.authoredDocument.nodes[styledRect.id]
    expect(updatedRect.fills).toHaveLength(1)
    expect(updatedRect.fills[0].color).toBe('#11aa22')
    expect(updatedRect.bindings?.['fills.0.color']).toBe('vGreen')
    expect(updatedRect.styleRefs).toEqual({ fills: 'fillStyle' })
    expect(updatedRect.sketchLayerStyleOverridden).toBe(true)
  })

  test('Sketch popup eyedropper Shift+Click never hijacks layer fill or breaks active ColorEditSession lease', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
    const doc = blank('Sketch popup eyedropper #6567')
    doc.schemaVersion = 8
    const ds = doc.designSystem = emptySystem()
    ds.collections.theme = { name: 'Theme', modes: ['Light'], defaultMode: 'Light' }
    ds.activeModes.theme = 'Light'
    ds.variables.vAccent = { name: 'Accent', collection: 'theme', kind: 'color', values: { Light: '#ff5500' } }

    const source = node('rectangle', 100, 100, 60, 60)
    source.fills = [paint('#ff5500')]
    source.bindings = { 'fills.0.color': 'vAccent' }

    const selectedRect = node('rectangle', 0, 0, 50, 50)
    selectedRect.fills = [paint('#123456')]
    selectedRect.strokes = [stroke('#333333', 2)]

    doc.nodes[source.id] = source
    doc.nodes[selectedRect.id] = selectedRect
    doc.pages[0].children = [source.id, selectedRect.id]

    const editor = track(new Editor(doc))
    editor.select([selectedRect.id])
    editor.set({ view: { x: 0, y: 0, zoom: 1 } })
    rememberPaintChannel(editor, 'fill')

    function Harness() {
      const host = useRef<HTMLDivElement>(null)
      useCanvasColorPicker(editor, host)
      return <div ref={host} data-testid="sketch-eyedropper-host"><canvas data-frame-visible="true" width={400} height={400} /></div>
    }

    await act(async () => root?.render(<Harness />))
    const host = mount?.querySelector<HTMLDivElement>('[data-testid="sketch-eyedropper-host"]') as HTMLDivElement
    const canvas = host.querySelector('canvas') as HTMLCanvasElement
    show(host)
    show(canvas)
    host.getBoundingClientRect = () => rect(0, 0, 400, 400)
    canvas.getBoundingClientRect = () => rect(0, 0, 400, 400)
    mockCanvasPixels(canvas, () => [0xff, 0x55, 0x00, 0xff])

    // 1. Active ColorEditSession on stroke (with lease + onPreview).
    const session = ColorEditSession.open(editor, {
      kind: 'solid-stroke',
      nodeId: selectedRect.id,
      strokeIndex: 0,
      strokeId: selectedRect.strokes[0].id,
    })
    expect(session).not.toBeNull()
    const samplePromise = session?.sample((signal, lease, callbacks) =>
      requestCanvasColor(session.editor, signal, lease, callbacks))

    await act(async () => {
      pointer(canvas, 'pointerdown', 125, 125, { shiftKey: true })
    })
    await settle()
    expect(editor.authoredDocument.nodes[selectedRect.id].fills[0].color).toBe('#123456')
    expect(editor.authoredDocument.nodes[selectedRect.id].bindings?.['fills.0.color']).toBeUndefined()
    expect(editor.interactionActive).toBe(true)
    expect(session?.active).toBe(true)

    await act(async () => {
      pointer(window, 'pointerup', 125, 125, { shiftKey: true })
    })
    await samplePromise
    await settle()
    expect(session?.active).toBe(true)
    expect(session?.draft.color).toBe('#ff5500')
    expect(editor.authoredDocument.nodes[selectedRect.id].fills[0].color).toBe('#123456')
    expect(editor.authoredDocument.nodes[selectedRect.id].bindings?.['fills.0.color']).toBeUndefined()
    session?.cancel()

    // 2. Scoped popup request without onPreview (e.g. SketchVariableColorInput / shadow / glass tint).
    const popupSample = requestCanvasColor(editor)
    await act(async () => {
      pointer(canvas, 'pointerdown', 125, 125, { shiftKey: true })
      pointer(window, 'pointerup', 125, 125, { shiftKey: true })
    })
    await settle()
    await expect(popupSample).resolves.toMatchObject({ sRGBHex: '#ff5500' })
    expect(editor.authoredDocument.nodes[selectedRect.id].fills[0].color).toBe('#123456')
    expect(editor.authoredDocument.nodes[selectedRect.id].bindings?.['fills.0.color']).toBeUndefined()
  })

  test('eyedropper raw color and variable sampling skip sketch-instance-tint container fill', () => {
    const doc = blank('Skip sketch-instance-tint #6567')
    doc.schemaVersion = 8
    const ds = doc.designSystem = emptySystem()
    ds.collections.theme = { name: 'Theme', modes: ['Light'], defaultMode: 'Light' }
    ds.activeModes.theme = 'Light'
    ds.variables.vBrand = { name: 'Brand', collection: 'theme', kind: 'color', values: { Light: '#22cc88' } }

    const frame = node('frame', 0, 0, 120, 80)
    frame.fills = [
      paint('#ffffff'),
      { ...paint('#007aff'), id: SKETCH_INSTANCE_TINT_ID },
    ]
    const tintOnly = node('frame', 140, 0, 120, 80)
    tintOnly.fills = [{ ...paint('#007aff'), id: SKETCH_INSTANCE_TINT_ID }]
    doc.nodes[frame.id] = frame
    doc.nodes[tintOnly.id] = tintOnly
    doc.pages[0].children = [frame.id, tintOnly.id]

    const editor = track(new Editor(doc))
    editor.change('raw sample', draft => {
      applySampledColorToNode(draft.nodes[frame.id], '#abcdef', 'fill', null)
      applySampledColorToNode(draft.nodes[tintOnly.id], '#abcdef', 'fill', null)
    })
    expect(editor.authoredDocument.nodes[frame.id].fills[0].color).toBe('#abcdef')
    expect(editor.authoredDocument.nodes[frame.id].fills[1].id).toBe(SKETCH_INSTANCE_TINT_ID)
    expect(editor.authoredDocument.nodes[frame.id].fills[1].color).toBe('#007aff')
    expect(editor.authoredDocument.nodes[tintOnly.id].fills).toHaveLength(2)
    expect(editor.authoredDocument.nodes[tintOnly.id].fills[0].id).toBe(SKETCH_INSTANCE_TINT_ID)
    expect(editor.authoredDocument.nodes[tintOnly.id].fills[0].color).toBe('#007aff')
    expect(editor.authoredDocument.nodes[tintOnly.id].fills[1].color).toBe('#abcdef')

    editor.change('variable sample', draft => {
      applySampledVariableToNode(draft.nodes[frame.id], 'vBrand', '#22cc88', 'fill', null, draft)
    })
    expect(editor.authoredDocument.nodes[frame.id].fills[0].color).toBe('#22cc88')
    expect(editor.authoredDocument.nodes[frame.id].bindings?.['fills.0.color']).toBe('vBrand')
    expect(editor.authoredDocument.nodes[frame.id].fills[1].id).toBe(SKETCH_INSTANCE_TINT_ID)
    expect(editor.authoredDocument.nodes[frame.id].fills[1].color).toBe('#007aff')
  })
})

describe('#6592 GlassEffectPanel specular undo, Top-Layer stacking, and context menu outside-click guards', () => {
  test('Sketch glass Specular switch syncs off on Undo while keeping #4803 explicit-zero input mounted', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
    const doc = blank('Glass specular undo #6592')
    doc.schemaVersion = 5
    const shape = node('rectangle', 0, 0, 120, 80)
    const initialGlass = createGlassEffect('sketch')
    initialGlass.glass = { ...(initialGlass.glass ?? { depth: 8, refraction: 0.5, dispersion: 0, lightAngle: 45, lightIntensity: 0 }), lightIntensity: 0 }
    shape.effects = [initialGlass]
    doc.nodes[shape.id] = shape
    doc.pages[0].children = [shape.id]
    const editor = track(new Editor(doc))
    installMockTopLayer()

    function Harness() {
      const state = useSyncExternalStore(editor.subscribe, editor.snapshot)
      const fx = state.doc.nodes[shape.id].effects[0]
      return (
        <PendingEditContext.Provider value={editor}>
          <GlassEffectPanel
            effect={fx}
            editor={editor}
            nodeId={shape.id}
            effectIndex={0}
            mode="sketch"
            styleScale={1}
            openOnCreate={false}
            onOpened={() => {}}
            onChange={apply => editor.updateProperties([shape.id], target => {
              if (target.effects[0]) apply(target.effects[0])
            }, '修改玻璃')}
          />
        </PendingEditContext.Provider>
      )
    }

    await act(async () => root?.render(<Harness />))
    const trigger = mount?.querySelector<HTMLButtonElement>('.glass-settings-trigger') as HTMLButtonElement
    trigger.getBoundingClientRect = () => rect(900, 120, 24, 24)
    await act(async () => trigger.click())

    const toggle = () => document.querySelector<HTMLInputElement>('.glass-light-toggle input[role="switch"]') as HTMLInputElement
    const specInput = () => document.querySelector<HTMLInputElement>('input[aria-label="高光强度 %"]')
    expect(toggle().checked).toBe(false)
    expect(specInput()).toBeNull()

    // Turn specular ON -> model updates to 0.5, input appears.
    await act(async () => toggle().click())
    expect(editor.authoredDocument.nodes[shape.id].effects[0].glass?.lightIntensity).toBe(0.5)
    expect(toggle().checked).toBe(true)
    expect(specInput()).not.toBeNull()

    // Undo back to 0 -> switch must sync back to unchecked and hide input.
    await act(async () => { editor.undo() })
    expect(editor.authoredDocument.nodes[shape.id].effects[0].glass?.lightIntensity).toBe(0)
    expect(toggle().checked).toBe(false)
    expect(specInput()).toBeNull()

    // Re-enable and explicitly type 0 into Specular % -> #4803 keeps input mounted.
    await act(async () => toggle().click())
    expect(toggle().checked).toBe(true)
    const mountedInput = specInput() as HTMLInputElement
    await act(async () => {
      mountedInput.focus()
      setInputValue(mountedInput, '0')
      mountedInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    })
    expect(editor.authoredDocument.nodes[shape.id].effects[0].glass?.lightIntensity).toBe(0)
    expect(toggle().checked).toBe(true)
    expect(specInput()).toBe(mountedInput)
  })

  test('nested glass tint color picker and editable context menu promote above GlassEffectPanel in Top Layer and dock cleanly', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
    const topLayer = installMockTopLayer()
    const doc = blank('Glass Top Layer #6592')
    doc.schemaVersion = 5
    const shape = node('rectangle', 0, 0, 120, 80)
    const fx = createGlassEffect('sketch')
    fx.glass = {
      ...(fx.glass ?? { depth: 8, refraction: 0.5, dispersion: 0, lightAngle: 45, lightIntensity: 0.5 }),
      material: 'tinted',
      tintColor: 'color(srgb 1 1 1 / 0.35)',
    }
    shape.effects = [fx]
    doc.nodes[shape.id] = shape
    doc.pages[0].children = [shape.id]
    const editor = track(new Editor(doc))

    function Harness() {
      const state = useSyncExternalStore(editor.subscribe, editor.snapshot)
      return (
        <PendingEditContext.Provider value={editor}>
          <div className="editor-shell" data-ui-mode="sketch">
            <GlassEffectPanel
              effect={state.doc.nodes[shape.id].effects[0]}
              editor={editor}
              nodeId={shape.id}
              effectIndex={0}
              mode="sketch"
              styleScale={1}
              openOnCreate={false}
              onOpened={() => {}}
              onChange={apply => editor.updateProperties([shape.id], target => {
                if (target.effects[0]) apply(target.effects[0])
              }, '修改玻璃')}
            />
          </div>
          <EditableContextMenuHost />
        </PendingEditContext.Provider>
      )
    }

    await act(async () => root?.render(<Harness />))
    const trigger = mount?.querySelector<HTMLButtonElement>('.glass-settings-trigger') as HTMLButtonElement
    const glassPopover = mount?.querySelector<HTMLElement>('.glass-settings-popover') as HTMLElement
    trigger.getBoundingClientRect = () => rect(1020, 71, 24, 24)
    glassPopover.getBoundingClientRect = () => rect(756, 71, 254, 600)
    await act(async () => trigger.click())
    expect(topLayer).toEqual([glassPopover])

    const swatchTrigger = glassPopover.querySelector<HTMLButtonElement>('[data-testid="sketch-glass-tint"] .color-swatch-trigger') as HTMLButtonElement
    swatchTrigger.getBoundingClientRect = () => rect(769, 107, 22, 22)
    await act(async () => swatchTrigger.click())

    const colorPopover = document.querySelector<HTMLElement>('.property-color-popover') as HTMLElement
    expect(colorPopover).not.toBeNull()
    expect(colorPopover.getAttribute('popover')).toBe('manual')
    // Promoted into Top Layer strictly above glassPopover.
    expect(topLayer).toEqual([glassPopover, colorPopover])
    // Docks cleanly outside glassPopover's left edge (756 - 252 - 8 = 496).
    expect(Number.parseFloat(colorPopover.style.left) + 252).toBeLessThanOrEqual(756 - 8)

    // Right-click a numeric input inside GlassEffectPanel: editable context menu promotes
    // above both Top-Layer popovers and does not hide GlassEffectPanel.
    const opacityInput = glassPopover.querySelector<HTMLInputElement>('[data-testid="sketch-glass-tint-opacity"]') as HTMLInputElement
    await act(async () => {
      opacityInput.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 800, clientY: 220 }))
    })
    const contextMenu = document.querySelector<HTMLElement>('.editable-context-menu') as HTMLElement
    expect(contextMenu).not.toBeNull()
    expect(contextMenu.getAttribute('popover')).toBe('manual')
    expect(topLayer.at(-1)).toBe(contextMenu)
    expect(document.body.hasAttribute('data-canvas-context-menu-open')).toBe(false)

    // Clicking an item in .editable-context-menu must NOT close GlassEffectPanel.
    const selectAllBtn = contextMenu.querySelector<HTMLButtonElement>('[data-menu-command="selectAll"]') as HTMLButtonElement
    await act(async () => {
      pointer(selectAllBtn, 'pointerdown', 810, 230)
      selectAllBtn.click()
    })
    expect(trigger.getAttribute('aria-expanded')).toBe('true')
    expect(glassPopover.hidden).toBe(false)
  })

  test('LayoutGuidePanel outside-click and Escape guards whitelist .editable-context-menu', async () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
    const doc = blank('LayoutGuide context menu #6592')
    const frame = node('frame', 0, 0, 400, 300)
    frame.layoutGrids = [{ axis: 'column', visible: true, count: 12, gutter: 16, margin: 24, alignment: 'stretch', color: '#ff0000', opacity: 0.1 }]
    doc.nodes[frame.id] = frame
    doc.pages[0].children = [frame.id]
    const editor = track(new Editor(doc))
    editor.select([frame.id])

    function Harness() {
      const state = useSyncExternalStore(editor.subscribe, editor.snapshot)
      return (
        <PendingEditContext.Provider value={editor}>
          <LayoutGuidePanel editor={editor} frame={state.doc.nodes[frame.id]} ids={[frame.id]} compact />
          <EditableContextMenuHost />
        </PendingEditContext.Provider>
      )
    }

    await act(async () => root?.render(<Harness />))
    const trigger = mount?.querySelector<HTMLButtonElement>('.layout-guide-trigger') as HTMLButtonElement
    trigger.getBoundingClientRect = () => rect(900, 120, 120, 28)
    await act(async () => trigger.click())

    const popover = () => document.querySelector<HTMLElement>('.layout-guide-popover')
    expect(popover()).not.toBeNull()

    const numberInput = popover()?.querySelector<HTMLInputElement>('input') as HTMLInputElement
    expect(numberInput).not.toBeNull()
    await act(async () => {
      numberInput.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 700, clientY: 200 }))
    })
    const contextMenu = document.querySelector<HTMLElement>('.editable-context-menu') as HTMLElement
    expect(contextMenu).not.toBeNull()

    // Pressing Escape dismisses the context menu while keeping LayoutGuidePanel open.
    await act(async () => {
      contextMenu.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    expect(document.querySelector('.editable-context-menu')).toBeNull()
    expect(popover()).not.toBeNull()

    // Clicking an item in .editable-context-menu keeps LayoutGuidePanel open.
    await act(async () => {
      numberInput.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 700, clientY: 200 }))
    })
    const selectAllBtn = document.querySelector<HTMLButtonElement>('.editable-context-menu [data-menu-command="selectAll"]') as HTMLButtonElement
    await act(async () => {
      pointer(selectAllBtn, 'pointerdown', 710, 210)
      selectAllBtn.click()
    })
    expect(popover()).not.toBeNull()
  })
})

describe('#6593 Gradient editing, ColorPanel extended color, and alias color palette', () => {
  test('GradientPaintDialog angle input commits once on Enter/blur and Escape cancels draft without closing popover', async () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
    const doc = blank('Gradient angle draft #6593')
    const shape = node('rectangle', 0, 0, 120, 80)
    shape.fills = [{
      ...paint('#ff0000', 'linear'),
      angle: 90,
      stops: [{ offset: 0, color: '#ff0000' }, { offset: 1, color: '#0000ff' }],
    }]
    doc.nodes[shape.id] = shape
    doc.pages[0].children = [shape.id]
    const editor = track(new Editor(doc))
    editor.select([shape.id])
    const anchor = document.createElement('button')
    document.body.append(anchor)
    let closed = false

    function Harness() {
      const state = useSyncExternalStore(editor.subscribe, editor.snapshot)
      const current = state.doc.nodes[shape.id].fills[0]
      return (
        <PendingEditContext.Provider value={editor}>
          <GradientPaintDialog
            trigger={{ current: anchor }}
            paint={current}
            channel="fill"
            onChange={(next: Paint) => editor.updateProperties([shape.id], target => {
              if (target.fills[0]) target.fills[0] = { ...next, id: target.fills[0].id }
            }, '修改渐变')}
            onKind={() => {}}
            onClose={() => { closed = true }}
          />
        </PendingEditContext.Provider>
      )
    }

    await act(async () => root?.render(<Harness />))
    const angleInput = document.querySelector<HTMLInputElement>('.popover-gradient-angle-input') as HTMLInputElement
    expect(angleInput).not.toBeNull()
    expect(angleInput.value).toBe('90')
    const initialVersion = editor.state.version

    // Typing "1", "18", "180" must NOT write intermediate history entries.
    await act(async () => {
      angleInput.focus()
      setInputValue(angleInput, '1')
      setInputValue(angleInput, '18')
      setInputValue(angleInput, '180')
    })
    expect(editor.state.version).toBe(initialVersion)
    expect(editor.authoredDocument.nodes[shape.id].fills[0].angle).toBe(90)

    // Enter commits once; a single undo returns straight to 90.
    await act(async () => {
      angleInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    })
    expect(editor.state.version).toBe(initialVersion + 1)
    expect(editor.authoredDocument.nodes[shape.id].fills[0].angle).toBe(180)
    await act(async () => { editor.undo() })
    expect(editor.authoredDocument.nodes[shape.id].fills[0].angle).toBe(90)

    // Typing "45" then pressing Escape discards draft and keeps the popover open.
    const versionBeforeEsc = editor.state.version
    await act(async () => {
      angleInput.focus()
      setInputValue(angleInput, '45')
      angleInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    expect(closed).toBe(false)
    expect(document.querySelector('.property-color-popover')).not.toBeNull()
    expect(editor.state.version).toBe(versionBeforeEsc)
    expect(editor.authoredDocument.nodes[shape.id].fills[0].angle).toBe(90)
    expect(angleInput.value).toBe('90')
  })

  test('gradient stop bar click interpolates alpha color(srgb ...), #RRGGBBAA, and display-p3 stops', async () => {
    // Helper coverage for #RRGGBBAA / #RGBA / color(srgb / alpha) / display-p3.
    expect(gradientStopColor([
      { offset: 0, color: '#ff000000' },
      { offset: 1, color: '#0000ffff' },
    ], 0.5)).toBe('color(srgb 0.5 0 0.5 / 0.5)')
    expect(gradientStopColor([
      { offset: 0, color: '#f000' },
      { offset: 1, color: '#00ff' },
    ], 0.5)).toBe('color(srgb 0.5 0 0.5 / 0.5)')
    expect(gradientStopColor([
      { offset: 0, color: 'color(srgb 1 0 0 / 0)' },
      { offset: 1, color: 'color(srgb 0 0 1 / 1)' },
    ], 0.5)).toBe('color(srgb 0.5 0 0.5 / 0.5)')
    expect(gradientStopColor([
      { offset: 0, color: 'color(display-p3 1 0 0)' },
      { offset: 1, color: 'color(display-p3 0 0 1)' },
    ], 0.5)).toBe('color(display-p3 0.5 0 0.5)')

    // Mounted stop-bar click on alpha gradient.
    interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
    const doc = blank('Alpha stop bar #6593')
    const shape = node('rectangle', 0, 0, 120, 80)
    shape.fills = [{
      ...paint('color(srgb 1 0 0 / 0)', 'linear'),
      angle: 0,
      stops: [
        { offset: 0, color: 'color(srgb 1 0 0 / 0)' },
        { offset: 1, color: 'color(srgb 0 0 1 / 1)' },
      ],
    }]
    doc.nodes[shape.id] = shape
    doc.pages[0].children = [shape.id]
    const editor = track(new Editor(doc))
    editor.select([shape.id])
    const anchor = document.createElement('button')
    document.body.append(anchor)

    function Harness() {
      const state = useSyncExternalStore(editor.subscribe, editor.snapshot)
      return (
        <PendingEditContext.Provider value={editor}>
          <GradientPaintDialog
            trigger={{ current: anchor }}
            paint={state.doc.nodes[shape.id].fills[0]}
            channel="fill"
            onChange={(next: Paint) => editor.updateProperties([shape.id], target => {
              if (target.fills[0]) target.fills[0] = { ...next, id: target.fills[0].id }
            }, '修改渐变')}
            onKind={() => {}}
            onClose={() => {}}
          />
        </PendingEditContext.Provider>
      )
    }

    await act(async () => root?.render(<Harness />))
    const bar = document.querySelector<HTMLElement>('[data-testid="popover-gradient-stops"]') as HTMLElement
    bar.getBoundingClientRect = () => rect(0, 0, 200, 18)
    await act(async () => { pointer(bar, 'pointerdown', 100, 9) })
    const stops = editor.authoredDocument.nodes[shape.id].fills[0].stops
    expect(stops).toHaveLength(3)
    expect(stops[1]).toEqual({ offset: 0.5, color: 'color(srgb 0.5 0 0.5 / 0.5)' })
  })

  test('ColorPanel extended color syncs gradient stops[0] and gives explicit feedback + unbind for bound color variables', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
    const doc = blank('ColorPanel extended #6593')
    doc.schemaVersion = 8
    doc.rasterProfile = 'figma'
    doc.colorManagement = defaultColorSettings()
    const ds = doc.designSystem = emptySystem()
    ds.collections.brand = { name: 'Brand', modes: ['Light'], defaultMode: 'Light' }
    ds.activeModes.brand = 'Light'
    ds.variables.vPrimary = { name: 'Brand/Primary', collection: 'brand', kind: 'color', values: { Light: '#10b981' } }

    const gradRect = node('rectangle', 0, 0, 100, 80)
    gradRect.name = 'GradRect'
    gradRect.fills = [{
      ...paint('#ff0000', 'linear'),
      stops: [{ offset: 0, color: '#ff0000' }, { offset: 1, color: '#0000ff' }],
    }]

    const boundRect = node('rectangle', 120, 0, 100, 80)
    boundRect.name = 'BoundRect'
    boundRect.fills = [paint('#10b981')]
    boundRect.bindings = { 'fills.0.color': 'vPrimary' }

    doc.nodes[gradRect.id] = gradRect
    doc.nodes[boundRect.id] = boundRect
    doc.pages[0].children = [gradRect.id, boundRect.id]

    const editor = track(new Editor(doc))
    editor.select([gradRect.id])
    const exportsOwner = new ExportOwner()

    await act(async () => root?.render(<ColorPanel editor={editor} exports={exportsOwner} onClose={() => {}} />))
    const gradInput = document.querySelector<HTMLInputElement>('input[aria-label="扩展颜色"]') as HTMLInputElement
    expect(gradInput.value).toBe('#ff0000')
    await act(async () => {
      gradInput.focus()
      setInputValue(gradInput, 'color(display-p3 0 1 0.5)')
      gradInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    })
    expect(editor.authoredDocument.nodes[gradRect.id].fills[0].color).toBe('color(display-p3 0 1 0.5)')
    expect(editor.authoredDocument.nodes[gradRect.id].fills[0].stops[0].color).toBe('color(display-p3 0 1 0.5)')

    // Switch selection to variable-bound layer.
    await act(async () => { editor.select([boundRect.id]) })
    const boundNotice = document.querySelector<HTMLElement>('[data-testid="color-panel-bound-variable"]')
    expect(boundNotice?.textContent).toContain('Brand/Primary')

    const boundInput = document.querySelector<HTMLInputElement>('input[aria-label="扩展颜色"]') as HTMLInputElement
    await act(async () => {
      boundInput.focus()
      setInputValue(boundInput, 'color(display-p3 1 0.5 0)')
      boundInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    })
    const alert = document.querySelector<HTMLElement>('[role="alert"]')
    expect(alert?.textContent).toContain('Brand/Primary')
    expect(editor.authoredDocument.nodes[boundRect.id].bindings?.['fills.0.color']).toBe('vPrimary')

    // Check English translation of the bound-variable notice and alert.
    await act(async () => { interfacePreference.set({ locale: 'en' }) })
    expect(document.querySelector('[role="alert"]')?.textContent).toContain('Brand/Primary')
    expect(document.querySelector('[role="alert"]')?.textContent).toContain('Unbind')

    // Click Unbind, then commit extended color cleanly.
    const unbindBtn = document.querySelector<HTMLButtonElement>('[data-testid="color-panel-bound-variable"] button') as HTMLButtonElement
    await act(async () => unbindBtn.click())
    expect(editor.authoredDocument.nodes[boundRect.id].bindings?.['fills.0.color']).toBeUndefined()
    expect(document.querySelector('[role="alert"]')).toBeNull()

    const unboundInput = document.querySelector<HTMLInputElement>('input[aria-label="Extended color"]') as HTMLInputElement
    await act(async () => {
      unboundInput.focus()
      setInputValue(unboundInput, 'color(display-p3 1 0.5 0)')
      unboundInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    })
    expect(editor.authoredDocument.nodes[boundRect.id].fills[0].color).toBe('color(display-p3 1 0.5 0)')
  })

  test('buildDocumentColorPalette resolves semantic alias color variables and survives cyclic aliases', () => {
    const doc = blank('Alias palette #6593')
    const ds = doc.designSystem = emptySystem()
    ds.collections.brand = { name: 'Brand', modes: ['Light', 'Dark'], defaultMode: 'Light' }
    ds.activeModes.brand = 'Light'
    ds.variables.red500 = {
      name: 'Brand/Red500',
      collection: 'brand',
      kind: 'color',
      values: { Light: '#ef4444', Dark: '#dc2626' },
    }
    ds.variables.danger = {
      name: 'Brand/Danger',
      collection: 'brand',
      kind: 'color',
      values: { Light: { alias: 'red500' }, Dark: { alias: 'red500' } },
    }
    ds.variables.cycleA = {
      name: 'Brand/CycleA',
      collection: 'brand',
      kind: 'color',
      values: { Light: { alias: 'cycleB' }, Dark: { alias: 'cycleB' } },
    }
    ds.variables.cycleB = {
      name: 'Brand/CycleB',
      collection: 'brand',
      kind: 'color',
      values: { Light: { alias: 'cycleA' }, Dark: { alias: 'cycleA' } },
    }

    const palette = buildDocumentColorPalette(doc)
    expect(palette.filter(item => item.source === 'token').map(item => ({ name: item.name, hex: item.hex }))).toEqual([
      { name: 'Brand/Red500', hex: '#ef4444' },
      { name: 'Brand/Danger', hex: '#ef4444' },
    ])
  })
})
