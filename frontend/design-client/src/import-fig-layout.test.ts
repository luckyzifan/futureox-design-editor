import { readFileSync } from 'node:fs'
import { zstdCompressSync } from 'node:zlib'
import { beforeAll, expect, test } from 'vitest'
import { compileSchema, decodeBinarySchema, type Schema } from 'kiwi-schema'
import { deflateSync, inflateSync, zipSync } from 'fflate'
import { decodeFig, figArchive, importFig } from './import-fig'
import { blank, defaultLayout, defaultSizing, node, validateDocument } from './model'
import { VectorEngine } from './generated/design-kernel/design_kernel'
import { kernelLayout, kernelTextLayout } from './kernel/picking'
import { decodeDocumentBinary, encodeDocumentBinary } from './kernel/binfmt'
import { export_fig_json } from './generated/design-kernel/design_kernel'
import { Editor } from './engine'
import type { DesignDocument } from './model'

// Use the schema shipped in an actual Figma local export. These are generated
// regression scenes encoded with that schema, not an external layout/pixel oracle.
const nativeFile = new Uint8Array(
  readFileSync(
    new URL(
      '../../../testing/fixtures/design/figma-materials-native-2026-10-08.fig',
      import.meta.url,
    ),
  ),
)
let schema: Schema
let schemaPart: Uint8Array
let encoder: ReturnType<typeof compileSchema>
let nodeFields: Set<string>
function required<T>(value: T | undefined, name: string): T {
  if (value === undefined) throw new Error(`Missing fixture ${name}`)
  return value
}

beforeAll(() => {
  const canvas = figArchive(nativeFile)['canvas.fig'],
    length = new DataView(canvas.buffer, canvas.byteOffset, canvas.byteLength).getUint32(12, true)
  schemaPart = canvas.slice(16, 16 + length)
  schema = decodeBinarySchema(inflateSync(schemaPart))
  encoder = compileSchema(schema)
  nodeFields = new Set(
    required(
      schema.definitions.find((d) => d.name === 'NodeChange'),
      'NodeChange',
    ).fields.map((f) => f.name),
  )
})

const guid = (localID: number) => ({ sessionID: 1, localID })
const patch = (values: Record<string, unknown>) => {
  for (const key of Object.keys(values)) {
    if (!nodeFields.has(key))
      throw new Error(`Test field ${key} is absent from the native FIG schema`)
  }
  return values
}
function fixture(
  frame: Record<string, unknown> = {},
  child: Record<string, unknown> = {},
  changes: Record<string, unknown>[] = [],
  compression: 'deflate' | 'zstd' = 'deflate',
) {
  const data = encoder.encodeMessage({
    nodeChanges: [
      { guid: guid(1), type: 'CANVAS', name: 'Page' },
      {
        guid: guid(2),
        type: 'FRAME',
        name: 'Layout',
        parentIndex: { guid: guid(1), position: 'a' },
        size: { x: 200, y: 100 },
        stackPrimarySizing: 'FIXED',
        stackCounterSizing: 'FIXED',
        ...patch(frame),
      },
      {
        guid: guid(3),
        type: 'RECTANGLE',
        name: 'Child',
        parentIndex: { guid: guid(2), position: 'a' },
        size: { x: 20, y: 10 },
        ...patch(child),
      },
      ...changes.map(patch),
    ],
  })
  const parts = [schemaPart, compression === 'zstd' ? zstdCompressSync(data) : deflateSync(data)],
    bytes = new Uint8Array(12 + parts.reduce((size, part) => size + 4 + part.length, 0)),
    view = new DataView(bytes.buffer)
  bytes.set(new TextEncoder().encode('fig-kiwi'))
  view.setUint32(8, 15, true)
  let at = 12
  for (const part of parts) {
    view.setUint32(at, part.length, true)
    bytes.set(part, at + 4)
    at += 4 + part.length
  }
  return bytes
}
function imported(frame: Record<string, unknown> = {}, child: Record<string, unknown> = {}) {
  const result = importFig(fixture(frame, child)),
    nodes = Object.values(result.document.nodes)
  return {
    ...result,
    frame: required(
      nodes.find((n) => n.name === 'Layout'),
      'Layout',
    ),
    child: required(
      nodes.find((n) => n.name === 'Child'),
      'Child',
    ),
  }
}

test('layout fixture vocabulary is the native export schema, including GRID and asymmetric padding', () => {
  expect(schema.definitions.find((d) => d.name === 'StackMode')?.fields.map((f) => f.name)).toEqual(
    ['NONE', 'HORIZONTAL', 'VERTICAL', 'GRID'],
  )
  expect(nodeFields.has('stackHorizontalPadding')).toBe(true)
  expect(nodeFields.has('stackVerticalPadding')).toBe(true)
  expect(nodeFields.has('stackPaddingTop')).toBe(false)
  expect(nodeFields.has('stackPaddingLeft')).toBe(false)
  const raw = decodeFig(
    fixture({ stackMode: 'HORIZONTAL', stackPrimarySizing: 'RESIZE_TO_FIT' }),
  ).data
  expect(raw.nodeChanges[1].stackMode).toBe('HORIZONTAL')
  expect(raw.nodeChanges[1].stackPrimarySizing).toBe('RESIZE_TO_FIT')
})

test('modern horizontal auto-layout preserves actual padding fields, wrapping, alignment and hug sizing', () => {
  const { document, frame, warnings } = imported({
    stackMode: 'HORIZONTAL',
    stackSpacing: 7,
    stackCounterSpacing: 13,
    stackHorizontalPadding: 11,
    stackVerticalPadding: 9,
    stackPaddingRight: 17,
    stackPaddingBottom: 0,
    stackWrap: 'WRAP',
    stackPrimaryAlignItems: 'SPACE_BETWEEN',
    stackCounterAlignItems: 'CENTER',
    stackPrimarySizing: 'RESIZE_TO_FIT',
    stackCounterSizing: 'FIXED',
  })
  expect(frame.layout).toEqual({
    mode: 'horizontal',
    gap: 7,
    lineGap: 13,
    padding: [9, 17, 0, 11],
    wrap: true,
    justify: 'space-between',
    align: 'unsafe-center',
    columns: 3,
    fillRows: false,
  })
  expect(frame.sizing).toMatchObject({ width: 'hug', height: 'fixed' })
  expect(warnings).toEqual([])
  const saved = JSON.parse(JSON.stringify(document))
  expect(saved.nodes[frame.id].layout).toEqual(frame.layout)
  expect(saved.nodes[frame.id].sizing).toEqual(frame.sizing)
  expect(() => validateDocument(saved)).not.toThrow()
})

test('modern vertical layout maps primary and counter sizing to their actual axes', () => {
  const { frame } = imported({
    stackMode: 'VERTICAL',
    stackPrimarySizing: 'RESIZE_TO_FIT',
    stackCounterSizing: 'FIXED',
    stackHorizontalPadding: 5,
    stackVerticalPadding: 6,
    stackPrimaryAlignItems: 'MAX',
    stackCounterAlignItems: 'MIN',
  })
  expect(frame.layout).toMatchObject({
    mode: 'vertical',
    padding: [6, 5, 6, 5],
    justify: 'unsafe-end',
    align: 'start',
    gap: 0,
    lineGap: 0,
    wrap: false,
  })
  expect(frame.sizing).toMatchObject({ width: 'fixed', height: 'hug' })
})

test('native implicit-size hug and omitted primary sizing are preserved on either axis', () => {
  for (const stackMode of ['HORIZONTAL', 'VERTICAL']) {
    const { frame } = imported({
      stackMode,
      stackPrimarySizing: undefined,
      stackCounterSizing: 'RESIZE_TO_FIT_WITH_IMPLICIT_SIZE',
    })
    expect(frame.sizing).toMatchObject({ width: 'hug', height: 'hug' })
  }
})

test('a sub-hairline FIG box keeps the source size and uses the positive floor', () => {
  const { document, child } = imported({}, { size: { x: 0, y: 16 } })
  expect(child.width).toBe(0.01)
  expect(child.height).toBe(16)
  const note = (document.designSystem?.sketchContainers?.nodeMetadata as Record<string, { bindings?: { figUntranslated?: string } }>)[child.id].bindings?.figUntranslated
  expect(note).toContain('size=0,16')
  expect(() => importFig(fixture({}, { size: { x: -1, y: 10 } }))).toThrow(/尺寸无效/)
  const unresolved = imported({}, { size: { x: Number.NaN, y: Number.NaN } })
  expect(unresolved.child.width).toBe(100)
  expect(unresolved.child.height).toBe(100)
  const unresolvedNote = (unresolved.document.designSystem?.sketchContainers?.nodeMetadata as Record<string, { bindings?: { figUntranslated?: string } }>)[unresolved.child.id].bindings?.figUntranslated
  expect(unresolvedNote).toContain('size=NaN,NaN')
})

test('horizontal FIG text baselines survive editing, undo, FD reopen and FIG export', () => {
  const record = (id: number, name: string, text: string, size: number) => ({
    type: 'TEXT', guid: guid(id), name, parentIndex: { guid: guid(2), position: String(id) },
    textData: { characters: text }, fontSize: size, size: { x: 70, y: 56 },
  })
  const input = fixture({ stackMode: 'HORIZONTAL', stackCounterAlignItems: 'BASELINE' },
    { visible: false }, [record(4, 'Price', '99', 32), record(5, 'Unit', '起', 12)])
  const { document, warnings } = importFig(input)
  const frame = Object.values(document.nodes).find(n => n.name === 'Layout')!
  expect(frame.layout?.align).toBe('baseline')
  expect(warnings.some(w => w.includes('基线对齐'))).toBe(false)
  const editor = new Editor(document)
  function aligned(doc: DesignDocument) {
    const solved = kernelLayout(doc)
    const [price, unit] = ['Price', 'Unit'].map(name =>
      Object.values(solved.nodes).find(n => n.name === name)!)
    expect(price.transform[5]).not.toBeCloseTo(unit.transform[5], 4)
    const y = (node: typeof unit) => node.transform[5] + kernelTextLayout(node).glyphs[0].y
    expect(y(price)).toBeCloseTo(y(unit), 5)
    return unit.id
  }
  try {
    const id = aligned(editor.state.doc)
    editor.change('Resize unit', d => { d.nodes[id].fontSize = 20 })
    expect(editor.state.doc.nodes[id].fontSize).toBe(20)
    aligned(editor.state.doc)
    editor.undo()
    expect(editor.state.doc.nodes[id].fontSize).toBe(12)
    editor.redo()
    expect(editor.state.doc.nodes[id].fontSize).toBe(20)
    aligned(decodeDocumentBinary(encodeDocumentBinary(editor.authoredDocument)) as DesignDocument)
    aligned(importFig(export_fig_json(JSON.stringify(editor.authoredDocument))).document)
  } finally { editor.dispose() }
})

test('negative FIG stack spacing is stored as overlap', () => {
  const { frame } = imported({ stackMode: 'HORIZONTAL', stackSpacing: -5, stackCounterSpacing: -2 })
  expect(frame.layout).toMatchObject({ gap: -5, lineGap: -2 })
  expect(() => validateDocument(imported({ stackMode: 'HORIZONTAL', stackSpacing: -5 }).document)).not.toThrow()
  expect(() => importFig(fixture({ stackMode: 'HORIZONTAL', stackSpacing: -1e5 - 1 }))).toThrow(/stackSpacing/)
})

test('a zero FIG minimum uses the editable floor and keeps the source zero', () => {
  const { document, child } = imported({}, { minSize: { value: { x: 0, y: 24 } } })
  expect(child.sizing).toMatchObject({ minWidth: 0.01, minHeight: 24 })
  const note = (document.designSystem?.sketchContainers?.nodeMetadata as Record<string, { bindings?: { figUntranslated?: string } }>)[child.id].bindings?.figUntranslated
  expect(note).toContain('minSize=0,24')
  expect(() => importFig(fixture({}, { minSize: { value: { x: -1, y: 10 } } }))).toThrow(/minSize/)
})

test('an unbounded FIG maximum stays the editable ceiling and keeps its source sentinel', () => {
  const { document, child } = imported({}, { maxSize: { value: { x: 880, y: Infinity } } })
  expect(child.sizing).toMatchObject({ maxWidth: 880, maxHeight: 1e7 })
  const note = (document.designSystem?.sketchContainers?.nodeMetadata as Record<string, { bindings?: { figUntranslated?: string } }>)[child.id].bindings?.figUntranslated
  expect(note).toContain('maxSize=880,+Infinity')
  expect(() => validateDocument(document)).not.toThrow()
  expect(() => importFig(fixture({}, { minSize: { value: { x: Infinity, y: 10 } } }))).toThrow(/minSize/)
  expect(() => importFig(fixture({}, { maxSize: { value: { x: 1e8, y: 10 } } }))).toThrow(/maxSize/)
})

test('binary32 minimum round-off and +Infinity strings stay importable', () => {
  const rounded = imported({}, { minSize: { value: { x: 80, y: 0.009999999776482582 } } })
  expect(rounded.child.sizing).toMatchObject({ minWidth: 80, minHeight: 0.01 })
  expect(() => validateDocument(JSON.parse(JSON.stringify(rounded.document)))).not.toThrow()
  const unbounded = imported({}, { maxSize: { value: { x: 240, y: '+Infinity' } } })
  expect(unbounded.child.sizing).toMatchObject({ maxWidth: 240, maxHeight: 1e7 })
  expect(() => validateDocument(JSON.parse(JSON.stringify(unbounded.document)))).not.toThrow()
})

test('bordersTakeSpace maps to the authored layout border rule and schema 30', () => {
  const { document, frame } = imported({ stackMode: 'HORIZONTAL', bordersTakeSpace: true })
  expect(frame.layout?.bordersAffectLayout).toBe(true)
  expect(document.schemaVersion).toBeGreaterThanOrEqual(30)
  expect(() => validateDocument(JSON.parse(JSON.stringify(document)))).not.toThrow()
})

test.each(['HORIZONTAL', 'VERTICAL'])(
  'child fill and optional bounds survive %s layout import',
  (stackMode) => {
    const { document, child } = imported(
      { stackMode },
      {
        stackChildPrimaryGrow: 1,
        stackChildAlignSelf: 'STRETCH',
        stackPositioning: 'AUTO',
        minSize: { value: { x: 10, y: 5 } },
        maxSize: { value: { x: 100, y: 50 } },
      },
    )
    expect(child.sizing).toMatchObject({
      width: 'fill',
      height: 'fill',
      alignSelf: 'stretch',
      absolute: false,
      minWidth: 10,
      minHeight: 5,
      maxWidth: 100,
      maxHeight: 50,
    })
    expect(() => validateDocument(JSON.parse(JSON.stringify(document)))).not.toThrow()
  },
)

test.each([
  ['HORIZONTAL', 'width', 'height'],
  ['VERTICAL', 'height', 'width'],
] as const)('primary grow only fills the primary %s axis', (stackMode, primary, counter) => {
  const { child } = imported(
    { stackMode },
    { stackChildPrimaryGrow: 1, stackChildAlignSelf: 'AUTO', minSize: {}, maxSize: {} },
  )
  expect(child.sizing?.[primary]).toBe('fill')
  expect(child.sizing?.[counter]).toBe('fixed')
  expect(child.sizing?.alignSelf).toBe(null)
})

test.each([
  ['MIN', 'start'],
  ['CENTER', 'center'],
  ['MAX', 'end'],
  ['STRETCH', 'stretch'],
  ['SCALE', 'scale'],
])('constraints preserve %s and the source parent reference size', (source, target) => {
  const { document, child } = imported(
    {},
    { horizontalConstraint: source, verticalConstraint: source },
  )
  expect(child.constraints).toEqual({
    horizontal: target,
    vertical: target,
    referenceWidth: 200,
    referenceHeight: 100,
  })
  expect(JSON.parse(JSON.stringify(document)).nodes[child.id].constraints).toEqual(
    child.constraints,
  )
})

test('float32 0.01 parent geometry and its constraint reference survive a FIG self-round-trip', () => {
  const { document, frame, child } = imported(
    { size: { x: 0.01, y: 0.01 } },
    { horizontalConstraint: 'MIN', verticalConstraint: 'MIN' },
  )
  expect(frame.width).toBe(0.01)
  expect(frame.height).toBe(0.01)
  expect(child.constraints).toEqual({
    horizontal: 'start',
    vertical: 'start',
    referenceWidth: 0.01,
    referenceHeight: 0.01,
  })
  expect(() => validateDocument(JSON.parse(JSON.stringify(document)))).not.toThrow()

  // This is the same binary32 write/read boundary as exporting the imported
  // document from the file menu and opening that fresh .fig again.
  const reopened = importFig(export_fig_json(JSON.stringify(document)))
  validateDocument(JSON.parse(JSON.stringify(reopened.document)))
  const again = required(
    Object.values(reopened.document.nodes).find((n) => n.name === 'Child'),
    'Child',
  )
  expect(again.constraints).toEqual({
    horizontal: 'start',
    vertical: 'start',
    referenceWidth: 0.01,
    referenceHeight: 0.01,
  })
})

test('all parser containers use the layout mapper and merged node changes retain source semantics', () => {
  for (const compression of ['deflate', 'zstd'] as const) {
    const raw = fixture(
      { stackMode: 'HORIZONTAL', stackHorizontalPadding: 12 },
      {},
      [{ guid: guid(2), stackPaddingRight: 3, stackCounterAlignItems: 'MAX' }],
      compression,
    )
    for (const bytes of [raw, zipSync({ 'canvas.fig': raw })]) {
      const { document } = importFig(bytes),
        frame = required(
          Object.values(document.nodes).find((n) => n.name === 'Layout'),
          'Layout',
        )
      expect(frame.layout).toMatchObject({
        mode: 'horizontal',
        padding: [0, 3, 0, 12],
        align: 'unsafe-end',
      })
    }
  }
})

test.each([
  ['SPACE_EVENLY', 'space-evenly'],
  ['SPACE_AROUND', 'space-around'],
])('%s is primary alignment on the shared layout model', (source, justify) => {
  const { frame, warnings } = imported({
    stackMode: 'HORIZONTAL',
    stackPrimaryAlignItems: source,
  })
  expect(frame.layout?.justify).toBe(justify)
  expect(warnings).toEqual([])
})

test.each([true, false, undefined])('FIG stacking keeps both flow positions and overlap color (source %s)', reverse => {
  const solid = (red: number, blue: number) => [{ type: 'SOLID', color: { r: red, g: 0, b: blue, a: 1 } }]
  const { document } = importFig(fixture(
    { stackMode: 'HORIZONTAL', stackSpacing: -30, ...(reverse === undefined ? {} : { stackReverseZIndex: reverse }) },
    { name: 'A', size: { x: 50, y: 30 }, fillPaints: solid(0, 1) },
    [{ guid: guid(4), type: 'RECTANGLE', name: 'B', parentIndex: { guid: guid(2), position: 'b' },
      size: { x: 50, y: 30 }, fillPaints: solid(1, 0) }],
  ))
  const frame = required(Object.values(document.nodes).find(n => n.name === 'Layout'), 'Layout')
  expect(frame.children.map(id => document.nodes[id].name)).toEqual(reverse ? ['B', 'A'] : ['A', 'B'])
  const metadata = document.designSystem?.sketchContainers?.nodeMetadata as
    Record<string, { bindings?: Record<string, string> }> | undefined
  expect(metadata?.[frame.id]?.bindings?.figStackReverseZIndex).toBe(reverse ? 'true' : undefined)
  expect(frame.bindings).toBeUndefined()
  expect(() => validateDocument(JSON.parse(JSON.stringify(document)))).not.toThrow()
  const resolved = kernelLayout(document)
  const positions = ['A', 'B'].map(name => required(Object.values(resolved.nodes).find(node => node.name === name), name).transform.slice(4))
  expect(positions).toEqual([[0, 0], [20, 0]])
  expect(frame.layout?.stackingOrder).toBe(reverse ? 'first-on-top' : undefined)
  if (reverse) expect(document.schemaVersion).toBeGreaterThanOrEqual(31)

  const engine = new VectorEngine()
  try {
    engine.load_document(JSON.stringify(resolved))
    const width = 200, height = 100
    const pixels = engine.render_rgba(JSON.stringify({ pageId: resolved.pages[0].id, width, height,
      view: { x: 0, y: 0, zoom: 1 }, rasterProfile: 'figma' }))
    const offset = (10 * width + 40) * 4
    expect(Array.from(pixels.slice(offset, offset + 4))).toEqual(reverse ? [0, 0, 255, 255] : [255, 0, 0, 255])
  } finally {
    engine.free()
  }
})

test('stackReverseZIndex false leaves authored order and writes no receipt', () => {
  const { document, frame } = imported({ stackMode: 'VERTICAL', stackReverseZIndex: false })
  expect(frame.children.map((id) => document.nodes[id].name)).toEqual(['Child'])
  expect(document.designSystem?.sketchContainers).toMatchObject({figDocument:{source:'figma'}})
})

test.each([
  ['stackMode', 'GRID'],
  ['stackPrimaryAlignItems', 'SPACE_EVENLY_CSS'],
  ['stackCounterAlign', 'BASELINE'],
  ['stackPaddingRight', -1],
  ['stackPadding', -1],
])(
  'unsupported %s=%s is rejected rather than silently imported with different behavior',
  (field, value) => {
    expect(() => importFig(fixture({ stackMode: 'HORIZONTAL', [field]: value }))).toThrow(
      String(field),
    )
  },
)

test('legacy stackPadding, dormant non-wrap SPACE_BETWEEN, and weighted stackChildPrimaryGrow import cleanly (#2818)', () => {
  const padded = imported({ stackMode: 'HORIZONTAL', stackPadding: 8, stackCounterAlignContent: 'SPACE_BETWEEN' })
  expect(padded.frame.layout?.padding).toEqual([8, 8, 8, 8])
  const weighted = imported({ stackMode: 'HORIZONTAL' }, { stackChildPrimaryGrow: 2 })
  expect(weighted.child.sizing?.width).toBe('fill')
})

test('legacy stackCounterAlign=CENTER on an auto-layout layer imports instead of rejecting the file (#3658 #3665)', () => {
  const { document, frame, warnings } = imported({
    stackMode: 'HORIZONTAL',
    size: { x: 200, y: 100 },
    stackCounterAlign: 'CENTER',
  })
  expect(frame.layout?.mode).toBe('horizontal')
  expect(frame.sizing?.alignSelf ?? null).toBeNull()
  expect(warnings).toEqual([])
  expect(() => validateDocument(JSON.parse(JSON.stringify(document)))).not.toThrow()
})

test.each([
  ['MIN', 'start', 0, 10],
  ['CENTER', 'center', 45, 10],
  ['MAX', 'end', 90, 10],
  ['STRETCH', 'stretch', 0, 100],
])(
  'legacy stackCounterAlign=%s maps to child self alignment %s through kernel layout',
  (source, target, expectedY, expectedHeight) => {
    const { document, child, warnings } = imported(
      { stackMode: 'HORIZONTAL', size: { x: 200, y: 100 }, stackCounterAlign: 'CENTER' },
      { stackCounterAlign: source },
    )
    expect(child.sizing).toEqual(
      expect.objectContaining({
        alignSelf: target,
        ...(source === 'STRETCH' ? { height: 'fill' } : { height: 'fixed' }),
      }),
    )
    expect(warnings).toEqual([])
    expect(() => validateDocument(JSON.parse(JSON.stringify(document)))).not.toThrow()
    const resolved = kernelLayout(document)
    const resolvedChild = required(
      Object.values(resolved.nodes).find((n) => n.name === 'Child'),
      'Child',
    )
    expect(resolvedChild.transform[5]).toBeCloseTo(expectedY, 5)
    expect(resolvedChild.height).toBeCloseTo(expectedHeight, 5)
  },
)

test('legacy stackCounterAlign=CENTER on a nested layout layer centers and renders it through WASM (#3658 #3665)', () => {
  const changes = [
    {
      guid: guid(4),
      type: 'FRAME',
      name: 'Legacy Center',
      parentIndex: { guid: guid(2), position: 'b' },
      size: { x: 40, y: 10 },
      stackMode: 'HORIZONTAL',
      stackPrimarySizing: 'FIXED',
      stackCounterSizing: 'FIXED',
      stackCounterAlign: 'CENTER',
      fillPaints: [{ type: 'SOLID', color: { r: 1, g: 0, b: 0, a: 1 } }],
    },
  ]
  const { document, warnings } = importFig(
    fixture(
      {
        stackMode: 'HORIZONTAL',
        size: { x: 200, y: 100 },
        stackPrimarySizing: 'FIXED',
        stackCounterSizing: 'FIXED',
        fillPaints: [{ type: 'SOLID', color: { r: 1, g: 1, b: 1, a: 1 } }],
      },
      {},
      changes,
    ),
  )
  expect(warnings).toEqual([])
  const resolved = kernelLayout(document)
  const nested = required(
    Object.values(resolved.nodes).find((n) => n.name === 'Legacy Center'),
    'Legacy Center',
  )
  expect(nested.transform[4]).toBeCloseTo(20, 5)
  expect(nested.transform[5]).toBeCloseTo(45, 5)
  const engine = new VectorEngine()
  try {
    engine.load_document(JSON.stringify(resolved))
    const width = 200,
      height = 100
    const pixels = engine.render_rgba(
      JSON.stringify({
        pageId: resolved.pages[0].id,
        width,
        height,
        view: { x: 0, y: 0, zoom: 1 },
        rasterProfile: 'figma',
      }),
    )
    const pixel = (x: number, y: number) =>
      Array.from(pixels.slice((y * width + x) * 4, (y * width + x) * 4 + 4))
    expect(pixel(30, 50)).toEqual([255, 0, 0, 255])
    expect(pixel(30, 5)).toEqual([255, 255, 255, 255])
  } finally {
    engine.free()
  }
})

test('modern stackChildAlignSelf takes precedence over legacy stackCounterAlign', () => {
  const auto = imported(
    { stackMode: 'HORIZONTAL' },
    { stackChildAlignSelf: 'AUTO', stackCounterAlign: 'CENTER' },
  )
  expect(auto.child.sizing?.alignSelf ?? null).toBeNull()
  const explicit = imported(
    { stackMode: 'HORIZONTAL' },
    { stackChildAlignSelf: 'MAX', stackCounterAlign: 'CENTER' },
  )
  expect(explicit.child.sizing?.alignSelf).toBe('end')
})

test.each([
  ['stackChildPrimaryGrow', -1],
  ['stackChildAlignSelf', 'BASELINE'],
  ['stackChildMarginLeft', 4],
  ['horizontalConstraint', 'FIXED_MIN'],
  ['verticalConstraint', 'FIXED_MAX'],
])('unsupported child %s=%s is diagnosed against its source field', (field, value) => {
  expect(() => importFig(fixture({ stackMode: 'HORIZONTAL' }, { [field]: value }))).toThrow(
    String(field),
  )
})

test('dormant layout fields do not turn ordinary or absolute nodes into flow items', () => {
  const plain = imported(
    {
      stackMode: 'NONE',
      stackPadding: 8,
      stackWrap: 'WRAP',
      stackCounterAlignContent: 'SPACE_BETWEEN',
      stackPrimarySizing: 'RESIZE_TO_FIT_WITH_IMPLICIT_SIZE',
    },
    { stackChildPrimaryGrow: 2, stackChildAlignSelf: 'BASELINE', stackChildMarginLeft: 4 },
  )
  expect(plain.frame.layout).toBeUndefined()
  expect(plain.frame.sizing).toBeUndefined()
  expect(plain.child.sizing).toBeUndefined()
  const absolute = imported(
    { stackMode: 'HORIZONTAL' },
    {
      stackPositioning: 'ABSOLUTE',
      stackChildPrimaryGrow: 2,
      stackChildAlignSelf: 'BASELINE',
      stackChildMarginLeft: 4,
    },
  )
  expect(absolute.child.sizing).toMatchObject({
    absolute: true,
    width: 'fixed',
    height: 'fixed',
    alignSelf: null,
  })
})

test('inverted bounds are not silently accepted', () => {
  expect(() =>
    importFig(
      fixture({}, { minSize: { value: { x: 100, y: 100 } }, maxSize: { value: { x: 50, y: 50 } } }),
    ),
  ).toThrow('minSize/maxSize')
})

test('wrapped stackCounterAlignContent=SPACE_BETWEEN maps to alignContent space-between and distributes wrapped rows', () => {
  const bytes = fixture(
    {
      size: { x: 100, y: 200 },
      stackMode: 'HORIZONTAL',
      stackWrap: 'WRAP',
      stackSpacing: 10,
      stackCounterSpacing: 8,
      stackCounterAlignContent: 'SPACE_BETWEEN',
    },
    { size: { x: 60, y: 30 } },
    [
      {
        guid: guid(4),
        type: 'RECTANGLE',
        name: 'Child2',
        parentIndex: { guid: guid(2), position: 'b' },
        size: { x: 60, y: 30 },
      },
    ],
  )
  const { document } = importFig(bytes)
  expect(document.schemaVersion).toBeGreaterThanOrEqual(38)
  const cards = required(
    Object.values(document.nodes).find((n) => n.name === 'Layout'),
    'Layout',
  )
  expect(cards.layout?.wrap).toBe(true)
  expect(cards.layout?.alignContent).toBe('space-between')
  expect(() => validateDocument(document)).not.toThrow()
  const solved = kernelLayout(document)
  const [a, b] = cards.children.map((id) => solved.nodes[id])
  expect(a.transform[5]).toBe(0)
  expect(b.transform[5]).toBe(170)
})

test('the actual native material export remains importable after layout preservation', () => {
  const { document } = importFig(nativeFile)
  expect(Object.keys(document.nodes).length).toBeGreaterThan(0)
  // Read-only Plugin API verification, 2026-10-09: these exact source nodes
  // reported AUTO/AUTO and HUG/HUG, with matching names, sizes and spacing.
  // https://www.figma.com/design/KawVhUXCap10WDTprxYEmu?node-id=44-3
  const frames = Object.values(document.nodes).filter((n) => n.layout)
  expect(frames).toHaveLength(5)
  for (const frame of frames) {
    expect(frame.sizing).toMatchObject({ width: 'hug', height: 'hug' })
    // The export itself records ascending child x positions in these horizontal
    // frames. Locale collation of fractional index punctuation scrambles them.
    const positions = frame.children.map((id) => document.nodes[id].transform[4])
    expect(positions).toEqual([...positions].sort((a, b) => a - b))
  }
  expect(() => validateDocument(JSON.parse(JSON.stringify(document)))).not.toThrow()
})

test('native FIG round-trip keeps stack size bounds, border layout and preserve3d-only space', () => {
  const doc = blank('Roundtrip')
  doc.schemaVersion = 38
  const frame = node('frame', 0, 0, 320, 80)
  frame.name = 'StackFrame'
  frame.layout = { ...defaultLayout(), mode: 'horizontal', padding: [8, 8, 8, 8], bordersAffectLayout: true }
  const child = node('rectangle', 8, 8, 80, 40)
  child.name = 'StackChild1'
  child.sizing = { ...defaultSizing(), minWidth: 80, maxWidth: 240, alignSelf: 'center' }
  frame.children = [child.id]
  const p3d = node('frame', 0, 200, 200, 120)
  p3d.name = 'Preserve3DOnlyFrame'
  p3d.spatial = { preserve3d: true }
  doc.nodes = { [frame.id]: frame, [child.id]: child, [p3d.id]: p3d }
  doc.pages[0].children = [frame.id, p3d.id]
  validateDocument(doc)
  const back = importFig(export_fig_json(JSON.stringify(doc))).document
  const reimportedFrame = Object.values(back.nodes).find(n => n.name === 'StackFrame')!
  const reimportedChild = Object.values(back.nodes).find(n => n.name === 'StackChild1')!
  const reimportedP3d = Object.values(back.nodes).find(n => n.name === 'Preserve3DOnlyFrame')!
  expect(reimportedFrame.layout).toMatchObject({ bordersAffectLayout: true })
  expect(reimportedChild.sizing).toMatchObject({
    minWidth: 80, minHeight: 0.01, maxWidth: 240, maxHeight: 1e7, alignSelf: 'center',
  })
  expect(reimportedP3d.spatial).toEqual({ preserve3d: true })
  expect(reimportedP3d.spatial?.perspective).toBeUndefined()
  expect(() => validateDocument(JSON.parse(JSON.stringify(back)))).not.toThrow()
})
