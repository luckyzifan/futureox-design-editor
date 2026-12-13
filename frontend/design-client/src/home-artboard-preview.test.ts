import { readFile } from 'node:fs/promises'
import { beforeAll, expect, test } from 'vitest'
import { documentFromHomeTemplate } from './home-templates'
import { homeArtboardTarget, renderHomeArtboardPreview } from './home-artboard-preview'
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
