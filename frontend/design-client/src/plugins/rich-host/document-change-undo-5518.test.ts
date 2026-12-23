import { expect, test } from 'vitest'
import { Editor } from '../../engine'
import { blank, node } from '../../model'
import { openPlugin, parsePluginManifest } from './index'
import { pluginDocumentChanges } from './document-changes'

test('undo CREATE restores only live tombstones, including retained subtree references (#5518)', async () => {
  const d = blank('Undo tombstones')
  const a = node('group', 0, 0, 30, 30), b = node('group', 50, 50, 30, 30)
  const ac = node('rectangle', 0, 0, 10, 10), bc = node('ellipse', 0, 0, 10, 10)
  a.children = [ac.id]; b.children = [bc.id]
  d.nodes = Object.fromEntries([a, b, ac, bc].map(n => [n.id, n]))
  d.pages[0].children = [a.id,b.id]
  const editor = new Editor(d), messages: unknown[] = []
  const run = await openPlugin(editor, {
    manifest: parsePluginManifest({ name: 'Undo event', id: 'local.test.undo.5518', api: '1.0.0', main: 'code.js', ui: 'ui.html', editorType: ['figma'] }),
    ui:'<p>Undo</p>',
    main: `
      figma.showUI(__html__)
      const a = figma.getNodeById(${JSON.stringify(a.id)}), b = figma.getNodeById(${JSON.stringify(b.id)})
      const ac = a.children[0], bc = b.children[0]
      figma.ui.onmessage = function(msg) {
        if(msg === 'remove-first') a.remove()
        else if(msg === 'remove-second') b.remove()
        else {
          let absentTypeThrows = false
          try { void a.type } catch (_) { absentTypeThrows = true }
          figma.ui.postMessage({ absentTypeThrows, a: a.removed, ac: ac.removed, b: b.removed,
            bc: bc.removed, bType: b.type, bcType: bc.type, childCount: b.children.length })
        }
      }
      figma.on('documentchange', event => {
        const names = event.documentChanges.map(change => [change.type,change.node.type])
        figma.ui.postMessage(names)
      })
    `,
  }, {onPostMessage: m => messages.push(m)})
  try {
    await run.deliver('remove-first')
    await run.deliver('remove-second')
    expect(editor.authoredDocument.nodes[a.id]).toBeUndefined()
    expect(editor.authoredDocument.nodes[b.id]).toBeUndefined()
    const before = editor.authoredDocument
    editor.undo()
    expect(editor.authoredDocument.nodes[a.id]).toBeUndefined()
    expect(editor.authoredDocument.nodes[b.id].children).toEqual([bc.id])
    await run.emit('documentchange', pluginDocumentChanges(before,editor.authoredDocument))
    expect(messages.at(-1)).toEqual([['CREATE','GROUP']])
    await run.deliver('check')
    expect(messages.at(-1)).toEqual({absentTypeThrows:true,a:true,ac:true,b:false,bc:false,bType:'GROUP',bcType:'ELLIPSE',childCount:1})
    const restored=editor.authoredDocument
    editor.redo()
    await run.emit('documentchange',pluginDocumentChanges(restored,editor.authoredDocument))
    expect(messages.at(-1)).toEqual([['DELETE','GROUP']])
    const deleted=editor.authoredDocument
    editor.undo()
    await run.emit('documentchange',pluginDocumentChanges(deleted,editor.authoredDocument))
    expect(messages.at(-1)).toEqual([['CREATE','GROUP']])
    await run.deliver('check')
    expect(messages.at(-1)).toEqual({absentTypeThrows:true,a:true,ac:true,b:false,bc:false,bType:'GROUP',bcType:'ELLIPSE',childCount:1})
  } finally { run.close();editor.dispose() }
})
