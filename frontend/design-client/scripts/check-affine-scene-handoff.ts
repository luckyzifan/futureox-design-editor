import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { CanvasSceneSnapshots } from '../src/canvas-scene-snapshots'
import { scene } from '../src/geometry'
import { freezeOwnedDocument } from '../src/immutable-document'
import { importFig } from '../src/import-fig'
import { interactionPatchedDocument } from '../src/kernel/interaction-document-source'
import { initializePicking } from '../src/kernel/picking'
import type { Matrix } from '../src/model'
import { producePoseDocument } from '../src/pose-document'

const [filename, layerName] = process.argv.slice(2)
assert.ok(filename && layerName, 'Supply a .fig file and the exact name of a top-level frame')
await initializePicking({
  wasm: readFileSync(new URL('../public/kernel/design_kernel_bg.wasm', import.meta.url)),
  font: readFileSync(new URL('../public/fonts/NotoSansSC.ttf', import.meta.url)),
})
const input = readFileSync(filename), document = importFig(input).document
const page = document.pages.find(p => p.children.some(id => document.nodes[id]?.name === layerName))
assert.ok(page)
const id = page.children.find(id => document.nodes[id].name === layerName)!
const layer = document.nodes[id], other = page.children.find(key => key !== id && document.nodes[key]?.visible)
assert.ok(other && layer.visible && freezeOwnedDocument(document))
const snapshots = new CanvasSceneSnapshots()
snapshots.begin({}, 1, page.id, true)
const initial = snapshots.currentScene(document, page.id)
const selection = [id, ...layer.children.slice(0, 1), other]
const [a, b, c, d, x, y] = layer.transform, cx = layer.width / 2, cy = layer.height / 2
function rotated(radians: number): Matrix {
  const cos = Math.cos(radians), sin = Math.sin(radians)
  const xx = cos * a - sin * b, xy = cos * c - sin * d
  const yx = sin * a + cos * b, yy = sin * c + cos * d
  return [xx, yx, xy, yy, x + (a - xx) * cx + (c - xy) * cy, y + (b - yx) * cx + (d - yy) * cy]
}
const samplesMs: number[] = []
let reusedOtherRoot = 0
const oracle = createHash('sha256')
const angles = [.16, -.16, .22, .04, -.09, .28, .38, -.41, .1, .47, -.18, -.22]
for (const [index, angle] of angles.entries()) {
  const committed = producePoseDocument(document, { [id]: { transform: rotated(angle + .001) } }, true)!
  const screen = interactionPatchedDocument(document, { [id]: { transform: rotated(angle) } })
  snapshots.currentScene(committed, page.id)
  const start = performance.now()
  const displayed = snapshots.displayedScene(screen, page.id)!
  const picked = displayed.selected(selection)
  if (index >= 2) samplesMs.push(performance.now() - start)
  if (displayed.entry(other) === initial.entry(other)) reusedOtherRoot++
  const cold = scene(screen, page.id)
  assert.deepEqual(displayed.entries, cold)
  assert.deepEqual(picked, cold.filter(entry => selection.includes(entry.id)))
  // UUIDs are assigned on import. Geometry in painter order remains comparable
  // across separate processes and independently imported copies of this file.
  for (const entry of cold)
    oracle.update(JSON.stringify([document.nodes[entry.id].name, entry.depth, entry.matrix, entry.bounds, entry.hitBounds, entry.locked]))
}
console.log(JSON.stringify({ source: createHash('sha256').update(input).digest('hex'), nodes: Object.keys(document.nodes).length,
  roots: page.children.length, visible: initial.entries.length, poses: angles.length,
  geometry: oracle.digest('hex'), reusedOtherRoot, samplesMs }))
