import { expect, test, vi } from 'vitest'
import { VectorEngine } from '../../generated/design-kernel/design_kernel'
import { blank, node, paint } from '../../model'
import { decodeScenePacket } from './scene-packet'
import { reuseExactSceneSources } from './exact-scene-reuse'
import { preparePreviewSelection } from './translated-scene'
import { FrameResources } from './frame-resources'
import { bindSourceIdentity } from './source-identity'

test('a bound native node identity cannot certify replacement program storage',()=>{
  const doc=blank(),shape=node('rectangle',8,8,24,24);shape.fills=[paint('#4477aa')]
  doc.nodes[shape.id]=shape;doc.pages[0].children=[shape.id]
  const kernel=new VectorEngine(),store=new FrameResources()
  try{
    kernel.load_document(JSON.stringify(doc));kernel.bind_frame_scene_scope('exact-program-owner')
    const compile=()=>{const lease=store.capture();try{return decodeScenePacket(kernel.compile_gpu_packet(JSON.stringify({
      pageId:doc.pages[0].id,width:64,height:64,view:{x:0,y:0,zoom:1},frameResources:lease.acknowledgement})),store,lease)}finally{lease.release()}}
    const old=compile(),next=compile(),bad={...next,curves:new Float32Array(next.curves!)}
    new Uint32Array(bad.curves.buffer)[bad.nodes[shape.id].fill.area!.first*4]^=1
    expect(reuseExactSceneSources(old,bad).nodes[shape.id].previewSource).toBeUndefined()
    expect(old.curves).not.toEqual(bad.curves)
  }finally{kernel.free()}
})

test('exact recompilation retains unchanged source pixels but rejects changed geometry, camera and bit patterns', () => {
  const doc=blank(), a=node('rectangle',10.125,12.25,40,30), b=node('rectangle',70,10,24,24)
  a.fills=[paint('#dd3344')]; b.fills=[paint('#3388cc')]
  doc.nodes[a.id]=a;doc.nodes[b.id]=b;doc.pages[0].children=[a.id,b.id]
  const kernel=new VectorEngine(), options={pageId:doc.pages[0].id,width:140,height:100,view:{x:.375,y:.125,zoom:1.2},transparent:false,grid:false}
  const compile=(document=doc)=>{kernel.load_document(JSON.stringify(document));return decodeScenePacket(kernel.compile_gpu_packet(JSON.stringify(options)))}
  try {
    const old=compile(), moved=compile({...doc,nodes:{...doc.nodes,[a.id]:{...a,transform:[1,0,0,1,11.25,12.25]}}})
    const reused=reuseExactSceneSources(old,moved)
    expect(reused.nodes[b.id].previewSource).toBe(old.nodes[b.id])
    expect(reused.nodes[a.id].previewSource).toBeUndefined()
    expect(reuseExactSceneSources({...old,interactionContentWindow:undefined},moved).nodes[b.id].previewSource)
      .toBe(old.nodes[b.id])
    const changedView={...moved,view:{...moved.view,x:moved.view.x+.125}}
    expect(reuseExactSceneSources(old,changedView).nodes[b.id].previewSource).toBeUndefined()
    const bad={...moved,curves:new Float32Array(moved.curves||[])}
    const offset=bad.nodes[b.id].fill.area!.first*4
    new Uint32Array(bad.curves.buffer)[offset]^=1
    expect(reuseExactSceneSources(old,bad).nodes[b.id].previewSource).toBeUndefined()
    // A previous lease is never modified by proof or failure.
    expect(old.nodes[b.id].previewSource).toBeUndefined()
  } finally {kernel.free()}
})

test('unchanged ancestor metadata cannot certify a subtree containing a moved descendant', () => {
  const doc=blank(), parent=node('frame',0,0,120,120), child=node('rectangle',10,10,20,20)
  parent.children=[child.id];doc.nodes[parent.id]=parent;doc.nodes[child.id]=child;doc.pages[0].children=[parent.id]
  const kernel=new VectorEngine()
  try {
    kernel.load_document(JSON.stringify(doc)); const options=JSON.stringify({pageId:doc.pages[0].id,width:128,height:128,view:{x:0,y:0,zoom:1}})
    const old=preparePreviewSelection(decodeScenePacket(kernel.compile_gpu_packet(options)),[child.id])
    const next=preparePreviewSelection(decodeScenePacket(kernel.compile_gpu_packet(options)),[child.id])
    expect(reuseExactSceneSources(old,next).nodes[parent.id].previewSource).toBeUndefined()
  }finally{kernel.free()}
})

test('analytic native poses can share complete coverage across a new receipt only when its words match', () => {
  const doc=blank(), shape=node('rectangle',8,8,24,24)
  shape.fills=[paint('#4477aa')]
  doc.nodes[shape.id]=shape;doc.pages[0].children=[shape.id]
  const kernel=new VectorEngine(), lease={}
  vi.stubEnv('VITE_DESIGN_ANALYTIC_POSE_DEMAND','1')
  try {
    kernel.load_document(JSON.stringify(doc))
    const options=JSON.stringify({pageId:doc.pages[0].id,width:64,height:64,view:{x:0,y:0,zoom:1}})
    const compile=()=>({...decodeScenePacket(kernel.compile_gpu_packet(options)),
      nativeInteraction:true,interactionRetained:true,interactionLocalFootprint:true,coherentSamples:false,interactionLease:lease})
    const old=compile(), fresh=compile()
    bindSourceIdentity(old.nodes[shape.id],'local-pose',1)
    bindSourceIdentity(fresh.nodes[shape.id],'local-pose',2)
    expect(reuseExactSceneSources(old,fresh).nodes[shape.id].previewSource).toBe(old.nodes[shape.id])
    const bad={...fresh,curves:new Float32Array(fresh.curves!)}
    new Uint32Array(bad.curves.buffer)[bad.nodes[shape.id].fill.area!.first*4]^=1
    expect(reuseExactSceneSources(old,bad).nodes[shape.id].previewSource).toBeUndefined()
    vi.stubEnv('VITE_DESIGN_ANALYTIC_POSE_DEMAND','0')
    expect(reuseExactSceneSources(old,fresh).nodes[shape.id].previewSource).toBeUndefined()
  } finally {
    vi.unstubAllEnvs()
    kernel.free()
  }
})

test('toggling gestureSoftEffects on a native retained lease preserves stationary sources without reusing moving nodes', () => {
  const doc = blank(), moving = node('rectangle', 8, 8, 24, 24), stationary = node('rectangle', 48, 8, 24, 24)
  moving.fills = [paint('#dd3344')]; stationary.fills = [paint('#3388cc')]
  doc.nodes[moving.id] = moving; doc.nodes[stationary.id] = stationary; doc.pages[0].children = [moving.id, stationary.id]
  const kernel = new VectorEngine(), lease = {}
  const options = JSON.stringify({ pageId: doc.pages[0].id, width: 96, height: 64, view: { x: 0, y: 0, zoom: 1 } })
  try {
    kernel.load_document(JSON.stringify(doc))
    const base = {
      ...preparePreviewSelection(decodeScenePacket(kernel.compile_gpu_packet(options)), [moving.id]),
      nativeInteraction: true, interactionRetained: true, interactionLease: lease, interactionSelection: [moving.id],
      gestureSoftEffects: false, skipInteractionCacheFill: false,
    }
    const next = {
      ...preparePreviewSelection(decodeScenePacket(kernel.compile_gpu_packet(options)), [moving.id]),
      nativeInteraction: true, interactionRetained: true, interactionLease: lease, interactionSelection: [moving.id],
      gestureSoftEffects: true, skipInteractionCacheFill: true,
    }
    const reused = reuseExactSceneSources(base, next)
    expect(reused.nodes[stationary.id].previewSource).toBe(base.nodes[stationary.id])
    expect(reused.nodes[moving.id].previewSource).toBeUndefined()
    // Non-retained scenes still enforce exact policy equality on gestureSoftEffects.
    const nonRetained = reuseExactSceneSources({ ...base, interactionRetained: false }, { ...next, interactionRetained: false })
    expect(nonRetained.nodes[stationary.id].previewSource).toBeUndefined()
  } finally {
    kernel.free()
  }
})
