import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { blank, node, paint, validateDocument } from './model'
import {
  emptySystem,
  installLibrary,
  librarySourceId,
  prepareDesignLibrary,
} from './design-system'
import { importFig } from './import-fig'

function designWithComponent(name = 'Library') {
  const doc = blank(name)
  const button = node('frame', 0, 0, 120, 40)
  button.name = 'Button'
  button.component = { variants: {}, properties: {} }
  button.componentKey = '$root'
  doc.nodes[button.id] = button
  doc.pages[0].children = [button.id]
  return { doc, button }
}

describe('local design library mount', () => {
  it('mounts a .fig/.fd design snapshot and keeps instance overrides across updates', async () => {
    const { doc: source, button } = designWithComponent('Mounted library')
    const target = blank('Consumer')
    const first = await prepareDesignLibrary(source, target)
    expect(first.id).toBe(source.id)
    expect(first.version).toBe(1)
    installLibrary(target, first)
    const installed = target.nodes[target.designSystem!.libraries[source.id].nodeMap[button.id]]
    expect(installed.name).toBe('Button')
    expect(target.designSystem!.libraries[source.id].componentIds).toHaveLength(1)

    source.nodes[button.id].name = 'Button updated'
    const second = await prepareDesignLibrary(source, target)
    expect(second.version).toBe(2)
    installLibrary(target, second)
    expect(target.nodes[target.designSystem!.libraries[source.id].nodeMap[button.id]].name).toBe('Button updated')
  })

  it('mounts a style-only design snapshot', async () => {
    const source = blank('Style library')
    source.designSystem = emptySystem()
    source.schemaVersion = 4
    source.designSystem.styles.brand = { name: 'Brand/Paint', kind: 'paint', value: [paint('#123456')] }
    const target = blank('Consumer')
    const library = await prepareDesignLibrary(source, target)
    installLibrary(target, library)
    expect(Object.keys(target.designSystem!.styles).some(id => id.endsWith('/brand'))).toBe(true)
  })

  it('rejects a design without components, shared styles or variables', async () => {
    const source = blank('Empty')
    const target = blank('Consumer')
    await expect(prepareDesignLibrary(source, target)).rejects.toThrow('没有组件')
  })

  it('derives a stable UUID-shaped library identity from the selected file name', async () => {
    const id = await librarySourceId('Design System.fig')
    expect(id).toBe(await librarySourceId('design system.fig'))
    expect(id).not.toBe(await librarySourceId('Design System.fd'))
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/)
  })

  it('mounts a real .fig archive as a local component library', async () => {
    const bytes = new Uint8Array(readFileSync(
      new URL('../../../testing/fixtures/fig-tools-public-20261106/fig2sketch/tests/data/prototyping_components.fig', import.meta.url),
    ))
    const imported = importFig(bytes, 'prototyping components')
    const id = await librarySourceId('prototyping_components.fig')
    const source = { ...imported.document, id }
    const target = blank('Consumer')
    const library = await prepareDesignLibrary(source, target)
    installLibrary(target, library, true)
    expect(library.format).toBe('forma-library')
    expect(target.designSystem!.libraries[id].componentIds.length).toBeGreaterThan(0)
    expect(validateDocument(target).colorManagement).toEqual(imported.document.colorManagement)

    const populated = designWithComponent('Unmanaged consumer').doc
    const before = structuredClone(populated)
    expect(() => installLibrary(populated, library, true)).toThrow('组件库和当前文档的色彩设置不同')
    expect(populated).toEqual(before)
  })
})
