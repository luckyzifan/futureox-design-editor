import { parseDocumentJson } from './document-compact-json'
import { afterEach, expect, test } from 'vitest'
import { libraryA, localLibraries } from '../scripts/parity-library-fixture'
import { variantId as id } from '../scripts/ghent-variant-fixture'
import { installLibrary, prepareSketchLibrary } from './design-system'
import { Editor } from './engine'
import {
  export_sketch_json,
  import_sketch_json,
  import_sketch_library_json,
} from './generated/design-kernel/design_kernel'
import { interfacePreference } from './interface-preference'
import { validateDocument } from './model'
import { copyAssets, removeAssets } from './sketch-asset-actions'
import { assetLink, unlinkAsset } from './sketch-library-links'
import { sketchComponentEntries } from './sketch-variants'

const inputs = localLibraries()
const load = (data: Uint8Array) => validateDocument(parseDocumentJson(import_sketch_json(data)).document)
const reopen = (ed: Editor) => load(export_sketch_json(JSON.stringify(ed.authoredDocument)))
afterEach(() => interfacePreference.reset())

test('all instances become local when a library is missing, but retain the same source and overrides', () => {
  const ed = new Editor(load(inputs.consumer))
  try {
    const base = ed.authoredDocument
    const link = assetLink(base, 'symbols', base.nodes[id(8)].instance!.componentId)!
    expect(link.library).toBe(libraryA)
    interfacePreference.set({ uiMode: 'figma' })
    expect(unlinkAsset(ed, base, link)).toBeUndefined()
    interfacePreference.set({ uiMode: 'sketch' })
    const key = unlinkAsset(ed, base, link)
    expect(key).toBe(link.id)
    expect(unlinkAsset(ed, base, link)).toBeUndefined()
    const doc = reopen(ed)
    expect(doc.nodes[id(8)].instance!.componentId).toBe(doc.nodes[id(208)].instance!.componentId)
    expect(JSON.stringify(doc.nodes[id(8)].instance!.overrides)).toContain('Ada')
    expect(doc.pages.find(p => p.name === '组件')?.children).toHaveLength(1)
    ed.undo()
    expect(ed.authoredDocument).toEqual(base)
  } finally {
    ed.dispose()
  }
})
test('a copied family is independent. Refresh after unlink does not reconnect local overrides', async () => {
  const ed = new Editor(load(inputs.consumer))
  const source = validateDocument(parseDocumentJson(import_sketch_library_json(inputs.a)).document)
  const install = async () => {
    const p = await prepareSketchLibrary(source, ed.authoredDocument)
    expect(ed.change('Refresh', d => installLibrary(d, p)).status).toBe('committed')
  }
  interfacePreference.set({ uiMode: 'sketch' })
  try {
    await install()
    const master = id(4)
    const read = () => ed.authoredDocument
    const item = sketchComponentEntries(read()).find(a => a.id === master)!
    expect(removeAssets(ed, read(), 'symbols', [item])).toBe(false)
    expect(copyAssets(ed, read(), 'symbols', [item])).toBe(false)
    const link = assetLink(read(), 'symbols', master)!
    expect(link.remote).toBe(id(4))
    expect(unlinkAsset(ed, read(), link)).toBe(master)
    const local = read()
    expect(copyAssets(ed, local, 'symbols', [item])).toBe(true)
    const duplicate = sketchComponentEntries(read()).find(a => a.name === item.name + ' 2')!
    expect(duplicate.id).not.toBe(master)
    expect(sketchComponentEntries(reopen(ed)).filter(a => a.name === duplicate.name)).toHaveLength(1)
    expect(removeAssets(ed, local, 'symbols', [item])).toBe(false)
    source.nodes[id(3)].name = 'New release'
    await install()
    expect(read().nodes[id(8)].instance?.componentId).toBe(master)
    const refreshed = reopen(ed)
    expect(refreshed.nodes[id(8)].instance?.componentId).toBe(master)
    expect(JSON.stringify(refreshed.nodes[id(8)].instance?.overrides)).toContain('Ada')
  } finally {
    ed.dispose()
  }
})
