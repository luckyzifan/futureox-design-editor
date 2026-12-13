import { webPath } from './web-path'
import { useEffect,useLayoutEffect,useRef,useState,type KeyboardEvent,type ReactNode } from 'react'
import { File,FileText,Folder,FolderOpen,Grid2X2,LayoutTemplate,Library,List,MoreVertical,Plus,Search,Settings,Star,Trash2 } from 'lucide-react'
import { FileMark } from './chrome-icons'
import { sourceErrorKind, sourceErrorSummary } from './source-error-text'
import { useInterfacePreferences, useInterfaceText } from './interface-preference'
import { UiModeSwitch } from './UiModeSwitch'
import { translateProfessional } from './professional-dialog-messages'
import { shortcutPlatform } from './shortcut-profiles'
import type { HomeEntry,HomeSource } from './local-home-source'
import { specificationText } from './specifications'
import { homeTemplates } from './home-templates'
import {
  createHomeFolder, defaultHomeSortDirection, deleteHomeFolder, homeFileFormat, homeUsesFinderReveal,
  loadHomeOrganization, moveHomeEntries, nextHomeSelection, saveHomeOrganization, toggleHomeStar,
  visibleHomeEntries, type HomeOrganization, type HomeSection, type HomeSortDirection, type HomeSortKey,
} from './home-organization'
import './local-home.css'

/** Initial Home never mounts the renderer. Once entered, retain its component
 * identity across Home visits; hiding is not a promise to suspend in-flight GPU work. */
export function HomeCanvasGate({home,children}:{home:boolean;children:ReactNode}) {
 const [admitted,setAdmitted]=useState(!home)
 useEffect(()=>{if(!home)setAdmitted(true)},[home])
 return !home||admitted?children:null
}

const RECENT_LIMIT = 48
const PREVIEW_LIMIT = 12
const SECTIONS: HomeSection[] = ['recent','drafts','starred','projects','templates','libraries','trash']

export function LocalHome({source,ready,busy=false,startupError,importError,currentName,chooseLayout=false,libraries=[],onResume,onContinue,onNew,onNewSpecification,onOpenFile,onCreateTemplate,onSettings,onServerWorkspace}: {
 source:HomeSource;ready:boolean;busy?:boolean;startupError?:string;importError?:string;currentName:string;chooseLayout?:boolean
 libraries?:readonly {id:string;name:string}[]
 onResume:()=>void;onContinue?:(recentId?:string)=>Promise<boolean>;onNew:()=>Promise<boolean>;onNewSpecification?:()=>Promise<boolean>
 onCreateTemplate?:(id:string)=>Promise<boolean>;onOpenFile:()=>Promise<boolean|'pending'>;onSettings:()=>void;onServerWorkspace?:()=>void
}) {
 const { locale } = useInterfacePreferences()
 const text = useInterfaceText()
 const [layoutEntry] = useState(chooseLayout)
 const [entries,setEntries]=useState<HomeEntry[]>([]),[deletedEntries,setDeletedEntries]=useState<HomeEntry[]>([])
 const [query,setQuery]=useState(''),[layout,setLayout]=useState<'grid'|'list'>('grid')
 const [sort,setSort]=useState<HomeSortKey>('updated'),[direction,setDirection]=useState<HomeSortDirection>('desc')
 const [format,setFormat]=useState<'all'|'fd'|'fig'|'sketch'>('all')
 const [section,setSection]=useState<HomeSection>('recent'),[folderId,setFolderId]=useState<string|null>(null)
 const [organization,setOrganization]=useState<HomeOrganization>(()=>loadHomeOrganization(typeof localStorage==='undefined'?null:localStorage))
 const [selected,setSelected]=useState<string[]>([])
 const [loading,setLoading]=useState(false),[working,setWorking]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('')
 const [partial,setPartial]=useState(false)
 const [menu,setMenu]=useState<{id:string;anchor:'cursor'|'button';x:number;y:number}|null>(null)
 const [renaming,setRenaming]=useState<{id:string;name:string}|null>(null)
 const [folderDraft,setFolderDraft]=useState<string|null>(null)
 const folderCommit=useRef(false)
 const [previews,setPreviews]=useState<Record<string,string>>({})
 const root=useRef<HTMLElement>(null),search=useRef<HTMLInputElement>(null),alive=useRef(false),ticket=useRef(0),operation=useRef(false)
 const latest=useRef(source),composing=useRef(false),sectionRef=useRef(section),anchor=useRef<string|null>(null),shift=useRef(false)
 const entryMenu=useRef<HTMLDivElement>(null),entryMenuTrigger=useRef<HTMLButtonElement|null>(null)
 const previewAttempts=useRef(new Map<string,number>()),previewSeen=useRef(new Set<string>())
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
 useEffect(()=>{alive.current=true;return()=>{alive.current=false;ticket.current++}},[])
 useLayoutEffect(()=>{
  const shell=root.current?.parentElement,previous=document.activeElement
  const background=[...(shell?.querySelectorAll<HTMLElement>(':scope > header,:scope > main.editor-workspace,:scope > nav[data-workspace-tabs]:not([data-document-chooser-strip]),:scope > footer')||[])].map(element=>({element,inert:element.getAttribute('inert')}))
  background.forEach(({element})=>element.setAttribute('inert',''));search.current?.focus()
  return()=>{background.forEach(({element,inert})=>inert===null?element.removeAttribute('inert'):element.setAttribute('inert',inert));if(previous instanceof HTMLElement&&previous.isConnected&&!previous.closest('[inert]'))previous.focus({preventScroll:true})}
 },[])
 useLayoutEffect(()=>{
  if(menu)entryMenu.current?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus()
 },[menu])
 const commitOrganization=(next:HomeOrganization)=>{
  setOrganization(next)
  try{if(typeof localStorage!=='undefined')saveHomeOrganization(localStorage,next)}catch{setNotice(text.homeOrganizationUnsaved)}
 }
 async function refresh(keepError=false,limit?:number,background=false){
  const own=++ticket.current;if(!background)setLoading(true);if(!keepError)setError('')
  try{const values=await latest.current.list(limit);if(alive.current&&ticket.current===own){
   setEntries(values)
   setPartial(limit!==undefined&&values.length===limit)
  }}
  catch(e){if(alive.current&&ticket.current===own)setError(e instanceof Error?e.message:'读取本机设计失败')}
  finally{if(alive.current&&ticket.current===own)setLoading(false)}
 }
 async function reloadDeleted(){
  const listDeleted=latest.current.listDeleted
  if(!listDeleted)return
  try{const values=await listDeleted();if(alive.current)setDeletedEntries(values)}
  catch(e){if(alive.current)setError(e instanceof Error?e.message:'读取本机设计失败')}
 }
 const listReady=ready||source.kind==='desktop-workspace'
 useEffect(()=>{if(listReady)void refresh(false,source.kind==='desktop-workspace'?RECENT_LIMIT:undefined)},[listReady,source.kind])
 useEffect(()=>{
  if(!partial||!ready)return
  const timer=setTimeout(()=>void refresh(true,undefined,true),query?80:650)
  return()=>clearTimeout(timer)
 },[partial,ready,query])
 useEffect(()=>{
  if(section!=='trash'||!listReady||!source.listDeleted)return
  void reloadDeleted()
 },[section,listReady,source.listDeleted])
 async function run(work:()=>Promise<boolean|'pending'>){
  if(operation.current||busy||!ready)return
  operation.current=true;setWorking(true);setError('');setNotice('')
  try{const result=await work();if(!alive.current)return;if(result===true)onResume();else if(result===false)setNotice('操作已取消或未完成，当前设计已保留。')}
  catch(e){if(alive.current)setError(e instanceof Error?e.message:'打开失败，当前设计已保留')}
  finally{operation.current=false;if(alive.current)setWorking(false)}
 }
 const continueEditing=()=>{
  const newest=[...entries].filter(entry=>!entry.deleted).sort((a,b)=>b.updatedAt-a.updatedAt)[0]
  if(onContinue)void run(()=>onContinue(newest?.id));else onResume()
 }
 async function operate(work:()=>Promise<boolean>){
  if(operation.current||busy||!ready)return
  operation.current=true;setWorking(true);setError('');setNotice('')
  try{const ok=await work();if(alive.current&&!ok)setNotice('操作已取消或未完成，当前设计已保留。')}
  catch(e){if(alive.current)setError(e instanceof Error?e.message:'打开失败，当前设计已保留')}
  finally{operation.current=false;if(alive.current){setWorking(false);void refresh(true);if(sectionRef.current==='trash')void reloadDeleted()}}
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
  event.stopPropagation()
  if(event.nativeEvent.isComposing||event.nativeEvent.keyCode===229||renaming&&composing.current)return
  const primary=shortcutPlatform()==='mac'?event.metaKey&&!event.ctrlKey:event.ctrlKey&&!event.metaKey
  if(!renaming&&primary&&!event.altKey&&!event.shiftKey&&(event.key==='/'||event.code==='Slash')){
   event.preventDefault()
   dismissEntryMenu(false)
   search.current?.focus()
   return
  }
  if(event.key!=='Escape'||disabled||event.repeat)return
  event.preventDefault()
  if(renaming){setRenaming(null);return}
  if(menu){dismissEntryMenu(true);return}
  if(folderDraft!==null){setFolderDraft(null);return}
  if(query){setQuery('');search.current?.focus();return}
  continueEditing()
 }
 const pool=section==='trash'&&source.listDeleted?deletedEntries:entries
 const ordered=visibleHomeEntries(pool,{section,folderId,query,format,sort,direction,organization,locale})
 const newest=[...entries].filter(entry=>!entry.deleted).sort((a,b)=>b.updatedAt-a.updatedAt)[0]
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
 const sectionIcon = (id: HomeSection) => id==='drafts'?File:id==='starred'?Star:id==='projects'?Folder:id==='templates'?LayoutTemplate:id==='libraries'?Library:id==='trash'?Trash2:File
 const previewKey=ordered.slice(0,PREVIEW_LIMIT).map(entry=>`${entry.id}:${entry.revision}`).join('|')
 useEffect(()=>{
  if(!latest.current.preview||section==='templates'||section==='libraries')return
  let cancelled=false
  const pump=async()=>{
   const preview=latest.current.preview
   if(!preview||cancelled)return
   for(const entry of ordered.slice(0,PREVIEW_LIMIT)){
    if(cancelled)return
    const key=`${entry.id}:${entry.revision}`
    if(previewSeen.current.has(key)||(previewAttempts.current.get(key)||0)>=8)continue
    previewAttempts.current.set(key,(previewAttempts.current.get(key)||0)+1)
    const url=await preview(entry).catch(()=>undefined)
    if(cancelled||!url)continue
    previewSeen.current.add(key)
    if(alive.current)setPreviews(current=>({...current,[key]:url}))
   }
  }
  const timer=setTimeout(()=>{void pump()},300)
  const interval=setInterval(()=>{void pump()},2000)
  return()=>{cancelled=true;clearTimeout(timer);clearInterval(interval)}
 },[previewKey,section])
 function chooseSort(next:HomeSortKey){setSort(next);setDirection(defaultHomeSortDirection(next));setMenu(null)}
 function chooseSection(next:HomeSection){setSection(next);setFolderId(null);setSelected([]);anchor.current=null;setMenu(null);setRenaming(null)}
 function toggleSelected(id:string,shiftKey:boolean){
  const next=nextHomeSelection(selected,ordered.map(entry=>entry.id),id,shiftKey,anchor.current)
  anchor.current=next.anchor
  setSelected(next.selected)
 }
 const fileSections: HomeSection[] = ['recent','drafts','starred','trash']
 const showFiles=fileSections.includes(section)||(section==='projects'&&!!folderId)
 const activeFolder=organization.folders.find(folder=>folder.id===folderId)
 async function trashIds(ids:string[],restore:boolean){
  const op=restore?latest.current.ops?.restore:latest.current.ops?.trash
  if(!op)return false
  for(const id of ids){
   if(!restore&&latest.current.currentId===id)return false
   const entry=[...entries,...deletedEntries].find(item=>item.id===id)
   if(!entry)return false
   if(!await op(id,entry.revision))return false
  }
  setSelected([])
  return true
 }
 return <section ref={root} className="local-home" aria-label={text.localDesignHome} aria-busy={loading||working||!ready} onKeyUp={e=>e.stopPropagation()} onClick={e=>{if(menu&&!(e.target instanceof Element&&e.target.closest('.local-home-entry-menu,.local-home-entry-actions')))dismissEntryMenu(false)}} onKeyDown={onHomeKeyDown}>
  <aside className="local-home-sidebar"><div className="local-home-brand"><img className="brand-mark" src={webPath('/branding/futureox-desgin.svg')} width="28" height="28" alt="" /><strong>Futureox Design</strong></div><div className="local-home-identity"><span aria-hidden="true">a</span><div><strong>admin</strong><small>{text.localWorkspace}</small></div></div>
   <nav aria-label={text.homeSections}>{SECTIONS.map(id=>{const Icon=sectionIcon(id);return <button key={id} type="button" data-home-section={id} aria-current={section===id?'page':undefined} onClick={()=>chooseSection(id)}><Icon size={16}/>{id==='recent'?text.homeRecent:sectionTitle[id]}</button>})}</nav>
   <nav aria-label={text.settingsTitle}>
    {onServerWorkspace&&<button type="button" disabled={disabled} onClick={onServerWorkspace}><FolderOpen size={16}/>{locale==='en'?'Server workspace':'服务器工作区'}</button>}
    <button type="button" data-home-nav="settings" disabled={working || (ready && busy)} onClick={onSettings}><Settings size={16}/>{text.settingsTitle}</button>
   </nav>
   <p>{text.localIdentityNote}</p>
  </aside>
  <div className="local-home-content"><header><div><h1>{sectionTitle[section]}</h1><p>{section==='recent'?savedWhere:section==='projects'?text.homeProjectsNote:section==='templates'?text.homeTemplatesNote:section==='libraries'?text.homeLibrariesNote:section==='drafts'?text.homeEmptyDrafts:savedWhere}</p></div><button type="button" disabled={disabled} title={continueLabel} onClick={continueEditing}><span>{continueLabel}</span></button></header>
   {layoutEntry && <div className="local-home-layout-choice">
    <span>{locale === 'en' ? 'Workspace layout' : '工作区布局'}</span>
    <UiModeSwitch disabled={busy || working} />
   </div>}
   <div className="local-home-actions">
    <button type="button" data-testid="home-new-design" disabled={disabled} onClick={()=>void run(onNew)}><Plus size={17}/>{text.newDesign}</button>
    {onNewSpecification && <button type="button" data-testid="home-new-specification" disabled={disabled}
      onClick={() => void run(onNewSpecification)}><FileText size={17}/>{specificationText[locale].create}</button>}
    <button type="button" disabled={disabled} onClick={()=>void run(onOpenFile)}><FolderOpen size={17}/>{text.openDesignFile}</button>
   </div>
   {section==='templates'&&<div className="local-home-templates" aria-label={text.homeTemplates}>{homeTemplates.filter(template=>template.name.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase())||text[templateLabel(template.id)].toLocaleLowerCase().includes(query.trim().toLocaleLowerCase())).map(template=><button key={template.id} type="button" data-home-template={template.id} disabled={disabled||!onCreateTemplate} onClick={()=>void run(()=>onCreateTemplate!(template.id))}><span className="local-home-placeholder" aria-hidden="true"><LayoutTemplate size={28}/></span><span className="local-home-file-meta"><strong>{text[templateLabel(template.id)]}</strong><small>{'sizes' in template?template.sizes.join(' · '):`${template.width} × ${template.height}`}</small></span></button>)}</div>}
   {section==='libraries'&&<div className="local-home-libraries" aria-label={text.homeLibraries}>{libraries.length?libraries.filter(library=>library.name.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase())).map(library=><div className="local-home-folder" key={library.id}><Library size={16}/><strong>{library.name}</strong></div>):<p className="local-home-empty">{text.homeLibrariesEmpty}</p>}</div>}
   {section==='projects'&&!folderId&&<div className="local-home-folders" aria-label={text.homeProjects}>
    <div className="local-home-folder-create">{folderDraft===null?<button type="button" disabled={disabled} onClick={()=>setFolderDraft('')}>{text.homeNewFolder}</button>:<input aria-label={text.homeFolderName} value={folderDraft} autoFocus onChange={e=>setFolderDraft(e.target.value)} onKeyDown={e=>{if(e.key==='Enter'&&!e.repeat){e.preventDefault();folderCommit.current=true;const next=createHomeFolder(organization,e.currentTarget.value,crypto.randomUUID());if(next!==organization)commitOrganization(next);setFolderDraft(null)}if(e.key==='Escape'){e.preventDefault();e.stopPropagation();folderCommit.current=true;setFolderDraft(null)}}} onBlur={e=>{if(folderCommit.current){folderCommit.current=false;return}const next=createHomeFolder(organization,e.currentTarget.value,crypto.randomUUID());if(e.currentTarget.value.trim()&&next!==organization)commitOrganization(next);setFolderDraft(null)}}/>}</div>
    {organization.folders.map(folder=><div className="local-home-folder" key={folder.id}><button type="button" onClick={()=>setFolderId(folder.id)}><Folder size={16}/>{folder.name}</button><button type="button" aria-label={`${text.homeDeleteFolder} · ${folder.name}`} onClick={()=>commitOrganization(deleteHomeFolder(organization,folder.id))}>{text.homeDeleteFolder}</button></div>)}
    {!organization.folders.length&&<p className="local-home-empty">{text.homeEmptyProjects}</p>}
   </div>}
   {(error||importError)&&<p role="alert" className="local-home-error">{shown(error||importError||'')}</p>}{notice&&<p role="status">{shown(notice)}</p>}
   {!ready&&<p className="activity-line" role={startupError?"alert":"status"}>{shown(startupError||"正在读取本机设计…")} {shown("文档操作暂不可用，仍可调整本机设置。")}{!startupError&&<span className="activity-track" aria-hidden="true"><i/></span>}</p>}
   {showFiles&&<div className="local-home-filter"><label><Search size={16}/><input ref={search} aria-label={text.searchRecentDesigns} placeholder={text.searchDesignNames} value={query} onChange={e=>setQuery(e.target.value)}/></label><button type="button" disabled={loading||disabled} onClick={()=>void refresh()}>{text.refresh}</button><select aria-label={text.homeFormatFilter} value={format} onChange={e=>setFormat(e.target.value==='fd'||e.target.value==='fig'||e.target.value==='sketch'?e.target.value:'all')}><option value="all">{text.homeFormatAll}</option><option value="fd">.fd</option><option value="fig">.fig</option><option value="sketch">.sketch</option></select><div role="group" aria-label={text.fileDisplay}><button type="button" aria-label={text.gridDisplay} aria-pressed={layout==='grid'} onClick={()=>setLayout('grid')}><Grid2X2 size={17}/></button><button type="button" aria-label={text.listDisplay} aria-pressed={layout==='list'} onClick={()=>setLayout('list')}><List size={17}/></button></div><div role="group" className="local-home-sort" aria-label={text.sortDesigns}><button type="button" aria-pressed={sort==='updated'} onClick={()=>chooseSort('updated')}>{text.sortByUpdated}</button><button type="button" aria-pressed={sort==='name'} onClick={()=>chooseSort('name')}>{text.sortByName}</button><button type="button" data-home-sort-direction={direction} aria-pressed={direction==='asc'} onClick={()=>setDirection(value=>value==='asc'?'desc':'asc')}>{direction==='asc'?text.homeSortAscending:text.homeSortDescending}</button></div></div>}
   {showFiles&&selected.length>0&&<div className="local-home-batch" role="toolbar" aria-label={text.homeBatchActions}><span>{locale==='en'?`${selected.length} selected`:`已选 ${selected.length}`}</span>{section==='trash'?<button type="button" disabled={disabled||!source.ops?.restore} onClick={()=>void operate(()=>trashIds(selected,true))}>{text.homeBatchRestore}</button>:<button type="button" disabled={disabled||!source.ops?.trash} onClick={()=>void operate(()=>trashIds(selected,false))}>{text.homeBatchTrash}</button>}{section!=='trash'&&organization.folders.length>0&&<select aria-label={text.homeMoveToFolder} defaultValue="" disabled={disabled} onChange={e=>{const value=e.target.value;e.currentTarget.value='';if(!value)return;commitOrganization(moveHomeEntries(organization,selected,value==='drafts'?null:value));setSelected([])}}><option value="">{text.homeMoveToFolder}</option><option value="drafts">{text.homeRemoveFromFolder}</option>{organization.folders.map(folder=><option key={folder.id} value={folder.id}>{folder.name}</option>)}</select>}</div>}
   {showFiles&&activeFolder&&<p className="local-home-folder-path"><button type="button" onClick={()=>setFolderId(null)}>{text.homeAllFolders}</button><span>{activeFolder.name}</span></p>}
   {showFiles&&listReady&&(loading&&!entries.length&&section!=='trash'?(ready&&<p className="activity-line" role="status">{shown("正在读取本机设计…")}<span className="activity-track" aria-hidden="true"><i/></span></p>):<div className={`local-home-files ${layout}`} aria-label={text.recentDesignList}>{ordered.map(entry=>{
    const when = new Date(entry.updatedAt).toLocaleString()
    const meta = locale === 'en' ? `Version ${entry.revision} · Updated ${when}` : `版本 ${entry.revision} · 更新于 ${when}`
    const editing = renaming?.id === entry.id ? renaming : null
    const current = source.currentId === entry.id
    const previewUrl = previews[`${entry.id}:${entry.revision}`]
    const card = <>{previewUrl?<img className="local-home-thumb" alt="" src={previewUrl}/>:<span className="local-home-placeholder" aria-hidden="true"><FileMark kind={homeFileFormat(entry.name,entry.format)} size={40}/></span>}
     <span className="local-home-file-meta">
      {editing
       ?<input className="local-home-rename" aria-label={text.renameDesignField} defaultValue={editing.name} autoFocus
         onCompositionStart={()=>{composing.current=true}} onCompositionEnd={()=>{composing.current=false}}
         onKeyDown={e=>{if(composing.current||e.nativeEvent.isComposing)return
          if(e.key==='Enter'&&!e.repeat){e.preventDefault();commitRename(entry.id,e.currentTarget.value)}
          if(e.key==='Escape'){e.preventDefault();e.stopPropagation();setRenaming(null)}}}
         onBlur={e=>commitRename(entry.id,e.currentTarget.value)}/>
       :<strong title={entry.name}>{entry.name}</strong>}
      <small>{meta}</small>
     </span></>
    const ops=latest.current.ops
    const starred=organization.starred.includes(entry.id)
    return <div className="local-home-entry" key={entry.id} data-selected={selected.includes(entry.id)||undefined} onContextMenu={e=>{
      if(disabled)return
      e.preventDefault()
      openEntryMenu(entry.id,'cursor',e.clientX,e.clientY,e.currentTarget.querySelector<HTMLButtonElement>('.local-home-entry-menu'))
    }}>
    <input className="local-home-select" type="checkbox" aria-label={`${text.homeSelectEntry} ${entry.name}`} checked={selected.includes(entry.id)} onMouseDown={e=>{shift.current=e.shiftKey}} onChange={()=>toggleSelected(entry.id,shift.current)}/>
    {editing ? <div className="local-home-file">{card}</div> :
      <button type="button" className="local-home-file" aria-current={current||undefined} disabled={disabled||entry.deleted} onClick={e=>{if(e.metaKey||e.ctrlKey||e.shiftKey){e.preventDefault();toggleSelected(entry.id,e.shiftKey);return}if(!entry.deleted)void run(()=>latest.current.open(entry.id))}}>{card}</button>}
    {!disabled&&<button type="button" className="local-home-entry-menu" aria-label={`${text.designEntryActions} · ${entry.name}`} aria-haspopup="menu" aria-expanded={menu?.id===entry.id}
      onClick={e=>{if(menu?.id===entry.id&&menu.anchor==='button')dismissEntryMenu(true);else openEntryMenu(entry.id,'button',0,0,e.currentTarget)}}><MoreVertical size={16}/></button>}
    {menu?.id===entry.id&&<div ref={entryMenu} role="menu" className="local-home-entry-actions" data-anchor={menu.anchor} style={menu.anchor==='cursor'?{position:'fixed',left:menu.x,top:menu.y,right:'auto',bottom:'auto'}:undefined} aria-label={`${text.designEntryActions} · ${entry.name}`}
      onKeyDown={onMenuKeyDown} onBlur={e=>{
       if(e.relatedTarget instanceof Node&&e.relatedTarget!==entryMenuTrigger.current&&!e.currentTarget.contains(e.relatedTarget))dismissEntryMenu(false)
      }}>
     {!entry.deleted&&<button type="button" role="menuitem" tabIndex={-1} onClick={()=>{setMenu(null);void run(()=>latest.current.open(entry.id))}}>{text.openDesignEntry}</button>}
     {ops?.rename&&!entry.deleted&&<button type="button" role="menuitem" tabIndex={-1} disabled={current} title={current?text.renameCurrentDesignHint:undefined} aria-description={current?text.renameCurrentDesignHint:undefined}
      onClick={()=>{if(current)return;setRenaming({id:entry.id,name:entry.name});setMenu(null)}}>{text.renameDesignEntry}</button>}
     {ops?.duplicate&&!entry.deleted&&<button type="button" role="menuitem" tabIndex={-1} onClick={()=>{setMenu(null);void operate(()=>ops.duplicate!(entry.id))}}>{text.duplicateDesignEntry}</button>}
     {!entry.deleted&&<button type="button" role="menuitem" tabIndex={-1} onClick={()=>{setMenu(null);commitOrganization(toggleHomeStar(organization,entry.id))}}>{starred?text.homeUnstarEntry:text.homeStarEntry}</button>}
     {!entry.deleted&&organization.folders.map(folder=><button key={folder.id} type="button" role="menuitem" tabIndex={-1} onClick={()=>{setMenu(null);commitOrganization(moveHomeEntries(organization,[entry.id],folder.id))}}>{text.homeMoveToFolder} · {folder.name}</button>)}
     {!entry.deleted&&organization.membership[entry.id]&&<button type="button" role="menuitem" tabIndex={-1} onClick={()=>{setMenu(null);commitOrganization(moveHomeEntries(organization,[entry.id],null))}}>{text.homeRemoveFromFolder}</button>}
     {ops?.exportFile&&<button type="button" role="menuitem" tabIndex={-1} onClick={()=>{setMenu(null);void operate(()=>ops.exportFile!(entry.id,entry.revision))}}>{text.homeExportEntry}</button>}
     {ops?.reveal&&<button type="button" role="menuitem" tabIndex={-1} onClick={()=>{setMenu(null);void operate(async()=>{const ok=await ops.reveal!(entry.id);if(ok)setNotice(revealDone);return ok})}}>{revealLabel}</button>}
     {entry.deleted&&ops?.restore&&<button type="button" role="menuitem" tabIndex={-1} onClick={()=>{setMenu(null);void operate(()=>ops.restore!(entry.id,entry.revision))}}>{text.homeRestoreEntry}</button>}
     {!entry.deleted&&ops?.trash&&<button type="button" role="menuitem" tabIndex={-1} disabled={current} title={current?text.trashCurrentDesignHint:undefined} aria-description={current?text.trashCurrentDesignHint:undefined}
      onClick={()=>{if(current)return;setMenu(null);void operate(()=>ops.trash!(entry.id,entry.revision))}}>{text.trashDesignEntry}</button>}
    </div>}
   </div>})}{!ordered.length&&!partial&&ready&&<p className="local-home-empty">{query?text.noMatchingDesigns:section==='trash'?text.homeEmptyTrash:section==='starred'?text.homeEmptyStarred:section==='drafts'?text.homeEmptyDrafts:section==='projects'?text.homeEmptyFolder:source.kind==='desktop-files'?text.desktopFilesEmpty:text.noSavedDesigns}</p>}</div>)}
  </div>
 </section>
}

function templateLabel(id:string):'homeTemplateIos'|'homeTemplateMacos'|'homeTemplateWeb'|'homeTemplatePresentation'|'homeTemplateIcons'{
 if(id==='ios')return 'homeTemplateIos'
 if(id==='macos')return 'homeTemplateMacos'
 if(id==='web')return 'homeTemplateWeb'
 if(id==='presentation')return 'homeTemplatePresentation'
 return 'homeTemplateIcons'
}
