import {expect,test} from 'vitest'
import {Editor} from '../../engine'
import {blank} from '../../model'
import {nudgePreference} from '../../nudge-preference'
import {encodeDocumentBinary} from '../../kernel/binfmt'
import {buildSketchPluginBundle} from './sketch-plugin'
import {openPlugin} from './index'
const plugin=(body:string)=>buildSketchPluginBundle({name:'Nudge float',identifier:'qa.sketch.nudge.float.6477',commands:[{name:'Run',identifier:'run',script:'main.js',handler:'onRun'}]},new Map([['main.js',`function onRun(){const p=NSUserDefaults.standardUserDefaults();${body}}`]]))
for(const [small,big] of [[1,10],[3,17]])test('floatForKey reads local preference and keeps guest override local',async()=>{
 const previous=nudgePreference.getSnapshot();nudgePreference.set({small,big})
 const e=new Editor(blank('Nudge Float'));const before=encodeDocumentBinary(e.authoredDocument)
 try{
  const r=await openPlugin(e,plugin(`if(p.floatForKey('nudgeDistanceSmall')!==${small}||p.floatForKey('nudgeDistanceBig')!==${big})throw Error('nudge');if(p.floatForKey('unrelatedPath')!==0)throw Error('unrelated');p.setObject_forKey(1.25,'nudgeDistanceSmall');if(p.floatForKey('nudgeDistanceSmall')!==1.25)throw Error('override');p.setObject_forKey('bad','invalid');if(p.floatForKey('invalid')!==0)throw Error('invalid');p.removeObjectForKey('nudgeDistanceSmall');if(p.floatForKey('nudgeDistanceSmall')!==${small})throw Error('restore')`));r.close()
  expect(nudgePreference.getSnapshot()).toEqual({small,big});expect(encodeDocumentBinary(e.authoredDocument)).toEqual(before);expect(e.canUndo).toBe(false)
 }finally{e.dispose();nudgePreference.set(previous)}
})
