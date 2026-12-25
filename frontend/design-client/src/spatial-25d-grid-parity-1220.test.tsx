import { readFileSync } from 'node:fs'
import { describe, expect, test, vi } from 'vitest'

await vi.hoisted(async () => {
  // @ts-expect-error jsdom is a test-only dependency
  const { JSDOM: HoistedJsdom } = await import('jsdom')
  const dom = new HoistedJsdom('<!doctype html><html><body></body></html>', { url: 'http://localhost/' })
  for (const name of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'Element', 'Node', 'SVGElement', 'Event', 'MouseEvent', 'KeyboardEvent', 'FocusEvent'] as const) {
    vi.stubGlobal(name, name === 'window' ? dom.window : (dom.window as unknown as Record<string, unknown>)[name])
  }
})

// @ts-expect-error jsdom is a test-only dependency
import { JSDOM } from 'jsdom'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { Editor } from './engine'
import {
  blank,
  defaultLayout,
  defaultSizing,
  formatGridTrackTemplate,
  node,
  paint,
  parseGridTrackTemplate,
  validGridTrack,
  validateDocument,
} from './model'
import { SpatialEffectRow, SPATIAL_POSE_PRESETS } from './SpatialEffectsPanel'
import {
  PerspectiveVanishingPointHandle,
  SpatialCanvasControls,
  perspectiveOriginAfterDrag,
  perspectiveOriginWorldPoint,
} from './spatial-canvas-controls'
import { perspectiveDragSpatial, perspectiveGestureState, spatialSelectionState } from './spatial-canvas-interaction'
import { LayoutPanel } from './LayoutPanel'
import { CanvasLayoutHandles } from './CanvasLayoutHandles'
import {
  emptyGridCells,
  formatGridTrackReadout,
  gridLayoutOverlay,
  resizeGridTrack,
  snapPointToGridCell,
} from './canvas-layout-handles'
import { gridOverlayCellStates } from './grid-overlay'
import { initializePicking, kernelLayout } from './kernel/picking'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

async function withJsdom(run: () => Promise<void> | void) {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://localhost/' })
  const keys = ['window', 'document', 'HTMLElement', 'HTMLInputElement', 'Element', 'Node', 'SVGElement', 'Event', 'MouseEvent', 'PointerEvent', 'KeyboardEvent', 'FocusEvent', 'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame'] as const
  const prev = new Map<string, unknown>()
  for (const k of keys) {
    prev.set(k, (globalThis as Record<string, unknown>)[k])
    Object.defineProperty(globalThis, k, { configurable: true, writable: true, value: (dom.window as unknown as Record<string, unknown>)[k] })
  }
  if (!globalThis.PointerEvent) {
    Object.defineProperty(globalThis, 'PointerEvent', { configurable: true, writable: true, value: dom.window.MouseEvent })
  }
  HTMLElement.prototype.setPointerCapture ??= () => {}
  HTMLElement.prototype.releasePointerCapture ??= () => {}
  SVGElement.prototype.setPointerCapture ??= () => {}
  SVGElement.prototype.releasePointerCapture ??= () => {}
  try {
    await run()
  } finally {
    for (const [k, v] of prev) {
      if (v === undefined) delete (globalThis as Record<string, unknown>)[k]
      else Object.defineProperty(globalThis, k, { configurable: true, writable: true, value: v })
    }
    dom.window.close()
  }
}

describe('2.5D spatial presets, vanishing point, extrusion & GPU gradient projection contracts', () => {
  test('one-click isometric, dimetric, card tilt, and reset 3D presets update pose with exact Euler angles', async () => {
    const doc = blank()
    doc.schemaVersion = 42
    const rect = node('rectangle', 40, 40, 120, 80)
    rect.spatial = {
      pose: {
        rotateX: 0,
        rotateY: 0,
        rotateZ: 0,
        depth: 12,
        origin: [0.25, 0.75],
        backfaceVisible: true,
        visible: true,
        extrusion: { depth: 20, lighting: 0.6 },
      },
    }
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]
    validateDocument(doc)

    await withJsdom(async () => {
      const editor = new Editor(doc)
      const root = createRoot(document.getElementById('root')!)
      const render = async () => {
        await act(async () => {
          root.render(<SpatialEffectRow editor={editor} layer={editor.authoredDocument.nodes[rect.id]} kind="pose" open onOpen={() => {}} />)
        })
      }
      try {
        await render()
        for (const preset of SPATIAL_POSE_PRESETS) {
          const btn = document.querySelector<HTMLButtonElement>(`[data-testid="spatial-preset-${preset.id}"]`)
          expect(btn).not.toBeNull()
          await act(async () => btn!.click())
          await render()
          const pose = editor.authoredDocument.nodes[rect.id].spatial!.pose!
          expect(pose.rotateX).toBe(preset.rotateX)
          expect(pose.rotateY).toBe(preset.rotateY)
          expect(pose.rotateZ).toBe(preset.rotateZ)
          if (preset.resetAll) {
            expect(pose.depth).toBe(0)
            expect(pose.origin).toEqual([0.5, 0.5])
            expect(pose.extrusion).toBeUndefined()
          }
        }
      } finally {
        await act(async () => root.unmount())
        editor.dispose()
      }
    })
  })

  test('custom perspective vanishing point validates bounds, edits in SpatialEffectsPanel, and drags in spatial-canvas-controls', async () => {
    const doc = blank()
    doc.schemaVersion = 42
    const frame = node('frame', 100, 50, 400, 200)
    frame.spatial = {
      perspective: { distance: 720, visible: true, origin: [0.25, 0.75] },
    }
    doc.nodes[frame.id] = frame
    doc.pages[0].children = [frame.id]
    expect(() => validateDocument(doc)).not.toThrow()

    // Off-frame bounds within [-2, 3] are admitted; outside [-2, 3] fail closed.
    frame.spatial.perspective!.origin = [-1.5, 2.5]
    expect(() => validateDocument(doc)).not.toThrow()
    frame.spatial.perspective!.origin = [3.5, 0.5]
    expect(() => validateDocument(doc)).toThrow()
    frame.spatial.perspective!.origin = [0.5, 0.5]

    // Pure drag math and world-point helper.
    const worldPt = perspectiveOriginWorldPoint([1, 0, 0, 1, 100, 50], 400, 200, [0.25, 0.75])
    expect(worldPt).toEqual({ x: 200, y: 200 })
    expect(perspectiveOriginAfterDrag([0.5, 0.5], { x: 200, y: 100 }, { x: 300, y: 150 }, 400, 200, false)).toEqual([0.75, 0.75])
    expect(perspectiveOriginAfterDrag([0.5, 0.5], { x: 200, y: 100 }, { x: 242, y: 118 }, 400, 200, true)).toEqual([0.6, 0.6])
    expect(perspectiveOriginAfterDrag([2.9, -1.9], { x: 0, y: 0 }, { x: 500, y: -500 }, 400, 200, false)).toEqual([3, -2])

    await withJsdom(async () => {
      const editor = new Editor(doc)
      const root = createRoot(document.getElementById('root')!)
      let startedVanishingDrag = false
      try {
        await act(async () => {
          root.render(
            <>
              <SpatialEffectRow editor={editor} layer={editor.authoredDocument.nodes[frame.id]} kind="perspective" open onOpen={() => {}} />
              <svg width={600} height={400}>
                <SpatialCanvasControls
                  pivot={{ x: 200, y: 100 }}
                  screen={{ x: 200, y: 100 }}
                  zoom={1}
                  locale="en"
                  onStart={() => {}}
                  vanishingPoint={{
                    origin: [0.25, 0.75],
                    screen: { x: 200, y: 200 },
                    onStart: () => { startedVanishingDrag = true },
                  }}
                />
              </svg>
            </>,
          )
        })
        const presetSelect = document.querySelector<HTMLButtonElement>('[data-testid="perspective-origin-preset"][role="combobox"]')!
        expect(presetSelect).not.toBeNull()
        await act(async () => presetSelect.click())
        const menu = document.getElementById(presetSelect.getAttribute('aria-controls') || '')
        expect(menu?.getAttribute('role')).toBe('listbox')
        const option = menu!.querySelector<HTMLButtonElement>('[role="option"][data-value="0,0"]')!
        expect(option).not.toBeNull()
        await act(async () => option.click())
        expect(editor.authoredDocument.nodes[frame.id].spatial?.perspective?.origin).toEqual([0, 0])

        const handle = document.querySelector<SVGGElement>('[data-testid="spatial-vanishing-point"]')!
        expect(handle).not.toBeNull()
        expect(document.querySelector('[data-testid="spatial-vanishing-point-readout"]')?.textContent).toBe('25%, 75%')
        await act(async () => {
          handle.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0 }))
        })
        expect(startedVanishingDrag).toBe(true)

        // Standalone handle renders cleanly too.
        await act(async () => {
          root.render(
            <svg width={200} height={200}>
              <PerspectiveVanishingPointHandle origin={[0.1, 0.9]} screen={{ x: 20, y: 180 }} locale="zh-CN" onStart={() => {}} />
            </svg>,
          )
        })
        expect(document.querySelector('[data-testid="spatial-vanishing-point-readout"]')?.textContent).toBe('10%, 90%')
      } finally {
        await act(async () => root.unmount())
        editor.dispose()
      }
    })
  })

  test('2.5D extrusion validates strictly and exposes depth, color, and lighting controls in SpatialEffectsPanel', async () => {
    const doc = blank()
    doc.schemaVersion = 42
    const rect = node('rectangle', 0, 0, 100, 80)
    rect.spatial = {
      pose: {
        rotateX: 54.74, rotateY: 0, rotateZ: 45, depth: 0, origin: [0.5, 0.5],
        backfaceVisible: true, visible: true,
        extrusion: { depth: 32, color: '#1d4ed8', lighting: 0.7 },
      },
    }
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]
    expect(() => validateDocument(doc)).not.toThrow()

    // Invalid bounds fail closed.
    rect.spatial.pose!.extrusion = { depth: 2001 }
    expect(() => validateDocument(doc)).toThrow()
    rect.spatial.pose!.extrusion = { depth: 16, lighting: 1.5 }
    expect(() => validateDocument(doc)).toThrow()
    rect.spatial.pose!.extrusion = { depth: 16, color: 'not-a-color' }
    expect(() => validateDocument(doc)).toThrow()
    rect.spatial.pose!.extrusion = { depth: 32, color: '#1d4ed8', lighting: 0.7 }

    // Display P3 side colors are valid only when the document is color-managed.
    rect.spatial.pose!.extrusion = { depth: 32, color: 'color(display-p3 1 0.2 0.1 / 0.8)', lighting: 0.7 }
    expect(() => validateDocument(doc)).toThrow()
    doc.rasterProfile = 'figma'
    doc.colorManagement = { documentSpace: 'display-p3', referenceWhiteNits: 203, peakLuminanceNits: 1000 }
    expect(() => validateDocument(doc)).not.toThrow()
    delete doc.colorManagement
    doc.rasterProfile = 'analytic'
    rect.spatial.pose!.extrusion = { depth: 32, color: '#1d4ed8', lighting: 0.7 }

    await withJsdom(async () => {
      const editor = new Editor(doc)
      const root = createRoot(document.getElementById('root')!)
      const render = async () => {
        await act(async () => {
          root.render(<SpatialEffectRow editor={editor} layer={editor.authoredDocument.nodes[rect.id]} kind="pose" open onOpen={() => {}} />)
        })
      }
      try {
        await render()
        expect(document.querySelector('[data-testid="spatial-extrusion-controls"]')).not.toBeNull()
        const colorHost = document.querySelector<HTMLElement>('[data-testid="spatial-extrusion-color"]')!
        expect(colorHost).not.toBeNull()
        const hexInput = colorHost.querySelector<HTMLInputElement>('input')!
        expect(hexInput).not.toBeNull()
        expect(hexInput.value.toLowerCase()).toContain('1d4ed8')
        await act(async () => {
          hexInput.focus()
          const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!
          setter.call(hexInput, '#0f766e')
          hexInput.dispatchEvent(new Event('input', { bubbles: true }))
          hexInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
          hexInput.blur()
        })
        expect(editor.authoredDocument.nodes[rect.id].spatial?.pose?.extrusion?.color?.toLowerCase()).toBe('#0f766e')

        await render()
        const resetColor = document.querySelector<HTMLButtonElement>('[data-testid="spatial-extrusion-color-reset"]')!
        await act(async () => resetColor.click())
        expect(editor.authoredDocument.nodes[rect.id].spatial?.pose?.extrusion?.color).toBeUndefined()
      } finally {
        await act(async () => root.unmount())
        editor.dispose()
      }
    })
  })

  test('3D side color picker stays anchored to its swatch and keeps the 3D panel open', async () => {
    const doc = blank()
    doc.schemaVersion = 42
    const rect = node('rectangle', 0, 0, 100, 80)
    rect.spatial = {
      pose: {
        rotateX: 54.74, rotateY: 0, rotateZ: 45, depth: 0, origin: [0.5, 0.5],
        backfaceVisible: true, visible: true,
        extrusion: { depth: 32, color: '#1d4ed8', lighting: 0.7 },
      },
    }
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]
    await withJsdom(async () => {
      const editor = new Editor(doc)
      const root = createRoot(document.getElementById('root')!)
      const opened: boolean[] = []
      let anchorHidden = false
      const originalQuerySelectorAll = document.querySelectorAll.bind(document)
      try {
        await act(async () => {
          root.render(<SpatialEffectRow editor={editor} layer={editor.authoredDocument.nodes[rect.id]} kind="pose" open onOpen={value => opened.push(value)} />)
        })
        const panel = document.querySelector<HTMLElement>('.blur-settings-popover')!
        expect(panel).not.toBeNull()
        // Simulate the browser's top-layer popover state for the anchor panel.
        Object.defineProperty(panel, 'matches', { configurable: true, value: (selector: string) => selector === ':popover-open' })
        panel.hidePopover = () => { anchorHidden = true }
        document.querySelectorAll = ((selector: string) =>
          selector.includes(':popover-open') ? [panel] : originalQuerySelectorAll(selector)) as typeof document.querySelectorAll
        const colorHost = document.querySelector<HTMLElement>('[data-testid="spatial-extrusion-color"]')!
        const swatch = colorHost.querySelector<HTMLButtonElement>('.color-swatch-trigger')!
        expect(swatch).not.toBeNull()
        swatch.getBoundingClientRect = () => ({
          x: 300, y: 100, left: 300, top: 100, right: 320, bottom: 120, width: 20, height: 20,
          toJSON: () => ({}),
        }) as DOMRect
        await act(async () => swatch.click())
        const picker = document.querySelector<HTMLElement>('.property-color-popover')
        expect(picker).not.toBeNull()
        expect(anchorHidden).toBe(false)
        expect(picker!.style.left).toBe('40px')
        expect(picker!.style.top).toBe('100px')
        // Clicking inside the portaled picker must not dismiss the 3D panel.
        await act(async () => {
          picker!.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
        })
        expect(opened).not.toContain(false)
        expect(document.querySelector('.blur-settings-popover')).toBe(panel)
        await act(async () => {
          picker!.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
        })
        expect(opened).not.toContain(false)
      } finally {
        document.querySelectorAll = originalQuerySelectorAll
        await act(async () => root.unmount())
        editor.dispose()
      }
    })
  })

  test('perspective vanishing point handle state and child selection inside tilted Preserve 3D frames', async () => {
    await initializePicking()
    const doc = blank()
    doc.schemaVersion = 42
    const frame = node('frame', 100, 50, 400, 200)
    frame.spatial = { perspective: { distance: 720, visible: true, origin: [0.25, 0.75] } }
    doc.nodes[frame.id] = frame
    doc.pages[0].children = [frame.id]
    const parents = new Map([[frame.id, doc.pages[0].id]])
    const state = spatialSelectionState({
      shownDocument: doc,
      authoringDocument: doc,
      spatialId: frame.id,
      selectedTop: true,
      spatialContext: false,
      controlsVisible: true,
      parentsFor: () => parents,
    })
    expect(state.vanishingPointScreen).toEqual({ x: 200, y: 200 })
    const gesture = perspectiveGestureState(state.perspectiveFrame!, { x: 200, y: 200 })
    const dragged = perspectiveDragSpatial(frame, gesture, { x: 200, y: 200 }, { x: 300, y: 250 }, false)
    expect(dragged?.perspective?.origin).toEqual([0.5, 1])

    const sharedDoc = blank()
    sharedDoc.schemaVersion = 42
    const stage = node('frame', 100, 50, 300, 220)
    stage.spatial = {
      preserve3d: true,
      pose: {
        rotateX: 30, rotateY: 25, rotateZ: 10, depth: 0,
        origin: [0.5, 0.5], backfaceVisible: true, visible: true,
      },
    }
    const child = node('rectangle', 40, 30, 120, 80)
    child.fills = [paint('#3b82f6')]
    stage.children = [child.id]
    sharedDoc.nodes = { [stage.id]: stage, [child.id]: child }
    sharedDoc.pages[0].children = [stage.id]
    validateDocument(sharedDoc)
    const childState = spatialSelectionState({
      shownDocument: sharedDoc,
      authoringDocument: sharedDoc,
      spatialId: child.id,
      selectedTop: true,
      spatialContext: true,
      controlsVisible: true,
      parentsFor: () => new Map([[child.id, stage.id], [stage.id, sharedDoc.pages[0].id]]),
    })
    expect(childState.spatialPivot).toBeNull()
    expect(childState.spatialOutline).toBeDefined()
    expect(childState.spatialOutline).toHaveLength(4)
    expect(Math.abs(childState.spatialOutline![1].y - childState.spatialOutline![0].y)).toBeGreaterThan(1)

    const flat = node('rectangle', 0, 0, 50, 40)
    sharedDoc.nodes[flat.id] = flat
    sharedDoc.pages[0].children.push(flat.id)
    const flatState = spatialSelectionState({
      shownDocument: sharedDoc,
      authoringDocument: sharedDoc,
      spatialId: flat.id,
      selectedTop: true,
      spatialContext: false,
      controlsVisible: true,
      parentsFor: () => new Map([[flat.id, sharedDoc.pages[0].id], [stage.id, sharedDoc.pages[0].id], [child.id, stage.id]]),
    })
    expect(flatState.spatialOutline).toBeUndefined()
    expect(flatState.spatialPivot).toBeNull()
  })

  test('WebGPU vector.glsl and renderer.ts apply inverse homography before all 4 gradient kinds', () => {
    const glsl = readFileSync(new URL('./kernel/gpu/vector.glsl', import.meta.url), 'utf8')
    // Checked-out sources keep the platform line endings; this contract spans lines.
    const renderer = readFileSync(new URL('./kernel/gpu/renderer.ts', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
    expect(glsl).toContain('if(mode==2||mode==16){vec2 q=local(p+u[46].xy);if(u[11].w>1.5)q=projectiveLocal(q);')
    expect(glsl).toContain('if(!sketch&&(kind==1||kind==2||kind==4||kind==5)&&u[60].x<.5){float t=gradientT(p,q,kind);')
    expect(renderer).toContain('private gradientAxisGrid(n:GpuNode,p:GpuPaint):Surface|undefined {\n    if (p.paintProjection) return')
  })
})

describe('CSS Grid repeat/minmax, 2-axis justifySelf, interactive divider drag & empty-cell snapping', () => {
  test('parseGridTrackTemplate expands repeat(N, ...) and minmax(min, max), formats roundtrip, and fails closed on invalid syntax', () => {
    expect(parseGridTrackTemplate('repeat(3, 1fr)')).toEqual([
      { mode: 'flex', value: 1 },
      { mode: 'flex', value: 1 },
      { mode: 'flex', value: 1 },
    ])
    expect(parseGridTrackTemplate('repeat(2, 120px 1fr)')).toEqual([
      { mode: 'fixed', value: 120 },
      { mode: 'flex', value: 1 },
      { mode: 'fixed', value: 120 },
      { mode: 'flex', value: 1 },
    ])
    expect(parseGridTrackTemplate('minmax(100px, 1fr) minmax(80px, 240px)')).toEqual([
      { mode: 'flex', value: 1, min: 100 },
      { mode: 'hug', min: 80, max: 240 },
    ])
    expect(parseGridTrackTemplate('repeat(2, minmax(100px, 1.5fr))')).toEqual([
      { mode: 'flex', value: 1.5, min: 100 },
      { mode: 'flex', value: 1.5, min: 100 },
    ])
    expect(formatGridTrackTemplate(parseGridTrackTemplate('minmax(100px, 1fr) minmax(80px, 240px)')!))
      .toBe('minmax(100px, 1fr) minmax(80px, 240px)')

    // Fail-closed validation cases.
    expect(parseGridTrackTemplate('repeat(0, 1fr)')).toBeNull()
    expect(parseGridTrackTemplate('repeat(65, 1fr)')).toBeNull()
    expect(parseGridTrackTemplate('repeat(2, repeat(2, 1fr))')).toBeNull()
    expect(parseGridTrackTemplate('minmax(240px, 80px)')).toBeNull()
    expect(parseGridTrackTemplate('minmax(1fr, 100px)')).toBeNull()
    expect(validGridTrack({ mode: 'flex', value: 1, min: 100 })).toBe(true)
    expect(validGridTrack({ mode: 'hug', min: 200, max: 100 })).toBe(false)
    expect(validGridTrack({ mode: 'hug', extra: 1 })).toBe(false)
  })

  test('WASM layout solves minmax tracks and independent justifySelf/alignSelf, and LayoutPanel exposes 2-axis controls', async () => {
    await initializePicking()
    const doc = blank()
    doc.schemaVersion = 42
    const grid = node('frame', 0, 0, 250, 200)
    grid.layout = {
      ...defaultLayout(),
      mode: 'grid',
      columns: 2,
      gap: 10,
      lineGap: 10,
      padding: [0, 0, 0, 0],
      align: 'start',
      justify: 'start',
      gridColumns: parseGridTrackTemplate('minmax(150px, 1fr) 1fr')!,
      gridRows: parseGridTrackTemplate('minmax(80px, 240px)')!,
    }
    const c1 = node('rectangle', 0, 0, 40, 30)
    c1.sizing = { ...defaultSizing(), justifySelf: 'end', alignSelf: 'center' }
    const c2 = node('rectangle', 0, 0, 30, 30)
    c2.sizing = { ...defaultSizing(), justifySelf: 'center', alignSelf: 'stretch' }
    grid.children = [c1.id, c2.id]
    doc.nodes[grid.id] = grid
    doc.nodes[c1.id] = c1
    doc.nodes[c2.id] = c2
    doc.pages[0].children = [grid.id]

    expect(() => validateDocument(doc)).not.toThrow()
    const resolved = kernelLayout(doc)
    // Inner width 250 - 10 gap = 240 -> col 0 clamped to min 150, col 1 gets 90.
    // Row 0 min 80 -> c1 (x=150-40=110, y=(80-30)/2=25), c2 (x=160+(90-30)/2=190, h=80, w=30).
    expect(resolved.nodes[c1.id].transform[4]).toBeCloseTo(110, 4)
    expect(resolved.nodes[c1.id].transform[5]).toBeCloseTo(25, 4)
    expect(resolved.nodes[c2.id].transform[4]).toBeCloseTo(190, 4)
    expect(resolved.nodes[c2.id].width).toBeCloseTo(30, 4)
    expect(resolved.nodes[c2.id].height).toBeCloseTo(80, 4)

    await withJsdom(async () => {
      const editor = new Editor(doc)
      editor.select([c1.id])
      const root = createRoot(document.getElementById('root')!)
      try {
        await act(async () => {
          root.render(<LayoutPanel editor={editor} node={editor.state.doc.nodes[c1.id]} ids={[c1.id]} />)
        })
        expect(document.querySelector('[data-testid="grid-cell-alignment"]')).not.toBeNull()
        expect(document.querySelector('button[aria-label="水平单元格对齐"]')).not.toBeNull()
        expect(document.querySelector('button[aria-label="垂直单元格对齐"]')).not.toBeNull()
      } finally {
        await act(async () => root.unmount())
        editor.dispose()
      }
    })
  })

  test('interactive grid divider dragging updates adjacent tracks with live px/fr readout, and empty-cell snapping highlights and places children', async () => {
    const doc = blank()
    doc.schemaVersion = 42
    const grid = node('frame', 20, 30, 320, 220)
    grid.layout = {
      ...defaultLayout(),
      mode: 'grid',
      columns: 2,
      gap: 10,
      lineGap: 10,
      padding: [10, 10, 10, 10],
      gridColumns: [{ mode: 'flex', value: 1 }, { mode: 'flex', value: 1 }],
      gridRows: [{ mode: 'fixed', value: 90 }, { mode: 'fixed', value: 90 }],
    }
    const child = node('rectangle', 0, 0, 80, 60)
    child.sizing = { ...defaultSizing(), columnStart: 1, rowStart: 1 }
    grid.children = [child.id]
    doc.nodes[grid.id] = grid
    doc.nodes[child.id] = child
    doc.pages[0].children = [grid.id]

    // Adjacent flex track resizing preserves fr weights proportionally.
    const overlay = gridLayoutOverlay(doc, grid.id)!
    const resizedFr = resizeGridTrack(grid.layout, 'col', 0, 45, overlay.colSizes)
    expect(resizedFr.gridColumns?.[0].mode).toBe('flex')
    expect(resizedFr.gridColumns?.[1].mode).toBe('flex')
    expect((resizedFr.gridColumns![0] as { value: number }).value).toBeGreaterThan(1)
    expect((resizedFr.gridColumns![1] as { value: number }).value).toBeLessThan(1)
    expect(formatGridTrackReadout(resizedFr.gridColumns![0], 190)).toContain('fr')

    // Adjacent fixed row resizing preserves pair sum.
    const resizedFixed = resizeGridTrack(grid.layout, 'row', 0, 20, overlay.rowSizes)
    expect(resizedFixed.gridRows?.[0]).toEqual({ mode: 'fixed', value: 110 })
    expect(resizedFixed.gridRows?.[1]).toEqual({ mode: 'fixed', value: 70 })

    // Occupancy & snapPointToGridCell.
    const empties = emptyGridCells(doc, grid.id)
    expect(empties.map(c => [c.col + 1, c.row + 1])).toEqual([[2, 1], [1, 2], [2, 2]])
    const cellStates = gridOverlayCellStates(doc, grid.id)
    expect(cellStates.filter(c => !c.occupied)).toHaveLength(3)

    // World point inside cell (col=2, row=2): grid origin (20,30), pad=10, col0=145, gap=10 -> col1 starts at 20+10+145+10=185.
    const snapEmpty = snapPointToGridCell(doc, grid.id, { x: 220, y: 170 })
    expect(snapEmpty).not.toBeNull()
    expect(snapEmpty!.columnStart).toBe(2)
    expect(snapEmpty!.rowStart).toBe(2)
    expect(snapEmpty!.empty).toBe(true)

    const snapOccupied = snapPointToGridCell(doc, grid.id, { x: 60, y: 60 })
    expect(snapOccupied!.columnStart).toBe(1)
    expect(snapOccupied!.rowStart).toBe(1)
    expect(snapOccupied!.empty).toBe(false)

    // Excluding the dragged child marks its own cell as available.
    const snapSelf = snapPointToGridCell(doc, grid.id, { x: 60, y: 60 }, { excludeChildId: child.id })
    expect(snapSelf!.empty).toBe(true)
    expect(snapPointToGridCell(doc, grid.id, { x: 999, y: 999 })).toBeNull()

    // Mounted CanvasLayoutHandles: divider drag shows live readout and updates tracks; empty cell click snaps selected child.
    await withJsdom(async () => {
      const editor = new Editor(doc)
      editor.select([grid.id])
      const root = createRoot(document.getElementById('root')!)
      try {
        await act(async () => {
          root.render(
            <CanvasLayoutHandles
              editor={editor}
              view={{ x: 0, y: 0, zoom: 1 }}
              size={{ width: 800, height: 600 }}
              visible
              dropTargetCell={{ columnStart: 2, rowStart: 2 }}
            />,
          )
        })
        expect(document.querySelectorAll('[data-testid="grid-empty-cell"]').length).toBe(3)
        expect(document.querySelector('[data-testid="grid-empty-cell"][data-col="2"][data-row="2"][data-drop-target="true"]')).not.toBeNull()

        const divider = document.querySelector<SVGGElement>('[data-testid="grid-col-divider-0"]')!
        const host = document.querySelector<HTMLDivElement>('.canvas-layout-handles')!
        await act(async () => {
          divider.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0, clientX: 180, clientY: 120 }))
        })
        expect(document.querySelector('[data-testid="grid-divider-readout"]')?.textContent).toContain('fr')
        await act(async () => {
          host.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: 210, clientY: 120 }))
        })
        await act(async () => {
          host.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, clientX: 210, clientY: 120 }))
        })
        expect(document.querySelector('[data-testid="grid-divider-readout"]')).toBeNull()
        const updatedCols = editor.state.doc.nodes[grid.id].layout?.gridColumns
        expect(updatedCols?.[0].mode).toBe('flex')
        expect((updatedCols![0] as { value: number }).value).toBeGreaterThan(1)

        // Selecting grid child shows empty drop-zone cells; clicking cell (2, 2) snaps child there.
        await act(async () => { editor.select([child.id]) })
        const targetCell = document.querySelector<SVGRectElement>('[data-testid="grid-empty-cell"][data-col="2"][data-row="2"]')!
        expect(targetCell).not.toBeNull()
        await act(async () => {
          targetCell.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0 }))
        })
        expect(editor.state.doc.nodes[child.id].sizing?.columnStart).toBe(2)
        expect(editor.state.doc.nodes[child.id].sizing?.rowStart).toBe(2)
      } finally {
        await act(async () => root.unmount())
        editor.dispose()
      }
    })
  })
})
