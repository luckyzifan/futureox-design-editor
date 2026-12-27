// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import { act, useSyncExternalStore } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { CanvasContextMenu, isPointInSafeTriangle } from './CanvasContextMenu'
import { canvasContextItems } from './canvas-menu-model'
import { CanvasGuides } from './CanvasGuides'
import { AssetsPanel } from './AssetsPanel'
import { Inspector } from './Inspector'
import { SketchWindowTools } from './SketchWindowTools'
import { CanvasTextEditor } from './TextEditor'
import { PrototypeWire } from './PrototypeWire'
import { MeasurementGuides, SKETCH_MEASURE_RED } from './CanvasChromePrimitives'
import { SPACING_RED } from './canvas-measurements'
import { CanvasSceneAnnotationsSvg } from './CanvasSceneAnnotationsSvg'
import { CanvasMaterialAndShapeHandlesSvg } from './CanvasMaterialAndShapeHandlesSvg'
import { CanvasVectorAndPenSvg } from './CanvasVectorAndPenSvg'
import { Layers } from './Layers'
import { PendingEditContext } from './pending-edit-context'
import { interfacePreference } from './interface-preference'
import { guidesLockedPreference } from './guides-preferences'
import { canvasText } from './canvas-interface-messages'
import { scene, vertexIndex } from './geometry'
import { CanvasSceneSnapshots } from './canvas-scene-snapshots'
import { blank, defaultLayout, effect, node, paint, stroke, uid, type DesignNode, type Network } from './model'

let dom: JSDOM
let root: Root
let mount: HTMLDivElement
const editors: Editor[] = []

function makeEditor(doc = blank('Parity')) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

beforeEach(() => {
  dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://design.invalid/' })
  for (const name of [
    'window', 'document', 'navigator', 'HTMLElement', 'HTMLButtonElement', 'HTMLInputElement',
    'HTMLSelectElement', 'HTMLTextAreaElement', 'Element', 'Node', 'Event', 'MouseEvent', 'PointerEvent',
    'KeyboardEvent', 'DOMPoint', 'localStorage',
  ]) {
    vi.stubGlobal(name, name === 'window' ? dom.window : (dom.window as unknown as Record<string, unknown>)[name] ?? dom.window.MouseEvent)
  }
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  Object.defineProperty(dom.window.HTMLElement.prototype, 'scrollIntoView', { configurable: true, value() {} })
  Object.defineProperty(dom.window, 'innerWidth', { configurable: true, value: 1280 })
  Object.defineProperty(dom.window, 'innerHeight', { configurable: true, value: 800 })
  interfacePreference.reset()
  interfacePreference.set({ uiMode: 'figma', locale: 'en' })
  guidesLockedPreference.set(false)
  mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
})

afterEach(async () => {
  await act(async () => root.unmount())
  editors.splice(0).forEach(e => e.dispose())
  interfacePreference.reset()
  guidesLockedPreference.set(false)
  dom.window.close()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

test('isPointInSafeTriangle detects diagonal pointer travel toward an open submenu', () => {
  const submenu = { left: 260, top: 80, right: 440, bottom: 260 }
  const origin = { x: 180, y: 120 }
  expect(isPointInSafeTriangle({ x: 220, y: 150 }, origin, submenu)).toBe(true)
  expect(isPointInSafeTriangle({ x: 185, y: 20 }, origin, submenu)).toBe(false)
  expect(isPointInSafeTriangle({ x: 120, y: 120 }, origin, submenu)).toBe(false)
})

test('Group and Auto-Layout containers render dashed hover outlines while leaf shapes stay solid', async () => {
  const doc = blank('Dashed Hover')
  const grp = node('group', 10, 10, 120, 80)
  const autoFrame = node('frame', 160, 10, 140, 80)
  autoFrame.layout = { ...defaultLayout(), mode: 'horizontal', gap: 8 }
  const rect = node('rectangle', 10, 120, 100, 60)
  doc.nodes[grp.id] = grp
  doc.nodes[autoFrame.id] = autoFrame
  doc.nodes[rect.id] = rect
  doc.pages[0].children = [grp.id, autoFrame.id, rect.id]
  const editor = makeEditor(doc)
  const snap = new CanvasSceneSnapshots().currentScene(editor.state.doc, editor.state.page)
  const view = { x: 0, y: 0, zoom: 1 }

  const renderHover = async (hoverId: string) => {
    await act(async () => {
      root.render(
        <svg>
          <CanvasSceneAnnotationsSvg
            uiMode="figma"
            hidePanChrome={false}
            hasSourceSurface={false}
            state={editor.canvasSnapshot()}
            panMarker={undefined}
            displayView={view}
            zoom={1}
            editor={editor}
            size={{ width: 800, height: 600 }}
            paper={undefined}
            pixelGridPath={null}
            gpuOverlay={false}
            presentedGpuPixelGrid={false}
            presentationScopeMatches={true}
            sliceEntries={[]}
            selection={new Set()}
            hover={hoverId}
            chromeScene={snap}
            currentScene={snap}
            exactOverlayMatches={true}
            chromeDocument={editor.state.doc}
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
    })
  }

  await renderHover(grp.id)
  const grpOutline = mount.querySelector<SVGPathElement>('[data-hover-container="group"]')!
  expect(grpOutline).toBeTruthy()
  expect(grpOutline.getAttribute('stroke-dasharray')).toBeTruthy()

  await renderHover(autoFrame.id)
  const autoOutline = mount.querySelector<SVGPathElement>('[data-hover-container="auto-layout"]')!
  expect(autoOutline).toBeTruthy()
  expect(autoOutline.getAttribute('stroke-dasharray')).toBeTruthy()

  await renderHover(rect.id)
  expect(mount.querySelector('[data-hover-container]')).toBeNull()
})

test('MeasurementGuides distinguishes Sketch redline accent from Figma SPACING_RED', async () => {
  const measurements = [{
    axis: 'horizontal' as const,
    from: { x: 100, y: 25 },
    to: { x: 140, y: 25 },
    distance: 40,
  }]
  const labels = [{ anchor: { x: 120, y: 25 }, offset: { x: 0, y: -6 }, text: '40', size: 10 }]
  expect(SKETCH_MEASURE_RED).not.toBe(SPACING_RED)
  await act(async () => {
    root.render(
      <svg>
        <MeasurementGuides measurements={measurements} labels={labels} zoom={1} hidden={false} color={SKETCH_MEASURE_RED} testId="measurement-guides" />
      </svg>,
    )
  })
  const g = mount.querySelector<SVGGElement>('[data-testid="measurement-guides"]')!
  expect(g.getAttribute('data-measure-color')).toBe(SKETCH_MEASURE_RED)
})

test('Multi-selection corner radius handles render for 2+ corner-capable shapes', async () => {
  const doc = blank('Multi Corner')
  const a = node('rectangle', 0, 0, 120, 80)
  const b = node('rectangle', 160, 0, 120, 80)
  doc.nodes[a.id] = a
  doc.nodes[b.id] = b
  doc.pages[0].children = [a.id, b.id]
  const editor = makeEditor(doc)
  editor.select([a.id, b.id])
  const entries = scene(editor.state.doc, editor.state.page)
  const selectedEntries = entries.filter(e => e.id === a.id || e.id === b.id).map(e => ({ id: e.id, matrix: e.matrix }))

  await act(async () => {
    root.render(
      <svg>
        <CanvasMaterialAndShapeHandlesSvg
          showTransformHandles={true}
          showLineEndpoints={false}
          canTransform={true}
          state={editor.canvasSnapshot()}
          chromeSelected={selectedEntries}
          selected={selectedEntries}
          chromeDocument={editor.state.doc}
          dragRef={{ current: null }}
          hover={a.id}
          armedShapeId={undefined}
          zoom={1}
          selectionColor="#0d99ff"
          chromeCopy={canvasText.en}
          editor={editor}
          editingFade={false}
          blurEffectIndex={undefined}
          blurStopIndex={undefined}
          onSelectBlurStop={undefined}
          locale="en"
          uiMode="figma"
          gradientEdit={null}
          gradientKeyboardTarget={null}
          world={() => ({ x: 0, y: 0 })}
          onStartParameter={() => {}}
        />
      </svg>,
    )
  })
  const group = mount.querySelector('[data-testid="multi-corner-handles"]')!
  expect(group).toBeTruthy()
  expect(group.querySelectorAll('[data-multi-corner="true"]').length).toBeGreaterThanOrEqual(2)
})

test('Vector Edit Mode highlights hovered segments, renders midpoint insert preview, and marks hovered anchors/handles', async () => {
  const doc = blank('Vector Hover')
  const vec = node('vector', 20, 20, 120, 80)
  const network: Network = {
    vertices: [
      { id: 'v0', x: 0, y: 0 },
      { id: 'v1', x: 120, y: 0 },
    ],
    edges: [
      { id: 'e0', from: 'v0', to: 'v1', c1: { x: 40, y: -20 }, c2: { x: 80, y: -20 } },
    ],
    fillRule: 'nonzero',
  }
  vec.network = network
  doc.nodes[vec.id] = vec
  doc.pages[0].children = [vec.id]
  const editor = makeEditor(doc)
  editor.select([vec.id])
  editor.set({ tool: 'vector', editingVertex: 'v0', editingVertices: ['v0'] })
  const vectorNode = editor.state.doc.nodes[vec.id] as DesignNode & { network: Network }
  const verts = vertexIndex(vectorNode.network)
  const degrees = new Map([['v0', 1], ['v1', 1]])

  await act(async () => {
    root.render(
      <svg>
        <CanvasVectorAndPenSvg
          panMarker={undefined}
          displayView={{ x: 0, y: 0, zoom: 1 }}
          zoom={1}
          exactOverlayMatches={true}
          ownedDrag={null}
          hidePanChrome={false}
          vectorNode={vectorNode}
          vectorVertices={verts}
          vectorDegrees={degrees}
          displayedSnapshotPresent={false}
          dragRef={{ current: null }}
          pencilActive={false}
          uiMode="figma"
          spaceHeldRef={{ current: false }}
          editor={editor}
          state={editor.canvasSnapshot()}
          hostRef={{ current: null }}
          measureAlt={false}
          selectionColor="#0d99ff"
          locale="en"
          vectorAnchorHover="v0"
          onSetVectorAnchorHover={() => {}}
          onVectorContextMenu={() => {}}
          onEditSketchAnchors={() => {}}
          onStartHandleOrVertex={() => {}}
          activeCropNode={null}
          cropFill={null}
          cropImageTransform={null}
          cropDraggingRef={{ current: false }}
          panActive={false}
          size={{ width: 800, height: 600 }}
          cropRect={null}
          marqueeChrome={null}
          rubber={null}
          creationGhost={null}
          guides={{}}
          pen={null}
          affordance={null}
          penLocalCursor={null}
          penShift={false}
          penMatrix={[1, 0, 0, 1, 0, 0]}
          cursor={null}
          textPathNode={null}
          onStartTextPathHandleDrag={() => {}}
          hotspots={[]}
          links={[]}
          spaceHeld={false}
          figmaPrototype={false}
          sketchInteraction={false}
          selectedLinkId={null}
          hoveredLinkId={null}
          onSetSelectedLinkId={() => {}}
          onSetHoveredLinkId={() => {}}
          world={() => ({ x: 0, y: 0 })}
        />
      </svg>,
    )
  })

  // Hover segment hit path to reveal hovered edge highlight + midpoint preview dot
  const segHit = mount.querySelector<SVGPathElement>('[data-testid="vector-edge-hit"][data-edge-id="e0"]')!
  expect(segHit).toBeTruthy()
  await act(async () => {
    segHit.dispatchEvent(new PointerEvent('pointerover', { bubbles: true }))
    segHit.dispatchEvent(new PointerEvent('pointerenter', { bubbles: false }))
  })
  expect(mount.querySelector('[data-testid="vector-hover-edge"]')).toBeTruthy()
  expect(mount.querySelector('[data-testid="vector-midpoint-preview"]')).toBeTruthy()

  // Hovered anchor reports data-hovered="true" and move cursor
  const hoveredAnchor = mount.querySelector<SVGElement>('[data-testid="vector-anchor"][data-vertex-id="v0"]')!
  expect(hoveredAnchor.getAttribute('data-hovered')).toBe('true')
  expect(hoveredAnchor.style.cursor).toBe('move')
})

test('PrototypeWire reveals 4-edge + connector handles on hovered frames even when unselected', async () => {
  const doc = blank('Prototype 4-Edge')
  const f1 = node('frame', 20, 20, 200, 160)
  const f2 = node('frame', 280, 20, 200, 160)
  doc.nodes[f1.id] = f1
  doc.nodes[f2.id] = f2
  doc.pages[0].children = [f1.id, f2.id]
  const editor = makeEditor(doc)
  editor.select([])
  const entries = scene(editor.state.doc, editor.state.page)

  await act(async () => {
    root.render(
      <PrototypeWire
        editor={editor}
        entries={entries}
        view={{ x: 0, y: 0, zoom: 1 }}
        locale="en"
        hoverId={f1.id}
      />,
    )
  })
  expect(mount.querySelector('[data-testid="prototype-wire-handle"][data-wire-edge="right"]')).toBeTruthy()
  expect(mount.querySelector('[data-testid="prototype-wire-handle-top"][data-wire-edge="top"]')).toBeTruthy()
  expect(mount.querySelector('[data-testid="prototype-wire-handle-bottom"][data-wire-edge="bottom"]')).toBeTruthy()
  expect(mount.querySelector('[data-testid="prototype-wire-handle-left"][data-wire-edge="left"]')).toBeTruthy()
})

test('Figma & Sketch multi-selection context menus expose Boolean Operations and Vector Edit Mode menu exposes point controls', async () => {
  const doc = blank('Menus Parity')
  const r1 = node('rectangle', 0, 0, 80, 80)
  const r2 = node('rectangle', 40, 40, 80, 80)
  const vec = node('vector', 200, 0, 100, 100)
  vec.network = {
    vertices: [
      { id: 'v0', x: 0, y: 0 },
      { id: 'v1', x: 100, y: 0 },
      { id: 'v2', x: 100, y: 100 },
    ],
    edges: [
      { id: 'e0', from: 'v0', to: 'v1' },
      { id: 'e1', from: 'v1', to: 'v2' },
    ],
    fillRule: 'nonzero',
  }
  doc.nodes[r1.id] = r1
  doc.nodes[r2.id] = r2
  doc.nodes[vec.id] = vec
  doc.pages[0].children = [r1.id, r2.id, vec.id]
  const editor = makeEditor(doc)
  const keys = { profile: 'figma-like' as const, platform: 'mac' as const, desktop: true }

  // Multi-selection -> Boolean operations in both Figma and Sketch
  editor.select([r1.id, r2.id])
  const figmaCmds = canvasContextItems(editor, keys, 'figma', 'canvas').map(i => i.command)
  const sketchCmds = canvasContextItems(editor, keys, 'sketch', 'canvas').map(i => i.command)
  for (const op of ['boolean-union', 'boolean-subtract', 'boolean-intersect', 'boolean-exclude'] as const) {
    expect(figmaCmds).toContain(op)
    expect(sketchCmds).toContain(op)
  }
  expect(sketchCmds).toContain('set-tool-scale')

  // Vector Edit Mode context menu renders point modes, Delete & Heal, Open/Close Path, Flatten
  editor.select([vec.id])
  editor.set({ tool: 'vector', editingVertex: 'v1', editingVertices: ['v1'] })
  await act(async () => {
    root.render(
      <CanvasContextMenu
        editor={editor}
        x={120}
        y={120}
        worldPoint={{ x: 250, y: 50 }}
        vectorTarget={{ nodeId: vec.id, vertexId: 'v1' }}
        onClose={() => {}}
      />,
    )
  })
  const vectorMenu = document.querySelector<HTMLElement>('[data-vector-context-menu="true"]')!
  expect(vectorMenu).toBeTruthy()
  for (const cmd of ['vector-mode-straight', 'vector-mode-mirrored', 'vector-mode-independent', 'vector-mode-asymmetric', 'delete-and-heal', 'close-path', 'flatten']) {
    expect(vectorMenu.querySelector(`[data-menu-command="${cmd}"]`), cmd).toBeTruthy()
  }

  // Sketch empty canvas groups Rulers/Grid/Layout/Show Interface cleanly in View submenu
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  editor.select([])
  editor.set({ tool: 'select' })
  await act(async () => {
    root.render(
      <CanvasContextMenu
        editor={editor}
        x={100}
        y={100}
        worldPoint={{ x: 100, y: 100 }}
        origin="empty-canvas"
        onToggleUi={() => {}}
        onClose={() => {}}
      />,
    )
  })
  const viewTrigger = document.querySelector<HTMLButtonElement>('[data-menu-group="view"]')!
  expect(viewTrigger).toBeTruthy()
  await act(async () => { viewTrigger.click() })
  const viewSub = document.querySelector<HTMLElement>('.canvas-context-submenu')!
  expect(viewSub.querySelector('[data-menu-command="toggle-rulers"]')).toBeTruthy()
  expect(viewSub.querySelector('[data-menu-command="toggle-grid"]')).toBeTruthy()
  expect(viewSub.querySelector('[data-menu-command="toggle-layout-guides"]')).toBeTruthy()
  expect(viewSub.textContent).toContain('Show Interface')
})

test('Layers empty-space right-click opens layers-empty-menu with Paste, Select all, Expand all, Collapse all', async () => {
  const doc = blank('Layers Empty Menu')
  const f = node('frame', 0, 0, 120, 80)
  doc.nodes[f.id] = f
  doc.pages[0].children = [f.id]
  const editor = makeEditor(doc)

  await act(async () => {
    root.render(<Layers editor={editor} />)
  })
  const tree = mount.querySelector<HTMLElement>('.layer-list')!
  await act(async () => {
    tree.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 60, clientY: 220, button: 2 }))
  })
  const emptyMenu = document.querySelector<HTMLElement>('.layers-empty-menu')!
  expect(emptyMenu).toBeTruthy()
  for (const cmd of ['paste', 'select-all', 'expand-all-layers', 'collapse-all-layers']) {
    expect(emptyMenu.querySelector(`[data-menu-command="${cmd}"]`), cmd).toBeTruthy()
  }
})

test('Individual guide line right-click opens guide-line-menu and deletes or locks guides', async () => {
  const doc = blank('Guide Context Menu')
  doc.schemaVersion = 11
  doc.pages[0].guides = [{ id: 'g-1', axis: 'x', position: 120 }]
  const editor = makeEditor(doc)
  editor.set({ rulers: true })

  await act(async () => {
    root.render(
      <CanvasGuides
        editor={editor}
        view={{ x: 0, y: 0, zoom: 1 }}
        size={{ width: 800, height: 600 }}
        intercept={() => false}
      />,
    )
  })
  const hitLine = mount.querySelector<SVGGElement>('[data-testid="ruler-guide"][data-guide-id="g-1"]')!
  expect(hitLine).toBeTruthy()
  await act(async () => {
    hitLine.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 120, clientY: 160, button: 2 }))
  })
  const menu = document.querySelector<HTMLElement>('.guide-line-menu')!
  expect(menu).toBeTruthy()
  expect(menu.querySelector('[data-menu-command="edit-guide-position"]')).toBeTruthy()
  expect(menu.querySelector('[data-menu-command="toggle-lock-guides"]')).toBeTruthy()
  const deleteBtn = menu.querySelector<HTMLButtonElement>('[data-menu-command="delete-guide"]')!
  await act(async () => deleteBtn.click())
  expect(editor.state.doc.pages[0].guides ?? []).toHaveLength(0)
})

test('Text Edit Mode right-click keeps editor open, preserves selection, and exposes Cut/Copy/Paste/Lists/Text Case/Outline Text', async () => {
  const doc = blank('Text Context Menu')
  const t = node('text', 0, 0, 240, 48)
  t.text = 'hello world'
  doc.nodes[t.id] = t
  doc.pages[0].children = [t.id]
  const editor = makeEditor(doc)
  editor.select([t.id])
  const onClose = vi.fn()

  await act(async () => {
    root.render(
      <CanvasTextEditor
        node={editor.state.doc.nodes[t.id]}
        document={editor.state.doc}
        editor={editor}
        matrix={[1, 0, 0, 1, 0, 0]}
        viewport={{ width: 1000, height: 700 }}
        onClose={onClose}
        onPreview={() => {}}
      />,
    )
  })

  const textarea = mount.querySelector<HTMLTextAreaElement>('textarea[data-canvas-text-editor]')!
  await act(async () => {
    textarea.focus()
    textarea.setSelectionRange(0, 5)
    textarea.dispatchEvent(new Event('select', { bubbles: true }))
  })

  const svg = mount.querySelector<SVGSVGElement>('.rich-text-editor svg')!
  await act(async () => {
    svg.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 40, clientY: 20, button: 2 }))
  })
  expect(onClose).not.toHaveBeenCalled()
  const menu = document.querySelector<HTMLElement>('.text-edit-context-menu')!
  expect(menu).toBeTruthy()
  for (const cmd of ['cut', 'copy', 'paste', 'paste-plain', 'text-bullet-list', 'text-numbered-list', 'text-case-upper', 'text-case-lower', 'text-case-title', 'outline-stroke']) {
    expect(menu.querySelector(`[data-menu-command="${cmd}"]`), cmd).toBeTruthy()
  }
  await act(async () => {
    menu.querySelector<HTMLButtonElement>('[data-menu-command="text-case-upper"]')!.click()
  })
  expect(editor.state.doc.nodes[t.id].textRuns?.[0]?.textCase).toBe('upper')
  expect(onClose).not.toHaveBeenCalled()
})

test('AssetsPanel right-click exposes Insert Instance, Go to Main Component, Rename, Duplicate, and Delete', async () => {
  const doc = blank('Assets Context Menu')
  const comp = node('frame', 20, 20, 100, 40)
  comp.name = 'Primary Button'
  comp.component = { variants: {}, properties: {} }
  doc.nodes[comp.id] = comp
  doc.pages[0].children = [comp.id]
  const editor = makeEditor(doc)

  function Harness() {
    useSyncExternalStore(editor.subscribe, editor.panelSnapshot)
    return <AssetsPanel editor={editor} />
  }
  await act(async () => root.render(<Harness />))

  const card = mount.querySelector<HTMLButtonElement>('.component-asset')!
  await act(async () => {
    card.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 60, clientY: 80, button: 2 }))
  })
  const menu = document.querySelector<HTMLElement>('.asset-context-menu')!
  expect(menu).toBeTruthy()
  for (const cmd of ['insert-instance', 'go-to-main-component', 'rename-component', 'duplicate-component', 'delete-component']) {
    expect(menu.querySelector(`[data-menu-command="${cmd}"]`), cmd).toBeTruthy()
  }
  await act(async () => {
    menu.querySelector<HTMLButtonElement>('[data-menu-command="duplicate-component"]')!.click()
  })
  expect(Object.keys(editor.state.doc.nodes)).toHaveLength(2)
})

test('Inspector row right-click menu duplicates/toggles/deletes Fill, Stroke, Effect, Export rows and 3D quick-entry adds 2.5D pose', async () => {
  const doc = blank('Inspector Row Menu & 3D')
  const rect = node('rectangle', 10, 10, 120, 80)
  rect.fills = [paint('#3366ff')]
  rect.strokes = [stroke('#111111', 2)]
  rect.effects = [effect('shadow')]
  rect.exportSettings = [{ id: uid(), format: 'png', scale: 2, suffix: '@2x' }]
  doc.nodes[rect.id] = rect
  doc.pages[0].children = [rect.id]
  const editor = makeEditor(doc)
  editor.select([rect.id])

  function Harness() {
    useSyncExternalStore(editor.subscribe, editor.panelSnapshot)
    return <PendingEditContext.Provider value={editor}><Inspector editor={editor} /></PendingEditContext.Provider>
  }
  await act(async () => root.render(<Harness />))

  // Right-click fill row -> Duplicate
  const fillRow = mount.querySelector<HTMLElement>('[data-paint-row][data-paint-field="fills"]')!
  await act(async () => {
    fillRow.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 300, clientY: 200, button: 2 }))
  })
  const rowMenu = document.querySelector<HTMLElement>('.inspector-row-context-menu')!
  expect(rowMenu).toBeTruthy()
  for (const cmd of ['copy-row', 'duplicate-row', 'toggle-row-visibility', 'delete-row']) {
    expect(rowMenu.querySelector(`[data-menu-command="${cmd}"]`), cmd).toBeTruthy()
  }
  await act(async () => {
    rowMenu.querySelector<HTMLButtonElement>('[data-menu-command="duplicate-row"]')!.click()
  })
  expect(editor.state.doc.nodes[rect.id].fills).toHaveLength(2)

  // Right-click export row -> Duplicate
  const exportRow = mount.querySelector<HTMLElement>('.node-export-setting')!
  await act(async () => {
    exportRow.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 300, clientY: 500, button: 2 }))
  })
  const exportMenu = document.querySelector<HTMLElement>('.inspector-row-context-menu')!
  expect(exportMenu).toBeTruthy()
  await act(async () => {
    exportMenu.querySelector<HTMLButtonElement>('[data-menu-command="duplicate-row"]')!.click()
  })
  expect(editor.state.doc.nodes[rect.id].exportSettings).toHaveLength(2)

  // #8190: Figma Effects header omits the non-native 3D pill; 3D transform lives in the Effects "+" menu.
  expect(mount.querySelector('[data-testid="inspector-3d-quick-entry"]')).toBeNull()
  const addEffectsBtn = mount.querySelector<HTMLButtonElement>('button.figma-effects-add-trigger')!
  expect(addEffectsBtn).toBeTruthy()
  await act(async () => addEffectsBtn.click())
  const poseItem = document.querySelector<HTMLButtonElement>('.figma-effects-menu [data-effect-kind="pose"]')!
  expect(poseItem).toBeTruthy()
  await act(async () => poseItem.click())
  expect(editor.state.doc.nodes[rect.id].spatial?.pose).toBeTruthy()
})

test('SketchWindowTools right-click opens Customize Toolbar popover and toggles visible toolbar groups', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  const doc = blank('Sketch Toolbar Customize')
  const editor = makeEditor(doc)
  localStorage.removeItem('futureox.sketch.toolbar.groups.v1')

  await act(async () => {
    root.render(
      <SketchWindowTools
        editor={editor}
        disabled={false}
        onPresets={() => {}}
        onImages={() => {}}
        onSystems={() => {}}
        onShapeBuilder={() => {}}
        onSection={() => {}}
        onEditText={() => {}}
        onPreview={() => {}}
      />,
    )
  })

  const toolbar = mount.querySelector<HTMLElement>('.sketch-window-tools')!
  expect(toolbar.querySelector('[data-sketch-tools="combine"]')).toBeTruthy()
  await act(async () => {
    toolbar.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 200, clientY: 20, button: 2 }))
  })
  const ctxMenu = document.querySelector<HTMLElement>('.sketch-toolbar-context-menu')!
  expect(ctxMenu).toBeTruthy()
  await act(async () => {
    ctxMenu.querySelector<HTMLButtonElement>('[data-menu-command="customize-toolbar"]')!.click()
  })
  const popover = document.querySelector<HTMLElement>('[data-testid="sketch-customize-toolbar-popover"]')!
  expect(popover).toBeTruthy()

  const combineToggle = popover.querySelector<HTMLInputElement>('input[data-toolbar-group-toggle="combine"]')!
  expect(combineToggle.checked).toBe(true)
  await act(async () => { combineToggle.click() })
  expect(toolbar.querySelector('[data-sketch-tools="combine"]')).toBeNull()

  await act(async () => {
    popover.querySelector<HTMLButtonElement>('.sketch-customize-toolbar-reset')!.click()
  })
  expect(toolbar.querySelector('[data-sketch-tools="combine"]')).toBeTruthy()
})


test.each([['figma','ArrowRight'],['figma','Enter'],['sketch','ArrowRight'],['sketch','Enter']] as const)('#6629 %s submenu keyboard re-entry via %s after mouse refocus',async(mode,key)=>{
  interfacePreference.set({uiMode:mode,locale:'en'})
  const doc=blank('Context submenu'),shape=node('rectangle',0,0,40,40)
  doc.nodes[shape.id]=shape;doc.pages[0].children=[shape.id]
  const editor=makeEditor(doc);editor.select([shape.id]);const close=vi.fn()
  await act(async()=>root.render(<CanvasContextMenu editor={editor} x={120} y={120} worldPoint={{x:20,y:20}} onClose={close}/>))
  const parent=document.querySelector<HTMLButtonElement>(`[data-menu-group="${mode==='figma'?'copy-as':'copy'}"]`)!
  expect(parent).toBeTruthy()
  const send=async(target:HTMLElement,k:string)=>act(async()=>target.dispatchEvent(new dom.window.KeyboardEvent('keydown',{key:k,bubbles:true,cancelable:true})))
  await act(async()=>parent.focus())
  await send(parent,'ArrowRight')
  const submenu=document.querySelector<HTMLElement>('.canvas-context-submenu')!
  const child=submenu.querySelector<HTMLButtonElement>('[role^="menuitem"]:not(:disabled)')!
  expect(document.activeElement).toBe(child)
  // React pointer move over the parent restores pointer focus without closing the branch.
  await act(async()=>{
    const e=new dom.window.MouseEvent('pointermove',{bubbles:true,clientX:20,clientY:20})
    Object.defineProperty(e,'pointerType',{value:'mouse'});parent.dispatchEvent(e)
  })
  expect(document.activeElement).toBe(parent)
  expect(document.querySelector('.canvas-context-submenu')).toBe(submenu)
  await send(parent,key)
  expect(document.activeElement).toBe(child)
  await send(child,'ArrowLeft')
  expect(document.querySelector('.canvas-context-submenu')).toBeNull()
  expect(document.activeElement).toBe(parent)
  expect(close).not.toHaveBeenCalled()
})
