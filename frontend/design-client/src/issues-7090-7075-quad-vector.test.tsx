import { installDom, installTestGlobals } from './test-dom'
import { strFromU8, unzipSync } from 'fflate'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Canvas } from './Canvas'
import { canvasContextItems, nativeEditorMenuAvailability } from './canvas-menu-model'
import { dispatchEditorCommand } from './editor-commands'
import { dispatchEditorShortcut, resolveEditorShortcut } from './editor-shortcuts'
import { Editor } from './engine'
import {
  bindFigmaVectorDialog,
  figmaVectorOperationTarget,
  previewFigmaVectorOperation,
  splitVectorSelection,
} from './figma-vector-menu'
import { isFigmaVectorOperationNode } from './vector-split-paths'
import { export_sketch_json } from './generated/design-kernel/design_kernel'
import { interfacePreference } from './interface-preference'
import { blank, defaultLayout, defaultSizing, node, paint, stroke, validateDocument, type DesignDocument, type Matrix, type Paint } from './model'
import { emptySystem } from './design-system'
import { localizeEditHistoryLabel, translateProfessional } from './professional-dialog-messages'
import { cancelQuadTransform, endQuadTransform, quadTransformSnapshot } from './quad-transform-session'
import { shortcutPreference } from './shortcut-preference'
import { readSketchNodeBinding, setSketchNodeBinding } from './sketch-node-bindings'
import { joinSelectionPaths } from './sketch-path-commands'
import { inverse, multiply } from './geometry'

const bootstrap = await vi.hoisted(async () => {
  const { installDom } = await import('./test-dom')
  return installDom(['window', 'document', 'navigator'], '<!doctype html><html><body></body></html>')
})
bootstrap.window.close()

vi.mock('./kernel/Surface', async () => {
  const { useLayoutEffect } = await import('react')
  return {
    KernelSurface(props: import('./kernel/Surface').SurfaceProps) {
      useLayoutEffect(() => {
        props.onPresentation?.({ ...props, epoch: props.presentationEpoch ?? 0, pixelRatio: 1, managed: false })
      }, [props.document, props.pageId, props.view, props.width, props.height, props.presentationEpoch, props.onPresentation])
      return (
        <div data-testid="surface-boundary" style={{ position: 'absolute', inset: 0, pointerEvents: 'none' }}>
          <div className="kernel-workspace-backdrop" style={{ position: 'absolute', inset: 0, backgroundColor: '#f5f5f5' }} />
        </div>
      )
    },
  }
})

let dom: ReturnType<typeof installDom> | null = null
let root: Root | null = null
let mount: HTMLDivElement | null = null
const editors: Editor[] = []

function createEditor(doc: DesignDocument): Editor {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

function setupCanvasDom(platform = 'Linux x86_64') {
  dom = installDom([
    'window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'HTMLTextAreaElement',
    'HTMLCanvasElement', 'Element', 'Node', 'Event', 'MouseEvent', 'WheelEvent', 'KeyboardEvent',
    'FocusEvent', 'localStorage', 'SVGElement',
  ], '<!doctype html><html><body></body></html>', 'https://design.invalid/')
  Object.defineProperty(navigator, 'platform', { configurable: true, value: platform })
  const frames = new Map<number, FrameRequestCallback>()
  let frameId = 0
  installTestGlobals({
    IS_REACT_ACT_ENVIRONMENT: true,
    devicePixelRatio: 1,
    CSS: { escape: (value: string) => value.replace(/[^a-zA-Z0-9_-]/g, character => `\\${character}`) },
    ResizeObserver: class { observe() {} disconnect() {} },
    requestAnimationFrame: (fn: FrameRequestCallback) => {
      frames.set(++frameId, fn)
      return frameId
    },
    cancelAnimationFrame: (id: number) => {
      frames.delete(id)
    },
  })
  dom.window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
  Object.defineProperties(dom.window.HTMLElement.prototype, {
    clientWidth: { configurable: true, get: () => 1000 },
    clientHeight: { configurable: true, get: () => 800 },
  })
  vi.spyOn(dom.window.HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
    left: 0, top: 0, right: 1000, bottom: 800, width: 1000, height: 800, x: 0, y: 0, toJSON() {},
  })
  if (dom.window.SVGElement) {
    vi.spyOn(dom.window.SVGElement.prototype, 'getBoundingClientRect').mockReturnValue({
      left: 0, top: 0, right: 1000, bottom: 800, width: 1000, height: 800, x: 0, y: 0, toJSON() {},
    })
    dom.window.SVGElement.prototype.setPointerCapture = () => {}
    dom.window.SVGElement.prototype.hasPointerCapture = () => false
    dom.window.SVGElement.prototype.releasePointerCapture = () => {}
  }
  dom.window.HTMLElement.prototype.setPointerCapture = () => {}
  dom.window.HTMLElement.prototype.hasPointerCapture = () => false
  dom.window.HTMLElement.prototype.releasePointerCapture = () => {}
  vi.spyOn(dom.window.HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  localStorage.clear()
  mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
}

function pointerEvent(type: string, clientX: number, clientY: number, extra: Record<string, unknown> = {}) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX, clientY, button: 0, buttons: type === 'pointerup' ? 0 : 1, ...extra })
  Object.defineProperty(event, 'pointerId', { value: 1 })
  Object.defineProperty(event, 'pointerType', { value: 'mouse' })
  return event
}

beforeEach(() => {
  interfacePreference.reset()
  shortcutPreference.reset()
})

afterEach(async () => {
  for (const editor of editors) {
    if (quadTransformSnapshot()) cancelQuadTransform(editor)
  }
  if (root) {
    await act(async () => { root?.unmount() })
    root = null
  }
  mount = null
  for (const editor of editors.splice(0)) editor.dispose()
  if (dom) {
    dom.window.close()
    dom = null
  }
  vi.restoreAllMocks()
  interfacePreference.reset()
  shortcutPreference.reset()
})

test('#7090 Linux Sketch Ctrl+Alt+T Quad Transform renders above KernelSurface/stage, hides corner-radius dots, drags corners, and cancels on Esc', async () => {
  setupCanvasDom('Linux x86_64')
  shortcutPreference.set('sketch-like')
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })

  const doc = blank('117-resume')
  doc.schemaVersion = 19
  const label = node('rectangle', 100, 120, 140, 60)
  label.name = 'Label'
  label.fills = [paint('#0d99ff')]
  doc.nodes = { [label.id]: label }
  doc.pages[0].children = [label.id]

  const editor = createEditor(doc)
  editor.set({ view: { x: 0, y: 0, zoom: 1 }, snap: false, snapPixels: false })
  editor.select([label.id])

  await act(async () => {
    root?.render(<Canvas editor={editor} />)
  })

  expect(mount?.querySelector('[data-testid="canvas-selection-outline"]')).not.toBeNull()

  const shortcutInput = {
    key: 't',
    code: 'KeyT',
    ctrlKey: true,
    altKey: true,
    metaKey: false,
    shiftKey: false,
    repeat: false,
    isComposing: false,
    defaultPrevented: false,
    target: null as EventTarget | null,
    preventDefault() {},
  }
  const shortcutContext = { uiMode: 'sketch' as const, profile: 'sketch-like' as const, platform: 'linux' as const, desktop: true }
  expect(resolveEditorShortcut(editor, shortcutInput, shortcutContext)?.command).toBe('sketch-transform')

  await act(async () => {
    await dispatchEditorShortcut(editor, shortcutInput, shortcutContext)
  })

  const surface = mount?.querySelector<HTMLElement>('[data-testid="surface-boundary"]')
  const stage = mount?.querySelector<SVGSVGElement>('svg.stage')
  const overlay = mount?.querySelector<SVGSVGElement>('[data-testid="quad-transform-overlay"]')
  expect(surface).not.toBeNull()
  expect(stage).not.toBeNull()
  expect(overlay).not.toBeNull()
  if (!surface || !stage || !overlay) return

  // Quad Transform overlay must mount AFTER both KernelSurface and stage SVG,
  // with an explicit z-index strictly above stage so opaque canvas backdrops never occlude it.
  expect(surface.compareDocumentPosition(overlay) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  expect(stage.compareDocumentPosition(overlay) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  expect(Number(overlay.style.zIndex)).toBeGreaterThan(Number(stage.style.zIndex || 0))
  expect(overlay.style.pointerEvents).toBe('none')

  // Dashed outline, 4 square corners, 4 diamond edge midpoints, and Linux Ctrl hint are present.
  const outline = overlay.querySelector<SVGPolygonElement>('[data-testid="quad-transform-outline"]')
  expect(outline?.getAttribute('stroke-dasharray')).toBeTruthy()
  expect(overlay.querySelectorAll('[data-testid^="quad-transform-handle-"]')).toHaveLength(8)
  expect(overlay.querySelectorAll('[data-testid^="quad-transform-edge-handle-"]')).toHaveLength(4)
  expect(overlay.querySelector('text')?.textContent).toContain('Ctrl 移动单角')

  // Normal selection chrome and corner-radius handles stay hidden while Quad Transform owns the layer.
  expect(mount?.querySelector('[data-testid="canvas-selection-outline"]')).toBeNull()
  expect(mount?.querySelectorAll('[data-testid^="corner-radius-"]')).toHaveLength(0)

  // Drag top-left corner outward and verify geometry deforms live.
  const corner0 = overlay.querySelector<SVGElement>('[data-testid="quad-transform-handle-0"]')
  expect(corner0).not.toBeNull()
  expect(corner0?.style.pointerEvents).toBe('all')
  if (!corner0) return

  await act(async () => {
    corner0.dispatchEvent(pointerEvent('pointerdown', 100, 120))
    corner0.dispatchEvent(pointerEvent('pointermove', 70, 95, { ctrlKey: true }))
    corner0.dispatchEvent(pointerEvent('pointerup', 70, 95, { ctrlKey: true }))
  })

  const deformed = editor.state.doc.nodes[label.id]
  expect(deformed.kind).toBe('vector')
  expect(deformed.network?.vertices.length).toBeGreaterThanOrEqual(4)
  expect(deformed.width).toBeGreaterThan(140)
  expect(deformed.height).toBeGreaterThan(60)

  // Esc cancels the transform, restoring original geometry and normal selection outline.
  await act(async () => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
  })
  expect(quadTransformSnapshot()).toBeNull()
  expect(editor.state.doc.nodes[label.id].kind).toBe('rectangle')
  expect(editor.state.doc.nodes[label.id].width).toBe(140)
  expect(editor.state.doc.nodes[label.id].height).toBe(60)
  expect(mount?.querySelector('[data-testid="quad-transform-overlay"]')).toBeNull()
  expect(mount?.querySelector('[data-testid="canvas-selection-outline"]')).not.toBeNull()

  // Re-enter via Ctrl+Alt+T, drag, and confirm with Enter commits one undoable edit.
  await act(async () => {
    await dispatchEditorShortcut(editor, shortcutInput, shortcutContext)
  })
  const cornerAfterReopen = mount?.querySelector<SVGElement>('[data-testid="quad-transform-handle-0"]')
  expect(cornerAfterReopen).not.toBeNull()
  if (!cornerAfterReopen) return
  await act(async () => {
    cornerAfterReopen.dispatchEvent(pointerEvent('pointerdown', 100, 120))
    cornerAfterReopen.dispatchEvent(pointerEvent('pointermove', 80, 100, { ctrlKey: true }))
    cornerAfterReopen.dispatchEvent(pointerEvent('pointerup', 80, 100, { ctrlKey: true }))
    endQuadTransform(editor)
  })
  expect(editor.state.doc.nodes[label.id].kind).toBe('vector')
  expect(editor.canUndo).toBe(true)
})

function extractFirstSketchLayer(doc: DesignDocument): Record<string, unknown> {
  const bytes = export_sketch_json(JSON.stringify(doc))
  const files = unzipSync(bytes)
  const pagePath = Object.keys(files).find(file => file.startsWith('pages/') && file.endsWith('.json'))
  if (!pagePath) throw new Error('missing page json in exported .sketch archive')
  const page = JSON.parse(strFromU8(files[pagePath])) as { layers: Array<Record<string, unknown>> }
  return page.layers[0]
}

test('#7075.1 Sketch joinSelectionPaths clears sketchOpenPath on closed loop so .sketch export writes isClosed: true', () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  const doc = blank('Join Closed Loop')
  doc.schemaVersion = 17
  doc.designSystem = emptySystem()

  const leftU = node('vector', 40, 40, 100, 80)
  leftU.name = 'LeftU'
  leftU.fills = []
  leftU.strokes = [stroke('#112233', 2)]
  leftU.network = {
    vertices: [
      { id: 'l0', x: 60, y: 0 },
      { id: 'l1', x: 0, y: 0 },
      { id: 'l2', x: 0, y: 80 },
      { id: 'l3', x: 60, y: 80 },
    ],
    edges: [
      { id: 'le0', from: 'l0', to: 'l1' },
      { id: 'le1', from: 'l1', to: 'l2' },
      { id: 'le2', from: 'l2', to: 'l3' },
    ],
    fillRule: 'evenodd',
  }

  const rightU = node('vector', 100, 40, 60, 80)
  rightU.name = 'RightU'
  rightU.fills = []
  rightU.strokes = [stroke('#112233', 2)]
  rightU.network = {
    vertices: [
      { id: 'r0', x: 0, y: 80 },
      { id: 'r1', x: 60, y: 80 },
      { id: 'r2', x: 60, y: 0 },
      { id: 'r3', x: 0, y: 0 },
    ],
    edges: [
      { id: 're0', from: 'r0', to: 'r1' },
      { id: 're1', from: 'r1', to: 'r2' },
      { id: 're2', from: 'r2', to: 'r3' },
    ],
    fillRule: 'evenodd',
  }

  setSketchNodeBinding(doc, leftU, 'sketchOpenPath', 'true')
  setSketchNodeBinding(doc, rightU, 'sketchOpenPath', 'true')

  doc.nodes = { [leftU.id]: leftU, [rightU.id]: rightU }
  doc.pages[0].children = [leftU.id, rightU.id]

  const editor = createEditor(validateDocument(doc))
  const before = editor.authoredDocument
  editor.select([leftU.id, rightU.id])

  expect(joinSelectionPaths(editor)).toBe(true)

  const after = editor.authoredDocument
  const joined = after.nodes[leftU.id]
  expect(after.nodes[rightU.id]).toBeUndefined()
  expect(joined.network?.vertices).toHaveLength(6)
  expect(joined.network?.edges).toHaveLength(6)
  expect(joined.bindings).toBeUndefined()
  expect(readSketchNodeBinding(after, joined, 'sketchOpenPath')).toBeUndefined()
  const metadata = after.designSystem?.sketchContainers?.nodeMetadata as Record<string, unknown> | undefined
  expect(metadata?.[leftU.id]).toBeUndefined()

  // Real Rust WASM .sketch export must write isClosed: true with 6 curve points.
  const exported = extractFirstSketchLayer(after)
  expect(exported._class).toBe('shapePath')
  expect(exported.isClosed).toBe(true)
  expect(Array.isArray(exported.points) ? exported.points.length : 0).toBe(6)

  // English UI status and Undo labels localize cleanly without Han leaks.
  expect(translateProfessional(editor.state.message, 'en')).toBe('Join Paths')
  expect(localizeEditHistoryLabel(editor.undoLabel, 'en', 'sketch')).toBe('Join Paths')

  editor.undo()
  expect(editor.authoredDocument).toEqual(before)
})

test('#7075.1 negative control: joinSelectionPaths keeps sketchOpenPath and exports isClosed: false when result stays open', () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  const doc = blank('Join Open Chain')
  doc.schemaVersion = 17
  doc.designSystem = emptySystem()

  const a = node('vector', 20, 20, 60, 40)
  a.fills = []
  a.strokes = [stroke('#223344', 2)]
  a.network = {
    vertices: [{ id: 'a0', x: 0, y: 0 }, { id: 'a1', x: 60, y: 40 }],
    edges: [{ id: 'ae0', from: 'a0', to: 'a1' }],
    fillRule: 'evenodd',
  }

  const b = node('vector', 80, 20, 60, 40)
  b.fills = []
  b.strokes = [stroke('#223344', 2)]
  b.network = {
    vertices: [{ id: 'b0', x: 0, y: 40 }, { id: 'b1', x: 60, y: 0 }],
    edges: [{ id: 'be0', from: 'b0', to: 'b1' }],
    fillRule: 'evenodd',
  }

  setSketchNodeBinding(doc, a, 'sketchOpenPath', 'true')
  setSketchNodeBinding(doc, b, 'sketchOpenPath', 'true')

  doc.nodes = { [a.id]: a, [b.id]: b }
  doc.pages[0].children = [a.id, b.id]

  const editor = createEditor(validateDocument(doc))
  editor.select([a.id, b.id])
  expect(joinSelectionPaths(editor)).toBe(true)

  const after = editor.authoredDocument
  const joined = after.nodes[a.id]
  expect(readSketchNodeBinding(after, joined, 'sketchOpenPath')).toBe('true')
  const exported = extractFirstSketchLayer(after)
  expect(exported._class).toBe('shapePath')
  expect(exported.isClosed).toBe(false)
})

function dualSubpathNetwork() {
  return {
    vertices: [
      { id: 'l0', x: 0, y: 0 }, { id: 'l1', x: 80, y: 0 }, { id: 'l2', x: 80, y: 90 }, { id: 'l3', x: 0, y: 90 },
      { id: 'r0', x: 160, y: 0 }, { id: 'r1', x: 240, y: 0 }, { id: 'r2', x: 240, y: 90 }, { id: 'r3', x: 160, y: 90 },
    ],
    edges: [
      { id: 'le0', from: 'l0', to: 'l1' }, { id: 'le1', from: 'l1', to: 'l2' },
      { id: 'le2', from: 'l2', to: 'l3' }, { id: 'le3', from: 'l3', to: 'l0' },
      { id: 're0', from: 'r0', to: 'r1' }, { id: 're1', from: 'r1', to: 'r2' },
      { id: 're2', from: 'r2', to: 'r3' }, { id: 're3', from: 'r3', to: 'r0' },
    ],
    fillRule: 'evenodd' as const,
  }
}

function linearGradientPaint(withExplicitTransform: boolean): Paint {
  const fill: Paint = {
    ...paint('#ff0000'),
    kind: 'linear',
    angle: 0,
    stops: [
      { offset: 0, color: '#ff0000' },
      { offset: 1, color: '#0000ff' },
    ],
  }
  if (withExplicitTransform) fill.transform = [1, 0, 0, 1, 0, 0]
  return fill
}

function gradientUAt(transform: Matrix, u: number, v = 0.5): number {
  const inv = inverse(transform)
  return inv[0] * u + inv[2] * v + inv[4]
}

test('#7075.2 Figma Split Vector rebases gradient fills and strokes onto each split half local bounds', () => {
  interfacePreference.set({ uiMode: 'figma', locale: 'en' })
  const doc = blank('Gradient Split')
  doc.schemaVersion = 4
  const dual = node('vector', 40, 20, 240, 90)
  dual.name = 'GradDualVector'
  dual.network = dualSubpathNetwork()
  dual.fills = [linearGradientPaint(true), linearGradientPaint(false)]
  dual.strokes = [{ ...stroke('#ff0000', 4), paint: linearGradientPaint(true) }]
  doc.nodes = { [dual.id]: dual }
  doc.pages[0].children = [dual.id]

  const editor = createEditor(validateDocument(doc))
  const before = editor.authoredDocument
  editor.select([dual.id])

  expect(splitVectorSelection(editor)).toBe(true)

  const after = validateDocument(editor.authoredDocument)
  expect(editor.state.selection).toHaveLength(2)
  const pieces = editor.state.selection
    .map(id => after.nodes[id])
    .sort((a, b) => a.transform[4] - b.transform[4])
  const [left, right] = pieces

  expect(left.width).toBeCloseTo(80, 4)
  expect(left.height).toBeCloseTo(90, 4)
  expect(left.transform[4]).toBeCloseTo(40, 4)
  expect(right.width).toBeCloseTo(80, 4)
  expect(right.height).toBeCloseTo(90, 4)
  expect(right.transform[4]).toBeCloseTo(200, 4)

  // Explicit-transform linear fill: left covers source [0, 1/3], right covers source [2/3, 1].
  expect(left.fills[0].transform).toBeDefined()
  expect(right.fills[0].transform).toBeDefined()
  if (left.fills[0].transform && right.fills[0].transform) {
    expect(gradientUAt(left.fills[0].transform, 0)).toBeCloseTo(0, 5)
    expect(gradientUAt(left.fills[0].transform, 1)).toBeCloseTo(1 / 3, 5)
    expect(gradientUAt(right.fills[0].transform, 0)).toBeCloseTo(2 / 3, 5)
    expect(gradientUAt(right.fills[0].transform, 1)).toBeCloseTo(1, 5)
  }

  // Angle-only linear fill (no initial transform) is also rebased to the same [0, 1/3] and [2/3, 1] spans.
  expect(left.fills[1].transform).toBeDefined()
  expect(right.fills[1].transform).toBeDefined()
  if (left.fills[1].transform && right.fills[1].transform) {
    expect(gradientUAt(left.fills[1].transform, 0)).toBeCloseTo(0, 5)
    expect(gradientUAt(left.fills[1].transform, 1)).toBeCloseTo(1 / 3, 5)
    expect(gradientUAt(right.fills[1].transform, 0)).toBeCloseTo(2 / 3, 5)
    expect(gradientUAt(right.fills[1].transform, 1)).toBeCloseTo(1, 5)
  }

  // Gradient stroke is rebased identically.
  expect(left.strokes[0].paint.transform).toBeDefined()
  expect(right.strokes[0].paint.transform).toBeDefined()
  if (left.strokes[0].paint.transform && right.strokes[0].paint.transform) {
    expect(gradientUAt(left.strokes[0].paint.transform, 0)).toBeCloseTo(0, 5)
    expect(gradientUAt(left.strokes[0].paint.transform, 1)).toBeCloseTo(1 / 3, 5)
    expect(gradientUAt(right.strokes[0].paint.transform, 0)).toBeCloseTo(2 / 3, 5)
    expect(gradientUAt(right.strokes[0].paint.transform, 1)).toBeCloseTo(1, 5)
  }

  // English localization for Split Vector status & undo history.
  expect(translateProfessional(editor.state.message, 'en')).toBe('Split Vector')
  expect(localizeEditHistoryLabel(editor.undoLabel, 'en', 'figma')).toBe('Split Vector')

  editor.undo()
  expect(editor.authoredDocument).toEqual(before)
})

test('#7075.2 Figma Split Vector inside CSS Grid clears columnSpan/rowSpan/columnStart/rowStart and fill sizing on split siblings', () => {
  interfacePreference.set({ uiMode: 'figma', locale: 'en' })
  const doc = blank('Grid Split')
  doc.schemaVersion = 38

  const grid = node('frame', 0, 0, 260, 220)
  grid.name = 'VectorGrid'
  grid.layout = {
    ...defaultLayout(),
    mode: 'grid',
    columns: 2,
    fillRows: false,
    gap: 12,
    lineGap: 12,
    padding: [12, 12, 12, 12],
  }

  const dual = node('vector', 12, 12, 236, 90)
  dual.name = 'GridDualVector'
  dual.fills = [linearGradientPaint(true)]
  dual.network = {
    vertices: [
      { id: 'l0', x: 0, y: 0 }, { id: 'l1', x: 80, y: 0 }, { id: 'l2', x: 80, y: 90 }, { id: 'l3', x: 0, y: 90 },
      { id: 'r0', x: 156, y: 0 }, { id: 'r1', x: 236, y: 0 }, { id: 'r2', x: 236, y: 90 }, { id: 'r3', x: 156, y: 90 },
    ],
    edges: [
      { id: 'le0', from: 'l0', to: 'l1' }, { id: 'le1', from: 'l1', to: 'l2' },
      { id: 'le2', from: 'l2', to: 'l3' }, { id: 'le3', from: 'l3', to: 'l0' },
      { id: 're0', from: 'r0', to: 'r1' }, { id: 're1', from: 'r1', to: 'r2' },
      { id: 're2', from: 'r2', to: 'r3' }, { id: 're3', from: 'r3', to: 'r0' },
    ],
    fillRule: 'evenodd',
  }
  dual.sizing = {
    ...defaultSizing(),
    width: 'fill',
    height: 'fixed',
    alignSelf: 'stretch',
    columnSpan: 2,
    rowSpan: 2,
    columnStart: 1,
    rowStart: 1,
    justifySelf: 'stretch',
  }

  grid.children = [dual.id]
  doc.nodes = { [grid.id]: grid, [dual.id]: dual }
  doc.pages[0].children = [grid.id]

  const editor = createEditor(validateDocument(doc))
  const before = editor.authoredDocument
  editor.select([dual.id])

  expect(splitVectorSelection(editor)).toBe(true)

  const after = validateDocument(editor.authoredDocument)
  expect(after.nodes[grid.id].children).toHaveLength(2)
  const [first, second] = after.nodes[grid.id].children.map(id => after.nodes[id])

  for (const piece of [first, second]) {
    expect(piece.width).toBeCloseTo(80, 4)
    expect(piece.height).toBeCloseTo(90, 4)
    expect(piece.sizing?.width).toBe('fixed')
    expect(piece.sizing?.height).toBe('fixed')
    expect(piece.sizing?.alignSelf).toBeNull()
    expect(piece.sizing?.columnSpan).toBe(1)
    expect(piece.sizing?.rowSpan).toBe(1)
    expect(piece.sizing?.columnStart).toBeUndefined()
    expect(piece.sizing?.rowStart).toBeUndefined()
    expect(piece.sizing?.justifySelf).toBeUndefined()
  }

  // Ensure the two pieces are not stacked at identical full-width grid coordinates.
  expect(first.transform[4]).not.toBeCloseTo(second.transform[4], 1)

  // Verify multiply sanity check (parent space transform stays finite).
  expect(multiply(after.nodes[grid.id].transform, first.transform).every(Number.isFinite)).toBe(true)

  editor.undo()
  expect(editor.authoredDocument).toEqual(before)
})

test('#7075.3 Figma Simplify Vector rejects connector, board, and textPath in command target, dialog trigger, preview, and menu gating', async () => {
  interfacePreference.set({ uiMode: 'figma', locale: 'en' })
  const doc = blank('Simplify Guard')
  doc.schemaVersion = 19

  const flowWire = node('vector', 20, 20, 160, 80)
  flowWire.name = 'FlowWire'
  flowWire.connector = {
    from: { point: { x: 0, y: 0 } },
    to: { point: { x: 160, y: 80 } },
    style: 'elbow',
  }
  flowWire.network = {
    vertices: [{ id: 'a', x: 0, y: 0 }, { id: 'm', x: 80, y: 0 }, { id: 'b', x: 80, y: 80 }, { id: 'c', x: 160, y: 80 }],
    edges: [
      { id: 'e1', from: 'a', to: 'm' },
      { id: 'e2', from: 'm', to: 'b' },
      { id: 'e3', from: 'b', to: 'c' },
    ],
    fillRule: 'evenodd',
  }

  const boardNode = node('vector', 220, 20, 100, 60)
  boardNode.board = { kind: 'sticky' }
  boardNode.network = {
    vertices: [{ id: 'b0', x: 0, y: 0 }, { id: 'b1', x: 50, y: 0 }, { id: 'b2', x: 100, y: 0 }],
    edges: [{ id: 'be1', from: 'b0', to: 'b1' }, { id: 'be2', from: 'b1', to: 'b2' }],
    fillRule: 'evenodd',
  }

  const textPathNode = node('text', 360, 20, 100, 60)
  textPathNode.textPath = {
    network: {
      vertices: [{ id: 't0', x: 0, y: 0 }, { id: 't1', x: 50, y: 0 }, { id: 't2', x: 100, y: 0 }],
      edges: [{ id: 'te1', from: 't0', to: 't1' }, { id: 'te2', from: 't1', to: 't2' }],
      fillRule: 'evenodd',
    },
    offset: 0,
    normal: 0,
    reverse: false,
  }

  const plainVector = node('vector', 20, 140, 100, 50)
  plainVector.network = {
    vertices: [
      { id: 'p0', x: 0, y: 0 }, { id: 'pm', x: 50, y: 0 },
      { id: 'p1', x: 100, y: 0 }, { id: 'p2', x: 100, y: 50 }, { id: 'p3', x: 0, y: 50 },
    ],
    edges: [
      { id: 'pe1', from: 'p0', to: 'pm' }, { id: 'pe2', from: 'pm', to: 'p1' },
      { id: 'pe3', from: 'p1', to: 'p2' }, { id: 'pe4', from: 'p2', to: 'p3' }, { id: 'pe5', from: 'p3', to: 'p0' },
    ],
    fillRule: 'evenodd',
  }

  doc.nodes = {
    [flowWire.id]: flowWire,
    [boardNode.id]: boardNode,
    [textPathNode.id]: textPathNode,
    [plainVector.id]: plainVector,
  }
  doc.pages[0].children = [flowWire.id, boardNode.id, textPathNode.id, plainVector.id]

  const editor = createEditor(validateDocument(doc))
  const opened: unknown[] = []
  const unbind = bindFigmaVectorDialog(editor, target => opened.push(target))

  try {
    for (const rejected of [flowWire, boardNode, textPathNode]) {
      editor.select([rejected.id])
      expect(figmaVectorOperationTarget(editor, 'simplify')).toBeNull()
      expect(figmaVectorOperationTarget(editor, 'offset')).toBeNull()
      expect(nativeEditorMenuAvailability(editor, 'figma', true)['simplify-vector']).toBe(false)
      await dispatchEditorCommand(editor, 'simplify-vector')
      expect(opened).toHaveLength(0)

      // Defense-in-depth: previewFigmaVectorOperation also refuses forged targets on these nodes.
      expect(previewFigmaVectorOperation({
        document: editor.state.doc,
        revision: editor.state.version,
        session: editor.sessionGeneration,
        page: editor.state.page,
        selection: [rejected.id],
        id: rejected.id,
        kind: 'simplify',
        defaultValue: 3,
        offsetJoins: true,
      }, 3, 'round')).toBeUndefined()
    }

    // Positive control: ordinary vector node remains eligible and opens the Simplify toolbar.
    expect(isFigmaVectorOperationNode({ ...plainVector, textPath: textPathNode.textPath })).toBe(false)
    editor.select([plainVector.id])
    expect(figmaVectorOperationTarget(editor, 'simplify')?.id).toBe(plainVector.id)
    expect(nativeEditorMenuAvailability(editor, 'figma', true)['simplify-vector']).toBe(true)
    expect(canvasContextItems(editor, { profile: 'figma-like', platform: 'linux', uiMode: 'figma', figmaDraw: true })
      .find(item => item.command === 'split-vector')?.disabled).toBe(true)
    await dispatchEditorCommand(editor, 'simplify-vector')
    expect(opened).toHaveLength(1)

    expect(translateProfessional('简化矢量', 'en')).toBe('Simplify Vector')
    expect(translateProfessional('偏移矢量', 'en')).toBe('Offset Vector')
  } finally {
    unbind()
  }
})
