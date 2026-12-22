import { expect, it } from 'vitest'
import { Editor } from '../../engine'
import { blank, node, validateDocument } from '../../model'
import { decodeDocumentBinary, encodeDocumentBinary } from '../../kernel/binfmt'
import { openPlugin, parsePluginManifest } from './index'

const diagnostic = 'Node annotations are read-only in Inspect and Codegen. To add annotations, use a Design-mode plugin with edit access.'
const useAnnotation = "figma.currentPage.selection[0].annotations = [{ labelMarkdown: 'Image description', properties: [{ type: 'fills' }] }]"

function fixture() {
  const doc = blank('Local annotation')
  const target = node('rectangle', 10, 15, 30, 25)
  doc.nodes[target.id] = target
  doc.pages[0].children.push(target.id)
  const editor = new Editor(doc)
  editor.select([target.id])
  return { editor, target }
}

it.each(['inspect', 'codegen'] as const)('describes the annotation limit in %s without weakening ordinary edit restrictions', async mode => {
  const { editor } = fixture()
  const before = encodeDocumentBinary(editor.authoredDocument)
  const manifest = parsePluginManifest({
    name: 'Local annotation probe', id: 'annotation.probe', api: '1.0.0', main: 'code.js', editorType: ['dev'],
    capabilities: [mode], ...(mode === 'codegen' ? { codegenLanguages: [{ label: 'Plain text', value: 'text' }] } : {}),
  })
  const main = `
    try { ${useAnnotation} } catch (error) { console.log(error.message) }
    try { figma.currentPage.selection[0].name = 'unexpected edit' } catch (error) { console.log(error.message) }
    figma.closePlugin('complete')
  `
  try {
    const run = await openPlugin(editor, { manifest, main, ui: null }, { mode })
    try {
      expect(run.closeMessage).toBe('complete')
      expect(run.logs).toEqual([
        'permission_denied: ' + diagnostic,
        'permission_denied: Dev inspection and codegen plugins cannot edit the design',
      ])
      expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(before)
    } finally { run.close() }
  } finally { editor.dispose() }
})

it('keeps authorised design annotation edits, undo, and FD reopen', async () => {
  const { editor, target } = fixture()
  const before = encodeDocumentBinary(editor.authoredDocument)
  const manifest = parsePluginManifest({ name: 'Local annotation editor', id: 'annotation.edit', api: '1.0.0', main: 'code.js', editorType: ['figma'] })
  try {
    const run = await openPlugin(editor, { manifest, main: useAnnotation + "; figma.closePlugin('saved')", ui: null })
    try { expect(run.closeMessage).toBe('saved') } finally { run.close() }
    const changed = encodeDocumentBinary(editor.authoredDocument)
    expect(changed).not.toEqual(before)
    expect(validateDocument(decodeDocumentBinary(changed)).reviews).toMatchObject([{
      nodeId: target.id, kind: 'annotation', properties: ['fills'], messages: [{ text: 'Image description' }],
    }])
    editor.undo()
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(before)
  } finally { editor.dispose() }
})
