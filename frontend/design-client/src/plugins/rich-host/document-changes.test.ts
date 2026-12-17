import { expect, it } from 'vitest'
import { Editor } from '../../engine'
import { blank, node } from '../../model'
import { openPlugin, pluginBundleFromFiles } from './index'
import { pluginDocumentChanges } from './document-changes'

it('delivers one minimal RemovedNode for a deleted subtree and preserves live event types', async () => {
  const doc = blank('Plugin document changes')
  const live = node('ellipse')
  const group = node('group')
  const child = node('rectangle')
  group.children = [child.id]
  doc.nodes = Object.fromEntries([live, group, child].map(n => [n.id, n]))
  doc.pages[0].children = [live.id, group.id]
  const editor = new Editor(doc)
  try {
    const fixture = {
      'manifest.json': JSON.stringify({ name: 'Event probe', id: 'test.events.removed', api: '1.0.0', main: 'code.js', editorType: ['figma'] }),
      'code.js': `figma.on('documentchange', ({documentChanges}) => {
        const decoded = documentChanges.map(e => ({
          type: e.type, id: e.node.id, nodeType: e.node.type, removed: e.node.removed,
          own: e.type === 'DELETE' ? Object.keys(e.node).sort() : null, origin: e.origin,
        }));
        console.log(JSON.stringify(decoded));
      });`,
    }
    const bundle = await pluginBundleFromFiles(Object.entries(fixture).map(([name, body]) => ({
      name, size: Buffer.byteLength(body), text: async () => body,
    })))
    const handle = await openPlugin(editor, bundle)
    try {
      const beforeChange = editor.authoredDocument
      editor.change('Rename', draft => { draft.nodes[live.id].name = 'Renamed ellipse' })
      const afterChange = editor.authoredDocument
      handle.emit('documentchange', pluginDocumentChanges(beforeChange, afterChange))
      editor.removeNodes([group.id])
      handle.emit('documentchange', pluginDocumentChanges(afterChange, editor.authoredDocument))
      expect(JSON.parse(handle.logs[0])).toEqual([
        { type: 'PROPERTY_CHANGE', id: live.id, nodeType: 'ELLIPSE', removed: false, own: null, origin: 'LOCAL' },
      ])
      expect(JSON.parse(handle.logs[1])).toEqual([
        { type: 'DELETE', id: group.id, nodeType: 'GROUP', removed: true, own: ['id', 'removed', 'type'], origin: 'LOCAL' },
      ])
    } finally { handle.close() }
  } finally { editor.dispose() }
})
