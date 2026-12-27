import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import { emptySystem } from './design-system'
import { Editor } from './engine'
import { cropImageNode, materializedImageTransform, rotateImageTransform } from './image-crop'
import { extractTiffPages, readPngDensityScale } from './image-import'
import { interfacePreference } from './interface-preference'
import { blank, node, paint, stroke, uid, validateDocument, type Matrix } from './model'
import { appendCopiedPaintRow, copyPaintRow, resetPaintRowClipboard } from './paint-row-clipboard'
import {
  canvasContextItems,
  canvasMenuItems,
  nativeEditorMenuAvailability,
  sketchSelectionCommands,
} from './canvas-menu-model'
import { initialPrototype, prototypeEvent, type PrototypeAction } from './prototype'
import { evaluate, expressionType, parsePrototypeExpr, validateLogicActions } from './prototype-logic'
import { parseRichTextHtml } from './rich-text-paste'
import type { ShortcutContext } from './shortcut-profiles'

function buildMinimalPngWithPhys(ppuX: number, ppuY: number, unit = 1): Uint8Array {
  const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
  const u32be = (v: number) => [(v >>> 24) & 0xff, (v >>> 16) & 0xff, (v >>> 8) & 0xff, v & 0xff]
  const chunk = (type: string, data: number[]) => [
    ...u32be(data.length),
    type.charCodeAt(0),
    type.charCodeAt(1),
    type.charCodeAt(2),
    type.charCodeAt(3),
    ...data,
    0, 0, 0, 0, // CRC placeholder (not validated by pHYs scanner)
  ]
  const ihdr = chunk('IHDR', [...u32be(100), ...u32be(100), 8, 6, 0, 0, 0])
  const phys = chunk('pHYs', [...u32be(ppuX), ...u32be(ppuY), unit & 0xff])
  const iend = chunk('IEND', [])
  return new Uint8Array([...sig, ...ihdr, ...phys, ...iend])
}

describe('#7533 rich-text HTML entity/block hygiene and paint-row clipboard line guards', () => {
  beforeEach(() => resetPaintRowClipboard())
  afterEach(() => resetPaintRowClipboard())

  test('decodeEntities replaces NUL and lone UTF-16 surrogates with U+FFFD while preserving valid astral code points', () => {
    const parsed = parseRichTextHtml('<p>A&#0;B&#55296;C&#xDFFF;D&#x00;E&#x110000;F</p>')
    expect(parsed).not.toBeNull()
    const codes = Array.from(parsed!.text, ch => ch.codePointAt(0)!)
    expect(codes).not.toContain(0)
    expect(codes.some(cp => cp >= 0xd800 && cp <= 0xdfff)).toBe(false)
    expect(parsed!.text).toBe('A\ufffdB\ufffdC\ufffdD\ufffdE\ufffdF')

    // Negative control: valid ASCII + astral emoji entities still decode cleanly.
    const valid = parseRichTextHtml('<p>&#65;&#x1F600;Z</p>')
    expect(valid?.text).toBe('A\u{1f600}Z')
  })

  test('parseRichTextHtml strips unclosed and spaced-closing style/script blocks without leaking source text', () => {
    expect(parseRichTextHtml('<style>body{color:red}Hello')).toBeNull()
    expect(parseRichTextHtml('<script>const x = 1; alert(x)')).toBeNull()
    expect(parseRichTextHtml('<p>Keep</p><style>body{color:red}Leak')?.text).toBe('Keep')
    expect(parseRichTextHtml('<style>body{color:red}</style >RealText')?.text).toBe('RealText')
    expect(parseRichTextHtml('<script>if (a < b) alert(1)</script\t\n>SafeText')?.text).toBe('SafeText')
    expect(parseRichTextHtml('<style title="a > b">p { color: red; }</style >Visible')?.text).toBe('Visible')
    expect(parseRichTextHtml('<style />Visible')?.text).toBe('Visible')
    // HTML5 optional </head>: unclosed <head> must not swallow following <body>.
    expect(parseRichTextHtml('<head><title>Doc</title><style>body{}</style><body><p>Body</p></body>')?.text).toBe('Body')
    expect(parseRichTextHtml('<head><title>Doc</title></head ><body><p>Body2</p></body>')?.text).toBe('Body2')

    // Negative control: pasted clean text loads into a real Editor and passes document validation.
    const doc = blank('RichText')
    const textNode = node('text', 0, 0, 200, 40)
    const cleaned = parseRichTextHtml('<style>body{color:red}</style ><p>A&#0;B&#55296;C</p>')!
    textNode.text = cleaned.text
    doc.nodes[textNode.id] = textNode
    doc.pages[0].children = [textNode.id]
    const editor = new Editor(doc)
    try {
      expect(editor.state.doc.nodes[textNode.id].text).toBe('A\ufffdB\ufffdC')
      expect(() => validateDocument(editor.state.doc)).not.toThrow()
    } finally {
      editor.dispose()
    }
  })

  test('appendCopiedPaintRow rejects fills on lines/slices and normalizes inside/outside strokes to center on open shapes', () => {
    const doc = blank('PaintRowLine')
    const rect = node('rectangle', 0, 0, 100, 60)
    rect.fills = [paint('#ff0000')]
    const insideStroke = stroke('#112233', 4)
    insideStroke.align = 'inside'
    insideStroke.sideWeights = [1, 2, 3, 4]
    insideStroke.strokeSide = 'top'
    rect.strokes = [insideStroke]

    const line = node('line', 0, 100, 120, 2)
    line.fills = []
    line.strokes = [stroke('#000000', 2)]

    const openVector = node('vector', 0, 140, 100, 40)
    openVector.network = {
      vertices: [
        { id: 'v0', x: 0, y: 0 },
        { id: 'v1', x: 100, y: 40 },
      ],
      edges: [{ id: 'e0', from: 'v0', to: 'v1' }],
      fillRule: 'nonzero',
    }
    openVector.strokes = []

    const closedVector = node('vector', 0, 200, 100, 40)
    closedVector.network = {
      vertices: [
        { id: 'v0', x: 0, y: 0 },
        { id: 'v1', x: 100, y: 0 },
        { id: 'v2', x: 50, y: 40 },
      ],
      edges: [
        { id: 'e0', from: 'v0', to: 'v1' },
        { id: 'e1', from: 'v1', to: 'v2' },
        { id: 'e2', from: 'v2', to: 'v0' },
      ],
      fillRule: 'nonzero',
    }
    closedVector.strokes = []

    const slice = node('slice', 0, 260, 80, 80)
    doc.schemaVersion = 38
    doc.nodes = {
      [rect.id]: rect,
      [line.id]: line,
      [openVector.id]: openVector,
      [closedVector.id]: closedVector,
      [slice.id]: slice,
    }
    doc.pages[0].children = [rect.id, line.id, openVector.id, closedVector.id, slice.id]

    // Fills onto line and slice fail closed (return null, zero mutation).
    copyPaintRow('fills', rect.fills[0], { node: rect, index: 0, document: doc })
    expect(appendCopiedPaintRow(line, 'fills', false, doc)).toBeNull()
    expect(line.fills).toHaveLength(0)
    expect(appendCopiedPaintRow(slice, 'fills', false, doc)).toBeNull()
    expect(slice.fills).toHaveLength(0)

    // Strokes with align='inside' normalize to 'center' on line and open vector,
    // strip box-only sideWeights/strokeSide, and keep 'inside' on closed shapes.
    copyPaintRow('strokes', rect.strokes[0], { node: rect, index: 0, document: doc })
    expect(appendCopiedPaintRow(line, 'strokes', false, doc)).toBe(1)
    expect(line.strokes[1].align).toBe('center')
    expect(line.strokes[1].sideWeights).toBeUndefined()
    expect(line.strokes[1].strokeSide).toBeUndefined()

    expect(appendCopiedPaintRow(openVector, 'strokes', false, doc)).toBe(0)
    expect(openVector.strokes[0].align).toBe('center')

    expect(appendCopiedPaintRow(closedVector, 'strokes', false, doc)).toBe(0)
    expect(closedVector.strokes[0].align).toBe('inside')

    expect(appendCopiedPaintRow(slice, 'strokes', false, doc)).toBeNull()
    expect(slice.strokes).toHaveLength(0)

    // Real Editor accepts and validates the resulting document.
    const editor = new Editor(doc)
    try {
      expect(() => validateDocument(editor.state.doc)).not.toThrow()
    } finally {
      editor.dispose()
    }
  })
})

describe('#7534 image-crop stretch rotation, finite crop validation, PNG pHYs symmetry, and TIFF fail-closed indices', () => {
  test('rotateImageTransform handles fit="stretch" in non-square frames without 4x cover blowup and returns to identity after 4 turns', () => {
    const init = materializedImageTransform({ fit: 'stretch' }, 400, 200)
    expect(init).toEqual([1, 0, 0, 1, 0, 0])

    const r1 = rotateImageTransform(init, 400, 200, true, 'stretch')
    expect(r1).toEqual([0, 1, -1, 0, 1, 0])
    const r2 = rotateImageTransform(r1, 400, 200, true, 'stretch')
    expect(r2).toEqual([-1, 0, 0, -1, 1, 1])
    const r3 = rotateImageTransform(r2, 400, 200, true, 'stretch')
    expect(r3).toEqual([0, -1, 1, 0, 0, 1])
    const r4 = rotateImageTransform(r3, 400, 200, true, 'stretch')
    expect(r4).toEqual([1, 0, 0, 1, 0, 0])

    // Counter-clockwise undoes clockwise turn exactly.
    expect(rotateImageTransform(r1, 400, 200, false, 'stretch')).toEqual([1, 0, 0, 1, 0, 0])
  })

  test('cropImageNode fails closed on non-finite input transforms and subnormal/overflow crop outputs', () => {
    const baseNode = { width: 200, height: 100, transform: [1, 0, 0, 1, 0, 0] as Matrix }

    expect(() =>
      cropImageNode(baseNode, { fit: 'cover', transform: [Number.NaN, 0, 0, 1, 0, 0] }, { x: 0, y: 0, width: 100, height: 50 }),
    ).toThrow()

    expect(() =>
      cropImageNode(baseNode, { fit: 'cover', transform: [Number.POSITIVE_INFINITY, 0, 0, 1, 0, 0] }, { x: 0, y: 0, width: 100, height: 50 }),
    ).toThrow()

    expect(() =>
      cropImageNode(
        { width: 200, height: 100, transform: [Number.NaN, 0, 0, 1, 0, 0] },
        { fit: 'stretch' },
        { x: 0, y: 0, width: 100, height: 50 },
      ),
    ).toThrow()

    // Subnormal crop width that overflows pixel/width division to Infinity must fail closed.
    expect(() =>
      cropImageNode(baseNode, { fit: 'stretch' }, { x: 0, y: 0, width: 1e-320, height: 50 }),
    ).toThrow()

    // Negative control: normal valid crop succeeds with finite matrices.
    const valid = cropImageNode(baseNode, { fit: 'stretch' }, { x: 20, y: 10, width: 100, height: 50 })
    expect(valid.transform.every(Number.isFinite)).toBe(true)
    expect(valid.fillTransform.every(Number.isFinite)).toBe(true)
  })

  test('readPngDensityScale ignores asymmetric pHYs density and preserves symmetric 2x/3x Retina scaling', () => {
    // 144 DPI X (5669 ppu) vs 72 DPI Y (2835 ppu) -> asymmetric, must not distort aspect ratio.
    const asym144x72 = buildMinimalPngWithPhys(5669, 2835, 1)
    expect(readPngDensityScale(asym144x72)).toBeNull()

    // 288 DPI X (11339 ppu) vs 144 DPI Y (5669 ppu) -> asymmetric, ignored.
    const asym288x144 = buildMinimalPngWithPhys(11339, 5669, 1)
    expect(readPngDensityScale(asym288x144)).toBeNull()

    // Negative controls: symmetric 2x, 3x, and 96 DPI keep exact expected behavior.
    expect(readPngDensityScale(buildMinimalPngWithPhys(5669, 5669, 1))).toEqual({ x: 2, y: 2 })
    expect(readPngDensityScale(buildMinimalPngWithPhys(8504, 8504, 1))).toEqual({ x: 3, y: 3 })
    expect(readPngDensityScale(buildMinimalPngWithPhys(3780, 3780, 1))).toBeNull()
  })

  test('extractTiffPages fails closed when any page index is negative, fractional, NaN, or non-finite', async () => {
    const dummyTiff = 'data:image/tiff;base64,SUkqAA=='
    await expect(extractTiffPages(dummyTiff, [0, -1, 1.5, Number.NaN])).rejects.toThrow('无效的 TIFF 页面索引')
    await expect(extractTiffPages(dummyTiff, [-1])).rejects.toThrow('无效的 TIFF 页面索引')
    await expect(extractTiffPages(dummyTiff, [0, 1.5])).rejects.toThrow('无效的 TIFF 页面索引')
    await expect(extractTiffPages(dummyTiff, [0, Number.POSITIVE_INFINITY])).rejects.toThrow('无效的 TIFF 页面索引')
    await expect(extractTiffPages(dummyTiff, [])).rejects.toThrow('请至少选择一个 TIFF 页面')
  })
})

describe('#7537 canvas-menu-model readOnly, protected pages, and instanceOrigin lock guards', () => {
  const macFigma: ShortcutContext = { profile: 'figma-like', platform: 'mac', desktop: true, uiMode: 'figma' }
  const macSketch: ShortcutContext = { profile: 'sketch-like', platform: 'mac', desktop: true, uiMode: 'sketch' }

  afterEach(() => interfacePreference.reset())

  test('disables all mutating menu items on readOnly Editor while keeping copy and navigation enabled', () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
    const doc = blank('ReadOnlyMenu')
    const a = node('rectangle', 0, 0, 80, 60)
    const b = node('rectangle', 100, 0, 80, 60)
    doc.nodes = { [a.id]: a, [b.id]: b }
    doc.pages[0].children = [a.id, b.id]

    const roEd = new Editor(doc)
    roEd.setMutationRestriction('Read only', 'file-readonly')
    try {
      expect(roEd.readOnly).toBe(true)
      roEd.select([a.id, b.id])
      const native = nativeEditorMenuAvailability(roEd, 'figma', true)
      expect(native).toMatchObject({
        undo: false,
        redo: false,
        copy: true,
        cut: false,
        delete: false,
        rename: false,
        group: false,
        ungroup: false,
        'detach-instance': false,
        'copy-as-png': true,
        'copy-as-svg': true,
      })

      const menu = canvasMenuItems(roEd, macFigma)
      const byCmd = new Map(menu.map(item => [item.command, item]))
      for (const cmd of [
        'cut', 'paste-here', 'paste-in-place', 'paste-to-replace', 'paste-over-selection',
        'duplicate', 'delete', 'paste-properties', 'bring-to-front', 'bring-forward',
        'send-backward', 'send-to-back', 'group', 'frame-selection', 'flatten',
        'auto-layout', 'create-component', 'lock-selection', 'hide-selection',
        'flip-horizontal', 'flip-vertical', 'rotate-180', 'rotate-90-left', 'rotate-90-right',
        'convert-vector', 'mask-selection', 'rename', 'undo', 'redo',
      ] as const) {
        expect(byCmd.get(cmd)?.disabled, `expected ${cmd} disabled in readOnly`).toBe(true)
      }
      expect(byCmd.get('copy')?.disabled).toBe(false)
      expect(byCmd.get('copy-as-png')?.disabled).toBe(false)
      expect(byCmd.get('zoom-selection')?.disabled).toBe(false)

      expect(sketchSelectionCommands(roEd)).toEqual({
        canBringForward: false,
        canSendBackward: false,
        canGroup: false,
        canUngroup: false,
        canCombine: false,
      })

      const figmaCtx = new Map(canvasContextItems(roEd, macFigma, 'figma', 'canvas').map(i => [i.command, i]))
      expect(figmaCtx.get('paste')?.disabled).toBe(true)
      expect(figmaCtx.get('cut')?.disabled).toBe(true)
      expect(figmaCtx.get('delete')?.disabled).toBe(true)
      expect(figmaCtx.get('copy')?.disabled).toBe(false)

      const emptyFigma = new Map(canvasContextItems(roEd, macFigma, 'figma', 'empty-canvas').map(i => [i.command, i]))
      expect(emptyFigma.get('paste-here')?.disabled).toBe(true)
      const emptySketch = new Map(canvasContextItems(roEd, macSketch, 'sketch', 'empty-canvas').map(i => [i.command, i]))
      expect(emptySketch.get('paste-here')?.disabled).toBe(true)
      expect(emptySketch.get('select-all')?.disabled).toBe(false)

      const sketchCtx = new Map(canvasContextItems(roEd, macSketch, 'sketch', 'canvas').map(i => [i.command, i]))
      expect(sketchCtx.get('paste')?.disabled).toBe(true)
      expect(sketchCtx.get('paste-as-rich-text')?.disabled).toBe(true)
      expect(sketchCtx.get('align-left')?.disabled).toBe(true)
      expect(sketchCtx.get('copy')?.disabled).toBe(false)
    } finally {
      roEd.dispose()
    }
  })

  test('disables mutating menu items on external read-only library pages and preserves editable pages as negative control', () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
    const doc = blank('ProtectedPageMenu')
    doc.schemaVersion = 4
    const normalA = node('rectangle', 0, 0, 80, 60)
    const normalB = node('rectangle', 100, 0, 80, 60)
    const libA = node('rectangle', 0, 0, 80, 60)
    const libB = node('rectangle', 100, 0, 80, 60)
    const libPageId = uid()
    doc.pages.push({ id: libPageId, name: 'External Library', background: '#ffffff', children: [libA.id, libB.id] })
    doc.pages[0].children = [normalA.id, normalB.id]
    doc.nodes = {
      [normalA.id]: normalA,
      [normalB.id]: normalB,
      [libA.id]: libA,
      [libB.id]: libB,
    }
    const sys = emptySystem()
    sys.libraries.ext = {
      name: 'External UI Kit',
      version: 1,
      digest: 'deadbeef',
      pageId: libPageId,
      componentIds: [],
      nodeMap: {},
    }
    doc.designSystem = sys

    const editor = new Editor(doc)
    try {
      // Negative control: normal editable page allows mutations.
      editor.select([normalA.id, normalB.id])
      expect(nativeEditorMenuAvailability(editor, 'figma', true)).toMatchObject({ cut: true, delete: true, group: true, rename: true })
      expect(sketchSelectionCommands(editor)).toMatchObject({ canGroup: true, canCombine: true })

      // Create an undo entry on editable page so editor.canUndo is true.
      editor.update([normalA.id], { opacity: 0.5 }, 'Edit normal')
      expect(editor.canUndo).toBe(true)

      // Selecting nodes on the external read-only library page disables all mutating commands,
      // both when the protected page is active and when selected while on a normal page.
      editor.select([libA.id, libB.id])
      expect(nativeEditorMenuAvailability(editor, 'figma', true)).toMatchObject({
        undo: false,
        redo: false,
        copy: true,
        cut: false,
        delete: false,
        group: false,
        rename: false,
      })
      editor.set({ page: libPageId })
      editor.select([])
      const emptyLibMenu = new Map(canvasMenuItems(editor, macFigma).map(item => [item.command, item]))
      expect(emptyLibMenu.get('paste-here')?.disabled).toBe(true)
      expect(emptyLibMenu.get('paste-in-place')?.disabled).toBe(true)
      expect(emptyLibMenu.get('undo')?.disabled).toBe(true)

      editor.select([libA.id, libB.id])
      expect(nativeEditorMenuAvailability(editor, 'figma', true)).toMatchObject({
        undo: false,
        redo: false,
        copy: true,
        cut: false,
        delete: false,
        group: false,
        rename: false,
      })
      const libMenu = new Map(canvasMenuItems(editor, macFigma).map(item => [item.command, item]))
      for (const cmd of ['cut', 'paste-here', 'paste-in-place', 'duplicate', 'delete', 'group', 'lock-selection', 'hide-selection', 'flip-horizontal', 'undo'] as const) {
        expect(libMenu.get(cmd)?.disabled, `expected ${cmd} disabled on library page`).toBe(true)
      }
      expect(libMenu.get('copy')?.disabled).toBe(false)
      expect(sketchSelectionCommands(editor)).toMatchObject({ canGroup: false, canCombine: false })
    } finally {
      editor.dispose()
    }
  })

  test('disables lock-selection and unlock-selection on component instanceOrigin sublayers while allowing root instance locking', () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
    const doc = blank('InstanceLockMenu')
    const comp = node('frame', 0, 0, 120, 80)
    const compChild = node('rectangle', 10, 10, 40, 40)
    comp.component = { variants: {}, properties: {}, description: '' }
    comp.children = [compChild.id]

    const inst = node('frame', 200, 0, 120, 80)
    const instChild = node('rectangle', 10, 10, 40, 40)
    inst.instance = { componentId: comp.id, overrides: {}, propertyValues: {} }
    instChild.instanceOrigin = { owner: inst.id, key: compChild.id, source: compChild.id }
    inst.children = [instChild.id]

    doc.nodes = {
      [comp.id]: comp,
      [compChild.id]: compChild,
      [inst.id]: inst,
      [instChild.id]: instChild,
    }
    doc.pages[0].children = [comp.id, inst.id]

    const editor = new Editor(doc)
    try {
      const liveInstChildId = editor.state.doc.nodes[inst.id].children[0]
      expect(liveInstChildId).toBeTruthy()
      expect(editor.state.doc.nodes[liveInstChildId].instanceOrigin).toBeTruthy()

      // Negative control: root instance can still be locked.
      editor.select([inst.id])
      expect(canvasMenuItems(editor, macFigma).find(item => item.command === 'lock-selection')?.disabled).toBe(false)

      // Derived instanceOrigin sublayer cannot be locked independently.
      editor.select([liveInstChildId])
      expect(canvasMenuItems(editor, macFigma).find(item => item.command === 'lock-selection')?.disabled).toBe(true)

      // Even if the parent instance is locked, unlock-selection stays disabled on the instanceOrigin sublayer.
      editor.update([inst.id], { locked: true }, 'Lock root instance')
      editor.select([liveInstChildId])
      expect(canvasMenuItems(editor, macFigma).find(item => item.command === 'unlock-selection')?.disabled).toBe(true)
    } finally {
      editor.dispose()
    }
  })
})

describe('#7538 prototype-logic lexer/parser, string variable concatenation, and protected targetNodeId rejection', () => {
  function logicDoc() {
    const doc = blank('PrototypeLogic')
    doc.schemaVersion = 15
    const mainFrame = node('frame', 0, 0, 320, 240)
    const libFrame = node('frame', 0, 0, 320, 240)
    const hiddenFrame = node('frame', 0, 0, 320, 240)
    const auxFrame = node('frame', 0, 0, 320, 240)

    const libPageId = uid()
    const hiddenPageId = uid()
    const auxPageId = uid()
    doc.pages.push(
      { id: libPageId, name: 'External Library', background: '#ffffff', children: [libFrame.id] },
      { id: hiddenPageId, name: 'Internal', background: '#ffffff', children: [hiddenFrame.id] },
      { id: auxPageId, name: 'Aux', background: '#ffffff', children: [auxFrame.id] },
    )
    doc.pages[0].children = [mainFrame.id]
    doc.nodes = {
      [mainFrame.id]: mainFrame,
      [libFrame.id]: libFrame,
      [hiddenFrame.id]: hiddenFrame,
      [auxFrame.id]: auxFrame,
    }
    const sys = emptySystem()
    sys.collections.c = { name: 'Theme', modes: ['Light', 'Dark'], defaultMode: 'Light' }
    sys.variables.count = { name: 'count', collection: 'c', kind: 'number', values: { Light: 10, Dark: 10 } }
    sys.variables.flag = { name: 'flag', collection: 'c', kind: 'boolean', values: { Light: true, Dark: false } }
    sys.variables.first = { name: 'first', collection: 'c', kind: 'string', values: { Light: 'Alice', Dark: 'Alice' } }
    sys.variables.last = { name: 'last', collection: 'c', kind: 'string', values: { Light: 'Smith', Dark: 'Smith' } }
    sys.variables.fullName = { name: 'fullName', collection: 'c', kind: 'string', values: { Light: '', Dark: '' } }
    sys.variables['var-1'] = { name: 'var-1', collection: 'c', kind: 'number', values: { Light: 7, Dark: 7 } }
    sys.variables['lib:flag'] = { name: 'lib:flag', collection: 'c', kind: 'boolean', values: { Light: false, Dark: false } }
    sys.libraries.lib1 = {
      name: 'Lib 1',
      version: 1,
      digest: 'cafebabe',
      pageId: libPageId,
      componentIds: [],
      nodeMap: {},
    }
    sys.sketchContainers = {
      figDocument: { source: 'figma', internalPages: [hiddenPageId] },
      sketchAuxiliaryPages: { [auxPageId]: { role: 'symbols' } },
    }
    doc.designSystem = sys
    return { doc, mainFrame, libFrame, hiddenFrame, auxFrame }
  }

  test('parses compact subtraction count-1 and compact ternary flag?first:last without swallowing - or : into identifiers', () => {
    const { doc } = logicDoc()
    const vars: Record<string, string | number | boolean> = {
      count: 10,
      flag: true,
      first: 'Alice',
      last: 'Smith',
      'var-1': 7,
      'lib:flag': false,
    }
    const read = (id: string) => vars[id]

    const subAst = parsePrototypeExpr('count-1')
    expect(subAst).toEqual({
      kind: 'binary',
      op: 'subtract',
      left: { kind: 'variable', id: 'count' },
      right: { kind: 'literal', value: 1 },
    })
    expect(expressionType(subAst, doc)).toBe('number')
    expect(evaluate(subAst, read, { steps: 0 })).toBe(9)

    const ternAst = parsePrototypeExpr('flag?first:last')
    expect(ternAst).toEqual({
      kind: 'ternary',
      cond: { kind: 'variable', id: 'flag' },
      thenExpr: { kind: 'variable', id: 'first' },
      elseExpr: { kind: 'variable', id: 'last' },
    })
    expect(expressionType(ternAst, doc)).toBe('string')
    expect(evaluate(ternAst, read, { steps: 0 })).toBe('Alice')
    vars.flag = false
    expect(evaluate(ternAst, read, { steps: 0 })).toBe('Smith')

    // Explicit backtick quoting supports variable IDs containing '-' or ':'.
    const quotedSub = parsePrototypeExpr('`var-1`-2')
    expect(expressionType(quotedSub, doc)).toBe('number')
    expect(evaluate(quotedSub, read, { steps: 0 })).toBe(5)

    const quotedTern = parsePrototypeExpr('`lib:flag`?first:last')
    expect(expressionType(quotedTern, doc)).toBe('string')
    expect(evaluate(quotedTern, read, { steps: 0 })).toBe('Smith')
  })

  test('supports string variable concatenation first + last while rejecting mixed string + number and boolean + boolean', () => {
    const { doc, mainFrame } = logicDoc()
    const vars: Record<string, string | number | boolean> = {
      count: 10,
      flag: true,
      first: 'Alice',
      last: 'Smith',
    }
    const read = (id: string) => vars[id]

    const concatNoDoc = parsePrototypeExpr('first + last')
    expect(expressionType(concatNoDoc, doc)).toBe('string')
    expect(evaluate(concatNoDoc, read, { steps: 0 })).toBe('AliceSmith')

    const concatWithDoc = parsePrototypeExpr('first + last', doc)
    expect(concatWithDoc).toEqual({
      kind: 'binary',
      op: 'concat',
      left: { kind: 'variable', id: 'first' },
      right: { kind: 'variable', id: 'last' },
    })
    expect(expressionType(concatWithDoc, doc)).toBe('string')
    expect(evaluate(concatWithDoc, read, { steps: 0 })).toBe('AliceSmith')

    // Works end-to-end in prototype set-variable execution and document validation.
    const action: PrototypeAction = { kind: 'set-variable', target: 'fullName', expression: concatNoDoc }
    doc.prototype = { startNode: mainFrame.id, interactions: { [mainFrame.id]: [{ trigger: 'click', actions: [action] }] } }
    expect(() => validateDocument(doc)).not.toThrow()
    const next = prototypeEvent(doc, initialPrototype(doc), mainFrame.id, 'click')
    expect(next.values.fullName).toBe('AliceSmith')

    // Negative controls: mixed string + number and boolean + boolean still fail closed.
    const mixed = parsePrototypeExpr('first + count')
    expect(() => expressionType(mixed, doc)).toThrow('Prototype binary type mismatch')
    expect(() => evaluate(mixed, read, { steps: 0 })).toThrow('Prototype binary runtime type mismatch')

    const boolAdd = parsePrototypeExpr('flag + flag')
    expect(() => expressionType(boolAdd, doc)).toThrow('Prototype binary type mismatch')
    expect(() => evaluate(boolAdd, read, { steps: 0 })).toThrow('Prototype binary runtime type mismatch')
  })

  test('validateSetVariableAction rejects targetNodeId on external library, Figma internal, and Sketch auxiliary pages', () => {
    const { doc, mainFrame, libFrame, hiddenFrame, auxFrame } = logicDoc()
    const modeAction = (targetNodeId: string): PrototypeAction => ({
      kind: 'set-variable',
      targetVariableSetId: 'c',
      targetVariableModeId: 'Dark',
      targetNodeId,
    })

    // Negative control: normal user page frame is accepted.
    expect(() => validateLogicActions(doc, [modeAction(mainFrame.id)])).not.toThrow()

    // Protected pages must be rejected fail-closed.
    expect(() => validateLogicActions(doc, [modeAction(libFrame.id)])).toThrow('Missing prototype target node')
    expect(() => validateLogicActions(doc, [modeAction(hiddenFrame.id)])).toThrow('Missing prototype target node')
    expect(() => validateLogicActions(doc, [modeAction(auxFrame.id)])).toThrow('Missing prototype target node')
  })
})
