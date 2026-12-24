import { expect, test } from 'vitest'
import { resizeInBasis } from './canvas-view'
import type { Matrix } from './model'
const identity:Matrix=[1,0,0,1,0,0]
const cases = [0,1e-12,1e-10]
for(const width of cases) for(const height of cases) for(const zoom of [1,16,256]) {
  test(`#6153 zero-area box ${width}×${height} at ${zoom}x never explodes on aspect snap`,()=>{
    const box={x:0,y:0,width,height}
    for(const corner of [0,2,4,5,6,7]) for(const center of [false,true]) {
      const result=resizeInBasis(identity,box,{x:0,y:0},{x:50,y:50},corner,true,center,true,undefined,zoom)
      expect(result).toEqual(identity)
    }
  })
}
test.each([1,16,256])('horizontal and vertical real lines keep nonzero scale at %sx',zoom=>{
  expect(resizeInBasis(identity,{x:0,y:0,width:100,height:0},{x:100,y:0},{x:50,y:0},2,true,false,true,undefined,zoom)).toEqual([.5,0,0,.5,0,0])
  expect(resizeInBasis(identity,{x:0,y:0,width:0,height:100},{x:0,y:100},{x:0,y:50},2,true,false,true,undefined,zoom)).toEqual([.5,0,0,.5,0,0])
})
test('nondegenerate box remains proportional and snapped',()=>{
  expect(resizeInBasis(identity,{x:0,y:0,width:100,height:50},{x:100,y:50},{x:151.4,y:75.7},2,true,false,true)).toEqual([1.51,0,0,1.51,0,0])
})
