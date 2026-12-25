import { expect, test } from 'vitest'
import { blank, node, validateDocument } from './model'
import { initialPrototype, prototypeEvent, type PrototypeState, type PrototypeAction } from './prototype'
import { encodeDocumentBinary, decodeDocumentBinary } from './kernel/binfmt'
function fixture() {
  const d=blank('Back overlay regression')
  const frames=[0,1,2,3,4].map(i=>node('frame',i*250,0,200,200))
  d.schemaVersion=37;d.nodes=Object.fromEntries(frames.map(n=>[n.id,n]));d.pages[0].children=frames.map(n=>n.id)
  return {d,frames}
}
function apply(d:ReturnType<typeof fixture>['d'],s:PrototypeState,id:string,action:PrototypeAction) {
  return prototypeEvent(d,s,id,'click',{trigger:'click',actions:[action]})
}
const overlay=(target:string,x:number):PrototypeAction=>({kind:'overlay',target,transitionStyle:'none',overlayPosition:{origin:'manual',x,y:x+10,padding:0,background:false}})
test.each([2,3])('no page history, %i stacked overlays are peeled one at a time',count=>{
  const {d,frames}=fixture(),ids=frames.map(n=>n.id)
  const encoded=encodeDocumentBinary(d);let s=initialPrototype(d)
  for(let i=1;i<=count;i++)s=apply(d,s,ids[i-1],overlay(ids[i],i*11))
  expect(s.overlays).toEqual(ids.slice(1,count+1));expect(s.history).toEqual([])
  for(let i=count;i>0;i--){
    const before=s
    s=apply(d,s,ids[i],{kind:'back'})
    expect(s.current).toBe(ids[0]);expect(s.history).toEqual([]);expect(s.overlays).toEqual(ids.slice(1,i))
    expect(s.overlayPositions?.map(p=>p?.x)).toEqual(Array.from({length:i-1},(_,idx)=>(idx+1)*11))
    expect(before.overlays).toEqual(ids.slice(1,i+1))
  }
  s=apply(d,s,ids[0],{kind:'back'});expect(s.overlays).toEqual([]);expect(s.current).toBe(ids[0])
  expect(encodeDocumentBinary(d)).toEqual(encoded);expect(encodeDocumentBinary(validateDocument(decodeDocumentBinary(encoded)))).toEqual(encoded)
})
test('with page history Back still returns to previous page and clears all overlays',()=>{
  const {d,frames}=fixture(),ids=frames.map(n=>n.id);let s=initialPrototype(d)
  s=apply(d,s,ids[0],{kind:'navigate',target:ids[1],transitionStyle:'none'})
  s=apply(d,s,ids[1],overlay(ids[2],15));s=apply(d,s,ids[2],overlay(ids[3],30))
  expect(s.overlays).toEqual(ids.slice(2,4));expect(s.history).toEqual([ids[0]])
  s=apply(d,s,ids[3],{kind:'back'})
  expect(s.current).toBe(ids[0]);expect(s.history).toEqual([]);expect(s.overlays).toEqual([]);expect(s.overlayPositions).toEqual([])
})
test('swap top overlay retains lower overlay and placement on no-history Back',()=>{
  const {d,frames}=fixture(),ids=frames.map(n=>n.id);let s=initialPrototype(d)
  s=apply(d,s,ids[0],overlay(ids[1],11));s=apply(d,s,ids[1],overlay(ids[2],22))
  s=apply(d,s,ids[2],{kind:'swap-overlay',target:ids[3],transitionStyle:'none'})
  expect(s.overlays).toEqual([ids[1],ids[3]]);expect(s.history).toEqual([])
  expect(s.overlayPositions?.[1]?.x).toBe(22)
  s=apply(d,s,ids[3],{kind:'back'})
  expect(s.overlays).toEqual([ids[1]]);expect(s.overlayPositions?.[0]?.x).toBe(11)
})
