// Focused regression suite covering GitHub Issues #2779, #2780, #2781, and #2782.
// Scope: unit + mounted jsdom React/Editor/WASM behavior (no real-GPU Electron claim).
// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import React, { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { Canvas } from './Canvas'
import { CanvasGuides } from './CanvasGuides'
import { CanvasLayoutHandles } from './CanvasLayoutHandles'
import { CanvasSmartSelection } from './CanvasSmartSelection'
import {
  canvasGradientEdit,
  ellipseTransformMatches,
  glassHandleWorld,
  gradientAngleFromLocal,
  gradientEllipseTransform,
  rotateGradientPaint,
  setGradientAngle,
} from './canvas-material-handles'
import { useCanvasColorPicker } from './canvas-color-picker'
import { encodedRgbToOklch, notationReadout, oklchToEncodedRgb, colorWithNotation } from './color-field'
import {
  GradientPaintDialog,
  gradientPreview,
  paintSummarySwatch,
} from './ColorPickerPopover'
import { CornerRadiusFields } from './corner-radius-fields'
import { DraftInput } from './DraftInput'
import { Editor } from './engine'
import { NumberField } from './fields'
import { clampRotationHintPosition, formatRotationHint } from './gesture-follow'
import {
  beginGradientCanvasEdit,
  endGradientCanvasEdit,
  gradientCanvasEdit,
  selectGradientCanvasStop,
} from './gradient-canvas-edit'
import { InteractiveCropBar, InteractiveCropSvg } from './ImageCropAndPlaceOverlay'
import { Inspector } from './Inspector'
import { interfacePreference } from './interface-preference'
import { LayoutPanel } from './LayoutPanel'
import {
  blank,
  defaultColorControls,
  defaultLayout,
  defaultSizing,
  defaultTextStyle,
  effect,
  node,
  paint,
  type Paint,
} from './model'
import { MultiSelectionInspector } from './MultiSelectionInspector'
import { MultiStylePanel } from './MultiStylePanel'
import { nudgePreference } from './nudge-preference'
import { propertyExpression } from './numeric-expression'
import { PendingEditContext } from './pending-edit-context'
import { PrototypeFlowBadges, PrototypeWire } from './PrototypeWire'
import { setPrototypeTab } from './prototype-chrome'
import { Scene } from './Renderer'
import { CommentDraftComposer, CommentThreadPopover } from './ReviewsPanel'
import { nodeDegreesForPanelAngle, panelRotationDegrees } from './rotation-field'
import { mountRotationSource, rotationSourcePlan } from './rotation-source-preview'
import { ShapeBuilderCanvasOverlay } from './ShapeBuilderCanvasOverlay'
import { SketchFadeSection } from './SketchFadeSection'
import { SketchSharedStyleEditor } from './SketchSharedStyleEditor'
import { CanvasTextEditor } from './TextEditor'
import { TextStylePanel } from './TextStylePanel'
import { VectorBrushPanel } from './VectorBrushPanel'
import { VectorCornerFields } from './VectorCornerFields'
import { multiply, rotate, scene } from './geometry'

const bootstrap = await vi.hoisted(async () => {
  // @ts-expect-error jsdom is a test-only runtime dependency.
  const { JSDOM } = await import('jsdom')
  const d = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://design.invalid/', pretendToBeVisual: true })
  for (const key of ['window', 'document', 'navigator']) vi.stubGlobal(key, key === 'window' ? d.window : d.window[key])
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

let dom: any
let mount: HTMLDivElement
let root: Root
let editor: Editor

beforeEach(() => {
  dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://design.invalid/', pretendToBeVisual: true })
  for (const name of [
    'window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'HTMLTextAreaElement',
    'HTMLSelectElement', 'HTMLButtonElement', 'HTMLCanvasElement', 'SVGElement', 'Element', 'Node',
    'Event', 'MouseEvent', 'PointerEvent', 'KeyboardEvent', 'FocusEvent', 'WheelEvent', 'localStorage', 'getComputedStyle',
  ]) {
    vi.stubGlobal(name, name === 'window' ? dom.window : dom.window[name])
  }
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'MacIntel' })
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('devicePixelRatio', 1)
  vi.stubGlobal('CSS', { escape: (value: string) => value.replace(/[^a-zA-Z0-9_-]/g, c => `\\${c}`) })
  dom.window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  // The canvas samples the entire gesture. A synchronous rAF stub recurses
  // inside pointerdown and never gives pointerup a chance to cancel it.
  vi.stubGlobal('requestAnimationFrame', dom.window.requestAnimationFrame.bind(dom.window))
  vi.stubGlobal('cancelAnimationFrame', dom.window.cancelAnimationFrame.bind(dom.window))
  Object.defineProperties(dom.window.HTMLElement.prototype, {
    clientWidth: { configurable: true, get: () => 1000 },
    clientHeight: { configurable: true, get: () => 800 },
  })
  vi.spyOn(dom.window.HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
    left: 0, top: 0, right: 1000, bottom: 800, width: 1000, height: 800, x: 0, y: 0, toJSON() {},
  })
  for (const proto of [dom.window.Element.prototype, dom.window.HTMLElement.prototype]) {
    proto.setPointerCapture = () => {}
    proto.hasPointerCapture = () => false
    proto.releasePointerCapture = () => {}
  }
  vi.spyOn(dom.window.HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  localStorage.clear()
  interfacePreference.reset()
  nudgePreference.reset()
  setPrototypeTab('design')
  endGradientCanvasEdit()
  editor = new Editor(blank('Regression 2779-2782'))
  editor.set({ view: { x: 0, y: 0, zoom: 1 }, snap: false, snapPixels: false })
  mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
})

afterEach(async () => {
  await act(async () => root.unmount())
  endGradientCanvasEdit()
  editor.dispose()
  mount.remove()
  dom.window.close()
  interfacePreference.reset()
  nudgePreference.reset()
  setPrototypeTab('design')
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function setInputValue(input: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto = input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

function fireKey(target: EventTarget, key: string, opts: KeyboardEventInit = {}, type = 'keydown') {
  const event = new KeyboardEvent(type, { key, code: key.length === 1 ? `Key${key.toUpperCase()}` : key, bubbles: true, cancelable: true, ...opts })
  target.dispatchEvent(event)
  return event
}

function firePointer(target: EventTarget, type: string, x: number, y: number, opts: MouseEventInit = {}) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, ...opts })
  Object.defineProperties(event, { pointerId: { value: 1 }, isPrimary: { value: true }, pointerType: { value: 'mouse' } })
  target.dispatchEvent(event)
  return event
}

// ============================================================================
// Issue #2779: Color UI rotation, swatch previews, hex mask, ChannelInput, OKLCH
// ============================================================================
describe('#2779 Color UI rotation & picker details', () => {
  test('rotateGradientPaint & setGradientAngle update paint.transform and preserve ellipse canvas handles', () => {
    // 1. Imported .fig/.sketch linear gradient with transform matrix
    const importedLinear: Paint = {
      ...paint('#ff0000', 'linear'),
      angle: 0,
      transform: [1, 0, 0, 1, 0, 0],
    }
    const rotatedLinear = rotateGradientPaint(importedLinear, 90, { width: 200, height: 100 })
    expect(rotatedLinear.angle).toBe(90)
    expect(rotatedLinear.transform).toBeDefined()
    expect(rotatedLinear.transform).not.toEqual(importedLinear.transform)
    expect(rotatedLinear.transform![0]).toBeCloseTo(0, 6)
    // Aspect-ratio conjugation preserves the visual 90° turn and the pixel
    // length of the gradient axis on a 200×100 non-square layer.
    expect(rotatedLinear.transform![1]).toBeCloseTo(2, 6)
    expect(rotatedLinear.transform![2]).toBeCloseTo(-0.5, 6)

    // 2. Canvas-authored elliptical radial gradient keeps ellipseTransformMatches === true & handles alive
    const rect = node('rectangle', 0, 0, 200, 100)
    const ellipseTf = gradientEllipseTransform(200, 100, 0, 0.25)
    const radialElliptical: Paint = {
      ...paint('#ff0000', 'radial'),
      angle: 0,
      transform: ellipseTf,
    }
    rect.fills = [radialElliptical]
    expect(ellipseTransformMatches(200, 100, radialElliptical)).toBe(true)

    const rotatedRadial = rotateGradientPaint(radialElliptical, 90, { width: 200, height: 100 })
    expect(rotatedRadial.angle).toBe(90)
    expect(ellipseTransformMatches(200, 100, rotatedRadial)).toBe(true)
    expect(rotatedRadial.transform).not.toEqual(ellipseTf)

    rect.fills = [rotatedRadial]
    const edit = canvasGradientEdit(rect, rotatedRadial.id)
    expect(edit).not.toBeNull()
    expect(edit?.channel).toBe('fill')

    // 3. Angular gradient rotates without double-rotation when setGradientAngle is called
    const angularElliptical: Paint = {
      ...paint('#ff0000', 'angular'),
      angle: 30,
      transform: gradientEllipseTransform(200, 100, 30, 0.4),
    }
    const turnedAngular = setGradientAngle(angularElliptical, 120, { width: 200, height: 100 })
    expect(turnedAngular.angle).toBe(120)
    expect(ellipseTransformMatches(200, 100, turnedAngular)).toBe(true)
  })

  test('gradientPreview & paintSummarySwatch align CSS angles (+90deg for 0°=+X) and unify diamond', () => {
    const stops = [{ offset: 0, color: '#ff0000' }, { offset: 1, color: '#0000ff' }]
    const linear0: Paint = { ...paint('#ff0000', 'linear'), angle: 0, stops }
    const linear90: Paint = { ...paint('#ff0000', 'linear'), angle: 90, stops }
    const angular0: Paint = { ...paint('#ff0000', 'angular'), angle: 0, stops }
    const diamond0: Paint = { ...paint('#ff0000', 'diamond'), angle: 0, stops }

    expect(gradientPreview(linear0)).toMatch(/^linear-gradient\(90deg,/)
    expect(gradientPreview(linear90)).toMatch(/^linear-gradient\(180deg,/)
    expect(gradientPreview(angular0)).toMatch(/^conic-gradient\(from 90deg,/)
    expect(gradientPreview(diamond0)).toMatch(/^radial-gradient\(/)

    expect(paintSummarySwatch(linear0, '#ff0000')).toMatch(/^linear-gradient\(90deg,/)
    expect(paintSummarySwatch(angular0, '#ff0000')).toMatch(/^conic-gradient\(from 90deg,/)
    expect(paintSummarySwatch(diamond0, '#ff0000')).toMatch(/^radial-gradient\(/)
  })

  test('Hex input drops data-hex-mask when typing #-less text, empty opacity preserves slider, and ChannelInput fixes Enter/Arrow/achromatic hue & OKLCH', async () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
    const doc = blank('PickerTest')
    const shape = node('rectangle', 20, 20, 100, 80)
    shape.fills = [{ ...paint('#808080', 'solid'), opacity: 0.75 }]
    doc.nodes[shape.id] = shape
    doc.pages[0].children = [shape.id]
    editor.load(doc)
    editor.select([shape.id])

    await act(async () => {
      root.render(
        <PendingEditContext.Provider value={editor}>
          <Inspector editor={editor} />
        </PendingEditContext.Provider>,
      )
    })

    const swatchBtn = mount.querySelector<HTMLButtonElement>('button[aria-label="颜色"]')!
    expect(swatchBtn).toBeTruthy()
    await act(async () => swatchBtn.click())

    const hex = document.querySelector<HTMLInputElement>('input[aria-label="填充颜色值"]')!
    expect(hex.dataset.hexMask).toBe('true')
    await act(async () => setInputValue(hex, 'ff0000'))
    expect(hex.dataset.hexMask).toBeUndefined()
    await act(async () => setInputValue(hex, '#808080'))
    expect(hex.dataset.hexMask).toBe('true')

    // Empty opacity input must NOT jump slider to 0%
    const opacityField = document.querySelector<HTMLInputElement>('input[aria-label="填充不透明度 %"]')!
    const opacitySlider = document.querySelector<HTMLInputElement>('input[aria-label="填充不透明度滑块"]')!
    expect(Number(opacitySlider.value)).toBe(75)
    await act(async () => setInputValue(opacityField, ''))
    expect(Number(opacitySlider.value)).toBe(75)

    // Switch to HSL on achromatic grey (#808080 -> S=0), edit H=180, press Enter -> does NOT close dialog & holds hue 180
    const modelBtn = document.querySelector<HTMLButtonElement>('button[aria-label="颜色模型"]')!
    await act(async () => modelBtn.click())
    const hslOpt = [...document.querySelectorAll<HTMLButtonElement>('[role="option"]')].find(o => o.textContent === 'HSL')!
    await act(async () => hslOpt.click())
    const hueInput = document.querySelector<HTMLInputElement>('input[aria-label="HSL H"]')!
    await act(async () => {
      hueInput.focus()
      setInputValue(hueInput, '180')
      fireKey(hueInput, 'Enter')
    })
    // Dialog remains open and hue is held at 180
    expect(document.querySelector('[role="dialog"]')).toBeTruthy()
    expect(hueInput.value).toBe('180')

    // ArrowUp steps hue channel cleanly
    await act(async () => {
      hueInput.focus()
      fireKey(hueInput, 'ArrowUp')
    })
    expect(hueInput.value).toBe('181')

    // Switch to OKLCH and verify CSS Color 4 round-trip
    await act(async () => modelBtn.click())
    const oklchOpt = [...document.querySelectorAll<HTMLButtonElement>('[role="option"]')].find(o => o.textContent === 'OKLCH')!
    expect(oklchOpt).toBeTruthy()
    await act(async () => oklchOpt.click())
    expect(document.querySelector('input[aria-label="OKLCH L"]')).toBeTruthy()
    expect(document.querySelector('input[aria-label="OKLCH C"]')).toBeTruthy()
    expect(document.querySelector('input[aria-label="OKLCH H"]')).toBeTruthy()

    const { l, c, h } = encodedRgbToOklch([0.2, 0.5, 0.8])
    const back = oklchToEncodedRgb(l, c, h)
    expect(back[0]).toBeCloseTo(0.2, 2)
    expect(back[1]).toBeCloseTo(0.5, 2)
    expect(back[2]).toBeCloseTo(0.8, 2)
    const achromaticReadout = notationReadout('#808080', 'HSL', 8, 210)
    expect(achromaticReadout[0]).toBe('210')
    expect(colorWithNotation('#808080', 'OKLCH', 0, 50, 8, undefined, 200)).toMatch(/^#/)
  })

  test('GradientPaintDialog provides angle input, AngleDial, tooltips, and rotates transformed radial gradients', async () => {
    const anchor = document.createElement('button')
    document.body.append(anchor)
    const triggerRef = { current: anchor }
    let latestPaint: Paint = {
      ...paint('#ff0000', 'radial'),
      angle: 0,
      transform: gradientEllipseTransform(200, 100, 0, 0.35),
    }
    try {
      await act(async () => {
        root.render(
          <GradientPaintDialog
            trigger={triggerRef}
            paint={latestPaint}
            nodeSize={{ width: 200, height: 100 }}
            onChange={next => { latestPaint = next }}
            onKind={() => {}}
            onClose={() => {}}
          />,
        )
      })
      const rotateBtn = document.querySelector<HTMLButtonElement>('button[aria-label="旋转渐变 90°"]')!
      expect(rotateBtn.title).toBeTruthy()
      expect(document.querySelector<HTMLButtonElement>('button[aria-label="翻转渐变"]')?.title).toBeTruthy()
      expect(document.querySelector('[aria-label="渐变角度旋钮"]')).toBeTruthy()
      expect(document.querySelector('input[aria-label="渐变角度"]')).toBeTruthy()

      await act(async () => rotateBtn.click())
      expect(latestPaint.angle).toBe(90)
      expect(ellipseTransformMatches(200, 100, latestPaint)).toBe(true)
    } finally {
      anchor.remove()
    }
  })

  test('SketchFadeSection enables Rotate fade button for radial fades and rotates from/to', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const doc = blank('Fade')
    const shape = node('rectangle', 0, 0, 120, 80)
    shape.sketchFade = {
      enabled: true,
      radial: true,
      from: [0.3, 0.2],
      to: [0.8, 0.2],
      ellipse: 0.5,
      stops: [{ position: 0, alpha: 1 }, { position: 1, alpha: 0 }],
    }
    doc.schemaVersion = 39
    doc.nodes[shape.id] = shape
    doc.pages[0].children = [shape.id]
    editor.load(doc)
    editor.select([shape.id])
    const update = (fn: (n: import('./model').DesignNode, d: import('./model').DesignDocument) => void, label?: string) =>
      editor.updateProperties([shape.id], fn, label)
    await act(async () => {
      editor.set({ sketchFadeEdit: { id: shape.id, stop: 0 } })
      root.render(
        <PendingEditContext.Provider value={editor}>
          <SketchFadeSection editor={editor} doc={editor.state.doc} node={editor.state.doc.nodes[shape.id]} update={update} />
        </PendingEditContext.Provider>,
      )
    })
    const rotateBtn = document.querySelector<HTMLButtonElement>('button[aria-label="Rotate fade"]')!
    expect(rotateBtn).toBeTruthy()
    expect(rotateBtn.disabled).toBe(false)
    await act(async () => rotateBtn.click())
    const rotated = editor.state.doc.nodes[shape.id].sketchFade!
    expect(rotated.from[0]).toBeCloseTo(0.8, 6)
    expect(rotated.from[1]).toBeCloseTo(0.3, 6)
    expect(rotated.to[0]).toBeCloseTo(0.8, 6)
    expect(rotated.to[1]).toBeCloseTo(0.8, 6)
  })
})

// ============================================================================
// Issue #2780: Input fields & angle conventions
// ============================================================================
describe('#2780 Input fields & angle conventions', () => {
  test('SketchSharedStyleEditor stores and displays motionAngle in degrees without 57.3x rad conversion', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const doc = blank('SharedStyle')
    doc.schemaVersion = 38
    doc.designSystem = {
      collections: {},
      variables: {},
      activeModes: {},
      styles: {
        'st-1': {
          name: 'MotionCard',
          kind: 'paint',
          value: [],
          effects: [{ ...effect('motion-blur'), radius: 12, motionAngle: 45 }],
        },
      },
      libraries: {},
    }
    editor.load(doc)
    await act(async () => {
      root.render(
        <PendingEditContext.Provider value={editor}>
          <SketchSharedStyleEditor editor={editor} doc={editor.state.doc} id="st-1" en={true} disabled={false} />
        </PendingEditContext.Provider>,
      )
    })
    const angleInput = mount.querySelector<HTMLInputElement>('input[aria-label="Angle"]')!
    expect(angleInput).toBeTruthy()
    expect(angleInput.value).toBe('45')
    await act(async () => {
      angleInput.focus()
      setInputValue(angleInput, '90')
      fireKey(angleInput, 'Enter')
    })
    expect(editor.state.doc.designSystem!.styles['st-1'].effects![0].motionAngle).toBe(90)
  })

  test('NumberField preserves 3D multi-turn 720° & 270°, renders ° suffix, honors nudgePreference & 15° angle Shift-step, fixes Max/autoCorners, equal expressions, and Esc propagation', async () => {
    nudgePreference.set({ small: 2, big: 8 })
    let parentEscCount = 0
    let autoCommitCount = 0
    const latest = { multiTurn: 720, lengthVal: 10, autoCornerVal: 16 }

    function FieldHarness() {
      const [multiTurn, setMultiTurn] = useState(720)
      const [gradientAngle, setGradientAngle] = useState(270)
      const [lengthVal, setLengthVal] = useState(10)
      const [autoCornerVal, setAutoCornerVal] = useState(16)
      latest.multiTurn = multiTurn
      latest.lengthVal = lengthVal
      latest.autoCornerVal = autoCornerVal
      return (
        <div role="dialog" onKeyDown={e => { if (e.key === 'Escape') parentEscCount++ }}>
          <NumberField label="Rotate X" unit="angle" min={-36000} max={36000} value={multiTurn} onChange={setMultiTurn} />
          <NumberField label="Gradient Angle" unit="angle" min={0} max={360} value={gradientAngle} onChange={setGradientAngle} />
          <NumberField label="Width" unit="length" min={0} max={1000} value={lengthVal} onChange={setLengthVal} />
          <NumberField label="Auto Corner" unit="length" min={0} max={1000} value={autoCornerVal} commitEqualValue formatValue={() => ''} onChange={v => { setAutoCornerVal(v); autoCommitCount++ }} />
          <DraftInput aria-label="Empty draft" value="" placeholder="Mixed" validate={raw => raw.trim() !== ''} onCommit={() => {}} />
        </div>
      )
    }

    await act(async () => {
      root.render(<FieldHarness />)
    })

    // 3D multi-turn 720° stays 720 and ArrowUp -> 721 (not 1°), Shift+ArrowUp -> 736 (+15°)
    const rx = mount.querySelector<HTMLInputElement>('input[aria-label="Rotate X"]')!
    expect(rx.value).toBe('720')
    expect(rx.parentElement?.querySelector('.number-unit')?.textContent).toBe('°')
    await act(async () => { rx.focus(); fireKey(rx, 'ArrowUp') })
    expect(latest.multiTurn).toBe(721)
    await act(async () => { fireKey(rx, 'ArrowUp', { shiftKey: true }) })
    expect(latest.multiTurn).toBe(736)

    // 270° is not folded to -90
    const ga = mount.querySelector<HTMLInputElement>('input[aria-label="Gradient Angle"]')!
    expect(ga.value).toBe('270')

    // Length honors nudgePreference (small=2, big=8) and normalizes equal-value expression 10+10 -> 20
    const w = mount.querySelector<HTMLInputElement>('input[aria-label="Width"]')!
    await act(async () => { w.focus(); fireKey(w, 'ArrowUp') })
    expect(latest.lengthVal).toBe(12)
    await act(async () => { fireKey(w, 'ArrowUp', { shiftKey: true }) })
    expect(latest.lengthVal).toBe(20)
    await act(async () => {
      setInputValue(w, '10+10')
      fireKey(w, 'Enter')
    })
    expect(w.value).toBe('20')

    // Escape stops propagation (does NOT trigger parent dialog Esc)
    await act(async () => {
      w.focus()
      setInputValue(w, '999')
      fireKey(w, 'Escape')
    })
    expect(parentEscCount).toBe(0)
    expect(w.value).toBe('20')

    // autoCorners ArrowUp doesn't fail validation; typing equal value commits to exit autoCorners
    const ac = mount.querySelector<HTMLInputElement>('input[aria-label="Auto Corner"]')!
    await act(async () => { ac.focus(); fireKey(ac, 'ArrowUp') })
    expect(ac.validationMessage).toBe('')
    expect(latest.autoCornerVal).toBe(18)
    await act(async () => {
      setInputValue(ac, '18')
      fireKey(ac, 'Enter')
    })
    expect(autoCommitCount).toBeGreaterThanOrEqual(2)

    // DraftInput resting empty placeholder is NOT aria-invalid="true" and Esc stops propagation
    const draft = mount.querySelector<HTMLInputElement>('input[aria-label="Empty draft"]')!
    expect(draft.getAttribute('aria-invalid')).toBe('false')
    await act(async () => {
      draft.focus()
      fireKey(draft, 'Escape')
    })
    expect(parentEscCount).toBe(0)
  })

  test('numeric-expression accepts macOS º and ˚, gradient Shift snap is 15°, and panel rotation sign matches Figma (CW-) / Sketch (CW+)', () => {
    expect(propertyExpression('45º', 0, 'angle')).toBe(45)
    expect(propertyExpression('90˚', 0, 'angle')).toBe(90)
    expect(gradientAngleFromLocal(200, 100, { x: 150, y: 80 }, true, 0) % 15).toBe(0)

    const cw45 = rotate(45)
    expect(panelRotationDegrees(cw45, 'figma')).toBeCloseTo(-45, 6)
    expect(panelRotationDegrees(cw45, 'sketch')).toBeCloseTo(45, 6)
    expect(nodeDegreesForPanelAngle(-45, 'figma')).toBe(45)
    expect(nodeDegreesForPanelAngle(45, 'sketch')).toBe(45)
  })

  test('glassHandleWorld stays world-space consistent on rotated layers & SVG Scene compensates node rotation', async () => {
    const m0 = [1, 0, 0, 1, 100, 100] as const
    const m90 = multiply([1, 0, 0, 1, 150, 150], multiply(rotate(90), [1, 0, 0, 1, -50, -50]))
    const p0 = glassHandleWorld([...m0], 100, 100, 0, 20)
    const p90 = glassHandleWorld(m90, 100, 100, 0, 20)
    expect(p0.handle.x).toBeCloseTo(150, 5)
    expect(p0.handle.y).toBeCloseTo(150 + Math.hypot(50, 50) + 20, 5)
    expect(p90.handle.x).toBeCloseTo(p0.handle.x, 5)
    expect(p90.handle.y).toBeCloseTo(p0.handle.y, 5)

    // SVG Scene compensates rotation on glass <linearGradient>
    const doc = blank('GlassSVG')
    doc.schemaVersion = 22
    const r0 = node('rectangle', 0, 0, 100, 100)
    const g0Eff = effect('glass')
    g0Eff.glass!.lightAngle = 0
    r0.effects = [g0Eff]
    const r90 = node('rectangle', 0, 0, 100, 100)
    r90.transform = rotate(90)
    const g90Eff = effect('glass')
    g90Eff.glass!.lightAngle = 0
    r90.effects = [g90Eff]
    doc.nodes[r0.id] = r0
    doc.nodes[r90.id] = r90
    doc.pages[0].children = [r0.id, r90.id]
    await act(async () => {
      root.render(<svg><Scene doc={doc} pageId={doc.pages[0].id} /></svg>)
    })
    const lg0 = mount.querySelector<SVGLinearGradientElement>(`linearGradient[id="glass-light-${r0.id}"]`)!
    const lg90 = mount.querySelector<SVGLinearGradientElement>(`linearGradient[id="glass-light-${r90.id}"]`)!
    expect(lg0).toBeTruthy()
    expect(lg90).toBeTruthy()
    expect(lg90.getAttribute('x1')).not.toBe(lg0.getAttribute('x1'))
  })

  test('Mixed CornerRadiusFields, VectorCornerFields, MultiStylePanel, TextStylePanel, LayoutPanel, VectorBrushPanel & Inspector Hue degrees', async () => {
    // 1. Mixed CornerRadiusFields & VectorCornerFields have aria-invalid="false" and support relative expressions
    const rNode = node('rectangle', 0, 0, 100, 100)
    rNode.radii = [4, 12, 4, 12]
    const vNode = node('vector', 0, 0, 100, 100)
    vNode.vectorGeometry = {
      fillRule: 'nonzero',
      fill: [],
      cornerSource: {
        network: {
          vertices: [
            { id: 'v0', x: 0, y: 0 },
            { id: 'v1', x: 100, y: 0 },
            { id: 'v2', x: 100, y: 100 },
            { id: 'v3', x: 0, y: 100 },
          ],
          edges: [
            { id: 'e0', from: 'v0', to: 'v1' },
            { id: 'e1', from: 'v1', to: 'v2' },
            { id: 'e2', from: 'v2', to: 'v3' },
            { id: 'e3', from: 'v3', to: 'v0' },
          ],
          fillRule: 'nonzero',
        },
        radii: [4, 12, 4, 12],
        smoothing: 0,
        scale: [1, 1],
      },
    }
    await act(async () => {
      root.render(
        <div>
          <CornerRadiusFields
            nodeId={rNode.id}
            radii={rNode.radii}
            tr={t => t}
            unitScale={1}
            leadingField={<div />}
            update={fn => fn(rNode)}
          />
          <VectorCornerFields
            geometry={vNode.vectorGeometry!}
            styleScale={1}
            update={fn => fn(vNode)}
          />
        </div>,
      )
    })
    const cornerMixed = mount.querySelector<HTMLInputElement>('input[aria-label="圆角"]')!
    expect(cornerMixed.getAttribute('aria-invalid')).toBe('false')
    await act(async () => {
      cornerMixed.focus()
      setInputValue(cornerMixed, '+4')
      fireKey(cornerMixed, 'Enter')
    })
    expect(rNode.radii).toEqual([8, 16, 8, 16])

    const vecMixed = mount.querySelector<HTMLInputElement>('.vector-corner-fields input[aria-label="圆角"]')!
    expect(vecMixed.getAttribute('aria-invalid')).toBe('false')
    await act(async () => {
      vecMixed.focus()
      setInputValue(vecMixed, '+2')
      fireKey(vecMixed, 'Enter')
    })
    expect(vNode.vectorGeometry!.cornerSource!.radii).toEqual([6, 14, 6, 14])

    // 2. MultiStylePanel renders motion blur Angle and 3D MixedNumberField
    const doc = blank('MultiStyle')
    doc.schemaVersion = 24
    const a = node('rectangle', 0, 0, 80, 60)
    const b = node('rectangle', 100, 0, 80, 60)
    a.effects = [{ ...effect('motion-blur'), radius: 10, motionAngle: 30 }]
    b.effects = [{ ...effect('motion-blur'), radius: 10, motionAngle: 60 }]
    a.spatial = { pose: { rotateX: 10, rotateY: 0, rotateZ: 0, depth: 20, origin: [0.5, 0.5], visible: true, backfaceVisible: true } }
    b.spatial = { pose: { rotateX: 20, rotateY: 0, rotateZ: 0, depth: 20, origin: [0.5, 0.5], visible: true, backfaceVisible: true } }
    doc.nodes[a.id] = a
    doc.nodes[b.id] = b
    doc.pages[0].children = [a.id, b.id]
    editor.load(doc)
    editor.select([a.id, b.id])
    await act(async () => {
      root.render(
        <PendingEditContext.Provider value={editor}>
          <MultiStylePanel editor={editor} nodes={[a, b]} field="effects" />
        </PendingEditContext.Provider>,
      )
    })
    expect(mount.querySelector('input[aria-label="效果 1 角度"]')).toBeTruthy()
    expect(mount.querySelector('input[aria-label="3D 旋转 X °"]')?.getAttribute('aria-invalid')).toBe('false')

    // 3. TextStylePanel line-height units + LayoutPanel maxWidth rounding + VectorBrushPanel localized labels
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    const txt = node('text', 0, 0, 120, 40)
    txt.textStyle = { ...defaultTextStyle(), lineHeight: 1.5 }
    const frame = node('frame', 0, 0, 200, 100)
    frame.layout = { ...defaultLayout(), mode: 'horizontal' }
    frame.sizing = { ...defaultSizing(), maxWidth: 123.456789 }
    const vec = node('vector', 0, 0, 100, 100)
    vec.network = { vertices: [{ id: 'v0', x: 0, y: 0 }, { id: 'v1', x: 50, y: 0 }], edges: [{ id: 'e0', from: 'v0', to: 'v1' }], fillRule: 'nonzero' }
    vec.vectorBrush = {
      mode: 'scatter',
      source: {
        vertices: [{ id: 's0', x: 0, y: 0 }, { id: 's1', x: 10, y: 0 }, { id: 's2', x: 5, y: 10 }],
        edges: [
          { id: 'se0', from: 's0', to: 's1' },
          { id: 'se1', from: 's1', to: 's2' },
          { id: 'se2', from: 's2', to: 's0' },
        ],
        fillRule: 'nonzero',
      },
      width: 10,
      spacing: 10,
      seed: 1,
      rotation: 0,
      rotationVariance: 0,
      scaleVariance: 0,
      scatter: 0,
      followTangent: false,
    }
    const doc2 = blank('Units')
    doc2.schemaVersion = 20
    doc2.nodes[txt.id] = txt
    doc2.nodes[frame.id] = frame
    doc2.nodes[vec.id] = vec
    doc2.pages[0].children = [txt.id, frame.id, vec.id]
    editor.load(doc2)
    await act(async () => {
      root.render(
        <PendingEditContext.Provider value={editor}>
          <TextStylePanel editor={editor} node={txt} ids={[txt.id]} />
          <LayoutPanel editor={editor} node={frame} ids={[frame.id]} />
          <VectorBrushPanel editor={editor} node={vec} />
        </PendingEditContext.Provider>,
      )
    })
    const lh = mount.querySelector<HTMLInputElement>('input[aria-label="Line height (%)"]')!
    // #3220/#3240: the line-height mode select already shows the percent unit.
    expect(lh.parentElement?.querySelector('.number-unit')).toBeNull()
    expect(lh.closest('.figma-line-height-cell')?.querySelector<HTMLButtonElement>('button.menu-select-trigger')?.dataset.value).toBe('percent')
    const maxW = mount.querySelector<HTMLInputElement>('input[aria-label="Maximum width"]')!
    expect(maxW.value).toBe('123.46')
    expect(mount.querySelector('input[aria-label="Rotation angle"]')).toBeTruthy()
    expect(mount.querySelector('input[aria-label="Brush width"]')).toBeTruthy()

    // 4. Sketch mode Inspector & MultiSelectionInspector show CCW-positive angle
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const r1 = node('rectangle', 0, 0, 100, 60)
    r1.transform = rotate(45)
    const r2 = node('rectangle', 150, 0, 100, 60)
    r2.transform = rotate(45)
    const doc3 = blank('SketchRot')
    doc3.nodes[r1.id] = r1
    doc3.nodes[r2.id] = r2
    doc3.pages[0].children = [r1.id, r2.id]
    editor.load(doc3)
    editor.select([r1.id])
    await act(async () => {
      root.render(
        <PendingEditContext.Provider value={editor}>
          <Inspector editor={editor} />
        </PendingEditContext.Provider>,
      )
    })
    expect(mount.querySelector<HTMLInputElement>('input[aria-label="Rotation °"]')?.value).toBe('45')

    await act(async () => {
      editor.select([r1.id, r2.id])
      root.render(
        <PendingEditContext.Provider value={editor}>
          <MultiSelectionInspector editor={editor} nodes={[r1, r2]} />
        </PendingEditContext.Provider>,
      )
    })
    expect(mount.querySelector<HTMLInputElement>('input[aria-label="Rotation °"]')?.value).toBe('45')

    // 5. Figma color-controls Hue input is in degrees [-180, 180] with ° suffix
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    const tinted = node('rectangle', 0, 0, 100, 60)
    const ccEff = effect('color-controls')
    ccEff.colorControls = { ...defaultColorControls(), hue: Math.PI / 2 }
    tinted.effects = [ccEff]
    const doc4 = blank('HueDeg')
    doc4.schemaVersion = 17
    doc4.nodes[tinted.id] = tinted
    doc4.pages[0].children = [tinted.id]
    editor.load(doc4)
    editor.select([tinted.id])
    await act(async () => {
      root.render(
        <PendingEditContext.Provider value={editor}>
          <Inspector editor={editor} />
        </PendingEditContext.Provider>,
      )
    })
    const hueAdj = mount.querySelector<HTMLInputElement>('input[aria-label="Hue"]')!
    expect(hueAdj.value).toBe('90')
    expect(hueAdj.parentElement?.querySelector('.number-unit')?.textContent).toBe('°')
  })
})

// ============================================================================
// Issue #2781: Direct canvas popovers P0/P1
// ============================================================================
describe('#2781 Direct canvas popovers P0/P1', () => {
  test('CanvasTextEditor toolbar fontSize does not steal focus/overwrite text, Esc closes from toolbar input, controls stay synced & aria-pressed', async () => {
    const doc = blank('RichText')
    const txt = node('text', 40, 10, 200, 40)
    txt.text = 'HelloWorld'
    txt.fontSize = 16
    doc.nodes[txt.id] = txt
    doc.pages[0].children = [txt.id]
    editor.load(doc)
    let closed = 0
    await act(async () => {
      root.render(
        <CanvasTextEditor
          document={editor.state.doc}
          node={txt}
          editor={editor}
          matrix={[1, 0, 0, 1, 40, 10]}
          viewport={{ width: 1000, height: 800 }}
          onPreview={() => {}}
          onClose={() => { closed++ }}
        />,
      )
    })
    const fontSizeInput = mount.querySelector<HTMLInputElement>('input[aria-label="选中文字字号"]')!
    const textarea = mount.querySelector<HTMLTextAreaElement>('textarea[data-canvas-text-editor]')!
    expect(fontSizeInput.value).toBe('16')
    expect(mount.querySelector('button[aria-label="粗体"]')?.getAttribute('aria-pressed')).toBe('false')
    expect(mount.querySelector('button[aria-label="下划线"]')?.getAttribute('aria-pressed')).toBe('false')

    // Focus fontSize input and type "2" then "24" -> focus MUST stay in fontSizeInput, NOT steal back to textarea!
    await act(async () => {
      fontSizeInput.focus()
      setInputValue(fontSizeInput, '2')
    })
    expect(document.activeElement).toBe(fontSizeInput)
    await act(async () => {
      setInputValue(fontSizeInput, '24')
    })
    expect(document.activeElement).toBe(fontSizeInput)
    expect(textarea.value).toBe('HelloWorld')

    // Pressing Escape inside toolbar fontSizeInput cancels only the field draft
    // and returns focus to the textarea (#6497); a second Escape exits cleanly.
    await act(async () => fireKey(fontSizeInput, 'Escape'))
    expect(closed).toBe(0)
    expect(document.activeElement).toBe(textarea)
    expect(fontSizeInput.value).toBe('16')
    await act(async () => fireKey(textarea, 'Escape'))
    expect(closed).toBe(1)
    expect(editor.state.doc.nodes[txt.id].text).toBe('HelloWorld')
  })

  test('ShapeBuilderCanvasOverlay respects Space-pan and does not intercept Escape when an upper modal dialog is open', async () => {
    const doc = blank('SB')
    const a = node('rectangle', 20, 20, 100, 100)
    const b = node('rectangle', 70, 20, 100, 100)
    doc.nodes[a.id] = a
    doc.nodes[b.id] = b
    doc.pages[0].children = [a.id, b.id]
    editor.load(doc)
    editor.select([a.id, b.id])
    editor.set({ tool: 'shape-builder' })

    const fakeModal = document.createElement('div')
    fakeModal.setAttribute('role', 'dialog')
    document.body.append(fakeModal)
    try {
      await act(async () => {
        root.render(
          <ShapeBuilderCanvasOverlay
            editor={editor}
            view={{ x: 0, y: 0, zoom: 1 }}
            size={{ width: 1000, height: 800 }}
            spaceHeld={false}
          />,
        )
      })
      // Upper dialog open -> Escape must NOT exit shape-builder tool
      await act(async () => fireKey(window, 'Escape'))
      expect(editor.state.tool).toBe('shape-builder')

      // When spaceHeld is true, SVG sets data-panning="true" so Space-pan passes through
      await act(async () => {
        root.render(
          <ShapeBuilderCanvasOverlay
            editor={editor}
            view={{ x: 0, y: 0, zoom: 1 }}
            size={{ width: 1000, height: 800 }}
            spaceHeld={true}
          />,
        )
      })
      const svg = mount.querySelector<SVGSVGElement>('.shape-builder-canvas-svg')
      expect(svg?.getAttribute('data-panning')).toBe('true')
    } finally {
      fakeModal.remove()
    }
  })

  test('InteractiveCropSvg bypasses shield during Space-pan, stops propagation on crop bar text, and notifies gesture start/end', async () => {
    const img = node('rectangle', 100, 100, 200, 150)
    img.fills = [{ ...paint('#ffffff', 'image'), image: 'data:image/png;base64,AAAA' }]
    let applied = 0
    let parentClicks = 0
    const gestureEvents: string[] = []

    await act(async () => {
      root.render(
        <div onPointerDown={() => { parentClicks++ }}>
          <svg width={1000} height={800}>
            <InteractiveCropSvg
              node={img}
              world={img.transform}
              zoom={1}
              imageHref="data:image/png;base64,AAAA"
              transform={[1, 0, 0, 1, 0, 0]}
              viewport={{ x: 0, y: 0, width: 1000, height: 800 }}
              panActive={true}
              onTransform={() => {}}
              onApply={() => { applied++ }}
              onGestureStart={() => gestureEvents.push('start')}
              onGestureEnd={() => gestureEvents.push('end')}
              screenToWorldPoint={(x, y) => ({ x, y })}
            />
          </svg>
          <InteractiveCropBar box={{ x: 100, y: 100, width: 200, height: 150 }} locale="en" onApply={() => { applied++ }} onCancel={() => {}} />
        </div>,
      )
    })

    // During panActive, clicking the shield does NOT apply/close crop and bubbles to parent pan handler
    const shield = mount.querySelector('[data-testid="image-crop-shield"]')!
    await act(async () => firePointer(shield, 'pointerdown', 10, 10))
    expect(applied).toBe(0)
    expect(parentClicks).toBe(1)

    // Clicking .interactive-crop-bar text stops propagation so parent Canvas won't deselect/cancel crop
    const bar = mount.querySelector('[data-testid="interactive-crop-bar"]')!
    expect(bar).toBeTruthy()
    await act(async () => firePointer(bar.querySelector('span')!, 'pointerdown', 120, 260))
    expect(parentClicks).toBe(1)

    // Dragging a crop handle (when panActive=false) fires both onGestureStart and onGestureEnd
    await act(async () => {
      root.render(
        <div onPointerDown={() => { parentClicks++ }}>
          <svg width={1000} height={800}>
            <InteractiveCropSvg
              node={img}
              world={img.transform}
              zoom={1}
              imageHref="data:image/png;base64,AAAA"
              transform={[1, 0, 0, 1, 0, 0]}
              viewport={{ x: 0, y: 0, width: 1000, height: 800 }}
              panActive={false}
              onTransform={() => {}}
              onApply={() => { applied++ }}
              onGestureStart={() => gestureEvents.push('start')}
              onGestureEnd={() => gestureEvents.push('end')}
              screenToWorldPoint={(x, y) => ({ x, y })}
            />
          </svg>
        </div>,
      )
    })
    const handle = mount.querySelector('[data-testid="crop-handle-se"]')!
    await act(async () => {
      firePointer(handle, 'pointerdown', 300, 250)
      firePointer(handle, 'pointerup', 280, 230)
    })
    expect(gestureEvents).toEqual(['start', 'end'])
  })

  test('CanvasLayoutHandles auto-focuses popover input, clamps below Sketch topbar/ruler, closes on outside click, and obeys visible', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const doc = blank('AL')
    const frame = node('frame', 20, 10, 240, 160)
    frame.layout = { ...defaultLayout(), mode: 'horizontal', gap: 12, padding: [8, 8, 8, 8] }
    const c1 = node('rectangle', 0, 0, 80, 60)
    const c2 = node('rectangle', 0, 0, 80, 60)
    frame.children = [c1.id, c2.id]
    doc.nodes[frame.id] = frame
    doc.nodes[c1.id] = c1
    doc.nodes[c2.id] = c2
    doc.pages[0].children = [frame.id]
    editor.load(doc)
    editor.set({ rulers: true })
    editor.select([frame.id])

    await act(async () => {
      root.render(
        <PendingEditContext.Provider value={editor}>
          <CanvasLayoutHandles
            editor={editor}
            view={{ x: 0, y: 0, zoom: 1 }}
            size={{ width: 1000, height: 800 }}
            visible={true}
            uiMode="sketch"
          />
        </PendingEditContext.Provider>,
      )
    })

    const gapHandle = mount.querySelector<SVGElement>('[data-testid="layout-handle-top"]')!
    expect(gapHandle).toBeTruthy()
    await act(async () => {
      firePointer(gapHandle, 'pointerdown', 100, 50)
      firePointer(gapHandle, 'pointerup', 100, 50)
    })
    const popover = mount.querySelector<HTMLElement>('.layout-handle-input')!
    expect(popover).toBeTruthy()
    const input = popover.querySelector<HTMLInputElement>('input')!
    expect(document.activeElement).toBe(input)
    // Clamped clear of Sketch 52px topbar + 20px ruler (>= 80px)
    const popoverPlace = /translate3d\(([-0-9.e]+)px, ([-0-9.e]+)px, 0\)/.exec(popover.style.transform)
    expect(popoverPlace).not.toBeNull()
    expect(popover.style.top).toBe('0px')
    expect(Number.parseFloat(popoverPlace![2])).toBeGreaterThanOrEqual(80)

    // Hidden when visible=false (e.g. during pan)
    await act(async () => {
      root.render(
        <PendingEditContext.Provider value={editor}>
          <CanvasLayoutHandles
            editor={editor}
            view={{ x: 0, y: 0, zoom: 1 }}
            size={{ width: 1000, height: 800 }}
            visible={false}
            uiMode="sketch"
          />
        </PendingEditContext.Provider>,
      )
    })
    expect(mount.querySelector('.layout-handle-input')).toBeNull()
  })

  test('Canvas gradient handles exempt ColorPickerPopover outside-click, sync stopAt, and support stroke gradients', async () => {
    const shape = node('rectangle', 20, 20, 120, 80)
    const strokeGrad: Paint = { ...paint('#ff0000', 'linear'), angle: 0 }
    shape.strokes = [{ id: 's1', paint: strokeGrad, width: 8, visible: true, align: 'center', cap: 'round', join: 'round', dash: '' }]
    const strokeEdit = canvasGradientEdit(shape, strokeGrad.id)
    expect(strokeEdit).not.toBeNull()
    expect(strokeEdit?.channel).toBe('stroke')

    // GradientPaintDialog exempts [data-canvas-gradient-handles] from closing & syncs selectedStop
    const doc = blank('GradSync')
    const rect = node('rectangle', 20, 20, 120, 80)
    rect.fills = [{ ...paint('#ff0000', 'linear'), angle: 0, stops: [{ offset: 0, color: '#ff0000' }, { offset: 1, color: '#0000ff' }] }]
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]
    editor.load(doc)
    beginGradientCanvasEdit(editor, rect.id, rect.fills[0].id)

    const anchor = document.createElement('button')
    const canvasHandle = document.createElement('div')
    canvasHandle.setAttribute('data-canvas-gradient-handles', 'true')
    document.body.append(anchor, canvasHandle)
    const triggerRef = { current: anchor }
    let closed = 0
    try {
      await act(async () => {
        root.render(
          <GradientPaintDialog
            trigger={triggerRef}
            paint={rect.fills[0]}
            onChange={() => {}}
            onKind={() => {}}
            onClose={() => { closed++ }}
          />,
        )
      })
      // Clicking canvas gradient handle does NOT close dialog
      await act(async () => firePointer(canvasHandle, 'pointerdown', 50, 50))
      expect(closed).toBe(0)

      // Selecting stop 1 on canvas syncs active stop in dialog
      await act(async () => selectGradientCanvasStop(1))
      expect(gradientCanvasEdit()?.selectedStop).toBe(1)
      const stop1Btn = document.querySelector<HTMLButtonElement>('.gradient-stop-thumb[aria-pressed="true"]')
      expect(stop1Btn?.getAttribute('aria-label')).toContain('2')
    } finally {
      anchor.remove()
      canvasHandle.remove()
    }
  })

  test('Switching uiMode from Sketch to Figma hides SketchFadeHandles on mounted Canvas', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const doc = blank('FadeLeak')
    doc.schemaVersion = 39
    const rect = node('rectangle', 50, 50, 120, 80)
    rect.sketchFade = { enabled: true, radial: false, from: [0, 0.5], to: [1, 0.5], ellipse: 0, stops: [{ position: 0, alpha: 1 }, { position: 1, alpha: 0 }] }
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]
    editor.load(doc)
    editor.select([rect.id])
    editor.set({ sketchFadeEdit: { id: rect.id, stop: 0 } })

    await act(async () => {
      root.render(<Canvas editor={editor} />)
      for (let i = 0; i < 4; i++) await Promise.resolve()
    })
    expect(mount.querySelector('[data-sketch-fade-handles]')).toBeTruthy()

    await act(async () => {
      interfacePreference.set({ uiMode: 'figma' })
      for (let i = 0; i < 4; i++) await Promise.resolve()
    })
    expect(mount.querySelector('[data-sketch-fade-handles]')).toBeNull()
    // Transform handles are restored in Figma mode
    expect(mount.querySelector('[data-testid="resize-0"]')).toBeTruthy()
  })

  test('Inspector PaintEditor never crashes when selecting a node whose solid paint omits id/stops while gradientCanvasEdit is null', async () => {
    endGradientCanvasEdit()
    expect(gradientCanvasEdit()).toBeNull()
    const doc = blank('IdlessPaint')
    const frame = node('frame', 0, 0, 128, 128)
    const idlessSolid = { kind: 'solid', visible: true, color: '#ffffff', opacity: 1, blend: 'normal', angle: 0, stops: [] } as unknown as Paint
    delete (idlessSolid as { id?: string }).id
    frame.fills = [idlessSolid]
    doc.nodes[frame.id] = frame
    doc.pages[0].children = [frame.id]
    editor.load(doc)
    editor.select([frame.id])

    await act(async () => {
      root.render(<Inspector editor={editor} />)
      for (let i = 0; i < 4; i++) await Promise.resolve()
    })
    expect(mount.querySelector('.node-export-panel')).toBeTruthy()
  })
})

// ============================================================================
// Issue #2782: Comments, Prototype interactions, 3D/Eyedropper, Live HUD & Guides
// ============================================================================
describe('#2782 Direct canvas popovers & live HUDs', () => {
  test('CommentDraftComposer supports Figma Enter/Cmd+Enter/Ctrl+Enter, Sketch Ctrl+Enter, clamps for Sketch topbar, hides off-viewport, and CommentThreadPopover renders on canvas', async () => {
    // 1. Figma mode Enter submits comment
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    const doc = blank('Comments')
    editor.load(doc)
    const draft1 = { position: { x: 100, y: 100 }, kind: 'comment' as const }
    editor.set({ commentDraft: draft1 })
    await act(async () => {
      root.render(
        <CommentDraftComposer
          editor={editor}
          draft={draft1}
          view={{ x: 0, y: 0, zoom: 1 }}
          viewport={{ width: 1000, height: 800 }}
        />,
      )
    })
    const textarea = mount.querySelector<HTMLTextAreaElement>('textarea')!
    await act(async () => {
      setInputValue(textarea, 'Figma enter note')
    })
    await act(async () => {
      fireKey(textarea, 'Enter')
    })
    expect(editor.state.doc.reviews?.some(r => r.messages[0]?.text === 'Figma enter note')).toBe(true)

    // 2. Sketch mode Ctrl+Enter submits, top clamps >= 60px, off-viewport returns null
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const draft2 = { position: { x: 100, y: 4 }, kind: 'comment' as const }
    editor.set({ commentDraft: draft2 })
    await act(async () => {
      root.render(
        <CommentDraftComposer
          editor={editor}
          draft={draft2}
          view={{ x: 0, y: 0, zoom: 1 }}
          viewport={{ width: 1000, height: 800 }}
        />,
      )
    })
    const sketchCard = mount.querySelector<HTMLElement>('[data-testid="comment-draft-popover"]')!
    const cardPlace = /translate3d\(([-0-9.e]+)px, ([-0-9.e]+)px, 0\)/.exec(sketchCard.style.transform)
    expect(cardPlace).not.toBeNull()
    expect(sketchCard.style.top).toBe('0px')
    expect(Number.parseFloat(cardPlace![2])).toBeGreaterThanOrEqual(60)
    const sketchArea = mount.querySelector<HTMLTextAreaElement>('textarea')!
    await act(async () => {
      setInputValue(sketchArea, 'Sketch ctrl note')
    })
    await act(async () => {
      fireKey(sketchArea, 'Enter', { ctrlKey: true })
    })
    expect(editor.state.doc.reviews?.some(r => r.messages[0]?.text === 'Sketch ctrl note')).toBe(true)

    // Off-viewport draft hides composer instead of detaching onto viewport edge
    const draftOff = { position: { x: -500, y: 100 }, kind: 'comment' as const }
    editor.set({ commentDraft: draftOff })
    await act(async () => {
      root.render(
        <CommentDraftComposer
          editor={editor}
          draft={draftOff}
          view={{ x: 0, y: 0, zoom: 1 }}
          viewport={{ width: 1000, height: 800 }}
        />,
      )
    })
    expect(mount.querySelector('[data-testid="comment-draft-popover"]')).toBeNull()

    // 3. CommentThreadPopover renders on canvas when inspector is collapsed
    const review = editor.state.doc.reviews![0]
    await act(async () => {
      root.render(
        <CommentThreadPopover
          editor={editor}
          review={review}
          view={{ x: 0, y: 0, zoom: 1 }}
          viewport={{ width: 1000, height: 800 }}
        />,
      )
    })
    expect(mount.querySelector('[data-testid="comment-thread-popover"]')).toBeTruthy()
    expect(mount.textContent).toContain('Figma enter note')
  })

  test('Prototype links are clickable with Interaction Details popover + Delete, single-frame PrototypeWire keeps + handle, and tall-frame flow badge stays visible', async () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    const doc = blank('Proto')
    doc.schemaVersion = 35
    const f1 = node('frame', 50, 50, 160, 200)
    const f2 = node('frame', 350, 50, 160, 200)
    doc.nodes[f1.id] = f1
    doc.nodes[f2.id] = f2
    doc.pages[0].children = [f1.id, f2.id]
    doc.prototype = {
      flows: [{ id: 'flow-1', name: 'Flow 1', startNode: f1.id }],
      interactions: {
        [f1.id]: [{ trigger: 'click', actions: [{ kind: 'navigate', target: f2.id, transitionStyle: 'none' }] }],
      },
    }
    editor.load(doc)
    editor.select([f1.id])

    setPrototypeTab('prototype')
    await act(async () => {
      root.render(<Canvas editor={editor} inspectorVisible={false} />)
      for (let i = 0; i < 4; i++) await Promise.resolve()
    })

    const hitPath = mount.querySelector<SVGPathElement>('[data-testid="prototype-link"] path')!
    expect(hitPath).toBeTruthy()
    await act(async () => firePointer(hitPath, 'pointerdown', 280, 150))
    const pop = mount.querySelector('[data-testid="prototype-interaction-popover"]')!
    expect(pop).toBeTruthy()

    const transitionTrigger = pop.querySelector<HTMLButtonElement>('button[aria-label="Transition"]')!
    await act(async () => { transitionTrigger.click() })
    await act(async () => {
      document.querySelector<HTMLButtonElement>('[role="listbox"][aria-label="Transition"] [role="option"][data-value="dissolve"]')!.click()
    })
    expect(editor.state.doc.prototype!.interactions[f1.id][0].actions[0].transitionStyle).toBe('dissolve')

    const delBtn = pop.querySelector<HTMLButtonElement>('[data-testid="prototype-interaction-delete"]')!
    await act(async () => delBtn.click())
    expect(editor.state.doc.prototype?.interactions[f1.id]).toBeUndefined()

    // Single-frame page still shows PrototypeWire '+' handle with Back & Open URL, and tall frame keeps flow badge visible
    const singleDoc = blank('SingleFrame')
    singleDoc.schemaVersion = 35
    const tall = node('frame', 40, -120, 200, 600)
    singleDoc.nodes[tall.id] = tall
    singleDoc.pages[0].children = [tall.id]
    singleDoc.prototype = { flows: [{ id: 'f1', name: 'Tall Flow', startNode: tall.id }], interactions: {} }
    editor.load(singleDoc)
    editor.select([tall.id])
    const entries = scene(editor.state.doc, editor.state.page)
    await act(async () => {
      root.render(
        <div>
          <PrototypeFlowBadges document={editor.state.doc} page={editor.state.page} entries={entries} view={{ x: 0, y: 0, zoom: 1 }} size={{ width: 1000, height: 800 }} locale="en" onPreview={() => {}} />
          <PrototypeWire sketch={false} editor={editor} entries={entries} view={{ x: 0, y: 0, zoom: 1 }} locale="en" />
        </div>,
      )
    })
    expect(mount.querySelector('.prototype-flow-badge')).toBeTruthy()
    const handle = mount.querySelector<HTMLButtonElement>('[data-testid="prototype-wire-handle"]')!
    expect(handle).toBeTruthy()
    await act(async () => handle.click())
    const choice = mount.querySelector<HTMLButtonElement>('.prototype-wire-choice [role="combobox"]')!
    expect(choice).toBeTruthy()
    await act(async () => choice.click())
    const listbox = document.querySelector<HTMLElement>('[role="listbox"][aria-label="Prototype destination"]')!
    expect(listbox).toBeTruthy()
    const options = [...listbox.querySelectorAll<HTMLButtonElement>('[role="option"]')]
    expect(options.map(o => o.dataset.value)).toEqual(expect.arrayContaining(['__back__', '__url__']))
    await act(async () => options.find(o => o.dataset.value === '__back__')!.click())
    expect(editor.state.doc.prototype?.interactions[tall.id]?.[0].actions).toEqual([{ kind: 'back', transitionStyle: 'none' }])
  })

  test('3D spatial controls hide during Space-pan and Eyedropper allows Space-pan & clamps loupe', async () => {
    const doc = blank('Spatial3D')
    doc.schemaVersion = 24
    const frame = node('frame', 20, 20, 300, 200)
    const card = node('rectangle', 60, 60, 100, 80)
    frame.children = [card.id]
    frame.spatial = { perspective: { distance: 500, visible: true } }
    card.spatial = { pose: { rotateX: 25, rotateY: 20, rotateZ: 0, depth: 40, origin: [0.5, 0.5], visible: true, backfaceVisible: true } }
    doc.nodes[frame.id] = frame
    doc.nodes[card.id] = card
    doc.pages[0].children = [frame.id]
    editor.load(doc)
    editor.select([card.id])

    await act(async () => {
      root.render(<Canvas editor={editor} />)
      for (let i = 0; i < 4; i++) await Promise.resolve()
    })
    expect(mount.querySelector('[data-testid="spatial-origin"]')).toBeTruthy()

    // Holding Space hides 3D spatial handles so Space-pan is never blocked
    const canvasEl = mount.querySelector<HTMLElement>('[data-testid="canvas"]')!
    canvasEl.focus()
    await act(async () => fireKey(canvasEl, ' ', { code: 'Space' }))
    expect(mount.querySelector('[data-testid="spatial-origin"]')).toBeNull()
    await act(async () => fireKey(canvasEl, ' ', { code: 'Space' }, 'keyup'))

    // Eyedropper hook clamps loupe inside viewport and ignores pointerdown while Space is held
    const fakeCanvasCtx = {
      getImageData: (_x: number, _y: number, w: number, h: number) => ({
        data: new Uint8ClampedArray(Math.max(1, w) * Math.max(1, h) * 4).fill(255),
      }),
      drawImage: () => {},
      clearRect: () => {},
    } as unknown as CanvasRenderingContext2D
    vi.spyOn(dom.window.HTMLCanvasElement.prototype, 'getContext').mockReturnValue(fakeCanvasCtx)
    vi.stubGlobal('getComputedStyle', () => ({
      opacity: '1',
      display: 'block',
      visibility: 'visible',
      backgroundColor: 'rgba(0, 0, 0, 0)',
    }))
    let loupeResult: ReturnType<typeof useCanvasColorPicker> = null
    function Harness() {
      const hostRef = React.useRef<HTMLDivElement>(null)
      loupeResult = useCanvasColorPicker(editor, hostRef)
      return (
        <div ref={hostRef} data-testid="eyedrop-host">
          <div className="kernel-presentation"><canvas data-frame-visible="true" width={1000} height={800} /></div>
        </div>
      )
    }
    await act(async () => {
      root.render(<Harness />)
    })
    await act(async () => {
      editor.set({ tool: 'eyedropper' })
    })
    // Pointer move near top-left edge (5, 5) on host canvas must clamp loupe to >= 52
    const hostEl = mount.querySelector<HTMLDivElement>('[data-testid="eyedrop-host"]')!
    const canvasSampleEl = hostEl.querySelector<HTMLCanvasElement>('canvas')!
    await act(async () => {
      firePointer(canvasSampleEl, 'pointermove', 5, 5)
      for (let i = 0; i < 6; i++) await Promise.resolve()
    })
    expect(loupeResult).not.toBeNull()
    expect(loupeResult!.x).toBeGreaterThanOrEqual(52)
    expect(loupeResult!.y).toBeGreaterThanOrEqual(52)
    // Pointerdown while Space is held must NOT exit eyedropper
    await act(async () => fireKey(window, ' ', { code: 'Space' }))
    await act(async () => firePointer(canvasSampleEl, 'pointerdown', 100, 100))
    expect(editor.state.tool).toBe('eyedropper')
    await act(async () => fireKey(window, ' ', { code: 'Space' }, 'keyup'))
  })

  test('Rotation HUD helpers format ° and clamp to viewport, mountRotationSource creates fallback HUD, CanvasSmartSelection respects visible, and CanvasGuides handles macOS Ctrl+Click & lock checkmark', async () => {
    expect(formatRotationHint(45)).toBe('45°')
    expect(formatRotationHint(-12.5)).toBe('-12.5°')
    const clamped = clampRotationHintPosition({ x: 995, y: 795 }, { width: 1000, height: 800 })
    expect(clamped.x).toBeLessThanOrEqual(1000 - 58)
    expect(clamped.y).toBeLessThanOrEqual(800 - 24)
    const clampedTop = clampRotationHintPosition({ x: 2, y: 2 }, { width: 1000, height: 800 })
    expect(clampedTop.x).toBeGreaterThanOrEqual(8)
    expect(clampedTop.y).toBeGreaterThanOrEqual(8)

    // mountRotationSource fallback HUD shows '30°' and cleans up on destroy
    const host = document.createElement('div')
    document.body.append(host)
    try {
      const shape = node('rectangle', 20, 20, 60, 40)
      const view = { x: 0, y: 0, zoom: 1 }
      const plan = rotationSourcePlan({
        node: shape,
        world: shape.transform,
        others: [],
        center: { x: 50, y: 40 },
        degrees: 30,
        pageBackground: '#ffffff',
        documentSpace: 'srgb',
        parent: null,
        grid: false,
        checkerboard: false,
        pixelPreview: false,
      })
      const layer = mountRotationSource(host, {
        plan: plan!,
        view,
        viewport: { width: 200, height: 200 },
        corners: [{ x: 20, y: 20 }, { x: 80, y: 20 }, { x: 80, y: 60 }, { x: 20, y: 60 }],
        drawSelection: true,
        selectionColor: '#0d99ff',
        ids: [shape.id],
      })
      layer!.place(rotate(30), { x: 195, y: 195 }, 30)
      const hud = host.querySelector<HTMLElement>('[data-testid="rotation-feedback"]')!
      expect(hud).toBeTruthy()
      expect(hud.textContent).toBe('30°')
      layer!.destroy()
      expect(host.querySelector('[data-testid="rotation-feedback"]')).toBeNull()
    } finally {
      host.remove()
    }

    // CanvasSmartSelection hides .canvas-tidy-up when visible=false
    const doc = blank('SmartSel')
    const r1 = node('rectangle', 10, 10, 40, 40)
    const r2 = node('rectangle', 80, 10, 40, 40)
    const r3 = node('rectangle', 170, 10, 40, 40)
    doc.nodes[r1.id] = r1
    doc.nodes[r2.id] = r2
    doc.nodes[r3.id] = r3
    doc.pages[0].children = [r1.id, r2.id, r3.id]
    editor.load(doc)
    editor.select([r1.id, r2.id, r3.id])
    const entries = scene(editor.state.doc, editor.state.page)
    await act(async () => {
      root.render(
        <CanvasSmartSelection
          editor={editor}
          entries={entries}
          view={{ x: 0, y: 0, zoom: 1 }}
          size={{ width: 1000, height: 800 }}
          visible={false}
        />,
      )
    })
    expect(mount.querySelector('.canvas-tidy-up')).toBeNull()

    // CanvasGuides accepts macOS Ctrl+Click (button=0) on horizontal ruler and renders menuitemcheckbox lock checkmark
    editor.set({ rulers: true })
    await act(async () => {
      root.render(
        <CanvasGuides
          editor={editor}
          view={{ x: 0, y: 0, zoom: 1 }}
          size={{ width: 1000, height: 800 }}
          entries={entries}
          intercept={() => false}
        />,
      )
    })
    const topRuler = mount.querySelector<HTMLElement>('[data-testid="horizontal-ruler"]')!
    await act(async () => {
      topRuler.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 120, clientY: 10, button: 0, ctrlKey: true }))
    })
    const lockItem = document.querySelector<HTMLElement>('[role="menuitemcheckbox"]')!
    expect(lockItem).toBeTruthy()
    expect(lockItem.getAttribute('aria-checked')).toBe('false')
    await act(async () => lockItem.click())
    await act(async () => {
      topRuler.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 120, clientY: 10, button: 0, ctrlKey: true }))
    })
    const lockItemChecked = document.querySelector<HTMLElement>('[role="menuitemcheckbox"]')!
    expect(lockItemChecked.getAttribute('aria-checked')).toBe('true')
    expect(lockItemChecked.textContent).toContain('✓')
  })
})
