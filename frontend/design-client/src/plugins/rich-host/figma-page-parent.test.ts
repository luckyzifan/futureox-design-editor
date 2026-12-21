import { expect, it } from 'vitest'
import { Editor } from '../../engine'
import { encodeDocumentBinary } from '../../kernel/binfmt'
import { blank, node, type DesignDocument } from '../../model'
import { openPlugin, parsePluginManifest } from './index'

const manifest = parsePluginManifest({
  name: 'Page parent checks', id: 'futureox.qa.page-parent',
  api: '1.0.0', main: 'code.js', networkAccess: { allowedDomains: ['none'] },
})

function twoPages(title: string): DesignDocument {
  const doc = blank(title)
  const other = { ...doc.pages[0], id: crypto.randomUUID(), name: 'Other', children: [] }
  const layer = node('rectangle', 11, 17, 80, 48)
  doc.nodes[layer.id] = layer
  doc.pages[0].children = [layer.id]
  doc.pages.push(other)
  return doc
}

it.each([0, 1])('returns the same document parent for page %s without writes', async index => {
  const editor = new Editor(twoPages('Local parent'))
  try {
    const before = encodeDocumentBinary(editor.authoredDocument)
    const run = await openPlugin(editor, { manifest, ui: null, main: `
      const root = figma.root, page = root.children[${index}];
      const roundTrip = figma.getNodeById(page.id);
      figma.closePlugin(JSON.stringify({
        same: roundTrip === page && page.parent === root && root === figma.root,
        kind: page.parent?.type, parentHasPage: page.parent?.children.includes(page),
        parentEnumerable: Object.keys(page).includes('parent'),
        layerParentSame: root.children[0].children[0].parent === root.children[0],
        otherPage: page.id !== figma.currentPage.id,
      }));
    ` })
    expect(JSON.parse(run.closeMessage!)).toEqual({
      same: true, kind: 'DOCUMENT', parentHasPage: true, layerParentSame: true, otherPage: index === 1,
      parentEnumerable: false,
    })
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(before)
    run.close()
  } finally {
    editor.dispose()
  }
})

it('keeps root identity scoped to one document run', async () => {
  const documents = [twoPages('First document'), twoPages('Second document')]
  const editors = documents.map(doc => new Editor(doc))
  try {
    for (let i = 0; i < editors.length; i++) {
      const r = await openPlugin(editors[i], { manifest, ui: null, main: `
        figma.closePlugin(JSON.stringify({ id: figma.currentPage.parent.id, name: figma.root.name }));
      ` })
      expect(JSON.parse(r.closeMessage!)).toEqual({ id: documents[i].id, name: documents[i].name })
      r.close()
    }
  } finally {
    editors.forEach(editor => editor.dispose())
  }
})
