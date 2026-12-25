import { afterEach, describe, expect, test } from 'vitest'
import { createClip, easeInOut, pose } from './animation'
import { multiply } from './commands/affine'
import { insertInstance } from './components'
import { emptySystem, installLibrary, publishLibrary, setVariableMode } from './design-system'
import { Editor } from './engine'
import { hasUprightFrameAppearanceMirror } from './figma-flip'
import { VectorEngine } from './generated/design-kernel/design_kernel'
import {
  beginGradientCanvasEdit,
  endGradientCanvasEdit,
  gradientCanvasEdit,
  handleGradientCanvasKey,
  tryDeleteActiveGradientStop,
} from './gradient-canvas-edit'
import { interfacePreference } from './interface-preference'
import {
  blank,
  defaultLayout,
  defaultSizing,
  defaultTextStyle,
  effect,
  node,
  paint,
  stroke,
  validateDocument,
  type DesignDocument,
  type DesignNode,
  type Paint,
} from './model'
import { encodePngDataUri } from './png-rgba'
import {
  copyProperties,
  pasteImageAsFill,
  pasteProperties,
  pasteSelectiveProperties,
  readProperties,
} from './property-clipboard'
import { effectivePrototypeInteractions } from './prototype'
import { parseRichTextHtml, parseRichTextRtf } from './rich-text-paste'
import { updateSketchLayerStyle } from './sketch-layer-style'
import { buildSketchLibraryUpdatePackage, sketchLibraryChanges } from './sketch-library-updates'
import { applyMaskImage } from './sketch-mask-actions'
import {
  canReplaceSketchSelection,
  replacementSelection,
  replaceSketchSelection,
} from './sketch-replace-selection'
import { readSharedStyleContext, writeSharedStyleContext } from './sketch-shared-context'
import { defaultSketchFade, readSharedStyleFade, writeSharedStyleFade } from './sketch-shared-fade'
import { updateSketchTextStyle } from './sketch-text-style'

const editors: Editor[] = []
function makeEditor(doc: DesignDocument): Editor {
  const editor = new Editor(validateDocument(doc))
  editors.push(editor)
  return editor
}

afterEach(() => {
  endGradientCanvasEdit()
  while (editors.length) editors.pop()!.dispose()
  interfacePreference.reset()
})

const keyEvent = (key: string, shiftKey = false) => ({
  key,
  shiftKey,
  altKey: false,
  ctrlKey: false,
  metaKey: false,
})

function makeSplitRedBluePng(): string {
  // 4x4 opaque PNG: left 2 columns pure red (#ff0000), right 2 columns pure blue (#0000ff)
  const rgba = new Uint8Array(4 * 4 * 4)
  for (let y = 0; y < 4; y++) {
    for (let x = 0; x < 4; x++) {
      const i = (y * 4 + x) * 4
      if (x < 2) { rgba[i] = 255; rgba[i + 1] = 0; rgba[i + 2] = 0; rgba[i + 3] = 255 }
      else { rgba[i] = 0; rgba[i + 1] = 0; rgba[i + 2] = 255; rgba[i + 3] = 255 }
    }
  }
  return encodePngDataUri(4, 4, rgba)
}

function renderPixels(doc: DesignDocument, width: number, height: number): Uint8Array {
  const engine = new VectorEngine()
  try {
    engine.load_document(JSON.stringify(doc))
    return engine.render_rgba(JSON.stringify({
      pageId: doc.pages[0].id,
      width,
      height,
      view: { x: 0, y: 0, zoom: 1 },
      rasterProfile: 'figma',
      grid: false,
      transparent: false,
    }))
  } finally {
    engine.free()
  }
}

function pixelAt(bytes: Uint8Array, width: number, x: number, y: number): [number, number, number, number] {
  const i = (y * width + x) * 4
  return [bytes[i], bytes[i + 1], bytes[i + 2], bytes[i + 3]]
}

// ============================================================================
// Issue #7260 — gradient-canvas-edit.ts
// ============================================================================
describe('#7260 gradient canvas keyboard edit, style detach, stale color/interpolation, and stop variable bindings', () => {
  function makeStyledGradientDoc(uiMode: 'figma' | 'sketch', channel: 'fills' | 'strokes' = 'fills') {
    interfacePreference.set({ uiMode, locale: 'zh-CN' })
    const doc = blank('Gradient style test')
    doc.schemaVersion = 38
    const system = (doc.designSystem = emptySystem())
    const grad: Paint = {
      ...paint('#ff0000', 'linear'),
      stops: [
        { offset: 0, color: '#ff0000' },
        { offset: 0.5, color: '#00ff00' },
        { offset: 1, color: '#0000ff' },
      ],
    }
    system.styles.sGrad = { name: 'Grad', kind: 'paint', value: [grad] }
    const rect = node('rectangle', 0, 0, 120, 80)
    if (channel === 'fills') {
      rect.fills = [paint('#cccccc')]
      rect.styleRefs = { fills: 'sGrad' }
    } else {
      rect.strokes = [stroke('#cccccc', 4)]
      rect.styleRefs = { strokes: 'sGrad' }
    }
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]
    return { doc, rect, grad }
  }

  test('Figma bound gradient style auto-detaches on tryDeleteActiveGradientStop, Backspace/Delete, and Arrow keys', () => {
    // 1. tryDeleteActiveGradientStop detaches styleRefs.fills and persists stop deletion.
    {
      const { doc, rect } = makeStyledGradientDoc('figma', 'fills')
      const editor = makeEditor(doc)
      editor.select([rect.id])
      const resolvedPaintId = editor.state.doc.nodes[rect.id].fills[0].id
      beginGradientCanvasEdit(editor, rect.id, resolvedPaintId, 1)

      expect(tryDeleteActiveGradientStop(editor)).toBe(true)
      const after = editor.state.doc.nodes[rect.id]
      expect(after.styleRefs?.fills).toBeUndefined()
      expect(after.fills[0].stops).toHaveLength(2)
      expect(after.fills[0].stops.map(s => s.color)).toEqual(['#ff0000', '#0000ff'])
      expect(gradientCanvasEdit()?.selectedStop).toBe(0)
    }

    // 2. handleGradientCanvasKey (ArrowRight then Backspace) detaches styleRefs.fills and commits.
    {
      const { doc, rect } = makeStyledGradientDoc('figma', 'fills')
      const editor = makeEditor(doc)
      editor.select([rect.id])
      const resolvedPaintId = editor.state.doc.nodes[rect.id].fills[0].id
      beginGradientCanvasEdit(editor, rect.id, resolvedPaintId, 1)

      expect(handleGradientCanvasKey(editor, keyEvent('ArrowRight'))).toBe(true)
      expect(editor.state.doc.nodes[rect.id].styleRefs?.fills).toBeUndefined()
      expect(editor.state.doc.nodes[rect.id].fills[0].stops[1].offset).toBeCloseTo(0.51, 5)

      expect(handleGradientCanvasKey(editor, keyEvent('Backspace'))).toBe(true)
      expect(editor.state.doc.nodes[rect.id].fills[0].stops).toHaveLength(2)
    }

    // 3. Figma bound stroke gradient style also auto-detaches on ArrowRight and Delete.
    {
      const { doc, rect } = makeStyledGradientDoc('figma', 'strokes')
      const editor = makeEditor(doc)
      editor.select([rect.id])
      const resolvedPaintId = editor.state.doc.nodes[rect.id].strokes[0].paint.id
      beginGradientCanvasEdit(editor, rect.id, resolvedPaintId, 1)

      expect(handleGradientCanvasKey(editor, keyEvent('ArrowRight'))).toBe(true)
      expect(editor.state.doc.nodes[rect.id].styleRefs?.strokes).toBeUndefined()
      expect(editor.state.doc.nodes[rect.id].strokes[0].paint.stops[1].offset).toBeCloseTo(0.51, 5)

      expect(handleGradientCanvasKey(editor, keyEvent('Delete'))).toBe(true)
      expect(editor.state.doc.nodes[rect.id].strokes[0].paint.stops).toHaveLength(2)
    }

    // 4. Sketch mode keeps styleRefs.fills linked and marks sketchLayerStyleOverridden.
    {
      const { doc, rect } = makeStyledGradientDoc('sketch', 'fills')
      const editor = makeEditor(doc)
      editor.select([rect.id])
      const resolvedPaintId = editor.state.doc.nodes[rect.id].fills[0].id
      beginGradientCanvasEdit(editor, rect.id, resolvedPaintId, 1)

      expect(handleGradientCanvasKey(editor, keyEvent('ArrowRight'))).toBe(true)
      const afterArrow = editor.state.doc.nodes[rect.id]
      expect(afterArrow.styleRefs?.fills).toBe('sGrad')
      expect(afterArrow.sketchLayerStyleOverridden).toBe(true)
      expect(afterArrow.fills[0].stops[1].offset).toBeCloseTo(0.51, 5)

      expect(tryDeleteActiveGradientStop(editor)).toBe(true)
      expect(editor.state.doc.nodes[rect.id].fills[0].stops).toHaveLength(2)
    }
  })

  test('deleting stop 0 syncs paint.color and clears stale rgb colorInterpolation while preserving oklab', () => {
    for (const via of ['tryDelete', 'keyDelete'] as const) {
      interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
      const doc = blank('Stop 0 sync')
      doc.schemaVersion = 38
      const rect = node('rectangle', 0, 0, 120, 80)
      rect.fills = [{
        ...paint('color(srgb 1 0 0 / 0.5)', 'linear'),
        colorInterpolation: 'rgb',
        stops: [
          { offset: 0, color: 'color(srgb 1 0 0 / 0.5)' },
          { offset: 0.5, color: '#00ff00' },
          { offset: 1, color: '#0000ff' },
        ],
      }]
      doc.nodes[rect.id] = rect
      doc.pages[0].children = [rect.id]
      const editor = makeEditor(doc)
      editor.select([rect.id])
      beginGradientCanvasEdit(editor, rect.id, rect.fills[0].id, 0)

      if (via === 'tryDelete') expect(tryDeleteActiveGradientStop(editor)).toBe(true)
      else expect(handleGradientCanvasKey(editor, keyEvent('Backspace'))).toBe(true)

      const updated = editor.state.doc.nodes[rect.id].fills[0]
      expect(updated.stops).toHaveLength(2)
      expect(updated.stops[0].color).toBe('#00ff00')
      expect(updated.color).toBe('#00ff00')
      expect(updated.colorInterpolation).toBeUndefined()
    }

    // Explicit perceptual mode (oklab) is preserved when deleting stop 0, while paint.color updates.
    const doc = blank('Stop 0 oklab')
    doc.schemaVersion = 38
    const rect = node('rectangle', 0, 0, 120, 80)
    rect.fills = [{
      ...paint('#ff0000', 'linear'),
      colorInterpolation: 'oklab',
      stops: [
        { offset: 0, color: '#ff0000' },
        { offset: 0.5, color: '#00ff00' },
        { offset: 1, color: '#0000ff' },
      ],
    }]
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]
    const editor = makeEditor(doc)
    editor.select([rect.id])
    beginGradientCanvasEdit(editor, rect.id, rect.fills[0].id, 0)
    expect(tryDeleteActiveGradientStop(editor)).toBe(true)
    const updated = editor.state.doc.nodes[rect.id].fills[0]
    expect(updated.color).toBe('#00ff00')
    expect(updated.colorInterpolation).toBe('oklab')
  })

  test('arrow key stop reorder snapshots previous stops before sorting so bound stop variables never swap', () => {
    const doc = blank('Stop bindings reorder')
    doc.schemaVersion = 38
    const system = (doc.designSystem = emptySystem())
    system.collections.c1 = { name: 'Colors', modes: ['Light'], defaultMode: 'Light' }
    system.activeModes.c1 = 'Light'
    system.variables.vBlue = { name: 'Blue', kind: 'color', collection: 'c1', values: { Light: '#0000ff' } }
    system.variables.vRed = { name: 'Red', kind: 'color', collection: 'c1', values: { Light: '#ff0000' } }

    const rect = node('rectangle', 0, 0, 120, 80)
    // Unsorted stops: index 0 at 0.52 (bound to vBlue), index 1 at 0.50 (bound to vRed).
    // Nudging index 0 with ArrowLeft sets offset 0.51 and sorts stops to [0.50 (vRed), 0.51 (vBlue)].
    rect.fills = [{
      ...paint('#0000ff', 'linear'),
      stops: [
        { offset: 0.52, color: '#0000ff' },
        { offset: 0.50, color: '#ff0000' },
      ],
    }]
    rect.bindings = {
      'fills.0.stops.0.color': 'vBlue',
      'fills.0.stops.1.color': 'vRed',
    }
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]
    const editor = makeEditor(doc)
    editor.select([rect.id])
    beginGradientCanvasEdit(editor, rect.id, rect.fills[0].id, 0)

    expect(handleGradientCanvasKey(editor, keyEvent('ArrowLeft'))).toBe(true)

    const after = editor.state.doc.nodes[rect.id]
    expect(after.fills[0].stops[0].offset).toBeCloseTo(0.5, 5)
    expect(after.fills[0].stops[1].offset).toBeCloseTo(0.51, 5)
    // Rust variable evaluation must keep vRed (#ff0000) on 0.50 and vBlue (#0000ff) on 0.51.
    expect(after.bindings?.['fills.0.stops.0.color']).toBe('vRed')
    expect(after.bindings?.['fills.0.stops.1.color']).toBe('vBlue')
    expect(after.fills[0].stops[0].color).toBe('#ff0000')
    expect(after.fills[0].stops[1].color).toBe('#0000ff')
    expect(after.fills[0].color).toBe('#ff0000')
    expect(gradientCanvasEdit()?.selectedStop).toBe(1)
  })
})

// ============================================================================
// Issue #7259 — sketch-mask-actions.ts & sketch-replace-selection.ts
// ============================================================================
describe('#7259 Sketch Mask Image animation rebasing and Replace With Component boolean guard', () => {
  test('applyMaskImage rebases animation keyframes, position channels, and motionPath so world trajectory stays exact', () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const doc = blank('Mask animation rebase')
    doc.schemaVersion = 38
    const img = node('rectangle', 200, 150, 100, 80)
    img.name = 'AnimatedPhoto'
    img.fills = [{ ...paint('#ffffff', 'image'), image: makeSplitRedBluePng(), fit: 'cover' }]
    doc.nodes[img.id] = img
    doc.pages[0].children = [img.id]

    const clip = createClip(doc, doc.pages[0].id, [img.id])
    clip.durationMs = 500
    const moved: DesignNode = { ...img, transform: [1, 0, 0, 1, 320, 150] }
    clip.tracks[0].keyframes = [
      { timeMs: 0, value: pose(img), easing: { ...easeInOut } },
      { timeMs: 500, value: pose(moved), easing: { ...easeInOut } },
    ]
    clip.tracks[0].properties = {
      position: [
        { timeMs: 0, value: { x: 200, y: 150 }, easing: { ...easeInOut } },
        { timeMs: 500, value: { x: 320, y: 150 }, easing: { ...easeInOut } },
      ],
    }
    clip.tracks[0].motionPath = {
      points: [
        { x: 200, y: 150, outX: 240, outY: 150 },
        { x: 320, y: 150, inX: 280, inY: 150 },
      ],
    }
    doc.animations = [clip]

    const editor = makeEditor(doc)
    editor.select([img.id])
    const beforeDoc = editor.authoredDocument

    expect(applyMaskImage(editor)).toBe(true)

    const after = editor.state.doc
    const maskGroupId = editor.state.selection[0]
    const maskGroup = after.nodes[maskGroupId]
    const childImg = after.nodes[img.id]
    expect(maskGroup.kind).toBe('group')
    expect(maskGroup.transform).toEqual([1, 0, 0, 1, 200, 150])
    expect(childImg.transform).toEqual([1, 0, 0, 1, 0, 0])

    const track = after.animations![0].tracks.find(t => t.nodeId === img.id)!
    expect(track.keyframes[0].value.transform).toEqual([1, 0, 0, 1, 0, 0])
    expect(track.keyframes[1].value.transform).toEqual([1, 0, 0, 1, 120, 0])
    // Composed with mask group's world transform, world positions stay (200,150) -> (320,150).
    expect(multiply(maskGroup.transform, track.keyframes[0].value.transform)).toEqual([1, 0, 0, 1, 200, 150])
    expect(multiply(maskGroup.transform, track.keyframes[1].value.transform)).toEqual([1, 0, 0, 1, 320, 150])
    expect(track.properties?.position?.map(k => k.value)).toEqual([
      { x: 0, y: 0 },
      { x: 120, y: 0 },
    ])
    expect(track.motionPath?.points[0]).toMatchObject({ x: 0, y: 0, outX: 40, outY: 0 })
    expect(track.motionPath?.points[1]).toMatchObject({ x: 120, y: 0, inX: 80, inY: 0 })

    // Undo restores exact pre-mask keyframes.
    editor.undo()
    expect(editor.authoredDocument).toEqual(beforeDoc)
  })

  test('Replace With Component rejects direct and nested boolean operands while allowing top-level boolean group replacement', () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const doc = blank('Boolean replace guard')
    doc.schemaVersion = 12
    const comp = node('frame', 300, 0, 60, 60)
    comp.name = 'Badge'
    comp.component = { description: '', variants: {}, properties: {} }
    comp.componentKey = comp.id
    const compChild = node('rectangle', 0, 0, 60, 60)
    compChild.componentKey = compChild.id
    comp.children = [compChild.id]

    const op1 = node('rectangle', 0, 0, 40, 40)
    const op2 = node('ellipse', 20, 10, 40, 40)
    const innerOp = node('rectangle', 5, 5, 20, 20)
    const innerBool = node('vector', 0, 0, 30, 30)
    innerBool.booleanOperation = 'subtract'
    innerBool.children = [innerOp.id]

    const outerBool = node('vector', 0, 0, 80, 60)
    outerBool.booleanOperation = 'union'
    outerBool.children = [op1.id, op2.id, innerBool.id]

    doc.nodes = {
      [comp.id]: comp,
      [compChild.id]: compChild,
      [op1.id]: op1,
      [op2.id]: op2,
      [innerOp.id]: innerOp,
      [innerBool.id]: innerBool,
      [outerBool.id]: outerBool,
    }
    doc.pages[0].children = [outerBool.id, comp.id]

    const editor = makeEditor(doc)

    // Direct operand of boolean group must be rejected.
    editor.select([op1.id])
    expect(canReplaceSketchSelection(editor, 'component')).toBe(false)
    expect(replacementSelection(editor, 'component')).toBeUndefined()

    // Nested operand inside nested boolean group must also be rejected.
    editor.select([innerOp.id])
    expect(canReplaceSketchSelection(editor, 'component')).toBe(false)

    // Nested boolean group inside outer boolean group is still a boolean operand -> rejected.
    editor.select([innerBool.id])
    expect(canReplaceSketchSelection(editor, 'component')).toBe(false)

    // Top-level boolean group itself (outside any parent boolean) CAN be replaced with a component.
    editor.select([outerBool.id])
    expect(canReplaceSketchSelection(editor, 'component')).toBe(true)
    const target = replacementSelection(editor, 'component')!
    expect(replaceSketchSelection(editor, target, comp.id)).toBeUndefined()
    expect(editor.state.doc.nodes[outerBool.id].instance?.componentId).toBe(comp.id)
  })
})

// ============================================================================
// Issue #7258 — rich-text-paste.ts
// ============================================================================
describe('#7258 rich text RTF escaped newlines and HTML list/table container style stack', () => {
  test('parseRichTextRtf converts escaped \\<LF>, \\<CR><LF>, and \\<CR> to newlines while ignoring raw line wraps', () => {
    const rtf = '{\\rtf1\\ansi Line 1\\\nLine 2\\\r\nLine 3\\\rLine 4\nContinued}'
    const parsed = parseRichTextRtf(rtf)
    expect(parsed?.text).toBe('Line 1\nLine 2\nLine 3\nLine 4Continued')

    const styled = parseRichTextRtf('{\\rtf1\\ansi {\\b Bold A\\\nBold B}\\\nPlain}')
    expect(styled?.text).toBe('Bold A\nBold B\nPlain')
    expect(styled?.runs).toEqual([
      { start: 0, end: 13, weight: 700 },
    ])
  })

  test('parseRichTextHtml inherits and pops CSS styles on ul, ol, table, tbody, thead, and tfoot', () => {
    const ulParsed = parseRichTextHtml(
      '<ul style="color:#ff0000;font-weight:700"><li>Alpha</li><li>Beta</li></ul><p>After</p>',
    )
    expect(ulParsed?.text).toBe('Alpha\nBeta\nAfter')
    expect(ulParsed?.runs).toEqual([
      { start: 0, end: 11, color: '#ff0000', weight: 700 },
    ])

    const olParsed = parseRichTextHtml(
      '<ol style="color:#008800;font-size:18px"><li>First</li><li>Second</li></ol>',
    )
    expect(olParsed?.text).toBe('First\nSecond')
    expect(olParsed?.runs).toEqual([
      { start: 0, end: 12, color: '#008800', fontSize: 18 },
    ])

    const tableParsed = parseRichTextHtml(
      '<table style="color:#0000ff;font-style:italic">' +
        '<thead style="text-decoration:underline"><tr><th>Head</th></tr></thead>' +
        '<tbody style="font-weight:700"><tr><td>Cell A</td><td>Cell B</td></tr></tbody>' +
        '<tfoot style="text-decoration:line-through"><tr><td>Foot</td></tr></tfoot>' +
      '</table><p>Plain</p>',
    )
    expect(tableParsed?.text).toBe('Head\nCell A\tCell B\nFoot\nPlain')
    // Head: blue + italic + underline + bold (from <th>)
    const headRun = tableParsed!.runs.find(r => r.start === 0)
    expect(headRun).toMatchObject({ color: '#0000ff', italic: true, underline: true, weight: 700 })
    // Cell A / Cell B: blue + italic + bold (from <tbody>), NO underline
    const cellOffset = tableParsed!.text.indexOf('Cell A')
    const cellRun = tableParsed!.runs.find(r => r.start <= cellOffset && r.end >= cellOffset + 6)
    expect(cellRun).toMatchObject({ color: '#0000ff', italic: true, weight: 700 })
    expect(cellRun?.underline).toBeUndefined()
    // Foot: blue + italic + strikethrough (from <tfoot>), NO bold
    const footOffset = tableParsed!.text.indexOf('Foot')
    const footRun = tableParsed!.runs.find(r => r.start <= footOffset && r.end >= footOffset + 4)
    expect(footRun).toMatchObject({ color: '#0000ff', italic: true, strikethrough: true })
    expect(footRun?.weight).toBeUndefined()
    // Plain after </table>: no inherited styles
    const plainOffset = tableParsed!.text.indexOf('Plain')
    expect(tableParsed!.runs.some(r => r.end > plainOffset)).toBe(false)
  })
})

// ============================================================================
// Issue #7257 — property-clipboard.ts
// ============================================================================
describe('#7257 property clipboard layout clamping, interaction guards, sideWeights stripping, and pasteImageAsFill text color', () => {
  test('selective paste layout clamps hug->fixed on non-hug targets, strips grid fields in Flex, and preserves slice.sizing.absolute', () => {
    const doc = blank('Selective layout paste')
    doc.schemaVersion = 38

    // Source 1: hug text layer
    const hugText = node('text', 0, 0, 100, 24)
    hugText.text = 'Hug'
    hugText.sizing = { ...defaultSizing(), width: 'hug', height: 'hug' }

    // Source 2: CSS Grid child with all 4 grid placement fields + justifySelf
    const gridParent = node('frame', 0, 100, 300, 200)
    gridParent.layout = { ...defaultLayout(), mode: 'grid', columns: 4 }
    const gridChild = node('rectangle', 0, 0, 60, 40)
    gridChild.sizing = {
      ...defaultSizing(),
      columnSpan: 2,
      rowSpan: 2,
      columnStart: 2,
      rowStart: 1,
      justifySelf: 'center',
      alignSelf: 'end',
    }
    gridParent.children = [gridChild.id]

    // Source 3: Flex flow child (absolute: false, width: 'fill')
    const flexParent = node('frame', 400, 100, 300, 200)
    flexParent.layout = { ...defaultLayout(), mode: 'horizontal', gap: 8 }
    const flowSource = node('rectangle', 0, 0, 80, 40)
    flowSource.sizing = { ...defaultSizing(), width: 'fill', height: 'fixed', absolute: false }
    const flexTarget = node('rectangle', 0, 0, 80, 40)
    const sliceTarget = node('slice', 10, 10, 50, 50)
    sliceTarget.sizing = { ...defaultSizing(), absolute: true }
    flexParent.children = [flowSource.id, flexTarget.id, sliceTarget.id]

    // Plain rectangle on free canvas
    const plainRect = node('rectangle', 200, 0, 80, 40)
    // Auto-layout hug frame -> plain frame should preserve hug
    const hugAutoFrame = node('frame', 0, 350, 120, 60)
    hugAutoFrame.layout = { ...defaultLayout(), mode: 'horizontal', gap: 10 }
    hugAutoFrame.sizing = { ...defaultSizing(), width: 'hug', height: 'hug' }
    const plainFrame = node('frame', 200, 350, 120, 60)

    doc.nodes = {
      [hugText.id]: hugText,
      [gridParent.id]: gridParent,
      [gridChild.id]: gridChild,
      [flexParent.id]: flexParent,
      [flowSource.id]: flowSource,
      [flexTarget.id]: flexTarget,
      [sliceTarget.id]: sliceTarget,
      [plainRect.id]: plainRect,
      [hugAutoFrame.id]: hugAutoFrame,
      [plainFrame.id]: plainFrame,
    }
    doc.pages[0].children = [hugText.id, plainRect.id, gridParent.id, flexParent.id, hugAutoFrame.id, plainFrame.id]

    const editor = makeEditor(doc)

    // 1a. Hug text -> rectangle clamps hug to fixed and commits cleanly.
    const hugPacket = readProperties(copyProperties(editor.state.doc, hugText.id))
    const r1 = editor.change('paste hug layout to rect', draft =>
      pasteSelectiveProperties(draft, [plainRect.id], hugPacket, 'layout'))
    expect(r1.status).toBe('committed')
    expect(editor.state.doc.nodes[plainRect.id].sizing?.width).toBe('fixed')
    expect(editor.state.doc.nodes[plainRect.id].sizing?.height).toBe('fixed')

    // 1b. Grid child -> Flex child strips columnSpan/rowSpan/columnStart/rowStart/justifySelf.
    const gridPacket = readProperties(copyProperties(editor.state.doc, gridChild.id))
    const r2 = editor.change('paste grid layout to flex child', draft =>
      pasteSelectiveProperties(draft, [flexTarget.id], gridPacket, 'layout'))
    expect(r2.status).toBe('committed')
    const flexSizing = editor.state.doc.nodes[flexTarget.id].sizing!
    expect(flexSizing.columnSpan).toBe(1)
    expect(flexSizing.rowSpan).toBe(1)
    expect(flexSizing.columnStart).toBeUndefined()
    expect(flexSizing.rowStart).toBeUndefined()
    expect(flexSizing.justifySelf).toBeUndefined()
    expect(flexSizing.alignSelf).toBe('end')

    // 1c. Flow child -> slice inside auto-layout preserves slice.sizing.absolute === true and fixed axes.
    const flowPacket = readProperties(copyProperties(editor.state.doc, flowSource.id))
    const r3 = editor.change('paste flow layout to slice', draft =>
      pasteSelectiveProperties(draft, [sliceTarget.id], flowPacket, 'layout'))
    expect(r3.status).toBe('committed')
    const sliceSizing = editor.state.doc.nodes[sliceTarget.id].sizing!
    expect(sliceSizing.absolute).toBe(true)
    expect(sliceSizing.width).toBe('fixed')
    expect(sliceSizing.height).toBe('fixed')

    // 1d. Auto-layout hug frame -> plain frame receives layout first so hug stays valid.
    const autoHugPacket = readProperties(copyProperties(editor.state.doc, hugAutoFrame.id))
    const r4 = editor.change('paste auto-layout hug to frame', draft =>
      pasteSelectiveProperties(draft, [plainFrame.id], autoHugPacket, 'layout'))
    expect(r4.status).toBe('committed')
    expect(editor.state.doc.nodes[plainFrame.id].layout?.mode).toBe('horizontal')
    expect(editor.state.doc.nodes[plainFrame.id].sizing?.width).toBe('hug')
    expect(editor.state.doc.nodes[plainFrame.id].sizing?.height).toBe('hug')
  })

  test('selective paste interactions rejects slice, filters self-referencing targets, and routes instanceOrigin to instance overrides', () => {
    const doc = blank('Selective interactions paste')
    doc.schemaVersion = 12
    const frameA = node('frame', 0, 0, 200, 200)
    const frameB = node('frame', 250, 0, 200, 200)
    const frameC = node('frame', 500, 0, 200, 200)
    const sliceNode = node('slice', 0, 250, 80, 80)

    const comp = node('frame', 0, 400, 100, 40)
    comp.component = { description: '', variants: {}, properties: {} }
    comp.componentKey = comp.id
    const compBtn = node('rectangle', 0, 0, 100, 40)
    compBtn.componentKey = compBtn.id
    comp.children = [compBtn.id]

    doc.nodes = {
      [frameA.id]: frameA,
      [frameB.id]: frameB,
      [frameC.id]: frameC,
      [sliceNode.id]: sliceNode,
      [comp.id]: comp,
      [compBtn.id]: compBtn,
    }
    doc.pages[0].children = [frameA.id, frameB.id, frameC.id, sliceNode.id, comp.id]
    const instId = insertInstance(doc, comp.id, doc.pages[0].id, { x: 200, y: 400 })

    doc.prototype = {
      interactions: {
        [frameA.id]: [
          { trigger: 'click', actions: [{ kind: 'navigate', target: frameB.id }] },
        ],
      },
    }

    const editor = makeEditor(doc)
    const instChildId = editor.state.doc.nodes[instId].children[0]
    expect(instChildId).toBeTruthy()
    const packetToB = readProperties(copyProperties(editor.state.doc, frameA.id))

    // 2a. Pasting interactions onto a slice must reject atomically.
    const sliceRes = editor.change('paste interactions to slice', draft =>
      pasteSelectiveProperties(draft, [sliceNode.id], packetToB, 'interactions'))
    expect(sliceRes.status).toBe('rejected')
    expect(editor.state.doc.prototype?.interactions[sliceNode.id]).toBeUndefined()

    // 2b. Pasting navigate->frameB onto frameB itself must filter self-target and reject.
    const selfRes = editor.change('paste self-referencing interaction', draft =>
      pasteSelectiveProperties(draft, [frameB.id], packetToB, 'interactions'))
    expect(selfRes.status).toBe('rejected')
    expect(editor.state.doc.prototype?.interactions[frameB.id]).toBeUndefined()

    // 2b (mixed): when clipboard has both self-target and non-self target, only non-self target survives.
    editor.change('add second action', draft => {
      draft.prototype!.interactions[frameA.id] = [{
        trigger: 'click',
        actions: [
          { kind: 'navigate', target: frameB.id },
          { kind: 'navigate', target: frameC.id },
        ],
      }]
    })
    const mixedPacket = readProperties(copyProperties(editor.state.doc, frameA.id))
    const mixedRes = editor.change('paste mixed interactions to frameB', draft =>
      pasteSelectiveProperties(draft, [frameB.id], mixedPacket, 'interactions'))
    expect(mixedRes.status).toBe('committed')
    expect(editor.state.doc.prototype?.interactions[frameB.id]?.[0].actions).toEqual([
      { kind: 'navigate', target: frameC.id },
    ])

    // 2c. Pasting onto an instanceOrigin child writes to owner.instance.overrides[key].prototypeInteractions,
    // NOT top-level doc.prototype.interactions.
    const instRes = editor.change('paste interactions to instance child', draft =>
      pasteSelectiveProperties(draft, [instChildId], packetToB, 'interactions'))
    expect(instRes.status).toBe('committed')
    expect(editor.state.doc.prototype?.interactions[instChildId]).toBeUndefined()
    const childOrigin = editor.state.doc.nodes[instChildId].instanceOrigin!
    const overrideEvents = editor.state.doc.nodes[instId].instance?.overrides[childOrigin.key]?.prototypeInteractions
    expect(overrideEvents).toEqual([
      { trigger: 'click', actions: [{ kind: 'navigate', target: frameB.id }] },
    ])
    expect(effectivePrototypeInteractions(editor.state.doc, instChildId)).toEqual([
      { trigger: 'click', actions: [{ kind: 'navigate', target: frameB.id }] },
    ])
  })

  test('pasting strokes with sideWeights strips sideWeights and strokeSide on non-box targets across all paste modes', () => {
    const doc = blank('Stroke sideWeights strip')
    doc.schemaVersion = 38
    const box = node('rectangle', 0, 0, 100, 60)
    box.strokes = [{ ...stroke('#111111', 2), sideWeights: [0, 0, 4, 0], strokeSide: 'bottom' }]
    const targetEllipse = node('ellipse', 120, 0, 80, 80)
    const targetVector = node('vector', 220, 0, 80, 80)
    const targetText = node('text', 320, 0, 120, 30)
    targetText.text = 'Hello'
    const targetRect = node('rectangle', 460, 0, 100, 60)

    doc.nodes = {
      [box.id]: box,
      [targetEllipse.id]: targetEllipse,
      [targetVector.id]: targetVector,
      [targetText.id]: targetText,
      [targetRect.id]: targetRect,
    }
    doc.pages[0].children = [box.id, targetEllipse.id, targetVector.id, targetText.id, targetRect.id]

    const editor = makeEditor(doc)
    const packet = readProperties(copyProperties(editor.state.doc, box.id))

    // Full pasteProperties
    expect(editor.change('pasteProperties', draft =>
      pasteProperties(draft, [targetEllipse.id, targetVector.id, targetText.id, targetRect.id], packet)).status).toBe('committed')
    for (const id of [targetEllipse.id, targetVector.id, targetText.id]) {
      const s = editor.state.doc.nodes[id].strokes[0]
      expect(s.sideWeights).toBeUndefined()
      expect(s.strokeSide).toBeUndefined()
    }
    expect(editor.state.doc.nodes[targetRect.id].strokes[0].sideWeights).toEqual([0, 0, 4, 0])

    // Selective borders-replace & borders-append
    expect(editor.change('borders-replace', draft =>
      pasteSelectiveProperties(draft, [targetEllipse.id, targetVector.id, targetText.id], packet, 'borders-replace')).status).toBe('committed')
    expect(editor.change('borders-append', draft =>
      pasteSelectiveProperties(draft, [targetEllipse.id], packet, 'borders-append')).status).toBe('committed')
    for (const id of [targetEllipse.id, targetVector.id, targetText.id]) {
      for (const s of editor.state.doc.nodes[id].strokes) {
        expect(s.sideWeights).toBeUndefined()
        expect(s.strokeSide).toBeUndefined()
      }
    }
  })

  test('pasteImageAsFill clears rich text run colors and run color bindings so the image fill is visible', () => {
    const doc = blank('Image fill on rich text')
    doc.schemaVersion = 6
    const system = (doc.designSystem = emptySystem())
    system.collections.c1 = { name: 'Colors', modes: ['Light'], defaultMode: 'Light' }
    system.activeModes.c1 = 'Light'
    system.variables.vBlue = { name: 'Blue', kind: 'color', collection: 'c1', values: { Light: '#0000ff' } }

    const txt = node('text', 0, 0, 160, 40)
    txt.text = 'Rich Title'
    txt.textRuns = [{ start: 0, end: 10, color: '#0000ff', weight: 700 }]
    txt.bindings = { 'textRuns.0.color': 'vBlue' }
    doc.nodes[txt.id] = txt
    doc.pages[0].children = [txt.id]

    const editor = makeEditor(doc)
    const imgUri = makeSplitRedBluePng()
    const res = editor.change('paste image as fill', draft =>
      pasteImageAsFill(draft, [txt.id], imgUri))
    expect(res.status).toBe('committed')
    const after = editor.state.doc.nodes[txt.id]
    expect(after.fills.some(f => f.kind === 'image' && f.image === imgUri)).toBe(true)
    expect(after.textRuns?.[0]?.color).toBeUndefined()
    expect(after.textRuns?.[0]?.weight).toBe(700)
    expect(after.bindings?.['textRuns.0.color']).toBeUndefined()
  })
})

// ============================================================================
// Issue #7256 — figma-flip.ts
// ============================================================================
describe('#7256 upright frame horizontal/vertical flip for image and pattern fills without explicit transform', () => {
  test('hasUprightFrameAppearanceMirror detects default-transform image and pattern fills, and Editor flip mirrors real Rust rendered pixels', () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    const doc = blank('Flip image & pattern frame')
    // Start at default schemaVersion 2 to also verify schema promotion to >= 4 when paint.transform is written.
    const splitPng = makeSplitRedBluePng()
    const imgFrame = node('frame', 0, 0, 40, 40)
    imgFrame.fills = [{ ...paint('#ffffff', 'image'), image: splitPng, fit: 'stretch' }]
    expect(imgFrame.fills[0].transform).toBeUndefined()

    const patSource = node('rectangle', 100, 0, 20, 20)
    patSource.fills = [paint('#00aa00')]
    const patFrame = node('frame', 0, 60, 40, 40)
    patFrame.fills = [{ ...paint('#ffffff', 'pattern'), sourceNodeId: patSource.id }]
    expect(patFrame.fills[0].transform).toBeUndefined()

    expect(hasUprightFrameAppearanceMirror(imgFrame, 'horizontal')).toBe(true)
    expect(hasUprightFrameAppearanceMirror(imgFrame, 'vertical')).toBe(true)
    expect(hasUprightFrameAppearanceMirror(patFrame, 'horizontal')).toBe(true)
    expect(hasUprightFrameAppearanceMirror(patFrame, 'vertical')).toBe(true)

    doc.nodes = { [imgFrame.id]: imgFrame, [patSource.id]: patSource, [patFrame.id]: patFrame }
    doc.pages[0].children = [imgFrame.id, patSource.id, patFrame.id]

    const editor = makeEditor(doc)

    // Render before flip: left side (x=6, y=20) is red, right side (x=34, y=20) is blue.
    const beforePixels = renderPixels(editor.state.doc, 40, 40)
    expect(pixelAt(beforePixels, 40, 6, 20)).toEqual([255, 0, 0, 255])
    expect(pixelAt(beforePixels, 40, 34, 20)).toEqual([0, 0, 255, 255])

    // Horizontal flip (Shift+H) around frame center (20, 20)
    editor.select([imgFrame.id])
    const versionBefore = editor.state.version
    editor.transformSelection([-1, 0, 0, 1, 40, 0], '水平翻转')
    expect(editor.state.version).toBeGreaterThan(versionBefore)
    expect(editor.state.doc.schemaVersion).toBeGreaterThanOrEqual(4)
    expect(editor.state.doc.nodes[imgFrame.id].transform).toEqual([1, 0, 0, 1, 0, 0])
    expect(editor.state.doc.nodes[imgFrame.id].fills[0].transform).toEqual([-1, 0, 0, 1, 1, 0])

    // Real Rust VectorEngine pixels flipped to left=blue, right=red!
    const flippedPixels = renderPixels(editor.state.doc, 40, 40)
    expect(pixelAt(flippedPixels, 40, 6, 20)).toEqual([0, 0, 255, 255])
    expect(pixelAt(flippedPixels, 40, 34, 20)).toEqual([255, 0, 0, 255])

    // Second horizontal flip restores identity UV transform and left=red, right=blue.
    editor.transformSelection([-1, 0, 0, 1, 40, 0], '水平翻转')
    expect(editor.state.doc.nodes[imgFrame.id].fills[0].transform).toEqual([1, 0, 0, 1, 0, 0])
    const restoredPixels = renderPixels(editor.state.doc, 40, 40)
    expect(pixelAt(restoredPixels, 40, 6, 20)).toEqual([255, 0, 0, 255])
    expect(pixelAt(restoredPixels, 40, 34, 20)).toEqual([0, 0, 255, 255])

    // Vertical flip (Shift+V) on pattern-filled frame with undefined transform.
    editor.select([patFrame.id])
    const patVersionBefore = editor.state.version
    editor.transformSelection([1, 0, 0, -1, 0, 160], '垂直翻转')
    expect(editor.state.version).toBeGreaterThan(patVersionBefore)
    expect(editor.state.doc.nodes[patFrame.id].fills[0].transform).toEqual([1, 0, 0, -1, 0, 1])
  })
})

// ============================================================================
// Issue #7255 — sketch-library-updates.ts
// ============================================================================
describe('#7255 Sketch library update detection and partial accept for style sidecars and variable modes', () => {
  test('sketchLibraryChanges detects sharedStyleFades and sharedStyleContext changes, and unchecking restores both', async () => {
    const v1 = blank('Lib')
    v1.schemaVersion = 38
    v1.designSystem = emptySystem()
    v1.designSystem.styles.s1 = { name: 'Card', kind: 'paint', value: [paint('#2563eb')], strokes: [], effects: [] }
    writeSharedStyleFade(v1, 's1', { ...defaultSketchFade(), stops: [{ position: 0, alpha: 0.8 }, { position: 1, alpha: 0 }] })
    writeSharedStyleContext(v1, 's1', { opacity: 0.8, blend: 'multiply' })

    // Case 1: Only sharedStyleContext & sharedStyleFades change (style.value untouched).
    const v2SidecarOnly = structuredClone(v1)
    writeSharedStyleFade(v2SidecarOnly, 's1', { ...defaultSketchFade(), stops: [{ position: 0, alpha: 0.5 }, { position: 1, alpha: 0 }] })
    writeSharedStyleContext(v2SidecarOnly, 's1', { opacity: 0.5, blend: 'screen' })
    const pkgV1 = await publishLibrary(v1, 1, true)
    const pkgV2Sidecar = await publishLibrary(v2SidecarOnly, 2, true)
    const sidecarChanges = sketchLibraryChanges(pkgV1.document, pkgV2Sidecar.document)
    expect(sidecarChanges.some(c => c.kind === 'style' && c.id === 's1' && c.status === 'changed')).toBe(true)

    // Case 2: Only sharedStyleContext changes.
    const v2ContextOnly = structuredClone(v1)
    writeSharedStyleContext(v2ContextOnly, 's1', { opacity: 0.4, blend: 'overlay' })
    const pkgV2Ctx = await publishLibrary(v2ContextOnly, 2, true)
    expect(sketchLibraryChanges(pkgV1.document, pkgV2Ctx.document).some(c => c.id === 's1')).toBe(true)

    // Case 3: Both color and sharedStyleContext change; user unchecks s1 -> restores v1 context & fade.
    const v2Full = structuredClone(v2SidecarOnly)
    v2Full.designSystem!.styles.s1.value = [paint('#16a34a')]
    const pkgV2Full = await publishLibrary(v2Full, 2, true)
    const partial = await buildSketchLibraryUpdatePackage(pkgV1.document, pkgV2Full, new Set())
    expect((partial.document.designSystem!.styles.s1.value as Paint[])[0].color).toBe('#2563eb')
    expect(readSharedStyleContext(partial.document, 's1')).toEqual({ opacity: 0.8, blend: 'multiply' })
    expect(readSharedStyleFade(partial.document, 's1')?.stops[0].alpha).toBe(0.8)
    expect(() => validateDocument(partial.document)).not.toThrow()

    // Case 4: v1 had no sharedStyleContext; v2 added one; unchecking s1 removes it cleanly.
    const v1NoCtx = blank('LibNoCtx')
    v1NoCtx.schemaVersion = 38
    v1NoCtx.designSystem = emptySystem()
    v1NoCtx.designSystem.styles.s1 = { name: 'Plain', kind: 'paint', value: [paint('#111111')], strokes: [], effects: [] }
    const v2AddedCtx = structuredClone(v1NoCtx)
    writeSharedStyleContext(v2AddedCtx, 's1', { opacity: 0.5, blend: 'screen' })
    const partialNoCtx = await buildSketchLibraryUpdatePackage(
      (await publishLibrary(v1NoCtx, 1, true)).document,
      await publishLibrary(v2AddedCtx, 2, true),
      new Set(),
    )
    expect(readSharedStyleContext(partialNoCtx.document, 's1')).toBeUndefined()
  })

  test('partial accept unchecking a variable aligns mode keys when collection adds or removes modes', async () => {
    const v1 = blank('VarModesLib')
    v1.schemaVersion = 6
    const s1 = (v1.designSystem = emptySystem())
    s1.collections.c1 = { name: 'Theme', modes: ['Light'], defaultMode: 'Light' }
    s1.activeModes.c1 = 'Light'
    s1.variables.vBrand = { name: 'Brand', kind: 'color', collection: 'c1', values: { Light: '#ff0000' } }
    s1.variables.vAccent = { name: 'Accent', kind: 'color', collection: 'c1', values: { Light: '#0000ff' } }
    const pkgV1 = await publishLibrary(v1, 1, true)

    // v2 adds Dark mode and updates both variables.
    const v2 = structuredClone(v1)
    const s2 = v2.designSystem!
    s2.collections.c1.modes = ['Light', 'Dark']
    s2.variables.vBrand.values = { Light: '#aa0000', Dark: '#330000' }
    s2.variables.vAccent.values = { Light: '#0000aa', Dark: '#000033' }
    const pkgV2 = await publishLibrary(v2, 2, true)

    // User accepts ONLY vAccent (unchecks vBrand).
    const partial = await buildSketchLibraryUpdatePackage(pkgV1.document, pkgV2, new Set(['variable:vAccent']))
    expect(() => validateDocument(partial.document)).not.toThrow()
    expect(partial.document.designSystem!.collections.c1.modes).toEqual(['Light', 'Dark'])
    expect(partial.document.designSystem!.variables.vAccent.values).toEqual({ Light: '#0000aa', Dark: '#000033' })
    // Unchecked vBrand retains v1 Light value and safely backfills Dark with v1 defaultMode value (no missing key, no leaked v2 Dark).
    expect(partial.document.designSystem!.variables.vBrand.values).toEqual({ Light: '#ff0000', Dark: '#ff0000' })

    // Installing the partial update into a consuming document also passes full Rust Editor validation.
    const consumer = blank('Consumer')
    consumer.schemaVersion = 6
    installLibrary(consumer, pkgV1)
    const consumerEditor = makeEditor(consumer)
    const installRes = consumerEditor.change('update lib', draft => installLibrary(draft, partial))
    expect(installRes.status).toBe('committed')
    expect(consumerEditor.state.doc.designSystem!.variables[`${pkgV1.id}/vBrand`].values).toEqual({
      Light: '#ff0000',
      Dark: '#ff0000',
    })

    // Also test mode removal in v2 while variable is unchecked.
    const v3 = structuredClone(v2)
    v3.designSystem!.collections.c1.modes = ['Light']
    v3.designSystem!.activeModes.c1 = 'Light'
    v3.designSystem!.variables.vBrand.values = { Light: '#cc0000' }
    v3.designSystem!.variables.vAccent.values = { Light: '#0000cc' }
    const pkgV3 = await publishLibrary(v3, 3, true)
    const partialShrink = await buildSketchLibraryUpdatePackage(pkgV2.document, pkgV3, new Set(['variable:vAccent']))
    expect(() => validateDocument(partialShrink.document)).not.toThrow()
    expect(partialShrink.document.designSystem!.variables.vBrand.values).toEqual({ Light: '#aa0000' })
  })
})

// ============================================================================
// Issue #7253 — sketch-layer-style.ts & sketch-text-style.ts
// ============================================================================
describe('#7253 updating variable-bound Sketch layer and text styles clears stale style.bindings', () => {
  test('updateSketchLayerStyle clears stale style.bindings on literal override, preserves untouched bindings, and adopts rebound variables', () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
    const doc = blank('Layer style bindings update')
    doc.schemaVersion = 38
    const sys = (doc.designSystem = emptySystem())
    sys.collections.c1 = { name: 'Colors', modes: ['Light', 'Dark'], defaultMode: 'Light' }
    sys.activeModes.c1 = 'Light'
    sys.variables.vRed = { name: 'Red', kind: 'color', collection: 'c1', values: { Light: '#dc2626', Dark: '#ef4444' } }
    sys.variables.vGreen = { name: 'Green', kind: 'color', collection: 'c1', values: { Light: '#16a34a', Dark: '#4ade80' } }
    sys.variables.vShadow = { name: 'Shadow', kind: 'color', collection: 'c1', values: { Light: '#111111', Dark: '#000000' } }

    sys.styles.ls1 = {
      name: 'Card/Primary',
      kind: 'paint',
      value: [paint('#dc2626')],
      strokes: [],
      effects: [{ ...effect('shadow'), color: '#111111', radius: 8 }],
      bindings: {
        'fills.0.color': 'vRed',
        'effects.0.color': 'vShadow',
      },
    }

    const r1 = node('rectangle', 0, 0, 100, 80)
    r1.fills = [paint('#16a34a')]
    r1.effects = [{ ...effect('shadow'), color: '#111111', radius: 8 }]
    r1.styleRefs = { fills: 'ls1' }
    r1.sketchLayerStyleOverridden = true

    const r2 = node('rectangle', 140, 0, 100, 80)
    r2.fills = [paint('#dc2626')]
    r2.effects = [{ ...effect('shadow'), color: '#111111', radius: 8 }]
    r2.styleRefs = { fills: 'ls1' }

    doc.nodes = { [r1.id]: r1, [r2.id]: r2 }
    doc.pages[0].children = [r1.id, r2.id]

    const editor = makeEditor(doc)
    editor.select([r1.id])
    const before = editor.authoredDocument

    // 1. Literal fill edit clears stale fills.0.color binding while keeping untouched effects.0.color binding.
    expect(updateSketchLayerStyle(editor)).toBe(true)
    const after = editor.state.doc
    expect(after.designSystem!.styles.ls1.bindings).toEqual({ 'effects.0.color': 'vShadow' })
    expect(after.nodes[r1.id].sketchLayerStyleOverridden).toBeUndefined()
    expect(after.nodes[r1.id].fills[0].color).toBe('#16a34a')
    expect(after.nodes[r2.id].fills[0].color).toBe('#16a34a')

    // Undo/redo consistency
    editor.undo()
    expect(editor.authoredDocument).toEqual(before)
    editor.redo()
    expect(editor.state.doc.nodes[r1.id].fills[0].color).toBe('#16a34a')
    expect(editor.state.doc.nodes[r2.id].fills[0].color).toBe('#16a34a')

    // 2. Rebinding source fill to vGreen transfers binding to ls1.bindings and resolves dynamically across modes.
    editor.update([r1.id], draftNode => {
      draftNode.bindings = { ...(draftNode.bindings ?? {}), 'fills.0.color': 'vGreen' }
    }, 'bind green')
    expect(updateSketchLayerStyle(editor)).toBe(true)
    expect(editor.state.doc.designSystem!.styles.ls1.bindings?.['fills.0.color']).toBe('vGreen')
    expect(editor.state.doc.nodes[r1.id].bindings?.['fills.0.color']).toBeUndefined()
    expect(editor.state.doc.nodes[r1.id].fills[0].color).toBe('#16a34a')
    expect(editor.state.doc.nodes[r2.id].fills[0].color).toBe('#16a34a')

    editor.change('switch to Dark', draft => setVariableMode(draft, 'c1', 'Dark'))
    expect(editor.state.doc.nodes[r1.id].fills[0].color).toBe('#4ade80')
    expect(editor.state.doc.nodes[r2.id].fills[0].color).toBe('#4ade80')
  })

  test('updateSketchTextStyle clears stale style.bindings on literal override so source and follower stay at updated fontSize', () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
    const doc = blank('Text style bindings update')
    doc.schemaVersion = 38
    const sys = (doc.designSystem = emptySystem())
    sys.collections.c1 = { name: 'Type', modes: ['Desktop'], defaultMode: 'Desktop' }
    sys.activeModes.c1 = 'Desktop'
    sys.variables.v24 = { name: 'Size 24', kind: 'number', collection: 'c1', values: { Desktop: 24 } }
    sys.variables.v36 = { name: 'Size 36', kind: 'number', collection: 'c1', values: { Desktop: 36 } }
    sys.variables.v700 = { name: 'Bold', kind: 'number', collection: 'c1', values: { Desktop: 700 } }

    sys.styles.ts1 = {
      name: 'Heading',
      kind: 'text',
      value: { ...defaultTextStyle(), fontSize: 24, weight: 700, color: '#111111' },
      bindings: {
        fontSize: 'v24',
        'textStyle.weight': 'v700',
      },
    }

    const t1 = node('text', 0, 0, 200, 40)
    t1.text = 'Source Heading'
    t1.fontSize = 36
    t1.textStyle = { ...defaultTextStyle(), weight: 700 }
    t1.fills = [paint('#111111')]
    t1.styleRefs = { textStyle: 'ts1' }
    t1.sketchTextStyleOverridden = true

    const t2 = node('text', 0, 60, 200, 40)
    t2.text = 'Follower Heading'
    t2.fontSize = 24
    t2.textStyle = { ...defaultTextStyle(), weight: 700 }
    t2.fills = [paint('#111111')]
    t2.styleRefs = { textStyle: 'ts1' }

    doc.nodes = { [t1.id]: t1, [t2.id]: t2 }
    doc.pages[0].children = [t1.id, t2.id]

    const editor = makeEditor(doc)
    editor.select([t1.id])
    const before = editor.authoredDocument

    // 1. Literal 36px update clears stale fontSize binding while retaining untouched weight binding.
    expect(updateSketchTextStyle(editor)).toBe(true)
    const after = editor.state.doc
    expect(after.designSystem!.styles.ts1.bindings).toEqual({ 'textStyle.weight': 'v700' })
    expect(after.nodes[t1.id].fontSize).toBe(36)
    expect(after.nodes[t2.id].fontSize).toBe(36)
    expect(after.nodes[t1.id].sketchTextStyleOverridden).toBeUndefined()

    // Undo restores original 24px bound style.
    editor.undo()
    expect(editor.authoredDocument).toEqual(before)
    editor.redo()
    expect(editor.state.doc.nodes[t1.id].fontSize).toBe(36)
    expect(editor.state.doc.nodes[t2.id].fontSize).toBe(36)

    // 2. When all bound fields become literal, style.bindings is completely deleted.
    editor.update([t1.id], draftNode => {
      draftNode.textStyle = { ...defaultTextStyle(), ...draftNode.textStyle, weight: 400 }
    }, 'set regular weight')
    expect(updateSketchTextStyle(editor)).toBe(true)
    expect(editor.state.doc.designSystem!.styles.ts1.bindings).toBeUndefined()
    expect(editor.state.doc.nodes[t1.id].textStyle?.weight).toBe(400)
    expect(editor.state.doc.nodes[t2.id].textStyle?.weight).toBe(400)

    // 3. Rebinding fontSize on source to v36 writes fontSize binding onto ts1.
    editor.update([t1.id], draftNode => {
      draftNode.bindings = { ...(draftNode.bindings ?? {}), fontSize: 'v36' }
    }, 'bind v36')
    expect(updateSketchTextStyle(editor)).toBe(true)
    expect(editor.state.doc.designSystem!.styles.ts1.bindings).toEqual({ fontSize: 'v36' })
    expect(editor.state.doc.nodes[t1.id].bindings?.fontSize).toBeUndefined()
    expect(editor.state.doc.nodes[t1.id].fontSize).toBe(36)
    expect(editor.state.doc.nodes[t2.id].fontSize).toBe(36)
  })
})
