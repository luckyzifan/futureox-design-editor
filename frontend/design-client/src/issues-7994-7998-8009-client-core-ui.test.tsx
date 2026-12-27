// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { emptySystem } from './design-system'
import type { SketchSessionBridge, SketchSessionStatus } from './desktop'
import { Editor } from './engine'
import { translate } from './geometry'
import {
  groupDragFits,
  groupDragPreviewPlan,
  mountGroupDragPreview,
  reclaimGroupDragLayer,
  uniformCropColor,
  type GroupDragEntry,
  type GroupDragLayer,
} from './group-drag-preview'
import { useFloatingPanelOffset } from './floating-panel-position'
import { interfacePreference } from './interface-preference'
import { blank, defaultLayout, effect, node, paint, stroke, uid, type DesignDocument, type DesignNode } from './model'
import {
  buildPrintableHtmlDocument,
  collectPrintableSheets,
  DEFAULT_PAGE_SETUP,
  runWebPrintFallback,
  type PageSetupConfig,
  type RenderedPrintSheet,
} from './print-setup'
import {
  pruneDisappearedComponentProperties,
  pruneInvalidBindingsForTargetNode,
  pruneRemovedComponentPropertyReferences,
  stripSwapSizeBindings,
} from './component-binding-hygiene'
import { insertInstance, swapInstance } from './components'
import { RotationAngleField } from './inspector-live-controls'
import { VariantPropertyButton } from './SketchVariantProperty'
import { SketchVariableColorInput } from './SketchVariableColorInput'
import { SketchEditDialog } from './SketchEditDialog'
import { createSvgStylesheet, parseSvgStylesheet, svgPresentation, svgRootPresentation } from './svg-presentation'
import { setRuntimeErrorLocale } from './runtime-error-i18n'
import { useProfessionalDialogText } from './professional-dialog-messages'
import { installTestGlobals } from './test-dom'

vi.mock('./professional-dialog-messages', async importOriginal => {
  const actual = await importOriginal<typeof import('./professional-dialog-messages')>()
  return {
    ...actual,
    useProfessionalDialogText: vi.fn(() => actual.useProfessionalDialogText()),
  }
})

const mockedUseProfessionalDialogText = vi.mocked(useProfessionalDialogText)

const cleanups: Array<() => void | Promise<void>> = []
const editors: Editor[] = []
const originalRect = HTMLElement.prototype.getBoundingClientRect

function trackEditor(doc: DesignDocument): Editor {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

function mount(element: React.ReactNode): { root: Root; host: HTMLDivElement } {
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  act(() => root.render(element))
  cleanups.push(async () => {
    await act(async () => root.unmount())
    host.remove()
  })
  return { root, host }
}

function setInputValue(input: HTMLInputElement, value: string) {
  act(() => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
    setter?.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

function setViewport(width: number, height: number) {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: width })
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: height })
}

function makeDomRect(left: number, top: number, width: number, height: number): DOMRect {
  return {
    left,
    top,
    right: left + width,
    bottom: top + height,
    width,
    height,
    x: left,
    y: top,
    toJSON: () => ({}),
  } as DOMRect
}

function worldEntry(
  id: string,
  parent: string,
  bounds: { x: number; y: number; width: number; height: number },
  ancestors: string[] = [],
  matrix: GroupDragEntry['matrix'] = [1, 0, 0, 1, bounds.x, bounds.y],
): GroupDragEntry {
  return { id, parent, bounds, ancestors, matrix }
}

beforeEach(async () => {
  installTestGlobals({ IS_REACT_ACT_ENVIRONMENT: true })
  const actual = await vi.importActual<typeof import('./professional-dialog-messages')>('./professional-dialog-messages')
  mockedUseProfessionalDialogText.mockImplementation(() => actual.useProfessionalDialogText())
  document.body.replaceChildren()
  document.documentElement.removeAttribute('data-printing-sheets')
  document.documentElement.removeAttribute('data-interface-scale')
  document.documentElement.style.removeProperty('--workspace-ui-scale')
  localStorage.clear()
  interfacePreference.reset()
  setRuntimeErrorLocale('zh-CN')
  setViewport(1024, 768)
})

afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn()
  for (const editor of editors.splice(0)) editor.dispose()
  document.body.replaceChildren()
  document.documentElement.removeAttribute('data-printing-sheets')
  localStorage.clear()
  interfacePreference.reset()
  setRuntimeErrorLocale('zh-CN')
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

// ============================================================================
// Issue #7994 — group-drag-preview.ts
// ============================================================================
describe('#7994 group-drag-preview regressions', () => {
  test('7994.1 reclaimGroupDragLayer blocks active GroupDragLayer instead of returning none', () => {
    const view = { x: 0, y: 0, zoom: 1 }
    const drop = vi.fn()
    const reclaim = vi.fn()
    const activeGroup: GroupDragLayer = {
      group: true,
      plan: { sprites: [{ box: { x: 10, y: 10, width: 40, height: 20 }, clip: null }], stationary: [] },
      ids: ['g1'],
      view,
      holding: false,
      canPlace: () => true,
      place: () => {},
      reconceal: () => {},
      holdForCommit: () => {},
      reclaim,
      waitFor: () => {},
      releaseIfPresented: () => {},
      destroy: () => {},
    }

    expect(reclaimGroupDragLayer(activeGroup, ['g1'], view, translate(10, 0), 2, drop)).toBe('blocked')
    expect(drop).not.toHaveBeenCalled()
    expect(reclaim).not.toHaveBeenCalled()

    // Negative control: holding GroupDragLayer with matching ids/view reclaims cleanly.
    const holdingGroup: GroupDragLayer = { ...activeGroup, holding: true }
    expect(reclaimGroupDragLayer(holdingGroup, ['g1'], view, translate(10, 0), 2, drop)).toBe('reclaimed')
    expect(reclaim).toHaveBeenCalledTimes(1)
    expect(drop).not.toHaveBeenCalled()

    // Holding GroupDragLayer with different selection drops and blocks.
    expect(reclaimGroupDragLayer(holdingGroup, ['g2'], view, translate(10, 0), 2, drop)).toBe('blocked')
    expect(drop).toHaveBeenCalledTimes(1)
  })

  test('7994.2 reclaimed mountGroupDragPreview translates frame titles by cumulative effective delta', () => {
    const host = document.createElement('div')
    host.innerHTML = [
      '<div class="kernel-presentation" data-presentation-ready="true"><canvas></canvas></div>',
      '<svg><g data-frame-title-owner="frame-1"></g></svg>',
    ].join('')
    document.body.append(host)
    cleanups.push(() => host.remove())

    const context = {
      setTransform() {},
      scale() {},
      drawImage() {},
      clearRect() {},
      fillRect() {},
      getImageData: (_x: number, _y: number, width: number, height: number) => ({
        data: new Uint8ClampedArray(width * height * 4).fill(255),
        width,
        height,
        colorSpace: 'srgb' as const,
      }),
    }
    const getContext = ((kind: string) => (kind === '2d' ? context : null)) as unknown as HTMLCanvasElement['getContext']
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(getContext)
    vi.spyOn(host, 'getBoundingClientRect').mockReturnValue(makeDomRect(0, 0, 400, 400))

    const layer = mountGroupDragPreview(host, {
      plan: { sprites: [{ box: { x: 20, y: 20, width: 80, height: 60 }, clip: null }], stationary: [] },
      view: { x: 0, y: 0, zoom: 1 },
      corners: [
        { x: 20, y: 20 },
        { x: 100, y: 20 },
        { x: 100, y: 80 },
        { x: 20, y: 80 },
      ],
      ids: ['frame-1'],
      drawSelection: true,
    })
    expect(layer).not.toBeNull()
    const sprite = host.querySelector<HTMLCanvasElement>('[data-testid="group-drag-preview"] canvas')!
    const titleOwner = host.querySelector<SVGElement>('[data-frame-title-owner="frame-1"]')!

    // First drag: (40, 20)
    layer!.place(translate(40, 20), { x: 0, y: 0 })
    expect(sprite.style.transform).toBe('translate(40px, 20px)')
    expect(titleOwner.style.transform).toBe('translate(40px,20px)')

    // Reclaim before commit lands, then drag another (15, 10) -> cumulative (55, 30)
    layer!.holdForCommit()
    expect(titleOwner.style.transform).toBe('')
    layer!.reclaim?.()
    layer!.place(translate(15, 10), { x: 0, y: 0 })
    expect(sprite.style.transform).toBe('translate(55px, 30px)')
    expect(titleOwner.style.transform).toBe('translate(55px,30px)')
    layer!.destroy()
  })

  test('7994.3 groupDragFits rejects negative/NaN margins, non-finite deltas, and non-translation matrices', () => {
    const plan = {
      sprites: [{ box: { x: 0, y: 0, width: 100, height: 100 }, clip: null }],
      stationary: [{ x: 120, y: 0, width: 50, height: 100 }],
    }
    // Negative control: normal safe & colliding pure translations
    expect(groupDragFits(plan, translate(5, 0), 2)).toBe(true)
    expect(groupDragFits(plan, translate(25, 0), 2)).toBe(false)

    // Invalid margins and matrices fail closed
    expect(groupDragFits(plan, translate(25, 0), -60)).toBe(false)
    expect(groupDragFits(plan, translate(0, 0), -1)).toBe(false)
    expect(groupDragFits(plan, translate(0, 0), Number.NaN)).toBe(false)
    expect(groupDragFits(plan, translate(0, 0), Number.POSITIVE_INFINITY)).toBe(false)
    expect(groupDragFits(plan, [1, 0, 0, 1, Number.NaN, 0], 2)).toBe(false)
    expect(groupDragFits(plan, [2, 0, 0, 2, 0, 0], 2)).toBe(false)
    expect(groupDragFits(plan, [0, 1, -1, 0, 0, 0], 2)).toBe(false)
  })

  test('7994.4 paintPad uses maximumStrokeWidth/miter/markers, geometryIsLocal blocks special geometry, uniformCropColor guards bounds', () => {
    const doc = blank('7994 paintPad')
    const pageId = doc.pages[0].id
    const group = node('group', 200, 200, 60, 40)
    const vec = node('vector', 0, 0, 60, 40)
    vec.strokes = [{
      ...stroke('#111827', 10),
      join: 'miter',
      miterLimit: 10,
      endMarker: 'arrow',
      widthProfile: [
        { position: 0, left: 1, right: 1 },
        { position: 0.5, left: 4, right: 4 },
        { position: 1, left: 1, right: 1 },
      ],
    }]
    group.children = [vec.id]
    doc.nodes = { [group.id]: group, [vec.id]: vec }
    doc.pages[0].children = [group.id]
    const entries = [
      worldEntry(group.id, pageId, { x: 200, y: 200, width: 60, height: 40 }),
      worldEntry(vec.id, group.id, { x: 200, y: 200, width: 60, height: 40 }, [group.id]),
    ]
    const plan = groupDragPreviewPlan(doc, pageId, [group.id], entries)
    expect(plan).not.toBeNull()
    // Base width 60 + 2 * pad where pad >= 40 * 6 = 240 -> width >= 540 (far above old 60 + 80 = 140)
    expect(plan!.sprites[0].box.width).toBeGreaterThanOrEqual(60 + 320)

    // geometryIsLocal rejects textPath, dynamicStroke, vectorBrush, pathOffset, codeLayer
    const specialCases: Array<(target: DesignNode) => void> = [
      n => {
        n.textPath = {
          network: {
            vertices: [{ id: 'v1', x: 0, y: 0 }, { id: 'v2', x: 50, y: 0 }],
            edges: [{ id: 'e1', from: 'v1', to: 'v2' }],
            fillRule: 'nonzero',
          },
          offset: 0,
          normal: 0,
          reverse: false,
        }
      },
      n => { n.dynamicStroke = { frequency: 2, wiggle: 45, smoothen: 0.5 } },
      n => { n.vectorBrush = { source: 'builtin' } as unknown as DesignNode['vectorBrush'] },
      n => { n.pathOffset = 12 },
      n => { n.codeLayer = { kind: 'html', code: '<div>hi</div>' } as unknown as DesignNode['codeLayer'] },
    ]
    for (const mutate of specialCases) {
      const d = blank('Special geometry')
      const pid = d.pages[0].id
      const g = node('group', 50, 50, 60, 40)
      const c = node('vector', 0, 0, 60, 40)
      mutate(c)
      g.children = [c.id]
      d.nodes = { [g.id]: g, [c.id]: c }
      d.pages[0].children = [g.id]
      const list = [
        worldEntry(g.id, pid, { x: 50, y: 50, width: 60, height: 40 }),
        worldEntry(c.id, g.id, { x: 50, y: 50, width: 60, height: 40 }, [g.id]),
      ]
      expect(groupDragPreviewPlan(d, pid, [g.id], list)).toBeNull()
    }

    // uniformCropColor fail-closed on x < 1, y < 1, width <= 0, height <= 0
    const getImageData = vi.fn((_x: number, _y: number, width: number, height: number) => ({
      data: new Uint8ClampedArray(width * height * 4).fill(255),
      width,
      height,
      colorSpace: 'srgb' as const,
    }))
    const ctx = { getImageData }
    expect(uniformCropColor(ctx, { x: 0, y: 0, width: 10, height: 10 })).toBeUndefined()
    expect(uniformCropColor(ctx, { x: 5, y: 0, width: 10, height: 10 })).toBeUndefined()
    expect(uniformCropColor(ctx, { x: 5, y: 5, width: 0, height: 10 })).toBeUndefined()
    expect(uniformCropColor(ctx, { x: 5, y: 5, width: 10, height: -2 })).toBeUndefined()
    expect(uniformCropColor(ctx, { x: Number.NaN, y: 5, width: 10, height: 10 })).toBeUndefined()
    expect(getImageData).not.toHaveBeenCalled()
    expect(uniformCropColor(ctx, { x: 1, y: 1, width: 10, height: 10 })).toEqual(new Uint8ClampedArray([255, 255, 255, 255]))
  })
})

// ============================================================================
// Issue #7995 — floating-panel-position.ts
// ============================================================================
describe('#7995 floating-panel-position regressions', () => {
  function styleOffset(element: HTMLElement) {
    const match = /translate\(([-0-9.eE]+)px,\s*([-0-9.eE]+)px\)/.exec(element.style.transform)
    return match ? { x: Number(match[1]), y: Number(match[2]) } : { x: 0, y: 0 }
  }

  function mockPanelGeometry(geom: { baseLeft: number; baseTop: number; width: number; height: number }) {
    return vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.dataset.testid === 'fp-panel') {
        const current = styleOffset(this)
        return makeDomRect(geom.baseLeft + current.x, geom.baseTop + current.y, geom.width, geom.height)
      }
      if (this.tagName === 'HEADER') return makeDomRect(0, 0, geom.width, 32)
      return originalRect.call(this)
    })
  }

  function firePointer(
    target: EventTarget,
    type: string,
    init: { pointerId?: number; x?: number; y?: number; button?: number; isPrimary?: boolean } = {},
  ) {
    const event = new Event(type, { bubbles: true, cancelable: true })
    Object.assign(event, {
      pointerId: init.pointerId ?? 1,
      clientX: init.x ?? 0,
      clientY: init.y ?? 0,
      button: init.button ?? 0,
      isPrimary: init.isPrimary ?? true,
    })
    target.dispatchEvent(event)
    return event
  }

  function PanelHarness({ storageKey }: { storageKey: string }) {
    const { offset, dragHandleProps } = useFloatingPanelOffset(storageKey)
    return (
      <section
        data-testid="fp-panel"
        role="dialog"
        style={{ transform: `translate(${offset.x}px, ${offset.y}px)` }}
      >
        <header {...dragHandleProps}>
          <button type="button" data-testid="hdr-button">Close</button>
          <div role="tab" data-testid="hdr-tab"><span>Variables</span></div>
          <div role="button" data-testid="hdr-role-btn">Action</div>
          <div role="switch" data-testid="hdr-switch">Toggle</div>
          <div role="slider" data-testid="hdr-slider">Slide</div>
          <div role="combobox" data-testid="hdr-combo">Pick</div>
          <label data-testid="hdr-label">Title</label>
          <div contentEditable suppressContentEditableWarning data-testid="hdr-editable">Edit</div>
        </header>
        <output data-testid="fp-offset" data-x={offset.x} data-y={offset.y} />
      </section>
    )
  }

  function readOutput() {
    const out = document.querySelector<HTMLElement>('[data-testid="fp-offset"]')!
    return { x: Number(out.dataset.x), y: Number(out.dataset.y) }
  }

  test('7995.1 dynamic storage key switch reloads new key offset without overwriting new key localStorage', () => {
    setViewport(1024, 768)
    mockPanelGeometry({ baseLeft: 300, baseTop: 200, width: 240, height: 180 })
    localStorage.setItem('panel.a', JSON.stringify({ x: 120, y: 80 }))
    localStorage.setItem('panel.b', JSON.stringify({ x: -60, y: 40 }))

    const { root } = mount(<PanelHarness storageKey="panel.a" />)
    expect(readOutput()).toEqual({ x: 120, y: 80 })

    act(() => root.render(<PanelHarness storageKey="panel.b" />))
    expect(readOutput()).toEqual({ x: -60, y: 40 })
    expect(JSON.parse(localStorage.getItem('panel.b') ?? '{}')).toEqual({ x: -60, y: 40 })
    expect(JSON.parse(localStorage.getItem('panel.a') ?? '{}')).toEqual({ x: 120, y: 80 })

    // Switching to an unsaved key resets to (0, 0) without polluting localStorage.
    act(() => root.render(<PanelHarness storageKey="panel.unsaved" />))
    expect(readOutput()).toEqual({ x: 0, y: 0 })
    expect(localStorage.getItem('panel.unsaved')).toBeNull()
  })

  test('7995.2 ARIA controls, label, and contenteditable inside header are not hijacked as panel drags', () => {
    setViewport(1024, 768)
    mockPanelGeometry({ baseLeft: 200, baseTop: 150, width: 240, height: 180 })
    mount(<PanelHarness storageKey="panel.aria" />)
    const header = document.querySelector<HTMLElement>('[data-testid="fp-panel"] header')!

    const interactiveSelectors = [
      '[data-testid="hdr-button"]',
      '[data-testid="hdr-tab"]',
      '[data-testid="hdr-tab"] span',
      '[data-testid="hdr-role-btn"]',
      '[data-testid="hdr-switch"]',
      '[data-testid="hdr-slider"]',
      '[data-testid="hdr-combo"]',
      '[data-testid="hdr-label"]',
      '[data-testid="hdr-editable"]',
    ]
    for (const sel of interactiveSelectors) {
      const target = document.querySelector<HTMLElement>(sel)!
      let event!: Event
      act(() => { event = firePointer(target, 'pointerdown', { pointerId: 1, x: 220, y: 160 }) })
      expect(event.defaultPrevented, sel).toBe(false)
      expect(header.getAttribute('data-dragging'), sel).toBeNull()
    }

    // Dragging the header background still works.
    act(() => { firePointer(header, 'pointerdown', { pointerId: 2, x: 220, y: 160 }) })
    expect(header.getAttribute('data-dragging')).toBe('true')
    act(() => { firePointer(window, 'pointerup', { pointerId: 2, x: 220, y: 160 }) })
    expect(header.getAttribute('data-dragging')).toBeNull()
  })

  test('7995.3 modified Escape chords do not cancel drag or swallow host shortcuts, plain Escape cancels', () => {
    setViewport(1024, 768)
    mockPanelGeometry({ baseLeft: 200, baseTop: 150, width: 240, height: 180 })
    mount(<PanelHarness storageKey="panel.esc" />)
    const header = document.querySelector<HTMLElement>('[data-testid="fp-panel"] header')!

    act(() => { firePointer(header, 'pointerdown', { pointerId: 1, x: 220, y: 160 }) })
    act(() => { firePointer(window, 'pointermove', { pointerId: 1, x: 280, y: 200 }) })
    expect(readOutput()).toEqual({ x: 60, y: 40 })

    for (const mod of ['metaKey', 'ctrlKey', 'altKey', 'shiftKey'] as const) {
      const ev = new KeyboardEvent('keydown', { key: 'Escape', [mod]: true, bubbles: true, cancelable: true })
      act(() => { window.dispatchEvent(ev) })
      expect(ev.defaultPrevented, mod).toBe(false)
      expect(header.getAttribute('data-dragging'), mod).toBe('true')
      expect(readOutput()).toEqual({ x: 60, y: 40 })
    }

    const plainEsc = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
    act(() => { window.dispatchEvent(plainEsc) })
    expect(plainEsc.defaultPrevented).toBe(true)
    expect(header.getAttribute('data-dragging')).toBeNull()
    expect(readOutput()).toEqual({ x: 0, y: 0 })
  })

  test('7995.4 right-click/secondary touch do not stop drag, pointercancel reverts to origin, resize re-measures geometry', () => {
    setViewport(800, 600)
    const geom = { baseLeft: 100, baseTop: 100, width: 280, height: 200 }
    mockPanelGeometry(geom)
    const key = 'panel.pointer-guards'
    localStorage.setItem(key, JSON.stringify({ x: 50, y: 20 }))
    mount(<PanelHarness storageKey={key} />)
    const header = document.querySelector<HTMLElement>('[data-testid="fp-panel"] header')!

    // Start drag from (50, 20) -> move to (120, 60)
    act(() => { firePointer(header, 'pointerdown', { pointerId: 1, x: 100, y: 100 }) })
    act(() => { firePointer(window, 'pointermove', { pointerId: 1, x: 170, y: 140 }) })
    expect(readOutput()).toEqual({ x: 120, y: 60 })

    // Right-click (button 2) and secondary touch (isPrimary: false) must NOT end drag or persist mid-drag offset.
    act(() => { firePointer(header, 'pointerdown', { pointerId: 2, x: 170, y: 140, button: 2 }) })
    act(() => { firePointer(header, 'pointerdown', { pointerId: 3, x: 170, y: 140, button: 0, isPrimary: false }) })
    expect(header.getAttribute('data-dragging')).toBe('true')
    expect(JSON.parse(localStorage.getItem(key) ?? '{}')).toEqual({ x: 50, y: 20 })

    // pointercancel reverts to origin (50, 20) and does NOT persist half-dragged offset.
    act(() => { firePointer(window, 'pointercancel', { pointerId: 1 }) })
    expect(header.getAttribute('data-dragging')).toBeNull()
    expect(readOutput()).toEqual({ x: 50, y: 20 })
    expect(JSON.parse(localStorage.getItem(key) ?? '{}')).toEqual({ x: 50, y: 20 })

    // Resize during drag re-measures updated panel geometry (wider panel + smaller viewport) and clamps.
    act(() => { firePointer(header, 'pointerdown', { pointerId: 4, x: 100, y: 100 }) })
    act(() => { firePointer(window, 'pointermove', { pointerId: 4, x: 170, y: 140 }) })
    expect(readOutput()).toEqual({ x: 120, y: 60 })
    geom.width = 360
    setViewport(500, 400)
    act(() => { window.dispatchEvent(new Event('resize')) })
    // maxLeft = 500 - 8 - 360 = 132 -> offset.x <= 132 - 100 = 32
    expect(readOutput().x).toBeLessThanOrEqual(32)
    act(() => { firePointer(window, 'pointermove', { pointerId: 4, x: 900, y: 900 }) })
    expect(readOutput().x).toBe(32)
    act(() => { firePointer(window, 'pointerup', { pointerId: 4, x: 900, y: 900 }) })
    expect(header.getAttribute('data-dragging')).toBeNull()
  })
})

// ============================================================================
// Issue #7996 — svg-presentation.ts
// ============================================================================
describe('#7996 svg-presentation regressions', () => {
  test('7996.1 accepts quoted local url("#id") and url(\'#id\') while rejecting external/malformed URLs', () => {
    const sheet = parseSvgStylesheet(`
      .grad { fill: url("#grad-1"); stroke: url('#grad-2'); }
      .fx { clip-path: url("#clip-1"); mask: url('#mask-1'); filter: url("#blur-1"); marker-end: url('#arrow-1'); }
      .unquoted { clip-path: url(#clip-2); }
    `)
    expect(sheet.rules).toHaveLength(3)
    expect(sheet.rules[0].declarations.fill).toBe('url("#grad-1")')
    expect(sheet.rules[0].declarations.stroke).toBe("url('#grad-2')")
    expect(sheet.rules[1].declarations['clip-path']).toBe('url("#clip-1")')
    expect(sheet.rules[1].declarations.mask).toBe("url('#mask-1')")
    expect(sheet.rules[1].declarations.filter).toBe('url("#blur-1")')

    for (const bad of [
      '.ext1 { fill: url("https://evil.invalid/a.svg#g"); }',
      ".ext2 { stroke: url('http://evil.invalid/b.svg#g'); }",
      '.ext3 { fill: url(https://evil.invalid/c.svg); }',
      '.ext4 { clip-path: url("https://evil.invalid/clip#c"); }',
      '.badquote { fill: url("#grad-1\'); }',
      '.emptyfrag { fill: url("#"); }',
    ]) {
      expect(() => parseSvgStylesheet(bad), bad).toThrow(/SVG style/)
    }
  })

  test('7996.2 svgPresentation strips inline CSS comments and !important, and resolves display/mix-blend-mode inherit', () => {
    const parentEl = {
      getAttribute: (name: string) => (name === 'style' ? 'display: block; mix-blend-mode: multiply' : null),
    }
    const childEl = {
      parentElement: parentEl,
      getAttribute: (name: string) =>
        name === 'style'
          ? '/* primary fill */ fill: #ff0000; stroke: #00ff00 !important; font-family: "A; /* keep */ B"; display: inherit; mix-blend-mode: inherit;'
          : null,
    }
    const pres = svgPresentation(childEl, { fill: '#000000' })
    expect(pres.style.fill).toBe('#ff0000')
    expect(pres.style.stroke).toBe('#00ff00')
    expect(pres.style['font-family']).toBe('"A; /* keep */ B"')
    expect(pres.display).toBe('block')
    expect(pres.mixBlendMode).toBe('multiply')

    // Without parent display/mix-blend-mode, inherit must NOT leak literal 'inherit'.
    const orphanEl = {
      getAttribute: (name: string) => (name === 'style' ? 'display: inherit; mix-blend-mode: inherit;' : null),
    }
    const orphanPres = svgPresentation(orphanEl, { fill: '#000000' })
    expect(orphanPres.display).toBe('')
    expect(orphanPres.mixBlendMode).toBe('')
  })

  test('7996.3 enforces MAX_SVG_STYLE_RULES per selector across comma lists and UTF-8 byte limit', () => {
    const selectors = Array.from({ length: 2500 }, (_, i) => `.c${i}`).join(', ')
    const target = createSvgStylesheet()
    expect(() => parseSvgStylesheet(`${selectors} { fill: #2563eb; }`, target)).toThrow(/2048/)
    expect(target.rules).toHaveLength(0)
    expect(target.totalRules).toBe(0)
    expect(target.totalBytes).toBe(0)

    // Multi-byte UTF-8 comment exceeding 256 KiB despite < 256K UTF-16 code units:
    // 100,000 CJK chars = 100,000 UTF-16 code units, 300,000 UTF-8 bytes > 262,144.
    const multibyteCss = `/* ${'中'.repeat(100_000)} */ .a { fill: #000000; }`
    expect(multibyteCss.length).toBeLessThan(256 * 1024)
    expect(() => parseSvgStylesheet(multibyteCss)).toThrow(/256 KiB/)
  })

  test('7996.4 parseSvgStylesheet is atomic on failure and localizes errors without Illustrator-only Chinese text', () => {
    const target = createSvgStylesheet()
    parseSvgStylesheet('.existing { fill: #111111; }', target)
    const bytesBefore = target.totalBytes
    const rulesBefore = target.totalRules
    const countBefore = target.rules.length
    const hints = new Set<string>()

    expect(() =>
      parseSvgStylesheet('.leaked { shape-rendering: crispEdges; fill: #222222; } .bad { unknown-prop: 1; }', target, hints),
    ).toThrow(/SVG style/)
    expect(target.totalBytes).toBe(bytesBefore)
    expect(target.totalRules).toBe(rulesBefore)
    expect(target.rules).toHaveLength(countBefore)
    expect(target.byClass.has('leaked')).toBe(false)
    expect(hints.size).toBe(0)

    setRuntimeErrorLocale('en')
    let enError = ''
    try {
      parseSvgStylesheet('.bad { unknown-prop: 1; }')
    } catch (error) {
      enError = error instanceof Error ? error.message : String(error)
    }
    expect(enError).toContain('SVG style property unknown-prop')
    expect(enError).toContain('presentation attributes')
    expect(enError).not.toContain('Illustrator')
    expect(enError).not.toMatch(/[\u4e00-\u9fff]/)

    let rootEnError = ''
    try {
      svgRootPresentation({ getAttribute: name => (name === 'transform' ? 'translate(1 2)' : null) })
    } catch (error) {
      rootEnError = error instanceof Error ? error.message : String(error)
    }
    expect(rootEnError).toContain('SVG root element transform')
    expect(rootEnError).not.toMatch(/[\u4e00-\u9fff]/)
  })
})

// ============================================================================
// Issue #7997 — print-setup.ts
// ============================================================================
describe('#7997 print-setup regressions', () => {
  test('7997.1 buildPrintableHtmlDocument rejects unsafe dataUrl injection and normalizes NaN page setup', () => {
    const baseSheet: RenderedPrintSheet = {
      id: 's1',
      title: '<b>Safe</b>',
      pageName: 'Page 1',
      dataUrl: 'data:image/png;base64,iVBORw0KGgo=',
      width: 96,
      height: 96,
    }
    const injected: RenderedPrintSheet = {
      ...baseSheet,
      dataUrl: '" /><style>body{display:none}</style><img src="http://127.0.0.1/leak',
    }
    expect(() => buildPrintableHtmlDocument([injected], DEFAULT_PAGE_SETUP, 'Doc')).toThrow(/image source/i)
    expect(() => buildPrintableHtmlDocument([{ ...baseSheet, dataUrl: 'javascript:alert(1)' }], DEFAULT_PAGE_SETUP, 'Doc')).toThrow()
    expect(() => buildPrintableHtmlDocument([{ ...baseSheet, dataUrl: 'http://127.0.0.1/x.png' }], DEFAULT_PAGE_SETUP, 'Doc')).toThrow()
    expect(() => buildPrintableHtmlDocument([{ ...baseSheet, dataUrl: 'data:text/html;base64,PHNjcmlwdD4=' }], DEFAULT_PAGE_SETUP, 'Doc')).toThrow()

    const badSetup: PageSetupConfig = {
      ...DEFAULT_PAGE_SETUP,
      paperSize: 'custom',
      customWidthMm: Number.NaN,
      customHeightMm: Number.POSITIVE_INFINITY,
    }
    const html = buildPrintableHtmlDocument([baseSheet], badSetup, '<script>x</script>')
    expect(html).not.toContain('NaN')
    expect(html).not.toContain('Infinity')
    expect(html).toContain('@page { size: 210mm 297mm;')
    expect(html).toContain('&lt;script&gt;x&lt;/script&gt;')
    expect(html).toContain('data:image/png;base64,iVBORw0KGgo=')
  })

  test('7997.2 runWebPrintFallback uses physical mm for custom scale and cleans up portal on window.print throw', () => {
    const origUa = navigator.userAgent
    Object.defineProperty(navigator, 'userAgent', {
      configurable: true,
      value: 'Mozilla/5.0 (Macintosh) AppleWebKit/537.36 Chrome/125.0.0.0 Electron/31.0.0',
    })
    cleanups.push(() => {
      Object.defineProperty(navigator, 'userAgent', { configurable: true, value: origUa })
    })

    const sheet: RenderedPrintSheet = {
      id: 'icon',
      title: '1-inch icon',
      pageName: 'Page 1',
      dataUrl: 'data:image/png;base64,iVBORw0KGgo=',
      width: 96,
      height: 96,
      scale: 1,
    }
    const printSpy = vi.spyOn(window, 'print').mockImplementation(() => {})

    const cleanup100 = runWebPrintFallback([sheet], {
      ...DEFAULT_PAGE_SETUP,
      scaleMode: 'custom',
      scalePercent: 100,
    })
    const img100 = document.querySelector<HTMLImageElement>('[data-print-portal="true"] img')!
    expect(img100.style.width).toBe('25.4mm')
    expect(img100.style.height).toBe('25.4mm')
    cleanup100()

    const cleanup50 = runWebPrintFallback([sheet], {
      ...DEFAULT_PAGE_SETUP,
      scaleMode: 'custom',
      scalePercent: 50,
    })
    const img50 = document.querySelector<HTMLImageElement>('[data-print-portal="true"] img')!
    expect(img50.style.width).toBe('12.7mm')
    expect(img50.style.height).toBe('12.7mm')
    cleanup50()

    // Throwing window.print under non-jsdom UA must clean up portal, root attribute, and afterprint listener.
    const removeSpy = vi.spyOn(window, 'removeEventListener')
    printSpy.mockImplementation(() => { throw new Error('print unavailable') })
    expect(() => runWebPrintFallback([sheet], DEFAULT_PAGE_SETUP)).toThrow('print unavailable')
    expect(document.querySelector('[data-print-portal="true"]')).toBeNull()
    expect(document.documentElement.hasAttribute('data-printing-sheets')).toBe(false)
    expect(removeSpy.mock.calls.some(call => call[0] === 'afterprint')).toBe(true)
  })

  test('7997.3 collectPrintableSheets fails closed on unknown pageId, hidden ancestors, protected nodes, and empty pages', () => {
    const doc = blank('Print sheet filter')
    const mainPage = doc.pages[0]
    const emptyPage = { id: uid(), name: 'Empty Page', children: [] as string[], background: '#ffffff' }
    const hiddenOnlyPage = { id: uid(), name: 'Hidden Only Page', children: [] as string[], background: '#ffffff' }
    const libPage = { id: uid(), name: 'Library Page', children: [] as string[], background: '#ffffff' }
    doc.pages = [mainPage, emptyPage, hiddenOnlyPage, libPage]

    const visibleRect = node('rectangle', 10, 20, 120, 80)
    visibleRect.name = 'VisibleCard'

    const hiddenGroup = node('group', 200, 20, 100, 60)
    hiddenGroup.visible = false
    const visibleChildInHidden = node('rectangle', 5, 5, 40, 30)
    visibleChildInHidden.visible = true
    hiddenGroup.children = [visibleChildInHidden.id]

    const hiddenPageChild = node('rectangle', 0, 0, 50, 50)
    hiddenPageChild.visible = false

    const libRect = node('rectangle', 0, 0, 80, 40)

    doc.nodes = {
      [visibleRect.id]: visibleRect,
      [hiddenGroup.id]: hiddenGroup,
      [visibleChildInHidden.id]: visibleChildInHidden,
      [hiddenPageChild.id]: hiddenPageChild,
      [libRect.id]: libRect,
    }
    mainPage.children = [visibleRect.id, hiddenGroup.id]
    hiddenOnlyPage.children = [hiddenPageChild.id]
    libPage.children = [libRect.id]
    doc.designSystem = {
      ...emptySystem(),
      libraries: {
        ext: {
          name: 'External',
          version: 1,
          digest: 'd',
          pageId: libPage.id,
          componentIds: [libRect.id],
          nodeMap: { [libRect.id]: libRect.id },
        },
      },
    }

    // Unknown pageId -> []
    expect(collectPrintableSheets(doc, 'non-existent-page-id', [], 'current-page')).toEqual([])
    expect(collectPrintableSheets(doc, 'non-existent-page-id', [visibleRect.id], 'selection')).toEqual([])

    // Selection filters out visible child under hidden parent & protected library node.
    expect(collectPrintableSheets(doc, mainPage.id, [visibleChildInHidden.id], 'selection')).toEqual([])
    expect(collectPrintableSheets(doc, mainPage.id, [libRect.id], 'selection')).toEqual([])
    const validSel = collectPrintableSheets(doc, mainPage.id, [visibleRect.id, visibleChildInHidden.id], 'selection')
    expect(validSel).toHaveLength(1)
    expect(validSel[0].id).toBe(`selection:${visibleRect.id}`)

    // Empty page & hidden-only page -> []
    expect(collectPrintableSheets(doc, emptyPage.id, [], 'current-page')).toEqual([])
    expect(collectPrintableSheets(doc, hiddenOnlyPage.id, [], 'current-page')).toEqual([])
    expect(collectPrintableSheets(doc, libPage.id, [], 'current-page')).toEqual([])

    // Non-empty page reports real content box dimensions instead of fake 1x1.
    const pageSheets = collectPrintableSheets(doc, mainPage.id, [], 'current-page')
    expect(pageSheets).toHaveLength(1)
    expect(pageSheets[0].width).toBeCloseTo(120, 3)
    expect(pageSheets[0].height).toBeCloseTo(80, 3)
  })
})

// ============================================================================
// Issue #7998 — component-binding-hygiene.ts
// ============================================================================
describe('#7998 component-binding-hygiene regressions', () => {
  test('7998.1 & 7998.2 pruneInvalidBindingsForTargetNode prunes solid stops, layout.mode=none, non-shadow effects, and invalid corner targets', () => {
    const solidRect = node('rectangle', 0, 0, 100, 60)
    solidRect.fills = [paint('#2563eb')]
    solidRect.strokes = [stroke('#111827', 2)]
    solidRect.layout = { ...defaultLayout(), mode: 'none' }
    solidRect.effects = [effect('blur')]

    const resSolid = pruneInvalidBindingsForTargetNode(
      {
        'fills.0.color': 'v_fill',
        'fills.0.stops.0.color': 'v_stop0',
        'strokes.0.paint.color': 'v_stroke',
        'strokes.0.paint.stops.1.color': 'v_sstop1',
        'layout.gap': 'v_gap',
        'layout.padding.0': 'v_pad',
        'effects.0.radius': 'v_blur_r',
        'effects.0.color': 'v_shadow_c',
        'effects.0.spread': 'v_shadow_s',
        'effects.0.x': 'v_shadow_x',
        'effects.0.y': 'v_shadow_y',
        cornerRadius: 'v_cr',
        'radii.0': 'v_r0',
        smoothing: 'v_sm',
      },
      solidRect,
      {},
    )
    expect(resSolid.pruned).toBe(true)
    expect(resSolid.next).toEqual({
      'fills.0.color': 'v_fill',
      'strokes.0.paint.color': 'v_stroke',
      'effects.0.radius': 'v_blur_r',
      cornerRadius: 'v_cr',
      'radii.0': 'v_r0',
      smoothing: 'v_sm',
    })

    // Gradient fills/strokes, active auto-layout, and shadows retain their valid bindings.
    const richFrame = node('frame', 0, 0, 120, 80)
    richFrame.fills = [paint('#2563eb', 'linear')]
    richFrame.strokes = [{ ...stroke('#111827', 2), paint: paint('#111827', 'radial') }]
    richFrame.layout = { ...defaultLayout(), mode: 'horizontal' }
    richFrame.effects = [effect('shadow')]
    const resRich = pruneInvalidBindingsForTargetNode(
      {
        'fills.0.stops.0.color': 'v_stop0',
        'strokes.0.paint.stops.1.color': 'v_sstop1',
        'layout.gap': 'v_gap',
        'effects.0.color': 'v_sc',
        'effects.0.spread': 'v_ss',
        'effects.0.x': 'v_sx',
      },
      richFrame,
      {},
    )
    expect(resRich.pruned).toBe(false)
    expect(Object.keys(resRich.next)).toHaveLength(6)

    // Non-corner node kinds (text, line, slice, non-arc ellipse) drop cornerRadius, radii.0, smoothing.
    for (const kind of ['text', 'line', 'slice', 'ellipse'] as const) {
      const target = node(kind, 0, 0, 80, 40)
      const res = pruneInvalidBindingsForTargetNode(
        { cornerRadius: 'v_cr', 'radii.0': 'v_r0', smoothing: 'v_sm', opacity: 'v_op' },
        target,
        {},
      )
      expect(res.pruned, kind).toBe(true)
      expect(res.next, kind).toEqual({ opacity: 'v_op' })
    }
  })

  test('7998.3 swapInstance(..., keepSize = false) and stripSwapSizeBindings remove sizing.min*/max* bindings', () => {
    const doc = blank('Swap keepSize false')
    doc.schemaVersion = 42
    const sys = (doc.designSystem = emptySystem())
    sys.collections.c = { name: 'Sizes', modes: ['Default'], defaultMode: 'Default' }
    sys.activeModes.c = 'Default'
    for (const id of ['vW', 'vH', 'vMinW', 'vMaxW', 'vMinH', 'vMaxH', 'vOp']) {
      sys.variables[id] = { name: id, collection: 'c', kind: 'number', values: { Default: 80 } }
    }
    const compA = node('frame', 0, 0, 100, 40)
    compA.component = { variants: {}, properties: {} }
    const compB = node('frame', 200, 0, 180, 64)
    compB.component = { variants: {}, properties: {} }
    doc.nodes = { [compA.id]: compA, [compB.id]: compB }
    doc.pages[0].children = [compA.id, compB.id]

    const instId = insertInstance(doc, compA.id, doc.pages[0].id, { x: 0, y: 120 })
    const sizeBindings = {
      width: 'vW',
      height: 'vH',
      'sizing.minWidth': 'vMinW',
      'sizing.maxWidth': 'vMaxW',
      'sizing.minHeight': 'vMinH',
      'sizing.maxHeight': 'vMaxH',
      opacity: 'vOp',
    }
    doc.nodes[instId].bindings = { ...sizeBindings }
    doc.nodes[instId].instance!.overrides.$root = { bindings: { ...sizeBindings } }

    swapInstance(doc, instId, compB.id, undefined, false)
    expect(doc.nodes[instId].bindings).toEqual({ opacity: 'vOp' })
    expect(doc.nodes[instId].instance?.overrides.$root?.bindings).toEqual({ opacity: 'vOp' })

    // Direct stripSwapSizeBindings cleans rootFields when all bindings are size bindings.
    const rootFields: Record<string, unknown> = {
      bindings: { 'sizing.minWidth': 'vMinW', 'sizing.maxHeight': 'vMaxH' },
    }
    stripSwapSizeBindings(rootFields)
    expect(rootFields.bindings).toBeUndefined()
  })

  test('7998.4 prunes swapped nested slot overrides without descendantByOrigin and cleans ungrouped/disabled componentSet properties', () => {
    // Part A: swapped nested slot without pre-synced descendantByOrigin
    const doc = blank('Nested swapped slot')
    doc.schemaVersion = 42
    const badgeLabel = node('text', 0, 0, 40, 16)
    badgeLabel.componentKey = 'txt'
    const badgeComp = node('frame', 0, 0, 60, 24)
    badgeComp.children = [badgeLabel.id]
    badgeComp.component = {
      variants: {},
      properties: {
        badgeText: { name: 'BadgeText', kind: 'text', targetKey: 'txt', defaultValue: 'New' },
      },
    }

    const origSlotComp = node('frame', 100, 0, 80, 40)
    origSlotComp.component = { variants: {}, properties: {} }

    const swappedSlotComp = node('frame', 200, 0, 100, 40)
    swappedSlotComp.component = { variants: {}, properties: {} }
    const innerBadgeTemplate = node('frame', 4, 4, 60, 24)
    innerBadgeTemplate.componentKey = 'innerBadge'
    innerBadgeTemplate.instance = { componentId: badgeComp.id, overrides: {}, propertyValues: {} }
    swappedSlotComp.children = [innerBadgeTemplate.id]

    const outerComp = node('frame', 0, 100, 160, 80)
    outerComp.component = { variants: {}, properties: {} }
    const slotATemplate = node('frame', 8, 8, 80, 40)
    slotATemplate.componentKey = 'slotA'
    slotATemplate.instance = { componentId: origSlotComp.id, overrides: {}, propertyValues: {} }
    outerComp.children = [slotATemplate.id]

    // Raw instance with overrides on swapped nested slot and NO materialized descendantByOrigin
    const outerInst = node('frame', 240, 100, 160, 80)
    outerInst.instance = {
      componentId: outerComp.id,
      propertyValues: {},
      overrides: {
        slotA: { swapComponent: swappedSlotComp.id },
        'slotA/innerBadge': {
          propertyValues: { badgeText: 'Stale' },
          bindings: { 'componentOverrides.badgeText': 'var_badge' },
        },
      },
    }

    doc.nodes = {
      [badgeLabel.id]: badgeLabel,
      [badgeComp.id]: badgeComp,
      [origSlotComp.id]: origSlotComp,
      [swappedSlotComp.id]: swappedSlotComp,
      [innerBadgeTemplate.id]: innerBadgeTemplate,
      [outerComp.id]: outerComp,
      [slotATemplate.id]: slotATemplate,
      [outerInst.id]: outerInst,
    }
    doc.pages[0].children = [badgeComp.id, origSlotComp.id, swappedSlotComp.id, outerComp.id, outerInst.id]

    pruneRemovedComponentPropertyReferences(doc, new Set([badgeComp.id]), 'badgeText')
    expect(doc.nodes[outerInst.id].instance?.overrides['slotA/innerBadge']).toBeUndefined()
    expect(doc.nodes[outerInst.id].instance?.overrides.slotA).toEqual({ swapComponent: swappedSlotComp.id })

    // Part B: pruneDisappearedComponentProperties when componentSet flag is removed OR container ungrouped/deleted
    const before = blank('ComponentSet teardown')
    before.schemaVersion = 42
    const sys = (before.designSystem = emptySystem())
    sys.collections.col = { name: 'Tokens', modes: ['Light'], defaultMode: 'Light' }
    sys.activeModes.col = 'Light'
    sys.variables.vLabel = { name: 'SetLabel', collection: 'col', kind: 'string', values: { Light: 'VarSet' } }

    const variantA = node('frame', 0, 0, 100, 40)
    variantA.name = 'State=Default'
    variantA.component = { variants: { State: 'Default' }, properties: {} }

    const buttonSet = node('frame', 0, 0, 140, 60)
    buttonSet.name = 'ButtonSet'
    buttonSet.componentSet = true
    buttonSet.componentSetProperties = {
      setLabel: { name: 'Label', kind: 'text', targetKey: 'lbl', defaultValue: 'Click' },
    }
    buttonSet.children = [variantA.id]

    before.nodes = { [buttonSet.id]: buttonSet, [variantA.id]: variantA }
    before.pages[0].children = [buttonSet.id]
    const instId = insertInstance(before, variantA.id, before.pages[0].id, { x: 200, y: 0 })
    before.nodes[instId].instance!.propertyValues.setLabel = 'VarSet'
    before.nodes[instId].bindings = { 'componentOverrides.setLabel': 'vLabel' }
    before.nodes[instId].instance!.overrides.$root = { bindings: { 'componentOverrides.setLabel': 'vLabel' } }

    // Case B1: componentSet flag turned off and componentSetProperties removed
    const afterFlagOff = structuredClone(before)
    afterFlagOff.nodes[buttonSet.id].componentSet = false
    delete afterFlagOff.nodes[buttonSet.id].componentSetProperties
    pruneDisappearedComponentProperties(before, afterFlagOff)
    expect(afterFlagOff.nodes[instId].instance?.propertyValues.setLabel).toBeUndefined()
    expect(afterFlagOff.nodes[instId].bindings).toBeUndefined()
    expect(afterFlagOff.nodes[instId].instance?.overrides.$root).toBeUndefined()

    // Case B2: componentSet container deleted (ungrouped) while variantA remains on the page
    const afterUngrouped = structuredClone(before)
    delete afterUngrouped.nodes[buttonSet.id]
    afterUngrouped.pages[0].children = [variantA.id, instId]
    pruneDisappearedComponentProperties(before, afterUngrouped)
    expect(afterUngrouped.nodes[instId].instance?.propertyValues.setLabel).toBeUndefined()
    expect(afterUngrouped.nodes[instId].bindings).toBeUndefined()
    expect(afterUngrouped.nodes[instId].instance?.overrides.$root).toBeUndefined()
  })
})

// ============================================================================
// Issue #8009 — inspector-live-controls, SketchVariantProperty, SketchVariableColorInput, SketchEditDialog
// ============================================================================
describe('#8009 inspector live controls & Sketch dialog guards', () => {
  test('8009.1 RotationAngleField falls back to node angle on empty or non-numeric liveText', () => {
    const doc = blank('Rotation angle')
    const box = node('rectangle', 20, 20, 100, 60)
    const rad = (45 * Math.PI) / 180
    box.transform = [Math.cos(rad), Math.sin(rad), -Math.sin(rad), Math.cos(rad), 20, 20]
    doc.nodes = { [box.id]: box }
    doc.pages[0].children = [box.id]
    const editor = trackEditor(doc)
    editor.begin('Rotate')

    const renderWithLive = (root: Root | null, text: string | undefined) => {
      const nextLive = text !== undefined
        ? {
            session: editor.sessionGeneration,
            page: editor.state.page,
            documentId: editor.state.doc.id,
            textById: { [box.id]: text },
          }
        : null
      const element = (
        <RotationAngleField
          editor={editor}
          node={editor.state.doc.nodes[box.id]}
          activeNodeId={box.id}
          page={editor.state.page}
          documentId={editor.state.doc.id}
          parents={editor.parentMap()}
          uiMode="figma"
          label="Rotation"
          update={() => {}}
        />
      )
      if (!root) {
        editor.setLiveRotation(nextLive)
        return mount(element).root
      }
      act(() => {
        editor.setLiveRotation(nextLive)
        root.render(element)
      })
      return root
    }

    const root = renderWithLive(null, '')
    const input = () => document.querySelector<HTMLInputElement>('input[aria-label="Rotation"]')!
    expect(input().value).toBe('-45')

    renderWithLive(root, '   ')
    expect(input().value).toBe('-45')

    renderWithLive(root, 'bad')
    expect(input().value).toBe('-45')

    renderWithLive(root, 'NaN')
    expect(input().value).toBe('-45')

    renderWithLive(root, 'Infinity')
    expect(input().value).toBe('-45')

    // Valid live numbers including 0 still display live value.
    renderWithLive(root, '0')
    expect(input().value).toBe('0')

    renderWithLive(root, '-30')
    expect(input().value).toBe('-30')
  })

  test('8009.2 SketchVariantProperty closes on outside-focus Escape and disables Remove/Apply during busy or interactionActive', () => {
    interfacePreference.set({ locale: 'en', uiMode: 'sketch' })
    const doc = blank('Variant prop')
    doc.schemaVersion = 43
    const v1 = node('frame', 0, 0, 80, 32)
    v1.name = 'Default/Sm'
    v1.component = { variants: { State: 'Default', Size: 'Sm' }, properties: {} }
    const v2 = node('frame', 100, 0, 80, 32)
    v2.name = 'Hover/Sm'
    v2.component = { variants: { State: 'Hover', Size: 'Sm' }, properties: {} }
    const setNode = node('section', 0, 0, 240, 80)
    setNode.name = 'Btn'
    setNode.componentSet = true
    setNode.children = [v1.id, v2.id]
    doc.nodes = { [setNode.id]: setNode, [v1.id]: v1, [v2.id]: v2 }
    doc.pages[0].children = [setNode.id]
    const editor = trackEditor(doc)

    const { root } = mount(
      <VariantPropertyButton editor={editor} owner={editor.state.doc.nodes[setNode.id]} axis="Size" />,
    )
    const openBtn = document.querySelector<HTMLButtonElement>('.sketch-property-button')!
    act(() => openBtn.click())
    expect(document.querySelector('[role="dialog"][aria-label="Variant Property"]')).not.toBeNull()

    const findButton = (text: string) =>
      [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(b => b.textContent === text)!

    // Remove Property is enabled initially (clean draft, Size is redundant since State distinguishes v1 & v2).
    expect(findButton('Remove Property').disabled).toBe(false)

    // Busy disables Remove Property (clean draft).
    act(() => editor.set({ busy: true }))
    expect(findButton('Remove Property').disabled).toBe(true)
    act(() => editor.set({ busy: false }))
    expect(findButton('Remove Property').disabled).toBe(false)

    // interactionActive disables Remove Property (clean draft).
    act(() => {
      editor.begin('Drag')
      root.render(<VariantPropertyButton editor={editor} owner={editor.state.doc.nodes[setNode.id]} axis="Size" />)
    })
    expect(findButton('Remove Property').disabled).toBe(true)
    act(() => {
      editor.cancel()
      root.render(<VariantPropertyButton editor={editor} owner={editor.state.doc.nodes[setNode.id]} axis="Size" />)
    })
    expect(findButton('Remove Property').disabled).toBe(false)

    // Make draft dirty so Apply becomes enabled, then verify busy and interactionActive both disable Apply.
    const nameInput = document.querySelector<HTMLInputElement>('input[aria-label="Property name"]')!
    setInputValue(nameInput, 'Scale')
    expect(findButton('Apply').disabled).toBe(false)

    act(() => editor.set({ busy: true }))
    expect(findButton('Apply').disabled).toBe(true)
    act(() => editor.set({ busy: false }))
    expect(findButton('Apply').disabled).toBe(false)

    act(() => {
      editor.begin('Drag')
      root.render(<VariantPropertyButton editor={editor} owner={editor.state.doc.nodes[setNode.id]} axis="Size" />)
    })
    expect(findButton('Apply').disabled).toBe(true)
    act(() => editor.cancel())

    // Blur focus outside <section> onto body, then Escape on window must still close the dialog.
    act(() => {
      ;(document.activeElement as HTMLElement | null)?.blur()
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    expect(document.querySelector('[role="dialog"][aria-label="Variant Property"]')).toBeNull()
  })

  test('8009.3 SketchVariableColorInput disables trigger, blocks openDialog, and blocks onCommit during busy or interactionActive', () => {
    interfacePreference.set({ locale: 'en', uiMode: 'sketch' })
    const doc = blank('Color guard')
    doc.schemaVersion = 43
    const box = node('rectangle', 0, 0, 80, 40)
    doc.nodes = { [box.id]: box }
    doc.pages[0].children = [box.id]
    const editor = trackEditor(doc)
    const onChange = vi.fn()

    const { root } = mount(
      <SketchVariableColorInput editor={editor} nodeId={box.id} value="#112233" label="Tint" onChange={onChange} />,
    )
    const trigger = () => document.querySelector<HTMLButtonElement>('.color-swatch-trigger')!
    expect(trigger().disabled).toBe(false)

    // Busy disables trigger and prevents opening dialog.
    act(() => editor.set({ busy: true }))
    expect(trigger().disabled).toBe(true)
    act(() => trigger().click())
    expect(trigger().getAttribute('aria-expanded')).toBe('false')
    expect(document.querySelector('[role="dialog"]')).toBeNull()

    // Clear busy -> can open; becoming busy dismisses dialog.
    act(() => editor.set({ busy: false }))
    act(() => trigger().click())
    expect(trigger().getAttribute('aria-expanded')).toBe('true')
    act(() => editor.set({ busy: true }))
    expect(trigger().getAttribute('aria-expanded')).toBe('false')
    act(() => editor.set({ busy: false }))

    // interactionActive blocks trigger & dismisses open dialog.
    act(() => trigger().click())
    expect(trigger().getAttribute('aria-expanded')).toBe('true')
    act(() => {
      editor.begin('Drag')
      root.render(
        <SketchVariableColorInput editor={editor} nodeId={box.id} value="#112233" label="Tint" onChange={onChange} />,
      )
    })
    expect(trigger().disabled).toBe(true)
    expect(trigger().getAttribute('aria-expanded')).toBe('false')
    expect(onChange).not.toHaveBeenCalled()
    act(() => editor.cancel())
  })

  test('8009.4 SketchEditDialog handles en-US locale, rejects lone surrogates, clears removed selection/pageId, and disables page select when uncertain', async () => {
    const actual = await vi.importActual<typeof import('./professional-dialog-messages')>('./professional-dialog-messages')
    mockedUseProfessionalDialogText.mockImplementation(() => ({
      locale: 'en-US' as unknown as 'en',
      tr: (source: string) => actual.translateProfessional(source, 'en'),
    }))

    const makeStatus = (
      revision: number,
      layers: SketchSessionStatus['layers'],
      undoCount = 0,
      redoCount = 0,
    ): SketchSessionStatus & { status: 'ok'; displayName: string } => ({
      status: 'ok',
      active: true,
      displayName: 'Demo.sketch',
      owner: {
        kernel_id: 'sketch',
        document_schema: 'sketch-native-v1',
        document_id: 'doc-1',
        session_epoch: 7,
      },
      savedRevision: 1,
      saveUncertain: false,
      revision,
      dirty: revision > 1,
      persistence: 'memory-only-unsaved',
      undoCount,
      redoCount,
      layers,
      layerOffset: 0,
      layerCount: layers.length,
      layersTruncated: false,
      sourceBacked: false,
    })

    const initialLayers: SketchSessionStatus['layers'] = [
      { id: 'page-1', name: 'Page 1', pageId: 'page-1', depth: 0 },
      { id: 'page-2', name: 'Page 2', pageId: 'page-2', depth: 0 },
      { id: 'layer-temp', name: 'Temp Layer', pageId: 'page-1', depth: 1 },
    ]
    const afterUndoLayers: SketchSessionStatus['layers'] = [
      { id: 'page-1', name: 'Page 1', pageId: 'page-1', depth: 0 },
    ]

    let failNextStatus = false
    const rename = vi.fn(async () => makeStatus(2, initialLayers, 1, 0))
    const bridge = {
      open: vi.fn(async () => makeStatus(2, initialLayers, 1, 0)),
      undo: vi.fn(async () => makeStatus(3, afterUndoLayers, 0, 1)),
      redo: vi.fn(async () => makeStatus(4, initialLayers, 1, 0)),
      status: vi.fn(async () => {
        if (failNextStatus) throw new Error('bridge timeout')
        return makeStatus(4, initialLayers, 1, 0)
      }),
      rename,
      saveAs: vi.fn(async () => ({ status: 'cancelled' as const })),
      close: vi.fn(async () => ({ status: 'ok' as const })),
      preview: vi.fn(async () => ({ status: 'error' as const, message: 'unsupported' })),
      leafFrame: vi.fn(async () => ({ status: 'error' as const, message: 'unsupported' })),
      setLeafFrame: vi.fn(async () => ({ status: 'error' as const, message: 'unsupported' })),
      resizeLegacyContainer: vi.fn(async () => ({ status: 'error' as const, message: 'unsupported' })),
      textTargets: vi.fn(async () => ({ status: 'error' as const, message: 'unsupported' })),
      setTextOverride: vi.fn(async () => ({ status: 'error' as const, message: 'unsupported' })),
    } as unknown as SketchSessionBridge

    mount(<SketchEditDialog bridge={bridge} onClose={() => {}} />)

    // Open session
    const openSessionBtn = [...document.querySelectorAll<HTMLButtonElement>('button')]
      .find(btn => btn.textContent?.includes('Sketch'))!
    await act(async () => { openSessionBtn.click() })
    await act(async () => { await Promise.resolve() })

    // 1. Regional English locale ('en-US') renders English hint and 'epoch' (not Chinese).
    expect(document.body.textContent).toContain('Up to 200 UTF-16 code units; no control characters.')
    expect(document.body.textContent).toContain('epoch 7')
    expect(document.body.textContent).not.toContain('会话轮次')
    expect(document.body.textContent).not.toContain('最多 200 个 UTF-16 单元')

    // Select layer-temp and preview page-2 via AppSelect menus.
    const chooseAppSelect = async (ariaLabel: string, value: string) => {
      const trigger = document.querySelector<HTMLButtonElement>(`button[aria-label="${ariaLabel}"]`)!
      await act(async () => { trigger.click() })
      const opt = document.querySelector<HTMLButtonElement>(`[role="listbox"] [data-value="${value}"]`)!
      await act(async () => { opt.click() })
    }
    await chooseAppSelect('Native page / layer', 'layer-temp')
    await chooseAppSelect('Session preview page', 'page-2')

    const renameInput = () =>
      document.querySelector<HTMLInputElement>('input[placeholder*="without truncating"], input[maxlength="200"]')!
    const renameBtn = () =>
      [...document.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent === 'Rename')!

    expect(renameInput().disabled).toBe(false)

    // 2. Lone UTF-16 surrogates are rejected; valid emoji surrogate pair is accepted.
    for (const badName of ['\uD800', '\uDC00', 'Bad\uD800Name', 'Bad\uDC00Name']) {
      setInputValue(renameInput(), badName)
      expect(renameBtn().disabled, JSON.stringify(badName)).toBe(true)
    }
    setInputValue(renameInput(), 'Button 🎨')
    expect(renameBtn().disabled).toBe(false)
    expect(rename).not.toHaveBeenCalled()

    // 3. Undo removes layer-temp and page-2 -> selected & pageId clear and rename input disables!
    const undoBtn = [...document.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent === 'Undo')!
    await act(async () => { undoBtn.click() })
    await act(async () => { await Promise.resolve() })
    expect(renameInput().disabled).toBe(true)
    expect(renameBtn().disabled).toBe(true)
    const previewPageSelect = () => document.querySelector<HTMLButtonElement>('button[aria-label="Session preview page"]')!
    expect(previewPageSelect().textContent).not.toContain('page-2')

    // 4. Uncertain state disables preview page selector (matching layer selector).
    failNextStatus = true
    const refreshBtn = [...document.querySelectorAll<HTMLButtonElement>('button')]
      .find(b => b.textContent?.includes('Verify') || b.textContent?.includes('Check') || b.textContent?.includes('Reconcile'))!
    await act(async () => { refreshBtn.click() })
    await act(async () => { await Promise.resolve() })
    const layerSelect = document.querySelector<HTMLButtonElement>('button[aria-label="Native page / layer"]')!
    expect(layerSelect.disabled).toBe(true)
    expect(previewPageSelect().disabled).toBe(true)
  })
})
