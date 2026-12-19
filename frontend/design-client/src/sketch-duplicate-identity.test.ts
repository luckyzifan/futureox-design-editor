import { parseDocumentJson } from './document-compact-json'
import { expect, test, afterEach } from 'vitest'
import { unzipSync, zipSync } from 'fflate'
import { Editor } from './engine'
import { export_sketch_json, import_sketch_json } from './generated/design-kernel/design_kernel'
import { interfacePreference } from './interface-preference'
import { blank, node, type DesignDocument } from './model'

const FRAME_COPY = 'CCCCCCCC-CCCC-4CCC-8CCC-CCCCCCCCCCC3'
const PANEL_COPY = 'DDDDDDDD-DDDD-4DDD-8DDD-DDDDDDDDDDD4'

afterEach(() => interfacePreference.reset())

function exportedDocument() {
  const doc = blank('Duplicate identity')
  const frame = node('frame', 0, 0, 300, 220)
  frame.name = 'Board'
  const panel = node('rectangle', 16, 22, 208, 190)
  panel.name = 'Panel'
  frame.children = [panel.id]
  doc.nodes = { [frame.id]: frame, [panel.id]: panel }
  doc.pages[0].children = [frame.id]
  return { doc, frame, panel }
}

function withSketchDuplicate(behind: boolean, removeAlias = false) {
  const { doc, panel } = exportedDocument()
  const files = unzipSync(export_sketch_json(JSON.stringify(doc)))
  const pageName = Object.keys(files).find(name => name.startsWith('pages/') && name.endsWith('.json'))!
  const page = JSON.parse(new TextDecoder().decode(files[pageName]))
  const index = page.layers.findIndex((layer: { name?: string }) => layer.name === 'Board')
  const copy = structuredClone(page.layers[index])
  copy.do_objectID = FRAME_COPY
  copy.name = 'Board备份'
  copy.frame.x = 320
  copy.layers[0].do_objectID = PANEL_COPY
  copy.layers[0].name = 'Panel备份'
  if (removeAlias) {
    delete copy.userInfo
    delete copy.layers[0].userInfo
  }
  page.layers.splice(behind ? index : index + 1, 0, copy)
  files[pageName] = new TextEncoder().encode(JSON.stringify(page))
  return { bytes: zipSync(files), doc, panel }
}

test('Sketch duplicate aliases import under both interface layouts with unique native identities', () => {
  for (const behind of [false, true]) {
    const { bytes, panel } = withSketchDuplicate(behind)
    for (const uiMode of ['sketch', 'figma'] as const) {
      interfacePreference.set({ uiMode })
      const imported = parseDocumentJson(import_sketch_json(bytes)).document as DesignDocument
      const roots = imported.pages[0].children
      expect(roots.map(id => imported.nodes[id].name)).toEqual(behind ? ['Board备份', 'Board'] : ['Board', 'Board备份'])
      const originalFrame = roots.find(id => imported.nodes[id].name === 'Board')!
      const copiedFrame = roots.find(id => imported.nodes[id].name === 'Board备份')!
      expect(imported.nodes[originalFrame].children).toEqual([panel.id])
      expect(imported.nodes[copiedFrame].children).toEqual([PANEL_COPY])
      expect(imported.nodes[PANEL_COPY].name).toBe('Panel备份')
      expect(imported.nodes[PANEL_COPY].transform.slice(4)).toEqual([16, 22])
      expect(imported.nodes[copiedFrame].transform.slice(4)).toEqual([320, 0])
      expect(imported.nodes[copiedFrame].children[0]).not.toBe(imported.nodes[originalFrame].children[0])
      const editor = new Editor(imported)
      try {
        expect(editor.state.doc.nodes[FRAME_COPY]).toBeDefined()
        expect(editor.state.doc.nodes[PANEL_COPY]).toBeDefined()
      } finally {
        editor.dispose()
      }
    }
  }
  // Removing only the private alias (the issue's single-variable control)
  // still imports and preserves the copy's native identity.
  const { bytes } = withSketchDuplicate(false, true)
  const control = parseDocumentJson(import_sketch_json(bytes)).document as DesignDocument
  expect(control.nodes[FRAME_COPY]).toBeDefined()
  expect(control.nodes[PANEL_COPY]).toBeDefined()
})

test('a genuine duplicate native Sketch ID is rejected atomically', () => {
  const { doc } = exportedDocument()
  const files = unzipSync(export_sketch_json(JSON.stringify(doc)))
  const pageName = Object.keys(files).find(name => name.startsWith('pages/') && name.endsWith('.json'))!
  const page = JSON.parse(new TextDecoder().decode(files[pageName]))
  const copy = structuredClone(page.layers[0])
  copy.name = 'Board备份'
  copy.layers[0].do_objectID = PANEL_COPY
  // copy.do_objectID intentionally repeats the original native ID.
  page.layers.push(copy)
  files[pageName] = new TextEncoder().encode(JSON.stringify(page))
  expect(() => import_sketch_json(zipSync(files))).toThrow(/Repeated native Sketch object ID|duplicate native layer ID/)
})
