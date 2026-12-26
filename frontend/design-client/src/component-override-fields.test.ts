/// <reference types="node" />
import { expect, test } from 'vitest'
import { readFile } from 'node:fs/promises'
import { originNode } from './component-fixtures'
import { insertInstance, overrideFields, pushInstanceChanges, stampKeys } from './components'
import { admitDocumentSync } from './document-admission'
import { Editor } from './engine'
import { editableNetwork } from './editable-network'
import { editableInstancePath } from './sketch-instance-path'
import { decodeDocumentBinary, encodeDocumentBinary } from './kernel/binfmt'
import { kernelLayout } from './kernel/picking'
import { editablePrototypeWireInteractions, effectivePrototypeInteractions, type Interaction } from './prototype'
import { validateDesignSystemDocument } from './automation/design-system'
import { blank, node, paint, validateDocument, type DesignDocument } from './model'

// test-setup.ts initializes the actual packaged CPU WASM. No renderer is used.
function overrideFixture() {
  const doc = blank('Component field overrides'),
    main = node('frame', 0, 0, 120, 140),
    mask = node('rectangle', 0, 0, 80, 40),
    boolean = node('vector', 0, 60, 80, 40),
    left = node('rectangle', 0, 0, 60, 40),
    right = node('rectangle', 20, 0, 60, 40)
  doc.schemaVersion = 4
  main.component = { variants: {}, properties: {} }
  main.mask = mask.mask = true
  main.maskType = mask.maskType = 'alpha'
  main.children = [mask.id, boolean.id]
  boolean.booleanOperation = 'union'
  boolean.children = [left.id, right.id]
  boolean.fills = [paint('#818cf8')]
  boolean.strokes = []
  for (const n of [main, mask, boolean, left, right]) doc.nodes[n.id] = n
  doc.pages[0].children = [main.id]
  stampKeys(doc, main.id)
  const a = insertInstance(doc, main.id, doc.pages[0].id, { x: 200, y: 0 }),
    b = insertInstance(doc, main.id, doc.pages[0].id, { x: 400, y: 0 })
  return { e: new Editor(doc), ids: { main: main.id, mask: mask.id, boolean: boolean.id, a, b } }
}

function expectCanonical(doc: DesignDocument) {
  expect(() => admitDocumentSync(doc)).not.toThrow()
  expect(kernelLayout(doc)).toEqual(doc)
}

test('captured component fields exactly match the Rust FIELDS authority', async () => {
  const source = await readFile(
    new URL('../../../design-studio/crates/design-kernel/src/components.rs', import.meta.url),
    'utf8',
  )
  const declarations = [...source.matchAll(
    /\bpub\s+const\s+FIELDS\s*:\s*&\s*\[\s*&str\s*\]\s*=\s*&\s*\[([\s\S]*?)\]\s*;/g,
  )]
  expect(declarations).toHaveLength(1)
  // Resolve the named string constants from the same Rust source;
  // then parse the entire array so unknown tokens still fail closed.
  let literal = declarations[0][1]
  for (const name of ['SKETCH_FADE_OVERRIDE_KEY', 'SKETCH_LAYER_STYLE_OVERRIDDEN_OVERRIDE_KEY']) {
    const match = [...source.matchAll(new RegExp(`\\bpub(?:\\(crate\\))?\\s+const\\s+${name}\\s*:\\s*&str\\s*=\\s*("(?:[^"\\\\]|\\\\.)*")\\s*;`, 'g'))]
    expect(match, name).toHaveLength(1)
    literal = literal.replace(new RegExp(`\\b${name}\\b`, 'g'), match[0][1])
  }
  const rustFields: unknown = JSON.parse(`[${literal.replace(/,\s*$/, '')}]`)
  expect(Array.isArray(rustFields)).toBe(true)
  const fields = rustFields as string[]
  expect(fields.length).toBeGreaterThan(0)
  expect(fields.every((field) => typeof field === 'string')).toBe(true)
  expect(new Set(fields).size).toBe(fields.length)
  expect(new Set(overrideFields).size).toBe(overrideFields.length)
  expect([...overrideFields].sort()).toEqual([...fields].sort())
})

test.each(['root', 'descendant'] as const)(
  'maskType %s overrides survive history, regeneration and reset locally',
  (target) => {
    const { e, ids } = overrideFixture(),
      key = target === 'root' ? '$root' : ids.mask,
      master = target === 'root' ? ids.main : ids.mask
    const layer = (editor: Editor, owner: string) => target === 'root'
      ? editor.state.doc.nodes[owner]
      : originNode(editor.state.doc, owner, key)
    const id = layer(e, ids.a).id
    const check = (editor: Editor, value: 'alpha' | 'luminance', overridden: boolean) => {
      expect(layer(editor, ids.a).id).toBe(id)
      expect(layer(editor, ids.a).mask).toBe(true)
      expect(layer(editor, ids.a).maskType, editor.state.message).toBe(value)
      expect(editor.state.doc.nodes[ids.a].instance!.overrides[key]?.maskType)
        .toBe(overridden ? 'luminance' : undefined)
      expect(editor.state.doc.nodes[master].maskType).toBe('alpha')
      expect(layer(editor, ids.b).maskType).toBe('alpha')
      expect(editor.state.doc.nodes[ids.b].instance!.overrides).toEqual({})
    }

    check(e, 'alpha', false)
    e.update([id], { maskType: 'luminance' })
    check(e, 'luminance', true)
    e.undo()
    check(e, 'alpha', false)
    e.redo()
    check(e, 'luminance', true)

    e.update([master], { name: 'Regenerated mask default' })
    check(e, 'luminance', true)
    expect(layer(e, ids.a).name).toBe('Regenerated mask default')
    expect(layer(e, ids.b).name).toBe('Regenerated mask default')
    const reloaded = new Editor(JSON.parse(JSON.stringify(e.state.doc)))
    check(reloaded, 'luminance', true)
    expectCanonical(reloaded.state.doc)

    e.resetInstance(id)
    check(e, 'alpha', false)
    e.undo()
    check(e, 'luminance', true)
    e.redo()
    check(e, 'alpha', false)
    e.update([master], { name: 'Regenerated after mask reset' })
    check(e, 'alpha', false)
    expect(layer(e, ids.a).name).toBe('Regenerated after mask reset')
    expectCanonical(e.state.doc)
  },
)

test('individual Boolean operands keep their instance override through history, regeneration and reset', () => {
  const { e, ids } = overrideFixture()
  const key = e.state.doc.nodes[ids.boolean].children[1]
  const operand = originNode(e.state.doc, ids.a, key)
  const check = (editor: Editor, expected?: 'subtract') => {
    const doc = editor.state.doc
    expect(originNode(doc, ids.a, key).booleanOperandOperation).toBe(expected)
    expect(doc.nodes[ids.a].instance!.overrides[key]?.booleanOperandOperation).toBe(expected)
    expect(doc.nodes[key].booleanOperandOperation).toBeUndefined()
    expect(originNode(doc, ids.b, key).booleanOperandOperation).toBeUndefined()
    expect(doc.nodes[ids.b].instance!.overrides).toEqual({})
  }
  check(e)
  e.update([operand.id], { booleanOperandOperation: 'subtract' })
  check(e, 'subtract')
  e.undo()
  check(e)
  e.redo()
  check(e, 'subtract')
  e.update([ids.boolean], { booleanOperation: 'intersect' })
  check(e, 'subtract')
  const reopened = new Editor(admitDocumentSync(decodeDocumentBinary(encodeDocumentBinary(e.authoredDocument))))
  check(reopened, 'subtract')
  expectCanonical(reopened.state.doc)
  reopened.resetInstance(operand.id)
  check(reopened)
  expectCanonical(reopened.state.doc)
  reopened.dispose()
  e.dispose()
})

test('booleanOperation descendant overrides survive history, regeneration and reset locally', () => {
  const { e, ids } = overrideFixture(),
    key = ids.boolean,
    generated = originNode(e.state.doc, ids.a, key),
    id = generated.id,
    operands = [...generated.children],
    unionNetwork = JSON.stringify(generated.network)
  const check = (
    editor: Editor,
    value: 'union' | 'subtract' | 'intersect' | 'exclude',
    masterValue: 'union' | 'intersect' | 'exclude',
    overridden: boolean,
  ) => {
    const local = originNode(editor.state.doc, ids.a, key)
    expect(local.id).toBe(id)
    expect(local.kind).toBe('vector')
    expect(local.children).toEqual(operands)
    expect(local.network?.edges.length).toBeGreaterThan(0)
    expect(local.booleanOperation, editor.state.message).toBe(value)
    expect(editor.state.doc.nodes[ids.a].instance!.overrides[key]?.booleanOperation)
      .toBe(overridden ? 'subtract' : undefined)
    expect(editor.state.doc.nodes[ids.boolean].booleanOperation).toBe(masterValue)
    expect(originNode(editor.state.doc, ids.b, key).booleanOperation).toBe(masterValue)
    expect(editor.state.doc.nodes[ids.b].instance!.overrides).toEqual({})
  }

  check(e, 'union', 'union', false)
  e.update([id], { booleanOperation: 'subtract' })
  check(e, 'subtract', 'union', true)
  const subtractNetwork = JSON.stringify(e.state.doc.nodes[id].network)
  expect(subtractNetwork).not.toBe(unionNetwork)
  e.undo()
  check(e, 'union', 'union', false)
  expect(JSON.stringify(e.state.doc.nodes[id].network)).toBe(unionNetwork)
  e.redo()
  check(e, 'subtract', 'union', true)
  expect(JSON.stringify(e.state.doc.nodes[id].network)).toBe(subtractNetwork)

  e.update([ids.boolean], { booleanOperation: 'intersect' })
  check(e, 'subtract', 'intersect', true)
  const reloaded = new Editor(JSON.parse(JSON.stringify(e.state.doc)))
  check(reloaded, 'subtract', 'intersect', true)
  expectCanonical(reloaded.state.doc)

  e.resetInstance(id)
  check(e, 'intersect', 'intersect', false)
  expect(e.state.doc.nodes[id].network).toEqual(originNode(e.state.doc, ids.b, key).network)
  e.undo()
  check(e, 'subtract', 'intersect', true)
  e.redo()
  check(e, 'intersect', 'intersect', false)
  e.update([ids.boolean], { booleanOperation: 'exclude' })
  check(e, 'exclude', 'exclude', false)
  expectCanonical(e.state.doc)
})

test('precise vector descendant overrides and network conversion survive regeneration, history and reset', () => {
    const doc = blank('Precise component overrides'), main = node('frame', 0, 0, 100, 80)
    const shape = node('vector', 0, 0, 100, 80)
    doc.schemaVersion = 16; main.component = { variants: {}, properties: {} }
    shape.strokes = []; shape.fills = [paint('#818cf8')]
    shape.vectorGeometry = { fillRule: 'nonzero', fill: [
      { move: [0, 0] }, { cubic: [25.123456789012345, 0, 75, 0, 100, 0] },
      { line: [100, 80] }, { line: [0, 80] }, { line: [0, 0] }, 'close',
    ] }
    main.children = [shape.id]
    doc.nodes = { [main.id]: main, [shape.id]: shape }; doc.pages[0].children = [main.id]; stampKeys(doc, main.id)
    const a = insertInstance(doc, main.id, doc.pages[0].id, { x: 200, y: 0 })
    const b = insertInstance(doc, main.id, doc.pages[0].id, { x: 400, y: 0 })
    const e = new Editor(doc), key = shape.id
    const layer = (editor: Editor, owner: string) => originNode(editor.state.doc, owner, key)
    let reopened: Editor | undefined
    try {
      const id = layer(e, a).id, original = structuredClone(shape.vectorGeometry), changed = structuredClone(original)
      ;(changed.fill[1] as { cubic: number[] }).cubic[1] = 12.125
      e.update([id], { vectorGeometry: changed })
      expect(editableInstancePath(e.state.doc,layer(e,a))).toBe(true)
      expect(editableInstancePath(e.state.doc,layer(e,b))).toBe(false)
      expect(layer(e, a).vectorGeometry, e.state.message).toEqual(changed)
      expect(e.state.doc.nodes[a].instance!.overrides[key]?.vectorGeometry).toEqual(changed)
      expect(layer(e, b).vectorGeometry).toEqual(original); expect(e.state.doc.nodes[shape.id].vectorGeometry).toEqual(original)
      e.undo(); expect(layer(e, a).vectorGeometry).toEqual(original)
      e.redo(); expect(layer(e, a).vectorGeometry).toEqual(changed)
      e.update([shape.id], { name: 'Regenerated precise default' })
      expect(layer(e, a).vectorGeometry).toEqual(changed); expect(layer(e, b).vectorGeometry).toEqual(original)
      e.begin('Edit precise instance point')
      const first=editableNetwork(layer(e,a))
      first.vertices[0].x+=2
      expect(e.preview({[id]:{network:first,vectorGeometry:undefined}})).toBe(true)
      expect(layer(e,a).network).toEqual(first)
      const network = editableNetwork(layer(e, a)); network.vertices[0].x += 3
      expect(e.preview({ [id]: { network, vectorGeometry: undefined } })).toBe(true)
      expect(layer(e,a).network).toEqual(network)
      e.commit()
      expect(layer(e, a).network, e.state.message).toEqual(network); expect(layer(e, a).vectorGeometry).toBeUndefined()
      expect(e.state.doc.nodes[a].instance!.overrides[key]?.vectorGeometry).toBeNull()
      expect(e.state.doc.nodes[a].instance!.overrides[key]?.network).toEqual(network)
      expect(editableInstancePath(e.state.doc,layer(e,a))).toBe(true)
      e.undo(); expect(layer(e, a).vectorGeometry).toEqual(changed); expect(layer(e, a).network).toBeUndefined()
      e.redo(); expect(layer(e, a).network).toEqual(network); expect(layer(e, a).vectorGeometry).toBeUndefined()
      e.update([shape.id], { name: 'Regenerated after point edit' })
      expect(layer(e, a).network).toEqual(network); expect(layer(e, a).vectorGeometry).toBeUndefined()
      expect(layer(e, b).vectorGeometry).toEqual(original); expect(layer(e, b).network).toBeUndefined()
      reopened = new Editor(JSON.parse(JSON.stringify(e.state.doc)))
      expect(layer(reopened, a).network).toEqual(network); expect(layer(reopened, a).vectorGeometry).toBeUndefined()
      expectCanonical(reopened.state.doc)
      e.resetInstance(id)
      expect(layer(e, a).vectorGeometry).toEqual(original); expect(layer(e, a).network).toBeUndefined()
      e.undo(); expect(layer(e, a).network).toEqual(network); expect(layer(e, a).vectorGeometry).toBeUndefined()
      e.redo(); expect(layer(e, a).vectorGeometry).toEqual(original); expectCanonical(e.state.doc)
    } finally { reopened?.dispose(); e.dispose() }
})

test.each(['$root', 'child'] as const)(
  'prototype interaction overrides stay document-owned and round-trip at %s scope',
  (scope) => {
    const doc = blank('Prototype interaction override contract'),
      master = node('frame', 0, 0, 120, 80),
      child = node('rectangle', 4, 4, 40, 20),
      target = node('frame', 320, 0, 120, 80)
    master.component = { variants: {}, properties: {} }
    master.children = [child.id]
    doc.nodes[master.id] = master
    doc.nodes[child.id] = child
    doc.nodes[target.id] = target
    doc.pages[0].children = [master.id, target.id]
    stampKeys(doc, master.id)
    const a = insertInstance(doc, master.id, doc.pages[0].id, { x: 150, y: 0 }),
      b = insertInstance(doc, master.id, doc.pages[0].id, { x: 450, y: 0 })
    const key = scope === '$root' ? '$root' : child.id
    const initial: Interaction[] = [{
      trigger: 'click',
      actions: [{ kind: 'navigate', target: target.id, transitionStyle: 'dissolve', durationMs: 180 }],
    }]
    const edited: Interaction[] = [{
      trigger: 'hover',
      actions: [{ kind: 'navigate', target: master.id, transitionStyle: 'none' }],
    }]
    doc.nodes[a].instance!.overrides[key] = { prototypeInteractions: structuredClone(initial) }
    const e = new Editor(doc)
    const layer = (editor: Editor, owner = a) => scope === '$root'
      ? owner
      : originNode(editor.authoredDocument, owner, child.id).id
    const assertInteractions = (editor: Editor, expected: Interaction[], owner = a) => {
      const id = layer(editor, owner)
      expect(id, editor.state.message).toBeTruthy()
      expect(effectivePrototypeInteractions(editor.authoredDocument, id)).toEqual(expected)
    }
    try {
      assertInteractions(e, initial)
      assertInteractions(e, [], b)
      expect(() => validateDesignSystemDocument(e.authoredDocument)).not.toThrow()
      expect(() => admitDocumentSync(e.authoredDocument)).not.toThrow()

      // A FIG-compatible prototype shadow is not a node field and is not
      // promoted by push-to-main when it is the only local change.
      const protoOnly = structuredClone(e.authoredDocument)
      expect(pushInstanceChanges(protoOnly, a)).toBe(false)
      expect(Object.hasOwn(protoOnly.nodes[master.id], 'prototypeInteractions')).toBe(false)
      expect(Object.hasOwn(protoOnly.nodes[child.id], 'prototypeInteractions')).toBe(false)
      expect(protoOnly.nodes[a].instance!.overrides[key]?.prototypeInteractions).toEqual(initial)
      const protoEditor = new Editor(protoOnly)
      try { assertInteractions(protoEditor, initial) } finally { protoEditor.dispose() }

      // Capturing an ordinary property edit keeps the prototype override.
      const sourceId = layer(e)
      e.update([sourceId], { opacity: 0.6 })
      expect(e.authoredDocument.nodes[a].instance!.overrides[key]?.prototypeInteractions).toEqual(initial)
      expect(e.authoredDocument.nodes[a].instance!.overrides[key]?.opacity).toBe(0.6)

      // Pushing the promotable opacity field keeps the prototype override local
      // and never writes a bogus node property onto the main component.
      const pushed = structuredClone(e.authoredDocument)
      expect(pushInstanceChanges(pushed, a)).toBe(true)
      expect(Object.hasOwn(pushed.nodes[master.id], 'prototypeInteractions')).toBe(false)
      expect(Object.hasOwn(pushed.nodes[child.id], 'prototypeInteractions')).toBe(false)
      expect(pushed.nodes[a].instance!.overrides[key]?.prototypeInteractions).toEqual(initial)
      expect(pushed.nodes[a].instance!.overrides[key]?.opacity).toBeUndefined()
      expect(pushed.nodes[master.id].opacity).toBe(scope === '$root' ? 0.6 : 1)
      expect(pushed.nodes[child.id].opacity).toBe(scope === '$root' ? 1 : 0.6)
      expect(() => admitDocumentSync(pushed)).not.toThrow()
      const pushedEditor = new Editor(admitDocumentSync(pushed))
      try {
        assertInteractions(pushedEditor, initial)
        assertInteractions(pushedEditor, [], b)
        expect(pushedEditor.authoredDocument.nodes[a].instance!.overrides[key]?.opacity).toBeUndefined()
        expect(originNode(pushedEditor.state.doc, a, child.id).opacity).toBe(scope === '$root' ? 1 : 0.6)
        expect(originNode(pushedEditor.state.doc, b, child.id).opacity).toBe(scope === '$root' ? 1 : 0.6)
      } finally { pushedEditor.dispose() }

      // Editing the local wire mutates the documented override storage and
      // survives undo/redo and an FD binary cold reopen.
      e.change('Edit prototype wire', draft => {
        const events = editablePrototypeWireInteractions(draft, layer(e))
        events.splice(0, events.length, ...structuredClone(edited))
      })
      assertInteractions(e, edited)
      const reopened = new Editor(admitDocumentSync(decodeDocumentBinary(encodeDocumentBinary(e.authoredDocument))))
      try {
        assertInteractions(reopened, edited)
        expectCanonical(reopened.authoredDocument)
      } finally { reopened.dispose() }
      e.undo()
      assertInteractions(e, initial)
      e.redo()
      assertInteractions(e, edited)

      e.resetInstance(layer(e))
      assertInteractions(e, [])
      e.undo()
      assertInteractions(e, edited)
      e.redo()
      assertInteractions(e, [])
    } finally { e.dispose() }
  },
)

test('component instance spatial overrides survive edits, master updates and descendant resolution', async () => {
  const { originNode } = await import('./component-fixtures')
  const doc = blank('Component spatial overrides')
  doc.schemaVersion = 24
  const main = node('frame', 0, 0, 120, 120)
  main.fills = []
  main.component = { variants: {}, properties: {} }
  const shape = node('rectangle', 0, 0, 40, 40)
  main.children = [shape.id]
  doc.nodes[main.id] = main
  doc.nodes[shape.id] = shape
  doc.pages[0].children = [main.id]
  stampKeys(doc, main.id)
  const a = insertInstance(doc, main.id, doc.pages[0].id, { x: 200, y: 0 })
  const b = insertInstance(doc, main.id, doc.pages[0].id, { x: 400, y: 0 })
  const e = new Editor(doc)
  const pose = (rotateY: number) => ({
    rotateX: 0, rotateY, rotateZ: 0, depth: 0, origin: [0.5, 0.5] as [number, number],
    backfaceVisible: true, visible: true,
  })
  try {
    e.update([a], { spatial: { pose: pose(30) } })
    expect(e.state.doc.nodes[a].spatial?.pose?.rotateY, e.state.message).toBe(30)
    expect(e.authoredDocument.nodes[a].instance!.overrides.$root?.spatial).toMatchObject({ pose: { rotateY: 30 } })
    expect(e.state.doc.nodes[b].spatial).toBeUndefined()

    e.update([main.id], { spatial: { pose: pose(45) } })
    expect(e.state.doc.nodes[a].spatial?.pose?.rotateY).toBe(30)
    expect(e.state.doc.nodes[b].spatial?.pose?.rotateY).toBe(45)
    expect(e.state.doc.nodes[main.id].spatial?.pose?.rotateY).toBe(45)

    const childId = originNode(e.state.doc, a, shape.id).id
    e.update([childId], { spatial: { pose: pose(15) } })
    expect(e.state.doc.nodes[childId].spatial?.pose?.rotateY).toBe(15)
    expect(e.authoredDocument.nodes[a].instance!.overrides[shape.id]?.spatial).toMatchObject({ pose: { rotateY: 15 } })
    expect(originNode(e.state.doc, b, shape.id).spatial).toBeUndefined()
    expect(() => validateDocument(JSON.parse(JSON.stringify(e.authoredDocument)))).not.toThrow()
    expectCanonical(e.authoredDocument)
  } finally {
    e.dispose()
  }
})
