import {expect,test} from 'vitest'
import {Editor} from '../../engine'
import {blank,node,validateDocument} from '../../model'
import {decodeDocumentBinary,encodeDocumentBinary} from '../../kernel/binfmt'
import {buildSketchPluginBundle} from './sketch-plugin'
import {openPlugin} from './index'
const plugin=(body:string)=>buildSketchPluginBundle({name:'Proportions',identifier:'qa.sketch.native.proportion',commands:[{identifier:'run',name:'Run',script:'code.js',handler:'onRun'}]},new Map([['code.js',`function onRun(context){const l=context.selection[0];const m=require('sketch').getSelectedDocument().selectedLayers.layers[0].sketchObject;${body}}`]]))
for(const initial of [false,true])test('native ratio flag persists and is shared across local facades: '+initial,async()=>{
 const d=blank('Ratio');d.schemaVersion=7;const a=node('rectangle',30,40,80,50),b=node('rectangle',200,100,20,40);a.constrainProportions=initial;b.constrainProportions=!initial
 d.nodes={[a.id]:a,[b.id]:b};d.pages[0].children=[a.id,b.id];const e=new Editor(d);e.select([a.id]);const fd=encodeDocumentBinary(e.authoredDocument)
 try{
  const r=await openPlugin(e,plugin(`if(l.shouldConstrainProportions()!==${initial}||m.shouldConstrainProportions()!==${initial})throw Error('initial flag');l.setShouldConstrainProportions(${!initial});if(m.shouldConstrainProportions()!==${!initial})throw Error('same turn');m.setShouldConstrainProportions(${!initial});`));r.close()
  const doc=e.authoredDocument;expect(doc.nodes[a.id]).toEqual({...a,constrainProportions:!initial});expect(doc.nodes[b.id]).toEqual(b)
  const after=encodeDocumentBinary(doc);expect(encodeDocumentBinary(validateDocument(decodeDocumentBinary(after)))).toEqual(after)
  const repeat=await openPlugin(e,plugin(`l.setShouldConstrainProportions(${!initial})`));repeat.close();expect(encodeDocumentBinary(e.authoredDocument)).toEqual(after)
  e.undo();expect(encodeDocumentBinary(e.authoredDocument)).toEqual(fd);e.redo();expect(encodeDocumentBinary(e.authoredDocument)).toEqual(after)
 }finally{e.dispose()}
})
for(const bad of ['1','"true"','null'])test('ratio flag rejects non-booleans atomically: '+bad,async()=>{
 const d=blank(),a=node('rectangle',0,0,80,50);d.nodes[a.id]=a;d.pages[0].children=[a.id];const e=new Editor(d);e.select([a.id]);const fd=encodeDocumentBinary(e.authoredDocument)
 try{await expect(openPlugin(e,plugin(`l.setShouldConstrainProportions(${bad})`))).rejects.toMatchObject({code:'invalid_value'});expect(encodeDocumentBinary(e.authoredDocument)).toEqual(fd);expect(e.canUndo).toBe(false)}finally{e.dispose()}
})
