import { expect, test } from 'vitest'
import type { Driver, GpuNode, GpuScene } from './types'
import { canBatchSolids, viewportSolids, viewportGrid } from './viewport-solids'
import { independentFilters } from './viewport-filters'
import { viewportCamera } from './viewport-camera'
import { compileViewportRectangles } from '../module'
import { blank, node } from '../../model'
import { bindScenePlan } from './scene-index'
import type { KernelOptions } from '../client'

function fixture() {
  const doc=blank()
  const output={ x:0,y:0,w:512,h:512 }, extent={x:-2,y:-2,w:516,h:516}
  const nodes:Record<string,GpuNode>={}, world=new Float64Array(128*4)
  const roots=doc.pages[0].children
  for(let i=0;i<128;i++){
    const x=(i%16)*20+.125, y=Math.floor(i/16)*20+.75
    const shape=node('rectangle',x,y,8,11)
    doc.nodes[shape.id]=shape
    roots.push(shape.id)
    world.set([x,y,8,11],4*i)
  }
  const words=compileViewportRectangles(world,new Float64Array([0,0,1]),new Int32Array([-2,-2,516,516]))
  if(!words)throw Error('Missing rectangle programs')
  for (let i=0;i<roots.length;i++) {
    const at=i*32, id=roots[i], a=doc.nodes[id]
    const rect={x:words[at],y:words[at+1],w:words[at+2],h:words[at+3]}
    nodes[id]={id,rect,size:[8,11],matrix:a.transform,inverse:[1,0,0,1,-world[i*4],-world[i*4+1]],
      fill:{count:3,area:{first:i*8+1,count:7},rect,rule:'nonzero'},
      fills:a.fills,strokes:[],effects:[],children:[],opacity:1,blend:'normal'} as unknown as GpuNode
  }
  const scene={version:8,width:512,height:512,view:{x:0,y:0,zoom:1},roots,nodes,curves:words,extent,output,
    background:'#ffffff',transparent:false,grid:false,vertices:new Float32Array(0)} as GpuScene
  bindScenePlan(scene,{version:1,nodes:roots,roots,parents:[],rootFor:roots.map(id=>[id,id]),imageUses:[],features:0,unknownEffectSubtrees:[]})
  return {scene,doc,world,region:{x:0,y:0,width:512,height:512},options:{pageId:doc.pages[0].id,
    rasterProfile:'analytic',view:{x:0,y:0,zoom:1},width:512,height:512} as KernelOptions}
}

test('a complete scene reuses only the verified owner and the same admitted model at another camera',()=>{
  const {scene,doc,options,region,world}=fixture(), owner={}
  const first=viewportCamera(owner,doc,options)
  expect(first?.at(region)).toBeUndefined()
  expect(first?.learned()).toBe(false)
  first?.observe(scene)
  expect(first?.learned()).toBe(true)
  const next={...options,view:{x:-1.25,y:3,zoom:1.123}}
  const result=viewportCamera(owner,doc,next)?.at(region)
  expect(result?.curves).toEqual(compileViewportRectangles(world,new Float64Array([-1.25,3,1.123]),new Int32Array([-2,-2,516,516])))
  expect(result?.nodes[scene.roots[0]].matrix[0]).toBe(1.123)
  expect(viewportCamera({},doc,next)?.at(region)).toBeUndefined()
  expect(viewportCamera(owner,doc,{...next,width:500})?.learned()).toBe(false)
  expect(viewportCamera(owner,doc,next)?.at({...region,width:0})).toBeUndefined()
  expect(viewportCamera(owner,{...doc},next)?.at(region)).toBeUndefined()
  expect(viewportCamera(owner,doc,{...next,grid:true})?.at(region)).toBeUndefined()
  expect(viewportCamera(owner,doc,{...next,pageId:'other'})?.at(region)).toBeUndefined()
  const changed={}
  if (!scene.curves) throw Error('Missing curves')
  scene.curves[9]+=1
  viewportCamera(changed,doc,options)?.observe(scene)
  expect(viewportCamera(changed,doc,next)?.at(region)).toBeUndefined()
})

test('spatial lists preserve painter order and reject unsupported leaves, oversubscription and forged uploads',()=>{
  const {scene,region}=fixture()
  const plan=()=>viewportSolids(scene,scene.extent,16000,()=>[0.2,0.4,0.7],()=>1)
  const packed=plan()
  if(!packed)throw Error('Missing dense batch')
  const {data,count}=packed, cols=viewportGrid(data,count,scene.extent)
  expect(cols).toBe(33)
  expect(viewportGrid(data,count,{...scene.extent,x:1})).toBe(0)
  expect(viewportGrid(data.slice(),count,scene.extent)).toBe(0)
  for(let y=0;y<region.height;y+=7)for(let x=0;x<region.width;x+=9){
    const header=count*24+4*(Math.floor(y/16)*cols+Math.floor(x/16))
    const group=data.slice(data[header],data[header]+data[header+1])
    const px=x-2,py=y-2
    const covers=(i:number)=>{
      const r=scene.nodes[scene.roots[i]].rect
      return r.x<=px&&r.y<=py&&r.x+r.w>px&&r.y+r.h>py
    }
    const expected=scene.roots.flatMap((_,i)=>covers(i)?[i]:[])
    if (expected.length || group.length) expect([...group].filter(covers)).toEqual(expected)
  }
  scene.nodes[scene.roots[47]].clip=true
  expect(plan()).toBeUndefined()
  scene.nodes[scene.roots[47]].clip=false
  scene.roots.fill(scene.roots[0])
  expect(plan()).toBeUndefined()
})

test('readback, HDR, reference, managed display arithmetic and software commands remain outside the fast path',()=>{
  const driver={name:'webgpu',managed:true,analyticSolidsReady:true,drawAnalyticSolids:()=>true} as unknown as Driver
  const {scene}=fixture(), frame={present:true,readback:false}
  expect(canBatchSolids(driver,scene,true,frame)).toBe(true)
  expect(canBatchSolids(driver,scene,false,frame)).toBe(false)
  expect(canBatchSolids(driver,scene,true,{...frame,readback:true})).toBe(false)
  expect(canBatchSolids({...driver,hdr:true},scene,true,frame)).toBe(false)
  expect(canBatchSolids({...driver,displayMath:true},scene,true,frame)).toBe(false)
  expect(canBatchSolids(driver,{...scene,softwareRaster:true},true,frame)).toBe(false)
})

test('paint alpha, isolated strokes and layer opacity remain separate in the ordered pixel list',()=>{
  const {scene}=fixture()
  const shape=scene.nodes[scene.roots[0]]
  shape.opacity=.75
  shape.fills[0].opacity=.625
  shape.strokes=[{path:shape.fill,align:'inside',paint:{...shape.fills[0],opacity:.25}} as typeof shape.strokes[number]]
  const plan=viewportSolids(scene,scene.extent,16000,()=>[.1,.2,.3],()=>.5)
  if (!plan) throw Error('stroke was split')
  expect(plan.count).toBe(129)
  expect(plan.data[15]).toBe(.5)
  expect(plan.data[16]).toBe(.625)
  expect(plan.data[23]).toBe(0)
  expect(plan.data[24+6]).toBe(2)
  expect(plan.data[24+16]).toBe(.25)
  expect(plan.data[24+23]).toBe(.75)
  const header = plan.count*24
  expect([...plan.data.slice(plan.data[header],plan.data[header]+2)]).toEqual([0,1])
})

test('blur groups require identical scales and disjoint full support even across tile boundaries',()=>{
  const {scene}=fixture()
  for (const n of Object.values(scene.nodes)) {
    n.effects=[{kind:'blur',visible:true,radius:2} as typeof n.effects[number]]
    const {x,y,w,h}=n.fill.rect
    n.rect={x:x-4,y:y-4,w:w+8,h:h+8}
  }
  const first=scene.nodes[scene.roots[0]]
  delete scene.nodes[scene.roots[0]]
  expect(independentFilters(scene,0,scene.extent)?.end).toBe(128)
  scene.nodes[scene.roots[0]]=first
  first.effects[0].radius=4
  expect(independentFilters(scene,0,scene.extent)).toBeUndefined()
  first.effects[0].radius=2
  first.rect=first.fill.rect
  expect(independentFilters(scene,0,scene.extent)).toBeUndefined()
  scene.nodes[scene.roots[0]]=scene.nodes[scene.roots[1]]
  expect(independentFilters(scene,0,scene.extent)).toBeUndefined()
})
