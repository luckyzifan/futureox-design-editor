import { blank } from '../model'
import { expect, test } from 'vitest'
import type { PresentedFrame } from './Surface'
import type { ResidentFrame } from './gpu/resident-presenter'
import { canRevealAcceptedBitmap } from './native-resident-return'

const geometry={width:400,height:300,dpr:2,view:{x:7,y:11,zoom:.375}}
const ack={...geometry,presentationId:'accepted',ids:[9],interaction:false}
const doc = blank()
const source: PresentedFrame = {...geometry,document:doc,pageId:doc.pages[0].id,epoch:12,pixelRatio:2,managed:false,computeBackend:'webgpu'}
const tile={gpuTile:9,x:1,y:2,width:800,height:600,zoom:.75}
const shown={...geometry,presentationId:'accepted',interaction:false,items:[{tile,active:true}]} as ResidentFrame
const target={...shown,presentationId:'next'}
test('a visibility change can restore only the original untransformed, complete bitmap',()=>{
  expect(canRevealAcceptedBitmap(ack,source,shown,target,source)).toBe(true)
  for(const change of [{presentationId:'mismatch'},{ids:[]},{ids:[10]},{interaction:true},{preview:true},
    {panBacking:true},{zoomUnderlay:true},{dpr:1},{width:401},{view:{...geometry.view,x:8}}])
    expect(canRevealAcceptedBitmap({...ack,...change},source,shown,target,source)).toBe(false)
  for(const change of [{preview:true},{document:{...doc}},{pageId:'b'},{epoch:13},{displayCapability:'changed'},
    {pixelRatio:1},{gpuOverlayIdentity:'changed'},{interactionDocument:{}},{animation:{clipId:'a'}}]){
    const altered={...source,...change} as PresentedFrame
    expect(canRevealAcceptedBitmap(ack,source,shown,target,altered)).toBe(false)
    expect(canRevealAcceptedBitmap(ack,altered,shown,target,source)).toBe(false)
  }
})
test('a changed composition or terminal receipt always requires its own handoff',()=>{
  for(const change of [{terminalQuality:{}},{items:[]},{items:[{active:true,tile:{...tile,phaseX:.25}}]},
    {items:[{active:true,tile:{...tile,gpuTile:10}}]},{overlay:{guides:[]}},{interaction:true},{zoomSample:true}])
    expect(canRevealAcceptedBitmap(ack,source,shown,{...target,...change} as ResidentFrame,source)).toBe(false)
})
