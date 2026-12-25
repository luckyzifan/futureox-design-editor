import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, test, vi } from 'vitest'
import { Canvas } from './Canvas'
import { Layers } from './Layers'
import { PendingEditContext } from './pending-edit-context'
import { Editor, type EditorEditEvent } from './engine'
import { interfacePreference } from './interface-preference'
import { shortcutPreference } from './shortcut-preference'
import { allParents, apply, worldMatrix } from './geometry'
import { layerTreeRows } from './layer-tree'
import { parseDocumentJson } from './document-compact-json'
import { validateDocument, type DesignDocument } from './model'
import { installCanvasGestureDom } from './canvas-gesture-test-dom'
import { import_sketch_json } from './generated/design-kernel/design_kernel'
import { encodeDocumentBinary } from './kernel/binfmt'
vi.mock('./kernel/Surface',async()=>{const {useLayoutEffect}=await import('react');return {KernelSurface(props:import('./kernel/Surface').SurfaceProps){useLayoutEffect(()=>{props.onPresentation?.({...props,epoch:props.presentationEpoch!,pixelRatio:1,managed:false})},[props.document,props.pageId,props.view,props.width,props.height,props.presentationEpoch,props.onPresentation]);return <div data-testid="software-reference-boundary"/>}}})
const hash=(b:Uint8Array)=>createHash('sha256').update(b).digest('hex')
const id='0D8C0734-DFAC-4C2B-AC1A-D719D21C6CA5'
for(const mode of ['sketch','figma'] as const)test(`117 vector 2 high-zoom edge resize commits and undoes once in mounted ${mode}`,async()=>{
 const {dom,frames}=installCanvasGestureDom();Object.defineProperty(navigator,'platform',{configurable:true,value:'Linux x86_64'});interfacePreference.reset();interfacePreference.set({uiMode:mode,locale:'en',reducedMotion:true});shortcutPreference.reset()
 const raw=readFileSync(new URL('../../../testing/fixtures/user-regression-20261109/117.sketch',import.meta.url));if(raw.subarray(0,40).toString().startsWith('version https://git-lfs')){interfacePreference.reset();shortcutPreference.reset();dom.window.close();vi.unstubAllGlobals();vi.restoreAllMocks();return};expect(hash(raw)).toBe('d494693eadf269e7fa29e4cc56e893f5890c02f4d96f4561065c851818a85d70')
 const d=validateDocument(parseDocumentJson(import_sketch_json(raw)).document as DesignDocument), e=new Editor(d),mount=document.createElement('div');document.body.append(mount);const root=createRoot(mount),events:EditorEditEvent[]=[];const dispose=e.subscribeEdits(x=>events.push(x))
 try{
  const n=e.authoredDocument.nodes[id];expect(n).toBeDefined();expect(n.width).toBeCloseTo(10,8);expect(n.height).toBeCloseTo(10,8);const parents=allParents(e.authoredDocument),parent=parents.get(id);for(let at=parent;at&&e.authoredDocument.nodes[at];at=parents.get(at))e.setLayerExpanded(at,true,mode)
  const zoom=17.58,mid=apply(worldMatrix(e.authoredDocument,id),{x:n.width/2,y:n.height/2});e.set({view:{zoom,x:500-mid.x*zoom,y:400-mid.y*zoom},pixelGrid:false,snap:false,snapPixels:false})
  await act(async()=>{root.render(<PendingEditContext.Provider value={e}><Layers editor={e} showPages={false}/><Canvas editor={e}/></PendingEditContext.Provider>);for(let i=0;i<6;i++)await Promise.resolve()})
  const host=mount.querySelector<HTMLElement>('[data-testid="canvas"]')!
  const flush=async()=>{await act(async()=>{const batch=[...frames.values()];frames.clear();for(const f of batch)f(performance.now());for(let i=0;i<4;i++)await Promise.resolve()})}
  const pointer=(type:string,x:number,y:number,target:Element=host)=>{const ev=new MouseEvent(type,{bubbles:true,cancelable:true,clientX:x,clientY:y,button:0,buttons:type==='pointerup'?0:1});Object.defineProperties(ev,{pointerId:{value:9},isPrimary:{value:true},pointerType:{value:'mouse'}});target.dispatchEvent(ev)}
  const rows=layerTreeRows(e.state.doc,e.state.page,{rootFramesOpen:mode==='sketch',overrides:e.layerDisclosureOverrides(mode)},'');const idx=rows.findIndex(r=>r.id===id);expect(idx).toBeGreaterThanOrEqual(0);const list=mount.querySelector<HTMLElement>('.layer-list')!;await act(async()=>{list.scrollTop=Math.max(0,idx*(mode==='sketch'?25:32)-120);list.dispatchEvent(new Event('scroll',{bubbles:true}))});await flush();const row=mount.querySelector<HTMLElement>(`[data-testid="layer-${id}"]`)!;expect(row).not.toBeNull();await act(async()=>row.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',code:'Enter',bubbles:true,cancelable:true})));await flush();expect(e.state.selection).toEqual([id]);expect(e.canUndo).toBe(false)
  const before=encodeDocumentBinary(e.authoredDocument),beforeHeight=e.authoredDocument.nodes[id].height,beforeMatrix=e.authoredDocument.nodes[id].transform,edge=mount.querySelector<SVGLineElement>('[data-testid="resize-edge-2"]');expect(edge).not.toBeNull();const edgeCenter={x:(Number(edge!.getAttribute('x1'))+Number(edge!.getAttribute('x2')))/2,y:(Number(edge!.getAttribute('y1'))+Number(edge!.getAttribute('y2')))/2};const view=e.state.view,center={x:mid.x*view.zoom+view.x,y:mid.y*view.zoom+view.y};const end={x:edgeCenter.x+(edgeCenter.x-center.x)*2.8125/(beforeHeight/2),y:edgeCenter.y+(edgeCenter.y-center.y)*2.8125/(beforeHeight/2)}
  await act(async()=>pointer('pointerdown',edgeCenter.x,edgeCenter.y,edge!));expect(e.interactionActive).toBe(true);await act(async()=>pointer('pointermove',end.x,end.y));await flush();await act(async()=>pointer('pointerup',end.x,end.y));await flush()
  const after=e.authoredDocument.nodes[id],beforeUndo={height:after.height,width:after.width,transform:after.transform,vertices:after.network?.vertices,version:e.state.version,editCount:events.filter(v=>v.kind==='edit').length,parent:allParents(e.authoredDocument).get(id)};const afterFD=encodeDocumentBinary(e.authoredDocument);expect(hash(afterFD)).not.toBe(hash(before));await act(async()=>e.undo());await flush();const undone=e.authoredDocument.nodes[id],afterUndo={height:undone.height,width:undone.width,transform:undone.transform,vertices:undone.network?.vertices,canUndo:e.canUndo,fdEqual:hash(encodeDocumentBinary(e.authoredDocument))===hash(before)};expect(beforeUndo.height).toBeCloseTo(12.8125,6);expect(beforeUndo.editCount).toBe(1);expect(beforeUndo.parent).toBe(parent);expect(undone.transform).toEqual(beforeMatrix);expect(undone.network?.vertices).toEqual(n.network?.vertices);expect(events.map(v=>v.kind)).toEqual(['edit','undo']);expect(beforeUndo.height).toBeGreaterThan(10);expect(beforeUndo.width).toBeCloseTo(10,6);expect(afterUndo.fdEqual).toBe(true);expect(afterUndo.canUndo).toBe(false)
 }finally{dispose();await act(async()=>root.unmount());e.dispose();interfacePreference.reset();shortcutPreference.reset();dom.window.close();vi.unstubAllGlobals();vi.restoreAllMocks()}
},120000)
