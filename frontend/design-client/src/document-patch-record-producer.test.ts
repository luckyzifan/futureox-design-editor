import { expect, test } from 'vitest'
import { current, isDraft, original } from 'immer'
import { blank, node, paint } from './model'
import { produceDraftWithPatches } from './draft'
import { documentTransitionNodeIds, produceDocumentDraft, produceRecordDraft, rememberDocumentTransition } from './document-patch'
import { freezeOwnedDocument, immutableDocument, pagedDocument, projectedNode, projectedIds, publishImmutableRows } from './immutable-document'

// The producer before records were drafted one at a time: the whole document
// through Immer, with the witness read off the patches. It stays the route for
// every document without a paged table, and is what the record producer is held to.
function wholeDraft(before: any, recipe: (draft: any) => void) {
  const [after, patches] = produceDraftWithPatches(before as object, recipe as (draft: object) => void)
  const ids = new Set<string>()
  let complete = true
  for (const patch of patches) {
    if (!patch.path.length || (patch.path[0] === 'nodes' && patch.path.length < 2)) { complete = false; break }
    if (patch.path[0] === 'nodes') ids.add(String(patch.path[1]))
  }
  if (complete) rememberDocumentTransition(before, after as any, [...ids])
  return after
}

type Recipe = (draft: any) => void
type Produce = (before: any, recipe: Recipe) => any

function scene(count: number) {
  const doc = blank('fixture') as any
  const page = doc.pages[0]
  for (let i = 0; i < count; i++) {
    const n = node(i % 7 === 0 ? 'text' : i % 5 === 0 ? 'ellipse' : 'rectangle', i % 9 * 30, i * 2, 40 + i % 30, 20)
    n.name = 'n' + i
    if (n.kind === 'text') n.text = 't' + i
    n.fills = [{ ...paint('#81' + (i % 16).toString(16) + 'cf8'), opacity: i % 4 ? 1 : 0.5 }]
    doc.nodes[n.id] = n
    page.children.push(n.id)
  }
  const frame = node('frame', 0, 0, 400, 400)
  frame.name = 'frame'
  doc.nodes[frame.id] = frame
  page.children.unshift(frame.id)
  return doc as any
}
// A frozen document with a registered table: what the engine holds after publication.
function paged(count = 600) {
  const doc = scene(count)
  expect(freezeOwnedDocument(doc)).toBe(true)
  const registered = publishImmutableRows(doc, doc, []) as any
  expect(pagedDocument(registered)).toBe(true)
  return registered
}
const idsOf = (doc: any) => Object.keys(doc.nodes) as string[]
const frameOf = (doc: any) => { const id = idsOf(doc).find(id => doc.nodes[id].kind === 'frame'); if (!id) throw new Error('no frame'); return id }

let seed = 1
const rnd = () => { seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5; return (seed >>> 0) / 4294967296 }
const pick = <T>(xs: T[]) => xs[Math.floor(rnd() * xs.length)]

// Fourteen kinds of edit, mixed at random: field writes, deep writes, children
// edits, adds, deletes, replaced records, root fields and table reshapes.
function randomRecipe(d: any) {
  const ids = Object.keys(d.nodes), pageIds = d.pages.map((p: any) => p.id)
  const ops = 1 + Math.floor(rnd() * 6)
  for (let o = 0; o < ops; o++) {
    const id = pick(ids), n = d.nodes[id]
    const which = Math.floor(rnd() * 14)
    switch (which) {
      case 0: n.transform[4] = rnd() * 100; break
      case 1: if (n.fills.length) n.fills[0].color = '#abc' + Math.floor(rnd() * 999); break
      case 2: n.name = 'renamed' + o; break
      case 3: n.opacity = rnd(); n.visible = !n.visible; break
      case 4: { const c = pick(ids); if (c !== frameOf(d) && !d.nodes[c].children.includes(id)) d.nodes[c].children.push(id); break }
      case 5: { const fresh = node('rectangle', rnd() * 50, rnd() * 50, 10, 10); fresh.id = 'added-' + o; fresh.fills = []; fresh.strokes = []; d.nodes[fresh.id] = fresh; d.pages[0].children.push(fresh.id); break }
      case 6: delete d.nodes[id]; for (const p of d.pages) p.children = p.children.filter((x: string) => x !== id); for (const other of Object.values(d.nodes) as any[]) other.children = other.children.filter((x: string) => x !== id); break
      case 7: d.nodes[id] = { ...n, width: n.width + 1 }; break
      case 8: d.schemaVersion = Math.max(2, d.schemaVersion) + 1; break
      case 9: d.name = 'doc' + o; break
      case 10: d.pages[0].children.reverse(); break
      case 11: if (o > 0) d.nodes[ids[0]].x = 1; d.nodes[ids[0]].transform[5] += 1; break
      case 12: { const keys = Object.keys(d.nodes); const k = keys[Math.floor(keys.length / 2)]; delete d.nodes[k]; d.nodes[k] = { ...n, id: k }; break }
      case 13: { const target = d.nodes[pick(ids)]; if (target.strokes.length === 0) target.strokes = [{ paint: { ...paint('#fff'), id: 'stroke-paint' }, width: 1 }]; else target.strokes[0].width = 2; break }
    }
  }
}

/** The candidate must give what the whole draft gives: the same content, the
 * same answer to "nothing changed", and a witness that covers exactly the rows
 * that differ. A recipe that throws does so identically and leaves the base as it was. */
function expectSame(before: any, recipe: Recipe, produce: Produce) {
  let expected: any, actual: any
  const at = seed
  let failure: unknown
  try { expected = wholeDraft(before, recipe) } catch (error) { failure = error }
  seed = at
  if (failure !== undefined) {
    const snapshot = JSON.stringify(before)
    expect(() => { produce(before, recipe) }).toThrow((failure as Error).message)
    expect(JSON.stringify(before)).toBe(snapshot)
    return
  }
  seed = at
  actual = produce(before, recipe)
  expect(JSON.stringify(actual)).toBe(JSON.stringify(expected))
  expect(actual === before).toBe(expected === before)
  const witness = documentTransitionNodeIds(before, actual) ?? new Set<string>()
  const differs = (id: string) => projectedNode(actual, id) !== projectedNode(before, id)
  const changed = [...projectedIds(actual), ...projectedIds(before)].filter(differs)
  expect(changed.filter(id => !witness.has(id))).toEqual([])
  expect([...witness].filter(id => !differs(id))).toEqual([])
}

const shapes: [string, Recipe][] = [
  ['one field', d => { d.nodes[idsOf(d)[3]].name = 'renamed' }],
  ['transform', d => { d.nodes[idsOf(d)[3]].transform[4]++ }],
  ['deep fill', d => { d.nodes[idsOf(d)[2]].fills[0].color = '#123456' }],
  ['add and remove again', d => { const f = frameOf(d); d.nodes[f].children.push(idsOf(d)[1]); d.nodes[f].children.shift() }],
  ['add record', d => { const n = node('ellipse'); n.id = 'added-id'; n.fills = []; n.strokes = []; d.nodes[n.id] = n; d.pages[0].children.push(n.id) }],
  ['delete record', d => { const id = idsOf(d)[4]; delete d.nodes[id]; for (const p of d.pages) p.children = p.children.filter((x: string) => x !== id) }],
  ['replace record', d => { const id = idsOf(d)[5]; d.nodes[id] = { ...d.nodes[id], width: 99 } }],
  ['root fields', d => { d.schemaVersion = 9; d.name = 'x' }],
  ['pages', d => { d.pages.reverse(); d.pages[0].name = 'p' }],
  ['read only', d => { void Object.keys(d.nodes).length; void d.nodes[idsOf(d)[0]].width }],
  ['delete and put back', d => { const id = idsOf(d)[6]; const n = d.nodes[id]; delete d.nodes[id]; d.nodes[id] = n }],
  ['entries after edits', d => { const ids = idsOf(d); d.nodes[ids[2]].width = 5; const all = Object.entries(d.nodes); (all[3][1] as any).height = 8; for (const [id] of all) if (id === ids[5]) d.nodes[id].locked = true }],
  ['scan all, edit few', d => { for (const id of idsOf(d)) { const n = d.nodes[id]; if (n.opacity === 0.125) n.locked = true } }],
  ['edit every record', d => { for (const id of idsOf(d)) d.nodes[id].width += 1 }],
  ['return a state', d => { d.nodes[idsOf(d)[2]].width = 5; return { ...d, name: 'returned' } }],
  ['return a state after reading only', d => { void d.nodes[idsOf(d)[1]].width; return { ...d, name: 'returned' } }],
  ['return the draft itself', d => { d.nodes[idsOf(d)[1]].width = 2; return d }],
  ['a record kept in a returned state', d => ({ ...d, stash: { thing: d.nodes[idsOf(d)[1]] } })],
  ['table replaced', d => { d.nodes = { ...d.nodes } }],
  ['table kept elsewhere', d => { d.notes = d.nodes }],
  ['record kept in the root', d => { d.prototype = { thing: d.nodes[idsOf(d)[2]] } }],
  ['record under another id', d => { const ids = idsOf(d); d.nodes[ids[1]] = d.nodes[ids[2]]; d.nodes[ids[1]].width = 42 }],
  ['record edited, then replaced by another', d => { const ids = idsOf(d); const first = d.nodes[ids[1]]; first.width = 11; d.nodes[ids[1]] = d.nodes[ids[2]]; d.nodes[ids[1]].height = 12; first.opacity = 0.2 }],
  ['record edited, then deleted', d => { const ids = idsOf(d); const first = d.nodes[ids[1]]; first.width = 11; delete d.nodes[ids[1]]; first.opacity = 0.2; void d.nodes[ids[2]].width }],
  ['record moved', d => { const ids = idsOf(d); const rec = d.nodes[ids[3]]; delete d.nodes[ids[3]]; rec.width = 31; d.nodes['moved-id'] = rec }],
  ['a draft of the root put in the table', d => { d.nodes[idsOf(d)[1]] = d.pages[0] }],
  ['a draft of the root put in a record', d => { d.nodes[idsOf(d)[1]].children = d.pages[0].children }],
  ['part of an earlier record in a later one', d => { const ids = idsOf(d); const source = d.nodes[ids[2]]; const target = d.nodes[ids[5]]; target.fills = source.fills; source.fills[0].opacity = 0.25 }],
  ['part of a later record in an earlier one', d => { const ids = idsOf(d); const target = d.nodes[ids[5]]; const source = d.nodes[ids[2]]; target.fills = source.fills; source.fills[0].opacity = 0.25 }],
  ['parts swapped between records', d => { const ids = idsOf(d); const a = d.nodes[ids[2]], b = d.nodes[ids[5]]; const x = a.fills; a.fills = b.fills; b.fills = x }],
  ['spread record edited in place', d => { const ids = idsOf(d); const n = d.nodes[ids[2]]; d.nodes[ids[2]] = { ...n, width: 5 }; d.nodes[ids[2]].fills[0].opacity = 0.1; n.opacity = 0.3 }],
  ['drafts in a map and a set', d => { const ids = idsOf(d); const n = node('rectangle', 1, 2, 3, 4); n.id = 'map-id'; n.fills = []; n.strokes = []; (n as any).extra = { m: new Map([['r', d.nodes[ids[4]]]]), s: new Set([d.nodes[ids[6]].transform]) }; d.nodes[n.id] = n; d.nodes[ids[4]].width = 101 }],
  ['delete a missing record', d => { delete d.nodes['missing']; d.nodes[idsOf(d)[2]].width = 3 }],
  ['delete a missing record only', d => { delete d.nodes['missing'] }],
  ['put a record back as it is', d => { const ids = idsOf(d); d.nodes[ids[2]] = d.nodes[ids[2]]; d.nodes[ids[2]].width = 9 }],
  ['put a record back as it is, and nothing else', d => { const ids = idsOf(d); d.nodes[ids[2]] = d.nodes[ids[2]]; void d.nodes[ids[2]].width }],
  ['nothing', d => { void d.nodes[idsOf(d)[1]].width }],
  ['throws', d => { d.nodes[idsOf(d)[0]].transform[4]++; throw new Error('boom') }],
]

for (const [route, build] of [['a plain document', () => scene(60)], ['a paged document', paged]] as const) {
  const produce: Produce = route === 'a plain document' ? produceRecordDraft : produceDocumentDraft
  test.each(shapes)(`on ${route}, the record producer gives what the whole draft gives: %s`, (_label, recipe) => {
    seed = 0x2545f491
    const before = build()
    expectSame(before, recipe, (doc, run) => produce(doc, run))
    expect(immutableDocument(before)).toBe(route !== 'a plain document')
  })
  test(`random recipes give what the whole draft gives on ${route}`, () => {
    for (let i = 0; i < 240; i++) {
      seed = 0x9e3779b9 + i * 7919
      const before = build()
      expectSame(before, randomRecipe, produce)
    }
  })
}

test('only a document with a paged table is drafted record by record, and then one page is copied', () => {
  // A frozen document without a table, large or small, keeps the route every edit took.
  for (const count of [40, 600]) {
    const plain = scene(count)
    expect(freezeOwnedDocument(plain)).toBe(true)
    const id = idsOf(plain)[3]
    const recipe = (d: any) => { d.nodes[id].name = 'renamed' }
    const after = produceDocumentDraft(plain, recipe)
    expect(pagedDocument(after)).toBe(false)
    expect(JSON.stringify(after)).toBe(JSON.stringify(wholeDraft(plain, recipe)))
  }
  const big = paged()
  const target = idsOf(big)[300]
  const after = produceDocumentDraft(big, d => { d.nodes[target].name = 'renamed' })
  expect(pagedDocument(after)).toBe(true)
  expect(immutableDocument(projectedNode(after, target))).toBe(true)
  expect(projectedNode(after, target).name).toBe('renamed')
  // Every other record is the very object it was, and the table was never expanded.
  for (const key of idsOf(big)) expect(projectedNode(after, key) === (key === target ? undefined : projectedNode(big, key))).toBe(key !== target)
  expect(Object.isFrozen(projectedNode(after, target))).toBe(true)
  expect(documentTransitionNodeIds(big, after)).toEqual(new Set([target]))
})

test('a record reads as a draft of its own from its first use', () => {
  const before = paged()
  const id = idsOf(before)[7]
  const seen: unknown[] = []
  const after = produceDocumentDraft(before, d => {
    const record = d.nodes[id]
    seen.push(isDraft(record), record === d.nodes[id], original(record) === projectedNode(before, id))
    // Plain fields, keys, membership and descriptors answer from the record before anything is drafted.
    seen.push(record.width, Object.keys(record).length, 'width' in record, Object.hasOwn(record, 'width'), (record as any).missing)
    seen.push(record.hasOwnProperty('width'), String(record), record instanceof Object, record.constructor === Object)
    seen.push(JSON.stringify(record) === JSON.stringify(original(record)), Object.getPrototypeOf(record) === Object.prototype)
    seen.push(Object.getOwnPropertyDescriptor(record, 'width')?.writable, Object.isFrozen(record), Object.isSealed(record))
    const spread = { ...record }
    const transform = record.transform
    transform[4] = 21
    record.height = 8
    seen.push(spread.transform === record.transform, current(record).transform[4], isDraft(record))
  })
  expect(seen).toEqual([
    true, true, true,
    projectedNode(before, id).width, Object.keys(projectedNode(before, id)).length, true, true, undefined,
    true, '[object Object]', true, true,
    true, true,
    true, false, false,
    true, 21, true,
  ])
  expect(projectedNode(after, id).transform[4]).toBe(21)
  expect(projectedNode(after, id).height).toBe(8)
  expect(documentTransitionNodeIds(before, after)).toEqual(new Set([id]))
})

test('a structural edit on a paged document gives what the whole draft gives', () => {
  const before = paged()
  const id = idsOf(before)[9]
  const recipe = (d: any) => { const added = { ...d.nodes[id], id: 'structural-add' }; d.nodes[added.id] = added; d.pages[0].children.push(added.id); delete d.nodes[id] }
  const expected = wholeDraft(before, recipe)
  const after = produceDocumentDraft(before, recipe)
  expect(JSON.stringify(after)).toBe(JSON.stringify(expected))
  expect(pagedDocument(after)).toBe(true)
  expect(immutableDocument(after)).toBe(true)
  expect(documentTransitionNodeIds(before, after)).toEqual(new Set(['structural-add', id]))
})

test('assigning a new key twice preserves its first insertion position', () => {
  const before = paged()
  const after = produceDocumentDraft(before, draft => {
    for (const id of ['first', 'second', 'first']) draft.nodes[id] = { ...node('rectangle'), id }
  })
  expect(projectedIds(after).slice(-2)).toEqual(['first','second'])
  expect(Object.keys(after.nodes)).toEqual(projectedIds(after))
})
