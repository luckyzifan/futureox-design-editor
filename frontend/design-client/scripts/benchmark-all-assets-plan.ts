// The real Sketch importer, Editor and synchronous AllAssetsExport planner.
// Run this same file from each checkout's scripts directory to compare outputs.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { planAllAssets } from '../src/all-assets-plan'
import { Editor } from '../src/engine'
import { import_sketch_json } from '../src/generated/design-kernel/design_kernel'
import { immutableDocument } from '../src/immutable-document'
import { initializePicking } from '../src/kernel/picking'
import { blank, type DesignDocument } from '../src/model'

const sha256 = (value: string | Uint8Array) => createHash('sha256').update(value).digest('hex')
const wasm = readFileSync(new URL('../public/kernel/design_kernel_bg.wasm', import.meta.url))
await initializePicking({ wasm, font: readFileSync(new URL('../public/fonts/NotoSansSC.ttf', import.meta.url)) })
const batchControls = process.argv.includes('--batch-controls')

function measure(editor: Editor, expectedTasks: number) {
  const { doc, page, version } = editor.snapshot()
  const input = { scope: 'document' as const, pageId: page, revision: version }
  const batchSize = batchControls && (immutableDocument(doc) || expectedTasks === 1) ? 128 : 1
  const warmups = batchSize === 1 ? 3 : batchSize
  const sampleCount = batchSize === 1 ? 15 : 33
  function run(repeats = 1) {
    const start = performance.now()
    let plan = planAllAssets(doc, input)
    for (let i = 1; i < repeats; i++) plan = planAllAssets(doc, input)
    return { ms: (performance.now() - start) / repeats, plan }
  }
  const first = run()
  assert.equal(first.plan.tasks.length, expectedTasks)
  const hash = sha256(JSON.stringify(first.plan))
  run(warmups)
  const samples = []
  for (let i = 0; i < sampleCount; i++) {
    const { ms, plan } = run(batchSize)
    assert.equal(sha256(JSON.stringify(plan)), hash)
    samples.push(ms)
  }
  samples.sort((a, b) => a - b)
  return {
    tasks: expectedTasks, executable: first.plan.tasks.filter(task => task.executable).length,
    planSha256: hash, immutable: immutableDocument(doc), firstMs: first.ms,
    warmups, samples: sampleCount, batchSize, p50Ms: samples[Math.floor(sampleCount / 2)],
    p95Ms: samples[Math.ceil(sampleCount * 0.95) - 1],
  }
}

const fixtures = [
  { path: 'sketch-public-20261105/ui-design-kit/[Legacy] WFP Icons.sketch', tasks: 100 },
  { path: 'user-regression-20261109/117.sketch', tasks: 2 },
  { path: 'sketch-public-20261105/ui-design-kit/Emergency icons.sketch', tasks: 1, singlePresetControl: true },
]
const requestedFile = process.argv.find(arg => arg.startsWith('--fixture='))?.slice('--fixture='.length)
const selected = requestedFile === undefined ? fixtures : fixtures.filter(fixture => fixture.path.endsWith('/' + requestedFile))
assert.ok(selected.length, 'Choose a fixture filename from the benchmark corpus')
const results = []
for (const { path, tasks, singlePresetControl } of selected) {
  const bytes = readFileSync(new URL(`../../../testing/fixtures/${path}`, import.meta.url))
  const imported: DesignDocument = JSON.parse(import_sketch_json(bytes)).document
  if (singlePresetControl) {
    // Keep the public small file's geometry and one of its six authored SVG presets.
    const ids = Object.keys(imported.nodes).filter(id => imported.nodes[id].exportSettings?.length).sort()
    assert.equal(ids.length, 6)
    for (const id of ids.slice(1)) delete imported.nodes[id].exportSettings
  }
  // File adoption assigns a new local document ID. Pin it for whole-plan hash comparisons.
  imported.id = '11111111-1111-4111-8111-111111111111'
  const editor = new Editor(blank())
  try {
    assert.ok(editor.load(imported))
    const opened = measure(editor, tasks)
    const ids = Object.keys(editor.state.doc.nodes).sort()
    const id = ids.find(id => editor.state.doc.nodes[id].exportSettings?.length)!
    assert.ok(id)
    const name = editor.state.doc.nodes[id].name + ' (renamed)'
    editor.update([id], { name }, '重命名图层')
    assert.equal(editor.state.doc.nodes[id].name, name)
    const renamed = measure(editor, tasks)
    results.push({ path, singlePresetControl, sourceSha256: sha256(bytes), nodes: ids.length, opened, renamed })
  } finally {
    editor.dispose()
  }
}
console.log(JSON.stringify({ wasmSha256: sha256(wasm), results }, null, 2))
