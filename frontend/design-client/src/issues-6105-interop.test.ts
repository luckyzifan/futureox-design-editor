import { expect, test } from 'vitest'
import {
  blank, defaultLayout, defaultSizing, defaultTextStyle, node, paint, stroke, validateDocument,
  type DesignDocument, type DesignNode,
} from './model'
import { importFig } from './import-fig'
import { parseDocumentJson } from './document-compact-json'
import {
  export_fig_report_json, export_sketch_baked_report_json, export_sketch_report_json,
  fig_stroke_caps_json, import_sketch_json,
} from './generated/design-kernel/design_kernel'

function figRoundtrip(doc: DesignDocument) {
  const [bytes,, notes] = export_fig_report_json(JSON.stringify(doc)) as [Uint8Array, string[], string[]]
  const imported = importFig(bytes)
  validateDocument(imported.document)
  return { document: imported.document, notes, warnings: imported.warnings }
}

test('#6105 FIG roundtrip retains extrusion, pathOffset, relative sizing, baselineOffset and reverse flow stacking', () => {
  const doc = blank('Issue 6105')
  doc.schemaVersion = 43
  const stack = node('frame', 0, 0, 200, 80)
  stack.name = 'Stack'
  stack.layout = { ...defaultLayout(), mode: 'horizontal', gap: 0, padding: [0, 0, 0, 0], reverseFlow: true, stackingOrder: 'last-on-top' }
  const a = node('rectangle', 0, 0, 20, 20); a.name = 'A'
  const b = node('rectangle', 20, 0, 20, 20); b.name = 'B'
  stack.children = [a.id, b.id]
  const rel = node('frame', 0, 100, 200, 100)
  rel.name = 'Rel'
  rel.layout = { ...defaultLayout(), mode: 'horizontal', gap: 0, padding: [0, 0, 0, 0] }
  const child = node('rectangle', 0, 0, 20, 20)
  child.name = 'RelChild'
  child.sizing = { ...defaultSizing(), width: 'relative', widthRatio: 0.5, height: 'relative', heightRatio: 0.4 }
  rel.children = [child.id]
  const card = node('rectangle', 0, 220, 80, 60)
  card.name = 'Extruded'; card.fills = [paint('#3b82f6')]
  card.spatial = { pose: { rotateX: 10, rotateY: 20, rotateZ: 0, depth: 5, origin: [0.5, 0.5], backfaceVisible: true, visible: true, extrusion: { depth: 12, color: '#ff0000', lighting: 0.5 } } }
  const vec = node('vector', 100, 220, 80, 40)
  vec.name = 'Offset'; vec.pathOffset = 8; vec.fills = [paint('#00ff00')]
  vec.network = { fillRule: 'nonzero', vertices: [{ id: 'v0', x: 0, y: 0 }, { id: 'v1', x: 80, y: 0 }, { id: 'v2', x: 80, y: 40 }, { id: 'v3', x: 0, y: 40 }], edges: [{ id: 'e0', from: 'v0', to: 'v1' }, { id: 'e1', from: 'v1', to: 'v2' }, { id: 'e2', from: 'v2', to: 'v3' }, { id: 'e3', from: 'v3', to: 'v0' }] }
  const txt = node('text', 0, 300, 120, 30)
  txt.name = 'Baseline'; txt.text = 'abc'; txt.fontSize = 16
  txt.textStyle = { ...defaultTextStyle() }
  txt.textRuns = [{ start: 0, end: 1 }, { start: 1, end: 3, baselineOffset: 6 }]
  doc.nodes = { [stack.id]: stack, [a.id]: a, [b.id]: b, [rel.id]: rel, [child.id]: child, [card.id]: card, [vec.id]: vec, [txt.id]: txt }
  doc.pages[0].children = [stack.id, rel.id, card.id, vec.id, txt.id]
  validateDocument(doc)
  const { document, notes } = figRoundtrip(doc)
  const byName = (name: string) => Object.values(document.nodes).find(n => n.name === name)!
  const restoredStack = byName('Stack')
  expect(restoredStack.layout).toMatchObject({ reverseFlow: true, stackingOrder: 'last-on-top' })
  expect(restoredStack.children.map(id => document.nodes[id].name)).toEqual(['A', 'B'])
  expect(byName('RelChild').sizing).toMatchObject({ width: 'relative', widthRatio: 0.5, height: 'relative', heightRatio: 0.4 })
  expect(byName('Extruded').spatial?.pose?.extrusion).toEqual({ depth: 12, color: '#ff0000', lighting: 0.5 })
  expect(byName('Offset').pathOffset).toBe(8)
  expect(byName('Baseline').textRuns).toEqual([{ start: 0, end: 1 }, { start: 1, end: 3, baselineOffset: 6 }])
  expect(document.schemaVersion).toBeGreaterThanOrEqual(43)
  expect(notes).toEqual(expect.arrayContaining([
    'reverseFlow-retained-for-futureox', 'relativeSizing-retained-for-futureox',
    'extrusion-retained-for-futureox', 'pathOffset-retained-for-futureox', 'baselineOffset-retained-for-futureox',
  ]))
})

test('#6105 FIG ARROW_EQUILATERAL maps to triangle and unsupported shape markers fail closed', () => {
  const caps = JSON.parse(fig_stroke_caps_json()) as [string, string, string][]
  expect(caps.find(([name]) => name === 'ARROW_EQUILATERAL')?.[2]).toBe('triangle')
  const doc = blank('Shape marker'); doc.schemaVersion = 43
  const rect = node('rectangle', 0, 0, 40, 30)
  rect.strokes = [{ ...stroke('#000000', 2), cap: 'butt', endMarker: 'square' }]
  doc.nodes = { [rect.id]: rect }; doc.pages[0].children = [rect.id]
  validateDocument(doc)
  expect(() => export_fig_report_json(JSON.stringify(doc))).toThrow(/stroke|marker/i)
})

test('#6105 Sketch roundtrip preserves stickyScroll and pathOffset with disclosed userInfo', () => {
  const doc = blank('Sketch 6105'); doc.schemaVersion = 43
  const frame = node('frame', 0, 0, 200, 200)
  const child = node('vector', 10, 10, 80, 40)
  child.name = 'StickyChild'; child.pathOffset = 10; child.stickyScroll = true
  child.fills = [paint('#00ff00')]
  child.network = { fillRule: 'nonzero', vertices: [{ id: 'v0', x: 0, y: 0 }, { id: 'v1', x: 80, y: 0 }, { id: 'v2', x: 80, y: 40 }, { id: 'v3', x: 0, y: 40 }], edges: [{ id: 'e0', from: 'v0', to: 'v1' }, { id: 'e1', from: 'v1', to: 'v2' }, { id: 'e2', from: 'v2', to: 'v3' }, { id: 'e3', from: 'v3', to: 'v0' }] }
  frame.children = [child.id]
  doc.nodes = { [frame.id]: frame, [child.id]: child }; doc.pages[0].children = [frame.id]
  validateDocument(doc)
  const [bytes, notices] = export_sketch_report_json(JSON.stringify(doc)) as [Uint8Array, string[]]
  expect(notices.some(note => note.includes('pathOffset-in-userInfo'))).toBe(true)
  expect(notices.some(note => note.includes('stickyScroll-in-userInfo'))).toBe(true)
  const reopened = validateDocument(parseDocumentJson(import_sketch_json(bytes)).document as DesignDocument)
  const restored = Object.values(reopened.nodes).find(n => n.name === 'StickyChild')!
  expect(restored.pathOffset).toBe(10)
  expect(restored.stickyScroll).toBe(true)
  expect(reopened.schemaVersion).toBeGreaterThanOrEqual(39)
})

test('#6105 Sketch baked export preserves non-uniform corners, scales container radii and clears baked arcs', () => {
  const doc = blank('Baked 6105'); doc.schemaVersion = 43
  const skew = node('rectangle', 50, 50, 80, 40)
  skew.name = 'SkewRect'; skew.transform = [1.5, 0.25, 0, 1, 50, 50]; skew.radii = [20, 20, 0, 0]
  skew.fills = [paint('#3b82f6')]
  const holder = node('frame', 100, 50, 40, 40)
  holder.name = 'Holder'; holder.transform = [2, 0, 0, 2, 100, 50]; holder.radii = [5, 6, 7, 8]
  holder.fills = [paint('#ffffff')]
  const inner = node('rectangle', 0, 0, 40, 40)
  inner.name = 'Inner'; inner.fills = [paint('#0000ff')]
  holder.children = [inner.id]
  const arc = node('ellipse', 0, 0, 40, 40)
  arc.name = 'Arc'; arc.arc = { startAngle: 0.118, sweepAngle: -4.126, innerRadius: 0 }
  arc.fills = [paint('#00aa00')]
  doc.nodes = { [skew.id]: skew, [holder.id]: holder, [inner.id]: inner, [arc.id]: arc }
  doc.pages[0].children = [skew.id, holder.id, arc.id]
  validateDocument(doc)
  const [bytes, baked] = export_sketch_baked_report_json(JSON.stringify(doc), '{}') as [Uint8Array, number, string[]]
  expect(baked).toBeGreaterThanOrEqual(3)
  const reopened = validateDocument(parseDocumentJson(import_sketch_json(bytes)).document as DesignDocument)
  const byName = (name: string) => Object.values(reopened.nodes).find(n => n.name === name)!
  const skewBack = byName('SkewRect')
  const hasCurves = (skewBack.network?.edges.some(edge => Boolean(edge.c1 || edge.c2)) ?? false) ||
    (skewBack.vectorGeometry?.fill.some(command => typeof command === 'object' && 'cubic' in command) ?? false)
  expect(hasCurves).toBe(true)
  expect(byName('Holder').radii).toEqual([10, 12, 14, 16])
  const arcBack = byName('Arc') as DesignNode
  expect(arcBack.kind).toBe('vector')
  expect(arcBack.arc).toBeUndefined()
})
