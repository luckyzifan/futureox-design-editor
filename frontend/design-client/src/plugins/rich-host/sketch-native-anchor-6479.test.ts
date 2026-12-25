import {expect,test} from 'vitest'
import {Editor} from '../../engine'
import {blank,node,validateDocument} from '../../model'
import {decodeDocumentBinary,encodeDocumentBinary} from '../../kernel/binfmt'
import {buildSketchPluginBundle} from './sketch-plugin'
import {openPlugin} from './index'
const plugin=(body:string)=>buildSketchPluginBundle({name:'Native anchors',identifier:'qa.sketch.native.anchor',commands:[{identifier:'run',name:'Run',script:'code.js',handler:'onRun'}]},new Map([['code.js',`function onRun(context){const l=context.selection[0],f=l.frame();${body}}`]]))
for(const anchor of ['midX','maxX','midY','maxY'])for(const rotated of [false,true])test('native layer anchor delegates to exact frame semantics: '+anchor+' '+rotated,async()=>{
 const d=blank('Anchors'),a=node('rectangle',30,40,80,50),b=node('rectangle',100,100,20,20)
 if(rotated)a.transform=[0,1,-1,0,100,20]
 d.nodes={[a.id]:a,[b.id]:b};d.pages[0].children=[a.id,b.id];const e=new Editor(d);e.select([a.id]);const fd=encodeDocumentBinary(e.authoredDocument)
 const setter='set'+anchor[0].toUpperCase()+anchor.slice(1)
 try{
  const r=await openPlugin(e,plugin(`const a=l.${anchor}();if(a!==f.${anchor}())throw Error('getter mismatch');l.${setter}(a+13);if(Math.abs(l.${anchor}()-a-13)>1e-6||l.${anchor}()!==f.${anchor}())throw Error('setter mismatch')`));r.close()
  const doc=e.authoredDocument,n=doc.nodes[a.id],expected=a.transform.slice();expected[anchor.endsWith('X')?4:5]+=13
  expect(n.transform).toEqual(expected);expect([n.width,n.height]).toEqual([a.width,a.height]);expect(doc.nodes[b.id]).toEqual(b)
  const after=encodeDocumentBinary(doc);expect(encodeDocumentBinary(validateDocument(decodeDocumentBinary(after)))).toEqual(after)
  e.undo();expect(encodeDocumentBinary(e.authoredDocument)).toEqual(fd);e.redo();expect(encodeDocumentBinary(e.authoredDocument)).toEqual(after)
 }finally{e.dispose()}
})
for(const value of ['NaN','Infinity'])test('non-finite native anchor is rejected: '+value,async()=>{
 const d=blank(),n=node('rectangle',0,0,20,20);d.nodes[n.id]=n;d.pages[0].children=[n.id];const e=new Editor(d);e.select([n.id]);const fd=encodeDocumentBinary(e.authoredDocument)
 try{await expect(openPlugin(e,plugin('l.setMaxX('+value+')'))).rejects.toMatchObject({code:'invalid_value'});expect(encodeDocumentBinary(e.authoredDocument)).toEqual(fd);expect(e.canUndo).toBe(false)}finally{e.dispose()}
})
