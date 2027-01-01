import { expect, test } from 'vitest'
import { blank, node } from './model'
import { scene } from './geometry'
import { nestedPrototypeView, nestedPrototypeClip } from './prototype-nested-scroll'
import { planNestedScrollTo } from './prototype-player-helpers'
import { encodeDocumentBinary } from './kernel/binfmt'
function fixture(horizontal=false){
 const d=blank('Nested scroll target');d.schemaVersion=12
 const screen=node('frame',0,0,800,600),outer=node('frame',0,0,300,300)
 const inner=node('frame',horizontal?200:0,horizontal?0:200,300,300)
 const target=node('rectangle',0,300,40,40)
 const innerTail=node('rectangle',0,590,40,10)
 const outerTail=node('rectangle',horizontal?790:0,horizontal?0:790,10,10)
 outer.prototypeOverflow=horizontal?'horizontal':'vertical'
 inner.prototypeOverflow='vertical';outer.clip=inner.clip=true
 screen.children=[outer.id];outer.children=[inner.id,outerTail.id];inner.children=[target.id,innerTail.id]
 d.pages[0].children=[screen.id];d.nodes=Object.fromEntries([screen,outer,inner,target,innerTail,outerTail].map(n=>[n.id,n]))
 return {d,screen,outer,inner,target}
}
test.each([false,true])('two vertical viewports reveal target with prior offsets=%s',prior=>{
 const {d,screen,outer,inner,target}=fixture()
 const fd=encodeDocumentBinary(d)
 const offsets=prior?{[outer.id]:{x:0,y:30},[inner.id]:{x:0,y:20}}:{}
 const current=nestedPrototypeView(d,screen.id,offsets,true)
 const plan=planNestedScrollTo(d,d.pages[0].id,current.ranges,target.id)
 expect(plan.moves.get(inner.id)?.to).toEqual({x:0,y:300})
 expect(plan.moves.get(outer.id)?.to).toEqual({x:0,y:200})
 expect(plan.shiftY).toBe(prior?450:500)
 const final={...offsets,...Object.fromEntries([...plan.moves].map(([id,move])=>[id,move.to]))}
 const actual=nestedPrototypeView(d,screen.id,final,true)
 const entries=scene(actual.doc,d.pages[0].id),table=new Map(entries.map(e=>[e.id,e]))
 expect(table.get(target.id)?.bounds.y).toBeCloseTo(0,5)
 expect(table.get(inner.id)?.bounds.y).toBeCloseTo(0,5)
 expect(nestedPrototypeClip(actual,table,table.get(target.id)!,1)).not.toBe('inset(100%)')
 const again=planNestedScrollTo(d,d.pages[0].id,actual.ranges,target.id)
 expect(again.moves.size).toBe(0);expect(again.shiftY).toBe(0)
 expect(encodeDocumentBinary(d)).toEqual(fd)
})
test('horizontal outer and vertical inner maintain independent scroll axes',()=>{
 const {d,screen,outer,inner,target}=fixture(true)
 const current=nestedPrototypeView(d,screen.id,{},true)
 const plan=planNestedScrollTo(d,d.pages[0].id,current.ranges,target.id)
 expect(plan.moves.get(inner.id)?.to).toEqual({x:0,y:300})
 expect(plan.moves.get(outer.id)?.to).toEqual({x:200,y:0})
 expect(plan.shiftX).toBe(200);expect(plan.shiftY).toBe(300)
})

import { apply, inverse, boxPoints } from './geometry'
import type { Matrix } from './model'
test.each(([[0,1,-1,0,400,0],[-1,0,0,1,400,0]] as Matrix[]).map(m=>[m]))('transformed scroll container keeps inner/outer local positions, matrix=%j',(matrix)=>{
 const {d,screen,outer,inner,target}=fixture();outer.transform=matrix
 const current=nestedPrototypeView(d,screen.id,{},true)
 const plan=planNestedScrollTo(d,d.pages[0].id,current.ranges,target.id)
 expect(plan.moves.get(inner.id)?.to).toEqual({x:0,y:300})
 expect(plan.moves.get(outer.id)?.to).toEqual({x:0,y:200})
 const actual=nestedPrototypeView(d,screen.id,Object.fromEntries([...plan.moves].map(([id,m])=>[id,m.to])),true)
 const table=new Map(scene(actual.doc,d.pages[0].id).map(e=>[e.id,e]))
 for(const id of [outer.id,inner.id]){
  const local=boxPoints(table.get(target.id)!.bounds).map(p=>apply(inverse(table.get(id)!.matrix),p))
  expect(Math.min(...local.map(p=>p.y))).toBeCloseTo(0,6)
  expect(Math.max(...local.map(p=>p.y))).toBeCloseTo(40,6)
 }
 expect(nestedPrototypeClip(actual,table,table.get(target.id)!,1)).not.toBe('inset(100%)')
})

import { paint } from './model'
import { VectorEngine } from './generated/design-kernel/design_kernel'
test('actual software rendered target remains visible after coordinated nested scroll',()=>{
 const {d,screen,target}=fixture();target.fills=[paint('#ff0000')]
 const initial=nestedPrototypeView(d,screen.id,{},true)
 const plan=planNestedScrollTo(d,d.pages[0].id,initial.ranges,target.id)
 const actual=nestedPrototypeView(d,screen.id,Object.fromEntries([...plan.moves].map(([id,m])=>[id,m.to])),true)
 const k=new VectorEngine()
 try{
  k.load_document(JSON.stringify(actual.doc))
  const rgba=k.render_rgba(JSON.stringify({pageId:d.pages[0].id,width:300,height:300,view:{x:0,y:0,zoom:1},transparent:true,grid:false,rasterProfile:'analytic'}))
  let red=0
  for(let i=0;i<rgba.length;i+=4)if(rgba[i]>245&&rgba[i+1]<10&&rgba[i+2]<10&&rgba[i+3]>245)red++
  console.log('visible target red pixels',red)
  expect(red).toBe(1600)
 }finally{k.free()}
})

test('#6673 aligns each nested viewport after applying the inner shift and respects prior offsets', () => {
  const { d, screen, outer, inner, target } = fixture()
  outer.transform = [0, 1, -1, 0, 400, 0]
  const offsets = { [outer.id]: { x: 0, y: 30 }, [inner.id]: { x: 0, y: 20 } }
  const view = nestedPrototypeView(d, screen.id, offsets, true)
  const plan = planNestedScrollTo(d, d.pages[0].id, view.ranges, target.id, { x: 8, y: 6 }, { alignX: 'end', alignY: 'center' })
  expect(plan.moves.get(inner.id)?.to).toEqual({ x: 0, y: 176 })
  expect(plan.moves.get(outer.id)?.to).toEqual({ x: 0, y: 200 })
  expect(plan.shiftX).toBe(-326)
  expect(plan.shiftY).toBe(0)
  const final = Object.fromEntries([...plan.moves].map(([id, move]) => [id, move.to]))
  const again = nestedPrototypeView(d, screen.id, final, true)
  expect(planNestedScrollTo(d, d.pages[0].id, again.ranges, target.id, { x: 8, y: 6 }, { alignY: 'center' }).moves.size).toBe(0)
})

test('#6673 respects the custom viewport, disabled axes and scroll limits', () => {
  const { d, screen, outer, inner, target } = fixture(true)
  const view = nestedPrototypeView(d, screen.id, {}, true)
  const range = view.ranges.get(inner.id)
  if (!range) throw new Error('missing inner viewport')
  view.ranges.set(inner.id, { ...range, height: 160, viewport: { width: 300, height: 160 } })
  const align = { alignX: 'center', alignY: 'end' } as const
  const plan = planNestedScrollTo(d, d.pages[0].id, view.ranges, target.id, undefined, align)
  expect(plan.moves.get(inner.id)?.to).toEqual({ x: 0, y: 180 })
  expect(plan.moves.get(outer.id)?.to).toEqual({ x: 70, y: 0 })
  const clamped = planNestedScrollTo(d, d.pages[0].id, view.ranges, target.id, { x: -500, y: 500 }, align)
  expect(clamped.moves.get(inner.id)?.to).toEqual({ x: 0, y: range.max.y })
  expect(clamped.moves.has(outer.id)).toBe(false)
})
