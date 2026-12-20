import { expect, it } from 'vitest'
import { Editor } from '../../engine'
import { encodeDocumentBinary } from '../../kernel/binfmt'
import { blank, node, paint } from '../../model'
import { openPlugin, parsePluginManifest } from './index'

it('reads deprecated Figma group backgrounds without concealing existing paints', async () => {
  const doc = blank('Legacy group backgrounds')
  const plain = node('group')
  const painted = node('group')
  painted.fills = [paint('#ff0080')]
  const rectangle = node('rectangle')
  const a = node('rectangle')
  const b = node('rectangle')
  plain.children = [a.id]; painted.children = [b.id]
  for (const layer of [plain, painted, rectangle, a, b]) doc.nodes[layer.id] = layer
  doc.pages[0].children = [plain.id, painted.id, rectangle.id]
  const editor = new Editor(doc)
  try {
    const before = encodeDocumentBinary(editor.authoredDocument)
    const run = await openPlugin(editor, {
      manifest: parsePluginManifest({ id: 'qa.legacy.group.backgrounds', name: 'Legacy group backgrounds', api: '1.0.0',
        main: 'main.js', editorType: ['figma'], documentAccess: 'dynamic-page', networkAccess: { allowedDomains: ['none'] } }),
      main: `
        const [plain, painted, rectangle] = figma.currentPage.children
        if (!('backgrounds' in plain) || plain.backgrounds.length !== 0) throw new Error('missing unpainted group backgrounds')
        const colors = painted.backgrounds
        if (colors.length !== 1 || JSON.stringify(colors) !== JSON.stringify(painted.fills)) throw new Error('paint data not reflected')
        colors.length = 0
        if (painted.backgrounds.length !== 1 || 'backgrounds' in rectangle || rectangle.backgrounds !== undefined) throw new Error('invalid alias scope')
        figma.closePlugin('read only')
      `,
      ui: null,
    })
    try {
      expect(run.closeMessage).toBe('read only')
      expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(before)
      expect(editor.canUndo).toBe(false)
    } finally { run.close() }
  } finally { editor.dispose() }
})
