import { expect, it } from 'vitest'
import { strToU8, zipSync } from 'fflate'
import { Editor } from '../../engine'
import { encodeDocumentBinary } from '../../kernel/binfmt'
import { blank, node, paint } from '../../model'
import { openPlugin, pluginBundleFromZip } from './index'

async function run(editor: Editor, source: string) {
  const plugin = await openPlugin(editor, await pluginBundleFromZip(zipSync({
    'manifest.json': strToU8(JSON.stringify({ name: 'Solid paint control', id: 'solid.paint.control', api: '1.0.0', main: 'code.js', editorType: ['figma'] })),
    'code.js': strToU8(`
    const [a, b] = figma.currentPage.selection
    ${source}
    figma.closePlugin()
    `),
  })))
  try { expect(plugin.closed).toBe(true) } finally { plugin.close() }
}

function fixture() {
  const doc = blank('Figma original solid paint read/write')
  const a = node('rectangle', 0, 0, 40, 48), b = node('rectangle', 52, 0, 40, 48)
  const saved = { ...paint('#abc123'), stops: [{ offset: 0, color: '#abc123' }, { offset: 1, color: '#1865ad' }] }
  a.fills = [saved]
  b.fills = [paint('#344568')]
  for (const n of [a, b]) { doc.nodes[n.id] = n; doc.pages[0].children.push(n.id) }
  const editor = new Editor(doc)
  editor.select([a.id, b.id])
  return { editor, a, b, saved }
}

it('keeps an unchanged solid fill and does not add undo after the Figma fills round trip', async () => {
  const { editor } = fixture()
  try {
    const bytes = encodeDocumentBinary(editor.authoredDocument)
    await run(editor, `
      const [p] = a.fills
      if (JSON.stringify(p).includes('__futureoxPaintOrigin')) throw Error('private provenance leaked in ordinary JSON')
      a.fills = [{ ...p }]
    `)
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(bytes)
    expect(editor.canUndo).toBe(false)
  } finally { editor.dispose() }
})

it('applies an explicit color and does not share an ID across duplicate or cross-node copies', async () => {
  const { editor, a, b, saved } = fixture()
  try {
    const bytes = encodeDocumentBinary(editor.authoredDocument)
    await run(editor, `
      const [p] = a.fills
      a.fills = [{ ...p }, { ...p }, { ...p, color: { r: 1, g: 0, b: 0 } }]
      b.fills = [{ ...p }]
    `)
    const f = editor.authoredDocument.nodes[a.id].fills
    const other = editor.authoredDocument.nodes[b.id].fills[0]
    expect(f[0]).toEqual(saved)
    expect(f[1].color).toBe(saved.color)
    expect(f[2].color).toBe('#ff0000')
    expect(other.color).toBe(saved.color)
    expect(new Set([...f, other].map(p => p.id)).size).toBe(4)
    editor.undo()
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(bytes)
  } finally { editor.dispose() }
})
