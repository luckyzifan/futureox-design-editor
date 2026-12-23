// node --import ./scripts/node-ts-local-resolver.mjs scripts/benchmark-op-sync-structural.mjs
// Warm CPU timings of one committed structural edit compiled to graph ops: this
// revision against the pinned revision that preceded the change. Structural is
// the path compile() takes after every fast path declined: delete, paste,
// duplicate, group, ungroup and reparent. The pinned module is read from Git,
// and both must compile the same ops on the same documents before anything is
// timed. Each side then walks its own chain from the same frozen document: the
// case's edit, an edit that restores the target, the case's edit on the next
// target, and so on, so every timed edit sees the same node count and every
// `before` is the published result of an earlier edit, as in a session.
// SIZES=20000,100000, ROUNDS=16 and WARMUP=5 change the run; the minimum and
// the median of the timed calls are reported. A third copy of each module text
// marks the path taken and splits compile() into regions, and the run refuses
// a case whose timed edits do not all return ops from compile(). This is
// neither Electron, WASM, a frame time nor an input latency.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'
import * as candidate from '../src/kernel/op-sync.ts'
import { applyDocumentPatch, inheritDocumentTransition } from '../src/document-patch.ts'
import { captureImmutableTransition, freezeOwnedDocument, immutableDocument } from '../src/immutable-document.ts'
import { blank, node } from '../src/model.ts'
import { isMainScript } from '../../../scripts/lib/invoked.mjs'

const base = '50df0c5858726f0874ee99f36ed41edca607704d'
/** Timed edits per side and chain. */
const ROUNDS = Number(process.env.ROUNDS ?? 16)
/** Edits left out at the head of every chain, counted or not. */
const WARMUP = Number(process.env.WARMUP ?? 5)
/** Regions of compile(), in order; what they leave is the rest of the call.
 * `scope` is the diff reading the candidate adds; the pinned text has none. */
const REGIONS = ['augmentBefore', 'scope', 'augmentAfter', 'simConstruct', 'removedScan', 'classify', 'removal', 'insert', 'reorderSweep', 'verify']
/** Page of boards: frame → group → group → leaf, and one board of loose leaves. */
const SHAPES = {
  20000: { boards: 10, outer: 8, inner: 10, leaves: 24, flat: 200 },
  100000: { boards: 10, outer: 10, inner: 20, leaves: 50, flat: 500 },
}

const cwd = fileURLToPath(new URL('../../..', import.meta.url))
const here = pathToFileURL(fileURLToPath(new URL('../src/kernel/', import.meta.url)))
const compileKey = (api, before, after) => {
  const result = api.compileEditOps(before, after)
  return result.mode === 'ops' ? 'ops:' + JSON.stringify(result.ops) : 'replace:' + result.reason
}

/** Every anchor must match exactly once, so a drifted source fails here
 * instead of attributing time to the wrong region. */
function instrument(source) {
  const once = (anchor, text) => {
    assert.equal(source.split(anchor).length, 2, `anchor matched ${source.split(anchor).length - 1} times: ${JSON.stringify(anchor)}`)
    source = source.replace(anchor, () => text)
  }
  const took = (anchor, name) => once(anchor, anchor.replace('return ', `{ __trace.path = '${name}'; return `) + ' }')
  const close = (anchor, name) => once(anchor, `  __lap('${name}')\n` + anchor)
  once('if(pose){', "if(pose){__trace.path='pose';")
  // Returns of compileEditOps, by the path that took them.
  took("if (!equalValue(beforeBase, afterBase)) return replacement('document metadata changed')\n", 'replace:metadata')
  took("if (appended) return { mode: 'ops', ops: appended }\n", 'single-leaf-append')
  took("if (complete) return { mode: 'ops', ops }\n", 'local-scalar')
  took("if (poses) return { mode: 'ops', ops: poses }\n", 'sparse-transforms')
  took('if (unmoved) return unmoved\n', 'unmoved-content')
  took('if (stable) return stable\n', 'stable-node')
  took('if (reordered) return reordered\n', 'child-reorder')
  // The candidate reads the diff before it walks; the pinned head builds both spaces.
  const scoped = source.includes('const scoped = scopeStructure(before, after, patch, index)')
  once(`return compile(before, after${scoped ? ', patch' : ''})\n`, "const started = performance.now()\nconst structural = compile(before, after" + (scoped ? ', patch' : '') + ")\n__trace.compile += performance.now() - started\n__trace.path = 'compile'\nreturn structural\n")
  took('return replacement(`compile failed: ${String(error)}`)\n', 'replace:compile-failed')
  // Regions of compile(), in execution order: each marker closes the region
  // before it and opens the next.
  const scan = '  for (const id of from.entries.keys()) if (!to.entries.has(id)) removed.push(id)\n'
  if (scoped) {
    once('  const index = augment(before)\n', '  __mark()\n  const index = augment(before)\n  __lap(\'augmentBefore\')\n')
    close('  const from: Walked = scoped ? scoped.from : index\n', 'scope')
  } else {
    once('  const from = augment(before)\n', '  __mark()\n  const from = augment(before)\n  __lap(\'augmentBefore\')\n')
    close('  const sim = new StructureSim(from.entries)\n', 'augmentAfter')
  }
  if (scoped) close('  const sim: Sim = scoped ? scoped.sim : new StructureSim(index.entries)\n', 'augmentAfter')
  close(scan, 'simConstruct')
  once(scan, scan + "  __lap('removedScan')\n")
  close('  const removalOps: Op[] = []\n', 'classify')
  close('  const insertOps: Op[] = []\n', 'removal')
  close('  const reorderSweep: Op[] = []\n', 'insert')
  close('  for (const id of to.entries.keys()) if (!sim.has(id))', 'reorderSweep')
  close('  const ops = [...removalOps, ...insertOps, ...reorderSweep, ...scalar]\n', 'verify')
  return "const __trace = { path: '', compile: 0 }\nfunction __mark() { __trace.at = performance.now() }\nfunction __lap(name) { const now = performance.now(); __trace[name] = (__trace[name] ?? 0) + now - __trace.at; __trace.at = now }\n"
    + source + '\nexport { __trace }\n'
}

async function load(source, transform = text => text) {
  const specifiers = source.match(/from '(\.\.?\/[^']+)'/g) ?? []
  // The pinned module keeps its relative imports; they resolve against this checkout.
  const rooted = source.replace(/from '(\.\.?\/[^']+)'/g, (_, specifier) => `from '${new URL(specifier + '.ts', here).href}'`)
  const text = transform(rooted)
  assert.equal((text.match(/from 'file:/g) ?? []).length, specifiers.length, 'every relative import was rooted')
  return import('data:text/javascript;base64,' + Buffer.from(stripTypeScriptTypes(text)).toString('base64'))
}
const pinnedText = execFileSync('git', ['show', base + ':frontend/design-client/src/kernel/op-sync.ts'], { cwd, encoding: 'utf8' })
const candidateText = readFileSync(new URL('../src/kernel/op-sync.ts', import.meta.url), 'utf8')

function synthetic({ boards, outer, inner, leaves, flat }) {
  const nodes = {}
  const add = (id, kind, children) => { const made = node(kind); made.id = id; made.children = children; nodes[id] = made; return id }
  const page = []
  for (let b = 0; b < boards; b++) {
    const outers = []
    for (let g = 0; g < outer; g++) {
      const inners = []
      for (let h = 0; h < inner; h++) {
        const id = `b${b}/g${g}/h${h}`
        inners.push(add(id, 'group', Array.from({ length: leaves }, (_, l) => add(`${id}/l${l}`, 'rectangle', []))))
      }
      outers.push(add(`b${b}/g${g}`, 'group', inners))
    }
    page.push(add(`b${b}`, 'frame', outers))
  }
  page.push(add('flat', 'frame', Array.from({ length: flat }, (_, l) => add(`flat/l${l}`, 'rectangle', []))))
  const document = blank('op-sync structural')
  document.id = 'structural'
  document.pages[0].id = 'page'
  document.pages[0].children = page
  document.nodes = nodes
  assert.ok(freezeOwnedDocument(document), 'the synthetic document freezes')
  return document
}
const without = (list, id) => list.filter(child => child !== id)
const withAt = (list, at, ...ids) => [...list.slice(0, at), ...ids, ...list.slice(at)]
const withoutAt = (list, at, count) => [...list.slice(0, at), ...list.slice(at + count)]
const subtree = (nodes, id) => [id, ...nodes[id].children.flatMap(child => subtree(nodes, child))]
const removed = (ids) => Object.fromEntries(ids.map(id => [id, null]))
const relisted = (record, children) => ({ ...record, children })
const leaf = (id) => ({ ...node('rectangle'), id, children: [] })
const group = (id, children) => ({ ...node('group'), id, children })

/** The case's edit on target `t`, then the edit that puts the target back.
 * Both are built from the untouched document. */
function edits(shape, t) {
  const { boards, outer, inner, leaves, flat } = shape
  const board = `b${t % boards}`, other = `b${(t + 1) % boards}`
  const outerGroup = `b${t % boards}/g${t % outer}`, innerGroup = `${outerGroup}/h${t % inner}`
  return {
    'delete-leaf': nodes => {
      const target = `${innerGroup}/l${leaves >> 1}`
      return [{ [target]: null, [innerGroup]: relisted(nodes[innerGroup], without(nodes[innerGroup].children, target)) },
        { [target]: nodes[target], [innerGroup]: nodes[innerGroup] }]
    },
    'delete-group': nodes => {
      const gone = subtree(nodes, outerGroup)
      return [{ [board]: relisted(nodes[board], without(nodes[board].children, outerGroup)), ...removed(gone) },
        { [board]: nodes[board], ...Object.fromEntries(gone.map(id => [id, nodes[id]])) }]
    },
    'paste-200': nodes => {
      const root = `p${t}`, added = { [root]: group(root, []) }, at = nodes[innerGroup].children.length >> 1
      for (let h = 0; h < 20; h++) {
        const id = `${root}/h${h}`
        added[root].children.push(id)
        added[id] = group(id, [])
        for (let l = 0; l < (h < 19 ? 9 : 8); l++) { const target = `${id}/l${l}`; added[id].children.push(target); added[target] = leaf(target) }
      }
      assert.equal(Object.keys(added).length, 200)
      return [{ [innerGroup]: relisted(nodes[innerGroup], withAt(nodes[innerGroup].children, at, root)), ...added },
        { [innerGroup]: nodes[innerGroup], ...removed(Object.keys(added)) }]
    },
    'duplicate-group': nodes => {
      const copy = `d${t}`, children = nodes[innerGroup].children
      const added = { [copy]: { ...nodes[innerGroup], id: copy, children: children.map((_, l) => `${copy}/l${l}`) } }
      children.forEach((target, l) => { added[`${copy}/l${l}`] = { ...nodes[target], id: `${copy}/l${l}` } })
      const at = nodes[outerGroup].children.indexOf(innerGroup) + 1
      return [{ [outerGroup]: relisted(nodes[outerGroup], withAt(nodes[outerGroup].children, at, copy)), ...added },
        { [outerGroup]: nodes[outerGroup], ...removed(Object.keys(added)) }]
    },
    'group-50': nodes => {
      const id = `grp${t}`, at = (50 * t) % (flat - 49), taken = nodes.flat.children.slice(at, at + 50)
      return [{ [id]: group(id, taken), flat: relisted(nodes.flat, withAt(withoutAt(nodes.flat.children, at, 50), at, id)) },
        { [id]: null, flat: nodes.flat }]
    },
    ungroup: nodes => {
      const at = nodes[outerGroup].children.indexOf(innerGroup)
      return [{ [innerGroup]: null, [outerGroup]: relisted(nodes[outerGroup], withAt(withoutAt(nodes[outerGroup].children, at, 1), at, ...nodes[innerGroup].children)) },
        { [innerGroup]: nodes[innerGroup], [outerGroup]: nodes[outerGroup] }]
    },
    reparent: nodes => {
      const at = nodes[other].children.length >> 1
      return [{ [outerGroup]: relisted(nodes[outerGroup], without(nodes[outerGroup].children, innerGroup)),
        [other]: relisted(nodes[other], withAt(nodes[other].children, at, innerGroup)) },
        { [outerGroup]: nodes[outerGroup], [other]: nodes[other] }]
    },
  }
}

/** One committed edit, published the way the editor publishes it: the
 * producer records the changed ids and the publication freezes only those
 * records over the immutable base, so the diff is witnessed. */
function publish(before, changes) {
  const patch = { nodes: changes, fields: {} }
  const draft = applyDocumentPatch(before, patch)
  const after = captureImmutableTransition(before, draft, Object.keys(patch.nodes))
  assert.ok(after && immutableDocument(after), 'the edit publishes as an immutable document')
  inheritDocumentTransition(draft, after)
  return after
}

/** Compile every edit of one chain. The case's own edits are timed; the
 * restores between them are compiled but not timed. `step` counts the
 * case's edits from the head of the chain, warm-up ones included. Each
 * edit ends its job, as in the editor: the diff witnesses hold the previous
 * document through a WeakRef, and a dereferenced target stays alive until
 * the job ends, so one synchronous chain would retain every document. */
async function walk(api, first, patches, visit) {
  let current = first
  for (let step = 0; step < patches.length; step++) {
    for (const [patch, timed] of [[patches[step][0], true], [patches[step][1], false]]) {
      const after = publish(current, patch)
      const start = performance.now()
      const result = api.compileEditOps(current, after)
      const ms = performance.now() - start
      visit?.({ step, timed, before: current, after, result, ms })
      current = after
      await new Promise(done => setImmediate(done))
    }
  }
}
const middle = xs => xs.slice().sort((a, b) => a - b)[xs.length >> 1]
const stats = xs => ({ min: Math.min(...xs), p50: middle(xs) })
/** The marked copy accumulates; read one call and zero it for the next. */
const zero = trace => { for (const key of Object.keys(trace)) trace[key] = typeof trace[key] === 'number' ? 0 : '' }

if (isMainScript(import.meta.url)) {
  const pinned = await load(pinnedText)
  const marked = { pinned: await load(pinnedText, instrument), candidate: await load(candidateText, instrument) }
  const rows = []
  for (const count of (process.env.SIZES ?? '20000,100000').split(',').map(Number)) {
    const shape = SHAPES[count]
    assert.ok(shape, `no shape for ${count}`)
    const first = synthetic(shape)
    for (const name of Object.keys(edits(shape, 0))) {
      const patches = Array.from({ length: WARMUP + ROUNDS }, (_, t) => edits(shape, t)[name](first.nodes))
      let ops
      // Both modules on the same documents: the same ops or nothing is timed.
      await walk(pinned, first, patches, ({ timed, before, after }) => {
        if (!timed) return
        const expected = compileKey(pinned, before, after)
        assert.ok(expected.startsWith('ops:['), `${name} of ${count} does not compile to ops: ${expected}`)
        assert.equal(compileKey(candidate, before, after), expected, `${name} of ${count} compiles differently`)
        ops = pinned.compileEditOps(before, after).ops.length
      })
      const samples = { pinned: [], candidate: [] }, split = { pinned: {}, candidate: {} }, paths = {}
      // Alternate the sides so drift favours neither.
      for (const [label, api] of [['pinned', pinned], ['candidate', candidate], ['candidate', candidate], ['pinned', pinned]]) {
        await walk(api, first, patches, ({ step, timed, ms }) => { if (timed && step >= WARMUP) samples[label].push(ms) })
        const trace = marked[label].__trace
        // The marked copy is another module instance: warm it as the timed
        // ones were warmed by the check above before its calls are read.
        await walk(marked[label], first, patches, () => zero(trace))
        const calls = []
        await walk(marked[label], first, patches, ({ step, timed, result, ms }) => {
          const kind = `${timed ? 'edit' : 'restore'}:${trace.path}`
          paths[kind] = (paths[kind] ?? 0) + 1
          if (timed) {
            assert.equal(result.mode, 'ops', `${name} of ${count} on ${label}: ${JSON.stringify(result)}`)
            assert.equal(trace.path, 'compile', `${name} of ${count} on ${label} left through ${trace.path}`)
            if (step >= WARMUP) calls.push({ ms, compile: trace.compile, ...Object.fromEntries(REGIONS.map(region => [region, trace[region] ?? 0])) })
          }
          // The marked copy accumulates; read one call and zero it for the next.
          zero(trace)
        })
        // A call the machine preempted would misattribute far more than its own share.
        const kept = calls.filter(call => call.ms <= 2 * Math.min(...calls.map(other => other.ms)))
        split[label] = { calls: calls.length, dropped: calls.length - kept.length }
        for (const region of ['call', 'compile', ...REGIONS])
          split[label][region] = kept.reduce((sum, call) => sum + (region === 'call' ? call.ms : call[region]), 0) / kept.length
      }
      rows.push({ nodes: Object.keys(first.nodes).length, case: name, ops, paths, pinned: stats(samples.pinned), candidate: stats(samples.candidate), split,
        ...(process.env.CALLS ? { samples } : {}) })
      console.error(`${count} ${name}: pinned min ${stats(samples.pinned).min.toFixed(3)} p50 ${stats(samples.pinned).p50.toFixed(3)}; candidate min ${stats(samples.candidate).min.toFixed(3)} p50 ${stats(samples.candidate).p50.toFixed(3)}; heap ${(process.memoryUsage().heapUsed / 1048576).toFixed(0)} MB`)
    }
  }
  console.log(JSON.stringify({ node: process.version, base, units: 'ms per compileEditOps call, warm; min and median of the timed calls; split is the mean of one marked chain, calls above twice the chain minimum dropped', rows }))
}
