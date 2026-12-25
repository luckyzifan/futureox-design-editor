import { expect, test } from 'vitest'
import { Editor } from '../../engine'
import { blank, defaultTextStyle, node } from '../../model'
import { encodeDocumentBinary } from '../../kernel/binfmt'
import { readSketchNodeBinding } from '../../sketch-node-bindings'
import { openPlugin } from './index'
import { buildSketchPluginBundle } from './sketch-plugin'

test('#6304 fast unrotated top-level frame writes keep transformed and nested frame semantics', async () => {
  const doc = blank('Sketch frame write regression')
  const text = node('text', 10, 20, 80, 24)
  text.text = 'Label'; text.textStyle = defaultTextStyle()
  const rotated = node('rectangle', 100, 100, 80, 40)
  rotated.transform = [0, 1, -1, 0, 200, 150]
  const mirrored = node('rectangle', 200, 100, 60, 30)
  mirrored.transform = [-1, 0, 0, 1, 260, 90]
  const frame = node('frame', 400, 100, 300, 200)
  const nested = node('rectangle', 20, 30, 40, 20); frame.children = [nested.id]
  for (const layer of [text, rotated, mirrored, frame, nested]) doc.nodes[layer.id] = layer
  doc.pages[0].children = [text.id, rotated.id, mirrored.id, frame.id]
  const editor = new Editor(doc)
  const before = encodeDocumentBinary(editor.authoredDocument)
  const ids = [text.id, rotated.id, mirrored.id, nested.id]
  const bundle = buildSketchPluginBundle({ name:'Sketch frame position',identifier:'qa.sketch.frame.pos.6304',commands:[{name:'Run',identifier:'run',script:'run.js',handler:'onRun'}] },new Map([['run.js',`
    const sketch=require('sketch'); function onRun() {
      const d=sketch.getSelectedDocument(), ids=${JSON.stringify(ids)}; const out=[];
      for (let i=0;i<ids.length;i++) { const layer=d.getLayerWithID(ids[i]);
        if (i===0) layer.style.fontFamily='Lato';
        layer.frame.x=120+i*13; layer.frame.y=55+i*7;
        out.push([layer.frame.x,layer.frame.y]);
      }
      let rejected=false; try { d.getLayerWithID(ids[0]).frame.x=Infinity } catch(e) { rejected=true }
      console.log(JSON.stringify({out,rejected}));
    }
  `]]))
  try {
    const run = await openPlugin(editor,bundle,{command:'run'})
    try {
      const result=JSON.parse(run.logs[0]) as {out:number[][];rejected:boolean}
      expect(result.rejected).toBe(true)
      result.out.forEach(([x,y],i)=>{expect(x).toBeCloseTo(120+i*13,6);expect(y).toBeCloseTo(55+i*7,6)})
      for (const id of ids) expect(editor.authoredDocument.nodes[id].transform.slice(0,4)).toEqual(doc.nodes[id].transform.slice(0,4))
      expect(readSketchNodeBinding(editor.authoredDocument,editor.authoredDocument.nodes[text.id],'sketchFontFamily')).toBe('Lato')
      expect(editor.authoredDocument.nodes[text.id].textStyle?.fontId).toBe(doc.nodes[text.id].textStyle?.fontId)
      const after=encodeDocumentBinary(editor.authoredDocument)
      editor.undo();expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(before)
      editor.redo();expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(after)
    }finally{run.close()}
  }finally{editor.dispose()}
})
