// Regression tests for #6520 (dual-layout 3D isolation, .number-unit 3rd column,
// non-100% UI scale popover placement, Escape precedence, multi-frame variable
// bindings, Sketch 1024x700 rotation bar) and #6501 (MixedNumberField scrub &
// AngleDial atomic undo / Esc rollback).
import { readFileSync } from 'node:fs'
import React, { act, useState, useSyncExternalStore } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { BlurEffectPanel } from './BlurEffectPanel'
import { Canvas } from './Canvas'
import { GradientPaintDialog } from './ColorPickerPopover'
import { emptySystem } from './design-system'
import { Editor } from './engine'
import { GlassEffectPanel, createGlassEffect } from './GlassEffectPanel'
import { interfacePreference } from './interface-preference'
import { LayoutGuidePanel } from './LayoutGuidePanel'
import { MixedNumberField } from './MixedNumberField'
import { blank, defaultLayoutGrid, effect, node, paint, type DesignDocument, type Paint } from './model'
import { propertyExpression } from './numeric-expression'
import { PaintEditor } from './PaintEditor'
import { PendingEditContext } from './pending-edit-context'
import { setNodePosition } from './selection-properties'
import { SpatialEffectRow } from './SpatialEffectsPanel'
import { installDom, installTestGlobals, type TestDom } from './test-dom'

const DOM_GLOBALS = [
  'window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'HTMLTextAreaElement',
  'HTMLCanvasElement', 'Element', 'Node', 'Event', 'MouseEvent', 'WheelEvent', 'KeyboardEvent',
  'CompositionEvent', 'FocusEvent', 'localStorage', 'SVGElement', 'getComputedStyle',
] as const

const bootstrap = await vi.hoisted(async () => {
  const { installDom } = await import('./test-dom')
  return installDom([
    'window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'HTMLTextAreaElement',
    'HTMLCanvasElement', 'Element', 'Node', 'Event', 'MouseEvent', 'WheelEvent', 'KeyboardEvent',
    'CompositionEvent', 'FocusEvent', 'localStorage', 'SVGElement', 'getComputedStyle',
  ])
})
bootstrap.window.close()

vi.mock('./kernel/Surface', async () => {
  const { useLayoutEffect } = await import('react')
  return {
    KernelSurface(props: import('./kernel/Surface').SurfaceProps) {
      useLayoutEffect(() => {
        props.onPresentation?.({ ...props, epoch: props.presentationEpoch ?? 0, pixelRatio: 1, managed: false })
      }, [props.document, props.pageId, props.view, props.width, props.height, props.presentationEpoch, props.onPresentation])
      return <div data-testid="surface-boundary" />
    },
  }
})

let dom: TestDom
let root: Root
let mount: HTMLDivElement
let editor: Editor
let errors: unknown[][]

beforeEach(() => {
  dom = installDom([...DOM_GLOBALS])
  installTestGlobals({
    IS_REACT_ACT_ENVIRONMENT: true,
    devicePixelRatio: 1,
    CSS: { escape: (value: string) => value.replace(/[^a-zA-Z0-9_-]/g, ch => `\\${ch}`) },
    ResizeObserver: class { observe() {} disconnect() {} },
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
  })
  dom.window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
  dom.window.HTMLElement.prototype.attachEvent = () => {}
  dom.window.HTMLElement.prototype.detachEvent = () => {}
  dom.window.Element.prototype.setPointerCapture = () => {}
  dom.window.Element.prototype.hasPointerCapture = () => false
  dom.window.Element.prototype.releasePointerCapture = () => {}
  vi.spyOn(dom.window.HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  interfacePreference.reset()
  mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
  editor = new Editor(blank('test'))
  errors = []
  vi.spyOn(console, 'error').mockImplementation((...args) => { errors.push(args) })
})

afterEach(async () => {
  await act(async () => root.unmount())
  editor.dispose()
  interfacePreference.reset()
  dom.window.close()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  expect(errors).toEqual([])
})

function pointerEvent(type: string, x: number, y = 0, pointerId = 1) {
  const event = new dom.window.MouseEvent(type, {
    bubbles: true, cancelable: true, button: 0, clientX: x, clientY: y,
    buttons: type === 'pointerup' || type === 'pointercancel' ? 0 : 1,
  })
  Object.defineProperties(event, {
    pointerId: { value: pointerId },
    isPrimary: { value: true },
    pointerType: { value: 'mouse' },
  })
  return event
}

function keyEvent(key: string, extra: KeyboardEventInit = {}) {
  return new dom.window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...extra })
}

function rectOf(left: number, top: number, width: number, height: number): DOMRect {
  return {
    x: left, y: top, left, top, right: left + width, bottom: top + height, width, height,
    toJSON() {},
  } as DOMRect
}

describe('#6520 inspector popovers and dual-layout isolation', () => {
  test('Defect 1: Figma 3D canvas handles do not leak into Sketch canvas and 2D handles remain visible', async () => {
    const doc = blank('3D isolation')
    doc.schemaVersion = 24
    const rect = node('rectangle', 120, 100, 140, 90)
    rect.spatial = {
      pose: { rotateX: 25, rotateY: 15, rotateZ: 0, depth: 0, origin: [0.5, 0.5], visible: true, backfaceVisible: true },
    }
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]
    editor.load(doc)
    editor.set({ view: { x: 0, y: 0, zoom: 1 }, tool: 'select' })
    editor.select([rect.id])

    Object.defineProperties(dom.window.HTMLElement.prototype, {
      clientWidth: { configurable: true, get: () => 1000 },
      clientHeight: { configurable: true, get: () => 800 },
    })
    vi.spyOn(dom.window.HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(rectOf(0, 0, 1000, 800))

    interfacePreference.set({ uiMode: 'figma' })
    await act(async () => {
      root.render(<Canvas editor={editor} />)
      for (let i = 0; i < 6; i++) await Promise.resolve()
    })
    expect(mount.querySelector('[data-testid="spatial-transform-handles"]')).not.toBeNull()
    expect(mount.querySelector('[data-testid="resize-0"]')).toBeNull()

    await act(async () => {
      interfacePreference.set({ uiMode: 'sketch' })
      for (let i = 0; i < 6; i++) await Promise.resolve()
    })
    expect(mount.querySelector('[data-testid="spatial-transform-handles"]')).toBeNull()
    expect(mount.querySelector('[data-testid="spatial-rotate-z"]')).toBeNull()
    expect(mount.querySelector('[data-testid="resize-0"]')).not.toBeNull()
    expect(mount.querySelector('[data-testid="rotate-corner-0"]')).not.toBeNull()
  })

  test('Defect 2 & 4: CSS gives .number-unit a 3rd same-row track and prevents Sketch rotation bar overflow', () => {
    const styles = readFileSync(new URL('./styles.css', import.meta.url), 'utf8')
    const sketchCss = readFileSync(new URL('./sketch-workspace.css', import.meta.url), 'utf8')
    expect(styles).toMatch(/blur-settings-body > \.number-field:has\(> \.number-unit\),[\s\S]*spatial-effect-fields > \.number-field:has\(> \.number-unit\) \{[^}]*grid-template-columns:[^}]*auto;/)
    expect(styles).toMatch(/blur-settings-body > \.number-field > \.number-unit,[\s\S]*spatial-effect-fields > \.number-field > \.number-unit \{[^}]*grid-column: 3;[^}]*grid-row: 1;/)
    // Sketch 240px inspector rotation row: tighter column ratio + 2px button gap + min-width: 0 prevents 23px overflow
    expect(sketchCss).toMatch(/\.sketch-position-fields \.geometry-rotation \{[^}]*grid-template-columns:[^}]*1\.22fr\);[^}]*gap: 6px;/)
    expect(sketchCss).toMatch(/\.inspector \.geometry-rotation \.geometry-actions \{[^}]*gap: 2px;/)
    expect(sketchCss).toMatch(/\.inspector \.geometry-rotation \.geometry-actions > button \{[^}]*min-width: 0;/)
  })

  test('Defect 3a: all 4 inspector popovers divide left/top/maxHeight by UI zoom scale inside .editor-shell (1.5x at 1280x800)', async () => {
    interfacePreference.set({ uiMode: 'figma' })
    document.documentElement.setAttribute('data-interface-scale', '1.5')
    document.documentElement.style.setProperty('--workspace-ui-scale', '1.5')
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1280 })
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 800 })

    const doc = blank('Scale')
    doc.schemaVersion = 24
    const frame = node('frame', 0, 0, 200, 200)
    frame.spatial = {
      pose: { rotateX: 10, rotateY: 0, rotateZ: 0, depth: 0, origin: [0.5, 0.5], visible: true, backfaceVisible: true },
    }
    frame.effects = [createGlassEffect('figma'), effect('blur')]
    frame.layoutGrids = [defaultLayoutGrid()]
    doc.nodes[frame.id] = frame
    doc.pages[0].children = [frame.id]
    editor.load(doc)
    editor.select([frame.id])

    vi.spyOn(dom.window.HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.matches('.blur-settings-trigger, .glass-settings-trigger, .layout-guide-trigger')) {
        return rectOf(1040, 500, 180, 36)
      }
      if (this.classList.contains('properties-workspace')) return rectOf(1030, 0, 250, 800)
      return rectOf(0, 0, 0, 0)
    })
    Object.defineProperty(dom.window.HTMLElement.prototype, 'offsetWidth', {
      configurable: true,
      get() {
        return this.matches('.glass-settings-popover, .blur-settings-popover, .layout-guide-popover') ? 260 : 0
      },
    })
    Object.defineProperty(dom.window.HTMLElement.prototype, 'offsetHeight', {
      configurable: true,
      get() {
        return this.matches('.glass-settings-popover, .blur-settings-popover, .layout-guide-popover') ? 300 : 0
      },
    })
    Object.defineProperty(dom.window.HTMLElement.prototype, 'scrollHeight', {
      configurable: true,
      get() {
        return this.matches('.glass-settings-popover, .blur-settings-popover, .layout-guide-popover') ? 300 : 0
      },
    })

    function FourPopovers() {
      const [spatialOpen, setSpatialOpen] = useState(true)
      const current = editor.state.doc.nodes[frame.id]
      return (
        <PendingEditContext.Provider value={editor}>
          <div className="editor-shell" data-ui-mode="figma">
            <div className="properties-workspace">
              <SpatialEffectRow editor={editor} layer={current} kind="pose" open={spatialOpen} onOpen={setSpatialOpen} />
              <GlassEffectPanel
                effect={current.effects[0]} editor={editor} nodeId={frame.id} effectIndex={0}
                mode="figma" styleScale={1} openOnCreate={true} onOpened={() => {}} onChange={() => {}}
              />
              <BlurEffectPanel
                effect={current.effects[1]} layer={current} label="图层模糊"
                styleScale={1} coordinateScale={[1, 1]} openOnCreate={true} onOpened={() => {}}
                onChange={() => {}} actions={null}
              />
              <LayoutGuidePanel editor={editor} frame={current} ids={[frame.id]} compact />
            </div>
          </div>
        </PendingEditContext.Provider>
      )
    }

    await act(async () => { root.render(<FourPopovers />) })
    const layoutTrigger = mount.querySelector<HTMLButtonElement>('.layout-guide-trigger')!
    await act(async () => { layoutTrigger.click() })

    const popovers = [
      mount.querySelector<HTMLElement>('.spatial-effect .blur-settings-popover')!,
      mount.querySelector<HTMLElement>('.glass-settings-popover[data-ui-mode="figma"]')!,
      mount.querySelector<HTMLElement>('.blur-effect:not(.spatial-effect) .blur-settings-popover')!,
      mount.querySelector<HTMLElement>('.layout-guide-popover')!,
    ]
    for (const panel of popovers) {
      expect(panel).not.toBeNull()
      const cssLeft = parseFloat(panel.style.left)
      const cssTop = parseFloat(panel.style.top)
      const cssMaxH = parseFloat(panel.style.maxHeight)
      // Under zoom: 1.5, visual coordinates equal css * 1.5; none may clip outside 1280x800.
      const visualLeft = cssLeft * 1.5
      const visualTop = cssTop * 1.5
      expect(visualLeft).toBeGreaterThanOrEqual(8 - 0.1)
      expect(visualLeft + 260 * 1.5).toBeLessThanOrEqual(1280 - 8 + 0.1)
      expect(visualTop).toBeGreaterThanOrEqual(8 - 0.1)
      expect(visualTop + 300 * 1.5).toBeLessThanOrEqual(800 - 8 + 0.1)
      expect(cssMaxH * 1.5).toBeLessThanOrEqual(800 - 16 + 0.1)
    }
    document.documentElement.removeAttribute('data-interface-scale')
    document.documentElement.style.removeProperty('--workspace-ui-scale')
  })

  test('Defect 3b & 3c: Escape yields to menus/modals/active drags and LayoutGuidePanel binds variables across all selected frames', async () => {
    interfacePreference.set({ uiMode: 'figma' })
    const doc = blank('MultiFrame')
    doc.schemaVersion = 24
    doc.designSystem = {
      ...emptySystem(),
      collections: { c1: { name: 'Spacing', modes: ['Default'], defaultMode: 'Default' } },
      variables: { v1: { collection: 'c1', name: 'Gutter', kind: 'number', values: { Default: 16 } } },
    }
    const f1 = node('frame', 0, 0, 200, 200)
    const f2 = node('frame', 240, 0, 200, 200)
    const sharedGrid = { ...defaultLayoutGrid(), axis: 'column' as const, count: 12, gutter: 20, sectionSize: undefined }
    f1.layoutGrids = [{ ...sharedGrid }]
    f2.layoutGrids = [{ ...sharedGrid }]
    f1.spatial = { pose: { rotateX: 0, rotateY: 0, rotateZ: 0, depth: 0, origin: [0.5, 0.5], visible: true, backfaceVisible: true } }
    f1.effects = [effect('blur')]
    doc.nodes[f1.id] = f1
    doc.nodes[f2.id] = f2
    doc.pages[0].children = [f1.id, f2.id]
    editor.load(doc)
    editor.select([f1.id, f2.id])

    let spatialOpenState = true
    function Harness() {
      const snap = useSyncExternalStore(editor.subscribe, editor.snapshot)
      const [spatialOpen, setSpatialOpen] = useState(true)
      spatialOpenState = spatialOpen
      const frame1 = snap.doc.nodes[f1.id]
      const frame2 = snap.doc.nodes[f2.id]
      return (
        <PendingEditContext.Provider value={editor}>
          <SpatialEffectRow editor={editor} layer={frame1} kind="pose" open={spatialOpen} onOpen={setSpatialOpen} />
          <BlurEffectPanel
            effect={frame1.effects[0]} layer={frame1} label="图层模糊"
            styleScale={1} coordinateScale={[1, 1]} openOnCreate={true} onOpened={() => {}}
            onChange={() => {}} actions={null}
          />
          <LayoutGuidePanel editor={editor} frame={frame1} frames={[frame1, frame2]} ids={[f1.id, f2.id]} compact />
        </PendingEditContext.Provider>
      )
    }

    await act(async () => { root.render(<Harness />) })

    // 1. SpatialEffectRow yields Escape when a popup listbox is open
    const listbox = document.createElement('div')
    listbox.setAttribute('role', 'listbox')
    document.body.append(listbox)
    await act(async () => { window.dispatchEvent(keyEvent('Escape')) })
    expect(spatialOpenState).toBe(true)
    listbox.remove()

    // 2. BlurEffectPanel yields Escape during an active canvas transaction without stopping propagation to window
    await act(async () => { editor.begin('drag-blur') })
    let windowSawEscape = false
    const onWindowEscape = (e: KeyboardEvent) => { if (e.key === 'Escape') windowSawEscape = true }
    window.addEventListener('keydown', onWindowEscape)
    await act(async () => { document.body.dispatchEvent(keyEvent('Escape')) })
    window.removeEventListener('keydown', onWindowEscape)
    expect(windowSawEscape).toBe(true)
    expect(mount.querySelector('.blur-effect:not(.spatial-effect) .blur-settings-popover')?.hasAttribute('hidden')).toBe(false)
    await act(async () => { editor.cancel() })

    // 3. LayoutGuidePanel binds a layout grid variable to BOTH selected frames atomically
    const trigger = mount.querySelector<HTMLButtonElement>('.layout-guide-trigger')!
    await act(async () => { trigger.click() })
    const applyGutterBtn = mount.querySelector<HTMLButtonElement>('button[aria-label="应用间距变量"]')!
    expect(applyGutterBtn).not.toBeNull()
    await act(async () => { applyGutterBtn.click() })
    const option = mount.querySelector<HTMLElement>('[role="option"][data-variable-id="v1"]')!
    expect(option).not.toBeNull()
    await act(async () => { option.click() })

    expect(editor.state.doc.nodes[f1.id].bindings?.['layoutGrids.0.gutterSize']).toBe('v1')
    expect(editor.state.doc.nodes[f2.id].bindings?.['layoutGrids.0.gutterSize']).toBe('v1')

    await act(async () => { editor.undo() })
    expect(editor.state.doc.nodes[f1.id].bindings?.['layoutGrids.0.gutterSize']).toBeUndefined()
    expect(editor.state.doc.nodes[f2.id].bindings?.['layoutGrids.0.gutterSize']).toBeUndefined()
  })
})

describe('#6501 MixedNumberField scrub and AngleDial undo / Esc rollback', () => {
  test('Defect 1: MixedNumberField multi-select scrub is linear, reverses accurately, commits 1 undo, and rolls back on Esc', async () => {
    const doc: DesignDocument = blank('Scrub')
    const r1 = node('rectangle', 60, 0, 40, 40)
    const r2 = node('rectangle', 140, 0, 40, 40)
    doc.nodes = { [r1.id]: r1, [r2.id]: r2 }
    doc.pages[0].children = [r1.id, r2.id]
    editor.load(doc)
    editor.select([r1.id, r2.id])

    function Harness() {
      const snap = useSyncExternalStore(editor.subscribe, editor.snapshot)
      const ids = snap.selection
      return (
        <PendingEditContext.Provider value={editor}>
          <MixedNumberField
            label="X" unit="length" value={undefined}
            bases={ids.map(id => snap.doc.nodes[id].transform[4])}
            onExpression={expr => editor.updateProperties(ids, target => {
              setNodePosition(target, 'x', propertyExpression(expr, target.transform[4], 'length'), editor.state.doc)
            }, '修改 X')}
            onChange={() => {}}
          />
        </PendingEditContext.Provider>
      )
    }

    await act(async () => { root.render(<Harness />) })
    const scrub = mount.querySelector<HTMLElement>('.mixed-field > .number-scrub')!
    await act(async () => { scrub.dispatchEvent(pointerEvent('pointerdown', 100)) })
    for (let x = 101; x <= 110; x++) {
      await act(async () => { scrub.dispatchEvent(pointerEvent('pointermove', x)) })
    }
    expect(editor.state.doc.nodes[r1.id].transform[4]).toBe(70)
    expect(editor.state.doc.nodes[r2.id].transform[4]).toBe(150)

    // Reverse drag -4px must move backward to +6px (66, 146), never positive drift
    for (let x = 109; x >= 106; x--) {
      await act(async () => { scrub.dispatchEvent(pointerEvent('pointermove', x)) })
    }
    expect(editor.state.doc.nodes[r1.id].transform[4]).toBe(66)
    expect(editor.state.doc.nodes[r2.id].transform[4]).toBe(146)

    // Esc before pointerup rolls back completely
    await act(async () => { document.dispatchEvent(keyEvent('Escape')) })
    expect(editor.state.doc.nodes[r1.id].transform[4]).toBe(60)
    expect(editor.state.doc.nodes[r2.id].transform[4]).toBe(140)
    expect(editor.canUndo).toBe(false)

    // Committed 10-step scrub creates exactly 1 undo entry
    await act(async () => { scrub.dispatchEvent(pointerEvent('pointerdown', 100)) })
    for (let x = 101; x <= 110; x++) {
      await act(async () => { scrub.dispatchEvent(pointerEvent('pointermove', x)) })
    }
    await act(async () => { scrub.dispatchEvent(pointerEvent('pointerup', 110)) })
    expect(editor.state.doc.nodes[r1.id].transform[4]).toBe(70)
    await act(async () => { editor.undo() })
    expect(editor.state.doc.nodes[r1.id].transform[4]).toBe(60)
    expect(editor.canUndo).toBe(false)
  })

  test('Defect 2a: AngleDial in GradientPaintDialog commits 1 undo for continuous drag and rolls back on Esc without closing popover', async () => {
    const doc = blank('GradientDial')
    const shape = node('rectangle', 0, 0, 120, 120)
    const grad: Paint = { ...paint('#ff0000', 'linear'), angle: 90, stops: [{ offset: 0, color: '#ff0000' }, { offset: 1, color: '#0000ff' }] }
    shape.fills = [grad]
    doc.nodes[shape.id] = shape
    doc.pages[0].children = [shape.id]
    editor.load(doc)
    editor.select([shape.id])

    let closedCount = 0
    function Harness() {
      const snap = useSyncExternalStore(editor.subscribe, editor.snapshot)
      const [open, setOpen] = useState(true)
      const triggerRef = React.useRef<HTMLButtonElement>(null)
      const currentPaint = snap.doc.nodes[shape.id].fills[0]
      return (
        <PendingEditContext.Provider value={editor}>
          <button ref={triggerRef} type="button">Trigger</button>
          {open && (
            <GradientPaintDialog
              trigger={triggerRef}
              paint={currentPaint}
              channel="fill"
              nodeSize={{ width: 120, height: 120 }}
              onKind={() => {}}
              onChange={next => editor.updateProperties([shape.id], target => { target.fills[0] = next }, '修改渐变')}
              onClose={() => { closedCount += 1; setOpen(false) }}
            />
          )}
        </PendingEditContext.Provider>
      )
    }

    await act(async () => { root.render(<Harness />) })
    const dial = document.querySelector<SVGSVGElement>('.property-color-popover .angle-dial')!
    expect(dial).not.toBeNull()
    vi.spyOn(dial, 'getBoundingClientRect').mockReturnValue(rectOf(100, 100, 24, 24))
    // Center is (112, 112). Drag clockwise across 10 steps from 95° to 150°.
    const pointAt = (deg: number) => {
      const rad = (deg * Math.PI) / 180
      return { x: 112 + Math.cos(rad) * 20, y: 112 + Math.sin(rad) * 20 }
    }
    const p0 = pointAt(96)
    await act(async () => { dial.dispatchEvent(pointerEvent('pointerdown', p0.x, p0.y)) })
    for (let deg = 102; deg <= 150; deg += 6) {
      const pt = pointAt(deg)
      await act(async () => { dial.dispatchEvent(pointerEvent('pointermove', pt.x, pt.y)) })
    }
    const pEnd = pointAt(150)
    await act(async () => { dial.dispatchEvent(pointerEvent('pointerup', pEnd.x, pEnd.y)) })
    expect(editor.state.doc.nodes[shape.id].fills[0].angle).toBe(150)
    expect(editor.interactionActive).toBe(false)

    // One single undo restores 150° -> 90°!
    await act(async () => { editor.undo() })
    expect(editor.state.doc.nodes[shape.id].fills[0].angle).toBe(90)
    expect(editor.canUndo).toBe(false)

    // Drag to 180° and press Esc before pointerup: angle rolls back to 90° and popover stays open!
    const pStart2 = pointAt(120)
    const p180 = pointAt(180)
    await act(async () => { dial.dispatchEvent(pointerEvent('pointerdown', pStart2.x, pStart2.y)) })
    await act(async () => { dial.dispatchEvent(pointerEvent('pointermove', p180.x, p180.y)) })
    expect(editor.state.doc.nodes[shape.id].fills[0].angle).toBe(180)
    await act(async () => { window.dispatchEvent(keyEvent('Escape')) })
    expect(editor.state.doc.nodes[shape.id].fills[0].angle).toBe(90)
    expect(editor.canUndo).toBe(false)
    expect(editor.interactionActive).toBe(false)
    expect(closedCount).toBe(0)
    expect(document.querySelector('.property-color-popover')).not.toBeNull()
  })

  test('Defect 2b: AngleDial in GlassEffectPanel, BlurEffectPanel, and PaintEditor merges drag undo and rolls back on Esc', async () => {
    interfacePreference.set({ uiMode: 'figma' })
    const doc = blank('EffectDials')
    doc.schemaVersion = 24
    const shape = node('rectangle', 0, 0, 120, 120)
    shape.fills = [{ ...paint('#ff0000', 'linear'), angle: 45, stops: [{ offset: 0, color: '#ff0000' }, { offset: 1, color: '#0000ff' }] }]
    const glass = createGlassEffect('figma')
    const motion = effect('motion-blur')
    motion.motionAngle = 30
    shape.effects = [glass, motion]
    doc.nodes[shape.id] = shape
    doc.pages[0].children = [shape.id]
    editor.load(doc)
    editor.select([shape.id])

    function Harness() {
      const snap = useSyncExternalStore(editor.subscribe, editor.snapshot)
      const current = snap.doc.nodes[shape.id]
      return (
        <PendingEditContext.Provider value={editor}>
          <PaintEditor
            editor={editor}
            value={current.fills[0]}
            maxImagePixels={1_000_000}
            nodeId={shape.id}
            onChange={next => editor.updateProperties([shape.id], target => { target.fills[0] = next }, '修改填充')}
          />
          <GlassEffectPanel
            effect={current.effects[0]} editor={editor} nodeId={shape.id} effectIndex={0}
            mode="figma" styleScale={1} openOnCreate={true} onOpened={() => {}}
            onChange={apply => editor.updateProperties([shape.id], target => { apply(target.effects[0]) }, '修改玻璃')}
          />
          <BlurEffectPanel
            effect={current.effects[1]} layer={current} label="运动模糊"
            styleScale={1} coordinateScale={[1, 1]} openOnCreate={true} onOpened={() => {}}
            onChange={(label, apply) => editor.updateProperties([shape.id], target => { apply(target.effects[1]) }, label)}
            actions={null}
          />
        </PendingEditContext.Provider>
      )
    }

    vi.spyOn(dom.window.HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(rectOf(100, 100, 24, 24))
    await act(async () => { root.render(<Harness />) })
    const dials = [...mount.querySelectorAll<SVGSVGElement>('.angle-dial')]
    expect(dials).toHaveLength(3)
    for (const d of dials) vi.spyOn(d, 'getBoundingClientRect').mockReturnValue(rectOf(100, 100, 24, 24))

    const pointAt = (deg: number) => {
      const rad = (deg * Math.PI) / 180
      return { x: 112 + Math.cos(rad) * 20, y: 112 + Math.sin(rad) * 20 }
    }

    // Glass lightAngle AngleDial: drag changes angle, Esc rolls back and keeps Glass popover open
    const glassDial = dials[1]
    const initialGlassAngle = editor.state.doc.nodes[shape.id].effects[0].glass?.lightAngle
    expect(mount.querySelector('.glass-settings-popover[data-ui-mode="figma"]')?.hasAttribute('hidden')).toBe(false)
    await act(async () => { glassDial.dispatchEvent(pointerEvent('pointerdown', pointAt(90).x, pointAt(90).y)) })
    await act(async () => { glassDial.dispatchEvent(pointerEvent('pointermove', pointAt(180).x, pointAt(180).y)) })
    expect(editor.state.doc.nodes[shape.id].effects[0].glass?.lightAngle).not.toBe(initialGlassAngle)
    await act(async () => { window.dispatchEvent(keyEvent('Escape')) })
    expect(editor.state.doc.nodes[shape.id].effects[0].glass?.lightAngle).toBe(initialGlassAngle)
    expect(editor.canUndo).toBe(false)
    expect(mount.querySelector('.glass-settings-popover[data-ui-mode="figma"]')?.hasAttribute('hidden')).toBe(false)

    // Motion blur AngleDial: reopen BlurEffectPanel (outside click closed it), multi-step drag = 1 undo, Esc rolls back without closing popover
    const blurTrigger = mount.querySelector<HTMLButtonElement>('.blur-settings-trigger')!
    if (mount.querySelector('.blur-settings-popover')?.hasAttribute('hidden')) {
      await act(async () => { blurTrigger.click() })
    }
    const blurDial = mount.querySelector<SVGSVGElement>('.blur-settings-popover .angle-dial')!
    vi.spyOn(blurDial, 'getBoundingClientRect').mockReturnValue(rectOf(100, 100, 24, 24))
    await act(async () => { blurDial.dispatchEvent(pointerEvent('pointerdown', pointAt(40).x, pointAt(40).y)) })
    await act(async () => { blurDial.dispatchEvent(pointerEvent('pointermove', pointAt(70).x, pointAt(70).y)) })
    await act(async () => { blurDial.dispatchEvent(pointerEvent('pointermove', pointAt(120).x, pointAt(120).y)) })
    await act(async () => { blurDial.dispatchEvent(pointerEvent('pointerup', pointAt(120).x, pointAt(120).y)) })
    expect(editor.state.doc.nodes[shape.id].effects[1].motionAngle).toBe(120)
    await act(async () => { editor.undo() })
    expect(editor.state.doc.nodes[shape.id].effects[1].motionAngle).toBe(30)
    expect(editor.canUndo).toBe(false)

    await act(async () => { blurDial.dispatchEvent(pointerEvent('pointerdown', pointAt(60).x, pointAt(60).y)) })
    await act(async () => { blurDial.dispatchEvent(pointerEvent('pointermove', pointAt(160).x, pointAt(160).y)) })
    expect(editor.state.doc.nodes[shape.id].effects[1].motionAngle).toBe(160)
    await act(async () => { window.dispatchEvent(keyEvent('Escape')) })
    expect(editor.state.doc.nodes[shape.id].effects[1].motionAngle).toBe(30)
    expect(editor.canUndo).toBe(false)
    expect(mount.querySelector('.blur-settings-popover')?.hasAttribute('hidden')).toBe(false)

    // PaintEditor AngleDial: 1 undo for drag
    const paintDial = dials[0]
    await act(async () => { paintDial.dispatchEvent(pointerEvent('pointerdown', pointAt(60).x, pointAt(60).y)) })
    await act(async () => { paintDial.dispatchEvent(pointerEvent('pointermove', pointAt(135).x, pointAt(135).y)) })
    await act(async () => { paintDial.dispatchEvent(pointerEvent('pointerup', pointAt(135).x, pointAt(135).y)) })
    expect(editor.state.doc.nodes[shape.id].fills[0].angle).toBe(135)
    await act(async () => { editor.undo() })
    expect(editor.state.doc.nodes[shape.id].fills[0].angle).toBe(45)
    expect(editor.canUndo).toBe(false)
  })
})
