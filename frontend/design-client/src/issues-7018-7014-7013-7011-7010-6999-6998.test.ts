import { zlibSync } from 'fflate'
import { afterEach, describe, expect, test } from 'vitest'
import { Editor } from './engine'
import {
  canEditBitmapSelection,
  canResizeBitmapToOriginalSize,
  commitEditedBitmapToLayer,
  encodeRgbaToPngDataUrl,
  isBitmapLayer,
  primaryImageFill,
  resizeSelectionToOriginalSize,
} from './bitmap-pixel-edit'
import * as Components from './components'
import { convertFigmaContainerType } from './editor-commands'
import { emptySystem } from './design-system'
import { epsFromSvg } from './export-eps'
import { allParents, apply, worldMatrix } from './geometry'
import { geometry_json } from './generated/design-kernel/design_kernel'
import { interfacePreference } from './interface-preference'
import { decodeDocumentBinary, encodeDocumentBinary } from './kernel/binfmt'
import {
  blank,
  defaultLayout,
  defaultSizing,
  effect,
  node,
  paint,
  stroke,
  validateDocument,
  type DesignDocument,
  type DesignNode,
} from './model'
import { bakeRepeatsInDocument } from './repeat-transforms'
import { applyShapeBuilder, collectFlattenTargets, previewShapeBuilder } from './shape-builder'
import { applySketchLayerStyle } from './sketch-layer-style'
import { bytesToBase64 } from './shared/encoding'
import { crc32 } from './shared/checksums'
import { applyEraserEdits, eraseFilledNetwork, planVectorEraser } from './vector-eraser'

const editors: Editor[] = []
const initialPreference = interfacePreference.getSnapshot()

afterEach(() => {
  for (const editor of editors.splice(0)) editor.dispose()
  interfacePreference.set(initialPreference)
})

function makeEditor(doc: DesignDocument) {
  const editor = new Editor(doc)
  editors.push(editor)
  Object.assign(editor, {
    runGeometry: async (payload: unknown) => JSON.parse(geometry_json(JSON.stringify(payload))),
  })
  return editor
}

function makeSolidPngDataUrl(width: number, height: number, r: number, g: number, b: number, a = 255): string {
  const rgba = new Uint8ClampedArray(width * height * 4)
  for (let i = 0; i < width * height; i++) {
    rgba[i * 4] = r
    rgba[i * 4 + 1] = g
    rgba[i * 4 + 2] = b
    rgba[i * 4 + 3] = a
  }
  return encodeRgbaToPngDataUrl(rgba, width, height)
}

function makePngChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length)
  const view = new DataView(out.buffer)
  view.setUint32(0, data.length, false)
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i)
  out.set(data, 8)
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)), false)
  return out
}

function makeRawPngWithTrns(
  width: number,
  height: number,
  colorType: 0 | 2,
  scanlines: Uint8Array,
  trnsPayload: Uint8Array,
): string {
  const sig = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  const ihdr = new Uint8Array(13)
  const ihdrView = new DataView(ihdr.buffer)
  ihdrView.setUint32(0, width, false)
  ihdrView.setUint32(4, height, false)
  ihdr[8] = 8
  ihdr[9] = colorType
  const idat = zlibSync(scanlines)
  const parts = [
    sig,
    makePngChunk('IHDR', ihdr),
    makePngChunk('tRNS', trnsPayload),
    makePngChunk('IDAT', idat),
    makePngChunk('IEND', new Uint8Array(0)),
  ]
  const total = parts.reduce((sum, p) => sum + p.length, 0)
  const bytes = new Uint8Array(total)
  let offset = 0
  for (const part of parts) {
    bytes.set(part, offset)
    offset += part.length
  }
  return `data:image/png;base64,${bytesToBase64(bytes)}`
}

// ---------------------------------------------------------------------------
// Issue #7018: Auto-layout & CSS Grid structural boundaries
// ---------------------------------------------------------------------------
describe('#7018 auto-layout and CSS Grid structural boundaries on bake-repeat, ungroup, and combine-variants', () => {
  test('bake-repeat in Auto Layout inherits absolute sizing & constraints and clears child zombie sizing with undo roundtrip', () => {
    const doc = blank('bake-repeat-al')
    doc.schemaVersion = 38
    const al = node('frame', 0, 0, 320, 120)
    al.name = 'ALForBake'
    al.layout = { ...defaultLayout(), mode: 'horizontal', gap: 12, padding: [10, 10, 10, 10] }
    const fillCard = node('rectangle', 0, 0, 100, 80)
    fillCard.name = 'FillCard'
    fillCard.sizing = { ...defaultSizing(), width: 'fill', height: 'fill' }
    const rep = node('rectangle', 240, 12, 20, 20)
    rep.name = 'BakeInAL'
    rep.sizing = { ...defaultSizing(), width: 'fixed', height: 'fixed', absolute: true }
    rep.constraints = { horizontal: 'end', vertical: 'start', referenceWidth: 320, referenceHeight: 120 }
    rep.repeat = { count: 4, translation: { x: 10, y: 0 }, pivot: { x: 250, y: 22 }, rotation: 0, scale: { x: 1, y: 1 } }
    al.children = [fillCard.id, rep.id]
    doc.nodes = { [al.id]: al, [fillCard.id]: fillCard, [rep.id]: rep }
    doc.pages[0].children = [al.id]

    const editor = makeEditor(doc)
    const beforeFillWidth = editor.state.doc.nodes[fillCard.id].width
    const beforeBytes = encodeDocumentBinary(editor.authoredDocument)

    let baked: string[] = []
    editor.change('烘焙重复', draft => {
      baked = bakeRepeatsInDocument(draft, [rep.id])
    })

    expect(baked).toHaveLength(1)
    const grp = editor.state.doc.nodes[baked[0]]
    expect(grp.kind).toBe('group')
    expect(grp.sizing?.absolute).toBe(true)
    expect(grp.constraints?.horizontal).toBe('end')
    expect(editor.state.doc.nodes[fillCard.id].width).toBeCloseTo(beforeFillWidth, 3)
    expect(grp.children).toHaveLength(4)
    for (const cid of grp.children) {
      expect(editor.authoredDocument.nodes[cid].sizing?.absolute).toBe(false)
    }
    expect(() => validateDocument(editor.authoredDocument)).not.toThrow()

    const afterBytes = encodeDocumentBinary(editor.authoredDocument)
    editor.undo()
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(beforeBytes)
    editor.redo()
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(afterBytes)
  })

  test('bake-repeat in CSS Grid inherits columnSpan/rowSpan & fill sizing and cleans baked children', () => {
    const doc = blank('bake-repeat-grid')
    doc.schemaVersion = 38
    const grid = node('frame', 0, 0, 300, 200)
    grid.layout = {
      ...defaultLayout(),
      mode: 'grid',
      gap: 0,
      lineGap: 0,
      padding: [0, 0, 0, 0],
      columns: 3,
      gridColumns: [
        { mode: 'flex', value: 1 },
        { mode: 'flex', value: 1 },
        { mode: 'flex', value: 1 },
      ],
      gridRows: [
        { mode: 'flex', value: 1 },
        { mode: 'flex', value: 1 },
      ],
    }
    const rep = node('rectangle', 0, 0, 50, 50)
    rep.name = 'BakeInGrid'
    rep.sizing = { ...defaultSizing(), width: 'fill', height: 'fill', columnSpan: 2, rowSpan: 2 }
    rep.repeat = { count: 3, translation: { x: 12, y: 0 }, pivot: { x: 25, y: 25 }, rotation: 0, scale: { x: 1, y: 1 } }
    grid.children = [rep.id]
    doc.nodes = { [grid.id]: grid, [rep.id]: rep }
    doc.pages[0].children = [grid.id]

    const editor = makeEditor(doc)
    let baked: string[] = []
    editor.change('烘焙重复', draft => {
      baked = bakeRepeatsInDocument(draft, [rep.id])
    })

    const grp = editor.authoredDocument.nodes[baked[0]]
    expect(grp.kind).toBe('group')
    expect(grp.sizing).toMatchObject({ width: 'fill', height: 'fill', columnSpan: 2, rowSpan: 2 })
    expect(grp.children).toHaveLength(3)
    for (const cid of grp.children) {
      const child = editor.authoredDocument.nodes[cid]
      expect(child.sizing?.width).toBe('fixed')
      expect(child.sizing?.height).toBe('fixed')
      expect(child.sizing?.columnSpan ?? 1).toBe(1)
      expect(child.sizing?.rowSpan ?? 1).toBe(1)
    }
    expect(() => validateDocument(editor.authoredDocument)).not.toThrow()
  })

  test('ungroup preserves absolute positioning (⌘G <-> ⇧⌘G lossless roundtrip) and single-child CSS Grid spans', () => {
    const doc = blank('ungroup-layout-boundaries')
    doc.schemaVersion = 38
    const al = node('frame', 0, 0, 300, 100)
    al.layout = { ...defaultLayout(), mode: 'horizontal', gap: 10, padding: [10, 10, 10, 10] }
    const fillBody = node('rectangle', 0, 0, 100, 80)
    fillBody.sizing = { ...defaultSizing(), width: 'fill', height: 'fill' }
    const badge = node('rectangle', 250, 10, 30, 20)
    badge.sizing = { ...defaultSizing(), width: 'fixed', height: 'fixed', absolute: true }
    al.children = [fillBody.id, badge.id]

    const grid = node('frame', 0, 150, 300, 200)
    grid.layout = {
      ...defaultLayout(),
      mode: 'grid',
      gap: 0,
      lineGap: 0,
      padding: [0, 0, 0, 0],
      columns: 3,
      gridColumns: [
        { mode: 'flex', value: 1 },
        { mode: 'flex', value: 1 },
        { mode: 'flex', value: 1 },
      ],
      gridRows: [
        { mode: 'flex', value: 1 },
        { mode: 'flex', value: 1 },
      ],
    }
    const spanGrp = node('group', 0, 0, 200, 200)
    spanGrp.fills = []
    spanGrp.sizing = { ...defaultSizing(), width: 'fill', height: 'fill', columnSpan: 2, rowSpan: 2 }
    const inner = node('rectangle', 0, 0, 200, 200)
    spanGrp.children = [inner.id]
    grid.children = [spanGrp.id]

    doc.nodes = {
      [al.id]: al,
      [fillBody.id]: fillBody,
      [badge.id]: badge,
      [grid.id]: grid,
      [spanGrp.id]: spanGrp,
      [inner.id]: inner,
    }
    doc.pages[0].children = [al.id, grid.id]

    const editor = makeEditor(doc)
    const initialFillWidth = editor.state.doc.nodes[fillBody.id].width

    // Group -> Ungroup roundtrip on absolute badge inside Auto Layout
    editor.select([badge.id])
    editor.group()
    const absGrpId = editor.state.selection[0]
    expect(editor.authoredDocument.nodes[absGrpId].sizing?.absolute).toBe(true)
    expect(editor.state.doc.nodes[fillBody.id].width).toBeCloseTo(initialFillWidth, 3)

    const beforeUngroupBytes = encodeDocumentBinary(editor.authoredDocument)
    editor.ungroup()
    expect(editor.authoredDocument.nodes[badge.id].sizing?.absolute).toBe(true)
    expect(editor.state.doc.nodes[fillBody.id].width).toBeCloseTo(initialFillWidth, 3)
    editor.undo()
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(beforeUngroupBytes)

    // Single-child span group unwrap inside CSS Grid
    editor.select([spanGrp.id])
    const beforeGridUngroup = encodeDocumentBinary(editor.authoredDocument)
    editor.ungroup()
    expect(editor.authoredDocument.nodes[inner.id].sizing).toMatchObject({
      width: 'fill',
      height: 'fill',
      columnSpan: 2,
      rowSpan: 2,
    })
    expect(() => validateDocument(editor.authoredDocument)).not.toThrow()
    editor.undo()
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(beforeGridUngroup)
  })

  test('combine-variants hoists Grid spans and Auto Layout absolute sizing, strips member sizing, and transforms repeat.pivot', () => {
    const doc = blank('combine-variants-layout')
    doc.schemaVersion = 38
    const grid = node('frame', 0, 0, 300, 200)
    grid.layout = {
      ...defaultLayout(),
      mode: 'grid',
      columns: 3,
      gridColumns: [
        { mode: 'flex', value: 1 },
        { mode: 'flex', value: 1 },
        { mode: 'flex', value: 1 },
      ],
      gridRows: [
        { mode: 'flex', value: 1 },
        { mode: 'flex', value: 1 },
      ],
      padding: [0, 0, 0, 0],
      gap: 0,
      lineGap: 0,
    }
    const compA = node('frame', 0, 0, 100, 100)
    compA.name = 'CompSpanA'
    compA.component = { variants: {}, properties: {} }
    compA.sizing = { ...defaultSizing(), width: 'fill', height: 'fill', columnSpan: 2, rowSpan: 2 }
    const compB = node('frame', 200, 0, 100, 100)
    compB.name = 'CompCellB'
    compB.component = { variants: {}, properties: {} }
    compB.sizing = { ...defaultSizing(), width: 'fill', height: 'fill' }
    grid.children = [compA.id, compB.id]

    const al = node('frame', 0, 240, 300, 120)
    al.layout = { ...defaultLayout(), mode: 'horizontal', gap: 10, padding: [10, 10, 10, 10] }
    const absA = node('frame', 20, 10, 40, 40)
    absA.component = { variants: {}, properties: {} }
    absA.sizing = { ...defaultSizing(), width: 'fixed', height: 'fixed', absolute: true }
    const absB = node('frame', 80, 10, 40, 40)
    absB.component = { variants: {}, properties: {} }
    absB.sizing = { ...defaultSizing(), width: 'fixed', height: 'fixed', absolute: true }
    al.children = [absA.id, absB.id]

    const repComp = node('frame', 200, 120, 60, 60)
    repComp.name = 'RepComp'
    repComp.component = { variants: {}, properties: {} }
    repComp.repeat = { count: 3, translation: { x: 0, y: 0 }, pivot: { x: 250, y: 200 }, rotation: Math.PI / 4, scale: { x: 1, y: 1 } }

    doc.nodes = {
      [grid.id]: grid,
      [compA.id]: compA,
      [compB.id]: compB,
      [al.id]: al,
      [absA.id]: absA,
      [absB.id]: absB,
      [repComp.id]: repComp,
    }
    doc.pages[0].children = [grid.id, al.id, repComp.id]

    const editor = makeEditor(doc)
    const beforeBytes = encodeDocumentBinary(editor.authoredDocument)
    let gridSetId = ''
    let alSetId = ''
    let repSetId = ''

    editor.change('合并变体', draft => {
      gridSetId = Components.variantSet(draft, [compA.id, compB.id], draft.pages[0].id)
      alSetId = Components.variantSet(draft, [absA.id, absB.id], draft.pages[0].id)
      repSetId = Components.variantSet(draft, [repComp.id], draft.pages[0].id)
    })

    const out = editor.authoredDocument
    expect(out.nodes[gridSetId].sizing).toMatchObject({ width: 'fill', height: 'fill', columnSpan: 2, rowSpan: 2 })
    expect(out.nodes[compA.id].sizing?.width).toBe('fixed')
    expect(out.nodes[compA.id].sizing?.height).toBe('fixed')
    expect(out.nodes[compA.id].sizing?.columnSpan ?? 1).toBe(1)
    expect(out.nodes[compA.id].sizing?.rowSpan ?? 1).toBe(1)

    expect(out.nodes[alSetId].sizing?.absolute).toBe(true)
    expect(out.nodes[absA.id].sizing?.absolute).toBe(false)
    expect(out.nodes[absB.id].sizing?.absolute).toBe(false)

    // Repeat world pivot must stay at [250, 200] after reparenting into repSetId
    const parents = allParents(out)
    const setWorld = worldMatrix(out, repSetId, parents)
    const newPivot = out.nodes[repComp.id].repeat?.pivot
    expect(newPivot).toBeDefined()
    const worldPivot = apply(setWorld, newPivot!)
    expect(worldPivot.x).toBeCloseTo(250, 4)
    expect(worldPivot.y).toBeCloseTo(200, 4)
    expect(() => validateDocument(out)).not.toThrow()

    editor.undo()
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(beforeBytes)
  })
})

// ---------------------------------------------------------------------------
// Issue #7014: Sketch bitmap editing & Restore Original Size
// ---------------------------------------------------------------------------
describe('#7014 Sketch bitmap edit & Restore Original Size', () => {
  test('video fills are excluded from primaryImageFill, bitmap edit, and restore original size', async () => {
    const poster = makeSolidPngDataUrl(120, 80, 20, 120, 220)
    const doc = blank('video-fill-guard')
    doc.schemaVersion = 34
    const videoRect = node('rectangle', 0, 0, 100, 100)
    videoRect.fills = [
      {
        ...paint('#ffffff', 'image'),
        image: poster,
        video: 'data:video/mp4;base64,AAAAIGZ0eXBpc29t',
      },
    ]
    doc.nodes[videoRect.id] = videoRect
    doc.pages[0].children = [videoRect.id]

    const editor = makeEditor(doc)
    editor.select([videoRect.id])

    expect(primaryImageFill(editor.state.doc.nodes[videoRect.id])).toBeUndefined()
    expect(isBitmapLayer(editor.state.doc.nodes[videoRect.id])).toBe(false)
    expect(canEditBitmapSelection(editor)).toBe(false)
    expect(canResizeBitmapToOriginalSize(editor)).toBe(false)
    expect(
      commitEditedBitmapToLayer(
        editor,
        { nodeId: videoRect.id, paintId: videoRect.fills[0].id },
        makeSolidPngDataUrl(64, 64, 255, 0, 0),
      ),
    ).toBe(false)
    expect(await resizeSelectionToOriginalSize(editor)).toBe(false)
  })

  test('shared layer style preserves pixel edits and original-size crop reset in Sketch and Figma modes', async () => {
    const originalPng = makeSolidPngDataUrl(200, 100, 30, 80, 200)
    const editedPng = makeSolidPngDataUrl(200, 100, 230, 40, 40)

    for (const uiMode of ['sketch', 'figma'] as const) {
      interfacePreference.set({ uiMode, locale: 'zh-CN' })
      const doc = blank(`shared-style-${uiMode}`)
      doc.schemaVersion = 26
      doc.designSystem = emptySystem()
      const sharedFill = {
        ...paint('#ffffff', 'image'),
        image: originalPng,
        transform: [0.5, 0, 0, 0.5, 0.25, 0.25] as [number, number, number, number, number, number],
      }
      doc.designSystem.styles.imgStyle = {
        name: 'ImageStyle',
        kind: 'paint',
        value: [sharedFill],
      }
      const rect = node('rectangle', 0, 0, 100, 50)
      applySketchLayerStyle(rect, 'imgStyle', doc.designSystem.styles.imgStyle, doc)
      doc.nodes[rect.id] = rect
      doc.pages[0].children = [rect.id]

      const editor = makeEditor(doc)
      editor.select([rect.id])
      const paintId = editor.state.doc.nodes[rect.id].fills[0].id

      // 1. Pixel edit must commit and NOT be wiped by style resolution.
      const committed = commitEditedBitmapToLayer(editor, { nodeId: rect.id, paintId }, editedPng)
      expect(committed).toBe(true)
      expect(editor.state.doc.nodes[rect.id].fills[0].image).toBe(editedPng)
      if (uiMode === 'sketch') {
        expect(editor.authoredDocument.nodes[rect.id].sketchLayerStyleOverridden).toBe(true)
        expect(editor.authoredDocument.nodes[rect.id].styleRefs?.fills).toBe('imgStyle')
      } else {
        expect(editor.authoredDocument.nodes[rect.id].styleRefs?.fills).toBeUndefined()
      }

      // Undo back to pristine shared-style state with crop transform.
      editor.undo()
      expect(editor.state.doc.nodes[rect.id].fills[0].transform).toEqual([0.5, 0, 0, 0.5, 0.25, 0.25])

      // 2. Restore Original Size must resize to 200x100 AND keep cleared crop matrix.
      const resized = await resizeSelectionToOriginalSize(editor)
      expect(resized).toBe(true)
      expect(editor.state.doc.nodes[rect.id].width).toBe(200)
      expect(editor.state.doc.nodes[rect.id].height).toBe(100)
      expect(editor.state.doc.nodes[rect.id].fills[0].transform).toBeUndefined()
      if (uiMode === 'sketch') {
        expect(editor.authoredDocument.nodes[rect.id].sketchLayerStyleOverridden).toBe(true)
      }
      expect(() => validateDocument(editor.authoredDocument)).not.toThrow()
    }
  })

  test('Restore Original Size scales vector network geometry and switches Auto Layout fill axes to fixed', async () => {
    const img200x100 = makeSolidPngDataUrl(200, 100, 10, 160, 90)
    const img120x80 = makeSolidPngDataUrl(120, 80, 180, 90, 20)
    const doc = blank('orig-size-vector-and-al')
    doc.schemaVersion = 38

    const vec = node('vector', 0, 0, 50, 50)
    vec.fills = [{ ...paint('#ffffff', 'image'), image: img200x100 }]
    vec.network = {
      fillRule: 'evenodd',
      vertices: [
        { id: 'v0', x: 0, y: 0 },
        { id: 'v1', x: 50, y: 0 },
        { id: 'v2', x: 50, y: 50 },
        { id: 'v3', x: 0, y: 50 },
      ],
      edges: [
        { id: 'e0', from: 'v0', to: 'v1' },
        { id: 'e1', from: 'v1', to: 'v2' },
        { id: 'e2', from: 'v2', to: 'v3' },
        { id: 'e3', from: 'v3', to: 'v0' },
      ],
    }

    const al = node('frame', 250, 0, 300, 300)
    al.layout = { ...defaultLayout(), mode: 'vertical', padding: [16, 16, 16, 16], gap: 0 }
    const child = node('rectangle', 0, 0, 268, 268)
    child.sizing = { ...defaultSizing(), width: 'fill', height: 'fill' }
    child.fills = [{ ...paint('#ffffff', 'image'), image: img120x80, transform: [0.5, 0, 0, 0.5, 0.25, 0.25] }]
    al.children = [child.id]

    doc.nodes = { [vec.id]: vec, [al.id]: al, [child.id]: child }
    doc.pages[0].children = [vec.id, al.id]

    const editor = makeEditor(doc)
    const beforeBytes = encodeDocumentBinary(editor.authoredDocument)

    // Vector network scales from 50x50 -> 200x100
    editor.select([vec.id])
    expect(await resizeSelectionToOriginalSize(editor)).toBe(true)
    const afterVec = editor.state.doc.nodes[vec.id]
    expect(afterVec.width).toBe(200)
    expect(afterVec.height).toBe(100)
    expect(Math.max(...afterVec.network!.vertices.map(v => v.x))).toBeCloseTo(200, 4)
    expect(Math.max(...afterVec.network!.vertices.map(v => v.y))).toBeCloseTo(100, 4)

    // Auto-layout fill child pins sizing to fixed and keeps 120x80 instead of bouncing to 268x268
    editor.select([child.id])
    expect(await resizeSelectionToOriginalSize(editor)).toBe(true)
    const afterChild = editor.state.doc.nodes[child.id]
    expect(afterChild.sizing?.width).toBe('fixed')
    expect(afterChild.sizing?.height).toBe('fixed')
    expect(afterChild.width).toBe(120)
    expect(afterChild.height).toBe(80)
    expect(afterChild.fills[0].transform).toBeUndefined()
    expect(() => validateDocument(editor.authoredDocument)).not.toThrow()

    editor.undo()
    editor.undo()
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(beforeBytes)
  })
})

// ---------------------------------------------------------------------------
// Issue #7013: Sketch EPS vector export remaining fidelity
// ---------------------------------------------------------------------------
describe('#7013 Sketch EPS vector export fidelity', () => {
  test('preserves font family/weight/italic/letter-spacing/decoration, text stroke & gradient, centered multi-tspan, use clip-path, nested svg viewBox, pattern fill, gradient spreadMethod, and grayscale/RGB PNG tRNS', () => {
    // 2x1 RGB PNG: pixel 0 = (0,0,0) transparent via tRNS=(0,0,0), pixel 1 = (255,0,0) opaque red.
    const rgbTrnsPng = makeRawPngWithTrns(
      2,
      1,
      2,
      new Uint8Array([0, 0, 0, 0, 255, 0, 0]),
      new Uint8Array([0, 0, 0, 0, 0, 0]),
    )
    // 2x1 Grayscale PNG: pixel 0 = 0 transparent via tRNS=0, pixel 1 = 0x80 opaque gray.
    const grayTrnsPng = makeRawPngWithTrns(
      2,
      1,
      0,
      new Uint8Array([0, 0, 0x80]),
      new Uint8Array([0, 0]),
    )

    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="320" viewBox="0 0 400 320">
      <defs>
        <linearGradient id="g1" x1="0" y1="0" x2="1" y2="0">
          <stop offset="0%" stop-color="#ff0000"/>
          <stop offset="100%" stop-color="#0000ff"/>
        </linearGradient>
        <linearGradient id="gRepeat" x1="0" y1="0" x2="0.25" y2="0" spreadMethod="repeat">
          <stop offset="0%" stop-color="#ff0000"/>
          <stop offset="100%" stop-color="#00ff00"/>
        </linearGradient>
        <linearGradient id="gReflect" x1="0" y1="0" x2="0.5" y2="0" spreadMethod="reflect">
          <stop offset="0%" stop-color="#112233"/>
          <stop offset="100%" stop-color="#eeeeee"/>
        </linearGradient>
        <clipPath id="cpUse"><rect x="0" y="0" width="20" height="20"/></clipPath>
        <rect id="sharedBox" x="0" y="0" width="40" height="40" fill="#ffaa00"/>
        <pattern id="pat1" width="10" height="10" patternUnits="userSpaceOnUse">
          <rect x="0" y="0" width="5" height="5" fill="#00aa00"/>
        </pattern>
      </defs>
      <text x="10" y="40" font-family="Georgia, serif" font-weight="700" font-style="italic" font-size="24" letter-spacing="1.5" text-decoration="underline" fill="url(#g1)" stroke="#000000" stroke-width="2">BoldItalic</text>
      <text x="200" y="90" font-size="20" text-anchor="middle"><tspan>Hello </tspan><tspan fill="#ff0000">World</tspan></text>
      <use href="#sharedBox" x="10" y="100" clip-path="url(#cpUse)"/>
      <svg x="250" y="100" width="50" height="50" viewBox="0 0 200 200">
        <rect x="0" y="0" width="200" height="200" fill="#00cc88"/>
      </svg>
      <rect x="310" y="100" width="40" height="40" fill="url(#pat1)"/>
      <rect x="10" y="160" width="120" height="20" fill="url(#gRepeat)"/>
      <rect x="140" y="160" width="120" height="20" fill="url(#gReflect)"/>
      <image x="10" y="200" width="20" height="10" href="${rgbTrnsPng}"/>
      <image x="40" y="200" width="20" height="10" href="${grayTrnsPng}"/>
    </svg>`

    const eps = new TextDecoder().decode(epsFromSvg(svg, 'EpsFidelity7013'))

    // 1. Serif BoldItalic font + letter-spacing + underline decoration
    expect(eps).toContain('/Times-BoldItalic findfont [24 0 0 -24 0 0] makefont setfont')
    expect(eps).toContain('1.5 0 rmoveto')
    expect(eps).toContain('currentpoint pop /_tx2 exch def')

    // 2. Text gradient fill (charpath clip shfill) + text stroke (2 setlinewidth ... charpath stroke)
    expect(eps).toContain('false charpath')
    expect(eps).toContain('true charpath')
    expect(eps).toContain('2 setlinewidth')
    expect(eps).toContain('shfill')

    // 3. Centered multi-<tspan> sums BOTH (Hello ) and (World) before applying -0.5 mul 0 rmoveto
    const centerBlock = eps.slice(eps.indexOf('200 90 moveto'), eps.indexOf('(World) show') + 14)
    const helloMeasureIdx = centerBlock.indexOf('(Hello ) stringwidth pop add')
    const worldMeasureIdx = centerBlock.indexOf('(World) stringwidth pop add')
    const offsetIdx = centerBlock.indexOf('-0.5 mul 0 rmoveto')
    expect(helloMeasureIdx).toBeGreaterThan(-1)
    expect(worldMeasureIdx).toBeGreaterThan(helloMeasureIdx)
    expect(offsetIdx).toBeGreaterThan(worldMeasureIdx)

    // 4. <use clip-path="url(#cpUse)"> emits 20x20 clip path before translating use to (10, 100)
    expect(eps).toContain('20 20 lineto')
    expect(eps).toContain('[1 0 0 1 10 100] concat')

    // 5. Nested <svg x="250" y="100" width="50" height="50" viewBox="0 0 200 200">
    expect(eps).toContain('[1 0 0 1 250 100] concat')
    expect(eps).toContain('[0.25 0 0 0.25 0 0] concat')

    // 6. RGB & grayscale PNG tRNS composited onto white matte (ffffff) instead of opaque black (000000)
    expect(eps).toContain('ffffffff0000>')
    expect(eps).toContain('ffffff808080>')
    expect(eps).not.toContain('000000ff0000>')

    // 7. Pattern fill emitted via tiled procedure + repeat/reflect gradient multi-cycle stitching
    expect(eps).toContain('/_fxp {')
    expect(eps).toContain('31 1 34 {')
    expect(eps).toContain('/FunctionType 3')
    expect(eps).toContain('/Bounds [ 0.25 0.5 0.75 ]')
  })

  test('supports monospace/sans font styles, stroke-only text, right-aligned multi-tspan, and radial repeat/reflect gradients', () => {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="200" viewBox="0 0 320 200">
      <defs>
        <radialGradient id="rgReflect" cx="0.5" cy="0.5" r="0.25" spreadMethod="reflect">
          <stop offset="0%" stop-color="#ff0000"/>
          <stop offset="100%" stop-color="#0000ff"/>
        </radialGradient>
      </defs>
      <text x="10" y="30" font-family="Courier New, monospace" font-weight="bold" font-size="16">Code</text>
      <text x="10" y="60" font-family="Inter, sans-serif" font-style="italic" font-size="18" fill="none" stroke="#112233" stroke-width="1.5">OutlineOnly</text>
      <text x="300" y="100" font-size="16" text-anchor="end"><tspan>Right </tspan><tspan fill="#008800">Aligned</tspan></text>
      <rect x="20" y="120" width="100" height="60" fill="url(#rgReflect)"/>
    </svg>`

    const eps = new TextDecoder().decode(epsFromSvg(svg, 'EpsFidelityExtra7013'))
    expect(eps).toContain('/Courier-Bold findfont [16 0 0 -16 0 0] makefont setfont')
    expect(eps).toContain('/Helvetica-Oblique findfont [18 0 0 -18 0 0] makefont setfont')
    expect(eps).toContain('(OutlineOnly) true charpath')
    expect(eps).toContain('1.5 setlinewidth')

    const rightBlock = eps.slice(eps.indexOf('300 100 moveto'), eps.indexOf('(Aligned) show') + 16)
    const r1 = rightBlock.indexOf('(Right ) stringwidth pop add')
    const r2 = rightBlock.indexOf('(Aligned) stringwidth pop add')
    const rNeg = rightBlock.indexOf('neg 0 rmoveto')
    expect(r1).toBeGreaterThan(-1)
    expect(r2).toBeGreaterThan(r1)
    expect(rNeg).toBeGreaterThan(r2)

    expect(eps).toContain('/ShadingType 3')
    expect(eps).toContain('/FunctionType 3')
  })
})

// ---------------------------------------------------------------------------
// Issue #7011: Figma Draw Vector Eraser (Shift+E)
// ---------------------------------------------------------------------------
describe('#7011 Figma Draw Vector Eraser (Shift+E)', () => {
  test('erases open filled vector paths and filled lines in world space with zero coordinate offset', () => {
    const doc = blank('eraser-open-filled')
    const openVec = node('vector', 200, 150, 100, 1)
    openVec.fills = [paint('#3b82f6')]
    openVec.strokes = [stroke('#111827', 4)]
    openVec.network = {
      fillRule: 'evenodd',
      vertices: [{ id: 'a', x: 0, y: 0 }, { id: 'b', x: 100, y: 0 }],
      edges: [{ id: 'ab', from: 'a', to: 'b' }],
    }
    const filledLine = node('line', 200, 200, 100, 0)
    filledLine.fills = [paint('#ef4444')]
    filledLine.strokes = [stroke('#111827', 4)]

    const shiftedOpen = node('vector', 40, 0, 100, 1)
    shiftedOpen.fills = [paint('#10b981')]
    shiftedOpen.strokes = [stroke('#111827', 2)]
    shiftedOpen.network = {
      fillRule: 'evenodd',
      vertices: [{ id: 's0', x: 0, y: 0 }, { id: 's1', x: 100, y: 0 }],
      edges: [{ id: 'se', from: 's0', to: 's1' }],
    }

    doc.nodes = { [openVec.id]: openVec, [filledLine.id]: filledLine, [shiftedOpen.id]: shiftedOpen }
    doc.pages[0].children = [openVec.id, filledLine.id, shiftedOpen.id]

    // Direct midpoint hits on open filled vector and filled line
    const midVecPlan = planVectorEraser(doc, doc.pages[0].id, [{ x: 250, y: 150 }], 12)
    expect(midVecPlan.edits).toHaveLength(1)
    expect(midVecPlan.edits[0].id).toBe(openVec.id)
    expect(midVecPlan.edits[0].kind).toBe('update')

    const midLinePlan = planVectorEraser(doc, doc.pages[0].id, [{ x: 250, y: 200 }], 12)
    expect(midLinePlan.edits).toHaveLength(1)
    expect(midLinePlan.edits[0].id).toBe(filledLine.id)

    // Erasing left end x=50 (r=10) on world [40, 140] removes [40, 60] and leaves one surviving piece starting ~61 (NO phantom hole at 80..100)
    const leftPlan = planVectorEraser(doc, doc.pages[0].id, [{ x: 50, y: 0 }], 10)
    expect(leftPlan.edits).toHaveLength(1)
    expect(leftPlan.edits[0].kind).toBe('update')
    if (leftPlan.edits[0].kind === 'update') {
      const updated = leftPlan.edits[0].node
      const worldXs = updated.network!.vertices.map(v => updated.transform[4] + v.x).sort((a, b) => a - b)
      expect(worldXs).toHaveLength(2)
      expect(worldXs[0]).toBeGreaterThan(58)
      expect(worldXs[0]).toBeLessThan(65)
      expect(worldXs[1]).toBeCloseTo(140, 3)
    }

    // Erasing right end x=120 (r=10) on world [40, 140] must also hit cleanly
    const rightPlan = planVectorEraser(doc, doc.pages[0].id, [{ x: 120, y: 0 }], 10)
    expect(rightPlan.edits).toHaveLength(1)
    expect(rightPlan.edits[0].id).toBe(shiftedOpen.id)

    // Direct eraseFilledNetwork call with world/local space converter also respects local coordinates
    const direct = eraseFilledNetwork(
      shiftedOpen.network,
      [{ c: { x: 120, y: 0 }, r: 10 }],
      { toLocal: p => ({ x: p.x - 40, y: p.y }), toWorld: p => ({ x: p.x + 40, y: p.y }) },
    )
    expect(direct).not.toBe('unchanged')
    expect(direct).not.toBeNull()
  })

  test('protects mask layers from erasure while still erasing unmasked sibling content', () => {
    const doc = blank('eraser-mask-guard')
    const grp = node('group', 0, 0, 120, 120)
    grp.fills = []
    const maskRect = node('rectangle', 0, 0, 60, 60)
    maskRect.mask = true
    maskRect.maskType = 'alpha'
    const content = node('rectangle', 0, 0, 100, 100)
    content.fills = [paint('#3b82f6')]
    grp.children = [maskRect.id, content.id]
    doc.nodes = { [grp.id]: grp, [maskRect.id]: maskRect, [content.id]: content }
    doc.pages[0].children = [grp.id]

    const plan = planVectorEraser(doc, doc.pages[0].id, [{ x: 30, y: 30 }], 40)
    expect(plan.edits.some(e => e.id === maskRect.id)).toBe(false)
    expect(plan.edits.some(e => e.id === content.id)).toBe(true)
    applyEraserEdits(doc, plan.edits)
    expect(doc.nodes[maskRect.id]?.mask).toBe(true)
  })

  test('hit-tests outside-aligned strokes and variable widthProfile tapered strokes', () => {
    const doc = blank('eraser-outside-and-tapered')
    const outsideRect = node('rectangle', 0, 0, 100, 100)
    outsideRect.fills = []
    outsideRect.strokes = [{ ...stroke('#111827', 20), align: 'outside', visible: true }]

    const tapered = node('vector', 200, 0, 100, 1)
    tapered.fills = []
    tapered.network = {
      fillRule: 'evenodd',
      vertices: [{ id: 't0', x: 0, y: 0 }, { id: 't1', x: 100, y: 0 }],
      edges: [{ id: 'te', from: 't0', to: 't1' }],
    }
    tapered.strokes = [{
      ...stroke('#111827', 6),
      align: 'center',
      visible: true,
      widthProfile: [
        { position: 0, left: 4, right: 4 },
        { position: 1, left: 4, right: 4 },
      ],
    }]

    doc.nodes = { [outsideRect.id]: outsideRect, [tapered.id]: tapered }
    doc.pages[0].children = [outsideRect.id, tapered.id]

    // Outside stroke spans y in [-20, 0]; brush at y=-15, r=3 is fully inside visible stroke
    const outsidePlan = planVectorEraser(doc, doc.pages[0].id, [{ x: 50, y: -15 }], 3)
    expect(outsidePlan.edits).toHaveLength(1)
    expect(outsidePlan.edits[0].id).toBe(outsideRect.id)

    // Tapered stroke has half-width 3 * 4 = 12px; brush at y=-10, r=1 is inside visible ink
    const taperedPlan = planVectorEraser(doc, doc.pages[0].id, [{ x: 250, y: -10 }], 1)
    expect(taperedPlan.edits).toHaveLength(1)
    expect(taperedPlan.edits[0].id).toBe(tapered.id)
  })
})

// ---------------------------------------------------------------------------
// Issue #7010: Figma Draw Shape Builder (M) & ⌘E Boolean Flatten
// ---------------------------------------------------------------------------
describe('#7010 Figma Draw Shape Builder (M) and ⌘E boolean flatten', () => {
  test('Shape Builder preserves effects, keeps stroke policy consistent across merge/erase with no doubled strokes, and localizes names', () => {
    const buildDoc = () => {
      const doc = blank('shape-builder-style')
      const a = node('rectangle', 0, 0, 100, 100)
      a.fills = [paint('#3b82f6')]
      a.strokes = [stroke('#111827', 4)]
      a.effects = [{ ...effect('shadow'), radius: 8, y: 4 }]
      const b = node('rectangle', 50, 0, 100, 100)
      b.fills = [paint('#10b981')]
      b.strokes = [stroke('#ef4444', 6)]
      b.effects = [{ ...effect('blur'), radius: 6 }]
      doc.nodes = { [a.id]: a, [b.id]: b }
      doc.pages[0].children = [a.id, b.id]
      return { doc, a, b }
    }

    // English locale: localized names + consistent strokes (expanded into bands, never doubled) + preserved effects
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    const mergeCase = buildDoc()
    const mergePreview = previewShapeBuilder(mergeCase.doc, [mergeCase.a.id, mergeCase.b.id])
    const fillRegions = mergePreview.regions.filter(r => r.styleSource?.stroke === undefined)
    expect(fillRegions.length).toBeGreaterThanOrEqual(2)
    const mergeCreated = applyShapeBuilder(mergeCase.doc, mergePreview, [fillRegions[0].id, fillRegions[1].id], 'merge')
    const mergedNode = mergeCase.doc.nodes[mergeCreated[mergeCreated.length - 1]]
    expect(mergedNode.name).toBe('Merged Region')
    expect(mergeCase.doc.nodes[mergeCreated[0]].name).toBe('Built Region')
    expect(mergedNode.strokes).toHaveLength(0)
    for (const id of mergeCreated) {
      expect(mergeCase.doc.nodes[id].strokes).toHaveLength(0)
      expect(mergeCase.doc.nodes[id].effects.length).toBeGreaterThan(0)
    }
    expect(() => validateDocument(mergeCase.doc)).not.toThrow()

    // Chinese locale + erase mode
    interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
    const eraseCase = buildDoc()
    const erasePreview = previewShapeBuilder(eraseCase.doc, [eraseCase.a.id, eraseCase.b.id])
    const eraseFillRegions = erasePreview.regions.filter(r => r.styleSource?.stroke === undefined)
    const eraseCreated = applyShapeBuilder(eraseCase.doc, erasePreview, [eraseFillRegions[0].id], 'erase')
    for (const id of eraseCreated) {
      expect(eraseCase.doc.nodes[id].name).toBe('构建区域')
      expect(eraseCase.doc.nodes[id].strokes).toHaveLength(0)
      expect(eraseCase.doc.nodes[id].effects.length).toBeGreaterThan(0)
    }

    // Wireframe (no visible fill) keeps strokes consistently in both erase and merge
    const wire = blank('shape-builder-wireframe')
    const circle = node('ellipse', 0, 0, 100, 100)
    circle.fills = []
    circle.strokes = [stroke('#111827', 4)]
    const divider = node('line', -20, 50, 140, 0)
    divider.fills = []
    divider.strokes = [stroke('#111827', 2)]
    wire.nodes = { [circle.id]: circle, [divider.id]: divider }
    wire.pages[0].children = [circle.id, divider.id]
    const wirePreview = previewShapeBuilder(wire, [circle.id, divider.id])
    const wireInterior = wirePreview.regions.filter(r => r.styleSource?.stroke === undefined)
    expect(wireInterior.length).toBeGreaterThanOrEqual(2)
    const wireErased = applyShapeBuilder(wire, wirePreview, [wireInterior[0].id], 'erase')
    expect(wireErased.some(id => wire.nodes[id].strokes.length === 1)).toBe(true)
  })

  test('collectFlattenTargets and flattenSelection (⌘E) dissolve hidden boolean operands instead of resurrecting them', async () => {
    const doc = blank('flatten-boolean-hidden-operand')
    const base = node('rectangle', 0, 0, 100, 100)
    base.fills = [paint('#3b82f6')]
    const hiddenHole = node('rectangle', 25, 25, 40, 40)
    hiddenHole.name = 'HiddenHole'
    hiddenHole.visible = false
    hiddenHole.fills = [paint('#ef4444')]
    doc.nodes = { [base.id]: base, [hiddenHole.id]: hiddenHole }
    doc.pages[0].children = [base.id, hiddenHole.id]

    const editor = makeEditor(doc)
    editor.select([base.id, hiddenHole.id])
    editor.group(false, 'subtract')
    const boolId = editor.state.selection[0]

    const plan = collectFlattenTargets(
      editor.authoredDocument,
      [boolId],
      editor.authoredDocument.pages[0].id,
      allParents(editor.authoredDocument),
    )
    expect(plan.sources).toEqual([base.id])
    expect(plan.preserved).toEqual([])

    const beforeBytes = encodeDocumentBinary(editor.authoredDocument)
    editor.select([boolId])
    await editor.flattenSelection('front')

    const out = editor.authoredDocument
    expect(out.nodes[hiddenHole.id]).toBeUndefined()
    expect(out.pages[0].children).toHaveLength(1)
    expect(out.nodes[out.pages[0].children[0]].kind).toBe('vector')
    expect(() => validateDocument(out)).not.toThrow()

    editor.undo()
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(beforeBytes)
  })
})

// ---------------------------------------------------------------------------
// Issue #6999: convertFigmaContainerType triple contract fixes
// ---------------------------------------------------------------------------
describe('#6999 convertFigmaContainerType contract fixes', () => {
  test('strips zombie fill/absolute/grid-span child sizing and prunes demoted navigate targets on Frame -> Section / Group', () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    const doc = blank('figma-container-convert-sizing')
    doc.schemaVersion = 38

    const grid = node('frame', 0, 0, 300, 200)
    grid.layout = {
      ...defaultLayout(),
      mode: 'grid',
      columns: 3,
      gridColumns: [
        { mode: 'flex', value: 1 },
        { mode: 'flex', value: 1 },
        { mode: 'flex', value: 1 },
      ],
      gridRows: [
        { mode: 'flex', value: 1 },
        { mode: 'flex', value: 1 },
      ],
    }
    const spanChild = node('rectangle', 0, 0, 100, 100)
    spanChild.sizing = { ...defaultSizing(), width: 'fill', height: 'fill', columnSpan: 2, rowSpan: 2 }
    grid.children = [spanChild.id]

    const al = node('frame', 340, 0, 260, 120)
    al.layout = { ...defaultLayout(), mode: 'horizontal', gap: 8, padding: [8, 8, 8, 8] }
    const fillChild = node('rectangle', 0, 0, 100, 80)
    fillChild.sizing = { ...defaultSizing(), width: 'fill', height: 'fill' }
    const absChild = node('rectangle', 200, 10, 30, 30)
    absChild.sizing = { ...defaultSizing(), width: 'fixed', height: 'fixed', absolute: true }
    al.children = [fillChild.id, absChild.id]

    const trigger = node('rectangle', 0, 250, 60, 30)
    doc.nodes = {
      [grid.id]: grid,
      [spanChild.id]: spanChild,
      [al.id]: al,
      [fillChild.id]: fillChild,
      [absChild.id]: absChild,
      [trigger.id]: trigger,
    }
    doc.pages[0].children = [grid.id, al.id, trigger.id]
    doc.prototype = {
      interactions: {
        [trigger.id]: [{ trigger: 'click', actions: [{ kind: 'navigate', target: al.id, transitionStyle: 'none' }] }],
      },
    }

    const editor = makeEditor(doc)
    const beforeBytes = encodeDocumentBinary(editor.authoredDocument)

    // Grid Frame -> Section
    editor.select([grid.id])
    convertFigmaContainerType(editor, 'section')
    expect(editor.authoredDocument.nodes[grid.id].kind).toBe('section')
    expect(editor.authoredDocument.nodes[grid.id].layout).toBeUndefined()
    expect(editor.authoredDocument.nodes[spanChild.id].sizing?.width).toBe('fixed')
    expect(editor.authoredDocument.nodes[spanChild.id].sizing?.height).toBe('fixed')
    expect(editor.authoredDocument.nodes[spanChild.id].sizing?.columnSpan ?? 1).toBe(1)
    expect(editor.authoredDocument.nodes[spanChild.id].sizing?.rowSpan ?? 1).toBe(1)

    // Auto Layout Frame -> Group (also prunes invalid navigate -> Group target)
    editor.select([al.id])
    convertFigmaContainerType(editor, 'group')
    expect(editor.authoredDocument.nodes[al.id].kind).toBe('group')
    expect(editor.authoredDocument.nodes[al.id].layout).toBeUndefined()
    expect(editor.authoredDocument.nodes[fillChild.id].sizing?.width).toBe('fixed')
    expect(editor.authoredDocument.nodes[fillChild.id].sizing?.height).toBe('fixed')
    expect(editor.authoredDocument.nodes[absChild.id].sizing?.absolute).toBe(false)
    expect(editor.authoredDocument.prototype?.interactions[trigger.id]).toBeUndefined()
    expect(() => validateDocument(editor.authoredDocument)).not.toThrow()

    editor.undo()
    editor.undo()
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(beforeBytes)
  })

  test('blocks Group Tint conversion to Frame/Section and rebases stale Group bounds & child repeat.pivot', () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    const doc = blank('figma-group-tint-and-bounds')
    doc.schemaVersion = 38

    const tintGrp = node('group', 0, 0, 120, 120)
    tintGrp.fills = [paint('#ef4444')]
    const circle = node('ellipse', 20, 20, 80, 80)
    circle.fills = [paint('#3b82f6')]
    tintGrp.children = [circle.id]

    const staleGrp = node('group', 210, 80, 90, 90)
    staleGrp.name = 'StaleGrp'
    staleGrp.fills = []
    const movedCard = node('rectangle', 110, 40, 80, 80)
    movedCard.name = 'MovedCard'
    movedCard.repeat = { count: 2, translation: { x: 20, y: 0 }, pivot: { x: 150, y: 80 }, rotation: 0, scale: { x: 1, y: 1 } }
    staleGrp.children = [movedCard.id]

    doc.nodes = {
      [tintGrp.id]: tintGrp,
      [circle.id]: circle,
      [staleGrp.id]: staleGrp,
      [movedCard.id]: movedCard,
    }
    doc.pages[0].children = [tintGrp.id, staleGrp.id]

    const editor = makeEditor(doc)
    const beforeTintBytes = encodeDocumentBinary(editor.authoredDocument)

    // Group with visible Sketch Group Tint fill must fail closed for both frame and section
    editor.select([tintGrp.id])
    convertFigmaContainerType(editor, 'frame')
    expect(editor.authoredDocument.nodes[tintGrp.id].kind).toBe('group')
    expect(editor.state.messagePresentation?.status.key).toBe('groupTintConvertBlocked')
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(beforeTintBytes)
    convertFigmaContainerType(editor, 'section')
    expect(editor.authoredDocument.nodes[tintGrp.id].kind).toBe('group')

    // Stale Group -> Frame must snap frame to tight child bounds (320, 120, 80x80), rebase child to (0, 0), and keep repeat world pivot at (360, 160)
    editor.select([staleGrp.id])
    convertFigmaContainerType(editor, 'frame')
    const out = editor.authoredDocument
    const converted = out.nodes[staleGrp.id]
    const childAfter = out.nodes[movedCard.id]
    expect(converted.kind).toBe('frame')
    expect(converted.transform[4]).toBeCloseTo(320, 4)
    expect(converted.transform[5]).toBeCloseTo(120, 4)
    expect(converted.width).toBeCloseTo(80, 4)
    expect(converted.height).toBeCloseTo(80, 4)
    expect(childAfter.transform[4]).toBeCloseTo(0, 4)
    expect(childAfter.transform[5]).toBeCloseTo(0, 4)
    const worldPivot = apply(worldMatrix(out, staleGrp.id, allParents(out)), childAfter.repeat!.pivot)
    expect(worldPivot.x).toBeCloseTo(360, 4)
    expect(worldPivot.y).toBeCloseTo(160, 4)
    expect(() => validateDocument(out)).not.toThrow()

    editor.undo()
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(beforeTintBytes)
  })
})

// ---------------------------------------------------------------------------
// Issue #6998: Paste to Replace (⇧⌘R) preserves connectors, animations, masks & patterns
// ---------------------------------------------------------------------------
describe('#6998 Paste to Replace (⇧⌘R) preserves connectors, animations, masks, and pattern sources', () => {
  test('one-to-one Paste to Replace remaps connectors, animation tracks, pattern sources, prototype refs, and preserves mask flag with Undo/Redo', () => {
    const doc = blank('paste-replace-full-semantics')
    doc.schemaVersion = 38

    const src = node('frame', 0, 0, 100, 100)
    const target = node('frame', 200, 0, 100, 100)
    const repl = node('frame', 400, 0, 100, 100)
    repl.fills = [paint('#22c55e')]

    const conn = node('vector', 100, 50, 100, 1)
    conn.fills = []
    conn.strokes = [stroke('#111827', 2)]
    conn.connector = {
      from: { nodeId: src.id, anchor: { x: 1, y: 0.5 }, point: { x: 100, y: 50 } },
      to: { nodeId: target.id, anchor: { x: 0, y: 0.5 }, point: { x: 200, y: 50 } },
      style: 'straight',
    }

    const patUser = node('rectangle', 0, 200, 80, 80)
    patUser.fills = [{ ...paint('#ffffff', 'pattern'), sourceNodeId: target.id }]

    const maskGrp = node('group', 200, 200, 140, 140)
    maskGrp.fills = []
    const maskCircle = node('ellipse', 0, 0, 80, 80)
    maskCircle.mask = true
    maskCircle.maskType = 'alpha'
    const bigSquare = node('rectangle', 0, 0, 140, 140)
    bigSquare.fills = [paint('#ef4444')]
    maskGrp.children = [maskCircle.id, bigSquare.id]

    const maskRepl = node('rectangle', 400, 200, 80, 80)
    maskRepl.fills = [paint('#000000')]

    doc.nodes = {
      [src.id]: src,
      [target.id]: target,
      [repl.id]: repl,
      [conn.id]: conn,
      [patUser.id]: patUser,
      [maskGrp.id]: maskGrp,
      [maskCircle.id]: maskCircle,
      [bigSquare.id]: bigSquare,
      [maskRepl.id]: maskRepl,
    }
    doc.pages[0].children = [src.id, target.id, repl.id, conn.id, patUser.id, maskGrp.id, maskRepl.id]
    doc.prototype = {
      startNode: target.id,
      flows: [{ id: 'f1', name: 'Main', startNode: target.id }],
      interactions: {
        [src.id]: [{ trigger: 'click', actions: [{ kind: 'navigate', target: target.id, transitionStyle: 'none' }] }],
      },
    }
    doc.animations = [
      {
        id: 'clip1',
        name: 'Fade',
        pageId: doc.pages[0].id,
        durationMs: 1000,
        delayMs: 0,
        repeat: 'once',
        tracks: [
          {
            nodeId: target.id,
            rotationTurns: 0,
            keyframes: [
              {
                timeMs: 0,
                easing: { kind: 'linear' },
                value: {
                  kind: 'frame',
                  transform: [...target.transform],
                  width: 100,
                  height: 100,
                  opacity: 1,
                  radii: [0, 0, 0, 0],
                  smoothing: 0,
                  fills: [],
                  strokes: [],
                  effects: [],
                },
              },
              {
                timeMs: 1000,
                easing: { kind: 'linear' },
                value: {
                  kind: 'frame',
                  transform: [...target.transform],
                  width: 100,
                  height: 100,
                  opacity: 0.2,
                  radii: [0, 0, 0, 0],
                  smoothing: 0,
                  fills: [],
                  strokes: [],
                  effects: [],
                },
              },
            ],
          },
        ],
      },
    ]

    const editor = makeEditor(doc)
    const beforeBytes = encodeDocumentBinary(editor.authoredDocument)

    // 1. Replace TargetScreen with GreenRepl
    editor.select([repl.id])
    editor.copy()
    editor.select([target.id])
    editor.pasteToSelection(true)

    const [newTargetId] = editor.state.selection
    expect(newTargetId).toBeTruthy()
    expect(newTargetId).not.toBe(target.id)
    const afterReplace1 = editor.authoredDocument
    expect(afterReplace1.nodes[target.id]).toBeUndefined()
    expect(afterReplace1.nodes[conn.id].connector?.to.nodeId).toBe(newTargetId)
    expect(afterReplace1.nodes[conn.id].connector?.from.nodeId).toBe(src.id)
    expect(afterReplace1.animations?.[0].tracks.map(t => t.nodeId)).toEqual([newTargetId])
    expect(afterReplace1.nodes[patUser.id].fills[0].sourceNodeId).toBe(newTargetId)
    expect(afterReplace1.prototype?.startNode).toBe(newTargetId)
    expect(afterReplace1.prototype?.flows?.[0].startNode).toBe(newTargetId)
    expect(afterReplace1.prototype?.interactions[src.id]?.[0].actions[0]).toMatchObject({
      kind: 'navigate',
      target: newTargetId,
    })
    expect(() => validateDocument(afterReplace1)).not.toThrow()
    expect(decodeDocumentBinary(encodeDocumentBinary(afterReplace1))).toEqual(afterReplace1)

    // 2. Replace MaskCircle with MaskRepl (must inherit mask: true, maskType: 'alpha')
    editor.select([maskRepl.id])
    editor.copy()
    editor.select([maskCircle.id])
    editor.pasteToSelection(true)

    const [newMaskId] = editor.state.selection
    expect(newMaskId).toBeTruthy()
    expect(newMaskId).not.toBe(maskCircle.id)
    const afterReplace2 = editor.authoredDocument
    expect(afterReplace2.nodes[maskCircle.id]).toBeUndefined()
    expect(afterReplace2.nodes[newMaskId].mask).toBe(true)
    expect(afterReplace2.nodes[newMaskId].maskType).toBe('alpha')
    expect(() => validateDocument(afterReplace2)).not.toThrow()

    const afterAllBytes = encodeDocumentBinary(afterReplace2)
    editor.undo()
    editor.undo()
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(beforeBytes)
    editor.redo()
    editor.redo()
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(afterAllBytes)
  })

  test('replacing a mask layer with an unsupported mask kind (slice) never produces an invalid masked slice', () => {
    const doc = blank('paste-replace-mask-slice')
    doc.schemaVersion = 10
    const grp = node('group', 0, 0, 100, 100)
    grp.fills = []
    const maskCircle = node('ellipse', 0, 0, 80, 80)
    maskCircle.mask = true
    maskCircle.maskType = 'alpha'
    const content = node('rectangle', 0, 0, 100, 100)
    grp.children = [maskCircle.id, content.id]
    const slice = node('slice', 150, 0, 60, 60)
    slice.fills = []
    slice.strokes = []
    slice.effects = []
    doc.nodes = { [grp.id]: grp, [maskCircle.id]: maskCircle, [content.id]: content, [slice.id]: slice }
    doc.pages[0].children = [grp.id, slice.id]

    const editor = makeEditor(doc)
    editor.select([slice.id])
    editor.copy()
    editor.select([maskCircle.id])
    editor.pasteToSelection(true)

    const [newId] = editor.state.selection
    expect(editor.authoredDocument.nodes[newId].kind).toBe('slice')
    expect(editor.authoredDocument.nodes[newId].mask).toBe(false)
    expect(editor.authoredDocument.nodes[newId].maskType).toBeUndefined()
    expect(() => validateDocument(editor.authoredDocument)).not.toThrow()
  })
})
