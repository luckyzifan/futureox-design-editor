// @vitest-environment jsdom
// Mounted Canvas, DevInspector, and stylesheet regressions for #6502 and #6504
// (jsdom + mocked KernelSurface presentation; not packaged Electron GPU acceptance).
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { Canvas } from './Canvas'
import { installCanvasGestureDom } from './canvas-gesture-test-dom'
import { MAX_SKETCH_RADIUS } from './canvas-material-handles'
import { CanvasVectorAndPenSvg } from './CanvasVectorAndPenSvg'
import { DevInspector } from './DevInspector'
import { Editor } from './engine'
import { resetFigmaDevMode, setFigmaDevMode } from './figma-dev-mode'
import { figmaDrawMode, setFigmaDrawMode } from './figma-toolbelt'
import { interfacePreference } from './interface-preference'
import { blank, node, paint, type DesignDocument, type DesignNode } from './model'
import { explicitCurveMode } from './pen-geometry'
import { getPrototypeTab, setPrototypeTab } from './prototype-chrome'
import { shortcutPreference } from './shortcut-preference'

vi.mock('./kernel/Surface', async () => {
  const { useLayoutEffect } = await import('react')
  return {
    KernelSurface(props: import('./kernel/Surface').SurfaceProps) {
      useLayoutEffect(() => {
        props.onPresentation?.({
          ...props,
          epoch: props.presentationEpoch ?? 0,
          pixelRatio: 1,
          managed: false,
          computeBackend: 'cpu',
        })
      }, [props.document, props.pageId, props.view, props.width, props.height, props.presentationEpoch, props.onPresentation])
      return <div data-testid="surface-boundary" />
    },
  }
})

let gestureDom: ReturnType<typeof installCanvasGestureDom>
let root: Root
let mount: HTMLDivElement
let editor: Editor
let errors: unknown[][]

beforeEach(() => {
  gestureDom = installCanvasGestureDom()
  errors = []
  const origError = console.error.bind(console)
  vi.spyOn(console, 'error').mockImplementation((...args) => {
    errors.push(args)
    origError(...args)
  })
  localStorage.clear()
  interfacePreference.reset()
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  shortcutPreference.set('figma-like')
  resetFigmaDevMode()
  setFigmaDrawMode(false)
  setPrototypeTab('design')
  editor = new Editor(blank('Issues 6502 6504'))
  editor.set({ view: { x: 0, y: 0, zoom: 1 }, snap: false, snapPixels: false, pixelGrid: false })
  mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
})

afterEach(async () => {
  await act(async () => root.unmount())
  editor.dispose()
  interfacePreference.reset()
  resetFigmaDevMode()
  setFigmaDrawMode(false)
  setPrototypeTab('design')
  document.body.replaceChildren()
  gestureDom.dom.window.close()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  expect(errors).toEqual([])
})

const canvasHost = (): HTMLElement => {
  const el = mount.querySelector<HTMLElement>('[data-testid="canvas"]')
  if (!el) throw new Error('canvas host not mounted')
  return el
}

function dispatchPointer(
  type: 'pointerdown' | 'pointermove' | 'pointerup',
  x: number,
  y: number,
  target: EventTarget,
  extra: Partial<MouseEventInit> = {},
) {
  const event = new gestureDom.dom.window.MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    button: 0,
    buttons: type === 'pointerup' ? 0 : 1,
    clientX: x,
    clientY: y,
    ...extra,
  })
  Object.defineProperties(event, {
    pointerId: { value: 1 },
    pointerType: { value: 'mouse' },
    isPrimary: { value: true },
  })
  target.dispatchEvent(event)
}

/** Simulate real Chromium/Electron pointer-capture retargeting:
 * pointerdown fires on the SVG handle, setPointerCapture redirects pointerup
 * AND the resulting dblclick to <div data-testid="canvas">. */
async function retargetedDoubleClick(
  handle: Element,
  x: number,
  y: number,
  extra: Partial<MouseEventInit> = {},
) {
  const host = canvasHost()
  await act(async () => {
    dispatchPointer('pointerdown', x, y, handle, extra)
    dispatchPointer('pointerup', x, y, host, extra)
  })
  await act(async () => {
    dispatchPointer('pointerdown', x, y, handle, extra)
    dispatchPointer('pointerup', x, y, host, extra)
    host.dispatchEvent(new gestureDom.dom.window.MouseEvent('dblclick', {
      bubbles: true,
      cancelable: true,
      button: 0,
      clientX: x,
      clientY: y,
      ...extra,
    }))
  })
}

async function mountCanvas(doc: DesignDocument, extraProps: Partial<import('./canvas-props').CanvasProps> = {}) {
  await act(async () => {
    editor.load(doc)
    editor.set({ view: { x: 0, y: 0, zoom: 1 }, snap: false, snapPixels: false, pixelGrid: false })
    root.render(<Canvas editor={editor} {...extraProps} />)
    for (let i = 0; i < 8; i++) await Promise.resolve()
  })
  canvasHost().focus()
}

function makeDoc(nodes: DesignNode[], roots = nodes.map(n => n.id)): DesignDocument {
  const doc = blank('Canvas test')
  doc.schemaVersion = 38
  doc.nodes = Object.fromEntries(nodes.map(n => [n.id, n]))
  doc.pages[0].children = roots
  return doc
}

function cssDeclarations(css: string, selector: string): Record<string, string> {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const match = css.match(new RegExp(`${escaped}\\s*\\{([^}]*)\\}`))
  if (!match) return {}
  const entries: Record<string, string> = {}
  for (const raw of match[1].split(';')) {
    const colon = raw.indexOf(':')
    if (colon < 0) continue
    entries[raw.slice(0, colon).trim()] = raw.slice(colon + 1).trim()
  }
  return entries
}

describe('#6502 setPointerCapture-retargeted handle double-clicks', () => {
  test('custom rotation pivot resets to (0.5, 0.5) on retargeted dblclick at both <=16x and >16x zoom', async () => {
    const rect = node('rectangle', 100, 100, 120, 80)
    await mountCanvas(makeDoc([rect]))
    await act(async () => editor.select([rect.id]))
    await act(async () => editor.setSelectionPivot({ point: { x: 1.5, y: 0.25 }, visible: true }))
    const pivot = mount.querySelector('[data-testid="rotation-origin"]')
    expect(pivot).not.toBeNull()
    if (!pivot) throw new Error('expected rotation-origin')

    // Drag pivot away first, then retargeted double-click resets it to center.
    await act(async () => {
      dispatchPointer('pointerdown', 280, 120, pivot)
      dispatchPointer('pointermove', 340, 140, canvasHost())
      dispatchPointer('pointerup', 340, 140, canvasHost())
    })
    expect(editor.selectionPivot?.point.x).not.toBeCloseTo(0.5, 2)

    await retargetedDoubleClick(pivot, 340, 140)
    expect(editor.selectionPivot).toEqual({ point: { x: 0.5, y: 0.5 }, visible: true })
    expect(editor.state.tool).toBe('select')

    // Repeat at high zoom (> 16x, CanvasHighZoomSelectionChrome).
    await act(async () => {
      editor.set({ view: { x: 0, y: 0, zoom: 24 } })
      editor.setSelectionPivot({ point: { x: 1.25, y: 0.75 }, visible: true })
    })
    const highZoomPivot = mount.querySelector('[data-testid="rotation-origin"]')
    expect(highZoomPivot).not.toBeNull()
    if (!highZoomPivot) throw new Error('expected high-zoom rotation-origin')
    await retargetedDoubleClick(highZoomPivot, 250, 160)
    expect(editor.selectionPivot).toEqual({ point: { x: 0.5, y: 0.5 }, visible: true })

    // Multi-selection rotation pivot also resets on retargeted double-click.
    const rectB = node('rectangle', 260, 100, 100, 80)
    await mountCanvas(makeDoc([rect, rectB]))
    await act(async () => editor.select([rect.id, rectB.id]))
    await act(async () => editor.setSelectionPivot({ point: { x: 1.4, y: 0.2 }, visible: true }))
    const multiPivot = mount.querySelector('[data-testid="rotation-origin"]')
    expect(multiPivot).not.toBeNull()
    if (!multiPivot) throw new Error('expected multi-selection rotation-origin')
    await retargetedDoubleClick(multiPivot, 300, 140)
    expect(editor.selectionPivot).toEqual({ point: { x: 0.5, y: 0.5 }, visible: true })
  })

  test('Figma vector anchor toggles smooth/corner on retargeted dblclick', async () => {
    const rect = node('rectangle', 80, 80, 120, 80)
    await mountCanvas(makeDoc([rect]))
    await act(async () => {
      editor.select([rect.id])
      editor.set({ tool: 'vector', editingVertex: null, editingVertices: [] })
    })
    const anchors = [...mount.querySelectorAll<SVGRectElement>('[data-testid="vector-anchor"]')]
    expect(anchors).toHaveLength(4)
    const first = anchors[0]
    const vertexId = first.getAttribute('data-vertex-id')
    expect(vertexId).toBeTruthy()
    if (!vertexId) throw new Error('missing vertex id')
    expect(first.getAttribute('data-curve-mode')).toBeNull()

    // Retargeted double-click converts corner anchor to smooth mirrored handles.
    await retargetedDoubleClick(first, 80, 80)
    const afterSmooth = editor.state.doc.nodes[rect.id]
    expect(afterSmooth.network).toBeDefined()
    expect(afterSmooth.network && explicitCurveMode(afterSmooth.network, vertexId)).toBe('mirrored')
    const liveAnchor = mount.querySelector<SVGRectElement>(`[data-testid="vector-anchor"][data-vertex-id="${vertexId}"]`)
    expect(liveAnchor?.getAttribute('data-curve-mode')).toBe('mirrored')

    // Second retargeted double-click toggles back to sharp corner.
    if (!liveAnchor) throw new Error('missing live anchor')
    await retargetedDoubleClick(liveAnchor, 80, 80)
    const afterCorner = editor.state.doc.nodes[rect.id]
    expect(afterCorner.network && explicitCurveMode(afterCorner.network, vertexId)).toBe('straight')
  })

  test('Sketch rectangle corner handle toggles max radius (and Cmd/Ctrl single corner) on retargeted dblclick', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
    const rect = node('rectangle', 100, 100, 100, 60)
    rect.radii = [0, 0, 0, 0]
    await mountCanvas(makeDoc([rect]))
    await act(async () => editor.select([rect.id]))

    const handle0 = () => mount.querySelector<SVGCircleElement>('[data-testid="corner-radius-0"]')
    const first = handle0()
    expect(first).not.toBeNull()
    if (!first) throw new Error('expected corner-radius-0')
    const x0 = Number(first.getAttribute('cx'))
    const y0 = Number(first.getAttribute('cy'))

    // Plain retargeted double-click sets all 4 corners to MAX_SKETCH_RADIUS.
    await retargetedDoubleClick(first, x0, y0)
    expect(editor.state.doc.nodes[rect.id].radii).toEqual([
      MAX_SKETCH_RADIUS, MAX_SKETCH_RADIUS, MAX_SKETCH_RADIUS, MAX_SKETCH_RADIUS,
    ])

    // Second retargeted double-click resets all 4 corners back to 0.
    const second = handle0()
    if (!second) throw new Error('expected corner-radius-0 after max')
    await retargetedDoubleClick(second, Number(second.getAttribute('cx')), Number(second.getAttribute('cy')))
    expect(editor.state.doc.nodes[rect.id].radii).toEqual([0, 0, 0, 0])

    // Cmd/Meta + retargeted double-click toggles ONLY corner 0.
    const third = handle0()
    if (!third) throw new Error('expected corner-radius-0 before single-corner toggle')
    await retargetedDoubleClick(third, Number(third.getAttribute('cx')), Number(third.getAttribute('cy')), { metaKey: true })
    expect(editor.state.doc.nodes[rect.id].radii).toEqual([MAX_SKETCH_RADIUS, 0, 0, 0])

    // Multi-selection Sketch corner handle retargeted double-click toggles all selected rectangles.
    const rectA = node('rectangle', 40, 40, 80, 60)
    rectA.radii = [0, 0, 0, 0]
    const rectB = node('rectangle', 180, 40, 80, 60)
    rectB.radii = [0, 0, 0, 0]
    await mountCanvas(makeDoc([rectA, rectB]))
    await act(async () => editor.select([rectA.id, rectB.id]))
    const multiCorner = mount.querySelector<SVGCircleElement>(`[data-testid="corner-radius-0"][data-node-id="${rectA.id}"]`)
    expect(multiCorner).not.toBeNull()
    if (!multiCorner) throw new Error('expected multi-selection corner-radius-0')
    await retargetedDoubleClick(multiCorner, Number(multiCorner.getAttribute('cx')), Number(multiCorner.getAttribute('cy')))
    expect(editor.state.doc.nodes[rectA.id].radii).toEqual([
      MAX_SKETCH_RADIUS, MAX_SKETCH_RADIUS, MAX_SKETCH_RADIUS, MAX_SKETCH_RADIUS,
    ])
    expect(editor.state.doc.nodes[rectB.id].radii).toEqual([
      MAX_SKETCH_RADIUS, MAX_SKETCH_RADIUS, MAX_SKETCH_RADIUS, MAX_SKETCH_RADIUS,
    ])
  })
})

describe('#6504 Dev Mode & Draw Mode prototype isolation and DevInspector unit bar layout', () => {
  function prototypeDoc(): { doc: DesignDocument; home: DesignNode; detail: DesignNode } {
    const home = node('frame', 40, 60, 200, 160)
    home.name = 'Home'
    home.fills = [paint('#ffffff')]
    const detail = node('frame', 340, 60, 200, 160)
    detail.name = 'Detail'
    detail.fills = [paint('#ffffff')]
    const doc = makeDoc([home, detail])
    doc.prototype = {
      startNode: home.id,
      flows: [{ id: 'flow-1', name: 'Flow 1', startNode: home.id }],
      interactions: {
        [home.id]: [{ trigger: 'click', actions: [{ kind: 'navigate', target: detail.id }] }],
      },
    }
    return { doc, home, detail }
  }

  test('Dev Mode hides prototype wires, closes/blocks interaction popover, and ignores Backspace/Delete', async () => {
    const { doc, home } = prototypeDoc()
    setPrototypeTab('prototype')
    await mountCanvas(doc, { onPreviewFlow: () => {} })

    // Baseline in Prototype mode: wire is visible and clickable to open the popover.
    expect(mount.querySelectorAll('[data-testid="prototype-link"]')).toHaveLength(1)
    const hitPath = mount.querySelector('[data-testid="prototype-link"] path[pointer-events="stroke"]')
    expect(hitPath).not.toBeNull()
    if (!hitPath) throw new Error('expected clickable prototype wire path')
    await act(async () => {
      dispatchPointer('pointerdown', 290, 140, hitPath)
    })
    expect(mount.querySelector('[data-testid="prototype-interaction-popover"]')).not.toBeNull()

    // Enter read-only Dev Mode: wires, flow badges, and popover disappear immediately.
    await act(async () => {
      setFigmaDevMode(true)
    })
    expect(canvasHost().getAttribute('data-dev-mode')).toBe('on')
    expect(mount.querySelectorAll('[data-testid="prototype-link"]')).toHaveLength(0)
    expect(mount.querySelector('[data-testid="prototype-interaction-popover"]')).toBeNull()
    expect(mount.querySelector('[data-testid="prototype-flow-badge"]')).toBeNull()

    // Clicking where the wire used to be does NOT open the popover, and Backspace does NOT delete the link.
    await act(async () => {
      dispatchPointer('pointerdown', 290, 140, canvasHost())
      dispatchPointer('pointerup', 290, 140, canvasHost())
      window.dispatchEvent(new gestureDom.dom.window.KeyboardEvent('keydown', { key: 'Backspace', bubbles: true, cancelable: true }))
      window.dispatchEvent(new gestureDom.dom.window.KeyboardEvent('keydown', { key: 'Delete', bubbles: true, cancelable: true }))
    })
    expect(mount.querySelector('[data-testid="prototype-interaction-popover"]')).toBeNull()
    expect(editor.state.doc.prototype?.interactions[home.id]).toHaveLength(1)
  })

  test('CanvasVectorAndPenSvg suppresses clickable prototype wire hit paths when devInspect is true', async () => {
    const { doc, home, detail } = prototypeDoc()
    editor.load(doc)
    const link = {
      id: `${home.id}:0:0`,
      sourceId: home.id,
      targetId: detail.id,
      from: { x: 240, y: 140 },
      to: { x: 340, y: 140 },
      c1: { x: 280, y: 140 },
      c2: { x: 300, y: 140 },
      offPage: false,
    }
    const emptyDragRef = { current: null }
    const emptySpaceRef = { current: false }
    const emptyHostRef = { current: null }
    const emptyCropRef = { current: false }
    await act(async () => {
      root.render(
        <svg>
          <CanvasVectorAndPenSvg
            panMarker={undefined}
            displayView={{ x: 0, y: 0, zoom: 1 }}
            zoom={1}
            exactOverlayMatches
            ownedDrag={null}
            hidePanChrome={false}
            vectorNode={null}
            vectorVertices={undefined}
            vectorDegrees={undefined}
            displayedSnapshotPresent
            dragRef={emptyDragRef}
            pencilActive={false}
            uiMode="figma"
            spaceHeldRef={emptySpaceRef}
            editor={editor}
            state={editor.state}
            hostRef={emptyHostRef}
            measureAlt={false}
            selectionColor="#0d99ff"
            locale="zh-CN"
            onSetVectorAnchorHover={() => {}}
            onEditSketchAnchors={() => {}}
            onStartHandleOrVertex={() => {}}
            activeCropNode={null}
            cropFill={null}
            cropImageTransform={null}
            cropDraggingRef={emptyCropRef}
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
            links={[link]}
            spaceHeld={false}
            devInspect
            figmaPrototype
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
    expect(mount.querySelector('[data-testid="prototype-link"] path[pointer-events="stroke"]')).toBeNull()
  })

  test('Figma Draw mode exits prototype tab and suppresses prototype links, handles, and Flow badges', async () => {
    const { doc, home } = prototypeDoc()
    setPrototypeTab('prototype')
    await mountCanvas(doc, { onPreviewFlow: () => {} })
    await act(async () => editor.select([home.id]))

    expect(mount.querySelectorAll('[data-testid="prototype-link"]')).toHaveLength(1)
    expect(mount.querySelector('[data-testid="prototype-flow-badge"]')).not.toBeNull()

    // Entering Draw mode switches prototype tab back to design and hides overlays.
    await act(async () => {
      setFigmaDrawMode(true)
    })
    expect(figmaDrawMode()).toBe(true)
    expect(getPrototypeTab()).toBe('design')
    expect(mount.querySelectorAll('[data-testid="prototype-link"]')).toHaveLength(0)
    expect(mount.querySelector('[data-testid="prototype-flow-badge"]')).toBeNull()
    expect(mount.querySelector('[data-testid="prototype-handle"]')).toBeNull()

    // Even if prototype tab is forced while Draw mode stays active, canvas keeps prototype chrome hidden.
    await act(async () => {
      setPrototypeTab('prototype')
    })
    expect(mount.querySelectorAll('[data-testid="prototype-link"]')).toHaveLength(0)
    expect(mount.querySelector('[data-testid="prototype-flow-badge"]')).toBeNull()
    expect(mount.querySelector('[data-testid="prototype-handle"]')).toBeNull()
  })

  test('DevInspector .dev-unit-bar retains responsive CSS and usable units/color listboxes (#7194)', async () => {
    const doc = blank('Dev unit bar')
    const box = node('rectangle', 0, 0, 100, 50)
    box.fills = [paint('#111111')]
    doc.nodes[box.id] = box
    doc.pages[0].children = [box.id]
    editor.load(doc)
    editor.select([box.id])

    await act(async () => {
      root.render(
        <DevInspector
          editor={editor}
          document={editor.state.doc}
          page={editor.state.page}
          selection={[box.id]}
          locale="zh-CN"
          syntax="css"
          onSyntaxChange={() => {}}
        />,
      )
    })
    const unitBar = mount.querySelector('.dev-inspector > .dev-unit-bar')
    expect(unitBar).not.toBeNull()
    const labels = [...mount.querySelectorAll('.dev-unit-bar label > span')].map(el => el.textContent)
    expect(labels).toEqual(['单位', '颜色格式'])

    const css = readFileSync(path.resolve(process.cwd(), 'src/chrome-polish.css'), 'utf8')
    expect(cssDeclarations(css, '.dev-inspector > .dev-unit-bar')).toMatchObject({
      display: 'flex',
      'flex-wrap': 'wrap',
      'align-items': 'center',
      padding: '10px 12px',
      'border-bottom': '1px solid var(--workspace-border)',
    })
    expect(cssDeclarations(css, '.dev-inspector .dev-unit-bar label')).toMatchObject({
      display: 'flex',
      flex: '1 1 180px',
      'min-width': '0',
      'max-width': '100%',
    })
    expect(cssDeclarations(css, '.dev-inspector .dev-unit-bar label > span')).toMatchObject({
      flex: '0 1 auto',
      'min-width': '0',
      'white-space': 'nowrap',
    })
    // Keep a selectable minimum instead of restoring the obsolete fixed width.
    const selectDecls = cssDeclarations(css, '.dev-inspector .dev-unit-bar .app-select')
    expect(selectDecls).toMatchObject({ flex: '0 1 112px', width: 'auto', 'min-width': '72px', 'max-width': '100%' })
    expect(cssDeclarations(css, '.dev-inspector .dev-unit-bar .app-select-trigger')).toMatchObject({
      width: '100%',
    })
    // JSDOM verifies the mounted controls and stylesheet contract, not physical flex geometry.
    for (const [id, value, label] of [['dev-unit-select', 'pt', 'pt'], ['dev-color-format', 'rgb', 'RGB']] as const) {
      const trigger = unitBar!.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`)!
      expect(trigger.getAttribute('role')).toBe('combobox')
      await act(async () => trigger.click())
      const menu = () => document.querySelector<HTMLElement>(`[role="listbox"][aria-label="${trigger.getAttribute('aria-label')}"]`)
      const before = menu()?.querySelector('[aria-selected="true"]')?.getAttribute('data-value')
      expect(before).toBeTruthy()
      const opt = menu()!.querySelector<HTMLButtonElement>(`[role="option"][data-value="${value}"]`)!
      await act(async () => opt.click())
      expect(menu()).toBeNull()
      expect(trigger.textContent).toContain(label)
      if (before !== value) {
        await act(async () => trigger.click())
        await act(async () => menu()!.querySelector<HTMLButtonElement>(`[role="option"][data-value="${before}"]`)!.click())
        expect(menu()).toBeNull()
      }
    }
  })
})
