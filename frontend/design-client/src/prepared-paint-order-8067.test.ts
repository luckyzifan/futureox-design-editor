import { afterEach, expect, test, vi } from 'vitest'
import { emptySystem } from './design-system'
import { DIRECT_IMAGE_UNITS } from './document-text-transfer'
import { immutableDocument } from './immutable-document'
import { blank, node, paint, stroke, type DesignDocument } from './model'
import { planInlineImages } from './prepared-inline-images'
import { postPrepared, receivePrepared } from './prepared-node-transfer'
import { installTestGlobals } from './test-dom'

const prefix = 'data:image/png;base64,'
const image = (size: number, letter: string) => ({
  ...paint('#ffffff', 'image'), image: prefix.padEnd(size, letter),
})

function fixture(size: number, count: number, shared = false) {
  const { nodes, ...root } = blank('样式图片')
  const first = node('rectangle')
  first.id = '封"面\\'
  nodes[first.id] = first
  root.pages[0].children.push(first.id)
  const designSystem = emptySystem()
  const style = image(size, shared ? 'A' : 'Z')
  designSystem.styles.photo = { kind: 'paint', name: 'Album', value: [style] }
  if (shared) designSystem.rasterAssets = {
    'fd-raster:00000000-0000-4000-8000-000000000001': prefix + 'R'.repeat(DIRECT_IMAGE_UNITS),
  }
  for (let i = 0; i < count; i++) {
    const row = node('rectangle')
    const value = image(size, i ? 'B' : 'A')
    if (i % 3 === 0) row.fills = [value]
    if (i % 3 === 1) row.strokes = [{ ...stroke(), paint: value }]
    if (i % 3 === 2) row.instance = {
      componentId: 'master', propertyValues: {}, overrides: { label: { fills: [value] } },
    }
    nodes[row.id] = row
    root.pages[0].children.push(row.id)
  }
  return { ...root, designSystem, nodes }
}

function send(document: DesignDocument) {
  const postMessage = vi.fn()
  installTestGlobals({ self: { postMessage } })
  const json = JSON.stringify(document)
  postPrepared({ document, validatedJson: json }, value => value)
  const [message, options] = postMessage.mock.calls[0]
  return { ...structuredClone(message, options), json }
}

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

test.each([
  { kib: 128, shared: false }, { kib: 256, shared: false }, { kib: 256, shared: true },
])('#8067 styles before nodes do not capture $kib KiB row paints (shared raster $shared)', async ({ kib, shared }) => {
  const size = kib * 1024, count = DIRECT_IMAGE_UNITS / size + 1
  const doc = fixture(size, count, shared)
  const { header, stream, json } = send(doc)
  try {
    expect(stream.inlineImages?.length).toBe(count)
    expect(header.validatedJson.length).toBe(0)
    if (shared) expect(stream.inlineFragment).toBe(1)
    else expect(stream.inlineImages[0].start).toBe(json.indexOf(prefix, json.indexOf('"nodes":{')))
    await new Promise<void>((ok, fail) => receivePrepared(stream, header, ok, fail))
    expect(header.validatedJson === json).toBe(true)
    expect(JSON.stringify(header.document) === json).toBe(true)
    const id = doc.pages[0].children[1]
    expect(immutableDocument(header.document.nodes[id])).toBe(true)
    expect(doc.nodes[id].fills[0].image?.length).toBe(size)
  } finally { stream.port.close() }
})

test('#8067 even identical style and node images use the span in the node table', () => {
  const doc = fixture(256 * 1024, 1)
  doc.designSystem.styles.photo.value = doc.nodes[doc.pages[0].children[1]].fills
  const json = JSON.stringify(doc)
  const plan = planInlineImages([json], doc.nodes, Object.keys(doc.nodes))
  expect(plan?.slots[0].start).toBe(json.lastIndexOf(prefix))
  expect(plan?.parts.join('') === json).toBe(true)
})

test('#8067 an earlier style cannot substitute for an escaped row image', () => {
  const doc = fixture(256 * 1024, 1)
  doc.designSystem.styles.photo.value = doc.nodes[doc.pages[0].children[1]].fills
  const raw = JSON.stringify(doc)
  const at = raw.lastIndexOf(prefix)
  const json = raw.slice(0, at) + raw.slice(at).replace('image/png', 'image\\/png')
  expect(!!planInlineImages([json], doc.nodes, Object.keys(doc.nodes))).toBe(false)
})

test('#8067 keep the original matcher for noncompact node tables', () => {
  const { nodes, designSystem, ...root } = fixture(256 * 1024, 1)
  const json = JSON.stringify({ ...root, nodes, designSystem }).replace('"nodes":{', '"nodes": {')
  const plan = planInlineImages([json], nodes, Object.keys(nodes))
  expect(plan?.slots[0].start).toBe(json.indexOf(prefix))
  expect(plan?.parts.join('') === json).toBe(true)
})

test('#8067 styles are excluded from the collection threshold', () => {
  const doc = fixture(128 * 1024, 128)
  const json = JSON.stringify(doc)
  expect(!!planInlineImages([json], doc.nodes, Object.keys(doc.nodes))).toBe(false)
})

test('#8067 a later extension table must not hide the noncompact document table', () => {
  const { nodes, ...rest } = fixture(256 * 1024, 1)
  const id = Object.keys(nodes)[0]
  const json = JSON.stringify({ nodes, ...rest, extension: { nodes: { [id]: {} } } })
    .replace('"nodes":{', '"nodes" : {')
  const plan = planInlineImages([json], nodes, Object.keys(nodes))
  expect(plan?.slots[0].start).toBe(json.indexOf(prefix))
  expect(plan?.parts.join('') === json).toBe(true)
})

test('#8067 a corrupt final row after a style cannot publish the preceding rows', async () => {
  const { header, stream } = send(fixture(256 * 1024, 65))
  try {
    const slot = stream.inlineImages?.at(-1)
    expect(slot).toBeDefined()
    let changed = false
    stream.port.addEventListener('message', ({ data }: MessageEvent) => {
      if (data.at === slot.start && data.text instanceof Uint8Array) {
        data.text[slot.length - 1] = 33
        changed = true
      }
    })
    await expect(new Promise<void>((ok, fail) => receivePrepared(stream, header, ok, fail))).rejects.toThrow(/分批图片/)
    expect(changed).toBe(true)
    expect(header.validatedJson).toBe('')
    expect(header.document.nodes).toEqual({})
  } finally { stream.port.close() }
})
