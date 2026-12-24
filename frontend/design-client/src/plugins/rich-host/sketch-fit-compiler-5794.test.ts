import { expect, test } from 'vitest'
import { Editor } from '../../engine'
import { blank, node } from '../../model'
import { worldMatrix } from '../../geometry'
import { encodeDocumentBinary } from '../../kernel/binfmt'
import { buildSketchPluginBundle, openPlugin } from './index'

for (const scenario of ['pure', 'mixed', 'already-fit'] as const) {
  test(`Sketch group fit compiler: ${scenario}`, async () => {
    const doc = blank('Group fit compiler')
    const g = node('group', 50, 40, 200, 160)
    const a = node('rectangle', 20, 30, 40, 20)
    const b = node('rectangle', 90, 100, 30, 40)
    const other = node('group', 300, 30, 200, 160)
    const sentinel = node('rectangle', 0, 0, 12, 12)
    g.children = [a.id, b.id]
    other.children = [sentinel.id]
    for (const n of [g, a, b, other, sentinel]) doc.nodes[n.id] = n
    doc.pages[0].children = [g.id, other.id]
    if (scenario === 'already-fit') {
      g.transform = [1, 0, 0, 1, 70, 70]; g.width = 100; g.height = 110
      a.transform = [1, 0, 0, 1, 0, 0]; b.transform = [1, 0, 0, 1, 70, 70]
    }
    const e = new Editor(doc)
    e.select([g.id])
    const before = e.authoredDocument
    const bytes = encodeDocumentBinary(before)
    const source = `const sketch = require('sketch'); function onRun(){
      const doc=sketch.getSelectedDocument();const g=doc.getLayerWithID(${JSON.stringify(g.id)});
      const a=doc.getLayerWithID(${JSON.stringify(a.id)});const b=doc.getLayerWithID(${JSON.stringify(b.id)});
      const other=doc.getLayerWithID(${JSON.stringify(other.id)});
      g.adjustToFit();
      ${scenario === 'mixed' ? `b.parent=other; b.name='moved'; a.name='renamed';
          const newChild=new sketch.ShapePath({parent:g,frame:{x:80,y:50,width:10,height:10}});
          newChild.name='new child'; g.adjustToFit();` : 'g.adjustToFit();'}
    }`
    const bundle = buildSketchPluginBundle({name:'Compiler regression',identifier:'local.compiler.fit',
      commands:[{identifier:'run',name:'Run',script:'main.js',handler:'onRun'}]}, new Map([['main.js',source]]))
    let run: Awaited<ReturnType<typeof openPlugin>> | undefined
    try {
      run = await openPlugin(e,bundle,{command:'run'})
      const out=e.authoredDocument
      if (scenario==='already-fit') {expect(encodeDocumentBinary(out)).toEqual(bytes);return}
      if (scenario==='mixed') {
        expect(out.nodes[g.id].children).toHaveLength(2)
        expect(out.nodes[g.id].children[0]).toBe(a.id)
        expect(out.nodes[out.nodes[g.id].children[1]].name).toBe('new child')
        expect(out.nodes[other.id].children).toEqual([sentinel.id,b.id])
        expect(out.nodes[b.id].name).toBe('moved')
        expect(out.nodes[a.id].name).toBe('renamed')
      } else {
        expect(out.nodes[g.id]).toMatchObject({width:100,height:110,transform:[1,0,0,1,70,70]})
        expect(worldMatrix(out,a.id)).toEqual(worldMatrix(before,a.id))
        expect(worldMatrix(out,b.id)).toEqual(worldMatrix(before,b.id))
      }
      const after=encodeDocumentBinary(out);e.undo();expect(encodeDocumentBinary(e.authoredDocument)).toEqual(bytes);e.redo();expect(encodeDocumentBinary(e.authoredDocument)).toEqual(after)
    } finally {run?.close();e.dispose()}
  },90_000)
}
