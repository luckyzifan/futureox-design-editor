// Optional public USWDS library regression. Supply SKETCH_OFFICIAL_DIR and
// SKETCHTOOL, then run this file with scripts/run-test.mjs.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { strFromU8, unzipSync } from 'fflate'
import init, { export_sketch_json, import_sketch_json } from '../src/generated/design-kernel/design_kernel.js'

const { SKETCH_OFFICIAL_DIR, SKETCHTOOL, FUTUREOX_TEST_RUN_DIR } = process.env
assert(SKETCH_OFFICIAL_DIR && SKETCHTOOL && FUTUREOX_TEST_RUN_DIR, 'Supply the official library and sketchtool under scripts/run-test.mjs')
const file = join(SKETCH_OFFICIAL_DIR, 'uswds.sketch')
const hash = bytes => createHash('sha256').update(bytes).digest('hex')
const original = readFileSync(file)
assert.equal(hash(original), 'e0d8642c959245b013d7dcc44ec61b461ae5de6a277aad328eb4c305d22ab33f')
const wasm = readFileSync(new URL('../public/kernel/design_kernel_bg.wasm', import.meta.url))
await init({ module_or_path: wasm })
const read = bytes => JSON.parse(import_sketch_json(bytes))

function unresolvedSwaps(bytes) {
  const masters = new Set()
  const swaps = []
  function visit(layer) {
    if (layer._class === 'symbolMaster') masters.add(layer.symbolID.toUpperCase())
    for (const swap of layer.overrideValues ?? []) {
      if (swap.overrideName.endsWith('_symbolID') && swap.value)
        swaps.push([layer.do_objectID, swap.overrideName, swap.value])
    }
    for (const child of layer.layers ?? []) visit(child)
  }
  const pages = unzipSync(bytes, { filter: f => f.name.startsWith('pages/') && f.name.endsWith('.json') })
  for (const page of Object.values(pages)) visit(JSON.parse(strFromU8(page)))
  return swaps.filter(([, , target]) => !masters.has(target.toUpperCase())).map(value => JSON.stringify(value)).sort()
}

const source = unresolvedSwaps(original)
assert.equal(source.length, 60)
const { document, warnings } = read(original)
assert(warnings.some(message => message.includes('334AB8D7-4536-479D-A3F4-64376E65BC45')))
assert.equal(document.pages.length, 36)
const count = Object.keys(document.nodes).length
assert.equal(count, 6530)
document.pages[0].name = 'Edited USWDS page'
const candidate = export_sketch_json(JSON.stringify(document))
assert.deepEqual(unresolvedSwaps(candidate), source)
const out = join(FUTUREOX_TEST_RUN_DIR, 'uswds-candidate.sketch')
const migrated = join(FUTUREOX_TEST_RUN_DIR, 'uswds-native.sketch')
writeFileSync(out, candidate, { flag: 'wx' })
execFileSync(SKETCHTOOL, ['migrate', out, '--output=' + migrated], { timeout: 60000 })
const saved = readFileSync(migrated)
assert.deepEqual(unresolvedSwaps(saved), source)
const reopened = read(saved).document
assert.equal(reopened.pages[0].name, document.pages[0].name)
assert.equal(reopened.pages.length, 36)
assert.equal(hash(readFileSync(file)), hash(original))
console.log(JSON.stringify({ wasm: hash(wasm), original: hash(original), edited: hash(candidate),
  reopened: hash(saved), pages: 36, nodes: count, unresolved: source.length }))
