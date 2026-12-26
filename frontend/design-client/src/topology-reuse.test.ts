// The parent topology is one full document pass, and a compact document encoding is
// another. Operations that walk many nodes, links or pasted layers read the topology
// once instead of rebuilding it per element, and a frame-pair plan hands the kernel
// one encoding when both sides are the same document.
import { afterEach, expect, test, vi } from 'vitest'

import * as compact from './document-compact-json'

const topology = vi.hoisted(() => ({ passes: 0 }))

vi.mock('./geometry', async importOriginal => {
  const actual = await importOriginal<typeof import('./geometry')>()
  return {
    ...actual,
    allParents: (doc: Parameters<typeof actual.allParents>[0]) => {
      topology.passes += 1
      return actual.allParents(doc)
    },
  }
})

import { Editor } from './engine'
import { blank, node, uid, type DesignDocument } from './model'
import { prototypeLinks } from './canvas-navigation'
import { initialPrototype, prototypeEvent } from './prototype'
import { selectLayersUsingSharedStyle } from './sketch-text-style'

const editors: Editor[] = []
afterEach(() => {
  editors.splice(0).forEach(editor => editor.dispose())
  topology.passes = 0
  vi.restoreAllMocks()
})

test('selecting the layers that use a shared style reads the topology once whatever the node count', () => {
  const passes = (count: number) => {
    const doc = blank('shared style scan')
    const styled: string[] = []
    for (let i = 0; i < count; i++) {
      const group = node('group', (i % 20) * 50, Math.floor(i / 20) * 40, 40, 30)
      const shape = node('rectangle', 0, 0, 30, 12)
      if (i % 3 === 0) { shape.styleRefs = { fills: 'style-1' }; styled.push(shape.id) }
      group.children = [shape.id]
      doc.nodes[group.id] = group
      doc.nodes[shape.id] = shape
      doc.pages[0].children.push(group.id)
    }
    const editor = new Editor(doc)
    editors.push(editor)
    topology.passes = 0
    // Every scanned node used to rebuild the parent map: 540 extra passes here.
    const found = selectLayersUsingSharedStyle(editor, { category: 'layer', styleId: 'style-1' })
    expect(found).toEqual(styled)
    return topology.passes
  }
  expect(passes(600) - passes(60)).toBeLessThanOrEqual(2)
})

test('prototype noodles read the topology once whatever the link count', () => {
  const passes = (links: number) => {
    const doc = blank('noodles')
    const second = { id: uid(), name: 'Second', children: [] as string[], background: '#ffffff' }
    const interactions: NonNullable<DesignDocument['prototype']>['interactions'] = {}
    for (let i = 0; i < links; i++) {
      const source = node('frame', (i % 30) * 120, Math.floor(i / 30) * 60, 80, 40)
      const target = node('frame', (i % 30) * 120, Math.floor(i / 30) * 60, 80, 40)
      doc.nodes[source.id] = source
      doc.nodes[target.id] = target
      doc.pages[0].children.push(source.id)
      second.children.push(target.id)
      interactions[source.id] = [{ trigger: 'click', actions: [{ kind: 'navigate', target: target.id }] }]
    }
    doc.pages.push(second)
    doc.prototype = { interactions }
    topology.passes = 0
    // Every action used to rebuild the parent map: 216 extra passes here.
    expect(prototypeLinks(doc, doc.pages[0].id)).toHaveLength(links)
    return topology.passes
  }
  expect(passes(240) - passes(24)).toBeLessThanOrEqual(2)
})

test('pasting layers into a container reads the topology once whatever the layer count', () => {
  const passes = (layers: number) => {
    const doc = blank('paste into a frame')
    const source = node('frame', 0, 0, 400, 400)
    const ids: string[] = []
    for (let i = 0; i < layers; i++) {
      const shape = node('rectangle', (i % 10) * 30, Math.floor(i / 10) * 30, 20, 20)
      doc.nodes[shape.id] = shape
      ids.push(shape.id)
    }
    source.children = ids
    const destination = node('frame', 600, 0, 400, 400)
    doc.nodes[source.id] = source
    doc.nodes[destination.id] = destination
    doc.pages[0].children = [source.id, destination.id]
    const editor = new Editor(doc)
    editors.push(editor)
    editor.select(ids)
    editor.copy()
    editor.select([destination.id])
    topology.passes = 0
    // The destination check used to rebuild the parent map per pasted layer.
    editor.pasteToSelection()
    expect(editor.state.selection).toHaveLength(layers)
    return topology.passes
  }
  expect(passes(120) - passes(12)).toBeLessThanOrEqual(2)
})

test('a smart-animate navigation encodes the whole document once, not once per side', () => {
  const doc = blank('smart animate')
  doc.schemaVersion = 40
  const from = node('frame', 0, 0, 100, 80)
  const to = node('frame', 240, 0, 140, 90)
  doc.nodes = { [from.id]: from, [to.id]: to }
  doc.pages[0].children = [from.id, to.id]
  doc.prototype = {
    startNode: from.id,
    interactions: {
      [from.id]: [{ trigger: 'click', actions: [{ kind: 'navigate', target: to.id, transitionShouldSmartAnimate: true, durationMs: 300, easingCurve: 'ease-out' }] }],
    },
  }
  const initial = initialPrototype(doc, from.id)
  expect(initial.current).toBe(from.id)
  // The WASM setup imports the serializer before file-level module mocks.
  const encode = vi.spyOn(compact, 'serializeDocumentJson')
  const played = prototypeEvent(doc, initial, from.id, 'click')
  expect(played.current).toBe(to.id)
  // Both sides of the frame pair are the same document: one encoding carries both.
  expect(played.transition).toMatchObject({ from: from.id, to: to.id })
  expect(encode).toHaveBeenCalledTimes(1)
})
