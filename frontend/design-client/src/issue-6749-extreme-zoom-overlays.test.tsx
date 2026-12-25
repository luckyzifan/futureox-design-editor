// @vitest-environment jsdom
import React, { act } from 'react'
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, test } from 'vitest'
import { CanvasCreationGhostSvg } from './CanvasCreationGhostSvg'
import { CanvasSceneAnnotationsSvg } from './CanvasSceneAnnotationsSvg'
import { CanvasVectorAndPenSvg, type CanvasMarqueeChrome } from './CanvasVectorAndPenSvg'
import { canvasLayerCandidates } from './canvas-layer-candidates'
import { feedbackTransformForElement, moveCanvasFeedback } from './canvas-move-feedback'
import { largeCameraRebase } from './canvas-rebase'
import type { Drag, Pen } from './canvas-types'
import { editablePointNetwork } from './editable-network'
import { Editor } from './engine'
import { allParents, around, boxPoints, rotate, scene, SpatialIndex, vertexIndex } from './geometry'
import { kernelSpatialDocument } from './kernel/picking'
import { blank, node, stroke } from './model'
import { pixelGridPathData } from './pixel-grid'
import { selectionHandles } from './selection-handles'
import { previewVectorVertexDrag, vectorVertexDragDelta } from './vector-edit-gestures'
import { vectorVertexDegrees } from './vector-editing-depth'

const roots: { root: Root; host: HTMLElement }[] = []

function mountSvg(element: React.ReactElement) {
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  act(() => {
    root.render(<svg>{element}</svg>)
  })
  roots.push({ root, host })
  return host
}

function parseSvgTranslate(transform: string | null) {
  const match = /translate\(\s*([+-]?[\d.eE+-]+)[\s,]+([+-]?[\d.eE+-]+)\s*\)/.exec(transform ?? '')
  return match ? { x: Number(match[1]), y: Number(match[2]) } : { x: 0, y: 0 }
}

function parseSvgMatrix(transform: string | null) {
  const match = /matrix\(\s*([+-]?[\d.eE+-]+)[\s,]+([+-]?[\d.eE+-]+)[\s,]+([+-]?[\d.eE+-]+)[\s,]+([+-]?[\d.eE+-]+)[\s,]+([+-]?[\d.eE+-]+)[\s,]+([+-]?[\d.eE+-]+)\s*\)/.exec(transform ?? '')
  return match ? match.slice(1, 7).map(Number) : null
}

afterEach(() => {
  while (roots.length) {
    const entry = roots.pop()
    if (!entry) continue
    act(() => entry.root.unmount())
    entry.host.remove()
  }
})

describe('Issue #6749: extreme-zoom (25600%) overlays, frame title rotation, vector pixel snap, and right-click hit parity', () => {
  test('Defect 1: CanvasVectorAndPenSvg rebases all 9 non-vector overlay subtrees at 25600% instead of throwing them +128,000px off-screen', async () => {
    const doc = blank('Extreme zoom overlays')
    const box = node('rectangle', 500, 100, 10, 10)
    const imageNode = node('rectangle', 500, 100, 10, 10)
    imageNode.fills = [{
      ...imageNode.fills[0],
      kind: 'image',
      image: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7+f9sAAAAASUVORK5CYII=',
    }]
    const textPathNode = node('text', 500, 100, 10, 10)
    textPathNode.text = 'Hi'
    textPathNode.textPath = {
      network: {
        vertices: [{ id: 'tp0', x: 0, y: 0 }, { id: 'tp1', x: 10, y: 0 }],
        edges: [{ id: 'te0', from: 'tp0', to: 'tp1' }],
        fillRule: 'nonzero',
      },
      offset: 0,
      normal: 0,
      reverse: false,
    }
    const hotspotNode = node('rectangle', 500, 100, 10, 10)
    doc.nodes = {
      [box.id]: box,
      [imageNode.id]: imageNode,
      [textPathNode.id]: textPathNode,
      [hotspotNode.id]: hotspotNode,
    }
    doc.pages[0].children = [box.id, imageNode.id, textPathNode.id, hotspotNode.id]

    const editor = new Editor(doc)
    const zoom = 256
    const displayView = { x: 500 - 500 * zoom, y: 100 - 100 * zoom, zoom }
    const { ox, oy, viewX, viewY } = largeCameraRebase(displayView)
    expect(ox).toBe(498)
    expect(oy).toBe(99)

    const toScreenX = (localX: number) => localX * zoom + viewX
    const toScreenY = (localY: number) => localY * zoom + viewY

    const marqueeBox = { x: 500, y: 100, width: 2, height: 2 }
    const marqueeCorners = boxPoints(marqueeBox)
    const marqueeChrome: CanvasMarqueeChrome = {
      chosen: [{ id: box.id }, { id: hotspotNode.id }],
      memberPoints: [marqueeCorners, marqueeCorners],
      box: marqueeBox,
      corners: marqueeCorners,
      handles: selectionHandles(marqueeCorners, zoom),
      size: '2 × 2',
    }
    const dragRef = { current: { kind: 'marquee' } as Drag | null }
    const pen: Pen = {
      session: editor.sessionGeneration,
      page: editor.state.page,
      network: {
        vertices: [{ id: 'p0', x: 500, y: 100 }, { id: 'p1', x: 501, y: 100 }],
        edges: [{ id: 'pe0', from: 'p0', to: 'p1' }],
        fillRule: 'nonzero',
      },
      first: 'p0',
      last: 'p1',
      outgoing: { x: 501.5, y: 100 },
    }
    const baseProps = {
      panMarker: 'world',
      displayView,
      zoom,
      exactOverlayMatches: true,
      ownedDrag: null,
      hidePanChrome: false,
      vectorNode: null,
      vectorVertices: undefined,
      vectorDegrees: undefined,
      displayedSnapshotPresent: true,
      dragRef,
      pencilActive: false,
      uiMode: 'figma' as const,
      spaceHeldRef: { current: false },
      editor,
      state: editor.state,
      hostRef: { current: null },
      measureAlt: false,
      selectionColor: '#0d99ff',
      locale: 'en' as const,
      onSetVectorAnchorHover: () => {},
      onEditSketchAnchors: () => {},
      onStartHandleOrVertex: () => {},
      activeCropNode: imageNode,
      cropFill: imageNode.fills[0],
      cropImageTransform: [1, 0, 0, 1, 0, 0] as [number, number, number, number, number, number],
      cropDraggingRef: { current: false },
      panActive: false,
      size: { width: 1000, height: 800 },
      cropRect: { x: 0, y: 0, width: 5, height: 5 },
      marqueeChrome,
      rubber: { x: 500, y: 100, width: 1, height: 1 },
      creationGhost: null,
      guides: {
        x: { axis: 'x' as const, position: 500, start: 99, end: 102 },
        y: { axis: 'y' as const, position: 100, start: 499, end: 502 },
        gaps: [[{ start: 500, end: 501, cross: 100 }, { start: 501, end: 502, cross: 100 }], null] as [[{ start: number; end: number; cross: number }, { start: number; end: number; cross: number }], null],
        distances: [{ axis: 'horizontal' as const, start: 500, end: 501, cross: 100 }],
        dimensions: [{ axis: 'width' as const, value: 2, box: marqueeBox, target: { x: 503, y: 100, width: 2, height: 2 } }],
      },
      pen,
      affordance: null,
      penLocalCursor: { x: 502, y: 100 },
      penShift: false,
      penMatrix: [1, 0, 0, 1, 0, 0] as [number, number, number, number, number, number],
      cursor: { x: 502, y: 100 },
      textPathNode,
      onStartTextPathHandleDrag: () => {},
      hotspots: [{ id: hotspotNode.id, matrix: [1, 0, 0, 1, 500, 100] as [number, number, number, number, number, number] }],
      links: [{
        id: 'link-1',
        sourceId: box.id,
        targetId: hotspotNode.id,
        from: { x: 500, y: 100 },
        c1: { x: 500.5, y: 100 },
        c2: { x: 500.5, y: 100 },
        to: { x: 501, y: 100 },
        offPage: false,
        label: 'Nav',
      }],
      spaceHeld: false,
      figmaPrototype: true,
      sketchInteraction: false,
      selectedLinkId: null,
      hoveredLinkId: null,
      onSetSelectedLinkId: () => {},
      onSetHoveredLinkId: () => {},
      world: () => ({ x: 500, y: 100 }),
    }

    const host = mountSvg(<CanvasVectorAndPenSvg {...baseProps} />)
    // Wait for lazy InteractiveCropSvg Suspense boundary to resolve
    await act(async () => {
      await import('./ImageCropAndPlaceOverlay')
      await Promise.resolve()
    })

    // 1. InteractiveCropSvg
    const interactiveCrop = host.querySelector('[data-testid="interactive-crop-box"]')
    const interactiveCropMatrix = parseSvgMatrix(interactiveCrop?.getAttribute('transform') ?? null)
    expect(interactiveCropMatrix).not.toBeNull()
    expect(toScreenX(interactiveCropMatrix![4])).toBeCloseTo(500, 4)
    expect(toScreenY(interactiveCropMatrix![5])).toBeCloseTo(100, 4)

    // 3. marqueeChrome (outline, member, handle, size pill)
    const marqueeOutlinePts = host.querySelector('[data-testid="canvas-selection-outline"]')?.getAttribute('points')?.split(' ')[0]?.split(',').map(Number)
    expect(toScreenX(marqueeOutlinePts![0])).toBeCloseTo(500, 4)
    expect(toScreenY(marqueeOutlinePts![1])).toBeCloseTo(100, 4)

    // 4. rubber (marquee rect & crisp border)
    const marqueeRect = host.querySelector('[data-testid="canvas-marquee"]')
    expect(toScreenX(Number(marqueeRect?.getAttribute('x')))).toBeCloseTo(500, 4)
    expect(toScreenY(Number(marqueeRect?.getAttribute('y')))).toBeCloseTo(100, 4)
    const marqueeBorderD = host.querySelector('[data-testid="canvas-marquee-border"]')?.getAttribute('d') ?? ''
    const firstBorderX = Number(/^M([+-]?[\d.eE+-]+)/.exec(marqueeBorderD)?.[1])
    expect(toScreenX(firstBorderX)).toBeCloseTo(500, 1)

    // 5. guides (alignment guide, gap, distance, dimension)
    const alignGuideX = host.querySelector('[data-testid="canvas-alignment-guide"][data-axis="x"]')?.getAttribute('d') ?? ''
    const guideStartX = Number(/^M([+-]?[\d.eE+-]+)/.exec(alignGuideX)?.[1])
    expect(toScreenX(guideStartX)).toBeCloseTo(500, 1)
    const gapLine = host.querySelector('[data-testid="canvas-gap-snap"] line')
    expect(toScreenX(Number(gapLine?.getAttribute('x1')))).toBeCloseTo(500, 4)
    const distLine = host.querySelector('[data-testid="canvas-distance-snap"] line')
    expect(toScreenX(Number(distLine?.getAttribute('x1')))).toBeCloseTo(500, 4)
    const dimLine = host.querySelector('[data-testid="canvas-dimension-snap"] line')
    expect(toScreenX(Number(dimLine?.getAttribute('x1')))).toBeCloseTo(500, 4)

    // 6. pen-overlay (world-space draft)
    const penAnchor = host.querySelector('[data-testid="pen-anchor"]')
    const penAnchorCenterX = Number(penAnchor?.getAttribute('x')) + Number(penAnchor?.getAttribute('width')) / 2
    expect(toScreenX(penAnchorCenterX)).toBeCloseTo(500, 4)

    // 7. TextPathHandlesSvg
    const textPathGroup = host.querySelector('[data-testid="text-path-handles"]')
    const textPathMatrix = parseSvgMatrix(textPathGroup?.getAttribute('transform') ?? null)
    expect(toScreenX(textPathMatrix![4])).toBeCloseTo(500, 4)
    expect(toScreenY(textPathMatrix![5])).toBeCloseTo(100, 4)

    // 8. prototype-hotspot
    const hotspot = host.querySelector('[data-testid="prototype-hotspot"]')
    const hotspotMatrix = parseSvgMatrix(hotspot?.getAttribute('transform') ?? null)
    expect(toScreenX(hotspotMatrix![4])).toBeCloseTo(500, 4)
    expect(toScreenY(hotspotMatrix![5])).toBeCloseTo(100, 4)

    // 9. prototype-link
    const linkPath = host.querySelector('[data-testid="prototype-link"] path[pointer-events="none"]')?.getAttribute('d') ?? ''
    const linkFromX = Number(/^M([+-]?[\d.eE+-]+)/.exec(linkPath)?.[1])
    expect(toScreenX(linkFromX)).toBeCloseTo(500, 4)

    // 2. crop-overlay & creation-dimensions pill (separate render with crop/create drag kinds)
    const cropHost = mountSvg(
      <CanvasVectorAndPenSvg
        {...baseProps}
        activeCropNode={null}
        dragRef={{ current: { kind: 'crop', node: box } as Drag }}
      />,
    )
    const cropOverlay = cropHost.querySelector('[data-testid="crop-overlay"]')
    const cropMatrix = parseSvgMatrix(cropOverlay?.getAttribute('transform') ?? null)
    expect(toScreenX(cropMatrix![4])).toBeCloseTo(500, 4)
    expect(toScreenY(cropMatrix![5])).toBeCloseTo(100, 4)

    const createHost = mountSvg(
      <CanvasVectorAndPenSvg
        {...baseProps}
        activeCropNode={null}
        dragRef={{ current: { kind: 'create' } as Drag }}
      />,
    )
    const dimPill = createHost.querySelector('[data-testid="creation-dimensions"]')
    expect(toScreenX(Number(dimPill?.getAttribute('x')))).toBeCloseTo(500 + 0.5 * zoom, 1)

    editor.dispose()
  })

  test('Defect 2: moveCanvasFeedback conjugates world rotation matrices inside rebased SVG groups instead of throwing frame titles off by 153,600px', () => {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
    const rebasedGroup = document.createElementNS('http://www.w3.org/2000/svg', 'g')
    rebasedGroup.setAttribute('data-canvas-pan-ox', '500')
    rebasedGroup.setAttribute('data-canvas-pan-oy', '100')
    const frameTitle = document.createElementNS('http://www.w3.org/2000/svg', 'g')
    frameTitle.setAttribute('data-frame-title-owner', 'frame-1')
    rebasedGroup.append(frameTitle)
    svg.append(rebasedGroup)
    document.body.append(svg)

    try {
      const worldRotation = around({ x: 502, y: 102 }, rotate(90))
      const transform = feedbackTransformForElement(frameTitle, { x: 0, y: 0 }, worldRotation)
      const parsed = parseSvgMatrix(transform)
      expect(parsed).not.toBeNull()
      // Rebased origin (0, 0) corresponds to world (500, 100); rotating 90° CW
      // around (502, 102) lands at world (504, 100) => rebased (4, 0).
      const [a, b, c, d, tx, ty] = parsed!
      expect(a).toBeCloseTo(0, 6)
      expect(b).toBeCloseTo(1, 6)
      expect(c).toBeCloseTo(-1, 6)
      expect(d).toBeCloseTo(0, 6)
      expect(tx).toBeCloseTo(4, 6)
      expect(ty).toBeCloseTo(0, 6)

      const originals = new Map<SVGElement, string>()
      moveCanvasFeedback(svg, ['frame-1'], { x: 0, y: 0, matrix: worldRotation }, originals)
      expect(frameTitle.style.transform).toBe(transform)
    } finally {
      svg.remove()
    }
  })

  test('Defect 3: Figma vector anchor drag with snapPixels stays forward and smooth at 25600% and lands on integer pixels at 100%', () => {
    const doc = blank('Vector snap drag')
    const shape = node('vector', 0, 0, 20, 20)
    shape.network = {
      vertices: [
        { id: 'v0', x: 10, y: 10 },
        { id: 'v1', x: 20, y: 10 },
      ],
      edges: [{ id: 'e0', from: 'v0', to: 'v1' }],
      fillRule: 'nonzero',
    }
    doc.nodes = { [shape.id]: shape }
    doc.pages[0].children = [shape.id]

    const editor = new Editor(doc)
    try {
      editor.select([shape.id])
      editor.set({ tool: 'vector', snapPixels: true, view: { x: 0, y: 0, zoom: 256 } })
      const editable = editablePointNetwork(shape, false)
      const anchor = editable.vertices[0]
      const makeDrag = (startWorld: { x: number; y: number }, zoom: number) => ({
        pointerId: 1,
        session: editor.sessionGeneration,
        page: editor.state.page,
        kind: 'vertex' as const,
        start: startWorld,
        screen: { x: startWorld.x * zoom, y: startWorld.y * zoom },
        view: { x: 0, y: 0, zoom },
        ids: [shape.id],
        matrices: { [shape.id]: shape.transform },
        parentMatrices: {},
        box: { x: 0, y: 0, width: 20, height: 20 },
        node: { ...structuredClone(shape), network: editable },
        vertex: anchor.id,
        vertices: [anchor.id],
        sizes: { [shape.id]: { width: 20, height: 20, transform: shape.transform, sizing: shape.sizing, network: shape.network } },
        originSelection: [shape.id],
        moved: true,
        lastScreen: { x: startWorld.x * zoom, y: startWorld.y * zoom },
        lastModifiers: { shift: false, alt: false, ctrl: false, meta: false },
      }) as unknown as Drag
      const mods = { shiftKey: false, altKey: false, ctrlKey: false, metaKey: false }

      // At 25600% (zoom = 256), grabbing handle slightly off-center at (10.01, 10.01)
      // and dragging +50 CSS px right (+50/256 world px) must move forward to ~10.1953, never backward to 9.99.
      editor.begin('Drag vertex at 25600%')
      const drag256 = makeDrag({ x: 10.01, y: 10.01 }, 256)
      previewVectorVertexDrag(editor, drag256, { x: 10.01 + 50 / 256, y: 10.01 }, { x: 10.01 * 256 + 50, y: 10.01 * 256 }, mods, 'figma')
      const moved50 = editor.state.doc.nodes[shape.id].network!.vertices.find(v => v.id === 'v0')!
      expect(moved50.x).toBeCloseTo(10 + 50 / 256, 6)
      expect(moved50.y).toBeCloseTo(10, 6)

      // Dragging +130 CSS px right must move smoothly (+130/256 world px), never jumping +256 CSS px to 10.99.
      previewVectorVertexDrag(editor, drag256, { x: 10.01 + 130 / 256, y: 10.01 }, { x: 10.01 * 256 + 130, y: 10.01 * 256 }, mods, 'figma')
      const moved130 = editor.state.doc.nodes[shape.id].network!.vertices.find(v => v.id === 'v0')!
      expect(moved130.x).toBeCloseTo(10 + 130 / 256, 6)
      expect(moved130.y).toBeCloseTo(10, 6)
      editor.cancel()

      // At 100% (zoom = 1), grabbing handle off-center at (10.3, 10.3) and dragging
      // to (15.1, 10.3) must snap the anchor cleanly onto integer pixel (15, 10), not (14.7, 9.7).
      editor.set({ view: { x: 0, y: 0, zoom: 1 } })
      editor.begin('Drag vertex at 100%')
      const drag1 = makeDrag({ x: 10.3, y: 10.3 }, 1)
      previewVectorVertexDrag(editor, drag1, { x: 15.1, y: 10.3 }, { x: 15.1, y: 10.3 }, mods, 'figma')
      const moved100 = editor.state.doc.nodes[shape.id].network!.vertices.find(v => v.id === 'v0')!
      expect(moved100.x).toBe(15)
      expect(moved100.y).toBe(10)
      editor.cancel()

      // Pure helper check: Shift locks off-axis without snapping the locked coordinate.
      const shiftDelta = vectorVertexDragDelta(
        { x: 10.3, y: 10.7 },
        [1, 0, 0, 1, 0, 0],
        { x: 10.3, y: 10.7 },
        { x: 15.1, y: 11.0 },
        { shift: true, sketch: false, step: 0, ctrlKey: false, figmaSnapStep: 1 },
      )
      expect(10.3 + shiftDelta.x).toBe(15)
      expect(10.7 + shiftDelta.y).toBeCloseTo(10.7, 6)
    } finally {
      editor.dispose()
    }
  })

  test('Defect 4: right-click canvasLayerCandidates matches left-click 5px hit radius on 0.001px thin lines and rebases large coordinates without f32 drift', () => {
    const doc = blank('Thin line hit parity')
    const thinLine = node('line', 100, 100, 100, 0)
    thinLine.strokes = [stroke('#111111', 0.001)]
    thinLine.fills = []
    doc.nodes = { [thinLine.id]: thinLine }
    doc.pages[0].children = [thinLine.id]

    const editor = new Editor(doc)
    try {
      const page = doc.pages[0].id
      const shown = kernelSpatialDocument(doc)
      const parents = allParents(doc)
      const shownParents = allParents(shown)
      const displayedIndex = new SpatialIndex(scene(shown, page))

      for (const zoom of [1, 256]) {
        // Click 4.5 CSS px away from the horizontal line at y = 100
        const point = { x: 150, y: 100 + 4.5 / zoom }
        const leftHit = editor.hit(point, true, displayedIndex, zoom)
        const rightCandidates = canvasLayerCandidates({
          document: doc,
          page,
          orderDocument: doc,
          orderPage: page,
          shown,
          shownParents,
          parents,
          displayedIndex,
          point,
          zoom,
        })
        expect(leftHit).toBe(thinLine.id)
        expect(rightCandidates.map(c => c.id)).toContain(thinLine.id)
      }

      // Large coordinate Skia f32 precision check: x = 500,000.392578125 @ zoom = 256
      const zoom = 256
      const worldX = 500_000.392578125
      const displayView = { x: -500_000 * zoom, y: 0, zoom }
      // Confirm raw f32 suffers +3.5px drift without rebasing:
      const rawF32 = Math.fround(Math.fround(worldX) * zoom + Math.fround(displayView.x))
      expect(Math.abs(rawF32 - 100.5)).toBeGreaterThanOrEqual(3)

      // Confirm rebased pixelGridPathData & CanvasCreationGhostSvg stay exact in f32:
      const rebase = largeCameraRebase(displayView)
      expect(rebase.ox).toBe(500_000)
      const rebasedF32 = Math.fround(Math.fround(worldX - rebase.ox) * zoom + Math.fround(rebase.viewX))
      expect(rebasedF32).toBeCloseTo(100.5, 4)

      const gridPath = pixelGridPathData(displayView, 1000, 800, true, { x: rebase.ox, y: rebase.oy })
      const firstGridX = Number(/^M([+-]?[\d.eE+-]+),/.exec(gridPath)?.[1])
      expect(Math.abs(firstGridX)).toBeLessThan(10)
      expect(Math.fround(Math.fround(firstGridX) * zoom + Math.fround(rebase.viewX))).toBeCloseTo(0, 4)

      const ghostHost = mountSvg(
        <CanvasCreationGhostSvg
          creationGhost={node('rectangle', worldX, 0, 1, 1)}
          creationGhostTransform={[1, 0, 0, 1, worldX, 0]}
          creationPolygonPoints={null}
          displayView={displayView}
          zoom={zoom}
          panMarker="world"
          uiMode="figma"
        />,
      )
      const ghostOuter = ghostHost.querySelector('g[data-canvas-pan-ox]')
      expect(ghostOuter?.getAttribute('data-canvas-pan-ox')).toBe('500000')
      const ghostInner = ghostHost.querySelector('[data-testid="creation-fill"]')
      const ghostMat = parseSvgMatrix(ghostInner?.getAttribute('transform') ?? null)
      expect(ghostMat).not.toBeNull()
      expect(Math.fround(Math.fround(ghostMat![4]) * zoom + Math.fround(parseSvgTranslate(ghostOuter?.getAttribute('transform') ?? null).x))).toBeCloseTo(100.5, 4)

      const annotationsHost = mountSvg(
        <CanvasSceneAnnotationsSvg
          uiMode="figma"
          hidePanChrome={false}
          hasSourceSurface={false}
          state={editor.state}
          panMarker="world"
          displayView={displayView}
          zoom={zoom}
          editor={editor}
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
        />,
      )
      const pixelGridGroup = annotationsHost.querySelector('[data-testid="pixel-grid"]')?.parentElement
      expect(pixelGridGroup?.getAttribute('data-canvas-pan-ox')).toBe('500000')
      expect(vertexIndex).toBeTypeOf('function')
      expect(vectorVertexDegrees).toBeTypeOf('function')
    } finally {
      editor.dispose()
    }
  })
})
