// @vitest-environment jsdom
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, describe, expect, test } from 'vitest'
import { BitmapEditOverlay } from './BitmapEditOverlay'
import { CanvasMaterialAndShapeHandlesSvg } from './CanvasMaterialAndShapeHandlesSvg'
import { FigmaVectorPointControls } from './FigmaVectorPointControls'
import { Inspector } from './Inspector'
import { PaintEditor } from './PaintEditor'
import { StrokeProfilePanel } from './StrokeProfilePanel'
import {
  bitmapEditSnapshot,
  closeBitmapEdit,
  commitEditedBitmapToLayer,
  encodeRgbaToPngDataUrl,
  requestBitmapEdit,
} from './bitmap-pixel-edit'
import { canvasStatusLabel } from './canvas-status-label'
import { editableNetwork, editablePointNetwork } from './editable-network'
import { Editor } from './engine'
import { freehandNode } from './freehand'
import { endGradientCanvasEdit, gradientCanvasEdit } from './gradient-canvas-edit'
import { interfacePreference } from './interface-preference'
import { initializePicking } from './kernel/picking'
import { createMeshPreset, meshCssPreviewBackground } from './mesh-gradient'
import { blank, identity, node, paint, stroke } from './model'
import { deleteAndHealVertex } from './pen-geometry'
import { PendingEditContext } from './pending-edit-context'
import { translateProfessional } from './professional-dialog-messages'
import { previewShapeBuilder } from './shape-builder'
import { isSingleContinuousTextPath, sampleTextPathAtDistance } from './typography-advanced'
import { canvasText } from './canvas-interface-messages'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

if (typeof globalThis.ResizeObserver === 'undefined') {
  globalThis.ResizeObserver = class ResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
}

let root: Root | null = null
let container: HTMLDivElement | null = null
const editors: Editor[] = []

beforeAll(async () => {
  await initializePicking({
    wasm: new Uint8Array(await readFile(resolve(process.cwd(), 'public/kernel/design_kernel_bg.wasm'))),
    font: new Uint8Array(await readFile(resolve(process.cwd(), 'public/fonts/NotoSansSC.ttf'))),
  })
})

afterEach(() => {
  if (root) {
    act(() => { root!.unmount() })
    root = null
  }
  container?.remove()
  container = null
  closeBitmapEdit()
  endGradientCanvasEdit()
  editors.splice(0).forEach(editor => editor.dispose())
  interfacePreference.reset()
})

function mount(element: React.ReactNode) {
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  act(() => { root!.render(element) })
  return container
}

function makeTinyPng(): string {
  const rgba = new Uint8ClampedArray(16 * 16 * 4)
  for (let i = 0; i < 16 * 16; i++) {
    rgba[i * 4] = 59
    rgba[i * 4 + 1] = 130
    rgba[i * 4 + 2] = 246
    rgba[i * 4 + 3] = 255
  }
  return encodeRgbaToPngDataUrl(rgba, 16, 16)
}

function setInputAndEnter(input: HTMLInputElement, value: string) {
  act(() => {
    input.focus()
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  act(() => {
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
  })
}

describe('#5116 Bitmap Edit Overlay and Text on Path', () => {
  test('entering bitmap edit closes the outer color popover and nested picker Escape keeps overlay open', () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
    const png = makeTinyPng()
    const doc = blank('bitmap-edit')
    const rect = node('rectangle', 0, 0, 120, 120)
    rect.fills = [{ ...paint('#ffffff'), kind: 'image', image: png, fit: 'cover' }]
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]
    const editor = new Editor(doc)
    editors.push(editor)
    editor.select([rect.id])

    const view = mount(
      <PendingEditContext.Provider value={editor}>
        <PaintEditor
          value={editor.state.doc.nodes[rect.id].fills[0]}
          onChange={() => {}}
          maxImagePixels={1_000_000}
          nodeId={rect.id}
          editor={editor}
        />
      </PendingEditContext.Provider>,
    )

    const trigger = view.querySelector<HTMLButtonElement>('.color-swatch-trigger')!
    act(() => { trigger.click() })
    expect(document.querySelector('.property-color-popover')).not.toBeNull()

    const editBitmapBtn = [...document.querySelectorAll<HTMLButtonElement>('.property-color-popover button')]
      .find(btn => btn.textContent?.includes('编辑位图'))!
    expect(editBitmapBtn).toBeDefined()
    act(() => { editBitmapBtn.click() })

    expect(bitmapEditSnapshot()?.nodeId).toBe(rect.id)
    expect(document.querySelector('.property-color-popover')).toBeNull()

    act(() => { root!.unmount() })
    root = null
    container?.remove()
    container = null

    let closedCount = 0
    const initialBuffer = { width: 16, height: 16, data: new Uint8ClampedArray(16 * 16 * 4) }
    mount(
      <BitmapEditOverlay
        editor={editor}
        node={rect}
        paintId={rect.fills[0].id}
        imageUri={png}
        initialBuffer={initialBuffer}
        onClose={() => { closedCount += 1 }}
      />,
    )

    const swatchBtn = document.querySelector<HTMLButtonElement>('[data-testid="bitmap-edit-overlay"] .color-swatch-trigger')!
    expect(swatchBtn).not.toBeNull()
    act(() => { swatchBtn.click() })
    expect(document.querySelector('.property-color-popover')).not.toBeNull()

    // First Escape on the focused nested color picker closes ONLY the nested popover, keeping BitmapEditOverlay active
    const popoverTarget = (document.querySelector('.property-color-popover button') ?? document.querySelector('.property-color-popover')) as HTMLElement
    act(() => {
      popoverTarget.focus()
      popoverTarget.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    expect(closedCount).toBe(0)
    expect(document.querySelector('[data-testid="bitmap-edit-overlay"]')).not.toBeNull()
    expect(document.querySelector('.property-color-popover')).toBeNull()

    // Second Escape closes the BitmapEditOverlay session itself
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    expect(closedCount).toBe(1)
  })

  test('crop to selection keeps valid Figma fit instead of Sketch stretch', () => {
    const png = makeTinyPng()
    const doc = blank('bitmap-crop-fit')
    const rect = node('rectangle', 0, 0, 128, 128)
    rect.fills = [{ ...paint('#ffffff'), kind: 'image', image: png, fit: 'cover' }]
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]
    const editor = new Editor(doc)
    editors.push(editor)
    editor.select([rect.id])

    interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
    const okFigma = commitEditedBitmapToLayer(
      editor,
      { nodeId: rect.id, paintId: rect.fills[0].id },
      png,
      { sourceWidth: 128, sourceHeight: 128, rect: { x: 16, y: 16, width: 64, height: 64 } },
    )
    expect(okFigma).toBe(true)
    expect(editor.state.doc.nodes[rect.id].fills[0].fit).toBe('cover')

    interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
    const okSketch = commitEditedBitmapToLayer(
      editor,
      { nodeId: rect.id, paintId: rect.fills[0].id },
      png,
      { sourceWidth: 64, sourceHeight: 64, rect: { x: 0, y: 0, width: 32, height: 32 } },
    )
    expect(okSketch).toBe(true)
    expect(editor.state.doc.nodes[rect.id].fills[0].fit).toBe('stretch')
  })

  test('branching vector is rejected cleanly by Text on Path pre-check and closed negative offset wraps', () => {
    const tJunction = {
      fillRule: 'nonzero' as const,
      vertices: [
        { id: 'v0', x: 0, y: 50 },
        { id: 'v1', x: 50, y: 50 },
        { id: 'v2', x: 100, y: 50 },
        { id: 'v3', x: 50, y: 100 },
      ],
      edges: [
        { id: 'e0', from: 'v0', to: 'v1' },
        { id: 'e1', from: 'v1', to: 'v2' },
        { id: 'e2', from: 'v1', to: 'v3' },
      ],
    }
    expect(isSingleContinuousTextPath(tJunction)).toBe(false)

    const circle = node('ellipse', 0, 0, 200, 200)
    const circleNetwork = editableNetwork(circle)
    expect(isSingleContinuousTextPath(circleNetwork)).toBe(true)

    const atZero = sampleTextPathAtDistance(circleNetwork, 0, 0, false)!
    const atNeg80 = sampleTextPathAtDistance(circleNetwork, -80, 0, false)!
    const atWrapped = sampleTextPathAtDistance(circleNetwork, atZero.totalLength - 80, 0, false)!
    expect(atNeg80.anchor.x).toBeCloseTo(atWrapped.anchor.x, 3)
    expect(atNeg80.anchor.y).toBeCloseTo(atWrapped.anchor.y, 3)
    expect(Math.hypot(atNeg80.anchor.x - atZero.anchor.x, atNeg80.anchor.y - atZero.anchor.y)).toBeGreaterThan(20)
  })
})

describe('#5117 Shape Builder, Multi-anchor Radius, Triangle Heal, and Brush Click Dab', () => {
  test('unrelated top sibling mask does not block Shape Builder on unmasked lower shapes', () => {
    const doc = blank('sb-mask-order')
    const a = node('rectangle', 0, 0, 100, 100)
    const b = node('rectangle', 50, 0, 100, 100)
    const topMask = node('rectangle', 300, 0, 80, 80)
    topMask.mask = true
    doc.nodes[a.id] = a
    doc.nodes[b.id] = b
    doc.nodes[topMask.id] = topMask
    doc.pages[0].children = [a.id, b.id, topMask.id]

    const preview = previewShapeBuilder(doc, [a.id, b.id])
    expect(preview.regions.length).toBeGreaterThanOrEqual(3)

    // A mask sitting BELOW the selected inputs still masks them and must be rejected.
    doc.pages[0].children = [topMask.id, a.id, b.id]
    expect(() => previewShapeBuilder(doc, [a.id, b.id])).toThrow('请先将蒙版内容转换为独立矢量')

    // Breaking the mask chain before a & b makes them unmasked again.
    a.maskChain = 'break'
    const brokenPreview = previewShapeBuilder(doc, [a.id, b.id])
    expect(brokenPreview.regions.length).toBeGreaterThanOrEqual(3)
  })

  test('FigmaVectorPointControls allows batch corner radius edits across multiple selected anchors (uniform and mixed)', () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
    const doc = blank('multi-anchor-radius')
    const rect = node('rectangle', 0, 0, 120, 80)
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]
    const editor = new Editor(doc)
    editors.push(editor)

    const net = editablePointNetwork(rect, false)
    const tl = net.vertices.find(v => v.x === 0 && v.y === 0)!.id
    const tr = net.vertices.find(v => v.x === 120 && v.y === 0)!.id
    editor.select([rect.id])
    editor.set({ tool: 'vector', editingVertex: tr, editingVertices: [tl, tr] })

    const view = mount(
      <PendingEditContext.Provider value={editor}>
        <FigmaVectorPointControls editor={editor} node={editor.state.doc.nodes[rect.id]} styleScale={1} />
      </PendingEditContext.Provider>,
    )

    const radiusInput = view.querySelector<HTMLInputElement>('input[aria-label="顶点圆角"]')!
    expect(radiusInput).not.toBeNull()
    expect(radiusInput.disabled).toBe(false)

    setInputAndEnter(radiusInput, '20')
    expect(editor.state.doc.nodes[rect.id].radii).toEqual([20, 20, 0, 0])

    // Also verify mixed per-vertex radii on a closed straight vector contour
    const vec = node('vector', 0, 0, 120, 80)
    vec.network = {
      fillRule: 'nonzero',
      vertices: [
        { id: 'v0', x: 0, y: 0 },
        { id: 'v1', x: 120, y: 0 },
        { id: 'v2', x: 120, y: 80 },
        { id: 'v3', x: 0, y: 80 },
      ],
      edges: [
        { id: 'e0', from: 'v0', to: 'v1' },
        { id: 'e1', from: 'v1', to: 'v2' },
        { id: 'e2', from: 'v2', to: 'v3' },
        { id: 'e3', from: 'v3', to: 'v0' },
      ],
    }
    const doc2 = blank('multi-anchor-mixed')
    doc2.nodes[vec.id] = vec
    doc2.pages[0].children = [vec.id]
    const editor2 = new Editor(doc2)
    editors.push(editor2)
    editor2.select([vec.id])
    editor2.set({ tool: 'vector', editingVertex: 'v0', editingVertices: ['v0'] })
    act(() => {
      root!.render(
        <PendingEditContext.Provider value={editor2}>
          <FigmaVectorPointControls editor={editor2} node={editor2.state.doc.nodes[vec.id]} styleScale={1} />
        </PendingEditContext.Provider>,
      )
    })
    setInputAndEnter(view.querySelector<HTMLInputElement>('input[aria-label="顶点圆角"]')!, '10')
    editor2.set({ tool: 'vector', editingVertex: 'v1', editingVertices: ['v0', 'v1'] })
    act(() => {
      root!.render(
        <PendingEditContext.Provider value={editor2}>
          <FigmaVectorPointControls editor={editor2} node={editor2.state.doc.nodes[vec.id]} styleScale={1} />
        </PendingEditContext.Provider>,
      )
    })
    const mixedInput = view.querySelector<HTMLInputElement>('input[aria-label="顶点圆角"]')!
    expect(mixedInput.disabled).toBe(false)
    expect(mixedInput.placeholder).toBe('混合')
    setInputAndEnter(mixedInput, '18')
    expect(editor2.state.doc.nodes[vec.id].vectorGeometry?.cornerSource?.radii.slice(0, 2)).toEqual([18, 18])
  })

  test('deleteAndHealVertex on a triangle deduplicates coincident edges (2 vertices, 1 edge)', () => {
    const triangle = {
      fillRule: 'nonzero' as const,
      vertices: [
        { id: 'a', x: 50, y: 0 },
        { id: 'b', x: 100, y: 100 },
        { id: 'c', x: 0, y: 100 },
      ],
      edges: [
        { id: 'e0', from: 'a', to: 'b' },
        { id: 'e1', from: 'b', to: 'c' },
        { id: 'e2', from: 'c', to: 'a' },
      ],
    }
    const healed = deleteAndHealVertex(triangle, 'a')
    expect(healed.vertices).toHaveLength(2)
    expect(healed.edges).toHaveLength(1)
  })

  test('brush single-click dab in Figma Draw respects the active non-basic brush preset', () => {
    const dab = freehandNode(
      'dab1',
      [{ x: 100, y: 100, pressure: 0.5 }],
      { width: 16, color: '#2563eb', smoothing: 0.8, pressure: true, style: 'heist', direction: 'forward' },
      1,
      'brush',
      'figma',
      'zh-CN',
    )
    expect(dab.kind).toBe('vector')
    expect(dab.vectorBrush).toBeDefined()
    expect(dab.vectorBrush?.mode).toBe('stretch')
    expect(dab.network?.vertices).toHaveLength(2)
    expect(dab.network?.edges).toHaveLength(1)

    const doc = blank('brush-dab')
    doc.nodes[dab.id] = dab
    doc.pages[0].children = [dab.id]
    const editor = new Editor(doc)
    editors.push(editor)
    expect(editor.state.doc.nodes[dab.id].vectorBrush).toBeDefined()
  })
})

describe('#5118 Individual Strokes, Mesh Gradient, and 3D Spatial Transform', () => {
  test('switching Individual Strokes from Custom to Bottom unbinds top strokeWeights.0 and stays Bottom', () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
    const doc = blank('individual-strokes')
    doc.schemaVersion = 38
    doc.designSystem = {
      collections: { c1: { name: 'Sizes', modes: ['Default'], defaultMode: 'Default' } },
      variables: { v1: { name: 'borderTop', collection: 'c1', kind: 'number', values: { Default: 8 } } },
      styles: {},
      activeModes: {},
      libraries: {},
    }
    const rect = node('rectangle', 0, 0, 120, 80)
    rect.strokes = [stroke('#000000', 2)]
    rect.strokeWeights = [8, 2, 2, 2]
    rect.bindings = { 'strokeWeights.0': 'v1' }
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]
    const editor = new Editor(doc)
    editors.push(editor)
    editor.select([rect.id])

    const renderPanel = () => (
      <PendingEditContext.Provider value={editor}>
        <StrokeProfilePanel
          n={editor.state.doc.nodes[rect.id]}
          index={0}
          editor={editor}
          update={(fn, label) => editor.update([rect.id], fn, label)}
        />
      </PendingEditContext.Provider>
    )

    const view = mount(renderPanel())
    const select = view.querySelector<HTMLSelectElement>('select[aria-label="四边描边"]')!
    expect(select).not.toBeNull()
    expect(select.value).toBe('custom')
    act(() => {
      Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value')!.set!.call(select, 'bottom')
      select.dispatchEvent(new Event('change', { bubbles: true }))
    })

    const updated = editor.state.doc.nodes[rect.id]
    expect(updated.strokeWeights).toEqual([0, 0, 8, 0])
    expect(updated.bindings?.['strokeWeights.0']).toBeUndefined()

    // Remounting (simulating deselect + reselect) keeps Bottom instead of bouncing back to Custom
    act(() => { root!.unmount() })
    root = createRoot(container!)
    act(() => { root!.render(renderPanel()) })
    expect(container!.querySelector<HTMLSelectElement>('select[aria-label="四边描边"]')?.value).toBe('bottom')
  })

  test('Mesh Gradient: solid->mesh activates canvas edit, handles honor paint.transform, and CSS preview reflects opacity 0', () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
    const doc = blank('mesh-edits')
    const rect = node('rectangle', 100, 100, 200, 100)
    rect.fills = [paint('#3b82f6')]
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]
    const editor = new Editor(doc)
    editors.push(editor)
    editor.select([rect.id])

    const renderPaintEditor = () => (
      <PendingEditContext.Provider value={editor}>
        <PaintEditor
          value={editor.state.doc.nodes[rect.id].fills[0]}
          onChange={nextPaint => {
            editor.update([rect.id], target => { target.fills[0] = nextPaint }, '修改填充')
            act(() => { root!.render(renderPaintEditor()) })
          }}
          maxImagePixels={1_000_000}
          nodeId={rect.id}
          editor={editor}
        />
      </PendingEditContext.Provider>
    )

    const view = mount(renderPaintEditor())
    act(() => { view.querySelector<HTMLButtonElement>('.color-swatch-trigger')!.click() })
    const meshKindBtn = [...document.querySelectorAll<HTMLButtonElement>('.property-color-popover .property-color-kinds button')]
      .find(btn => btn.getAttribute('aria-label') === '网格渐变' || btn.textContent?.includes('网格'))!
    expect(meshKindBtn).toBeDefined()
    act(() => { meshKindBtn.click() })

    expect(editor.state.doc.nodes[rect.id].fills[0].kind).toBe('mesh')
    expect(gradientCanvasEdit()?.paintId).toBe(rect.fills[0].id)
    expect(document.querySelector('.property-color-popover')).not.toBeNull()

    // Mesh CSS preview reflects center vertex opacity 0
    const opaqueMesh = createMeshPreset('aurora')
    const transparentCenter = structuredClone(opaqueMesh)
    transparentCenter.points[4].opacity = 0
    const cssOpaque = meshCssPreviewBackground(opaqueMesh)
    const cssZero = meshCssPreviewBackground(transparentCenter)
    expect(cssZero).not.toBe(cssOpaque)
    expect(cssZero).toContain('radial-gradient(circle at 50% 50%, transparent 0%, transparent 68%)')

    // Canvas mesh handles apply paint.transform = [1, 0, 0, 1, 0.5, 0] (+100px on 200px width)
    editor.update([rect.id], target => {
      target.fills[0] = {
        ...target.fills[0],
        kind: 'mesh',
        mesh: opaqueMesh,
        transform: [1, 0, 0, 1, 0.5, 0],
      }
    }, '变换网格渐变')
    const edit = gradientCanvasEdit()!
    act(() => { root!.unmount() })
    root = createRoot(container!)
    const selectedEntry = [{ id: rect.id, matrix: identity() }]
    act(() => {
      root!.render(
        <svg>
          <CanvasMaterialAndShapeHandlesSvg
            showTransformHandles={true}
            showLineEndpoints={false}
            canTransform={true}
            state={editor.state}
            chromeSelected={selectedEntry}
            selected={selectedEntry}
            chromeDocument={editor.state.doc}
            dragRef={{ current: null }}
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
            gradientEdit={edit}
            gradientKeyboardTarget={null}
            world={() => ({ x: 0, y: 0 })}
            onStartParameter={() => {}}
          />
        </svg>,
      )
    })
    const pt0 = container!.querySelector<SVGCircleElement>('[data-testid="mesh-point-0"]')!
    expect(pt0).not.toBeNull()
    expect(Number(pt0.getAttribute('cx'))).toBeCloseTo(100, 3)
  })

  test('3D spatial transform remove resets dialog state on undo and localizes extrusion error', () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
    const doc = blank('spatial-undo')
    doc.schemaVersion = 24
    const rect = node('rectangle', 0, 0, 120, 80)
    rect.spatial = { pose: { rotateX: 15, rotateY: 0, rotateZ: 0, depth: 0, origin: [0.5, 0.5], visible: true, backfaceVisible: true } }
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]
    const editor = new Editor(doc)
    editors.push(editor)
    editor.select([rect.id])

    const view = mount(<Inspector editor={editor} />)
    const settingsBtn = view.querySelector<HTMLButtonElement>('button[aria-label="3D 变换 · 设置"]')!
    expect(settingsBtn).not.toBeNull()
    act(() => { settingsBtn.click() })
    expect(settingsBtn.getAttribute('aria-expanded')).toBe('true')

    const removeBtn = view.querySelector<HTMLButtonElement>('button[aria-label="移除 3D 变换"]')!
    expect(removeBtn).not.toBeNull()
    act(() => { removeBtn.click() })
    expect(editor.state.doc.nodes[rect.id].spatial).toBeUndefined()

    act(() => { editor.undo() })
    const reopenedTrigger = view.querySelector<HTMLButtonElement>('button[aria-label="3D 变换 · 设置"]')!
    expect(reopenedTrigger).not.toBeNull()
    expect(reopenedTrigger.getAttribute('aria-expanded')).toBe('false')
    const popup = view.querySelector<HTMLElement>('[role="dialog"][aria-label="3D 变换 · 设置"]')
    expect(popup?.hidden).toBe(true)

    const rawErr = 'Tilt with perspective requires solid vector layers without other enabled effects'
    const zh = canvasStatusLabel(rawErr)
    expect(zh).not.toBe(rawErr)
    expect(/[\u4e00-\u9fff]/.test(zh)).toBe(true)
    expect(translateProfessional(zh, 'en')).toBe(rawErr)
  })
})
