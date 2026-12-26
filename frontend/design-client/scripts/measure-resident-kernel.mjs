import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const digest = data => createHash('sha256').update(data).digest('hex')
const measure = fn => {
  const start = performance.now()
  const value = fn()
  return [value, performance.now() - start]
}

// Offline benchmark only. The imported snapshot stays in memory. Use the
// matching build's bindings, not the bindings of the script checkout.
export async function measureResidentKernel(repo, serialized, expectedWasm) {
  const client = path.resolve(repo, 'frontend/design-client')
  const dir = path.join(client, 'src/generated/design-kernel')
  const kernel = await import(pathToFileURL(path.join(dir, 'design_kernel.js')))
  const wasm = await readFile(path.join(dir, 'design_kernel_bg.wasm'))
  assert(digest(wasm) === expectedWasm, 'Desktop and replay WASM differ')
  kernel.initSync({ module: wasm })
  kernel.configure_document_capacity(1024 ** 3)
  const font = await readFile(path.join(client, 'public/fonts/NotoSansSC.ttf'))
  const doc = JSON.parse(serialized), page = doc.pages[0]
  assert(page?.children.length, 'This benchmark requires a populated first page')
  const id = '7e632eca-e59e-45de-a667-395dfe238d32'
  assert(!Object.hasOwn(doc.nodes, id) && !doc.pages.some(p => p.id === id), 'Test shape already exists')
  const shape = { id, kind: 'rectangle', width: 200, height: 100, transform: [1, 0, 0, 1, 20, 40],
    fills: [{ kind: 'solid', color: '#019755' }] }
  const pages = structuredClone(doc.pages)
  pages[0].children.push(id)
  const add = JSON.stringify({ nodes: { [id]: shape }, fields: { pages } })
  const remove = JSON.stringify({ nodes: { [id]: null }, fields: { pages: doc.pages } })
  const view = JSON.stringify({ pageId: page.id, width: 256, height: 128, view: { zoom: 1, x: 0, y: 0 },
    rasterProfile: 'figmaSubpixel' })
  const report = []
  for (let i = 0; i < 3; i++) {
    const engine = new kernel.VectorEngine()
    try {
      engine.load_font(font)
      const [components, fullMs] = measure(() => engine.resolve_components_full(serialized))
      const [layout, layoutMs] = measure(() => engine.resolve_layout(serialized))
      const [, loadMs] = measure(() => engine.load_document(serialized))
      const pixels = () => engine.render_rgba(view)
      const [before, paintMs] = measure(pixels)
      const [inserted, addMs] = measure(() => engine.apply_document_patch_with_damage(add))
      const [during, addPaintMs] = measure(pixels)
      const [deleted, removeMs] = measure(() => engine.apply_document_patch_with_damage(remove))
      const [after, removePaintMs] = measure(pixels)
      const hashes = [components, layout, before, during, after].map(digest)
      assert(hashes[2] === hashes[4] && hashes[2] !== hashes[3], 'Local edit did not change and restore pixels')
      if (i) assert.deepEqual(hashes, report[0].hashes, 'Replay changed output')
      const damage = [inserted, deleted].map(reply => {
        const d = JSON.parse(reply)
        return { full: d.full, rects: d.rects?.length ?? 0 }
      })
      report.push({ fullMs, layoutMs, loadMs, paintMs, addMs, addPaintMs, removeMs, removePaintMs, hashes, damage })
    } finally {
      engine.free()
    }
  }

  // Use the largest first-page frame. Keep the first two samples separately
  // when calculating warm timings. Record whether the scope was admitted.
  const subtreeSize = root => {
    const pending = [root], seen = new Set()
    while (pending.length) {
      const current = pending.pop()
      assert(!seen.has(current), 'Expected a tree of frame children')
      seen.add(current)
      for (const child of doc.nodes[current].children ?? []) pending.push(child)
    }
    return seen.size
  }
  const largest = page.children.filter(key => doc.nodes[key].kind === 'frame')
    .map(key => ({ key, count: subtreeSize(key) })).sort((a, b) => b.count - a.count)[0]
  assert(largest, 'This benchmark requires a frame on the first page')
  const root = doc.nodes[largest.key], resize = [root.width + 24, root.width].map(width =>
    JSON.stringify({ nodes: { [root.id]: { ...root, width } }, fields: {} }))
  const samples = [], engine = new kernel.VectorEngine()
  try {
    engine.load_font(font)
    let state = JSON.parse(engine.resolve_components_full(serialized))
    for (let i = 0; i < 16; i++) {
      const [reply, ms] = measure(() => engine.resolve_components_patch(resize[i % 2], state.receipt))
      state = JSON.parse(reply)
      samples.push({ ms, scoped: state.stats.scoped, roots: state.stats.layoutRoots, hash: digest(reply) })
    }
  } finally {
    engine.free()
  }
  return { report, subtreeNodes: largest.count, samples }
}
