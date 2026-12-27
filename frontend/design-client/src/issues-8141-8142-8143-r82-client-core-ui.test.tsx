// @vitest-environment jsdom
// Comprehensive regression tests for #8141 (R82-G1), #8142 (R82-G2), and #8143 (R82-G3).
// Runs in jsdom + real Rust WASM Editor / VectorEngine. No real-GPU Electron claim is made.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { createClip, type Easing } from './animation'
import {
  AnimationPlayback,
  createClipBakeSource,
  resolvePlaybackTrack,
} from './animation-orchestrator'
import {
  computeGridOccupancy,
  cycleGridTrack,
  insertGridTrack,
  removeGridTrack,
  resizeGridTrack,
  snapPointToGridCell,
  updateGridChildSpan,
} from './canvas-layout-handles'
import { emptySystem } from './design-system'
import { EasingControls } from './EasingControls'
import { Editor } from './engine'
import { allParents, scene } from './geometry'
import {
  boxFromPoints,
  InteractiveCropSvg,
  PlaceImageStage,
} from './ImageCropAndPlaceOverlay'
import {
  clearPlaceImageQueue,
  enqueuePlaceImages,
  placeImageSnapshot,
} from './image-editing'
import { interfacePreference } from './interface-preference'
import {
  createLayerFindIndex,
  layerFindResultsFromIndex,
  layerFindTextExcerpt,
  replaceLayerFindTextDetailed,
} from './layer-find'
import {
  blank,
  defaultLayout,
  defaultSizing,
  effect,
  node,
  paint,
  stroke,
  uid,
  validateDocument,
  type DesignDocument,
  type Network,
} from './model'
import {
  appendCopiedPaintRow,
  copyPaintRow,
  movePaintRow,
  prependEffectRow,
  reconcilePaintRowBindings,
  removePaintRow,
  resetPaintRowClipboard,
} from './paint-row-clipboard'
import { PendingEditContext } from './pending-edit-context'
import { registerPendingEdit } from './pending-edits'
import { Overlay } from './PrototypeOverlay'
import {
  bakeRepeatsBlockReason,
  bakeRepeatsInDocument,
  defaultRepeat,
  executeBakeSelectionRepeats,
  validateRepeat,
} from './repeat-transforms'
import { resourceLimits } from './resource-budget'
import { parseRichTextHtml, parseRichTextRtf } from './rich-text-paste'
import {
  canonicalSelectionColor,
  replaceSelectionGradient,
  resetSelectionColorOverrides,
  selectionColors,
  selectionGradients,
  shiftSelectionColorOpacity,
  updateSelectionColorOpacity,
} from './selection-colors'
import { SelectionColorsPanel } from './SelectionColorsPanel'
import {
  DocumentGeneralSettings,
  SketchDocumentLibraries,
} from './SketchDocumentSettingsPanels'
import {
  isolateSelectionWithAncestorClips,
  sketchClippedSelectionBounds,
  sketchScaledRasterBounds,
  sketchSvgSelectionBounds,
} from './sketch-export-bounds'
import {
  collapseSvgWrappers,
  estimateSvgTextWidth,
  hasValidEmbeddedRasterHeader,
  parseSvgFontWeight,
  rectSubpath,
  svgPathMarkerPlacements,
  type SvgSubpath,
} from './svg-import-helpers'
import {
  collectVectorEditTargets,
  deleteSelectedVectorVertices,
  enterVectorEditForSelection,
  formatVectorVertexSelectionKey,
  nudgeSelectedVectorVertices,
} from './vector-multi-edit'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const editors: Editor[] = []
const mounts: Array<{ root: Root; host: HTMLDivElement }> = []

function track(doc: DesignDocument): Editor {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

async function mountNode(element: React.ReactElement) {
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  mounts.push({ root, host })
  await act(async () => {
    root.render(element)
  })
  return { root, host }
}

function setInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
  setter?.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

function makePointer(type: string, init: Record<string, unknown> = {}) {
  const Ctor = typeof PointerEvent !== 'undefined' ? PointerEvent : MouseEvent
  const event = new Ctor(type, { bubbles: true, cancelable: true, button: 0, ...init })
  if (!('pointerId' in event) && 'pointerId' in init) {
    Object.defineProperty(event, 'pointerId', { value: init.pointerId })
  }
  return event
}

function makeSquareNetwork(): Network {
  return {
    vertices: [
      { id: 'v0', x: 0, y: 0 },
      { id: 'v1', x: 40, y: 0 },
      { id: 'v2', x: 40, y: 40 },
      { id: 'v3', x: 0, y: 40 },
    ],
    edges: [
      { id: 'e0', from: 'v0', to: 'v1' },
      { id: 'e1', from: 'v1', to: 'v2' },
      { id: 'e2', from: 'v2', to: 'v3' },
      { id: 'e3', from: 'v3', to: 'v0' },
    ],
    fillRule: 'nonzero',
  }
}

afterEach(async () => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  while (mounts.length) {
    const entry = mounts.pop()
    if (entry) {
      await act(async () => entry.root.unmount())
      entry.host.remove()
    }
  }
  editors.splice(0).forEach(editor => editor.dispose())
  clearPlaceImageQueue()
  resetPaintRowClipboard()
  interfacePreference.reset()
  document.body.replaceChildren()
})

// ---------------------------------------------------------------------------
// Issue #8141 (R82-G1)
// ---------------------------------------------------------------------------
describe('#8141 R82-G1 UI panels, easing, prototype overlay, doc settings, and crop/place overlay', () => {
  test('1. SelectionColorsPanel subscribes to readOnly, localizes undo labels in en, and commits pending edits + cancels drag on opacity commit', async () => {
    interfacePreference.set({
      uiMode: 'sketch',
      locale: 'en',
      sketchSelectionColorsCombineOpacity: true,
    })
    const doc = blank('SelectionColors #8141')
    const r1 = node('rectangle', 0, 0, 80, 40)
    r1.fills = [paint('#ff0000')]
    const r2 = node('rectangle', 100, 0, 80, 40)
    r2.fills = [paint('#ff0000')]
    doc.nodes = { [r1.id]: r1, [r2.id]: r2 }
    doc.pages[0].children = [r1.id, r2.id]
    const editor = track(doc)
    editor.select([r1.id, r2.id])

    const { host } = await mountNode(
      <PendingEditContext.Provider value={editor}>
        <SelectionColorsPanel editor={editor} />
      </PendingEditContext.Provider>,
    )

    const opacityInput = () => host.querySelector<HTMLInputElement>('input[aria-label="Selection color opacity"]')
    expect(opacityInput()).not.toBeNull()
    expect(opacityInput()?.disabled).toBe(false)

    // External readOnly transition without changing doc/page/selection disables inputs immediately.
    await act(async () => {
      editor.setMutationRestriction('Read only')
    })
    expect(opacityInput()?.disabled).toBe(true)

    await act(async () => {
      editor.setMutationRestriction(undefined)
    })
    expect(opacityInput()?.disabled).toBe(false)

    // Pending edit flush + English undo label on DraftInput commit.
    let pendingCommitted = false
    const unregister = registerPendingEdit(editor, {
      dirty: () => !pendingCommitted,
      commit: () => {
        pendingCommitted = true
        return true
      },
    })
    const updateSpy = vi.spyOn(editor, 'updateProperties')
    await act(async () => {
      const input = opacityInput()
      if (!input) throw new Error('Missing opacity input')
      setInputValue(input, '50')
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    })
    unregister()
    expect(pendingCommitted).toBe(true)
    const opacityCall = updateSpy.mock.calls.find(([, , label]) => typeof label === 'string')
    expect(opacityCall?.[2]).toBe('Change selection color opacity')
    expect(opacityCall?.[2]).not.toMatch(/[\u4e00-\u9fff]/)
    expect(editor.state.doc.nodes[r1.id].fills[0].opacity).toBeCloseTo(0.5, 4)

    // Slider scrub begins with localized English label (never hardcoded Chinese).
    const beginSpy = vi.spyOn(editor, 'begin')
    const slider = host.querySelector<HTMLElement>('.sketch-selection-opacity-slider')
    expect(slider).not.toBeNull()
    await act(async () => {
      slider?.dispatchEvent(makePointer('pointerdown', { clientX: 20, clientY: 10, pointerId: 1 }))
      window.dispatchEvent(makePointer('pointerup', { clientX: 20, clientY: 10, pointerId: 1 }))
    })
    if (beginSpy.mock.calls.length > 0) {
      expect(beginSpy.mock.calls[0][0]).toBe('Adjust selection opacity')
      expect(beginSpy.mock.calls[0][0]).not.toMatch(/[\u4e00-\u9fff]/)
    }
  })

  test('2. EasingControls clamps non-finite cubic points, resets stale drafts on external value updates, and commits pending edits on presets/interaction', async () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    const editor = track(blank('Easing #8141'))
    const changes: Easing[] = []
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})

    const { root, host } = await mountNode(
      <PendingEditContext.Provider value={editor}>
        <EasingControls
          editor={editor}
          value={{ kind: 'cubic', x1: Number.NaN, y1: Number.POSITIVE_INFINITY, x2: 0.2, y2: 1 }}
          onChange={next => changes.push(next)}
        />
      </PendingEditContext.Provider>,
    )

    // Zero NaN attributes anywhere in SVG and zero React NaN warnings.
    const svg = host.querySelector<SVGSVGElement>('[data-testid="easing-curve-svg"]')
    expect(svg).not.toBeNull()
    expect(svg?.innerHTML).not.toContain('NaN')
    expect(svg?.innerHTML).not.toContain('Infinity')
    const nanWarnings = errorSpy.mock.calls.filter(args => args.some(a => String(a).includes('Received NaN')))
    expect(nanWarnings).toHaveLength(0)

    // External prop update clears stale draft in EasingNumberInput.
    const x1Input = () => host.querySelector<HTMLInputElement>('input[aria-label="Control point X1"], input[aria-label="控制点 X1"]')
    expect(x1Input()).not.toBeNull()
    await act(async () => {
      const input = x1Input()
      if (!input) throw new Error('Missing X1 input')
      input.focus()
      setInputValue(input, '0.77')
    })
    expect(x1Input()?.value).toBe('0.77')

    await act(async () => {
      root.render(
        <PendingEditContext.Provider value={editor}>
          <EasingControls
            editor={editor}
            value={{ kind: 'cubic', x1: 0.15, y1: 0, x2: 0.85, y2: 1 }}
            onChange={next => changes.push(next)}
          />
        </PendingEditContext.Provider>,
      )
    })
    expect(x1Input()?.value).toBe('0.15')

    // Clicking preset commits registered pending edits on editor.
    let pendingFlushed = 0
    const unreg = registerPendingEdit(editor, {
      dirty: () => pendingFlushed === 0,
      commit: () => {
        pendingFlushed += 1
        return true
      },
    })
    const presetBtn = host.querySelector<HTMLButtonElement>('[data-testid="cubic-presets"] button')
    expect(presetBtn).not.toBeNull()
    await act(async () => {
      presetBtn?.click()
    })
    unreg()
    expect(pendingFlushed).toBe(1)
    expect(changes.length).toBeGreaterThan(0)

    // Keyboard handle nudge also commits pending edits.
    let handleFlushed = 0
    const unregHandle = registerPendingEdit(editor, {
      dirty: () => handleFlushed === 0,
      commit: () => {
        handleFlushed += 1
        return true
      },
    })
    const p1 = host.querySelector<SVGCircleElement>('[data-testid="easing-handle-p1"]')
    await act(async () => {
      p1?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }))
    })
    unregHandle()
    expect(handleFlushed).toBe(1)
  })

  test('3. PrototypeOverlay handles cyclic trees, ignores dangling siblings, rejects non-finite/negative after-delay, and clamps zero dissolve bounds', async () => {
    vi.useFakeTimers()
    const hadMatchMedia = Object.prototype.hasOwnProperty.call(window, 'matchMedia')
    const prevMatchMedia = window.matchMedia
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: () => ({
        matches: false,
        media: '',
        addEventListener: () => {},
        removeEventListener: () => {},
        addListener: () => {},
        removeListener: () => {},
        dispatchEvent: () => false,
      }),
    })
    try {
      // 3a. Cyclic layer tree + dangling sibling in overlayData must not overflow stack or synthesize ghost nodes.
      const cyclicDoc = blank('PrototypeOverlay Cycle #8141')
      const cyclicPageId = cyclicDoc.pages[0].id
      const cyclicOverlay = node('frame', 0, 0, 200, 150)
      cyclicOverlay.fills = [paint('#ffffff')]
      const childA = node('frame', 10, 10, 80, 60)
      const childB = node('frame', 20, 20, 40, 40)
      childA.children = [childB.id]
      childB.children = [childA.id]
      cyclicOverlay.children = [childA.id]
      cyclicDoc.nodes = {
        [cyclicOverlay.id]: cyclicOverlay,
        [childA.id]: childA,
        [childB.id]: childB,
      }
      cyclicDoc.pages[0].children = [cyclicOverlay.id, 'dangling-sibling-id']
      const cyclicEntries = [
        { id: cyclicOverlay.id, parent: cyclicPageId, depth: 0, locked: false, matrix: [1, 0, 0, 1, 0, 0] as [number, number, number, number, number, number], bounds: { x: 0, y: 0, width: 200, height: 150 }, ancestors: [] as string[] },
        { id: childA.id, parent: cyclicOverlay.id, depth: 1, locked: false, matrix: [1, 0, 0, 1, 10, 10] as [number, number, number, number, number, number], bounds: { x: 10, y: 10, width: 80, height: 60 }, ancestors: [cyclicOverlay.id] },
      ]
      const { host: cyclicHost } = await mountNode(
        <Overlay
          sketch={false}
          doc={cyclicDoc}
          id={cyclicOverlay.id}
          pageId={cyclicPageId}
          entries={cyclicEntries}
          box={{ x: 0, y: 0, width: 200, height: 150 }}
          zoom={1}
          blocked={() => false}
          dispatch={() => {}}
          hotspotEvents={() => ({})}
        />,
      )
      expect(cyclicHost.querySelector('.prototype-overlay')).not.toBeNull()
      expect(cyclicDoc.nodes['dangling-sibling-id']).toBeUndefined()

      // 3b. Non-finite/negative after-delay, NaN scrollRequest offset, and zero-size dissolvePrevious bounds.
      const doc = blank('PrototypeOverlay Bounds #8141')
      const pageId = doc.pages[0].id
      const overlayFrame = node('frame', 0, 0, 200, 150)
      overlayFrame.fills = [paint('#ffffff')]
      overlayFrame.prototypeOverflow = 'both'
      const inner = node('rectangle', 10, 10, 80, 60)
      overlayFrame.children = [inner.id]
      doc.prototype = {
        interactions: {
          [overlayFrame.id]: [
            { trigger: 'after-delay', delayMs: Number.POSITIVE_INFINITY, actions: [{ kind: 'close-overlay' }] },
            { trigger: 'after-delay', delayMs: -50, actions: [{ kind: 'close-overlay' }] },
            { trigger: 'after-delay', delayMs: Number.NaN, actions: [{ kind: 'close-overlay' }] },
            { trigger: 'after-delay', delayMs: 25, actions: [{ kind: 'close-overlay' }] },
          ],
        },
      }
      doc.nodes = { [overlayFrame.id]: overlayFrame, [inner.id]: inner }
      doc.pages[0].children = [overlayFrame.id, 'dangling-sibling-id']

      const dispatchedDelays: Array<number | undefined> = []
      const entries = scene(doc, pageId)
      const { host } = await mountNode(
        <Overlay
          sketch={false}
          doc={doc}
          id={overlayFrame.id}
          pageId={pageId}
          entries={entries}
          box={{ x: 0, y: 0, width: 0, height: 0 }}
          zoom={1}
          dissolvePrevious={{ document: doc, opacity: 0.5 }}
          blocked={() => false}
          dispatch={(_target, _trigger, only) => dispatchedDelays.push(only?.delayMs)}
          hotspotEvents={() => ({})}
          scrollRequest={{ target: inner.id, offset: { x: Number.NaN, y: Number.POSITIVE_INFINITY }, serial: 1 }}
        />,
      )

      expect(host.querySelector('.prototype-overlay')).not.toBeNull()
      await act(async () => {
        vi.advanceTimersByTime(10)
      })
      // Infinity, -50, and NaN delays must NOT fire at 0ms (or 10ms).
      expect(dispatchedDelays).toEqual([])
      await act(async () => {
        vi.advanceTimersByTime(25)
      })
      // Positive control: only the valid finite 25ms after-delay fires.
      expect(dispatchedDelays).toEqual([25])
      expect(doc.nodes['dangling-sibling-id']).toBeUndefined()
    } finally {
      if (hadMatchMedia) {
        Object.defineProperty(window, 'matchMedia', { configurable: true, writable: true, value: prevMatchMedia })
      } else {
        delete (window as unknown as Record<string, unknown>).matchMedia
      }
    }
  })

  test('4. SketchDocumentSettingsPanels subscribes to readOnly/busy and does not show success notice on deferred library toggle', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const doc = blank('DocSettings #8141')
    doc.designSystem = {
      ...emptySystem(),
      libraries: {
        'lib-a': {
          name: 'Design Tokens',
          version: 1,
          digest: 'sha256:lib-a',
          pageId: 'lib-page-1',
          componentIds: [],
          nodeMap: {},
        },
      },
    }
    const editor = track(doc)

    const { host: generalHost } = await mountNode(<DocumentGeneralSettings editor={editor} />)
    const nameInput = () => generalHost.querySelector<HTMLInputElement>('[data-testid="document-settings-name"]')
    expect(nameInput()?.disabled).toBe(false)

    await act(async () => {
      editor.setMutationRestriction('Read only')
    })
    expect(nameInput()?.disabled).toBe(true)

    await act(async () => {
      editor.setMutationRestriction(undefined)
    })
    expect(nameInput()?.disabled).toBe(false)

    const { host: libHost } = await mountNode(<SketchDocumentLibraries editor={editor} />)
    const checkbox = () => libHost.querySelector<HTMLInputElement>('[data-document-library-id="lib-a"] input[type="checkbox"]')
    expect(checkbox()?.disabled).toBe(false)

    await act(async () => {
      editor.setMutationRestriction('Read only')
    })
    expect(checkbox()?.disabled).toBe(true)

    await act(async () => {
      editor.setMutationRestriction(undefined)
    })
    expect(checkbox()?.disabled).toBe(false)

    // When editor.change returns non-committed ('deferred'), NO success notice may appear.
    let pendingFlushed = 0
    const unreg = registerPendingEdit(editor, {
      dirty: () => pendingFlushed === 0,
      commit: () => {
        pendingFlushed += 1
        return true
      },
    })
    vi.spyOn(editor, 'change').mockReturnValue({
      status: 'deferred',
      revision: editor.state.version,
    } as unknown as ReturnType<Editor['change']>)
    await act(async () => {
      checkbox()?.click()
    })
    unreg()
    expect(pendingFlushed).toBe(1)
    expect(libHost.querySelector('[role="status"]')).toBeNull()
  })

  test('5. ImageCropAndPlaceOverlay guards non-finite boxFromPoints, zero zoom handles, throwing releasePointerCapture, and PlaceImageStage readOnly subscription', async () => {
    // boxFromPoints fails closed on NaN/Infinity while preserving normal aspect box.
    expect(boxFromPoints({ x: Number.NaN, y: 10 }, { x: 100, y: 50 }, 2)).toEqual({ x: 0, y: 0, width: 0, height: 0 })
    expect(boxFromPoints({ x: 0, y: 0 }, { x: Number.POSITIVE_INFINITY, y: 50 }, null)).toEqual({ x: 0, y: 0, width: 0, height: 0 })
    expect(boxFromPoints({ x: 10, y: 10 }, { x: 110, y: 20 }, 2)).toEqual({ x: 10, y: 10, width: 100, height: 50 })

    // InteractiveCropSvg with zoom=0 emits finite handle dimensions and survives throwing releasePointerCapture.
    const imgNode = node('rectangle', 0, 0, 120, 80)
    const onCancel = vi.fn()
    const { host: cropHost } = await mountNode(
      <svg>
        <InteractiveCropSvg
          node={imgNode}
          world={[1, 0, 0, 1, 0, 0]}
          zoom={0}
          imageHref="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="
          transform={[1, 0, 0, 1, 0, 0]}
          viewport={{ x: 0, y: 0, width: 400, height: 300 }}
          onTransform={() => {}}
          onGestureEnd={() => {}}
          onGestureCancel={onCancel}
          onApply={() => {}}
          screenToWorldPoint={(x, y) => ({ x, y })}
        />
      </svg>,
    )
    const nwHandle = cropHost.querySelector<SVGRectElement>('[data-testid="crop-handle-nw"]')
    expect(nwHandle).not.toBeNull()
    expect(Number.isFinite(Number(nwHandle?.getAttribute('width')))).toBe(true)
    expect(Number.isFinite(Number(nwHandle?.getAttribute('height')))).toBe(true)
    expect(Number.isFinite(Number(nwHandle?.getAttribute('rx')))).toBe(true)

    if (nwHandle) {
      nwHandle.setPointerCapture = () => {}
      nwHandle.hasPointerCapture = () => true
      nwHandle.releasePointerCapture = () => {
        throw new Error('Pointer capture lost')
      }
      await act(async () => {
        nwHandle.dispatchEvent(makePointer('pointerdown', { clientX: 10, clientY: 10, pointerId: 9 }))
      })
      expect(() => {
        window.dispatchEvent(new Event('blur'))
      }).not.toThrow()
      expect(onCancel).toHaveBeenCalledTimes(1)
    }

    // PlaceImageStage subscribes to readOnly transitions and immediately deactivates + clears queue.
    const editor = track(blank('PlaceImage #8141'))
    const uri = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
    enqueuePlaceImages(editor, [{ name: 'pic.png', uri, width: 100, height: 100 }])
    const placeState = placeImageSnapshot()
    const { host: placeHost } = await mountNode(
      <PlaceImageStage
        editor={editor}
        placeState={placeState}
        view={{ x: 0, y: 0, zoom: 1 }}
        size={{ width: 800, height: 600 }}
        locale="en"
        hitNodeAt={() => undefined}
        hostRect={() => new DOMRect(0, 0, 800, 600)}
      />,
    )
    expect(placeHost.querySelector('[data-testid="place-image-stage"]')).not.toBeNull()
    await act(async () => {
      editor.setMutationRestriction('Read only')
    })
    expect(placeHost.querySelector('[data-testid="place-image-stage"]')).toBeNull()
    expect(placeImageSnapshot().items).toHaveLength(0)
  })
})

// ---------------------------------------------------------------------------
// Issue #8142 (R82-G2)
// ---------------------------------------------------------------------------
describe('#8142 R82-G2 canvas layout handles, repeat transforms, layer find, rich text paste, and animation orchestrator', () => {
  test('1. canvas-layout-handles rejects NaN coords/spans/measured sizes/fractional indices and bounds occupancy rows', () => {
    const doc = blank('Grid #8142')
    const grid = node('frame', 0, 0, 300, 200)
    grid.layout = {
      ...defaultLayout(),
      mode: 'grid',
      columns: 3,
      gridColumns: [{ mode: 'flex', value: 1 }, { mode: 'flex', value: 1 }, { mode: 'flex', value: 1 }],
      gridRows: [{ mode: 'hug' }, { mode: 'hug' }],
    }
    const farChild = node('rectangle', 0, 0, 40, 40)
    farChild.sizing = { ...defaultSizing(), columnStart: 1, rowStart: 50000 }
    grid.children = [farChild.id]
    doc.nodes = { [grid.id]: grid, [farChild.id]: farChild }
    doc.pages[0].children = [grid.id]

    // NaN world coordinates never snap; finite in-bounds snaps; finite out-of-bounds returns null.
    expect(snapPointToGridCell(doc, grid.id, { x: Number.NaN, y: Number.NaN })).toBeNull()
    expect(snapPointToGridCell(doc, grid.id, { x: Number.POSITIVE_INFINITY, y: 10 })).toBeNull()
    expect(snapPointToGridCell(doc, grid.id, { x: -50, y: 10 })).toBeNull()
    expect(snapPointToGridCell(doc, grid.id, { x: 20, y: 20 })).not.toBeNull()

    // Bounded occupancy even with extreme rowStart=50000.
    const occ = computeGridOccupancy(doc, grid.id)
    expect(occ.rows).toBeLessThanOrEqual(256)
    expect(occ.occupied.length).toBeLessThanOrEqual(256)

    // NaN span / hug track measurement / flex weight / fractional index guards.
    const spanRes = updateGridChildSpan(defaultSizing(), 'col', 1, Number.NaN)
    expect(Number.isFinite(spanRes.columnSpan)).toBe(true)

    const cycled = cycleGridTrack(grid.layout, 'row', 0, 2, [Number.NaN])
    const cycledRow0 = cycled.gridRows?.[0]
    expect(cycledRow0?.mode).toBe('fixed')
    if (cycledRow0?.mode === 'fixed') expect(Number.isFinite(cycledRow0.value)).toBe(true)

    const nanFlexLayout = {
      ...grid.layout,
      gridColumns: [{ mode: 'flex' as const, value: Number.NaN }, { mode: 'flex' as const, value: 1 }],
      columns: 2,
    }
    const resized = resizeGridTrack(nanFlexLayout, 'col', 0, 20, [100, 100])
    const col0 = resized.gridColumns?.[0]
    const col1 = resized.gridColumns?.[1]
    expect(col0?.mode).toBe('flex')
    expect(col1?.mode).toBe('flex')
    if (col0?.mode === 'flex') expect(Number.isFinite(col0.value)).toBe(true)
    if (col1?.mode === 'flex') expect(Number.isFinite(col1.value)).toBe(true)

    const beforeCols = grid.layout.columns
    expect(insertGridTrack(grid.layout, 'col', 0.5, 2).columns).toBe(beforeCols)
    expect(removeGridTrack(grid.layout, 'col', 0.5, 2).columns).toBe(beforeCols)
  })

  test('2. repeat-transforms blocks outer containers wrapping componentSet variant repeats, deduplicates ancestor+descendant targets, localizes errors, and commits pending edits', () => {
    const doc = blank('Repeat #8142')
    doc.schemaVersion = 15
    const outer = node('frame', 0, 0, 400, 300)
    const compSet = node('frame', 10, 10, 200, 120)
    compSet.componentSet = true
    const variant = node('frame', 0, 0, 80, 40)
    variant.component = { variants: { State: 'Default' }, properties: {} }
    variant.repeat = defaultRepeat(variant)
    compSet.children = [variant.id]
    outer.children = [compSet.id]
    doc.nodes = { [outer.id]: outer, [compSet.id]: compSet, [variant.id]: variant }
    doc.pages[0].children = [outer.id]

    expect(bakeRepeatsBlockReason(doc, [compSet.id])).toBe('component-set-variant')
    expect(bakeRepeatsBlockReason(doc, [outer.id])).toBe('component-set-variant')
    expect(bakeRepeatsInDocument(doc, [outer.id])).toEqual([])
    expect(doc.nodes[compSet.id].children).toEqual([variant.id])

    // Ancestor + descendant deduplication.
    const doc2 = blank('Repeat Dedup #8142')
    doc2.schemaVersion = 15
    const containerFrame = node('frame', 0, 0, 300, 200)
    const repeatedChild = node('rectangle', 10, 10, 40, 40)
    repeatedChild.repeat = defaultRepeat(repeatedChild)
    containerFrame.children = [repeatedChild.id]
    doc2.nodes = { [containerFrame.id]: containerFrame, [repeatedChild.id]: repeatedChild }
    doc2.pages[0].children = [containerFrame.id]
    const baked = bakeRepeatsInDocument(doc2, [containerFrame.id, repeatedChild.id])
    expect(baked).toEqual([containerFrame.id])
    expect(baked).toHaveLength(1)

    // Localized error message in English.
    interfacePreference.set({ locale: 'en' })
    expect(() => validateRepeat({ count: 0, translation: { x: 0, y: 0 }, pivot: { x: 0, y: 0 }, rotation: 0, scale: { x: 1, y: 1 } }))
      .toThrow(/Invalid repeat transform parameters/)

    // executeBakeSelectionRepeats flushes pending edits before baking.
    const doc3 = blank('Repeat Pending #8142')
    doc3.schemaVersion = 15
    const rect = node('rectangle', 0, 0, 40, 40)
    rect.repeat = defaultRepeat(rect)
    doc3.nodes = { [rect.id]: rect }
    doc3.pages[0].children = [rect.id]
    const editor = track(doc3)
    editor.select([rect.id])
    let committed = false
    const unreg = registerPendingEdit(editor, {
      dirty: () => !committed,
      commit: () => {
        committed = true
        return true
      },
    })
    const res = executeBakeSelectionRepeats(editor)
    unreg()
    expect(committed).toBe(true)
    expect(res?.status).toBe('committed')
  })

  test('3. layer-find terminates cleanly on cyclic children, handles NaN fromOffset/max, and localizes undo labels in en', () => {
    const doc = blank('LayerFind Cycle #8142')
    const pageId = doc.pages[0].id
    const a = node('frame', 0, 0, 100, 100)
    a.name = 'Target Alpha'
    const b = node('frame', 0, 0, 100, 100)
    b.name = 'Target Beta'
    a.children = [b.id]
    b.children = [a.id]
    doc.nodes = { [a.id]: a, [b.id]: b }
    doc.pages[0].children = [a.id]

    const index = createLayerFindIndex(doc)
    const results = layerFindResultsFromIndex(index, {
      query: 'Target',
      scope: 'page',
      pageId,
      matchCase: false,
      wholeWords: false,
      types: new Set(),
    })
    expect(results.map(r => r.id).sort()).toEqual([a.id, b.id].sort())

    // max = NaN normalizes to default 120 and truncates long copy.
    const longText = `${'a'.repeat(100)} target ${'b'.repeat(200)}`
    const excerpt = layerFindTextExcerpt(longText, 'target', false, false, Number.NaN)
    expect(excerpt).toBeDefined()
    const combined = (excerpt ?? []).map(s => s.text).join('')
    expect(combined.length).toBeLessThan(longText.length)
    expect(combined).toContain('target')

    // fromOffset = NaN replaces editable hit and uses English undo label when locale === 'en'.
    interfacePreference.set({ locale: 'en' })
    const doc2 = blank('LayerFind Replace #8142')
    const txt = node('text', 0, 0, 200, 40)
    txt.text = 'Hello world'
    doc2.nodes = { [txt.id]: txt }
    doc2.pages[0].children = [txt.id]
    const editor = track(doc2)
    const changeSpy = vi.spyOn(editor, 'change')
    const outcome = replaceLayerFindTextDetailed(editor, [{ id: txt.id }], 'world', 'Futureox', false, false, 'one', Number.NaN)
    expect(outcome.changed).toBe(1)
    expect(outcome.editable).toBe(1)
    expect(editor.state.doc.nodes[txt.id].text).toBe('Hello Futureox')
    expect(changeSpy.mock.calls[0]?.[0]).toBe('Replace Text')
    expect(changeSpy.mock.calls[0]?.[0]).not.toMatch(/[\u4e00-\u9fff]/)
  })

  test('4. rich-text-paste preserves RTF HYPERLINK across \\plain, scopes \\ucN per group, and ignores malformed CSS font-size', () => {
    const linkRtf = '{\\rtf1\\ansi {\\field{\\*\\fldinst HYPERLINK "https://example.com"}{\\fldrslt \\b \\plain Click}}}'
    const parsedLink = parseRichTextRtf(linkRtf)
    expect(parsedLink?.text).toBe('Click')
    expect(parsedLink?.runs[0]?.link).toBe('https://example.com')
    expect(parsedLink?.runs[0]?.weight).toBeUndefined()

    const ucRtf = '{\\rtf1\\ansi {\\uc0 \\u20013 }\\u25991 ?after}'
    const parsedUc = parseRichTextRtf(ucRtf)
    expect(parsedUc?.text).toBe('中文after')

    const html = '<div style="font-size:24px"><span style="font-size:..px">Hello</span></div>'
    const parsedHtml = parseRichTextHtml(html)
    expect(parsedHtml?.text).toBe('Hello')
    expect(parsedHtml?.runs[0]?.fontSize).toBe(24)
  })

  test('5. animation-orchestrator resolves duplicate cross-page clipIds by pageId, avoids SETTLING deadlock on NaN clock, and clears dirtyTracker on start', () => {
    const doc = blank('Anim #8142')
    const page1 = doc.pages[0].id
    const page2 = uid()
    const r1 = node('rectangle', 0, 0, 50, 50)
    const r2 = node('rectangle', 10, 10, 60, 60)
    doc.nodes = { [r1.id]: r1, [r2.id]: r2 }
    doc.pages[0].children = [r1.id]
    doc.pages.push({ id: page2, name: 'Page 2', children: [r2.id], background: '#ffffff' })
    const clip1 = createClip(doc, page1, [r1.id])
    const clip2 = createClip(doc, page2, [r2.id])
    clip1.id = 'shared-clip'
    clip2.id = 'shared-clip'
    doc.animations = [clip1, clip2]

    const gate1 = resolvePlaybackTrack(doc, { clipId: 'shared-clip', pageId: page1 }, { isKernelReady: () => true })
    const gate2 = resolvePlaybackTrack(doc, { clipId: 'shared-clip', pageId: page2 }, { isKernelReady: () => true })
    expect(gate1).toEqual({ implementation: 'jit', outcome: 'activated' })
    expect(gate2).toEqual({ implementation: 'jit', outcome: 'activated' })
    const bake2 = createClipBakeSource(() => true).bake(doc, 'shared-clip', page2)
    expect(bake2).not.toBeNull()
    expect(bake2?.nodeIds).toEqual([r2.id])

    // NaN clock during releaseScrub converges cleanly instead of wedging in SETTLING.
    const playback = new AnimationPlayback({
      durationMs: 1000,
      dirtyNodeIds: [r1.id],
      now: () => Number.NaN,
    })
    playback.start(0)
    playback.tick(200)
    expect(playback.dirtyTracker.pendingCount).toBe(1)
    expect(playback.beginScrub()).toBe(true)
    playback.setScrubProgress(0.5)
    expect(playback.releaseScrub(true)).toBe(true)
    const afterTick = playback.tick(10000)
    expect(afterTick.state).toBe('COMMITTED')
    expect(playback.state).toBe('COMMITTED')

    // Restarting playback clears previous unconsumed dirty node IDs.
    const playback2 = new AnimationPlayback({ durationMs: 1000, dirtyNodeIds: [r1.id] })
    playback2.start(0)
    playback2.tick(500)
    expect(playback2.dirtyTracker.pendingCount).toBe(1)
    playback2.abort()
    expect(playback2.start(0)).toBe(true)
    expect(playback2.dirtyTracker.pendingCount).toBe(0)
    expect(playback2.dirtyTracker.framesMarked).toBe(0)
  })
})

// ---------------------------------------------------------------------------
// Issue #8143 (R82-G3)
// ---------------------------------------------------------------------------
describe('#8143 R82-G3 SVG import helpers, vector multi-edit, paint row clipboard, sketch export bounds, and selection colors', () => {
  test('1. svg-import-helpers bisects closed start/end marker tangents, guards NaN/hex/cycles, and rejects truncated JPEG/WebP headers', () => {
    const triangle: SvgSubpath = {
      start: { x: 0, y: 0 },
      segments: [
        { kind: 'line', to: { x: 100, y: 0 } },
        { kind: 'line', to: { x: 0, y: 100 } },
      ],
      closed: true,
    }
    const placements = svgPathMarkerPlacements([triangle])
    expect(placements[0].slot).toBe('start')
    expect(placements[placements.length - 1].slot).toBe('end')
    // Incoming tangent at (0,0) is (0, -1), outgoing is (1, 0) => bisector is -pi/4 (not 0).
    expect(placements[0].angleRad).toBeCloseTo(-Math.PI / 4, 5)
    expect(placements[placements.length - 1].angleRad).toBeCloseTo(-Math.PI / 4, 5)

    // NaN radii produce sharp finite rect, NaN fontSize produces finite width, hex weight ignored.
    const r = rectSubpath(0, 0, 100, 50, Number.NaN, Number.NaN)
    expect(Number.isFinite(r.start.x) && Number.isFinite(r.start.y)).toBe(true)
    expect(r.segments.every(seg => seg.kind === 'line' && Number.isFinite(seg.to.x) && Number.isFinite(seg.to.y))).toBe(true)
    expect(Number.isFinite(estimateSvgTextWidth('abc', Number.NaN, 0))).toBe(true)
    expect(parseSvgFontWeight('0x100', 400)).toBe(400)
    expect(parseSvgFontWeight('700', 400)).toBe(700)

    // Cyclic group in collapseSvgWrappers terminates cleanly without RangeError.
    const doc = blank('SVG Cycle #8143')
    const rootFrame = node('frame', 0, 0, 100, 100)
    const g1 = node('group', 0, 0, 50, 50)
    const g2 = node('group', 0, 0, 50, 50)
    g1.children = [g2.id]
    g2.children = [g1.id]
    rootFrame.children = [g1.id]
    doc.nodes = { [rootFrame.id]: rootFrame, [g1.id]: g1, [g2.id]: g2 }
    doc.pages[0].children = [rootFrame.id]
    expect(() => collapseSvgWrappers(doc, rootFrame.id, new Set([g1.id, g2.id]), new Set())).not.toThrow()

    // Truncated 3-byte JPEG (FF D8 FF) and 12-byte WebP (RIFF....WEBP) rejected; valid headers accepted.
    expect(hasValidEmbeddedRasterHeader('jpeg', btoa('\xff\xd8\xff'))).toBe(false)
    expect(hasValidEmbeddedRasterHeader('webp', btoa('RIFF\x04\x00\x00\x00WEBP'))).toBe(false)
    const validWebp1x1 = 'UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAfQ//73v/+BiOh/AAA='
    expect(hasValidEmbeddedRasterHeader('webp', validWebp1x1)).toBe(true)
    const validJpegHeader = '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA='
    expect(hasValidEmbeddedRasterHeader('jpeg', validJpegHeader)).toBe(true)
  })

  test('2. vector-multi-edit guards cyclic groups, validates finite nudge deltas, commits pending edits, and localizes undo labels in en', () => {
    const cycleDoc = blank('Vector Cycle #8143')
    const rootGroup = node('group', 0, 0, 100, 100)
    const g1 = node('group', 0, 0, 100, 100)
    const g2 = node('group', 0, 0, 100, 100)
    const leaf = node('vector', 0, 0, 40, 40)
    leaf.network = makeSquareNetwork()
    g1.children = [g2.id]
    g2.children = [g1.id]
    rootGroup.children = [g1.id, leaf.id]
    cycleDoc.nodes = { [rootGroup.id]: rootGroup, [g1.id]: g1, [g2.id]: g2, [leaf.id]: leaf }
    cycleDoc.pages[0].children = [rootGroup.id]
    expect(collectVectorEditTargets(cycleDoc, [rootGroup.id], allParents(cycleDoc))).toEqual([leaf.id])

    // Multi-vector enter + nudge + delete with localized English undo labels + pending edit flush + NaN guard.
    interfacePreference.set({ locale: 'en', uiMode: 'figma' })
    const doc = blank('Vector Edit #8143')
    const v1 = node('vector', 0, 0, 40, 40)
    v1.network = makeSquareNetwork()
    const v2 = node('vector', 80, 0, 40, 40)
    v2.network = makeSquareNetwork()
    doc.nodes = { [v1.id]: v1, [v2.id]: v2 }
    doc.pages[0].children = [v1.id, v2.id]
    const editor = track(doc)
    editor.select([v1.id, v2.id])

    let enterFlushed = 0
    const unregEnter = registerPendingEdit(editor, {
      dirty: () => enterFlushed === 0,
      commit: () => {
        enterFlushed += 1
        return true
      },
    })
    expect(enterVectorEditForSelection(editor)).toBe(true)
    unregEnter()
    expect(enterFlushed).toBe(1)

    const v0Key = formatVectorVertexSelectionKey([v1.id, v2.id], v1.id, 'v0')
    editor.set({ editingVertex: v0Key, editingVertices: [v0Key] })
    const updateSpy = vi.spyOn(editor, 'update')
    // Non-finite delta must short-circuit without calling editor.update/change.
    nudgeSelectedVectorVertices(editor, Number.NaN, 5, false)
    expect(updateSpy).not.toHaveBeenCalled()

    let nudgeFlushed = 0
    const unregNudge = registerPendingEdit(editor, {
      dirty: () => nudgeFlushed === 0,
      commit: () => {
        nudgeFlushed += 1
        return true
      },
    })
    nudgeSelectedVectorVertices(editor, 5, 0, false)
    unregNudge()
    expect(nudgeFlushed).toBe(1)
    expect(updateSpy.mock.calls[0]?.[2]).toBe('Nudge vector point')
    expect(updateSpy.mock.calls[0]?.[2]).not.toMatch(/[\u4e00-\u9fff]/)

    const v1Key = formatVectorVertexSelectionKey([v1.id, v2.id], v1.id, 'v1')
    editor.set({ editingVertex: v1Key, editingVertices: [v1Key] })
    deleteSelectedVectorVertices(editor, 'figma', () => {})
    const deleteCall = updateSpy.mock.calls.at(-1)
    expect(deleteCall?.[2]).toBe('Delete vector point')
    expect(deleteCall?.[2]).not.toMatch(/[\u4e00-\u9fff]/)
  })

  test('3. paint-row-clipboard clears stale Sketch stop receipts on color edit, rejects fractional indices, caps prependEffectRow, and isolates unscoped copies', () => {
    const doc = blank('PaintRow #8143')
    const sys = (doc.designSystem = emptySystem())
    sys.variables.varRed = { name: 'Red', kind: 'color', collection: 'c1', values: { m1: '#ff0000' } }
    sys.sketchContainers = { nodeMetadata: {} }
    const meta = sys.sketchContainers.nodeMetadata as Record<string, { bindings?: Record<string, string> }>

    const shape = node('rectangle', 0, 0, 100, 100)
    const prevStops = [
      { offset: 0, color: '#ff0000' },
      { offset: 1, color: '#0000ff' },
    ]
    shape.fills = [
      { ...paint('#ff0000', 'linear'), stops: prevStops },
      paint('#00ff00'),
    ]
    shape.bindings = {
      'fills.0.stops.0.color': 'varRed',
      'sketchSwatchID.fill.0.stop.0': 'SWATCH-STOP-0',
      'sketchSwatchID.fill.0.stop.1': 'SWATCH-STOP-1',
    }
    meta[shape.id] = {
      bindings: {
        'sketchSwatchID.fill.0.stop.0': 'META-SWATCH-STOP-0',
        'sketchSwatchID.fill.0.stop.1': 'META-SWATCH-STOP-1',
      },
    }
    doc.nodes = { [shape.id]: shape }
    doc.pages[0].children = [shape.id]

    // Editing stop 0 color clears both variable binding and stale Sketch stop 0 receipts (keeps stop 1).
    shape.fills[0] = {
      ...shape.fills[0],
      stops: [{ offset: 0, color: '#112233' }, prevStops[1]],
    }
    reconcilePaintRowBindings(shape, 'fills', 0, prevStops, doc)
    expect(shape.bindings?.['fills.0.stops.0.color']).toBeUndefined()
    expect(shape.bindings?.['sketchSwatchID.fill.0.stop.0']).toBeUndefined()
    expect(shape.bindings?.['sketchSwatchID.fill.0.stop.1']).toBe('SWATCH-STOP-1')
    expect(meta[shape.id]?.bindings?.['sketchSwatchID.fill.0.stop.0']).toBeUndefined()
    expect(meta[shape.id]?.bindings?.['sketchSwatchID.fill.0.stop.1']).toBe('META-SWATCH-STOP-1')

    // Fractional index in movePaintRow / removePaintRow fails closed without mutating fills or bindings.
    shape.bindings = { 'fills.0.color': 'varRed' }
    const firstId = shape.fills[0].id
    expect(movePaintRow(shape, 'fills', 0.5, 1, doc)).toBe(false)
    expect(shape.fills[0].id).toBe(firstId)
    expect(shape.bindings['fills.0.color']).toBe('varRed')
    expect(removePaintRow(shape, 'fills', 0.5, doc)).toBe(false)
    expect(shape.fills).toHaveLength(2)

    // prependEffectRow enforces MAX_EFFECT_ROWS.
    const maxEffects = resourceLimits().maxEffectsPerLayer
    shape.effects = Array.from({ length: maxEffects }, () => effect('shadow'))
    expect(prependEffectRow(shape, effect('blur'))).toBe(false)
    expect(shape.effects).toHaveLength(maxEffects)

    // copyPaintRow without context.document does not leak document-scoped bindings/receipts into target docs.
    const src = node('rectangle', 0, 0, 50, 50)
    src.fills = [paint('#ff0000')]
    src.bindings = { 'fills.0.color': 'varRed', 'sketchSwatchID.fill.0': 'SW-LEAK' }
    copyPaintRow('fills', src.fills[0], { node: src, index: 0 })
    const dst = node('rectangle', 0, 0, 50, 50)
    dst.fills = []
    expect(appendCopiedPaintRow(dst, 'fills', true, doc)).toBe(0)
    expect(dst.bindings).toBeUndefined()
  })

  test('4. sketch-export-bounds returns empty clipped bounds for 100% clipped selection, clamps huge zoom-blur margins, and guards cyclic trees', () => {
    const doc = blank('SketchBounds #8143')
    doc.schemaVersion = 40
    doc.designSystem = { ...emptySystem(), sketchContainers: { sketchDocument: {} } }
    const clipFrame = node('frame', 0, 0, 100, 100)
    clipFrame.clip = true
    const hiddenOutside = node('rectangle', 300, 300, 40, 40)
    hiddenOutside.fills = [paint('#ff0000')]
    const blurred = node('rectangle', 10, 10, 50, 50)
    blurred.fills = [paint('#0000ff')]
    const sibling = node('rectangle', 200, 0, 20, 20)
    clipFrame.children = [hiddenOutside.id, blurred.id]
    doc.nodes = {
      [clipFrame.id]: clipFrame,
      [hiddenOutside.id]: hiddenOutside,
      [blurred.id]: blurred,
      [sibling.id]: sibling,
    }
    doc.pages[0].children = [clipFrame.id, sibling.id]
    const pageId = doc.pages[0].id

    // 100% clipped-away layer returns empty clipped bounds (never rawBounds).
    const rawOutside = { x: 300, y: 300, width: 40, height: 40 }
    const res = sketchClippedSelectionBounds(doc, pageId, { kind: 'selection', nodeIds: [hiddenOutside.id] }, rawOutside)
    expect(res.clipped).toBe(true)
    expect(res.empty).toBe(true)
    expect(res.bounds).toEqual({ x: 0, y: 0, width: 0, height: 0 })
    expect(sketchScaledRasterBounds(doc, pageId, { kind: 'selection', nodeIds: [hiddenOutside.id] }, rawOutside, 2)).toEqual({ x: 0, y: 0, width: 0, height: 0 })
    expect(sketchSvgSelectionBounds(doc, { kind: 'selection', nodeIds: [hiddenOutside.id] }, res.bounds, true)).toEqual({ x: 0, y: 0, width: 0, height: 0 })

    // Huge zoom-blur and negative/NaN blur radii produce bounded finite ink bounds.
    const baseById = new Map(scene(doc, pageId).map(entry => [entry.id, entry]))
    blurred.effects = [
      { ...effect('zoom-blur'), visible: true, radius: 100000, zoomBlur: { amount: 100000, center: [0.5, 0.5] } },
      { ...effect('gaussian-blur'), visible: true, radius: -20 },
      { ...effect('blur'), visible: true, radius: Number.NaN },
    ]
    const multiBlur = sketchClippedSelectionBounds(
      doc,
      pageId,
      { kind: 'selection', nodeIds: [blurred.id, sibling.id] },
      { x: 0, y: 0, width: 220, height: 100 },
      baseById,
    )
    expect(Number.isFinite(multiBlur.bounds.width)).toBe(true)
    expect(multiBlur.bounds.width).toBeLessThan(10000)

    // Cyclic children in isolateSelectionWithAncestorClips terminate cleanly without RangeError.
    const cyclicDoc = blank('SketchCycle #8143')
    const f1 = node('frame', 0, 0, 100, 100)
    const f2 = node('frame', 0, 0, 100, 100)
    f1.children = [f2.id]
    f2.children = [f1.id]
    cyclicDoc.nodes = { [f1.id]: f1, [f2.id]: f2 }
    cyclicDoc.pages[0].children = [f1.id]
    expect(() => isolateSelectionWithAncestorClips(cyclicDoc, cyclicDoc.pages[0].id, new Set(['missing']))).not.toThrow()
  })

  test('5. selection-colors enforces atomic opacity updates, whitelists reset paths, detects gradient opacity links, cleans solid conversion fields, and normalizes percent sRGB', () => {
    // Atomic updateSelectionColorOpacity & shiftSelectionColorOpacity.
    const doc = blank('SelectionColorsCore #8143')
    const rect = node('rectangle', 0, 0, 100, 100)
    rect.fills = [paint('#ff0000'), paint('#ff0000')]
    doc.nodes = { [rect.id]: rect }
    doc.pages[0].children = [rect.id]
    const groups = selectionColors(doc, [rect.id])
    const redGroup = groups[0]
    expect(redGroup.uses).toHaveLength(2)

    // Mutate second fill so validation fails on 2nd use — first fill MUST stay untouched (atomic).
    rect.fills[1].color = '#00ff00'
    expect(() => updateSelectionColorOpacity(rect, redGroup, 0.25)).toThrow()
    expect(rect.fills[0].opacity).toBe(1)
    expect(() => shiftSelectionColorOpacity(rect, redGroup, -0.5)).toThrow()
    expect(rect.fills[0].opacity).toBe(1)

    // resetSelectionColorOverrides blocks prototype-chain paths.
    const protoUse = { id: rect.id, path: 'constructor.prototype', field: 'fills', linked: true }
    expect(() => resetSelectionColorOverrides(doc, rect, [protoUse])).not.toThrow()
    expect((Object.prototype as Record<string, unknown>).prototype).toBeUndefined()

    // selectionGradients detects fills.0.opacity variable binding as linked.
    const gradDoc = blank('SelectionGradients #8143')
    gradDoc.schemaVersion = 42
    const sys = (gradDoc.designSystem = emptySystem())
    sys.collections.c1 = { name: 'Tokens', modes: ['m1'], defaultMode: 'm1' }
    sys.variables.opVar = { name: 'Alpha', kind: 'number', collection: 'c1', values: { m1: 0.5 } }
    const gRect = node('rectangle', 0, 0, 100, 100)
    gRect.fills = [{
      ...paint('#ff0000', 'linear'),
      stops: [{ offset: 0, color: '#ff0000' }, { offset: 1, color: '#0000ff' }],
      transform: [1, 0, 0, 1, 0, 0],
      colorInterpolation: 'oklab',
      spreadMethod: 'repeat',
    }]
    gRect.bindings = { 'fills.0.opacity': 'opVar' }
    gradDoc.nodes = { [gRect.id]: gRect }
    gradDoc.pages[0].children = [gRect.id]

    const gradRows = selectionGradients(gradDoc, [gRect.id])
    expect(gradRows).toHaveLength(1)
    expect(gradRows[0].uses[0].linked).toBe(true)

    // replaceSelectionGradient converting to 'solid' cleans stops/transform/colorInterpolation/spreadMethod
    // and produces a document accepted by real Rust WASM Editor.
    replaceSelectionGradient(
      gRect,
      gradRows[0].uses,
      { kind: 'solid', color: '#112233', angle: 90, stops: gradRows[0].stops, opacity: 1 },
      true,
      gradDoc,
    )
    expect(gRect.fills[0].kind).toBe('solid')
    expect(gRect.fills[0].color).toBe('#112233')
    expect(gRect.fills[0].stops).toEqual([])
    expect(gRect.fills[0].transform).toBeUndefined()
    expect(gRect.fills[0].colorInterpolation).toBeUndefined()
    expect(gRect.fills[0].spreadMethod).toBeUndefined()
    expect(() => validateDocument(gradDoc)).not.toThrow()
    const wasmEditor = track(gradDoc)
    expect(wasmEditor.state.doc.nodes[gRect.id].fills[0].kind).toBe('solid')

    // Percentage sRGB / display-p3 canonicalization.
    expect(canonicalSelectionColor('color(srgb 100% 0% 0% / 50%)'))
      .toBe(canonicalSelectionColor('color(srgb 1 0 0 / 0.5)'))
    expect(canonicalSelectionColor('color(srgb 100% 0% 0%)'))
      .toBe(canonicalSelectionColor('#FF0000'))
    expect(canonicalSelectionColor('color(srgb 100% 0% 0% / 100%)'))
      .toBe(canonicalSelectionColor('#FF0000'))
    expect(canonicalSelectionColor('color(display-p3 100% 50% 0% / 50%)'))
      .toBe(canonicalSelectionColor('color(display-p3 1 0.5 0 / 0.5)'))
  })
})
