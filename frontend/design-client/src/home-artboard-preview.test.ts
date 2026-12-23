import { readFile } from 'node:fs/promises'
import { beforeAll, expect, test, vi } from 'vitest'
import { documentFromHomeTemplate } from './home-templates'
import { cachedHomePreview, clearHomePreviewCache, homeArtboardTarget, loadHomeArtboardPreview, renderHomeArtboardPreview } from './home-artboard-preview'
import { blank, defaultTextStyle, node, paint } from './model'
import { initializePicking } from './kernel/picking'

beforeAll(async () => initializePicking({
  wasm: new Uint8Array(await readFile(new URL('../public/kernel/design_kernel_bg.wasm', import.meta.url))),
  font: new Uint8Array(await readFile(new URL('../public/fonts/NotoSansSC.ttf', import.meta.url))),
}))

test('the first artboard preview is a real PNG of that frame, not a file icon', async () => {
  const document = documentFromHomeTemplate('ios')
  expect(homeArtboardTarget(document)).toMatchObject({ width: 390, height: 844 })
  const blob = await renderHomeArtboardPreview(document)
  expect(blob?.type).toBe('image/png')
  const view = new DataView(await blob!.arrayBuffer())
  const width = view.getUint32(16)
  const height = view.getUint32(20)
  expect(width).toBeGreaterThan(32)
  expect(height).toBeGreaterThan(width)
}, 60_000)

test('the preview engine loads the bundled default font for text layers', async () => {
  const document = blank('Text preview')
  const frame = node('frame', 0, 0, 240, 120)
  frame.fills = [paint('#0f172a')]
  const label = node('text', 16, 16, 200, 36)
  label.text = 'Dashboard 117'
  label.textStyle = { ...defaultTextStyle(), fontId: 'default' }
  label.fills = [paint('#ffffff')]
  frame.children = [label.id]
  document.nodes = { [frame.id]: frame, [label.id]: label }
  document.pages[0].children = [frame.id]
  const blob = await renderHomeArtboardPreview(document)
  expect(blob?.type).toBe('image/png')
  const bytes = new Uint8Array(await blob!.arrayBuffer())
  expect(bytes.byteLength).toBeGreaterThan(100)
}, 60_000)

test('concurrent Home preview loads for one revision share one read and render', async () => {
  const document = documentFromHomeTemplate('ios')
  const entry = { id: document.id, revision: 1 }
  let reads = 0
  let urls = 0
  const create = vi.spyOn(URL, 'createObjectURL').mockImplementation(() => `blob:home-${++urls}`)
  const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
  try {
    const [first, second] = await Promise.all([
      loadHomeArtboardPreview(entry, async () => { reads += 1; return document }),
      loadHomeArtboardPreview(entry, async () => { reads += 1; return document }),
    ])
    expect(first).toBe(second)
    expect(reads).toBe(1)
    expect(urls).toBe(1)
    expect(cachedHomePreview(entry.id, entry.revision)).toBe(first)
  } finally {
    create.mockRestore()
    revoke.mockRestore()
    clearHomePreviewCache()
  }
}, 60_000)
