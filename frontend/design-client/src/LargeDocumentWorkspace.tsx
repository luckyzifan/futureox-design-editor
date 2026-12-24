import { recordLocalError } from './local-diagnostics'
import { utf8ByteLength } from './shared/encoding'
import {SOURCE_DETAIL_SAMPLE_MS,useSourceOpening,visibleMaterialDetail,type OpeningView} from './source-opening-preview'
import {isDocumentCapacityError} from './kernel/error-codes'
import {renderExecutionPolicy} from './kernel/client'
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode, type RefObject } from 'react'
import { flushSync } from 'react-dom'
import { ArrowLeft, ChevronLeft, ChevronRight, Frame, Search, Undo2, Redo2, X } from 'lucide-react'
import { Editor } from './engine'
import { blank, type DesignDocument, type Point } from './model'
import type {SourceCanvasSnapshot,SourceCanvasItem} from './desktop'
import type {NativeSourceStatus} from './kernel/NativeSourceSurface'
import type { DocumentOpeningStage } from './document-opening'
import {deferOverlappingMaterialScope,includesMaterials,materialScope,rememberedMaterialScope,rememberPublishedScope,thumbnailScale,visibleMaterialWindow,firstVisibleMaterialKeys,smallerMaterialRequest} from './source-material-scope'
import {fitBounds}from'./canvas-camera'
import { commitPendingEdits, hasPendingEdits, registerPendingEdit, pendingEditsChanged, subscribePendingEdits } from './pending-edits'
import { prepareDocumentJson, prepareDocumentJsonInWorker } from './prepared-document'
import { nativeDesignJson } from './native-design-json'
import { documentPreparationRuntime } from './document-preparation-identity'
import { dispatchEditorCommand, resolveDesktopEditorCommand, setEditorSourceFitBounds } from './editor-commands'
import { desktopBridge, type LargeDocumentBridge, type LargeDocumentRow, type LargeDocumentPageRange, type LargeDocumentStatus, type DesktopResult } from './desktop'
import { apply, bounds, boxPoints, scene, SpatialIndex, unionBounds } from './geometry'
import { selectionPointerDown } from './canvas-pointer-intent'
import { doubleClickFollowUp } from './figma-basic-ops'
import { interfacePreference } from './interface-preference'
import { initializePicking } from './kernel/picking'
import { sketchSectionCoversViewport } from './sketch-sections'
import { jsonCanvasEdit } from './large-document-delta'
import { sourceSceneEdits, sourceSubtreeEdits } from './source-scene-patch'
import { sourceErrorKind, sourceErrorSummary } from './source-error-text'
import { useInterfacePreferences } from './interface-preference'
import { useProfessionalDialogText } from './professional-dialog-messages'
import { validSourceObjectKey } from './source-object-key'
import { BufferedAutosave } from './buffered-autosave'

const admitted=<T,>(result:DesktopResult<T>):T=>{if(result.status!=='ok')throw Error(result.status==='cancelled'?'操作已取消':result.message);return result as T}
const PREPARING_NOTICE='正在准备这个素材的原始图层…'
const sameSource=(a:LargeDocumentStatus|null,b:LargeDocumentStatus|null)=>!!a&&!!b&&a.owner.documentId===b.owner.documentId&&a.owner.sessionEpoch===b.owner.sessionEpoch&&a.revision===b.revision
type CanvasSelection=LargeDocumentRow&{afterLoad?:(id:string)=>void;catalogueMaterial?:boolean;preserveCameraOffset?:Point;sceneOffset?:number;sceneLimit?:number;previousRanges?:{offset:number;limit:number}[];pageDirection?:'next'|'previous';pageId?:string}
export type SourcePointInteraction = {
  deep?: boolean
  additive?: boolean
  doubleClick?: boolean
  viewportSize?: { width: number; height: number }
  onEditText?: (id: string) => void
}
const sceneRequest=(row:CanvasSelection)=>({key:row.key,...(row.sceneOffset?{offset:row.sceneOffset}:{}),...(row.sceneLimit===undefined?{}:{limit:row.sceneLimit})})
const catalogueOpening=(owner:LargeDocumentStatus['owner'],items:SourceCanvasItem[],bounds?:SourceCanvasItem['placed']):OpeningView=>{
  const groups=new Map<string,[string,string,number]>()
  for(const item of items){const page=groups.get(item.pageId);if(page)page[2]++;else groups.set(item.pageId,[item.pageId,item.pageName,1])}
  const placed=items.length?unionBounds(items.map(item=>item.placed)):bounds
  return {owner:{documentId:owner.documentId,sessionEpoch:owner.sessionEpoch},bounds:placed??{x:0,y:0,width:1,height:1},
    items,pages:[...groups.values()],images:new Map(),finished:true,cacheHit:false,rendered:0}
}
export type SourceFailureStage = 'directory' | 'preview' | 'refine' | 'edit'
export type SourceStageStatus = 'idle' | 'ready' | 'partial' | 'rejected'
export type SourceStageSnapshot = Readonly<{ status: SourceStageStatus; detail: string }>
export type SourceStageReport = Readonly<Record<SourceFailureStage, SourceStageSnapshot>>
function stageRejectionDetail(label: string, message: string) {
  return sourceErrorKind(message) === 'window'
    ? `${label}：超过固定转换窗口，尚未完成`
    : `${label}：${sourceErrorSummary(message)}`
}
export type SourceWorkspace = {
  editor:Editor; ready:boolean; busy:boolean; locked:boolean; dirty:boolean; name:string; notice:string; error:string
  failureStage?:SourceFailureStage; stageReport?:SourceStageReport
  onOpeningStatus?:(status:'ready'|'failed')=>void
  openingOverlayActive?:boolean
  canvas:RefObject<HTMLDivElement|null>; navigation:ReactNode; showLayers:boolean; editingCanvas?:boolean; warnings:string[]
  sourceChanged?:boolean; dismissSourceChanged?():void
  dismissWarnings():void; dismissError?():void; cancel():void; save():Promise<void>; exportFile():Promise<void>; leave():Promise<void>; openFile(file:File):Promise<void>
  prepareExport(open:()=>void):void
  exportSelectedSketch?():Promise<string|undefined>
  selectMaterialAt?:(point:Point)=>void
  interactCanvasPoint?:(point:Point,options?:SourcePointInteraction)=>boolean
  selectedMaterialBox?:SourceCanvasItem['placed']
  onViewport?:(box:SourceCanvasItem['placed'],anchor?:Point,density?:number)=>void
  pickMaterial?:(point:Point)=>SourceCanvasItem|undefined
  navigatingMaterials?:boolean
  prepareSourceDisplay?:boolean;openingPreview?:OpeningView; openingPage?:string; catalogueItems?:readonly SourceCanvasItem[]; focusedMaterial?:number; onDetail?:(roots:number[])=>void; hideNative?:boolean;parkNative?:boolean; pageBoxes?:SourceCanvasItem['placed'][]; onSourcePresented?(view:{x:number;y:number;zoom:number}):void; openPreviewPoint?(point:Point):void
  fitCanvas?:(onlySelection?:boolean)=>void; history?:(kind:'undo'|'redo')=>void
  nativeCanvas?:{snapshot:SourceCanvasSnapshot;status?:NativeSourceStatus;onStatus(status:NativeSourceStatus):void;openPoint(point:Point):void}
}
/** Source storage owns the full archive and commits only its admitted workset.
 * UI is the ordinary App workbench; no separate Canvas/Inspector implementation. */
export function LargeDocumentWorkspace({bridge,initialFile,initialResult,parentEditor,onExit,onWindowClose,onPrepareWindowClose,renderWorkbench,onInitialOpening,outerOpeningOverlayActive}:{bridge:LargeDocumentBridge;initialFile?:File;initialResult?:DesktopResult<LargeDocumentStatus>;parentEditor:Editor;onExit:(file?:File)=>void;onWindowClose:(requestId:string)=>Promise<boolean|void>;onPrepareWindowClose?:(requestId:string)=>Promise<boolean>;renderWorkbench:(source:SourceWorkspace)=>ReactNode;onInitialOpening?:(stage:DocumentOpeningStage)=>void;outerOpeningOverlayActive?:boolean}) {
  const { locale, tr } = useProfessionalDialogText()
  const { uiMode } = useInterfacePreferences()
  const boardNoun = uiMode === 'sketch' ? (locale === 'en' ? 'Artboard' : '画框') : tr('画板')
  const searchBoardPlaceholder = uiMode === 'sketch' ? (locale === 'en' ? 'Search artboards…' : '搜索画框…') : tr('搜索画板…')
  const [editor]=useState(()=>new Editor(blank()))
  const state=useSyncExternalStore(editor.subscribe,editor.panelSnapshot)
  const [status,setStatus]=useState<LargeDocumentStatus|null>(null),statusRef=useRef<LargeDocumentStatus|null>(null)
  const [rows,setRows]=useState<LargeDocumentRow[]>([]),[parents,setParents]=useState<LargeDocumentRow[]>([]),[offset,setOffset]=useState(0),[total,setTotal]=useState(0)
  const [query,setQuery]=useState(''),[filter,setFilter]=useState(''),[active,setActive]=useState<CanvasSelection|null>(null)
  const [pageRange,setPageRange]=useState<LargeDocumentPageRange|null>(null)
  const pageRangeRef=useRef<LargeDocumentPageRange|null>(null)
  const updatePageRange=(next:LargeDocumentPageRange|null)=>{pageRangeRef.current=next;setPageRange(next)}
  const initialNodeMetadataRef=useRef<Record<string,{bindings?:Record<string,string>;styleRefs?:Record<string,string>;[key:string]:unknown}>|undefined>(undefined)
  const [nativeSnapshot,setNativeSnapshot]=useState<SourceCanvasSnapshot|null>(null),[catalogue,setCatalogue]=useState<SourceCanvasItem[]>([]),[overview,setOverview]=useState(false)
  const [openingGeneration,setOpeningGeneration]=useState<number|undefined>(0)
  const [sourceChanged,setSourceChanged]=useState(false)
  const openingSerial=useRef(0), exactView=useRef<{x:number;y:number;zoom:number}|undefined>(undefined)
  const sessionClosed=useRef(false)
  const reportedWindow=useRef('')
  const windowLimitSink=useRef<(message:string)=>void>(()=>{})
  const quick=useSourceOpening(bridge,openingGeneration,message=>windowLimitSink.current(message))
  const [showOpening,setShowOpening]=useState(true),[sourcePage,setSourcePage]=useState('')
  const [retainedOpening,setRetainedOpening]=useState<OpeningView|undefined>()
  const [editedMaterials,setEditedMaterials]=useState<ReadonlySet<string>>(()=>new Set())
  const opening=useMemo(()=>{
    const raw=status&&status.revision!==0?retainedOpening:quick.view
    if(!raw)return undefined
    if(status&&(status.owner.documentId!==raw.owner.documentId||status.owner.sessionEpoch!==raw.owner.sessionEpoch))return undefined
    if(!editedMaterials.size)return raw
    const images=new Map(raw.images)
    for(let i=0;i<raw.items.length;i++){
      const item=raw.items[i]
      if(editedMaterials.has(`${item.pageId}:${item.id}`))images.delete(i)
    }
    return {...raw,images,materialDisplay:undefined,finished:true}
  },[quick.view,retainedOpening,status,editedMaterials])
  const openingRef=useRef(opening);openingRef.current=opening
  const [selectedMaterialId,setSelectedMaterialId]=useState<string>()
  const [focusedMaterial,setFocusedMaterial]=useState<number>()
  const [detailIndices,setDetailIndices]=useState<number[]>([])
  const demand=useRef(''), demandGeneration=useRef(0),detailRunning=useRef(false),declinedDemand=useRef('')
  const viewportDemand=useRef(false),zoomAnchor=useRef<Point|undefined>(undefined)
  const requestedIndices=useRef<number[]>([]),preparingKeys=useRef<readonly string[]>([])
  const reviewedScope=useRef<{token:string;at:number}|undefined>(undefined)
  const publishedScopes=useRef<{revision:number; keys:readonly string[]}[]>([])
  const lastMaterialToken=useRef<string|undefined>(undefined)
  const pageDetailIntent=useRef<string|undefined>(undefined)
  const requestDetail=useCallback((indices:number[],retry=false,fromViewport=false)=>{
    const key=indices.join(',')
    if(key===demand.current && !(retry && key===declinedDemand.current))return
    const previousViewportDemand=viewportDemand.current
    demandGeneration.current++;demand.current=key;declinedDemand.current='';viewportDemand.current=fromViewport;requestedIndices.current=indices;setDetailIndices(indices)
    if(!indices.length){
      setShowOpening(true)
      // The user has panned past the detail scope. Releasing its conversion
      // lets a returning viewport recall its displayed scope immediately.
      if(fromViewport&&previousViewportDemand&&detailRunning.current&&preparingKeys.current.length)
        void bridge.cancel().catch(error => { recordLocalError('desktop', error) })
      return
    }
    if(detailRunning.current && preparingKeys.current.length){
      const items=itemsForSnapshot.current,wanted=indices.map(i=>items[i]?.key)
      const current=nativeSnapshotRef.current
      const active=current&&current.token===lastMaterialToken.current&&!current.viewportSubset?current:undefined
      let cancel=!includesMaterials(preparingKeys.current,wanted)||!!active&&includesMaterials(active.materialKeys,wanted)
      if(!cancel&&fromViewport&&indices.length<=2&&preparingKeys.current.length>=6&&canvas.current){
        const v=editor.effectiveView()
        const viewport={x:-v.x/v.zoom,y:-v.y/v.zoom,width:canvas.current.clientWidth/v.zoom,height:canvas.current.clientHeight/v.zoom}
        const next=materialScope(items,indices,nativePresentedToken.current===active?.token?active?.materialKeys:undefined,viewport)
        cancel=smallerMaterialRequest(items,preparingKeys.current,next)
      }
      if(cancel)
        void bridge.cancel().catch(error => { recordLocalError('desktop', error) })
    }
  },[bridge,editor])
  const requestViewportDetail=useCallback((indices:number[])=>{
    // A preview wheel or idle callback must not cancel explicit page work.
    if(pageDetailIntent.current!==demand.current)requestDetail(indices,false,true)
  },[requestDetail])

  const fittedOpening=useRef(''),pendingMaterial=useRef<{id:string;pageId:string;afterLoad?:(id:string)=>void;preserveCameraOffset?:Point}|null>(null)
  const [nativeRenderStatus,setNativeRenderStatus]=useState<NativeSourceStatus>()
  const [failedOpeningToken,setFailedOpeningToken]=useState<string>()
  // The import notification owns first display only. Navigation has its own
  // canvas badge and must not repeatedly reopen the large import card.
  const nativePresentedToken=useRef<string|undefined>(undefined)
  const nativeRenderError=useRef(false)
  const itemsForSnapshot=useRef<SourceCanvasItem[]>([]),catalogueStatus=useRef<LargeDocumentStatus|null>(null);
  const nativeSnapshotRef=useRef(nativeSnapshot);nativeSnapshotRef.current=nativeSnapshot
  const [busy,setBusy]=useState(false),busyRef=useRef(false),[error,setError]=useState(''),[notice,setNotice]=useState('')
  const firstOpeningReported = useRef(false)
  const [openingOverlayPending, setOpeningOverlayPending] = useState(() => !!onInitialOpening)
  const onOpeningStatus = useCallback((result: 'ready' | 'failed') => {
    if (!onInitialOpening || firstOpeningReported.current) return
    firstOpeningReported.current = true
    setOpeningOverlayPending(false)
    if (result === 'ready') onInitialOpening('canvas')
    onInitialOpening(result)
  }, [onInitialOpening])
  useEffect(() => {
    if (!onInitialOpening || firstOpeningReported.current) return
    if (error) onOpeningStatus('failed')
    else if (status || opening) onInitialOpening('canvas')
  }, [error, onInitialOpening, onOpeningStatus, opening, status])
  const [failureStage,setFailureStage]=useState<SourceFailureStage>()
  const failureStageRef=useRef<SourceFailureStage|undefined>(undefined)
  const [stageRejection,setStageRejection]=useState<Partial<Record<SourceFailureStage,string>>>({})
  windowLimitSink.current=(message)=>{
    if(!message||reportedWindow.current===message)return
    reportedWindow.current=message
    setStageRejection(current=>current.preview?current:{...current,preview:message})
    setFailureStage(current=>current??'preview')
    setError(current=>current||message)
  }
  useEffect(()=>{
    if(error&&sourceErrorKind(error)==='window')editor.notify(sourceErrorSummary(error))
  },[error,editor])
  const autosave=useRef<Promise<void>|undefined>(undefined)
  const openingSource=useRef(true)
  const closeAfterRead=useRef<((ready:boolean)=>void)|null>(null)
  const rejectedAutosave=useRef<DesignDocument|undefined>(undefined)
  const [viewTab,setViewTab]=useState<'source'|'layers'>('source')
  const [editorLocked,setEditorLocked]=useState(false),[warnings,setWarnings]=useState<string[]>([])
  const navigationIntent=useRef(0),preparingOverview=useRef(false)
  const queuedLoad=useRef<CanvasSelection|null>(null),loadingRowRef=useRef<CanvasSelection|null>(null),drainingLoads=useRef(false),preparingSource=useRef(false)
  const pendingPage=useRef<string|null>(null)
  const alive=useRef(true),started=useRef(false),baseline=useRef<DesignDocument|null>(null),canvas=useRef<HTMLDivElement>(null),abort=useRef<AbortController|null>(null)
  const reboundJsonId = useRef<string | undefined>(undefined)
  const admittedOpen=useRef<LargeDocumentStatus|null>(null)
  useEffect(()=>bridge.onSourceChanged?.(changed=>{if(alive.current)setSourceChanged(!!changed)}),[bridge])
  const openOutcome=useRef<'idle'|'pending'|'ok'|'cancelled'|'error'>('idle')
  const rebindTried=useRef(false)
  const activeRef=useRef(active);activeRef.current=active
  const clearNavigation=()=>{setRows([]);setParents([]);setOffset(0);setTotal(0);setFilter('');setQuery('')}
  const updateStatus=(next:LargeDocumentStatus,editedKeys?:readonly string[])=>{
    // Keys are source-index ordinals, not stable object IDs. Never carry a
    // breadcrumb or a previously listed row into a newly indexed revision.
    const prev=statusRef.current
    const sameOwner=!!prev&&prev.owner.documentId===next.owner.documentId&&prev.owner.sessionEpoch===next.owner.sessionEpoch
    if(!sameSource(prev,next))clearNavigation()
    if(!sameOwner){
      pendingPage.current=null
      setRetainedOpening(undefined);setEditedMaterials(new Set())
      if(next.revision!==0){pendingMaterial.current=null;openingRef.current=undefined;setOpeningGeneration(undefined);setShowOpening(false)}
    } else if(next.revision!==0&&next.revision!==prev?.revision){
      pendingMaterial.current=null
      const snapshot=openingRef.current
      if(editedKeys&&editedKeys.length>0&&snapshot&&snapshot.owner.documentId===next.owner.documentId&&snapshot.owner.sessionEpoch===next.owner.sessionEpoch){
        setRetainedOpening(current=>current&&current.owner.documentId===next.owner.documentId&&current.owner.sessionEpoch===next.owner.sessionEpoch?current:snapshot)
        setEditedMaterials(current=>{const nextSet=new Set(current);for(const key of editedKeys)nextSet.add(key);return nextSet})
        setOpeningGeneration(undefined)
      } else {
        setRetainedOpening(undefined);setEditedMaterials(new Set());openingRef.current=undefined;setOpeningGeneration(undefined);setShowOpening(false)
      }
    }
    statusRef.current=next;setStatus(next)
  }
  const requireCleanCanvas=()=>{
    if((activeRef.current&&editor.authoredDocument!==baseline.current)||hasPendingEdits(editor)||editor.interactionActive)
      throw Error('源文件已变化，但当前画布还有未保存修改；请先撤销这些修改，当前画布已保留。')
  }
  const invalidateCanvas=(announce=true)=>{
    // Call only after saving/dirty checks. Keep the Editor and its history in
    // memory; a new source selection is required before any further source edit.
    baseline.current=null;initialNodeMetadataRef.current=undefined;editor.setPasteRootContainer(undefined);activeRef.current=null;setActive(null);updatePageRange(null);setViewTab('source')
    if(announce)setNotice('源文件版本已变化。请重新选择页面或对象，避免使用旧的源对象位置。')
  }
  const materialRows=catalogue.length?catalogue:(opening?.items??[])
  const pages=useMemo(()=>{
    if(opening?.pages)return opening.pages
    const groups=new Map<string,[string,string,number]>()
    for(const row of materialRows){const page=groups.get(row.pageId);if(page)page[2]++;else groups.set(row.pageId,[row.pageId,row.pageName,1])}
    return [...groups.values()]
  },[opening?.pages,materialRows])
  const activeSourcePage=sourcePage&&pages.some(([id])=>id===sourcePage)?sourcePage:(pages[0]?.[0]??'')
  const activeSourcePageRef=useRef(activeSourcePage);activeSourcePageRef.current=activeSourcePage
  const focusedOpeningPage=useRef('')
  useEffect(()=>{
    if(!opening||!activeSourcePage)return
    const key=`${opening.owner.documentId}:${opening.owner.sessionEpoch}:${activeSourcePage}`
    if(focusedOpeningPage.current===key)return
    focusedOpeningPage.current=key
    quick.focus(activeSourcePage,focusedMaterial,!statusRef.current)
  },[opening?.owner.documentId,opening?.owner.sessionEpoch,activeSourcePage,focusedMaterial,quick])
  useEffect(()=>{
    if(!opening || nativeSnapshotRef.current || activeRef.current || fittedOpening.current===opening.owner.documentId)return
    const host=canvas.current
    if(!host || !host.clientWidth || !host.clientHeight)return
    const firstPage=opening.pages[0]
    const pageItems=firstPage?opening.items.filter(item=>item.pageId===firstPage[0]):opening.items
    if(firstPage && firstPage[2]>0 && pageItems.length<firstPage[2] && !opening.finished)return
    const fitBox=pageItems.length?unionBounds(pageItems.map(item=>item.placed)):opening.bounds
    fittedOpening.current=opening.owner.documentId
    editor.setMutationRestriction('双击画板即可直接编辑原始图层。')
    editor.set({selection:[],view:fitBounds(fitBox,{width:host.clientWidth,height:host.clientHeight})})
  },[opening,editor])
  const request=()=>{const value=statusRef.current;if(!value)throw Error('源文件尚未打开');return {owner:value.owner,expectedRevision:value.revision}}
  const drainQueuedNavigation=()=>{
    if(!alive.current)return
    if(queuedLoad.current&&!drainingLoads.current)queueMicrotask(()=>void drainLoads())
    else if(pendingPage.current)queueMicrotask(flushPendingPage)
  }
  const run=async(work:()=>Promise<void>,lockEditor=false)=>{
    if(busyRef.current)return;busyRef.current=true;setBusy(true);setEditorLocked(lockEditor);setError('');failureStageRef.current=undefined
    try{await work()}catch(error){if(alive.current&&!(queuedLoad.current&&(/取消|cancel|abort/i.test(String(error))))){
      const message=error instanceof Error?error.message:String(error)
      const stage=failureStageRef.current
      setError(message);setFailureStage(stage)
      if(stage)setStageRejection(current=>({...current,[stage]:message}))
      setNotice(current=>current===PREPARING_NOTICE?'':current)
    }}
    finally{
      busyRef.current=false
      closeAfterRead.current?.(alive.current)
      if(alive.current){
        setBusy(false);setEditorLocked(false)
        drainQueuedNavigation()
      }else queueMicrotask(()=>{if(alive.current)setBusy(false)})
    }
  }
  const flushPendingPage=()=>{
    const page=pendingPage.current
    if(!page||!alive.current||busyRef.current||queuedLoad.current)return
    // The user can click a page while a save/refinement owns the source lane.
    // Honor the latest page choice once that lane frees instead of silently
    // dropping the click behind a busy gate.
    pendingPage.current=null
    void run(()=>enterOverview(false,page),true)
  }
  const afterAutosave=async(work:()=>Promise<void>,lockEditor=false)=>{
    await autosave.current
    if(alive.current)await run(work,lockEditor)
  }
  async function drainLoads(){
    if(drainingLoads.current||busyRef.current)return
    drainingLoads.current=true
    try{while(alive.current&&queuedLoad.current){const row=queuedLoad.current;queuedLoad.current=null;await run(()=>load(row))}}
    finally{
      drainingLoads.current=false
      if(alive.current&&pendingPage.current&&!busyRef.current)queueMicrotask(flushPendingPage)
    }
  }
  const requestLoad=(row:CanvasSelection)=>{
    pendingPage.current=null
    const inFlight=loadingRowRef.current
    if(preparingSource.current&&!queuedLoad.current&&inFlight&&inFlight.key===row.key&&(inFlight.sceneOffset??0)===(row.sceneOffset??0)&&inFlight.sceneLimit===row.sceneLimit){
      inFlight.afterLoad=row.afterLoad
      if(row.preserveCameraOffset)inFlight.preserveCameraOffset=row.preserveCameraOffset
      return
    }
    navigationIntent.current++
    queuedLoad.current={...row,pageId:row.kind==='page'?row.id:row.pageId??parents.find(parent=>parent.kind==='page')?.id}
    if(preparingSource.current||preparingOverview.current||detailRunning.current){abort.current?.abort();void bridge.cancel().catch(error => { recordLocalError('desktop', error) })}
    void drainLoads()
  }
  const save=async(automatic=false)=>{
    if(automatic){if(hasPendingEdits(editor)||editor.interactionActive||editor.state.busy)return}
    else if(!commitPendingEdits(editor)||editor.interactionActive)throw Error('请先完成当前输入或画布操作。')
    const original=baseline.current,current=editor.authoredDocument,row=activeRef.current
    if(!row||!original||current===original)return
    const editedKeys=row.kind==='page'
      ?itemsForSnapshot.current.filter(item=>item.pageId===row.id).map(item=>`${item.pageId}:${item.id}`)
      :row.pageId?[`${row.pageId}:${row.id}`]:[]
    if(statusRef.current?.format==='json') {
      const base=request()
      const next=admitted(await bridge.commitCanvas({...base,key:row.key,json:jsonCanvasEdit(original,current,reboundJsonId.current)}))
      if(next.owner.documentId!==base.owner.documentId || next.owner.sessionEpoch!==base.owner.sessionEpoch ||
          next.revision!==base.expectedRevision+1 || !validSourceObjectKey(next.key))throw Error('保存回执缺少有效的源对象位置；当前画布已保留，请刷新源文件状态后重选。')
      updateStatus(next,editedKeys.length?editedKeys:undefined);const rebound={...row,key:next.key};activeRef.current=rebound;setActive(rebound)
      baseline.current=current
      if(!automatic&&(editor.authoredDocument!==current||hasPendingEdits(editor)))throw Error('编辑仍在进行，自动保存完成后可切换。')
      return
    }
    const subtree=sourceSubtreeEdits(original,current,row.id,row.kind==='page'&&pageRangeRef.current!==null,initialNodeMetadataRef.current)
    const properties=subtree?undefined:sourceSceneEdits(original,current)
    const json=JSON.stringify(subtree??properties)
    if(utf8ByteLength(json)>2*1024**2)throw Error('本次修改超过 2 MiB，请减少同时修改的图层。')
    if(subtree||(properties&&Object.keys(properties).length)){
      const next=admitted(await bridge.sceneCommit({...request(),key:row.key,json}))
      // Native returns the root resolved in the newly built index. A missing
      // receipt must not bind an old ordinal to the new source revision.
      if(!validSourceObjectKey(next.key))throw Error('保存回执缺少有效的源对象位置；当前画布已保留，请刷新源文件状态后重选。')
      const range = next.pageRange
      if (range) {
        if (!Number.isSafeInteger(range.offset) || !Number.isSafeInteger(range.end) || !Number.isSafeInteger(range.totalRoots)
          || range.offset < 0 || range.end < range.offset || range.totalRoots < range.end
          || range.nextOffset !== (range.end < range.totalRoots ? range.end : null)) throw Error('无效的源页面窗口回执')
        updatePageRange(range)
      }
      updateStatus(next,editedKeys.length?editedKeys:undefined)
      const rebound:CanvasSelection={...row,key:next.key,...(range&&range.totalRoots===0?{sceneOffset:0,sceneLimit:undefined,previousRanges:undefined}:{})}
      activeRef.current=rebound;setActive(rebound)
    }
    baseline.current=current
    if(!automatic&&(editor.authoredDocument!==current||hasPendingEdits(editor)))throw Error('编辑仍在进行，自动保存完成后可切换。')
    if(!automatic)setNotice('修改已自动保存到独立工作副本，原文件不变。')
  }
  const fit=()=>{
    const doc=editor.state.doc,host=canvas.current,page=doc.pages.find(p=>p.id===editor.state.page)
    const entries=page?.children.map(id=>doc.nodes[id]).filter(Boolean).map(n=>bounds(boxPoints({x:0,y:0,width:n.width,height:n.height}).map(p=>apply(n.transform,p))))||[]
    if(!host||!entries.length)return
    const box=unionBounds(entries),zoom=Math.max(.001,Math.min(2,(host.clientWidth-96)/Math.max(1,box.width),(host.clientHeight-96)/Math.max(1,box.height)))
    editor.set({view:{x:(host.clientWidth-box.width*zoom)/2-box.x*zoom,y:(host.clientHeight-box.height*zoom)/2-box.y*zoom,zoom}})
  }
  const load=async(row:CanvasSelection)=>{
    const intent=navigationIntent.current
    const selectedSource=statusRef.current
    const selectedPage=activeRef.current
    await save()
    if(queuedLoad.current||navigationIntent.current!==intent)return
    if(!sameSource(selectedSource,statusRef.current)||row.catalogueMaterial&&!sameSource(catalogueStatus.current,statusRef.current)){
      const current=statusRef.current,rebound=activeRef.current
      if((row.catalogueMaterial||nativeSnapshotRef.current)&&current&&selectedSource&&current.owner.documentId===selectedSource.owner.documentId&&current.owner.sessionEpoch===selectedSource.owner.sessionEpoch){
        const items:SourceCanvasItem[]=[]
        for(;;){const page=admitted(await bridge.canvasLayout({...request(),offset:items.length,limit:200}));items.push(...page.items);if(!page.hasMore)break}
        const item=items.find(item=>item.id===row.id&&(!row.pageId||item.pageId===row.pageId))
        if(!item)throw Error('该素材已不在当前源文件中')
        itemsForSnapshot.current=items;catalogueStatus.current=current;setCatalogue(items);row={...row,key:item.key}
      }
      // Property-only or structural page-window saves return an updated key and
      // range receipt. Rebind the active page before resolving the target range.
      else if((row.sceneOffset!==undefined||row.pageDirection!==undefined)&&row.kind==='page'&&selectedPage?.key===row.key&&selectedPage.id===row.id&&rebound?.id===row.id&&selectedSource&&current&&selectedSource.owner.documentId===current.owner.documentId&&selectedSource.owner.sessionEpoch===current.owner.sessionEpoch)
        row={...row,key:rebound.key}
      else throw Error('修改已保存，源对象位置已更新。请从刷新后的列表重新选择页面或对象。')
    }
    if(row.pageDirection){
      const liveRange=pageRangeRef.current
      const currentRow=activeRef.current
      const history=currentRow?.previousRanges??row.previousRanges??[]
      if(row.pageDirection==='next'){
        if(!liveRange||liveRange.nextOffset===null){
          setNotice('当前已是最后一部分。')
          return
        }
        const previousRanges=liveRange.end>liveRange.offset
          ?[...history,{offset:liveRange.offset,limit:liveRange.end-liveRange.offset}]
          :history
        row={
          ...row,
          key:currentRow?.id===row.id?currentRow.key:row.key,
          sceneOffset:liveRange.nextOffset,
          sceneLimit:currentRow?.sceneLimit,
          previousRanges:previousRanges.length?previousRanges:undefined,
          pageDirection:undefined,
        }
      }else{
        if(!history.length&&(!liveRange||liveRange.offset===0))return
        const target=history.at(-1)??{offset:0,limit:undefined}
        const totalRoots=liveRange?.totalRoots
        const clampedOffset=totalRoots===undefined
          ?target.offset
          :totalRoots===0
            ?0
            :Math.max(0,Math.min(target.offset,totalRoots-1))
        const clampedLimit=target.limit!==undefined&&totalRoots!==undefined&&totalRoots>0
          ?Math.max(1,Math.min(target.limit,totalRoots-clampedOffset))
          :target.limit
        const nextHistory=history.slice(0,-1)
        row={
          ...row,
          key:currentRow?.id===row.id?currentRow.key:row.key,
          sceneOffset:clampedOffset,
          sceneLimit:totalRoots===0?undefined:clampedLimit,
          previousRanges:nextHistory.length?nextHistory:undefined,
          pageDirection:undefined,
        }
      }
    }
    const previous=editor.authoredDocument
    const previousRow=activeRef.current
    const owner=request();setNotice(`正在准备 ${row.name}…`);preparingSource.current=true;loadingRowRef.current=row
    let nativeLoaded=false
    try {
    for (;;) {
    const [result]=await Promise.all([
      bridge.scene({...owner,...sceneRequest(row)}).then(admitted),
      row.preserveCameraOffset||loadingRowRef.current?.preserveCameraOffset?initializePicking():Promise.resolve(),
    ])
    nativeLoaded=true
    if(!alive.current)return
    if(queuedLoad.current||navigationIntent.current!==intent)throw new DOMException('源对象请求已过期','AbortError')
    const controller=new AbortController();abort.current=controller
    const current=()=>alive.current&&navigationIntent.current===intent&&!queuedLoad.current&&statusRef.current?.owner===owner.owner&&statusRef.current.revision===owner.expectedRevision
    let prepared:ReturnType<typeof prepareDocumentJson>
    const sourceJson=nativeDesignJson(result.json)
    try {
      prepared=documentPreparationRuntime()?await prepareDocumentJsonInWorker(sourceJson,{documentId:owner.owner.documentId,version:owner.expectedRevision,generation:editor.sessionGeneration,session:owner.owner.sessionEpoch},controller.signal,current):prepareDocumentJson(sourceJson)
    } catch (error) {
      const range=result.pageRange, count=range?range.end-range.offset:0
      // Authored source bytes can fit while resolved component children do
      // not. Retry only an actual admission failure, using fewer whole source
      // roots at the same offset. Every retry goes through the original native
      // and WASM gates; cancellation/stale ownership never permits a retry.
      if (row.kind!=='page'||!range||count<=1||controller.signal.aborted||!current()||
          !isDocumentCapacityError(error)) throw error
      row={...row,sceneLimit:Math.floor(count/2)}
      setNotice(`${row.name}：正在按当前内存分段准备页面…`)
      continue
    }
    if(!current()||editor.authoredDocument!==previous||hasPendingEdits(editor)||editor.interactionActive)throw Error('页面准备期间产生了新修改；当前画布已保留。')
    const cameraOffset=loadingRowRef.current?.preserveCameraOffset??row.preserveCameraOffset
    const latestAfterLoad=loadingRowRef.current?.afterLoad??row.afterLoad
    const previousView=cameraOffset?editor.flushPendingView():undefined
    editor.setMutationRestriction(undefined)
    if(!editor.load(prepared,Boolean(cameraOffset))){
      if(overview)editor.setMutationRestriction('双击画板即可直接编辑原始图层。')
      throw Error(editor.state.message||'页面未能进入画布')
    }
    if(cameraOffset&&previousView){
      editor.set({
        view:{
          x:previousView.x+cameraOffset.x*previousView.zoom,
          y:previousView.y+cameraOffset.y*previousView.zoom,
          zoom:previousView.zoom,
        },
      })
    }
    setOverview(false)
    const {afterLoad:_ignoredAfterLoad,preserveCameraOffset:_ignoredCameraOffset,pageDirection:_dir,...loaded}=row
    editor.setPasteRootContainer(loaded.kind!=='page'?loaded.id:undefined)
    baseline.current=editor.authoredDocument
    reboundJsonId.current=undefined
    const loadedMetadata=editor.authoredDocument.designSystem?.sketchContainers?.nodeMetadata
    initialNodeMetadataRef.current=loadedMetadata&&typeof loadedMetadata==='object'&&!Array.isArray(loadedMetadata)
      ?structuredClone(loadedMetadata as Record<string,{bindings?:Record<string,string>;styleRefs?:Record<string,string>;[key:string]:unknown}>)
      :undefined
    activeRef.current=loaded;setActive(loaded);setViewTab('source')
    updatePageRange(result.pageRange??null)
    const range=result.pageRange,partial=range&&(range.offset>0||range.end<range.totalRoots)
    setWarnings(result.warnings);setStageRejection(current=>({...current,edit:undefined}));setFailureStage(stage=>stage==='edit'?undefined:stage);setNotice(partial?`${row.name}：已载入第 ${range.offset+1}–${range.end} 个画板 / 对象，共 ${range.totalRoots} 个。可切换上一部分 / 下一部分；完整导出包含全部内容。`:`${row.kind==='page'?'完整页面':'当前画板 / 对象'}已载入：${result.nodes.toLocaleString()} 个场景节点。`)
    if(!cameraOffset)requestAnimationFrame(fit)
    latestAfterLoad?.(row.id)
    break
    }
    } catch(error) {
      preparingSource.current=false
      const failed=error instanceof Error?error.message:String(error)
      if(!/取消|cancel|abort/i.test(failed))failureStageRef.current='edit'
      // Native preparation stages its source baseline before the WASM/UI gate.
      // A failed admission must leave the displayed canvas saveable as well.
      if(nativeLoaded&&previousRow&&alive.current&&statusRef.current?.owner===owner.owner&&statusRef.current.revision===owner.expectedRevision){
        const liveRange=pageRangeRef.current
        const prevOffset=previousRow.sceneOffset??0
        if(previousRow.kind==='page'&&liveRange&&liveRange.totalRoots===0){
          try{admitted(await bridge.scene({...owner,key:previousRow.key}))}
          catch(restoreError){throw Error(`${failed}；原画布仍保留，但保存基线恢复失败，请重新载入原页面：${restoreError instanceof Error?restoreError.message:String(restoreError)}`)}
        }else if(previousRow.kind==='page'&&liveRange&&prevOffset>=liveRange.totalRoots){
          throw Error(`${failed}；当前分段已清空，请切换到其他分段或重新载入页面。`)
        }else{
          try{
            const restored=admitted(await bridge.scene({...owner,...sceneRequest(previousRow)}))
            // Reprojection after a failed switch issues a fresh native ID.
            // Keep the user's Editor and undo stack, and bind subsequent
            // writes to the restored key in the same source revision only.
            const source=statusRef.current
            if(source?.format==='json'&&source.owner===owner.owner&&source.revision===owner.expectedRevision&&
                activeRef.current===previousRow&&restored.key===previousRow.key&&
                'workingDocumentId' in restored&&typeof restored.workingDocumentId==='string')
              reboundJsonId.current=restored.workingDocumentId
          }
          catch(restoreError){throw Error(`${failed}；原画布仍保留，但保存基线恢复失败，请重新载入原页面：${restoreError instanceof Error?restoreError.message:String(restoreError)}`)}
        }
      }
      throw error
    }finally{loadingRowRef.current=null;preparingSource.current=false;abort.current=null}
  }
  const enterOverview=async(forceFull=false,targetPage?:string)=>{
    await save()
    const owner=request(), current=statusRef.current
    const known=sameSource(current,catalogueStatus.current)
    const items:SourceCanvasItem[]=known?itemsForSnapshot.current:[]
    let catalogueBounds:SourceCanvasItem['placed']|undefined
    if(!known)for(;;){
      const batch=admitted(await bridge.canvasLayout({...owner,offset:items.length,limit:200}))
      items.push(...batch.items)
      catalogueBounds??=batch.bounds
      if(!batch.hasMore)break
    }
    if(!alive.current||!sameSource(current,statusRef.current))return
    itemsForSnapshot.current=items;catalogueStatus.current=current;setCatalogue(items)
    const edit=pendingMaterial.current;pendingMaterial.current=null
    if(edit){
      const target=items.find(row=>row.pageId===edit.pageId&&row.id===edit.id)
      if(target){requestLoad({...target,part:target.pageName,hasChildren:true,catalogueMaterial:true,afterLoad:edit.afterLoad,preserveCameraOffset:edit.preserveCameraOffset});return}
    }
    const returningFromEdit=!!activeRef.current
    const nextPage=targetPage!==undefined
      ? targetPage
      : (activeSourcePageRef.current && items.some(item=>item.pageId===activeSourcePageRef.current)
          ? activeSourcePageRef.current
          : (items[0]?.pageId ?? ''))
    const switchingPage=targetPage!==undefined && targetPage!==activeSourcePageRef.current
    if(nextPage!==sourcePage)setSourcePage(nextPage)
    setFocusedMaterial(undefined)
    if(returningFromEdit||switchingPage){
      setSelectedMaterialId(undefined);pageDetailIntent.current=undefined;declinedDemand.current=''
      requestDetail([])
      quick.focus(nextPage||undefined,undefined,false)
    }
    let provisional=openingRef.current
    const matchesCatalogue=(candidate:OpeningView|undefined)=>!!candidate&&candidate.owner.documentId===owner.owner.documentId&&
      candidate.owner.sessionEpoch===owner.owner.sessionEpoch&&candidate.items.length===items.length&&items.every((row,i)=>{
        const early=candidate.items[i],a=row.placed,b=early.placed
        return row.id===early.id && row.pageId===early.pageId && a.x===b.x && a.y===b.y && a.width===b.width && a.height===b.height
      })
    let canBrowse=matchesCatalogue(provisional)
    if(!canBrowse&&owner.expectedRevision>0){
      // Reopened edited sources and source-history undo/redo have no revision-0
      // opening preview. Build a catalogue-backed provisional so overview still
      // refines only the active page/viewport instead of forcing a full snapshot.
      const synthetic=catalogueOpening(owner.owner,items,catalogueBounds??provisional?.bounds??nativeSnapshotRef.current?.bounds)
      provisional=synthetic;openingRef.current=synthetic
      setRetainedOpening(synthetic);setEditedMaterials(new Set())
      canBrowse=true
    }
    if(provisional&&!canBrowse){setRetainedOpening(undefined);setEditedMaterials(new Set());openingRef.current=undefined;setOpeningGeneration(undefined);setShowOpening(false)}
    let snapshot=nativeSnapshotRef.current
    if(canBrowse&&!forceFull){
      // Default overview uses automatic page/viewport-scoped native refinement
      // (materialKeys <= 32) instead of blocking on an all-pages conversion.
      snapshot=null;nativeSnapshotRef.current=null;setNativeSnapshot(null);setShowOpening(true)
    } else if(!snapshot || snapshot.materialKeys || snapshot.owner.documentId!==owner.owner.documentId ||
        snapshot.owner.sessionEpoch!==owner.owner.sessionEpoch || snapshot.revision!==owner.expectedRevision){
      preparingOverview.current=true
      try{snapshot=admitted(await bridge.canvasSnapshot({...owner,navigationPreview:!canBrowse && !renderExecutionPolicy.cpuOnly && !renderExecutionPolicy.hdrCompositing}))}
      catch(error){failureStageRef.current='refine';throw error}
      finally{preparingOverview.current=false}
      if(queuedLoad.current||!alive.current||!sameSource(current,statusRef.current))return
      if(items.length!==snapshot.roots){failureStageRef.current='refine';throw Error('画布目录与源内容不一致')}
      nativeSnapshotRef.current=snapshot;setNativeSnapshot(snapshot)
      setStageRejection(current=>({...current,refine:undefined}));setFailureStage(stage=>stage==='refine'?undefined:stage)
    }
    const keepView=canBrowse && !returningFromEdit && !switchingPage?editor.effectiveView():undefined
    editor.setMutationRestriction(undefined)
    if(activeRef.current && !editor.load(blank(),true))throw Error('画布未能准备完成')
    editor.setMutationRestriction('双击画板即可直接编辑原始图层。')
    editor.set({selection:[],...(keepView?{view:keepView}:{})})
    baseline.current=null;initialNodeMetadataRef.current=undefined;editor.setPasteRootContainer(undefined);activeRef.current=null;setActive(null);updatePageRange(null);setOverview(true);setViewTab('source')
    setNativeRenderStatus(snapshot?{phase:'loading',done:0,total:0}:undefined);setWarnings(snapshot?.warnings??[])
    const pageItems=nextPage?items.filter(item=>item.pageId===nextPage):items
    setNotice(`共 ${pageItems.length} 个画板。可切换页面、缩放查看细节，或双击画板进入编辑。`)
    const fitBox=pageItems.length?unionBounds(pageItems.map(item=>item.placed)):(snapshot?.bounds??provisional?.bounds)
    if(!keepView && fitBox)requestAnimationFrame(()=>{const host=canvas.current;if(host)editor.set({view:fitBounds(fitBox,{width:host.clientWidth,height:host.clientHeight})})})
  }
  useEffect(()=>{
    // Automatically refine visible artboards on the active page by default as
    // soon as the opening catalogue and source status are ready.
    if(!overview || !opening || !status || busy || active || error)return
    if(nativeSnapshotRef.current || detailIndices.length || declinedDemand.current || !itemsForSnapshot.current.length)return
    const host=canvas.current
    const pageId=activeSourcePage || undefined
    if(host && host.clientWidth > 0 && host.clientHeight > 0){
      if(fittedOpening.current !== opening.owner.documentId)return
      const needed=visibleMaterialDetail(opening,editor.effectiveView(),host.clientWidth,host.clientHeight,window.devicePixelRatio||1,pageId,focusedMaterial)
      if(needed.length)requestDetail(needed,false,true)
      return
    }
    const pageIndices=itemsForSnapshot.current.flatMap((row,i)=>(!pageId||row.pageId===pageId)?[i]:[]).slice(0,32)
    if(pageIndices.length)requestDetail(pageIndices,false,true)
  },[overview,opening,status,busy,active,error,detailIndices.length,activeSourcePage,focusedMaterial,editor,requestDetail])
  useEffect(()=>{
    if(!overview || !opening || !status || busy || active || !itemsForSnapshot.current.length)return
    if(nativeSnapshotRef.current && !nativeSnapshotRef.current.materialKeys)return
    const signature=detailIndices.join(','),generation=demandGeneration.current
    if(!signature)return
    if(declinedDemand.current===signature)return
    const items=itemsForSnapshot.current,snapshot=nativeSnapshotRef.current
    const current=snapshot && snapshot.token===lastMaterialToken.current && snapshot.owner.documentId===status.owner.documentId &&
      snapshot.owner.sessionEpoch===status.owner.sessionEpoch && snapshot.revision===status.revision ? snapshot : undefined
    const wanted=materialScope(items,detailIndices,undefined)
    if(!wanted.length)return
    if(!current?.viewportSubset&&includesMaterials(current?.materialKeys,wanted)){
      if(nativePresentedToken.current===current?.token)setShowOpening(false)
      return
    }
    const view=editor.effectiveView(),host=canvas.current
    const viewport=viewportDemand.current&&host?{x:-view.x/view.zoom,y:-view.y/view.zoom,width:host.clientWidth/view.zoom,height:host.clientHeight/view.zoom}:undefined
    const previous=nativePresentedToken.current===current?.token?current?.materialKeys:undefined
    const keys=materialScope(items,detailIndices,previous,viewport)
    const navigationWindow=viewport&&focusedMaterial===undefined?visibleMaterialWindow(items,detailIndices,viewport):undefined
    const selected=status
    const focal=viewport&&focusedMaterial===undefined?firstVisibleMaterialKeys(items,detailIndices,viewport,current?.materialKeys,zoomAnchor.current):undefined
    void run(async()=>{
      detailRunning.current=true
      try{
        // Publishing a replacement revokes the displayed snapshot. A single
        // sampled neighbour on a reversing gesture must not discard all of
        // its native tiles. Recheck the actual camera before asking the host.
        const held=current && !current.viewportSubset && nativePresentedToken.current===current.token ? current.materialKeys : undefined
        const knownScope=rememberedMaterialScope({revision:selected.revision, keys, remembered:publishedScopes.current})
        if(!knownScope && current && host && deferOverlappingMaterialScope({
          viewportDriven:!!viewport && focusedMaterial===undefined,
          held, wanted,
        })){
          const now=performance.now(),last=reviewedScope.current
          if(last?.token!==current.token || now-last.at>=2*SOURCE_DETAIL_SAMPLE_MS){
            reviewedScope.current={token:current.token,at:now}
            await new Promise<void>(resolve=>setTimeout(resolve,SOURCE_DETAIL_SAMPLE_MS))
          }
          if(!alive.current || activeRef.current || queuedLoad.current || !sameSource(selected,statusRef.current) ||
              demandGeneration.current!==generation || nativeSnapshotRef.current!==current || !viewportDemand.current)return
          const live=openingRef.current
          if(live){
            const needed=visibleMaterialDetail(live,editor.effectiveView(),host.clientWidth,host.clientHeight,
              window.devicePixelRatio||1,activeSourcePageRef.current||undefined,undefined)
            if(needed.join(',')!==signature){requestDetail(needed,false,true);return}
          }
        }
        let activeKeys=keys
        preparingKeys.current=activeKeys
        if(focal){
          const first=await bridge.canvasSnapshot({owner:selected.owner,expectedRevision:selected.revision,materialKeys:focal}).catch(()=>undefined)
          if(!alive.current||activeRef.current||!sameSource(selected,statusRef.current))return
          if(first?.status==='ok'){
            lastMaterialToken.current=first.token
            if(first.materialKeys?.join(',')!==focal.join(',')||first.roots!==focal.length)throw Error('素材精修范围不匹配')
            if(demandGeneration.current!==generation)return
            const subset={...first,viewportSubset:true}
            nativeSnapshotRef.current=subset;setNativeSnapshot(subset)
          }else if(demandGeneration.current!==generation||queuedLoad.current)return
        }
        let reply=await bridge.canvasSnapshot({owner:selected.owner,expectedRevision:selected.revision,materialKeys:activeKeys,...(navigationWindow?{navigationWindow}:{})})
        while(reply.status!=='ok'&&reply.status!=='cancelled'&&activeKeys.length>1&&sourceErrorKind(reply.message)==='capacity'){
          if(!alive.current||activeRef.current||queuedLoad.current||!sameSource(selected,statusRef.current)||demandGeneration.current!==generation)return
          const targetCount=Math.max(1,Math.floor(activeKeys.length/2))
          const preferred=new Set<string>()
          if(focal)for(const k of focal){if(preferred.size<targetCount&&activeKeys.includes(k))preferred.add(k)}
          for(const k of wanted){if(preferred.size<targetCount&&activeKeys.includes(k))preferred.add(k)}
          for(const k of activeKeys){if(preferred.size<targetCount)preferred.add(k)}
          activeKeys=activeKeys.filter(k=>preferred.has(k))
          preparingKeys.current=activeKeys
          reply=await bridge.canvasSnapshot({owner:selected.owner,expectedRevision:selected.revision,materialKeys:activeKeys})
        }
        const frame=admitted(reply)
        if(!alive.current || activeRef.current || !sameSource(selected,statusRef.current))return
        // A successful host publication revokes the previous token even if
        // the viewport changed while native preparation was running.
        lastMaterialToken.current=frame.token
        const latestWanted=requestedIndices.current.map(i=>itemsForSnapshot.current[i]?.key)
        if(demandGeneration.current!==generation && (activeKeys.length===keys.length&&(!latestWanted.length||!includesMaterials(activeKeys,latestWanted))))return
        if(frame.materialKeys?.join(',')!==activeKeys.join(',') || frame.roots!==activeKeys.length)throw Error('素材精修范围不匹配')
        if(activeKeys.length<keys.length)declinedDemand.current=signature
        rememberPublishedScope(publishedScopes.current, frame.revision, activeKeys)
        nativeSnapshotRef.current=frame;setNativeSnapshot(frame);setWarnings(frame.warnings)
        setStageRejection(current=>({...current,refine:undefined}));setFailureStage(stage=>stage==='refine'?undefined:stage)
        setNativeRenderStatus({phase:'refining',done:0,total:frame.roots})
      }catch(error){
        if(demandGeneration.current!==generation || queuedLoad.current)return
        if(pageDetailIntent.current===signature)pageDetailIntent.current=undefined
        declinedDemand.current=signature;failureStageRef.current='refine';throw error
      }finally{detailRunning.current=false;preparingKeys.current=[]}
    })
  },[overview,opening?.owner.documentId,status,busy,active,detailIndices,bridge])
  useEffect(()=>{
    if(overview && !busy && !active && status && !opening && !nativeSnapshotRef.current && !error)
      void run(()=>enterOverview(true),true)
  },[overview,busy,active,status,opening,error])
  const openSelectedFile=async(file?:File)=>{
    try{return await (file?bridge.openFile(file):bridge.open())}
    catch(error){openingRef.current=undefined;setOpeningGeneration(undefined);setShowOpening(false);throw error}
  }
  const openInitialCanvas=async()=>{
    if(statusRef.current?.format==='sketch'&&typeof bridge.canvasSnapshot==='function'){await enterOverview();return}
    const top=admitted(await bridge.children({...request(),limit:100,canvasOnly:true})).items
    let row=top.find(row=>row.kind==='page')||top.find(row=>!['document','rect','style'].includes(row.kind))
    // Enter one board quickly, while leaving the complete page list visible.
    // Selecting a page uses budgeted consecutive ranges with explicit paging.
    if(row?.kind==='page'&&row.hasChildren){
      const page=row,children=admitted(await bridge.children({...request(),key:page.key,limit:100,canvasOnly:true})).items
      const board=children.find(row=>['artboard','symbolMaster','frame','group'].includes(row.kind))
      if(board)row={...board,pageId:page.id} as CanvasSelection
    }
    if(row){await load(row);setViewTab('source')}
    else {
      setNotice('此文件没有可显示的页面或画板。')
      onOpeningStatus('failed')
    }
  }
  const ensureStatus=async()=>{
    if(statusRef.current)return statusRef.current
    if(admittedOpen.current){updateStatus(admittedOpen.current);return statusRef.current}
    if(!bridge.status)return null
    try{
      const result=await bridge.status()
      if(!alive.current||result.status!=='ok'||statusRef.current)return statusRef.current
      admittedOpen.current=result;openOutcome.current='ok';updateStatus(result);return result
    }catch{return null}
  }
  useEffect(()=>{
    alive.current=true
    if(!started.current){started.current=true;openOutcome.current='pending';void run(async()=>{
      try{
        const result=initialResult ?? await openSelectedFile(initialFile)
        if(result.status==='cancelled'){pendingMaterial.current=null;openOutcome.current='cancelled';openingRef.current=undefined;setOpeningGeneration(undefined);setShowOpening(false);if(alive.current)onExit();return}
        const next=admitted(result);admittedOpen.current=next;openOutcome.current='ok'
        if(!alive.current){
          if(!sessionClosed.current&&typeof bridge.close==='function'){sessionClosed.current=true;void bridge.close({owner:next.owner,expectedRevision:next.revision}).catch(error=>{recordLocalError('desktop',error)})}
          return
        }
        sessionClosed.current=false
        updateStatus(next)
        if(next.saveWarning)setNotice(next.saveWarning)
        await openInitialCanvas()
      }catch(error){
        pendingMaterial.current=null;openOutcome.current='error'
        if(!statusRef.current){openingRef.current=undefined;setOpeningGeneration(undefined);setShowOpening(false)}
        throw error
      }
      finally{openingSource.current=false}
    },true)}
    return()=>{
      alive.current=false
      // Closing/unmounting the workspace (including ErrorBoundary teardown) must
      // release the host session and source watcher. Cancel an in-flight open or
      // close the admitted session exactly once; normal leave already closed it.
      if(!sessionClosed.current){
        const owned=statusRef.current ?? admittedOpen.current
        if(owned&&typeof bridge.close==='function'){
          sessionClosed.current=true
          void bridge.close({owner:owned.owner,expectedRevision:owned.revision}).catch(error=>{recordLocalError('desktop',error)})
        }else if(!owned&&openOutcome.current==='pending'&&typeof bridge.cancel==='function'){
          void bridge.cancel().catch(()=>{})
        }
      }
      queueMicrotask(()=>{if(!alive.current){closeAfterRead.current?.(false);queuedLoad.current=null;abort.current?.abort();editor.dispose()}})
    }
  },[])
  useEffect(()=>{
    if(status||busy)return
    let cancel=false
    const recover=async()=>{
      if(admittedOpen.current&&!statusRef.current){updateStatus(admittedOpen.current);setNotice(current=>current===PREPARING_NOTICE?'':current);return}
      if(openOutcome.current!=='error'||!bridge.status||rebindTried.current)return
      rebindTried.current=true
      try{
        const result=await bridge.status()
        if(cancel||!alive.current||statusRef.current||result.status!=='ok')return
        admittedOpen.current=result;openOutcome.current='ok';updateStatus(result)
        setNotice(current=>current===PREPARING_NOTICE?'':current)
        if(!openingRef.current&&result.format==='sketch')setOpeningGeneration(++openingSerial.current)
      }catch{/* A missing status probe leaves the visible error in place. */}
    }
    void recover()
    return()=>{cancel=true}
  },[status,busy,bridge])
  useEffect(()=>{
    // The host admits one source operation at a time. Auto-entry, save and
    // history own that lane; sidebar refresh starts after their receipt.
    if(!status||busy||nativeSnapshot||opening||(status.format==='sketch'&&typeof bridge.canvasSnapshot==='function'))return
    let current=true
    const listedSource=status
    setRows([])
    void bridge.children({...request(),key:parents.at(-1)?.key,offset,limit:100,canvasOnly:true,...(filter?{query:filter}:{})}).then(result=>{if(current&&alive.current&&sameSource(listedSource,statusRef.current)){const value=admitted(result);setRows(value.items);setTotal(value.total);setStageRejection(map=>({...map,directory:undefined}))}}).catch(error=>{if(current&&alive.current){const message=error instanceof Error?error.message:String(error);failureStageRef.current='directory';setFailureStage('directory');setError(message);setStageRejection(map=>({...map,directory:message}))}})
    return()=>{current=false}
  },[status,parents,offset,filter,busy,nativeSnapshot,opening?.owner.documentId])
  useEffect(()=>{const timer=setTimeout(()=>{setFilter(query.trim());setOffset(0)},180);return()=>clearTimeout(timer)},[query])
  useEffect(()=>{
    const editing=()=>hasPendingEdits(editor)||editor.interactionActive||editor.state.busy
    const buffer=new BufferedAutosave(async()=>{
      if(!alive.current||busyRef.current||editing()||editor.authoredDocument===baseline.current)return
      const snapshot=editor.authoredDocument
      const writing=run(async()=>{
        try{await save(true);rejectedAutosave.current=undefined}
        catch(error){rejectedAutosave.current=snapshot;throw error}
      })
      autosave.current=writing
      try{await writing}finally{if(autosave.current===writing)autosave.current=undefined}
    },value=>{if(alive.current)setError(value instanceof Error?value.message:String(value))},()=>!editing())
    const schedule=()=>{
      if(!alive.current||!activeRef.current||busyRef.current)return
      if(rejectedAutosave.current&&editor.authoredDocument===rejectedAutosave.current)return
      if(rejectedAutosave.current){
        // A corrected edit or undo owns a new attempt without requiring a
        // manual Save action; dismissing the error alone never retries.
        rejectedAutosave.current=undefined
        if(error)setError('')
      }
      if(error)return
      if(editor.authoredDocument!==baseline.current)buffer.schedule()
    }
    let wasEditing=editing()
    const activity=()=>{
      const current=editing()
      if(wasEditing&&!current)schedule()
      wasEditing=current
    }
    const off=editor.subscribeEdits(schedule),offActivity=editor.subscribe(activity),offDrafts=subscribePendingEdits(editor,activity)
    schedule()
    return()=>{buffer.cancel();off();offActivity();offDrafts()}
  },[editor,bridge,active,busy,error])
  const suspendingParentEdit=useRef(false)
  useEffect(()=>{const release=registerPendingEdit(parentEditor,{dirty:()=>!suspendingParentEdit.current,commit:()=>false});pendingEditsChanged(parentEditor);return release},[parentEditor])
  const saveSource = () => afterAutosave(save, true)
  const leave=()=>afterAutosave(async()=>{await save();if(statusRef.current){admitted(await bridge.close(request()));sessionClosed.current=true}setSourceChanged(false);onExit()},true)
  const exportFile=()=>afterAutosave(async()=>{await save();const result=await bridge.export(request());if(result.status==='cancelled')return;const next=admitted(result);updateStatus(next);setNotice(`完整文件已导出：${next.displayName}`)})
  useEffect(()=>{
    const desktop=desktopBridge()
    const off=desktop?.onCommand(command=>{
      if(busyRef.current)return
      if(command==='save')void saveSource()
      else if(command==='saveAs')void exportFile()
      else{const action=resolveDesktopEditorCommand(command);if(action)void dispatchEditorCommand(editor,action)}
    })
    const key=(event:KeyboardEvent)=>{if(event.defaultPrevented||event.isComposing||event.repeat||!(event.metaKey||event.ctrlKey)||event.key.toLowerCase()!=='s')return;event.preventDefault();if(event.shiftKey)void exportFile();else void saveSource()}
    window.addEventListener('keydown',key)
    const close=desktop?.onCloseRequested(async ({requestId,intent})=>{
      // A preview can be ready before the source reader releases its slot.
      // Wait only for read-only work, never for an arbitrary edit or export.
      const rejectClose=()=>desktop.respondToClose({requestId,allow:false}).catch(()=>{
        if(alive.current)setError('未能确认关闭请求，当前工作区已保留。')
      })
      if(intent==='tab'){
        await rejectClose()
        void leave()
        return
      }
      if(busyRef.current && !activeRef.current && (openingSource.current || preparingOverview.current || detailRunning.current)){
        const ready=await new Promise<boolean>(resolve=>{
          closeAfterRead.current?.(false)
          const finish=(ok:boolean)=>{
            clearTimeout(timer)
            if(closeAfterRead.current===finish)closeAfterRead.current=null
            resolve(ok)
          }
          // Deny before the desktop host's 20-second unresponsive fallback.
          const timer=setTimeout(()=>finish(false),15_000)
          closeAfterRead.current=finish
          if(preparingOverview.current || detailRunning.current){
            abort.current?.abort()
            void bridge.cancel().catch(error => { recordLocalError('desktop', error) })
          }
        })
        if(!ready || !alive.current || queuedLoad.current){await rejectClose();return}
      }
      let handedOff=false,prepared=false
      await afterAutosave(async()=>{
        void desktop.acknowledgeClose?.({requestId,state:'saving'}).catch(error => { recordLocalError('desktop', error) })
        await save()
        if(onPrepareWindowClose){
          suspendingParentEdit.current=true;pendingEditsChanged(parentEditor)
          let approved=false
          try{approved=await onPrepareWindowClose(requestId)}
          finally{if(!approved){suspendingParentEdit.current=false;pendingEditsChanged(parentEditor)}}
          if(!approved){handedOff=true;return}
        }
        prepared=true
        // Wait for the host close handshake (including native Sketch session
        // discard confirmation) before destroying the backend session or
        // unmounting the workbench.
        const closed=await onWindowClose(requestId)
        handedOff=true
        if(closed===false){
          if(prepared&&suspendingParentEdit.current){suspendingParentEdit.current=false;pendingEditsChanged(parentEditor)}
          return
        }
        if(statusRef.current){admitted(await bridge.close(request()));sessionClosed.current=true}
        flushSync(onExit)
      },true)
      if(!handedOff)await rejectClose()
    })
    return()=>{off?.();close?.();window.removeEventListener('keydown',key)}
  },[editor,parentEditor,bridge,onExit,onWindowClose,onPrepareWindowClose])
  const history=(kind:'undo'|'redo')=>afterAutosave(async()=>{
    await save();requireCleanCanvas()
    const next=admitted(await bridge[kind](request()))
    requireCleanCanvas();updateStatus(next)
    if(nativeSnapshotRef.current || (next.format==='sketch' && typeof bridge.canvasSnapshot==='function')){
      // Keep activeRef until enterOverview reloads blank so an undone source
      // board cannot remain visible in overview. Invalidate even when the
      // overview fails or returns early so no stale baseline/ordinal survives.
      setOverview(false)
      let failure:unknown,failed=false
      try{await enterOverview()}catch(error){failed=true;failure=error}
      invalidateCanvas(failed)
      if(failed)throw failure
    }else invalidateCanvas()
  },true)
  const openFile=(file:File)=>afterAutosave(async()=>{
    await save()
    if(statusRef.current){admitted(await bridge.close(request()));sessionClosed.current=true}
    if(!/\.(json|sketch)$/i.test(file.name)){flushSync(()=>onExit(file));return}
    admittedOpen.current=null;openOutcome.current='pending';rebindTried.current=false;sessionClosed.current=false;setSourceChanged(false)
    pendingPage.current=null
    baseline.current=null;initialNodeMetadataRef.current=undefined;editor.setPasteRootContainer(undefined);activeRef.current=null;setActive(null);updatePageRange(null);itemsForSnapshot.current=[]
    editor.setMutationRestriction(undefined);editor.load(blank(),true);editor.setMutationRestriction('正在准备源文件，暂时只能浏览。');editor.set({selection:[]})
    setRetainedOpening(undefined);setEditedMaterials(new Set());openingRef.current=undefined;statusRef.current=null;setStatus(null);setFailureStage(undefined);failureStageRef.current=undefined;setStageRejection({});reportedWindow.current=''
    nativeSnapshotRef.current=null;setNativeSnapshot(null);setCatalogue([]);setOverview(false);setSourcePage('')
    nativePresentedToken.current=undefined
    pageDetailIntent.current=undefined;setFocusedMaterial(undefined);setSelectedMaterialId(undefined);requestDetail([]);pendingMaterial.current=null;fittedOpening.current='';focusedOpeningPage.current='';exactView.current=undefined;setShowOpening(true);setOpeningGeneration(++openingSerial.current)
    let next:LargeDocumentStatus
    try{next=admitted(await openSelectedFile(file))}
    catch(error){
      pendingMaterial.current=null
      openOutcome.current='error'
      const bound=await ensureStatus()
      if(!bound){openingRef.current=undefined;setOpeningGeneration(undefined);setShowOpening(false);throw error}
      setError(error instanceof Error?error.message:String(error))
      setNotice(current=>current===PREPARING_NOTICE?'':current)
      if(!openingRef.current&&bound.format==='sketch')setOpeningGeneration(++openingSerial.current)
      return
    }
    if(!alive.current){admittedOpen.current=next;if(!sessionClosed.current&&typeof bridge.close==='function'){sessionClosed.current=true;void bridge.close({owner:next.owner,expectedRevision:next.revision}).catch(error=>{recordLocalError('desktop',error)})}return}
    sessionClosed.current=false
    baseline.current=null;initialNodeMetadataRef.current=undefined;editor.setPasteRootContainer(undefined);activeRef.current=null;setActive(null);updatePageRange(null);nativeSnapshotRef.current=null;setNativeSnapshot(null);setCatalogue([]);setOverview(false);admittedOpen.current=next;openOutcome.current='ok';updateStatus(next)
    if(next.saveWarning)setNotice(next.saveWarning)
    await openInitialCanvas()
  },true)
  const allPages=()=>{setParents([]);setOffset(0);setFilter('');setQuery('')}
  const openMaterial=(item:SourceCanvasItem,afterLoad?:(id:string)=>void,preserveCameraOffset?:Point)=>requestLoad({...item,part:item.pageName,hasChildren:true,catalogueMaterial:true,afterLoad,preserveCameraOffset})
  const stageReport=useMemo<SourceStageReport>(()=>{
    const images=opening?.images.size??0
    const previewTotal=opening?.items.length??0
    return {
      directory:stageRejection.directory
        ?{status:'rejected',detail:stageRejectionDetail('目录',stageRejection.directory)}
        :pages.length||materialRows.length
          ?{status:'ready',detail:`目录：${pages.length} 页 / ${materialRows.length} 个素材`}
          :{status:'idle',detail:'目录尚未读取'},
      preview:stageRejection.preview
        ?{status:'rejected',detail:stageRejectionDetail('预览',stageRejection.preview)}
        :opening
          ?{status:opening.finished&&previewTotal>0&&images===previewTotal?'ready':'partial',detail:`预览：${images}/${previewTotal} 张缩略图`}
          :{status:'idle',detail:'预览尚未开始'},
      refine:stageRejection.refine
        ?{status:'rejected',detail:stageRejectionDetail('画布精修',stageRejection.refine)}
        :nativeSnapshot
          ?{status:'ready',detail:`画布精修：已精修 ${nativeSnapshot.roots} 个画板`}
          :{status:'idle',detail:'画布精修尚未完成'},
      edit:stageRejection.edit
        ?{status:'rejected',detail:stageRejectionDetail('编辑',stageRejection.edit)}
        :active
          ?{status:'ready',detail:`编辑：已载入 ${active.name}`}
          :{status:'idle',detail:'编辑尚未开始'},
    }
  },[pages,materialRows.length,opening,nativeSnapshot,active,stageRejection])
  const pageBoxes=useMemo(()=>activeSourcePage?materialRows.filter(row=>row.pageId===activeSourcePage).map(row=>row.placed):undefined,[materialRows,activeSourcePage])
  const sourceFitBox=useMemo(()=>pageBoxes?.length?unionBounds(pageBoxes):opening?.bounds??nativeSnapshot?.bounds,[pageBoxes,opening?.bounds,nativeSnapshot?.bounds])
  useEffect(()=>{
    setEditorSourceFitBounds(editor,!active&&(overview||!!opening||!!nativeSnapshot)?sourceFitBox:undefined)
    return()=>setEditorSourceFitBounds(editor,undefined)
  },[editor,active,overview,opening,nativeSnapshot,sourceFitBox])
  const fitCanvas=(onlySelection=false)=>{
    void onlySelection
    const host=canvas.current
    if(!sourceFitBox||!host||host.clientWidth<=0||host.clientHeight<=0)return
    editor.set({view:fitBounds(sourceFitBox,{width:host.clientWidth,height:host.clientHeight})})
  }
  const navigate=(pageId:string,item?:SourceCanvasItem)=>{
    const host=canvas.current
    pendingPage.current=null
    navigationIntent.current++;pageDetailIntent.current=undefined;declinedDemand.current='';pendingMaterial.current=null;queuedLoad.current=null;setSourcePage(pageId)
    if(preparingSource.current){abort.current?.abort();void bridge.cancel().catch(error => { recordLocalError('desktop', error) })}
    const index=item?materialRows.indexOf(item):-1
    const earlyFocus=!statusRef.current&&index>=0?index:undefined
    setSelectedMaterialId(item?.id);setFocusedMaterial(earlyFocus)
    quick.focus(pageId||undefined,index>=0?index:undefined,!statusRef.current)
    const group=pageId?materialRows.filter(row=>row.pageId===pageId):materialRows
    const box=item?.placed??(group.length?unionBounds(group.map(row=>row.placed)):undefined)
    if(item)zoomAnchor.current={x:item.placed.x+item.placed.width/2,y:item.placed.y+item.placed.height/2}
    let nextView=editor.effectiveView()
    if(box&&host&&host.clientWidth>0&&host.clientHeight>0){
      nextView=fitBounds(box,{width:host.clientWidth,height:host.clientHeight})
      const exact=exactView.current
      if(opening&&(!exact||exact.zoom!==nextView.zoom||exact.x!==nextView.x||exact.y!==nextView.y))setShowOpening(true)
      editor.set({view:nextView})
    }
    if(earlyFocus!==undefined){requestDetail([earlyFocus],true)}
    else if(opening&&host&&host.clientWidth>0&&host.clientHeight>0){
      // Refine both the clicked artboard and any visible neighbours in the
      // same viewport so adjacent boards never stay on blurry thumbnails.
      requestDetail(visibleMaterialDetail(opening,nextView,host.clientWidth,host.clientHeight,window.devicePixelRatio||1,pageId||undefined,undefined),true,true)
    }else if(index>=0){requestDetail([index],true)}
    else if(itemsForSnapshot.current.length){
      const indices=itemsForSnapshot.current.flatMap((row,i)=>(!pageId||row.pageId===pageId)?[i]:[]).slice(0,32)
      requestDetail(indices,true,true)
    }else requestDetail([])
  }
  const selectPage=(pageId:string)=>{
    setQuery('')
    if(browsing){navigate(pageId);return}
    pendingPage.current=pageId
    if(busyRef.current)return
    const waiting=autosave.current
    if(waiting){void waiting.then(()=>{if(alive.current&&!busyRef.current&&pendingPage.current)flushPendingPage()});return}
    flushPendingPage()
  }
  const editMaterial=(row:SourceCanvasItem,afterLoad?:(id:string)=>void,preserveCameraOffset?:Point)=>{
    pendingPage.current=null
    const exact=itemsForSnapshot.current.find(item=>item.id===row.id&&item.pageId===row.pageId)
    if(exact&&statusRef.current){pendingMaterial.current=null;openMaterial(exact,afterLoad,preserveCameraOffset);return}
    if(pendingMaterial.current&&pendingMaterial.current.id===row.id&&pendingMaterial.current.pageId===row.pageId){
      pendingMaterial.current.afterLoad=afterLoad
      if(preserveCameraOffset)pendingMaterial.current.preserveCameraOffset=preserveCameraOffset
      return
    }
    const pending={id:row.id,pageId:row.pageId,afterLoad,preserveCameraOffset}
    pendingMaterial.current=pending
    setNotice(PREPARING_NOTICE)
    void (async()=>{
      if(!statusRef.current){
        // Initial admission consumes this intent after loading the real
        // catalogue. A preview can be clickable while that work is pending.
        if(openOutcome.current==='pending')return
        const bound=await ensureStatus()
        if(!alive.current||pendingMaterial.current!==pending)return
        if(!bound){pendingMaterial.current=null;setNotice('');setError('源文件尚未绑定，原始图层无法准备。');return}
      }
      const ready=itemsForSnapshot.current.find(item=>item.id===row.id&&item.pageId===row.pageId)
      if(ready&&statusRef.current){pendingMaterial.current=null;setNotice('');openMaterial(ready,pending.afterLoad,pending.preserveCameraOffset);return}
      await run(()=>enterOverview(),true)
    })()
  }
  const materialIndex=useMemo(()=>new SpatialIndex(materialRows.filter(row=>!activeSourcePage||row.pageId===activeSourcePage)
    .map(row=>({id:row.key,bounds:row.placed,row}))),[materialRows,activeSourcePage])
  const pickMaterial=useCallback((point:Point)=>materialIndex.query({...point,width:0,height:0}).at(-1)?.row,[materialIndex])
  const interactCanvasPoint=(point:Point,options:SourcePointInteraction={}):boolean=>{
    if(busyRef.current&&!preparingSource.current&&!detailRunning.current&&!preparingOverview.current)return false
    const item=pickMaterial(point)
    if(!item){
      setSelectedMaterialId(undefined)
      return false
    }
    setSelectedMaterialId(item.id)
    const offset={x:item.placed.x-item.source.x,y:item.placed.y-item.source.y}
    const localPoint={x:point.x-offset.x,y:point.y-offset.y}
    editMaterial(item,()=>{
      const {doc,page,tool,view}=editor.state
      const mode=interfacePreference.getSnapshot().uiMode
      const hitIndex=new SpatialIndex(scene(doc,page))
      const suppressSketchSection=(id:string|null)=>
        mode==='sketch'&&!!id&&doc.nodes[id]?.kind==='section'&&(!options.deep||
          (!!options.viewportSize&&sketchSectionCoversViewport(doc,id,editor.parentMap(doc),view,options.viewportSize)))
      if(options.doubleClick){
        if(!editor.state.selection.length){
          let firstHit=editor.selectionHit(localPoint,Boolean(options.deep),hitIndex,view.zoom)
          if(suppressSketchSection(firstHit))firstHit=null
          if(firstHit)editor.select([firstHit])
        }
        const result=editor.selectDeeper(localPoint,hitIndex,view.zoom)
        const id=result?.id
        const n=id?editor.state.doc.nodes[id]:null
        const followUp=doubleClickFollowUp(result,n,!!id&&editor.topSelection().includes(id),editor.state.doc)
        if(followUp==='instance')
          editor.notify('实例内容由主组件派生：右键“分离实例”后即可编辑子元素',{key:'instanceDetachHint'})
        else if(!result?.changed&&n?.instance&&n.children.length>0)editor.selectChildren()
        else if(followUp==='edit-text'&&id)options.onEditText?.(id)
        else if(followUp==='edit-vector')editor.set({tool:'vector',editingVertex:null,editingVertices:[]})
        return
      }
      if(!['select','multiselect','scale','vector','width','shape-builder'].includes(tool))return
      let hit=editor.selectionHit(localPoint,Boolean(options.deep||tool==='vector'),hitIndex,view.zoom)
      if(suppressSketchSection(hit))hit=null
      const intent=selectionPointerDown(editor.state.selection,hit,Boolean(options.additive||tool==='multiselect'),false)
      editor.select(intent.selection)
    },offset)
    return true
  }
  const openPreviewPoint=(point:Point)=>{
    const item=pickMaterial(point)
    if(item)editMaterial(item)
  }
  const chosenMaterial=materialRows.find(item=>item.id===selectedMaterialId && (!activeSourcePage||item.pageId===activeSourcePage))
  const prepareExport=(open:()=>void)=>{
    if(!active && (opening || overview)){
      if(!chosenMaterial){setError('请先在画布或左侧列表中点选要导出的素材。');return}
      editMaterial(chosenMaterial,id=>{editor.select([id]);open()})
      return
    }
    if(active && !editor.state.selection.length && editor.state.doc.nodes[active.id])editor.select([active.id])
    open()
  }
  const exportSelectedSketch=async():Promise<string|undefined>=>{
    const row=activeRef.current,source=statusRef.current
    if(!source||source.format!=='sketch'||!row||(busyRef.current&&!autosave.current))throw Error('请先打开要导出的 Sketch 图层')
    if(!commitPendingEdits(editor)||editor.interactionActive)throw Error('请先完成当前编辑')
    const ids=editor.topSelection(),doc=editor.authoredDocument,epoch=editor.sessionGeneration
    if(!ids.length)throw Error('请选择要导出的图层或画板')
    const pageId=row.kind==='page'?row.id:row.pageId
    if(!pageId)throw Error('无法确定所选图层的源页面')
    const name=ids.length===1?doc.nodes[ids[0]].name:'选区'
    if(autosave.current){
      await autosave.current
      if(!alive.current)return
      if(busyRef.current)throw Error('请先等待当前操作完成后再导出')
    }
    const liveRow=activeRef.current,liveSource=statusRef.current
    if(!liveSource||liveSource.format!=='sketch'||!liveRow||busyRef.current)throw Error('请先打开要导出的 Sketch 图层')
    const livePageId=liveRow.kind==='page'?liveRow.id:liveRow.pageId
    if(!livePageId)throw Error('无法确定所选图层的源页面')
    if(editor.authoredDocument!==doc||editor.sessionGeneration!==epoch)throw Error('选区已改变，请重新导出')
    busyRef.current=true;setBusy(true)
    try{
      await save()
      const selected=editor.topSelection()
      if(editor.authoredDocument!==doc || editor.sessionGeneration!==epoch || activeRef.current?.id!==liveRow.id ||
          !ids.every((id,i)=>selected[i]===id) || selected.length!==ids.length)throw Error('选区已改变，请重新导出')
      const result=await bridge.export({...request(),selection:{pageId:livePageId,nodeIds:ids},selectionName:name})
      if(result.status==='cancelled')return
      const exported=admitted(result);setNotice(`选区已导出：${exported.displayName}`);return exported.displayName
    }finally{
      busyRef.current=false
      if(alive.current){setBusy(false);drainQueuedNavigation()}else queueMicrotask(()=>{if(alive.current)setBusy(false)})
    }
  }
  const scopedBoxes=useMemo(()=>{
    const keys=nativeSnapshot?.materialKeys
    if(!keys)return pageBoxes
    // A retained neighbour can supply a later visit. Only the currently
    // requested roots overlay the corresponding catalogue thumbnails.
    const wanted=new Set(detailIndices.map(i=>catalogue[i]?.key))
    const selected=new Set(keys.filter(key=>wanted.has(key)))
    return catalogue.flatMap((row,i)=>selected.has(row.key)&&(!activeSourcePage||row.pageId===activeSourcePage)
      ? [{...row.placed,materialKey:row.key,previewScale:thumbnailScale(opening?.images.get(i),row.placed)}] : [])
  },[catalogue,nativeSnapshot?.materialKeys,pageBoxes,activeSourcePage,detailIndices,opening?.images])
  const browsing=overview||!!opening&&!active
  const currentPageEntry=pages.find(([id])=>id===activeSourcePage)
  const pageMaterialRows=materialRows.filter(item=>!activeSourcePage||item.pageId===activeSourcePage)
  const searchNeedle=query.trim().toLocaleLowerCase()
  const filteredMaterialRows=pageMaterialRows.filter(item=>`${item.name} ${item.pageName}`.toLocaleLowerCase().includes(searchNeedle))
  const nativeNavigation=<section className="source-board-navigation" data-ui-mode={uiMode} data-preview-cache={opening?.cacheHit} data-thumbnail-renders={opening?.rendered} data-detail-roots={nativeSnapshot?.roots??0} data-preview-count={opening?.images.size} data-preview-complete={!!opening && opening.finished && opening.images.size===opening.items.length} data-active-source-page={activeSourcePage} data-listing="true" data-has-canvas={!overview} aria-label={tr('页面与画板')}>
    {pages.length>0&&<div className="source-pages-section">
      <div className="source-pages-heading"><span>{tr('页面')}</span><small>{pages.length}</small></div>
      <nav className="source-page-list" aria-label={tr('页面列表')}>
        {pages.map(([id,name,count])=>{
          const current=id===activeSourcePage
          return <button key={id} type="button" className="source-page-item" data-source-page-id={id} data-source-page-picker="" aria-current={current?'page':undefined} title={name} onClick={()=>selectPage(id)}>
            <span className="source-page-item-name">{name}</span><small>{count}</small>
          </button>
        })}
      </nav>
    </div>}
    <div className="source-pages-heading"><Frame size={15}/><span title={currentPageEntry?.[1]||boardNoun}>{currentPageEntry?.[1]||boardNoun}</span><small>{pageMaterialRows.length}</small></div>
    <form className="layer-search source-search" onSubmit={event=>event.preventDefault()}><Search size={13}/><input aria-label={tr('搜索素材')} placeholder={searchBoardPlaceholder} value={query} onChange={event=>setQuery(event.target.value)}/>{query&&<button type="button" aria-label={tr('清除搜索')} onClick={()=>setQuery('')}><X size={12}/></button>}</form>
    <div className="source-workspace-rows" role="list" data-source-material-list aria-label={tr('全部素材')}>{filteredMaterialRows.map(item=><div className="source-page-row" data-active={browsing?selectedMaterialId===item.id:active?.id===item.id} role="listitem" key={item.key}>
      <button className="source-page-entry" data-source-material-id={item.id} disabled={busy&&!browsing} title={`${item.pageName} · ${item.name}${tr('；双击编辑')}`} onClick={event=>{if(browsing)navigate(activeSourcePage,item);else if(event.detail<2)editMaterial(item)}} onDoubleClick={()=>{if(browsing)editMaterial(item)}}><span className="source-row-icon"><Frame size={14}/></span><span className="source-row-copy"><span className="source-row-name">{item.name}</span><small className="source-row-page">{item.pageName}</small></span></button>
    </div>)}{!busy&&filteredMaterialRows.length===0&&<p className="source-list-empty">{tr(query.trim()?'没有匹配的页面或画板':'没有可显示的页面或画板')}</p>}</div>
    <footer className="source-history"><span>{tr('完整源文件保留全部内容')}</span><button aria-label={tr('撤销已保存修改')} disabled={busy||!status?.undoCount} onClick={()=>void history('undo')}><Undo2 size={14}/></button><button aria-label={tr('重做已保存修改')} disabled={busy||!status?.redoCount} onClick={()=>void history('redo')}><Redo2 size={14}/></button></footer>
  </section>
  const navigation=nativeSnapshot||opening||active&&catalogue.length?nativeNavigation:<section className="source-board-navigation" data-ui-mode={uiMode} data-listing={viewTab==='source'} data-has-canvas={!!active} aria-label={tr('源文件页面')}>
    <nav className="source-view-tabs" aria-label={tr('侧栏视图')}><button aria-pressed={viewTab==='source'} onClick={()=>setViewTab('source')}>{tr('页面 / 画板')}</button><button disabled={!active} aria-pressed={viewTab==='layers'} onClick={()=>setViewTab('layers')}>{locale === 'en' ? 'Layers' : '图层'}</button></nav>
    {viewTab==='source'&&<>
      <div className="source-pages-heading">{parents.length>0?<button className="source-back" aria-label={tr('全部页面')} title={tr('返回全部页面')} disabled={busy} onClick={allPages}><ArrowLeft size={14}/></button>:null}<span title={parents.at(-1)?.name}>{parents.at(-1)?.name||tr('页面')}</span><small>{total}</small></div>
      <form className="layer-search source-search" onSubmit={event=>{event.preventDefault();setFilter(query.trim());setOffset(0)}}><Search size={13}/><input aria-label={tr('搜索源对象')} placeholder={tr(parents.length?'搜索当前画板…':'搜索页面…')} value={query} maxLength={256} onChange={event=>setQuery(event.target.value)}/>{query&&<button type="button" aria-label={tr('清除搜索')} onClick={()=>setQuery('')}><X size={12}/></button>}</form>
      <div className="source-workspace-rows" role="list" data-source-material-list aria-label={tr(parents.length?'源画板列表':'源页面列表')}>{rows.map((row,index)=>{
        const selected=active?.key===row.key||(row.kind==='page'&&row.id===(active?.kind==='page'?active.id:active?.pageId))
        return <div className="source-page-row" key={row.key} data-source-key={row.key} role="listitem" data-active={selected}>
          <button className="source-page-entry" aria-current={selected?'true':undefined} aria-label={`${tr(row.kind==='page'?'载入页面':'载入')} ${row.name}`} disabled={['document','rect','style','exportOptions','rulerData','MSImmutableFreeformGroupLayout'].includes(row.kind)} onClick={()=>requestLoad(row)} title={row.name}>
            <span className="source-row-icon">{row.kind==='page'?String(offset+index+1).padStart(2,'0'):<Frame size={14}/>}</span><span className="source-row-name">{row.name||tr('未命名')}</span>{selected&&<span className="page-dot"/>}
          </button>{row.hasChildren&&<button className="source-row-expand" aria-label={`${tr('展开')} ${row.name}`} title={tr('浏览画板与图层')} disabled={busy} onClick={()=>{setParents([...parents,row]);setQuery('');setFilter('');setOffset(0)}}><ChevronRight size={14}/></button>}
        </div>
      })}{!busy&&rows.length===0&&<p className="source-list-empty">{tr(filter?'没有匹配的页面或画板':'没有可显示的页面或画板')}</p>}</div>
      {total>100&&<div className="source-list-paging"><button aria-label={tr('上一页')} disabled={busy||offset===0} onClick={()=>setOffset(Math.max(0,offset-100))}><ChevronLeft size={14}/></button><span>{offset+1}–{Math.min(offset+100,total)} / {total}</span><button aria-label={tr('下一页')} disabled={busy||offset+100>=total} onClick={()=>setOffset(offset+100)}><ChevronRight size={14}/></button></div>}
    </>}
    {active&&pageRange&&(pageRange.offset>0||pageRange.nextOffset!==null)&&<nav className="source-page-range" aria-label={tr('页面分段')}><span title={active.name}>{pageRange.end>pageRange.offset?tr(`内容 ${pageRange.offset+1}–${pageRange.end} / ${pageRange.totalRoots}`):tr('当前分段无图层')}</span><button aria-label={tr('上一部分')} title={tr('上一部分')} disabled={busy||pageRange.offset===0||!active.previousRanges?.length} onClick={()=>requestLoad({...active,pageDirection:'previous'})}><ChevronLeft size={14}/></button><button aria-label={tr('下一部分')} title={tr('下一部分')} disabled={busy||pageRange.nextOffset===null} onClick={()=>requestLoad({...active,pageDirection:'next'})}><ChevronRight size={14}/></button></nav>}
    <footer className="source-history"><span>{tr('全部内容随文件导出')}</span><button aria-label={tr('撤销已保存修改')} title={tr('撤销已保存修改')} disabled={busy||!status?.undoCount} onClick={()=>void history('undo')}><Undo2 size={14}/></button><button aria-label={tr('重做已保存修改')} title={tr('重做已保存修改')} disabled={busy||!status?.redoCount} onClick={()=>void history('redo')}><Redo2 size={14}/></button></footer>
  </section>
  const earlyDisplay=!active && !nativeSnapshot && focusedMaterial!==undefined &&
    opening?.materialDisplay?.openingMaterial===focusedMaterial && opening.materialDisplay.token!==failedOpeningToken ? opening.materialDisplay : undefined
  const neededKeys=detailIndices.map(i=>itemsForSnapshot.current[i]?.key)
  const knownKeys=nativeSnapshot?.materialKeys
  const shared=!!knownKeys&&neededKeys.some(key=>knownKeys.includes(key))
  const budgetCapped=!!knownKeys&&declinedDemand.current===detailIndices.join(',')&&shared
  const missingScope=!!knownKeys&&neededKeys.length>0&&
    !(nativeSnapshot?.viewportSubset||budgetCapped?shared:includesMaterials(knownKeys,neededKeys))
  const isSketchSource = status?.format === 'sketch' ||
    (initialResult?.status === 'ok' && initialResult.format === 'sketch') ||
    /\.sketch$/i.test(initialFile?.name ?? '')
  return renderWorkbench({editor,ready:!!active||overview||!!opening,busy,locked:editorLocked,dirty:!!active&&editor.authoredDocument!==baseline.current,
    onOpeningStatus:onInitialOpening?onOpeningStatus:undefined,
    openingOverlayActive:Boolean(outerOpeningOverlayActive||(onInitialOpening&&openingOverlayPending)),
    name:status?.name||initialFile?.name||'正在打开文件',notice:opening&&busy&&!active?`${pages.length} 页，素材预览 ${opening.images.size}/${materialRows.length}。可切页、平移和缩放，原始图层正在后台准备。`:notice,error,failureStage,stageReport,canvas,navigation,showLayers:!!active&&!overview,editingCanvas:!!active&&!overview,warnings,sourceChanged,dismissSourceChanged:()=>setSourceChanged(false),
    prepareExport,fitCanvas,history:(kind:'undo'|'redo')=>void history(kind),exportSelectedSketch:status?.format==='sketch'?exportSelectedSketch:undefined,
    selectMaterialAt:browsing?point=>setSelectedMaterialId(pickMaterial(point)?.id):undefined,
    interactCanvasPoint:browsing?interactCanvasPoint:undefined,
    selectedMaterialBox:browsing?chosenMaterial?.placed:undefined,
    pickMaterial:browsing?pickMaterial:undefined,
    navigatingMaterials:overview&&!!opening&&(viewportDemand.current||!!nativeSnapshot?.materialKeys)&&(!busy||detailRunning.current)&&(!!nativePresentedToken.current||!nativeSnapshot||!!nativeSnapshot.materialKeys),
    prepareSourceDisplay:!active&&openingGeneration!==undefined&&isSketchSource,
    openingPreview:!active?opening:undefined,openingPage:activeSourcePage||undefined,catalogueItems:catalogue,focusedMaterial,onDetail:requestViewportDetail,onViewport:(box,anchor,density)=>{zoomAnchor.current=anchor;quick.setViewport(box,density,anchor)},hideNative:!!opening&&(showOpening||missingScope&&!shared),
    parkNative:!!opening&&!!nativeSnapshot?.materialKeys&&(!detailIndices.length||missingScope||nativeSnapshot.token!==lastMaterialToken.current),pageBoxes:!active?scopedBoxes:undefined,openPreviewPoint,
    onSourcePresented:view=>{
      const v=editor.effectiveView(),keys=nativeSnapshotRef.current?.materialKeys
      const wanted=detailIndices.map(i=>itemsForSnapshot.current[i]?.key)
      const capped=declinedDemand.current===detailIndices.join(',')
      const matches=!keys||wanted.length>0&&((nativeSnapshotRef.current?.viewportSubset&&viewportDemand.current)||capped?
        wanted.some(key=>keys.includes(key)):includesMaterials(keys,wanted))
      if(matches&&Math.abs(view.x-v.x)<0.5&&Math.abs(view.y-v.y)<0.5&&Math.abs(view.zoom-v.zoom)<0.0005)setShowOpening(false)
    },
    nativeCanvas:overview&&nativeSnapshot?{snapshot:nativeSnapshot,status:nativeRenderStatus,onStatus:status=>{
      // Quality follows every current-camera receipt, including after this
      // snapshot's first ready frame. Only onSourcePresented releases preview.
      setNativeRenderStatus(status)
      if(nativeRenderError.current&&status.phase==='ready'){nativeRenderError.current=false;setError('')}
      if(status.phase==='error')nativeRenderError.current=true
      if(nativePresentedToken.current===nativeSnapshot.token&&status.phase!=='error')return
      if(status.phase==='ready')nativePresentedToken.current=nativeSnapshot.token
      if(status.phase==='error')setError(status.error??'画板绘制未完成')
      else if(status.phase==='ready')setNotice(nativeSnapshot.materialKeys?`当前视口已精修。`:`画布已就绪：${nativeSnapshot.roots} 个画板。双击画板进入编辑。`)
      else setNotice(status.phase==='loading'?'正在准备画布显示…':`正在绘制画布 ${status.done} / ${status.total}…`)
    },openPoint:point=>{if(busyRef.current)return;const item=pickMaterial(point);if(item)openMaterial(item)}}:earlyDisplay?{
      snapshot:earlyDisplay,
      onStatus:status=>{if(status.phase==='error'){setFailedOpeningToken(earlyDisplay.token);setShowOpening(true)}},
      openPoint:openPreviewPoint,
    }:undefined,
    dismissWarnings:()=>setWarnings([]),dismissError:()=>{
      declinedDemand.current=''
      setError('')
      if(!overview&&!activeRef.current&&statusRef.current?.format==='sketch'&&typeof bridge.canvasSnapshot==='function'){
        void run(()=>enterOverview(),true)
      }
    },cancel:()=>{onOpeningStatus('failed');abort.current?.abort();void bridge.cancel().catch(error=>setError(String(error)))},
    save:saveSource,exportFile,leave,openFile})
}
