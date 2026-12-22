import {expect,it} from 'vitest'
import {planArrangement} from './arrangement-plan'
import {CORE_SELECTION_PROFILE} from './profiles'
import type {Bounds} from '../model'

const fixtures = [
 {boxes:[[0,40],[20,100],[80,10]],want:[0,20,100]},
 {boxes:[[0,50],[10,100],[110,10]],want:[0,20,90]},
 {boxes:[[0,40],[80,300],[100,40]],want:[0,40,340]},
 {boxes:[[.25,40.5],[20.75,100.25],[80.125,10.25]],want:[.25,20.75,101.0]},
]
for(const axis of ['x','y'] as const)for(const [i,{boxes,want}] of fixtures.entries())for(const reverse of [false,true])it('feasible span with crossing-safe endpoints '+axis+'/'+i+'/'+reverse,()=>{
 const bounds:Bounds[]=boxes.map(([x,w])=>axis==='x'?{x,y:7,width:w,height:13}:{x:7,y:x,width:13,height:w})
 const order=reverse?[...bounds].reverse():bounds,original=structuredClone(order)
 const plan=planArrangement(CORE_SELECTION_PROFILE,order,axis,'distribute')!
 expect(order).toEqual(original)
 const size=axis==='x'?'width':'height',positions=bounds.map(r=>r[axis]+plan.offsets[order.indexOf(r)][axis])
 for(let j=0;j<want.length;j++)expect(positions[j]).toBeCloseTo(want[j],8)
 const gaps=positions.slice(1).map((v,j)=>v-positions[j]-bounds[j][size])
 expect(gaps[0]).toBeCloseTo(gaps[1],8)
 expect(Math.min(...positions)).toBeCloseTo(Math.min(...bounds.map(r=>r[axis])),8)
 expect(Math.max(...positions.map((v,j)=>v+bounds[j][size]))).toBeCloseTo(Math.max(...bounds.map(r=>r[axis]+r[size])),8)
})
