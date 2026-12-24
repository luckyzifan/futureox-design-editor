import {expect,it} from 'vitest'
import {Editor} from '../../engine'
import {blank,node} from '../../model'
import {encodeDocumentBinary,decodeDocumentBinary} from '../../kernel/binfmt'
import {setSketchNodeBinding} from '../../sketch-node-bindings'
import {openPlugin} from './index'
import {buildSketchPluginBundle} from './sketch-plugin'
import {listSketchInstanceOverrides} from './sketch-instance-overrides'
function fixture(locked=false) {
 const d=blank('legacy symbol overrides')
 const m=node('frame',0,0,100,100);m.component={properties:{},variants:{}}
 const a=node('text',1,1,30,10),b=node('text',1,20,30,10),c=node('text',1,40,30,10)
 a.text='source one';b.text='default only';c.text='source protected'
 m.children=[a.id,b.id,c.id];for(const n of [m,a,b,c])d.nodes[n.id]=n
 setSketchNodeBinding(d,m,'sketchOverrideProperties',JSON.stringify([{overrideName:a.id+'_stringValue',canOverride:true},{overrideName:b.id+'_stringValue',canOverride:true},{overrideName:c.id+'_stringValue',canOverride:false}]))
 const i=node('frame',150,0,100,100);i.locked=locked;i.instance={componentId:m.id,overrides:{[a.id]:{text:'edited one'},[c.id]:{text:'protected'}},propertyValues:{}};d.nodes[i.id]=i;d.pages[0].children=[m.id,i.id]
 const e=new Editor(d);e.select([i.id]);return {e,m,a,b,c,i}
}
const bundle=(code:string)=>buildSketchPluginBundle({name:'Legacy Symbol Dictionary',identifier:'local.symbol.dictionary',commands:[{identifier:'run',name:'Run',script:'run.js',handler:'onRun'}]},new Map([['run.js',`function onRun(context){const layer=context.selection[0], values=layer.overrides(), keys=values.allKeys();const key=keys.objectAtIndex(0); ${code}}`]]))
it('only exposes editable explicit text; preserves default/protected values, source and undo',async()=>{
 const {e,m,a,b,c,i}=fixture();try{
  const before=encodeDocumentBinary(e.authoredDocument),doc=e.authoredDocument
  const r=await openPlugin(e,bundle(`if(keys.count()!==1||!values[key].class().isSubclassOfClass_(NSString.class()))throw Error("dictionary");values[key]="Changed";layer.overrides=values;`));r.close()
  const after=e.authoredDocument,n=after.nodes[i.id];expect(n.instance?.overrides[a.id].text).toBe('Changed');expect(n.instance?.overrides[c.id].text).toBe('protected');expect(n.instance?.overrides[b.id]).toBeUndefined()
  for(const x of [m,a,b,c])expect(after.nodes[x.id]).toEqual(doc.nodes[x.id])
  expect(listSketchInstanceOverrides(after,i.id).map(r=>r.value).sort()).toEqual(['Changed','default only','protected'])
  const encoded=encodeDocumentBinary(after);expect(encodeDocumentBinary(decodeDocumentBinary(encoded) as typeof after)).toEqual(encoded);e.undo();expect(encodeDocumentBinary(e.authoredDocument)).toEqual(before);e.redo();expect(encodeDocumentBinary(e.authoredDocument)).toEqual(encoded)
 }finally{e.dispose()}
})
it.each([
 ['unknown',`values.foreign="bad";layer.overrides=values;`,false],
 ['missing',`delete values[key];layer.overrides=values;`,false],
 ['not string',`values[key]=42;layer.overrides=values;`,false],
 ['overlong',`values[key]="x".repeat(100001);layer.overrides=values;`,false],
 ['invalid UTF-16',`values[key]=String.fromCharCode(0xD800);layer.overrides=values;`,false],
 ['locked',`values[key]="Changed";layer.overrides=values;`,true],
 ['abort',`values[key]="Changed";layer.overrides=values;throw Error("abort");`,false],
] as const)('does not mutate on %s',async(_name,body,locked)=>{
 const {e}=fixture(locked);try{const before=encodeDocumentBinary(e.authoredDocument);await expect(openPlugin(e,bundle(body))).rejects.toThrow();expect(encodeDocumentBinary(e.authoredDocument)).toEqual(before)}finally{e.dispose()}
})
it('assigning an unchanged dictionary does not create a history step',async()=>{
 const {e}=fixture();try{const before=encodeDocumentBinary(e.authoredDocument);const r=await openPlugin(e,bundle('layer.overrides=values;'));r.close();expect(encodeDocumentBinary(e.authoredDocument)).toEqual(before)}finally{e.dispose()}
})
