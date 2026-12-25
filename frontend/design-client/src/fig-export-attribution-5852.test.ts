import { expect, test, vi } from 'vitest'
import { emptySystem } from './design-system'
import { parseFigExportAffectedLayers, type FigExportAffectedLayer } from './fig-export-attribution'
import { locateFigExportAffectedLayer } from './FigExportReview'
import { dispatchEditorCommand } from './editor-commands'
import type { Editor } from './engine'

vi.mock('./editor-commands', () => ({ dispatchEditorCommand: vi.fn(async () => undefined) }))
import { export_fig_relaxed_report_json, export_fig_report_json, export_sketch_report_json } from './generated/design-kernel/design_kernel'
import { blank, node, paint, validateDocument } from './model'

function square(id: string, x: number, y: number, size: number) {
  const corners = [[0, 0], [size, 0], [size, size], [0, size]]
  return {
    id, name: id, kind: 'vector', width: size, height: size, transform: [1, 0, 0, 1, x, y],
    network: {
      fillRule: 'nonzero',
      vertices: corners.map(([x, y], i) => ({ id: `p${i}`, x, y })),
      edges: corners.map((_, i) => ({ id: `e${i}`, from: `p${i}`, to: `p${(i + 1) % 4}` })),
    },
  }
}

test('#5852 strict FIG report attributes affected layer id/name and concrete property', () => {
  const doc = {
    schemaVersion: 19, id: 'document', name: 'Attribution report',
    pages: [{ id: 'page-buttons', name: 'Buttons', background: '#ffffff', children: ['compound'] }],
    nodes: {
      compound: {
        id: 'compound', name: 'Save badge', kind: 'vector', width: 56, height: 56,
        booleanOperation: 'compoundEvenodd', fills: [{ kind: 'solid', color: '#1133aa' }], children: ['outer'],
      },
      outer: square('outer', 2, 2, 40),
    },
  }
  const [bytes, omitted, notes, affected] = export_fig_report_json(JSON.stringify(doc)) as [
    Uint8Array, string[], string[], FigExportAffectedLayer[],
  ]
  expect(bytes.length).toBeGreaterThan(0)
  expect(omitted).toEqual([])
  expect(notes).toContain('compound-evenodd-exported-as-xor-in-fig')
  expect(notes.every(note => /^[a-z-]+$/.test(note))).toBe(true)
  expect(affected).toContainEqual({
    pageId: 'page-buttons', pageName: 'Buttons', nodeId: 'compound', nodeName: 'Save badge',
    property: 'booleanOperation', noteCode: 'compound-evenodd-exported-as-xor-in-fig',
  })
})

test('#5852 relaxed FIG report attributes discarded property changes without changing anonymous codes', () => {
  const doc = blank('Relaxed attribution')
  doc.schemaVersion = 43
  const layer = node('rectangle', 0, 0, 80, 80)
  layer.name = 'Gradient card'
  layer.fills = [{
    ...paint('#ff0000', 'linear'),
    colorInterpolation: 'rgb',
    stops: [{ offset: 0, color: '#ff0000' }, { offset: 1, color: '#0000ff' }],
  }]
  doc.nodes = { [layer.id]: layer }
  doc.pages[0].children = [layer.id]
  doc.pages[0].name = 'Components'
  validateDocument(doc)
  expect(() => export_fig_report_json(JSON.stringify(doc))).toThrow(/gradient interpolation/)
  const [bytes, omitted, notes, discarded, affected] = export_fig_relaxed_report_json(JSON.stringify(doc)) as [
    Uint8Array, string[], string[], string[], FigExportAffectedLayer[],
  ]
  expect(bytes.length).toBeGreaterThan(0)
  expect(omitted).toEqual([])
  expect(notes).toEqual([])
  expect(discarded).toContain('discarded-sketch-gradient-interpolation')
  expect(affected).toContainEqual({
    pageId: doc.pages[0].id, pageName: 'Components', nodeId: layer.id, nodeName: 'Gradient card',
    property: 'fills', noteCode: 'discarded-sketch-gradient-interpolation',
  })
})

test('#5852 document-level fidelity notes carry concrete resource property paths', () => {
  const doc = blank('Collections attribution')
  doc.schemaVersion = 43
  const swatch = node('rectangle')
  swatch.name = 'Brand swatch'
  doc.nodes = { [swatch.id]: swatch }
  doc.pages[0].children = [swatch.id]
  const system = doc.designSystem = emptySystem()
  system.collections.base = { name: 'Base', modes: ['Light', 'Dark'], defaultMode: 'Light' }
  system.collections.child = {
    name: 'Child', modes: ['Light', 'Dark'], defaultMode: 'Light', extendsCollectionId: 'base',
    overrides: { baseColor: { Dark: '#ff0000' } },
  }
  system.activeModes = { base: 'Light', child: 'Light' }
  system.variables.baseColor = {
    name: 'Base color', collection: 'base', kind: 'color',
    values: { Light: '#000000', Dark: '#111111' },
  }
  validateDocument(doc)
  const [, , notes, affected] = export_fig_report_json(JSON.stringify(doc)) as [
    Uint8Array, string[], string[], FigExportAffectedLayer[],
  ]
  expect(notes).toContain('extended-variable-collection-not-expressible-in-fig')
  expect(notes).toContain('variable-collection-overrides-not-expressible-in-fig')
  expect(affected).toContainEqual({
    pageId: '', pageName: '', nodeId: '', nodeName: '',
    property: 'designSystem.collections', noteCode: 'extended-variable-collection-not-expressible-in-fig',
  })
  expect(affected).toContainEqual({
    pageId: '', pageName: '', nodeId: '', nodeName: '',
    property: 'designSystem.collections', noteCode: 'variable-collection-overrides-not-expressible-in-fig',
  })
})



test('#5852 Sketch report carries bounded layer attribution alongside anonymous notices', () => {
  const doc = blank('Sketch attribution')
  doc.schemaVersion = 43
  const layer = node('rectangle', 0, 0, 60, 60)
  layer.name = 'Diamond card'
  layer.fills = [{
    ...paint('#112233'),
    kind: 'diamond',
    stops: [{ offset: 0, color: '#00ff00' }, { offset: 1, color: '#0000ff' }],
  }]
  doc.nodes = { [layer.id]: layer }
  doc.pages[0].children = [layer.id]
  doc.pages[0].name = 'Sketch page'
  validateDocument(doc)
  const [bytes, notices, affected] = export_sketch_report_json(JSON.stringify(doc)) as [
    Uint8Array, string[], FigExportAffectedLayer[],
  ]
  expect(bytes.length).toBeGreaterThan(0)
  expect(notices).toContain('Sketch: fill-diamond->radial')
  expect(affected).toContainEqual({
    pageId: doc.pages[0].id, pageName: 'Sketch page', nodeId: layer.id, nodeName: 'Diamond card',
    property: 'fills', noteCode: 'fill-diamond->radial',
  })
})

test('#5852 affected names are bounded by UTF-16 length and controls are sanitized', () => {
  const doc = blank('Bounded attribution')
  doc.schemaVersion = 43
  const layer = node('rectangle', 0, 0, 80, 80)
  layer.name = '😀'.repeat(600) + '\n' + 'x'.repeat(20)
  layer.fills = [{
    ...paint('#ff0000', 'linear'),
    colorInterpolation: 'rgb',
    stops: [{ offset: 0, color: '#ff0000' }, { offset: 1, color: '#0000ff' }],
  }]
  doc.nodes = { [layer.id]: layer }
  doc.pages[0].children = [layer.id]
  validateDocument(doc)
  const [, , , , affected] = export_fig_relaxed_report_json(JSON.stringify(doc)) as [
    Uint8Array, string[], string[], string[], FigExportAffectedLayer[],
  ]
  const entry = affected.find(item => item.nodeId === layer.id && item.noteCode === 'discarded-sketch-gradient-interpolation')
  expect(entry).toBeDefined()
  expect(entry?.nodeName.length).toBeLessThanOrEqual(1024)
  expect(entry?.nodeName).toBe('😀'.repeat(512))
})


test('#5852 local affected list validation is bounded and fails closed', () => {
  const valid: FigExportAffectedLayer = {
    pageId: 'p', pageName: 'Page', nodeId: 'n', nodeName: 'Layer', property: 'fills', noteCode: 'compound-evenodd-exported-as-xor-in-fig',
  }
  expect(parseFigExportAffectedLayers([valid])).toEqual([valid])
  expect(() => parseFigExportAffectedLayers(null)).toThrow('FIG 导出兼容报告无效')
  expect(() => parseFigExportAffectedLayers([{ ...valid, nodeName: 42 }])).toThrow('FIG 导出兼容报告无效')
  expect(() => parseFigExportAffectedLayers([{ ...valid, noteCode: 'raw message' }])).toThrow('FIG 导出兼容报告无效')
  expect(() => parseFigExportAffectedLayers([{ ...valid, property: '' }])).toThrow('FIG 导出兼容报告无效')
  expect(() => parseFigExportAffectedLayers(Array.from({ length: 257 }, () => valid))).toThrow('FIG 导出兼容报告无效')
})


test('#5852 FigExportReview locate jumps across pages and selects the affected layer', () => {
  const state = { page: 'other', doc: { pages: [{ id: 'p' }], nodes: { n: { id: 'n', name: 'Layer' } } } }
  const switchPage = vi.fn((page: string) => { state.page = page; return true })
  const select = vi.fn()
  const editor = { state: { get page() { return state.page }, get doc() { return state.doc } }, switchPage, select } as unknown as Editor
  expect(locateFigExportAffectedLayer(editor, {
    pageId: 'p', pageName: 'Page', nodeId: 'n', nodeName: 'Layer', property: 'fills', noteCode: 'compound-evenodd-exported-as-xor-in-fig',
  })).toBe(true)
  expect(switchPage).toHaveBeenCalledWith('p')
  expect(select).toHaveBeenCalledWith(['n'])
  expect(dispatchEditorCommand).toHaveBeenCalledWith(editor, 'center-selection')
  expect(locateFigExportAffectedLayer(editor, {
    pageId: 'p', pageName: 'Page', nodeId: '', nodeName: '', property: 'designSystem.collections', noteCode: 'extended-variable-collection-not-expressible-in-fig',
  })).toBe(false)
})
