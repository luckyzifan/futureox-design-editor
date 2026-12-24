import { expect, test } from 'vitest'
import { blank, node, validateDocument, type DesignDocument } from './model'
import { emptySystem } from './design-system'
import { Editor } from './engine'
import { insertInstance } from './components'
import { applyFigDocumentSemantics } from './import-fig-document'
import { commitVariantDraft, readVariantDraft } from './sketch-variant-draft'
import { renameVariantAxisBindingPaths, variantBindingPath } from './variant-binding-paths'

type Row = Record<string, string>
type SetFixture = { set: ReturnType<typeof node>; members: ReturnType<typeof node>[] }

function addVariantSet(doc: DesignDocument, name: string, rows: Row[]): SetFixture {
  const set = node('section', 0, 0, 400, 200)
  set.name = name
  set.componentSet = true
  set.fills = []
  const members: ReturnType<typeof node>[] = []
  rows.forEach((variants, index) => {
    const member = node('frame', index * 140, 40, 100, 80)
    member.name = `${name}/${Object.values(variants).join(' / ')}`
    member.component = { variants: { ...variants }, properties: {} }
    doc.nodes[member.id] = member
    set.children.push(member.id)
    members.push(member)
  })
  doc.nodes[set.id] = set
  doc.pages[0].children.push(set.id)
  return { set, members }
}

function makeTwoSetFixture() {
  const doc = blank('Binding isolation')
  doc.schemaVersion = 39
  const system = (doc.designSystem = emptySystem())
  system.collections.modes = { name: 'Modes', modes: ['A', 'B'], defaultMode: 'A' }
  system.activeModes.modes = 'A'
  system.variables.tone = { name: 'Tone', collection: 'modes', kind: 'string', values: { A: 'Light', B: 'Dark' } }
  system.variables.size = { name: 'Size', collection: 'modes', kind: 'string', values: { A: 'Small', B: 'Large' } }
  const a = addVariantSet(doc, 'Set A', [
    { State: 'Light', Size: 'Small' },
    { State: 'Dark', Size: 'Large' },
  ])
  const b = addVariantSet(doc, 'Set B', [{ State: 'Light' }, { State: 'Dark' }])
  const page = doc.pages[0].id
  const instA = insertInstance(doc, a.members[0].id, page, { x: 0, y: 240 })
  const instB = insertInstance(doc, b.members[0].id, page, { x: 180, y: 240 })
  doc.nodes[instA].bindings = { 'componentVariants.State': 'tone', 'componentVariants.Size': 'size' }
  doc.nodes[instB].bindings = { 'componentVariants.State': 'tone' }
  validateDocument(doc)
  return { doc, a, b, instA, instB }
}

test('#6209 variant names reject FIG delimiters and reserved axes consistently', () => {
  const invalidMaps: Row[] = [
    { Size: '1,000=px' },
    { Size: 'Large, State=Hover' },
    { Label: 'A, B' },
    { 'Size,Width': 'Large' },
    { 'A=B': 'Large' },
    { constructor: 'Default' },
    { prototype: 'Default' },
    Object.fromEntries([['__proto__', 'Default']]) as Row,
    { State: 'Line\nBreak' },
  ]
  for (const variants of invalidMaps) {
    const doc = blank('Invalid variant')
    addVariantSet(doc, 'Bad', [variants])
    expect(() => validateDocument(doc)).toThrow()
  }
  const valid = blank('Valid variant')
  addVariantSet(valid, 'Good', [{ State: 'Default Value', Size: 'Large' }, { State: 'Hover', Size: 'Small' }])
  expect(() => validateDocument(valid)).not.toThrow()
  expect(() => variantBindingPath('A,B')).toThrow()
  expect(() => variantBindingPath('constructor')).toThrow()
})

function applyFigSet(names: string[], existingVariants?: Row[]) {
  const doc = blank('FIG variants')
  doc.schemaVersion = 4
  const set = node('frame', 0, 0, 200, 100)
  set.name = 'Button'
  const children = names.map((name, index) => {
    const child = node('frame', index * 100, 0, 80, 40)
    child.name = name
    child.component = { variants: existingVariants?.[index] ? { ...existingVariants[index] } : {}, properties: {} }
    doc.nodes[child.id] = child
    return child
  })
  set.children = children.map(child => child.id)
  doc.nodes[set.id] = set
  doc.pages[0].children = [set.id]
  const records = new Map<string, Record<string, any>>([
    ['0:0', { type: 'DOCUMENT', guid: { sessionID: 0, localID: 0 } }],
    [set.id, { type: 'COMPONENT_SET', name: 'Button', guid: { sessionID: 1, localID: 1 } }],
    ...children.map((child, index) => [child.id, {
      type: 'SYMBOL', name: child.name, guid: { sessionID: 1, localID: index + 2 },
    }] as [string, Record<string, any>]),
  ])
  const ids = new Map<string, string>([
    ['0:0', doc.pages[0].id],
    [set.id, set.id],
    ...children.map(child => [child.id, child.id] as [string, string]),
  ])
  const warnings = new Set<string>()
  const guid = (value: unknown) => {
    const g = value as { sessionID?: number; localID?: number } | undefined
    return `${g?.sessionID ?? 0}:${g?.localID ?? 0}`
  }
  applyFigDocumentSemantics(
    doc, records, ids, guid,
    { toPaint: () => undefined, effectsOf: () => [], strokesOf: () => [], fallbackName: 'FIG variants' },
    warnings,
  )
  return { doc, set, children, warnings }
}

test('#6209 FIG import keeps invalid variant sets as frames without inventing axes', () => {
  for (const names of [
    ['constructor=Default'],
    ['prototype=Active'],
    ['Size=1,000=px, State=Default', 'Size=Large, State=Hover'],
    ['Label=A, B'],
    ['Size,Width=Large'],
    ['A=B=Default'],
  ]) {
    const { doc, set, children, warnings } = applyFigSet(names)
    expect(set.componentSet).not.toBe(true)
    expect(children.every(child => Object.keys(child.component!.variants).length === 0)).toBe(true)
    expect([...warnings].some(message => message.includes('kept as a frame'))).toBe(true)
    expect(() => validateDocument(doc)).not.toThrow()
  }
  const existing = applyFigSet(['Friendly'], [{ constructor: 'Default' }])
  expect(existing.set.componentSet).not.toBe(true)
  expect(existing.children[0].component!.variants).toEqual({})
  expect([...existing.warnings].some(message => message.includes('kept as a frame'))).toBe(true)
  expect(() => validateDocument(existing.doc)).not.toThrow()
  const valid = applyFigSet(['State=Default, Size=Large', 'State=Hover, Size=Small'])
  expect(valid.set.componentSet).toBe(true)
  expect(valid.children[0].component!.variants).toEqual({ State: 'Default', Size: 'Large' })
})

test('#6208 removing or renaming an axis only edits instances of that component set', () => {
  const removed = makeTwoSetFixture()
  const editor = new Editor(removed.doc)
  try {
    editor.removeVariantAxis(removed.a.set.id, 'State')
    expect(editor.state.doc.nodes[removed.instA].bindings?.['componentVariants.State']).toBeUndefined()
    expect(editor.state.doc.nodes[removed.instB].bindings?.['componentVariants.State']).toBe('tone')
    expect(editor.state.doc.nodes[removed.instA].bindings?.['componentVariants.Size']).toBe('size')
    expect(() => validateDocument(editor.state.doc)).not.toThrow()
  } finally { editor.dispose() }

  const renamed = makeTwoSetFixture()
  const renameEditor = new Editor(renamed.doc)
  try {
    const result = renameEditor.change('重命名变体属性', draft => {
      for (const member of renamed.a.members) {
        const component = draft.nodes[member.id].component!
        const value = component.variants.State
        delete component.variants.State
        component.variants.Status = value
      }
      renameVariantAxisBindingPaths(draft, renamed.a.set.id, 'State', 'Status')
    })
    expect(result.status).toBe('committed')
    expect(renameEditor.state.doc.nodes[renamed.instA].bindings?.['componentVariants.Status']).toBe('tone')
    expect(renameEditor.state.doc.nodes[renamed.instA].bindings?.['componentVariants.State']).toBeUndefined()
    expect(renameEditor.state.doc.nodes[renamed.instB].bindings?.['componentVariants.State']).toBe('tone')
    expect(renameEditor.state.doc.nodes[renamed.instB].bindings?.['componentVariants.Status']).toBeUndefined()
    expect(() => validateDocument(renameEditor.state.doc)).not.toThrow()
  } finally { renameEditor.dispose() }
})

test('#6208 Sketch commitVariantDraft renames and removes scoped axis bindings', () => {
  const doc = blank('Sketch draft bindings')
  doc.schemaVersion = 39
  const system = (doc.designSystem = emptySystem())
  system.collections.modes = { name: 'Modes', modes: ['A', 'B'], defaultMode: 'A' }
  system.activeModes.modes = 'A'
  system.variables.state = { name: 'State', collection: 'modes', kind: 'string', values: { A: 'Default', B: 'Hover' } }
  system.variables.size = { name: 'Size', collection: 'modes', kind: 'string', values: { A: 'Small', B: 'Large' } }
  const fixture = addVariantSet(doc, 'Button', [
    { State: 'Default', Size: 'Small' },
    { State: 'Hover', Size: 'Large' },
  ])
  const instance = insertInstance(doc, fixture.members[0].id, doc.pages[0].id, { x: 20, y: 240 })
  doc.nodes[instance].bindings = { 'componentVariants.State': 'state', 'componentVariants.Size': 'size' }
  validateDocument(doc)
  const editor = new Editor(doc)
  try {
    const base = editor.authoredDocument
    const draft = readVariantDraft(base, base.nodes[fixture.set.id])!
    expect(draft.properties.map(property => property.name)).toEqual(['State', 'Size'])
    const renamed = { ...draft, properties: draft.properties.map((property, index) =>
      index === 0 ? { ...property, name: 'Status' } : property) }
    expect(commitVariantDraft(editor, fixture.set.id, base, renamed)).toBe(true)
    expect(editor.authoredDocument.nodes[instance].bindings?.['componentVariants.Status']).toBe('state')
    expect(editor.authoredDocument.nodes[instance].bindings?.['componentVariants.State']).toBeUndefined()
    expect(editor.authoredDocument.nodes[instance].bindings?.['componentVariants.Size']).toBe('size')

    const nextBase = editor.authoredDocument
    const nextDraft = readVariantDraft(nextBase, nextBase.nodes[fixture.set.id])!
    const removed = {
      properties: nextDraft.properties.filter((_, index) => index !== 0),
      rows: nextDraft.rows.map(row => ({ ...row, values: row.values.filter((_, index) => index !== 0) })),
    }
    expect(commitVariantDraft(editor, fixture.set.id, nextBase, removed)).toBe(true)
    expect(editor.authoredDocument.nodes[instance].bindings?.['componentVariants.Status']).toBeUndefined()
    expect(editor.authoredDocument.nodes[instance].bindings?.['componentVariants.Size']).toBe('size')
    expect(() => validateDocument(editor.authoredDocument)).not.toThrow()
  } finally { editor.dispose() }
})
