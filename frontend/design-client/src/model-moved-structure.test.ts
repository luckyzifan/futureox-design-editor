// validateMovedStructure re-establishes the rules of validateStructure from the
// lists a subtree move changed. The reference is validateStructure itself: for
// random valid documents and random moves, valid and invalid alike, the two
// agree on the outcome and on the error, for one deviation at a time (a
// contract-conforming move, or such a move that is valid plus one damaged
// list). The relocation here mirrors what Editor.movePreviewDocument does to a
// draft: each moved node leaves its list and is appended to the target's.
import { expect, test } from 'vitest'
import { allParents } from './geometry'
import { blank, node, validateMovedStructure, validateStructure, type DesignDocument } from './model'

type Parents = Map<string, string>
const list = (doc: DesignDocument, container: string) =>
  doc.nodes[container]?.children ?? doc.pages.find(page => page.id === container)?.children
const outcome = (run: () => void) => { try { run(); return 'ok' } catch (error) { return error instanceof Error ? error.message : String(error) } }

function relocate(base: DesignDocument, moving: readonly string[], target: string, parents: Parents): DesignDocument {
  const next: DesignDocument = { ...base, nodes: { ...base.nodes }, pages: base.pages.map(page => ({ ...page, children: [...page.children] })) }
  const touch = (container: string): string[] => {
    const page = next.pages.find(item => item.id === container)
    if (page) return page.children
    const owner = next.nodes[container]
    return (next.nodes[container] = { ...owner, children: [...owner.children] }).children
  }
  for (const id of moving) {
    const from = touch(parents.get(id)!)
    from.splice(from.indexOf(id), 1)
    touch(target).push(id)
  }
  return next
}

/** A random tree on one to three pages, every node at most 56 levels deep. */
function randomDocument(random: () => number, maxNodes: number): DesignDocument {
  const doc = blank('Moved structure'), pages = doc.pages
  while (pages.length < 1 + Math.floor(random() * 3))
    pages.push({ ...pages[0], id: `extra-${pages.length}`, name: `Extra ${pages.length}`, children: [] })
  const parents: Parents = new Map(), depth = new Map<string, number>()
  const containers = pages.map(page => page.id)
  const count = 1 + Math.floor(random() * maxNodes)
  for (let i = 0; i < count; i++) {
    const item = node('rectangle', 0, 0, 10, 10); item.name = `n${i}`
    let at: string
    do { at = containers[Math.floor(random() * containers.length)] } while ((depth.get(at) ?? -1) >= 56)
    doc.nodes[item.id] = item
    ;(doc.nodes[at] ?? pages.find(page => page.id === at)!).children.push(item.id)
    parents.set(item.id, at); depth.set(item.id, (depth.get(at) ?? -1) + 1)
    containers.push(item.id)
  }
  expect([...parents].sort()).toEqual([...allParents(doc)].sort())
  return doc
}
function randomMove(random: () => number, doc: DesignDocument) {
  const ids = Object.keys(doc.nodes)
  const moving = ids.slice().sort(() => random() - 0.5).slice(0, 1 + Math.floor(random() * 3))
  const targets = [...doc.pages.map(page => page.id), ...ids]
  return { moving, target: targets[Math.floor(random() * targets.length)] }
}
/** One damage inside the told lists: a duplicated, dropped or dangling
 * reference, or a node other than the moved ones changing lists. The last
 * is out of the contract, so it is only required to be rejected. */
function corrupt(random: () => number, next: DesignDocument, moving: readonly string[], target: string, parents: Parents) {
  const doc = relocate(next, [], target, parents)
  const lists = [...new Set([target, ...moving.map(id => parents.get(id)!)])]
  const pick = (): string[] => {
    const container = lists[Math.floor(random() * lists.length)]
    const page = doc.pages.find(item => item.id === container)
    if (page) return page.children
    const owner = doc.nodes[container]
    return (doc.nodes[container] = { ...owner, children: [...owner.children] }).children
  }
  const list = pick()
  const kind = Math.floor(random() * 4)
  if (kind === 0) { if (list.length) list.push(list[Math.floor(random() * list.length)]) }
  else if (kind === 1) { if (list.length) list.splice(Math.floor(random() * list.length), 1) }
  else if (kind === 2) list.push('no-such-node')
  else {
    const from = pick(), id = from[Math.floor(random() * from.length)], to = pick()
    if (id !== undefined && to !== from) { from.splice(from.indexOf(id), 1); to.push(id) }
  }
  return { doc, inContract: kind !== 3 }
}
function mulberry32(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

test('for random documents and moves the scoped check agrees with validateStructure', () => {
  const random = mulberry32(0x5eed)
  let valid = 0, cycles = 0, deeper = 0, outOfContract = 0
  for (let round = 0; round < 1500; round++) {
    const doc = randomDocument(random, 40), parents = allParents(doc)
    expect(outcome(() => validateStructure(doc))).toBe('ok')
    const { moving, target } = randomMove(random, doc)
    const next = relocate(doc, moving, target, parents)
    const expected = outcome(() => validateStructure(next))
    expect(outcome(() => validateMovedStructure(doc, next, moving, target, parents)), `round ${round}`).toBe(expected)
    if (expected === 'ok') valid++
    else if (expected.includes('未归属')) cycles++
    else deeper++
    // The same move with one damaged list among the told ones. The equivalence
    // is for one deviation at a time, so a move that is itself invalid (a
    // cycle) is not damaged on top: validateStructure never reaches a list no
    // page reaches, and reports the missing nodes whatever else is there.
    if (expected !== 'ok') continue
    const { doc: damaged, inContract } = corrupt(random, next, moving, target, parents)
    const scoped = outcome(() => validateMovedStructure(doc, damaged, moving, target, parents))
    if (inContract) expect(scoped, `damaged round ${round}`).toBe(outcome(() => validateStructure(damaged)))
    else if (scoped === 'ok' && outcome(() => validateStructure(damaged)) === 'ok') outOfContract++
    // Both see the same thing for an unchanged document as well.
    expect(outcome(() => validateMovedStructure(doc, relocate(doc, [], target, parents), [], target, parents))).toBe('ok')
  }
  expect(valid).toBeGreaterThan(600)
  expect(cycles).toBeGreaterThan(100)
  console.info('MOVED_STRUCTURE_CASES', JSON.stringify({ rounds: 1500, valid, cycles, rejected: deeper, outOfContract }))
  expect(outOfContract).toBeGreaterThan(0)
})

function chain(length: number) {
  const doc = blank('Deep'), ids: string[] = []
  let parent: { children: string[] } = doc.pages[0]
  for (let i = 0; i < length; i++) {
    const item = node('rectangle'); item.name = `level ${i}`
    doc.nodes[item.id] = item; parent.children.push(item.id); ids.push(item.id); parent = item
  }
  return { doc, ids }
}

test('a move that makes the tree 65 levels deep is rejected with the depth error', () => {
  const doc = blank('Too deep')
  const first = chain(41), second = chain(25)
  for (const item of Object.values(first.doc.nodes)) doc.nodes[item.id] = item
  for (const item of Object.values(second.doc.nodes)) doc.nodes[item.id] = item
  doc.pages[0].children = [first.ids[0], second.ids[0]]
  // 25 levels down to the end of the second chain, then 41 more.
  const parents = allParents(doc)
  const next = relocate(doc, [first.ids[0]], second.ids[24], parents)
  expect(outcome(() => validateStructure(next))).toBe('图层嵌套最多支持 64 层；本次操作未应用')
  expect(outcome(() => validateMovedStructure(doc, next, [first.ids[0]], second.ids[24], parents))).toBe('图层嵌套最多支持 64 层；本次操作未应用')
  // One level less fits, and a move that does not go deeper needs no walk of the moved subtree.
  const shallower = chain(24)
  for (const item of Object.values(shallower.doc.nodes)) doc.nodes[item.id] = item
  for (const item of Object.values(second.doc.nodes)) delete doc.nodes[item.id]
  doc.pages[0].children = [first.ids[0], shallower.ids[0]]
  const parents2 = allParents(doc)
  const fits = relocate(doc, [first.ids[0]], shallower.ids[23], parents2)
  expect(outcome(() => validateStructure(fits))).toBe('ok')
  expect(outcome(() => validateMovedStructure(doc, fits, [first.ids[0]], shallower.ids[23], parents2))).toBe('ok')
  const parents3 = allParents(fits)
  const back = relocate(fits, [first.ids[0]], doc.pages[0].id, parents3)
  expect(outcome(() => validateStructure(back))).toBe('ok')
  expect(outcome(() => validateMovedStructure(fits, back, [first.ids[0]], doc.pages[0].id, parents3))).toBe('ok')
})

test('the scoped check only sees the lists it was told about', () => {
  const doc = blank('Contract'), page = doc.pages[0]
  const frame = node('frame', 0, 0, 400, 400), inner = node('rectangle', 10, 10, 50, 50), loose = node('rectangle', 500, 0, 50, 50)
  const other = node('frame', 0, 0, 100, 100), only = node('rectangle', 0, 0, 10, 10)
  doc.nodes = { [frame.id]: frame, [inner.id]: inner, [loose.id]: loose, [other.id]: other, [only.id]: only }
  frame.children = [inner.id]; other.children = [only.id]; page.children = [frame.id, loose.id]
  doc.pages.push({ ...page, id: 'second page', name: 'Second', children: [other.id] })
  const parents = allParents(doc)
  const moved = relocate(doc, [loose.id], frame.id, parents)
  expect(outcome(() => validateStructure(moved))).toBe('ok')
  expect(outcome(() => validateMovedStructure(doc, moved, [loose.id], frame.id, parents))).toBe('ok')
  // Inside the told lists, anything but the move itself is rejected.
  const stray = relocate(doc, [inner.id], loose.id, parents)
  expect(outcome(() => validateMovedStructure(doc, stray, [loose.id], frame.id, parents))).toBe('存在未归属页面的图层；本次操作未应用')
  const duplicated: DesignDocument = { ...moved, nodes: { ...moved.nodes, [frame.id]: { ...moved.nodes[frame.id], children: [...moved.nodes[frame.id].children, loose.id] } } }
  expect(outcome(() => validateStructure(duplicated))).toBe('图层结构包含无效或重复引用；本次操作未应用')
  expect(outcome(() => validateMovedStructure(doc, duplicated, [loose.id], frame.id, parents))).toBe('图层结构包含无效或重复引用；本次操作未应用')
  // Outside them is out of the contract: the whole-document check rejects the
  // orphan, the scoped check was not told about that list.
  const orphaned: DesignDocument = { ...moved, pages: [moved.pages[0], { ...moved.pages[1], children: [] }] }
  expect(outcome(() => validateStructure(orphaned))).toBe('存在未归属页面的图层；本次操作未应用')
  expect(outcome(() => validateMovedStructure(doc, orphaned, [loose.id], frame.id, parents))).toBe('ok')
})

test('the scoped check reads the changed lists and the moved nodes, not every node', () => {
  const doc = blank('Large'), page = doc.pages[0]
  const source = node('frame', 0, 0, 500, 500), target = node('frame', 600, 0, 500, 500), keep = node('frame', 1200, 0, 500, 500)
  doc.nodes = { [source.id]: source, [target.id]: target, [keep.id]: keep }
  page.children = [source.id, target.id, keep.id]; source.children = []; target.children = []; keep.children = []
  // Three moved frames with a few leaves each, next to a large untouched frame.
  const moving: string[] = []
  for (let i = 0; i < 3; i++) {
    const group = node('group', 10, 10 + i * 40, 100, 30); group.children = []
    doc.nodes[group.id] = group; source.children.push(group.id); moving.push(group.id)
    for (let j = 0; j < 5; j++) { const leaf = node('rectangle', j * 12, 0, 10, 20); doc.nodes[leaf.id] = leaf; group.children.push(leaf.id) }
  }
  for (let i = 0; i < 20000; i++) {
    const leaf = node('rectangle', (i % 50) * 10, Math.floor(i / 50) * 10, 8, 8)
    doc.nodes[leaf.id] = leaf; keep.children.push(leaf.id)
  }
  const parents = allParents(doc)
  const next = relocate(doc, moving, target.id, parents)
  const counted = (document: DesignDocument) => {
    let reads = 0
    const nodes = new Proxy(document.nodes, { get(table, key) { reads++; return table[key as string] } })
    return { document: { ...document, nodes }, reads: () => reads }
  }
  const whole = counted(next); validateStructure(whole.document)
  const scoped = counted(next); validateMovedStructure(doc, scoped.document, moving, target.id, parents)
  console.info('MOVED_STRUCTURE_READS', JSON.stringify({ nodes: Object.keys(doc.nodes).length, whole: whole.reads(), scoped: scoped.reads() }))
  expect(whole.reads()).toBeGreaterThanOrEqual(20000)
  expect(scoped.reads()).toBeLessThan(200)
})
