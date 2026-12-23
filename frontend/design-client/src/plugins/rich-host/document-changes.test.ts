import { expect, it } from 'vitest'
import { Editor } from '../../engine'
import { blank, node, paint, stroke } from '../../model'
import { openPlugin, pluginBundleFromFiles } from './index'
import { pluginDocumentChanges } from './document-changes'

it('#5518 delivers one RemovedNode per subtree and only revives the restored group on undo', async () => {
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
      'code.js': `const other = figma.getNodeById('${live.id}');
      figma.on('documentchange', ({documentChanges}) => {
        if (documentChanges.some(e => e.type === 'CREATE')) {
          let blocked = false;
          try { void other.name; } catch { blocked = true; }
          if (!other.removed || !blocked) throw new Error('Unrelated deletion was undone');
        }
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
      editor.removeNodes([live.id])
      const firstRemoval = editor.authoredDocument
      handle.emit('documentchange', pluginDocumentChanges(afterChange, firstRemoval))
      editor.removeNodes([group.id])
      handle.emit('documentchange', pluginDocumentChanges(firstRemoval, editor.authoredDocument))
      expect(JSON.parse(handle.logs[0])).toEqual([
        { type: 'PROPERTY_CHANGE', id: live.id, nodeType: 'ELLIPSE', removed: false, own: null, origin: 'LOCAL' },
      ])
      expect(JSON.parse(handle.logs[1])[0]).toMatchObject({ id: live.id, type: 'DELETE', removed: true })
      expect(JSON.parse(handle.logs[2])).toEqual([
        { type: 'DELETE', id: group.id, nodeType: 'GROUP', removed: true, own: ['id', 'removed', 'type'], origin: 'LOCAL' },
      ])
      // A CREATE can restore the same id after a DELETE. Keep the negative
      // control separate so clearing every removed flag cannot pass this test.
      const removed = editor.authoredDocument
      editor.undo()
      handle.emit('documentchange', pluginDocumentChanges(removed, editor.authoredDocument))
      expect(JSON.parse(handle.logs[3])).toEqual([
        { type: 'CREATE', id: group.id, nodeType: 'GROUP', removed: false, own: null, origin: 'LOCAL' },
      ])
      const restored = editor.authoredDocument
      editor.redo()
      handle.emit('documentchange', pluginDocumentChanges(restored, editor.authoredDocument))
      expect(JSON.parse(handle.logs[4])).toEqual(JSON.parse(handle.logs[2]))
    } finally { handle.close() }
  } finally { editor.dispose() }
})

it('combines node events with style lifecycle or rename and shares the same event cap', () => {
  const d = blank('Local style change budget')
  const shape = node('rectangle')
  d.nodes[shape.id] = shape
  d.pages[0].children = [shape.id]
  const system = {
    collections: {}, variables: {}, activeModes: {}, libraries: {},
    styles: { keep: { kind: 'paint' as const, name: 'Before', value: [] }, gone: { kind: 'text' as const, name: 'Gone', value: {} } },
  }
  d.designSystem = system
  const next = {
    ...d, nodes: { ...d.nodes, [shape.id]: { ...shape, name: 'Renamed' } },
    designSystem: { ...system, styles: {
      keep: { ...system.styles.keep, name: 'After' },
      added: { kind: 'effect' as const, name: 'Added', value: [] },
    } },
  }
  expect(pluginDocumentChanges(d, next).documentChanges).toEqual([
    { type: 'PROPERTY_CHANGE', id: shape.id, properties: ['name'] },
    { type: 'STYLE_PROPERTY_CHANGE', id: 'keep', properties: ['name'] },
    { type: 'STYLE_CREATE', id: 'added' },
    { type: 'STYLE_DELETE', id: 'gone' },
  ])
  expect(pluginDocumentChanges(next, next)).toEqual({ documentChanges: [] })
  const huge = { ...d, designSystem: { ...system, styles: {
    ...system.styles, ...Object.fromEntries(Array.from({ length: 257 }, (_, i) => [
      'style-' + i, { name: 'Style ' + i, kind: 'paint' as const, value: [] },
    ])),
  } } }
  const limited = pluginDocumentChanges(d, huge)
  expect(limited.truncated).toBe(true)
  expect(limited.documentChanges).toHaveLength(256)
  expect(limited.documentChanges.every(change => change.type === 'STYLE_CREATE')).toBe(true)
})

it('reports authored paint changes once without treating copied data as edits', () => {
  const doc = blank('Paint style changes')
  doc.designSystem = {
    collections: {}, variables: {}, activeModes: {}, libraries: {},
    styles: {
      fill: { kind: 'paint', name: 'Original', value: [paint('#112233')] },
      border: { kind: 'paint', name: 'Border', value: [], strokes: [stroke()] },
    },
  }
  const next = structuredClone(doc)
  expect(pluginDocumentChanges(doc, next).documentChanges).toEqual([])
  const styles = next.designSystem!.styles
  styles.fill = { kind: 'paint', name: 'Updated', value: [paint('#abcdef')] }
  styles.border.strokes = [{ ...styles.border.strokes![0], width: 8 }]
  expect(pluginDocumentChanges(doc, next).documentChanges).toEqual([
    { type: 'STYLE_PROPERTY_CHANGE', id: 'fill', properties: ['name', 'paint'] },
  ])
  styles.border.strokes![0].paint = paint('#cc8800')
  expect(pluginDocumentChanges(doc, next).documentChanges).toEqual([
    { type: 'STYLE_PROPERTY_CHANGE', id: 'fill', properties: ['name', 'paint'] },
    { type: 'STYLE_PROPERTY_CHANGE', id: 'border', properties: ['paint'] },
  ])
  expect(pluginDocumentChanges(next, doc).documentChanges).toEqual([
    { type: 'STYLE_PROPERTY_CHANGE', id: 'fill', properties: ['name', 'paint'] },
    { type: 'STYLE_PROPERTY_CHANGE', id: 'border', properties: ['paint'] },
  ])
})
