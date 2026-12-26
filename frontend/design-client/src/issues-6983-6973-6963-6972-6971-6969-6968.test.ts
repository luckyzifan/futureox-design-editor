import { afterEach, describe, expect, test } from 'vitest'
import { Editor } from './engine'
import {
  blank,
  defaultLayout,
  defaultPatternTile,
  defaultSizing,
  defaultTextStyle,
  effect,
  node,
  paint,
  stroke,
  validateDocument,
  type DesignDocument,
  type Matrix,
  type Paint,
} from './model'
import { emptySystem } from './design-system'
import { encodePngDataUri } from './png-rgba'
import { allParents, scene, worldMatrix } from './geometry'
import { kernelLayout } from './kernel/picking'
import { interfacePreference } from './interface-preference'
import { readSketchNodeBinding, setSketchNodeBinding } from './sketch-node-bindings'
import {
  primaryImageFill,
  replaceImageLayerSource,
  replaceImageWithFill,
  trimImageTransparency,
} from './sketch-image-commands'
import { populateSketchData, prepareSketchDataSupplier } from './sketch-data'
import { nestedPrototypeView } from './prototype-nested-scroll'
import { querySelection } from './selection-queries'
import { applyDuplication, prepareDuplication } from './commands/duplication-command'
import { planBatchRename } from './batch-rename'
import {
  FIGMA_VARIANT_AXIS_ORDER,
  renameSketchVariantAxis,
  setVariantAxisOrder,
  variantAxisOrder,
} from './sketch-variants'
import { removeVariantAxisInDoc, reorderVariantAxisInDoc } from './sketch-variant-draft'
import {
  appendCopiedPaintRow,
  copyPaintRow,
  duplicatePaintRow,
  hasCopiedPaintRow,
  movePaintRow,
  removePaintRow,
  removePaintRowById,
  resetPaintRowClipboard,
} from './paint-row-clipboard'
import { applyFigmaTextShortcut } from './figma-text-shortcuts'
import { applyTextStyleToRange } from './text'

const editors: Editor[] = []

function makeEditor(doc: DesignDocument) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

afterEach(() => {
  editors.splice(0).forEach(editor => editor.dispose())
  resetPaintRowClipboard()
  interfacePreference.reset()
})

function makePng(
  width: number,
  height: number,
  pixel: (x: number, y: number) => [number, number, number, number],
) {
  const rgba = new Uint8Array(width * height * 4)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      rgba.set(pixel(x, y), (y * width + x) * 4)
    }
  }
  return encodePngDataUri(width, height, rgba)
}

function imagePaint(uri: string, extra: Partial<Paint> = {}): Paint {
  return { ...paint('#ffffff', 'image'), image: uri, fit: 'cover', ...extra }
}

describe('#6983 Sketch image commands, Sketch Data, and nested scroll sticky bar', () => {
  test('replaceImageWithFill preserves fit/transform/tile and never buries image below opaque solid fills', () => {
    const uri = makePng(20, 20, () => [16, 185, 129, 255])
    const doc = blank('Replace Image With Fill')
    doc.schemaVersion = 20
    const cropMatrix: Matrix = [0.5, 0, 0, 0.5, 0.25, 0.25]
    const tile = { ...defaultPatternTile(), mode: 'grid' as const, size: [12, 12] as [number, number] }
    const rect = node('rectangle', 0, 0, 120, 120)
    rect.fills = [
      paint('#ef4444'),
      imagePaint(uri, { fit: 'contain', transform: cropMatrix, tile }),
    ]
    setSketchNodeBinding(doc, rect, 'sketchSourceBitmap', 'true')
    setSketchNodeBinding(doc, rect, 'sketchBitmap', '1')
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]

    const editor = makeEditor(doc)
    editor.select([rect.id])
    expect(replaceImageWithFill(editor)).toBe(true)

    const after = editor.state.doc.nodes[rect.id]
    expect(after.fills.map(f => f.kind)).toEqual(['solid', 'image'])
    expect(after.fills[0].color).toBe('#ef4444')
    expect(after.fills[1].fit).toBe('contain')
    expect(after.fills[1].transform).toEqual(cropMatrix)
    expect(after.fills[1].tile).toEqual(tile)
    expect(readSketchNodeBinding(editor.state.doc, after, 'sketchSourceBitmap')).toBeUndefined()
    expect(readSketchNodeBinding(editor.state.doc, after, 'sketchBitmap')).toBeUndefined()
    expect(() => validateDocument(editor.authoredDocument)).not.toThrow()
  })

  test('primaryImageFill skips hidden image fills and targets the first visible image fill', async () => {
    const hiddenUri = makePng(16, 16, () => [200, 0, 0, 255])
    const visibleUri = makePng(20, 20, (x, y) =>
      x >= 5 && x < 15 && y >= 5 && y < 15 ? [0, 180, 90, 255] : [0, 0, 0, 0],
    )
    const replacementUri = makePng(12, 12, () => [0, 90, 240, 255])

    const doc = blank('Hidden Image Fill')
    const rect = node('rectangle', 0, 0, 100, 100)
    rect.fills = [
      imagePaint(hiddenUri, { visible: false }),
      imagePaint(visibleUri, { visible: true }),
    ]
    const onlyHidden = node('rectangle', 140, 0, 60, 60)
    onlyHidden.fills = [imagePaint(hiddenUri, { visible: false })]
    doc.nodes[rect.id] = rect
    doc.nodes[onlyHidden.id] = onlyHidden
    doc.pages[0].children = [rect.id, onlyHidden.id]

    expect(primaryImageFill(rect)?.image).toBe(visibleUri)
    expect(primaryImageFill(onlyHidden)).toBeUndefined()

    const editor = makeEditor(doc)
    editor.select([rect.id])
    expect(await trimImageTransparency(editor)).toEqual({ status: 'trimmed', trimmedCount: 1 })
    const afterTrim = editor.state.doc.nodes[rect.id]
    expect(afterTrim.fills[0].image).toBe(hiddenUri)
    expect(afterTrim.fills[0].visible).toBe(false)
    expect(afterTrim.fills[1].image).not.toBe(visibleUri)
    expect(afterTrim.width).toBeCloseTo(50, 4)

    expect(replaceImageLayerSource(editor, rect.id, replacementUri)).toBe(true)
    const afterReplace = editor.state.doc.nodes[rect.id]
    expect(afterReplace.fills[0].image).toBe(hiddenUri)
    expect(afterReplace.fills[1].image).toBe(replacementUri)
  })

  test('trimImageTransparency keeps direct child world coordinates pinned and converts fill sizing to fixed', async () => {
    const paddedUri = makePng(20, 20, (x, y) =>
      x >= 5 && x < 15 && y >= 5 && y < 15 ? [239, 68, 68, 255] : [0, 0, 0, 0],
    )
    const doc = blank('Trim Frame With Child')
    doc.schemaVersion = 12
    const autoParent = node('frame', 0, 0, 400, 300)
    autoParent.layout = {
      ...defaultLayout(),
      mode: 'vertical',
      gap: 0,
      padding: [0, 0, 0, 0],
      align: 'start',
      justify: 'start',
    }
    const frame = node('frame', 300, 0, 100, 100)
    frame.fills = [imagePaint(paddedUri, { fit: 'cover' })]
    frame.guides = [{ id: 'g1', axis: 'x', position: 40 }, { id: 'g2', axis: 'y', position: 35 }]
    const child = node('rectangle', 20, 20, 30, 30)
    frame.children = [child.id]

    const autoChild = node('rectangle', 0, 0, 100, 100)
    autoChild.sizing = { ...defaultSizing(), width: 'fill', height: 'fill' }
    autoChild.fills = [imagePaint(paddedUri, { fit: 'cover' })]
    autoParent.children = [autoChild.id]

    doc.nodes[frame.id] = frame
    doc.nodes[child.id] = child
    doc.nodes[autoParent.id] = autoParent
    doc.nodes[autoChild.id] = autoChild
    doc.pages[0].children = [frame.id, autoParent.id]

    const editor = makeEditor(doc)
    const beforeChildWorld = worldMatrix(editor.state.doc, child.id, allParents(editor.state.doc))
    expect(beforeChildWorld[4]).toBeCloseTo(320, 4)
    expect(beforeChildWorld[5]).toBeCloseTo(20, 4)

    editor.select([frame.id])
    expect(await trimImageTransparency(editor)).toEqual({ status: 'trimmed', trimmedCount: 1 })
    const afterFrame = editor.state.doc.nodes[frame.id]
    const afterChild = editor.state.doc.nodes[child.id]
    expect(afterFrame.transform[4]).toBeCloseTo(325, 4)
    expect(afterFrame.transform[5]).toBeCloseTo(25, 4)
    expect(afterFrame.width).toBeCloseTo(50, 4)
    expect(afterFrame.height).toBeCloseTo(50, 4)
    expect(afterChild.transform[4]).toBeCloseTo(-5, 4)
    expect(afterChild.transform[5]).toBeCloseTo(-5, 4)
    expect(afterFrame.guides?.map(g => g.position)).toEqual([15, 10])
    const afterChildWorld = worldMatrix(editor.state.doc, child.id, allParents(editor.state.doc))
    expect(afterChildWorld[4]).toBeCloseTo(320, 4)
    expect(afterChildWorld[5]).toBeCloseTo(20, 4)

    // Auto-layout child switches fill sizing to fixed so trimmed size persists.
    // 400x300 cover with 20x20 image (scale=20) trims 10x10 opaque center to 200x200.
    editor.select([autoChild.id])
    expect(await trimImageTransparency(editor)).toEqual({ status: 'trimmed', trimmedCount: 1 })
    const afterAutoChild = editor.state.doc.nodes[autoChild.id]
    expect(afterAutoChild.sizing?.width).toBe('fixed')
    expect(afterAutoChild.sizing?.height).toBe('fixed')
    expect(afterAutoChild.width).toBeCloseTo(200, 4)
    expect(afterAutoChild.height).toBeCloseTo(200, 4)
  })

  test('populateSketchData unbinds bindings.text, prunes stale textRuns bindings, and overrides shared layer styles', () => {
    interfacePreference.set({ uiMode: 'sketch' })
    const doc = blank('Sketch Data Bindings & Styles')
    doc.schemaVersion = 12
    const system = (doc.designSystem = emptySystem())
    system.collections.main = { name: 'Main', modes: ['Default'], defaultMode: 'Default' }
    system.activeModes.main = 'Default'
    system.variables.vName = { name: 'Name', kind: 'string', collection: 'main', values: { Default: 'PinnedVarName' } }
    system.variables.vColor = { name: 'RunColor', kind: 'color', collection: 'main', values: { Default: '#ef4444' } }
    system.styles.ls1 = { name: 'Blue Layer Style', kind: 'paint', value: [paint('#2563eb')] }

    const textNode = node('text', 0, 0, 200, 40)
    textNode.text = 'PinnedVarName'
    textNode.textRuns = [
      { start: 0, end: 6, color: '#ef4444' },
      { start: 6, end: 13, color: '#ef4444' },
    ]
    textNode.bindings = { text: 'vName', 'textRuns.0.color': 'vColor', 'textRuns.1.color': 'vColor' }

    const styledShape = node('rectangle', 0, 60, 80, 80)
    styledShape.fills = [paint('#2563eb')]
    styledShape.styleRefs = { fills: 'ls1' }

    doc.nodes[textNode.id] = textNode
    doc.nodes[styledShape.id] = styledShape
    doc.pages[0].children = [textNode.id, styledShape.id]

    const editor = makeEditor(doc)
    const textResult = populateSketchData(editor, {
      datasetId: 'builtin-names',
      targetIds: [textNode.id],
      order: 'sequential',
      locale: 'en',
    })
    expect(textResult.populated).toBe(1)
    const afterText = editor.state.doc.nodes[textNode.id]
    expect(afterText.text).not.toBe('PinnedVarName')
    expect(afterText.bindings?.text).toBeUndefined()
    expect(() => validateDocument(editor.authoredDocument)).not.toThrow()

    // Supply a 2-character text so the 2nd textRun is dropped and its binding pruned.
    editor.select([textNode.id])
    const supplier = prepareSketchDataSupplier(editor, 'text')
    supplier.apply(['Hi'])
    const afterShort = editor.state.doc.nodes[textNode.id]
    expect(afterShort.text).toBe('Hi')
    expect(afterShort.bindings?.['textRuns.1.color']).toBeUndefined()
    expect(() => validateDocument(editor.authoredDocument)).not.toThrow()

    // Populate avatar on shared layer style node without snapping back to pure solid style.
    const avatarResult = populateSketchData(editor, {
      datasetId: 'builtin-avatars',
      targetIds: [styledShape.id],
      order: 'sequential',
    })
    expect(avatarResult.populated).toBe(1)
    const afterShape = editor.state.doc.nodes[styledShape.id]
    expect(afterShape.sketchLayerStyleOverridden).toBe(true)
    expect(afterShape.fills.some(f => f.kind === 'image' && f.visible)).toBe(true)
    expect(() => validateDocument(editor.authoredDocument)).not.toThrow()
  })

  test('nested scroll sticky bar inside auto-layout container stays pinned at viewport y=0 after kernelLayout', () => {
    const doc = blank('Nested Scroll Auto-Layout Sticky')
    doc.schemaVersion = 39
    const screen = node('frame', 0, 0, 320, 480)
    const scroller = node('frame', 0, 0, 320, 200)
    scroller.prototypeOverflow = 'vertical'
    scroller.clip = true

    const alSection = node('frame', 0, 0, 320, 600)
    alSection.layout = {
      ...defaultLayout(),
      mode: 'vertical',
      gap: 0,
      padding: [0, 0, 0, 0],
      align: 'start',
      justify: 'start',
    }
    alSection.sizing = { ...defaultSizing(), width: 'fixed', height: 'hug' }

    const header = node('rectangle', 0, 0, 320, 40)
    header.name = 'StickyHeader'
    header.stickyScroll = true
    const body = node('rectangle', 0, 40, 320, 560)
    body.name = 'Body'

    alSection.children = [header.id, body.id]
    scroller.children = [alSection.id]
    screen.children = [scroller.id]
    doc.nodes = Object.fromEntries([screen, scroller, alSection, header, body].map(n => [n.id, n]))
    doc.pages[0].children = [screen.id]

    const laidOut = kernelLayout(doc)
    const view = nestedPrototypeView(laidOut, screen.id, { [scroller.id]: { x: 0, y: 120 } }, true)
    const projected = kernelLayout(view.doc)
    const entries = new Map(scene(projected, doc.pages[0].id).map(entry => [entry.id, entry]))

    expect(entries.get(header.id)?.bounds.y).toBeCloseTo(0, 4)
    expect(entries.get(body.id)?.bounds.y).toBeCloseTo(-80, 4)
  })
})

describe('#6973 & #6963 selection-queries precision across geometry, fonts, variable modes, empty runs, and group tint', () => {
  test('#6973 distinguishes polygon/star cornerRadius, strokeWeights, and deduplicates rich-text font sets', () => {
    const doc = blank('Selection Queries #6973')
    const pSharp = node('polygon', 0, 0, 80, 80)
    pSharp.cornerRadius = 0
    const pSharpDefault = node('polygon', 100, 0, 80, 80)
    const pRounded = node('polygon', 200, 0, 80, 80)
    pRounded.cornerRadius = 24
    for (const p of [pSharp, pSharpDefault, pRounded]) p.fills = [paint('#3b82f6')]

    const rUniform = node('rectangle', 0, 120, 80, 80)
    rUniform.strokes = [stroke('#111111', 2)]
    const rTopBorder = node('rectangle', 100, 120, 80, 80)
    rTopBorder.strokes = [stroke('#111111', 2)]
    rTopBorder.strokeWeights = [8, 0, 0, 0]
    const rTopBorder2 = node('rectangle', 200, 120, 80, 80)
    rTopBorder2.strokes = [stroke('#111111', 2)]
    rTopBorder2.strokeWeights = [8, 0, 0, 0]

    const t1 = node('text', 0, 240, 200, 30)
    t1.text = 'Alpha Beta Gamma'
    t1.textStyle = { ...defaultTextStyle(), fontId: 'default', weight: 400 }
    t1.textRuns = [
      { start: 0, end: 5, weight: 700 },
      { start: 11, end: 16, weight: 700 },
    ]
    const t2 = node('text', 0, 280, 200, 30)
    t2.text = 'Alpha Beta'
    t2.textStyle = { ...defaultTextStyle(), fontId: 'default', weight: 400 }
    t2.textRuns = [{ start: 0, end: 5, weight: 700 }]
    const tPlain = node('text', 0, 320, 200, 30)
    tPlain.text = 'Alpha'
    tPlain.textStyle = { ...defaultTextStyle(), fontId: 'default', weight: 400 }

    const all = [pSharp, pSharpDefault, pRounded, rUniform, rTopBorder, rTopBorder2, t1, t2, tPlain]
    doc.nodes = Object.fromEntries(all.map(item => [item.id, item]))
    doc.pages[0].children = all.map(item => item.id)

    const editor = makeEditor(doc)
    const state = editor.state.doc
    const page = editor.state.page

    expect(querySelection(state, page, [pSharp.id], 'properties', 'figma')).toEqual([pSharp.id, pSharpDefault.id])
    expect(querySelection(state, page, [pRounded.id], 'properties', 'figma')).toEqual([pRounded.id])

    expect(querySelection(state, page, [rUniform.id], 'stroke', 'figma')).toEqual([rUniform.id])
    expect(querySelection(state, page, [rUniform.id], 'properties', 'figma')).toEqual([rUniform.id])
    expect(querySelection(state, page, [rTopBorder.id], 'stroke', 'figma')).toEqual([rTopBorder.id, rTopBorder2.id])
    expect(querySelection(state, page, [rTopBorder.id], 'properties', 'figma')).toEqual([rTopBorder.id, rTopBorder2.id])

    expect(querySelection(state, page, [t1.id], 'font', 'figma')).toEqual([t1.id, t2.id])
    expect(querySelection(state, page, [tPlain.id], 'font', 'figma')).toEqual([tPlain.id])
  })

  test('#6963 matches variable-bound appearances across Light/Dark modes, normalizes empty textRuns, and excludes Sketch Group Tint', () => {
    const doc = blank('Selection Queries #6963')
    doc.schemaVersion = 12
    const system = (doc.designSystem = emptySystem())
    system.collections.Theme = { name: 'Theme', modes: ['Light', 'Dark'], defaultMode: 'Light' }
    system.activeModes.Theme = 'Light'
    system.variables.brand = {
      name: 'Brand',
      kind: 'color',
      collection: 'Theme',
      values: { Light: '#2563eb', Dark: '#60a5fa' },
    }
    system.variables.otherBrand = {
      name: 'OtherBrand',
      kind: 'color',
      collection: 'Theme',
      values: { Light: '#2563eb', Dark: '#60a5fa' },
    }
    system.variables.shadowTint = {
      name: 'ShadowTint',
      kind: 'color',
      collection: 'Theme',
      values: { Light: '#1e3a8a', Dark: '#93c5fd' },
    }
    system.variables.otherShadowTint = {
      name: 'OtherShadowTint',
      kind: 'color',
      collection: 'Theme',
      values: { Light: '#1e3a8a', Dark: '#93c5fd' },
    }

    const lightFrame = node('frame', 0, 0, 200, 200)
    const darkFrame = node('frame', 240, 0, 200, 200)
    darkFrame.variableModes = { Theme: 'Dark' }

    const makeBox = (x: number, colorVar?: string, fxVar?: string) => {
      const box = node('rectangle', x, 20, 60, 60)
      box.fills = [paint('#2563eb')]
      box.strokes = [stroke('#2563eb', 2)]
      box.effects = [{ ...effect('shadow'), color: '#1e3a8a' }]
      if (colorVar && fxVar) {
        box.bindings = {
          'fills.0.color': colorVar,
          'strokes.0.paint.color': colorVar,
          'effects.0.color': fxVar,
        }
      }
      return box
    }

    const lightBox = makeBox(20, 'brand', 'shadowTint')
    const darkBox = makeBox(20, 'brand', 'shadowTint')
    const otherVarBox = makeBox(100, 'otherBrand', 'otherShadowTint')
    const unboundBox = makeBox(100)
    lightFrame.children = [lightBox.id, unboundBox.id]
    darkFrame.children = [darkBox.id, otherVarBox.id]

    const txtPlain = node('text', 0, 240, 120, 30)
    txtPlain.text = 'Hello'
    const txtEmptyRuns = node('text', 140, 240, 120, 30)
    txtEmptyRuns.text = 'World'
    txtEmptyRuns.textRuns = []

    const plainRed = node('rectangle', 0, 300, 60, 60)
    plainRed.fills = [paint('#ef4444')]
    const redTintGroup = node('group', 100, 300, 60, 60)
    redTintGroup.fills = [paint('#ef4444')]
    const groupChild = node('rectangle', 0, 0, 60, 60)
    groupChild.fills = [paint('#94a3b8')]
    redTintGroup.children = [groupChild.id]

    const tintFrame = node('frame', 200, 300, 60, 60)
    tintFrame.fills = [{ ...paint('#ef4444'), id: 'sketch-instance-tint' }]

    const all = [
      lightFrame, darkFrame, lightBox, darkBox, otherVarBox, unboundBox,
      txtPlain, txtEmptyRuns, plainRed, redTintGroup, groupChild, tintFrame,
    ]
    doc.nodes = Object.fromEntries(all.map(item => [item.id, item]))
    doc.pages[0].children = [lightFrame.id, darkFrame.id, txtPlain.id, txtEmptyRuns.id, plainRed.id, redTintGroup.id, tintFrame.id]

    const editor = makeEditor(doc)
    const state = editor.state.doc
    const page = editor.state.page

    // Confirm Rust resolved different colors in Light vs Dark mode!
    expect(state.nodes[lightBox.id].fills[0].color).toBe('#2563eb')
    expect(state.nodes[darkBox.id].fills[0].color).toBe('#60a5fa')

    for (const kind of ['fill', 'stroke', 'effect', 'properties'] as const) {
      expect(querySelection(state, page, [lightBox.id], kind, 'figma'), kind).toEqual([lightBox.id, darkBox.id])
    }
    expect(querySelection(state, page, [txtPlain.id], 'text', 'figma')).toEqual([txtPlain.id, txtEmptyRuns.id])
    expect(querySelection(state, page, [plainRed.id], 'fill', 'figma')).toEqual([plainRed.id])
    expect(querySelection(state, page, [plainRed.id], 'fill', 'sketch')).toEqual([plainRed.id])
  })
})

describe('#6972 duplication-command vectorGeometry scaling and Figma Section auto-expand unbind', () => {
  test('smart duplicate sizeRatios scales vectorGeometry fill/stroke/cornerSource outlines', () => {
    const doc = blank('Smart Duplicate VectorGeometry')
    const vec = node('vector', 100, 0, 100, 100)
    vec.vectorGeometry = {
      fillRule: 'nonzero',
      fill: [{ move: [0, 0] }, { line: [100, 0] }, { line: [100, 100] }, { line: [0, 100] }, 'close'],
      stroke: [{ move: [0, 0] }, { line: [100, 100] }],
      cornerSource: {
        network: {
          fillRule: 'nonzero',
          vertices: [
            { id: 'v0', x: 0, y: 0 },
            { id: 'v1', x: 100, y: 0 },
            { id: 'v2', x: 100, y: 100 },
            { id: 'v3', x: 0, y: 100 },
          ],
          edges: [
            { id: 'e0', from: 'v0', to: 'v1' },
            { id: 'e1', from: 'v1', to: 'v2' },
            { id: 'e2', from: 'v2', to: 'v3' },
            { id: 'e3', from: 'v3', to: 'v0' },
          ],
        },
        radii: [8, 8, 8, 8],
        smoothing: 0,
        scale: [1, 1],
      },
    }
    doc.nodes[vec.id] = vec
    doc.pages[0].children = [vec.id]

    const editor = makeEditor(doc)
    const repeat = {
      roots: [vec.id],
      reference: new Map<string, Matrix>([[vec.id, [1, 0, 0, 1, 0, 0]]]),
      referenceSizes: new Map([[vec.id, { width: 50, height: 50 }]]),
    }
    const plan = prepareDuplication(
      editor.authoredDocument,
      [vec.id],
      { kind: 'default' },
      { fresh: true, singleStep: true, mutable: false, repeat, canvas: 'figma' },
    )
    let createdId = ''
    const result = editor.change('Smart duplicate vector', draft => {
      const created = applyDuplication(draft, plan)
      createdId = created.roots[0]
    })
    expect(result.status).toBe('committed')
    const copy = editor.state.doc.nodes[createdId]
    expect(copy.width).toBeCloseTo(200, 4)
    expect(copy.height).toBeCloseTo(200, 4)
    const coords = (copy.vectorGeometry?.fill ?? []).flatMap(cmd =>
      cmd === 'close' ? [] : 'move' in cmd ? cmd.move : 'line' in cmd ? cmd.line : [],
    )
    expect(Math.max(...coords)).toBeCloseTo(200, 4)
    const strokeCoords = (copy.vectorGeometry?.stroke ?? []).flatMap(cmd =>
      cmd === 'close' ? [] : 'move' in cmd ? cmd.move : 'line' in cmd ? cmd.line : [],
    )
    expect(Math.max(...strokeCoords)).toBeCloseTo(200, 4)
    expect(copy.vectorGeometry?.cornerSource?.scale).toEqual([2, 2])
  })

  test('Figma Section Cmd+D auto-expand unbinds width/height variables on grown axes so duplicate never overflows', () => {
    interfacePreference.set({ uiMode: 'figma' })
    const doc = blank('Bound Section Expand')
    doc.schemaVersion = 12
    const system = (doc.designSystem = emptySystem())
    system.collections.dim = { name: 'Dim', modes: ['Default'], defaultMode: 'Default' }
    system.activeModes.dim = 'Default'
    system.variables.varSecW = { name: 'SecW', kind: 'number', collection: 'dim', values: { Default: 200 } }
    system.variables.varSecH = { name: 'SecH', kind: 'number', collection: 'dim', values: { Default: 140 } }
    system.variables.varOp = { name: 'Op', kind: 'number', collection: 'dim', values: { Default: 0.9 } }

    const section = node('section', 0, 0, 200, 140)
    section.name = 'BoundSection'
    section.bindings = { width: 'varSecW', height: 'varSecH', opacity: 'varOp' }
    const innerFrame = node('frame', 16, 20, 120, 90)
    innerFrame.name = 'InnerFrame'
    section.children = [innerFrame.id]
    doc.nodes[section.id] = section
    doc.nodes[innerFrame.id] = innerFrame
    doc.pages[0].children = [section.id]

    const editor = makeEditor(doc)
    editor.select([innerFrame.id])
    editor.duplicate()

    const afterSection = editor.state.doc.nodes[section.id]
    const newId = editor.state.selection[0]
    const dupFrame = editor.state.doc.nodes[newId]
    expect(dupFrame.transform[4] + dupFrame.width).toBeCloseTo(296, 4)
    expect(afterSection.width).toBeCloseTo(296, 4)
    expect(afterSection.bindings?.width).toBeUndefined()
    // Unchanged height axis and unrelated opacity stay bound!
    expect(afterSection.bindings?.height).toBe('varSecH')
    expect(afterSection.bindings?.opacity).toBe('varOp')
    expect(() => validateDocument(editor.authoredDocument)).not.toThrow()
  })
})

describe('#6971 batch-rename ALL-CAPS case conversion and variant axis rename/reorder/delete', () => {
  test('batch-rename converts ALL-CAPS names cleanly in Title Case and Sketch camelCase', () => {
    const doc = blank('Batch Rename Case')
    const a = node('rectangle')
    a.name = 'HELLO WORLD'
    const b = node('rectangle')
    b.name = 'MY_BUTTON_ICON'
    const c = node('rectangle')
    c.name = 'MIXED-case_LABEL'
    doc.nodes = { [a.id]: a, [b.id]: b, [c.id]: c }
    doc.pages[0].children = [a.id, b.id, c.id]
    const page = doc.pages[0].id

    const titlePlan = planBatchRename(doc, page, [a.id, b.id, c.id], { caseTransform: 'titlecase' })
    expect(Object.fromEntries(titlePlan.entries.map(e => [e.from, e.to]))).toEqual({
      'HELLO WORLD': 'Hello World',
      'MY_BUTTON_ICON': 'My_Button_Icon',
      'MIXED-case_LABEL': 'Mixed-Case_Label',
    })

    const camelPlan = planBatchRename(doc, page, [a.id, b.id, c.id], { renameTo: '%*c%' })
    expect(Object.fromEntries(camelPlan.entries.map(e => [e.from, e.to]))).toEqual({
      'HELLO WORLD': 'helloWorld',
      'MY_BUTTON_ICON': 'myButtonIcon',
      'MIXED-case_LABEL': 'mixedCaseLabel',
    })
  })

  test('renameSketchVariantAxis preserves figmaVariantAxisOrder position', () => {
    const doc = blank('Variant Axis Rename Order')
    doc.schemaVersion = 12
    const set = node('section', 0, 0, 300, 120)
    set.componentSet = true
    const m1 = node('frame', 10, 10, 80, 40)
    m1.name = 'Size=Small, State=Default'
    m1.component = { variants: { Size: 'Small', State: 'Default' }, properties: {} }
    const m2 = node('frame', 110, 10, 80, 40)
    m2.name = 'Size=Large, State=Hover'
    m2.component = { variants: { Size: 'Large', State: 'Hover' }, properties: {} }
    set.children = [m1.id, m2.id]
    doc.nodes = { [set.id]: set, [m1.id]: m1, [m2.id]: m2 }
    doc.pages[0].children = [set.id]
    setVariantAxisOrder(doc, set, ['Size', 'State'])

    const editor = makeEditor(doc)
    renameSketchVariantAxis(editor, set.id, 'Size', 'Scale')
    const afterSet = editor.state.doc.nodes[set.id]
    const afterM1 = editor.state.doc.nodes[m1.id]
    expect(JSON.parse(readSketchNodeBinding(editor.state.doc, afterSet, FIGMA_VARIANT_AXIS_ORDER) || '[]')).toEqual(['Scale', 'State'])
    expect(variantAxisOrder(editor.state.doc, afterSet, afterM1.component?.variants ?? {})).toEqual(['Scale', 'State'])
  })

  test('Sketch reorderVariantAxisInDoc refreshes member names and removeVariantAxisInDoc rejects collisions before mutating', () => {
    const doc = blank('Sketch Variant Reorder & Delete')
    doc.schemaVersion = 12
    const set = node('section', 0, 0, 300, 120)
    set.componentSet = true
    const m1 = node('frame', 10, 10, 80, 40)
    m1.name = 'Small/Default'
    m1.component = { variants: { Size: 'Small', State: 'Default' }, properties: {} }
    const m2 = node('frame', 110, 10, 80, 40)
    m2.name = 'Large/Hover'
    m2.component = { variants: { Size: 'Large', State: 'Hover' }, properties: {} }
    set.children = [m1.id, m2.id]
    doc.nodes = { [set.id]: set, [m1.id]: m1, [m2.id]: m2 }
    doc.pages[0].children = [set.id]

    const editor = makeEditor(doc)
    interfacePreference.set({ uiMode: 'sketch' })
    editor.reorderVariantAxis(set.id, 'Size', 1)
    expect(editor.state.doc.nodes[m1.id].name).toBe('Default/Small')
    expect(editor.state.doc.nodes[m2.id].name).toBe('Hover/Large')
    expect(variantAxisOrder(editor.state.doc, editor.state.doc.nodes[set.id], editor.state.doc.nodes[m1.id].component?.variants ?? {}))
      .toEqual(['State', 'Size'])

    // Conflict rejection: deleting Scale when both members have State=Default must throw before mutating.
    const conflictDoc = blank('Variant Conflict Delete')
    const cSet = node('section', 0, 0, 300, 120)
    cSet.componentSet = true
    const c1 = node('frame', 10, 10, 80, 40)
    c1.name = 'Small/Default'
    c1.component = { variants: { Scale: 'Small', State: 'Default' }, properties: {} }
    const c2 = node('frame', 110, 10, 80, 40)
    c2.name = 'Large/Default'
    c2.component = { variants: { Scale: 'Large', State: 'Default' }, properties: {} }
    cSet.children = [c1.id, c2.id]
    conflictDoc.nodes = { [cSet.id]: cSet, [c1.id]: c1, [c2.id]: c2 }
    conflictDoc.pages[0].children = [cSet.id]

    const snapshot = JSON.stringify(conflictDoc)
    expect(() => removeVariantAxisInDoc(conflictDoc, cSet.id, 'Scale', false)).toThrow(/冲突/)
    expect(JSON.stringify(conflictDoc)).toBe(snapshot)

    // Removing the only remaining axis is also rejected cleanly.
    const singleAxisDoc = blank('Single Axis')
    const sSet = node('section', 0, 0, 200, 100)
    sSet.componentSet = true
    const s1 = node('frame', 10, 10, 80, 40)
    s1.component = { variants: { State: 'Default' }, properties: {} }
    sSet.children = [s1.id]
    singleAxisDoc.nodes = { [sSet.id]: sSet, [s1.id]: s1 }
    singleAxisDoc.pages[0].children = [sSet.id]
    expect(() => removeVariantAxisInDoc(singleAxisDoc, sSet.id, 'State', true)).toThrow(/至少/)

    // Valid reorder in Sketch directly via reorderVariantAxisInDoc
    const directDoc = structuredClone(doc)
    reorderVariantAxisInDoc(directDoc, set.id, 'Size', 1, true)
    expect(directDoc.nodes[m1.id].name).toBe('Default/Small')
    expect(directDoc.nodes[m2.id].name).toBe('Hover/Large')
  })
})

describe('#6969 paint-row-clipboard bindings, effects copy, nodeMetadata sync, and rich-text preservation', () => {
  test('copyPaintRow / appendCopiedPaintRow preserves variable bindings, Sketch receipts, and supports effects', () => {
    const doc = blank('Clipboard Bindings')
    doc.schemaVersion = 12
    const system = (doc.designSystem = emptySystem())
    system.collections.theme = { name: 'Theme', modes: ['Light'], defaultMode: 'Light' }
    system.activeModes.theme = 'Light'
    system.variables.varRed = { name: 'Red', kind: 'color', collection: 'theme', values: { Light: '#ef4444' } }
    system.variables.varShadow = { name: 'Shadow', kind: 'color', collection: 'theme', values: { Light: '#0f172a' } }
    system.sketchContainers = {
      nodeMetadata: {},
    }

    const src = node('rectangle', 0, 0, 80, 80)
    src.fills = [paint('#ef4444')]
    src.strokes = [stroke('#ef4444', 2)]
    src.effects = [{ ...effect('shadow'), color: '#0f172a' }]
    src.bindings = {
      'fills.0.color': 'varRed',
      'sketchSwatchID.fill.0': 'SWATCH-RED',
      'strokes.0.paint.color': 'varRed',
      'sketchSwatchID.border.0': 'SWATCH-BORDER',
      'effects.0.color': 'varShadow',
    }
    const meta = system.sketchContainers.nodeMetadata as Record<string, { bindings?: Record<string, string> }>
    meta[src.id] = {
      bindings: {
        'sketchSwatchID.fill.0': 'META-SWATCH-RED',
        'sketchAdaptableColor.fill.0': 'META-ADAPT-RED',
      },
    }

    const dst = node('rectangle', 120, 0, 80, 80)
    dst.fills = [paint('#111111')]
    dst.strokes = []
    dst.effects = []
    doc.nodes = { [src.id]: src, [dst.id]: dst }
    doc.pages[0].children = [src.id, dst.id]

    copyPaintRow('fills', src.fills[0], { node: src, index: 0, document: doc })
    expect(hasCopiedPaintRow('fills')).toBe(true)
    expect(appendCopiedPaintRow(dst, 'fills', true, doc)).toBe(1)
    expect(dst.bindings?.['fills.1.color']).toBe('varRed')
    expect(dst.bindings?.['sketchSwatchID.fill.1']).toBe('SWATCH-RED')
    expect(meta[dst.id]?.bindings).toEqual({
      'sketchSwatchID.fill.1': 'META-SWATCH-RED',
      'sketchAdaptableColor.fill.1': 'META-ADAPT-RED',
    })

    copyPaintRow('strokes', src.strokes[0], { node: src, index: 0, document: doc })
    expect(appendCopiedPaintRow(dst, 'strokes', true, doc)).toBe(0)
    expect(dst.bindings?.['strokes.0.paint.color']).toBe('varRed')
    expect(dst.bindings?.['sketchSwatchID.border.0']).toBe('SWATCH-BORDER')

    copyPaintRow('effects', src.effects[0], { node: src, index: 0, document: doc })
    expect(hasCopiedPaintRow('effects')).toBe(true)
    expect(appendCopiedPaintRow(dst, 'effects', true, doc)).toBe(0)
    expect(dst.effects).toHaveLength(1)
    expect(dst.effects[0].id).not.toBe(src.effects[0].id)
    expect(dst.bindings?.['effects.0.color']).toBe('varShadow')

    // Cross-document paste drops foreign document variables cleanly.
    const otherDoc = blank('Other Doc')
    const foreignDst = node('rectangle', 0, 0, 60, 60)
    foreignDst.effects = []
    otherDoc.nodes[foreignDst.id] = foreignDst
    otherDoc.pages[0].children = [foreignDst.id]
    expect(appendCopiedPaintRow(foreignDst, 'effects', true, otherDoc)).toBe(0)
    expect(foreignDst.bindings).toBeUndefined()
  })

  test('movePaintRow, duplicatePaintRow, removePaintRow, and removePaintRowById keep nodeMetadata indices synced', () => {
    const doc = blank('Metadata Sync')
    const system = (doc.designSystem = emptySystem())
    system.sketchContainers = { nodeMetadata: {} }
    const meta = system.sketchContainers.nodeMetadata as Record<string, { bindings?: Record<string, string> }>

    const shape = node('rectangle', 0, 0, 80, 80)
    shape.fills = [paint('#ef4444'), paint('#3b82f6')]
    shape.bindings = {
      'sketchSwatchID.fill.0': 'SW-RED',
      'sketchSwatchID.fill.1': 'SW-BLUE',
    }
    meta[shape.id] = {
      bindings: {
        'sketchSwatchID.fill.0': 'META-RED',
        'sketchSwatchID.fill.1': 'META-BLUE',
        'sketchAdaptableColor.fill.0': 'ADAPT-RED',
      },
    }
    doc.nodes[shape.id] = shape

    expect(movePaintRow(shape, 'fills', 0, 1, doc)).toBe(true)
    expect(shape.bindings).toEqual({
      'sketchSwatchID.fill.1': 'SW-RED',
      'sketchSwatchID.fill.0': 'SW-BLUE',
    })
    expect(meta[shape.id].bindings).toEqual({
      'sketchSwatchID.fill.1': 'META-RED',
      'sketchSwatchID.fill.0': 'META-BLUE',
      'sketchAdaptableColor.fill.1': 'ADAPT-RED',
    })

    expect(duplicatePaintRow(shape, 'fills', 0, doc)).toBe(1)
    expect(meta[shape.id].bindings).toEqual({
      'sketchSwatchID.fill.0': 'META-BLUE',
      'sketchSwatchID.fill.1': 'META-BLUE',
      'sketchSwatchID.fill.2': 'META-RED',
      'sketchAdaptableColor.fill.2': 'ADAPT-RED',
    })

    expect(removePaintRow(shape, 'fills', 0, doc)).toBe(true)
    expect(meta[shape.id].bindings).toEqual({
      'sketchSwatchID.fill.0': 'META-BLUE',
      'sketchSwatchID.fill.1': 'META-RED',
      'sketchAdaptableColor.fill.1': 'ADAPT-RED',
    })

    expect(removePaintRowById(shape, 'fills', shape.fills[1].id, doc)).toBe(true)
    expect(meta[shape.id].bindings).toEqual({
      'sketchSwatchID.fill.0': 'META-BLUE',
    })
  })

  test('duplicatePaintRow, movePaintRow, and removing a secondary fill preserve rich-text run colors & bindings', () => {
    const textNode = node('text', 0, 0, 200, 40)
    textNode.text = 'RED GREEN BLUE'
    textNode.fills = [paint('#111111'), paint('#94a3b8')]
    textNode.textRuns = [
      { start: 0, end: 3, color: '#ef4444' },
      { start: 4, end: 9, color: '#16a34a' },
      { start: 10, end: 14, color: '#2563eb' },
    ]
    textNode.bindings = { 'textRuns.0.color': 'varRed' }

    expect(duplicatePaintRow(textNode, 'fills', 0)).toBe(1)
    expect(textNode.textRuns.map(r => r.color)).toEqual(['#ef4444', '#16a34a', '#2563eb'])
    expect(textNode.bindings?.['textRuns.0.color']).toBe('varRed')

    expect(movePaintRow(textNode, 'fills', 0, 2)).toBe(true)
    expect(textNode.textRuns.map(r => r.color)).toEqual(['#ef4444', '#16a34a', '#2563eb'])
    expect(textNode.bindings?.['textRuns.0.color']).toBe('varRed')

    // Removing one secondary fill keeps per-run colors; removing the final fill clears them.
    expect(removePaintRow(textNode, 'fills', 2)).toBe(true)
    expect(removePaintRow(textNode, 'fills', 1)).toBe(true)
    expect(textNode.textRuns.map(r => r.color)).toEqual(['#ef4444', '#16a34a', '#2563eb'])
    expect(removePaintRow(textNode, 'fills', 0)).toBe(true)
    expect(textNode.textRuns.map(r => r.color)).toEqual([undefined, undefined, undefined])
    expect(textNode.bindings).toBeUndefined()
  })
})

describe('#6968 font weight clamping, mixed run.lineHeight preservation, and applyTextStyleToRange full-range attributes', () => {
  test('weight shortcuts clamp cleanly at 100..900 without falling to 1 or drifting to 101/201', () => {
    const doc = blank('Weight Steps')
    const txt = node('text', 0, 0, 200, 40)
    txt.text = 'WeightText'
    txt.textStyle = { ...defaultTextStyle(), weight: 400 }
    doc.nodes[txt.id] = txt
    doc.pages[0].children = [txt.id]

    const editor = makeEditor(doc)
    editor.select([txt.id])

    const decTrajectory: number[] = []
    for (let i = 0; i < 5; i++) {
      applyFigmaTextShortcut(editor, 'decrease-font-weight')
      decTrajectory.push(editor.state.doc.nodes[txt.id].textStyle?.weight ?? 0)
    }
    expect(decTrajectory).toEqual([300, 200, 100, 100, 100])

    const incTrajectory: number[] = []
    for (let i = 0; i < 4; i++) {
      applyFigmaTextShortcut(editor, 'increase-font-weight')
      incTrajectory.push(editor.state.doc.nodes[txt.id].textStyle?.weight ?? 0)
    }
    expect(incTrajectory).toEqual([200, 300, 400, 500])

    // Variable font / corrupted legacy weights snap cleanly onto the 100-900 ladder.
    editor.update([txt.id], n => { if (n.textStyle) n.textStyle.weight = 1 })
    expect(applyFigmaTextShortcut(editor, 'increase-font-weight')).toBe(true)
    expect(editor.state.doc.nodes[txt.id].textStyle?.weight).toBe(100)
    expect(applyFigmaTextShortcut(editor, 'decrease-font-weight')).toBe(false)

    editor.update([txt.id], n => { if (n.textStyle) n.textStyle.weight = 900 })
    expect(applyFigmaTextShortcut(editor, 'increase-font-weight')).toBe(false)
    expect(editor.state.doc.nodes[txt.id].textStyle?.weight).toBe(900)
  })

  test('line-height shortcut preserves and steps mixed per-run lineHeight instead of wiping runs', () => {
    const doc = blank('Mixed Line Height')
    const txt = node('text', 0, 0, 240, 80)
    txt.text = 'Hello World'
    txt.fontSize = 16
    txt.textStyle = { ...defaultTextStyle(), lineHeight: 1.35 }
    txt.textRuns = [
      { start: 0, end: 5, lineHeight: 1.2 },
      { start: 6, end: 11, lineHeight: 2.0 },
    ]
    doc.nodes[txt.id] = txt
    doc.pages[0].children = [txt.id]

    const editor = makeEditor(doc)
    editor.select([txt.id])

    expect(applyFigmaTextShortcut(editor, 'increase-line-height')).toBe(true)
    const afterInc = editor.state.doc.nodes[txt.id]
    expect(afterInc.textStyle?.lineHeight).toBeCloseTo(1.4125, 4)
    expect(afterInc.textRuns?.[0].lineHeight).toBeCloseTo(1.2625, 4)
    expect(afterInc.textRuns?.[1].lineHeight).toBeCloseTo(2.0625, 4)

    expect(applyFigmaTextShortcut(editor, 'decrease-line-height')).toBe(true)
    const afterDec = editor.state.doc.nodes[txt.id]
    expect(afterDec.textStyle?.lineHeight).toBeCloseTo(1.35, 4)
    expect(afterDec.textRuns?.[0].lineHeight).toBeCloseTo(1.2, 4)
    expect(afterDec.textRuns?.[1].lineHeight).toBeCloseTo(2.0, 4)
  })

  test('applyTextStyleToRange applies color, fontSize, underline, and strikethrough on full-text selection [0, length]', () => {
    const txt = node('text', 0, 0, 120, 40)
    txt.text = 'Hello'
    txt.fontSize = 16
    txt.textStyle = defaultTextStyle()

    applyTextStyleToRange(txt, 0, 5, {
      color: '#ff0000',
      fontSize: 32,
      underline: true,
      strikethrough: true,
      weight: 700,
    })

    expect(txt.fontSize).toBe(32)
    expect(txt.textStyle?.weight).toBe(700)
    expect(txt.textRuns).toEqual([
      {
        start: 0,
        end: 5,
        color: '#ff0000',
        underline: true,
        strikethrough: true,
      },
    ])

    // Clearing color at full range removes run.color while preserving underline/strikethrough.
    applyTextStyleToRange(txt, 0, 5, { color: undefined })
    expect(txt.textRuns?.[0].color).toBeUndefined()
    expect(txt.textRuns?.[0].underline).toBe(true)
    expect(txt.textRuns?.[0].strikethrough).toBe(true)
  })
})
