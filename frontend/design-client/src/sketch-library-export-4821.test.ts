// @vitest-environment jsdom
import { beforeEach, expect, test, vi } from 'vitest'
const { exportSketchInWorker } = vi.hoisted(() => ({
  exportSketchInWorker: vi.fn(async () => new Uint8Array([1, 2, 3])),
}))
vi.mock('./import-file-worker', () => ({
  exportSketchInWorker,
  importFileInWorker: vi.fn(),
}))
import { interfacePreference } from './interface-preference'
import { blank, node } from './model'
import { exportPublishedLibrary } from './sketch-library-operations'

beforeEach(() => {
  exportSketchInWorker.mockClear()
  interfacePreference.reset()
})

test('Sketch mode publishes a standard .sketch library archive; Figma mode keeps .fdlib', async () => {
  const doc = blank('UIKit')
  const component = node('frame', 0, 0, 100, 40)
  component.name = 'Card'
  component.component = { variants: {}, properties: {} }
  doc.nodes[component.id] = component
  doc.pages[0].children = [component.id]
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  const sketch = await exportPublishedLibrary(doc, 2, 'en')
  expect(sketch.filename).toBe('UIKit-v2.sketch')
  expect(sketch.blob.type).toBe('application/zip')
  expect(sketch.blob.size).toBe(3)
  expect(exportSketchInWorker).toHaveBeenCalledTimes(1)
  expect(sketch.package.document.nodes[component.id]).toBeDefined()

  interfacePreference.set({ uiMode: 'figma', locale: 'en' })
  const figma = await exportPublishedLibrary(doc, 2, 'en')
  expect(figma.filename).toBe('UIKit-v2.fdlib')
  expect(figma.blob.type).toBe('application/json')
  expect(exportSketchInWorker).toHaveBeenCalledTimes(1)
})
