import { expect,test,vi } from 'vitest'
import { localHomeSource, admitHomeDocumentCommand } from './local-home-source'
import type { DesktopSession } from './desktop-session'
const entries=[{id:'local-a',name:'A',revision:1,updatedAt:123,deleted:false}]
function web(){return {list:vi.fn(async()=>entries),open:vi.fn(async(_id:string)=>true)}}
function desktop(workspace=true){return {supportsWorkspace:workspace,activeDocumentId:'local-a',listWorkspace:vi.fn(async()=>({status:'ok' as const,documents:entries})),openWorkspace:vi.fn(async(_id:string)=>true),status:{error:null},trashWorkspace:vi.fn(async()=>({status:'cancelled' as const})),renameWorkspaceFile:vi.fn(async()=>true),duplicateWorkspaceFile:vi.fn(async()=>true)} as unknown as Pick<DesktopSession,'supportsWorkspace'|'activeDocumentId'|'listWorkspace'|'openWorkspace'|'status'|'trashWorkspace'|'renameWorkspaceFile'|'duplicateWorkspaceFile'>}
test('Web metadata listing and opening use only supplied local store callbacks',async()=>{
 const storage=web(),source=localHomeSource(null,storage);expect(source.kind).toBe('web-local');expect(await source.list()).toEqual(entries);expect(storage.open).not.toHaveBeenCalled();expect(await source.open('local-a')).toBe(true);expect(storage.open).toHaveBeenCalledWith('local-a')
})
test('Electron workspace uses capability API and never falls back to browser IndexedDB',async()=>{
 const native=desktop(),storage=web(),source=localHomeSource(native,storage);expect(source.kind).toBe('desktop-workspace');expect(await source.list()).toEqual(entries);expect(native.listWorkspace).toHaveBeenCalledWith(false);expect(native.openWorkspace).not.toHaveBeenCalled();expect(await source.open('local-a')).toBe(true);expect(native.openWorkspace).toHaveBeenCalledWith('local-a');expect(storage.list).not.toHaveBeenCalled();expect(storage.open).not.toHaveBeenCalled()
})
test('file-only Electron explicitly has no recent workspace capability, rather than loading web documents',async()=>{
 const native=desktop(false),storage=web(),source=localHomeSource(native,storage);expect(source.kind).toBe('desktop-files');expect(await source.list()).toEqual([]);expect(await source.open('x')).toBe(false);expect(native.listWorkspace).not.toHaveBeenCalled();expect(storage.list).not.toHaveBeenCalled()
})
test('native cancellation stays false; native list/open failure is not converted to success',async()=>{
 const native=desktop(),source=localHomeSource(native,web());vi.mocked(native.openWorkspace).mockResolvedValue(false);expect(await source.open('a')).toBe(false)
 native.status.error='Disk unavailable';await expect(source.open('a')).rejects.toThrow('Disk unavailable')
 vi.mocked(native.listWorkspace).mockResolvedValue({status:'error',code:'IO',message:'Read failed'});await expect(source.list()).rejects.toThrow('Read failed')
})
test('workspace Home routes rename/duplicate/trash to the session; cancelled stays false and errors propagate',async()=>{
 const native=desktop(),source=localHomeSource(native,web());expect(source.ops).toBeDefined();expect(source).toMatchObject({currentId:'local-a'})
 await source.ops!.rename!('local-a','Two');expect(native.renameWorkspaceFile).toHaveBeenCalledWith('local-a','Two')
 await source.ops!.duplicate!('local-a');expect(native.duplicateWorkspaceFile).toHaveBeenCalledWith('local-a')
 expect(await source.ops!.trash!('local-a',2)).toBe(false);expect(native.trashWorkspace).toHaveBeenCalledWith({id:'local-a',revision:2},true)
 vi.mocked(native.trashWorkspace).mockResolvedValue({status:'ok',id:'local-a',name:'A',revision:3,hash:'h',updatedAt:1,deleted:true});expect(await source.ops!.trash!('local-a',3)).toBe(true)
 vi.mocked(native.trashWorkspace).mockResolvedValue({status:'ok',id:'local-a',name:'A',revision:4,hash:'h',updatedAt:1,deleted:false});expect(await source.ops!.restore!('local-a',4)).toBe(true);expect(native.trashWorkspace).toHaveBeenCalledWith({id:'local-a',revision:4},false)
 vi.mocked(native.listWorkspace).mockResolvedValue({status:'ok',documents:[{...entries[0],hash:'h',deleted:true},{id:'local-b',name:'B',revision:1,updatedAt:2,deleted:false,hash:'b'}]});expect(await source.listDeleted!()).toEqual([{...entries[0],hash:'h',deleted:true}])
 vi.mocked(native.trashWorkspace).mockResolvedValue({status:'error',code:'WORKSPACE_CONFLICT',message:'冲突'});await expect(source.ops!.trash!('local-a',3)).rejects.toThrow('冲突')
})
test('web-local and file-only Home stay metadata-only without per-entry operations',async()=>{
 expect(localHomeSource(null,web()).ops).toBeUndefined()
 expect(localHomeSource(desktop(false),web()).ops).toBeUndefined()
})
test('workspace list pages forward keyset cursors and trash filter, rejecting incomplete cursors',async()=>{
 const base=desktop()
 const listWorkspace=vi.fn(async(includeDeleted:boolean, _limit?:number, _cursor?:{updatedAt:number;id:string}, _deletedOnly?:boolean)=>({
  status:'ok' as const,
  documents:includeDeleted?[{...entries[0],deleted:true}]:entries,
  hasMore:true,
  nextBeforeUpdatedAt:includeDeleted?90:123,
  nextBeforeId:includeDeleted?'local-trash-next':'local-a-next',
 }))
 const native={...base,listWorkspace} as unknown as Parameters<typeof localHomeSource>[0]
 const source=localHomeSource(native,web())
 expect(await source.listPage!({limit:1})).toEqual({entries,hasMore:true,nextCursor:{updatedAt:123,id:'local-a-next'}})
 expect(listWorkspace).toHaveBeenLastCalledWith(false,1,undefined)
 const cursor={updatedAt:123,id:'local-a-next'}
 expect(await source.listPage!({limit:2,cursor})).toMatchObject({hasMore:true,nextCursor:{updatedAt:123,id:'local-a-next'}})
 expect(listWorkspace).toHaveBeenLastCalledWith(false,2,cursor)
 const deleted=await source.listDeletedPage!({limit:3})
 expect(deleted.entries).toEqual([{...entries[0],deleted:true}])
 expect(deleted.nextCursor).toEqual({updatedAt:90,id:'local-trash-next'})
 expect(listWorkspace).toHaveBeenLastCalledWith(true,3,undefined,true)
 vi.mocked(listWorkspace).mockResolvedValueOnce({status:'ok',documents:[],hasMore:true} as never)
 await expect(source.listPage!({limit:1})).rejects.toThrow('游标无效')
})

test('open-in-new-tab routes only when the tab model advertises addWorkspaceTab',async()=>{
 const base=desktop()
 expect(localHomeSource(base,web()).openInNewTab).toBeUndefined()
 expect(localHomeSource(null,web()).openInNewTab).toBeUndefined()
 expect(localHomeSource(desktop(false),web()).openInNewTab).toBeUndefined()
 const addWorkspaceTab=vi.fn((_id:string,_name:string)=>true)
 const native={...base,addWorkspaceTab} as unknown as Parameters<typeof localHomeSource>[0]
 const source=localHomeSource(native,web())
 expect(await source.openInNewTab!('local-b','Beta')).toBe(true)
 expect(addWorkspaceTab).toHaveBeenCalledExactlyOnceWith('local-b','Beta')
 addWorkspaceTab.mockReturnValue(false)
 expect(await source.openInNewTab!('local-b','Beta')).toBe(false)
})

const available = {ready:true,switching:false,busy:false,transitioning:false,interactionActive:false,modalOwnsFocus:false}
test.each(['new','open','openPending'])('native Home %s respects every command ownership gate',name=>{
 expect(admitHomeDocumentCommand(name,available)).toBe(true)
 expect(admitHomeDocumentCommand(name,{...available,ready:false})).toBe(false)
 for(const key of ['switching','busy','transitioning','interactionActive','modalOwnsFocus'] as const)
  expect(admitHomeDocumentCommand(name,{...available,[key]:true})).toBe(false)
})
test('Home admission excludes hidden editor and settings commands; local preferences have their independent entry',()=>{
 for(const name of ['save','saveAs','recover','undo','redo','delete','settings'])expect(admitHomeDocumentCommand(name,available)).toBe(false)
})

test('permanent delete and empty-trash route only when the host advertises the capability',async()=>{
 const base=desktop()
 expect(localHomeSource(base,web()).ops?.purge).toBeUndefined()
 expect(localHomeSource(base,web()).ops?.emptyTrash).toBeUndefined()
 const purgeWorkspaceFile=vi.fn(async()=>({status:'ok' as const,id:'local-a',name:'A',revision:3,hash:'h',updatedAt:1,deleted:true}))
 const emptyWorkspaceTrash=vi.fn(async()=>({purged:2,reclaimedBytes:4096}))
 const native={...base,purgeWorkspaceFile,emptyWorkspaceTrash} as unknown as Parameters<typeof localHomeSource>[0]
 const source=localHomeSource(native,web())
 expect(await source.ops!.purge!('local-a',3)).toBe(true)
 expect(purgeWorkspaceFile).toHaveBeenCalledWith({id:'local-a',revision:3})
 expect(await source.ops!.emptyTrash!()).toEqual({purged:2,reclaimedBytes:4096})
 vi.mocked(purgeWorkspaceFile).mockResolvedValue({status:'error',code:'WORKSPACE_NOT_TRASHED',message:'请先移入回收站'} as never)
 await expect(source.ops!.purge!('local-a',3)).rejects.toThrow('请先移入回收站')
})


test('#4862 workspace Home exposes every open tab id through a stable snapshot',async()=>{
 let tabs=[{id:'local-a'},{id:'local-b'}]
 const listeners=new Set<()=>void>()
 const subscribeTabs=(listener:()=>void)=>{listeners.add(listener);return()=>{listeners.delete(listener)}}
 const native={...desktop(),tabsSnapshot:()=>tabs,subscribeTabs} as unknown as NonNullable<Parameters<typeof localHomeSource>[0]>
 const source=localHomeSource(native,web())
 expect(source.subscribeOpenIds).toBe(subscribeTabs)
 const first=source.openIdsSnapshot!()
 expect(first).toEqual(['local-a','local-b'])
 expect(source.openIdsSnapshot!()).toBe(first)
 tabs=[{id:'local-b'},{id:'local-c'}]
 expect(source.openIdsSnapshot!()).toEqual(['local-b','local-c','local-a'])
})
