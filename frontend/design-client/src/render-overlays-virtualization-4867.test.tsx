// @vitest-environment jsdom
// Issue #4867 focused regressions: memoized canvas SVG overlays and viewport
// culling for layout grids, component sets, masks, and hover contours.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

vi.mock('./grid-overlay', async importOriginal => {
  const actual = await importOriginal<typeof import('./grid-overlay')>()
  return { ...actual, layoutGridRectangles: vi.fn(actual.layoutGridRectangles) }
})
vi.mock('./geometry', async importOriginal => {
  const actual = await importOriginal<typeof import('./geometry')>()
  return { ...actual, authoredContours: vi.fn(actual.authoredContours) }
})

import { CanvasHighZoomSelectionChrome } from './CanvasHighZoomSelectionChrome'
import { CanvasMaterialAndShapeHandlesSvg } from './CanvasMaterialAndShapeHandlesSvg'
import { CanvasSceneAnnotationsSvg } from './CanvasSceneAnnotationsSvg'
import { CanvasVectorAndPenSvg } from './CanvasVectorAndPenSvg'
import { CanvasSceneSnapshots } from './canvas-scene-snapshots'
import { Editor } from './engine'
import { authoredContours } from './geometry'
import { layoutGridRectangles } from './grid-overlay'
import { interfacePreference } from './interface-preference'
import { blank, defaultLayoutGrid, node } from './model'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let mount: HTMLDivElement
let root: Root
const editors: Editor[] = []

beforeEach(() => {
  mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
  vi.mocked(layoutGridRectangles).mockClear()
  vi.mocked(authoredContours).mockClear()
})

afterEach(async () => {
  await act(async () => root.unmount())
  mount.remove()
  editors.splice(0).forEach(editor => editor.dispose())
  vi.restoreAllMocks()
})

test('all four canvas SVG overlay components are memoized', () => {
  const memoTag = Symbol.for('react.memo')
  for (const component of [
    CanvasSceneAnnotationsSvg,
    CanvasMaterialAndShapeHandlesSvg,
    CanvasVectorAndPenSvg,
    CanvasHighZoomSelectionChrome,
  ]) {
    expect((component as unknown as { $$typeof?: symbol }).$$typeof).toBe(memoTag)
  }
})

function annotationScene() {
  const doc = blank('Overlay virtual culling')
  doc.schemaVersion = 12
  const grid = { ...defaultLayoutGrid(), axis: 'column' as const, count: 2, gutter: 10, margin: 10, visible: true }
  const visibleFrame = node('frame', 0, 0, 300, 200)
  visibleFrame.layoutGrid = grid
  const offscreenFrame = node('frame', 5000, 5000, 300, 200)
  offscreenFrame.layoutGrid = grid
  const visibleSet = node('section', 0, 220, 120, 80)
  visibleSet.componentSet = true
  const offscreenSet = node('section', 5000, 5200, 120, 80)
  offscreenSet.componentSet = true
  const visibleMask = node('rectangle', 140, 220, 80, 60)
  visibleMask.mask = true
  const offscreenMask = node('rectangle', 5140, 5200, 80, 60)
  offscreenMask.mask = true
  const rounded = node('rectangle', 240, 20, 100, 80)
  rounded.radii = [12, 12, 12, 12]
  const offscreenRounded = node('rectangle', 5400, 5200, 100, 80)
  offscreenRounded.radii = [12, 12, 12, 12]
  doc.nodes = Object.fromEntries([visibleFrame, offscreenFrame, visibleSet, offscreenSet, visibleMask, offscreenMask, rounded, offscreenRounded].map(item => [item.id, item]))
  doc.pages[0].children = [visibleFrame.id, offscreenFrame.id, visibleSet.id, offscreenSet.id, visibleMask.id, offscreenMask.id, rounded.id, offscreenRounded.id]
  const editor = new Editor(doc)
  editors.push(editor)
  const currentScene = new CanvasSceneSnapshots().currentScene(editor.state.doc, editor.state.page)
  return { editor, currentScene, rounded, offscreenRounded, visibleSet, visibleMask, offscreenSet, offscreenMask }
}

function renderAnnotations(
  scene: ReturnType<typeof annotationScene>,
  overrides: { hover?: string | null; cursor?: { x: number; y: number } | null; displayView?: { x: number; y: number; zoom: number } } = {},
) {
  const { editor, currentScene, visibleSet, offscreenSet, visibleMask, offscreenMask } = scene
  const displayView = overrides.displayView ?? { x: 0, y: 0, zoom: 1 }
  return act(async () => {
    root.render(
      <svg>
        <CanvasSceneAnnotationsSvg
          uiMode="figma"
          hidePanChrome={false}
          hasSourceSurface={false}
          state={editor.canvasSnapshot()}
          panMarker={undefined}
          displayView={displayView}
          zoom={displayView.zoom}
          editor={editor}
          size={{ width: 800, height: 600 }}
          paper={undefined}
          pixelGridPath={null}
          gpuOverlay={false}
          presentedGpuPixelGrid={false}
          presentationScopeMatches={true}
          sliceEntries={[]}
          selection={new Set()}
          hover={overrides.hover ?? null}
          chromeScene={currentScene}
          currentScene={currentScene}
          exactOverlayMatches={true}
          chromeDocument={editor.state.doc}
          componentSetEntries={currentScene.entries.filter(entry => entry.id === visibleSet.id || entry.id === offscreenSet.id)}
          componentSetSelection={false}
          chromeSelected={[]}
          maskEntries={currentScene.entries.filter(entry => entry.id === visibleMask.id || entry.id === offscreenMask.id)}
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
          cursor={overrides.cursor ?? null}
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
  })
}

test('layout grids, component sets, masks, and hover contours are viewport-culled and memoized across hover/cursor renders', async () => {
  const scene = annotationScene()
  await renderAnnotations(scene)
  // Only the visible frame's two column bands render; the offscreen frame is culled.
  expect(mount.querySelectorAll('[data-testid="authored-layout-grid-band"]')).toHaveLength(2)
  expect(vi.mocked(layoutGridRectangles)).toHaveBeenCalledTimes(1)
  expect(mount.querySelectorAll('[data-testid="component-set-outline"]')).toHaveLength(1)
  expect(mount.querySelector('[data-testid="component-set-outline"]')?.getAttribute('data-node-id')).toBe(scene.visibleSet.id)
  expect(mount.querySelectorAll('[data-testid="mask-outline"]')).toHaveLength(1)
  expect(mount.querySelector('[data-testid="mask-outline"]')?.getAttribute('data-node-id')).toBe(scene.visibleMask.id)

  // An offscreen hovered shape is culled before authoredContours runs.
  vi.mocked(layoutGridRectangles).mockClear()
  vi.mocked(authoredContours).mockClear()
  await renderAnnotations(scene, { hover: scene.offscreenRounded.id })
  expect(vi.mocked(authoredContours)).not.toHaveBeenCalled()
  expect(vi.mocked(layoutGridRectangles)).not.toHaveBeenCalled()

  // Hovering a visible rounded shape computes its authored contour once and renders it.
  await renderAnnotations(scene, { hover: scene.rounded.id })
  expect(mount.querySelector('[data-testid="canvas-hover-outline"]')?.getAttribute('d')).toContain('Z')
  expect(vi.mocked(authoredContours)).toHaveBeenCalledTimes(1)
  expect(vi.mocked(layoutGridRectangles)).not.toHaveBeenCalled()

  // Cursor/measure updates re-render the overlay without re-scanning grids or contours.
  await renderAnnotations(scene, { hover: scene.rounded.id, cursor: { x: 12, y: 18 } })
  await renderAnnotations(scene, { hover: scene.rounded.id, cursor: { x: 14, y: 22 } })
  expect(vi.mocked(authoredContours)).toHaveBeenCalledTimes(1)
  expect(vi.mocked(layoutGridRectangles)).not.toHaveBeenCalled()
})

test('large-coordinate SVG rebase shifts layout-grid clipPath and frame outline consistently (#5428)', async () => {
  const baseScene = annotationScene()
  const doc = blank('Large coordinate rebase')
  doc.schemaVersion = 12
  const frame = node('frame', 2500, 1800, 320, 320)
  frame.name = 'LargeCoordArtboard'
  frame.layoutGrids = [{
    ...defaultLayoutGrid(), axis: 'column' as const, count: 4, gutter: 12, margin: 16,
    color: '#ff0044', opacity: 0.35, visible: true,
  }]
  const tiny = node('rectangle', 2540, 1840, 12, 12)
  doc.nodes = Object.fromEntries([frame, tiny].map(item => [item.id, item]))
  doc.pages[0].children = [frame.id, tiny.id]
  const editor = new Editor(doc)
  editors.push(editor)
  const currentScene = new CanvasSceneSnapshots().currentScene(editor.state.doc, editor.state.page)
  const scene = { ...baseScene, editor, currentScene }
  interfacePreference.set({ uiMode: 'figma', figmaFrameOutlines: true })
  try {
    await renderAnnotations(scene, { displayView: { x: -152704.83, y: -110666.67, zoom: 60.17 } })
    // displayView triggers rebase: ox = floor(152704.83 / 60.17) = 2537, oy = floor(110666.67 / 60.17) = 1839.
    expect(mount.querySelectorAll('[data-testid="authored-layout-grid-band"]')).toHaveLength(1)
    const clipRect = mount.querySelector('clipPath rect')
    expect(clipRect?.getAttribute('transform')).toBe('matrix(1 0 0 1 -37 -39)')
    expect(clipRect?.getAttribute('width')).toBe('320')
    expect(clipRect?.getAttribute('height')).toBe('320')
    expect(mount.querySelector('[data-testid="figma-frame-outline"]')?.parentElement?.getAttribute('transform'))
      .toBe('matrix(1 0 0 1 -37 -39)')
  } finally {
    interfacePreference.reset()
  }
})
