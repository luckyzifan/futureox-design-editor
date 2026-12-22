import { afterEach, describe, expect, it, vi } from 'vitest'
import { Editor } from './engine'
import { blank, node, paint, stroke } from './model'
import { rotatedFrameViewport, orderedSketchMask } from './export-metadata'
import { allParents, primitivePoints, scene } from './geometry'
import { numericExpression } from './numeric-expression'
import { rememberNodeFlipAxis, preferredNodeFlipAxis, decomposeLayerMatrix } from './rotation-field'
import { scaleInputFactor, prepareSelectionScaleBake } from './selection-scale'
import { roundSelectionToPixels, fitSelectionToPixelBounds } from './sketch-pixel-alignment'
import { planArrangement } from './commands/arrangement-plan'
import { quadTransformPatch } from './quad-transform'
import { nearestGeometrySnap } from './snap-to-geometry'
import { computeGridOccupancy, mutateGridTrackCount, resizeGridTrack } from './canvas-layout-handles'
import { arrangePatches } from './align-engine'
import { opaqueHexColor, commitPaintReadout } from './color-field'
import { dispatchEditorCommand } from './editor-commands'
import { applyTextLinkToNodes, validateTextLinkUrl } from './TextLinkDialog'

const editors: Editor[] = []
afterEach(() => {
  for (const e of editors.splice(0)) e.dispose()
})

describe('open-issues client regressions (#4942-#4959)', () => {
  it('#4942 & #4951 rotatedFrameViewport keeps bounds origin at 0 with stroke expansion, and nodeBounds keeps exact span at 1e6', () => {
    const doc = blank('Export & Geometry')
    const frame = node('frame', 100, 100, 100, 100)
    frame.strokes = [{ ...stroke('#000000', 10), align: 'outside' }]
    const rad = Math.PI / 4
    frame.transform = [Math.cos(rad), Math.sin(rad), -Math.sin(rad), Math.cos(rad), 100, 100]
    doc.nodes[frame.id] = frame
    doc.pages[0].children = [frame.id]

    const vp = rotatedFrameViewport(frame, frame.transform)
    expect(vp).toBeDefined()
    expect(vp!.bounds.x).toBe(0)
    expect(vp!.bounds.y).toBe(0)
    // Frame-local viewport expands symmetrically by 10px outside stroke -> 120x120 at origin (0, 0)
    expect(vp!.bounds.width).toBeCloseTo(120, 4)
    expect(vp!.bounds.height).toBeCloseTo(120, 4)

    const far = node('rectangle', 1e6, 1e6, 0.125, 0.25)
    doc.nodes[far.id] = far
    doc.pages[0].children.push(far.id)
    const farBounds = scene(doc, doc.pages[0].id).find(e => e.id === far.id)!.bounds
    expect(farBounds.width).toBeCloseTo(0.125, 10)
    expect(farBounds.height).toBeCloseTo(0.25, 10)

    const rect = node('rectangle', 0, 0, 100, 100)
    rect.radii = [20, 20, 20, 20]
    rect.smoothing = 0.6
    const pts = primitivePoints(rect)
    expect(pts.length).toBeGreaterThan(8)
  })

  it('#4943 & #4949 numericExpression treats * 50% as ratio and rotation flip axis stays sticky past 90deg', () => {
    expect(numericExpression('200 * 50%', 200)).toBeCloseTo(100, 6)
    expect(numericExpression('200 / 50%', 200)).toBeCloseTo(400, 6)
    expect(numericExpression('*= 50%', 200)).toBeCloseTo(100, 6)

    const id = 'flipped-node-4949'
    rememberNodeFlipAxis(id, 'h')
    // A horizontally flipped node rotated by 120deg has negative determinant
    const a = (120 * Math.PI) / 180
    const m: [number, number, number, number, number, number] = [
      -Math.cos(a), -Math.sin(a), -Math.sin(a), Math.cos(a), 0, 0,
    ]
    const pref = preferredNodeFlipAxis(id, m)
    expect(pref).toBe('h')
    const dec = decomposeLayerMatrix(m, pref)
    expect(dec.flipH).toBe(true)
    expect(dec.rotation).toBeCloseTo(120, 3)
  })

  it('#4943 & #4950 scaleInputFactor supports relative shorthand and prepareSelectionScaleBake scales layoutGrid, repeat, and guides', () => {
    expect(scaleInputFactor('*2', 100)).toBeCloseTo(2, 6)
    expect(scaleInputFactor('/2', 100)).toBeCloseTo(0.5, 6)
    expect(scaleInputFactor('200%', 100)).toBeCloseTo(2, 6)

    const doc = blank('Scale bake')
    const frame = node('frame', 0, 0, 100, 100)
    frame.layoutGrid = { visible: true, axis: 'uniform', sectionSize: 10, count: 12, gutter: 8, margin: 4, alignment: 'stretch', color: '#ff0000', opacity: 0.2 }
    frame.repeat = { count: 3, translation: { x: 10, y: 20 }, pivot: { x: 5, y: 6 }, rotation: 0, scale: { x: 1, y: 1 } }
    frame.guides = [{ id: 'g1', axis: 'x', position: 20 }]
    const text = node('text', 0, 0, 100, 20)
    text.text = 'Hi'
    text.fontSize = 16
    text.textStyle = { ...text.textStyle!, lineHeightPixels: 20, letterSpacing: 1 }
    frame.children = [text.id]
    doc.nodes[frame.id] = frame
    doc.nodes[text.id] = text
    doc.pages[0].children = [frame.id]

    const baked = prepareSelectionScaleBake(doc, doc.pages[0].id, [frame.id], 2, 0)
    const scaledFrame = baked.patches[frame.id]
    expect(scaledFrame?.layoutGrid?.sectionSize).toBeCloseTo(20, 4)
    expect(scaledFrame?.layoutGrid?.gutter).toBeCloseTo(16, 4)
    expect(scaledFrame?.repeat?.translation).toEqual({ x: 20, y: 40 })
    expect(scaledFrame?.repeat?.pivot).toEqual({ x: 10, y: 12 })
    expect(scaledFrame?.guides?.[0]?.position).toBeCloseTo(40, 4)
  })

  it('#4944 & #4948 pixel rounding does not teleport, rotated fit stays orthogonal, wide inner layer arrange avoids overlap, and quad bowtie fails closed', () => {
    const doc = blank('Pixel & Arrange')
    const rot = node('rectangle', 10.3, 20.7, 100, 50)
    const rad = Math.PI / 6
    rot.transform = [Math.cos(rad), Math.sin(rad), -Math.sin(rad), Math.cos(rad), 10.3, 20.7]
    doc.nodes[rot.id] = rot
    doc.pages[0].children = [rot.id]
    const editor = new Editor(doc)
    editors.push(editor)
    editor.select([rot.id])

    roundSelectionToPixels(editor)
    const roundedTransform = editor.authoredDocument.nodes[rot.id].transform
    expect(Math.abs(roundedTransform[4] - 10.3)).toBeLessThan(2)
    expect(Math.abs(roundedTransform[5] - 20.7)).toBeLessThan(2)

    fitSelectionToPixelBounds(editor)
    const [a, b, c, d] = editor.authoredDocument.nodes[rot.id].transform
    // Columns must stay orthogonal (dot product ~= 0, no parallelogram shear)
    expect(Math.abs(a * c + b * d)).toBeLessThan(1e-6)

    // Wide inner layer owns maxEnd
    const plan = planArrangement('core-selection', [
      { x: 0, y: 0, width: 20, height: 20 },
      { x: 10, y: 0, width: 100, height: 20 },
      { x: 50, y: 0, width: 20, height: 20 },
    ], 'x', 'distribute')
    expect(plan).not.toBeNull()
    expect(plan!.offsets[2].x).not.toBe(0)

    // Bowtie quad fails closed (throws instead of producing NaN/Infinity)
    const rect = node('rectangle', 0, 0, 100, 100)
    expect(() => quadTransformPatch(rect, [
      { x: 0, y: 0 },
      { x: 100, y: 100 },
      { x: 100, y: 0 },
      { x: 0, y: 100 },
    ])).toThrow()

    // Bezier snap points exclude off-curve handles
    const vecDoc = blank('Snap bezier')
    const vec = node('vector', 0, 0, 100, 100)
    vec.vectorGeometry = {
      fillRule: 'nonzero',
      fill: [
        { move: [0, 0] },
        { cubic: [30, 99, 70, 99, 100, 0] },
      ],
    }
    vecDoc.nodes[vec.id] = vec
    vecDoc.pages[0].children = [vec.id]
    const parents = allParents(vecDoc)
    const handleSnap = nearestGeometrySnap({
      doc: vecDoc, pageId: vecDoc.pages[0].id, parents, excludeId: 'other',
      point: { x: 30, y: 99 }, radius: 5,
    })
    expect(handleSnap).toBeNull()
    const anchorSnap = nearestGeometrySnap({
      doc: vecDoc, pageId: vecDoc.pages[0].id, parents, excludeId: 'other',
      point: { x: 100, y: 0 }, radius: 5,
    })
    expect(anchorSnap?.kind).toBe('vertex')
    expect(anchorSnap?.point.x).toBeCloseTo(100, 4)
  })

  it('#4945 reorder in first-on-top auto-layout moves forward without inversion', () => {
    const doc = blank('Auto layout reorder')
    doc.schemaVersion = 31
    const stack = node('frame', 0, 0, 300, 100)
    stack.layout = {
      mode: 'horizontal', padding: [0, 0, 0, 0], gap: 10, lineGap: 0,
      align: 'start', justify: 'start', wrap: false,
      stackingOrder: 'first-on-top', columns: 1, fillRows: false,
    }
    const a = node('rectangle', 0, 0, 50, 50)
    const b = node('rectangle', 60, 0, 50, 50)
    const c = node('rectangle', 120, 0, 50, 50)
    stack.children = [a.id, b.id, c.id]
    doc.nodes[stack.id] = stack
    doc.nodes[a.id] = a
    doc.nodes[b.id] = b
    doc.nodes[c.id] = c
    doc.pages[0].children = [stack.id]
    const editor = new Editor(doc)
    editors.push(editor)
    editor.select([a.id])
    editor.reorder('forward')
    expect(editor.authoredDocument.nodes[stack.id].children).toEqual([b.id, a.id, c.id])
  })

  it('#4946 CSS Grid occupancy never drops rowStart-only items, preserves implicit flex tracks, and defaults new rows to hug', () => {
    const doc = blank('Grid handles')
    const grid = node('frame', 0, 0, 200, 200)
    grid.layout = {
      mode: 'grid', padding: [0, 0, 0, 0], gap: 0, lineGap: 0,
      align: 'start', justify: 'start', wrap: false,
      columns: 2, fillRows: false,
    }
    const c1 = node('rectangle', 0, 0, 50, 50)
    c1.sizing = { ...c1.sizing!, columnStart: 1, rowStart: 1 }
    const c2 = node('rectangle', 0, 0, 50, 50)
    c2.sizing = { ...c2.sizing!, columnStart: 2, rowStart: 1 }
    const c3 = node('rectangle', 0, 0, 50, 50)
    c3.sizing = { ...c3.sizing!, rowStart: 1 } // Row 1 is full — must spill to row 2 instead of dropping!
    grid.children = [c1.id, c2.id, c3.id]
    doc.nodes[grid.id] = grid
    doc.nodes[c1.id] = c1
    doc.nodes[c2.id] = c2
    doc.nodes[c3.id] = c3
    doc.pages[0].children = [grid.id]

    const occ = computeGridOccupancy(doc, grid.id)
    expect(occ.rows).toBeGreaterThanOrEqual(2)
    expect(occ.occupied[1][0]).toBe(true)

    const resized = resizeGridTrack(grid.layout!, 'col', 0, 20, [100, 100])
    const col0 = resized.gridColumns?.[0], col1 = resized.gridColumns?.[1]
    expect(col0?.mode).toBe('flex')
    expect(col1?.mode).toBe('flex')
    if (col0?.mode === 'flex' && col1?.mode === 'flex') {
      expect(col0.value).toBeCloseTo(1.2, 2)
      expect(col1.value).toBeCloseTo(0.8, 2)
    }

    const grown = mutateGridTrackCount(grid.layout!, 'row', 1, 2)
    expect(grown.gridRows).toHaveLength(3)
    expect(grown.gridRows?.[2]).toEqual({ mode: 'hug' })
  })

  it('#4947 arrangePatches fails closed atomically when any selected top-level layer is locked', () => {
    const doc = blank('Arrange locked')
    const a = node('rectangle', 0, 0, 40, 40)
    const b = node('rectangle', 80, 0, 40, 40)
    b.locked = true
    const c = node('rectangle', 200, 0, 40, 40)
    doc.nodes[a.id] = a
    doc.nodes[b.id] = b
    doc.nodes[c.id] = c
    doc.pages[0].children = [a.id, b.id, c.id]
    expect(arrangePatches(doc, doc.pages[0].id, [a.id, b.id, c.id], 'distribute-horizontal')).toBeNull()
  })

  it('#4952 Display P3 <-> sRGB color conversions apply color gamut matrix instead of raw channel copy', () => {
    const committed = commitPaintReadout('#ff0000', 'color(display-p3 0.2 0.3 0.4 / 0.5)')
    expect(committed).toMatch(/^color\(display-p3 0\.91\d* 0\.20\d* 0\.13\d* \/ 0\.5\)$/)
    const hex = opaqueHexColor('color(display-p3 0.9175 0.2003 0.1386)')
    expect(hex?.toLowerCase()).toBe('#ff0000')
  })

  it('#4959 orderedSketchMask admits outline masks without maskChain in pass-through groups', () => {
    const mask = node('vector', 0, 0, 24, 24)
    mask.mask = true
    mask.maskType = 'outline'
    mask.fills = [paint('#000000')]
    expect(orderedSketchMask(mask)).toBe(true)
  })

  it('#4956 text-create-link opens in-app dialog without calling window.prompt and validates/applies links', async () => {
    const doc = blank('Text link')
    const t = node('text', 0, 0, 120, 24)
    t.text = 'Open Docs'
    doc.nodes[t.id] = t
    doc.pages[0].children = [t.id]
    const editor = new Editor(doc)
    editors.push(editor)
    editor.select([t.id])

    const promptSpy = vi.fn(() => { throw new Error('prompt() is not supported.') })
    const origPrompt = typeof window !== 'undefined' ? window.prompt : undefined
    if (typeof window !== 'undefined') {
      Object.defineProperty(window, 'prompt', { value: promptSpy, configurable: true, writable: true })
    }
    try {
      await dispatchEditorCommand(editor, 'text-create-link')
      expect(promptSpy).not.toHaveBeenCalled()
    } finally {
      if (typeof window !== 'undefined') {
        Object.defineProperty(window, 'prompt', { value: origPrompt, configurable: true, writable: true })
      }
    }

    expect(validateTextLinkUrl('javascript:alert(1)')).toEqual({ ok: false })
    expect(validateTextLinkUrl('https://futureox.design')).toEqual({ ok: true, url: 'https://futureox.design' })
    expect(applyTextLinkToNodes(editor, [t.id], 'https://futureox.design')).toBe(true)
    expect(editor.authoredDocument.nodes[t.id].textRuns?.[0]?.link).toBe('https://futureox.design')
    expect(applyTextLinkToNodes(editor, [t.id], '')).toBe(true)
    expect(editor.authoredDocument.nodes[t.id].textRuns?.some(r => r.link)).toBeFalsy()
  })
})
