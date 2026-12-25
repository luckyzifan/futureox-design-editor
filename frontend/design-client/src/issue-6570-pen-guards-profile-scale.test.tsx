// Mounted Canvas + real Editor/WASM regressions for #6570.
// Only the render-device boundary is doubled; no Electron, GPU or pixel claim.
import { installCanvasGestureDom } from './canvas-gesture-test-dom'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Canvas } from './Canvas'
import { CanvasVectorAndPenSvg } from './CanvasVectorAndPenSvg'
import { penPresentation, resumePenAtBlank } from './canvas-sketch-pen-resume'
import { Editor } from './engine'
import { visualExportDocument } from './export'
import { interfacePreference } from './interface-preference'
import { blank, node, paint, stroke, type DesignDocument, type Network } from './model'
import { PEN_HIT_PX, penAffordance, penHitsNetwork, penPointerDown } from './pen-geometry'
import { shortcutPreference } from './shortcut-preference'
import { authorSketchHotspot, isSketchHotspot } from './sketch-hotspot'

vi.mock('./kernel/Surface', async () => {
  const { useLayoutEffect } = await import('react')
  return {
    KernelSurface(props: import('./kernel/Surface').SurfaceProps) {
      useLayoutEffect(() => {
        props.onPresentation?.({ ...props, epoch: props.presentationEpoch ?? 0, pixelRatio: 1, managed: false, computeBackend: 'cpu', preview: false })
      }, [props.document, props.pageId, props.view, props.width, props.height, props.presentationEpoch, props.onPresentation])
      return <div data-testid="surface-boundary" />
    },
  }
})

let dom: ReturnType<typeof installCanvasGestureDom>['dom']
let frames: Map<number, FrameRequestCallback>
let root: Root
let mount: HTMLDivElement
let editor: Editor
let captured: WeakMap<Element, Set<number>>

beforeEach(() => {
  const installed = installCanvasGestureDom()
  dom = installed.dom
  frames = installed.frames
  captured = new WeakMap()
  dom.window.HTMLElement.prototype.setPointerCapture = function (pointerId: number) {
    let set = captured.get(this)
    if (!set) { set = new Set(); captured.set(this, set) }
    set.add(pointerId)
  }
  dom.window.HTMLElement.prototype.hasPointerCapture = function (pointerId: number) {
    return !!captured.get(this)?.has(pointerId)
  }
  dom.window.HTMLElement.prototype.releasePointerCapture = function (pointerId: number) {
    captured.get(this)?.delete(pointerId)
  }
  localStorage.clear()
  interfacePreference.reset()
  shortcutPreference.reset()
  mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
})

afterEach(async () => {
  await act(async () => root.unmount())
  editor?.dispose()
  interfacePreference.reset()
  shortcutPreference.reset()
  document.body.replaceChildren()
  dom.window.close()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const host = () => {
  const element = mount.querySelector<HTMLElement>('[data-testid="canvas"]')
  if (!element) throw new Error('canvas missing')
  return element
}

function pointer(type: string, x: number, y: number, options: MouseEventInit = {}, target: Element = host(), pointerId = 7) {
  const event = new dom.window.MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, ...options })
  Object.defineProperties(event, { pointerId: { value: pointerId }, isPrimary: { value: true }, pointerType: { value: 'mouse' } })
  target.dispatchEvent(event)
  return event
}

function key(value: string, options: KeyboardEventInit = {}, target: EventTarget = host()) {
  const event = new dom.window.KeyboardEvent('keydown', {
    key: value,
    code: value.length === 1 ? `Key${value.toUpperCase()}` : value,
    bubbles: true,
    cancelable: true,
    ...options,
  })
  target.dispatchEvent(event)
  return event
}

async function flushFrames() {
  await act(async () => {
    for (let pass = 0; pass < 4 && frames.size > 0; pass++) {
      const batch = [...frames.values()]
      frames.clear()
      for (const callback of batch) callback(performance.now())
      for (let i = 0; i < 6; i++) await Promise.resolve()
    }
  })
}

async function mountWith(doc: DesignDocument, uiMode: 'figma' | 'sketch' = 'figma') {
  interfacePreference.set({ uiMode, locale: 'zh-CN' })
  shortcutPreference.set(uiMode === 'figma' ? 'figma-like' : 'sketch-like')
  editor = new Editor(blank('pen 6570'))
  editor.load(doc)
  editor.set({ view: { x: 0, y: 0, zoom: 1 }, snap: false, snapPixels: false })
  await act(async () => {
    root.render(<Canvas editor={editor} />)
    for (let i = 0; i < 8; i++) await Promise.resolve()
  })
  await flushFrames()
  host().focus()
}

function openAngleNetwork(): Network {
  return {
    fillRule: 'evenodd',
    vertices: [
      { id: 'v0', x: 0, y: 0 },
      { id: 'v1', x: 100, y: 0 },
      { id: 'v2', x: 100, y: 100 },
    ],
    edges: [
      { id: 'e0', from: 'v0', to: 'v1' },
      { id: 'e1', from: 'v1', to: 'v2' },
    ],
  }
}

test('#6570 Defect 1: Pen tool enforces canEnterOutlineEdit on Sketch hotspots and component instance vectors', async () => {
  // Part A: Sketch Hotspot must never be mutated into a vector by Pen clicks or Alt+Click.
  const hotspotDoc = blank('hotspot pen guard')
  const hotspot = node('rectangle', 100, 100, 120, 80)
  hotspotDoc.nodes[hotspot.id] = hotspot
  hotspotDoc.pages[0].children = [hotspot.id]
  authorSketchHotspot(hotspotDoc, hotspot)
  await mountWith(hotspotDoc, 'sketch')

  await act(async () => { editor.select([hotspot.id]); editor.set({ tool: 'pen' }) })
  // Click directly on top-left corner and right side of the hotspot, then Enter.
  await act(async () => pointer('pointerdown', 100, 100))
  await act(async () => pointer('pointerup', 100, 100))
  await act(async () => pointer('pointerdown', 160, 140))
  await act(async () => pointer('pointerup', 160, 140))
  await act(async () => key('Enter'))

  const afterHotspot = editor.state.doc.nodes[hotspot.id]
  expect(afterHotspot.kind).toBe('rectangle')
  expect(afterHotspot.network).toBeUndefined()
  expect(isSketchHotspot(editor.state.doc, afterHotspot)).toBe(true)
  expect(visualExportDocument(editor.state.doc).nodes[hotspot.id].visible).toBe(false)
  expect(editor.hit({ x: 150, y: 140 })).toBe(hotspot.id)

  // Alt+Click on hotspot corner must not delete-and-heal or mutate the hotspot either.
  await act(async () => { editor.select([hotspot.id]); editor.set({ tool: 'pen' }) })
  await act(async () => pointer('pointerdown', 100, 100, { altKey: true }))
  await act(async () => pointer('pointerup', 100, 100, { altKey: true }))
  await act(async () => key('Escape'))
  expect(editor.state.doc.nodes[hotspot.id].kind).toBe('rectangle')
  expect(isSketchHotspot(editor.state.doc, editor.state.doc.nodes[hotspot.id])).toBe(true)

  // Part B: Component instance vector child must never be edited or Alt-healed by Pen.
  await act(async () => root.unmount())
  editor.dispose()
  root = createRoot(mount)

  const compDoc = blank('instance pen guard')
  const child = node('vector', 10, 10, 100, 100)
  child.fills = []
  child.strokes = [stroke('#111827', 2)]
  child.network = openAngleNetwork()
  compDoc.nodes[child.id] = child
  compDoc.pages[0].children = [child.id]
  await mountWith(compDoc, 'figma')

  editor.select([child.id])
  const compId = editor.createComponent()
  expect(compId).toBeTruthy()
  const instId = editor.insertComponent(compId, { x: 240, y: 20 })
  expect(instId).toBeTruthy()
  if (!instId) return
  const inst = editor.state.doc.nodes[instId]
  const instChildId = inst.children[0]
  const instChild = editor.state.doc.nodes[instChildId]
  expect(instChild.instanceOrigin).toBeTruthy()
  const instOverridesBefore = structuredClone(editor.state.doc.nodes[instId].instance?.overrides)

  // Plain Pen click + add point + Enter on instance child vertex (world 240, 20): must NOT write network override.
  await act(async () => { editor.select([instChildId]); editor.set({ tool: 'pen' }) })
  await act(async () => pointer('pointerdown', 240, 20))
  await act(async () => pointer('pointerup', 240, 20))
  await act(async () => pointer('pointerdown', 300, 80))
  await act(async () => pointer('pointerup', 300, 80))
  await act(async () => key('Enter'))
  expect(editor.state.doc.nodes[instId].instance?.overrides).toEqual(instOverridesBefore)
  expect(editor.state.doc.nodes[instChildId].network?.vertices).toHaveLength(3)

  // Alt+Click on instance child vertex (world 340, 20): must NOT delete/heal or write override.
  await act(async () => { editor.select([instChildId]); editor.set({ tool: 'pen' }) })
  await act(async () => pointer('pointerdown', 340, 20, { altKey: true }))
  await act(async () => pointer('pointerup', 340, 20, { altKey: true }))
  await act(async () => key('Escape'))
  expect(editor.state.doc.nodes[instId].instance?.overrides).toEqual(instOverridesBefore)
  expect(editor.state.doc.nodes[instChildId].network?.vertices).toHaveLength(3)
})

test('#6570 Defect 2: closing or branching a widthProfile vector retains the pen draft and surfaces validation notice', async () => {
  const doc = blank('widthProfile pen')
  const path = node('vector', 100, 100, 100, 100)
  path.fills = []
  path.strokes = [{
    ...stroke('#111827', 6),
    widthProfile: [
      { position: 0, left: 1, right: 1 },
      { position: 1, left: 0, right: 0 },
    ],
  }]
  path.network = openAngleNetwork()
  doc.nodes[path.id] = path
  doc.pages[0].children = [path.id]
  await mountWith(doc, 'figma')

  // Case A: Closing an asymmetric tapered widthProfile path (via Enter) must reject atomically, retain draft, and notify.
  await act(async () => { editor.select([path.id]); editor.set({ tool: 'pen' }) })
  // Click v2 (200, 200) to resume, add an open point (150, 240), click v0 (100, 100) to close the loop, then Enter.
  await act(async () => pointer('pointerdown', 200, 200))
  await act(async () => pointer('pointerup', 200, 200))
  await act(async () => pointer('pointerdown', 150, 240))
  await act(async () => pointer('pointerup', 150, 240))
  await act(async () => pointer('pointerdown', 100, 100))
  await act(async () => pointer('pointerup', 100, 100))
  await act(async () => key('Enter'))

  // Document stays unchanged, draft overlay is still alive with all 4 anchors, and a validation notice is emitted.
  expect(editor.state.doc.nodes[path.id].network?.edges).toHaveLength(2)
  expect(mount.querySelector('[data-testid="pen-overlay"]')).not.toBeNull()
  expect(mount.querySelectorAll('[data-testid="pen-anchor"]')).toHaveLength(4)
  expect(editor.state.tool).toBe('pen')
  expect(editor.state.message).toContain('描边参数无效')
  expect(editor.state.messagePresentation?.status.key).toBe('operationFailedCanvasRetained')

  // Cmd+Z undoes only the closing edge, preserving the added open point (150, 240), and Enter commits cleanly!
  await act(async () => key('z', { metaKey: true }))
  expect(mount.querySelectorAll('[data-testid="pen-anchor"]')).toHaveLength(4)
  await act(async () => key('Enter'))
  expect(editor.state.doc.nodes[path.id].network?.vertices).toHaveLength(4)
  expect(editor.state.doc.nodes[path.id].network?.edges).toHaveLength(3)
  expect(mount.querySelector('[data-testid="pen-overlay"]')).toBeNull()

  // Case B: Branching a 3rd edge from interior vertex v1 (200, 100) also retains draft & notifies on Enter.
  await act(async () => { editor.select([path.id]); editor.set({ tool: 'pen' }) })
  await act(async () => pointer('pointerdown', 200, 100))
  await act(async () => pointer('pointerup', 200, 100))
  await act(async () => pointer('pointerdown', 260, 60))
  await act(async () => pointer('pointerup', 260, 60))
  await act(async () => key('Enter'))
  expect(editor.state.doc.nodes[path.id].network?.edges).toHaveLength(3)
  expect(mount.querySelector('[data-testid="pen-overlay"]')).not.toBeNull()
  expect(mount.querySelectorAll('[data-testid="pen-anchor"]')).toHaveLength(5)
  expect(editor.state.message).toContain('描边参数无效')
  await act(async () => key('z', { metaKey: true }))
  await act(async () => key('Escape'))

  // Case C: Auto-close on pointerup via Sketch endpoint resume (first='v0', last='v2', click v0 -> closed=true -> finishPen).
  await act(async () => root.unmount())
  editor.dispose()
  root = createRoot(mount)
  const sketchDoc = blank('sketch resume widthProfile')
  const open = node('vector', 100, 100, 100, 100)
  open.fills = []
  open.strokes = [{
    ...stroke('#111827', 6),
    widthProfile: [
      { position: 0, left: 1, right: 1 },
      { position: 1, left: 0, right: 0 },
    ],
  }]
  open.network = openAngleNetwork()
  sketchDoc.nodes[open.id] = open
  sketchDoc.pages[0].children = [open.id]
  await mountWith(sketchDoc, 'sketch')
  await act(async () => { editor.select([open.id]); editor.set({ tool: 'vector' }) })
  // Tap endpoint v2 to arm Sketch pen resume, then click blank to extend, then click v0 to auto-close.
  const v2Anchor = mount.querySelector<SVGRectElement>(`[data-testid="vector-anchor"][data-vertex-id="v2"]`)
  expect(v2Anchor).not.toBeNull()
  if (!v2Anchor) return
  await act(async () => pointer('pointerdown', 200, 200, {}, v2Anchor))
  await act(async () => pointer('pointerup', 200, 200))
  await act(async () => pointer('pointerdown', 140, 240))
  await act(async () => pointer('pointerup', 140, 240))
  await act(async () => pointer('pointerdown', 100, 100))
  await act(async () => pointer('pointerup', 100, 100))
  expect(editor.state.doc.nodes[open.id].network?.edges).toHaveLength(2)
  expect(mount.querySelector('[data-testid="pen-overlay"]')).not.toBeNull()
  expect(mount.querySelectorAll('[data-testid="pen-anchor"]')).toHaveLength(4)
  expect(editor.state.message).toContain('描边参数无效')
})

test('#6570 Defect 3A: pen hit radius and handle drag threshold scale accurately with node world transform', async () => {
  // 10x scaled vector: 50 screen px off v0 at local (-5, 0) is local distance 5 (<= 8), must NOT hit v0!
  const matrix10x: [number, number, number, number, number, number] = [10, 0, 0, 10, 0, 0]
  const net10: Network = {
    fillRule: 'evenodd',
    vertices: [{ id: 'v0', x: 0, y: 0 }, { id: 'v1', x: 20, y: 0 }, { id: 'v2', x: 20, y: 20 }],
    edges: [{ id: 'e0', from: 'v0', to: 'v1' }, { id: 'e1', from: 'v1', to: 'v2' }],
  }
  const draft10 = { network: net10, first: 'v0', last: 'v2', closed: false }
  expect(penHitsNetwork(net10, { x: -5, y: 0 }, PEN_HIT_PX, matrix10x)).toBe(false)
  expect(penAffordance(draft10, { x: -5, y: 0 }, PEN_HIT_PX, false, matrix10x)).toBeNull()
  const click50px = penPointerDown(draft10, { x: -5, y: 0 }, false, PEN_HIT_PX, matrix10x)
  expect(click50px.draft.closed).toBe(false)
  expect(click50px.draft.network.vertices).toHaveLength(4)

  // Clicking 5 screen px away (local -0.5) DOES close onto v0.
  expect(penHitsNetwork(net10, { x: -0.5, y: 0 }, PEN_HIT_PX, matrix10x)).toBe(true)
  expect(penAffordance(draft10, { x: -0.5, y: 0 }, PEN_HIT_PX, false, matrix10x)).toBe('close')
  expect(penPointerDown(draft10, { x: -0.5, y: 0 }, false, PEN_HIT_PX, matrix10x).draft.closed).toBe(true)

  // 0.1x scaled vector: 3 screen px off v0 at local (-30, 0) is local distance 30 (> 8), MUST hit v0!
  const matrix01x: [number, number, number, number, number, number] = [0.1, 0, 0, 0.1, 0, 0]
  const net01: Network = {
    fillRule: 'evenodd',
    vertices: [{ id: 'v0', x: 0, y: 0 }, { id: 'v1', x: 1000, y: 0 }, { id: 'v2', x: 1000, y: 1000 }],
    edges: [{ id: 'e0', from: 'v0', to: 'v1' }, { id: 'e1', from: 'v1', to: 'v2' }],
  }
  const draft01 = { network: net01, first: 'v0', last: 'v2', closed: false }
  expect(penHitsNetwork(net01, { x: -30, y: 0 }, PEN_HIT_PX, matrix01x)).toBe(true)
  expect(penAffordance(draft01, { x: -30, y: 0 }, PEN_HIT_PX, false, matrix01x)).toBe('close')
  expect(penPointerDown(draft01, { x: -30, y: 0 }, false, PEN_HIT_PX, matrix01x).draft.closed).toBe(true)

  // Mounted Canvas test on 10x scaled vector: dragging 5 screen px (local 0.5 <= 2) pulls a Bézier handle,
  // and clicking 50 screen px away from v0 at world (50, 100) does NOT prematurely close onto v0 at (100, 100).
  const doc = blank('scaled pen 10x')
  const scaled = node('vector', 0, 0, 20, 20)
  scaled.fills = []
  scaled.strokes = [stroke('#111827', 1)]
  scaled.transform = [10, 0, 0, 10, 100, 100]
  scaled.network = structuredClone(net10)
  doc.nodes[scaled.id] = scaled
  doc.pages[0].children = [scaled.id]
  await mountWith(doc, 'figma')

  // Verify resumePenAtBlank also respects scale: 50px away from v0 (world 50, 100) is blank; 4px away (96, 100) hits.
  const offered = { session: editor.sessionGeneration, page: editor.state.page, id: scaled.id, network: net10, first: 'v0', last: 'v2', resumeExisting: true }
  editor.set({ tool: 'vector' })
  expect(resumePenAtBlank(offered, editor.state, { x: 50, y: 100 }, 1)).toBe(offered)
  expect(resumePenAtBlank(offered, editor.state, { x: 96, y: 100 }, 1)).toBeNull()

  await act(async () => { editor.select([scaled.id]); editor.set({ tool: 'pen' }) })
  // Click v2 at world (300, 300), then click + drag 5px at world (50, 100) (50px from v0 at 100, 100).
  await act(async () => pointer('pointerdown', 300, 300))
  await act(async () => pointer('pointerup', 300, 300))
  await act(async () => pointer('pointerdown', 50, 100))
  await act(async () => pointer('pointermove', 55, 100))
  await flushFrames()
  await act(async () => pointer('pointerup', 55, 100))
  // Still open (not prematurely closed onto v0!) AND handle was dragged because 5 screen px > 2px threshold.
  expect(mount.querySelector('[data-testid="pen-overlay"]')).not.toBeNull()
  expect(mount.querySelector('[data-testid="pen-handle"]')).not.toBeNull()
})

test('#6570 Defect 3B: singular transform matrix never crashes penPresentation, CanvasVectorAndPenSvg, or pointer handlers', async () => {
  const doc = blank('singular pen')
  const valid = node('vector', 0, 0, 100, 100)
  valid.fills = []
  valid.strokes = [stroke('#111827', 2)]
  valid.network = openAngleNetwork()
  doc.nodes[valid.id] = valid
  doc.pages[0].children = [valid.id]

  const singularDoc = structuredClone(doc)
  singularDoc.nodes[valid.id].transform = [0, 0, 0, 1, 50, 50]

  const penDraft = {
    session: 1,
    page: doc.pages[0].id,
    id: valid.id,
    network: openAngleNetwork(),
    first: 'v0',
    last: 'v2',
  }
  expect(() => penPresentation(penDraft, singularDoc, { x: 60, y: 70 }, true, false, 1)).not.toThrow()
  expect(penPresentation(penDraft, singularDoc, { x: 60, y: 70 }, true, false, 1)).toMatchObject({
    penLocalCursor: null,
    affordance: null,
  })

  await mountWith(doc, 'figma')
  // Directly render CanvasVectorAndPenSvg with singular penMatrix + penShift=true (guards CanvasVectorAndPenSvg:766).
  const svgMount = document.createElement('div')
  document.body.append(svgMount)
  const svgRoot = createRoot(svgMount)
  const singularState = { ...editor.state, doc: singularDoc }
  await act(async () => {
    svgRoot.render(
      <svg>
        <CanvasVectorAndPenSvg
          panMarker={undefined}
          displayView={{ x: 0, y: 0, zoom: 1 }}
          zoom={1}
          exactOverlayMatches={true}
          ownedDrag={null}
          hidePanChrome={false}
          vectorNode={null}
          vectorVertices={undefined}
          vectorDegrees={undefined}
          displayedSnapshotPresent={true}
          dragRef={{ current: null }}
          pencilActive={false}
          uiMode="figma"
          spaceHeldRef={{ current: false }}
          editor={editor}
          state={singularState}
          hostRef={{ current: null }}
          measureAlt={false}
          selectionColor="#0d99ff"
          locale="zh-CN"
          onSetVectorAnchorHover={() => {}}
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
          pen={penDraft}
          affordance={null}
          penLocalCursor={{ x: 10, y: 10 }}
          penShift={true}
          penMatrix={[0, 0, 0, 1, 50, 50]}
          cursor={{ x: 60, y: 70 }}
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
  expect(svgMount.querySelector('[data-testid="pen-overlay"]')).not.toBeNull()
  await act(async () => svgRoot.unmount())
  svgMount.remove()

  // Mounted Canvas with singular matrix injected into runtime doc state handles pen pointerdown/move safely.
  await act(async () => {
    editor.select([valid.id])
    editor.set({ doc: singularDoc, tool: 'pen' })
  })
  expect(resumePenAtBlank(penDraft, { ...editor.state, tool: 'vector' }, { x: 60, y: 70 }, 1)).toBeNull()
  await act(async () => {
    expect(() => {
      pointer('pointerdown', 50, 50)
      pointer('pointermove', 80, 90, { shiftKey: true })
      pointer('pointerup', 80, 90)
    }).not.toThrow()
  })
})

test('#6570 Defect 3C: blur and lostpointercapture finish closed pen paths, and Cmd+Z releases pointer capture', async () => {
  const doc = blank('pen blur capture')
  const existing = node('rectangle', 400, 400, 80, 80)
  existing.fills = [paint('#0d99ff')]
  doc.nodes[existing.id] = existing
  doc.pages[0].children = [existing.id]
  await mountWith(doc, 'figma')

  // 1) window.blur while holding pointerdown on the closing click commits the closed path instead of stranding penRef.
  await act(async () => editor.set({ tool: 'pen' }))
  await act(async () => pointer('pointerdown', 100, 100))
  await act(async () => pointer('pointerup', 100, 100))
  await act(async () => pointer('pointerdown', 200, 100))
  await act(async () => pointer('pointerup', 200, 100))
  await act(async () => pointer('pointerdown', 150, 180))
  await act(async () => pointer('pointerup', 150, 180))
  // Pointerdown on v0 closes the draft and holds capture for a closing handle drag.
  await act(async () => pointer('pointerdown', 100, 100))
  expect(host().hasPointerCapture(7)).toBe(true)
  await act(async () => { dom.window.dispatchEvent(new dom.window.Event('blur')) })
  expect(host().hasPointerCapture(7)).toBe(false)
  expect(mount.querySelector('[data-testid="pen-overlay"]')).toBeNull()
  expect(editor.state.doc.pages[0].children).toHaveLength(2)
  const closedOnBlurId = editor.state.selection[0]
  expect(editor.state.doc.nodes[closedOnBlurId]?.network?.edges).toHaveLength(3)

  // Next canvas click after blur is NOT swallowed by a stale closed penRef.
  await act(async () => editor.set({ tool: 'select' }))
  await act(async () => pointer('pointerdown', 440, 440))
  await act(async () => pointer('pointerup', 440, 440))
  expect(editor.state.selection).toEqual([existing.id])

  // 2) lostpointercapture while holding pointerdown on the closing click also commits the closed path cleanly.
  await act(async () => { editor.select([]); editor.set({ tool: 'pen' }) })
  await act(async () => pointer('pointerdown', 260, 100))
  await act(async () => pointer('pointerup', 260, 100))
  await act(async () => pointer('pointerdown', 340, 100))
  await act(async () => pointer('pointerup', 340, 100))
  await act(async () => pointer('pointerdown', 300, 170))
  await act(async () => pointer('pointerup', 300, 170))
  await act(async () => pointer('pointerdown', 260, 100))
  await act(async () => {
    host().releasePointerCapture(7)
    pointer('lostpointercapture', 260, 100)
  })
  expect(mount.querySelector('[data-testid="pen-overlay"]')).toBeNull()
  expect(editor.state.doc.pages[0].children).toHaveLength(3)

  // 3) Cmd+Z during Pen handle drag releases pointer capture.
  await act(async () => { editor.select([]); editor.set({ tool: 'pen' }) })
  await act(async () => pointer('pointerdown', 50, 300))
  await act(async () => pointer('pointerup', 50, 300))
  await act(async () => pointer('pointerdown', 120, 300))
  await act(async () => pointer('pointermove', 140, 280))
  await flushFrames()
  expect(host().hasPointerCapture(7)).toBe(true)
  await act(async () => key('z', { metaKey: true }))
  expect(host().hasPointerCapture(7)).toBe(false)
  await act(async () => key('Escape'))

  // 4) Cmd+Z during Pencil drag cancels stroke AND releases pointer capture.
  await act(async () => editor.set({ tool: 'pencil' }))
  await act(async () => pointer('pointerdown', 50, 500, {}, host(), 11))
  await act(async () => pointer('pointermove', 120, 520, {}, host(), 11))
  expect(host().hasPointerCapture(11)).toBe(true)
  await act(async () => key('z', { metaKey: true }))
  expect(host().hasPointerCapture(11)).toBe(false)
})
