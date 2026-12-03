// Run in its own Bun process. Document capacity is pinned for the lifetime of the WASM module.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { pinDocumentCapacity } from '../src/document-capacity.ts'
import { blank, node } from '../src/model.ts'
import { initializePicking, kernelSpatialDocument } from '../src/kernel/picking.ts'
import { freezeOwnedDocument } from '../src/immutable-document.ts'
import { interactionPatchedDocument } from '../src/kernel/interaction-document-source.ts'
import { spatial_projections_json } from '../src/generated/design-kernel/design_kernel.js'

const { documentBytes } = pinDocumentCapacity(32768)
await initializePicking({
  wasm: await readFile(new URL('../public/kernel/design_kernel_bg.wasm', import.meta.url)),
  font: await readFile(new URL('../public/fonts/NotoSansSC.ttf', import.meta.url)),
})
const doc = blank('中文'), shape = node('rectangle', 0, 0, 30, 30)
doc.schemaVersion = 38
doc.pages[0].children = [shape.id]
doc.nodes[shape.id] = shape
const size = value => Buffer.byteLength(JSON.stringify(value))
// An inert JSON field still counts against the exact UTF-8 wire limit.
doc.padding = ''
doc.padding = 'z'.repeat(documentBytes - size(doc) - 2)
assert.ok(freezeOwnedDocument(doc))
assert.equal(kernelSpatialDocument(doc), doc)
assert.equal(spatial_projections_json(JSON.stringify(doc), true), '2')
for (const [delta, x] of [[-1, 12], [0, 123], [1, 1234]]) {
  const pose = interactionPatchedDocument(doc, { [shape.id]: { transform: [1, 0, 0, 1, x, 0] } })
  assert.equal(size(pose), documentBytes + delta)
  if (delta <= 0) assert.equal(kernelSpatialDocument(pose), pose)
  else assert.throws(() => kernelSpatialDocument(pose), /DOCUMENT_RESOURCE_LIMIT/)
  console.log(size(pose), delta <= 0 ? 'admitted' : 'rejected')
}
