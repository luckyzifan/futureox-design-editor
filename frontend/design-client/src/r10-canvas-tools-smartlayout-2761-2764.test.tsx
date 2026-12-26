// Regression tests for GitHub Issues #2761, #2762, #2763, and #2764:
// - #2761: Shape Builder Worker/Main-Thread PICK_CACHE isolation, stroked-only
//   interiors, radial donut spokes, and overlay Cmd+Z/Shift+Cmd+Z draft undo/redo
// - #2762: Sketch Smart Layout Symbol Instance reflow, hidden layers, stable-ID
//   background lookup, minSize/maxSize UI, and Shift+A inferred vertical card flow
// - #2763: .fig CODE_BLOCK/STICKY/SHAPE_WITH_TEXT text children + fail-closed
//   .fig export, free connector move/group/duplicate sync, zero-height Line guard,
//   cross-page connector detach, and code block lifetime/4096/edit/resize behavior
// - #2764: Text-on-Path parent insertion & locale, component instance repeat
//   overrides & clearing, normalized bakeRepeatsInDocument bounds, and ReviewsPanel
//   resolve-deselect + mode visibility parity.
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { compileSchema, decodeBinarySchema } from 'kiwi-schema'
import { deflateSync, inflateSync } from 'fflate'
import { Canvas } from './Canvas'
import { Editor } from './engine'
import {
  blank,
  defaultLayout,
  node,
  paint,
  stroke,
  uid,
  validateDocument,
  type DesignDocument,
} from './model'
import {
  createShapeBuilderSession,
  previewShapeBuilder,
  type ShapeBuilderResponse,
} from './shape-builder'
import { shapeBuilderSegmentRegions } from './shape-builder-picking'
import { ShapeBuilderCanvasOverlay } from './ShapeBuilderCanvasOverlay'
import {
  applySketchSmartLayoutDirection,
  readSketchSmartLayoutDirection,
  readSketchSmartLayoutLimits,
  SketchSmartLayoutEditor,
} from './SketchSmartLayoutEditor'
import { SketchSmartLayoutDialog } from './SketchSmartLayoutDialog'
import { dispatchEditorCommand } from './editor-commands'
import { interfacePreference } from './interface-preference'
import { shortcutPreference } from './shortcut-preference'
import { boardObjects } from './board-tools'
import { bakeRepeatsInDocument, defaultRepeat } from './repeat-transforms'
import { ReviewsPanel } from './ReviewsPanel'
import { connectorEndpointForLocalPoint } from './utility-tools'
import { figArchive, importFig } from './import-fig'
import { export_fig_json, VectorEngine } from './generated/design-kernel/design_kernel'

const bootstrapDom = await vi.hoisted(async () => {
  // @ts-expect-error jsdom is a test-only runtime dependency.
  const { JSDOM } = await import('jsdom')
  const initial = new JSDOM('<!doctype html><html><body></body></html>')
  for (const name of ['window', 'document', 'navigator']) {
    vi.stubGlobal(name, name === 'window' ? initial.window : initial.window[name])
  }
  return initial
})
bootstrapDom.window.close()

vi.mock('./kernel/Surface', async () => {
  const { useLayoutEffect } = await import('react')
  return {
    KernelSurface(props: import('./kernel/Surface').SurfaceProps) {
      useLayoutEffect(() => {
        props.onPresentation?.({
          ...props,
          epoch: props.presentationEpoch!,
          pixelRatio: 1,
          managed: false,
        })
      }, [
        props.document,
        props.pageId,
        props.view,
        props.width,
        props.height,
        props.presentationEpoch,
        props.onPresentation,
      ])
      return <canvas data-frame-visible="true" width={1000} height={800} style={{ opacity: 1 }} />
    },
  }
})

let dom: any
let root: Root
let mount: HTMLDivElement
const editors: Editor[] = []
let frames: Map<number, FrameRequestCallback>
let frameId: number

beforeEach(() => {
  dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://design.invalid/' })
  for (const name of [
    'window',
    'document',
    'navigator',
    'HTMLElement',
    'HTMLInputElement',
    'HTMLSelectElement',
    'HTMLTextAreaElement',
    'HTMLCanvasElement',
    'SVGElement',
    'Element',
    'Node',
    'Event',
    'MouseEvent',
    'WheelEvent',
    'KeyboardEvent',
    'FocusEvent',
    'localStorage',
  ]) {
    vi.stubGlobal(name, name === 'window' ? dom.window : dom.window[name])
  }
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'MacIntel' })
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('devicePixelRatio', 1)
  vi.stubGlobal('CSS', {
    escape: (value: string) => value.replace(/[^a-zA-Z0-9_-]/g, (c) => `\\${c}`),
  })
  dom.window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  frames = new Map()
  frameId = 0
  vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => {
    frames.set(++frameId, fn)
    return frameId
  })
  vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id))
  Object.defineProperties(dom.window.HTMLElement.prototype, {
    clientWidth: { configurable: true, get: () => 1000 },
    clientHeight: { configurable: true, get: () => 800 },
  })
  vi.spyOn(dom.window.HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
    left: 0,
    top: 0,
    right: 1000,
    bottom: 800,
    width: 1000,
    height: 800,
    x: 0,
    y: 0,
    toJSON() {},
  })
  dom.window.HTMLElement.prototype.setPointerCapture = () => {}
  dom.window.HTMLElement.prototype.hasPointerCapture = () => false
  dom.window.HTMLElement.prototype.releasePointerCapture = () => {}
  vi.spyOn(dom.window.HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  localStorage.clear()
  interfacePreference.reset()
  shortcutPreference.set('sketch-like')
  mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
})

afterEach(async () => {
  await act(async () => root.unmount())
  editors.splice(0).forEach((e) => e.dispose())
  dom.window.close()
  interfacePreference.reset()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function makeEditor(doc: DesignDocument = blank()): Editor {
  const editor = new Editor(doc)
  editor.set({ view: { x: 0, y: 0, zoom: 1 }, snap: false, snapPixels: false })
  editors.push(editor)
  return editor
}

async function flushMicrotasks() {
  await act(async () => {
    for (let i = 0; i < 6; i++) await Promise.resolve()
  })
}

function dispatchPointer(
  target: Element,
  type: string,
  x: number,
  y: number,
  options: MouseEventInit = {},
) {
  const event = new dom.window.MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    clientX: x,
    clientY: y,
    button: 0,
    buttons: type === 'pointerup' ? 0 : 1,
    ...options,
  })
  Object.defineProperties(event, {
    pointerId: { value: 7 },
    isPrimary: { value: true },
    pointerType: { value: 'mouse' },
  })
  target.dispatchEvent(event)
  return event
}

const bundledDefaultFont = new Uint8Array(
  readFileSync(new URL('../public/fonts/NotoSansSC.ttf', import.meta.url)),
)

function renderRgba(doc: DesignDocument, width: number, height: number): Uint8Array {
  const engine = new VectorEngine()
  try {
    engine.load_font(bundledDefaultFont)
    engine.load_document(JSON.stringify(doc))
    return engine.render_rgba(
      JSON.stringify({
        pageId: doc.pages[0].id,
        width,
        height,
        view: { x: 0, y: 0, zoom: 1 },
        transparent: true,
        grid: false,
      }),
    )
  } finally {
    engine.free()
  }
}

const nativeFigBytes = new Uint8Array(
  readFileSync(
    new URL('../../../testing/fixtures/design/figma-materials-native-2026-10-08.fig', import.meta.url),
  ),
)
const nativeFigCanvas = figArchive(nativeFigBytes)['canvas.fig']
const nativeSchemaLen = new DataView(
  nativeFigCanvas.buffer,
  nativeFigCanvas.byteOffset,
  nativeFigCanvas.byteLength,
).getUint32(12, true)
const nativeSchemaPart = nativeFigCanvas.slice(16, 16 + nativeSchemaLen)
const figEncoder = compileSchema(decodeBinarySchema(inflateSync(nativeSchemaPart)))
const figGuid = (localID: number) => ({ sessionID: 1, localID })

function encodeFigWithLayer(layer: Record<string, unknown>): Uint8Array {
  const message = figEncoder.encodeMessage({
    blobs: [],
    nodeChanges: [
      { guid: figGuid(1), type: 'DOCUMENT', name: 'Document', documentColorProfile: 'SRGB' },
      {
        guid: figGuid(2),
        type: 'CANVAS',
        name: 'Page',
        parentIndex: { guid: figGuid(1), position: 'a' },
      },
      {
        guid: figGuid(3),
        type: 'FRAME',
        name: 'BoardItem',
        parentIndex: { guid: figGuid(2), position: 'a' },
        size: { x: 240, y: 120 },
        ...layer,
      },
    ],
  })
  const parts = [nativeSchemaPart, deflateSync(message)]
  const bytes = new Uint8Array(12 + parts.reduce((n, part) => n + 4 + part.length, 0))
  const view = new DataView(bytes.buffer)
  bytes.set(new TextEncoder().encode('fig-kiwi'))
  view.setUint32(8, 15, true)
  let offset = 12
  for (const part of parts) {
    view.setUint32(offset, part.length, true)
    bytes.set(part, offset + 4)
    offset += part.length + 4
  }
  return bytes
}

const systemMonoFont = [
  { path: '/System/Library/Fonts/Menlo.ttc', family: 'Menlo' },
  { path: '/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf', family: 'DejaVu Sans Mono' },
  ...(process.platform === 'win32' && process.env.WINDIR
    ? [{ path: join(process.env.WINDIR, 'Fonts', 'consola.ttf'), family: 'Consolas' }]
    : []),
].find((entry) => existsSync(entry.path))

function monoFonts(): DesignDocument['fonts'] | undefined {
  if (!systemMonoFont) return undefined
  return {
    mono: {
      family: systemMonoFont.family,
      data: readFileSync(systemMonoFont.path).toString('base64'),
    },
  }
}

describe('#2761 Shape Builder cache isolation, edge cases, and overlay undo', () => {
  test('Worker-realm cacheId never collides with main-thread PICK_CACHE or throws cache-expired', async () => {
    // Populate main-thread PICK_CACHE with Session A at (0..150, 0..100).
    const docA = blank()
    const a1 = node('rectangle', 0, 0, 100, 100)
    const a2 = node('rectangle', 50, 0, 100, 100)
    docA.nodes = { [a1.id]: a1, [a2.id]: a2 }
    docA.pages[0].children = [a1.id, a2.id]
    const previewA = previewShapeBuilder(docA, [a1.id, a2.id])
    expect(typeof previewA.cacheId).toBe('number')

    // Build real regions for Session B at (500..650, 500..600) in a separate
    // "Worker" realm that assigns cacheId = 1 (colliding with main thread!).
    const docB = blank()
    const b1 = node('rectangle', 500, 500, 100, 100)
    const b2 = node('rectangle', 550, 500, 100, 100)
    docB.nodes = { [b1.id]: b1, [b2.id]: b2 }
    docB.pages[0].children = [b1.id, b2.id]
    const realB = previewShapeBuilder(docB, [b1.id, b2.id])
    // Re-populate main-thread cache with Session A so slot previewA.cacheId holds A.
    const refreshedA = previewShapeBuilder(docA, [a1.id, a2.id])
    const collidingId = refreshedA.cacheId!

    const workerCalls: Array<{ mode: string; cacheId?: number }> = []
    const session = createShapeBuilderSession((rawRequest) => {
      const request = rawRequest as {
        mode: string
        cacheId?: number
        a?: { x: number; y: number }
        b?: { x: number; y: number }
      }
      workerCalls.push({ mode: request.mode, cacheId: request.cacheId })
      if (request.mode === 'partition') {
        const res: ShapeBuilderResponse = {
          regions: structuredClone(realB.regions),
          networks: [],
          cacheId: collidingId,
        }
        return Promise.resolve(res)
      }
      if (request.mode === 'pick') {
        const res: ShapeBuilderResponse = {
          regions: [],
          networks: [],
          hitRegionIds: shapeBuilderSegmentRegions(
            realB.regions,
            request.a!,
            request.b!,
          ),
          cacheId: collidingId,
        }
        return Promise.resolve(res)
      }
      return Promise.resolve({ regions: [], networks: [] })
    })

    const previewB = await session.preview(docB, [b1.id, b2.id])
    expect(previewB.cacheRealm).toBe('custom')
    expect(previewB.cacheId).toBeUndefined()
    expect(previewB.workerCacheId).toBe(collidingId)

    // Main-thread picking MUST hit B's real coordinates and NEVER return A's ghost
    // regions even if a caller passes the foreign collidingId or an evicted cacheId.
    expect(
      shapeBuilderSegmentRegions(previewB.regions, { x: 525, y: 550 }, { x: 525, y: 550 }, collidingId),
    ).toHaveLength(1)
    expect(
      shapeBuilderSegmentRegions(previewB.regions, { x: 25, y: 50 }, { x: 25, y: 50 }, collidingId),
    ).toEqual([])
    expect(
      shapeBuilderSegmentRegions(previewB.regions, { x: 525, y: 550 }, { x: 525, y: 550 }, 999999),
    ).toHaveLength(1)

    // Session.pick routes through the same Worker/custom transport using workerCacheId.
    const picked = await session.pick(previewB, { x: 525, y: 550 }, { x: 525, y: 550 })
    expect(picked).toHaveLength(1)
    expect(workerCalls.some((c) => c.mode === 'pick' && c.cacheId === collidingId)).toBe(true)
    session.dispose()
  })

  test('stroked-only closed circles and radial donut spokes partition cleanly via WASM', () => {
    const doc = blank()
    const circle = node('ellipse', 0, 0, 100, 100)
    circle.fills = []
    circle.strokes = [stroke('#111827', 4)]
    const divider = node('line', -20, 50, 140, 0)
    divider.strokes = [stroke('#111827', 2)]
    doc.nodes = { [circle.id]: circle, [divider.id]: divider }
    doc.pages[0].children = [circle.id, divider.id]
    const strokedPreview = previewShapeBuilder(doc, [circle.id, divider.id])
    expect(strokedPreview.regions.length).toBeGreaterThanOrEqual(2)

    const donutDoc = blank()
    // True compound donut (outer square 0..100 with inner hole 25..75, evenodd).
    const donut = node('vector', 0, 0, 100, 100)
    donut.fills = [paint('#3b82f6')]
    donut.strokes = []
    donut.network = {
      vertices: [
        { id: 'o0', x: 0, y: 0 },
        { id: 'o1', x: 100, y: 0 },
        { id: 'o2', x: 100, y: 100 },
        { id: 'o3', x: 0, y: 100 },
        { id: 'i0', x: 25, y: 25 },
        { id: 'i1', x: 75, y: 25 },
        { id: 'i2', x: 75, y: 75 },
        { id: 'i3', x: 25, y: 75 },
      ],
      edges: [
        { id: 'oe0', from: 'o0', to: 'o1' },
        { id: 'oe1', from: 'o1', to: 'o2' },
        { id: 'oe2', from: 'o2', to: 'o3' },
        { id: 'oe3', from: 'o3', to: 'o0' },
        { id: 'ie0', from: 'i0', to: 'i1' },
        { id: 'ie1', from: 'i1', to: 'i2' },
        { id: 'ie2', from: 'i2', to: 'i3' },
        { id: 'ie3', from: 'i3', to: 'i0' },
      ],
      fillRule: 'evenodd',
    }
    const spoke1 = node('line', -10, 50, 60, 0)
    spoke1.strokes = [stroke('#111827', 2)]
    const spoke2 = node('line', 50, -10, 0, 60)
    spoke2.strokes = [stroke('#111827', 2)]
    donutDoc.nodes = {
      [donut.id]: donut,
      [spoke1.id]: spoke1,
      [spoke2.id]: spoke2,
    }
    donutDoc.pages[0].children = [donut.id, spoke1.id, spoke2.id]
    const donutPreview = previewShapeBuilder(donutDoc, [donut.id, spoke1.id, spoke2.id])
    expect(donutPreview.warnings.some((w) => w.includes('悬空'))).toBe(false)
    expect(donutPreview.regions.length).toBeGreaterThanOrEqual(2)
  })

  test('ShapeBuilderCanvasOverlay commits live per gesture and intercepts Cmd+Z / Shift+Cmd+Z without touching pre-session editor history', async () => {
    const doc = blank()
    const a = node('rectangle', 0, 0, 100, 100)
    a.fills = [paint('#3b82f6')]
    const b = node('rectangle', 50, 0, 100, 100)
    b.fills = [paint('#10b981')]
    doc.nodes = { [a.id]: a, [b.id]: b }
    doc.pages[0].children = [a.id, b.id]

    const editor = makeEditor(doc)
    // Add one outer undo entry before opening Shape Builder.
    editor.update([a.id], { opacity: 0.9 }, 'prepare opacity')
    const docBeforeSession = editor.state.doc
    editor.select([a.id, b.id])
    editor.set({ tool: 'shape-builder' })

    const view = { x: 0, y: 0, zoom: 1 }
    await act(async () => {
      root.render(
        <ShapeBuilderCanvasOverlay
          editor={editor}
          view={view}
          size={{ width: 800, height: 600 }}
        />,
      )
    })
    await flushMicrotasks()

    const svg = mount.querySelector<SVGSVGElement>('[data-testid="shape-builder-canvas-svg"]')!
    expect(svg).toBeTruthy()
    vi.spyOn(svg, 'getBoundingClientRect').mockReturnValue({
      x: 0,
      y: 0,
      left: 0,
      top: 0,
      right: 800,
      bottom: 600,
      width: 800,
      height: 600,
      toJSON: () => ({}),
    })
    const initialRegionCount = svg.querySelectorAll('path[data-region-id]').length
    expect(initialRegionCount).toBe(3)

    // Gesture 1: merge left + center regions -> commits immediately to live doc.
    await act(async () => {
      dispatchPointer(svg, 'pointerdown', 25, 50)
      dispatchPointer(svg, 'pointermove', 75, 50)
      dispatchPointer(svg, 'pointerup', 75, 50)
    })
    await flushMicrotasks()
    const docAfterMerge = editor.state.doc
    expect(docAfterMerge).not.toBe(docBeforeSession)
    const afterMergeCount = svg.querySelectorAll('path[data-region-id]').length
    expect(afterMergeCount).toBe(2)

    // Gesture 2: Alt-erase right region -> commits immediately to live doc.
    await act(async () => {
      dispatchPointer(svg, 'pointerdown', 125, 50, { altKey: true })
      dispatchPointer(svg, 'pointerup', 125, 50, { altKey: true })
    })
    await flushMicrotasks()
    const afterEraseCount = svg.querySelectorAll('path[data-region-id]').length
    expect(afterEraseCount).toBe(1)

    // Press Cmd+Z once: undoes Gesture 2 (back to merge state), staying in shape-builder.
    await act(async () => {
      window.dispatchEvent(
        new dom.window.KeyboardEvent('keydown', {
          key: 'z',
          metaKey: true,
          bubbles: true,
          cancelable: true,
        }),
      )
    })
    await flushMicrotasks()
    expect(editor.state.tool).toBe('shape-builder')
    expect(editor.state.doc).toBe(docAfterMerge)
    expect(svg.querySelectorAll('path[data-region-id]').length).toBe(afterMergeCount)

    // Press Cmd+Z twice more: second undoes Gesture 1 (restores docBeforeSession), third MUST NOT touch outer opacity!
    await act(async () => {
      window.dispatchEvent(
        new dom.window.KeyboardEvent('keydown', {
          key: 'z',
          metaKey: true,
          bubbles: true,
          cancelable: true,
        }),
      )
    })
    await flushMicrotasks()
    expect(editor.state.doc).toBe(docBeforeSession)
    expect(editor.state.doc.nodes[a.id].opacity).toBe(0.9)
    await act(async () => {
      window.dispatchEvent(
        new dom.window.KeyboardEvent('keydown', {
          key: 'z',
          metaKey: true,
          bubbles: true,
          cancelable: true,
        }),
      )
    })
    await flushMicrotasks()
    expect(editor.state.doc).toBe(docBeforeSession)
    expect(editor.state.doc.nodes[a.id].opacity).toBe(0.9)

    // Press Shift+Cmd+Z twice: redoes Gesture 1 and Gesture 2.
    await act(async () => {
      window.dispatchEvent(
        new dom.window.KeyboardEvent('keydown', {
          key: 'z',
          metaKey: true,
          shiftKey: true,
          bubbles: true,
          cancelable: true,
        }),
      )
    })
    await flushMicrotasks()
    expect(svg.querySelectorAll('path[data-region-id]').length).toBe(afterMergeCount)
    await act(async () => {
      window.dispatchEvent(
        new dom.window.KeyboardEvent('keydown', {
          key: 'z',
          metaKey: true,
          shiftKey: true,
          bubbles: true,
          cancelable: true,
        }),
      )
    })
    await flushMicrotasks()
    expect(svg.querySelectorAll('path[data-region-id]').length).toBe(afterEraseCount)

    // Exit with Enter: stays cleanly committed without conflict!
    await act(async () => {
      window.dispatchEvent(
        new dom.window.KeyboardEvent('keydown', {
          key: 'Enter',
          bubbles: true,
          cancelable: true,
        }),
      )
    })
    await flushMicrotasks()
    expect(editor.state.tool).toBe('select')
    expect(editor.state.doc).not.toBe(docBeforeSession)
    expect(editor.state.doc.pages[0].children).toHaveLength(1)
  })
})

describe('#2762 Sketch Smart Layout & Shift+A Inferred Layout', () => {
  test('SketchSmartLayoutEditor and SketchSmartLayoutDialog expose and persist minSize / maxSize', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const doc = blank()
    const group = node('group', 0, 0, 200, 60)
    const child = node('rectangle', 0, 0, 200, 60)
    group.children = [child.id]
    doc.nodes = { [group.id]: group, [child.id]: child }
    doc.pages[0].children = [group.id]
    applySketchSmartLayoutDirection(doc, group, 'ltr')

    const editor = makeEditor(doc)
    editor.select([group.id])

    await act(async () => {
      root.render(
        <>
          <SketchSmartLayoutEditor
            editor={editor}
            doc={editor.state.doc}
            node={editor.state.doc.nodes[group.id]}
            ids={[group.id]}
          />
          <SketchSmartLayoutDialog editor={editor} />
        </>,
      )
    })

    const minInput = mount.querySelector<HTMLInputElement>('[data-testid="sketch-smart-layout-min-size"]')!
    const maxInput = mount.querySelector<HTMLInputElement>('[data-testid="sketch-smart-layout-max-size"]')!
    expect(minInput).toBeTruthy()
    expect(maxInput).toBeTruthy()
    expect(maxInput.type).toBe('text')
    const {hasPendingEdits,commitPendingEdits}=await import('./pending-edits')

    const nativeValueSetter = Object.getOwnPropertyDescriptor(
      dom.window.HTMLInputElement.prototype,
      'value',
    )!.set!
    await act(async () => {
      nativeValueSetter.call(minInput, '180')
      minInput.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
      expect(hasPendingEdits(editor)).toBe(true)
      expect(commitPendingEdits(editor)).toBe(true)
      expect(hasPendingEdits(editor)).toBe(false)
    })
    await act(async () => {
      nativeValueSetter.call(maxInput, '360')
      maxInput.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
      maxInput.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    })
    expect(readSketchSmartLayoutLimits(editor.authoredDocument, editor.authoredDocument.nodes[group.id])).toEqual({
      minSize: 180,
      maxSize: 360,
    })

    // Also test SketchSmartLayoutDialog minSize/maxSize submission.
    await act(async () => {
      await dispatchEditorCommand(editor, 'sketch-choose-smart-layout')
    })
    const dialogMin = document.querySelector<HTMLInputElement>('[data-testid="sketch-smart-layout-dialog-min-size"]')!
    const dialogMax = document.querySelector<HTMLInputElement>('[data-testid="sketch-smart-layout-dialog-max-size"]')!
    expect(dialogMin).toBeTruthy()
    expect(dialogMax).toBeTruthy()
    await act(async () => {
      nativeValueSetter.call(dialogMin, '120')
      dialogMin.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
      dialogMin.dispatchEvent(new dom.window.Event('change', { bubbles: true }))
      nativeValueSetter.call(dialogMax, '280')
      dialogMax.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
      dialogMax.dispatchEvent(new dom.window.Event('change', { bubbles: true }))
    })
    await act(async () => {
      document.querySelector<HTMLButtonElement>('[role="dialog"] button[type="submit"]')!.click()
    })
    expect(readSketchSmartLayoutDirection(editor.authoredDocument, editor.authoredDocument.nodes[group.id])).toBe('ltr')
    expect(readSketchSmartLayoutLimits(editor.authoredDocument, editor.authoredDocument.nodes[group.id])).toEqual({
      minSize: 120,
      maxSize: 280,
    })
  })

  test('Shift+A inferred autoLayout keeps wide non-overlapping card Heading in vertical flow with gap 12', () => {
    const doc = blank()
    const card = node('frame', 0, 0, 320, 200)
    const tag = node('rectangle', 16, 16, 40, 24)
    const heading = node('rectangle', 16, 52, 260, 40)
    const cta = node('rectangle', 16, 104, 100, 36)
    card.children = [tag.id, heading.id, cta.id]
    doc.nodes = {
      [card.id]: card,
      [tag.id]: tag,
      [heading.id]: heading,
      [cta.id]: cta,
    }
    doc.pages[0].children = [card.id]

    const editor = makeEditor(doc)
    editor.select([card.id])
    editor.autoLayout()

    const resolvedCard = editor.state.doc.nodes[card.id]
    expect(resolvedCard.layout?.mode).toBe('vertical')
    expect(resolvedCard.layout?.gap).toBe(12)
    expect(editor.state.doc.nodes[tag.id].sizing?.absolute).toBeFalsy()
    expect(editor.state.doc.nodes[heading.id].sizing?.absolute).toBeFalsy()
    expect(editor.state.doc.nodes[cta.id].sizing?.absolute).toBeFalsy()
  })

  test('Sketch Smart Layout reflows Symbol Instance overrides, unhides hidden layers, and preserves stable background IDs', () => {
    // 1. Symbol Instance inheriting Smart Layout from master
    const doc = blank()
    const master = node('frame', 0, 0, 200, 40)
    master.component = { variants: {}, properties: {} }
    const bg = node('rectangle', 0, 0, 200, 40)
    const icon = node('rectangle', 10, 10, 40, 20)
    const label = node('rectangle', 60, 10, 130, 20)
    master.children = [bg.id, icon.id, label.id]

    const inst = node('frame', 0, 80, 200, 40)
    inst.instance = {
      componentId: master.id,
      overrides: { [icon.id]: { visible: false } },
      propertyValues: {},
    }
    doc.nodes = {
      [master.id]: master,
      [bg.id]: bg,
      [icon.id]: icon,
      [label.id]: label,
      [inst.id]: inst,
    }
    doc.pages[0].children = [master.id, inst.id]
    applySketchSmartLayoutDirection(doc, master, 'ltr')

    const editor = makeEditor(doc)
    expect(editor.state.doc.nodes[inst.id].width).toBeCloseTo(150, 3)

    // 2. Unhiding initially-hidden layer expands group without overlap + deleting index 0 background never stretches badge
    const doc2 = blank()
    const grp = node('group', 0, 0, 120, 40)
    const gBg = node('rectangle', 0, 0, 120, 40)
    const badge = node('rectangle', 10, 10, 20, 20)
    const hidden = node('rectangle', 40, 10, 30, 20)
    hidden.visible = false
    const tail = node('rectangle', 40, 10, 40, 20)
    grp.children = [gBg.id, badge.id, hidden.id, tail.id]
    doc2.nodes = {
      [grp.id]: grp,
      [gBg.id]: gBg,
      [badge.id]: badge,
      [hidden.id]: hidden,
      [tail.id]: tail,
    }
    doc2.pages[0].children = [grp.id]
    applySketchSmartLayoutDirection(doc2, grp, 'ltr')

    const editor2 = makeEditor(doc2)
    editor2.update([hidden.id], { visible: true }, 'show hidden')
    const shownHidden = editor2.state.doc.nodes[hidden.id]
    const shiftedTail = editor2.state.doc.nodes[tail.id]
    expect(shiftedTail.transform[4]).toBeGreaterThanOrEqual(shownHidden.transform[4] + shownHidden.width)

    editor2.select([gBg.id])
    editor2.remove()
    expect(editor2.state.doc.nodes[badge.id].width).toBeCloseTo(20, 3)
  })
})

describe('#2763 Connectors, Code Blocks, and .fig Board Import/Export', () => {
  test('TS importFig creates visible text children for CODE_BLOCK/STICKY/SHAPE_WITH_TEXT and export_fig_json fails closed', () => {
    const codeBytes = encodeFigWithLayer({
      type: 'CODE_BLOCK',
      name: 'CodeCard',
      codeBlockLanguage: 'RUST',
      textData: { characters: "const S: &'static str = \"ok\";" },
      fillPaints: [],
    })
    const codeImported = importFig(codeBytes)
    validateDocument(codeImported.document)
    const codeContainer = Object.values(codeImported.document.nodes).find((n) => n.name === 'CodeCard')!
    expect(codeContainer.kind).toBe('frame')
    expect(codeContainer.board).toEqual({ kind: 'code-block', language: 'rust' })
    expect(codeContainer.children).toHaveLength(1)
    const codeText = codeImported.document.nodes[codeContainer.children[0]]
    expect(codeText.kind).toBe('text')
    expect(codeText.text).toBe("const S: &'static str = \"ok\";")
    expect(codeText.textStyle?.wrap).toBe(true)

    const stickyBytes = encodeFigWithLayer({
      type: 'STICKY',
      name: 'StickyCard',
      textData: { characters: 'Review note' },
      fillPaints: [{ type: 'SOLID', color: { r: 1, g: 0.95, b: 0.64, a: 1 } }],
    })
    const stickyImported = importFig(stickyBytes)
    const stickyContainer = Object.values(stickyImported.document.nodes).find((n) => n.name === 'StickyCard')!
    expect(stickyContainer.children).toHaveLength(1)
    expect(stickyImported.document.nodes[stickyContainer.children[0]].text).toBe('Review note')

    const shapeBytes = encodeFigWithLayer({
      type: 'SHAPE_WITH_TEXT',
      name: 'FlowBox',
      shapeWithTextType: 'ROUNDED_RECTANGLE',
      textData: { characters: 'Start' },
      fillPaints: [{ type: 'SOLID', color: { r: 0.9, g: 0.95, b: 1, a: 1 } }],
    })
    const shapeImported = importFig(shapeBytes)
    const shapeContainer = Object.values(shapeImported.document.nodes).find((n) => n.name === 'FlowBox')!
    expect(shapeContainer.kind).toBe('group')
    expect(shapeContainer.children.some((id) => shapeImported.document.nodes[id].kind === 'text')).toBe(true)

    // .fig export fails closed on board objects and connectors instead of silently dropping metadata.
    expect(() => export_fig_json(JSON.stringify(codeImported.document))).toThrow(/board|unsupported|export/i)

    const connDoc = blank()
    const conn = node('vector', 0, 0, 100, 100)
    conn.strokes = [stroke('#242424', 2)]
    conn.connector = {
      style: 'straight',
      from: { point: { x: 10, y: 10 } },
      to: { point: { x: 110, y: 110 } },
    }
    connDoc.nodes = { [conn.id]: conn }
    connDoc.pages[0].children = [conn.id]
    expect(() => export_fig_json(JSON.stringify(connDoc))).toThrow(/connector|unsupported|export/i)

    // Non-empty pixel render diff vs empty frame proves the synthesized text child actually renders!
    const renderDoc = structuredClone(codeImported.document)
    const withText = renderRgba(renderDoc, 240, 120)
    const emptyDoc = structuredClone(renderDoc)
    emptyDoc.nodes[codeContainer.children[0]].text = ''
    const withoutText = renderRgba(emptyDoc, 240, 120)
    let diff = 0
    for (let i = 0; i < withText.length; i++) if (withText[i] !== withoutText[i]) diff++
    expect(diff).toBeGreaterThan(0)
  })

  test('free connector syncs endpoints on move, parent group move, and duplicate; cross-page move detaches target', () => {
    const doc = blank()
    doc.schemaVersion = 10
    const conn = node('vector', 100, 100, 200, 100)
    conn.strokes = [stroke('#111827', 2)]
    conn.connector = {
      style: 'straight',
      from: { point: { x: 100, y: 100 } },
      to: { point: { x: 300, y: 200 } },
    }
    const box = node('rectangle', 400, 100, 80, 60)
    const attached = node('vector', 480, 130, 120, 1)
    attached.strokes = [stroke('#111827', 2)]
    attached.connector = {
      style: 'straight',
      from: { nodeId: box.id, anchor: { x: 1, y: 0.5 }, point: { x: 480, y: 130 } },
      to: { point: { x: 600, y: 130 } },
    }
    const page2Id = uid()
    doc.pages.push({ ...doc.pages[0], id: page2Id, name: 'Page 2', children: [] })
    doc.nodes = { [conn.id]: conn, [box.id]: box, [attached.id]: attached }
    doc.pages[0].children = [conn.id, box.id, attached.id]

    const editor = makeEditor(doc)
    // 1. Direct move of free connector
    editor.update(
      [conn.id],
      (n) => {
        n.transform[4] += 50
        n.transform[5] += 40
      },
      'move free connector',
    )
    expect(editor.state.doc.nodes[conn.id].connector!.from.point).toEqual({ x: 150, y: 140 })
    expect(editor.state.doc.nodes[conn.id].connector!.to.point).toEqual({ x: 350, y: 240 })

    // Subsequent unrelated commit must NOT snap endpoints back!
    editor.update([box.id], { opacity: 0.8 }, 'unrelated commit')
    expect(editor.state.doc.nodes[conn.id].connector!.from.point).toEqual({ x: 150, y: 140 })
    expect(editor.state.doc.nodes[conn.id].connector!.to.point).toEqual({ x: 350, y: 240 })

    // 2. Group free connector and move parent group
    editor.select([conn.id])
    editor.group()
    const groupId = editor.state.selection[0]
    editor.update(
      [groupId],
      (n) => {
        n.transform[4] += 30
        n.transform[5] += 20
      },
      'move parent group',
    )
    expect(editor.state.doc.nodes[conn.id].connector!.from.point).toEqual({ x: 180, y: 160 })
    expect(editor.state.doc.nodes[conn.id].connector!.to.point).toEqual({ x: 380, y: 260 })

    // 3. Duplicate free connector
    editor.select([conn.id])
    editor.duplicate()
    const dupId = editor.state.selection[0]
    expect(dupId).not.toBe(conn.id)
    const dupConn = editor.state.doc.nodes[dupId].connector!
    expect(dupConn.from.point.x).not.toBe(180)
    expect(dupConn.to.point.x - dupConn.from.point.x).toBeCloseTo(200, 3)

    // 4. Moving attached target to another page detaches endpoint to baked world point
    editor.moveLayersToPage(page2Id, [box.id])
    const detached = editor.state.doc.nodes[attached.id].connector!
    expect(detached.from.nodeId).toBeUndefined()
    expect(detached.from.anchor).toBeUndefined()
    expect(detached.from.point.x).toBeCloseTo(480, 3)
    expect(detached.from.point.y).toBeCloseTo(130, 3)
  })

  test('attaching a connector to zero-height/zero-width Line targets produces finite anchor coordinates (no NaN)', async () => {
    // Direct boundary check for degenerate 200×0, 0×200, and 0×0 targets.
    const hEnd = connectorEndpointForLocalPoint(
      { id: 'h-line', width: 200, height: 0 },
      { x: 50, y: 0 },
      { x: 150, y: 120 },
    )
    expect(hEnd.anchor).toEqual({ x: 0.25, y: 0.5 })
    const vEnd = connectorEndpointForLocalPoint(
      { id: 'v-line', width: 0, height: 200 },
      { x: 0, y: 100 },
      { x: 100, y: 220 },
    )
    expect(vEnd.anchor).toEqual({ x: 0.5, y: 0.5 })
    const nanEnd = connectorEndpointForLocalPoint(
      { id: 'nan-line', width: 200, height: 0 },
      { x: NaN, y: 0 },
      { x: 150, y: 120 },
    )
    expect(nanEnd.nodeId).toBeUndefined()

    // End-to-end Canvas drag starting on a horizontal Line node.
    const doc = blank()
    const line = node('line', 100, 120, 200, 1)
    line.strokes = [stroke('#111827', 4)]
    doc.nodes = { [line.id]: line }
    doc.pages[0].children = [line.id]

    const editor = makeEditor(doc)
    await act(async () => {
      root.render(<Canvas editor={editor} />)
    })
    await flushMicrotasks()
    const canvasHost = mount.querySelector<HTMLElement>('[data-testid="canvas"]')!
    await act(async () => {
      await dispatchEditorCommand(editor, 'set-tool-connector-straight')
    })
    await act(async () => {
      dispatchPointer(canvasHost, 'pointerdown', 150, 120)
    })
    await act(async () => {
      dispatchPointer(canvasHost, 'pointermove', 350, 220)
    })
    await act(async () => {
      dispatchPointer(canvasHost, 'pointerup', 350, 220)
    })
    const createdId = editor.state.selection[0]
    const created = editor.state.doc.nodes[createdId]
    expect(created.connector).toBeTruthy()
    expect(Number.isFinite(created.connector!.from.point.x)).toBe(true)
    expect(Number.isFinite(created.connector!.from.point.y)).toBe(true)
    if (created.connector!.from.anchor) {
      expect(Number.isFinite(created.connector!.from.anchor.x)).toBe(true)
      expect(Number.isFinite(created.connector!.from.anchor.y)).toBe(true)
    }
  })

  test.skipIf(!systemMonoFont)('code blocks wrap & resize inner text, shorten cleanly, highlight Rust lifetimes, and cap 420-line snippets at 4096 runs', async () => {
    const doc = blank()
    const fonts = monoFonts()
    if (fonts) {
      doc.schemaVersion = 4
      doc.fonts = fonts
    }
    const editor = makeEditor(doc)
    await dispatchEditorCommand(editor, 'set-tool-code-block')
    const created = boardObjects('code-block', { x: 20, y: 20, width: 320, height: 180 })
    editor.change('create code block', (draft) => {
      if (created.fonts) draft.fonts = { ...draft.fonts, ...created.fonts }
      for (const n of created.nodes) draft.nodes[n.id] = n
      draft.pages[0].children.push(created.root)
    })
    const rootNode = editor.state.doc.nodes[created.root]
    const textId = rootNode.children[0]
    const textNode = editor.state.doc.nodes[textId]
    expect(textNode.textStyle?.wrap).toBe(true)
    expect(textNode.constraints?.horizontal).toBe('stretch')
    expect(textNode.constraints?.vertical).toBe('stretch')

    // Resizing the code block frame stretches the inner text width.
    editor.update([created.root], { width: 520, height: 260 }, 'resize code block')
    expect(editor.state.doc.nodes[textId].width).toBeCloseTo(488, 3)

    // Rust lifetime highlighting does not swallow following code.
    editor.update([created.root], { board: { kind: 'code-block', language: 'rust' } }, 'set rust')
    const rustSnippet = "fn f<'a>(s: &'static str) -> char { 'x' }"
    editor.update([textId], { text: rustSnippet }, 'set rust code')
    const rustRuns = editor.state.doc.nodes[textId].textRuns ?? []
    expect(rustRuns.some((r) => rustSnippet.slice(r.start, r.end) === "'static" && r.color === '#d2a8ff')).toBe(true)
    expect(rustRuns.some((r) => rustSnippet.slice(r.start, r.end) === 'fn' && r.color === '#ff7b72')).toBe(true)

    // Shortening code text succeeds without stale textRuns rejection.
    editor.update([textId], { text: 'fn x() {}' }, 'shorten rust code')
    expect(editor.state.doc.nodes[textId].text).toBe('fn x() {}')

    // 420-line JS snippet succeeds gracefully and caps highlight runs at 4096.
    editor.update([created.root], { board: { kind: 'code-block', language: 'javascript' } }, 'set js')
    const longSnippet = Array.from(
      { length: 420 },
      (_, i) => `const value_${i} = ${i} + "item_${i}" // comment ${i}`,
    ).join('\n')
    editor.update([textId], { text: longSnippet }, 'set 420-line snippet')
    expect(editor.state.doc.nodes[textId].text).toBe(longSnippet)
    expect((editor.state.doc.nodes[textId].textRuns ?? []).length).toBeLessThanOrEqual(4096)
    expect((editor.state.doc.nodes[textId].textRuns ?? []).length).toBeGreaterThan(100)
  })
})

describe('#2764 Text-on-Path, Repeat Transforms, and Reviews Panel', () => {
  test('text-path tool inserts path-text inside the source path parent frame and respects English locale', async () => {
    interfacePreference.set({ locale: 'en' })
    const doc = blank()
    const frame = node('frame', 40, 40, 300, 200)
    const curve = node('vector', 20, 60, 200, 60)
    curve.fills = []
    curve.strokes = [stroke('#111827', 4)]
    curve.network = {
      vertices: [
        { id: 'v0', x: 0, y: 30 },
        { id: 'v1', x: 200, y: 30 },
      ],
      edges: [{ id: 'e0', from: 'v0', to: 'v1' }],
      fillRule: 'nonzero',
    }
    frame.children = [curve.id]
    doc.nodes = { [frame.id]: frame, [curve.id]: curve }
    doc.pages[0].children = [frame.id]

    const editor = makeEditor(doc)
    await act(async () => {
      root.render(<Canvas editor={editor} />)
    })
    await flushMicrotasks()
    const canvasHost = mount.querySelector<HTMLElement>('[data-testid="canvas"]')!
    await act(async () => {
      await dispatchEditorCommand(editor, 'set-tool-text-path')
    })
    await act(async () => {
      dispatchPointer(canvasHost, 'pointerdown', 160, 130)
      dispatchPointer(canvasHost, 'pointerup', 160, 130)
    })

    const createdId = editor.state.selection[0]
    const created = editor.state.doc.nodes[createdId]
    expect(created.kind).toBe('text')
    expect(created.textPath?.network.vertices).toHaveLength(2)
    expect(created.name).toBe('Text on Path')
    expect(created.text).toBe('Type on path')
    expect(editor.state.doc.nodes[frame.id].children).toContain(createdId)
    expect(editor.state.doc.pages[0].children).not.toContain(createdId)
  })

  test('component instances support repeat overrides & clearing, and bakeRepeatsInDocument normalizes union bounds', () => {
    const doc = blank()
    doc.schemaVersion = 15
    const master = node('frame', 0, 0, 40, 40)
    master.component = { variants: {}, properties: {} }
    const inst = node('frame', 100, 0, 40, 40)
    inst.instance = { componentId: master.id, overrides: {}, propertyValues: {} }
    doc.nodes = { [master.id]: master, [inst.id]: inst }
    doc.pages[0].children = [master.id, inst.id]

    const editor = makeEditor(doc)
    const rep = { ...defaultRepeat(inst), count: 3, translation: { x: 50, y: 0 } }
    editor.update([inst.id], { repeat: rep }, 'add repeat to instance')
    expect(editor.state.doc.nodes[inst.id].repeat).toEqual(rep)

    // Master has repeat, instance clears it explicitly.
    editor.update([master.id], { repeat: rep }, 'add repeat to master')
    editor.update([inst.id], { repeat: undefined }, 'clear repeat on instance')
    expect(editor.state.doc.nodes[inst.id].repeat).toBeUndefined()

    // bakeRepeatsInDocument normalizes union bounds & child local coordinates.
    const bakeDoc = blank()
    bakeDoc.schemaVersion = 15
    const item = node('rectangle', 300, 200, 50, 40)
    item.repeat = { ...defaultRepeat(item), count: 4, translation: { x: 60, y: 0 } }
    bakeDoc.nodes = { [item.id]: item }
    bakeDoc.pages[0].children = [item.id]

    const bakedIds = bakeRepeatsInDocument(bakeDoc, [item.id])
    const groupId = bakedIds[0]
    const groupNode = bakeDoc.nodes[groupId]
    expect(groupNode.transform[4]).toBeCloseTo(300, 3)
    expect(groupNode.transform[5]).toBeCloseTo(200, 3)
    expect(groupNode.width).toBeCloseTo(230, 3)
    expect(groupNode.height).toBeCloseTo(40, 3)
    expect(groupNode.children.map((id) => bakeDoc.nodes[id].transform[4])).toEqual([0, 60, 120, 180])

    // Baking inside a horizontal Auto Layout frame keeps subsequent siblings non-overlapping.
    const alDoc = blank()
    alDoc.schemaVersion = 15
    const stack = node('frame', 0, 0, 500, 100)
    stack.layout = { ...defaultLayout(), mode: 'horizontal', gap: 12, padding: [0, 0, 0, 0] }
    const repChild = node('rectangle', 0, 0, 50, 40)
    repChild.repeat = { ...defaultRepeat(repChild), count: 4, translation: { x: 60, y: 0 } }
    const sibling = node('rectangle', 0, 0, 60, 40)
    stack.children = [repChild.id, sibling.id]
    alDoc.nodes = { [stack.id]: stack, [repChild.id]: repChild, [sibling.id]: sibling }
    alDoc.pages[0].children = [stack.id]

    const bakedAlIds = bakeRepeatsInDocument(alDoc, [repChild.id])
    const alEditor = makeEditor(alDoc)
    const bakedGrp = alEditor.state.doc.nodes[bakedAlIds[0]]
    const alSibling = alEditor.state.doc.nodes[sibling.id]
    expect(bakedGrp.width).toBeCloseTo(230, 3)
    expect(alSibling.transform[4]).toBeCloseTo(242, 3)
  })

  test('ReviewsPanel clears selection when resolving a thread while showResolved is off and respects visibility toggles', async () => {
    interfacePreference.set({
      uiMode: 'figma',
      locale: 'en',
      figmaComments: true,
      figmaAnnotations: true,
      figmaResolved: false,
    })
    const doc = blank()
    const commentId = uid()
    const annotationId = uid()
    doc.reviews = [
      {
        id: commentId,
        pageId: doc.pages[0].id,
        position: { x: 50, y: 50 },
        kind: 'comment',
        resolved: false,
        messages: [{ id: uid(), author: 'Tester', text: 'Fix spacing', createdAt: 1 }],
      },
      {
        id: annotationId,
        pageId: doc.pages[0].id,
        position: { x: 120, y: 80 },
        kind: 'annotation',
        resolved: false,
        messages: [{ id: uid(), author: 'Tester', text: 'Button spec', createdAt: 2 }],
      },
    ]

    const editor = makeEditor(doc)
    editor.set({ tool: 'comments', commentSelection: commentId })

    await act(async () => {
      root.render(<ReviewsPanel editor={editor} />)
    })

    expect(mount.querySelectorAll('.review-thread')).toHaveLength(2)
    expect(mount.querySelector('textarea')).toBeTruthy()

    // Click Resolve while showResolved is unchecked -> selection clears and reply textarea disappears!
    const resolveBtn = Array.from(mount.querySelectorAll('button')).find((b) =>
      /mark as resolved|标为已解决/i.test(b.textContent || ''),
    )!
    expect(resolveBtn).toBeTruthy()
    await act(async () => {
      resolveBtn.click()
    })
    expect(editor.state.commentSelection).toBeUndefined()
    expect(mount.querySelector('textarea')).toBeNull()
    expect(mount.querySelectorAll('.review-thread')).toHaveLength(1)

    // Visibility toggles hide annotations / comments consistently with canvas pins.
    await act(async () => {
      interfacePreference.set({ figmaAnnotations: false })
    })
    expect(mount.querySelectorAll('.review-thread')).toHaveLength(0)

    await act(async () => {
      interfacePreference.set({ figmaResolved: true, figmaComments: false, figmaAnnotations: true })
    })
    expect(mount.querySelectorAll('.review-thread')).toHaveLength(1)
    expect(mount.textContent).toContain('Button spec')
    expect(mount.textContent).not.toContain('Fix spacing')
  })
})
