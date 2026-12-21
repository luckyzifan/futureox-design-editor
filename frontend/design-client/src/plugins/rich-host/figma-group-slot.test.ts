import { describe, expect, it } from 'vitest'
import { Editor } from '../../engine'
import { encodeDocumentBinary, decodeDocumentBinary } from '../../kernel/binfmt'
import { blank, node, type DesignDocument } from '../../model'
import { openPlugin, parsePluginManifest } from './index'

const manifest = parsePluginManifest({
  name: 'Group slot checks', id: 'futureox.qa.group-slot', api: '1.0.0',
  main: 'code.js', networkAccess: { allowedDomains: ['none'] },
})

describe('figma.group explicit current sibling slot', () => {
  it.each([
    [0, ['Group', 'Keep-A', 'Keep-B']],
    [2, ['Keep-A', 'Group', 'Keep-B']],
    [4, ['Keep-A', 'Keep-B', 'Group']],
    [5, null],
  ] as const)('slot %s with interleaved selected siblings', async (slot, expected) => {
    const doc = blank('Group slot')
    const items = ['Keep-A', 'Move-A', 'Keep-B', 'Move-B'].map((name, i) =>
      ({ ...node('rectangle', 11 + i * 58, 35 + i * 17, 43, 19), name }))
    for (const item of items) doc.nodes[item.id] = item
    doc.pages[0].children = items.map(item => item.id)
    const editor = new Editor(doc)
    try {
      const before = encodeDocumentBinary(editor.authoredDocument)
      const operation = `
        const page = figma.currentPage
        const group = figma.group([page.children[1], page.children[3]], page, ${slot})
        group.name = 'Group'
        figma.closePlugin(group.id)
      `
      const opened = openPlugin(editor, { manifest, main: operation, ui: null })
      if (!expected) {
        await expect(opened).rejects.toThrow('index')
        expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(before)
        return
      }
      const plugin = await opened
      plugin.close()
      const groupId = plugin.closeMessage!
      const saved = decodeDocumentBinary(encodeDocumentBinary(editor.authoredDocument)) as DesignDocument
      const group = saved.nodes[groupId]
      expect(saved.pages[0].children.map(id => saved.nodes[id].name)).toEqual(expected)
      expect(group.children).toEqual([items[1].id, items[3].id])
      for (const original of [items[1], items[3]]) {
        const child = saved.nodes[original.id]
        expect([group.transform[4] + child.transform[4], group.transform[5] + child.transform[5], child.width, child.height])
          .toEqual([original.transform[4], original.transform[5], original.width, original.height])
      }
      editor.undo()
      expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(before)
    } finally {
      editor.dispose()
    }
  })
})
