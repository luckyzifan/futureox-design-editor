import { utilityAction, runUtilityAction, ActionSource, CanvasAction, ActionReason, type UtilityAction } from './canvas-utility-action'
import { memo, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import type {Editor} from './engine'
import { LAYOUT_GAP_LIMIT, type AutoLayout, type Matrix, type Point } from './model'
import { layoutGapMinimum } from './interface-layout'
import type { UiMode } from './interface-preference'
import {apply,inverse,worldMatrix} from './geometry'
import type {CanvasCamera,CanvasSize} from './canvas-camera'
import {screenToWorld} from './canvas-camera'
import {adjustLayoutHandle,layoutHandles,type LayoutHandle} from './canvas-layout-handles'
import {NumberField} from './fields'
import {useProfessionalDialogText} from './professional-dialog-messages'

function CanvasLayoutHandlesImpl({editor,view,size,visible,uiMode='figma'}:{editor:Editor;view:CanvasCamera;size:CanvasSize;visible:boolean;uiMode?:UiMode}){
  const {tr}=useProfessionalDialogText()
  const readPanel = editor.panelSnapshot ?? (() => editor.state)
  const panel = useSyncExternalStore(editor.subscribe, readPanel, readPanel)
  const host=useRef<HTMLDivElement>(null),inputPopover=useRef<HTMLDivElement>(null),[input,setInput]=useState<{handle:LayoutHandle;alt:boolean;shift:boolean}|null>(null),[feedback,setFeedback]=useState<string|null>(null),[hoverKey,setHoverKey]=useState<string|null>(null)
  const active=useRef<{action:UtilityAction;pointer:number;session:number;page:string;id:string;handle:LayoutHandle;layout:AutoLayout;inverse:Matrix;view:CanvasCamera;start:Point;moved:boolean}|null>(null)
  const ids=editor.topSelection(),id=ids.length===1?ids[0]:null,n=id?panel.doc.nodes[id]:undefined
  const cancel=()=>{const a=active.current;active.current=null;setFeedback(null);if(a?.session===editor.sessionGeneration&&a.page===editor.state.page)editor.cancel();a?.action.cancel()}
  useEffect(()=>{cancel();setInput(null);setHoverKey(null)},[editor.sessionGeneration,panel.page,id,panel.tool,uiMode])
  useEffect(()=>{const key=(e:KeyboardEvent)=>{if(e.key==='Escape'&&(active.current||input)){e.preventDefault();e.stopImmediatePropagation();cancel();setInput(null)}};const blur=()=>{cancel();setHoverKey(null)};window.addEventListener('keydown',key,true);window.addEventListener('blur',blur);return()=>{window.removeEventListener('keydown',key,true);window.removeEventListener('blur',blur)}},[editor,input])
  useEffect(()=>{
    if(!input)return
    const outside=(e:PointerEvent)=>{
      const target=e.target as Node|null
      if(inputPopover.current?.contains(target))return
      setInput(null)
    }
    document.addEventListener('pointerdown',outside,true)
    return()=>document.removeEventListener('pointerdown',outside,true)
  },[input])
  const layoutGeometry = useMemo(() => {
    if (!id || !n?.layout || n.layout.mode === 'none' || n.instanceOrigin || n.instance) return null
    return { matrix: worldMatrix(panel.doc, id), handles: layoutHandles(panel.doc, id) }
  }, [panel.doc, id, n])
  if(!id||!n?.layout||!layoutGeometry||panel.tool!=='select')return null
  // Locked layers never expose layout edits, including when a parent is
  // locked. The gesture path is unreachable while this render is gated.
  if (n.locked) return null
  const parentMap = editor.parentMap(panel.doc)
  for (let parent = parentMap.get(id); parent; parent = parentMap.get(parent)) {
    if (panel.doc.nodes[parent]?.locked) return null
  }
  const nodeId = id, nodeLayout = n.layout
  const matrix=layoutGeometry.matrix
  // When the layers overlap, the geometric gap can disappear during preview.
  // Keep the captured element mounted until the drag commits or cancels.
  const drag = active.current
  const handles = drag?.id === nodeId && !layoutGeometry.handles.some(handle => handle.key === drag.handle.key)
    ? [...layoutGeometry.handles, drag.handle]
    : layoutGeometry.handles
  const inputProperty = input?.handle.property
  const inputMin = inputProperty ? layoutGapMinimum(nodeLayout.mode, inputProperty, uiMode) : 0
  const point=(e:{clientX:number;clientY:number},camera=view)=>{const b=host.current!.getBoundingClientRect();return screenToWorld(camera,{x:e.clientX-b.left,y:e.clientY-b.top})}
  const start=(e:React.PointerEvent,h:LayoutHandle)=>{
    e.stopPropagation();const action=utilityAction(editor,CanvasAction.layoutHandle);if(!visible||n.locked||e.button!==0||editor.interactionActive||editor.state.busy){action.block(ActionReason.busy);return}
    e.preventDefault();e.currentTarget.setPointerCapture(e.pointerId);setInput(null);editor.begin(h.padding===undefined?'调整自动布局间距':'调整内边距')
    const inv=inverse(matrix);active.current={action,pointer:e.pointerId,session:editor.sessionGeneration,page:editor.state.page,id:nodeId,handle:h,layout:structuredClone(nodeLayout),inverse:inv,view:{...view},start:apply(inv,point(e)),moved:false}
  }
  const move=(e:React.PointerEvent)=>{
    e.stopPropagation();const a=active.current;if(!a||a.pointer!==e.pointerId||a.session!==editor.sessionGeneration||a.page!==editor.state.page)return
    a.action.sample({snapEnabled:!e.ctrlKey})
    const local=apply(a.inverse,point(e,a.view)),delta=local[a.handle.axis]-a.start[a.handle.axis]
    a.moved ||= Math.abs(delta)*a.view.zoom>2;if(!a.moved)return
    const gapMin = a.handle.property ? layoutGapMinimum(a.layout.mode, a.handle.property, uiMode) : 0
    const layout=adjustLayoutHandle(a.layout,a.handle,delta,{alt:e.altKey,shift:e.shiftKey,ctrl:e.ctrlKey,gapMin});editor.preview({[a.id]:{layout}})
    setFeedback(String(a.handle.padding===undefined?layout[a.handle.property!]:layout.padding[a.handle.padding]))
  }
  const end=(e:React.PointerEvent)=>{const a=active.current;if(!a||a.pointer!==e.pointerId)return;move(e);active.current=null;setFeedback(null);if(a.session!==editor.sessionGeneration||a.page!==editor.state.page){a.action.cancel(ActionReason.staleSession);return};const resolved=JSON.stringify(editor.state.doc.nodes[a.id]?.layout);editor.commit();a.action.finish(false,{motionObserved:a.moved,resolvedCommittedComparison:resolved===JSON.stringify(editor.state.doc.nodes[a.id]?.layout)?1:2});if(!a.moved)setInput({handle:a.handle,alt:e.altKey,shift:e.shiftKey})}
  const screen=(p:Point)=>{const w=apply(matrix,p);return{x:w.x*view.zoom+view.x,y:w.y*view.zoom+view.y}}
  const readout=(value:number)=>String(Math.round(value*100)/100)
  const activeKey=drag?.id===nodeId?drag.handle.key:null
  const capsuleHandle=handles.find(handle=>handle.key===(activeKey??hoverKey))
  const capsuleText=activeKey&&feedback?feedback:capsuleHandle?readout(capsuleHandle.value):null
  const capsulePoint=capsuleHandle?screen(capsuleHandle.point):null
  const cursorFor=(axis:'x'|'y',m:Matrix)=>{
    const x=axis==='x'?m[0]:m[2],y=axis==='x'?m[1]:m[3]
    const angle=Math.abs(Math.atan2(y,x)*180/Math.PI)%180
    if(angle<22.5||angle>=157.5)return 'ew-resize'
    if(angle<67.5)return 'nwse-resize'
    if(angle<112.5)return 'ns-resize'
    return 'nesw-resize'
  }
  const bandOf=(band:LayoutHandle['band'])=>{
    if(band.width<=0.01||band.height<=0.01)return null
    return [band,{x:band.x+band.width,y:band.y},{x:band.x+band.width,y:band.y+band.height},{x:band.x,y:band.y+band.height}]
      .map(corner=>{const p=screen(corner);return `${p.x},${p.y}`}).join(' ')
  }
  return <div ref={host} className="canvas-layout-handles" data-ui-mode={uiMode} onPointerMove={move} onPointerUp={end} onPointerCancel={cancel} onLostPointerCapture={()=>{if(active.current)cancel()}}>
    <svg width={size.width} height={size.height} style={{visibility:visible?'visible':'hidden'}}>
      <defs><pattern id="layout-band-hatch" width="8" height="8" patternUnits="userSpaceOnUse">
        <rect width="8" height="8" fill="rgba(242,78,170,0.14)"/>
        <path d="M-2,2 l4,-4 M0,8 l8,-8 M6,10 l4,-4" stroke="#f24eaa" strokeWidth="1.5"/>
      </pattern></defs>
      {handles.map(h=>{
        const points=h.key===(activeKey??hoverKey)?bandOf(h.band):null
        return points&&<polygon key={`band-${h.key}`} data-testid={`layout-highlight-${h.key}`} points={points} pointerEvents="none"
          fill={uiMode==='sketch'?'url(#layout-band-hatch)':'rgba(242,78,170,0.28)'}/>
      })}
      {handles.map(h=>{const p=screen(h.point);return <g key={h.key} data-testid={`layout-handle-${h.key}`} pointerEvents="all" onPointerDown={e=>start(e,h)} onPointerEnter={()=>setHoverKey(h.key)} onPointerLeave={()=>setHoverKey(key=>key===h.key?null:key)} style={{cursor:cursorFor(h.axis,matrix)}}>
      <rect x={p.x-6} y={p.y-6} width={12} height={12} fill="transparent"/>
      <line x1={p.x-(h.axis==='y'?5:0)} y1={p.y-(h.axis==='x'?5:0)} x2={p.x+(h.axis==='y'?5:0)} y2={p.y+(h.axis==='x'?5:0)} stroke="#f24eaa" strokeWidth={2.5}/>
    </g>})}
    </svg>
    {visible&&capsuleText&&capsulePoint&&<div className="layout-handle-capsule" data-testid="layout-value-capsule" style={{left:Math.max(8,Math.min(capsulePoint.x+10,Math.max(8,size.width-64))),top:Math.max((uiMode==='sketch'?60:8)+(panel.rulers?20:0)+28,Math.min(capsulePoint.y-28,Math.max(36,size.height-28-8-(uiMode==='figma'?64:0))))}}>{capsuleText}</div>}
    {visible&&input&&(()=>{
      const anchor=screen(input.handle.point)
      const rulerInset=panel.rulers?20:0
      const minLeft=8+rulerInset
      const minTop=(uiMode==='sketch'?60:8)+rulerInset
      const popW=210,popH=46
      const left=Math.max(minLeft,Math.min(anchor.x+12,Math.max(minLeft,size.width-popW-8)))
      const top=Math.max(minTop,Math.min(anchor.y+12,Math.max(minTop,size.height-popH-8-(uiMode==='figma'?64:0))))
      return <div ref={inputPopover} className="layout-handle-input" style={{left,top}} onPointerDown={e=>e.stopPropagation()} onKeyDown={e=>e.stopPropagation()}>
        <NumberField autoFocus label={inputProperty?'间距':'内边距'}
          value={inputProperty?nodeLayout[inputProperty]:nodeLayout.padding[input.handle.padding!]}
          min={inputMin} max={inputProperty?LAYOUT_GAP_LIMIT:1e6}
          clampMinimum={!!inputProperty && inputMin===0}
          onChange={value=>{
            const layout = adjustLayoutHandle(nodeLayout, {...input.handle,value}, 0, {
              alt:input.alt, shift:input.shift, ctrl:true, gapMin:inputMin,
            })
            runUtilityAction(editor,CanvasAction.layoutHandle,ActionSource.properties,()=>editor.update([nodeId],{layout},'设置自动布局'))
            setInput(null)
          }}/>
        <button type="button" onClick={()=>setInput(null)}>{tr('完成')}</button>
      </div>
    })()}
  </div>
}
export const CanvasLayoutHandles = memo(CanvasLayoutHandlesImpl, (prev, next) =>
  prev.editor === next.editor &&
  prev.visible === next.visible &&
  prev.uiMode === next.uiMode &&
  prev.view.x === next.view.x &&
  prev.view.y === next.view.y &&
  prev.view.zoom === next.view.zoom &&
  prev.size.width === next.size.width &&
  prev.size.height === next.size.height
)
