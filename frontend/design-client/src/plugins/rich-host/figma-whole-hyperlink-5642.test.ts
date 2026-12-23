import type { DesignDocument } from "../../model"
import { expect, test } from 'vitest'
import { Editor } from '../../engine'
import { blank, node } from '../../model'
import { encodeDocumentBinary, decodeDocumentBinary } from '../../kernel/binfmt'
import { openPlugin, parsePluginManifest } from './index'

test('whole text hyperlink supports mixed, edit, clear and preserves other runs', async () => {
  const doc = blank('Link'); doc.schemaVersion = 6
  const text = node('text', 0, 0, 120, 24)
  text.text = 'A😀B'
  text.textRuns = [{ start: 0, end: 1, fontSize: 18, link: 'https://example.test/a' }]
  const rect = node('rectangle', 0, 40, 20, 20)
  doc.nodes = { [text.id]: text, [rect.id]: rect }
  doc.pages[0].children = [text.id, rect.id]
  const editor = new Editor(doc)
  const manifest = parsePluginManifest({ name: 'Hyperlink', id: 'qa.hyperlink', api: '1.0.0', main: 'code.js', editorType: ['figma'], networkAccess: { allowedDomains: ['none'] } })
  const run = (main: string) => openPlugin(editor, { manifest, main, ui: null })
  const get = `const t=figma.getNodeById('${text.id}');`
  const prior = encodeDocumentBinary(editor.authoredDocument)
  try {
    const h = await run(get + `
      if(t.hyperlink!==figma.mixed) throw Error('mixed expected')
      if(figma.getNodeById('${rect.id}').hyperlink!==undefined) throw Error('rectangle getter')
      t.hyperlink={type:'URL',value:'https://example.test/b'}
      if(t.hyperlink.value!=='https://example.test/b'||t.getRangeHyperlink(1,3).value!==t.hyperlink.value) throw Error('whole range mismatch')
      figma.closePlugin('set')
    `)
    h.close()
    const linked = encodeDocumentBinary(editor.authoredDocument)
    expect(editor.authoredDocument.nodes[text.id].textRuns?.[0].fontSize).toBe(18)
    expect(encodeDocumentBinary((decodeDocumentBinary(linked) as DesignDocument))).toEqual(linked)
    editor.undo(); expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(prior)
    editor.redo(); expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(linked)
    await expect(run(get + "t.hyperlink={type:'URL',value:'javascript:alert(1)'}")).rejects.toBeDefined()
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(linked)
    const c = await run(get + "t.hyperlink=null;if(t.hyperlink!==null)throw Error('clear');figma.closePlugin()")
    c.close()
    expect(editor.authoredDocument.nodes[text.id].textRuns?.some(r => r.link)).toBe(false)
    editor.undo(); expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(linked)
  } finally { editor.dispose() }
})
