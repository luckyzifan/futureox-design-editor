import { webPath } from './web-path'
import { useEffect,useId,useLayoutEffect,useMemo,useRef,useState,useSyncExternalStore,type KeyboardEvent,type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Clock,FileText,Folder,FolderOpen,Grid2X2,LayoutTemplate,Library,List,MoreVertical,Pin,Plus,Search,Settings,Star,Trash2 } from 'lucide-react'
import { FileMark } from './chrome-icons'
import { TemplatePreview } from './home-template-preview'
import { sourceErrorKind, sourceErrorSummary } from './source-error-text'
import { useInterfacePreferences, useInterfaceText } from './interface-preference'
import { AppSelect } from './AppSelect'
import { UiModeSwitch } from './UiModeSwitch'
import { formatLocalTimestamp, translateProfessional } from './professional-dialog-messages'
import { shortcutPlatform } from './shortcut-profiles'
import { modalKeyDown, useModalOwnership } from './modal-keyboard'
import { deferBlurForEditableContextMenu } from './EditableContextMenuHost'
import type { HomeEntry,HomeListCursor,HomeSource } from './local-home-source'
import { specificationText } from './specifications'
import { homeTemplates } from './home-templates'
import { designTemplateSummaries } from './design-templates'
import { figmaTemplateSectionLabels, figmaTemplateSummaries } from './figma-templates'
import {
  createHomeFolder, defaultHomeSortDirection, deleteHomeFolder, homeFileFormat, homeUsesFinderReveal,
  loadHomeOrganization, moveHomeEntries, nextHomeSelection, removeHomeEntries, renameHomeFolder, restoreHomeFolder, saveHomeOrganization, toggleHomeDocumentPin, toggleHomePin, toggleHomeStar,
  visibleHomeEntries, type HomeFolder, type HomeOrganization, type HomeSection, type HomeSortDirection, type HomeSortKey,
} from './home-organization'
import { isSafeHomeThumbnail, isSupportedHomeDropFile, localHomeMetaStore, useLocalHomeMeta } from './local-home-meta'
import { builtinSketchLibraries, builtinSketchLibraryName, sketchLibraryRecords, sketchLibrarySourceFile, subscribeSketchLibraryRegistry, type SketchLibraryRecord } from './sketch-library-registry'
import './local-home.css'

/** Initial Home never mounts the renderer. Once entered, retain its component
 * identity across Home visits; hiding is not a promise to suspend in-flight GPU work. */
export function HomeCanvasGate({home,children}:{home:boolean;children:ReactNode}) {
 const [admitted,setAdmitted]=useState(!home)
 useEffect(()=>{if(!home)setAdmitted(true)},[home])
 return !home||admitted?children:null
}

const RECENT_LIMIT = 48
const HOME_VIRTUAL_THRESHOLD = 30
const HOME_GRID_GAP = 20
const HOME_LIST_GAP = 8
const HOME_GRID_ROW_HEIGHT = 232
const HOME_LIST_ROW_HEIGHT = 96
const HOME_GRID_MIN_CARD = 220
const HOME_DEFAULT_COLUMNS = 4
const HOME_VIEWPORT_FALLBACK = 640
const PREVIEW_LIMIT = 12
const MENU_VIEWPORT_PAD = 8
const SECTIONS: HomeSection[] = ['recent','drafts','starred','projects','templates','libraries','trash']
function mergeHomeEntries(previous:HomeEntry[],next:HomeEntry[]):HomeEntry[]{
 const seen=new Set(previous.map(entry=>entry.id))
 return [...previous,...next.filter(entry=>!seen.has(entry.id))]
}
const NO_HOME_OPEN_IDS: readonly string[] = []
const EMPTY_LIBRARY_RECORDS: readonly SketchLibraryRecord[] = []
const subscribeNoHomeIds = () => () => {}
export const HOME_ENTRY_DRAG_TYPE = 'application/x-futureox-home-entry'
export const HOME_RENAME_EVENT = 'futureox-home-rename'
export function requestHomeRename() {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(HOME_RENAME_EVENT))
}
export function writeHomeEntryDrag(dataTransfer: DataTransfer | null | undefined, id: string): boolean {
  if (!dataTransfer) return false
  try {
    dataTransfer.setData(HOME_ENTRY_DRAG_TYPE, id)
    dataTransfer.setData('text/plain', id)
    dataTransfer.effectAllowed = 'move'
    return true
  } catch {
    return false
  }
}
export function readHomeEntryDrag(dataTransfer: DataTransfer | null | undefined): string | undefined {
  if (!dataTransfer) return undefined
  try {
    const value = dataTransfer.getData(HOME_ENTRY_DRAG_TYPE) || dataTransfer.getData('text/plain')
    return value || undefined
  } catch {
    return undefined
  }
}

export type HomeLibraryEntry = {
  id: string
  name: string
  version?: number
  sourceName?: string
  enabled?: boolean
  installed?: boolean
  canOpen?: boolean
  builtin?: boolean
}

const homeTemplateCopy = {
  'zh-CN': { designTemplates: '成品设计模板', builtinLibrary: '内置 · 离线可用' },
  en: { designTemplates: 'Ready-made design templates', builtinLibrary: 'Built-in · Available offline' },
} as const

/** Clamp a floating menu box inside all four viewport edges, flipping above
 * an anchor when requested and capping height when the menu is taller than the viewport. */
export function clampFloatingMenuPosition(input: {
  anchorX: number
  anchorY: number
  menuWidth: number
  menuHeight: number
  viewportWidth: number
  viewportHeight: number
  pad?: number
  flipAboveY?: number
}): { left: number; top: number; maxHeight?: number } {
  const pad = typeof input.pad === 'number' && Number.isFinite(input.pad) && input.pad >= 0
    ? input.pad
    : MENU_VIEWPORT_PAD
  const viewportWidth = Number.isFinite(input.viewportWidth) ? input.viewportWidth : 0
  const viewportHeight = Number.isFinite(input.viewportHeight) ? input.viewportHeight : 0
  const menuWidth = Number.isFinite(input.menuWidth) && input.menuWidth > 0 ? input.menuWidth : 0
  const menuHeight = Number.isFinite(input.menuHeight) && input.menuHeight > 0 ? input.menuHeight : 0
  const anchorX = Number.isFinite(input.anchorX) ? input.anchorX : pad
  const anchorY = Number.isFinite(input.anchorY) ? input.anchorY : pad
  const flipAboveY = typeof input.flipAboveY === 'number' && Number.isFinite(input.flipAboveY)
    ? input.flipAboveY
    : undefined
  if (viewportWidth <= 0 || viewportHeight <= 0 || (menuWidth <= 0 && menuHeight <= 0)) {
    return { left: anchorX, top: anchorY }
  }
  const availableHeight = Math.max(120, viewportHeight - pad * 2)
  const needsScroll = menuHeight > availableHeight
  const effectiveHeight = Math.min(menuHeight, availableHeight)
  const maxLeft = Math.max(pad, viewportWidth - pad - menuWidth)
  const left = Math.max(pad, Math.min(anchorX, maxLeft))
  let top = anchorY
  if (top + effectiveHeight > viewportHeight - pad) {
    if (flipAboveY !== undefined && flipAboveY - effectiveHeight >= pad) {
      top = flipAboveY - effectiveHeight
    } else {
      top = Math.max(pad, viewportHeight - pad - effectiveHeight)
    }
  }
  top = Math.max(pad, top)
  return { left, top, ...(needsScroll ? { maxHeight: availableHeight } : {}) }
}

export function LocalHome({source,ready,busy=false,startupError,importError,currentName,chooseLayout=false,libraries=[],workspaceId,onOpenLibrary,onManageLibraries,onResume,onContinue,onNew,onNewTab,onNewSpecification,onOpenFile,onDropFiles,onCreateTemplate,onSaveTemplate,onSettings}: {
 source:HomeSource;ready:boolean;busy?:boolean;startupError?:string;importError?:string;currentName:string;chooseLayout?:boolean
 libraries?:readonly HomeLibraryEntry[]
 /** Opaque workspace ID for desktop-local metadata. `undefined` keeps the
  * legacy web key; `null` means unresolved/unavailable (fail closed). */
 workspaceId?:string|null
 onOpenLibrary?:(id:string)=>Promise<boolean>|void;onManageLibraries?:()=>void
 onNewTab?:()=>void
 onResume:()=>void;onContinue?:(recentId?:string)=>Promise<boolean>;onNew:(folderId?:string|null)=>Promise<boolean|string>;onNewSpecification?:()=>Promise<boolean>
 onCreateTemplate?:(id:string)=>Promise<boolean>;onSaveTemplate?:(name:string)=>Promise<boolean>;onOpenFile:()=>Promise<boolean|'pending'>;onDropFiles?:(files:File[])=>Promise<boolean|'pending'>|void;onSettings:()=>void
}) {
 const { locale, uiMode } = useInterfacePreferences()
 const homeMeta = useLocalHomeMeta()
 const persistedLibraries = useSyncExternalStore(subscribeSketchLibraryRegistry, sketchLibraryRecords, () => EMPTY_LIBRARY_RECORDS)
 const [dragOver,setDragOver]=useState(false)
 const [draggingEntry,setDraggingEntry]=useState<string|null>(null)
 const [dropTarget,setDropTarget]=useState<string|null>(null)
 const text = useInterfaceText()
 const [entries,setEntries]=useState<HomeEntry[]>([]),[deletedEntries,setDeletedEntries]=useState<HomeEntry[]>([])
 const [query,setQuery]=useState(''),[layout,setLayout]=useState<'grid'|'list'>('grid')
 const [sort,setSort]=useState<HomeSortKey>('updated'),[direction,setDirection]=useState<HomeSortDirection>('desc')
 const [format,setFormat]=useState<'all'|'fd'|'fig'|'sketch'>('all')
 const [section,setSection]=useState<HomeSection>('recent'),[folderId,setFolderId]=useState<string|null>(null)
 const [organization,setOrganization]=useState<HomeOrganization>(()=>loadHomeOrganization(typeof localStorage==='undefined'?null:localStorage,workspaceId))
 const [selected,setSelected]=useState<string[]>([])
 const [loading,setLoading]=useState(false),[working,setWorking]=useState(false),[error,setError]=useState(''),[notice,setNoticeValue]=useState('')
 const [hasMore,setHasMore]=useState(false),[nextCursor,setNextCursor]=useState<HomeListCursor|null>(null),[loadingMore,setLoadingMore]=useState(false)
 const [deletedHasMore,setDeletedHasMore]=useState(false),[deletedNextCursor,setDeletedNextCursor]=useState<HomeListCursor|null>(null)
 const [menu,setMenu]=useState<{id:string;anchor:'cursor'|'button';x:number;y:number}|null>(null)
 const [renaming,setRenaming]=useState<{id:string;name:string}|null>(null)
 const [folderDraft,setFolderDraft]=useState<string|null>(null)
 const [folderDraftParent,setFolderDraftParent]=useState<string|null>(null)
 const [folderRenaming,setFolderRenaming]=useState<{id:string;name:string}|null>(null)
 const [folderUndo,setFolderUndo]=useState<{folder:HomeFolder;membership:Record<string,string>;childFolderIds:string[];promotedParentId?:string;pinned:boolean;pinnedIndex:number}|null>(null)
 const [confirmTrash,setConfirmTrash]=useState<{kind:'empty'}|{kind:'purge';id:string}|{kind:'purge-selected';ids:string[]}|{kind:'folder';id:string}|null>(null)
 const [templateName,setTemplateName]=useState(''),[templateVersion,setTemplateVersion]=useState(0)
 const folderCommit=useRef(false),folderRenameCommit=useRef(false)
 const confirmTrashReturn=useRef<HTMLElement|null>(null)
 const [previews,setPreviews]=useState<Record<string,string>>({})
 const root=useRef<HTMLElement>(null),search=useRef<HTMLInputElement>(null),alive=useRef(false),ticket=useRef(0),deletedTicket=useRef(0),operation=useRef(false)
 const filesRef=useRef<HTMLDivElement|null>(null)
 const [homeScrollTop,setHomeScrollTop]=useState(0)
 const [homeColumns,setHomeColumns]=useState(HOME_DEFAULT_COLUMNS)
 const [homeViewportHeight,setHomeViewportHeight]=useState(HOME_VIEWPORT_FALLBACK)
 const latest=useRef(source),composing=useRef(false),sectionRef=useRef(section),anchor=useRef<string|null>(null),shift=useRef(false)
 const entryMenu=useRef<HTMLDivElement>(null),entryMenuTrigger=useRef<HTMLButtonElement|null>(null)
 const previewSettled=useRef(new Set<string>())
 const openIds=useSyncExternalStore(source.subscribeOpenIds??subscribeNoHomeIds,source.openIdsSnapshot??(()=>source.openIds??NO_HOME_OPEN_IDS))
 const openIdSet=new Set(openIds)
 if(source.currentId)openIdSet.add(source.currentId)
 latest.current=source
 sectionRef.current=section
 const knownStatus = (value: string) => {
  const table: Record<string, string> = {
   '读取本机设计失败': text.readLocalDesignsFailed,
   '操作已取消或未完成，当前设计已保留。': text.operationCancelledDesignKept,
   '打开失败，当前设计已保留': text.openFailedDesignKept,
   '正在读取本机设计…': text.readingLocalDesigns,
   '文档操作暂不可用，仍可调整本机设置。': text.documentActionsUnavailable,
   '本地恢复失败，文档操作和自动保存已暂停。': text.localRecoveryPaused,
   '本机文档库不可显示': text.homeRevealUnavailable,
  }
  if (table[value]) return table[value]
  return sourceErrorKind(value) === 'window' ? sourceErrorSummary(value) : value
 }
 const shown = (value: string) => translateProfessional(knownStatus(value), locale)
 const showNotice=(value:string,undo:{folder:HomeFolder;membership:Record<string,string>;childFolderIds:string[];promotedParentId?:string;pinned:boolean;pinnedIndex:number}|null=null)=>{setFolderUndo(undo);setNoticeValue(value)}
 useEffect(()=>{alive.current=true;return()=>{alive.current=false;ticket.current++}},[])
 const scopeRef=useRef(workspaceId)
 useLayoutEffect(()=>{
  localHomeMetaStore.setScope(workspaceId)
  if(scopeRef.current===workspaceId)return
  scopeRef.current=workspaceId
  setOrganization(loadHomeOrganization(typeof localStorage==='undefined'?null:localStorage,workspaceId))
  setFolderUndo(null)
 },[workspaceId])
 useLayoutEffect(()=>{
  const shell=root.current?.parentElement,previous=document.activeElement
  const background=[...(shell?.children||[])]
   .filter((element): element is HTMLElement =>
    element instanceof HTMLElement &&
    element !== root.current &&
    !element.hasAttribute('data-document-chooser-strip') && !element.hasAttribute('data-desktop-titlebar') &&
    !element.matches('nav[data-workspace-tabs][data-document-chooser-strip]'))
   .map(element=>({element,inert:element.getAttribute('inert')}))
  background.forEach(({element})=>element.setAttribute('inert',''));search.current?.focus()
  return()=>{background.forEach(({element,inert})=>inert===null?element.removeAttribute('inert'):element.setAttribute('inert',inert));if(previous instanceof HTMLElement&&previous.isConnected&&!previous.closest('[inert]'))previous.focus({preventScroll:true})}
 },[])
 useLayoutEffect(()=>{
  if(!menu)return
  const el=entryMenu.current
  if(el){
   const rect=el.getBoundingClientRect()
   const rawScale=typeof getComputedStyle==='function'&&typeof document!=='undefined'
    ? parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--workspace-ui-scale')) : 1
   const uiScale=Number.isFinite(rawScale)&&rawScale>0?rawScale:1
   const vw=(typeof window==='undefined'?0:window.innerWidth)/uiScale
   const vh=(typeof window==='undefined'?0:window.innerHeight)/uiScale
   const menuW=rect.width/uiScale
   const menuH=rect.height/uiScale
   if(menu.anchor==='cursor'){
    if(menuW>0||menuH>0){
     const clamped=clampFloatingMenuPosition({
      anchorX:menu.x/uiScale,anchorY:menu.y/uiScale,menuWidth:menuW,menuHeight:menuH,
      viewportWidth:vw,viewportHeight:vh,pad:MENU_VIEWPORT_PAD,
     })
     el.style.left=`${clamped.left}px`
     el.style.top=`${clamped.top}px`
     if(clamped.maxHeight!==undefined){el.style.maxHeight=`${clamped.maxHeight}px`;el.style.overflowY='auto'}
    }
   }else if(menuW>0&&menuH>0&&(rect.right/uiScale>vw-MENU_VIEWPORT_PAD||rect.bottom/uiScale>vh-MENU_VIEWPORT_PAD||rect.left/uiScale<MENU_VIEWPORT_PAD||rect.top/uiScale<MENU_VIEWPORT_PAD)){
    const triggerRect=entryMenuTrigger.current?.getBoundingClientRect()
    const clamped=clampFloatingMenuPosition({
     anchorX:triggerRect?triggerRect.right/uiScale-menuW:rect.left/uiScale,
     anchorY:triggerRect?triggerRect.bottom/uiScale+4:rect.top/uiScale,
     menuWidth:menuW,menuHeight:menuH,
     viewportWidth:vw,viewportHeight:vh,pad:MENU_VIEWPORT_PAD,
     flipAboveY:triggerRect?triggerRect.top/uiScale-4:undefined,
    })
    el.style.position='fixed'
    el.style.left=`${clamped.left}px`
    el.style.top=`${clamped.top}px`
    el.style.right='auto'
    el.style.bottom='auto'
    if(clamped.maxHeight!==undefined){el.style.maxHeight=`${clamped.maxHeight}px`;el.style.overflowY='auto'}
   }
   el.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus({preventScroll:true})
  }
 },[menu])
 useEffect(()=>{
  if(!menu)return
  const onBlur=()=>dismissEntryMenu(false)
  window.addEventListener('blur',onBlur)
  return()=>window.removeEventListener('blur',onBlur)
 },[menu])
 const commitOrganization=(next:HomeOrganization)=>{
  setOrganization(next)
  try{if(typeof localStorage==='undefined'||!saveHomeOrganization(localStorage,next,workspaceId))showNotice(text.homeOrganizationUnsaved)}catch{showNotice(text.homeOrganizationUnsaved)}
 }
 async function refresh(keepError=false,background=false,cursor?:HomeListCursor,minimumCount=0){
  const own=++ticket.current;if(!background)setLoading(true);if(!keepError)setError('')
  try{
   const current=latest.current
   let values:HomeEntry[],more=false,next:HomeListCursor|undefined
   if(current.listPage){
    const loadAll=cursor===undefined&&minimumCount>RECENT_LIMIT
    values=[]
    let pageCursor=cursor
    const seen=new Set<string>()
    for(;;){
     const page=await current.listPage({limit:RECENT_LIMIT,...(pageCursor?{cursor:pageCursor}:{})})
     values=cursor?page.entries:[...values,...page.entries]
     more=page.hasMore;next=page.nextCursor
     if(!loadAll||!more)break
     if(!next)throw new Error('本地文档列表分页游标无效')
     const key=`${next.updatedAt}:${next.id}`
     if(seen.has(key))throw new Error('本地文档列表分页游标无效')
     seen.add(key)
     if(values.length>=minimumCount)break
     pageCursor=next
    }
   }
   else values=await current.list(current.kind==='desktop-workspace'?RECENT_LIMIT:undefined)
   if(alive.current&&ticket.current===own){
    setEntries(previous=>cursor?mergeHomeEntries(previous,values):values)
    setHasMore(more);setNextCursor(next??null)
   }
  }
  catch(e){if(alive.current&&ticket.current===own)setError(e instanceof Error?e.message:'读取本机设计失败')}
  finally{if(alive.current&&ticket.current===own)setLoading(false)}
 }
 async function reloadDeleted(cursor?:HomeListCursor,minimumCount=0){
  const current=latest.current
  const listDeletedPage=current.listDeletedPage
  const listDeleted=current.listDeleted ?? current.listTrash
  if(!listDeletedPage&&!listDeleted)return
  const own=++deletedTicket.current
  try{
   let values:HomeEntry[],more=false,next:HomeListCursor|undefined
   if(listDeletedPage){
    const loadAll=cursor===undefined&&minimumCount>RECENT_LIMIT
    values=[]
    let pageCursor=cursor
    const seen=new Set<string>()
    for(;;){
     const page=await listDeletedPage({limit:RECENT_LIMIT,...(pageCursor?{cursor:pageCursor}:{})})
     values=cursor?page.entries:[...values,...page.entries]
     more=page.hasMore;next=page.nextCursor
     if(!loadAll||!more)break
     if(!next)throw new Error('本地文档列表分页游标无效')
     const key=`${next.updatedAt}:${next.id}`
     if(seen.has(key))throw new Error('本地文档列表分页游标无效')
     seen.add(key)
     if(values.length>=minimumCount)break
     pageCursor=next
    }
   }
   else values=listDeleted?await listDeleted():[]
   if(alive.current&&deletedTicket.current===own){
    setDeletedEntries(previous=>cursor?mergeHomeEntries(previous,values):values)
    setDeletedHasMore(more);setDeletedNextCursor(next??null)
   }
  }
  catch(e){if(alive.current&&deletedTicket.current===own)setError(e instanceof Error?e.message:'读取本机设计失败')}
 }
 async function collectDeletedIds(){
  const current=latest.current
  if(current.listDeletedPage){
   const ids:string[]=[]
   let cursor:HomeListCursor|undefined
   const seen=new Set<string>()
   for(;;){
    const page=await current.listDeletedPage({limit:RECENT_LIMIT,...(cursor?{cursor}:{})})
    for(const entry of page.entries)if(entry.deleted!==false)ids.push(entry.id)
    if(!page.hasMore)break
    if(!page.nextCursor)throw new Error('本地文档列表分页游标无效')
    const key=`${page.nextCursor.updatedAt}:${page.nextCursor.id}`
    if(seen.has(key))throw new Error('本地文档列表分页游标无效')
    seen.add(key);cursor=page.nextCursor
   }
   return ids
  }
  const list=current.listDeleted ?? current.listTrash
  if(!list)return deletedEntries.filter(entry=>entry.deleted).map(entry=>entry.id)
  return (await list()).filter(entry=>entry.deleted).map(entry=>entry.id)
 }
 async function loadMore(){
  if(loadingMore||loading||working)return
  const cursor=sectionRef.current==='trash'?deletedNextCursor:nextCursor
  const more=sectionRef.current==='trash'?deletedHasMore:hasMore
  if(!cursor||!more)return
  setLoadingMore(true)
  try{if(sectionRef.current==='trash')await reloadDeleted(cursor);else await refresh(true,true,cursor)}
  finally{if(alive.current)setLoadingMore(false)}
 }
 const listDeleted = section === 'trash' && (source.listDeletedPage ?? source.listDeleted ?? source.listTrash)
 const listReady=ready||source.kind==='desktop-workspace'
 const fullIndexActive = !listDeleted && section!=='templates' && section!=='libraries' && (
  section==='drafts' || section==='starred' || section==='projects' ||
  Boolean(query.trim()) || format!=='all' || sort!=='updated' || direction!=='desc'
 )
 const fullIndexDeleted = Boolean(listDeleted) && (Boolean(query.trim()) || format!=='all' || sort!=='updated' || direction!=='desc')
 useEffect(()=>{if(listReady)void refresh(false)},[listReady,source.kind])
 useEffect(()=>{
  if(section!=='trash'||!listReady||!(source.listDeletedPage??source.listDeleted??source.listTrash))return
  void reloadDeleted()
 },[section,listReady,source.listDeleted,source.listDeletedPage,source.listTrash])
 useEffect(()=>{
  if(!listReady||!fullIndexActive||!latest.current.listPage)return
  void refresh(true,true,undefined,Infinity)
 },[listReady,fullIndexActive,source.kind])
 useEffect(()=>{
  if(!listReady||!fullIndexDeleted||!latest.current.listDeletedPage)return
  void reloadDeleted(undefined,Infinity)
 },[listReady,fullIndexDeleted,source.kind])
 async function run(work:()=>Promise<boolean|'pending'>){
  if(operation.current||busy||!ready)return
  operation.current=true;setWorking(true);setError('');showNotice('')
  try{const result=await work();if(!alive.current)return;if(result===true)onResume();else if(result===false)showNotice('操作已取消或未完成，当前设计已保留。')}
  catch(e){if(alive.current)setError(e instanceof Error?e.message:'打开失败，当前设计已保留')}
  finally{operation.current=false;if(alive.current)setWorking(false)}
 }
 const continueEditing=()=>{
  const newest=[...entries].filter(entry=>!entry.deleted).sort((a,b)=>b.updatedAt-a.updatedAt)[0]
  if(onContinue)void run(()=>onContinue(newest?.id));else onResume()
 }
 async function operate(work:()=>Promise<boolean|'handled'>){
  if(operation.current||busy||!ready)return
  const loadedActive=entries.length,loadedDeleted=deletedEntries.length
  operation.current=true;setWorking(true);setError('');showNotice('')
  try{const ok=await work();if(alive.current&&ok===false)showNotice('操作已取消或未完成，当前设计已保留。')}
  catch(e){if(alive.current)setError(e instanceof Error?e.message:'打开失败，当前设计已保留')}
  finally{operation.current=false;if(alive.current){setWorking(false);void refresh(true,false,undefined,Math.max(RECENT_LIMIT,loadedActive));if(sectionRef.current==='trash')void reloadDeleted(undefined,Math.max(RECENT_LIMIT,loadedDeleted))}}
 }
 function commitRename(id:string,value:string){
  const previous=renaming
  setRenaming(null)
  if(!previous||previous.id!==id||!latest.current.ops?.rename)return
  const trimmed=value.trim()
  if(!trimmed||trimmed===previous.name)return
  void operate(()=>latest.current.ops!.rename!(id,trimmed))
 }
 function openEntryMenu(id:string,anchorKind:'cursor'|'button',x:number,y:number,trigger:HTMLButtonElement|null) {
  entryMenuTrigger.current=trigger
  setRenaming(null)
  setMenu({id,anchor:anchorKind,x,y})
 }
 function dismissEntryMenu(restoreFocus:boolean) {
  setMenu(null)
  if(restoreFocus&&entryMenuTrigger.current?.isConnected)entryMenuTrigger.current.focus({preventScroll:true})
 }
 function onMenuKeyDown(event:KeyboardEvent<HTMLDivElement>) {
  if(event.nativeEvent.isComposing||event.nativeEvent.keyCode===229)return
  const {key}=event
  if(!['ArrowDown','ArrowUp','Home','End'].includes(key))return
  const items=[...event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')]
  if(!items.length)return
  event.preventDefault()
  const at=items.findIndex(item=>item===document.activeElement)
  const next=key==='Home'?0:key==='End'?items.length-1:
   at<0?(key==='ArrowDown'?0:items.length-1):(at+(key==='ArrowDown'?1:-1)+items.length)%items.length
  items[next]?.focus()
 }
 const disabled=!ready||busy||working
 function onHomeKeyDown(event:KeyboardEvent<HTMLElement>) {
  // Keep tab-strip chords alive: the workspace tabs own ⌃Tab and ⌘1..⌘9 even
  // while a Home route has focus (new-design chooser or file browser).
  const tabChord = !event.altKey && (
   (event.ctrlKey && !event.metaKey && event.key === 'Tab') ||
   ((event.metaKey || event.ctrlKey) && (event.code === 'BracketLeft' || event.code === 'BracketRight' || /^Digit[1-9]$/.test(event.code) ||
     (event.shiftKey && (event.code === 'KeyT' || event.key.toLowerCase() === 't')))))
  if (tabChord) return
  event.stopPropagation()
  if(event.nativeEvent.isComposing||event.nativeEvent.keyCode===229||renaming&&composing.current)return
  const primary=shortcutPlatform()==='mac'?event.metaKey&&!event.ctrlKey:event.ctrlKey&&!event.metaKey
  if(onNewTab && primary && !event.altKey && !event.shiftKey && !renaming && !menu && !disabled && !event.repeat &&
     (event.code === 'KeyT' || event.key.toLowerCase() === 't')) {
   event.preventDefault()
   onNewTab()
   return
  }
  if(!renaming&&primary&&!event.altKey&&!event.shiftKey&&(event.key==='/'||event.code==='Slash')){
   event.preventDefault()
   dismissEntryMenu(false)
   search.current?.focus()
   return
  }
  if((event.key==='Backspace'||event.key==='Delete')&&!renaming&&!menu&&!disabled&&!event.repeat&&
     !event.metaKey&&!event.ctrlKey&&!event.altKey&&section!=='trash'&&visibleSelected.length>0&&
     latest.current.ops?.trash&&!(event.target instanceof Element&&event.target.closest('input,textarea,[contenteditable]'))){
   event.preventDefault()
   void operate(()=>trashIds(visibleSelected,false))
   return
  }
  if(event.key!=='Escape'||event.repeat)return
  event.preventDefault()
  if(renaming){setRenaming(null);return}
  if(folderRenaming){cancelFolderRename();return}
  if(menu){dismissEntryMenu(true);return}
  if(folderDraft!==null){cancelNewFolder();return}
  if(visibleSelected.length>0){setSelected([]);anchor.current=null;return}
  if(query){setQuery('');search.current?.focus();return}
  // Escape only dismisses the innermost Home state. With nothing left to
  // dismiss it must never resume/open/create a design from the search field:
  // it only leaves the search input, and Home stays mounted.
  if(document.activeElement===search.current)search.current?.blur()
 }
 const { ordered, orderedIds, orderedIdsKey, newest, previewKey, previewEntries } = useMemo(() => {
  const pool=(listDeleted?deletedEntries:entries).map(entry =>
    entry.format || !homeMeta.formats[entry.id] ? entry : { ...entry, format: homeMeta.formats[entry.id] }
  )
  const ordered=visibleHomeEntries(pool,{section,folderId,query,format,sort,direction,organization,locale,pinnedIds:[...new Set([...(organization.pinnedDocuments ?? []), ...homeMeta.pinned])]})
  const orderedIds=ordered.map(entry=>entry.id)
  const folderPreview = section==='projects' && !folderId
   ? organization.folders.flatMap(folder => entries
      .filter(entry=>!entry.deleted && organization.membership[entry.id]===folder.id)
      .sort((a,b)=>b.updatedAt-a.updatedAt)
      .slice(0,3))
   : []
  const previewEntries = (folderPreview.length ? folderPreview : ordered).slice(0,PREVIEW_LIMIT)
  return {
   ordered,
   orderedIds,
   orderedIdsKey: orderedIds.join('\0'),
   newest: [...entries].filter(entry=>!entry.deleted).sort((a,b)=>b.updatedAt-a.updatedAt)[0],
   previewKey: previewEntries.map(entry=>`${entry.id}:${entry.revision}`).join('|'),
   previewEntries,
  }
 }, [listDeleted, deletedEntries, entries, homeMeta.formats, homeMeta.pinned, section, folderId, query, format, sort, direction, organization, locale])
 const orderedIdSet=useMemo(()=>new Set(orderedIds),[orderedIdsKey])
 const visibleSelected=useMemo(()=>selected.filter(id=>orderedIdSet.has(id)),[selected,orderedIdSet])
 const visibleSelectedSet=useMemo(()=>new Set(visibleSelected),[visibleSelected])
 const starredSet=useMemo(()=>new Set(organization.starred),[organization.starred])
 const pinnedDocumentSet=useMemo(()=>new Set([...(organization.pinnedDocuments ?? []), ...homeMeta.pinned]),[organization.pinnedDocuments, homeMeta.pinned])
 const togglePinnedDocument=(id:string)=>{
  const nextPinned=!pinnedDocumentSet.has(id)
  if((organization.pinnedDocuments ?? []).includes(id)!==nextPinned)commitOrganization(toggleHomeDocumentPin(organization,id))
  if(homeMeta.pinned.includes(id)!==nextPinned)localHomeMetaStore.togglePin(id)
 }
 useEffect(()=>{
  const renameSelected=()=>{
   if(disabled||renaming||menu)return
   const id=visibleSelected.length===1?visibleSelected[0]:undefined
   const entry=id?[...entries,...deletedEntries].find(item=>item.id===id):undefined
   if(!id||!entry||entry.deleted||openIdSet.has(id)||!latest.current.ops?.rename)return
   setMenu(null);setRenaming({id,name:entry.name})
  }
  window.addEventListener(HOME_RENAME_EVENT,renameSelected)
  return()=>window.removeEventListener(HOME_RENAME_EVENT,renameSelected)
 },[disabled,renaming,menu,visibleSelected,entries,deletedEntries,openIdSet])
 useEffect(()=>{
  const visibleSet=new Set(orderedIds)
  setSelected(current=>{
   const next=current.filter(id=>visibleSet.has(id))
   return next.length===current.length?current:next
  })
  if(anchor.current&&!visibleSet.has(anchor.current))anchor.current=null
 },[orderedIdsKey])
 const currentHasMore=section==='trash'?deletedHasMore:hasMore
 const continueName=onContinue&&newest?newest.name:currentName
 const continueLabel = locale === 'en' ? `Continue editing · ${continueName}` : `继续编辑 · ${continueName}`
 const savedWhere = source.kind === 'web-local' ? text.savedInBrowser : text.savedOnComputer
 const finder = homeUsesFinderReveal(typeof navigator==='undefined'?'':`${navigator.platform} ${navigator.userAgent}`)
 const revealLabel = finder ? text.homeRevealFinder : text.homeRevealFileManager
 const revealDone = finder ? text.homeRevealDoneFinder : text.homeRevealDone
 const sectionTitle: Record<HomeSection, string> = {
  recent: text.recentDesignsTitle, drafts: text.homeDrafts, starred: text.homeStarred, projects: text.homeProjects,
  templates: text.homeTemplates, libraries: text.homeLibraries, trash: text.trash,
 }
 const sectionIcon = (id: HomeSection) => id==='recent'?Clock:id==='drafts'?FileText:id==='starred'?Star:id==='projects'?Folder:id==='templates'?LayoutTemplate:id==='libraries'?Library:id==='trash'?Trash2:Clock
 const entryKeySignature=useMemo(()=>entries.map(entry=>`${entry.id}:${entry.revision}`).join('|'),[entries])
 useEffect(()=>{
  // Retain preview URLs and settled markers only for entries still present in
  // the active listing; versioned revisions from long sessions cannot accumulate.
  const live=new Set(entries.map(entry=>`${entry.id}:${entry.revision}`))
  if(previewSettled.current.size>live.size)
   for(const key of previewSettled.current)if(!live.has(key))previewSettled.current.delete(key)
  setPreviews(current=>{
   const keys=Object.keys(current)
   if(!keys.some(key=>!live.has(key)))return current
   const next:Record<string,string>={}
   for(const key of keys)if(live.has(key))next[key]=current[key]
   return next
  })
 },[entryKeySignature])
 useEffect(()=>{
  // Thumbnails read full workspace documents and render CPU PNGs; never start
  // that work while kernel/editor startup is still on the first-frame path.
  // Trashed designs cannot be peeked/opened for previews, so skip them instead
  // of retrying SQLite forever. Each other entry is attempted at most once and
  // a failure is marked settled rather than polled on a timer.
  if(!ready||!latest.current.preview||section==='templates'||section==='libraries'||section==='trash')return
  let cancelled=false
  const candidates=previewEntries.filter(entry=>!entry.deleted)
   .filter(entry=>!previewSettled.current.has(`${entry.id}:${entry.revision}`))
  if(!candidates.length)return
  const timer=setTimeout(()=>{
   void (async()=>{
    const preview=latest.current.preview
    if(!preview||cancelled)return
    for(const entry of candidates){
     if(cancelled)return
     const key=`${entry.id}:${entry.revision}`
     if(previewSettled.current.has(key))continue
     const url=await preview(entry).catch(()=>undefined)
     if(cancelled)return
     previewSettled.current.add(key)
     if(url&&alive.current)setPreviews(current=>({...current,[key]:url}))
    }
   })()
  },300)
  return()=>{cancelled=true;clearTimeout(timer)}
 },[ready,previewKey,section])
 function chooseSort(next:HomeSortKey){setSort(next);setDirection(defaultHomeSortDirection(next));setMenu(null)}
 function startNewFolder(parentId:string|null=folderId){folderCommit.current=false;folderRenameCommit.current=true;setFolderRenaming(null);setFolderDraft('');setFolderDraftParent(parentId)}
 function cancelNewFolder(){folderCommit.current=true;setFolderDraft(null);setFolderDraftParent(null)}
 function submitNewFolder(rawValue:string){
  if(folderCommit.current)return
  folderCommit.current=true
  const next=createHomeFolder(organization,rawValue,crypto.randomUUID(),folderDraftParent)
  if(rawValue.trim()&&next!==organization)commitOrganization(next)
  setFolderDraft(null);setFolderDraftParent(null)
 }
 function startFolderRename(folder:HomeFolder){
  folderRenameCommit.current=false
  setFolderRenaming({id:folder.id,name:folder.name});setMenu(null)
 }
 function cancelFolderRename(){folderRenameCommit.current=true;setFolderRenaming(null)}
 function commitFolderRename(id:string,rawValue:string){
  if(folderRenameCommit.current)return
  folderRenameCommit.current=true
  const next=renameHomeFolder(organization,id,rawValue)
  setFolderRenaming(null)
  if(next!==organization){commitOrganization(next);showNotice(text.homeFolderRenamed)}
 }
 function deleteFolder(id:string){
  const folder=organization.folders.find(item=>item.id===id)
  if(!folder)return
  const membership:Record<string,string>={}
  for(const [file,folderId] of Object.entries(organization.membership))if(folderId===id)membership[file]=folder.id
  const childFolderIds=organization.folders.filter(item=>item.parentId===id).map(item=>item.id)
  const promotedParentId=folder.parentId&&organization.folders.some(item=>item.id===folder.parentId)?folder.parentId:undefined
  const pinnedIndex=(organization.pinnedFolders??[]).indexOf(id)
  const pinned=pinnedIndex>=0
  commitOrganization(deleteHomeFolder(organization,id))
  showNotice(`${text.homeFolderDeleted} · ${folder.name}`,{folder,membership,childFolderIds,promotedParentId,pinned,pinnedIndex})
  if(folderId===id)setFolderId(null)
 }
 function undoFolderDelete(){
  if(!folderUndo)return
  const next=restoreHomeFolder(organization,folderUndo.folder,folderUndo.membership,{
   childFolderIds:folderUndo.childFolderIds,
   promotedParentId:folderUndo.promotedParentId,
   pinned:folderUndo.pinned,
   pinnedIndex:folderUndo.pinnedIndex,
  })
  if(next!==organization)commitOrganization(next)
  showNotice(text.homeFolderRestored)
 }
 function chooseSection(next:HomeSection){
  setSection(next);setFolderId(null);setQuery('');setFormat('all');setFolderDraft(null);folderCommit.current=false
  setSelected([]);anchor.current=null;shift.current=false;setMenu(null);setRenaming(null);setFolderRenaming(null)
 }
 function openFolder(id:string|null){
  setFolderId(id);setQuery('');setFormat('all');setFolderDraft(null);folderCommit.current=false
  setSelected([]);anchor.current=null;shift.current=false;setMenu(null);setRenaming(null);setFolderRenaming(null)
 }
 function toggleSelected(id:string,shiftKey:boolean){
  shift.current=false
  const next=nextHomeSelection(visibleSelected,orderedIds,id,shiftKey,anchor.current)
  anchor.current=next.anchor
  setSelected(next.selected)
 }
 const fileSections: HomeSection[] = ['recent','drafts','starred','trash']
 const showFiles=fileSections.includes(section)||(section==='projects'&&!!folderId)
 useLayoutEffect(()=>{
  setHomeScrollTop(0)
  if(filesRef.current)filesRef.current.scrollTop=0
 },[layout,section,folderId,query])
 useLayoutEffect(()=>{
  if(!showFiles)return
  const host=filesRef.current
  if(!host)return
  const measure=(width:number,height:number)=>{
   const nextColumns=layout==='list'?1:width>0?Math.max(1,Math.floor((width+HOME_GRID_GAP)/(HOME_GRID_MIN_CARD+HOME_GRID_GAP))):HOME_DEFAULT_COLUMNS
   setHomeColumns(prev=>prev===nextColumns?prev:nextColumns)
   if(height>0)setHomeViewportHeight(prev=>prev===height?prev:height)
  }
  const rect=host.clientWidth>0&&host.clientHeight>0?undefined:host.getBoundingClientRect()
  measure(host.clientWidth||rect?.width||0,host.clientHeight||rect?.height||0)
  if(typeof ResizeObserver!=='function')return
  const observer=new ResizeObserver(entries=>{const entry=entries[0];if(!entry)return;measure(entry.contentRect.width,entry.contentRect.height)})
  observer.observe(host)
  return()=>observer.disconnect()
 },[showFiles,layout,ordered.length])
 const virtualized=ordered.length>HOME_VIRTUAL_THRESHOLD
 const virtualColumnCount=layout==='list'?1:homeColumns
 const virtualRowHeight=layout==='list'?HOME_LIST_ROW_HEIGHT:HOME_GRID_ROW_HEIGHT
 const virtualGap=layout==='list'?HOME_LIST_GAP:HOME_GRID_GAP
 const virtualTotalRows=Math.ceil(ordered.length/virtualColumnCount)
 const virtualStartRow=virtualized?Math.min(Math.max(0,virtualTotalRows-1),Math.max(0,Math.floor(homeScrollTop/virtualRowHeight)-2)):0
 const virtualEndRow=virtualized?Math.min(virtualTotalRows,Math.max(virtualStartRow+1,Math.ceil((homeScrollTop+homeViewportHeight)/virtualRowHeight)+2)):virtualTotalRows
 const virtualStartIndex=virtualStartRow*virtualColumnCount
 const virtualEndIndex=Math.min(ordered.length,virtualEndRow*virtualColumnCount)
 const showSearch=showFiles||section==='projects'||section==='templates'||section==='libraries'
 const activeFolder=organization.folders.find(folder=>folder.id===folderId)
 const searchNeedle=query.trim().toLocaleLowerCase()
 const folderEntries=useMemo<Record<string,HomeEntry[]>>(() => {
  const grouped:Record<string,HomeEntry[]>={}
  for(const entry of entries){
   if(entry.deleted)continue
   const folder=organization.membership[entry.id]
   if(!folder)continue
   if(!grouped[folder])grouped[folder]=[]
   grouped[folder].push(entry)
  }
  for(const list of Object.values(grouped))list.sort((a,b)=>b.updatedAt-a.updatedAt)
  return grouped
 },[entries,organization.membership])
 const previewUrlFor=(entry:HomeEntry)=>previews[`${entry.id}:${entry.revision}`] ?? (isSafeHomeThumbnail(entry.thumbnail) ? entry.thumbnail : undefined) ?? homeMeta.thumbnails[entry.id]
 const folderById=useMemo(()=>new Map(organization.folders.map(folder=>[folder.id,folder])),[organization.folders])
 const folderParentId=(folder:HomeFolder)=>folder.parentId&&folderById.has(folder.parentId)?folder.parentId:null
 const folderDepth=(id:string)=>{let depth=0;let current=folderById.get(id);const seen=new Set<string>();while(current&&!seen.has(current.id)){seen.add(current.id);const parent=folderParentId(current);if(!parent)break;depth++;current=folderById.get(parent)}return depth}
 const folderTrail=(id:string)=>{const trail:HomeFolder[]=[];let current=folderById.get(id);const seen=new Set<string>();while(current&&!seen.has(current.id)){seen.add(current.id);trail.unshift(current);const parent=folderParentId(current);current=parent?folderById.get(parent):undefined}return trail}
 const folderMatchesQuery=(folder:HomeFolder):boolean=>{
  if(!searchNeedle)return true
  if(folder.name.toLocaleLowerCase().includes(searchNeedle))return true
  if((folderEntries[folder.id] ?? []).some(entry=>entry.name.toLocaleLowerCase().includes(searchNeedle)))return true
  return organization.folders.some(child=>folderParentId(child)===folder.id&&folderMatchesQuery(child))
 }
 const flattenFolders=(parentId:string|null):HomeFolder[]=>organization.folders.flatMap(folder=>
  folderParentId(folder)===parentId?[folder,...flattenFolders(folder.id)]:[])
 const visibleFolders=(folderId
  ? organization.folders.filter(folder=>folderParentId(folder)===folderId)
  : flattenFolders(null)).filter(folderMatchesQuery)
 const pinnedFolders=(organization.pinnedFolders ?? []).flatMap(id => {
  const folder=organization.folders.find(item=>item.id===id)
  return folder ? [folder] : []
 })
 const startNewDesign=async () => {
  const activeId=activeFolder?.id ?? null
  const result=await onNew(activeId)
  if(typeof result==='string' && activeId){
   commitOrganization(moveHomeEntries(organization,[result],activeId))
  }
  return result!==false
 }
 function archiveDragOver(event:React.DragEvent<HTMLElement>, target:string){
  const internal=draggingEntry!==null || Boolean(readHomeEntryDrag(event.dataTransfer))
  if(!internal || disabled)return
  event.preventDefault();event.stopPropagation()
  if(event.dataTransfer)event.dataTransfer.dropEffect='move'
  setDropTarget(target)
 }
 function archiveDrop(event:React.DragEvent<HTMLElement>, target:string){
  const internal=draggingEntry!==null || Boolean(readHomeEntryDrag(event.dataTransfer))
  if(!internal)return
  event.preventDefault();event.stopPropagation()
  const id=readHomeEntryDrag(event.dataTransfer) ?? draggingEntry
  setDropTarget(null);setDraggingEntry(null)
  if(disabled || !id || !entries.some(entry=>!entry.deleted && entry.id===id))return
  if(target==='trash'){
   if(section!=='trash')void operate(()=>trashIds([id],false))
   return
  }
  if(!target.startsWith('folder:'))return
  const folder=organization.folders.find(item=>`folder:${item.id}`===target)
  if(!folder)return
  commitOrganization(moveHomeEntries(organization,[id],folder.id))
  showNotice(`${text.homeMovedToFolder} · ${folder.name}`)
 }
 function openPinnedFolder(id:string){
  chooseSection('projects');setFolderId(id)
 }
 const filteredTemplates=homeTemplates.filter(template=>template.name.toLocaleLowerCase().includes(searchNeedle)||text[templateLabel(template.id)].toLocaleLowerCase().includes(searchNeedle))
 const templateSectionLabels=figmaTemplateSectionLabels(locale)
 // eslint-disable-next-line react-hooks/exhaustive-deps
 const templateSummaries=useMemo(()=>figmaTemplateSummaries(locale).filter(item=>!searchNeedle||item.name.toLocaleLowerCase().includes(searchNeedle)||item.description.toLocaleLowerCase().includes(searchNeedle)),[locale,searchNeedle,templateVersion])
 const filteredDesignTemplates=useMemo(()=>designTemplateSummaries(locale).filter(item=>!searchNeedle||item.name.toLocaleLowerCase().includes(searchNeedle)||item.description.toLocaleLowerCase().includes(searchNeedle)),[locale,searchNeedle])
 const mergedLibraries = useMemo<HomeLibraryEntry[]>(() => {
  const byKey = new Map<string, HomeLibraryEntry>()
  for (const entry of builtinSketchLibraries) {
   byKey.set(entry.id.toLowerCase(), {
    id: entry.id,
    name: builtinSketchLibraryName(entry.id, locale),
    version: entry.version,
    sourceName: homeTemplateCopy[locale].builtinLibrary,
    enabled: undefined,
    installed: false,
    canOpen: true,
    builtin: true,
   })
  }
  for (const record of persistedLibraries) {
   const source = sketchLibrarySourceFile(record.id, record.digest)
   byKey.set(record.id.toLowerCase(), {
    id: record.id,
    name: record.name,
    version: record.version,
    sourceName: record.sourceName,
    enabled: record.enabled,
    canOpen: Boolean(record.workingId || record.packageJson || source?.file || source?.workingId),
   })
  }
  for (const library of libraries) {
   const key = library.id.toLowerCase()
   const existing = byKey.get(key)
   byKey.set(key, {
    ...existing,
    ...library,
    name: existing?.builtin ? existing.name : library.name || existing?.name || library.id,
    version: library.version ?? existing?.version,
    sourceName: existing?.builtin ? existing.sourceName : library.sourceName ?? existing?.sourceName,
    enabled: library.enabled ?? existing?.enabled,
    installed: library.installed ?? true,
    canOpen: library.canOpen ?? existing?.canOpen ?? false,
    builtin: existing?.builtin ?? false,
   })
  }
  return [...byKey.values()].sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
 }, [libraries, locale, persistedLibraries])
 const filteredLibraries=mergedLibraries.filter(library=>library.name.toLocaleLowerCase().includes(searchNeedle)||(library.sourceName?.toLocaleLowerCase().includes(searchNeedle)??false))
 async function trashIds(ids:string[],restore:boolean):Promise<boolean|'handled'>{
  const op=restore?latest.current.ops?.restore:latest.current.ops?.trash
  const targets=ids.filter(id=>orderedIdSet.has(id))
  if(!op||!targets.length)return false
  // Atomic pre-validation (AGENTS.md Rule 3): fail closed BEFORE mutating any
  // document if the selection contains any open tab (active or background) or a stale ID.
  if(!restore&&targets.some(id=>openIdSet.has(id))){
   showNotice(text.trashCurrentDesignHint)
   return 'handled'
  }
  const allEntries=[...entries,...deletedEntries]
  const resolved:HomeEntry[]=[]
  for(const id of targets){
   const entry=allEntries.find(item=>item.id===id&&Boolean(item.deleted)===restore)
   if(!entry)return false
   resolved.push(entry)
  }
  const completed=new Set<string>()
  try{
   for(const entry of resolved){
    if(!await op(entry.id,entry.revision))return false
    completed.add(entry.id)
   }
   setSelected([])
   return true
  }finally{
   if(completed.size>0&&completed.size<resolved.length){
    setSelected(current=>current.filter(id=>!completed.has(id)))
   }
  }
 }
 const handleDrop = (event: React.DragEvent<HTMLElement>) => {
  event.preventDefault()
  setDragOver(false)
  setDraggingEntry(null)
  setDropTarget(null)
  if (disabled) return
  const dropped = [...(event.dataTransfer?.files ?? [])]
  if (!dropped.length) return
  const supported = dropped.filter(isSupportedHomeDropFile)
  if (!supported.length) {
   setError(locale === 'en' ? 'Unsupported file format. Drop .fd, .fig, .sketch, .svg, .pdf, or .json files.' : '不支持的文件格式，请拖入 .fd、.fig、.sketch、.svg、.pdf 或 .json 设计文件。')
   return
  }
  if (onDropFiles) {
   // Pass every dropped file so App can open all supported designs and report
   // skipped mixed files through the active editor, even after Home unmounts.
   void run(async () => (await onDropFiles(dropped)) ?? 'pending')
  }
 }
 function renderEntry(entry:HomeEntry,virtualIndex?:number){
    const when = formatLocalTimestamp(entry.updatedAt, locale)
    const meta = locale === 'en' ? `Version ${entry.revision} · Updated ${when}` : `版本 ${entry.revision} · 更新于 ${when}`
    const editing = renaming?.id === entry.id ? renaming : null
    const current = source.currentId === entry.id
    const isOpen = openIdSet.has(entry.id)
    const entryFormat = homeFileFormat(entry.name, entry.format ?? homeMeta.formats[entry.id])
    const starred=starredSet.has(entry.id)
    const pinnedDocument=pinnedDocumentSet.has(entry.id)
    const menuOpen=menu?.id===entry.id
    const previewUrl = previewUrlFor(entry)
    const card = <><span className="local-home-placeholder" aria-hidden="true">{previewUrl?<img className="local-home-thumb" alt="" src={previewUrl}/>:<FileMark kind={entryFormat} size={40}/>}<span className="local-home-format-badge">.{entryFormat}</span>{(pinnedDocument||starred)&&<span className="local-home-corner-badges" data-testid="home-entry-badges">{pinnedDocument&&<span className="local-home-star-badge local-home-pin-badge" data-testid="home-entry-pinned" title={text.homePinDocument}><Pin size={12} fill="currentColor" aria-hidden="true"/></span>}{starred&&<span className="local-home-star-badge" data-testid="home-entry-starred" title={text.homeStarred}><Star size={12} fill="currentColor" aria-hidden="true"/></span>}</span>}</span>
     <span className="local-home-file-meta">
      {editing
       ?<input className="local-home-rename" aria-label={text.renameDesignField} defaultValue={editing.name} autoFocus
         onCompositionStart={()=>{composing.current=true}} onCompositionEnd={()=>{composing.current=false}}
         onKeyDown={e=>{if(composing.current||e.nativeEvent.isComposing)return
          if(e.key==='Enter'&&!e.repeat){e.preventDefault();commitRename(entry.id,e.currentTarget.value)}
          if(e.key==='Escape'){e.preventDefault();e.stopPropagation();setRenaming(null)}}}
         onBlur={e=>{const input=e.currentTarget;if(!deferBlurForEditableContextMenu(e,()=>commitRename(entry.id,input.value)))commitRename(entry.id,input.value)}}/>
       :<strong title={entry.name}>{entry.name}</strong>}
      <small>{meta}</small>
     </span></>
    const ops=latest.current.ops
    const column=virtualIndex===undefined?0:virtualIndex%virtualColumnCount
    const row=virtualIndex===undefined?0:Math.floor(virtualIndex/virtualColumnCount)
    const virtualStyle=virtualIndex===undefined||!virtualized?undefined:layout==='list'
     ?{position:'absolute' as const,top:row*virtualRowHeight,left:0,width:'100%',height:virtualRowHeight-virtualGap}
     :{position:'absolute' as const,top:row*virtualRowHeight,left:`calc(${(column*100)/virtualColumnCount}% + ${(column*virtualGap)/virtualColumnCount}px)`,width:`calc(${100/virtualColumnCount}% - ${(virtualGap*(virtualColumnCount-1))/virtualColumnCount}px)`,height:virtualRowHeight-virtualGap}
    return <div className="local-home-entry" key={entry.id} style={virtualStyle} data-selected={visibleSelectedSet.has(entry.id)||undefined} data-starred={starred?'true':undefined} data-pinned={pinnedDocument?'true':undefined} data-menu-open={menuOpen?'true':undefined} onContextMenu={e=>{
      if(disabled||(e.target as Element|null)?.closest?.('.local-home-rename'))return
      e.preventDefault()
      openEntryMenu(entry.id,'cursor',e.clientX,e.clientY,e.currentTarget.querySelector<HTMLButtonElement>('.local-home-entry-menu'))
    }}>
    <input className="local-home-select" type="checkbox" aria-label={`${text.homeSelectEntry} ${entry.name}`} checked={visibleSelectedSet.has(entry.id)}
      onMouseDown={e=>{shift.current=e.shiftKey}}
      onKeyDown={e=>{if(e.key===' '||e.key==='Enter')shift.current=e.shiftKey}}
      onBlur={()=>{shift.current=false}}
      onChange={()=>{const range=shift.current;shift.current=false;toggleSelected(entry.id,range)}}/>
    {editing ? <div className="local-home-file">{card}</div> :
      <button type="button" className="local-home-file" aria-current={current||undefined} disabled={disabled}
        draggable={!disabled&&!entry.deleted}
        onDragStart={e=>{
          if(disabled||entry.deleted||!writeHomeEntryDrag(e.dataTransfer,entry.id)){e.preventDefault();return}
          e.stopPropagation()
          setDraggingEntry(entry.id);setDropTarget(null)
        }}
        onDragEnd={()=>{setDraggingEntry(null);setDropTarget(null)}}
        onClick={e=>{
          if(e.metaKey||e.ctrlKey||e.shiftKey){e.preventDefault();toggleSelected(entry.id,e.shiftKey);return}
          anchor.current=entry.id
          setSelected([entry.id])
        }}
        onDoubleClick={e=>{
          if(disabled||entry.deleted)return
          e.preventDefault();anchor.current=entry.id;setSelected([entry.id])
          void run(()=>latest.current.open(entry.id))
        }}
        onAuxClick={e=>{if(e.button!==1||disabled||entry.deleted)return;e.preventDefault();anchor.current=entry.id;setSelected([entry.id]);void run(()=>latest.current.open(entry.id))}}>{card}</button>}
    {!disabled&&<button type="button" className="local-home-entry-menu" aria-label={`${text.designEntryActions} · ${entry.name}`} aria-haspopup="menu" aria-expanded={menu?.id===entry.id}
      onClick={e=>{if(menu?.id===entry.id&&menu.anchor==='button')dismissEntryMenu(true);else openEntryMenu(entry.id,'button',0,0,e.currentTarget)}}><MoreVertical size={16}/></button>}
    {menu?.id===entry.id&&<div ref={entryMenu} role="menu" className="local-home-entry-actions" data-anchor={menu.anchor} style={menu.anchor==='cursor'?(() => { const s = typeof getComputedStyle==='function'&&typeof document!=='undefined' ? parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--workspace-ui-scale')) : 1; const scale = Number.isFinite(s)&&s>0?s:1; return {position:'fixed',left:Number.isFinite(menu.x)?menu.x/scale:MENU_VIEWPORT_PAD,top:Number.isFinite(menu.y)?menu.y/scale:MENU_VIEWPORT_PAD,right:'auto',bottom:'auto'} })():undefined} aria-label={`${text.designEntryActions} · ${entry.name}`}
      onKeyDown={onMenuKeyDown} onBlur={e=>{
       if(e.relatedTarget instanceof Node&&e.relatedTarget!==entryMenuTrigger.current&&!e.currentTarget.contains(e.relatedTarget))dismissEntryMenu(false)
      }}>
     {!entry.deleted&&<button type="button" role="menuitem" tabIndex={-1} onClick={()=>{setMenu(null);void run(()=>latest.current.open(entry.id))}}>{text.openDesignEntry}</button>}
     {!entry.deleted&&latest.current.openInNewTab&&<button type="button" role="menuitem" tabIndex={-1} data-home-command="open-new-tab" onClick={()=>{
      setMenu(null)
      void operate(async()=>{
        const ok=await latest.current.openInNewTab?.(entry.id,entry.name)
        if(ok)showNotice(locale==='en'?`Opened “${entry.name}” in a new tab`:`已在新标签页中打开“${entry.name}”`)
        return ok??false
      })
     }}>{locale==='en'?'Open in New Tab':'在新标签页中打开'}</button>}
     {ops?.rename&&!entry.deleted&&<button type="button" role="menuitem" tabIndex={-1} disabled={isOpen} title={isOpen?text.renameCurrentDesignHint:undefined} aria-description={isOpen?text.renameCurrentDesignHint:undefined}
      onClick={()=>{if(isOpen)return;setRenaming({id:entry.id,name:entry.name});setMenu(null)}}>{text.renameDesignEntry}</button>}
     {ops?.duplicate&&!entry.deleted&&<button type="button" role="menuitem" tabIndex={-1} onClick={()=>{setMenu(null);void operate(()=>ops.duplicate!(entry.id))}}>{text.duplicateDesignEntry}</button>}
     {!entry.deleted&&<button type="button" role="menuitem" tabIndex={-1} data-home-command="pin-document" onClick={()=>{setMenu(null);togglePinnedDocument(entry.id)}}>{pinnedDocument?text.homeUnpinDocument:text.homePinDocument}</button>}
     {!entry.deleted&&<button type="button" role="menuitem" tabIndex={-1} onClick={()=>{setMenu(null);commitOrganization(toggleHomeStar(organization,entry.id))}}>{starred?text.homeUnstarEntry:text.homeStarEntry}</button>}
     {!entry.deleted&&organization.folders.map(folder=><button key={folder.id} type="button" role="menuitem" tabIndex={-1} onClick={()=>{setMenu(null);commitOrganization(moveHomeEntries(organization,[entry.id],folder.id))}}>{text.homeMoveToFolder} · {folder.name}</button>)}
     {!entry.deleted&&organization.membership[entry.id]&&<button type="button" role="menuitem" tabIndex={-1} onClick={()=>{setMenu(null);commitOrganization(moveHomeEntries(organization,[entry.id],null))}}>{text.homeRemoveFromFolder}</button>}
     {ops?.exportFile&&!entry.deleted&&<button type="button" role="menuitem" tabIndex={-1} onClick={()=>{setMenu(null);void operate(()=>ops.exportFile!(entry.id,entry.revision))}}>{text.homeExportEntry}</button>}
     {ops?.reveal&&!entry.deleted&&<button type="button" role="menuitem" tabIndex={-1} onClick={()=>{setMenu(null);void operate(async()=>{const ok=await ops.reveal!(entry.id);if(ok)showNotice(revealDone);return ok})}}>{revealLabel}</button>}
     {entry.deleted&&ops?.restore&&<button type="button" role="menuitem" tabIndex={-1} onClick={()=>{setMenu(null);void operate(async()=>{const ok=await ops.restore!(entry.id,entry.revision);if(ok)setSelected(current=>current.filter(id=>id!==entry.id));return ok})}}>{text.homeRestoreEntry}</button>}
     {entry.deleted&&ops?.purge&&<button type="button" role="menuitem" tabIndex={-1} onClick={()=>{setMenu(null);confirmTrashReturn.current=entryMenuTrigger.current;setConfirmTrash({kind:'purge',id:entry.id})}}>{locale==='en'?'Delete permanently':'永久删除'}</button>}
     {!entry.deleted&&ops?.trash&&<button type="button" role="menuitem" tabIndex={-1} disabled={isOpen} title={isOpen?text.trashCurrentDesignHint:undefined} aria-description={isOpen?text.trashCurrentDesignHint:undefined}
      onClick={()=>{if(isOpen)return;setMenu(null);void operate(async()=>{const ok=await ops.trash!(entry.id,entry.revision);if(ok)setSelected(current=>current.filter(id=>id!==entry.id));return ok})}}>{text.trashDesignEntry}</button>}
    </div>}
   </div>
 }
 const filtered=Boolean(query.trim())||format!=='all'
 return <section ref={root} className="local-home" data-local-drop-zone="true" data-ui-mode={uiMode} data-drop-active={dragOver ? 'true' : undefined} aria-label={text.localDesignHome} aria-busy={loading||working||!ready} onKeyUp={e=>e.stopPropagation()} onClick={e=>{if(menu&&!(e.target instanceof Element&&e.target.closest('.local-home-entry-menu,.local-home-entry-actions')))dismissEntryMenu(false)}} onKeyDown={onHomeKeyDown} onDragOver={e=>{e.preventDefault();if(!disabled&&!draggingEntry)setDragOver(true)}} onDragLeave={e=>{if(e.currentTarget===e.target)setDragOver(false)}} onDrop={handleDrop}>
  <aside className="local-home-sidebar"><div className="local-home-brand"><img className="brand-mark" src={webPath('/branding/futureox-desgin.svg')} width="28" height="28" alt="" /><strong>Futureox Design</strong></div><div className="local-home-identity"><span aria-hidden="true">{text.localUserInitial}</span><div><strong>{text.localUser}</strong><small>{text.localWorkspace}</small></div></div>
   <nav aria-label={text.homeSections}>{SECTIONS.map(id=>{const Icon=sectionIcon(id);const trashDrop=id==='trash';return <button key={id} type="button" data-home-section={id} aria-current={section===id?'page':undefined} data-home-drop-target={trashDrop?'trash':undefined} data-drop-active={trashDrop&&dropTarget==='trash'?'true':undefined} onDragOver={trashDrop?e=>archiveDragOver(e,'trash'):undefined} onDrop={trashDrop?e=>archiveDrop(e,'trash'):undefined} onClick={()=>chooseSection(id)}><Icon size={16}/>{id==='recent'?text.homeRecent:sectionTitle[id]}</button>})}</nav>
   {pinnedFolders.length>0&&<nav className="local-home-pinned" aria-label={text.homePinnedProjects}>
    {pinnedFolders.map(folder=><button key={folder.id} type="button" data-home-pinned-folder={folder.id} data-home-drop-target={`folder:${folder.id}`} data-drop-active={dropTarget===`folder:${folder.id}`?'true':undefined} onDragOver={e=>archiveDragOver(e,`folder:${folder.id}`)} onDrop={e=>archiveDrop(e,`folder:${folder.id}`)} onClick={()=>openPinnedFolder(folder.id)}><Folder size={16}/>{folder.name}</button>)}
   </nav>}
   <nav aria-label={text.settingsTitle}>
    <button type="button" data-home-nav="settings" disabled={working || (ready && busy)} onClick={onSettings}><Settings size={16}/>{text.settingsTitle}</button>
   </nav>
   <p>{text.localIdentityNote}</p>
  </aside>
  <div className="local-home-content"><header><div><h1>{sectionTitle[section]}</h1><p>{section==='recent'?savedWhere:section==='projects'?text.homeProjectsNote:section==='templates'?text.homeTemplatesNote:section==='libraries'?text.homeLibrariesNote:section==='drafts'?text.homeEmptyDrafts:section==='trash'?text.homeTrashNote:savedWhere}</p></div><button type="button" disabled={disabled} title={continueLabel} onClick={continueEditing}><span>{continueLabel}</span></button></header>
   {chooseLayout && <div className="local-home-layout-choice">
    <span>{locale === 'en' ? 'Workspace layout' : '工作区布局'}</span>
    <UiModeSwitch disabled={busy || working} />
   </div>}
   <div className="local-home-actions">
    <button type="button" data-testid="home-new-design" disabled={disabled} onClick={()=>void run(startNewDesign)}><Plus size={17}/>{text.newDesign}</button>
    {onNewSpecification && <button type="button" data-testid="home-new-specification" disabled={disabled}
      onClick={() => void run(onNewSpecification)}><FileText size={17}/>{specificationText[locale].create}</button>}
    <button type="button" disabled={disabled} onClick={()=>void run(onOpenFile)}><FolderOpen size={17}/>{text.openDesignFile}</button>
   </div>
   {draggingEntry&&showFiles&&organization.folders.length>0&&<div className="local-home-drop-targets" data-testid="home-drop-folders"><span>{text.homeDragToFolder}</span>{organization.folders.map(folder=><button key={folder.id} type="button" data-home-drop-folder={folder.id} data-drop-active={dropTarget===`folder:${folder.id}`?'true':undefined} onDragOver={e=>archiveDragOver(e,`folder:${folder.id}`)} onDrop={e=>archiveDrop(e,`folder:${folder.id}`)}>{folder.name}</button>)}</div>}
   {section==='trash'&&<div className="local-home-actions">
    <button type="button" className="danger local-home-empty-trash" data-destructive="true" data-testid="home-empty-trash" disabled={disabled||!deletedEntries.length||!ordered.length||!source.ops?.emptyTrash}
      onClick={event=>{confirmTrashReturn.current=event.currentTarget;setConfirmTrash({kind:'empty'})}}>{text.homeEmptyTrashAction}</button>
   </div>}
   {confirmTrash&&<HomeTrashConfirm kind={confirmTrash.kind} count={confirmTrash.kind==='purge-selected'?confirmTrash.ids.length:undefined} locale={locale} returnFocus={confirmTrashReturn.current}
     folderName={confirmTrash.kind==='folder'?organization.folders.find(folder=>folder.id===confirmTrash.id)?.name:undefined}
     onCancel={()=>setConfirmTrash(null)} onConfirm={()=>{
      const choice=confirmTrash
      setConfirmTrash(null)
      if(choice.kind==='folder'){deleteFolder(choice.id);return}
      void operate(async()=>{
        if(choice.kind==='empty'){
          const listedIds=deletedHasMore?await collectDeletedIds().catch(()=>[]):[]
          const result=await latest.current.ops?.emptyTrash?.()
          if(!result)return false
          if(result.purged>0){
           const purgedIds=[...new Set([...(result.purgedIds??[]),...listedIds,...deletedEntries.filter(entry=>entry.deleted).map(entry=>entry.id)])]
           if(purgedIds.length){setSelected(current=>current.filter(id=>!purgedIds.includes(id)));commitOrganization(removeHomeEntries(organization,purgedIds))}
           showNotice(locale==='en'
            ? `${result.purged} designs permanently deleted${result.reclaimedBytes>0?` · ${Math.round(result.reclaimedBytes/1024)} KB reclaimed`:''}${result.warning?' · Space was not reclaimed; free disk space and retry':''}`
            : `已永久删除 ${result.purged} 个设计${result.reclaimedBytes>0?` · 回收 ${Math.round(result.reclaimedBytes/1024)} KB`:''}${result.warning?' · 尚未回收磁盘空间，请清理空间后重试':''}`)
          }
          return result.purged>0
        }
        if(choice.kind==='purge-selected'){
          const targets=deletedEntries.filter(entry=>entry.deleted&&choice.ids.includes(entry.id))
          if(!targets.length)return false
          const purged:string[]=[]
          try{
           for(const entry of targets){
            const ok=await latest.current.ops?.purge?.(entry.id,entry.revision)
            if(!ok)return false
            purged.push(entry.id)
           }
           return purged.length>0
          }finally{
           if(purged.length){setSelected(current=>current.filter(id=>!purged.includes(id)));commitOrganization(removeHomeEntries(organization,purged))}
          }
        }
        const entry=deletedEntries.find(item=>item.id===choice.id)
        if(!entry)return false
        const ok=!!(await latest.current.ops?.purge?.(entry.id,entry.revision))
        if(ok){setSelected(current=>current.filter(id=>id!==entry.id));commitOrganization(removeHomeEntries(organization,[entry.id]))}
        return ok
      })
     }}/>}
   {(error||importError)&&<p role="alert" className="local-home-error">{shown(error||importError||'')}</p>}{notice&&<p role="status" className="local-home-notice">{shown(notice)}{folderUndo&&<button type="button" className="local-home-undo" data-home-command="undo-folder-delete" onClick={undoFolderDelete}>{text.homeUndo}</button>}</p>}
   {!ready&&<p className="activity-line" role={startupError?"alert":"status"}>{shown(startupError||"正在读取本机设计…")} {shown("文档操作暂不可用，仍可调整本机设置。")}{!startupError&&<span className="activity-track" aria-hidden="true"><i/></span>}</p>}
   {showSearch&&<div className="local-home-filter"><label><Search size={16}/><input ref={search} aria-label={text.searchRecentDesigns} placeholder={text.searchDesignNames} value={query} onChange={e=>setQuery(e.target.value)}/></label>{showFiles&&<><button type="button" disabled={loading||disabled} onClick={()=>void (section==='trash'&&(source.listDeletedPage??source.listDeleted??source.listTrash)?reloadDeleted(undefined,Math.max(RECENT_LIMIT,deletedEntries.length)):refresh(false,false,undefined,Math.max(RECENT_LIMIT,entries.length)))}>{text.refresh}</button><AppSelect<'all'|'fd'|'fig'|'sketch'> ariaLabel={text.homeFormatFilter} value={format} onChange={setFormat} minMenuWidth={120} options={[{value:'all',label:text.homeFormatAll},{value:'fd',label:'.fd'},{value:'fig',label:'.fig'},{value:'sketch',label:'.sketch'}]}/><div role="group" aria-label={text.fileDisplay}><button type="button" aria-label={text.gridDisplay} aria-pressed={layout==='grid'} onClick={()=>setLayout('grid')}><Grid2X2 size={17}/></button><button type="button" aria-label={text.listDisplay} aria-pressed={layout==='list'} onClick={()=>setLayout('list')}><List size={17}/></button></div><div role="group" className="local-home-sort" aria-label={text.sortDesigns}><button type="button" aria-pressed={sort==='updated'} onClick={()=>chooseSort('updated')}>{text.sortByUpdated}</button><button type="button" aria-pressed={sort==='created'} data-home-sort="created" onClick={()=>chooseSort('created')}>{text.sortByCreated}</button><button type="button" aria-pressed={sort==='name'} onClick={()=>chooseSort('name')}>{text.sortByName}</button><button type="button" data-home-sort-direction={direction} aria-pressed={direction==='asc'} onClick={()=>setDirection(value=>value==='asc'?'desc':'asc')}>{direction==='asc'?text.homeSortAscending:text.homeSortDescending}</button></div></>}</div>}
   {section==='templates'&&<>
    <div className="local-home-templates" aria-label={text.homeTemplates}>{filteredTemplates.length?filteredTemplates.map(template=><button key={template.id} type="button" data-home-template={template.id} disabled={disabled||!onCreateTemplate} onClick={()=>void run(()=>onCreateTemplate!(template.id))}><span className="local-home-placeholder" aria-hidden="true"><TemplatePreview id={template.id} locale={locale}/></span><span className="local-home-file-meta"><strong>{text[templateLabel(template.id)]}</strong><small>{'sizes' in template?template.sizes.join(' · '):`${template.width} × ${template.height}`}</small></span></button>):!filteredDesignTemplates.length&&!templateSummaries.length&&<p className="local-home-empty">{text.noMatchingDesigns}</p>}</div>
    {filteredDesignTemplates.length>0&&<section className="figma-template-library design-template-library" data-testid="design-template-library" aria-label={homeTemplateCopy[locale].designTemplates}>
      <h3>{homeTemplateCopy[locale].designTemplates}</h3>
      <div className="local-home-templates">{filteredDesignTemplates.map(item=><button key={item.id} type="button" data-home-template={item.id} data-template-category="design" disabled={disabled||!onCreateTemplate} onClick={()=>{if(onCreateTemplate)void run(()=>onCreateTemplate(item.id))}}><span className="local-home-placeholder" aria-hidden="true"><TemplatePreview id={item.id} locale={locale}/></span><span className="local-home-file-meta"><strong>{item.name}</strong><small>{item.description}</small></span></button>)}</div>
    </section>}
    {onSaveTemplate&&<form className="local-home-template-save" onSubmit={event=>{event.preventDefault();if(disabled||working||!templateName.trim())return;void onSaveTemplate(templateName).then(ok=>{if(ok){setTemplateName('');showNotice(templateSectionLabels.saved);setTemplateVersion(value=>value+1)}})}}><input aria-label={templateSectionLabels.saveName} placeholder={templateSectionLabels.saveName} value={templateName} disabled={disabled||working} onChange={event=>setTemplateName(event.target.value)}/><button type="submit" disabled={disabled||working||!templateName.trim()}>{templateSectionLabels.save}</button></form>}
    {templateSummaries.length>0&&<section className="figma-template-library" data-testid="figma-template-library" aria-label={templateSectionLabels.library}>
      <h3>{templateSectionLabels.library}</h3>
      <div className="local-home-templates">{templateSummaries.map(item=><button key={item.id} type="button" data-home-template={item.id} data-template-category={item.category} disabled={disabled||!onCreateTemplate} onClick={()=>void run(()=>onCreateTemplate!(item.id))}><span className="local-home-placeholder" aria-hidden="true"><TemplatePreview id={item.id} locale={locale}/></span><span className="local-home-file-meta"><strong>{item.name}</strong><small>{item.description}</small></span></button>)}</div>
    </section>}
   </>}
   {section==='libraries'&&<div className="local-home-libraries" aria-label={text.homeLibraries}>
    {onManageLibraries&&<div className="local-home-library-toolbar"><button type="button" data-home-library-action="manage-all" disabled={disabled} onClick={onManageLibraries}>{text.homeManageLibraries}</button></div>}
    {!mergedLibraries.length?<p className="local-home-empty">{text.homeLibrariesEmpty}</p>:filteredLibraries.length?filteredLibraries.map(library=><div className="local-home-folder" key={library.id} data-home-library-id={library.id} data-builtin-library={library.builtin ? 'true' : undefined}>
     <Library size={16}/>
     <div className="local-home-library-meta">
      <strong>{library.name}</strong>
      <small>
       {[library.version?`v${library.version}`:'',library.installed?text.homeLibraryInstalled:'',library.enabled?text.homeLibraryEnabled:'',library.sourceName||''].filter(Boolean).join(' · ')}
      </small>
     </div>
     <div className="local-home-library-actions">
      {onOpenLibrary&&<button type="button" data-home-library-action="open" disabled={disabled||!library.canOpen} onClick={()=>void run(async()=>(await onOpenLibrary(library.id))!==false)}>{text.homeOpenLibrary}</button>}
      {onManageLibraries&&<button type="button" data-home-library-action="manage" disabled={disabled} onClick={onManageLibraries}>{text.homeManageLibraries}</button>}
     </div>
    </div>):<p className="local-home-empty">{text.noMatchingDesigns}</p>}
   </div>}
   {section==='projects'&&<div className="local-home-folders" aria-label={text.homeProjects}>
    <div className="local-home-folder-create">{folderDraft===null?<button type="button" disabled={disabled} title={folderId?text.homeNestedFolder:undefined} aria-label={folderId?`${text.homeNewFolder} · ${text.homeNestedFolder}`:undefined} onClick={()=>startNewFolder(folderId)}>{text.homeNewFolder}</button>:<input aria-label={text.homeFolderName} title={folderId?text.homeNestedFolder:undefined} value={folderDraft} autoFocus onChange={e=>setFolderDraft(e.target.value)} onKeyDown={e=>{if(e.nativeEvent.isComposing||e.nativeEvent.keyCode===229)return;if(e.key==='Enter'&&!e.repeat){e.preventDefault();submitNewFolder(e.currentTarget.value)}if(e.key==='Escape'){e.preventDefault();e.stopPropagation();cancelNewFolder()}}} onBlur={e=>{const input=e.currentTarget;if(!deferBlurForEditableContextMenu(e,()=>submitNewFolder(input.value)))submitNewFolder(input.value)}}/>}</div>
    {visibleFolders.map(folder=>{const renamingFolder=folderRenaming?.id===folder.id;const members=folderEntries[folder.id] ?? [];const pinned=(organization.pinnedFolders ?? []).includes(folder.id);const dropKey=`folder:${folder.id}`;const depth=folderId?0:folderDepth(folder.id);return <div className="local-home-folder" key={folder.id} data-folder-id={folder.id} data-folder-depth={depth} data-parent-folder-id={folderParentId(folder) ?? ''} style={depth?{paddingLeft:depth*18}:undefined} data-home-drop-target={dropKey} data-drop-active={dropTarget===dropKey?'true':undefined} onDragOver={e=>archiveDragOver(e,dropKey)} onDrop={e=>archiveDrop(e,dropKey)}>
     {renamingFolder?<input className="local-home-folder-rename" aria-label={`${text.homeFolderName} · ${folder.name}`} value={folderRenaming?.name ?? ''} autoFocus
       onChange={e=>setFolderRenaming({id:folder.id,name:e.target.value})}
       onKeyDown={e=>{if(e.nativeEvent.isComposing||e.nativeEvent.keyCode===229)return;if(e.key==='Enter'&&!e.repeat){e.preventDefault();commitFolderRename(folder.id,e.currentTarget.value)}if(e.key==='Escape'){e.preventDefault();e.stopPropagation();cancelFolderRename()}}}
       onBlur={e=>{const input=e.currentTarget;if(!deferBlurForEditableContextMenu(e,()=>commitFolderRename(folder.id,input.value)))commitFolderRename(folder.id,input.value)}}/>
      :<button type="button" onClick={()=>openFolder(folder.id)}><Folder size={16}/><span className="local-home-folder-meta"><strong>{folder.name}</strong><small>{members.length} {members.length===1?text.homeFolderDesignUnitOne:text.homeFolderDesignUnitMany}</small></span><span className="local-home-folder-preview" data-testid="home-folder-preview" aria-hidden="true">{members.length?members.slice(0,3).map(member=>{const url=previewUrlFor(member);const format=homeFileFormat(member.name,member.format??homeMeta.formats[member.id]);return <span className="local-home-folder-thumb" key={member.id}>{url?<img src={url} alt=""/>:<FileMark kind={format} size={16}/>}</span>}):<span className="local-home-folder-thumb local-home-folder-thumb-empty"><Folder size={14}/></span>}</span></button>}
     <button type="button" aria-label={`${pinned?text.homeUnpinFolder:text.homePinFolder} · ${folder.name}`} aria-pressed={pinned} disabled={disabled||renamingFolder} onClick={()=>commitOrganization(toggleHomePin(organization,folder.id))}><Pin size={14}/></button>
     <button type="button" aria-label={`${text.homeRenameFolder} · ${folder.name}`} disabled={disabled||renamingFolder} onClick={()=>startFolderRename(folder)}>{text.homeRenameFolder}</button>
     <button type="button" aria-label={`${text.homeDeleteFolder} · ${folder.name}`} disabled={disabled||renamingFolder} onClick={e=>{confirmTrashReturn.current=e.currentTarget;setConfirmTrash({kind:'folder',id:folder.id})}}>{text.homeDeleteFolder}</button>
    </div>})}
    {!visibleFolders.length&&!folderId&&<p className="local-home-empty">{organization.folders.length?text.noMatchingDesigns:text.homeEmptyProjects}</p>}
   </div>}
   {showFiles&&visibleSelected.length>0&&<div className="local-home-batch" role="toolbar" aria-label={text.homeBatchActions}><span>{locale==='en'?`${visibleSelected.length} selected`:`已选 ${visibleSelected.length}`}</span>{section==='trash'?<><button type="button" disabled={disabled||!source.ops?.restore} onClick={()=>void operate(()=>trashIds(visibleSelected,true))}>{text.homeBatchRestore}</button>{source.ops?.purge&&<button type="button" className="local-home-batch-delete" disabled={disabled} onClick={event=>{confirmTrashReturn.current=event.currentTarget;setConfirmTrash({kind:'purge-selected',ids:[...visibleSelected]})}}>{text.homeBatchPurge}</button>}</>:<button type="button" disabled={disabled||!source.ops?.trash} onClick={()=>void operate(()=>trashIds(visibleSelected,false))}>{text.homeBatchTrash}</button>}{section!=='trash'&&organization.folders.length>0&&<AppSelect ariaLabel={text.homeMoveToFolder} value="" disabled={disabled} minMenuWidth={160} onChange={value=>{if(!value)return;commitOrganization(moveHomeEntries(organization,visibleSelected,value==='drafts'?null:value));setSelected([])}} options={[{value:'',label:text.homeMoveToFolder,disabled:true},{value:'drafts',label:text.homeRemoveFromFolder},...organization.folders.map(folder=>({value:folder.id,label:folder.name}))]}/>}</div>}
   {showFiles&&activeFolder&&<p className="local-home-folder-path"><button type="button" onClick={()=>openFolder(null)}>{text.homeAllFolders}</button>{folderTrail(activeFolder.id).map((folder,index,trail)=><span key={folder.id}>{index>0?' / ':''}{index===trail.length-1?folder.name:<button type="button" onClick={()=>openFolder(folder.id)}>{folder.name}</button>}</span>)}</p>}
   {showFiles&&listReady&&(loading&&!entries.length&&section!=='trash'?(ready&&<p className="activity-line" role="status">{shown("正在读取本机设计…")}<span className="activity-track" aria-hidden="true"><i/></span></p>):<><div ref={filesRef} className={`local-home-files ${layout}${virtualized?' local-home-virtual':''}`} aria-label={text.recentDesignList} onScroll={virtualized?e=>setHomeScrollTop(e.currentTarget.scrollTop):undefined} style={virtualized?{position:'relative',display:'block',maxHeight:'min(70vh, 760px)',overflowY:'auto'}:undefined}>{virtualized
  ?<div className="local-home-virtual-rows" style={{position:'relative',height:virtualTotalRows*virtualRowHeight}}>
    {ordered.slice(virtualStartIndex,virtualEndIndex).map((entry,offset)=>renderEntry(entry,virtualStartIndex+offset))}
   </div>
  :ordered.map(entry=>renderEntry(entry))}{!ordered.length&&!currentHasMore&&ready&&<div className="local-home-empty-state">
    <p className="local-home-empty">{filtered?text.noMatchingDesigns:section==='trash'?text.homeEmptyTrash:section==='starred'?text.homeEmptyStarred:section==='drafts'?text.homeEmptyDrafts:section==='projects'?text.homeEmptyFolder:source.kind==='desktop-files'?text.desktopFilesEmpty:text.noSavedDesigns}</p>
    {!filtered&&<div className="local-home-empty-actions">
      {section==='trash'
        ? <button type="button" disabled={disabled} onClick={()=>chooseSection('recent')}>{text.homeRecent}</button>
        : <><button type="button" data-testid="home-new-design-empty" disabled={disabled} onClick={()=>void run(startNewDesign)}>{text.newBlankDesign}</button>
          <button type="button" disabled={disabled} onClick={()=>void run(onOpenFile)}>{text.openDesignFile}</button></>}
    </div>}
   </div>}</div>{currentHasMore&&<div className="local-home-load-more"><button type="button" data-testid="home-load-more" disabled={disabled||loadingMore} onClick={()=>void loadMore()}>{text.homeLoadMore}</button></div>}</>)}
  </div>
 </section>
}

function HomeTrashConfirm({kind,count,locale,folderName,returnFocus,onCancel,onConfirm}:{
 kind:'empty'|'purge'|'purge-selected'|'folder';count?:number;locale:'zh-CN'|'en';folderName?:string;returnFocus:HTMLElement|null;onCancel:()=>void;onConfirm:()=>void
}) {
 const en=locale==='en',dialog=useRef<HTMLElement>(null),cancel=useRef<HTMLButtonElement>(null),title=useId(),body=useId()
 // Reuses the shared modal ownership contract: the Home chrome becomes inert,
 // Tab stays inside the alert, Escape cancels instead of resuming the editor,
 // and focus returns to the opener when the confirmation closes.
 useModalOwnership(dialog,cancel,returnFocus)
 return createPortal(<div className="modal-backdrop" data-home-trash-confirm="true" role="presentation"
  onPointerDown={event=>{
   event.stopPropagation()
   if(event.target===event.currentTarget&&event.button===0&&event.isPrimary!==false){event.preventDefault();onCancel()}
  }}>
  <section ref={dialog} className="remote-modal dialog-compact-alert" role="alertdialog" aria-modal="true"
   aria-labelledby={title} aria-describedby={body} tabIndex={-1}
   onKeyDown={event=>modalKeyDown(event,onCancel)}>
   <h2 id={title}>{kind==='folder'
    ? (en?'Delete folder?':'确认删除文件夹？')
    : (en?'Confirm permanent deletion':'确认永久删除')}</h2>
   <p id={body}>{kind==='folder'
    ? `${folderName?(en?`“${folderName}” `:`「${folderName}」 `):''}${en?'Designs in this folder move back to Drafts. No designs are deleted.':'文件夹中的设计会移回草稿，不会删除设计。'}`
    : kind==='empty'
      ? (en?'Permanently delete every item in the trash? This cannot be undone.':'永久删除回收站中的全部设计？此操作无法撤销。')
      : kind==='purge-selected'
      ? (en?`Permanently delete ${count??0} selected ${(count??0)===1?'design':'designs'} and their history? This cannot be undone.`:`永久删除所选的 ${count??0} 个设计及其历史记录？此操作无法撤销。`)
      : (en?'Permanently delete this design and its history? This cannot be undone.':'永久删除该设计及其历史记录？此操作无法撤销。')}</p>
   <div className="remote-actions">
    <button ref={cancel} type="button" onClick={onCancel}>{en?'Cancel':'取消'}</button>
    <button type="button" className="danger" data-testid={kind==='folder'?'home-confirm-folder-delete':'home-confirm-purge'} onClick={onConfirm}>{kind==='folder'
      ? (en?'Delete folder':'删除文件夹')
      : (en?'Delete permanently':'永久删除')}</button>
   </div>
  </section>
 </div>,document.body)
}

function templateLabel(id:string):'homeTemplateIos'|'homeTemplateMacos'|'homeTemplateWeb'|'homeTemplatePresentation'|'homeTemplateIcons'{
 if(id==='ios')return 'homeTemplateIos'
 if(id==='macos')return 'homeTemplateMacos'
 if(id==='web')return 'homeTemplateWeb'
 if(id==='presentation')return 'homeTemplatePresentation'
 return 'homeTemplateIcons'
}
