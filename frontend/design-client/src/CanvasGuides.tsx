import { utilityAction, runUtilityAction, ActionSource, CanvasAction, ActionReason, type UtilityAction } from './canvas-utility-action'
import { dragThresholdPassed } from './canvas-pointer-intent'
import { sketchRulerInsetPx } from './sketch-layout-metrics'
import { editableOwnsKeyboard, modalOwnsKeyboard } from './modal-keyboard'
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { useEditorInteractionActive, useEditorPanelSlice, useEditorReadOnly } from './editor-selectors'
import {allParents,apply,inverse,segmentDistance,worldMatrix,type SceneEntry} from './geometry'
import type {Editor} from './engine'
import type {CanvasCamera,CanvasSize} from './canvas-camera'
import {screenToWorld} from './canvas-camera'
import {uid,type DesignDocument,type Point,type RulerGuide} from './model'
import {guideOwner,guidePosition,worldGuides,type WorldGuide} from './ruler-guides'
import {NumberField} from './fields'
import {useProfessionalDialogText} from './professional-dialog-messages'
import { ActionContextMenu } from './ActionContextMenu'
import { useInterfacePreferences } from './interface-preference'
import { commitPendingEdits } from './pending-edits'
import { RULER_UNITS, rulerPxPerUnit, rulerUnitPreference, useRulerUnit } from './ruler-units'
import { propertyExpression } from './numeric-expression'
import { guidesLockedPreference, resetRulerOrigin, setRulerOrigin, useGuidesLocked, useRulerOrigin } from './guides-preferences'
import { useSketchAppearance } from './sketch-appearance'
import { pixelSnapStep } from './canvas-view'
import { drawRulerCanvas, formatRulerRangeLabel, rulerTicks, type RulerPalette } from './canvas-ruler'
import { useFigmaDevMode } from './figma-dev-mode'
import { nudgePreference } from './nudge-preference'
import { isEffectivelyLocked } from './layer-lock'
import { createProtectedNodeScope, isProtectedPage, protectedNodeReason } from './protected-node'

function guideOwnerEditable(liveDoc: DesignDocument, livePage: string, ownerId: string, editor: Editor): boolean {
  if (isProtectedPage(liveDoc, livePage)) return false
  if (ownerId === livePage) return true
  const ownerNode = liveDoc.nodes[ownerId]
  if (!ownerNode || ownerNode.instance || ownerNode.instanceOrigin) return false
  const parents = editor.parentMap(liveDoc)
  if (isEffectivelyLocked(liveDoc, ownerId, parents)) return false
  return protectedNodeReason(liveDoc, ownerId, createProtectedNodeScope(liveDoc, parents)) === null
}

function nearestSketchFrameOrigin(doc: DesignDocument, selection: readonly string[] | undefined, uiMode: string): Point | undefined {
  if (uiMode !== 'sketch' || !selection?.length) return undefined
  const parents = allParents(doc)
  for (let at: string | undefined = selection[0]; at; at = parents.get(at)) {
    const node = doc.nodes[at]
    if (!node) return undefined
    if (node.kind !== 'frame' && node.kind !== 'section') continue
    const origin = apply(worldMatrix(doc, at, parents), { x: 0, y: 0 })
    return Number.isFinite(origin.x) && Number.isFinite(origin.y) ? origin : undefined
  }
  return undefined
}

type GuideRef = { owner: string; id: string }
export type GuideMeasureHit = GuideRef & { axis: 'x' | 'y' | null; position: number; label: number; at: Point; from: Point; to: Point }
export type GuideMeasureState = { selected: GuideMeasureHit | null; hover: GuideMeasureHit | null }
const GUIDE_HIT_WIDTH = 8

function guideAxis(guide: WorldGuide): { axis: 'x' | 'y'; position: number } | null {
  const dx = guide.to.x - guide.from.x, dy = guide.to.y - guide.from.y
  if (Math.abs(dx) <= 1e-6 && Math.abs(dy) > 1e-6) return { axis: 'x', position: guide.from.x }
  if (Math.abs(dy) <= 1e-6 && Math.abs(dx) > 1e-6) return { axis: 'y', position: guide.from.y }
  return null
}
function guideMeasureHit(guide: WorldGuide, at: Point): GuideMeasureHit {
  const axis = guideAxis(guide)
  return { owner: guide.owner, id: guide.guide.id, axis: axis?.axis ?? null,
    position: axis?.position ?? guide.guide.position, label: guide.guide.position, at,
    from: guide.from, to: guide.to }
}
function CanvasGuidesImpl({editor,view,size,entries,intercept,guidesHidden=false,onGuideMeasure}:{editor:Editor;view:CanvasCamera;size:CanvasSize;entries?:readonly SceneEntry[];intercept:(e:React.PointerEvent)=>boolean;guidesHidden?:boolean;onGuideMeasure?:(state:GuideMeasureState)=>void}){
  const {locale,tr}=useProfessionalDialogText()
  const {uiMode,sketchGuideColor}=useInterfacePreferences()
  const devMode = useFigmaDevMode()
  const rulerUnit=useRulerUnit()
  const pxPerUnit=rulerPxPerUnit(rulerUnit)
  const editorReadOnly = useEditorReadOnly(editor)
  const interactionActive = useEditorInteractionActive(editor)
  const panel = useEditorPanelSlice(
    editor,
    state => ({ doc: state.rulers ? state.doc : undefined, page: state.page, rulers: !!state.rulers, busy: state.busy, selection: state.rulers ? state.selection : undefined, session: editor.sessionGeneration }),
  )
  const doc=panel.doc ?? editor.state.doc,page=panel.page
  const protectedPage = isProtectedPage(doc, page)
  const readOnly = editorReadOnly || editor.readOnly || protectedPage || (uiMode === 'figma' && devMode)
  const host=useRef<HTMLDivElement>(null),[selected,setSelected]=useState<GuideRef|null>(null)
  const ownGuideFieldRef=useRef(false)
  if (!interactionActive && !editor.interactionActive) ownGuideFieldRef.current = false
  const [rulerMenu,setRulerMenu]=useState<{axis:'x'|'y';x:number;y:number;worldPoint:Point;page:string;session:number}|null>(null)
  const [guideMenu,setGuideMenu]=useState<{owner:string;id:string;axis:'x'|'y';x:number;y:number;page:string;session:number}|null>(null)
  const guidesLocked = useGuidesLocked()
  const editingBlocked = guidesLocked || readOnly
  const pageRulerOrigin = useRulerOrigin(editor)
  const { dark } = useSketchAppearance()
  const horizontalRulerCanvas = useRef<HTMLCanvasElement>(null), verticalRulerCanvas = useRef<HTMLCanvasElement>(null)
  const rulerPalette = useRef<{ key: string; palette: RulerPalette } | null>(null)
  const originDrag=useRef<{pointer:number;start:Point;started:boolean;session:number}|null>(null)
  const [hoverGuide,setHoverGuide]=useState<(GuideRef & { screen: Point })|null>(null)
  const active=useRef<{action:UtilityAction;pointer:number;session:number;page:string;owner:string;id:string;axis:'x'|'y';view:CanvasCamera;created:boolean;canReparent:boolean;start:{x:number;y:number};moved:boolean;duplicateSource?:{owner:string;id:string;position:number}}|null>(null)
  const selectGuide=(ref:GuideRef|null)=>{setSelected(ref);if(ref&&editor.state.selection.length)editor.select([])}
  // Ruler visibility is host UI state that must update live during ruler-origin
  // drags (panel snapshots hold authored fields while a transaction is active).
  const shown=useSyncExternalStore(editor.subscribe,()=>editor.state.rulers)
  const frameRulerOrigin = nearestSketchFrameOrigin(doc, panel.selection, uiMode)
  const rulerOrigin = frameRulerOrigin ?? pageRulerOrigin
  const guides = useMemo(() => shown && !guidesHidden ? worldGuides(doc,page,entries) : [], [shown,guidesHidden,doc,page,entries])
  const selectedGuide=selected&&guideOwner(doc,selected.owner)?.guides?.find(g=>g.id===selected.id)
  const cancelOriginDrag=()=>{
    const drag=originDrag.current
    if(!drag)return false
    originDrag.current=null
    if(drag.started&&drag.session===editor.sessionGeneration&&editor.interactionActive)editor.cancel()
    return true
  }
  const cancel=()=>{cancelOriginDrag();const d=active.current;active.current=null;if(d?.session===editor.sessionGeneration&&d.page===editor.state.page)editor.cancel();d?.action.cancel()}
  useEffect(()=>()=>{cancel()},[editor])
  useEffect(()=>{cancel();setSelected(null);setHoverGuide(null)},[editor.sessionGeneration,page,shown])
  useEffect(()=>{if(readOnly){cancel();setSelected(null)}},[readOnly])
  useEffect(()=>{setRulerMenu(null);setGuideMenu(null)},[editor.sessionGeneration,page,shown,guidesHidden,uiMode,readOnly])
  useEffect(()=>{if(guidesHidden)setHoverGuide(null)},[guidesHidden])
  useEffect(()=>{setHoverGuide(null)},[view.x,view.y,view.zoom])
  const hoverViewX = hoverGuide ? view.x : 0
  const hoverViewY = hoverGuide ? view.y : 0
  const hoverViewZoom = hoverGuide ? view.zoom : 1
  useEffect(()=>{
    if(!onGuideMeasure)return
    const current=(ref:GuideRef|null)=>ref&&guides.find(g=>g.owner===ref.owner&&g.guide.id===ref.id)
    const selectedWorld=current(selected)
    const hoverWorld=current(hoverGuide)
    let hover:GuideMeasureHit|null=null
    if(hoverWorld&&hoverGuide){
      const at=screenToWorld({x:hoverViewX,y:hoverViewY,zoom:hoverViewZoom},hoverGuide.screen)
      const distance=hoverWorld.page
        ?Math.abs(at[hoverWorld.guide.axis]-hoverWorld.guide.position)
        :segmentDistance(at,hoverWorld.from,hoverWorld.to)
      if(distance*hoverViewZoom<=GUIDE_HIT_WIDTH/2)hover=guideMeasureHit(hoverWorld,at)
    }
    onGuideMeasure({selected:selectedWorld?guideMeasureHit(selectedWorld,{x:0,y:0}):null,hover})
  },[onGuideMeasure,selected,hoverGuide,guides,hoverViewX,hoverViewY,hoverViewZoom])
  useEffect(()=>{
    const down=(e:PointerEvent)=>{if(!host.current?.contains(e.target as Node))setSelected(null)}
    const key=(e:KeyboardEvent)=>{
      if(e.defaultPrevented||e.isComposing||e.keyCode===229||editableOwnsKeyboard(e.target)||modalOwnsKeyboard(e.target))return
      if(e.key==='Escape'&&originDrag.current){e.preventDefault();e.stopImmediatePropagation();cancel();return}
      if(!selected||!shown||guidesHidden||editingBlocked||(e.target instanceof Element&&e.target.closest('input,textarea,[contenteditable],[role="menu"]')))return
      if(e.key==='Escape'){if(e.metaKey||e.ctrlKey||e.altKey||e.shiftKey)return;e.preventDefault();e.stopImmediatePropagation();cancel();setSelected(null);return}
      if(e.metaKey||e.ctrlKey||e.altKey||editor.state.busy||editor.interactionActive)return
      if(['Delete','Backspace'].includes(e.key)&&!active.current){if(e.shiftKey||!guideOwnerEditable(editor.state.doc,editor.state.page,selected.owner,editor))return;e.preventDefault();e.stopImmediatePropagation();runUtilityAction(editor,CanvasAction.guide,ActionSource.keyboard,()=>editor.change('删除参考线',d=>{const owner=guideOwner(d,selected.owner);if(owner)owner.guides=owner.guides?.filter(g=>g.id!==selected.id)}));setSelected(null)}
      if(['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(e.key)&&!active.current){
        if(!guideOwnerEditable(editor.state.doc,editor.state.page,selected.owner,editor))return
        const guide=guideOwner(editor.state.doc,selected.owner)?.guides?.find(g=>g.id===selected.id)
        const axis=guide?.axis
        if(guide&&axis){
          e.preventDefault();e.stopImmediatePropagation()
          const matches=axis==='x'?['ArrowLeft','ArrowRight'].includes(e.key):['ArrowUp','ArrowDown'].includes(e.key)
          if(matches){
            const forward=e.key==='ArrowRight'||e.key==='ArrowDown'
            const preference=nudgePreference.getSnapshot()
            const delta=(e.shiftKey?preference.big:preference.small)*(forward?1:-1)
            runUtilityAction(editor,CanvasAction.guide,ActionSource.keyboard,()=>editor.change('微调参考线',d=>{
              const target=guideOwner(d,selected.owner)?.guides?.find(g=>g.id===selected.id)
              if(target)target.position=Math.max(-1e7,Math.min(1e7,Number((target.position+delta).toFixed(4))))
            }))
          }
        }
      }
    }
    const blur=()=>{cancel();setHoverGuide(null)}
    window.addEventListener('keydown',key,true);window.addEventListener('pointerdown',down,true);window.addEventListener('blur',blur)
    return()=>{window.removeEventListener('keydown',key,true);window.removeEventListener('pointerdown',down,true);window.removeEventListener('blur',blur)}
  },[editor,selected,shown,guidesHidden,editingBlocked])
  useLayoutEffect(() => {
    if (!shown) return
    const paletteKey = `${uiMode}:${dark ? 1 : 0}`
    if (rulerPalette.current?.key !== paletteKey) {
      let border = '', label = ''
      if (host.current && typeof getComputedStyle === 'function') {
        try {
          const style = getComputedStyle(host.current)
          border = style.getPropertyValue('--workspace-border').trim()
          label = style.getPropertyValue('--workspace-muted').trim()
        } catch {
          border = ''
          label = ''
        }
      }
      if (!border) border = uiMode === 'sketch' ? (dark ? '#2b2b2b' : '#ebebec') : (dark ? '#383838' : '#e6e6e6')
      if (!label) label = uiMode === 'sketch' ? (dark ? '#9b9b9b' : '#69696c') : (dark ? '#a0a0a0' : '#959595')
      rulerPalette.current = { key: paletteKey, palette: { border, label, font: '9px ui-sans-serif, system-ui, sans-serif' } }
    }
    const palette = rulerPalette.current.palette
    const selBounds = panel.selection?.length ? editor.selectionBounds() : null
    const fmt = (worldPx: number, originPx: number) => formatRulerRangeLabel(worldPx, originPx, pxPerUnit, view.zoom)
    const rangeX = selBounds && Number.isFinite(selBounds.width) && selBounds.width >= 0 ? {
      start: selBounds.x * view.zoom + view.x,
      end: (selBounds.x + selBounds.width) * view.zoom + view.x,
      labelStart: fmt(selBounds.x, rulerOrigin.x),
      labelEnd: fmt(selBounds.x + selBounds.width, rulerOrigin.x),
    } : null
    const rangeY = selBounds && Number.isFinite(selBounds.height) && selBounds.height >= 0 ? {
      start: selBounds.y * view.zoom + view.y,
      end: (selBounds.y + selBounds.height) * view.zoom + view.y,
      labelStart: fmt(selBounds.y, rulerOrigin.y),
      labelEnd: fmt(selBounds.y + selBounds.height, rulerOrigin.y),
    } : null
    drawRulerCanvas(horizontalRulerCanvas.current, 'x', rulerTicks('x', view, size, rulerOrigin, pxPerUnit), size.width, palette, rangeX)
    drawRulerCanvas(verticalRulerCanvas.current, 'y', rulerTicks('y', view, size, rulerOrigin, pxPerUnit), size.height, palette, rangeY)
  }, [shown, view.x, view.y, view.zoom, size.width, size.height, rulerOrigin.x, rulerOrigin.y, pxPerUnit, uiMode, dark, panel.selection, panel.doc])
  if(!shown)return null
  const screenPoint=(e:{clientX:number;clientY:number})=>{const b=host.current!.getBoundingClientRect();return {x:e.clientX-b.left,y:e.clientY-b.top}}
  const location=(e:{clientX:number;clientY:number},camera=view)=>screenToWorld(camera,screenPoint(e))
  /** Nearest object edge or centre within 6 screen pixels, else null. */
  const snapGuidePosition=(position:number,axis:'x'|'y',zoom:number):number|null=>{
    if(!entries?.length||!Number.isFinite(position)||!Number.isFinite(zoom)||zoom<=0)return null
    let best:number|null=null,bestDistance=6/zoom
    const horizontal=axis==='x'
    for(const entry of entries){
      const b=entry.bounds
      const start=horizontal?b.x:b.y,half=horizontal?b.x+b.width/2:b.y+b.height/2,end=horizontal?b.x+b.width:b.y+b.height
      let distance=Math.abs(start-position)
      if(distance<=bestDistance){bestDistance=distance;best=start}
      distance=Math.abs(half-position)
      if(distance<=bestDistance){bestDistance=distance;best=half}
      distance=Math.abs(end-position)
      if(distance<=bestDistance){bestDistance=distance;best=end}
    }
    return best
  }
  /** Figma assigns a ruler drag to the topmost frame under the pointer, not
   * to whatever happened to be selected before the drag. Rotated frames test
   * local coordinates so corners of the world AABB outside the frame fall back
   * to the page, and singular frames are skipped without throwing. */
  const frameOwnerAt=(point:Point):string=>{
    const count = entries?.length ?? 0
    const protectedScope = createProtectedNodeScope(doc, editor.parentMap(doc))
    for(let at=count-1;at>=0;at--){
      const entry=entries?.[at]
      if(!entry)continue
      const node=doc.nodes[entry.id]
      if(!node||(node.kind!=='frame'&&node.kind!=='section')||node.instance||node.instanceOrigin||entry.locked||protectedNodeReason(doc,entry.id,protectedScope)!==null)continue
      const b=entry.bounds
      if(point.x<b.x||point.y<b.y||point.x>b.x+b.width||point.y>b.y+b.height)continue
      const m=entry.matrix
      const det=m[0]*m[3]-m[1]*m[2]
      if(!Number.isFinite(det)||Math.abs(det)<1e-12)continue
      const local=apply(inverse(m),point)
      if(!Number.isFinite(local.x)||!Number.isFinite(local.y))continue
      if(local.x>=0&&local.y>=0&&local.x<=node.width&&local.y<=node.height)return entry.id
    }
    return page
  }
  const measureHover=(e:React.PointerEvent,g:WorldGuide)=>{
    if(active.current&&!e.altKey)return
    const screen=screenPoint(e)
    setHoverGuide(current=>current?.owner===g.owner&&current.id===g.guide.id&&
      Math.abs(current.screen.x-screen.x)<0.5&&Math.abs(current.screen.y-screen.y)<0.5
      ?current:{owner:g.owner,id:g.guide.id,screen})
  }
  const start=(e:React.PointerEvent,axis:'x'|'y',owner:string,existing?:RulerGuide)=>{
    if(guidesHidden||readOnly||e.isPrimary===false||!guideOwnerEditable(editor.state.doc,editor.state.page,owner,editor))return
    e.stopPropagation();if(existing&&intercept(e))return
    const action=utilityAction(editor,CanvasAction.guide)
    if(editingBlocked||e.button!==0||editor.state.busy||editor.interactionActive){action.block(ActionReason.busy);return}
    e.preventDefault();e.currentTarget.setPointerCapture(e.pointerId);host.current?.focus({preventScroll:true})
    const duplicateOnDrag = !!existing && e.altKey
    const id = existing ? existing.id : uid()
    if(editor.state.selection.length)editor.select([])
    editor.begin(existing?(e.altKey?'复制参考线':'移动参考线'):'添加参考线')
    if(!existing)editor.change('添加参考线',d=>{const target=guideOwner(d,owner);if(!target)throw Error('参考线容器已移除');(target.guides??=[]).push({id,axis,position:guidePosition(d,owner,axis,location(e))})})
    const created=!existing
    active.current={action,pointer:e.pointerId,session:editor.sessionGeneration,page:editor.state.page,owner,id,axis,view:{...view},created,canReparent:created||owner!==page,start:{x:e.clientX,y:e.clientY},moved:false,
      ...(duplicateOnDrag?{duplicateSource:{owner,id:existing.id,position:existing.position}}:{})};setSelected({owner,id})
  }
  const move=(e:React.PointerEvent)=>{
    e.stopPropagation()
    if(originDrag.current&&originDrag.current.pointer===e.pointerId){
      const drag=originDrag.current
      if(!drag.started){
        if(!dragThresholdPassed(drag.start,{x:e.clientX,y:e.clientY},false))return
        if(editor.interactionActive||editor.state.busy)return
        editor.begin('调整标尺原点')
        if(!editor.interactionActive)return
        drag.started=true
      }
      const p=location(e)
      if(Number.isFinite(p.x)&&Number.isFinite(p.y)){
        const step = pixelSnapStep(view.zoom)
        const snap = (value: number) => step === 1 ? Math.round(value) : Math.round(value / step) * step
        const nextX = e.ctrlKey ? p.x : snap(p.x)
        const nextY = e.ctrlKey ? p.y : snap(p.y)
        setRulerOrigin(editor, { x: nextX, y: nextY })
      }
      return
    }
    const a=active.current;if(!a||a.pointer!==e.pointerId||a.session!==editor.sessionGeneration||a.page!==editor.state.page)return
    a.action.sample({snapEnabled:!e.ctrlKey})
    a.moved ||= e.clientX!==a.start.x||e.clientY!==a.start.y
    if(!a.moved)return
    if(a.duplicateSource){
      // Defer Option-drag duplication until real pointer displacement begins,
      // so an Option-click without movement only selects the existing guide (#7322).
      const dupId=uid(), source=a.duplicateSource
      a.duplicateSource=undefined
      editor.change('复制参考线',d=>{const target=guideOwner(d,source.owner);if(!target)throw Error('参考线容器已移除');(target.guides??=[]).push({id:dupId,axis:a.axis,position:source.position})})
      a.id=dupId
      a.created=true
      a.canReparent=true
      setSelected({owner:a.owner,id:dupId})
    }
    const world=location(e,a.view)
    if(a.canReparent){
      let targetOwner=a.owner
      if(a.created||a.owner===page){
        targetOwner=frameOwnerAt(world)
      }else{
        const ownerNode=editor.state.doc.nodes[a.owner]
        if(!ownerNode){
          targetOwner=frameOwnerAt(world)
        }else{
          const ownerMatrix=worldMatrix(editor.state.doc,a.owner)
          const det=ownerMatrix[0]*ownerMatrix[3]-ownerMatrix[1]*ownerMatrix[2]
          if(!Number.isFinite(det)||Math.abs(det)<1e-12){
            targetOwner=frameOwnerAt(world)
          }else{
            const local=apply(inverse(ownerMatrix),world)
            if(!Number.isFinite(local.x)||!Number.isFinite(local.y)||local.x<0||local.y<0||local.x>ownerNode.width||local.y>ownerNode.height)targetOwner=frameOwnerAt(world)
          }
        }
      }
      if(targetOwner!==a.owner){
        const fromOwner=a.owner
        editor.change('移动参考线',d=>{
          const from=guideOwner(d,fromOwner)
          if(from)from.guides=from.guides?.filter(g=>g.id!==a.id)
          const target=guideOwner(d,targetOwner)
          if(target)(target.guides??=[]).push({id:a.id,axis:a.axis,position:guidePosition(d,targetOwner,a.axis,world)})
        })
        a.owner=targetOwner
        setSelected({owner:targetOwner,id:a.id})
      }
    }
    const raw=guidePosition(editor.state.doc,a.owner,a.axis,world)
    let position=raw
    if(!e.ctrlKey){
      // Frame guides store local offsets, while snapping compares world edges.
      // Project the candidate and its local axis into world space so a rotated
      // frame snaps along the world axis that local coordinate actually moves.
      const matrix=worldMatrix(editor.state.doc,a.owner)
      const anchor=apply(matrix,a.axis==='x'?{x:raw,y:0}:{x:0,y:raw})
      const axisVector=a.axis==='x'?{x:matrix[0],y:matrix[1]}:{x:matrix[2],y:matrix[3]}
      const xDominant=Math.abs(axisVector.x)>Math.abs(axisVector.y)
        ||(Math.abs(axisVector.x)===Math.abs(axisVector.y)&&a.axis==='x')
      const worldAxis=xDominant?'x':'y'
      const snapped=snapGuidePosition(worldAxis==='x'?anchor.x:anchor.y,worldAxis,a.view.zoom)
      if(snapped===null){
        const step = pixelSnapStep(a.view.zoom)
        position = step === 1 ? Math.round(raw) : Math.round(raw / step) * step
      }
      else position=guidePosition(editor.state.doc,a.owner,a.axis,
        worldAxis==='x'?{x:snapped,y:anchor.y}:{x:anchor.x,y:snapped})
    }
    a.action.sample({snapChanged:position!==raw,intentResolvedComparison:position===raw?1:2})
    if(!Number.isFinite(position)||Math.abs(position)>1e7)return
    editor.change('移动参考线',d=>{const guide=guideOwner(d,a.owner)?.guides?.find(g=>g.id===a.id);if(guide)guide.position=position})
  }
  const end=(e:React.PointerEvent)=>{
    if(originDrag.current&&originDrag.current.pointer===e.pointerId){
      const drag=originDrag.current
      originDrag.current=null
      if(drag.started&&drag.session===editor.sessionGeneration&&editor.interactionActive)editor.commit()
      return
    }
    const a=active.current;if(!a||a.pointer!==e.pointerId)return;move(e);active.current=null
    if(a.duplicateSource){
      editor.cancel()
      a.action.finish(false,{motionObserved:false,resolvedCommittedComparison:1})
      setSelected({owner:a.owner,id:a.id})
      return
    }
    const b=host.current!.getBoundingClientRect()
    // Sketch pushes its horizontal ruler below the scaled window toolbar and
    // optional source status card. Dropping a guide anywhere above the ruler's
    // bottom edge (including the toolbar/status band) deletes it instead of
    // leaving a dead zone that the floating toolbar swallows.
    const inset=uiMode==='sketch' ? sketchRulerInsetPx(host.current) : 0
    const topRulerBottom=Math.max(22,inset+22)
    const inside=a.axis==='y'
      ? e.clientY-b.top>topRulerBottom&&e.clientY<b.bottom
      : e.clientX-b.left>22&&e.clientX<b.right
    // Sketch creates a guide from a ruler click (or a drag released while
    // still over that ruler) instead of requiring the pointer to enter the
    // canvas. Dropping an existing guide onto its ruler still removes it.
    const inRuler=uiMode==='sketch'&&a.created&&(a.axis==='y'
      ? e.clientY-b.top>0&&e.clientY-b.top<=topRulerBottom&&e.clientX-b.left>0
      : e.clientX-b.left>=0&&e.clientX-b.left<=22&&e.clientY-b.top>topRulerBottom)
    const keep=inside||inRuler
    if(!keep&&a.created){editor.cancel();a.action.cancel();setSelected(null);return}
    if(!keep)editor.change('移除参考线',d=>{const target=guideOwner(d,a.owner);if(target)target.guides=target.guides?.filter(g=>g.id!==a.id)} )
    const resolved=guideOwner(editor.state.doc,a.owner)?.guides?.find(g=>g.id===a.id)?.position;editor.commit();const committed=guideOwner(editor.state.doc,a.owner)?.guides?.find(g=>g.id===a.id)?.position;a.action.finish(false,{motionObserved:a.moved,resolvedCommittedComparison:resolved===committed?1:2});if(!keep)setSelected(null);else setSelected({owner:a.owner,id:a.id})
  }
  const removeGuides=(which:'x'|'y'|'all')=>{
    const menu=rulerMenu
    setRulerMenu(null)
    if(!menu||editingBlocked||isProtectedPage(editor.state.doc,menu.page)) return
    const current=()=>editor.sessionGeneration===menu.session && editor.state.page===menu.page &&
      !!editor.state.rulers && !editor.state.busy && !editor.interactionActive
    if(!current() || !commitPendingEdits(editor) || !current()) return
    const owners=[...new Set(worldGuides(editor.state.doc,menu.page).filter(g=>g.editable&&(which==='all'||g.guide.axis===which)).map(g=>g.owner))]
    if(!owners.length)return
    const label=which==='all'?'移除全部参考线':which==='x'?'移除全部纵向参考线':'移除全部横向参考线'
    runUtilityAction(editor,CanvasAction.guide,ActionSource.menu,()=>editor.change(label,d=>{
      for(const owner of owners){const target=guideOwner(d,owner);if(target)target.guides=which==='all'?[]:target.guides?.filter(g=>g.axis!==which)}
    }))
  }
  const addGuideFromMenu = (axis: 'x' | 'y') => {
    const menu = rulerMenu
    setRulerMenu(null)
    if (!menu || editingBlocked || isProtectedPage(editor.state.doc, menu.page)) return
    const current = () =>
      editor.sessionGeneration === menu.session &&
      editor.state.page === menu.page &&
      !!editor.state.rulers &&
      !editor.state.busy &&
      !editor.interactionActive
    if (!current() || !commitPendingEdits(editor) || !current()) return
    const center = screenToWorld(view, { x: size.width / 2, y: size.height / 2 })
    const rawPoint = {
      x: axis === 'x' && menu.axis === 'x' ? center.x : menu.worldPoint.x,
      y: axis === 'y' && menu.axis === 'y' ? center.y : menu.worldPoint.y,
    }
    const rawPos = guidePosition(editor.state.doc, owner, axis, rawPoint)
    const step = pixelSnapStep(view.zoom)
    const position = step === 1 ? Math.round(rawPos) : Math.round(rawPos / step) * step
    if (!Number.isFinite(position) || Math.abs(position) > 1e7) return
    const id = uid()
    runUtilityAction(editor, CanvasAction.guide, ActionSource.menu, () =>
      editor.change('添加参考线', d => {
        const target = guideOwner(d, owner)
        if (target) (target.guides ??= []).push({ id, axis, position })
      }),
    )
    selectGuide({ owner, id })
  }
  const openRulerMenu=(e:React.MouseEvent,axis:'x'|'y')=>{
    e.preventDefault();e.stopPropagation()
    if(editor.state.busy||editor.interactionActive)return
    const bar=host.current?.querySelector('.guide-properties')?.getBoundingClientRect()
    let x=e.clientX,y=e.clientY
    if(bar&&bar.width>0&&bar.height>0&&x<bar.right+8&&y<bar.bottom+8){
      if(axis==='y') y=bar.bottom+8
      else x=bar.right+8
    }
    setRulerMenu({axis,x,y,worldPoint:location(e),page,session:editor.sessionGeneration})
  }
  const dragOrigin=(e:React.PointerEvent)=>{
    if(e.button!==0||e.isPrimary===false||editingBlocked||editor.state.busy||editor.interactionActive||editor.state.tool!=='select')return
    e.preventDefault();e.stopPropagation()
    // Capture on the origin itself: pointer events still bubble to the guide
    // layer, and the browser's click/double-click target stays the origin.
    e.currentTarget.setPointerCapture(e.pointerId)
    originDrag.current={pointer:e.pointerId,start:{x:e.clientX,y:e.clientY},started:false,session:editor.sessionGeneration}
  }
  const handleOriginDoubleClick = (e: React.MouseEvent) => {
    e.preventDefault(); e.stopPropagation()
    if (editingBlocked || editor.state.busy || editor.interactionActive) return
    resetRulerOrigin(editor)
  }
  const topSelection = editor.topSelection()
  const selectedFrame=topSelection.length===1?doc.nodes[topSelection[0]]:null
  const selectedFrameMatrix = selectedFrame ? worldMatrix(doc, selectedFrame.id) : null
  const selectedFrameInvertible = !!selectedFrameMatrix &&
    Math.abs(selectedFrameMatrix[0] * selectedFrameMatrix[3] - selectedFrameMatrix[1] * selectedFrameMatrix[2]) >= 1e-12
  const selectedFrameEditable = !!selectedFrame && selectedFrameInvertible &&
    ['frame','section'].includes(selectedFrame.kind) && !selectedFrame.instance && !selectedFrame.instanceOrigin &&
    !selectedFrame.locked && protectedNodeReason(doc, selectedFrame.id, createProtectedNodeScope(doc, editor.parentMap(doc))) === null
  const owner=selectedFrameEditable?selectedFrame.id:page
  return <div ref={host} tabIndex={-1} className="canvas-guide-layer" onPointerMove={move} onPointerUp={end} onPointerCancel={cancel} onLostPointerCaptureCapture={e=>{if(originDrag.current?.pointer===e.pointerId||active.current?.pointer===e.pointerId)cancel()}}>
    <svg className="ruler-guide-lines" width={size.width} height={size.height}>
      {guides.map(g=>{const a=g.page?(g.guide.axis==='x'?{x:g.from.x,y:-view.y/view.zoom}:{x:-view.x/view.zoom,y:g.from.y}):g.from,b=g.page?(g.guide.axis==='x'?{x:g.to.x,y:(size.height-view.y)/view.zoom}:{x:(size.width-view.x)/view.zoom,y:g.to.y}):g.to
        const key=g.owner+'/'+g.guide.id,isSelected=selected?.owner===g.owner&&selected.id===g.guide.id
        return <g key={key} data-testid="ruler-guide" data-owner-id={g.owner} data-guide-id={g.guide.id} onContextMenu={e=>{
          e.preventDefault();e.stopPropagation()
          if(editor.state.busy||editor.interactionActive)return
          if(g.editable){
            setRulerMenu(null)
            selectGuide({owner:g.owner,id:g.guide.id})
            setGuideMenu({owner:g.owner,id:g.guide.id,axis:g.guide.axis,x:e.clientX,y:e.clientY,page,session:editor.sessionGeneration})
          }
        }}>
          <line x1={a.x*view.zoom+view.x} y1={a.y*view.zoom+view.y} x2={b.x*view.zoom+view.x} y2={b.y*view.zoom+view.y} stroke={isSelected?'#0d99ff':(uiMode==='sketch'?sketchGuideColor:'#f24822')} strokeWidth={1}/>
          <line x1={a.x*view.zoom+view.x} y1={a.y*view.zoom+view.y} x2={b.x*view.zoom+view.x} y2={b.y*view.zoom+view.y}
            stroke="transparent" strokeWidth={GUIDE_HIT_WIDTH} pointerEvents={g.editable&&!readOnly&&editor.state.tool==='select'?'stroke':'none'}
            style={{cursor:editingBlocked?'not-allowed':(g.guide.axis==='x'?'ew-resize':'ns-resize')}} onPointerDown={e=>start(e,g.guide.axis,g.owner,g.guide)}
            onDoubleClick={e=>e.stopPropagation()}
            onPointerEnter={e=>measureHover(e,g)} onPointerMove={e=>measureHover(e,g)}
            onPointerLeave={()=>setHoverGuide(current=>current?.owner===g.owner&&current.id===g.guide.id?null:current)}/>
        </g>})}
    </svg>
    <div className="canvas-ruler horizontal" data-testid="horizontal-ruler" data-ruler-unit={rulerUnit} onPointerDown={e=>start(e,'y',owner)} onContextMenu={e=>openRulerMenu(e,'y')}><canvas ref={horizontalRulerCanvas} className="canvas-ruler-ticks" aria-hidden="true" /></div>
    <div className="canvas-ruler vertical" data-testid="vertical-ruler" data-ruler-unit={rulerUnit} onPointerDown={e=>start(e,'x',owner)} onContextMenu={e=>openRulerMenu(e,'x')}><canvas ref={verticalRulerCanvas} className="canvas-ruler-ticks" aria-hidden="true" /></div>
    <div
      className="ruler-origin"
      data-testid="ruler-origin"
      data-ruler-unit={rulerUnit}
      data-origin-custom={pageRulerOrigin.x !== 0 || pageRulerOrigin.y !== 0 ? 'true' : 'false'}
      data-origin-source={frameRulerOrigin ? 'frame' : 'page'}
      data-origin-x={rulerOrigin.x}
      data-origin-y={rulerOrigin.y}
      title={locale==='en'?`Ruler unit: ${rulerUnit} — drag to set origin, double-click to reset`:`${tr('拖动设置标尺原点，双击重设')}（标尺单位：${rulerUnit}）`}
      style={{ pointerEvents: 'auto', cursor: editingBlocked ? 'not-allowed' : 'move' }}
      onPointerDown={dragOrigin}
      onDoubleClick={handleOriginDoubleClick}
      onContextMenu={e => openRulerMenu(e, 'y')}
    >{rulerUnit!=='px'?<span aria-hidden="true">{rulerUnit}</span>:null}</div>
    {guideMenu && (() => {
      const targetGuide = guideOwner(doc, guideMenu.owner)?.guides?.find(g => g.id === guideMenu.id)
      if (!targetGuide) return null
      const menuOwnerEditable = guideOwnerEditable(doc, page, guideMenu.owner, editor)
      const deleteOneGuide = () => {
        const current = guideMenu
        setGuideMenu(null)
        if (editingBlocked || !guideOwnerEditable(editor.state.doc, current.page, current.owner, editor) || editor.sessionGeneration !== current.session || editor.state.page !== current.page || editor.state.busy || editor.interactionActive) return
        if (!commitPendingEdits(editor)) return
        runUtilityAction(editor, CanvasAction.guide, ActionSource.menu, () =>
          editor.change('删除参考线', d => {
            const target = guideOwner(d, current.owner)
            if (target) target.guides = target.guides?.filter(g => g.id !== current.id)
          }),
        )
        setSelected(cur => cur?.owner === current.owner && cur.id === current.id ? null : cur)
      }
      const editGuidePosition = () => {
        const current = guideMenu
        setGuideMenu(null)
        if (editingBlocked || !guideOwnerEditable(editor.state.doc, current.page, current.owner, editor)) return
        selectGuide({ owner: current.owner, id: current.id })
        queueMicrotask(() => {
          const input = host.current?.querySelector<HTMLInputElement>('.guide-properties input')
          input?.focus()
          input?.select()
        })
      }
      return <ActionContextMenu className="guide-line-menu" label={locale === 'en' ? 'Guide actions' : '参考线操作'}
        point={{ x: guideMenu.x, y: guideMenu.y }} returnFocus={host.current} onClose={() => setGuideMenu(null)}>
        <button type="button" role="menuitem" data-menu-command="edit-guide-position" disabled={editingBlocked || !menuOwnerEditable} onClick={editGuidePosition}>
          {locale === 'en' ? 'Edit position…' : '编辑位置…'}
        </button>
        <button type="button" role="menuitemcheckbox" data-menu-command="toggle-lock-guides" aria-checked={guidesLocked}
          onClick={() => { guidesLockedPreference.toggle(); setGuideMenu(null) }}>
          {guidesLocked ? (locale === 'en' ? 'Unlock guides' : '解锁参考线') : (locale === 'en' ? 'Lock guides' : '锁定参考线')}
        </button>
        <div role="separator" />
        <button type="button" role="menuitem" data-menu-command="delete-guide" className="context-danger" disabled={editingBlocked || !menuOwnerEditable} onClick={deleteOneGuide}>
          {locale === 'en' ? 'Delete guide' : '删除参考线'}
        </button>
      </ActionContextMenu>
    })()}
    {rulerMenu&&(() => {
      const axis=rulerMenu.axis
      const count=(next:'x'|'y')=>guides.filter(g=>g.editable&&g.guide.axis===next).length
      const primary=count(axis), otherAxis=axis==='x'?'y':'x', other=count(otherAxis), total=primary+other
      const label=(next:'x'|'y')=>tr(next==='x'?'移除全部纵向参考线':'移除全部横向参考线')
      return <ActionContextMenu className="guide-ruler-menu" label={tr(axis==='x'?'纵向标尺操作':'横向标尺操作')}
        point={rulerMenu} returnFocus={host.current} onClose={()=>setRulerMenu(null)}>
        <button type="button" role="menuitem" disabled={editingBlocked||!primary} onClick={()=>removeGuides(axis)}>{label(axis)}{primary?(locale==='en'?` (${primary})`:`（${primary}）`):''}</button>
        <button type="button" role="menuitem" disabled={editingBlocked||!other} onClick={()=>removeGuides(otherAxis)}>{label(otherAxis)}{other?(locale==='en'?` (${other})`:`（${other}）`):''}</button>
        <button type="button" role="menuitem" disabled={editingBlocked||!total} onClick={()=>removeGuides('all')}>{tr('移除全部参考线')}{total?(locale==='en'?` (${total})`:`（${total}）`):''}</button>
        <button type="button" role="menuitem" disabled={editingBlocked} onClick={()=>addGuideFromMenu('y')}>{tr('添加横向参考线')}</button>
        <button type="button" role="menuitem" disabled={editingBlocked} onClick={()=>addGuideFromMenu('x')}>{tr('添加纵向参考线')}</button>
        <button type="button" role="menuitemcheckbox" aria-checked={guidesLocked} onClick={()=>{guidesLockedPreference.toggle();setRulerMenu(null)}}>{guidesLocked ? '✓ ' : ''}{tr('锁定参考线')}</button>
        <button type="button" role="menuitem" disabled={editingBlocked||pageRulerOrigin.x===0&&pageRulerOrigin.y===0} onClick={()=>{if(editingBlocked)return;resetRulerOrigin(editor);setRulerMenu(null)}}>{tr('重置标尺原点')}</button>
        <div role="group" aria-label={locale==='en'?'Ruler unit':'标尺单位'}>
          {RULER_UNITS.map(unit=><button key={unit} type="button" role="menuitemradio" aria-checked={rulerUnit===unit} onClick={()=>{rulerUnitPreference.set(unit);setRulerMenu(null)}}>{unit}</button>)}
        </div>
      </ActionContextMenu>
    })()}
    {!guidesHidden&&selected&&selectedGuide&&(() => {
      // Frame guides store local offsets within the frame; only page guides
      // follow the page ruler's custom world origin.
      const originOffset = selected.owner === page ? (selectedGuide.axis === 'x' ? rulerOrigin.x : rulerOrigin.y) : 0
      const displayedPosition = Number(((selectedGuide.position - originOffset) / pxPerUnit).toFixed(4))
      const selectedOwnerEditable = guideOwnerEditable(doc, page, selected.owner, editor)
      const externalInteraction = (interactionActive || editor.interactionActive) && !ownGuideFieldRef.current
      const fieldDisabled = editingBlocked || !selectedOwnerEditable || panel.busy || editor.state.busy || externalInteraction
      const deleteDisabled = editingBlocked || !selectedOwnerEditable || panel.busy || editor.state.busy || interactionActive || editor.interactionActive
      return <div className="guide-properties"
        onPointerDownCapture={e => {
          if (e.button !== 0 || e.isPrimary === false || editingBlocked || !selectedOwnerEditable || panel.busy || editor.state.busy || editor.interactionActive) return
          const el = e.target instanceof Element ? e.target : null
          if (!el?.closest('input[type="range"], .number-scrub, [role="slider"]')) return
          ownGuideFieldRef.current = true
          queueMicrotask(() => {
            if (!editor.interactionActive) ownGuideFieldRef.current = false
          })
        }}
        onPointerDown={e=>e.stopPropagation()} onKeyDown={e=>e.stopPropagation()}>
        <span>{tr(selected.owner===page?'页面参考线':'画板参考线')}</span>
        <NumberField
          label={tr('参考线位置')}
          historyLabel="参考线位置"
          unit="number"
          unitSuffix={rulerUnit!=='px'?rulerUnit:undefined}
          min={-1e7}
          max={1e7}
          disabled={fieldDisabled}
          value={displayedPosition}
          resolveInput={(raw, original) => {
            if (/(?:px|pt|pc|in|cm|mm)\b/i.test(raw)) {
              const px = propertyExpression(raw, original * pxPerUnit, 'length')
              return { value: Number((px / pxPerUnit).toFixed(4)) }
            }
            return { value: propertyExpression(raw, original, 'number') }
          }}
          onChange={relativePosition=>{
            if(editingBlocked||editor.state.busy||(editor.interactionActive&&!ownGuideFieldRef.current)||!guideOwnerEditable(editor.state.doc,editor.state.page,selected.owner,editor))return
            const nextAbsolute = Number((relativePosition * pxPerUnit + originOffset).toFixed(4))
            if(!Number.isFinite(nextAbsolute)||Math.abs(nextAbsolute)>1e7)return
            runUtilityAction(editor,CanvasAction.guide,ActionSource.properties,()=>editor.change('设置参考线位置',d=>{const g=guideOwner(d,selected.owner)?.guides?.find(g=>g.id===selected.id);if(g)g.position=nextAbsolute}))
          }}
        />
        <button type="button" disabled={deleteDisabled} onClick={()=>{if(editingBlocked||editor.state.busy||editor.interactionActive||!guideOwnerEditable(editor.state.doc,editor.state.page,selected.owner,editor))return;runUtilityAction(editor,CanvasAction.guide,ActionSource.properties,()=>editor.change('删除参考线',d=>{const o=guideOwner(d,selected.owner);if(o)o.guides=o.guides?.filter(g=>g.id!==selected.id)}));setSelected(null)}}>{tr('删除')}</button>
      </div>
    })()}
  </div>
}
export const CanvasGuides = memo(CanvasGuidesImpl, (prev, next) =>
  prev.editor === next.editor &&
  prev.entries === next.entries &&
  prev.guidesHidden === next.guidesHidden &&
  prev.onGuideMeasure === next.onGuideMeasure &&
  prev.intercept === next.intercept &&
  prev.view.x === next.view.x &&
  prev.view.y === next.view.y &&
  prev.view.zoom === next.view.zoom &&
  prev.size.width === next.size.width &&
  prev.size.height === next.size.height
)
