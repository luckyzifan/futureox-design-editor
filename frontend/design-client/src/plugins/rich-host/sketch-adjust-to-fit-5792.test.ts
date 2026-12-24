import { expect, test } from 'vitest'
import { Editor } from '../../engine'
import { blank, node, type DesignDocument } from '../../model'
import { worldMatrix } from '../../geometry'
import { VectorEngine } from '../../generated/design-kernel/design_kernel'
import { encodeDocumentBinary } from '../../kernel/binfmt'
import { buildSketchPluginBundle, openPlugin } from './index'

function render(doc: DesignDocument) {
  const engine = new VectorEngine()
  try {
    engine.load_document(JSON.stringify(doc))
    return engine.render_rgba(JSON.stringify({ pageId: doc.pages[0].id,
      width: 300, height: 260, view: { x: 0, y: 0, zoom: 1 }, transparent: true,
      grid: false, rasterProfile: 'figma' }))
  } finally { engine.free() }
}
const routes = [
  { identifier: 'com.andyault.adjusttofit', command: 'adjust-selected', visibleOnly: true },
  { identifier: 'com.andyault.adjusttofit', command: 'adjust-nested', visibleOnly: true },
  { identifier: 'com.andyault.adjusttofit', command: 'adjust-selected-invisible', visibleOnly: false },
  { identifier: 'local.ordinary.group.fit', command: 'adjust-selected', visibleOnly: false },
]
for (const route of routes) {
  for (const scenario of ['normal', 'rotated', 'allHidden', 'lockedHidden'] as const) {
    test(`${route.identifier} ${route.command}: ${scenario}`, async () => {
      const doc = blank('Adjust to Fit scope')
      doc.schemaVersion = 38
      const g = node('group', 140, 50, 220, 160)
      if (scenario === 'rotated') g.transform = [0, 1, -1, 0, 140, 50]
      const a = node('rectangle', 20, 30, 40, 20)
      const hidden = node('group', 90, 100, 30, 40)
      const b = node('rectangle', 0, 0, 30, 40)
      a.visible = scenario !== 'allHidden'
      hidden.visible = false
      hidden.locked = scenario === 'lockedHidden'
      hidden.children = [b.id]
      g.children = [a.id, hidden.id]
      for (const n of [g, a, hidden, b]) doc.nodes[n.id] = n
      doc.pages[0].children = [g.id]
      const editor = new Editor(doc)
      editor.select([g.id])
      const before = editor.authoredDocument
      const bytes = encodeDocumentBinary(before)
      const pixels = render(before)
      const bundle = buildSketchPluginBundle({ name: 'Group Fit scope', identifier: route.identifier,
        commands: [{ identifier: route.command, name: 'Run', script: 'command.js', handler: 'onRun' }],
      }, new Map([['command.js', `const sketch = require('sketch');
        function onRun() { try { sketch.getSelectedDocument().selectedLayers.layers[0].adjustToFit();
          console.log('fitted') } catch (e) { console.log(String(e.message)) } }`]]))
      let run: Awaited<ReturnType<typeof openPlugin>> | undefined
      try {
        run = await openPlugin(editor, bundle, { command: route.command })
        const after = editor.authoredDocument
        if (scenario === 'lockedHidden') {
          expect(run.logs[0]).toContain('locked')
          expect(encodeDocumentBinary(after)).toEqual(bytes)
        } else if (scenario === 'allHidden' && route.visibleOnly) {
          expect(run.logs[0]).toBe('fitted')
          expect(encodeDocumentBinary(after)).toEqual(bytes)
        } else {
          expect(run.logs[0]).toBe('fitted')
          expect(after.nodes[g.id]).toMatchObject({
            transform: scenario === 'rotated' ? [0, 1, -1, 0, 110, 70] : [1, 0, 0, 1, 160, 80],
            width: route.visibleOnly ? 40 : 100, height: route.visibleOnly ? 20 : 110,
          })
          for (const n of [a, hidden, b]) {
            expect(worldMatrix(after, n.id)).toEqual(worldMatrix(before, n.id))
            expect(after.nodes[n.id].visible).toBe(before.nodes[n.id].visible)
          }
          if (scenario !== 'allHidden') expect(pixels.some(v => v !== 0)).toBe(true)
          expect(Buffer.compare(render(after), pixels)).toBe(0)
          editor.undo()
          expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(bytes)
          editor.redo()
          expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(encodeDocumentBinary(after))
        }
      } finally { run?.close(); editor.dispose() }
    }, 90_000)
  }
}
