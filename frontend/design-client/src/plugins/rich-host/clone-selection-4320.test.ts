import { strToU8, zipSync } from 'fflate'
import { expect, it } from 'vitest'
import { Editor } from '../../engine'
import { blank, node } from '../../model'
import { createEditorDesignAutomation } from '../../automation'
import { openPlugin, pluginBundleFromZip } from './index'

function setup() {
  const doc = blank('Plugin clone selection')
  const frame = node('frame', 5, 6, 120, 80)
  const rect = node('rectangle', 7, 9, 20, 25)
  frame.children = [rect.id]
  doc.nodes[frame.id] = frame
  doc.nodes[rect.id] = rect
  doc.pages[0].children = [frame.id]
  const editor = new Editor(doc)
  editor.select([frame.id])
  return { editor, frame }
}

it('keeps a live selection when a plugin clones a node and keeps its intended clone undoable', async () => {
  const { editor, frame } = setup()
  const bundle = await pluginBundleFromZip(zipSync({
    'manifest.json': strToU8(JSON.stringify({ name: 'Clone selection', id: 'clone-selection', api: '1.0.0', main: 'code.js', editorType: ['figma'] })),
    'code.js': strToU8(`
      const source = figma.currentPage.selection[0]
      const copy = source.clone()
      copy.name = 'Kept copy'
      figma.notify(JSON.stringify({ original: source.id, selected: figma.currentPage.selection.map(n => n.id), copy: copy.id }))
      figma.closePlugin()
    `),
  }))
  const observations: { original: string; selected: string[]; copy: string }[] = []
  try {
    const plugin = await openPlugin(editor, bundle, { onNotify: message => observations.push(JSON.parse(message)) })
    plugin.close()
    expect(observations).toHaveLength(1)
    expect(observations[0]).toMatchObject({ original: frame.id, selected: [frame.id] })
    expect(editor.state.selection).toEqual([frame.id])
    expect(editor.authoredDocument.nodes[observations[0].copy].name).toBe('Kept copy')
    editor.undo()
    expect(editor.authoredDocument.nodes[observations[0].copy]).toBeUndefined()
  } finally {
    editor.dispose()
  }
})

it('keeps existing automation duplicate selection for callers that do not opt out', () => {
  const { editor, frame } = setup()
  const api = createEditorDesignAutomation(editor)
  try {
    const result = api.execute({ method: 'node.duplicate', params: { ids: [frame.id] }, documentId: editor.state.doc.id, expectedRevision: editor.state.version, session: editor.sessionGeneration })
    expect(result.ok).toBe(true)
    expect(editor.state.selection).toHaveLength(1)
    expect(editor.state.selection[0]).not.toBe(frame.id)
    expect(editor.authoredDocument.nodes[editor.state.selection[0]]).toBeDefined()
  } finally {
    api.dispose()
    editor.dispose()
  }
})
