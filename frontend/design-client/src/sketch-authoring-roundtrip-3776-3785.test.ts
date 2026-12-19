import { parseDocumentJson } from './document-compact-json'
import { readFileSync } from 'node:fs'
import { importFig } from './import-fig'
import { expect, test } from 'vitest'
import { strFromU8, unzipSync } from 'fflate'
import { createHash } from 'node:crypto'
import { blank, effect, node, paint, uid } from './model'
import { emptySystem } from './design-system'
import { Editor } from './engine'
import { export_sketch_json, import_sketch_json, VectorEngine } from './generated/design-kernel/design_kernel'

test('#3785 a striped Figma backdrop keeps the authored blur and actual pixels through Sketch', () => {
  const doc = blank()
  doc.schemaVersion = 38
  for (let i = 0; i < 16; i++) {
    const stripe = node('rectangle', i * 8, 0, 8, 80)
    stripe.fills = [paint(i % 2 ? '#111111' : '#eeeeee')]
    doc.nodes[stripe.id] = stripe
    doc.pages[0].children.push(stripe.id)
  }
  const glass = node('rectangle', 8, 8, 112, 64)
  glass.name = 'Blur panel'
  glass.fills = [{ ...paint('#ffffff'), opacity: 0.1 }]
  glass.effects = [{ ...effect('background-blur'), radius: 5, sketchBackdrop: false }]
  doc.nodes[glass.id] = glass
  doc.pages[0].children.push(glass.id)
  const pixels = (model: typeof doc) => {
    const engine = new VectorEngine()
    try {
      engine.load_document(JSON.stringify(model))
      const rgba = engine.render_rgba(JSON.stringify({
        pageId: model.pages[0].id, width: 128, height: 80, transparent: true,
        view: { x: 0, y: 0, zoom: 1 }, rasterProfile: 'figma',
      }))
      expect(rgba.some((v, i) => i % 4 === 3 && v !== 0)).toBe(true)
      return createHash('sha256').update(rgba).digest('hex')
    } finally { engine.free() }
  }
  const before = pixels(doc)
  const reopened = parseDocumentJson(import_sketch_json(export_sketch_json(JSON.stringify(doc)))).document as typeof doc
  const blur = Object.values(reopened.nodes).find(n => n.name === glass.name)!.effects[0]
  expect(blur.kind).toBe('background-blur')
  expect(blur.sketchBackdrop).not.toBe(true)
  expect(pixels(reopened)).toBe(before)
  blur.sketchBackdrop = true
  expect(pixels(reopened)).not.toBe(before)
})

test.each([0, 1, 2])('#3780 Sketch export opens a user page for saved index %i', index => {
  const doc = blank()
  doc.schemaVersion = 38
  const names = ['Internal Only Canvas', 'Welcome', 'Library']
  doc.pages = names.map(name => ({ id: uid(), name, children: [], background: '#ffffff' }))
  doc.designSystem = { ...emptySystem(), sketchContainers: {
    figDocument: { source: 'figma', internalPages: [doc.pages[0].id] },
    sketchCurrentPageId: doc.pages[index].id,
  } }
  const file = export_sketch_json(JSON.stringify(doc))
  const metadata = JSON.parse(strFromU8(unzipSync(file)['document.json']))
  expect(metadata.currentPageIndex).toBe(index || 1)
  const result = parseDocumentJson(import_sketch_json(file)).document
  const editor = new Editor()
  try {
    expect(editor.load(result)).toBe(true)
    expect(editor.state.doc.pages.find(p => p.id === editor.state.page)?.name).toBe(names[index || 1])
  } finally { editor.dispose() }
})

const figFixture = (name: string) => new Uint8Array(readFileSync(new URL(
  '../../../testing/fixtures/fig-tools-public-20261106/fig2sketch/tests/data/' + name + '.fig', import.meta.url,
)))

test('#3776 all six real stacks recover their original child positions after Sketch reimport', () => {
  const doc = importFig(figFixture('stacks_wrap')).document
  const positions = (file: typeof doc) => {
    const editor = new Editor()
    try {
      expect(editor.load(file)).toBe(true)
      const nodes = editor.state.doc.nodes
      return Object.values(nodes).filter(n => n.layout && n.layout.mode !== 'none' && n.children.length)
        .map(n => [n.name, n.layout!.justify, n.layout!.align, n.children.map(id => nodes[id].transform.slice(4))])
        .sort((a, b) => String(a[0]).localeCompare(String(b[0])))
    } finally { editor.dispose() }
  }
  const expected = positions(doc)
  expect(expected).toHaveLength(6)
  const archive = export_sketch_json(JSON.stringify(doc))
  expect(positions(parseDocumentJson(import_sketch_json(archive)).document)).toEqual(expected)
})

test('#3780 a component file reopens on its first actual page after Sketch export', () => {
  const doc = importFig(figFixture('prototyping_components')).document
  const editor = new Editor()
  try {
    expect(editor.load(doc)).toBe(true)
    const currentPage = () => editor.state.doc.pages.find(p => p.id === editor.state.page)?.name
    expect(currentPage()).toBe('Page 2')
    const archive = export_sketch_json(JSON.stringify(editor.authoredDocument))
    expect(editor.load(parseDocumentJson(import_sketch_json(archive)).document)).toBe(true)
    expect(currentPage()).toBe('Page 2')
  } finally { editor.dispose() }
})
