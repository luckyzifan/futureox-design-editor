import { expect, it } from 'vitest'
import { Editor } from '../../engine'
import { allParents } from '../../geometry'
import { encodeDocumentBinary } from '../../kernel/binfmt'
import { blank, node } from '../../model'
import { openPlugin, parsePluginManifest } from './index'

it.each([false, true])('cleans an empty group after multiple staged layer reads (nested: %s)', async nested => {
  const doc = blank('Group lifecycle')
  const layer = node('rectangle', 18, 24, 30, 16)
  const next = node('ellipse', 90, 45, 12, 12)
  const frame = node('frame', 35, 12, 180, 140)
  doc.nodes[layer.id] = layer
  doc.nodes[next.id] = next
  doc.pages[0].children = [layer.id, next.id]
  if (nested) {
    doc.nodes[frame.id] = frame
    frame.children = [layer.id]
    doc.pages[0].children = [frame.id, next.id]
  }
  const editor = new Editor(doc)
  try {
    const before = encodeDocumentBinary(editor.authoredDocument)
    editor.select([layer.id])
    const run = await openPlugin(editor, {
      manifest: parsePluginManifest({ id: 'qa.group.lifecycle', name: 'Group lifecycle', api: '1.0.0',
        main: 'main.js', editorType: ['figma'], documentAccess: 'dynamic-page', networkAccess: { allowedDomains: ['none'] } }),
      main: `
        const layer = figma.currentPage.selection[0]
        const parent = layer.parent
        const i = parent.children.indexOf(layer)
        const group = figma.group([layer], parent, i)
        parent.insertChild(i, layer)
        if (layer.parent.id !== parent.id || parent.children[i].id !== layer.id) throw new Error('bad staged parents')
        const slice = figma.createSlice()
        slice.name = 'Checked slice'
        figma.currentPage.selection = [slice]
        figma.closePlugin(JSON.stringify({ group: group.id, slice: slice.id }))
      `,
      ui: null,
    })
    try {
      const { group, slice } = JSON.parse(run.closeMessage)
      const output = editor.authoredDocument
      expect(output.nodes[group]).toBeUndefined()
      expect(output.nodes[slice].kind).toBe('slice')
      expect(allParents(output).get(layer.id)).toBe(nested ? frame.id : doc.pages[0].id)
      expect(output.nodes[layer.id].transform).toEqual(layer.transform)
      expect(output.pages[0].children).toEqual([...doc.pages[0].children, slice])
      editor.undo()
      expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(before)
    } finally { run.close() }
  } finally { editor.dispose() }
})
