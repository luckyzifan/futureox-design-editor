import {expect,test} from 'vitest'
import {Editor} from '../../engine'
import {blank,node} from '../../model'
import {nudgePreference} from '../../nudge-preference'
import {encodeDocumentBinary} from '../../kernel/binfmt'
import {buildSketchPluginBundle} from './sketch-plugin'
import {openPlugin} from './index'
const plugin=(body:string)=>buildSketchPluginBundle({name:'Nudge Defaults',identifier:'local.nudge.defaults',commands:[{name:'Run',identifier:'run',script:'main.js',handler:'onRun'}]},new Map([['main.js',`function onRun(context){const p=NSUserDefaults.standardUserDefaults();${body}}`]]))
for(const fit of [true,false])test('local nudge defaults and pixel fit '+fit,async()=>{
 const previous=nudgePreference.getSnapshot();nudgePreference.set({small:3,big:17})
 const e=new Editor(blank('Nudge Preferences'));e.set({snapPixels:fit});const before=encodeDocumentBinary(e.authoredDocument)
 try{
  const p=plugin(`if(p.integerForKey('nudgeDistanceSmall')!==3||p.integerForKey('nudgeDistanceBig')!==17||p.boolForKey('tryToFitToPixelBounds')!==${fit})throw Error("preference");if(p.objectForKey('unrelatedKey')!==null)throw Error("isolation");p.setInteger_forKey(19,'nudgeDistanceSmall');if(p.integerForKey('nudgeDistanceSmall')!==19)throw Error("local override");p.removeObjectForKey('nudgeDistanceSmall');if(p.integerForKey('nudgeDistanceSmall')!==3)throw Error("restore local fallback");`)
  const r=await openPlugin(e,p,{command:'run'});r.close();expect(nudgePreference.getSnapshot()).toEqual({small:3,big:17});expect(e.state.snapPixels).toBe(fit);expect(encodeDocumentBinary(e.authoredDocument)).toEqual(before)
 }finally{e.dispose();nudgePreference.set(previous)}
})
test('legacy right anchored resize retains fractional geometry with pixel fit off',async()=>{
 const previous=nudgePreference.getSnapshot();nudgePreference.set({small:3,big:17})
 const d=blank('fractional resize'),r=node('rectangle',100.25,40.5,80.25,50.25);d.nodes[r.id]=r;d.pages[0].children=[r.id]
 const e=new Editor(d);e.set({snapPixels:false});e.select([r.id]);const before=encodeDocumentBinary(e.authoredDocument)
 try{
  const run=await openPlugin(e,plugin(`const l=context.selection[0], f=l.frame(), n=p.integerForKey('nudgeDistanceSmall');l.frame().setRectByIgnoringProportions(NSMakeRect(f.x()-n,f.y(),f.width()+n,f.height()));`),{command:'run'});run.close()
  const out=e.authoredDocument.nodes[r.id];expect(out.transform[4]).toBeCloseTo(97.25,6);expect(out.width).toBeCloseTo(83.25,6);expect(out.transform[5]).toBeCloseTo(40.5,6);expect(out.height).toBeCloseTo(50.25,6);e.undo();expect(encodeDocumentBinary(e.authoredDocument)).toEqual(before)
 }finally{e.dispose();nudgePreference.set(previous)}
})
