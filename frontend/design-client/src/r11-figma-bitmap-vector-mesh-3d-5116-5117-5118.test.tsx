/// <reference types="node" />
import { readFile } from 'node:fs/promises'
import { readFileSync as readFileSyncSync } from 'node:fs'
import { act, useSyncExternalStore } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, describe, expect, test, vi } from 'vitest'
import { installDom, installTestGlobals } from './test-dom'

const bootstrap = await vi.hoisted(async () => {
  const { installDom: bootDom } = await import('./test-dom')
  return bootDom(['window', 'document', 'navigator'], '<!doctype html><html><body></body></html>', 'about:blank')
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
import { Editor } from './engine'
import { blank, node, paint, stroke, uid, validateDocument, type DesignDocument, type Network } from './model'
import { interfacePreference } from './interface-preference'
import { shortcutPreference } from './shortcut-preference'
import { PendingEditContext } from './pending-edit-context'
import { PaintEditor } from './PaintEditor'
import { BitmapEditOverlay } from './BitmapEditOverlay'
import {
  bitmapEditSnapshot,
  closeBitmapEdit,
  commitEditedBitmapToLayer,
  encodeRgbaToPngDataUrl,
  requestBitmapEdit,
  subscribeBitmapEdit,
} from './bitmap-pixel-edit'
import { isSingleContinuousTextPath, sampleTextPathAtDistance } from './typography-advanced'
import { TextPathHandlesSvg } from './TextPathOverlay'
import { useUtilityTools } from './utility-tools'
import { editableNetwork, editablePointNetwork } from './editable-network'
import { applyShapeBuilder, previewShapeBuilder } from './shape-builder'
import { FigmaVectorPointControls } from './FigmaVectorPointControls'
import { deleteAndHealVertex } from './pen-geometry'
import { defaultBrush, freehandNode } from './freehand'
import { StrokeProfilePanel } from './StrokeProfilePanel'
import { defaultMeshGradient, localToMeshPoint, meshCssPreviewBackground, meshPointToLocal } from './mesh-gradient'
import { MeshGradientEditor } from './MeshGradientEditor'
import { beginGradientCanvasEdit, endGradientCanvasEdit, gradientCanvasEdit } from './gradient-canvas-edit'
import { CanvasMaterialAndShapeHandlesSvg } from './CanvasMaterialAndShapeHandlesSvg'
import { canvasText } from './canvas-interface-messages'
import { Inspector } from './Inspector'
import { addSpatialEffect } from './SpatialEffectsPanel'
import { canvasStatusLabel } from './canvas-status-label'
import { operationStatusText } from './operation-status-messages'
import { translateProfessional } from './professional-dialog-messages'
import { initializePicking, kernelBounds, kernelStrokePaths } from './kernel/picking'
import { executeDesignSystemOperation } from './automation/design-system'
import { VectorEditBar } from './VectorEditOverlay'
import { vectorEditChrome } from './figma-vector-edit'
import { Canvas } from './Canvas'

const DOM_GLOBALS = [
  'window',
  'document',
  'navigator',
  'HTMLElement',
  'HTMLInputElement',
  'HTMLSelectElement',
  'HTMLButtonElement',
  'HTMLCanvasElement',
  'SVGElement',
  'Element',
  'Node',
  'Event',
  'KeyboardEvent',
  'MouseEvent',
  'PointerEvent',
  'CustomEvent',
  'DOMRect',
  'getComputedStyle',
  'localStorage',
] as const

beforeAll(async () =>
  initializePicking({
    wasm: new Uint8Array(await readFile(new URL('../public/kernel/design_kernel_bg.wasm', import.meta.url))),
    font: new Uint8Array(await readFile(new URL('../public/fonts/NotoSansSC.ttf', import.meta.url))),
  }),
)

let dom: ReturnType<typeof installDom> | null = null
let root: Root | null = null
let mount: HTMLDivElement | null = null
const editors: Editor[] = []

function setupDom() {
  dom = installDom(DOM_GLOBALS)
  installTestGlobals({
    IS_REACT_ACT_ENVIRONMENT: true,
    requestAnimationFrame: (cb: FrameRequestCallback) => setTimeout(() => cb(performance.now()), 0),
    cancelAnimationFrame: (id: number) => clearTimeout(id),
    ResizeObserver: class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  })
  if (typeof dom.window.PointerEvent === 'undefined') {
    installTestGlobals({ PointerEvent: dom.window.MouseEvent })
  }
  if (typeof dom.window.matchMedia !== 'function') {
    dom.window.matchMedia = ((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener() {},
      removeListener() {},
      addEventListener() {},
      removeEventListener() {},
      dispatchEvent: () => false,
    })) as unknown as typeof window.matchMedia
  }
  installTestGlobals({
    devicePixelRatio: 1,
    CSS: { escape: (value: string) => value.replace(/[^a-zA-Z0-9_-]/g, ch => `\\${ch}`) },
  })
  Object.defineProperties(dom.window.HTMLElement.prototype, {
    clientWidth: { configurable: true, get: () => 1000 },
    clientHeight: { configurable: true, get: () => 800 },
  })
  dom.window.HTMLElement.prototype.setPointerCapture = () => {}
  dom.window.HTMLElement.prototype.hasPointerCapture = () => false
  dom.window.HTMLElement.prototype.releasePointerCapture = () => {}
  interfacePreference.reset()
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  shortcutPreference.set('figma-like')
  mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
  return mount
}

function trackEditor(doc: DesignDocument): Editor {
  const ed = new Editor(doc)
  editors.push(ed)
  return ed
}

function makeSolidPng(width = 8, height = 8): { pngUri: string; data: Uint8ClampedArray } {
  const data = new Uint8ClampedArray(width * height * 4)
  for (let i = 0; i < width * height; i++) {
    data[i * 4] = 220
    data[i * 4 + 1] = 40
    data[i * 4 + 2] = 60
    data[i * 4 + 3] = 255
  }
  return { pngUri: encodeRgbaToPngDataUrl(data, width, height), data }
}

function setInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set
  setter?.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
  input.dispatchEvent(new Event('change', { bubbles: true }))
}

afterEach(async () => {
  if (root) {
    await act(async () => {
      root?.unmount()
    })
    root = null
  }
  closeBitmapEdit()
  endGradientCanvasEdit()
  mount?.remove()
  mount = null
  for (const ed of editors.splice(0)) ed.dispose()
  dom?.window.close()
  dom = null
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  interfacePreference.reset()
  shortcutPreference.reset()
})

// ---------------------------------------------------------------------------
// Issue #5116: Bitmap Edit Overlay & Text on Path
// ---------------------------------------------------------------------------
describe('#5116 Bitmap Edit Overlay & Text on Path', () => {
  test('5116.1: opening BitmapEditOverlay from PaintEditor popover closes outer .property-color-popover and elevates stacking z-index', async () => {
    const host = setupDom()
    const { pngUri, data } = makeSolidPng(8, 8)
    const doc = blank('Bitmap popover close')
    const rect = node('rectangle', 40, 40, 80, 80)
    const imgPaint = { ...paint('#ffffff'), kind: 'image' as const, image: pngUri, fit: 'cover' as const }
    rect.fills = [imgPaint]
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]
    const editor = trackEditor(doc)
    editor.select([rect.id])

    vi.spyOn(dom!.window.HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)

    function Harness() {
      const target = useSyncExternalStore(subscribeBitmapEdit, bitmapEditSnapshot)
      const currentNode = editor.state.doc.nodes[rect.id]
      return (
        <PendingEditContext.Provider value={editor}>
          <PaintEditor
            editor={editor}
            nodeId={rect.id}
            value={currentNode.fills[0]}
            maxImagePixels={1_000_000}
            onChange={next => editor.updateProperties([rect.id], draft => { draft.fills[0] = next }, '编辑填充')}
          />
          {target && (
            <BitmapEditOverlay
              editor={editor}
              node={currentNode}
              paintId={target.paintId}
              imageUri={pngUri}
              initialBuffer={{ width: 8, height: 8, data }}
            />
          )}
        </PendingEditContext.Provider>
      )
    }

    await act(async () => {
      root!.render(<Harness />)
    })

    const swatch = host.querySelector<HTMLButtonElement>('.color-swatch-trigger')!
    expect(swatch).not.toBeNull()
    await act(async () => {
      swatch.click()
    })
    expect(document.querySelector('.property-color-popover')).not.toBeNull()

    const editBitmapBtn = [...document.querySelectorAll<HTMLButtonElement>('.property-color-popover button')].find(
      button => button.textContent?.trim() === '编辑位图',
    )
    expect(editBitmapBtn).toBeDefined()
    await act(async () => {
      editBitmapBtn!.click()
    })

    // Outer popover must be closed (never left behind as inert="") while BitmapEditOverlay is mounted.
    expect(document.querySelector('.property-color-popover')).toBeNull()
    expect(bitmapEditSnapshot()?.nodeId).toBe(rect.id)
    expect(document.querySelector('[data-testid="bitmap-edit-overlay"]')).not.toBeNull()

    // Stacking CSS contract: overlay sits above .property-color-popover (1600), and nested non-inert picker sits above overlay.
    const stylesCss = readFileSyncSync(new URL('./styles.css', import.meta.url), 'utf8')
    const modalCss = readFileSyncSync(new URL('./modal-system.css', import.meta.url), 'utf8')
    expect(stylesCss).toMatch(/\.bitmap-edit-overlay\{[^}]*z-index:1700/)
    expect(modalCss).toContain('.editor-shell .canvas-workspace:has(.bitmap-edit-overlay)')
    expect(modalCss).toContain('body[data-bitmap-edit-open="true"] .property-color-popover:not([inert])')
  })

  test('5116.2: pressing Escape while nested color picker inside BitmapEditOverlay is open closes ONLY the nested picker', async () => {
    const host = setupDom()
    const { pngUri, data } = makeSolidPng(8, 8)
    const doc = blank('Bitmap nested picker Esc')
    const rect = node('rectangle', 0, 0, 80, 80)
    const imgPaint = { ...paint('#ffffff'), kind: 'image' as const, image: pngUri, fit: 'cover' as const }
    rect.fills = [imgPaint]
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]
    const editor = trackEditor(doc)
    editor.select([rect.id])
    expect(requestBitmapEdit(editor, rect.id, imgPaint.id)).toBe(true)

    vi.spyOn(dom!.window.HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
    const onClose = vi.fn()

    await act(async () => {
      root!.render(
        <BitmapEditOverlay
          editor={editor}
          node={editor.state.doc.nodes[rect.id]}
          paintId={imgPaint.id}
          imageUri={pngUri}
          initialBuffer={{ width: 8, height: 8, data }}
          onClose={onClose}
        />,
      )
    })

    const nestedTrigger = document.body.querySelector<HTMLButtonElement>('button[aria-label="填充选区颜色"]')!
    expect(nestedTrigger).not.toBeNull()

    // Open nested color picker, then press Escape on a non-input element inside the nested picker.
    await act(async () => {
      nestedTrigger.click()
    })
    const popover = document.querySelector<HTMLElement>('.property-color-popover')
    expect(popover).not.toBeNull()

    const closeBtnInsidePopover = popover!.querySelector<HTMLElement>('.property-color-close')!
    await act(async () => {
      closeBtnInsidePopover.focus()
      closeBtnInsidePopover.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    expect(document.querySelector('.property-color-popover')).toBeNull()
    expect(bitmapEditSnapshot()?.nodeId).toBe(rect.id)
    expect(onClose).not.toHaveBeenCalled()

    // Re-open nested picker and dispatch Escape on window (focus outside popover): still closes ONLY nested picker.
    await act(async () => {
      nestedTrigger.click()
    })
    expect(document.querySelector('.property-color-popover')).not.toBeNull()
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    expect(document.querySelector('.property-color-popover')).toBeNull()
    expect(bitmapEditSnapshot()?.nodeId).toBe(rect.id)
    expect(onClose).not.toHaveBeenCalled()

    // Now that no nested picker is open, Escape closes the bitmap editing session.
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    expect(bitmapEditSnapshot()).toBeNull()
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  test('5116.3: Crop to selection preserves valid Figma fit value and never overwrites to Sketch-only stretch', () => {
    setupDom()
    const { pngUri } = makeSolidPng(8, 8)
    const { pngUri: croppedUri } = makeSolidPng(4, 4)

    for (const [initialFit, expectedFigmaFit] of [
      ['cover', 'cover'],
      ['contain', 'contain'],
      ['stretch', 'cover'],
    ] as const) {
      interfacePreference.set({ uiMode: 'figma' })
      const doc = blank(`Crop ${initialFit}`)
      const rect = node('rectangle', 10, 10, 80, 80)
      const imgPaint = { ...paint('#ffffff'), kind: 'image' as const, image: pngUri, fit: initialFit }
      rect.fills = [imgPaint]
      doc.nodes[rect.id] = rect
      doc.pages[0].children = [rect.id]
      const editor = trackEditor(doc)
      expect(
        commitEditedBitmapToLayer(editor, { nodeId: rect.id, paintId: imgPaint.id }, croppedUri, {
          sourceWidth: 8,
          sourceHeight: 8,
          rect: { x: 2, y: 2, width: 4, height: 4 },
        }),
      ).toBe(true)
      expect(editor.state.doc.nodes[rect.id].fills[0].fit).toBe(expectedFigmaFit)
      expect(editor.state.doc.nodes[rect.id].fills[0].fit).not.toBe('stretch')
    }

    // Sketch mode continues to use stretch.
    interfacePreference.set({ uiMode: 'sketch' })
    const sketchDoc = blank('Crop sketch')
    const sketchRect = node('rectangle', 10, 10, 80, 80)
    const sketchPaint = { ...paint('#ffffff'), kind: 'image' as const, image: pngUri, fit: 'cover' as const }
    sketchRect.fills = [sketchPaint]
    sketchDoc.nodes[sketchRect.id] = sketchRect
    sketchDoc.pages[0].children = [sketchRect.id]
    const sketchEditor = trackEditor(sketchDoc)
    expect(
      commitEditedBitmapToLayer(sketchEditor, { nodeId: sketchRect.id, paintId: sketchPaint.id }, croppedUri, {
        sourceWidth: 8,
        sourceHeight: 8,
        rect: { x: 0, y: 0, width: 4, height: 4 },
      }),
    ).toBe(true)
    expect(sketchEditor.state.doc.nodes[sketchRect.id].fills[0].fit).toBe('stretch')
  })

  test('5116.4: Text on Path pre-validates single continuous path and gently rejects branched/multi-contour vectors in ZH and EN', async () => {
    setupDom()
    const tJunction: Network = {
      fillRule: 'nonzero',
      vertices: [
        { id: 'c', x: 50, y: 50 },
        { id: 'l', x: 0, y: 50 },
        { id: 'r', x: 100, y: 50 },
        { id: 'b', x: 50, y: 100 },
      ],
      edges: [
        { id: 'e1', from: 'l', to: 'c' },
        { id: 'e2', from: 'c', to: 'r' },
        { id: 'e3', from: 'c', to: 'b' },
      ],
    }
    const multiContour: Network = {
      fillRule: 'nonzero',
      vertices: [
        { id: 'a1', x: 0, y: 0 },
        { id: 'a2', x: 40, y: 0 },
        { id: 'b1', x: 0, y: 40 },
        { id: 'b2', x: 40, y: 40 },
      ],
      edges: [
        { id: 'ea', from: 'a1', to: 'a2' },
        { id: 'eb', from: 'b1', to: 'b2' },
      ],
    }
    const simpleLine: Network = {
      fillRule: 'nonzero',
      vertices: [
        { id: 'p0', x: 0, y: 0 },
        { id: 'p1', x: 100, y: 0 },
      ],
      edges: [{ id: 'ep', from: 'p0', to: 'p1' }],
    }

    expect(isSingleContinuousTextPath(tJunction)).toBe(false)
    expect(isSingleContinuousTextPath(multiContour)).toBe(false)
    expect(isSingleContinuousTextPath(simpleLine)).toBe(true)

    const doc = blank('Text on path guard')
    const branchNode = node('vector', 20, 20, 100, 100)
    branchNode.network = tJunction
    const existingText = node('text', 150, 20, 120, 40)
    existingText.text = 'Hello'
    doc.nodes[branchNode.id] = branchNode
    doc.nodes[existingText.id] = existingText
    doc.pages[0].children = [branchNode.id, existingText.id]
    const editor = trackEditor(doc)
    editor.set({ tool: 'text-path' })

    let api: ReturnType<typeof useUtilityTools> | null = null
    const onTextPlaced = vi.fn()
    function UtilityHost() {
      api = useUtilityTools(
        editor,
        'text-path',
        () => branchNode.id,
        1,
        undefined,
        undefined,
        onTextPlaced,
      )
      return null
    }

    await act(async () => {
      root!.render(<UtilityHost />)
    })

    const beforeDoc = editor.state.doc
    const fakeEvent = {
      pointerId: 1,
      button: 0,
      isPrimary: true,
      clientX: 70,
      clientY: 70,
      shiftKey: false,
      altKey: false,
      metaKey: false,
      ctrlKey: false,
    } as React.PointerEvent

    // Case A: clicking branched vector to create new text on path must gently reject without mutating doc.
    await act(async () => {
      expect(api!.start(fakeEvent, { x: 70, y: 70 }, 1)).toBe(true)
    })
    expect(editor.state.doc).toBe(beforeDoc)
    expect(onTextPlaced).not.toHaveBeenCalled()
    expect(editor.state.message).toContain('单条连续路径')
    expect(editor.state.messagePresentation?.status.key).toBe('textPathRequiresContinuousPath')
    expect(operationStatusText(editor.state.message, editor.state.messagePresentation, 'en')).toContain('one continuous path')

    // Case B: attaching an existing selected text layer to a branched vector must also gently reject.
    editor.select([existingText.id])
    await act(async () => {
      expect(api!.start(fakeEvent, { x: 70, y: 70 }, 1)).toBe(true)
    })
    expect(editor.state.doc.nodes[existingText.id].textPath).toBeUndefined()
    expect(editor.state.messagePresentation?.status.key).toBe('textPathRequiresContinuousPath')
  })

  test('5116.5: closed path negative textPath offset wraps modulo circumference so start handle tracks rendered start', async () => {
    const host = setupDom()
    const circle = node('ellipse', 0, 0, 200, 200)
    const circleNetwork = editableNetwork(circle)

    const atZero = sampleTextPathAtDistance(circleNetwork, 0, 0, false)!
    const atNeg80 = sampleTextPathAtDistance(circleNetwork, -80, 0, false)!
    const atWrapped = sampleTextPathAtDistance(circleNetwork, atZero.totalLength - 80, 0, false)!

    expect(atZero).not.toBeNull()
    expect(atNeg80).not.toBeNull()
    // Must not clamp at 0; must match totalLength - 80.
    expect(Math.hypot(atNeg80.anchor.x - atZero.anchor.x, atNeg80.anchor.y - atZero.anchor.y)).toBeGreaterThan(20)
    expect(atNeg80.anchor.x).toBeCloseTo(atWrapped.anchor.x, 3)
    expect(atNeg80.anchor.y).toBeCloseTo(atWrapped.anchor.y, 3)

    // Verify rendered SVG diamond handle moves when offset changes from 0 to -80.
    const textNodeZero = node('text', 0, 0, 200, 200)
    textNodeZero.textPath = { network: circleNetwork, offset: 0, normal: 0, reverse: false }
    const textNodeNeg = node('text', 0, 0, 200, 200)
    textNodeNeg.textPath = { network: circleNetwork, offset: -80, normal: 0, reverse: false }

    await act(async () => {
      root!.render(
        <svg>
          <TextPathHandlesSvg
            node={textNodeZero}
            matrix={[1, 0, 0, 1, 0, 0]}
            zoom={1}
            locale="zh-CN"
            onDragStartOffset={() => {}}
            onDragNormalOffset={() => {}}
            onFlipDirection={() => {}}
          />
        </svg>,
      )
    })
    const pointsZero = host.querySelector('[data-testid="text-path-start-handle"]')?.getAttribute('points')

    await act(async () => {
      root!.render(
        <svg>
          <TextPathHandlesSvg
            node={textNodeNeg}
            matrix={[1, 0, 0, 1, 0, 0]}
            zoom={1}
            locale="zh-CN"
            onDragStartOffset={() => {}}
            onDragNormalOffset={() => {}}
            onFlipDirection={() => {}}
          />
        </svg>,
      )
    })
    const pointsNeg = host.querySelector('[data-testid="text-path-start-handle"]')?.getAttribute('points')
    expect(pointsZero).toBeTruthy()
    expect(pointsNeg).toBeTruthy()
    expect(pointsNeg).not.toBe(pointsZero)

    // Open paths still clamp negative offsets at 0.
    const openNet: Network = {
      fillRule: 'nonzero',
      vertices: [
        { id: 'v0', x: 0, y: 0 },
        { id: 'v1', x: 200, y: 0 },
      ],
      edges: [{ id: 'e0', from: 'v0', to: 'v1' }],
    }
    expect(sampleTextPathAtDistance(openNet, -80, 0, false)!.anchor).toEqual({ x: 0, y: 0 })
  })
})

// ---------------------------------------------------------------------------
// Issue #5117: Vector Edit, Shape Builder & Freehand Brush
// ---------------------------------------------------------------------------
describe('#5117 Vector Edit, Shape Builder & Freehand Brush', () => {
  test('5117.1: Shape Builder ignores unrelated top-level mask but rejects inputs actually masked or being masks', () => {
    const doc = blank('Shape builder unrelated mask')
    const rectA = node('rectangle', 0, 0, 100, 100)
    const rectB = node('rectangle', 50, 0, 100, 100)
    const topMask = node('ellipse', 300, 300, 80, 80)
    topMask.mask = true
    doc.nodes = { [rectA.id]: rectA, [rectB.id]: rectB, [topMask.id]: topMask }
    doc.pages[0].children = [rectA.id, rectB.id, topMask.id]

    // Unrelated top-level mask sits above [rectA, rectB] and does not mask them.
    const preview = previewShapeBuilder(doc, [rectA.id, rectB.id])
    expect(preview.regions.length).toBeGreaterThanOrEqual(3)
    const applied = applyShapeBuilder(structuredClone(doc), preview, [preview.regions[0].id], 'merge')
    expect(applied.length).toBeGreaterThan(0)

    // When a mask sits BELOW rectA and rectB (masking them), Shape Builder must reject.
    const maskedDoc = blank('Shape builder masked inputs')
    const bottomMask = node('ellipse', 0, 0, 200, 200)
    bottomMask.mask = true
    const mA = node('rectangle', 0, 0, 100, 100)
    const mB = node('rectangle', 50, 0, 100, 100)
    maskedDoc.nodes = { [bottomMask.id]: bottomMask, [mA.id]: mA, [mB.id]: mB }
    maskedDoc.pages[0].children = [bottomMask.id, mA.id, mB.id]
    expect(() => previewShapeBuilder(maskedDoc, [mA.id, mB.id])).toThrow('请先将蒙版内容转换为独立矢量')

    // When rectA breaks an earlier mask chain, [rectA, rectB] are unmasked and replacement preserves maskChain='break'.
    const brokenDoc = blank('Shape builder mask chain broken')
    const earlyMask = node('ellipse', 0, 0, 100, 100)
    earlyMask.mask = true
    const maskedSibling = node('rectangle', 0, 0, 80, 80)
    const bA = node('rectangle', 200, 0, 100, 100)
    bA.maskChain = 'break'
    const bB = node('rectangle', 250, 0, 100, 100)
    brokenDoc.nodes = {
      [earlyMask.id]: earlyMask,
      [maskedSibling.id]: maskedSibling,
      [bA.id]: bA,
      [bB.id]: bB,
    }
    brokenDoc.pages[0].children = [earlyMask.id, maskedSibling.id, bA.id, bB.id]
    const brokenPreview = previewShapeBuilder(brokenDoc, [bA.id, bB.id])
    const brokenNext = structuredClone(brokenDoc)
    const created = applyShapeBuilder(brokenNext, brokenPreview, [brokenPreview.regions[0].id], 'merge')
    expect(brokenNext.nodes[created[0]]?.maskChain).toBe('break')
  })

  test('5117.2a: FigmaVectorPointControls enables bulk corner radius editing for 2+ selected anchors (equal & mixed)', async () => {
    const host = setupDom()
    const doc = blank('Bulk corner radius')
    const rect = node('rectangle', 20, 20, 120, 80)
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]
    const editor = trackEditor(doc)
    const verts = editablePointNetwork(rect, false).vertices
    const topLeft = verts.find(v => v.x === 0 && v.y === 0)!
    const topRight = verts.find(v => v.x === rect.width && v.y === 0)!
    editor.select([rect.id])
    editor.set({ tool: 'vector', editingVertex: topLeft.id, editingVertices: [topLeft.id, topRight.id] })

    const renderControls = () =>
      root!.render(
        <PendingEditContext.Provider value={editor}>
          <FigmaVectorPointControls editor={editor} node={editor.state.doc.nodes[rect.id]} styleScale={1} />
        </PendingEditContext.Provider>,
      )

    await act(async () => {
      renderControls()
    })
    const input = host.querySelector<HTMLInputElement>('input[aria-label="顶点圆角"]')!
    expect(input).not.toBeNull()
    expect(input.disabled).toBe(false)

    await act(async () => {
      input.focus()
      setInputValue(input, '12')
    })
    await act(async () => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    })
    expect(editor.state.doc.nodes[rect.id].radii).toEqual([12, 12, 0, 0])

    // Mixed radii across 2 selected closed-vector anchors must remain editable and update both corners atomically.
    const poly = node('vector', 200, 20, 120, 80)
    poly.network = {
      fillRule: 'evenodd',
      vertices: [
        { id: 'p0', x: 0, y: 0 },
        { id: 'p1', x: 120, y: 0 },
        { id: 'p2', x: 120, y: 80 },
        { id: 'p3', x: 0, y: 80 },
      ],
      edges: [
        { id: 'e0', from: 'p0', to: 'p1' },
        { id: 'e1', from: 'p1', to: 'p2' },
        { id: 'e2', from: 'p2', to: 'p3' },
        { id: 'e3', from: 'p3', to: 'p0' },
      ],
    }
    editor.change('添加闭合矢量图形', draft => {
      draft.nodes[poly.id] = poly
      draft.pages[0].children.push(poly.id)
    })
    const renderPolyControls = () =>
      root!.render(
        <PendingEditContext.Provider value={editor}>
          <FigmaVectorPointControls editor={editor} node={editor.state.doc.nodes[poly.id]} styleScale={1} />
        </PendingEditContext.Provider>,
      )

    editor.select([poly.id])
    editor.set({ tool: 'vector', editingVertex: 'p0', editingVertices: ['p0'] })
    await act(async () => { renderPolyControls() })
    const p0Input = host.querySelector<HTMLInputElement>('input[aria-label="顶点圆角"]')!
    await act(async () => { p0Input.focus(); setInputValue(p0Input, '4') })
    await act(async () => { p0Input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })) })

    editor.set({ tool: 'vector', editingVertex: 'p1', editingVertices: ['p1'] })
    await act(async () => { renderPolyControls() })
    const p1Input = host.querySelector<HTMLInputElement>('input[aria-label="顶点圆角"]')!
    await act(async () => { p1Input.focus(); setInputValue(p1Input, '20') })
    await act(async () => { p1Input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })) })
    expect(editor.state.doc.nodes[poly.id].vectorGeometry?.cornerSource?.radii).toEqual([4, 20, 0, 0])

    editor.set({ tool: 'vector', editingVertex: 'p0', editingVertices: ['p0', 'p1'] })
    await act(async () => { renderPolyControls() })
    const mixedInput = host.querySelector<HTMLInputElement>('input[aria-label="顶点圆角"]')!
    expect(mixedInput.disabled).toBe(false)
    await act(async () => {
      mixedInput.focus()
      setInputValue(mixedInput, '8')
    })
    await act(async () => {
      mixedInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    })
    expect(editor.state.doc.nodes[poly.id].vectorGeometry?.cornerSource?.radii).toEqual([8, 8, 0, 0])
  })

  test('5117.2b-d: Escape clears anchors first, Enter exits Bend/sub-tools, and clicking Pen keeps toolbar & canvas anchors mounted', async () => {
    const host = setupDom()
    const doc = blank('Vector edit interactions')
    const rect = node('rectangle', 40, 40, 120, 80)
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]
    const editor = trackEditor(doc)
    const verts = editablePointNetwork(rect, false).vertices
    editor.select([rect.id])
    editor.set({ tool: 'vector', editingVertex: verts[0].id, editingVertices: [verts[0].id, verts[1].id] })

    await act(async () => {
      root!.render(<Canvas editor={editor} />)
    })

    const canvasHost = host.querySelector<HTMLElement>('[data-testid="canvas"]')!
    expect(canvasHost).not.toBeNull()
    expect(host.querySelectorAll('[data-testid="vector-anchor"]')).toHaveLength(4)

    // 5117.2b: First Escape clears anchor selection while staying in vector edit; second Escape exits to select.
    await act(async () => {
      canvasHost.focus()
      canvasHost.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    expect(editor.state.tool).toBe('vector')
    expect(editor.state.editingVertex).toBeNull()
    expect(editor.state.editingVertices).toEqual([])

    await act(async () => {
      canvasHost.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    expect(editor.state.tool).toBe('select')

    // 5117.2c: Pressing Enter while in Bend (or Cut / Paint Bucket / latched Pen) exits vector edit cleanly.
    for (const subTool of ['bend', 'cut', 'paint-bucket', 'pen'] as const) {
      await act(async () => {
        editor.set({ tool: 'vector' })
        editor.set({ tool: subTool })
      })
      expect(editor.state.tool).toBe(subTool)
      expect(editor.state.vectorEditLatched).toBe(true)
      await act(async () => {
        canvasHost.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
      })
      expect(editor.state.tool).toBe('select')
      expect(editor.state.vectorEditLatched).toBe(false)
    }

    // 5117.2d: Clicking Pen inside vector-edit-toolbar keeps vector-edit context, toolbar stats/branch/scissors, and canvas anchors mounted.
    await act(async () => {
      editor.set({ tool: 'vector' })
    })
    expect(host.querySelector('[data-testid="vector-edit-toolbar"]')).not.toBeNull()
    expect(host.querySelector('[data-testid="vector-network-stats"]')?.textContent).toContain('4 点 · 4 边')

    const penBtn = host.querySelector<HTMLButtonElement>('[data-testid="vector-edit-pen"]')!
    expect(penBtn).not.toBeNull()
    await act(async () => {
      penBtn.click()
    })
    expect(editor.state.tool).toBe('pen')
    expect(editor.state.vectorEditLatched).toBe(true)
    expect(vectorEditChrome(editor.state.tool, !!editor.state.vectorEditLatched).active).toBe(true)
    expect(host.querySelector('[data-testid="vector-edit-toolbar"]')).not.toBeNull()
    expect(host.querySelector('[data-testid="vector-network-stats"]')?.textContent).toContain('4 点 · 4 边')
    expect(host.querySelector('[data-testid="vector-edit-branch"]')).not.toBeNull()
    expect(host.querySelector('[data-testid="vector-edit-cut"]')).not.toBeNull()
    expect(host.querySelectorAll('[data-testid="vector-anchor"]')).toHaveLength(4)

    // Verify embedded VectorEditBar matches when rendered with pen tool inside latched vector edit.
    const embeddedWrap = document.createElement('div')
    document.body.append(embeddedWrap)
    const embeddedRoot = createRoot(embeddedWrap)
    try {
      await act(async () => {
        embeddedRoot.render(
          <VectorEditBar
            embedded
            mode="figma"
            editor={editor}
            node={editor.state.doc.nodes[rect.id]}
            tool="pen"
            locale="zh-CN"
          />,
        )
      })
      expect(embeddedWrap.querySelector('[data-testid="vector-network-stats"]')?.textContent).toContain('4 点 · 4 边')
      expect(embeddedWrap.querySelector('[data-testid="vector-edit-pen"]')?.getAttribute('aria-pressed')).toBe('true')
    } finally {
      await act(async () => {
        embeddedRoot.unmount()
      })
      embeddedWrap.remove()
    }
  })

  test('5117.3: triangle Shift+Backspace (delete & heal) deduplicates coincident edges to 2 points · 1 edge', () => {
    const triangle: Network = {
      fillRule: 'nonzero',
      vertices: [
        { id: 'v0', x: 0, y: 100 },
        { id: 'v1', x: 69.28, y: 0 },
        { id: 'v2', x: 138.56, y: 100 },
      ],
      edges: [
        { id: 'e0', from: 'v0', to: 'v1' },
        { id: 'e1', from: 'v1', to: 'v2' },
        { id: 'e2', from: 'v2', to: 'v0' },
      ],
      filledFaces: [['e0', 'e1', 'e2']],
    }
    const healed = deleteAndHealVertex(triangle, 'v1')
    expect(healed.vertices).toHaveLength(2)
    expect(healed.edges).toHaveLength(1)
    expect(healed.filledFaces).toEqual([])

    // Distinct curved arcs between the remaining 2 vertices (a 2-point curved lens) are still preserved.
    const curvedLoop: Network = {
      fillRule: 'nonzero',
      vertices: [
        { id: 'v0', x: 0, y: 50 },
        { id: 'v1', x: 50, y: 0 },
        { id: 'v2', x: 100, y: 50 },
      ],
      edges: [
        { id: 'e0', from: 'v0', to: 'v1', c1: { x: 0, y: 10 } },
        { id: 'e1', from: 'v1', to: 'v2', c2: { x: 100, y: 10 } },
        { id: 'e2', from: 'v2', to: 'v0', c1: { x: 100, y: 90 }, c2: { x: 0, y: 90 } },
      ],
    }
    const healedCurved = deleteAndHealVertex(curvedLoop, 'v1')
    expect(healedCurved.vertices).toHaveLength(2)
    expect(healedCurved.edges).toHaveLength(2)
  })

  test('5117.4: Draw-mode brush single-click honors active non-basic textured brush preset instead of plain ellipse', () => {
    for (const [style, expectedMode] of [
      ['heist', 'stretch'],
      ['bubblegum', 'scatter'],
    ] as const) {
      const dab = freehandNode(
        uid(),
        [{ x: 120, y: 140, pressure: 0.5 }],
        { ...defaultBrush(), width: 16, color: '#7451ca', style },
        1,
        'brush',
        'figma',
      )
      expect(dab.kind).toBe('vector')
      expect(dab.vectorBrush).toBeDefined()
      expect(dab.vectorBrush?.mode).toBe(expectedMode)
      expect(dab.network?.edges.length).toBeGreaterThanOrEqual(1)
      const doc = blank(`Brush dab ${style}`)
      doc.schemaVersion = 38
      doc.nodes[dab.id] = dab
      doc.pages[0].children = [dab.id]
      expect(() => validateDocument(doc)).not.toThrow()
      expect(kernelBounds(dab)).toBeTruthy()
      expect(kernelStrokePaths(dab)).toBeTruthy()
    }

    // Basic brush without a textured style keeps plain ellipse dot.
    const basicDab = freehandNode(
      uid(),
      [{ x: 120, y: 140, pressure: 0.5 }],
      { ...defaultBrush(), width: 16 },
      1,
      'brush',
      'figma',
    )
    expect(basicDab.kind).toBe('ellipse')
    expect(basicDab.vectorBrush).toBeUndefined()
  })
})

// ---------------------------------------------------------------------------
// Issue #5118: Individual Strokes, Mesh Gradient & 3D Spatial
// ---------------------------------------------------------------------------
describe('#5118 Individual Strokes, Mesh Gradient & 3D Spatial', () => {
  test('5118.1: switching Individual Strokes preset from Custom to Bottom unbinds zeroed-out sides and stays bottom after reselect', async () => {
    const host = setupDom()
    const doc = blank('Individual stroke bindings')
    const rect = node('rectangle', 20, 20, 120, 80)
    rect.strokes = [stroke('#111111', 8)]
    rect.strokeWeights = [8, 2, 2, 2]
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]
    doc.schemaVersion = 38
    const editor = trackEditor(doc)

    const varId = 'var-top-stroke'
    editor.change('绑定上描边变量', draft => {
      executeDesignSystemOperation(draft, 'collection.create', {
        id: 'col-borders',
        name: 'Borders',
        modes: ['Default'],
        defaultMode: 'Default',
      })
      executeDesignSystemOperation(draft, 'variable.create', {
        id: varId,
        collectionId: 'col-borders',
        name: 'borderTop',
        kind: 'number',
        values: { Default: 8 },
      })
      executeDesignSystemOperation(draft, 'variable.bind', {
        nodeId: rect.id,
        path: 'strokeWeights.0',
        variableId: varId,
      })
    })
    expect(editor.state.doc.nodes[rect.id].bindings?.['strokeWeights.0']).toBe(varId)
    editor.select([rect.id])

    const renderPanel = () =>
      root!.render(
        <PendingEditContext.Provider value={editor}>
          <StrokeProfilePanel
            n={editor.state.doc.nodes[rect.id]}
            index={0}
            editor={editor}
            update={(fn, label) => editor.updateProperties([rect.id], fn, label)}
          />
        </PendingEditContext.Provider>,
      )

    await act(async () => {
      renderPanel()
    })

    const select = host.querySelector<HTMLButtonElement>('button[role="combobox"][aria-label="四边描边"]')
    expect(select).not.toBeNull()
    expect(select!.dataset.value).toBe('custom')

    await act(async () => { select!.click() })
    const bottom = document.body.querySelector<HTMLButtonElement>('[role="listbox"][aria-label="四边描边"] [role="option"][data-value="bottom"]')
    expect(bottom).not.toBeNull()
    await act(async () => { bottom!.click() })

    const updated = editor.state.doc.nodes[rect.id]
    expect(updated.bindings?.['strokeWeights.0']).toBeUndefined()
    expect(updated.strokeWeights).toEqual([0, 0, 8, 0])

    // Unmount and remount (simulating deselect -> reselect): dropdown must stay 'bottom', NOT snap back to 'custom'.
    await act(async () => {
      root!.render(<div />)
    })
    await act(async () => {
      renderPanel()
    })
    const reselected = host.querySelector<HTMLButtonElement>('button[role="combobox"][aria-label="四边描边"]')
    expect(reselected).not.toBeNull()
    expect(reselected!.dataset.value).toBe('bottom')
  })

  test('5118.2a: switching from solid to Mesh Gradient in .property-color-popover activates canvas handles and keeps mesh popover open', async () => {
    const host = setupDom()
    const doc = blank('Solid to mesh')
    const rect = node('rectangle', 50, 50, 200, 160)
    rect.fills = [paint('#3b82f6')]
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]
    const editor = trackEditor(doc)
    editor.select([rect.id])

    function PaintHost() {
      const state = useSyncExternalStore(editor.subscribe, editor.snapshot)
      const current = state.doc.nodes[rect.id]
      const fill = current.fills[0]
      return (
        <PendingEditContext.Provider value={editor}>
          <PaintEditor
            editor={editor}
            nodeId={rect.id}
            target={fill.kind === 'solid' ? { kind: 'solid-fill', nodeId: rect.id, fillIndex: 0, fillId: fill.id } : undefined}
            value={fill}
            maxImagePixels={1_000_000}
            onChange={next => editor.updateProperties([rect.id], draft => { draft.fills[0] = next }, '编辑填充')}
          />
        </PendingEditContext.Provider>
      )
    }

    await act(async () => {
      root!.render(<PaintHost />)
    })

    const swatch = host.querySelector<HTMLButtonElement>('.color-swatch-trigger')!
    await act(async () => {
      swatch.click()
    })
    expect(document.querySelector('.property-color-popover')).not.toBeNull()

    const meshKindBtn = document.querySelector<HTMLButtonElement>('.property-color-popover button[aria-label="网格渐变"]')!
    expect(meshKindBtn).not.toBeNull()
    await act(async () => {
      meshKindBtn.click()
    })

    expect(editor.state.doc.nodes[rect.id].fills[0].kind).toBe('mesh')
    expect(gradientCanvasEdit()?.nodeId).toBe(rect.id)
    expect(gradientCanvasEdit()?.paintId).toBe(rect.fills[0].id)
    expect(document.querySelector('.property-color-popover')).not.toBeNull()
    expect(document.querySelector('.property-color-popover .popover-mesh-points')).not.toBeNull()
  })

  test('5118.2b: canvas mesh point handles apply paint.transform matching Rust MeshSampler', async () => {
    const host = setupDom()
    const doc = blank('Mesh transform handles')
    const rect = node('rectangle', 120, 80, 200, 100)
    const meshPaint = {
      ...paint('#4f46e5'),
      kind: 'mesh' as const,
      mesh: defaultMeshGradient(),
      transform: [1, 0, 0, 1, 0.5, 0] as [number, number, number, number, number, number],
    }
    rect.fills = [meshPaint]
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]
    const editor = trackEditor(doc)
    editor.select([rect.id])
    beginGradientCanvasEdit(editor, rect.id, meshPaint.id)

    // Direct math round-trip verification.
    const localPos = meshPointToLocal({ x: 0, y: 0 }, 200, 100, meshPaint.transform)
    expect(localPos).toEqual({ x: 100, y: 0 })
    expect(localToMeshPoint(localPos, 200, 100, meshPaint.transform)).toEqual({ x: 0, y: 0 })

    // Mounted SVG handle verification: mesh-point-0 at uv=(0,0) with tx=+0.5 on 200px wide rect at x=120 -> cx=220.
    const dragRef = { current: null }
    await act(async () => {
      root!.render(
        <svg>
          <CanvasMaterialAndShapeHandlesSvg
            showTransformHandles
            showLineEndpoints={false}
            canTransform
            state={editor.state}
            chromeSelected={[{ id: rect.id, matrix: rect.transform }]}
            chromeDocument={editor.state.doc}
            selected={[{ id: rect.id, matrix: rect.transform }]}
            dragRef={dragRef}
            hover={null}
            armedShapeId={undefined}
            zoom={1}
            selectionColor="#0d99ff"
            chromeCopy={canvasText['zh-CN']}
            editor={editor}
            editingFade={false}
            blurEffectIndex={undefined}
            blurStopIndex={undefined}
            onSelectBlurStop={undefined}
            locale="zh-CN"
            uiMode="figma"
            gradientEdit={gradientCanvasEdit()}
            gradientKeyboardTarget={null}
            world={() => ({ x: 0, y: 0 })}
            onStartParameter={() => {}}
          />
        </svg>,
      )
    })

    const meshGroup = host.querySelector('[data-testid="mesh-gradient-canvas"]')
    expect(meshGroup).not.toBeNull()
    const pt0 = host.querySelector<SVGCircleElement>('[data-testid="mesh-point-0"]')!
    expect(Number(pt0.getAttribute('cx'))).toBeCloseTo(220, 4)
    expect(Number(pt0.getAttribute('cy'))).toBeCloseTo(80, 4)
  })

  test('5118.2c: Inspector Mesh Pad CSS radial-gradient preview reflects vertex opacity 0', async () => {
    const host = setupDom()
    const opaqueMesh = defaultMeshGradient()
    const beforeBg = meshCssPreviewBackground(opaqueMesh)

    const transparentCenter = structuredClone(opaqueMesh)
    transparentCenter.points[4].opacity = 0
    const afterBg = meshCssPreviewBackground(transparentCenter)

    expect(afterBg).not.toBe(beforeBg)
    expect(afterBg).toContain('rgba(59, 130, 246, 0)')
    expect(afterBg.endsWith(', #4f46e5')).toBe(false)

    await act(async () => {
      root!.render(<MeshGradientEditor mesh={transparentCenter} onChange={() => {}} />)
    })
    const previewEl = host.querySelector<HTMLElement>('[data-testid="mesh-gradient-pad-preview"]')
    expect(previewEl).not.toBeNull()
    expect(previewEl!.style.backgroundImage).toContain('rgba(59, 130, 246, 0)')
    expect(previewEl!.style.backgroundColor).toBe('transparent')
  })

  test('5118.3: removing 3D transform resets spatialOpen so Undo does not ghost-reopen dialog, and extrusion error localizes in ZH', async () => {
    const host = setupDom()
    const doc = blank('Spatial undo & i18n')
    const rect = node('rectangle', 20, 20, 120, 80)
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]
    const editor = trackEditor(doc)
    editor.select([rect.id])
    expect(addSpatialEffect(editor, rect.id, 'pose')).toBe(true)

    await act(async () => {
      root!.render(
        <PendingEditContext.Provider value={editor}>
          <Inspector editor={editor} allowSpatial />
        </PendingEditContext.Provider>,
      )
    })

    // Open the 3D transform settings dialog.
    const trigger = host.querySelector<HTMLButtonElement>('button[aria-label="3D 变换 · 设置"]')!
    expect(trigger).not.toBeNull()
    await act(async () => {
      trigger.click()
    })
    expect(host.querySelector<HTMLElement>('[role="dialog"][aria-label="3D 变换 · 设置"]')?.hidden).toBe(false)

    // Remove 3D transform.
    const removeBtn = host.querySelector<HTMLButtonElement>('button[aria-label="移除 3D 变换"]')!
    expect(removeBtn).not.toBeNull()
    await act(async () => {
      removeBtn.click()
    })
    expect(editor.state.doc.nodes[rect.id].spatial).toBeUndefined()
    expect(host.querySelector('[role="dialog"][aria-label="3D 变换 · 设置"]')).toBeNull()

    // Press Undo (⌘Z): 3D transform row returns, but dialog MUST stay hidden (no ghost-reopen).
    await act(async () => {
      editor.undo()
    })
    expect(editor.state.doc.nodes[rect.id].spatial?.pose).toBeDefined()
    const restoredDialog = host.querySelector<HTMLElement>('[role="dialog"][aria-label="3D 变换 · 设置"]')
    expect(restoredDialog).not.toBeNull()
    expect(restoredDialog!.hidden).toBe(true)

    // Localization of Rust spatial extrusion error in ZH and round-trip in EN.
    const rawKernelError = 'Tilt with perspective requires solid vector layers without other enabled effects'
    const zh = canvasStatusLabel(rawKernelError)
    expect(zh).not.toBe(rawKernelError)
    expect(/[\u4e00-\u9fff]/.test(zh)).toBe(true)
    expect(translateProfessional(zh, 'zh-CN')).toBe(zh)
    expect(translateProfessional(zh, 'en')).toBe(rawKernelError)
  })
})
