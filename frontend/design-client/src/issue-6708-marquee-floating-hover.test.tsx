// Regression tests for P1 #6708:
// 1. Contained marquee includes 100%-visible clipped/masked children (Sketch Option+drag & Figma Contain).
// 2. Figma Shift+marquee cross-frame matching ignores invisible sibling-mask overflow.
// 3. Figma MultiEditVariantsButton clears top-left resize-0 handle; 180°-rotated layer floating
//    actions (Figma add-variant, text link pill, Sketch add-variant & back-to-parent) stay outside content.
// 4. 90°-rotated frame adjacent (+) buttons sit on visual left/right sides with viewport clamping,
//    and floating overlays follow same-zoom camera-free pan without re-rendering the Canvas shell.
// 5. zoom > 16 hover outline renders crisp stroked outlines (ellipse contour, text underline,
//    group dashed, plain box) inside a screen pan group; CanvasSmartSelection clears hover over
//    floating overlays/menus and on mouseleave.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { Canvas } from './Canvas'
import { CanvasSelectionFloatingActions } from './CanvasSelectionFloatingActions'
import { CanvasAdjacentFrameButtons } from './CanvasHoverLeaves'
import { CanvasCameraLeaf } from './CanvasChromePrimitives'
import { CanvasSmartSelection } from './CanvasSmartSelection'
import { canvasMarqueeSelection } from './canvas-selection-workflows'
import { installCanvasGestureDom } from './canvas-gesture-test-dom'
import { insertInstance, stampKeys } from './components'
import { Editor } from './engine'
import { allParents, around, multiply, rotate, scene, translate } from './geometry'
import { interfacePreference } from './interface-preference'
import { blank, node, type DesignDocument, type DesignNode } from './model'
import { HOVER_BLUE } from './selection-blue'
import { shortcutPreference } from './shortcut-preference'

vi.mock('./kernel/Surface', async () => {
  const { useLayoutEffect } = await import('react')
  return {
    KernelSurface(props: import('./kernel/Surface').SurfaceProps) {
      useLayoutEffect(() => {
        props.onPresentation?.({
          view: props.view,
          preview: false,
          document: props.document,
          pageId: props.pageId,
          epoch: props.presentationEpoch ?? 0,
          width: props.width,
          height: props.height,
          pixelRatio: 1,
          managed: false,
          computeBackend: 'webgpu',
          grid: props.grid,
          checkerboard: props.checkerboard,
          pixelPreview: props.pixelPreview,
        })
      }, [props.document, props.pageId, props.view, props.width, props.height, props.presentationEpoch, props.onPresentation])
      return <div data-testid="surface-boundary" />
    },
  }
})

let dom: ReturnType<typeof installCanvasGestureDom>['dom']
let frames: Map<number, FrameRequestCallback>
let root: Root
let mount: HTMLDivElement
const editors: Editor[] = []

function makeEditor(doc: DesignDocument): Editor {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

function parseTranslate3d(transform: string): { x: number; y: number } {
  const match = /translate3d\(([-\d.e]+)px,\s*([-\d.e]+)px,\s*0(?:px)?\)/.exec(transform)
  expect(match).not.toBeNull()
  return { x: Number(match![1]), y: Number(match![2]) }
}

async function flushFrames() {
  for (let round = 0; round < 5; round++) {
    await act(async () => { for (let i = 0; i < 6; i++) await Promise.resolve() })
    if (!frames.size) break
    await act(async () => {
      const batch = [...frames.values()]
      frames.clear()
      for (const fn of batch) fn(performance.now())
    })
  }
  await act(async () => { for (let i = 0; i < 6; i++) await Promise.resolve() })
}

beforeEach(() => {
  const installed = installCanvasGestureDom()
  dom = installed.dom
  frames = installed.frames
  localStorage.clear()
  interfacePreference.reset()
  shortcutPreference.reset()
  mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
})

afterEach(async () => {
  await act(async () => root.unmount())
  editors.splice(0).forEach(editor => editor.dispose())
  interfacePreference.reset()
  shortcutPreference.reset()
  document.body.replaceChildren()
  dom.window.close()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('#6708 arm 1: contained marquee evaluates visible clipped bounds', () => {
  test('selects 100%-visible clipped children in both Sketch Option+drag and Figma Contain modes', () => {
    const doc = blank('ClippedContain')
    const frame = node('frame', 0, 0, 100, 100)
    frame.clip = true
    const overflowing = node('rectangle', -50, 10, 200, 80)
    const totallyClippedOut = node('rectangle', 150, 10, 40, 80)
    frame.children = [overflowing.id, totallyClippedOut.id]
    doc.nodes = {
      [frame.id]: frame,
      [overflowing.id]: overflowing,
      [totallyClippedOut.id]: totallyClippedOut,
    }
    doc.pages[0].children = [frame.id]

    const entries = scene(doc, doc.pages[0].id)
    const parents = allParents(doc)
    const enclosingArea = { x: -10, y: -10, width: 120, height: 120 }
    const exactVisibleArea = { x: 0, y: 10, width: 100, height: 80 }
    const partialVisibleArea = { x: 20, y: 0, width: 100, height: 100 }

    for (const sketch of [true, false]) {
      expect(canvasMarqueeSelection(doc, doc.pages[0].id, [], entries, enclosingArea, {
        deep: false, contained: true, additive: false, toggle: false, scope: frame.id, sketch,
      }, parents)).toEqual([overflowing.id])

      expect(canvasMarqueeSelection(doc, doc.pages[0].id, [], entries, exactVisibleArea, {
        deep: false, contained: true, additive: false, toggle: false, scope: frame.id, sketch,
      }, parents)).toEqual([overflowing.id])

      expect(canvasMarqueeSelection(doc, doc.pages[0].id, [], entries, partialVisibleArea, {
        deep: false, contained: true, additive: false, toggle: false, scope: frame.id, sketch,
      }, parents)).toEqual([])

      expect(canvasMarqueeSelection(doc, doc.pages[0].id, [], entries, { x: -10, y: -10, width: 300, height: 300 }, {
        deep: true, contained: true, additive: false, toggle: false, sketch,
      }, parents)).toEqual([overflowing.id])
    }
  })

  test('general clip intersection: selects when neither child nor clip frame alone fits, but their visible intersection does', () => {
    const doc = blank('GeneralClipContain')
    const frame = node('frame', 0, 0, 200, 200)
    frame.clip = true
    const child = node('rectangle', -50, 10, 100, 80)
    frame.children = [child.id]
    doc.nodes = { [frame.id]: frame, [child.id]: child }
    doc.pages[0].children = [frame.id]

    const entries = scene(doc, doc.pages[0].id)
    const parents = allParents(doc)
    expect(canvasMarqueeSelection(doc, doc.pages[0].id, [], entries, { x: -10, y: 0, width: 70, height: 100 }, {
      deep: false, contained: true, additive: false, toggle: false, scope: frame.id, sketch: false,
    }, parents)).toEqual([child.id])

    expect(canvasMarqueeSelection(doc, doc.pages[0].id, [], entries, { x: 5, y: 0, width: 55, height: 100 }, {
      deep: false, contained: true, additive: false, toggle: false, scope: frame.id, sketch: false,
    }, parents)).toEqual([])
  })
})

describe('#6708 arm 2: Figma Shift+marquee cross-frame matching ignores invisible sibling-mask overflow', () => {
  test('matches label2 in Frame 2 even when sibling mask group in Frame 1 overflows invisibly across Frame 2', () => {
    const doc = blank('ShiftMatchMaskOverflow')
    const frame1 = node('frame', 0, 0, 120, 120)
    frame1.name = 'Frame 1'
    frame1.clip = false
    const label1 = node('rectangle', 10, 10, 30, 20)
    label1.name = 'Label'

    const maskGroup = node('group', 0, 0, 100, 100)
    maskGroup.name = 'MaskedSibling'
    const mask = node('rectangle', 10, 50, 40, 40)
    mask.mask = true
    mask.maskType = 'outline'
    const maskedOverflow = node('rectangle', 10, 50, 400, 40)
    maskGroup.children = [mask.id, maskedOverflow.id]
    frame1.children = [label1.id, maskGroup.id]

    const frame2 = node('frame', 250, 0, 120, 120)
    frame2.name = 'Frame 2'
    const label2 = node('rectangle', 10, 50, 40, 40)
    label2.name = 'Label'
    frame2.children = [label2.id]

    doc.nodes = {
      [frame1.id]: frame1,
      [label1.id]: label1,
      [maskGroup.id]: maskGroup,
      [mask.id]: mask,
      [maskedOverflow.id]: maskedOverflow,
      [frame2.id]: frame2,
      [label2.id]: label2,
    }
    doc.pages[0].children = [frame1.id, frame2.id]

    const entries = scene(doc, doc.pages[0].id)
    const parents = allParents(doc)
    const hit = canvasMarqueeSelection(doc, doc.pages[0].id, [label1.id], entries,
      { x: 255, y: 45, width: 55, height: 50 },
      { deep: false, contained: false, additive: true, toggle: true, matching: true, sketch: false },
      parents)
    expect(new Set(hit)).toEqual(new Set([label1.id, label2.id]))

    const sameScopeHit = canvasMarqueeSelection(doc, doc.pages[0].id, [label1.id], entries,
      { x: 15, y: 55, width: 30, height: 30 },
      { deep: false, contained: false, additive: true, toggle: true, matching: true, sketch: false },
      parents)
    expect(new Set(sameScopeHit)).toEqual(new Set([label1.id, maskGroup.id]))
  })
})

describe('#6708 arm 3: floating action buttons clear resize-0 and stay outside 180°-rotated content', () => {
  test('Figma MultiEditVariantsButton does not overlap top-left resize-0 handle (0° and 180°)', async () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    const doc = blank('MultiEditClearance')
    const set = node('frame', 110, 110, 260, 120)
    set.componentSet = true
    const v1 = node('frame', 10, 10, 100, 80)
    v1.component = { variants: { State: 'Default' }, properties: {} }
    const v2 = node('frame', 130, 10, 100, 80)
    v2.component = { variants: { State: 'Hover' }, properties: {} }
    set.children = [v1.id, v2.id]
    doc.nodes = { [set.id]: set, [v1.id]: v1, [v2.id]: v2 }
    doc.pages[0].children = [set.id]
    const editor = makeEditor(doc)
    editor.select([v1.id])

    await act(async () => {
      root.render(
        <CanvasSelectionFloatingActions
          editor={editor}
          node={v1}
          matrix={[1, 0, 0, 1, 110, 110]}
          uiMode="figma"
          locale="en"
          displayView={{ x: 0, y: 0, zoom: 1 }}
          size={{ width: 800, height: 600 }}
          onRestoreFocus={() => {}}
        />,
      )
    })
    const btn = mount.querySelector<HTMLButtonElement>('[data-testid="multi-edit-variants-toggle"]')!
    expect(btn).not.toBeNull()
    const pos = parseTranslate3d(btn.style.transform)
    expect(pos.y + 26).toBeLessThanOrEqual(104)

    const rotated180 = multiply(around({ x: 160, y: 150 }, rotate(180)), translate(110, 110))
    await act(async () => {
      root.render(
        <CanvasSelectionFloatingActions
          editor={editor}
          node={v1}
          matrix={rotated180}
          uiMode="figma"
          locale="en"
          displayView={{ x: 0, y: 0, zoom: 1 }}
          size={{ width: 800, height: 600 }}
          onRestoreFocus={() => {}}
        />,
      )
    })
    const pos180 = parseTranslate3d(mount.querySelector<HTMLButtonElement>('[data-testid="multi-edit-variants-toggle"]')!.style.transform)
    expect(pos180.y + 26).toBeLessThanOrEqual(104)
  })

  test('180°-rotated Figma component set add-variant, text link pill, Sketch add-variant, and Sketch back-to-parent stay outside content bounds', async () => {
    const setDoc = blank('Rot180Set')
    const set = node('frame', 100, 100, 100, 100)
    set.componentSet = true
    const variant = node('frame', 10, 10, 40, 40)
    variant.component = { variants: { State: 'A' }, properties: {} }
    set.children = [variant.id]
    setDoc.nodes = { [set.id]: set, [variant.id]: variant }
    setDoc.pages[0].children = [set.id]
    const setEditor = makeEditor(setDoc)
    setEditor.select([set.id])
    const mat180 = multiply(around({ x: 150, y: 150 }, rotate(180)), translate(100, 100))

    await act(async () => {
      root.render(
        <CanvasSelectionFloatingActions
          editor={setEditor}
          node={set}
          matrix={mat180}
          uiMode="figma"
          locale="en"
          displayView={{ x: 0, y: 0, zoom: 1 }}
          size={{ width: 800, height: 600 }}
          onRestoreFocus={() => {}}
        />,
      )
    })
    const figmaAdd = parseTranslate3d(mount.querySelector<HTMLButtonElement>('[data-testid="canvas-add-variant-btn"]')!.style.transform)
    expect(figmaAdd.y).toBeGreaterThanOrEqual(200 + 34)

    const textDoc = blank('Rot180Text')
    const text = node('text', 100, 100, 200, 80)
    text.text = 'Open docs'
    text.textRuns = [{ start: 0, end: text.text.length, link: 'https://example.com' }]
    textDoc.nodes = { [text.id]: text }
    textDoc.pages[0].children = [text.id]
    const textEditor = makeEditor(textDoc)
    textEditor.select([text.id])
    const textMat180 = multiply(around({ x: 200, y: 140 }, rotate(180)), translate(100, 100))

    await act(async () => {
      root.render(
        <CanvasSelectionFloatingActions
          editor={textEditor}
          node={text}
          matrix={textMat180}
          uiMode="figma"
          locale="en"
          displayView={{ x: 0, y: 0, zoom: 1 }}
          size={{ width: 800, height: 600 }}
          onRestoreFocus={() => {}}
        />,
      )
    })
    const linkPos = parseTranslate3d(mount.querySelector<HTMLButtonElement>('[data-testid="canvas-text-link-pill"]')!.style.transform)
    expect(linkPos.y).toBeGreaterThanOrEqual(180 + 34)

    await act(async () => { interfacePreference.set({ uiMode: 'sketch', locale: 'en' }) })
    const sketchDoc = blank('Rot180SketchComp')
    const master = node('frame', 100, 100, 100, 100)
    master.component = { variants: {}, properties: {} }
    sketchDoc.nodes = { [master.id]: master }
    sketchDoc.pages[0].children = [master.id]
    const sketchEditor = makeEditor(sketchDoc)
    sketchEditor.select([master.id])

    await act(async () => {
      root.render(
        <CanvasSelectionFloatingActions
          editor={sketchEditor}
          node={master}
          matrix={mat180}
          uiMode="sketch"
          locale="en"
          displayView={{ x: 0, y: 0, zoom: 1 }}
          size={{ width: 800, height: 600 }}
          onRestoreFocus={() => {}}
        />,
      )
    })
    const sketchAdd = parseTranslate3d(mount.querySelector<HTMLButtonElement>('[data-sketch-add-variant]')!.style.transform)
    expect(sketchAdd.x).toBeGreaterThanOrEqual(200 + 10)

    const instDoc = blank('Rot180Back')
    const comp = node('frame', 0, 0, 100, 100)
    comp.component = { variants: {}, properties: {} }
    const child = node('rectangle', 0, 0, 100, 100)
    comp.children = [child.id]
    instDoc.nodes = { [comp.id]: comp, [child.id]: child }
    instDoc.pages[0].children = [comp.id]
    stampKeys(instDoc, comp.id)
    const instId = insertInstance(instDoc, comp.id, instDoc.pages[0].id, { x: 100, y: 100 })
    const instEditor = makeEditor(instDoc)
    const derivedChild = Object.values(instEditor.state.doc.nodes).find(n => n.instanceOrigin?.owner === instId)!
    instEditor.select([derivedChild.id])

    await act(async () => {
      root.render(
        <CanvasSelectionFloatingActions
          editor={instEditor}
          node={derivedChild}
          matrix={mat180}
          uiMode="sketch"
          locale="en"
          displayView={{ x: 0, y: 0, zoom: 1 }}
          size={{ width: 800, height: 600 }}
          onRestoreFocus={() => {}}
        />,
      )
    })
    const backPos = parseTranslate3d(mount.querySelector<HTMLButtonElement>('[data-testid="canvas-back-to-parent"]')!.style.transform)
    expect(backPos.y + 24).toBeLessThanOrEqual(100)
  })
})

describe('#6708 arm 4: 90°-rotated adjacent frame buttons sit left/right & floating overlays follow camera-free pan', () => {
  test('90°-rotated frame places left/right add-frame buttons on visual left/right edges and clamps to viewport', async () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    const doc = blank('Rot90Adjacent')
    const frame = node('frame', 0, 0, 100, 200)
    frame.transform = multiply(around({ x: 200, y: 250 }, rotate(90)), translate(150, 150))
    doc.nodes = { [frame.id]: frame }
    doc.pages[0].children = [frame.id]
    const editor = makeEditor(doc)
    editor.set({ tool: 'frame' })
    editor.hoverLayer(frame.id, 'canvas')

    await act(async () => {
      root.render(
        <CanvasAdjacentFrameButtons
          editor={editor}
          displayView={{ x: 0, y: 0, zoom: 1 }}
          size={{ width: 800, height: 600 }}
          locale="en"
          enabled
          onFocusCanvas={() => {}}
        />,
      )
    })
    const leftBtn = mount.querySelector<HTMLButtonElement>('[data-frame-adjacent="left"]')!
    const rightBtn = mount.querySelector<HTMLButtonElement>('[data-frame-adjacent="right"]')!
    expect(leftBtn).not.toBeNull()
    expect(rightBtn).not.toBeNull()
    const leftPos = parseTranslate3d(leftBtn.style.transform)
    const rightPos = parseTranslate3d(rightBtn.style.transform)
    expect(leftPos.x).toBeCloseTo(100, 4)
    expect(leftPos.y).toBeCloseTo(250, 4)
    expect(rightPos.x).toBeCloseTo(300, 4)
    expect(rightPos.y).toBeCloseTo(250, 4)

    await act(async () => {
      root.render(
        <CanvasAdjacentFrameButtons
          editor={editor}
          displayView={{ x: -150, y: 0, zoom: 1 }}
          size={{ width: 800, height: 600 }}
          locale="en"
          enabled
          onFocusCanvas={() => {}}
        />,
      )
    })
    const clampedLeft = parseTranslate3d(mount.querySelector<HTMLButtonElement>('[data-frame-adjacent="left"]')!.style.transform)
    expect(clampedLeft.x).toBe(14)
    expect(clampedLeft.y).toBeCloseTo(250, 4)
  })

  test('same-zoom camera-free pan moves CanvasSelectionFloatingActions and CanvasAdjacentFrameButtons without shell re-render', async () => {
    vi.stubEnv('VITE_DESIGN_CANVAS_CAMERA_FREE', '1')
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    const doc = blank('CameraFreeFloating')
    const set = node('frame', 120, 120, 240, 120)
    set.componentSet = true
    const v1 = node('frame', 10, 10, 80, 60)
    v1.component = { variants: { State: 'A' }, properties: {} }
    set.children = [v1.id]
    const board = node('frame', 420, 120, 140, 100)
    doc.nodes = { [set.id]: set, [v1.id]: v1, [board.id]: board }
    doc.pages[0].children = [set.id, board.id]

    const editor = makeEditor(doc)
    editor.set({ view: { x: 0, y: 0, zoom: 1 }, pixelGrid: false, snap: false, snapPixels: false })
    editor.select([set.id])

    await act(async () => { root.render(<Canvas editor={editor} />) })
    await flushFrames()

    const stage = mount.querySelector<SVGSVGElement>('svg.stage')!
    const shellXBefore = stage.style.getPropertyValue('--canvas-chrome-x')
    const addBtnBefore = parseTranslate3d(mount.querySelector<HTMLButtonElement>('[data-testid="canvas-add-variant-btn"]')!.style.transform)

    await act(async () => {
      editor.set({ view: { x: 40, y: 30, zoom: 1 } })
      for (let i = 0; i < 6; i++) await Promise.resolve()
    })
    expect(stage.style.getPropertyValue('--canvas-chrome-x')).toBe(shellXBefore)
    const addBtnAfter = parseTranslate3d(mount.querySelector<HTMLButtonElement>('[data-testid="canvas-add-variant-btn"]')!.style.transform)
    expect(addBtnAfter.x).toBeCloseTo(addBtnBefore.x + 40, 4)
    expect(addBtnAfter.y).toBeCloseTo(addBtnBefore.y + 30, 4)

    await flushFrames()
    await act(async () => {
      interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
      editor.select([v1.id])
    })
    await flushFrames()
    const sketchShellXBefore = stage.style.getPropertyValue('--canvas-chrome-x')
    const sketchBtnBefore = parseTranslate3d(mount.querySelector<HTMLButtonElement>('[data-sketch-add-variant]')!.style.transform)
    await act(async () => {
      editor.set({ view: { x: 80, y: 55, zoom: 1 } })
      for (let i = 0; i < 6; i++) await Promise.resolve()
    })
    expect(stage.style.getPropertyValue('--canvas-chrome-x')).toBe(sketchShellXBefore)
    const sketchBtnAfter = parseTranslate3d(mount.querySelector<HTMLButtonElement>('[data-sketch-add-variant]')!.style.transform)
    expect(sketchBtnAfter.x).toBeCloseTo(sketchBtnBefore.x + 40, 4)
    expect(sketchBtnAfter.y).toBeCloseTo(sketchBtnBefore.y + 25, 4)

    // Verify CanvasCameraLeaf keeps CanvasAdjacentFrameButtons synced immediately on pan
    const adjEditor = makeEditor(structuredClone(doc))
    adjEditor.set({ view: { x: 80, y: 55, zoom: 1 }, tool: 'frame' })
    adjEditor.hoverLayer(board.id, 'canvas')
    const adjHost = document.createElement('div')
    mount.append(adjHost)
    const adjRoot = createRoot(adjHost)
    try {
      await act(async () => {
        interfacePreference.set({ uiMode: 'figma', locale: 'en' })
        adjRoot.render(
          <CanvasCameraLeaf editor={adjEditor} display={live => live}>
            {(_, display) => (
              <CanvasAdjacentFrameButtons
                editor={adjEditor}
                displayView={display}
                size={{ width: 1000, height: 800 }}
                locale="en"
                enabled
                onFocusCanvas={() => {}}
              />
            )}
          </CanvasCameraLeaf>,
        )
      })
      const adjBefore = parseTranslate3d(adjHost.querySelector<HTMLButtonElement>('[data-frame-adjacent="left"]')!.style.transform)
      await act(async () => {
        adjEditor.set({ view: { x: 110, y: 75, zoom: 1 } })
        for (let i = 0; i < 6; i++) await Promise.resolve()
      })
      const adjAfter = parseTranslate3d(adjHost.querySelector<HTMLButtonElement>('[data-frame-adjacent="left"]')!.style.transform)
      expect(adjAfter.x).toBeCloseTo(adjBefore.x + 30, 4)
      expect(adjAfter.y).toBeCloseTo(adjBefore.y + 20, 4)
    } finally {
      await act(async () => adjRoot.unmount())
      adjHost.remove()
    }
  })
})

describe('#6708 arm 5: zoom > 16 hover outline renders crisp stroked outline & CanvasSmartSelection cleans up hover', () => {
  test('zoom > 16 hover renders stroked ellipse contour, text underline, group dashed, and crisp rect outline inside screen pan group', async () => {
    vi.stubEnv('VITE_DESIGN_CANVAS_CAMERA_FREE', '1')
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    const doc = blank('HighZoomHover')
    const ellipse = node('ellipse', 10, 10, 20, 20)
    const text = node('text', 10, 10, 20, 12)
    text.text = 'Hi'
    const rect = node('rectangle', 10, 10, 20, 16)
    const grp = node('group', 10, 10, 20, 16)
    const grpChild = node('rectangle', 0, 0, 20, 16)
    grp.children = [grpChild.id]
    doc.nodes = { [ellipse.id]: ellipse, [text.id]: text, [rect.id]: rect, [grp.id]: grp, [grpChild.id]: grpChild }
    doc.pages[0].children = [ellipse.id, text.id, rect.id, grp.id]

    const editor = makeEditor(doc)
    editor.set({ view: { x: 0, y: 0, zoom: 17 }, pixelGrid: false, snap: false, snapPixels: false })
    await act(async () => { root.render(<Canvas editor={editor} />) })
    await flushFrames()

    const checkHover = async (target: DesignNode) => {
      await act(async () => editor.hoverLayer(target.id, 'layers'))
      await flushFrames()
      const el = mount.querySelector('[data-testid="canvas-hover-outline"]')
      expect(el).not.toBeNull()
      expect(el!.getAttribute('fill')).toBe('none')
      expect(el!.getAttribute('stroke')).toBe(HOVER_BLUE)
      expect((el!.getAttribute('d') || '').length).toBeGreaterThan(0)
      const panGroup = el!.closest('[data-canvas-camera-pan]')
      expect(panGroup?.getAttribute('data-canvas-camera-pan')).toBe('screen')
      return { el: el!, panGroup: panGroup! }
    }

    const { el: ellipseEl, panGroup } = await checkHover(ellipse)
    const ellipseSegments = (ellipseEl.getAttribute('d') || '').match(/[ML]/g) || []
    expect(ellipseSegments.length).toBeGreaterThan(12)

    await act(async () => {
      editor.set({ view: { x: 24, y: -12, zoom: 17 } })
      for (let i = 0; i < 6; i++) await Promise.resolve()
    })
    expect(panGroup.getAttribute('transform')).toBe('translate(24 -12)')
    await flushFrames()

    const { el: textEl } = await checkHover(text)
    expect(textEl.getAttribute('d')).toMatch(/^M[-\d.e]+ [-\d.e]+ L[-\d.e]+ [-\d.e]+$/)

    const { el: rectEl } = await checkHover(rect)
    expect(rectEl.getAttribute('shape-rendering')).toBe('crispEdges')

    const { el: grpEl } = await checkHover(grp)
    expect(grpEl.getAttribute('data-hover-container')).toBe('group')
    expect(grpEl.getAttribute('stroke-dasharray')).toBe('4 3')
  })

  test('CanvasSmartSelection clears hover over floating overlays/context menus and on mouseleave', async () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    const doc = blank('SmartHoverCleanup')
    const a = node('rectangle', 20, 20, 40, 40)
    const b = node('rectangle', 80, 20, 40, 40)
    const c = node('rectangle', 140, 20, 40, 40)
    doc.nodes = { [a.id]: a, [b.id]: b, [c.id]: c }
    doc.pages[0].children = [a.id, b.id, c.id]
    const editor = makeEditor(doc)
    editor.select([a.id, b.id, c.id])

    const canvasWrapper = document.createElement('div')
    canvasWrapper.setAttribute('data-testid', 'canvas')
    const smartHost = document.createElement('div')
    const floatingBtn = document.createElement('button')
    floatingBtn.className = 'canvas-multi-edit-variants'
    canvasWrapper.append(smartHost, floatingBtn)

    const contextMenu = document.createElement('div')
    contextMenu.setAttribute('role', 'menu')
    const menuItem = document.createElement('div')
    menuItem.setAttribute('role', 'menuitem')
    contextMenu.append(menuItem)
    mount.append(canvasWrapper, contextMenu)

    const smartRoot = createRoot(smartHost)
    try {
      await act(async () => {
        smartRoot.render(
          <CanvasSmartSelection
            editor={editor}
            view={{ x: 0, y: 0, zoom: 1 }}
            size={{ width: 800, height: 600 }}
            visible
          />,
        )
      })

      await act(async () => {
        canvasWrapper.dispatchEvent(new dom.window.MouseEvent('pointermove', { bubbles: true, clientX: 70, clientY: 40 }))
      })
      expect(smartHost.querySelectorAll('[data-testid="smart-gap-x"]')).toHaveLength(2)

      await act(async () => {
        menuItem.dispatchEvent(new dom.window.MouseEvent('pointermove', { bubbles: true, clientX: 70, clientY: 40 }))
      })
      expect(smartHost.querySelectorAll('[data-testid="smart-gap-x"]')).toHaveLength(0)

      await act(async () => {
        canvasWrapper.dispatchEvent(new dom.window.MouseEvent('pointermove', { bubbles: true, clientX: 70, clientY: 40 }))
      })
      expect(smartHost.querySelectorAll('[data-testid="smart-gap-x"]')).toHaveLength(2)

      await act(async () => {
        floatingBtn.dispatchEvent(new dom.window.MouseEvent('pointermove', { bubbles: true, clientX: 70, clientY: 40 }))
      })
      expect(smartHost.querySelectorAll('[data-testid="smart-gap-x"]')).toHaveLength(0)

      await act(async () => {
        canvasWrapper.dispatchEvent(new dom.window.MouseEvent('pointermove', { bubbles: true, clientX: 70, clientY: 40 }))
      })
      expect(smartHost.querySelectorAll('[data-testid="smart-gap-x"]')).toHaveLength(2)
      await act(async () => {
        canvasWrapper.dispatchEvent(new dom.window.MouseEvent('mouseleave', { bubbles: false }))
      })
      expect(smartHost.querySelectorAll('[data-testid="smart-gap-x"]')).toHaveLength(0)
    } finally {
      await act(async () => smartRoot.unmount())
    }
  })
})
