import { webPath } from './web-path'
import { useEffect,useLayoutEffect,useMemo,useRef,useState,type ReactNode } from 'react'
import { CheckSquare,Clock,File,Folder,FolderOpen,Grid2X2,List,MoreVertical,Pin,Plus,RotateCcw,Search,Settings,Star,Trash2 } from 'lucide-react'
import { FileMark } from './chrome-icons'
import { sourceErrorKind, sourceErrorSummary } from './source-error-text'
import { useInterfacePreferences, useInterfaceText } from './interface-preference'
import { UiModeSwitch } from './UiModeSwitch'
import { translateProfessional } from './professional-dialog-messages'
import type { HomeEntry,HomeSource } from './local-home-source'
import { inferHomeEntryFormat, isSafeHomeThumbnail, isSupportedHomeDropFile, localHomeMetaStore, useLocalHomeMeta } from './local-home-meta'
import './local-home.css'

/** Initial Home never mounts the renderer. Once entered, retain its component
 * identity across Home visits; hiding is not a promise to suspend in-flight GPU work. */
export function HomeCanvasGate({home,children}:{home:boolean;children:ReactNode}) {
 const [admitted,setAdmitted]=useState(!home)
 useEffect(()=>{if(!home)setAdmitted(true)},[home])
 return !home||admitted?children:null
}

const RECENT_LIMIT = 48
type HomeSection = 'all' | 'pinned' | 'recent' | 'trash'

export function LocalHome({source,ready,busy=false,startupError,importError,currentName,chooseLayout=false,onResume,onContinue,onNew,onOpenFile,onDropFiles,onSettings,onServerWorkspace}: {
 source:HomeSource;ready:boolean;busy?:boolean;startupError?:string;importError?:string;currentName:string;chooseLayout?:boolean
 onResume:()=>void;onContinue?:(recentId?:string)=>Promise<boolean>;onNew:()=>Promise<boolean>;onOpenFile:()=>Promise<boolean|'pending'>;onDropFiles?:(files:File[])=>Promise<boolean|'pending'>|void;onSettings:()=>void;onServerWorkspace?:()=>void
}) {
 const { locale, uiMode } = useInterfacePreferences()
 const en = locale === 'en'
 const sketch = uiMode === 'sketch'
 const text = useInterfaceText()
 const homeMeta = useLocalHomeMeta()
 // Keep the chooser available for this visit if the user changes their layout.
 const [layoutEntry] = useState(chooseLayout)
 const [entries,setEntries]=useState<HomeEntry[]>([]),[trashedEntries,setTrashedEntries]=useState<HomeEntry[]>([])
 const [section,setSection]=useState<HomeSection>('all'),[activeFolder,setActiveFolder]=useState<string>('')
 const [newFolderName,setNewFolderName]=useState(''),[addingFolder,setAddingFolder]=useState(false)
 const [selecting,setSelecting]=useState(false),[selectedIds,setSelectedIds]=useState<ReadonlySet<string>>(()=>new Set())
 const [dragOver,setDragOver]=useState(false)
 const [query,setQuery]=useState(''),[layout,setLayout]=useState<'grid'|'list'>('grid'),[sort,setSort]=useState<'updated'|'name'>('updated')
 const [loading,setLoading]=useState(false),[working,setWorking]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('')
 const [partial,setPartial]=useState(false)
 const [menuFor,setMenuFor]=useState<string|null>(null),[renaming,setRenaming]=useState<{id:string;name:string}|null>(null)
 const root=useRef<HTMLElement>(null),search=useRef<HTMLInputElement>(null),alive=useRef(false),ticket=useRef(0),operation=useRef(false),latest=useRef(source),composing=useRef(false)
 latest.current=source
 const knownStatus = (value: string) => {
  const table: Record<string, string> = {
   '读取本机设计失败': text.readLocalDesignsFailed,
   '操作已取消或未完成，当前设计已保留。': text.operationCancelledDesignKept,
   '打开失败，当前设计已保留': text.openFailedDesignKept,
   '正在读取本机设计…': text.readingLocalDesigns,
   '文档操作暂不可用，仍可调整本机设置。': text.documentActionsUnavailable,
   '本地恢复失败，文档操作和自动保存已暂停。': text.localRecoveryPaused,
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
 async function refresh(keepError=false,limit?:number,background=false){
  const own=++ticket.current;if(!background)setLoading(true);if(!keepError)setError('')
  try{const values=await latest.current.list(limit);if(alive.current&&ticket.current===own){
   setEntries(values.filter(e=>!e.deleted).sort((a,b)=>b.updatedAt-a.updatedAt))
   const embeddedDeleted = values.filter(e=>e.deleted).sort((a,b)=>b.updatedAt-a.updatedAt)
   if (embeddedDeleted.length || !latest.current.listTrash) setTrashedEntries(embeddedDeleted)
   setPartial(limit!==undefined&&values.length===limit)
  }}
  catch(e){if(alive.current&&ticket.current===own)setError(e instanceof Error?e.message:'读取本机设计失败')}
  finally{if(alive.current&&ticket.current===own)setLoading(false)}
 }
 async function refreshTrash() {
  if (!latest.current.listTrash) return
  try {
   const deleted = await latest.current.listTrash()
   if (alive.current) setTrashedEntries(deleted.filter(e => e.deleted).sort((a, b) => b.updatedAt - a.updatedAt))
  } catch (e) {
   if (alive.current) setError(e instanceof Error ? e.message : '读取本机设计失败')
  }
 }
 const listReady=ready||source.kind==='desktop-workspace'
 useEffect(()=>{if(listReady)void refresh(false,source.kind==='desktop-workspace'?RECENT_LIMIT:undefined)},[listReady,source.kind])
 useEffect(()=>{
  if (section === 'trash' && listReady && latest.current.listTrash) void refreshTrash()
 },[section,listReady])
 useEffect(()=>{
  if(!partial||!ready)return
  const timer=setTimeout(()=>void refresh(true,undefined,true),query?80:650)
  return()=>clearTimeout(timer)
 },[partial,ready,query])
 async function run(work:()=>Promise<boolean|'pending'>){
  if(operation.current||busy||!ready)return
  operation.current=true;setWorking(true);setError('');setNotice('')
  try{const result=await work();if(!alive.current)return;if(result===true)onResume();else if(result===false)setNotice('操作已取消或未完成，当前设计已保留。')}
  catch(e){if(alive.current)setError(e instanceof Error?e.message:'打开失败，当前设计已保留')}
  finally{operation.current=false;if(alive.current)setWorking(false)}
 }
 const continueEditing=()=>{if(onContinue)void run(()=>onContinue(entries[0]?.id));else onResume()}
 /** Metadata operations stay on Home: refresh on completion, keep the editor
  * snapshot untouched, and surface cancellations through the same notice path. */
 async function operate(work:()=>Promise<boolean>){
  if(operation.current||busy||!ready)return
  operation.current=true;setWorking(true);setError('');setNotice('')
  try{const ok=await work();if(alive.current&&!ok)setNotice('操作已取消或未完成，当前设计已保留。')}
  catch(e){if(alive.current)setError(e instanceof Error?e.message:'打开失败，当前设计已保留')}
  finally{operation.current=false;if(alive.current){setWorking(false);void refresh(true);if(section==='trash')void refreshTrash()}}
 }
 function commitRename(id:string,value:string){
  const previous=renaming
  setRenaming(null)
  if(!previous||previous.id!==id||!latest.current.ops)return
  const trimmed=value.trim()
  if(!trimmed||trimmed===previous.name)return
  void operate(()=>latest.current.ops!.rename(id,trimmed))
 }
 const pinnedSet = useMemo(() => new Set(homeMeta.pinned), [homeMeta.pinned])
 const folderList = useMemo(() => {
  const names = new Set<string>(homeMeta.folderNames)
  for (const entry of entries) if (entry.folder) names.add(entry.folder)
  return [...names]
 }, [homeMeta.folderNames, entries])
 const disabled=!ready||busy||working
 const baseList = useMemo(() => {
  if (section === 'trash') return trashedEntries
  let list = entries
  if (section === 'pinned') list = list.filter(e => pinnedSet.has(e.id))
  else if (section === 'recent') list = [...list].sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 12)
  if (activeFolder) list = list.filter(e => (homeMeta.folders[e.id] ?? e.folder ?? '') === activeFolder)
  return list
 }, [section, trashedEntries, entries, pinnedSet, activeFolder, homeMeta.folders])
 const visible=baseList.filter(e=>e.name.toLocaleLowerCase().includes(query.toLocaleLowerCase()))
 const ordered=useMemo(()=>{
  const sorted = sort==='name'
   ? [...visible].sort((a,b)=>a.name.localeCompare(b.name,locale==='en'?'en':'zh-Hans'))
   : [...visible]
  if (section === 'trash' || !pinnedSet.size) return sorted
  return sorted.sort((a, b) => Number(pinnedSet.has(b.id)) - Number(pinnedSet.has(a.id)))
 }, [visible, sort, locale, section, pinnedSet])
 const toggleSelect = (id: string) => {
  setSelectedIds(prev => {
   const next = new Set(prev)
   if (next.has(id)) next.delete(id)
   else next.add(id)
   return next
  })
 }
 const batchTrashSelected = () => {
  if (!latest.current.ops || !selectedIds.size || disabled) return
  const targets = entries.filter(e => selectedIds.has(e.id))
  if (!targets.length) return
  void operate(async () => {
   let allOk = true
   for (const target of targets) {
    const ok = await latest.current.ops!.trash(target.id, target.revision)
    if (!ok) allOk = false
   }
   setSelectedIds(new Set())
   setSelecting(false)
   return allOk
  })
 }
 const handleDrop = (event: React.DragEvent<HTMLElement>) => {
  event.preventDefault()
  setDragOver(false)
  if (disabled) return
  const dropped = [...(event.dataTransfer?.files ?? [])]
  if (!dropped.length) return
  const supported = dropped.filter(isSupportedHomeDropFile)
  if (!supported.length) {
   setError(en ? 'Unsupported file format. Drop .fd, .fig, or .sketch files.' : '不支持的文件格式，请拖入 .fd、.fig 或 .sketch 设计文件。')
   return
  }
  if (onDropFiles) {
   void run(async () => (await onDropFiles(supported)) ?? 'pending')
  }
 }
 const continueName=onContinue&&entries.length?entries[0].name:currentName
 const continueLabel = locale === 'en' ? `Continue editing · ${continueName}` : `继续编辑 · ${continueName}`
 const savedWhere = source.kind === 'web-local' ? text.savedInBrowser : text.savedOnComputer
 const pinnedTitle = sketch ? (en ? 'Pinned' : '固定项目') : (en ? 'Starred' : '已置顶')
 const sectionHeading = section === 'pinned' ? pinnedTitle
  : section === 'recent' ? (en ? 'Recent' : '最近使用')
  : section === 'trash' ? (en ? 'Trash' : '回收站')
  : sketch ? (en ? 'Documents' : '文稿') : text.recentDesignsTitle
 return <section ref={root} className="local-home" data-ui-mode={uiMode} data-drop-active={dragOver ? 'true' : undefined}
  aria-label={text.localDesignHome} aria-busy={loading||working||!ready}
  onDragOver={e=>{if(e.dataTransfer?.types?.includes('Files')||e.dataTransfer?.files?.length){e.preventDefault();setDragOver(true)}}}
  onDragEnter={e=>{if(e.dataTransfer?.types?.includes('Files')||e.dataTransfer?.files?.length){e.preventDefault();setDragOver(true)}}}
  onDragLeave={e=>{if(!(e.relatedTarget instanceof Node)||!e.currentTarget.contains(e.relatedTarget))setDragOver(false)}}
  onDrop={handleDrop}
  onKeyUp={e=>e.stopPropagation()} onClick={e=>{if(menuFor&&!(e.target instanceof Element&&e.target.closest('.local-home-entry')))setMenuFor(null)}}
  onKeyDown={e=>{e.stopPropagation();if(e.key==='Escape'&&!disabled){e.preventDefault();if(renaming){setRenaming(null);return}if(menuFor){setMenuFor(null);return}if(selecting){setSelecting(false);setSelectedIds(new Set());return}continueEditing()}}}>
  <aside className="local-home-sidebar"><div className="local-home-brand"><img className="brand-mark" src={webPath('/branding/futureox-desgin.svg')} width="28" height="28" alt="" /><strong>Futureox Design</strong></div><div className="local-home-identity"><span aria-hidden="true">a</span><div><strong>admin</strong><small>{text.localWorkspace}</small></div></div>
   <nav aria-label={text.homeSections}>
    <button type="button" data-home-section="all" aria-current={section==='all'&&!activeFolder?'page':undefined} onClick={()=>{setSection('all');setActiveFolder('')}}><File size={16}/>{text.designRecentFiles}</button>
    <button type="button" data-home-section="pinned" aria-current={section==='pinned'?'page':undefined} onClick={()=>{setSection('pinned');setActiveFolder('')}}>{sketch ? <Pin size={16}/> : <Star size={16}/>}{pinnedTitle}</button>
    <button type="button" data-home-section="recent" aria-current={section==='recent'?'page':undefined} onClick={()=>{setSection('recent');setActiveFolder('')}}><Clock size={16}/>{en?'Recent':'最近使用'}</button>
    <button type="button" data-home-section="trash" aria-current={section==='trash'?'page':undefined} onClick={()=>{setSection('trash');setActiveFolder('');setSelecting(false);setSelectedIds(new Set())}}><Trash2 size={16}/>{en?'Trash':'回收站'}{trashedEntries.length>0?<small className="local-home-count">{trashedEntries.length}</small>:null}</button>
    {folderList.length > 0 && <div className="local-home-folders" role="group" aria-label={en?'Folders':'分组'}>
     {folderList.map(folder => (
      <button key={folder} type="button" data-home-folder={folder} aria-current={section==='all'&&activeFolder===folder?'page':undefined}
       onClick={()=>{setSection('all');setActiveFolder(current=>current===folder?'':folder)}}>
       <Folder size={15}/>{folder}
      </button>
     ))}
    </div>}
    {addingFolder ? <form className="local-home-new-folder" onSubmit={e=>{
     e.preventDefault()
     if (localHomeMetaStore.addFolder(newFolderName)) { setActiveFolder(newFolderName.trim()); setSection('all') }
     setNewFolderName(''); setAddingFolder(false)
    }}>
     <input aria-label={en?'Folder name':'分组名称'} placeholder={en?'New folder…':'新建分组…'} value={newFolderName} autoFocus
      onChange={e=>setNewFolderName(e.target.value)} onKeyDown={e=>{if(e.key==='Escape'){e.stopPropagation();setAddingFolder(false);setNewFolderName('')}}}/>
    </form> : <button type="button" className="local-home-add-folder" onClick={()=>setAddingFolder(true)}><Plus size={14}/>{en?'New group':'新建分组'}</button>}
    {onServerWorkspace&&<button type="button" disabled={disabled} onClick={onServerWorkspace}><FolderOpen size={16}/>{locale==='en'?'Server workspace':'服务器工作区'}</button>}
    <button type="button" disabled={working || (ready && busy)} onClick={onSettings}><Settings size={16}/>{text.settingsTitle}</button></nav>
   <p>{text.localIdentityNote}</p>
  </aside>
  <div className="local-home-content"><header><div><h1>{sectionHeading}</h1><p>{savedWhere}</p></div><button type="button" disabled={disabled} onClick={continueEditing}>{continueLabel}</button></header>
   {layoutEntry && <div className="local-home-layout-choice">
    <span>{locale === 'en' ? 'Workspace layout' : '工作区布局'}</span>
    <UiModeSwitch disabled={busy || working} />
   </div>}
   <div className="local-home-actions">
    <button type="button" data-testid="home-new-design" disabled={disabled} onClick={()=>void run(onNew)}><Plus size={17}/>{text.newDesign}</button>
    <button type="button" disabled={disabled} onClick={()=>void run(onOpenFile)}><FolderOpen size={17}/>{text.openDesignFile}</button>
    {latest.current.ops && section !== 'trash' && <button type="button" data-testid="home-batch-toggle" aria-pressed={selecting} disabled={disabled} onClick={()=>{setSelecting(v=>!v);setSelectedIds(new Set())}}>
     <CheckSquare size={16}/>{selecting?(en?'Cancel select':'取消多选'):(en?'Batch select':'批量选择')}
    </button>}
    {selecting && selectedIds.size > 0 && latest.current.ops && <button type="button" data-testid="home-batch-delete" className="local-home-batch-delete" disabled={disabled} onClick={batchTrashSelected}>
     <Trash2 size={15}/>{en?`Move to Trash (${selectedIds.size})`:`批量删除 (${selectedIds.size})`}
    </button>}
   </div>
   <div className="local-home-filter"><label><Search size={16}/><input ref={search} aria-label={text.searchRecentDesigns} placeholder={text.searchDesignNames} value={query} onChange={e=>setQuery(e.target.value)}/></label><button type="button" disabled={loading||disabled} onClick={()=>void refresh()}>{text.refresh}</button><div role="group" aria-label={text.fileDisplay}><button type="button" aria-label={text.gridDisplay} aria-pressed={layout==='grid'} onClick={()=>setLayout('grid')}><Grid2X2 size={17}/></button><button type="button" aria-label={text.listDisplay} aria-pressed={layout==='list'} onClick={()=>setLayout('list')}><List size={17}/></button></div><div role="group" className="local-home-sort" aria-label={text.sortDesigns}><button type="button" aria-pressed={sort==='updated'} onClick={()=>setSort('updated')}>{text.sortByUpdated}</button><button type="button" aria-pressed={sort==='name'} onClick={()=>setSort('name')}>{text.sortByName}</button></div></div>
   {dragOver && <div className="local-home-drop-banner" data-testid="home-drop-banner" role="status">{en?'Drop .fd, .fig, or .sketch files to open':'松开鼠标以打开 .fd / .fig / .sketch 设计文件'}</div>}
   {(error||importError)&&<p role="alert" className="local-home-error">{shown(error||importError||'')}</p>}{notice&&<p role="status">{shown(notice)}</p>}
   {!ready&&<p className="activity-line" role={startupError?"alert":"status"}>{shown(startupError||"正在读取本机设计…")} {shown("文档操作暂不可用，仍可调整本机设置。")}{!startupError&&<span className="activity-track" aria-hidden="true"><i/></span>}</p>}
   {listReady&&(loading&&!entries.length?(ready&&<p className="activity-line" role="status">{shown("正在读取本机设计…")}<span className="activity-track" aria-hidden="true"><i/></span></p>):<div className={`local-home-files ${layout}`} aria-label={text.recentDesignList}>{ordered.map(entry=>{
    const when = new Date(entry.updatedAt).toLocaleString()
    const meta = locale === 'en' ? `Version ${entry.revision} · Updated ${when}` : `版本 ${entry.revision} · 更新于 ${when}`
    const editing = renaming?.id === entry.id ? renaming : null
    const format = inferHomeEntryFormat(entry)
    const thumb = isSafeHomeThumbnail(entry.thumbnail) ? entry.thumbnail : homeMeta.thumbnails[entry.id]
    const pinned = pinnedSet.has(entry.id)
    const entryFolder = homeMeta.folders[entry.id] ?? entry.folder ?? ''
    const isSelected = selectedIds.has(entry.id)
    const card = <><span className="local-home-placeholder" aria-hidden="true">
      {thumb ? <img className="local-home-thumb" src={thumb} alt="" /> : <FileMark kind={format} size={40}/>}
      <span className="local-home-format-badge" data-format={format}>.{format}</span>
     </span>
     <span className="local-home-file-meta">
      {editing
       ?<input className="local-home-rename" aria-label={text.renameDesignField} defaultValue={editing.name} autoFocus
         onCompositionStart={()=>{composing.current=true}} onCompositionEnd={()=>{composing.current=false}}
         onKeyDown={e=>{if(composing.current||e.nativeEvent.isComposing)return
          if(e.key==='Enter'&&!e.repeat){e.preventDefault();commitRename(entry.id,e.currentTarget.value)}
          if(e.key==='Escape'){e.preventDefault();e.stopPropagation();setRenaming(null)}}}
         onBlur={e=>commitRename(entry.id,e.currentTarget.value)}/>
       :<strong>{entry.name}</strong>}
      <small>{entryFolder ? `${entryFolder} · ${meta}` : meta}</small>
     </span></>
    return <div className="local-home-entry" data-pinned={pinned ? 'true' : undefined} data-selected={isSelected ? 'true' : undefined} key={entry.id} onContextMenu={e=>{if(!latest.current.ops||disabled||section==='trash')return;e.preventDefault();setRenaming(null);setMenuFor(entry.id)}}>
    {selecting && section !== 'trash' && <input type="checkbox" className="local-home-select-box"
      aria-label={`${en?'Select':'选择'} · ${entry.name}`} checked={isSelected} onChange={()=>toggleSelect(entry.id)} />}
    {editing || section === 'trash' ? <div className="local-home-file">{card}</div> :
      <button type="button" className="local-home-file" disabled={disabled} onClick={()=>selecting?toggleSelect(entry.id):void run(()=>latest.current.open(entry.id))}>{card}</button>}
    {section !== 'trash' && !editing && <button type="button" className="local-home-pin-btn"
      aria-label={`${pinned?(sketch?(en?'Unpin':'取消固定'):(en?'Unstar':'取消置顶')):(sketch?(en?'Pin':'固定项目'):(en?'Star':'置顶'))} · ${entry.name}`}
      aria-pressed={pinned} onClick={e=>{e.stopPropagation();localHomeMetaStore.togglePin(entry.id)}}>
      {sketch ? <Pin size={14} fill={pinned?'currentColor':'none'}/> : <Star size={14} fill={pinned?'currentColor':'none'}/>}
    </button>}
    {section === 'trash' && latest.current.ops?.restore && !disabled && <button type="button" className="local-home-restore-btn"
      aria-label={`${en?'Restore':'恢复'} · ${entry.name}`}
      onClick={()=>void operate(()=>latest.current.ops!.restore!(entry.id,entry.revision))}>
      <RotateCcw size={14}/>{en?'Restore':'恢复'}
    </button>}
    {section !== 'trash' && latest.current.ops&&!disabled&&<button type="button" className="local-home-entry-menu" aria-label={`${text.designEntryActions} · ${entry.name}`} aria-haspopup="menu" aria-expanded={menuFor===entry.id} onClick={()=>{setRenaming(null);setMenuFor(menuFor===entry.id?null:entry.id)}}><MoreVertical size={16}/></button>}
    {section !== 'trash' && menuFor===entry.id&&<div role="menu" className="local-home-entry-actions" aria-label={`${text.designEntryActions} · ${entry.name}`}>
     <button type="button" role="menuitem" onClick={()=>{setMenuFor(null);void run(()=>latest.current.open(entry.id))}}>{text.openDesignEntry}</button>
     <button type="button" role="menuitem" onClick={()=>{setRenaming({id:entry.id,name:entry.name});setMenuFor(null)}}>{text.renameDesignEntry}</button>
     <button type="button" role="menuitem" onClick={()=>{setMenuFor(null);void operate(()=>latest.current.ops!.duplicate(entry.id))}}>{text.duplicateDesignEntry}</button>
     <button type="button" role="menuitem" onClick={()=>{setMenuFor(null);void operate(()=>latest.current.ops!.trash(entry.id,entry.revision))}}>{text.trashDesignEntry}</button>
    </div>}
    {section !== 'trash' && folderList.length > 0 && menuFor === entry.id && <div className="local-home-folder-assign">
     <select aria-label={`${en?'Move to group':'移动到分组'} · ${entry.name}`} value={entryFolder}
      onChange={e=>{localHomeMetaStore.setEntryFolder(entry.id, e.target.value || null); setMenuFor(null)}}>
      <option value="">{en?'No group':'未分组'}</option>
      {folderList.map(folder => <option key={folder} value={folder}>{folder}</option>)}
     </select>
    </div>}
   </div>})}{!visible.length&&!partial&&ready&&<p className="local-home-empty">{query?text.noMatchingDesigns:section==='trash'?(en?'Trash is empty':'回收站为空'):section==='pinned'?(en?'No pinned designs yet':'还没有置顶设计'):source.kind==='desktop-files'?text.desktopFilesEmpty:text.noSavedDesigns}</p>}</div>)}
  </div>
 </section>
}
