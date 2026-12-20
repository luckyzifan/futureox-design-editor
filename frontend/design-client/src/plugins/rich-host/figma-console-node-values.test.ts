import { expect, it } from 'vitest'
import { Editor } from '../../engine'
import { blank, node } from '../../model'
import { encodeDocumentBinary } from '../../kernel/binfmt'
import { openPlugin, parsePluginManifest } from './index'

it('logs an existing Figma node without aborting or altering the document', async () => {
  const doc = blank('Plugin console fallback')
  const item = node('rectangle', 11, 21, 29, 37)
  doc.nodes[item.id] = item
  doc.pages[0].children.push(item.id)
  const e = new Editor(doc)
  const before = encodeDocumentBinary(e.authoredDocument)
  const manifest = parsePluginManifest({ id: 'qa.console.figma', name: 'Console diagnostics', api: '1.0.0', main: 'code.js' })
  try {
    const run = await openPlugin(e, { manifest, ui: null, main: `
      const box = figma.currentPage.children[0]
      console.log('before', 2, false, null, undefined, 'after')
      console.info(box)
      console.debug('debug', box)
      console.warn('warning', box, 7)
      console.error(box, 'still running')
      figma.closePlugin('done')
    ` })
    try {
      expect(run.closeMessage).toBe('done')
      expect(run.logs).toEqual([
        'before 2 false   after', '[object Object]', 'debug [object Object]',
        'warning [object Object] 7', '[object Object] still running',
      ])
      expect(encodeDocumentBinary(e.authoredDocument)).toEqual(before)
    } finally { run.close() }
  } finally { e.dispose() }
})
