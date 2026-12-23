// node --import ./scripts/node-ts-local-resolver.mjs scripts/benchmark-single-node-lookups.mjs
// Warm CPU timings of two lookups that each answer a question about one node.
//
// A. The Sketch overlay target box, which SketchCanvasOverlay recomputes on
//    every view change and drag pointer move. Before: walk up to the page,
//    build the whole page scene and find the target in it. After:
//    sketchOverlayTarget visits only the target's own page-level root. Both
//    sides receive one parent index, as the component does, and must agree on
//    the page and the box, which the target must have, before anything is
//    timed. scene() still runs over the page's list of roots to filter it, so
//    the after side costs the page roots plus the target's root. SIZES sets
//    the node counts and SHAPES=small-roots,big-roots how many nodes a
//    page-level root holds. Only A runs unless PART includes B; B runs once
//    per size, on the first shape.
// B. The parent radius of selected concentric-corners layers, which
//    CanvasMaterialAndShapeHandlesSvg reads once per selected layer on every
//    hover change. Before: its first-match scan over the pages and every
//    node's children, read verbatim from the pinned revision. Candidate, NOT
//    in the product: the same reads through allParents(doc). A published
//    snapshot carries no transition witness from load until its first edit,
//    and only a witnessed one is cached, so both states are timed and the
//    un-witnessed ones run first: indexing a witnessed successor also indexes
//    the un-witnessed root it descends from.
//
// Each cell alternates the sides from round to round so drift favours neither
// and reports the minimum and the median of the per-call round means. ROUNDS,
// SIZES, SHAPES, SELECTED (selected layer counts) and PART=A,B choose what
// runs. A cell that would take seconds gets fewer rounds and no warm-up, and
// `rounds` is in every row. This is neither Electron, a frame time nor an
// input latency.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { loadavg } from 'node:os'
import { stripTypeScriptTypes } from 'node:module'
import { fileURLToPath } from 'node:url'
import * as candidate from '../src/sketch-overlay-target.ts'
import { allParents, scene } from '../src/geometry.ts'
import { documentTransition, produceNodeTransformsDraft } from '../src/document-patch.ts'
import { freezeOwnedDocument, immutableDocument } from '../src/immutable-document.ts'
import { blank, node } from '../src/model.ts'
import { isMainScript } from '../../../scripts/lib/invoked.mjs'

const base = '50df0c5858726f0874ee99f36ed41edca607704d'
/** Timed rounds per side of a cell. */
const ROUNDS = Number(process.env.ROUNDS ?? 24)
/** Untimed calls per side before a cell that gets every round. */
const WARMUP = 3
/** Calls per round for a side, chosen so one round costs about this. */
const BATCH_MS = 4

const uuid = n => `00000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`
const leaves = ['rectangle', 'ellipse', 'line', 'star', 'polygon']

/** One page of roots, each root frame > groups > leaves, so the middle target
 * is a visible leaf three levels down under visible containers. Only
 * containers get children and every id is a document UUID, so the editor
 * could adopt the document. */
function forest(count, groups, leavesPerGroup) {
  const doc = blank('single node lookups')
  const page = doc.pages[0]
  const deep = []
  let made = 0
  const add = (kind, parent, depth) => {
    const n = node(kind, (made % 7) * 3, depth * 5, 40 + (made % 30), 30 + (made % 20))
    n.id = uuid(made++)
    if (made % 17 === 0) n.visible = false
    if (kind === 'star' || kind === 'polygon') n.points = 5
    if (kind === 'frame' || kind === 'group') n.radii = [made % 13, 0, 0, 0]
    doc.nodes[n.id] = n
    parent.children.push(n.id)
    return n
  }
  while (made < count) {
    const root = add('frame', page, 1)
    for (let g = 0; g < groups && made < count; g++) {
      const group = add('group', root, 2)
      for (let l = 0; l < leavesPerGroup && made < count; l++) {
        const leaf = add(leaves[l % leaves.length], group, 3)
        if (root.visible && group.visible && leaf.visible) deep.push(leaf.id)
      }
    }
  }
  return { doc, page, target: deep[deep.length >> 1] }
}
const shapes = {
  'small-roots': [4, 6],
  'big-roots': [10, 300],
}

/** The lookup SketchCanvasOverlay made before, verbatim. The component read
 * the index from the editor's cached topology, so both sides take one. */
function wholePage(doc, target, parents) {
  let pageId = target
  while (parents.has(pageId)) pageId = parents.get(pageId)
  return { pageId, bounds: scene(doc, pageId).find(e => e.id === target && !e.hidden)?.bounds }
}

async function pinnedParentRadius() {
  const cwd = fileURLToPath(new URL('../../..', import.meta.url))
  const source = execFileSync('git', ['show', `${base}:frontend/design-client/src/CanvasMaterialAndShapeHandlesSvg.tsx`], { cwd, encoding: 'utf8' })
  const start = source.indexOf('function concentricParentRadius(')
  const body = source.slice(start, source.indexOf('\n}\n', start) + 3)
  assert.ok(start > 0 && body.startsWith('function concentricParentRadius(doc: DesignDocument, id: string): number | undefined {'),
    'the pinned component still defines concentricParentRadius')
  // Node cannot load a .tsx module; the function has no runtime imports.
  return import('data:text/javascript;base64,' + Buffer.from(stripTypeScriptTypes('export ' + body)).toString('base64'))
}

/** What concentricParentRadius would have become. Not in the product: the
 * un-witnessed state below is why. */
function indexedParentRadius(doc, id) {
  if (!doc.nodes[id]) return undefined
  const parentId = allParents(doc).get(id)
  const parent = parentId === undefined ? undefined : doc.nodes[parentId]
  if (!parent || parent.kind === 'section' || parent.instance) return 0
  return Math.max(0, parent.radii?.[0] ?? parent.cornerRadius ?? 0)
}

/** One timed round of `calls` calls, as a per-call mean. */
const round = (fn, calls = 1) => { const start = performance.now(); for (let i = 0; i < calls; i++) fn(); return (performance.now() - start) / calls }
const stats = xs => { const s = [...xs].sort((a, b) => a - b); return { min: s[0], p50: s[s.length >> 1] } }
/** A measured per-call cost decides how many rounds a longer cell can afford. */
const roundsFor = oneCallMs => oneCallMs > 3000 ? 1 : oneCallMs > 400 ? 3 : ROUNDS

/** Time `rounds` rounds, alternating which side goes first. A cell with every
 * round is warmed up first and gives each side as many calls per round as
 * cost about BATCH_MS; a long cell takes single calls and no warm-up. */
function compare(before, after, rounds) {
  const full = rounds >= ROUNDS
  const calls = full ? { before: callsFor(before), after: callsFor(after) } : { before: 1, after: 1 }
  for (let i = 0; i < (full ? WARMUP : 0); i++) { before(); after() }
  const samples = { before: [], after: [] }
  for (let r = 0; r < rounds; r++) for (const side of r % 2 ? ['after', 'before'] : ['before', 'after'])
    samples[side].push(round(side === 'before' ? before : after, calls[side]))
  return { rounds, ...calls, before: stats(samples.before), after: stats(samples.after) }
}
function callsFor(fn) {
  return Math.min(500, Math.max(1, Math.round(BATCH_MS / Math.max(1e-4, round(fn)))))
}

if (isMainScript(import.meta.url)) {
  const sizes = (process.env.SIZES ?? '5000,20000,100000').split(',').map(Number)
  const wanted = (process.env.SHAPES ?? Object.keys(shapes).join(',')).split(',')
  const selected = (process.env.SELECTED ?? '1,50,500').split(',').map(Number)
  const parts = (process.env.PART ?? 'A').split(',')
  const pinned = parts.includes('B') ? await pinnedParentRadius() : undefined
  const rows = []
  for (const count of sizes) {
    const cells = parts.includes('A') ? wanted.map(shape => ({ shape, ...forest(count, ...shapes[shape]) })) : [forest(count, ...shapes['small-roots'])]
    for (const [cell, { shape, doc, page, target }] of cells.entries()) {
      assert.equal(Object.keys(doc.nodes).length, count)
      // What the editor adopts: immutable, and un-witnessed until an edit.
      freezeOwnedDocument(doc)
      assert.ok(immutableDocument(doc) && !documentTransition(doc))
      if (parts.includes('A')) {
        const parents = allParents(doc)
        const expected = wholePage(doc, target, parents)
        assert.deepEqual(candidate.sketchOverlayTarget(doc, target, parents), expected, `${shape} of ${count} disagrees`)
        assert.ok(expected.bounds, `${shape} of ${count}: the benchmark target has no box`)
        let pageRoot = target, at = target
        while (parents.has(at)) { pageRoot = at; at = parents.get(at) }
        rows.push({ part: 'A', shape, nodes: count, pageEntries: scene(doc, page.id).length, pageRoots: page.children.length,
          targetRootEntries: scene(doc, page.id, new Set([pageRoot])).length,
          ...compare(() => wholePage(doc, target, parents), () => candidate.sketchOverlayTarget(doc, target, parents), ROUNDS) })
      }
      if (!parts.includes('B') || cell > 0) continue
      const table = Object.keys(doc.nodes)
      const layers = k => Array.from({ length: k }, (_, i) => table[Math.floor((i + 0.5) * table.length / k)])
      const scan = (d, ids) => { for (const id of ids) pinned.concentricParentRadius(d, id) }
      const index = (d, ids) => { for (const id of ids) indexedParentRadius(d, id) }
      let one = 0
      // Un-witnessed, so every indexed call rebuilds: all of it before any
      // witnessed successor exists.
      for (const k of selected) {
        const ids = layers(k)
        for (const id of ids.slice(0, 12)) assert.equal(indexedParentRadius(doc, id), pinned.concentricParentRadius(doc, id))
        const cell = compare(() => scan(doc, ids), () => index(doc, ids), roundsFor(one * k))
        one ||= cell.before.p50 / k
        rows.push({ part: 'B', state: 'un-witnessed', nodes: count, selected: k, ...cell })
      }
      // One layer whose parent sits at either end of the node table, to show
      // whether the first-match scan depends on where the parent is.
      const groups = table.filter(id => doc.nodes[id].children.length)
      for (const [parent, at] of [[groups[0], 'first in table'], [groups.at(-1), 'last in table']]) {
        const id = doc.nodes[parent].children[0]
        rows.push({ part: 'B', state: 'un-witnessed', nodes: count, selected: 1, parent: at,
          ...compare(() => pinned.concentricParentRadius(doc, id), () => indexedParentRadius(doc, id), ROUNDS) })
      }
      // The first edit witnesses its snapshot.
      const moved = [...doc.nodes[target].transform]
      moved[4] += 7
      const edited = produceNodeTransformsDraft(doc, { [target]: moved })
      assert.ok(immutableDocument(edited) && documentTransition(edited), 'the first edit is what witnesses a snapshot')
      const firstEver = round(() => indexedParentRadius(edited, table[0]))
      for (const k of selected) {
        const ids = layers(k)
        rows.push({ part: 'B', state: 'witnessed', nodes: count, selected: k,
          ...compare(() => scan(edited, ids), () => index(edited, ids), roundsFor(one * k)) })
      }
      // First call on a fresh edited snapshot with the root already indexed,
      // both sides. Both read the node table first, and the table of a fresh
      // snapshot is materialised by its first read, so that read is timed too.
      const id = table[0], fresh = { scan: [], index: [], nodeRead: [] }
      let next
      for (let r = 0; r < ROUNDS; r++) {
        moved[4] += 1
        next = produceNodeTransformsDraft(edited, { [target]: moved })
        fresh.scan.push(round(() => pinned.concentricParentRadius(next, id)))
        moved[4] += 1
        next = produceNodeTransformsDraft(edited, { [target]: moved })
        fresh.index.push(round(() => indexedParentRadius(next, id)))
        moved[4] += 1
        next = produceNodeTransformsDraft(edited, { [target]: moved })
        fresh.nodeRead.push(round(() => next.nodes[id]))
      }
      rows.push({ part: 'B', state: 'witnessed', nodes: count, selected: 1, rounds: ROUNDS,
        note: 'first call on a fresh edited snapshot, root already indexed',
        fresh: Object.fromEntries(Object.entries(fresh).map(([side, xs]) => [side, stats(xs)])), firstEver })
    }
  }
  console.log(JSON.stringify({ node: process.version, base, loadavg: loadavg().map(v => +v.toFixed(2)),
    units: 'ms per call, warm, min and median of round means', rows }))
}
