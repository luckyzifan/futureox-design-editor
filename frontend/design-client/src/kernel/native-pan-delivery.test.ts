import { expect, test } from 'vitest'
import { blank } from '../model'
import { queuePanReceipt, type PanDelivery, type PanReceipt } from './native-pan-delivery'

function fixture() {
  const document=blank(), client={} as PanReceipt['client']
  const receipt=(id:number,projectedOnly:boolean):PanReceipt=>{
    const view={x:id,y:0,zoom:2}
    return {client,projectedOnly,
      frame:{ids:[id],view,width:400,height:300,dpr:2,interaction:false,preview:projectedOnly},
      source:{document,pageId:document.pages[0].id,epoch:1,pixelRatio:2,view,width:400,height:300,managed:false,preview:projectedOnly}}
  }
  const first=receipt(1,false)
  const batch:PanDelivery={...first,handle:42}
  return {receipt,first,batch}
}
test('native camera updates never turn a projected frame into a worker acknowledgement',()=>{
  const {batch,receipt,first}=fixture()
  for(let i=2;i<=200;i++)queuePanReceipt(batch,receipt(i,true))
  expect(batch.frame).toBe(first.frame)
  expect(batch.source).toBe(first.source)
  expect(batch.projectedOnly).toBe(false)
  expect(batch.projection?.projectedOnly).toBe(true)
  expect(batch.projection?.frame.ids).toEqual([200])
  const next=receipt(201,false)
  queuePanReceipt(batch,next)
  expect(batch.projection).toBeUndefined()
  expect(batch.frame).toBe(next.frame)
  expect(batch.handle).toBe(42)
})
test.each(['client','document','page','epoch'])('changing %s releases the previous owner',change=>{
  const {batch,receipt}=fixture()
  queuePanReceipt(batch,receipt(2,true))
  const next=receipt(3,true)
  if(change==='client')next.client={} as PanReceipt['client']
  if(change==='document')next.source.document=blank()
  if(change==='page')next.source.pageId='other'
  if(change==='epoch')next.source.epoch++
  queuePanReceipt(batch,next)
  expect(batch.projectedOnly).toBe(true)
  expect(batch.frame).toBe(next.frame)
  expect(batch.projection).toBeUndefined()
})
test('an actual receipt supersedes a coalesced preview without reordering it',()=>{
  const {batch,receipt}=fixture()
  batch.projectedOnly=true
  queuePanReceipt(batch,receipt(2,true))
  queuePanReceipt(batch,receipt(3,false))
  expect(batch.frame.ids).toEqual([3])
  expect(batch.projectedOnly).toBe(false)
  expect(batch.projection).toBeUndefined()
})
