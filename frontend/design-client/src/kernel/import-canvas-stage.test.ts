import { expect, test, vi } from 'vitest'
import { blank } from '../model'
import { stageCanvasSource, takeCanvasSource } from './import-canvas-stage'

function fixture() {
  const doc = blank(), page = doc.pages[0].id, wire = JSON.stringify(doc)
  const kernel = { contentIdentity: {}, load_document: vi.fn(async (_wire: string) => {}) }
  return { page, wire, kernel }
}

test('a first-load grant is scoped to identical bytes, the engine owner and the font environment', async () => {
  const { page, wire, kernel } = fixture()
  await stageCanvasSource(kernel, wire, page)
  expect(takeCanvasSource(kernel, wire, undefined)?.json).toBe(wire)
  expect(takeCanvasSource(kernel, wire, undefined)).toBeUndefined()
  await stageCanvasSource(kernel, wire, page)
  expect(takeCanvasSource(kernel, wire + ' ', undefined)).toBeUndefined()
  expect(takeCanvasSource(kernel, wire, undefined)).toBeUndefined()
  await stageCanvasSource(kernel, wire, page)
  expect(takeCanvasSource(kernel, wire, '[]')).toBeUndefined()
  await stageCanvasSource(kernel, wire, page)
  kernel.contentIdentity = {}
  expect(takeCanvasSource(kernel, wire, undefined)).toBeUndefined()
})

test('failure on either decoder or a mid-load owner change cannot publish a staged scene', async () => {
  const { page, wire, kernel } = fixture()
  kernel.load_document.mockRejectedValueOnce(new Error('load refused'))
  await expect(stageCanvasSource(kernel, wire, page)).rejects.toThrow('load refused')
  expect(takeCanvasSource(kernel, wire, undefined)).toBeUndefined()
  await expect(stageCanvasSource(kernel, wire, 'foreign')).rejects.toThrow()
  expect(takeCanvasSource(kernel, wire, undefined)).toBeUndefined()
  await expect(stageCanvasSource(kernel, '{', page)).rejects.toThrow()
  const pending = stageCanvasSource(kernel, wire, page)
  kernel.contentIdentity = {}
  await expect(pending).rejects.toThrow()
  expect(takeCanvasSource(kernel, wire, undefined)).toBeUndefined()
})
