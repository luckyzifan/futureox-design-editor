import { expect, test } from 'vitest'
import { componentFixture } from './component-fixtures'
import { emptySystem } from './design-system'
import { prepareDocumentJsonForEditing } from './kernel/picking'
import { blank, node } from './model'
import { fitsPreviewWindow, sketchPreviewSnapshot } from './prototype-snapshot'

test('the preview transport checks UTF-8 byte limits including boundary and surrogate pairs',()=>{
  for (const text of ['abcd','画板','Café','𝄞😀',JSON.stringify('\ud800')]) {
    const length=new TextEncoder().encode(text).length
    expect(fitsPreviewWindow(text,length)).toBe(true)
    expect(fitsPreviewWindow(text,length-1)).toBe(false)
  }
})

test('the native window admits the component closure and excludes unrelated resources on internal pages', () => {
  const { doc, ids } = componentFixture(), page = doc.pages[0], main = doc.nodes[ids.a]
  const other = { ...page, id: crypto.randomUUID(), children: page.children.filter(id => id !== main.id) }
  doc.pages.push(other)
  page.children = [main.id]
  main.instance!.propertyValues[ids.icon] = ids.iconB
  doc.schemaVersion = 38
  doc.designSystem = { ...emptySystem(), sketchContainers: { figDocument: { source: 'figma', internalPages: [other.id] } } }
  const preview = sketchPreviewSnapshot(doc, main.id)
  expect(preview.pages[1].children).toEqual([ids.iconA, ids.iconB, ids.button])
  const prepared = prepareDocumentJsonForEditing(JSON.stringify(preview))
  expect(prepared.nodes[ids.a].children.length).toBeGreaterThan(0)
  expect(prepared.nodes[ids.b]).toBeUndefined()
  expect(doc.nodes[ids.b]).toBeDefined()
})

test('retains hidden branch targets, alias modes and used fonts inside a section', () => {
  const doc = blank(), section = node('section', 0, 0, 500, 300)
  const home = node('frame', 0, 0, 320, 240), external = node('frame', 600, 0, 80, 40)
  const loose = node('rectangle', 400, 0, 40, 30)
  doc.pages[0].children = [section.id, external.id]
  section.children = [home.id, loose.id]
  for (const n of [section, home, loose, external]) doc.nodes[n.id] = n
  external.visible = false
  doc.schemaVersion = 38
  doc.prototype = { interactions: {
    [home.id]: [{ trigger: 'click', condition: { variable: 'on', equals: true }, actions: [
      { kind: 'if', expression: { kind: 'variable', id: 'on' }, thenActions: [{ kind: 'navigate', target: external.id }], elseActions: [] },
    ] }],
  } }
  const system = doc.designSystem = emptySystem()
  const base = { name: 'Visible', kind: 'boolean', collection: 'v', values: { day: false, night: true } } as const
  system.variables = { on: { ...base, values: { day: true, night: { alias: 'fallback' } } }, fallback: base, orphan: base }
  external.styleRefs = { text: 'caption' }
  system.styles.caption = { name: 'Caption', kind: 'text', value: { fontId: 'used' } }
  doc.fonts = { used: { family: 'A', data: 'bytes' }, unused: { family: 'B', data: 'bytes' } }
  const preview = sketchPreviewSnapshot(doc, home.id)
  expect(preview.nodes[section.id].children).toEqual([home.id])
  expect(preview.nodes[external.id]).toBeDefined()
  expect(Object.keys(preview.designSystem!.variables)).toEqual(['on', 'fallback'])
  expect(Object.keys(preview.fonts!)).toEqual(['used'])
})
