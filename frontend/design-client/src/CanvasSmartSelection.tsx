import { utilityAction, CanvasAction, ActionReason, type UtilityAction } from './canvas-utility-action'
import { memo, useEffect, useMemo, useRef, useState } from 'react'
import { useEditorPanelSlice, useEditorReadOnly } from './editor-selectors'
import { unionBounds, type SceneEntry } from './geometry'
import { useInterfacePreferences } from './interface-preference'
import type {Editor} from './engine'
import type {Bounds, DesignDocument,Point} from './model'
import type {CanvasCamera,CanvasSize} from './canvas-camera'
import {screenToWorld} from './canvas-camera'
import {smartSelection,smartSelectionForLayer,smartSpacing,smartReorder,type SmartSelection} from './smart-selection'
import { canTidySelection, tidySelection } from './alignment-availability'
import { useFigmaDevMode } from './figma-dev-mode'
import { SKETCH_SELECTION } from './selection-blue'

const gapHandleSize = 12
const SMART_SELECTION_OVERLAY_BLOCK =
  '[role="menu"],[role="menuitem"],[role="dialog"],[role="alertdialog"],[role="listbox"],.context-menu,.action-context-menu,.canvas-context-menu,.floating-toolbar,.canvas-controls,.canvas-scrollbars,.canvas-overview,.pencil-controls,.rich-text-editor,.canvas-multi-edit-variants,.canvas-back-to-parent,.canvas-text-link-pill,.sketch-add-variant,.frame-adjacent-button,.canvas-frame-title-input,.interactive-crop-bar,.vector-edit-bar,.pen-hint,button,input,select,textarea,[contenteditable="true"]'

function gapBand(prev: Bounds, next: Bounds, axis: 'x' | 'y', clipOverlap = false): Bounds {
  const length = axis === 'x' ? 'width' : 'height'
  const cross = axis === 'x' ? 'y' : 'x'
  const crossLength = axis === 'x' ? 'height' : 'width'
  const start = prev[axis] + prev[length]
  const end = next[axis]
  const overlapStart = Math.max(prev[cross], next[cross])
  const overlapEnd = Math.min(prev[cross] + prev[crossLength], next[cross] + next[crossLength])
  const useOverlap = clipOverlap && overlapEnd > overlapStart + 0.01
  const crossStart = useOverlap ? overlapStart : Math.min(prev[cross], next[cross])
  const crossEnd = useOverlap ? overlapEnd : Math.max(prev[cross] + prev[crossLength], next[cross] + next[crossLength])
  const main = Math.abs(end - start)
  const origin = Math.min(start, end)
  return axis === 'x'
    ? { x: origin, y: crossStart, width: main, height: Math.max(0, crossEnd - crossStart) }
    : { x: crossStart, y: origin, width: Math.max(0, crossEnd - crossStart), height: main }
}

function CanvasSmartSelectionImpl({editor,view,size,entries,visible}:{editor:Editor;view:CanvasCamera;size:CanvasSize;entries?:readonly SceneEntry[];visible:boolean}){
  const { uiMode, locale } = useInterfacePreferences()
  const devInspect = useFigmaDevMode() && uiMode === 'figma'
  const readOnly = useEditorReadOnly(editor)
  const panel = useEditorPanelSlice(
    editor,
    state => ({
      doc: state.doc,
      page: state.page,
      selection: state.selection,
      tool: state.tool,
      busy: state.busy,
      session: editor.sessionGeneration,
    }),
  )
  const host=useRef<HTMLDivElement>(null),[marked,setMarked]=useState<string[]>([]),[label,setLabel]=useState<{point:Point;text:string}|null>(null),[hover,setHover]=useState(false),[hoverAxis,setHoverAxis]=useState<'x'|'y'|null>(null)
  const hostRect=useRef<{left:number;top:number}|null>(null)
  const active=useRef<{action:UtilityAction;pointer:number;target:Element|null;session:number;page:string;doc:DesignDocument;model:SmartSelection;view:CanvasCamera;start:Point;axis?:'x'|'y';gapIndex?:number;marked:string[];moved:boolean}|null>(null)
  const hoverBox=useRef<{left:number;top:number;right:number;bottom:number}|null>(null)
  const visibleRef=useRef(visible)
  visibleRef.current=visible
  const selectionKey=panel.selection.join('\n'),page=panel.page,session=editor.sessionGeneration
  const releaseActiveCapture=(entry: typeof active.current)=>{
    if(!entry?.target)return
    try{if(entry.target.hasPointerCapture?.(entry.pointer))entry.target.releasePointerCapture(entry.pointer)}catch(failure){void failure}
  }
  const cancel=()=>{const a=active.current;active.current=null;releaseActiveCapture(a);setLabel(null);if(a?.session===editor.sessionGeneration&&a.page===editor.state.page)editor.cancel();a?.action.cancel()}
  const cancelRef=useRef(cancel)
  cancelRef.current=cancel
  useEffect(()=>{cancelRef.current();setMarked([]);setHover(false);setHoverAxis(null)},[session,page,selectionKey,panel.tool,devInspect,readOnly])
  useEffect(()=>()=>{cancelRef.current()},[])
  // Undo/redo can keep the same selection id while moving the layer back out
  // from under a stationary pointer. Clear the inferred hover handles with
  // the history change instead of leaving stale dots outside the new box.
  useEffect(()=>editor.subscribeEdits(event=>{
    if((event.kind!=='undo'&&event.kind!=='redo')||event.session!==editor.sessionGeneration)return
    const action=active.current;active.current=null;setLabel(null);action?.action.cancel()
    setMarked([]);setHover(false);setHoverAxis(null)
  }),[editor])
  useEffect(()=>{
    const key=(e:KeyboardEvent)=>{if(e.defaultPrevented||e.isComposing||e.keyCode===229)return;if(e.key==='Escape'&&active.current){e.preventDefault();e.stopImmediatePropagation();cancel()}}
    const blur=()=>{cancel();setHover(false);setHoverAxis(null)}
    window.addEventListener('keydown',key,true);window.addEventListener('blur',blur)
    return()=>{window.removeEventListener('keydown',key,true);window.removeEventListener('blur',blur)}
  },[editor])
  // Panning or zooming moves the dot band under a stationary pointer; the
  // cached hover would otherwise paint handles at stale screen coordinates.
  useEffect(()=>{setHover(false);setHoverAxis(null);setMarked([])},[view.x,view.y,view.zoom,size.width,size.height])
  useEffect(()=>{
    const refreshRect=()=>{
      const el=host.current
      if(!el){hostRect.current=null;return}
      const rect=el.getBoundingClientRect()
      hostRect.current={left:rect.left,top:rect.top}
    }
    refreshRect()
    const observer=typeof ResizeObserver==='function'&&host.current?new ResizeObserver(refreshRect):null
    if(observer&&host.current)observer.observe(host.current)
    window.addEventListener('resize',refreshRect)
    return()=>{observer?.disconnect();window.removeEventListener('resize',refreshRect)}
  },[size.width,size.height])
  useEffect(()=>{
    const clearHover=()=>{if(active.current)return;setHover(value=>value?false:value);setHoverAxis(axis=>axis?null:axis)}
    const move=(event:PointerEvent)=>{
      if(active.current||!visibleRef.current||editor.interactionActive||event.buttons!==0)return
      const hostEl=host.current,area=hoverBox.current
      if(!hostEl||!area){setHover(value=>value?false:value);return}
      const target=event.target
      if(typeof Element!=='undefined'&&target instanceof Element&&!hostEl.contains(target)){
        const canvasEl=hostEl.closest('[data-testid="canvas"]')
        const outsideCanvas=canvasEl
          ? !canvasEl.contains(target)
          : !!hostEl.parentElement&&!hostEl.parentElement.contains(target)&&target!==document.documentElement&&target!==document.body
        if(outsideCanvas||target.closest(SMART_SELECTION_OVERLAY_BLOCK)){clearHover();return}
      }
      let rect=hostRect.current
      if(!rect){
        const measured=hostEl.getBoundingClientRect()
        rect={left:measured.left,top:measured.top}
        hostRect.current=rect
      }
      const x=event.clientX-rect.left,y=event.clientY-rect.top
      const inside=x>=area.left&&x<=area.right&&y>=area.top&&y<=area.bottom
      setHover(value=>value===inside?value:inside)
    }
    window.addEventListener('pointermove',move)
    document.documentElement?.addEventListener('mouseleave',clearHover)
    return()=>{window.removeEventListener('pointermove',move);document.documentElement?.removeEventListener('mouseleave',clearHover)}
  },[editor])
  const {doc,selection} = panel
  const selectionModel = useMemo(() => {
    if (selection.length > 1) {
      const candidate = smartSelection(doc, page, editor.topSelection(), entries, uiMode === 'sketch')
      // Uneven rows keep their actual per-gap values, so handles remain valid.
      return candidate?.unevenAxis && !(candidate.gapsX?.length || candidate.gapsY?.length) ? null : candidate
    }
    return uiMode === 'sketch' && selection.length === 1
      ? smartSelectionForLayer(doc, page, selection[0], entries) : null
  }, [editor, doc, page, selection, entries, uiMode])
  const activeModel = active.current && active.current.session === session && active.current.page === page
    ? active.current.model : undefined
  const model = selectionModel || activeModel
  const tidyOffer = useMemo(
    () => !model && selection.length >= 3 && panel.tool === 'select' && canTidySelection(editor),
    [model, selection, panel.tool, editor, doc, page],
  )
  const areaBox = useMemo(() => {
    if (model) return unionBounds(model.ids.map(id => model.boxes[id]))
    if (!tidyOffer) return null
    if (entries) {
      const ids = new Set(editor.topSelection())
      const boxes: Bounds[] = []
      for (const entry of entries) if (ids.has(entry.id)) boxes.push(entry.bounds)
      return unionBounds(boxes)
    }
    return editor.selectionBounds()
  }, [model, tidyOffer, entries, editor, doc, page, selection])
  if (!devInspect && areaBox && Number.isFinite(areaBox.width) && Number.isFinite(areaBox.height)) {
    const pad = 16
    const extra = tidyOffer ? 40 : 0
    hoverBox.current = {
      left: areaBox.x * view.zoom + view.x - pad,
      top: areaBox.y * view.zoom + view.y - pad,
      right: (areaBox.x + areaBox.width) * view.zoom + view.x + pad + extra,
      bottom: (areaBox.y + areaBox.height) * view.zoom + view.y + pad + extra,
    }
  } else hoverBox.current = null
  const hasOverlay = !readOnly && !editor.readOnly && !devInspect && (!!model || !!tidyOffer) && panel.tool === 'select'
  useEffect(() => {
    if (!hasOverlay) return
    const canvasEl = host.current?.closest('[data-testid="canvas"]')
    if (!canvasEl) return
    const leave = () => { if (active.current) return; setHover(false); setHoverAxis(null) }
    canvasEl.addEventListener('mouseleave', leave)
    canvasEl.addEventListener('pointerleave', leave)
    return () => { canvasEl.removeEventListener('mouseleave', leave); canvasEl.removeEventListener('pointerleave', leave) }
  }, [hasOverlay])
  if (!hasOverlay) return null
  if (uiMode === 'sketch' && model && !active.current && areaBox) {
    if (Math.max(areaBox.width, areaBox.height) * view.zoom < gapHandleSize) return null
  }
  const accent = uiMode === 'sketch' ? SKETCH_SELECTION : '#f24eaa'
  const showHandles = !!model && (!model.unevenAxis || !!model.gapsX?.length || !!model.gapsY?.length) && (hover || !!active.current)
  // Figma offers Tidy as soon as a tidy-eligible 3+ selection exists; do not
  // require the pointer to re-enter the selection box, including after
  // shortcuts, layer-tree selection, or marquee release outside the box.
  const showTidy = tidyOffer && !active.current
  const point=(e:{clientX:number;clientY:number},camera=view)=>{const b=host.current!.getBoundingClientRect();return screenToWorld(camera,{x:e.clientX-b.left,y:e.clientY-b.top})}
  const begin=(e:React.PointerEvent,axis?:'x'|'y',id?:string,gapIndex?:number)=>{
    if(!model||e.button!==0||e.isPrimary===false)return
    const action=utilityAction(editor,CanvasAction.smartSelection);if(editor.readOnly||editor.interactionActive||editor.state.busy){action.block(ActionReason.busy);return}
    e.stopPropagation();e.preventDefault()
    if(!editor.begin(axis?'调整智能选区间距':'重排智能选区')){action.block(ActionReason.locked);return}
    const next=id?(e.shiftKey?marked.includes(id)?marked.filter(k=>k!==id):[...marked,id]:marked.includes(id)?marked:[id]):marked
    setMarked(next)
    active.current={action,pointer:e.pointerId,target:e.currentTarget,session,page,doc:editor.state.doc,model,view:{...view},start:point(e),axis,gapIndex,marked:next,moved:false}
    try{e.currentTarget.setPointerCapture?.(e.pointerId)}catch(failure){void failure}
  }
  const move=(e:React.PointerEvent)=>{
    e.stopPropagation();const a=active.current;if(!a||a.pointer!==e.pointerId||a.session!==editor.sessionGeneration||a.page!==editor.state.page)return
    a.action.sample({snapEnabled:!!a.axis&&!e.ctrlKey})
    const p=point(e,a.view);a.moved ||= Math.hypot(p.x-a.start.x,p.y-a.start.y)*a.view.zoom>2
    if(!a.moved)return
    if(a.axis){
      const gaps=a.axis==='x'?a.model.gapsX:a.model.gapsY
      const base=gaps?.[a.gapIndex ?? -1] ?? (a.axis==='x'?a.model.gapX:a.model.gapY)
      const perGap = a.gapIndex !== undefined && a.model.allowUnevenLine === true
      const scaleFactor = perGap ? 1 : (a.gapIndex ?? 0) + 1
      let gap=base+(p[a.axis]-a.start[a.axis])/scaleFactor
      if(!e.ctrlKey)gap=Math.round(gap/(e.shiftKey?10:1))*(e.shiftKey?10:1)
      gap=Math.max(uiMode === 'figma' ? 0 : -1e6,Math.min(1e6,gap))
      editor.preview(smartSpacing(a.doc,a.model,a.axis,gap,a.gapIndex));setLabel({point:p,text:String(Number(gap.toFixed(3)))})
    }else{
      const nearest=a.model.ids.reduce((best,id)=>{const b=a.model.boxes[id],c=a.model.boxes[best];return Math.hypot(p.x-b.x-b.width/2,p.y-b.y-b.height/2)<Math.hypot(p.x-c.x-c.width/2,p.y-c.y-c.height/2)?id:best},a.model.ids[0])
      const patches=smartReorder(a.doc,a.model,a.marked,nearest,e.metaKey||e.ctrlKey)
      // Restore every original transform and repeat when dragging back to the source slot.
      editor.preview(Object.fromEntries(a.model.ids.map(id => {
        const patch = patches[id]
        if (patch) return [id, patch]
        const source = a.doc.nodes[id]
        return [id, source.repeat ? { transform: source.transform, repeat: source.repeat } : { transform: source.transform }]
      })))
    }
  }
  const end=(e:React.PointerEvent)=>{const a=active.current;if(!a||a.pointer!==e.pointerId)return;move(e);active.current=null;releaseActiveCapture(a);setLabel(null);const resolved=a.model.ids.map(id=>editor.state.doc.nodes[id]?.transform);if(a.session===editor.sessionGeneration&&a.page===editor.state.page)editor.commit();a.action.finish(false,{motionObserved:a.moved,resolvedCommittedComparison:JSON.stringify(resolved)===JSON.stringify(a.model.ids.map(id=>editor.state.doc.nodes[id]?.transform))?1:2})}
  const screen=(p:Point)=>({x:p.x*view.zoom+view.x,y:p.y*view.zoom+view.y})
  const tidyCorner = visible && showTidy && areaBox ? screen({ x: areaBox.x + areaBox.width, y: areaBox.y + areaBox.height }) : null
  const tidyLeft = tidyCorner ? Math.max(8, Math.min(tidyCorner.x + 6, Math.max(8, size.width - 36))) : 0
  const tidyTop = tidyCorner ? Math.max(8, Math.min(tidyCorner.y + 6, Math.max(8, size.height - (uiMode === 'figma' ? 64 : 8) - 36))) : 0
  const dragAxis = active.current?.axis
  const labelWidth = label ? Math.max(36, label.text.length * 7 + 14) : 0
  const labelPos = label ? (() => {
    const raw = screen(label.point)
    return {
      x: Math.max(8, Math.min(raw.x + 15, Math.max(8, size.width - labelWidth - 8))),
      y: Math.max(8, Math.min(raw.y - 20, Math.max(8, size.height - 32 - (uiMode === 'figma' ? 64 : 8)))),
    }
  })() : null
  // Figma previews every gap in the hovered axis, not just the dot under the
  // pointer. The same geometry becomes the drag band once scrubbing starts.
  const gapBands = (axis: 'x' | 'y', preview: boolean) => model && model[axis].slice(1).flatMap((track, index) => {
    const band = gapBand(model[axis][index].bounds, track.bounds, axis, model.x.length > 1 && model.y.length > 1)
    if (band.width <= 0.01 || band.height <= 0.01) return []
    const points = [
      { x: band.x, y: band.y },
      { x: band.x + band.width, y: band.y },
      { x: band.x + band.width, y: band.y + band.height },
      { x: band.x, y: band.y + band.height },
    ].map(corner => { const p = screen(corner); return `${p.x},${p.y}` }).join(' ')
    const center = screen({ x: band.x + band.width / 2, y: band.y + band.height / 2 })
    const previous = model[axis][index].bounds
    const gap = track.bounds[axis] - previous[axis] - (axis === 'x' ? previous.width : previous.height)
    return [<g key={`band-${preview ? 'hover' : 'drag'}-${axis}-${index}`} pointerEvents="none">
      <polygon data-testid={preview ? `smart-gap-preview-${axis}` : `smart-gap-band-${axis}`} points={points}
        fill={accent} fillOpacity={preview ? 0.18 : 0.28} />
      {preview && Math.max(band.width, band.height) * view.zoom >= 18 &&
        <text x={center.x} y={center.y + 3} fill={accent} stroke="white" strokeWidth={2.5} paintOrder="stroke"
          fontSize={10} fontWeight={600} textAnchor="middle">{Number(gap.toFixed(2))}</text>}
    </g>]
  })
  return <div ref={host} className="canvas-smart-selection" data-ui-mode={uiMode} onPointerMove={move} onPointerUp={end} onPointerCancel={cancel} onLostPointerCaptureCapture={e=>{if(active.current?.pointer===e.pointerId)cancel()}}>
    {tidyCorner && <button type="button" className="canvas-tidy-up" data-testid="canvas-tidy-up"
      aria-label={locale === 'en' ? 'Tidy Up' : '整理对齐'} title={locale === 'en' ? 'Tidy Up' : '整理对齐'}
      style={{ left: 0, top: 0, transform: `translate3d(${tidyLeft}px, ${tidyTop}px, 0)` }}
      onPointerDown={event => {
        if (event.button !== 0 || event.isPrimary === false) return
        event.preventDefault()
        event.stopPropagation()
      }}
      onClick={event => { event.stopPropagation(); tidySelection(editor) }}>
      <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
        <rect x="1.5" y="1.5" width="5" height="5" rx="1" fill="none" stroke="currentColor" strokeWidth="1.4"/>
        <rect x="9.5" y="1.5" width="5" height="5" rx="1" fill="none" stroke="currentColor" strokeWidth="1.4"/>
        <rect x="1.5" y="9.5" width="5" height="5" rx="1" fill="none" stroke="currentColor" strokeWidth="1.4"/>
        <rect x="9.5" y="9.5" width="5" height="5" rx="1" fill="none" stroke="currentColor" strokeWidth="1.4"/>
      </svg>
    </button>}
    <svg width={size.width} height={size.height} style={{visibility:visible?'visible':'hidden'}}>
      {showHandles && !dragAxis && hoverAxis && gapBands(hoverAxis, true)}
      {showHandles && model && model.ids.map(id => {
        const box = model.boxes[id]
        const point = screen({ x: box.x + box.width / 2, y: box.y + box.height / 2 })
        if (uiMode === 'sketch' && selection.length === 1 && id === selection[0]) {
          // A single layer only infers its siblings on hover. Keep its center
          // available for an ordinary move even when the reorder dots appear.
          const w = box.width * view.zoom, h = box.height * view.zoom
          if (w >= 32) point.x += Math.min(18, w / 4)
          else if (h >= 32) point.y += Math.min(18, h / 4)
          else return null
        }
        return <circle key={id} data-testid="smart-reorder" data-node-id={id} cx={point.x} cy={point.y} r={4}
          fill={marked.includes(id) ? accent : 'white'} stroke={accent} strokeWidth={1.5}
          pointerEvents="all" style={{cursor:'move'}} onPointerDown={e => begin(e, undefined, id)} />
      })}
      {showHandles && model && (['x','y'] as const).flatMap(axis=>model[axis].slice(1).map((t,i)=>{
        const prev=model[axis][i].bounds,b=t.bounds,length=axis==='x'?'width':'height'
        const overlapStart=axis==='x'?Math.max(prev.y,b.y):Math.max(prev.x,b.x)
        const overlapEnd=axis==='x'?Math.min(prev.y+prev.height,b.y+b.height):Math.min(prev.x+prev.width,b.x+b.width)
        const across=overlapEnd>overlapStart
          ?(overlapStart+overlapEnd)/2
          :axis==='x'?Math.max(prev.y,b.y)+Math.min(prev.height,b.height)/2:Math.max(prev.x,b.x)+Math.min(prev.width,b.width)/2
        const mid=(prev[axis]+prev[length]+b[axis])/2,p=screen(axis==='x'?{x:mid,y:across}:{x:across,y:mid})
        return <g key={axis+i} data-testid={`smart-gap-${axis}`} onPointerDown={e=>begin(e,axis,undefined,i)}
          onPointerEnter={()=>setHoverAxis(axis)}
          onPointerLeave={e=>{if(e.relatedTarget instanceof Node&&e.currentTarget.contains(e.relatedTarget))return;setHoverAxis(current=>current===axis?null:current)}}
          style={{cursor:axis==='x'?'ew-resize':'ns-resize'}} pointerEvents="all">
          <rect x={p.x-gapHandleSize/2} y={p.y-gapHandleSize/2} width={gapHandleSize} height={gapHandleSize} fill="transparent"/>
          <line x1={p.x-(axis==='y'?5:0)} y1={p.y-(axis==='x'?5:0)} x2={p.x+(axis==='y'?5:0)} y2={p.y+(axis==='x'?5:0)} stroke={accent} strokeWidth={2.5}/>
        </g>
      }))}
      {dragAxis && gapBands(dragAxis, false)}
      {label&&labelPos&&<g pointerEvents="none" transform={`translate(${labelPos.x} ${labelPos.y})`}><rect width={labelWidth} height={24} rx={12} fill={accent}/><text x={labelWidth/2} y={16} fill="white" fontSize={12} textAnchor="middle">{label.text}</text></g>}
    </svg>
  </div>
}
export const CanvasSmartSelection = memo(CanvasSmartSelectionImpl, (prev, next) =>
  prev.editor === next.editor &&
  prev.entries === next.entries &&
  prev.visible === next.visible &&
  prev.view.x === next.view.x &&
  prev.view.y === next.view.y &&
  prev.view.zoom === next.view.zoom &&
  prev.size.width === next.size.width &&
  prev.size.height === next.size.height
)
