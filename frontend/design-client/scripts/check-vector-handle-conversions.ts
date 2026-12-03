import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { basename, extname } from 'node:path'
import { apply, inverse, worldMatrix } from '../src/geometry'
import { freezeOwnedDocument } from '../src/immutable-document'
import { importFig } from '../src/import-fig'
import { import_sketch_json } from '../src/generated/design-kernel/design_kernel'
import { initializePicking } from '../src/kernel/picking'
import { PoseTopology } from '../src/kernel/translation-preview'
import { constrainToAngles } from '../src/pen-geometry'
import type { DesignDocument, Point } from '../src/model'

const paths = process.argv.slice(2)
assert.ok(paths.length > 0 && paths.every(path => /\.(?:fig|sketch)$/i.test(path)), 'Supply .fig or .sketch input files')
await initializePicking({
  wasm: readFileSync(new URL('../public/kernel/design_kernel_bg.wasm', import.meta.url)),
  font: readFileSync(new URL('../public/fonts/NotoSansSC.ttf', import.meta.url)),
})

for (const path of paths) {
  const source = readFileSync(path)
  const doc: DesignDocument = extname(path).toLowerCase() === '.fig'
    ? importFig(source).document : JSON.parse(import_sketch_json(source)).document
  assert.ok(freezeOwnedDocument(doc))
  const parents = new PoseTopology(doc)
  let depth = 0, target = ''
  function inspect(id: string, level: number) {
    const item = doc.nodes[id]
    if (item.network?.vertices.length && level > depth) { depth = level; target = id }
    for (const child of item.children) inspect(child, level + 1)
  }
  for (const page of doc.pages) for (const id of page.children) inspect(id, 1)
  assert.ok(target, 'No editable vector found')

  const anchor = doc.nodes[target].network!.vertices[0]
  const pointer = { x: 30.5, y: -9.75 }, start = { x: -4, y: 19 }
  // Include each old conversion in the output so its work is observable.
  const old = () => [
    apply(inverse(worldMatrix(doc, target)), pointer),
    apply(inverse(worldMatrix(doc, target)), start),
    apply(inverse(worldMatrix(doc, target)), constrainToAngles(apply(worldMatrix(doc, target), anchor), pointer)),
  ]
  const indexed = () => {
    const matrix = worldMatrix(doc, target, parents), local = inverse(matrix)
    return [apply(local, pointer), apply(local, start), apply(local, constrainToAngles(apply(matrix, anchor), pointer))]
  }
  const samples = 10
  function measure(convert: () => Point[]) {
    const started = performance.now()
    const points = Array.from({ length: samples }, convert)
    return { elapsedMs: performance.now() - started, points }
  }
  const baseline = measure(old), candidate = measure(indexed)
  assert.deepEqual(candidate.points, baseline.points)
  console.log(JSON.stringify({ file: basename(path), nodes: Object.keys(doc.nodes).length, depth, samples,
    oldMs: baseline.elapsedMs, indexedMs: candidate.elapsedMs }))
}
