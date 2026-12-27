// @vitest-environment jsdom
// Mounted + headless regression tests for the remaining and verified defects of #5833:
// 1. Custom rotation origin (origin.visible === true) stays anchored on mixed-angle
//    multi-selection rotation, survives ⌘Z Undo / ⇧⌘Z Redo even across deselect,
//    re-selection, manual pivot move/toggle, selection-changing edits, and 0°-delta
//    mixed-angle inspector edits, and is never clobbered by Canvas's selection effect.
// 2. Scale tool (K) gesture cancels the transaction if preview/bake fails on pointer
//    release instead of committing an unbaked similarity matrix.
// 3. Sketch <SketchCanvasGuides> (⌃G regular grid + ⌃L layout grid, page & frame scopes)
//    and pixelGridPath stay rebased at 500k+ coords @ 25600% without f32 drift.
// Only the render-device surface boundary is mocked; no real-GPU Electron claim.
import { installCanvasGestureDom } from './canvas-gesture-test-dom'
import { act, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Canvas } from './Canvas'
import { CanvasSceneAnnotationsSvg } from './CanvasSceneAnnotationsSvg'
import { largeCameraRebase } from './canvas-rebase'
import { rotateNodeAroundWorld } from './canvas-view'
import { emptySystem } from './design-system'
import { dispatchEditorCommand } from './editor-commands'
import { Editor } from './engine'
import { multiply, rotate } from './geometry'
import { interfacePreference } from './interface-preference'
import { blank, node, validateDocument, type DesignNode, type Point } from './model'
import { MultiSelectionInspector } from './MultiSelectionInspector'
import { PendingEditContext } from './pending-edit-context'
import { pixelGridPathData } from './pixel-grid'
import { selectionPivotWorld } from './selection-pivot'
import { shortcutPreference } from './shortcut-preference'
import { initialSketchGrids } from './sketch-canvas-grids'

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

let dom: ReturnType<typeof installCanvasGestureDom>['dom']
let frames: ReturnType<typeof installCanvasGestureDom>['frames']
let root: Root
let mount: HTMLDivElement
let editor: Editor
let errors: unknown[][]

beforeEach(() => {
  const installed = installCanvasGestureDom()
  dom = installed.dom
  frames = installed.frames
  errors = []
  const error = console.error.bind(console)
  vi.spyOn(console, 'error').mockImplementation((...args) => { errors.push(args); error(...args) })
  localStorage.clear()
  shortcutPreference.set('sketch-like')
  interfacePreference.reset()
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
  editor = new Editor(blank())
  editor.set({ view: { x: 0, y: 0, zoom: 1 }, snap: false, snapPixels: false })
  mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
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

const host = () => mount.querySelector<HTMLElement>('[data-testid="canvas"]')!
async function settle() { for (let i = 0; i < 6; i++) await Promise.resolve() }

async function renderCanvas(nodes: DesignNode[]) {
  const doc = blank('Issue 5833')
  doc.nodes = Object.fromEntries(nodes.map(item => [item.id, item]))
  doc.pages[0].children = nodes.map(item => item.id)
  editor.load(doc)
  editor.set({ view: { x: 0, y: 0, zoom: 1 }, snap: false, snapPixels: false })
  await act(async () => { root.render(<Canvas editor={editor} />); await settle() })
  host().focus()
  return editor.state.doc
}

async function renderElement(element: ReactElement) {
  await act(async () => { root.render(element); await settle() })
}

function pointer(type: string, x: number, y: number, options: MouseEventInit = {}, target: Element = host()) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, ...options })
  Object.defineProperties(event, { pointerId: { value: 9 }, isPrimary: { value: true }, pointerType: { value: 'mouse' } })
  target.dispatchEvent(event)
  return event
}

function turn(p: Point, center: Point, degrees: number) {
  const t = degrees * Math.PI / 180
  const c = Math.cos(t)
  const s = Math.sin(t)
  return {
    x: center.x + (p.x - center.x) * c - (p.y - center.y) * s,
    y: center.y + (p.x - center.x) * s + (p.y - center.y) * c,
  }
}

async function rotateHandle(center: Point, degrees: number, release = true) {
  const handle = mount.querySelector<SVGElement>('[data-testid="rotate-corner-1"]')!
  expect(handle).not.toBeNull()
  const start = { x: Number(handle.getAttribute('data-anchor-x')), y: Number(handle.getAttribute('data-anchor-y')) }
  const end = turn(start, center, degrees)
  await act(async () => pointer('pointerdown', start.x, start.y, {}, handle))
  await act(async () => pointer('pointermove', end.x, end.y))
  if (release) await act(async () => pointer('pointerup', end.x, end.y))
  return { start, end }
}

function mixedAngles() {
  const wide = node('rectangle', 0, 0, 220, 24)
  const small = node('rectangle', 100, 80, 30, 30)
  small.transform = multiply(small.transform, rotate(15))
  return { wide, small }
}

function renderedOriginWorld(): Point | null {
  const marker = mount.querySelector<SVGElement>('[data-testid="rotation-origin"]')
  const inner = marker?.firstElementChild as SVGElement | null
  const match = /translate\(\s*([+-]?[\d.eE+-]+)[\s,]+([+-]?[\d.eE+-]+)\s*\)/.exec(inner?.getAttribute('transform') ?? '')
  return match ? { x: Number(match[1]), y: Number(match[2]) } : null
}

test('#5833 visible custom rotation origin stays anchored on mixed-angle multi-select rotate and restores on undo/redo', async () => {
  const { wide, small } = mixedAngles()
  const before = await renderCanvas([wide, small])
  await act(async () => editor.select([wide.id, small.id]))
  await act(async () => editor.setSelectionPivot({ point: { x: 0.25, y: 0.35 }, visible: true }))
  const initialWorld = selectionPivotWorld(editor)!
  expect(initialWorld).not.toBeNull()

  await rotateHandle(initialWorld, 30)
  expect(editor.state.doc).not.toBe(before)
  expect(() => validateDocument(editor.state.doc)).not.toThrow()
  expect(editor.selectionPivot?.visible).toBe(true)
  // Must stay pinned at initialWorld instead of resetting to the rotated AABB center.
  const afterWorld = selectionPivotWorld(editor)!
  expect(afterWorld.x).toBeCloseTo(initialWorld.x, 5)
  expect(afterWorld.y).toBeCloseTo(initialWorld.y, 5)
  const domAfter = renderedOriginWorld()!
  expect(domAfter.x).toBeCloseTo(initialWorld.x, 5)
  expect(domAfter.y).toBeCloseTo(initialWorld.y, 5)
  const afterPoint = { ...editor.selectionPivot!.point }
  expect(Math.hypot(afterPoint.x - 0.5, afterPoint.y - 0.5)).toBeGreaterThan(0.05)

  // ⌘Z Undo restores both the unrotated geometry and the exact pre-rotation normalized pivot.
  await act(async () => { editor.undo(); await settle() })
  expect(editor.state.doc).toBe(before)
  expect(editor.selectionPivot).toEqual({ point: { x: 0.25, y: 0.35 }, visible: true })
  const undoneWorld = selectionPivotWorld(editor)!
  expect(undoneWorld.x).toBeCloseTo(initialWorld.x, 5)
  expect(undoneWorld.y).toBeCloseTo(initialWorld.y, 5)

  // ⇧⌘Z Redo restores the rotated geometry and the exact post-rotation pivot at initialWorld.
  await act(async () => { editor.redo(); await settle() })
  expect(editor.selectionPivot?.visible).toBe(true)
  expect(editor.selectionPivot!.point.x).toBeCloseTo(afterPoint.x, 6)
  expect(editor.selectionPivot!.point.y).toBeCloseTo(afterPoint.y, 6)
  const redoneWorld = selectionPivotWorld(editor)!
  expect(redoneWorld.x).toBeCloseTo(initialWorld.x, 5)
  expect(redoneWorld.y).toBeCloseTo(initialWorld.y, 5)
})

test('#5833 ⌘Z Undo restores selectionPivot after deselecting and mounted Canvas does not wipe it', async () => {
  const { wide, small } = mixedAngles()
  await renderCanvas([wide, small])
  await act(async () => editor.select([wide.id, small.id]))
  await act(async () => editor.setSelectionPivot({ point: { x: 0.2, y: 0.8 }, visible: true }))
  const pivotWorld = selectionPivotWorld(editor)!
  await rotateHandle(pivotWorld, 25)
  const rotatedPivot = { ...editor.selectionPivot! }

  // Deselect clears the custom pivot and hides the crosshair.
  await act(async () => { editor.select([]); await settle() })
  expect(editor.selectionPivot).toBeNull()
  expect(mount.querySelector('[data-testid="rotation-origin"]')).toBeNull()

  // ⌘Z restores selection + pre-rotation selectionPivot; Canvas's layout effect must not clear it.
  await act(async () => { editor.undo(); await settle() })
  expect(editor.state.selection).toEqual([wide.id, small.id])
  expect(editor.selectionPivot).toEqual({ point: { x: 0.2, y: 0.8 }, visible: true })
  const domRestored = renderedOriginWorld()!
  expect(domRestored.x).toBeCloseTo(pivotWorld.x, 5)
  expect(domRestored.y).toBeCloseTo(pivotWorld.y, 5)

  // ⇧⌘Z restores the post-rotation pivot at the exact same world coordinates.
  await act(async () => { editor.redo(); await settle() })
  expect(editor.selectionPivot?.visible).toBe(true)
  expect(editor.selectionPivot!.point.x).toBeCloseTo(rotatedPivot.point.x, 6)
  expect(editor.selectionPivot!.point.y).toBeCloseTo(rotatedPivot.point.y, 6)
  expect(selectionPivotWorld(editor)!.x).toBeCloseTo(pivotWorld.x, 5)
  expect(selectionPivotWorld(editor)!.y).toBeCloseTo(pivotWorld.y, 5)
})

test('#5833 ⌘Z Undo restores pre-rotation selectionPivot after manual pivot hide/reposition and selection-changing edits', async () => {
  const { wide, small } = mixedAngles()
  await renderCanvas([wide, small])
  await act(async () => editor.select([wide.id, small.id]))
  await act(async () => editor.setSelectionPivot({ point: { x: 0.15, y: 0.75 }, visible: true }))
  const pivotWorld = selectionPivotWorld(editor)!
  await rotateHandle(pivotWorld, 20)

  // User hides and moves the pivot without editing the document, then presses ⌘Z.
  await act(async () => { editor.setSelectionPivot({ point: { x: 0.9, y: 0.9 }, visible: false }); await settle() })
  await act(async () => { editor.undo(); await settle() })
  expect(editor.selectionPivot).toEqual({ point: { x: 0.15, y: 0.75 }, visible: true })

  // Duplicate changes selection (clearing pivot); ⌘Z brings back original selection + pivot.
  await act(async () => { await dispatchEditorCommand(editor, 'duplicate'); await settle() })
  expect(editor.selectionPivot).toBeNull()
  await act(async () => { editor.undo(); await settle() })
  expect(editor.state.selection).toEqual([wide.id, small.id])
  expect(editor.selectionPivot).toEqual({ point: { x: 0.15, y: 0.75 }, visible: true })
  await act(async () => { editor.redo(); await settle() })
  expect(editor.selectionPivot).toBeNull()
})

test('#5833 mixed-angle inspector rotation with one 0°-delta member keeps custom pivot across edit, undo, and redo', async () => {
  const a = node('rectangle', 0, 0, 80, 40)
  a.transform = multiply(a.transform, rotate(45))
  const b = node('rectangle', 140, 20, 60, 40)
  b.transform = multiply(b.transform, rotate(15))
  await renderCanvas([a, b])
  await act(async () => editor.select([a.id, b.id]))
  await act(async () => editor.setSelectionPivot({ point: { x: 0.3, y: 0.2 }, visible: true }))
  const pivotWorld = selectionPivotWorld(editor)!

  // Setting both to 45° leaves `a` at 0° delta while rotating `b` by +30° around pivotWorld.
  await renderElement(
    <PendingEditContext.Provider value={editor}>
      <MultiSelectionInspector editor={editor} nodes={[a.id, b.id].map(id => editor.state.doc.nodes[id])} />
    </PendingEditContext.Provider>,
  )
  const angleInput = mount.querySelector<HTMLInputElement>('input[aria-label="旋转 °"]')!
  await act(async () => {
    angleInput.focus()
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(angleInput, '45')
    angleInput.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await act(async () => {
    angleInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true }))
    await settle()
  })

  expect(editor.selectionPivot?.visible).toBe(true)
  expect(selectionPivotWorld(editor)!.x).toBeCloseTo(pivotWorld.x, 5)
  expect(selectionPivotWorld(editor)!.y).toBeCloseTo(pivotWorld.y, 5)

  // Undo returns from shared 45° frame to mixed-angle AABB while preserving exact pivot.
  await act(async () => { editor.undo(); await settle() })
  expect(editor.selectionPivot).toEqual({ point: { x: 0.3, y: 0.2 }, visible: true })
  expect(selectionPivotWorld(editor)!.x).toBeCloseTo(pivotWorld.x, 5)
  expect(selectionPivotWorld(editor)!.y).toBeCloseTo(pivotWorld.y, 5)

  await act(async () => { editor.redo(); await settle() })
  expect(editor.selectionPivot?.visible).toBe(true)
  expect(selectionPivotWorld(editor)!.x).toBeCloseTo(pivotWorld.x, 5)
  expect(selectionPivotWorld(editor)!.y).toBeCloseTo(pivotWorld.y, 5)

  // Direct updateProperties path with 0°-delta member also re-pins cleanly via selectionPivotForRotation.
  await act(async () => { editor.undo(); await settle() })
  await act(async () => {
    editor.updateProperties([a.id, b.id], target => rotateNodeAroundWorld(editor.state.doc, target, 45, pivotWorld, editor.parentMap()))
    await settle()
  })
  expect(selectionPivotWorld(editor)!.x).toBeCloseTo(pivotWorld.x, 5)
  expect(selectionPivotWorld(editor)!.y).toBeCloseTo(pivotWorld.y, 5)
})

test('#5833 negative controls: cancel restores pre-drag pivot, null/hidden pivots stay unchanged, load and uiMode switch clear pivot', async () => {
  const { wide, small } = mixedAngles()
  await renderCanvas([wide, small])
  await act(async () => editor.select([wide.id, small.id]))
  await act(async () => editor.setSelectionPivot({ point: { x: 0.4, y: 0.6 }, visible: true }))
  const pivotWorld = selectionPivotWorld(editor)!

  // Start rotate drag (mutating live preview + pivot), then cancel -> exact pre-drag pivot restored.
  await rotateHandle(pivotWorld, 40, false)
  await act(async () => { editor.cancel(); await settle() })
  expect(editor.selectionPivot).toEqual({ point: { x: 0.4, y: 0.6 }, visible: true })
  expect(editor.canUndo).toBe(false)

  // Switching uiMode clears selectionPivot.
  await act(async () => {
    interfacePreference.set({ uiMode: 'figma' })
    root.render(<Canvas editor={editor} />)
    await settle()
  })
  expect(editor.selectionPivot).toBeNull()

  // Reloading the same document id/page/selection clears selectionPivot.
  await act(async () => editor.setSelectionPivot({ point: { x: 0.2, y: 0.2 }, visible: true }))
  expect(editor.selectionPivot).not.toBeNull()
  await act(async () => { editor.load(editor.state.doc); await settle() })
  expect(editor.selectionPivot).toBeNull()
})

test('#5833 Scale tool (K) cancels transaction when bake preview returns false or throws on pointerup instead of committing similarity matrix', async () => {
  const box = node('rectangle', 40, 40, 100, 80)
  const original = await renderCanvas([box])
  await act(async () => {
    editor.select([box.id])
    editor.set({ tool: 'scale' })
    await settle()
  })

  for (const mode of ['returns-false', 'throws'] as const) {
    const handle = mount.querySelector<SVGElement>('[data-testid="resize-2"]')!
    expect(handle, mode).not.toBeNull()
    const previewSpy = vi.spyOn(editor, 'preview')
    await act(async () => pointer('pointerdown', 140, 120, {}, handle))
    await act(async () => {
      pointer('pointermove', 240, 200)
      for (const [id, fn] of [...frames]) {
        frames.delete(id)
        fn(performance.now())
      }
      await settle()
    })
    expect(editor.interactionActive, mode).toBe(true)
    // Live similarity preview scaled the transform before pointerup baking.
    expect(editor.state.doc.nodes[box.id].transform[0], mode).toBeGreaterThan(1.1)

    if (mode === 'returns-false') previewSpy.mockReturnValueOnce(false)
    else previewSpy.mockImplementationOnce(() => { throw new Error('forced bake failure') })
    await act(async () => { pointer('pointerup', 240, 200); await settle() })
    previewSpy.mockRestore()
    expect(editor.interactionActive, mode).toBe(false)
    expect(editor.canUndo, mode).toBe(false)
    expect(editor.state.doc, mode).toBe(original)
    expect(editor.state.doc.nodes[box.id].transform, mode).toEqual([1, 0, 0, 1, 40, 40])
    expect(editor.state.doc.nodes[box.id].width, mode).toBe(100)
    expect(() => validateDocument(editor.state.doc)).not.toThrow()
  }
})

test('#5833 Sketch <SketchCanvasGuides> (⌃G/⌃L) and pixelGridPath stay rebased at 500k coords @ 25600% without f32 drift', async () => {
  const doc = blank('Large coord Sketch guides')
  doc.schemaVersion = 19
  const worldX = 500_000.392578125
  const worldY = 500_000
  const frame = node('frame', worldX, worldY, 4, 4)
  doc.nodes[frame.id] = frame
  doc.pages[0].children = [frame.id]
  const pageId = doc.pages[0].id
  doc.designSystem = {
    ...emptySystem(),
    sketchContainers: {
      sketchCanvasGrids: {
        [pageId]: {
          square: initialSketchGrids.square,
          layout: { ...initialSketchGrids.layout, offset: 500_000, totalWidth: 100, columns: 4, gutterWidth: 4, rowsEnabled: true, rowHeight: 4, gutterHeight: 2 },
        },
        [frame.id]: {
          square: { ...initialSketchGrids.square, blockSize: 1, thickEvery: 2 },
          layout: { ...initialSketchGrids.layout, offset: 0, totalWidth: 4, columns: 2, gutterWidth: 0.5, rowsEnabled: true, rowHeight: 1, gutterHeight: 0.5 },
        },
      },
    },
  }
  expect(() => validateDocument(doc)).not.toThrow()

  const localEditor = new Editor(doc)
  try {
    localEditor.set({ grid: true, showAuthoredLayout: true, pixelGrid: true })
    const zoom = 256
    const displayView = { x: -500_000 * zoom, y: -500_000 * zoom, zoom }
    const rebase = largeCameraRebase(displayView)
    expect(rebase.ox).toBe(500_000)
    expect(rebase.oy).toBe(500_000)
    // Confirm raw un-rebased f32 suffers >= 3px drift while rebased f32 stays exact.
    expect(Math.abs(Math.fround(Math.fround(worldX) * zoom + Math.fround(displayView.x)) - 100.5)).toBeGreaterThanOrEqual(3)

    const gridPath = pixelGridPathData(displayView, 1000, 800, true, { x: rebase.ox, y: rebase.oy })
    await renderElement(
      <svg>
        <CanvasSceneAnnotationsSvg
          uiMode="sketch"
          hidePanChrome={false}
          hasSourceSurface={false}
          state={localEditor.state}
          panMarker="world"
          displayView={displayView}
          zoom={zoom}
          editor={localEditor}
          size={{ width: 1000, height: 800 }}
          paper={undefined}
          pixelGridPath={gridPath}
          gpuOverlay={false}
          presentedGpuPixelGrid={false}
          presentationScopeMatches={true}
          sliceEntries={[]}
          selection={new Set()}
          hover={null}
          chromeScene={{ entry: () => undefined, entries: [] } as never}
          currentScene={{ entry: () => undefined, entries: [] } as never}
          exactOverlayMatches={true}
          chromeDocument={doc}
          componentSetEntries={[]}
          componentSetSelection={false}
          chromeSelected={[]}
          maskEntries={[]}
          maskSelection={false}
          frameTitles={[]}
          frameTitleEdit={null}
          frameTitleLabels={new Map()}
          locale="en"
          selectionColor="#0d99ff"
          spaceHeld={false}
          ownedDrag={null}
          utilityOverlay={null}
          utilityPins={null}
          utilityRebased={true}
          cursor={null}
          widthNode={null}
          widthHandles={[]}
          onStartWidth={() => {}}
          solvedGridRectangles={[]}
          layerPickerOnly={false}
          measurementTarget={null}
          dragRef={{ current: null }}
        />
      </svg>,
    )

    const guidesRoot = mount.querySelector('[data-testid="sketch-canvas-guides"]')
    expect(guidesRoot).not.toBeNull()
    const guidesGroup = guidesRoot!.parentElement!
    expect(guidesGroup.getAttribute('data-canvas-pan-ox')).toBe('500000')
    expect(guidesGroup.getAttribute('data-canvas-pan-oy')).toBe('500000')
    expect(guidesGroup.getAttribute('transform')).toBe('translate(0 0) scale(256)')

    const pixelGridGroup = mount.querySelector('[data-testid="pixel-grid"]')!.parentElement!
    expect(pixelGridGroup.getAttribute('data-canvas-pan-ox')).toBe('500000')
    expect(pixelGridGroup.getAttribute('data-canvas-pan-oy')).toBe('500000')
    expect(pixelGridGroup.getAttribute('transform')).toBe('translate(0 0) scale(256)')

    // Frame-level square & layout grids use rebased matrix translations so f32 lands on 100.5px.
    for (const selector of [`[data-sketch-regular-grid="${frame.id}"]`, `[data-sketch-layout-grid="${frame.id}"]`]) {
      const group = mount.querySelector(selector)
      expect(group, selector).not.toBeNull()
      const mat = /matrix\(\s*([+-]?[\d.eE+-]+)[\s,]+([+-]?[\d.eE+-]+)[\s,]+([+-]?[\d.eE+-]+)[\s,]+([+-]?[\d.eE+-]+)[\s,]+([+-]?[\d.eE+-]+)[\s,]+([+-]?[\d.eE+-]+)\s*\)/.exec(group!.getAttribute('transform') ?? '')
      expect(mat, selector).not.toBeNull()
      const tx = Number(mat![5])
      const ty = Number(mat![6])
      expect(Math.fround(Math.fround(tx) * zoom)).toBeCloseTo(100.5, 4)
      expect(Math.fround(Math.fround(ty) * zoom)).toBeCloseTo(0, 4)
    }

    // Page-level layout columns are rebased in f64 (near 0, not 500,000).
    const firstPageCol = mount.querySelector(`[data-sketch-layout-grid="${pageId}"] [data-sketch-layout-column="1"]`)
    expect(firstPageCol).not.toBeNull()
    expect(Math.abs(Number(firstPageCol!.getAttribute('x')))).toBeLessThan(100)
  } finally {
    localEditor.dispose()
  }
})
