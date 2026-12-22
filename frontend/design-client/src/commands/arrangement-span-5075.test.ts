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
it('documented infeasible equal-gap span fallback keeps the trailing gap and span-end anchor',()=>{
 // Sorted starts are [0,0,50] with widths [1,100,40]: span=100, maxEnd=100.
 // Starts>=0 require gap>=-1 while every end<=100 requires gap<=-20.5.
 // No equal gap satisfies both boundaries; legacy trailingGap=-20.5 anchors
 // the last ordered layer's end at 100 and lets the middle overflow left.
 const bounds:Bounds[]=[{x:0,y:7,width:1,height:13},{x:0,y:7,width:100,height:13},{x:50,y:7,width:40,height:13}]
 const plan=planArrangement(CORE_SELECTION_PROFILE,bounds,'x','distribute')!
 const positions=bounds.map((r,i)=>r.x+plan.offsets[i].x)
 expect(positions[0]).toBe(0)
 expect(positions).toEqual([0,-19.5,60])
 expect(positions[2]+bounds[2].width).toBe(100)
 const gaps=positions.slice(1).map((v,i)=>v-positions[i]-bounds[i].width)
 expect(gaps[0]).toBeCloseTo(-20.5,8)
 expect(gaps[1]).toBeCloseTo(-20.5,8)
})
