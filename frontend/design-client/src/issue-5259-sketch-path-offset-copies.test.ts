import { unzipSync, strFromU8 } from 'fflate'
import { afterEach, expect, test } from 'vitest'
import { componentFixture } from './component-fixtures'
import { parseDocumentJson } from './document-compact-json'
import { editablePointNetwork } from './editable-network'
import { Editor } from './engine'
import { export_sketch_json, import_sketch_json } from './generated/design-kernel/design_kernel'
import { interfacePreference } from './interface-preference'
import { prepareDocumentForEditing } from './kernel/picking'
import { blank, node, paint, stroke, validateDocument, type DesignDocument, type DesignNode } from './model'
import { changeCurveModes } from './pen-geometry'
import {
  canOpenSelectionPath, canRemoveSketchScissorsSegment, canReverseSelectionPath,
  deleteSketchInteriorAnchor, insertSketchSegmentMidpoint, openSelectionPath,
  removeSketchScissorsSegment, reverseSelectionPath,
} from './sketch-path-commands'
import { canRotateCopies, rotateCopiesTarget } from './sketch-rotate-copies'
import { splitEdge } from './vector'
import {
  editablePointCorner, pointNetworkPatch, setEditablePointCorner,
} from './vector-point-corners'
import { computeRotateCopyPreviewOutlines } from './vector-editing-depth'

const editors: Editor[] = []
afterEach(() => {
  editors.splice(0).forEach(editor => editor.dispose())
  interfacePreference.reset()
})

function squareNetwork(prefix = '') {
  const id = (name: string) => `${prefix}${name}`
  return {
    fillRule: 'evenodd' as const,
    vertices: [
      { id: id('a'), x: 0, y: 0 }, { id: id('b'), x: 100, y: 0 },
      { id: id('c'), x: 100, y: 100 }, { id: id('d'), x: 0, y: 100 },
    ],
    edges: [
      { id: id('ab'), from: id('a'), to: id('b') },
      { id: id('bc'), from: id('b'), to: id('c') },
      { id: id('cd'), from: id('c'), to: id('d') },
      { id: id('da'), from: id('d'), to: id('a') },
    ],
  }
}

function squareDocument(): { doc: DesignDocument; shape: DesignNode } {
  const doc = blank('issue 5259')
  doc.schemaVersion = 19
  const shape = node('vector', 20, 20, 100, 100)
  shape.fills = [paint('#0d99ff')]
  shape.strokes = [stroke('#111827', 2)]
  shape.network = squareNetwork()
  doc.nodes[shape.id] = shape
  doc.pages[0].children = [shape.id]
  return { doc, shape }
}

function makeEditor(doc: DesignDocument): Editor {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

function addCorner(editor: Editor, id: string, vertexId: string, radius: number) {
  const layer = editor.state.doc.nodes[id]
  const network = editablePointNetwork(layer, true)
  const corner = editablePointCorner(layer, network, vertexId)!
  editor.update([id], target => setEditablePointCorner(target, corner, radius), 'corner radius')
}

function exportedPageLayers(doc: DesignDocument): any[] {
  const files = unzipSync(new Uint8Array(export_sketch_json(JSON.stringify(doc))))
  const pageName = Object.keys(files).find(name => name.startsWith('pages/'))!
  const page = JSON.parse(strFromU8(files[pageName]))
  return page.layers
}

test('#5259 per-point corners keep all Sketch path commands and survive point-mode edits', () => {
  const { doc, shape } = squareDocument()
  const editor = makeEditor(doc)
  editor.select([shape.id])
  editor.set({ tool: 'vector' })
  addCorner(editor, shape.id, 'a', 16)
  let current = editor.state.doc.nodes[shape.id]
  expect(current.network).toBeUndefined()
  expect(current.vectorGeometry?.cornerSource?.radii).toEqual([16, 0, 0, 0])
  expect(canOpenSelectionPath(editor)).toBe(true)
  expect(canReverseSelectionPath(editor)).toBe(true)
  expect(canRemoveSketchScissorsSegment(editor, current)).toBe(true)

  const network = editablePointNetwork(current, true)
  expect(changeCurveModes(network, ['b'], 'mirrored')).toBe(true)
  const patch = pointNetworkPatch(current, network)
  expect(patch.network).toBeUndefined()
  expect(patch.vectorGeometry?.cornerSource?.radii).toEqual([16, 0, 0, 0])
  expect(patch.vectorGeometry?.cornerSource?.network.edges.some(edge => Boolean(edge.c1 || edge.c2))).toBe(true)

  editor.set({ editingVertex: 'b', editingVertices: ['b'] })
  expect(deleteSketchInteriorAnchor(editor)).toBe(true)
  current = editor.state.doc.nodes[shape.id]
  expect(current.vectorGeometry?.cornerSource?.radii).toEqual([16, 0, 0])
  editor.undo()
  current = editor.state.doc.nodes[shape.id]
  const edgeId = editablePointNetwork(current, true).edges[1].id
  expect(insertSketchSegmentMidpoint(editor, current, edgeId)).toBe(true)
  current = editor.state.doc.nodes[shape.id]
  expect(editablePointNetwork(current, true).vertices).toHaveLength(5)
  expect(current.vectorGeometry?.cornerSource?.radii).toContain(16)
  editor.undo()
  expect(reverseSelectionPath(editor)).toBe(true)
  expect(editor.state.doc.nodes[shape.id].vectorGeometry?.cornerSource?.radii).toContain(16)
})

test('#5259 Sketch export/import preserves four-point cornerRadius and mixed curveMode as editable cornerSource', () => {
  const { doc, shape } = squareDocument()
  shape.network!.curveModes = {
    a: 'straight', b: 'mirrored', c: 'asymmetric', d: 'independent',
  }
  const editor = makeEditor(doc)
  editor.select([shape.id])
  addCorner(editor, shape.id, 'a', 16)
  addCorner(editor, shape.id, 'c', 4)
  const authored = editor.state.doc
  const layers = exportedPageLayers(authored)
  const points = layers[0].points as Array<Record<string, unknown>>
  expect(points).toHaveLength(4)
  expect(points.map(point => point.cornerRadius)).toEqual([16, 0, 4, 0])
  expect(points.map(point => point.curveMode)).toEqual([1, 2, 3, 4])

  const report = parseDocumentJson(import_sketch_json(export_sketch_json(JSON.stringify(authored)))) as {
    document: DesignDocument
  }
  const reopened = validateDocument(report.document)
  const node = Object.values(reopened.nodes).find(item => item.kind === 'vector')!
  const source = node.vectorGeometry?.cornerSource
  expect(source).toBeDefined()
  expect(source!.network.vertices).toHaveLength(4)
  expect(source!.radii).toEqual([16, 0, 4, 0])
  expect(source!.network.curveModes).toMatchObject({
    v0: 'straight', v1: 'mirrored', v2: 'asymmetric', v3: 'independent',
  })

  const curved = squareDocument()
  const curvedEditor = makeEditor(curved.doc)
  curvedEditor.select([curved.shape.id])
  addCorner(curvedEditor, curved.shape.id, 'a', 16)
  const current = curvedEditor.state.doc.nodes[curved.shape.id]
  const network = editablePointNetwork(current, true)
  expect(changeCurveModes(network, ['b'], 'mirrored')).toBe(true)
  curvedEditor.update([curved.shape.id], target => Object.assign(target, pointNetworkPatch(target, network)), 'mode')
  const curvedPoints = exportedPageLayers(curvedEditor.state.doc)[0].points as Array<Record<string, unknown>>
  expect(curvedPoints).toHaveLength(4)
  expect(curvedPoints[0].cornerRadius).toBe(16)
  expect(curvedPoints[1].curveMode).toBe(2)
  expect(curvedPoints[1].hasCurveFrom).toBe(true)
  const curvedReport = parseDocumentJson(
    import_sketch_json(export_sketch_json(JSON.stringify(curvedEditor.state.doc))),
  ) as { document: DesignDocument }
  const curvedNode = Object.values(curvedReport.document.nodes).find(item => item.kind === 'vector')!
  const curvedSource = curvedNode.vectorGeometry?.cornerSource
  expect(curvedSource?.network.vertices).toHaveLength(4)
  expect(curvedSource?.radii).toEqual([16, 0, 0, 0])
  expect(curvedSource?.network.edges.some(edge => Boolean(edge.c1 || edge.c2))).toBe(true)
  expect(curvedSource?.network.curveModes?.v1).toBe('mirrored')
})

test('#5259 splitEdge and Open Path preserve contour order and Bezier handles through Sketch export', () => {
  const g = {
    fillRule: 'evenodd' as const,
    vertices: [
      { id: 'a', x: 0, y: 0 }, { id: 'b', x: 100, y: 0 },
      { id: 'c', x: 100, y: 100 }, { id: 'd', x: 0, y: 100 },
    ],
    edges: [
      { id: 'ab', from: 'a', to: 'b', c1: { x: 20, y: 0 }, c2: { x: 80, y: 0 } },
      { id: 'bc', from: 'b', to: 'c' }, { id: 'cd', from: 'c', to: 'd' }, { id: 'da', from: 'd', to: 'a' },
    ],
  }
  splitEdge(g, 'ab', 0.5)
  expect(g.vertices.map(vertex => vertex.id).slice(0, 3)).toEqual(['a', expect.any(String), 'b'])
  expect(g.edges.slice(0, 2).map(edge => [edge.from, edge.to])).toEqual([
    ['a', g.vertices[1].id], [g.vertices[1].id, 'b'],
  ])
  expect(g.edges[0].c1).toEqual({ x: 10, y: 0 })
  expect(g.edges[1].c2).toEqual({ x: 90, y: 0 })

  const doc = blank('open path')
  doc.schemaVersion = 19
  const path = node('vector', 10, 10, 100, 100)
  path.network = {
    fillRule: 'evenodd',
    vertices: [
      { id: 'a', x: 0, y: 0 }, { id: 'b', x: 100, y: 0 },
      { id: 'c', x: 100, y: 100 }, { id: 'd', x: 0, y: 100 },
    ],
    // Non-sequential cycle edges from the same contour.
    edges: [
      { id: 'ac', from: 'a', to: 'c', c1: { x: 20, y: 10 }, c2: { x: 80, y: 90 } },
      { id: 'cd', from: 'c', to: 'd' },
      { id: 'db', from: 'd', to: 'b', c1: { x: 20, y: 80 }, c2: { x: 80, y: 20 } },
      { id: 'ba', from: 'b', to: 'a' },
    ],
  }
  doc.nodes[path.id] = path
  doc.pages[0].children = [path.id]
  const editor = makeEditor(doc)
  editor.select([path.id])
  expect(openSelectionPath(editor)).toBe(true)
  const opened = editor.state.doc.nodes[path.id]
  expect(opened.network?.vertices).toHaveLength(4)
  expect(opened.network?.edges).toHaveLength(3)
  expect(opened.network?.edges.every((edge, index) =>
    edge.from === opened.network!.vertices[index].id && edge.to === opened.network!.vertices[index + 1].id)).toBe(true)
  const layer = exportedPageLayers(editor.state.doc)[0]
  expect(layer.isClosed).toBe(false)
  const points = layer.points as Array<{ hasCurveFrom: boolean; hasCurveTo: boolean }>
  expect(points.some(point => point.hasCurveFrom || point.hasCurveTo)).toBe(true)
  expect(() => import_sketch_json(export_sketch_json(JSON.stringify(editor.state.doc)))).not.toThrow()
})

test('#5259 Shift-click midpoint insertion works on basic and rounded shapes', () => {
  const doc = blank('basic shapes')
  doc.schemaVersion = 19
  const rect = node('rectangle', 10, 10, 100, 80)
  const rounded = node('rectangle', 200, 10, 100, 80)
  rounded.radii = [12, 12, 12, 12]
  doc.nodes[rect.id] = rect
  doc.nodes[rounded.id] = rounded
  doc.pages[0].children = [rect.id, rounded.id]
  const editor = makeEditor(doc)
  editor.select([rect.id])
  editor.set({ tool: 'vector' })
  const rectEdge = editablePointNetwork(rect, true).edges[0].id
  expect(insertSketchSegmentMidpoint(editor, editor.state.doc.nodes[rect.id], rectEdge)).toBe(true)
  const converted = editor.state.doc.nodes[rect.id]
  expect(converted.kind).toBe('vector')
  expect(converted.network?.vertices).toHaveLength(5)
  expect(converted.network?.edges).toHaveLength(5)

  editor.select([rounded.id])
  const roundedEdge = editablePointNetwork(rounded, true).edges[0].id
  expect(insertSketchSegmentMidpoint(editor, editor.state.doc.nodes[rounded.id], roundedEdge)).toBe(true)
  expect(editor.state.doc.nodes[rounded.id].network?.vertices.length).toBeGreaterThan(4)
})

test('#5259 offset path bakes horizontal/vertical line arrows without zero-extent validation failure', () => {
  for (const [width, height] of [[120, 0], [0, 120]] as const) {
    const doc = blank('offset axis')
    doc.schemaVersion = 19
    const line = node('line', 20, 20, width, height)
    line.strokes = [{ ...stroke('#111827', 4), endMarker: 'arrow' }]
    doc.nodes[line.id] = line
    doc.pages[0].children = [line.id]
    const editor = makeEditor(doc)
    editor.select([line.id])
    expect(editor.bakePathOffset(line.id, 12, false)).toBe(true)
    const baked = editor.state.doc.nodes[line.id]
    expect(baked.kind).toBe('vector')
    expect(baked.pathOffset).toBeUndefined()
    expect(baked.width).toBeGreaterThan(0)
    expect(baked.height).toBeGreaterThan(0)
    expect(baked.vectorGeometry).toBeDefined()
    expect(() => validateDocument(editor.state.doc)).not.toThrow()
    expect(() => import_sketch_json(export_sketch_json(JSON.stringify(editor.state.doc)))).not.toThrow()
  }
})

test('#5259 scissors opens base shapes, filled vectors, and open paths without zero-gap duplicates', () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
  const doc = blank('scissors')
  doc.schemaVersion = 19
  const rect = node('rectangle', 0, 0, 100, 80)
  const filled = node('vector', 120, 0, 100, 100)
  filled.fills = [paint('#ef4444')]
  filled.network = squareNetwork('f')
  filled.network.filledFaces = [['fab', 'fbc', 'fcd', 'fda']]
  const open = node('vector', 240, 0, 100, 100)
  open.network = {
    fillRule: 'evenodd',
    vertices: [
      { id: 'a', x: 0, y: 0 }, { id: 'b', x: 50, y: 0 },
      { id: 'c', x: 100, y: 50 }, { id: 'd', x: 100, y: 100 },
    ],
    edges: [
      { id: 'ab', from: 'a', to: 'b', c1: { x: 10, y: 0 }, c2: { x: 40, y: 0 } },
      { id: 'bc', from: 'b', to: 'c' },
      { id: 'cd', from: 'c', to: 'd', c1: { x: 100, y: 60 }, c2: { x: 100, y: 90 } },
    ],
  }
  doc.nodes = { [rect.id]: rect, [filled.id]: filled, [open.id]: open }
  doc.pages[0].children = [rect.id, filled.id, open.id]
  const editor = makeEditor(doc)

  editor.select([rect.id])
  const rectEdge = editablePointNetwork(rect, true).edges[0].id
  const rectNode = editor.state.doc.nodes[rect.id]
  expect(canRemoveSketchScissorsSegment(editor, rectNode)).toBe(true)
  expect(removeSketchScissorsSegment(editor, rectNode, rectEdge, 'Path')).toBe(true)
  const cutRect = editor.state.doc.nodes[rect.id]
  expect(cutRect.kind).toBe('vector')
  expect(cutRect.network?.vertices).toHaveLength(4)
  expect(cutRect.network?.edges).toHaveLength(3)
  expect(new Set(cutRect.network!.vertices.map(vertex => `${vertex.x},${vertex.y}`)).size).toBe(4)

  editor.select([filled.id])
  const filledNode = editor.state.doc.nodes[filled.id]
  expect(canRemoveSketchScissorsSegment(editor, filledNode)).toBe(true)
  expect(removeSketchScissorsSegment(editor, filledNode, 'fab', 'Path')).toBe(true)
  const cutFilled = editor.state.doc.nodes[filled.id]
  expect(cutFilled.network?.vertices).toHaveLength(4)
  expect(cutFilled.network?.edges).toHaveLength(3)
  expect(cutFilled.network?.filledFaces).toBeUndefined()

  editor.select([open.id])
  const openNode = editor.state.doc.nodes[open.id]
  expect(canRemoveSketchScissorsSegment(editor, openNode)).toBe(true)
  expect(removeSketchScissorsSegment(editor, openNode, 'bc', 'Path')).toBe(true)
  const cutOpen = editor.state.doc.nodes[open.id]
  expect(cutOpen.network?.edges.map(edge => edge.id)).toEqual(['ab', 'cd'])
  expect(new Set(cutOpen.network!.vertices.map(vertex => `${vertex.x},${vertex.y}`)).size)
    .toBe(cutOpen.network!.vertices.length)
  expect(cutOpen.network?.edges.find(edge => edge.id === 'ab')?.c1).toEqual({ x: 10, y: 0 })
  expect(() => validateDocument(editor.state.doc)).not.toThrow()
  const report = parseDocumentJson(import_sketch_json(export_sketch_json(JSON.stringify(editor.state.doc)))) as {
    document: DesignDocument
  }
  expect(report.document.nodes[rect.id]).toBeDefined()
})

test('#5259 scissors blocks instance descendants and rotate copies rejects sections', () => {
  interfacePreference.set({ uiMode: 'sketch' })
  const fixture = componentFixture()
  const doc = fixture.doc
  const section = node('section', 200, 0, 400, 300)
  doc.nodes[section.id] = section
  doc.pages[0].children.push(section.id)
  const rotated = node('group', 0, 0, 10, 10)
  const leaf = node('rectangle', 20, 30, 80, 40)
  rotated.children = [leaf.id]
  doc.nodes[rotated.id] = rotated
  doc.nodes[leaf.id] = leaf
  doc.pages[0].children.push(rotated.id)
  const editor = makeEditor(doc)
  const prepared = prepareDocumentForEditing(editor.state.doc)
  const descendant = Object.values(prepared.nodes).find(node => node.instanceOrigin?.owner === fixture.ids.a)!
  expect(descendant).toBeDefined()
  editor.select([descendant.id])
  const liveDescendant = editor.state.doc.nodes[descendant.id] ?? descendant
  expect(canRemoveSketchScissorsSegment(editor, liveDescendant)).toBe(false)
  expect(removeSketchScissorsSegment(editor, liveDescendant, 'ab', 'Path')).toBe(false)

  editor.select([section.id])
  expect(canRotateCopies(editor)).toBe(false)
  expect(rotateCopiesTarget(editor)).toBeNull()

  editor.select([rotated.id])
  const target = rotateCopiesTarget(editor)!
  const outlines = computeRotateCopyPreviewOutlines(target, 1, target.center)
  const xs = outlines[0].polygons[0].map(point => point.x)
  expect(Math.min(...xs)).toBeCloseTo(20, 6)
  expect(Math.max(...xs)).toBeCloseTo(100, 6)
})
