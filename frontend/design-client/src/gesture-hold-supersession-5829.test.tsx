import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, test, vi } from 'vitest'
import { Canvas } from './Canvas'
import { PendingEditContext } from './pending-edit-context'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { blank, node } from './model'
import { installCanvasGestureDom } from './canvas-gesture-test-dom'
import { installTestGlobals } from './test-dom'
// Controlled publication produces deterministic held-frame ordering; no physical pixel/GPU claims.
const boundary=vi.hoisted(()=>({props:null as import('./kernel/Surface').SurfaceProps|null,hold:false}))
vi.mock('./kernel/Surface',async()=>{
 const {useLayoutEffect}=await import('react')
 return {KernelSurface(props:import('./kernel/Surface').SurfaceProps){
  boundary.props=props
  useLayoutEffect(()=>{if(!boundary.hold)props.onPresentation?.({...props,epoch:props.presentationEpoch!,pixelRatio:1,managed:false,computeBackend:'cpu',preview:false,gpuOverlay:false})},[props.document,props.pageId,props.view,props.width,props.height,props.presentationEpoch,props.onPresentation])
  return <div className="kernel-presentation" data-presentation-ready="true"><canvas width={1000} height={800}/></div>
 }}
})
for(const mode of ['figma','sketch'] as const)for(const next of ['opacity','delete','rename','exact','undo','noop'] as const)test('held overlay lifecycle '+mode+' '+next,async()=>{
 boundary.hold=false;boundary.props=null
 const {dom,frames}=installCanvasGestureDom()
 Object.defineProperty(navigator,'platform',{configurable:true,value:'Linux x86_64'})
 installTestGlobals({ getComputedStyle: () => ({ visibility: 'visible', display: 'block', opacity: '1', zIndex: '0' }) })
 const context={scale(){},drawImage(){},clearRect(){},setTransform(){},fillRect(){},getImageData(_x:number,_y:number,w:number,h:number){return {data:new Uint8ClampedArray(w*h*4)}},putImageData(){}}
 vi.mocked(HTMLCanvasElement.prototype.getContext).mockImplementation(((kind:string)=>kind==='2d'?context:null) as unknown as HTMLCanvasElement['getContext'])
 interfacePreference.reset();interfacePreference.set({uiMode:mode,locale:'en',reducedMotion:true})
 const doc=blank(),shape=node('rectangle',100,100,100,100)
 doc.pages[0].children=[shape.id];doc.pages[0].background='#ffffff';doc.nodes={[shape.id]:shape}
 const e=new Editor(doc),mount=document.createElement('div');document.body.append(mount);const root=createRoot(mount)
 async function flush(){await act(async()=>{const batch=[...frames.values()];frames.clear();for(const f of batch)f(performance.now());for(let i=0;i<4;i++)await Promise.resolve()})}
 try{
  e.set({view:{x:0,y:0,zoom:1},grid:false,checkerboard:false,snap:false,snapPixels:false});e.select([shape.id])
  await act(async()=>{root.render(<PendingEditContext.Provider value={e}><Canvas editor={e}/></PendingEditContext.Provider>);for(let i=0;i<6;i++)await Promise.resolve()})
  await flush()
  const host=mount.querySelector<HTMLElement>('[data-testid="canvas"]')!
  function pointer(type:string,x:number,y:number){const ev=new MouseEvent(type,{bubbles:true,cancelable:true,clientX:x,clientY:y,button:0,buttons:type==='pointerup'?0:1});Object.defineProperties(ev,{pointerId:{value:9},isPrimary:{value:true},pointerType:{value:'mouse'}});host.dispatchEvent(ev)}
  const overlay=()=>host.querySelector('[data-testid="gesture-follow"]')
  const present=async(document=e.state.doc,preview=false)=>{const p=boundary.props!;await act(async()=>p.onPresentation?.({...p,document,interactionDocument:undefined,epoch:p.presentationEpoch!,pixelRatio:1,managed:false,computeBackend:'cpu',preview,gpuOverlay:false}));await flush()}
  await present()
  boundary.hold=true
  const v=e.state.view,x=150*v.zoom+v.x,y=150*v.zoom+v.y
  await act(async()=>pointer('pointerdown',x,y))
  await act(async()=>pointer('pointermove',x+25,y+31));await flush()
  expect(overlay(),'real gesture DOM must mount').not.toBeNull()
  await act(async()=>pointer('pointerup',x+25,y+31));await flush()
  expect(overlay(),'own drag commit must retain snapshot until exact presentation').not.toBeNull()
  const old=e.state.doc
  if(next==='exact'){
   await present(old,true)
   expect(overlay(),'preview cannot release snapshot').not.toBeNull()
   await present(old,false)
   expect(overlay(),'exact own commit frame releases overlay').toBeNull()
   await act(async()=>e.update([shape.id],{opacity:0.4},'Subsequent opacity'))
  }else if(next==='undo'){
   await act(async()=>e.undo());await flush()
   expect(overlay(),'undo releases held overlay').toBeNull()
   await act(async()=>e.redo())
  }else if(next==='noop'){
   await act(async()=>e.update([shape.id],{name:e.state.doc.nodes[shape.id].name},'No operation'))
   await flush()
   expect(e.state.doc).toBe(old)
   expect(overlay(),'unchanged edit does not release held overlay').not.toBeNull()
   await present()
  }else{
   if(next==='delete')await act(async()=>e.remove())
   else if(next==='rename')await act(async()=>e.update([shape.id],{name:'renamed after drag'},'Subsequent rename'))
   else await act(async()=>e.update([shape.id],{opacity:0.4},'Subsequent opacity'))
   await flush()
   expect(e.state.doc).not.toBe(old)
   if(next==='delete')expect(e.authoredDocument.nodes[shape.id]).toBeUndefined()
   if(next==='rename')expect(e.authoredDocument.nodes[shape.id].name).toBe('renamed after drag')
   if(next==='opacity')expect(e.authoredDocument.nodes[shape.id].opacity).toBe(0.4)
   expect(overlay(),'superseded snapshot should not hide subsequent edit').toBeNull()
   await present()
  }
  await flush()
  expect(overlay()).toBeNull()
 }finally{await act(async()=>root.unmount());e.dispose();interfacePreference.reset();dom.window.close();vi.unstubAllGlobals();vi.restoreAllMocks()}
},120000)
