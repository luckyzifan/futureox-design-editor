import { expect, test } from 'vitest'
import { Editor } from '../../engine'
import { blank, node, validateDocument } from '../../model'
import { decodeDocumentBinary, encodeDocumentBinary } from '../../kernel/binfmt'
import { buildSketchPluginBundle } from './sketch-plugin'
import { openPlugin } from './index'

const script = `
function onRun(context) {
  var sketch = require('sketch/dom')
  var root = require('sketch')
  if (sketch.version.sketch !== root.version.sketch || sketch.version.api !== root.version.api) throw Error('version mismatch')
  var selection = context.selection
  var a = selection[0], b = selection[1]
  var ax = a.frame().x(), ay = a.frame().y(), bx = b.frame().x(), by = b.frame().y()
  a.frame().x = bx; a.frame().y = by
  b.frame().x = ax; b.frame().y = ay
  if (a.parentGroup().class() == 'MSLayerGroup' && sketch.version.sketch >= 53) a.parentGroup().fixGeometryWithOptions(1)
}
`
for (const grouped of [false, true]) test('Sketch DOM version-gated native-compatible group fit preserves sibling world positions: ' + grouped, async () => {
  const doc = blank('Change Places')
  const a = node('rectangle', 10, 20, 80, 24), b = node('rectangle', 300, 100, 34, 92)
  const c = node('rectangle', 50, 200, 15, 15), g = node('group', 0, 0, 500, 500)
  g.children = [a.id, b.id, c.id]
  doc.nodes = Object.fromEntries((grouped ? [a,b,c,g] : [a,b,c]).map(n => [n.id,n]))
  doc.pages[0].children = grouped ? [g.id] : [a.id,b.id,c.id]
  const editor = new Editor(doc)
  const before = encodeDocumentBinary(editor.authoredDocument)
  editor.select([a.id,b.id])
  const bundle = buildSketchPluginBundle({ name:'Change Places regression', identifier:'qa.sketch.dom-version.6468',commands:[{identifier:'run',name:'Run',script:'code.js',handler:'onRun'}] },new Map([['code.js',script]]))
  try {
    const run = await openPlugin(editor,bundle); run.close()
    const edited = editor.authoredDocument
    const pos = (id: string) => [edited.nodes[id].transform[4] + (grouped ? edited.nodes[g.id].transform[4] : 0), edited.nodes[id].transform[5] + (grouped ? edited.nodes[g.id].transform[5] : 0)]
    expect(pos(a.id)).toEqual([300,100]); expect(pos(b.id)).toEqual([10,20]); expect(pos(c.id)).toEqual([50,200])
    expect([edited.nodes[a.id].width,edited.nodes[a.id].height,edited.nodes[b.id].width,edited.nodes[b.id].height]).toEqual([80,24,34,92])
    if (grouped) {
      expect(edited.nodes[g.id].children).toEqual([a.id,b.id,c.id])
      expect([edited.nodes[g.id].width,edited.nodes[g.id].height]).toEqual([370,195])
    }
    const fd = encodeDocumentBinary(edited)
    expect(encodeDocumentBinary(validateDocument(decodeDocumentBinary(fd)))).toEqual(fd)
    editor.undo(); expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(before)
    editor.redo(); expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(fd)
  } finally { editor.dispose() }
})
