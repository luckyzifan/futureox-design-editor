// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test } from 'vitest'
import { publishLibrary } from './design-system'
import { Editor } from './engine'
import { blank, node } from './model'
import { prepareSketchLibraryFile } from './sketch-library-operations'
import {
  registerSketchLibrary,
  resetSketchLibraryRegistry,
  sketchLibraryRecord,
  sketchLibrarySourceFile,
} from './sketch-library-registry'

beforeEach(() => {
  localStorage.clear()
  resetSketchLibraryRegistry()
})
afterEach(() => {
  resetSketchLibraryRegistry()
  localStorage.clear()
})

test('registering a lower library release does not pollute the retained release file cache', () => {
  const id = crypto.randomUUID()
  const high = new File(['high'], 'high.sketch', { type: 'application/zip', lastModified: 1 })
  const low = new File(['low'], 'low.sketch', { type: 'application/zip', lastModified: 2 })
  registerSketchLibrary({ id, name: 'Kit', version: 3, digest: 'digest-3', file: high, enabled: true })
  const kept = registerSketchLibrary({ id, name: 'Kit', version: 2, digest: 'digest-2', file: low, enabled: true })
  expect(kept).toMatchObject({ version: 3, digest: 'digest-3' })
  expect(sketchLibraryRecord(id)).toMatchObject({ version: 3, digest: 'digest-3' })
  expect(sketchLibrarySourceFile(id, 'digest-3')?.file).toBe(high)
  expect(sketchLibrarySourceFile(id, 'digest-2')).toBeUndefined()
})

test('prepared library files merge monotonically with a higher persisted registry release', async () => {
  const source = blank('Kit')
  source.schemaVersion = 4
  const component = node('frame', 0, 0, 100, 40)
  component.name = 'Card'
  component.component = { variants: {}, properties: {} }
  source.nodes[component.id] = component
  source.pages[0].children = [component.id]
  const first = await publishLibrary(source, 1)
  const changed = structuredClone(source)
  changed.nodes[component.id].name = 'Card updated'
  const next = await publishLibrary(changed, 1)
  expect(next.digest).not.toBe(first.digest)
  registerSketchLibrary({
    id: first.id, name: first.name, version: 5, digest: first.digest,
    package: { ...first, version: 5 }, enabled: true,
  })
  const editor = new Editor(blank('Consumer'))
  const libraryFile = (pkg: unknown) => {
    const text = JSON.stringify(pkg)
    return {
      name: 'kit.fdlib', size: text.length, lastModified: 1,
      text: async () => text,
    } as unknown as File
  }
  try {
    const prepared = await prepareSketchLibraryFile(editor, libraryFile(first), 'en')
    expect(prepared.package.version).toBe(5)
    const merged = await prepareSketchLibraryFile(editor, libraryFile(next), 'en')
    expect(merged.package.digest).toBe(next.digest)
    expect(merged.package.version).toBe(6)
    expect(merged.updated).toBe(true)
  } finally {
    editor.dispose()
  }
})
