import { expect, it } from 'vitest'
import { Editor } from '../../engine'
import { blank, node, paint, validateDocument, type DesignDocument } from '../../model'
import { decodeDocumentBinary, encodeDocumentBinary } from '../../kernel/binfmt'
import { openPlugin, parsePluginManifest } from './index'

const diagnostic = 'Node annotations are read-only in Inspect and Codegen. To add annotations, use a Design-mode plugin with edit access.'
const categoryDiagnostic = 'Annotation categories are read-only in Inspect and Codegen. To add annotation categories, use a Design-mode plugin with edit access.'
const useAnnotation = `(() => {
  const target = figma.currentPage.selection[0]
  target.annotations = [{ labelMarkdown: 'Image description', properties: [{ type: 'fills' }] }]
  return target.annotations
})()`
const tinyPng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR4nGMAAQAABQABDQottAAAAABJRU5ErkJggg=='

function fixture() {
  const doc = blank('Local annotation')
  const target = node('rectangle', 10, 15, 30, 25)
  const image = paint('#ffffff', 'image')
  image.image = tinyPng
  image.fit = 'contain'
  target.fills = [image]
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
    figma.annotations.addAnnotationCategoryAsync({ label: 'Local note', color: '#d9e5f0' })
      .then(function () { console.log('category accepted') }, function (error) { console.log(error.message) })
      .then(function () { figma.closePlugin('complete') })
  `
  try {
    const run = await openPlugin(editor, { manifest, main, ui: null }, { mode })
    try {
      expect(run.closeMessage).toBe('complete')
      expect(run.logs).toEqual([
        'permission_denied: ' + diagnostic,
        'permission_denied: Dev inspection and codegen plugins cannot edit the design',
        'permission_denied: ' + categoryDiagnostic,
      ])
      expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(before)
      expect(editor.canUndo).toBe(false)
    } finally { run.close() }
  } finally { editor.dispose() }
})

it('keeps authorised local image annotation edits, undo, redo, and FD reopen', async () => {
  const { editor, target } = fixture()
  const before = encodeDocumentBinary(editor.authoredDocument)
  const manifest = parsePluginManifest({ name: 'Local annotation editor', id: 'annotation.edit', api: '1.0.0', main: 'code.js', editorType: ['figma'] })
  const main = `
    ;(async function () {
      ${useAnnotation}
      const category = await figma.annotations.addAnnotationCategoryAsync({ label: 'Image notes', color: '#d9e5f0' })
      const values = figma.currentPage.selection[0].annotations
      figma.closePlugin(JSON.stringify({ values, category: { label: category.label, color: category.color } }))
    })()
  `
  try {
    const run = await openPlugin(editor, { manifest, main, ui: null })
    try {
      expect(JSON.parse(run.closeMessage)).toMatchObject({
        values: [{ labelMarkdown: 'Image description', properties: [{ type: 'fills' }] }],
        category: { label: 'Image notes', color: '#d9e5f0' },
      })
    } finally { run.close() }
    const changed = encodeDocumentBinary(editor.authoredDocument)
    expect(changed).not.toEqual(before)
    const coldDoc = validateDocument(decodeDocumentBinary(changed) as DesignDocument)
    expect(coldDoc.reviews).toMatchObject([{
      nodeId: target.id, kind: 'annotation', properties: ['fills'], messages: [{ text: 'Image description' }],
    }])
    expect(coldDoc.designSystem?.annotationCategories).toMatchObject([{ label: 'Image notes', color: '#d9e5f0' }])
    editor.undo()
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(before)
    expect(editor.canUndo).toBe(false)
    editor.redo()
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(changed)

    const cold = new Editor(decodeDocumentBinary(changed) as DesignDocument)
    try {
      cold.select([target.id])
      const readRun = await openPlugin(cold, {
        manifest: parsePluginManifest({ name: 'Annotation reader', id: 'annotation.read', api: '1.0.0', main: 'code.js', editorType: ['figma'] }),
        main: `figma.closePlugin(JSON.stringify(figma.currentPage.selection[0].annotations))`,
        ui: null,
      })
      try {
        expect(JSON.parse(readRun.closeMessage)).toEqual([
          { label: 'Image description', labelMarkdown: 'Image description', properties: [{ type: 'fills' }] },
        ])
      } finally { readRun.close() }
    } finally { cold.dispose() }
  } finally { editor.dispose() }
})
