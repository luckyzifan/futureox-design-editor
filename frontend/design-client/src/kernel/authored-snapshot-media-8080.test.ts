import { setFlagsFromString } from 'node:v8'
import { runInNewContext } from 'node:vm'
import { expect, test } from 'vitest'
import { emptySystem } from '../design-system'
import { serializeDocumentJson } from '../document-compact-json'
import { blank, node, paint, stroke, type Paint } from '../model'
import { applyDocumentPatch } from '../document-patch'
import { readAuthoredPatch, readAuthoredSnapshot } from './authored-snapshot'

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

test.each(['snapshot', 'patch'])('#8080 %s shares four repeated equal-size panels and preserves an unsampled edit', async kind => {
  const heap = heapSampler()
  const doc = blank('Panels')
  const half = 512 * 1024
  const images = ['B', 'C', 'D', 'E'].map(byte =>
    'data:image/png;base64,' + 'A'.repeat(half - 128) + byte.repeat(256) + 'A'.repeat(half - 128))
  const edited = images[0].slice(0, 400000) + 'F' + images[0].slice(400001)
  const values = Array.from({ length: 24 }, (_, i) => i === 12 ? edited : images[i % 4])
  for (const image of values) {
    const layer = node('rectangle')
    layer.fills = [photo(image)]
    doc.pages[0].children.push(layer.id)
    doc.nodes[layer.id] = layer
  }
  const wire = serializeDocumentJson(kind === 'snapshot' ? doc : { nodes: doc.nodes, fields: {} })
  expect(wire.endsWith('}')).toBe(true)
  const start = await heap()
  const restored = kind === 'snapshot' ? readAuthoredSnapshot(wire) : readAuthoredPatch(wire)
  const retained = await heap() - start
  for (const [i, id] of doc.pages[0].children.entries()) {
    expect(restored.nodes[id]?.fills[0].image === values[i]).toBe(true)
  }
  expect(wire.length).toBeGreaterThan(24 * 1024 * 1024)
  expect(retained).toBeLessThan(9 * 1024 * 1024)
})

// A Sketch image can survive twice in the FD wire: one bare archive member
// and one prefixed paint/raster. Keep the wire live and count only the decoded
// snapshot or patch, using different sizes to exercise independent assets.
test.each(['snapshot', 'patch'])('#8066 #8067 #8080 %s shares verified archive bytes with their raster or paint', async kind => {
  const heap = heapSampler()
  const doc = blank('图像原稿')
  const system = doc.designSystem = emptySystem()
  const members: Record<string, string> = Object.create(null)
  const rasters: Record<string, string> = {}
  system.sketchContainers = { sketchAssetImageBytes: members }
  system.rasterAssets = rasters
  const count = 12
  const prefix = (i: number) => i % 2 ? 'data:image/jpeg;base64,' : 'data:image/png;base64,'
  const paths = Array.from({ length: count }, (_, i) => 'images/' + i + '.png')
  const ids = paths.map((_, i) => 'fd-raster:00000000-0000-4000-8000-' + String(i).padStart(12, '0'))
  for (let i = 0; i < count; i++) {
    const layer = node('rectangle')
    const data = 'A'.repeat(1024 * 1024 + i * 4)
    const image = prefix(i) + data
    members[paths[i]] = data
    if (i % 4 === 0) {
      rasters[ids[i]] = image
      layer.fills = [photo(ids[i])]
    } else if (i % 4 === 1) layer.fills = [photo(image)]
    else if (i % 4 === 2) layer.strokes = [{ ...stroke(), paint: photo(image) }]
    else system.styles[layer.id] = { name: layer.id, kind: 'paint', value: [photo(image)] }
    doc.nodes[layer.id] = layer
    doc.pages[0].children.push(layer.id)
  }
  const patch = { nodes: doc.nodes, fields: { designSystem: system } }
  const wire = serializeDocumentJson(kind === 'snapshot' ? doc : patch)
  expect(wire.endsWith('}')).toBe(true)
  const start = await heap()
  const restored = kind === 'snapshot' ? readAuthoredSnapshot(wire) : applyDocumentPatch(blank(), readAuthoredPatch(wire))
  const retained = await heap() - start
  const archive = restored.designSystem?.sketchContainers?.sketchAssetImageBytes as Record<string, string>
  expect(Object.keys(archive)).toEqual(paths)
  for (const [i, id] of doc.pages[0].children.entries()) {
    const row = restored.nodes[id]
    const value = i % 4 === 0 ? restored.designSystem?.rasterAssets?.[ids[i]]
      : i % 4 === 1 ? row.fills[0].image
      : i % 4 === 2 ? row.strokes[0].paint.image
      : (restored.designSystem?.styles[id].value as Paint[])[0].image
    expect(archive[paths[i]] === members[paths[i]]).toBe(true)
    expect(value === prefix(i) + members[paths[i]]).toBe(true)
  }
  expect(wire.length).toBeGreaterThan(24 * 1024 * 1024)
  expect(retained).toBeLessThan(16 * 1024 * 1024)
})

test('#8080 shared size, header and suffix cannot replace an edited archive payload or alter metadata', () => {
  const doc = blank()
  const a = 'A'.repeat(5 * 1024 * 1024)
  const b = a.slice(0, 4000000) + 'B' + a.slice(4000001)
  const edited = a.slice(0, 4000000) + 'C' + a.slice(4000001)
  const system = doc.designSystem = emptySystem()
  const image = 'data:image/webp;base64,' + a
  const other = 'data:image/png;base64,' + b
  const row = node('rectangle')
  row.fills = [photo(image), photo(other)]
  doc.nodes[row.id] = row
  doc.pages[0].children.push(row.id)
  const original = { 'images/a': edited, 'images/b': b, 'images/c': a }
  system.sketchContainers = { sketchAssetImageBytes: original }
  const wire = serializeDocumentJson(doc)
  const old = readAuthoredSnapshot(wire)
  const replacement = { ...original, 'images/a': b, 'images/c': edited }
  const patch = readAuthoredPatch(JSON.stringify({ nodes: { [row.id]: row, removed: null },
    fields: { designSystem: { ...system, sketchContainers: { sketchAssetImageBytes: replacement } }, name: null } }))
  const fresh = applyDocumentPatch(old, patch)
  expect(patch.nodes.removed).toBeNull()
  expect(patch.fields.name).toBeNull()
  for (const key of Object.keys(original) as (keyof typeof original)[]) {
    expect((old.designSystem?.sketchContainers?.sketchAssetImageBytes as typeof original)[key] === original[key]).toBe(true)
    expect((fresh.designSystem?.sketchContainers?.sketchAssetImageBytes as typeof original)[key] === replacement[key]).toBe(true)
  }
  expect(fresh.nodes[row.id].fills[0].image === image).toBe(true)
  expect(fresh.nodes[row.id].fills[1].image === other).toBe(true)
  expect(() => readAuthoredPatch(wire.slice(0, -1))).toThrow()
})

// A collection stores one binary shared by several independently addressed
// faces. Keep the wire alive so that only the parsed catalogue is measured.
test.each(['snapshot', 'patch'])('#8067 #8080 %s shares exact font collection bytes across face indices', async kind => {
  const heap = heapSampler()
  const doc = blank('字体集合')
  const first = 'A'.repeat(1024 * 1024)
  const second = first.slice(0, 700000) + 'B' + first.slice(700001)
  const fonts = Object.fromEntries(Array.from({ length: 20 }, (_, i) => [
    i === 0 ? '__proto__' : 'face-' + i,
    { family: 'Family ' + i, index: i >> 1, style: i % 2 ? 'Italic' : 'Regular', data: i % 2 ? second : first },
  ]))
  doc.fonts = fonts
  const patch = kind === 'patch'
  const wire = serializeDocumentJson(patch ? { nodes: {}, fields: { fonts } } : doc)
  expect(wire.endsWith('}')).toBe(true)
  const before = await heap()
  const restored = patch ? applyDocumentPatch(blank(), readAuthoredPatch(wire)) : readAuthoredSnapshot(wire)
  const retained = await heap() - before
  const actual = restored.fonts!
  expect(Object.keys(actual)).toEqual(Object.keys(fonts))
  for (const [key, face] of Object.entries(fonts)) {
    const { data, ...metadata } = actual[key]
    expect(data === face.data).toBe(true)
    expect(metadata).toEqual({ family: face.family, index: face.index, style: face.style })
  }
  expect(serializeDocumentJson(patch ? { nodes: {}, fields: { fonts: actual } } : restored) === wire).toBe(true)
  actual['face-2'].family = 'Edited'
  expect(actual['__proto__'].family).toBe('Family 0')
  expect(fonts['face-2'].family).toBe('Family 2')
  expect(retained).toBeLessThan(6 * 1024 * 1024)
})

test('#8067 a font catalogue replacement never borrows stale bytes from a previous snapshot', () => {
  const first = 'A'.repeat(6 * 1024 * 1024)
  const middle = first.slice(0, 2000000) + 'B' + first.slice(2000001)
  const tail = first.slice(0, -4) + 'CAAA'
  const doc = blank('Collection')
  doc.fonts = {
    a: { family: 'A', data: first }, b: { family: 'B', data: first }, c: { family: 'C', data: first },
  }
  const wire = serializeDocumentJson(doc)
  const prior = readAuthoredSnapshot(wire)
  const fonts = { a: { family: 'A', data: tail }, b: { family: 'B', data: middle }, c: { family: 'C', data: first } }
  const changed = readAuthoredSnapshot(serializeDocumentJson({ ...doc, fonts }), { json: wire, document: prior })
  const patch = readAuthoredPatch(serializeDocumentJson({ nodes: {}, fields: { fonts } }))
  for (const next of [changed, applyDocumentPatch(prior, patch)]) {
    expect(next.fonts!.a.data === tail).toBe(true)
    expect(next.fonts!.b.data === middle).toBe(true)
    expect(next.fonts!.c.data === first).toBe(true)
  }
  expect(prior.fonts!.a.data === first).toBe(true)
  expect(prior.fonts!.b.data === first).toBe(true)
  expect(applyDocumentPatch(prior, readAuthoredPatch('{"nodes":{},"fields":{"fonts":null}}')).fonts).toBeUndefined()
})
