import { expect, test } from 'vitest'
import { Editor } from '../../engine'
import { blank, node, validateDocument } from '../../model'
import { readSketchNodeBinding, setSketchNodeBinding } from '../../sketch-node-bindings'
import { encodeDocumentBinary, decodeDocumentBinary } from '../../kernel/binfmt'
import { buildSketchPluginBundle } from './sketch-plugin'
import { openPlugin } from './index'
const make = (script: string) => buildSketchPluginBundle({name:'Legacy name flag',identifier:'qa.sketch.name-fixed.6471',commands:[{identifier:'run',name:'Run',script:'code.js',handler:'onRun'}]},new Map([['code.js',script]]))

for (const value of [0,1,false,true]) test('native text name flag ' + value, async () => {
  const doc = blank('Name flag'); doc.schemaVersion = 10
  const text = node('text',10,20,180,40); text.text='Title 中文'; text.name='Custom name'
  const control = node('rectangle',300,20,20,20)
  doc.nodes = {[text.id]:text,[control.id]:control};doc.pages[0].children=[text.id,control.id]
  setSketchNodeBinding(doc,text,'sketchLayerFlags',JSON.stringify({isFixedToViewport:true,...(!value?{nameIsFixed:true}:{})}))
  const e = new Editor(doc);const before=encodeDocumentBinary(e.authoredDocument);e.select([text.id])
  try {
    const run=await openPlugin(e,make(`function onRun(){var s=require('sketch'),t=s.getSelectedDocument().selectedLayers.layers[0];t.sketchObject.setNameIsFixed(${JSON.stringify(value)});if(t.nameIsFixed!==${Boolean(value)})throw Error('flag not visible in same turn')}`));run.close()
    const after=e.authoredDocument,n=after.nodes[text.id],flags=JSON.parse(readSketchNodeBinding(after,n,'sketchLayerFlags')!)
    expect(flags).toEqual({isFixedToViewport:true,...(value?{nameIsFixed:true}:{})})
    expect(n.name).toBe(text.name);expect(n.text).toBe(text.text);expect(after.nodes[control.id]).toEqual(control)
    const fd=encodeDocumentBinary(after);expect(encodeDocumentBinary(validateDocument(decodeDocumentBinary(fd)))).toEqual(fd)
    e.undo();expect(encodeDocumentBinary(e.authoredDocument)).toEqual(before);e.redo();expect(encodeDocumentBinary(e.authoredDocument)).toEqual(fd)
  }finally{e.dispose()}
})
for (const bad of ['2','"true"','null','rectangle']) test('legacy name flag rejects invalid value or non-text atomically: '+bad,async()=>{
  const d=blank('Invalid flag');const n=node(bad==='rectangle'?'rectangle':'text',0,0,80,20)
  d.nodes[n.id]=n;d.pages[0].children=[n.id];const e=new Editor(d);e.select([n.id]);const before=encodeDocumentBinary(e.authoredDocument)
  try{
    await expect(openPlugin(e,make(`function onRun(){var n=require('sketch').getSelectedDocument().selectedLayers.layers[0];n.sketchObject.setNameIsFixed(${bad==='rectangle'?'1':bad})}`))).rejects.toMatchObject({code:"invalid_value"})
    expect(encodeDocumentBinary(e.authoredDocument)).toEqual(before);expect(e.canUndo).toBe(false)
  }finally{e.dispose()}
})
