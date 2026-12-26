// Main-canvas Shape Builder (Issue #1510): world/camera hover, drag sweep merge,
// Alt/Option erase, single-click extract, Draw mode M shortcut, visible strokes,
// open divider lines, gradient/image paint space mapping, >16 shapes, cancellable
// session (uiStalls == 0), atomic undo/redo, .fd binary roundtrip, and PNG/SVG export.
// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import { act } from 'react'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { Editor } from './engine'
import {
  blank,
  effect,
  node,
  paint,
  stroke,
  validateDocument,
  type DesignDocument,
} from './model'
import { ShapeBuilderCanvasOverlay } from './ShapeBuilderCanvasOverlay'
import {
  applyShapeBuilder,
  createShapeBuilderSession,
  previewShapeBuilder,
  ShapeBuilderCancelledError,
  type ShapeBuilderResponse,
} from './shape-builder'
import {
  resolveShortcut,
  shortcutLabel,
  toolShortcutLabel,
  type ShortcutContext,
} from './shortcut-profiles'
import { dispatchEditorShortcut } from './editor-shortcuts'
import { activateTool } from './tool-activation'
import { createEditorDesignAutomation } from './automation'
import { svgSource } from './export'
import { encodeDocumentBinary, decodeDocumentBinary } from './kernel/binfmt'
import { geometry_json, VectorEngine } from './generated/design-kernel/design_kernel'

const EMBEDDED_PNG_URI =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg=='

let dom: any
let root: Root
let mount: HTMLElement
const editors: Editor[] = []

beforeEach(async () => {
  dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://design.invalid/' })
  for (const name of [
    'window',
    'document',
    'navigator',
    'Element',
    'HTMLElement',
    'SVGElement',
    'Node',
    'Event',
    'MouseEvent',
    'KeyboardEvent',
  ]) {
    vi.stubGlobal(name, name === 'window' ? dom.window : dom.window[name])
  }
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const { createRoot } = await import('react-dom/client')
  mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
})

afterEach(async () => {
  await act(async () => root.unmount())
  editors.splice(0).forEach((e) => e.dispose())
  dom.window.close()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function makeEditor(doc: DesignDocument) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

async function flushMicrotasks() {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
  })
}

function dispatchCanvasPointer(
  svg: SVGSVGElement,
  type: string,
  worldX: number,
  worldY: number,
  view: { x: number; y: number; zoom: number },
  altKey = false,
) {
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
  const clientX = worldX * view.zoom + view.x
  const clientY = worldY * view.zoom + view.y
  svg.dispatchEvent(
    new dom.window.MouseEvent(type, {
      clientX,
      clientY,
      button: 0,
      buttons: type === 'pointerup' ? 0 : 1,
      altKey,
      bubbles: true,
      cancelable: true,
    }),
  )
}

function renderSceneRgba(doc: DesignDocument, width: number, height: number): Uint8Array {
  const engine = new VectorEngine()
  try {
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

function renderScenePng(doc: DesignDocument, width: number, height: number): Uint8Array {
  const engine = new VectorEngine()
  try {
    engine.load_document(JSON.stringify(doc))
    return engine.render_png(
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

describe('Issue #1510: Main-Canvas Shape Builder, Paint/Stroke Inputs & Cancellable Session', () => {
  test('Figma Draw M shortcut activates main-canvas shape-builder tool without mutating document', async () => {
    const doc = blank('Draw Shortcut')
    const a = node('rectangle', 0, 0, 100, 100)
    const b = node('ellipse', 50, 0, 100, 100)
    doc.nodes = { [a.id]: a, [b.id]: b }
    doc.pages[0].children = [a.id, b.id]
    const editor = makeEditor(doc)
    editor.select([a.id, b.id])

    const drawCtx: ShortcutContext = {
      profile: 'figma-like',
      platform: 'mac',
      uiMode: 'figma',
      figmaDraw: true,
    }
    const designCtx: ShortcutContext = { ...drawCtx, figmaDraw: false }
    const sketchCtx: ShortcutContext = {
      profile: 'sketch-like',
      platform: 'mac',
      uiMode: 'sketch',
    }

    const keyM = {
      key: 'm',
      code: 'KeyM',
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      shiftKey: false,
      repeat: false,
      isComposing: false,
      defaultPrevented: false,
      target: null,
      preventDefault: vi.fn(),
    }

    expect(resolveShortcut(keyM, drawCtx)?.command).toBe('set-tool-shape-builder')
    expect(shortcutLabel('set-tool-shape-builder', drawCtx)).toBe('M')
    expect(toolShortcutLabel('shape-builder', drawCtx)).toBe('M')
    expect(resolveShortcut(keyM, designCtx)).toBeNull()
    expect(resolveShortcut(keyM, sketchCtx)).toBeNull()

    const before = editor.state.doc
    expect(await dispatchEditorShortcut(editor, keyM, drawCtx)).toBe(true)
    expect(editor.state.tool).toBe('shape-builder')
    expect(editor.state.doc).toBe(before)
    expect(editor.canUndo).toBe(false)
  })

  test('main-canvas world/camera hover, drag sweep merge, Alt erase, live commits, Escape keeping work, and explicit Revert', async () => {
    const doc = blank('Main Canvas Session')
    // Clipped Artboard/Frame + unselected reference layer that MUST stay intact
    const background = node('frame', -50, -50, 400, 300)
    background.name = 'Context Artboard'
    const refBadge = node('ellipse', 310, 10, 40, 40)
    refBadge.name = 'Unselected Reference'
    const a = node('rectangle', 20, 20, 100, 100)
    a.fills = [paint('#3b82f6')]
    const b = node('rectangle', 70, 20, 100, 100)
    b.fills = [paint('#10b981')]
    const c = node('rectangle', 130, 20, 70, 100)
    c.fills = [paint('#f59e0b')]
    background.children = [refBadge.id, a.id, b.id, c.id]
    doc.nodes = {
      [background.id]: background,
      [refBadge.id]: refBadge,
      [a.id]: a,
      [b.id]: b,
      [c.id]: c,
    }
    doc.pages[0].children = [background.id]

    const editor = makeEditor(doc)
    editor.select([a.id, b.id, c.id])
    editor.set({ tool: 'shape-builder', view: { x: 140, y: -30, zoom: 2.25 } })
    const view = editor.state.view
    const before = editor.state.doc

    await act(async () => {
      root.render(
        <ShapeBuilderCanvasOverlay editor={editor} view={view} size={{ width: 800, height: 600 }} />,
      )
    })
    await flushMicrotasks()

    const svg = document.querySelector<SVGSVGElement>('[data-testid="shape-builder-canvas-svg"]')!
    expect(svg).not.toBeNull()
    const worldGroup = document.querySelector('[data-testid="shape-builder-world-group"]')!
    expect(worldGroup.getAttribute('transform')).toBe('translate(140 -30) scale(2.25)')

    // 5 planar regions across 3 overlapping rectangles inside clipped Context Artboard
    expect(document.querySelectorAll('[data-region-id]')).toHaveLength(5)

    // 1) Hover in zoomed/panned screen coordinates highlights candidate region in world space
    // Context Artboard is at (-50, -50), so local (20, 20)..(120, 120) is world (-30, -30)..(70, 70)
    await act(async () => {
      dispatchCanvasPointer(svg, 'pointermove', -10, 10, view)
    })
    expect(document.querySelectorAll('[data-region-hovered="true"]')).toHaveLength(1)

    // 2) Drag sweep across left + overlap regions commits immediately to editor.state.doc (#3109)
    await act(async () => {
      dispatchCanvasPointer(svg, 'pointerdown', -15, 10, view, false)
      dispatchCanvasPointer(svg, 'pointermove', 35, 10, view, false)
    })
    expect(document.querySelectorAll('[data-region-swept="true"]').length).toBeGreaterThanOrEqual(2)
    expect(document.querySelector('[data-testid="shape-builder-sweep-trail"]')).not.toBeNull()
    await act(async () => {
      dispatchCanvasPointer(svg, 'pointerup', 35, 10, view, false)
      await Promise.resolve()
      await Promise.resolve()
    })
    await flushMicrotasks()

    // Live commit updated editor.state.doc immediately with 4 regions
    expect(editor.state.doc).not.toBe(before)
    expect(editor.canUndo).toBe(true)
    const afterMergeDoc = editor.state.doc
    expect(editor.state.doc.nodes[background.id].children).toHaveLength(5) // refBadge + 4 live regions
    expect(document.querySelectorAll('[data-region-id]')).toHaveLength(4)

    // 3) Hold Alt/Option and click rightmost region (local 170..200 -> world 120..150) to erase live in SAME session
    await act(async () => {
      dispatchCanvasPointer(svg, 'pointerdown', 135, 10, view, true)
      dispatchCanvasPointer(svg, 'pointerup', 135, 10, view, true)
      await Promise.resolve()
      await Promise.resolve()
    })
    await flushMicrotasks()
    expect(editor.state.doc).not.toBe(afterMergeDoc)
    expect(document.querySelectorAll('[data-region-id]')).toHaveLength(3)

    // 4) Press Enter -> exits cleanly to select keeping all live commits
    await act(async () => {
      window.dispatchEvent(
        new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
      )
    })
    expect(editor.state.tool).toBe('select')
    expect(editor.state.doc.nodes[background.id]).toBeDefined()
    expect(editor.state.doc.nodes[refBadge.id]).toBeDefined()
    // refBadge + 3 built regions inside Context Artboard
    expect(editor.state.doc.nodes[background.id].children).toHaveLength(4)
    expect(editor.state.doc.nodes[background.id].children[0]).toBe(refBadge.id)
    expect(editor.canUndo).toBe(true)

    // MCP vector.export produces clean editable SVG for the committed vectors
    const solidApi = createEditorDesignAutomation(editor)
    const solidSvg = solidApi.execute({ method: 'vector.export' })
    expect(solidSvg.ok).toBe(true)
    if (solidSvg.ok) {
      expect((solidSvg.result as { content: string }).content).toContain('<svg')
      expect((solidSvg.result as { content: string }).content).toContain('<path')
    }

    // Two per-gesture undo steps step cleanly back: erase -> merge -> exact original document
    editor.undo()
    expect(editor.state.doc).toBe(afterMergeDoc)
    editor.undo()
    expect(editor.state.doc).toBe(before)
    expect(editor.canUndo).toBe(false)

    // 5) Re-enter Shape Builder, sweep to merge live, press Escape mid-drag (cancels trail only),
    //    then press Escape while idle -> exits cleanly to select KEEPING completed merge (#3109)
    editor.select([a.id, b.id, c.id])
    editor.set({ tool: 'shape-builder' })
    await act(async () => {
      root.render(
        <ShapeBuilderCanvasOverlay editor={editor} view={view} size={{ width: 800, height: 600 }} />,
      )
    })
    await flushMicrotasks()
    const svg2 = document.querySelector<SVGSVGElement>('[data-testid="shape-builder-canvas-svg"]')!
    await act(async () => {
      dispatchCanvasPointer(svg2, 'pointerdown', -15, 10, view, false)
      dispatchCanvasPointer(svg2, 'pointermove', 45, 10, view, false)
    })
    // Escape mid-sweep cancels ONLY the active drag trail and stays in shape-builder
    await act(async () => {
      window.dispatchEvent(
        new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
      )
    })
    expect(editor.state.tool).toBe('shape-builder')
    expect(editor.state.doc).toBe(before)
    expect(document.querySelector('[data-testid="shape-builder-sweep-trail"]')).toBeNull()

    // Now complete a merge sweep, then press Escape while idle -> keeps the merge!
    await act(async () => {
      dispatchCanvasPointer(svg2, 'pointerdown', -15, 10, view, false)
      dispatchCanvasPointer(svg2, 'pointermove', 45, 10, view, false)
      dispatchCanvasPointer(svg2, 'pointerup', 45, 10, view, false)
      await Promise.resolve()
      await Promise.resolve()
    })
    await flushMicrotasks()
    const mergedDoc = editor.state.doc
    expect(mergedDoc).not.toBe(before)
    await act(async () => {
      window.dispatchEvent(
        new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
      )
    })
    expect(editor.state.tool).toBe('select')
    expect(editor.state.doc).toBe(mergedDoc)
    expect(editor.canUndo).toBe(true)

    // 6) Explicit Cancel/Revert button undoes session steps and restores pre-session state
    editor.undo()
    expect(editor.state.doc).toBe(before)
    editor.select([a.id, b.id, c.id])
    editor.set({ tool: 'shape-builder' })
    await act(async () => {
      root.render(
        <ShapeBuilderCanvasOverlay key="revert-session" editor={editor} view={view} size={{ width: 800, height: 600 }} />,
      )
    })
    await flushMicrotasks()
    const svg3 = document.querySelector<SVGSVGElement>('[data-testid="shape-builder-canvas-svg"]')!
    await act(async () => {
      dispatchCanvasPointer(svg3, 'pointerdown', -15, 10, view, false)
      dispatchCanvasPointer(svg3, 'pointermove', 45, 10, view, false)
      dispatchCanvasPointer(svg3, 'pointerup', 45, 10, view, false)
      await Promise.resolve()
      await Promise.resolve()
    })
    await flushMicrotasks()
    expect(editor.state.doc).not.toBe(before)
    const cancelBtn = document.querySelector<HTMLButtonElement>('[data-testid="shape-builder-cancel"]')!
    await act(async () => {
      cancelBtn.click()
    })
    expect(editor.state.tool).toBe('select')
    expect(editor.state.doc).toBe(before)
    expect(editor.canUndo).toBe(false)
  })

  test('single-click region extraction and tool-switch commit preserve FD binary and SVG/PNG exports', async () => {
    const doc = blank('Extract And Export')
    const gradCircle = node('ellipse', 10, 10, 120, 120)
    gradCircle.fills = [
      {
        ...paint('#2563eb'),
        kind: 'radial',
        angle: 30,
        stops: [
          { offset: 0, color: '#38bdf8' },
          { offset: 1, color: '#1d4ed8' },
        ],
      },
    ]
    gradCircle.strokes = [{ ...stroke('#0f172a', 6), align: 'outside', visible: true }]
    gradCircle.effects = [effect('blur')]

    const imgRect = node('rectangle', 70, 10, 100, 120)
    imgRect.fills = [
      {
        ...paint('#ffffff'),
        kind: 'image',
        image: EMBEDDED_PNG_URI,
        fit: 'cover',
      },
    ]

    const divider = node('line', 0, 70, 200, 0)
    divider.fills = []
    divider.strokes = [stroke('#ef4444', 2)]

    doc.nodes = {
      [gradCircle.id]: gradCircle,
      [imgRect.id]: imgRect,
      [divider.id]: divider,
    }
    doc.pages[0].children = [gradCircle.id, imgRect.id, divider.id]

    const editor = makeEditor(doc)
    editor.select([gradCircle.id, imgRect.id, divider.id])
    editor.set({ tool: 'shape-builder' })
    const view = { x: 0, y: 0, zoom: 1 }

    await act(async () => {
      root.render(
        <ShapeBuilderCanvasOverlay editor={editor} view={view} size={{ width: 800, height: 600 }} />,
      )
    })
    await flushMicrotasks()

    // Explicit non-silent UI notes for stroke outline expansion, open divider line, and omitted blur effect
    const warnings = document.querySelector('[data-testid="shape-builder-warnings"]')!
    expect(warnings).not.toBeNull()
    expect(warnings.textContent).toContain('可见描边')
    expect(warnings.textContent).toContain('开放路径')
    expect(warnings.textContent).toContain('效果')

    // Single-click inside top-half of overlap extracts that region
    const svg = document.querySelector<SVGSVGElement>('[data-testid="shape-builder-canvas-svg"]')!
    await act(async () => {
      dispatchCanvasPointer(svg, 'pointerdown', 95, 45, view, false)
      dispatchCanvasPointer(svg, 'pointerup', 95, 45, view, false)
      await Promise.resolve()
      await Promise.resolve()
    })
    await flushMicrotasks()

    // Switching tool via activateTool commits the pending Shape Builder session atomically
    await act(async () => {
      await activateTool(editor, 'select')
    })
    expect(editor.state.tool).toBe('select')
    expect(editor.canUndo).toBe(true)

    const committed = editor.state.doc
    expect(() => validateDocument(committed)).not.toThrow()

    // Every generated gradient or image region carries an invertible local paint.transform
    const richNodes = Object.values(committed.nodes).filter((n) =>
      n.fills.some((f) => f.kind === 'radial' || f.kind === 'image'),
    )
    expect(richNodes.length).toBeGreaterThan(0)
    for (const n of richNodes) {
      for (const f of n.fills) {
        if (f.kind === 'radial' || f.kind === 'image') {
          expect(f.transform).toBeDefined()
          expect(f.transform!.every(Number.isFinite)).toBe(true)
        }
      }
    }

    // Full .fd binary save/reopen roundtrip
    const encoded = encodeDocumentBinary(committed)
    const reopened = decodeDocumentBinary(encoded) as DesignDocument
    expect(() => validateDocument(reopened)).not.toThrow()
    expect(Object.keys(reopened.nodes).sort()).toEqual(Object.keys(committed.nodes).sort())

    // Authoritative SVG serializer & Rust PNG raster export verification
    const svgOut = svgSource(committed, committed.pages[0].id)
    expect(svgOut.source).toContain('<svg')
    expect(svgOut.source).toContain('<path')

    const pngBytes = renderScenePng(committed, 220, 180)
    expect(pngBytes.byteLength).toBeGreaterThan(64)
    expect(Array.from(pngBytes.slice(0, 4))).toEqual([0x89, 0x50, 0x4e, 0x47])
  })

  test('linear, radial, angular, and diamond gradients preserve exact world-space rendered pixels across split regions', () => {
    for (const kind of ['linear', 'radial', 'angular', 'diamond'] as const) {
      const doc = blank(`Gradient ${kind}`)
      doc.schemaVersion = 4
      const shape = node('rectangle', 30, 30, 140, 120)
      shape.transform = [0.92, 0.2, -0.2, 0.92, 40, 25]
      shape.fills = [
        {
          ...paint('#ef4444'),
          kind,
          angle: 37,
          stops: [
            { offset: 0, color: '#ef4444' },
            { offset: 0.5, color: '#eab308' },
            { offset: 1, color: '#22c55e' },
          ],
        },
      ]
      doc.nodes[shape.id] = shape
      doc.pages[0].children = [shape.id]
      // Measure rendered RGBA pixels of original unsplit rotated gradient shape first
      const beforeRgba = renderSceneRgba(doc, 240, 220)

      // Now add zero-width open divider line across y=95 and split via Shape Builder
      const cutter = node('line', 0, 95, 240, 0)
      cutter.fills = []
      cutter.strokes = []
      doc.nodes[cutter.id] = cutter
      doc.pages[0].children.push(cutter.id)

      const p = previewShapeBuilder(doc, [shape.id, cutter.id])
      expect(p.regions).toHaveLength(2)
      applyShapeBuilder(doc, p, [p.regions[0].id], 'merge')
      expect(() => validateDocument(doc)).not.toThrow()

      const afterRgba = renderSceneRgba(doc, 240, 220)
      // Sample interior points well away from the y=95 cut seam (top half & bottom half)
      for (const [px, py] of [
        [95, 65],
        [120, 72],
        [90, 125],
        [115, 132],
      ]) {
        const idx = (py * 240 + px) * 4
        expect(beforeRgba[idx + 3]).toBe(255)
        expect(afterRgba[idx + 3]).toBe(255)
        for (let ch = 0; ch < 4; ch++) {
          expect(Math.abs(afterRgba[idx + ch] - beforeRgba[idx + ch])).toBeLessThanOrEqual(1)
        }
      }
    }
  })

  test('cancellable session aborts superseded requests, ignores late responses, and keeps uiStalls == 0', async () => {
    const doc = blank('Cancellable Session')
    const ids: string[] = []
    for (let i = 0; i < 20; i++) {
      const r = node('rectangle', i * 14, (i % 3) * 12, 42, 42)
      doc.nodes[r.id] = r
      ids.push(r.id)
    }
    doc.pages[0].children = [...ids]

    const pendingSignals: AbortSignal[] = []
    let resolveFirst!: (val: ShapeBuilderResponse) => void

    const session = createShapeBuilderSession((payload, signal) => {
      pendingSignals.push(signal)
      if (pendingSignals.length === 1) {
        return new Promise<ShapeBuilderResponse>((resolve, reject) => {
          resolveFirst = resolve
          signal.addEventListener('abort', () => reject(new ShapeBuilderCancelledError()), {
            once: true,
          })
        })
      }
      return Promise.resolve(
        JSON.parse(geometry_json(JSON.stringify(payload))) as ShapeBuilderResponse,
      )
    })

    const firstPromise = session.preview(doc, ids.slice(0, 10))
    const secondPromise = session.preview(doc, ids)

    expect(pendingSignals[0].aborted).toBe(true)
    await expect(firstPromise).rejects.toBeInstanceOf(ShapeBuilderCancelledError)

    resolveFirst?.({ regions: [], networks: [] })
    const second = await secondPromise
    expect(second.regions.length).toBeGreaterThan(20)
    expect(session.stats.cancelledRequests).toBe(1)
    expect(session.stats.completedRequests).toBe(1)
    expect(session.stats.uiStalls).toBe(0)
    session.dispose()
  })
})

test('#7739 shape builder ignores menu Enter, composition Escape and unmounts on read-only', async () => {
  const doc = blank('Shape builder ownership')
  const a = node('rectangle', 0, 0, 100, 100)
  doc.nodes[a.id] = a
  doc.pages[0].children = [a.id]
  const editor = makeEditor(doc)
  editor.select([a.id])
  editor.set({ tool: 'shape-builder' })
  const render = () => root.render(<><button role="menu" /><ShapeBuilderCanvasOverlay editor={editor} view={editor.state.view} size={{width:800,height:600}} /></>)
  await act(async () => render())
  expect(document.querySelector('[data-testid="shape-builder-canvas-svg"]')).not.toBeNull()
  await act(async () => {
    document.querySelector('[role="menu"]')!.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key:'Enter', bubbles:true }))
    window.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key:'Escape', isComposing:true }))
  })
  expect(editor.state.tool).toBe('shape-builder')
  editor.setMutationRestriction('Viewer')
  await act(async () => render())
  expect(document.querySelector('[data-testid="shape-builder-canvas-svg"]')).toBeNull()
})
