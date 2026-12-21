// @vitest-environment jsdom
import { describe, expect, test, vi } from 'vitest'
import { createRoot } from 'react-dom/client'
import { act } from 'react'
import { Editor } from './engine'
import { blank, defaultLayout, defaultSizing, node, paint, stroke, validateDocument } from './model'
import { documentNeedsMaskIntervals, needsMaskIntervals } from './mask-crop'
import { outlineMaskForRendering } from './render-outline-mask'
import { selectedDocument, serializeNodePacket, planNodePaste } from './clipboard-core'
import { svgSource } from './export'
import { replaceTextRange } from './text'
import { layerFindResults, replaceLayerFindText } from './layer-find'
import { boardObjects, resizeTable } from './board-tools'
import { BoardPanel } from './BoardPanel'
import { CanvasGuides } from './CanvasGuides'
import { rulerUnitPreference } from './ruler-units'
import { createShapeBuilderSession, ShapeBuilderCancelledError, type ShapeBuilderPreview } from './shape-builder'

describe('PR 4 regressions (#4581, #4582, #4583)', () => {
  test('#4581 two sibling masks starting at index 0 require intervals, bare-outline mask exports, and stroke-only mask hit-tests stroke ring', () => {
    const doc = blank('Two Sibling Masks')
    const frame = node('frame', 0, 0, 260, 100)
    const m1 = node('rectangle', 10, 10, 80, 80); m1.mask = true
    const r1 = node('rectangle', 0, 0, 120, 100); r1.fills = [paint('#ff0000')]
    const m2 = node('rectangle', 160, 10, 80, 80); m2.mask = true
    const r2 = node('rectangle', 140, 0, 120, 100); r2.fills = [paint('#0000ff')]
    frame.children = [m1.id, r1.id, m2.id, r2.id]
    doc.nodes = Object.fromEntries([frame, m1, r1, m2, r2].map(n => [n.id, n]))
    doc.pages[0].children = [frame.id]
    expect(needsMaskIntervals(doc.nodes, frame.children, false)).toBe(true)
    expect(documentNeedsMaskIntervals(doc)).toBe(true)

    // Bare outline mask (fills: [], strokes: []) still emits white coverage for SVG export.
    const bare = node('rectangle', 0, 0, 50, 50)
    bare.mask = true
    bare.maskType = 'outline'
    bare.fills = []
    bare.strokes = []
    const renderedBare = outlineMaskForRendering(bare)
    expect(renderedBare.fills.length).toBe(1)
    expect(renderedBare.fills[0].color).toBe('#ffffff')
    expect(renderedBare.opacity).toBe(1)

    // Stroke-only alpha mask: visible stroke ring hits, hollow center misses.
    const ringDoc = blank('Stroke Mask')
    const container = node('frame', 0, 0, 200, 200)
    const ringMask = node('rectangle', 20, 20, 160, 160)
    ringMask.mask = true
    ringMask.maskType = 'alpha'
    ringMask.fills = []
    ringMask.strokes = [stroke('#000000', 20)]
    const child = node('rectangle', 0, 0, 200, 200)
    child.fills = [paint('#00ff00')]
    container.children = [ringMask.id, child.id]
    ringDoc.nodes = Object.fromEntries([container, ringMask, child].map(n => [n.id, n]))
    ringDoc.pages[0].children = [container.id]
    const editor = new Editor(ringDoc)
    try {
      // Point on the stroke ring (x=20, y=100) hits the masked child.
      expect(editor.hit({ x: 20, y: 100 }, true)).toBe(child.id)
      // Point in the hollow transparent center (x=100, y=100) misses the masked child.
      expect(editor.hit({ x: 100, y: 100 }, true)).not.toBe(child.id)
    } finally {
      editor.dispose()
    }
  })

  test('#4582 copying attached connector alone detaches safely, copying with endpoints remaps on paste, free connector preserves offset, and SVG exports label', () => {
    const doc = blank('Connector Copy')
    doc.schemaVersion = 23
    const boxA = node('rectangle', 20, 20, 80, 60)
    const boxB = node('rectangle', 240, 20, 80, 60)
    const conn = node('vector', 100, 50, 140, 2)
    conn.text = 'Approved'
    conn.strokes = [stroke('#333333', 2)]
    conn.connector = {
      from: { point: { x: 100, y: 50 }, nodeId: boxA.id, anchor: { x: 1, y: 0.5 } },
      to: { point: { x: 240, y: 50 }, nodeId: boxB.id, anchor: { x: 0, y: 0.5 } },
      style: 'straight',
    }
    doc.nodes = Object.fromEntries([boxA, boxB, conn].map(n => [n.id, n]))
    doc.pages[0].children = [boxA.id, boxB.id, conn.id]
    validateDocument(doc)

    // 1. Copy ONLY the attached connector -> detaches external nodeIds and validates cleanly.
    const solo = selectedDocument(doc, [conn.id], 'Copy')
    const copiedConn = solo.document.nodes[solo.roots[0]]
    expect(copiedConn.connector?.from.nodeId).toBeUndefined()
    expect(copiedConn.connector?.to.nodeId).toBeUndefined()
    expect(copiedConn.connector?.from.point.x).toBeCloseTo(100, 1)
    expect(copiedConn.connector?.to.point.x).toBeCloseTo(240, 1)

    // 2. Copy boxes + connector and paste -> remaps endpoints to newly pasted box IDs.
    const packet = serializeNodePacket(doc, [boxA.id, boxB.id, conn.id])
    const pasted = planNodePaste(doc, packet, { pageId: doc.pages[0].id, mode: 'inPlace' })
    const pastedConnId = pasted.createdRoots.find(id => pasted.candidate.nodes[id]?.connector)!
    const pastedConn = pasted.candidate.nodes[pastedConnId]
    expect(pastedConn.connector?.from.nodeId).toBeTruthy()
    expect(pastedConn.connector?.from.nodeId).not.toBe(boxA.id)
    expect(pastedConn.connector?.to.nodeId).not.toBe(boxB.id)
    expect(pasted.createdRoots).toContain(pastedConn.connector!.from.nodeId!)
    expect(pasted.createdRoots).toContain(pastedConn.connector!.to.nodeId!)

    // 3. Free connector paste via Editor preserves paste offset.
    const editor = new Editor(doc)
    try {
      editor.select([conn.id])
      editor.copy()
      editor.paste()
      const pastedId = editor.state.selection[0]
      const freeCopy = editor.state.doc.nodes[pastedId]
      expect(freeCopy.connector?.from.nodeId).toBeUndefined()
      expect(freeCopy.connector?.from.point.x).toBeCloseTo(110, 1)
      expect(freeCopy.connector?.to.point.x).toBeCloseTo(250, 1)

      // 4. SVG export includes connector label text and pill background.
      const svg = svgSource(editor.state.doc, editor.state.page, { kind: 'page' }, 1, undefined, 'editable').source
      expect(svg).toContain('Approved')
      expect(svg).toContain('connector-label-svg:')
      expect(svg).toContain(':bg')
    } finally {
      editor.dispose()
    }
  })

  test('#4582 shapeBuilder session.pick cancels stale in-flight pick when session cancels', async () => {
    let resolveTransport!: (v: { regions: []; networks: []; hitRegionIds: string[]; cacheId: number }) => void
    const session = createShapeBuilderSession((_req, signal) => new Promise((resolve, reject) => {
      resolveTransport = resolve
      signal?.addEventListener('abort', () => reject(new ShapeBuilderCancelledError()), { once: true })
    }))
    const fakePreview = {
      ids: ['a'],
      parent: 'p',
      position: 0,
      nodes: [],
      fingerprint: 'fp',
      regions: [{ id: 'r1', area: 100, bounds: { x: 0, y: 0, width: 10, height: 10 }, network: { vertices: [], edges: [] }, style: { node: 0 } }],
      warnings: [],
      imageSizes: {},
      cacheRealm: 'custom' as const,
    } as unknown as ShapeBuilderPreview
    const pending = session.pick(fakePreview, { x: 5, y: 5 })
    session.cancel()
    resolveTransport({ regions: [], networks: [], hitRegionIds: ['r1'], cacheId: 99 })
    await expect(pending).rejects.toBeInstanceOf(ShapeBuilderCancelledError)
    session.dispose()
  })

  test('#4583 locked table blocks BoardPanel & resizeTable, fillRows enabled, find/replace coalesces 2100 styled matches and keeps whitespace/text-component matches', () => {
    // 1. Locked table cannot be mutated via resizeTable or BoardPanel controls.
    const tableObj = boardObjects('table', { x: 0, y: 0, width: 200, height: 100 }, 'en', { rows: 2, columns: 2 })
    const doc = blank('Table Test')
    doc.schemaVersion = 23
    for (const n of tableObj.nodes) doc.nodes[n.id] = n
    doc.pages[0].children = [tableObj.root]
    const rootTable = doc.nodes[tableObj.root]
    expect(rootTable.layout?.fillRows).toBe(true)
    expect(doc.nodes[rootTable.children[0]].sizing?.height).toBe('fill')
    rootTable.locked = true

    const editor = new Editor(doc)
    const host = document.createElement('div')
    document.body.appendChild(host)
    const reactRoot = createRoot(host)
    try {
      act(() => {
        reactRoot.render(<BoardPanel editor={editor} node={editor.state.doc.nodes[tableObj.root]} />)
      })
      const addRowBtn = host.querySelector<HTMLButtonElement>('[data-testid="table-add-row"]')!
      expect(addRowBtn.disabled).toBe(true)
      resizeTable(editor, tableObj.root, 3, 2, 'en')
      expect(editor.state.doc.nodes[tableObj.root].board?.rows).toBe(2)

      // Unlock and verify row addition expands height without overflowing.
      editor.updateProperties([tableObj.root], n => { n.locked = false })
      resizeTable(editor, tableObj.root, 3, 2, 'en')
      expect(editor.state.doc.nodes[tableObj.root].board?.rows).toBe(3)
      expect(editor.state.doc.nodes[tableObj.root].height).toBeGreaterThanOrEqual(150)
    } finally {
      act(() => reactRoot.unmount())
      host.remove()
      editor.dispose()
    }

    // 2. replaceTextRange coalesces adjacent identical runs across 2100+ matches without exceeding 4096 runs.
    const rich = node('text', 0, 0, 200, 40)
    rich.text = 'foo '.repeat(2100)
    rich.textRuns = [{ start: 0, end: rich.text.length, weight: 700 }]
    for (let i = 2099; i >= 0; i--) {
      const start = i * 4
      replaceTextRange(rich, start, start + 3, 'bar')
    }
    expect(rich.textRuns!.length).toBe(1)
    expect(rich.text.startsWith('bar bar ')).toBe(true)

    // 3. Find/Replace preserves whitespace queries and includes text components/layers in textOnly mode.
    const findDoc = blank('Find Test')
    const txtComp = node('text', 0, 0, 120, 30)
    txtComp.text = 'hello  world'
    txtComp.component = { variants: {}, properties: {} }
    findDoc.nodes[txtComp.id] = txtComp
    findDoc.pages[0].children = [txtComp.id]
    const compHits = layerFindResults(findDoc, {
      query: '  ',
      scope: 'page',
      pageId: findDoc.pages[0].id,
      matchCase: false,
      wholeWords: false,
      types: new Set(),
      textOnly: true,
    })
    expect(compHits.map(h => h.id)).toEqual([txtComp.id])

    const validFindDoc = blank('Find Replace Whitespace')
    const txtNode = node('text', 0, 0, 120, 30)
    txtNode.text = 'hello  world'
    validFindDoc.nodes[txtNode.id] = txtNode
    validFindDoc.pages[0].children = [txtNode.id]
    const hits = layerFindResults(validFindDoc, {
      query: '  ',
      scope: 'page',
      pageId: validFindDoc.pages[0].id,
      matchCase: false,
      wholeWords: false,
      types: new Set(),
      textOnly: true,
    })
    expect(hits.map(h => h.id)).toEqual([txtNode.id])
    const findEditor = new Editor(validFindDoc)
    try {
      const changed = replaceLayerFindText(findEditor, hits, '  ', ' ', false, false, 'all')
      expect(changed).toBe(1)
      expect(findEditor.state.doc.nodes[txtNode.id].text).toBe('hello world')
    } finally {
      findEditor.dispose()
    }
  })

  test('#4583 CanvasGuides explicit CSS unit input (2in) in inch ruler mode does not double-multiply by 96', () => {
    const doc = blank('Guides Unit')
    doc.pages[0].guides = [{ id: 'g1', axis: 'x', position: 96 }]
    const editor = new Editor(doc)
    editor.set({ rulers: true })
    const prevUnit = rulerUnitPreference.getSnapshot()
    rulerUnitPreference.set('in')
    const host = document.createElement('div')
    document.body.appendChild(host)
    const reactRoot = createRoot(host)
    try {
      act(() => {
        reactRoot.render(
          <CanvasGuides
            editor={editor}
            view={{ x: 0, y: 0, zoom: 1 }}
            size={{ width: 800, height: 600 }}
            intercept={() => false}
          />,
        )
      })
      const layer = host.querySelector<HTMLElement>('.canvas-guide-layer')!
      vi.spyOn(layer, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, right: 800, bottom: 600, width: 800, height: 600, x: 0, y: 0, toJSON() {} } as DOMRect)
      const guideHit = host.querySelector<SVGLineElement>('[data-testid="ruler-guide"] line:nth-of-type(2)')
      expect(guideHit).not.toBeNull()
      Object.assign(guideHit!, { setPointerCapture: () => {}, releasePointerCapture: () => {} })
      Object.assign(layer, { setPointerCapture: () => {}, releasePointerCapture: () => {} })
      act(() => {
        guideHit!.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0, clientX: 96, clientY: 100 }))
        layer.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, button: 0, clientX: 96, clientY: 100 }))
      })
      const posInput = host.querySelector<HTMLInputElement>('.guide-properties input')
      expect(posInput).not.toBeNull()
      act(() => {
        posInput!.focus()
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
        setter.call(posInput!, '2in')
        posInput!.dispatchEvent(new Event('input', { bubbles: true }))
        posInput!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
      })
      // 2in must evaluate to 192 px (NOT 192 * 96 = 18432 px!).
      expect(editor.state.doc.pages[0].guides![0].position).toBeCloseTo(192, 2)
    } finally {
      rulerUnitPreference.set(prevUnit)
      act(() => reactRoot.unmount())
      host.remove()
      editor.dispose()
    }
  })
})
