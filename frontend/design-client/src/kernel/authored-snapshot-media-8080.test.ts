import { setFlagsFromString } from 'node:v8'
import { runInNewContext } from 'node:vm'
import { expect, test } from 'vitest'
import { emptySystem } from '../design-system'
import { serializeDocumentJson } from '../document-compact-json'
import { blank, node, paint, stroke, type Paint } from '../model'
import { readAuthoredSnapshot } from './authored-snapshot'

function heapSampler() {
  const gc = (globalThis as { gc?: () => void }).gc ?? (() => {
    setFlagsFromString('--expose_gc')
    try { return runInNewContext('gc') as () => void }
    finally { setFlagsFromString('--no-expose_gc') }
  })()
  return async () => {
    await new Promise(resolve => setTimeout(resolve, 0))
    gc()
    await new Promise(resolve => setTimeout(resolve, 0))
    gc()
    return process.memoryUsage().heapUsed
  }
}

const photo = (image: string) => ({ ...paint('#abcdef', 'image'), image })
const uri = (size: number, tail = 'A') => 'data:image/png;base64,' + 'A'.repeat(size - 1) + tail

// Keep the original wire alive across both measurements, like the worker's
// certificate. Count only the parsed copy, never the source or a JSON re-encode.
test.each([64 * 1024, 1024 * 1024])('#8080 repeated %i-byte images stay shared across an authored render snapshot', async size => {
  const heap = heapSampler()
  const doc = blank('相册')
  const system = doc.designSystem = emptySystem()
  const image = uri(size)
  const count = 16 * 1024 * 1024 / size
  for (let i = 0; i < count; i++) {
    const row = node('rectangle')
    if (i % 4 === 0) row.fills = [photo(image)]
    if (i % 4 === 1) row.strokes = [{ ...stroke(), paint: photo(image) }]
    if (i % 4 === 2) row.instance = {
      componentId: 'master', propertyValues: {}, overrides: { inner: { fills: [photo(image)] } },
    }
    if (i % 4 === 3) system.styles[row.id] = { name: row.id, kind: 'paint', value: [photo(image)] }
    doc.nodes[row.id] = row
    doc.pages[0].children.push(row.id)
  }
  const json = serializeDocumentJson(doc)
  expect(json.endsWith('}')).toBe(true)
  const start = await heap()
  const snapshot = readAuthoredSnapshot(json)
  const retained = await heap() - start
  expect(readAuthoredSnapshot(json, { json, document: snapshot }) === snapshot).toBe(true)
  const ids = snapshot.pages[0].children
  expect(ids).toHaveLength(count)
  for (const [i, id] of ids.entries()) {
    const layer = snapshot.nodes[id]
    const value = i % 4 === 0 ? layer.fills[0]
      : i % 4 === 1 ? layer.strokes[0].paint
      : i % 4 === 2 ? (layer.instance?.overrides.inner.fills as Paint[])[0]
      : (snapshot.designSystem?.styles[id].value as Paint[])[0]
    expect(value.image === image).toBe(true)
  }
  expect(snapshot.nodes[ids[0]].fills[0] === snapshot.nodes[ids[4]].fills[0]).toBe(false)
  expect(retained).toBeLessThan(4 * 1024 * 1024)
})

test('#8067 a changed payload with the same size and header stays independent, including overrides and borders', () => {
  const doc = blank()
  const layer = node('rectangle')
  const a = uri(4 * 1024 * 1024), b = uri(4 * 1024 * 1024, 'B')
  const c = a.slice(0, 60000) + 'C' + a.slice(60001)
  const ref = 'fd-raster:00000000-0000-4000-8000-000000000001'
  layer.fills = [photo(a), photo(b), photo(c), photo(ref)]
  layer.instance = {
    componentId: 'master', propertyValues: {}, overrides: { inner: { strokes: [{ ...stroke(), paint: photo(b) }] } },
  }
  doc.nodes[layer.id] = layer
  doc.pages[0].children.push(layer.id)
  const json = serializeDocumentJson(doc)
  const prior = readAuthoredSnapshot(json)
  layer.fills[0].image = b
  const fresh = readAuthoredSnapshot(serializeDocumentJson(doc), { json, document: prior })
  const row = fresh.nodes[layer.id]
  expect(prior.nodes[layer.id].fills[0].image === a).toBe(true)
  expect(row.fills.every((p, i) => p.image === [b, b, c, ref][i])).toBe(true)
  const border = (row.instance?.overrides.inner.strokes as ReturnType<typeof stroke>[])[0]
  expect(border.paint.image === b).toBe(true)
  row.fills[0].opacity = 0.25
  expect(row.fills[1].opacity).toBe(1)
  expect(border.paint.opacity).toBe(1)
  expect(() => readAuthoredSnapshot(json.slice(0, -1))).toThrow()
})

test.each(['Sketch', 'FD'])('#8066 #8067 #8080 repeated %s image table values keep their own keys and exact bytes', async kind => {
  const heap = heapSampler()
  const doc = blank('Assets')
  const system = doc.designSystem = emptySystem()
  const images: Record<string, string> = {}
  const sketch = kind === 'Sketch'
  const payload = sketch ? 'A'.repeat(1024 * 1024) : uri(1024 * 1024)
  for (let i = 0; i < 18; i++) {
    const id = sketch ? 'images/' + i + '.png' : 'fd-raster:00000000-0000-4000-8000-' + String(i).padStart(12, '0')
    images[id] = i === 17 ? payload.slice(0, -1) + 'B' : payload
  }
  if (sketch) system.sketchContainers = { sketchAssetImageBytes: images }
  else system.rasterAssets = images
  const json = serializeDocumentJson(doc)
  expect(json.endsWith('}')).toBe(true)
  const start = await heap()
  const snapshot = readAuthoredSnapshot(json)
  const retained = await heap() - start
  const restored = (sketch ? snapshot.designSystem?.sketchContainers?.sketchAssetImageBytes
    : snapshot.designSystem?.rasterAssets) as Record<string, string>
  expect(Object.keys(restored)).toEqual(Object.keys(images))
  for (const id of Object.keys(images)) expect(restored[id] === images[id]).toBe(true)
  expect(retained).toBeLessThan(5 * 1024 * 1024)
})

test('#8080 alternating images with a shared prefix stay distinct without retaining a copy per layer', async () => {
  const heap = heapSampler()
  const doc = blank('交替图像')
  const first = uri(1024 * 1024)
  const second = first.slice(0, 800000) + 'B' + first.slice(800001)
  for (let i = 0; i < 20; i++) {
    const layer = node('rectangle')
    layer.fills = [photo(i % 2 ? second : first)]
    doc.pages[0].children.push(layer.id)
    doc.nodes[layer.id] = layer
  }
  const json = serializeDocumentJson(doc)
  expect(json.endsWith('}')).toBe(true)
  const start = await heap()
  const snapshot = readAuthoredSnapshot(json)
  const retained = await heap() - start
  for (const [i, id] of doc.pages[0].children.entries()) {
    expect(snapshot.nodes[id].fills[0].image === (i % 2 ? second : first)).toBe(true)
  }
  expect(serializeDocumentJson(snapshot) === json).toBe(true)
  expect(retained).toBeLessThan(6 * 1024 * 1024)
})
