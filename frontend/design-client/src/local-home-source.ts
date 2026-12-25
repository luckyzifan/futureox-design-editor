import type { DesktopSession } from './desktop-session'
import type { LocalEntry } from './local-store'

export type HomeEntry = Pick<LocalEntry,'id'|'name'|'revision'|'updatedAt'|'deleted'> & {
  createdAt?: number
  format?: 'fd' | 'fig' | 'sketch'
  thumbnail?: string
  folder?: string
}
export type HomeListCursor = { updatedAt: number; id: string }
export type HomeListPage = { entries: HomeEntry[]; hasMore: boolean; nextCursor?: HomeListCursor }
export type HomeListRequest = { limit: number; cursor?: HomeListCursor }
/** Per-document metadata operations surfaced on Home entries. Rename, duplicate
 * and trash stay optional so a host can offer restore or export alone. */
export type HomeDocumentOps = {
  rename?:(id:string,name:string)=>Promise<boolean>
  duplicate?:(id:string)=>Promise<boolean>
  trash?:(id:string,revision:number)=>Promise<boolean>
  restore?:(id:string,revision:number)=>Promise<boolean>
  purge?:(id:string,revision:number)=>Promise<boolean>
  emptyTrash?:()=>Promise<{purged:number;reclaimedBytes:number;warning?:string;purgedIds?:readonly string[]}>
  exportFile?:(id:string,revision:number)=>Promise<boolean>
  reveal?:(id:string)=>Promise<boolean>
}
export type HomeSource = {
  kind:'web-local'|'desktop-workspace'|'desktop-files'
  currentId?:string
  /** Every document currently open in a workspace tab (active and background). */
  openIds?: readonly string[]
  openIdsSnapshot?: ()=>readonly string[]
  subscribeOpenIds?: (listener:()=>void)=>()=>void
  list:(limit?:number)=>Promise<HomeEntry[]>
  listPage?:(request: HomeListRequest) => Promise<HomeListPage>
  listDeleted?:()=>Promise<HomeEntry[]>
  listDeletedPage?:(request: HomeListRequest) => Promise<HomeListPage>
  listTrash?:()=>Promise<HomeEntry[]>
  open:(id:string)=>Promise<boolean|'pending'>
  /** Adds the document as an inactive tab, or reuses the existing tab for it,
   * without adopting it into the current canvas. Hosts without a tab model
   * omit this capability so Home never promises a replace that cannot happen. */
  openInNewTab?:(id:string,name:string)=>Promise<boolean>
  /** Cache-first artboard preview. Listing itself stays metadata-only. */
  preview?:(entry:HomeEntry)=>Promise<string | undefined>
  ops?:HomeDocumentOps
}
type DesktopHomeSession = Pick<DesktopSession,'supportsWorkspace'|'activeDocumentId'|'listWorkspace'|'openWorkspace'|'status'|'trashWorkspace'|'renameWorkspaceFile'|'duplicateWorkspaceFile'> &
  Partial<Pick<DesktopSession,'purgeWorkspaceFile'|'emptyWorkspaceTrash'|'openWorkspaceAndWait'|'addWorkspaceTab'|'tabsSnapshot'|'subscribeTabs'>>
/** Capability routing only. No backend, authentication, document decoding or
 * preview generation while listing metadata. Opening retains existing guards. */
export function localHomeSource(desktop: DesktopHomeSession | null | undefined, web: { list:()=>Promise<HomeEntry[]>; listPage?:(request: HomeListRequest) => Promise<HomeListPage>; open:(id:string)=>Promise<boolean>; ops?:HomeDocumentOps; listDeleted?:()=>Promise<HomeEntry[]>; listDeletedPage?:(request: HomeListRequest) => Promise<HomeListPage>; listTrash?:()=>Promise<HomeEntry[]> }): HomeSource {
  if (!desktop) return {kind:'web-local',...web}
  if (!desktop.supportsWorkspace) return {kind:'desktop-files',list:async()=>[],open:async()=>false}
  const tabsSnapshot = desktop.tabsSnapshot
  const subscribeTabs = desktop.subscribeTabs
  let cachedTabs: readonly { id: string }[] | undefined
  let cachedIds: readonly string[] = []
  const openIdsSnapshot = () => {
    if (!tabsSnapshot) return desktop.activeDocumentId ? [desktop.activeDocumentId] : []
    const tabs = tabsSnapshot()
    if (tabs !== cachedTabs) {
      cachedTabs = tabs
      const ids = tabs.map(tab => tab.id)
      if (desktop.activeDocumentId && !ids.includes(desktop.activeDocumentId)) ids.push(desktop.activeDocumentId)
      cachedIds = ids
    }
    return cachedIds
  }
  return {kind:'desktop-workspace',currentId:desktop.activeDocumentId,
  ...(tabsSnapshot ? { openIdsSnapshot } : {}),
  ...(subscribeTabs ? { subscribeOpenIds: subscribeTabs } : {}),
  list:async limit=>{
    const result=await (limit===undefined?desktop.listWorkspace(false):desktop.listWorkspace(false,limit))
    if(result.status==='cancelled')return []
    if(result.status!=='ok')throw new Error(result.message)
    return result.documents
  },listPage:async request=>desktopListPage(await desktop.listWorkspace(false,request.limit,request.cursor)),listDeleted:async()=>{
    const result=await desktop.listWorkspace(true)
    if(result.status==='cancelled')return []
    if(result.status!=='ok')throw new Error(result.message)
    return result.documents.filter(document=>document.deleted)
  },listDeletedPage:async request=>desktopListPage(await desktop.listWorkspace(true,request.limit,request.cursor,true)),open:async id=>{
    const opened=await (desktop.openWorkspaceAndWait ? desktop.openWorkspaceAndWait(id) : desktop.openWorkspace(id))
    if(!opened&&desktop.status.error)throw new Error(desktop.status.error)
    return opened
  },
  ...(desktop.addWorkspaceTab ? { openInNewTab:async(id,name)=>desktop.addWorkspaceTab!(id,name) } : {}),
  ops:{
    rename:(id,name)=>desktop.renameWorkspaceFile(id,name),
    duplicate:id=>desktop.duplicateWorkspaceFile(id),
    trash:(id,revision)=>trashResult(desktop,id,revision,true),
    restore:(id,revision)=>trashResult(desktop,id,revision,false),
    ...(desktop.purgeWorkspaceFile ? { purge:async(id,revision)=>{
      const result=await desktop.purgeWorkspaceFile!({id,revision})
      if(result.status==='cancelled')return false
      if(result.status!=='ok')throw new Error(result.message)
      return true
    }} : {}),
    ...(desktop.emptyWorkspaceTrash ? { emptyTrash:()=>desktop.emptyWorkspaceTrash!() } : {}),
  }}
}

async function trashResult(desktop: DesktopHomeSession, id: string, revision: number, deleted: boolean) {
  const result=await desktop.trashWorkspace({id,revision},deleted)
  if(result.status==='cancelled')return false
  if(result.status!=='ok')throw new Error(result.message)
  return true
}
type WorkspaceListResult = Awaited<ReturnType<DesktopSession['listWorkspace']>>
function desktopListPage(result: WorkspaceListResult): HomeListPage {
  if(result.status==='cancelled') return { entries: [], hasMore: false }
  if(result.status!=='ok') throw new Error(result.message)
  const hasMore=result.hasMore===true
  const updatedAt=result.nextBeforeUpdatedAt
  const id=result.nextBeforeId
  if(hasMore && (typeof updatedAt!=='number' || !Number.isSafeInteger(updatedAt) || updatedAt<0 || typeof id!=='string' || !id))
    throw new Error('本地文档列表分页游标无效')
  return { entries: result.documents, hasMore, ...(hasMore && typeof updatedAt==='number' && typeof id==='string' ? { nextCursor: { updatedAt, id } } : {}) }
}

/** Native menus bypass DOM inert/focus boundaries. Admit file operations only
 * when no independent modal or pending editor operation owns the session. */
export function admitHomeDocumentCommand(name: string, state: {
  ready: boolean; switching: boolean; busy: boolean; transitioning: boolean
  interactionActive: boolean; modalOwnsFocus: boolean
}): boolean {
  return ['new', 'open', 'openPending', 'rename'].includes(name) && state.ready &&
    !state.switching && !state.busy && !state.transitioning &&
    !state.interactionActive && !state.modalOwnsFocus
}
