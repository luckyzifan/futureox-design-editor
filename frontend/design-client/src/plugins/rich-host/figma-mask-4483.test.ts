import { expect, it } from 'vitest'
import { Editor } from '../../engine'
import { encodeDocumentBinary, decodeDocumentBinary } from '../../kernel/binfmt'
import { blank, node, paint, type DesignDocument } from '../../model'
import { openPlugin, pluginBundleFromFiles } from './index'

async function run(editor: Editor, main: string) {
  const manifest = JSON.stringify({ name: 'Mask contract', id: '184998390043097721', api: '1.0.0',
    main: 'main.js', editorType: ['figma'], documentAccess: 'dynamic-page', networkAccess: { allowedDomains: ['none'] } })
  return openPlugin(editor, await pluginBundleFromFiles([['manifest.json', manifest], ['main.js', main]].map(([name, value]) => ({
    name, webkitRelativePath: name, size: new TextEncoder().encode(value).length,
    text: async () => value, arrayBuffer: async () => new TextEncoder().encode(value).buffer,
  }))))
}

it('exposes the rotation and mask properties and preserves a mask group at a pre-wrap index (#4483)', async () => {
  const doc = blank('Mask geometry')
  const a = node('rectangle', 20, 30, 30, 20)
  const gap = node('rectangle', 345, 400, 20, 20)
  const b = node('rectangle', 56, 35, 16, 22)
  a.fills = [paint('#2200ff')]
  b.fills = [paint('#00ffaa')]
  Object.assign(doc.nodes, { [a.id]: a, [gap.id]: gap, [b.id]: b })
  doc.pages[0].children = [a.id, gap.id, b.id]
  const editor = new Editor(doc)
  try {
    const before = encodeDocumentBinary(editor.authoredDocument)
    editor.select([b.id, a.id])
    const plugin = await run(editor, `
      const page = figma.currentPage
      const [b,a] = page.selection
      if (!('rotation' in a) || a.rotation !== 0 || ('rotation' in page)) throw Error('invalid rotation presence')
      const mask = figma.createRectangle()
      if (!('isMask' in mask) || mask.isMask) throw Error('initial state')
      mask.isMask = true
      mask.isMask = false
      if (mask.isMask) throw Error('disabled state')
      mask.x = 20; mask.y = 30; mask.resize(52,27); mask.isMask = true
      page.insertChild(page.children.indexOf(a),mask)
      const g = figma.group([b,a,mask],page,page.children.indexOf(b))
      if (!mask.isMask || a.absoluteTransform[0][2] !== 20 || b.absoluteTransform[0][2] !== 56) throw Error('geometry lost')
      figma.closePlugin(JSON.stringify({group:g.id,mask:mask.id}))
    `)
    try {
      const ids = JSON.parse(plugin.closeMessage) as {group:string;mask:string}
      const cold = decodeDocumentBinary(encodeDocumentBinary(editor.authoredDocument)) as DesignDocument
      expect(cold.pages[0].children).toEqual([gap.id, ids.group])
      expect(cold.nodes[ids.group].children).toEqual([ids.mask, a.id, b.id])
      expect(cold.nodes[ids.mask].mask).toBe(true)
      editor.undo()
      expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(before)
    } finally { plugin.close() }
  } finally { editor.dispose() }
})
