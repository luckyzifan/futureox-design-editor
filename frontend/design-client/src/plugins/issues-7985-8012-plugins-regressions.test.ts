import { afterEach, describe, expect, test } from 'vitest'
import { emptySystem } from '../design-system'
import { Editor } from '../engine'
import { blank, node, uid, type DesignDocument } from '../model'
import { readNativeDocument, writeNativeDocument } from './native-plugin-rpc'
import { PluginApiError } from './rich-host/errors'
import {
  figmaComponentPropertyExtension,
  figmaComponentPropertyReferencesExtension,
  figmaComponentSetExtension,
  figmaFlattenExtension,
} from './rich-host/figma-plugin-compat'
import {
  clampSize,
  letterSpacingOf,
  lineHeightOf,
  parseFigmaGridTracks,
  parseFigmaTextCase,
  resizeTrackList,
} from './rich-host/figma-session-values'
import { SKETCH_BUFFER_SHIM } from './rich-host/sketch-buffer'
import { SKETCH_PATH_SHIM } from './rich-host/sketch-path-shim'
import { SKETCH_QUERYSTRING_SHIM } from './rich-host/sketch-querystring'

const editors: Editor[] = []
afterEach(() => {
  for (const editor of editors.splice(0)) editor.dispose()
})

function loadSketchBuffer() {
  const factory = new Function(`${SKETCH_BUFFER_SHIM}; return __createSketchBuffer()`)
  return factory() as { Buffer: typeof Buffer }
}

function loadSketchQuerystring() {
  const factory = new Function(`${SKETCH_QUERYSTRING_SHIM}; return __createSketchQuerystring()`)
  return factory() as {
    parse: (raw: string) => Record<string, unknown>
    stringify: (raw: Record<string, unknown>) => string
    unescape: (raw: string) => string
  }
}

function loadSketchPathHelpers() {
  const createdVectors: Array<Record<string, unknown>> = []
  const fakeFigma = {
    currentPage: { id: 'page-1' },
    createVector() {
      const vec: Record<string, unknown> = {
        id: `vec-${createdVectors.length + 1}`,
        x: 0,
        y: 0,
        fills: [],
        strokes: [],
        vectorPaths: [],
        name: '',
      }
      createdVectors.push(vec)
      return vec
    },
    getNodeById(id: string) {
      return createdVectors.find(v => v.id === id) ?? null
    },
  }
  const fn = new Function(
    'figma',
    'host',
    'legacyClassName',
    'legacyList',
    '__makeClassToken',
    '__sketchToArray',
    `${SKETCH_PATH_SHIM}; return { __sketchPath, __sketchLayerWithPath, __sketchMaterializePathLayer, __sketchSplitPathContours }`,
  )
  const helpers = fn(
    fakeFigma,
    () => null,
    () => 'MSLayer',
    (items: unknown[]) => items,
    (name: string) => ({ __sketchClass: name }),
    (items: unknown[]) => (Array.isArray(items) ? items : []),
  ) as {
    __sketchPath: (contours: Array<Array<{ x: number; y: number }>>, parentId: string | null) => unknown
    __sketchLayerWithPath: (path: unknown) => { frame: () => { setX: (x: number) => void; setY: (y: number) => void } }
    __sketchMaterializePathLayer: (layer: unknown, parent: { appendChild: (child: unknown) => void }) => Record<string, unknown>
    __sketchSplitPathContours: (contours: Array<Array<{ x: number; y: number }>>) => Array<Array<Array<{ x: number; y: number }>>>
  }
  return { helpers, createdVectors }
}

function makeProtectedPageDoc() {
  const doc = blank('Protected Compat')
  const roPage = Object.assign(
    { id: uid(), name: 'ReadOnlyPage', children: [] as string[], background: '#ffffff' },
    { readOnly: true },
  )
  const bystander = node('rectangle', 0, 0, 60, 60)
  bystander.name = 'Bystander'
  doc.nodes[bystander.id] = bystander
  doc.pages[0].children.push(bystander.id)

  const roComp = node('frame', 0, 0, 120, 80)
  roComp.name = 'ReadOnlyComp'
  roComp.component = { variants: {}, properties: {} }
  roComp.locked = true
  const roText = node('text', 8, 8, 80, 20)
  roText.name = 'ROLabel'
  roText.text = 'Hello'
  roComp.children.push(roText.id)

  const lockedRect = node('rectangle', 0, 100, 40, 40)
  lockedRect.name = 'LockedRect'
  lockedRect.locked = true

  doc.nodes[roComp.id] = roComp
  doc.nodes[roText.id] = roText
  doc.nodes[lockedRect.id] = lockedRect
  roPage.children.push(roComp.id, lockedRect.id)
  doc.pages.push(roPage)

  return { doc, roPage, bystander, roComp, roText, lockedRect }
}

describe('Issue #7985: figma-plugin-compat guards, uniqueness, and atomic property references', () => {
  test('figmaComponentSetExtension rejects protected pages and refuses overwriting existing node IDs', () => {
    const { doc, roPage, bystander } = makeProtectedPageDoc()
    const ctx = { pageId: doc.pages[0].id, selection: [], createdIds: [] as string[] }

    expect(() =>
      figmaComponentSetExtension.execute(doc, { id: uid(), parentId: roPage.id }, ctx),
    ).toThrow(expect.objectContaining({ code: 'protected_page' }))

    expect(() =>
      figmaComponentSetExtension.execute(doc, { id: bystander.id, parentId: doc.pages[0].id }, ctx),
    ).toThrow(expect.objectContaining({ code: 'invalid_value' }))

    expect(doc.nodes[bystander.id].name).toBe('Bystander')
    expect(doc.nodes[bystander.id].kind).toBe('rectangle')
    expect(doc.pages[0].children.filter(id => id === bystander.id)).toHaveLength(1)
  })

  test('figmaComponentPropertyExtension enforces protected pages, layer locks, and atomic edits', () => {
    const { doc, roComp } = makeProtectedPageDoc()
    const ctx = { pageId: doc.pages[0].id, selection: [], createdIds: [] as string[] }

    expect(() =>
      figmaComponentPropertyExtension.execute(doc, {
        action: 'add',
        componentId: roComp.id,
        name: 'Title',
        propertyType: 'TEXT',
        defaultValue: 'Hi',
      }, ctx),
    ).toThrow(expect.objectContaining({ code: 'protected_page' }))

    // Locked component on an editable user page must also be rejected.
    const lockedComp = node('frame', 0, 0, 100, 100)
    lockedComp.component = { variants: {}, properties: { p1: { name: 'Swap', kind: 'instance-swap', targetKey: '', defaultValue: '' } } }
    lockedComp.locked = true
    doc.nodes[lockedComp.id] = lockedComp
    doc.pages[0].children.push(lockedComp.id)

    expect(() =>
      figmaComponentPropertyExtension.execute(doc, {
        action: 'add',
        componentId: lockedComp.id,
        name: 'NewProp',
        propertyType: 'TEXT',
      }, ctx),
    ).toThrow(expect.objectContaining({ code: 'locked_node' }))

    // Atomic edit: invalid defaultValue must not leave renamed property behind.
    lockedComp.locked = false
    expect(() =>
      figmaComponentPropertyExtension.execute(doc, {
        action: 'edit',
        componentId: lockedComp.id,
        propertyName: 'Swap',
        value: { name: 'RenamedBeforeFail', defaultValue: 'not-a-component' },
      }, ctx),
    ).toThrow(expect.objectContaining({ code: 'invalid_value' }))
    expect(lockedComp.component.properties?.p1.name).toBe('Swap')
  })

  test('figmaComponentPropertyReferencesExtension enforces locks/protected pages and commits atomically', () => {
    const { doc, roText } = makeProtectedPageDoc()
    const ctx = { pageId: doc.pages[0].id, selection: [], createdIds: [] as string[] }

    expect(() =>
      figmaComponentPropertyReferencesExtension.execute(doc, { nodeId: roText.id, references: null }, ctx),
    ).toThrow(expect.objectContaining({ code: 'protected_page' }))

    // Editable component with valid text property: failing on visible must NOT bind characters.
    const comp = node('frame', 0, 0, 120, 80)
    comp.component = {
      variants: {},
      properties: {
        txt1: { name: 'Label', kind: 'text', targetKey: '', unbound: true, defaultValue: 'Hi' },
      },
    }
    const label = node('text', 8, 8, 80, 20)
    label.text = 'Hi'
    label.componentKey = 'lbl-key'
    comp.children.push(label.id)
    doc.nodes[comp.id] = comp
    doc.nodes[label.id] = label
    doc.pages[0].children.push(comp.id)

    expect(() =>
      figmaComponentPropertyReferencesExtension.execute(doc, {
        nodeId: label.id,
        references: { characters: 'Label', visible: 'NONEXISTENT_BOOL_PROP' },
      }, ctx),
    ).toThrow(expect.objectContaining({ code: 'not_found' }))
    expect(comp.component.properties?.txt1.targetKey).toBe('')
    expect(comp.component.properties?.txt1.unbound).toBe(true)

    // Locked sublayer is rejected.
    label.locked = true
    expect(() =>
      figmaComponentPropertyReferencesExtension.execute(doc, {
        nodeId: label.id,
        references: { characters: 'Label' },
      }, ctx),
    ).toThrow(expect.objectContaining({ code: 'locked_node' }))
  })

  test('figmaFlattenExtension rejects protected pages, locked layers, instanceOrigin, and duplicate IDs', () => {
    const { doc, roPage, lockedRect, bystander } = makeProtectedPageDoc()
    const ctx = { pageId: doc.pages[0].id, selection: [], createdIds: [] as string[] }

    expect(() =>
      figmaFlattenExtension.execute(doc, { ids: [lockedRect.id, lockedRect.id], parentId: roPage.id }, ctx),
    ).toThrow(expect.objectContaining({ code: 'invalid_value' }))

    expect(() =>
      figmaFlattenExtension.execute(doc, { ids: [lockedRect.id], parentId: roPage.id }, ctx),
    ).toThrow(expect.objectContaining({ code: 'protected_page' }))

    // Duplicate IDs on normal editable page are rejected.
    expect(() =>
      figmaFlattenExtension.execute(doc, { ids: [bystander.id, bystander.id], parentId: doc.pages[0].id }, ctx),
    ).toThrow(expect.objectContaining({ code: 'invalid_value' }))

    // Locked layer on normal editable page is rejected.
    bystander.locked = true
    expect(() =>
      figmaFlattenExtension.execute(doc, { ids: [bystander.id], parentId: doc.pages[0].id }, ctx),
    ).toThrow(expect.objectContaining({ code: 'locked_node' }))
    bystander.locked = false

    // Generated instanceOrigin layer on normal page is rejected.
    bystander.instanceOrigin = { owner: 'inst-1', key: 'k1', source: 'src-1' }
    expect(() =>
      figmaFlattenExtension.execute(doc, { ids: [bystander.id], parentId: doc.pages[0].id }, ctx),
    ).toThrow(expect.objectContaining({ code: 'instance_structure' }))
  })
})

describe('Issue #7985: sketch-path-shim local coordinates & empty contours, sketch-buffer UTF-8 & bounds', () => {
  test('__sketchMaterializePathLayer normalizes vectorPaths to local origin without double translation', () => {
    const { helpers } = loadSketchPathHelpers()
    const path = helpers.__sketchPath([[{ x: 0, y: 0 }, { x: 40, y: 0 }, { x: 40, y: 30 }, { x: 0, y: 30 }]], null)
    const layer = helpers.__sketchLayerWithPath(path)
    layer.frame().setX(100)
    layer.frame().setY(200)
    const appended: unknown[] = []
    const vector = helpers.__sketchMaterializePathLayer(layer, { appendChild: child => appended.push(child) })

    expect(appended).toHaveLength(1)
    expect(vector.x).toBe(100)
    expect(vector.y).toBe(200)
    const paths = vector.vectorPaths as Array<{ data: string }>
    expect(paths[0].data).toBe('M 0 0 L 40 0 L 40 30 L 0 30 Z')
  })

  test('__sketchSplitPathContours safely ignores empty and degenerate contours', () => {
    const { helpers } = loadSketchPathHelpers()
    const tri = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }]
    expect(helpers.__sketchSplitPathContours([[], tri])).toEqual([[tri]])
    expect(helpers.__sketchSplitPathContours([[], [{ x: 1, y: 2 }]])).toEqual([])
  })

  test('sketch-buffer enforces strict UTF-8 encode/decode, complete-char write, and integer offset RangeErrors', () => {
    const { Buffer: SketchBuffer } = loadSketchBuffer()

    // Trailing lone high surrogate encodes as U+FFFD [0xEF, 0xBF, 0xBD]
    expect(Array.from(SketchBuffer.from('\uD800', 'utf8'))).toEqual([0xef, 0xbf, 0xbd])

    // Strict UTF-8 decode: > U+10FFFF, invalid continuation without swallowing ASCII, overlong, surrogate bytes
    expect(SketchBuffer.from([0xf4, 0x90, 0x80, 0x80]).toString('utf8')).toBe('\uFFFD\uFFFD\uFFFD\uFFFD')
    expect(SketchBuffer.from([0xc2, 0x41]).toString('utf8')).toBe('\uFFFDA')
    expect(SketchBuffer.from([0xc0, 0xaf]).toString('utf8')).toBe('\uFFFD\uFFFD')
    expect(SketchBuffer.from([0xed, 0xa0, 0x80]).toString('utf8')).toBe('\uFFFD\uFFFD\uFFFD')
    expect(SketchBuffer.from('😀A', 'utf8').toString('utf8')).toBe('😀A')

    // write() never writes truncated multibyte UTF-8 characters
    const twoBytes = SketchBuffer.alloc(2)
    expect(twoBytes.write('😀', 0, 2, 'utf8')).toBe(0)
    expect(Array.from(twoBytes)).toEqual([0, 0])

    const fourBytes = SketchBuffer.alloc(4)
    expect(fourBytes.write('a😀', 0, 4, 'utf8')).toBe(1)
    expect(Array.from(fourBytes)).toEqual([0x61, 0, 0, 0])

    // Out-of-bounds integer read/write throws RangeError
    const small = SketchBuffer.alloc(2)
    expect(() => small.readUInt32BE(0)).toThrow(RangeError)
    expect(() => small.readUInt32LE(0)).toThrow(RangeError)
    expect(() => small.readInt32BE(0)).toThrow(RangeError)
    expect(() => small.readUInt16BE(1)).toThrow(RangeError)
    expect(() => small.readUInt8(-1)).toThrow(RangeError)
    expect(() => small.readUInt8(2)).toThrow(RangeError)
    expect(() => small.writeUInt32BE(1, 0)).toThrow(RangeError)
    expect(() => small.writeUInt8(1, -1)).toThrow(RangeError)
    expect(() => small.writeUInt16LE(1, 1)).toThrow(RangeError)
  })
})

describe('Issue #8012: native-plugin-rpc guards, sketch-querystring Node parity, and figma-session-values', () => {
  test('readNativeDocument filters protected pages/nodes and writeNativeDocument enforces busy, protected pages, instanceOrigin, and surrogates', () => {
    const doc = blank('Native Guard 8012')
    const userRect = node('rectangle', 0, 0, 50, 50)
    userRect.name = 'UserRect'

    const master = node('frame', 0, 80, 100, 60)
    master.name = 'Master'
    master.component = { variants: {}, properties: {} }
    const masterText = node('text', 8, 8, 80, 20)
    masterText.name = 'MasterText'
    masterText.componentKey = 'mt-key'
    masterText.text = 'Original'
    master.children = [masterText.id]

    const inst = node('frame', 150, 80, 100, 60)
    inst.name = 'Inst'
    inst.instance = { componentId: master.id, overrides: {}, propertyValues: {} }

    const libPage = Object.assign(
      { id: uid(), name: 'ExtLibPage', children: [] as string[], background: '#ffffff' },
      { readOnly: true, externalLibrary: true },
    )
    const libFrame = node('frame', 0, 0, 120, 80)
    libFrame.name = 'SecretLibFrame'
    libPage.children.push(libFrame.id)

    const internalPage = Object.assign(
      { id: uid(), name: 'InternalOnly', children: [] as string[], background: '#ffffff' },
      { internalOnly: true },
    )
    const internalRect = node('rectangle', 0, 0, 20, 20)
    internalRect.name = 'SecretInternal'
    internalPage.children.push(internalRect.id)

    for (const item of [userRect, master, masterText, inst, libFrame, internalRect]) doc.nodes[item.id] = item
    doc.pages[0].children.push(userRect.id, master.id, inst.id)
    doc.pages.push(libPage, internalPage)
    doc.schemaVersion = 4
    doc.designSystem = {
      ...emptySystem(),
      libraries: {
        ext: { name: 'Ext', version: 1, digest: 'd', pageId: libPage.id, componentIds: [], nodeMap: {} },
      },
    }

    const editor = new Editor(doc)
    editors.push(editor)

    // Read filters protected pages from pages[] and filters protected nodeIds.
    const snap = readNativeDocument(editor, {})
    expect(snap.pages.map(p => p.id)).toEqual([doc.pages[0].id])
    expect(() => readNativeDocument(editor, { pageId: libPage.id })).toThrow(expect.objectContaining({ code: 'PROTECTED_PAGE' }))
    expect(() => readNativeDocument(editor, { pageId: internalPage.id })).toThrow(expect.objectContaining({ code: 'PROTECTED_PAGE' }))
    const nodeRead = readNativeDocument(editor, { nodeIds: [userRect.id, libFrame.id, internalRect.id] })
    expect(nodeRead.nodes.map(n => n?.id)).toEqual([userRect.id])

    // Busy editor rejects writes.
    editor.set({ busy: true })
    expect(() =>
      writeNativeDocument(editor, { operations: [{ type: 'update', id: userRect.id, changes: { name: 'BusyWrite' } }] }),
    ).toThrow(expect.objectContaining({ code: 'EDITOR_BUSY' }))
    editor.set({ busy: false })

    // Protected page update & create inside protected container fail closed.
    expect(() =>
      writeNativeDocument(editor, { operations: [{ type: 'update', id: libFrame.id, changes: { name: 'Hacked' } }] }),
    ).toThrow(expect.objectContaining({ code: 'PROTECTED_PAGE' }))
    expect(() =>
      writeNativeDocument(editor, { operations: [{ type: 'create', kind: 'rectangle', parentId: libFrame.id }] }),
    ).toThrow(expect.objectContaining({ code: 'PROTECTED_PAGE' }))

    // Generated instanceOrigin descendant cannot be updated or used as parent.
    const genChildId = editor.authoredDocument.nodes[inst.id]?.children[0]
    expect(genChildId).toBeTruthy()
    expect(editor.authoredDocument.nodes[genChildId]?.instanceOrigin).toBeTruthy()
    expect(() =>
      writeNativeDocument(editor, { operations: [{ type: 'update', id: genChildId, changes: { text: 'Mutated' } }] }),
    ).toThrow(expect.objectContaining({ code: 'INSTANCE_STRUCTURE' }))

    // Lone UTF-16 surrogates are rejected upfront in sanitizeChanges and create.
    expect(() =>
      writeNativeDocument(editor, { operations: [{ type: 'update', id: userRect.id, changes: { name: 'Bad\uD800Name' } }] }),
    ).toThrow(/invalid/i)
    expect(() =>
      writeNativeDocument(editor, { operations: [{ type: 'create', kind: 'text', text: 'Bad\uD800Text' }] }),
    ).toThrow(/invalid/i)
  })

  test('sketch-querystring serializes booleans, drops non-finite numbers, and decodes + in unescape', () => {
    const qs = loadSketchQuerystring()
    expect(qs.stringify({ flag: true, off: false })).toBe('flag=true&off=false')
    expect(qs.stringify({ a: Number.NaN, b: Number.POSITIVE_INFINITY, c: Number.NEGATIVE_INFINITY })).toBe('a=&b=&c=')
    expect(qs.stringify({ mix: [true, false, Number.NaN, 7] })).toBe('mix=true&mix=false&mix=&mix=7')
    expect(qs.unescape('hello+world')).toBe('hello world')
  })

  test('figma-session-values enforces non-negative integer track counts, strict string enums, and finite clampSize', () => {
    const existing = [{ mode: 'flex' as const, value: 1 }, { mode: 'fixed' as const, value: 80 }]
    expect(() => resizeTrackList(existing, -1)).toThrow(PluginApiError)
    expect(() => resizeTrackList(existing, 1.5)).toThrow(PluginApiError)
    expect(() => resizeTrackList(existing, Number.NaN)).toThrow(PluginApiError)
    expect(() => resizeTrackList(existing, Number.POSITIVE_INFINITY)).toThrow(PluginApiError)
    expect(resizeTrackList(existing, 0)).toEqual([])
    expect(resizeTrackList(existing, 3)).toHaveLength(3)

    expect(() => parseFigmaTextCase(['UPPER'])).toThrow(expect.objectContaining({ code: 'invalid_value' }))
    expect(() => lineHeightOf({ unit: ['AUTO'] }, 16)).toThrow(expect.objectContaining({ code: 'invalid_value' }))
    expect(() => letterSpacingOf({ unit: ['PIXELS'], value: 4 }, 16)).toThrow(expect.objectContaining({ code: 'invalid_value' }))
    expect(() => parseFigmaGridTracks([{ type: ['FIXED'], value: 20 }], 'gridColumns')).toThrow(expect.objectContaining({ code: 'invalid_value' }))

    expect(() => clampSize(Number.NaN, 40, 800)).toThrow(expect.objectContaining({ code: 'invalid_value' }))
    expect(() => clampSize(Number.POSITIVE_INFINITY, 40, 800)).toThrow(expect.objectContaining({ code: 'invalid_value' }))
    expect(clampSize(20, 40, 800)).toBe(40)
  })
})
