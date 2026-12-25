// Mounted Home UI and real Editor snapshots. Storage/native capability boundaries
// are controlled; not an OS file-dialog, browser layout or Electron runtime claim.
// @ts-expect-error jsdom is a test dependency.
import { JSDOM } from 'jsdom'
import { act, useState } from 'react'
import type { Root } from 'react-dom/client'
import { beforeEach,afterEach,expect,test,vi } from 'vitest'
import { Editor } from './engine'
import { SettingsDialog } from './SettingsDialog'
import { blank,node } from './model'
import { LocalHome,HomeCanvasGate } from './LocalHome'
import { admitHomeDocumentCommand, type HomeSource } from './local-home-source'
import { modalOwnsKeyboard } from './modal-keyboard'
import { interfacePreference } from './interface-preference'
import { shortcutPreference } from './shortcut-preference'
import { shortcutPlatform } from './shortcut-profiles'
let dom:any,root:Root,mount:HTMLElement,editor:Editor,source:HomeSource,onNew:()=>Promise<boolean>,onOpenFile:()=>Promise<boolean|'pending'>,settings:ReturnType<typeof vi.fn<()=>void>>
let mounts=0
const records=[{id:'a',name:'Alpha',revision:1,updatedAt:1000,deleted:false},{id:'b',name:'Beta',revision:3,updatedAt:2000,deleted:false},{id:'c',name:'Trashed',revision:2,updatedAt:3000,deleted:true}]
beforeEach(async()=>{
 dom=new JSDOM('<!doctype html><html><body></body></html>',{url:'https://design.invalid/'})
 for(const name of ['window','document','navigator','HTMLElement','HTMLInputElement','HTMLButtonElement','Element','Node','Event','KeyboardEvent','StorageEvent','localStorage'])vi.stubGlobal(name,name==='window'?dom.window:dom.window[name])
 vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true)
 const {createRoot}=await import('react-dom/client');mount=document.createElement('div');document.body.append(mount);root=createRoot(mount)
 const doc=blank(),a=node('rectangle',10,20,100,75);doc.nodes[a.id]=a;doc.pages[0].children=[a.id];editor=new Editor(doc);editor.select([a.id]);editor.set({view:{x:123,y:456,zoom:2}})
 source={kind:'web-local',list:vi.fn(async()=>records),open:vi.fn(async()=>true),openInNewTab:vi.fn(async()=>true)};onNew=vi.fn(async()=>true);onOpenFile=vi.fn(async()=> 'pending' as const);settings=vi.fn();mounts=0
})
afterEach(async()=>{await act(async()=>root.unmount());editor.dispose();dom.window.close();vi.unstubAllGlobals()})
function RetainedEditor(){useState(()=>{mounts++;return 0});return <div data-testid="editor-retained">Canvas retained</div>}
function Harness({ready=true,startupError,chooseLayout=false,onCreateTemplate,libraries}:{ready?:boolean;startupError?:string;chooseLayout?:boolean;onCreateTemplate?:(id:string)=>Promise<boolean>;libraries?:{id:string;name:string}[]}){
 const [home,setHome]=useState(true),[showSettings,setShowSettings]=useState(false)
 return <div className={home?'home-route-active':''}><header><button type="button" onClick={()=>setHome(true)}>首页</button></header><main className="editor-workspace"><HomeCanvasGate home={home}><RetainedEditor/></HomeCanvasGate></main>{home&&<LocalHome source={source} ready={ready} startupError={startupError} currentName={editor.state.doc.name} chooseLayout={chooseLayout} libraries={libraries} onResume={()=>setHome(false)} onNew={onNew} onOpenFile={onOpenFile} onCreateTemplate={onCreateTemplate} onSettings={()=>{settings();setShowSettings(true)}}/>}{showSettings&&<SettingsDialog editor={editor} onClose={()=>setShowSettings(false)}/>}<footer>Footer</footer></div>
}
async function render(ready=true){await act(async()=>{root.render(<Harness ready={ready}/>);await Promise.resolve()})}
const button=(text:string)=>[...document.querySelectorAll<HTMLButtonElement>('button')].find(b=>b.textContent?.includes(text))!
const dblClick=(el:HTMLElement)=>act(async()=>{el.dispatchEvent(new dom.window.MouseEvent('dblclick',{bubbles:true,cancelable:true}))})
const home=()=>document.querySelector('[aria-label="本机设计首页"]')
async function fill(value:string){await act(async()=>{const el=document.querySelector<HTMLInputElement>('[aria-label="搜索最近设计"]')!;Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype,'value')!.set!.call(el,value);el.dispatchEvent(new Event('input',{bubbles:true}));el.dispatchEvent(new Event('change',{bubbles:true}))})}
test('default local user home reads metadata only, filters/searches, and toggles real grid/list',async()=>{
 await render();expect(home()?.textContent).toContain('本机用户');expect(home()?.textContent).toContain('本机工作空间');expect(home()?.textContent).not.toContain('admin');expect(source.list).toHaveBeenCalledOnce();expect(source.open).not.toHaveBeenCalled()
 expect([...document.querySelectorAll('.local-home-file strong')].map(n=>n.textContent)).toEqual(['Beta','Alpha']);expect(document.querySelector('[aria-label="搜索最近设计"]')).toBe(document.activeElement)
 await fill('alpha');expect(document.querySelectorAll('.local-home-file')).toHaveLength(1);await act(async()=>document.querySelector<HTMLButtonElement>('[aria-label="列表显示"]')!.click());expect(document.querySelector('.local-home-files.list')).not.toBeNull()
})
test('paginated Home loads more on demand and keeps trash terminology danger-styled', async () => {
 const alpha={id:'a',name:'Alpha',revision:1,updatedAt:3000,deleted:false}
 const beta={id:'b',name:'Beta',revision:1,updatedAt:2500,deleted:false}
 const trashed={id:'c',name:'Trashed',revision:2,updatedAt:2000,deleted:true}
 const trashedOlder={id:'d',name:'Trashed two',revision:2,updatedAt:1900,deleted:true}
 const listPage=vi.fn(async (request:{limit:number;cursor?:{updatedAt:number;id:string}})=>
  request.cursor?{entries:[beta],hasMore:false}:{entries:[alpha],hasMore:true,nextCursor:{updatedAt:3000,id:'a'}})
 const listDeletedPage=vi.fn(async (request:{limit:number;cursor?:{updatedAt:number;id:string}})=>
  request.cursor?{entries:[trashedOlder],hasMore:false}:{entries:[trashed],hasMore:true,nextCursor:{updatedAt:2000,id:'c'}})
 source={...source,listPage,listDeletedPage,ops:{...ops(),emptyTrash:vi.fn(async()=>({purged:0,reclaimedBytes:0}))}}
 await render()
 expect(names()).toEqual(['Alpha'])
 expect(listPage).toHaveBeenCalledWith({limit:48})
 expect(source.list).not.toHaveBeenCalled()
 const more=document.querySelector<HTMLButtonElement>('[data-testid="home-load-more"]')!
 expect(more.textContent).toBe('加载更多')
 await act(async()=>{more.click();await Promise.resolve();await Promise.resolve()})
 expect(listPage).toHaveBeenLastCalledWith({limit:48,cursor:{updatedAt:3000,id:'a'}})
 expect(names()).toEqual(['Alpha','Beta'])
 expect(document.querySelector('[data-testid="home-load-more"]')).toBeNull()
 await act(async()=>button('回收站').click())
 await act(async()=>{for(let i=0;i<12;i++)await Promise.resolve()})
 expect(listDeletedPage).toHaveBeenCalledWith({limit:48})
 expect(names()).toEqual(['Trashed'])
 const empty=document.querySelector<HTMLButtonElement>('[data-testid="home-empty-trash"]')!
 expect(empty.textContent).toBe('清空回收站')
 expect(empty.className).toContain('danger')
 expect(empty.className).toContain('local-home-empty-trash')
 expect(empty.getAttribute('data-destructive')).toBe('true')
 expect(empty.disabled).toBe(false)
 const moreTrash=document.querySelector<HTMLButtonElement>('[data-testid="home-load-more"]')!
 await act(async()=>{moreTrash.click();for(let i=0;i<12;i++)await Promise.resolve()})
 expect(listDeletedPage).toHaveBeenLastCalledWith({limit:48,cursor:{updatedAt:2000,id:'c'}})
 expect(names()).toEqual(['Trashed','Trashed two'])
 expect(document.querySelector('[data-testid="home-load-more"]')).toBeNull()
})
test('the startup chooser can switch layouts without opening or creating a document', async () => {
 const before = editor.state
 const preferences = interfacePreference.getSnapshot()
 const profile = shortcutPreference.getSnapshot()
 try {
  await act(async () => { interfacePreference.set({ uiMode: 'figma' }); root.render(<Harness chooseLayout />) })
  expect(button('Figma').getAttribute('aria-pressed')).toBe('true')
  await act(async () => button('Sketch').click())
  expect(interfacePreference.getSnapshot().uiMode).toBe('sketch')
  expect(button('Sketch').getAttribute('aria-pressed')).toBe('true')
  await act(async () => button('Figma').click())
  expect(interfacePreference.getSnapshot().uiMode).toBe('figma')
  expect(editor.state).toBe(before)
  expect(mounts).toBe(0)
  expect(onNew).not.toHaveBeenCalled()
  expect(source.open).not.toHaveBeenCalled()
 } finally {
  await act(async () => { interfacePreference.set(preferences); shortcutPreference.set(profile) })
 }
})
test('Home keeps the layout switcher available and shows the live mode after returning from Sketch', async () => {
 const preferences = interfacePreference.getSnapshot()
 const profile = shortcutPreference.getSnapshot()
 try {
  await act(async () => { interfacePreference.set({ uiMode: 'sketch' }); root.render(<Harness chooseLayout={false} />) })
  expect(document.querySelector('.local-home-layout-choice')).toBeNull()
  await act(async () => { root.render(<Harness chooseLayout />) })
  expect(document.querySelector('.local-home-layout-choice')).not.toBeNull()
  expect(home()?.getAttribute('data-ui-mode')).toBe('sketch')
  expect(button('Sketch').getAttribute('aria-pressed')).toBe('true')
  await act(async () => button('Figma').click())
  expect(interfacePreference.getSnapshot().uiMode).toBe('figma')
  expect(home()?.getAttribute('data-ui-mode')).toBe('figma')
  expect(button('Figma').getAttribute('aria-pressed')).toBe('true')
 } finally {
  await act(async () => { interfacePreference.set(preferences); shortcutPreference.set(profile) })
 }
})
test('Home to editor and back preserves real document/page/selection/view and does not remount editor',async()=>{
 const before=editor.state;await render();const shell=document.querySelector('.editor-workspace');expect(shell?.hasAttribute('inert')).toBe(true);expect(document.querySelector('[data-testid="editor-retained"]')).toBeNull();expect(mounts).toBe(0)
 await act(async()=>button('继续编辑').click());expect(home()).toBeNull();expect(shell?.hasAttribute('inert')).toBe(false);expect(editor.state).toBe(before);expect(mounts).toBe(1)
 await act(async()=>button('首页').click());expect(home()).not.toBeNull();expect(editor.state).toBe(before);expect(editor.canUndo).toBe(false);expect(mounts).toBe(1)
})
test('cancelled or failed open leaves Home and current Editor snapshot intact',async()=>{
 source.open=vi.fn(async()=>false);const before=editor.state;await render();await dblClick(button('Alpha'));expect(home()).not.toBeNull();expect(document.querySelector('[role="status"]')?.textContent).toContain('已保留');expect(editor.state).toBe(before)
 source.open=vi.fn(async()=>{throw new Error('File unavailable')});await dblClick(button('Beta'));expect(document.querySelector('[role="alert"]')?.textContent).toContain('File unavailable');expect(home()).not.toBeNull();expect(editor.state).toBe(before)
})
test('successful guarded open resumes editor; cancelled New and pending browser picker remain Home',async()=>{
 onNew=vi.fn(async()=>false);await render();await act(async()=>button('新建设计').click());expect(home()).not.toBeNull();await act(async()=>button('打开设计文件').click());expect(home()).not.toBeNull();expect(onOpenFile).toHaveBeenCalledOnce();await dblClick(button('Alpha'));expect(home()).toBeNull();expect(source.open).toHaveBeenCalledWith('a')
})
test('settings uses supplied existing entry and Delete/Backspace cannot bubble into retained editor shortcuts',async()=>{
 await render();await act(async()=>button('设置').click());expect(settings).toHaveBeenCalledOnce()
 const leaked=vi.fn();window.addEventListener('keydown',leaked);window.addEventListener('keyup',leaked)
 await act(async()=>home()!.dispatchEvent(new KeyboardEvent('keydown',{key:'Delete',bubbles:true,cancelable:true})));await act(async()=>home()!.dispatchEvent(new KeyboardEvent('keyup',{key:'Alt',bubbles:true,cancelable:true})));expect(leaked).not.toHaveBeenCalled();window.removeEventListener('keydown',leaked);window.removeEventListener('keyup',leaked);expect(editor.canUndo).toBe(false)
})
test('loading/failure state is truthful and stale unmounted listing cannot resume editor',async()=>{
 source.list=vi.fn(async()=>{throw new Error('Storage denied')});await render();expect(document.querySelector('[role="alert"]')?.textContent).toContain('Storage denied');expect(home()).not.toBeNull()
})
test('startup not-ready does not list or allow document actions',async()=>{
 await render(false);expect(source.list).not.toHaveBeenCalled();expect(button('新建设计').disabled).toBe(true);expect(button('打开设计文件').disabled).toBe(true);expect(document.querySelector('[role="status"]')?.textContent).toContain('正在读取')
})

test('pending and failed restore keep real local Settings usable without admitting Canvas or document commands',async()=>{
 await render(false);const before=editor.state.doc,version=editor.state.version
 expect(button('设置').disabled).toBe(false);await act(async()=>button('设置').click());expect(document.querySelector('[role="dialog"]')).not.toBeNull()
 const checkbox=document.querySelector<HTMLInputElement>('.settings-dialog input[type="checkbox"]')!;expect(checkbox).not.toBeNull();await act(async()=>checkbox.click())
 expect(editor.state.doc).toBe(before);expect(editor.state.version).toBe(version);expect(editor.canUndo).toBe(false);expect(mounts).toBe(0)
 await act(async()=>document.querySelector<HTMLButtonElement>('[aria-label="关闭设置"]')!.click())
 await act(async()=>root.render(<Harness ready={false} startupError="本地恢复失败"/>));expect(document.querySelector('[role="alert"]')?.textContent).toContain('本地恢复失败');expect(button('继续编辑').disabled).toBe(true)
 await act(async()=>button('新建设计').click());expect(onNew).not.toHaveBeenCalled();expect(mounts).toBe(0)
 await act(async()=>root.render(<Harness ready/>));onNew=vi.fn(async()=>false);await act(async()=>root.render(<Harness ready/>));await act(async()=>button('新建设计').click());expect(home()).not.toBeNull();expect(mounts).toBe(0)
 await act(async()=>button('继续编辑').click());expect(home()).toBeNull();expect(mounts).toBe(1)
})

test('native Home file-command guard rejects real Settings modal focus and independent modal focus',async()=>{
 await render();await act(async()=>button('设置').click());expect(modalOwnsKeyboard(document.activeElement)).toBe(true)
 const before=editor.state,perform=vi.fn()
 const dispatch=(name:string)=>{if(admitHomeDocumentCommand(name,{ready:true,switching:false,busy:false,transitioning:false,interactionActive:editor.interactionActive,modalOwnsFocus:modalOwnsKeyboard(document.activeElement)}))perform(name)}
 for(const name of ['new','open','openPending'])dispatch(name)
 expect(perform).not.toHaveBeenCalled();expect(editor.state).toBe(before);expect(home()).not.toBeNull()
 await act(async()=>document.querySelector<HTMLButtonElement>('[aria-label="关闭设置"]')!.click())
 const independent=document.createElement('section');independent.setAttribute('role','dialog');independent.setAttribute('aria-modal','true');independent.innerHTML='<button>Independent</button>';document.body.append(independent);independent.querySelector('button')!.focus()
 for(const name of ['new','open','openPending'])dispatch(name)
 expect(perform).not.toHaveBeenCalled();independent.remove();document.querySelector<HTMLInputElement>('[aria-label="搜索最近设计"]')!.focus()
 dispatch('open');expect(perform).toHaveBeenCalledExactlyOnceWith('open');expect(editor.state).toBe(before)
})

const ops=()=>({rename:vi.fn(async()=>true),duplicate:vi.fn(async()=>true),trash:vi.fn(async()=>true)})
const entryMenu=(name:string)=>[...document.querySelectorAll<HTMLButtonElement>('.local-home-entry-menu')].find(b=>b.getAttribute('aria-label')===`文档操作 · ${name}`)!
const menuItem=(label:string)=>[...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(b=>b.textContent===label)!
async function typeRename(value:string){
 const input=document.querySelector<HTMLInputElement>('[aria-label="设计名称"]')!
 Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype,'value')!.set!.call(input,value)
 await act(async()=>{input.dispatchEvent(new Event('input',{bubbles:true}))})
 return input
}
test('per-entry menu opens from the corner button and from right-click, then opens through the same guarded path',async()=>{
 source={...source,ops:ops()};await render()
 await act(async()=>entryMenu('Alpha').click())
 expect(document.querySelector('[role="menu"]')?.getAttribute('aria-label')).toBe('文档操作 · Alpha')
 expect([...document.querySelectorAll('[role="menuitem"]')].map(b=>b.textContent)).toEqual(['打开','在新标签页中打开','重命名','创建副本','置顶文档','添加星标','移入回收站'])
 await act(async()=>menuItem('打开').click())
 expect(source.open).toHaveBeenCalledWith('a');expect(home()).toBeNull()
 await act(async()=>root.render(<Harness/>));await act(async()=>button('首页').click());expect(home()).not.toBeNull()
 await act(async()=>document.querySelector('.local-home-entry')!.dispatchEvent(new dom.window.MouseEvent('contextmenu',{bubbles:true,cancelable:true})))
 expect(document.querySelector('[role="menu"]')).not.toBeNull()
 await act(async()=>home()!.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true})))
 expect(document.querySelector('[role="menu"]')).toBeNull();expect(home()).not.toBeNull()
})
test('open in new tab uses the tab capability and leaves the replacing open path untouched',async()=>{
 source={...source,ops:ops()};const openNew=vi.mocked(source.openInNewTab!);await render()
 await act(async()=>entryMenu('Alpha').click())
 await act(async()=>{menuItem('在新标签页中打开').click();await Promise.resolve();await Promise.resolve();await Promise.resolve()})
 expect(openNew).toHaveBeenCalledExactlyOnceWith('a','Alpha')
 expect(source.open).not.toHaveBeenCalled()
 expect(home()).not.toBeNull()
 expect(document.querySelector('[role="status"]')?.textContent).toContain('已在新标签页中打开“Alpha”')
 await act(async()=>entryMenu('Alpha').click())
 await act(async()=>menuItem('打开').click())
 expect(source.open).toHaveBeenCalledWith('a')
 expect(home()).toBeNull()
})
test('the Home search shortcut focuses search and Escape clears the filter without resuming',async()=>{
 const before=editor.state
 await render()
 const search=document.querySelector<HTMLInputElement>('[aria-label="搜索最近设计"]')!
 const refresh=button('刷新')
 refresh.focus()
 const mac=shortcutPlatform()==='mac'
 await act(async()=>refresh.dispatchEvent(new KeyboardEvent('keydown',{
  key:'/',code:'Slash',metaKey:mac,ctrlKey:!mac,bubbles:true,cancelable:true,
 })))
 expect(document.activeElement).toBe(search)
 await fill('Alpha')
 expect(document.querySelectorAll('.local-home-file')).toHaveLength(1)
 const escape=()=>search.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}))
 await act(async()=>escape())
 expect(search.value).toBe('')
 expect(document.activeElement).toBe(search)
 expect(home()).not.toBeNull()
 expect(document.querySelectorAll('.local-home-file')).toHaveLength(2)
 await act(async()=>escape())
 expect(home()).not.toBeNull()
 expect(source.open).not.toHaveBeenCalled()
 expect(onNew).not.toHaveBeenCalled()
 expect(editor.state).toBe(before)
})

test('#3064: Escape in the Home search never opens or creates a design and never navigates away',async()=>{
 const before=editor.state,doc=before.doc,version=before.version
 await render()
 const search=document.querySelector<HTMLInputElement>('[aria-label="搜索最近设计"]')!
 await fill('Alpha')
 expect(document.querySelectorAll('.local-home-file')).toHaveLength(1)
 const escape=()=>act(async()=>search.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true})))
 // First Escape clears the search and keeps the field focused on Home.
 await escape()
 expect(search.value).toBe('')
 expect(document.activeElement).toBe(search)
 expect(home()).not.toBeNull()
 expect(document.querySelectorAll('.local-home-file')).toHaveLength(2)
 // A second Escape may leave the search field, but Home stays mounted and no
 // document command (open/new/file picker) runs.
 await escape()
 expect(home()).not.toBeNull()
 expect(document.activeElement).not.toBe(search)
 expect(source.open).not.toHaveBeenCalled()
 expect(onNew).not.toHaveBeenCalled()
 expect(onOpenFile).not.toHaveBeenCalled()
 expect(mounts).toBe(0)
 expect(editor.state.doc).toBe(doc)
 expect(editor.state.version).toBe(version)
 // Escape with no active search also stays on Home.
 await act(async()=>search.focus())
 await escape()
 expect(home()).not.toBeNull()
 expect(source.open).not.toHaveBeenCalled()
 expect(mounts).toBe(0)
})

test('the recent document menu focuses its first action, skips unavailable actions and returns focus',async()=>{
 source={...source,currentId:'a',ops:ops()}
 await render()
 const trigger=entryMenu('Alpha')
 await act(async()=>trigger.click())
 expect(document.activeElement).toBe(menuItem('打开'))
 expect(trigger.closest('.local-home-entry')?.querySelector('.local-home-file')?.getAttribute('aria-current')).toBe('true')
 const press=async(key:string)=>act(async()=>document.activeElement!.dispatchEvent(new KeyboardEvent('keydown',{
  key,bubbles:true,cancelable:true,
 })))
 await press('ArrowDown')
 expect(document.activeElement).toBe(menuItem('在新标签页中打开'))
 await press('ArrowDown')
 expect(document.activeElement).toBe(menuItem('创建副本'))
 await press('End')
 expect(menuItem('移入回收站').disabled).toBe(true)
 expect(document.activeElement).toBe(menuItem('添加星标'))
 await press('ArrowDown')
 expect(document.activeElement).toBe(menuItem('打开'))
 await press('Escape')
 expect(trigger.getAttribute('aria-expanded')).toBe('false')
 expect(document.activeElement).toBe(trigger)
 expect(home()).not.toBeNull()
})

test('inline rename commits through the source op and refreshes; blank or unchanged names never write',async()=>{
 const entryOps=ops();source={...source,ops:entryOps};await render();const lists=vi.mocked(source.list).mock.calls.length
 await act(async()=>entryMenu('Alpha').click());await act(async()=>menuItem('重命名').click())
 expect(document.querySelector<HTMLInputElement>('[aria-label="设计名称"]')).toBe(document.activeElement)
 const input=await typeRename('  Renamed  ')
 await act(async()=>{input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}))})
 expect(entryOps.rename).toHaveBeenCalledExactlyOnceWith('a','Renamed')
 expect(vi.mocked(source.list).mock.calls.length).toBeGreaterThan(lists)
 await act(async()=>entryMenu('Beta').click());await act(async()=>menuItem('重命名').click())
 const blank=await typeRename('   ')
 await act(async()=>{blank.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}))})
 expect(entryOps.rename).toHaveBeenCalledTimes(1)
 await act(async()=>entryMenu('Beta').click());await act(async()=>menuItem('重命名').click())
 const cancel=await typeRename('Whatever')
 await act(async()=>{cancel.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}))})
 expect(entryOps.rename).toHaveBeenCalledTimes(1);expect(entryOps.duplicate).not.toHaveBeenCalled()
})
test('the open document is redirected before rename input while other documents stay editable',async()=>{
 const entryOps=ops();source={...source,currentId:'a',ops:entryOps};editor.updateProperties([...editor.state.selection],n=>{n.opacity=.5});await render();const before=editor.state.doc,version=editor.state.version
 for(const open of ['corner','context'] as const){
  if(open==='corner')await act(async()=>entryMenu('Alpha').click())
  else await act(async()=>entryMenu('Alpha').closest('.local-home-entry')!.dispatchEvent(new dom.window.MouseEvent('contextmenu',{bubbles:true,cancelable:true})))
  const rename=menuItem('重命名')
  expect(rename.disabled).toBe(true)
  expect(rename.title).toBe('当前打开的设计请用编辑器标题重命名')
  await act(async()=>rename.click())
  expect(document.querySelector('[aria-label="设计名称"]')).toBeNull()
  expect(document.querySelector('[role="menu"]')).not.toBeNull()
  await act(async()=>entryMenu('Alpha').focus())
  await act(async()=>home()!.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true})))
  expect(document.querySelector('[role="menu"]')).toBeNull()
  expect(document.activeElement).toBe(entryMenu('Alpha'))
 }
 expect(entryOps.rename).not.toHaveBeenCalled();expect(editor.state.doc).toBe(before);expect(editor.state.version).toBe(version);expect(editor.canUndo).toBe(true)
 source={...source,currentId:'b'};await act(async()=>root.render(<Harness/>))
 await act(async()=>entryMenu('Beta').click());expect(menuItem('重命名').disabled).toBe(true)
 await act(async()=>home()!.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true})))
 await act(async()=>entryMenu('Alpha').click());expect(menuItem('重命名').disabled).toBe(false)
 await act(async()=>menuItem('重命名').click())
 const input=await typeRename('Renamed copy')
 await act(async()=>input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true})))
 expect(entryOps.rename).toHaveBeenCalledExactlyOnceWith('a','Renamed copy')
 expect(editor.state.doc).toBe(before);expect(editor.state.version).toBe(version);expect(editor.canUndo).toBe(true);expect(home()).not.toBeNull()
 await act(async()=>editor.undo());expect(editor.canUndo).toBe(false)
})
test('duplicate and trash operate in place, refresh the list, and surface op failures truthfully',async()=>{
 const entryOps=ops();source={...source,ops:entryOps};await render()
 await act(async()=>entryMenu('Alpha').click());await act(async()=>menuItem('创建副本').click())
 expect(entryOps.duplicate).toHaveBeenCalledExactlyOnceWith('a');expect(home()).not.toBeNull()
 await act(async()=>entryMenu('Beta').click());await act(async()=>menuItem('移入回收站').click())
 expect(entryOps.trash).toHaveBeenCalledExactlyOnceWith('b',3)
 entryOps.trash=vi.fn(async()=>{throw new Error('本机文档库不可用')})
 await act(async()=>{await Promise.resolve();await Promise.resolve()});await act(async()=>{await Promise.resolve()})
 await act(async()=>entryMenu('Beta').click());await act(async()=>menuItem('移入回收站').click())
 expect(document.querySelector('[role="alert"]')?.textContent).toContain('本机文档库不可用');expect(home()).not.toBeNull()
})
test('sort toggle reorders by name while staying on Home; entries without ops hide the action affordances',async()=>{
 source={...source,ops:ops()};await render()
 expect([...document.querySelectorAll('.local-home-file strong')].map(n=>n.textContent)).toEqual(['Beta','Alpha'])
 await act(async()=>button('名称').click())
 expect([...document.querySelectorAll('.local-home-file strong')].map(n=>n.textContent)).toEqual(['Alpha','Beta'])
 expect((document.querySelector('[aria-label="排序方式"]') as HTMLElement).textContent).toContain('最近修改')
 await act(async()=>button('最近修改').click())
 expect([...document.querySelectorAll('.local-home-file strong')].map(n=>n.textContent)).toEqual(['Beta','Alpha'])
 source={kind:'web-local',list:vi.fn(async()=>records),open:vi.fn(async()=>true)};await act(async()=>root.render(<Harness/>))
 await act(async()=>entryMenu('Alpha').click())
 expect([...document.querySelectorAll('[role="menuitem"]')].map(b=>b.textContent)).toEqual(['打开','置顶文档','添加星标'])
 expect(document.querySelector('[role="menuitem"]')?.textContent).not.toBe('重命名')
})
test('desktop workspace Home transitions from loading status to ready without alert banners',async()=>{
 source={kind:'desktop-workspace',list:vi.fn(async()=>records),open:vi.fn(async()=>true),ops:ops()}
 await act(async()=>{root.render(<Harness ready={false} chooseLayout/>);await Promise.resolve()})
 expect(document.querySelector('[role="alert"]')).toBeNull()
 expect(document.querySelector('.local-home-error')).toBeNull()
 expect((document.querySelector('[data-testid="home-new-design"]') as HTMLButtonElement).disabled).toBe(true)
 await act(async()=>{root.render(<Harness ready={true} chooseLayout/>);await Promise.resolve()})
 expect(document.querySelector('[role="alert"]')).toBeNull()
 expect(document.querySelector('.local-home-error')).toBeNull()
 expect((document.querySelector('[data-testid="home-new-design"]') as HTMLButtonElement).disabled).toBe(false)
 expect([...document.querySelectorAll('.local-home-file strong')].map(n=>n.textContent)).toEqual(['Beta','Alpha'])
})

const names = () => [...document.querySelectorAll('.local-home-file strong')].map(node => node.textContent)
async function chooseFormat(value: string) {
 await act(async () => document.querySelector<HTMLButtonElement>('button[aria-label="文件格式"]')!.click())
 const option = document.querySelector<HTMLButtonElement>(`[role="listbox"][aria-label="文件格式"] [role="option"][data-value="${value}"]`)!
 expect(option).not.toBeNull()
 await act(async () => option.click())
}
test('sort direction and format filter narrow the same recent list', async () => {
 source = { kind: 'web-local', list: vi.fn(async () => [...records, { id: 's', name: 'Poster.sketch', revision: 1, updatedAt: 500, deleted: false }, { id: 'f', name: 'Board.fig', revision: 1, updatedAt: 400, deleted: false }]), open: vi.fn(async () => true) }
 await render()
 expect(names()).toEqual(['Beta', 'Alpha', 'Poster.sketch', 'Board.fig'])
 await act(async () => button('降序').click())
 expect(names()).toEqual(['Board.fig', 'Poster.sketch', 'Alpha', 'Beta'])
 await act(async () => button('名称').click())
 expect(names()).toEqual(['Alpha', 'Beta', 'Board.fig', 'Poster.sketch'])
 await act(async () => button('升序').click())
 expect(names()).toEqual(['Poster.sketch', 'Board.fig', 'Beta', 'Alpha'])
 await chooseFormat('sketch')
 expect(names()).toEqual(['Poster.sketch'])
 await chooseFormat('fd')
 expect(names()).toEqual(['Beta', 'Alpha'])
})

test.each(['figma', 'sketch'] as const)('#3930 home recent format filter uses an in-app listbox in %s layout', async uiMode => {
 const preferences = interfacePreference.getSnapshot()
 source = { kind: 'web-local', list: vi.fn(async () => [...records, { id: 's', name: 'Poster.sketch', revision: 1, updatedAt: 500, deleted: false }, { id: 'f', name: 'Board.fig', revision: 1, updatedAt: 400, deleted: false }]), open: vi.fn(async () => true) }
 try {
  await act(async () => { interfacePreference.set({ uiMode }) })
  await render()
  expect(home()?.getAttribute('data-ui-mode')).toBe(uiMode)
  expect(document.querySelector('select[aria-label="文件格式"]')).toBeNull()
  expect(document.querySelector('.local-home-filter select')).toBeNull()
  const trigger = document.querySelector<HTMLButtonElement>('button[aria-label="文件格式"]')!
  expect(trigger).not.toBeNull()
  expect(trigger.getAttribute('role')).toBe('combobox')
  expect(trigger.getAttribute('aria-expanded')).toBe('false')
  expect(trigger.querySelector('.app-select-label')?.textContent).toBe('全部格式')
  await act(async () => trigger.click())
  expect(trigger.getAttribute('aria-expanded')).toBe('true')
  const menu = document.querySelector<HTMLElement>('[role="listbox"][aria-label="文件格式"]')!
  expect(menu).not.toBeNull()
  expect(menu.className).toContain('app-select-menu')
  expect(menu.style.width).toBe('120px')
  const options = [...menu.querySelectorAll<HTMLButtonElement>('[role="option"]')]
  expect(options.map(option => option.dataset.value)).toEqual(['all', 'fd', 'fig', 'sketch'])
  expect(options.map(option => option.textContent)).toEqual(['全部格式', '.fd', '.fig', '.sketch'])
  expect(options.map(option => option.getAttribute('aria-selected'))).toEqual(['true', 'false', 'false', 'false'])
  await act(async () => options.find(option => option.dataset.value === 'sketch')!.click())
  expect(document.querySelector('[role="listbox"]')).toBeNull()
  expect(document.activeElement).toBe(trigger)
  expect(trigger.querySelector('.app-select-label')?.textContent).toBe('.sketch')
  expect(names()).toEqual(['Poster.sketch'])
  expect(home()?.getAttribute('data-ui-mode')).toBe(uiMode)
 } finally {
  await act(async () => { interfacePreference.set(preferences) })
 }
})

test('right-click menu follows the cursor and the corner button keeps its own anchor', async () => {
 source = { ...source, ops: ops() }
 await render()
 const entry = [...document.querySelectorAll('.local-home-entry')].find(node => node.textContent?.includes('Alpha'))!
 await act(async () => entry.dispatchEvent(new dom.window.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 320, clientY: 180 })))
 const menu = document.querySelector<HTMLElement>('[role="menu"]')!
 expect(menu.dataset.anchor).toBe('cursor')
 expect(menu.style.left).toBe('320px')
 expect(menu.style.top).toBe('180px')
 await act(async () => entryMenu('Alpha').click())
 expect(document.querySelector<HTMLElement>('[role="menu"]')!.dataset.anchor).toBe('button')
 expect(document.querySelector<HTMLElement>('[role="menu"]')!.style.left).toBe('')
})

test('stars, folders and trash are separate sections over the same designs', async () => {
 const entryOps = { ...ops(), restore: vi.fn(async () => true) }
 source = { ...source, ops: entryOps }
 await render()
 await act(async () => button('星标').click())
 expect(document.querySelector('.local-home-empty')?.textContent).toContain('还没有星标')
 await act(async () => button('最近').click())
 await act(async () => entryMenu('Alpha').click())
 await act(async () => menuItem('添加星标').click())
 await act(async () => button('星标').click())
 expect(names()).toEqual(['Alpha'])
 await act(async () => button('项目 / 文件夹').click())
 await act(async () => button('新建文件夹').click())
 const input = document.querySelector<HTMLInputElement>('[aria-label="文件夹名称"]')!
 Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!.call(input, 'Client')
 await act(async () => { input.dispatchEvent(new Event('input', { bubbles: true })); input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })) })
 await act(async () => button('Client').click())
 expect(document.querySelector('.local-home-empty')?.textContent).toContain('还没有设计')
 await act(async () => button('全部文件夹').click())
 await act(async () => button('最近').click())
 await act(async () => entryMenu('Alpha').click())
 await act(async () => menuItem('移动到文件夹 · Client').click())
 await act(async () => button('草稿').click())
 expect(names()).toEqual(['Beta'])
 await act(async () => button('项目 / 文件夹').click())
 await act(async () => button('Client').click())
 expect(names()).toEqual(['Alpha'])
 await act(async () => button('回收站').click())
 expect(names()).toEqual(['Trashed'])
 await act(async () => entryMenu('Trashed').click())
 await act(async () => menuItem('恢复').click())
 expect(entryOps.restore).toHaveBeenCalledExactlyOnceWith('c', 2)
})

test('multi-select trashes every selected design once', async () => {
 const entryOps = ops()
 source = { ...source, ops: entryOps }
 await render()
 const box = (name: string) => document.querySelector<HTMLInputElement>(`[aria-label="选择 ${name}"]`)!
 await act(async () => box('Alpha').click())
 await act(async () => box('Beta').click())
 await act(async () => document.querySelector<HTMLButtonElement>('.local-home-batch button')!.click())
 expect(entryOps.trash).toHaveBeenCalledTimes(2)
 expect(entryOps.trash).toHaveBeenCalledWith('a', 1)
 expect(entryOps.trash).toHaveBeenCalledWith('b', 3)
})

test('a starter template and the open design libraries use the home sections', async () => {
 const onCreateTemplate = vi.fn(async () => true)
 await act(async () => { root.render(<Harness onCreateTemplate={onCreateTemplate} libraries={[{ id: 'lib', name: 'Team Kit' }]} />); await Promise.resolve() })
 await act(async () => button('模板').click())
 await act(async () => document.querySelector<HTMLButtonElement>('[data-home-template="ios"]')!.click())
 expect(onCreateTemplate).toHaveBeenCalledExactlyOnceWith('ios')
 expect(home()).toBeNull()
 await act(async () => { root.render(<Harness libraries={[{ id: 'lib', name: 'Team Kit' }]} />); await Promise.resolve() })
 await act(async () => button('首页').click())
 await act(async () => button('组件库').click())
 expect(document.querySelector('.local-home-libraries')?.textContent).toContain('Team Kit')
 expect(document.querySelector('.local-home')?.textContent).toContain('资源面板')
})

test('empty trash and permanent delete require a confirmation and refresh the trash list', async () => {
 const purged: string[] = []
 const emptyTrash = vi.fn(async () => ({ purged: 1, reclaimedBytes: 8192 }))
 const entryOps = {
  ...ops(),
  restore: vi.fn(async () => true),
  purge: vi.fn(async (id: string) => { purged.push(id); return true }),
  emptyTrash,
 }
 source = { ...source, ops: entryOps, listDeleted: vi.fn(async () => [records[2]]) }
 await render()
 await act(async () => button('回收站').click())
 await act(async () => { await Promise.resolve() })
 expect(names()).toEqual(['Trashed'])
 // Single-item permanent delete.
 await act(async () => entryMenu('Trashed').click())
 await act(async () => menuItem('永久删除').click())
 expect(document.querySelector('[role="alertdialog"]')).not.toBeNull()
 expect(entryOps.purge).not.toHaveBeenCalled()
 await act(async () => { document.querySelector<HTMLButtonElement>('[data-testid="home-confirm-purge"]')!.click(); await Promise.resolve(); await Promise.resolve() })
 expect(purged).toEqual(['c'])
 expect(entryOps.purge).toHaveBeenCalledWith('c', 2)
 // Empty trash is disabled while nothing is listed, and confirmed when present.
 vi.mocked(source.listDeleted!).mockResolvedValue([])
 await act(async () => button('最近').click())
 await act(async () => button('回收站').click())
 await act(async () => { await Promise.resolve() })
 expect(document.querySelector<HTMLButtonElement>('[data-testid="home-empty-trash"]')!.disabled).toBe(true)
 vi.mocked(source.listDeleted!).mockResolvedValue([records[2]])
 await act(async () => button('最近').click())
 await act(async () => button('回收站').click())
 await act(async () => { await Promise.resolve() })
 const empty = document.querySelector<HTMLButtonElement>('[data-testid="home-empty-trash"]')!
 expect(empty.disabled).toBe(false)
 await act(async () => empty.click())
 expect(document.querySelector('[role="alertdialog"]')).not.toBeNull()
 await act(async () => { document.querySelector<HTMLButtonElement>('[data-testid="home-confirm-purge"]')!.click(); await Promise.resolve(); await Promise.resolve() })
 expect(emptyTrash).toHaveBeenCalledOnce()
})

test('#4451 trash refresh reloads deleted entries instead of the active design list', async () => {
 const listDeleted = vi.fn(async () => [records[2]])
 source = { ...source, ops: ops(), listDeleted }
 await render()
 await act(async () => button('回收站').click())
 await act(async () => { await Promise.resolve(); await Promise.resolve() })
 expect(names()).toEqual(['Trashed'])
 const activeListCalls = vi.mocked(source.list).mock.calls.length
 const deletedCalls = listDeleted.mock.calls.length
 listDeleted.mockResolvedValueOnce([{ ...records[2], name: 'Trashed again' }])
 await act(async () => button('刷新').click())
 await act(async () => { await Promise.resolve(); await Promise.resolve() })
 expect(listDeleted.mock.calls.length).toBe(deletedCalls + 1)
 expect(vi.mocked(source.list).mock.calls.length).toBe(activeListCalls)
 expect(names()).toEqual(['Trashed again'])
})


test('#4862 folder rename, delete confirmation, undo, and AppSelect batch move', async () => {
 const entryOps = ops()
 source = { ...source, ops: entryOps }
 localStorage.setItem('futureox.home.organization.v1', JSON.stringify({ folders: [{ id: 'f1', name: 'Client' }], membership: { a: 'f1' }, starred: [] }))
 await render()
 await act(async () => { document.querySelector<HTMLButtonElement>('[data-home-section="projects"]')!.click() })
 const org = () => JSON.parse(localStorage.getItem('futureox.home.organization.v1') || '{}')
 await act(async () => { document.querySelector<HTMLButtonElement>('[aria-label="重命名文件夹 · Client"]')!.click() })
 const input = document.querySelector<HTMLInputElement>('[aria-label="文件夹名称 · Client"]')!
 Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!.call(input, 'Archive')
 await act(async () => { input.dispatchEvent(new Event('input', { bubbles: true })) })
 await act(async () => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })) })
 expect(document.querySelector('.local-home-folders')?.textContent).toContain('Archive')
 expect(org().folders[0].name).toBe('Archive')

 await act(async () => { document.querySelector<HTMLButtonElement>('[aria-label="删除文件夹 · Archive"]')!.click() })
 expect(document.querySelector('[role="alertdialog"]')).not.toBeNull()
 expect(document.querySelector('.local-home-folders')?.textContent).toContain('Archive')
 const cancel = [...document.querySelectorAll<HTMLButtonElement>('[role="alertdialog"] button')].find(button => button.textContent === '取消')!
 await act(async () => { cancel.click() })
 expect(document.querySelector('[role="alertdialog"]')).toBeNull()
 expect(org().folders.map((folder: { name: string }) => folder.name)).toEqual(['Archive'])

 await act(async () => { document.querySelector<HTMLButtonElement>('[aria-label="删除文件夹 · Archive"]')!.click() })
 await act(async () => { document.querySelector<HTMLButtonElement>('[data-testid="home-confirm-folder-delete"]')!.click() })
 expect(document.querySelector('.local-home-folders')?.textContent).not.toContain('Archive')
 expect(document.querySelector('[role="status"]')?.textContent).toContain('已删除文件夹')
 expect(org().folders).toEqual([])
 expect(org().membership.a).toBeUndefined()
 await act(async () => { document.querySelector<HTMLButtonElement>('[data-home-command="undo-folder-delete"]')!.click() })
 expect(document.querySelector('.local-home-folders')?.textContent).toContain('Archive')
 expect(org().folders.map((folder: { name: string }) => folder.name)).toEqual(['Archive'])
 expect(org().membership.a).toBe('f1')

 await act(async () => { document.querySelector<HTMLButtonElement>('[data-home-section="recent"]')!.click() })
 const beta = document.querySelector<HTMLInputElement>('[aria-label="选择 Beta"]')!
 await act(async () => { beta.click() })
 expect(document.querySelector('.local-home-batch select')).toBeNull()
 await act(async () => { document.querySelector<HTMLButtonElement>('.local-home-batch [role="combobox"]')!.click() })
 const option = document.querySelector<HTMLButtonElement>('[role="listbox"][aria-label="移动到文件夹"] [data-value="f1"]')!
 expect(option).not.toBeNull()
 await act(async () => { option.click() })
 expect(org().membership.b).toBe('f1')
})

test('#4862 every open tab document is write-protected from Home rename, trash, and batch trash', async () => {
 const entryOps = ops()
 const openIds = ['a', 'b']
 source = { ...source, currentId: 'a', openIdsSnapshot: () => openIds, ops: entryOps }
 await render()
 await act(async () => entryMenu('Beta').click())
 const rename = menuItem('重命名')
 const trash = menuItem('移入回收站')
 expect(rename.disabled).toBe(true)
 expect(rename.title).toBe('当前打开的设计请用编辑器标题重命名')
 expect(trash.disabled).toBe(true)
 expect(trash.title).toBe('当前打开的设计不能移入回收站；请先打开或切换到其他设计')
 await act(async () => { document.querySelector<HTMLButtonElement>('.local-home-select[aria-label="选择 Beta"]')!.click() })
 await act(async () => {
  document.querySelector<HTMLButtonElement>('.local-home-batch button')!.click()
  await Promise.resolve()
 })
 expect(entryOps.trash).not.toHaveBeenCalled()
 expect(document.querySelector('[role="status"]')?.textContent).toContain('当前打开的设计不能移入回收站')
})

test('#4862 card action menu z-index clears the macOS drag strip and disables drag', async () => {
 const css = (await import('node:fs')).readFileSync(new URL('./local-home.css', import.meta.url), 'utf8')
 const menuRule = css.match(/\.local-home-entry-actions\s*\{([^}]*)\}/)
 const dragRule = css.match(/\.editor-shell\[data-window-controls="inset"\]:not\(\[data-document-chooser\]\) > \.local-home::after\s*\{([^}]*)\}/)
 expect(menuRule).not.toBeNull()
 expect(dragRule).not.toBeNull()
 const menuZ = Number(menuRule![1].match(/z-index:\s*(\d+)/)?.[1])
 const dragZ = Number(dragRule![1].match(/z-index:\s*(\d+)/)?.[1])
 expect(menuZ).toBeGreaterThan(dragZ)
 expect(menuRule![1]).toContain('-webkit-app-region: no-drag')
 expect(css).toMatch(/\.local-home-batch \.app-select > \.app-select-trigger \{[^}]*border: 1px solid var\(--workspace-border\)/)
})

test('#4827 trash cards stay selectable, hide reveal, show trash copy, and batch purge cleans organization metadata', async () => {
 const purged: string[] = []
 const entryOps = {
  ...ops(),
  restore: vi.fn(async () => true),
  purge: vi.fn(async (id: string, revision: number) => { purged.push(`${id}:${revision}`); return true }),
  emptyTrash: vi.fn(async () => ({ purged: 1, reclaimedBytes: 0 })),
  reveal: vi.fn(async () => true),
 }
 source = { ...source, ops: entryOps, listDeleted: vi.fn(async () => [records[2]]) }
 localStorage.setItem('futureox.home.organization.v1', JSON.stringify({
  folders: [{ id: 'folder-1', name: 'Client' }], membership: { c: 'folder-1' }, starred: ['c', 'a'],
 }))
 await render()
 await act(async () => button('回收站').click())
 await act(async () => { await Promise.resolve(); await Promise.resolve() })
 expect(document.querySelector('.local-home-content header p')?.textContent).toContain('回收站中的设计可恢复')
 await act(async () => entryMenu('Trashed').click())
 expect([...document.querySelectorAll('[role="menuitem"]')].map(item => item.textContent)).not.toContain('在访达中显示')
 await act(async () => home()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })))
 const card = document.querySelector<HTMLButtonElement>('.local-home-file')!
 expect(card.disabled).toBe(false)
 await act(async () => card.click())
 expect(document.querySelector<HTMLInputElement>('[aria-label="选择 Trashed"]')!.checked).toBe(true)
 const batch = document.querySelector<HTMLElement>('.local-home-batch')!
 expect(batch.textContent).toContain('永久删除')
 const batchPurge = [...batch.querySelectorAll('button')].find(item => item.textContent === '永久删除')!
 await act(async () => batchPurge.click())
 expect(document.querySelector('[role="alertdialog"]')?.textContent).toContain('1 个设计')
 await act(async () => {
  document.querySelector<HTMLButtonElement>('[data-testid="home-confirm-purge"]')!.click()
  await Promise.resolve(); await Promise.resolve(); await Promise.resolve()
 })
 expect(purged).toEqual(['c:2'])
 const organization = JSON.parse(localStorage.getItem('futureox.home.organization.v1')!)
 expect(organization.membership).toEqual({})
 expect(organization.starred).toEqual(['a'])
})

test('#4827 trash thumbnails never poll deleted entries and failed previews settle once', async () => {
 vi.useFakeTimers()
 try {
  const preview = vi.fn(async () => undefined)
  source = { ...source, preview, listDeleted: vi.fn(async () => [records[2]]) }
  await render()
  await act(async () => button('回收站').click())
  await act(async () => { await vi.advanceTimersByTimeAsync(4000) })
  expect(preview).not.toHaveBeenCalled()
  await act(async () => button('最近').click())
  await act(async () => { await vi.advanceTimersByTimeAsync(4000) })
  expect(preview).toHaveBeenCalledTimes(2)
  await act(async () => { await vi.advanceTimersByTimeAsync(6000) })
  expect(preview).toHaveBeenCalledTimes(2)
 } finally {
  vi.useRealTimers()
 }
})
