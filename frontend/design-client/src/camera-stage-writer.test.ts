// @vitest-environment jsdom
import { test, expect, vi } from 'vitest'
import { cameraGroupTransform, cameraStageWriter } from './canvas-camera-free'
test('camera samples reuse the stage lookup and drain marker changes before the next paint',()=>{
 const stage = document.createElementNS('http://www.w3.org/2000/svg','svg')
 stage.innerHTML='<g data-canvas-camera-pan="world"/>'
 const query=vi.spyOn(stage,'querySelectorAll')
 const writer=cameraStageWriter()
 const initial={x:0,y:0,zoom:1}
 for(let i=1;i<=120;i++) writer.apply(stage,initial,{...initial,x:i})
 expect(query).toHaveBeenCalledTimes(1)
 const replacement=document.createElementNS(stage.namespaceURI,'g')
 replacement.setAttribute('data-canvas-camera-pan','screen')
 stage.replaceChildren(replacement)
 const next={x:1,y:2,zoom:1.1}
 writer.apply(stage,initial,next)
 expect(replacement.getAttribute('transform')).toBe(cameraGroupTransform('screen',initial,next))
 replacement.setAttribute('data-canvas-camera-pan','world')
 replacement.setAttribute('data-canvas-pan-ox','40')
 writer.apply(stage,initial,next)
 expect(replacement.getAttribute('transform')).toBe(cameraGroupTransform('world',initial,next,40))
 expect(query).toHaveBeenCalledTimes(3)
 writer.dispose()
})

test('a projected native camera owns the stage once and keeps late releases from restoring another owner',async()=>{
 const {setStageProjection}=await import('./canvas-camera-free')
 vi.stubEnv('VITE_DESIGN_SHARED_MOTION','1')
 const stage=document.createElementNS('http://www.w3.org/2000/svg','svg')
 stage.innerHTML='<g data-canvas-camera-pan="world" data-canvas-pan-ox="8"/><g data-canvas-camera-pan="screen"/>'
 stage.style.setProperty('--canvas-chrome-x','10px')
 stage.style.setProperty('--canvas-chrome-y','20px')
 stage.style.setProperty('--canvas-chrome-zoom','2')
 const writer=cameraStageWriter(),a={},b={}
 const origin={x:10,y:20,zoom:2}
 const world=stage.children[0],screen=stage.children[1]
 const move=vi.spyOn(world,'setAttribute')
 try {
   writer.apply(stage,origin,{x:12,y:23,zoom:2})
   expect(world.getAttribute('transform')).toBe('translate(28 23) scale(2)')
   setStageProjection(stage,a,true)
   expect(world.getAttribute('transform')).toBe('translate(26 20) scale(2)')
   expect(screen.getAttribute('transform')).toBe('translate(0 0)')
   move.mockClear()
   for(let i=0;i<120;i++)writer.apply(stage,origin,{x:i,y:24,zoom:2})
   setStageProjection(stage,b,true)
   setStageProjection(stage,a,false)
   expect(move).not.toHaveBeenCalled()
   setStageProjection(stage,b,false)
   expect(world.getAttribute('transform')).toBe('translate(135 24) scale(2)')
   expect(screen.getAttribute('transform')).toBe('translate(109 4)')
   setStageProjection(stage,a,true)
   writer.apply(stage,origin,{x:300,y:90,zoom:2.5})
   stage.style.setProperty('--canvas-chrome-zoom','3')
   world.setAttribute('transform','scale(3)')
   setStageProjection(stage,a,false)
   expect(world.getAttribute('transform')).toBe('scale(3)')
 } finally {writer.dispose();vi.unstubAllEnvs()}
})

test('disabled motion leaves per-group projection and observer cleanup intact',async()=>{
 const {setStageProjection}=await import('./canvas-camera-free')
 vi.stubEnv('VITE_DESIGN_SHARED_MOTION','0')
 const stage=document.createElementNS('http://www.w3.org/2000/svg','svg')
 stage.innerHTML='<g data-canvas-camera-pan="world"/>'
 const writer=cameraStageWriter(),lease={}
 try {
   setStageProjection(stage,lease,true)
   writer.apply(stage,{x:0,y:0,zoom:1},{x:9,y:12,zoom:1})
   expect(stage.firstElementChild?.getAttribute('transform')).toBe('translate(9 12) scale(1)')
 } finally {writer.dispose();setStageProjection(stage,lease,false);vi.unstubAllEnvs()}
})

test('a native pan defers only the displayed pose and yields on a miss, command, zoom or detached stage',async()=>{
 const {projectedPanSnapshot,stageHasCamera,setStageProjection}=await import('./canvas-camera-free')
 const el=document.createElementNS('http://www.w3.org/2000/svg','svg')
 document.body.append(el)
 const stage={current:el}, anchor={x:1,y:2,zoom:3}
 let current=anchor,command=false,covered=true
 const editor={viewSnapshot:()=>current,isCommandView:()=>command}
 const owner={hasNativePose:(v:typeof anchor)=>covered&&v.x===current.x&&v.y===current.y&&v.zoom===current.zoom}
 const read=projectedPanSnapshot(editor,stage)
 try {
   current={...anchor,x:2}
   expect(read()).toBe(current)
   setStageProjection(el,owner,true)
   const preview={...anchor,x:3}
   current=preview
   expect(read()).toBe(preview)
   for(let x=4;x<=123;x++){
     current={...anchor,x}
     expect(read()).toBe(preview)
   }
   expect(stageHasCamera(el,anchor)).toBe(false)
   command=true; expect(read()).toBe(current)
   command=false; covered=false;expect(read()).toBe(current)
   covered=true;current={...anchor,zoom:3.1};expect(read()).toBe(current)
   current={...anchor,x:30};setStageProjection(el,owner,false);expect(read()).toBe(current)
   setStageProjection(el,owner,true);el.remove();expect(read()).toBe(current)
 }finally{setStageProjection(el,owner,false);el.remove()}
})

test('camera shell keeps its snapshot through covered small wheel ticks and releases on content changes',async()=>{
 const {createShellSnapshotStore}=await import('./canvas-types')
 const {isZoomWithinCameraFreeBudget}=await import('./canvas-camera-free')
 let state={page:'a',selection:[] as string[]}
 let covered=false, command=false
 const editor={state:{view:{x:0,y:0,zoom:1}},canvasSnapshot:()=>state,isCommandView:()=>command}
 const store=createShellSnapshotStore(editor as unknown as Parameters<typeof createShellSnapshotStore>[0],
   (old,view)=>covered&&isZoomWithinCameraFreeBudget(old,view.zoom))
 store.active.current=true
 const change=(zoom:number)=>{editor.state.view={x:2,y:2,zoom};return store.getSnapshot()}
 const first=store.getSnapshot()
 covered=true
 for(let n=1;n<=40;n++)expect(change(1+n/100)).toBe(first)
 expect(change(1.5)).not.toBe(first)
 const last=store.getSnapshot()
 state={...state,selection:['x']}
 expect(change(1.6)).not.toBe(last)
 command=true
 expect(change(1.62).zoom).toBe(1.62)
 covered=false;command=false
 expect(change(1.63).zoom).toBe(1.63)
})
