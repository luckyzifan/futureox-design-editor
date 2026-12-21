import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'
import { compileSchema, decodeBinarySchema } from 'kiwi-schema'
import { deflateSync, inflateSync, zipSync } from 'fflate'
import { figArchive, importFig } from './import-fig'
import { applyFigDocumentSemantics, importFigVariableNodes } from './import-fig-document'
import { blank, node, paint, stroke, uid, validateDocument } from './model'

const native = new Uint8Array(readFileSync(new URL(
  '../../../testing/fixtures/design/figma-materials-native-2026-10-08.fig', import.meta.url,
)))
const nativeCanvas = figArchive(native)['canvas.fig']
const schemaLength = new DataView(nativeCanvas.buffer, nativeCanvas.byteOffset, nativeCanvas.byteLength).getUint32(12, true)
const schemaPart = nativeCanvas.slice(16, 16 + schemaLength)
const encoder = compileSchema(decodeBinarySchema(inflateSync(schemaPart)))
const guid = (localID: number, sessionID = 1) => ({ sessionID, localID })
const PNG_1X1 = Uint8Array.from(
  atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='),
  char => char.charCodeAt(0),
)

function figBytes(changes: Record<string, unknown>[], page: Record<string, unknown> = {}, blobs: Uint8Array[] = []) {
  const message = encoder.encodeMessage({
    blobs: blobs.map(bytes => ({ bytes })),
    nodeChanges: [
      { guid: guid(1), type: 'DOCUMENT', name: 'Doc', documentColorProfile: 'SRGB' },
      { guid: guid(2), type: 'CANVAS', name: 'Page 1', parentIndex: { guid: guid(1), position: 'a' }, ...page },
      ...changes,
    ],
  })
  const parts = [schemaPart, deflateSync(message)]
  const bytes = new Uint8Array(12 + parts.reduce((sum, part) => sum + 4 + part.length, 0))
  const view = new DataView(bytes.buffer)
  bytes.set(new TextEncoder().encode('fig-kiwi'))
  view.setUint32(8, 15, true)
  let offset = 12
  for (const part of parts) {
    view.setUint32(offset, part.length, true)
    bytes.set(part, offset + 4)
    offset += part.length + 4
  }
  return bytes
}

function encodeCommandsRect(x0: number, y0: number, x1: number, y1: number): Uint8Array {
  const bytes: number[] = []
  const pushF32 = (n: number) => {
    const b = new Uint8Array(4)
    new DataView(b.buffer).setFloat32(0, n, true)
    bytes.push(...b)
  }
  bytes.push(1); pushF32(x0); pushF32(y0)
  for (const [x, y] of [[x1, y0], [x1, y1], [x0, y1]]) { bytes.push(2); pushF32(x); pushF32(y) }
  bytes.push(0)
  return Uint8Array.from(bytes)
}

function twoRegionNetwork(): Uint8Array {
  const bytes: number[] = []
  const pushU32 = (u: number) => { const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, u, true); bytes.push(...b) }
  const pushF32 = (f: number) => { const b = new Uint8Array(4); new DataView(b.buffer).setFloat32(0, f, true); bytes.push(...b) }
  const words = [6, 7, 2]
  words.forEach(pushU32)
  for (const [x, y] of [[0, 0], [20, 0], [40, 0], [40, 20], [20, 20], [0, 20]]) { pushU32(0); pushF32(x); pushF32(y) }
  for (const [a, b] of [[0, 1], [1, 4], [4, 5], [5, 0], [1, 2], [2, 3], [3, 4]]) {
    pushU32(0); pushU32(a); pushF32(0); pushF32(0); pushU32(b); pushF32(0); pushF32(0)
  }
  for (const w of [3, 1, 4, 0, 1, 2, 3]) pushU32(w)
  for (const w of [5, 1, 4, 4, 5, 6, 1]) pushU32(w)
  return Uint8Array.from(bytes)
}

test('shared text style import preserves fontSize, italic, weight, bindings, and node references (#4405)', () => {
  const bytes = figBytes([
    {
      guid: guid(101), type: 'VARIABLE_SET', name: 'Tokens', key: 'tokens',
      variableSetModes: [{ id: guid(102), name: 'Light' }],
    },
    {
      guid: guid(103), type: 'VARIABLE', name: 'Heading size', key: 'heading-size',
      variableSetID: { assetRef: { key: 'tokens' } }, variableResolvedType: 'FLOAT',
      variableDataValues: { entries: [{ modeID: guid(102), variableData: { value: { floatValue: 32 } } }] },
    },
    {
      guid: guid(104), type: 'TEXT', styleType: 'TEXT', name: 'Heading 32',
      parentIndex: { guid: guid(1), position: 'b' }, fontSize: 32,
      fontName: { family: 'Inter', style: 'Bold Italic', postscript: 'Inter-BoldItalic' },
      fillPaints: [{ type: 'SOLID', color: { r: 0, g: 0, b: 0, a: 1 } }],
      variableConsumptionMap: { entries: [{
        variableField: 'FONT_SIZE',
        variableData: { dataType: 'ALIAS', resolvedDataType: 'FLOAT', value: { alias: { assetRef: { key: 'heading-size' } } } },
      }] },
    },
    {
      guid: guid(3), type: 'TEXT', name: 'Title', parentIndex: { guid: guid(2), position: 'a' },
      size: { x: 120, y: 40 }, fontSize: 16, inheritTextStyleID: guid(104),
      textData: { characters: 'Hi' },
    },
  ])
  const { document } = importFig(bytes)
  validateDocument(document)
  const entry = Object.entries(document.designSystem!.styles).find(([, style]) => style.name === 'Heading 32')
  expect(entry).toBeDefined()
  const style = entry![1]
  expect(style.kind).toBe('text')
  expect(style.value).toMatchObject({ fontSize: 32, italic: true, weight: 700 })
  expect(style.bindings?.fontSize).toBe('1:103')
  const title = Object.values(document.nodes).find(layer => layer.name === 'Title')!
  expect(title.styleRefs?.textStyle).toBe(entry![0])
})

test('shared style opacity bindings normalize aliases and text style opacity extraction (#4405)', () => {
  const doc = blank('Shared opacity')
  doc.schemaVersion = 6
  const rect = node('rectangle', 0, 0, 40, 24)
  rect.fills = [paint('#ff0000')]
  doc.nodes = { [rect.id]: rect }
  doc.pages[0].children = [rect.id]
  const styleFillId = uid()
  const styleStrokeId = uid()
  const styleTextId = uid()
  const ids = new Map([
    ['rect', rect.id], ['styleFill', styleFillId], ['styleStroke', styleStrokeId], ['styleText', styleTextId],
  ])
  const alias = (key: string) => ({
    dataType: 'ALIAS', resolvedDataType: 'FLOAT', value: { alias: { assetRef: { key } } },
  })
  const variable = (name: string, key: string, values: Array<[number, unknown]>) => ({
    type: 'VARIABLE', name, key, variableResolvedType: 'FLOAT',
    variableSetID: { assetRef: { key: 'theme' } },
    variableDataValues: { entries: values.map(([localID, value]) => ({
      modeID: { sessionID: 9, localID }, variableData: { value },
    })) },
  })
  const records = new Map<string, Record<string, unknown>>([
    ['1:3', { type: 'VARIABLE_SET', name: 'Theme', key: 'theme', variableSetModes: [
      { name: 'Light', id: { sessionID: 9, localID: 1 } },
      { name: 'Dark', id: { sessionID: 9, localID: 2 } },
    ] }],
    ['1:4', variable('Disabled', 'disabled', [[1, { floatValue: 50 }], [2, { floatValue: 20 }]])],
    ['1:5', variable('Opacity alias', 'op', [[1, { alias: { assetRef: { key: 'disabled' } } }], [2, { alias: { assetRef: { key: 'disabled' } } }]])],
    ['1:6', variable('Solo', 'solo', [[1, { floatValue: 80 }], [2, { floatValue: 40 }]])],
    ['1:7', variable('Text opacity', 'textOp', [[1, { floatValue: 60 }], [2, { floatValue: 30 }]])],
    ['1:8', variable('Size', 'sizeVar', [[1, { floatValue: 32 }], [2, { floatValue: 28 }]])],
    ['styleFill', {
      type: 'RECTANGLE', styleType: 'FILL', name: 'Fade fill',
      fillPaints: [{ type: 'SOLID', color: { r: 1, g: 0, b: 0, a: 1 }, opacityVar: alias('op') }],
    }],
    ['styleStroke', {
      type: 'RECTANGLE', styleType: 'STROKE', name: 'Fade stroke',
      strokePaints: [{ type: 'SOLID', color: { r: 0, g: 0, b: 0, a: 1 }, opacityVar: alias('solo') }],
    }],
    ['styleText', {
      type: 'TEXT', styleType: 'TEXT', name: 'Text style', fontSize: 20,
      fontName: { family: 'Inter', style: 'Regular' },
      variableConsumptionMap: { entries: [
        { variableField: 'FONT_SIZE', variableData: alias('sizeVar') },
        { variableField: 'OPACITY', variableData: alias('textOp') },
      ] },
    }],
    ['rect', { type: 'RECTANGLE', variableConsumptionMap: { entries: [
      { variableField: 'WIDTH', variableData: alias('disabled') },
      { variableField: 'OPACITY', variableData: alias('op') },
    ] } }],
  ])
  const referenceGuid = (value: unknown) => {
    const ref = value as { sessionID?: number; localID?: number } | undefined
    return ref ? `${ref.sessionID}:${ref.localID}` : ''
  }
  const warnings: string[] = []
  applyFigDocumentSemantics(doc, records, ids, referenceGuid, {
    toPaint: () => paint('#ff0000'), effectsOf: () => [], strokesOf: () => [{ ...stroke('#000000', 1) }], fallbackName: 'Shared opacity',
  }, { add(message) { warnings.push(String(message)) } })
  importFigVariableNodes(doc, records, ids)
  const system = doc.designSystem!
  expect(system.styles[styleFillId].bindings?.['fills.0.opacity']).toBe('1:5#fig-opacity')
  expect(system.variables['1:5#fig-opacity'].values.Light).toEqual({ alias: '1:4#fig-opacity' })
  expect(system.variables['1:4#fig-opacity'].values).toEqual({ Light: 0.5, Dark: 0.2 })
  expect(system.variables['1:4'].values).toEqual({ Light: 50, Dark: 20 })
  expect(rect.bindings?.width).toBe('1:4')
  expect(rect.bindings?.opacity).toBe('1:5#fig-opacity')
  expect(system.styles[styleStrokeId].bindings?.['strokes.0.paint.opacity']).toBe('1:6')
  expect(system.variables['1:6'].values).toEqual({ Light: 0.8, Dark: 0.4 })
  const textStyle = system.styles[styleTextId]
  expect(textStyle.value).toMatchObject({ fontSize: 20 })
  expect(textStyle.bindings).toMatchObject({ fontSize: '1:8', opacity: '1:7' })
  expect(system.variables['1:7'].values).toEqual({ Light: 0.6, Dark: 0.3 })
  validateDocument(doc)
})

test('page-level variable modes import with schema version 6 (#4405)', () => {
  const bytes = figBytes([
    {
      guid: guid(101), type: 'VARIABLE_SET', name: 'Theme', key: 'theme',
      variableSetModes: [{ name: 'Light', id: guid(111) }, { name: 'Dark', id: guid(112) }],
    },
    {
      guid: guid(103), type: 'VARIABLE', name: 'Gap', key: 'gap',
      variableSetID: { assetRef: { key: 'theme' } }, variableResolvedType: 'FLOAT',
      variableDataValues: { entries: [
        { modeID: guid(111), variableData: { value: { floatValue: 8 } } },
        { modeID: guid(112), variableData: { value: { floatValue: 12 } } },
      ] },
    },
  ], {
    variableModeBySetMap: { entries: [
      { variableSetID: { assetRef: { key: 'theme' } }, variableModeID: guid(112) },
    ] },
  })
  const { document } = importFig(bytes)
  expect(document.pages[0].variableModes).toEqual({ theme: 'Dark' })
  expect(document.schemaVersion).toBeGreaterThanOrEqual(6)
  validateDocument(document)
})

test('rich-text range variable bindings use scalar indices for emoji text (#4405)', () => {
  const bytes = figBytes([
    {
      guid: guid(101), type: 'VARIABLE_SET', name: 'Theme', key: 'theme',
      variableSetModes: [{ name: 'Light', id: guid(111) }],
    },
    {
      guid: guid(103), type: 'VARIABLE', name: 'Accent', key: 'accent',
      variableSetID: { assetRef: { key: 'theme' } }, variableResolvedType: 'COLOR',
      variableDataValues: { entries: [{ modeID: guid(111), variableData: { value: { colorValue: { r: 0, g: 0, b: 1, a: 1 } } } }] },
    },
    {
      guid: guid(3), type: 'TEXT', name: 'Emoji', parentIndex: { guid: guid(2), position: 'a' },
      size: { x: 60, y: 20 }, fontSize: 16,
      textData: {
        characters: '😀A',
        characterStyleIDs: [0, 1],
        styleOverrideTable: [{
          styleID: 1,
          fillPaints: [{
            type: 'SOLID', visible: true, color: { r: 0, g: 0, b: 1, a: 1 },
            colorVar: { dataType: 'ALIAS', resolvedDataType: 'COLOR', value: { alias: { guid: guid(103) } } },
          }],
        }],
      },
    },
  ])
  const { document } = importFig(bytes)
  validateDocument(document)
  const layer = Object.values(document.nodes).find(item => item.name === 'Emoji')!
  expect(layer.textRuns?.[0]).toMatchObject({ start: 2, end: 3 })
  expect(layer.bindings?.['textRuns.0.color']).toBe('1:103')
})

test('stale image crop transforms are ignored when switching back to FILL/FIT (#4405)', () => {
  const image = (name: string, extra: Record<string, unknown>, position: string) => ({
    guid: guid(name === 'Fill' ? 11 : name === 'Fit' ? 12 : name === 'Stretch' ? 13 : 14),
    type: 'RECTANGLE', name, parentIndex: { guid: guid(2), position },
    size: { x: 40, y: 20 },
    fillPaints: [{
      type: 'IMAGE', visible: true, opacity: 1, image: { hash: [0xaa, 0xbb] },
      transform: { m00: 2, m01: 0, m02: 0, m10: 0, m11: 2, m12: 0 }, ...extra,
    }],
  })
  const bytes = figBytes([
    image('Fill', { imageScaleMode: 'FILL' }, 'a'),
    image('Fit', { imageScaleMode: 'FIT' }, 'b'),
    image('Stretch', { imageScaleMode: 'STRETCH' }, 'c'),
    image('FillRotated', { imageScaleMode: 'FILL', rotation: 90 }, 'd'),
  ])
  const { document } = importFig(zipSync({ 'canvas.fig': bytes, 'images/aabb': PNG_1X1 }))
  validateDocument(document)
  const byName = (name: string) => Object.values(document.nodes).find(layer => layer.name === name)!
  expect(byName('Fill').fills[0]).toMatchObject({ fit: 'cover' })
  expect(byName('Fill').fills[0].transform).toBeUndefined()
  expect(byName('Fit').fills[0]).toMatchObject({ fit: 'contain' })
  expect(byName('Fit').fills[0].transform).toBeUndefined()
  expect(byName('Stretch').fills[0]).toMatchObject({ fit: 'stretch' })
  expect(byName('Stretch').fills[0].transform?.map(value => value === 0 ? 0 : value)).toEqual([0.5, 0, 0, 0.5, 0, 0])
  expect(byName('FillRotated').fills[0].transform).toBeDefined()
})

test('shared fill style inheritance conflicts in mixed vector regions degrade with warning and receipt (#4404)', () => {
  const bytes = figBytes([{
    guid: guid(3), type: 'VECTOR', name: 'MixedShared', parentIndex: { guid: guid(2), position: 'a' },
    size: { x: 40, y: 20 },
    fillPaints: [{ type: 'SOLID', color: { r: 1, g: 0, b: 0, a: 1 } }],
    fillGeometry: [
      { windingRule: 'NONZERO', commandsBlob: 1, styleID: 1 },
      { windingRule: 'NONZERO', commandsBlob: 2, styleID: 2 },
    ],
    vectorData: {
      vectorNetworkBlob: 0, normalizedSize: { x: 40, y: 20 },
      styleOverrideTable: [
        { styleID: 1, fillPaints: [{ type: 'SOLID', color: { r: 1, g: 0, b: 0, a: 1 } }] },
        {
          styleID: 2, inheritFillStyleID: { sessionID: 9, localID: 9 },
          fillPaints: [{ type: 'SOLID', color: { r: 0, g: 0, b: 1, a: 1 } }],
        },
      ],
    },
  }], {}, [twoRegionNetwork(), encodeCommandsRect(0, 0, 20, 20), encodeCommandsRect(20, 0, 40, 20)])
  const { document, warnings } = importFig(bytes)
  validateDocument(document)
  const layer = Object.values(document.nodes).find(item => item.name === 'MixedShared')!
  expect(layer.kind).toBe('group')
  expect(layer.children).toHaveLength(2)
  expect(warnings.some(warning => warning.includes('inheritFillStyleID') && warning.includes('混合填充'))).toBe(true)
  const metadata = document.designSystem?.sketchContainers?.nodeMetadata as Record<string, { bindings?: Record<string, string> }>
  expect(metadata[layer.id]?.bindings?.figUntranslated).toContain('inheritFillStyleID')
})
