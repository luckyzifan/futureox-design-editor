// Mounted production App + Canvas + Inspector and real Editor/WASM. Only the
// graphics-device and persistence/host boundaries are replaced. Platform names
// exercise policy branches, not real macOS/Windows/Linux acceptance.
import { installDom, installTestGlobals } from './test-dom'
import { act } from 'react'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import App from './App'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { blank, node } from './model'
import { nudgePreference } from './nudge-preference'
import { shortcutPreference } from './shortcut-preference'
import { replaceCodeToolFontCache } from './tool-activation'
import { closeCommandSearch } from './command-search-session'
import { closeShortcutReference } from './shortcut-reference-session'
import * as localStore from './local-store'

// The inline player loads on first use; have the module ready so it mounts
// with the queued work of the command that opens it.
await import('./PrototypePlayer')
import * as startupPreview from './startup-preview'
import type { DesktopBridge } from './desktop'

vi.mock('./kernel/Surface', async () => {
  const { useLayoutEffect } = await import('react')
  return { KernelSurface(props: import('./kernel/Surface').SurfaceProps) {
    useLayoutEffect(() => { props.onPresentation?.({ ...props, epoch: props.presentationEpoch!, pixelRatio: 1, managed: false }) }, [props.document, props.pageId, props.view, props.width, props.height, props.presentationEpoch, props.onPresentation])
    return <div data-testid="surface-boundary" />
  } }
})
let dom: ReturnType<typeof installDom>, root: Root, mount: HTMLElement, editor: Editor | undefined, errors: unknown[][]
beforeEach(async () => {
  dom = installDom(['window', 'document', 'navigator', 'HTMLElement', 'HTMLButtonElement', 'HTMLInputElement', 'HTMLTextAreaElement', 'HTMLCanvasElement', 'Element', 'Node', 'Event', 'MouseEvent', 'KeyboardEvent', 'localStorage'])
  installTestGlobals({ IS_REACT_ACT_ENVIRONMENT: true, devicePixelRatio: 1 })
  installTestGlobals({ CSS: { escape: (value: string) => value.replace(/[^a-zA-Z0-9_-]/g, character => `\\${character}`) } })
  dom.window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
  installTestGlobals({ ResizeObserver: class { observe() {} disconnect() {} } })
  installTestGlobals({ requestAnimationFrame: () => 1, cancelAnimationFrame: () => {} })
  dom.window.HTMLElement.prototype.scrollTo = function () {}
  Object.defineProperties(dom.window.HTMLElement.prototype, { clientWidth: { configurable: true, get: () => 1000 }, clientHeight: { configurable: true, get: () => 800 } })
  vi.spyOn(dom.window.HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, right: 1000, bottom: 800, width: 1000, height: 800, x: 0, y: 0, toJSON() {} })
  vi.spyOn(dom.window.HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  vi.spyOn(localStore, 'localOpen').mockResolvedValue(null)
  vi.spyOn(localStore, 'localList').mockResolvedValue([])
  vi.spyOn(localStore.SaveCoordinator.prototype, 'save').mockResolvedValue()
  vi.spyOn(localStore, 'localSelect').mockResolvedValue()
  vi.spyOn(startupPreview, 'readStartupPreview').mockResolvedValue(undefined)
  const set = Editor.prototype.set; editor = undefined
  vi.spyOn(Editor.prototype, 'set').mockImplementation(function (this: Editor, patch) { editor ??= this; return set.call(this, patch) })
  errors = []; vi.spyOn(console, 'error').mockImplementation((...args) => errors.push(args))
  nudgePreference.reset(); shortcutPreference.set('sketch-like')
  mount = document.createElement('div'); document.body.append(mount); root = (await import('react-dom/client')).createRoot(mount)
})
afterEach(async () => {
  closeCommandSearch(); closeShortcutReference()
  await act(async () => root.unmount()); editor?.dispose(); interfacePreference.reset(); nudgePreference.reset(); shortcutPreference.set('figma-like'); replaceCodeToolFontCache()
  dom.window.close(); vi.restoreAllMocks(); vi.unstubAllGlobals(); expect(errors).toEqual([])
})
const exportCalls = vi.hoisted(() => ({ image: [] as unknown[], fig: [] as unknown[], visual: [] as unknown[] }))
vi.mock('./export', async original => {
 const actual = await original<typeof import('./export')>()
 return {...actual, exportImage: async (doc: unknown) => { exportCalls.image.push(doc); throw Error('test stops before output') }, exportVisualSvg: async (doc: unknown) => { exportCalls.visual.push(doc); throw Error('test stops before output') }}
})
vi.mock('./import-file-worker', async original => {
 const actual = await original<typeof import('./import-file-worker')>()
 return {...actual, exportFigInWorker: async(doc: unknown) => { exportCalls.fig.push(doc); throw Error('test stops before output') }}
})
for(const layout of ['figma','sketch'] as const)for(const format of ['PNG @2x','FIG','SVG','visual-svg'] as const)for(const browsing of [true,false]){
 test(`#6013 ${layout} direct ${format}: browsing=${browsing}`,async()=>{
  interfacePreference.set({uiMode:layout,locale:'zh-CN'})
  exportCalls.image.length=0;exportCalls.fig.length=0;exportCalls.visual.length=0
  const doc=blank('Large source overview');if(!browsing){const shape=node('rectangle',0,0,20,20);doc.nodes[shape.id]=shape;doc.pages[0].children.push(shape.id)};const sourceEditor=new Editor(doc);editor=sourceEditor
  const exportFile=vi.fn(async()=>{})
  Object.defineProperty(window,'coreDesktop',{configurable:true,value:{version:1,renderPolicy:{cpuOnly:true},onCommand:()=>()=>{},onCloseRequested:()=>()=>{},setDirty:async()=>({status:'ok'})} as unknown as DesktopBridge})
  const source:import('./LargeDocumentWorkspace').SourceWorkspace={prepareExport:open=>open(),editor:sourceEditor,ready:true,busy:false,locked:false,dirty:false,name:'117.sketch',notice:'',error:'',canvas:{current:null},navigation:<nav>Source pages</nav>,showLayers:!browsing,editingCanvas:!browsing,warnings:[],dismissWarnings(){},cancel(){},save:async()=>{},exportFile,leave:async()=>{},openFile:async()=>{}}
  await act(async()=>{root.render(<App sourceWorkspace={source}/>);for(let i=0;i<30;i++)await Promise.resolve()})
  const menu=document.querySelector<HTMLButtonElement>('[aria-label="文件菜单"]')!
  await act(async()=>menu.click())
  const buttons=[...document.querySelectorAll<HTMLButtonElement>('.file-menu button')]
  // Figma removed the duplicate plain SVG entry; the visual SVG path remains.
  if(layout==='figma'&&format==='SVG'){
    expect(buttons.filter(b=>b.textContent?.trim()==='导出 SVG')).toHaveLength(0)
    const svg=buttons.filter(b=>b.textContent?.includes('导出 SVG（保留视觉效果'))
    expect(svg).toHaveLength(1);expect(svg[0].disabled).toBe(browsing)
    await act(async()=>{svg[0].click();await new Promise(resolve=>setTimeout(resolve,100))})
    expect(exportCalls.visual).toHaveLength(browsing?0:1)
    if(!browsing)expect(Object.keys((exportCalls.visual[0] as {nodes:object}).nodes)).toHaveLength(1)
    expect(exportCalls.image).toHaveLength(0)
    return
  }
  const target=buttons.find(b=>format==='FIG'?b.textContent?.includes('导出 Figma'):format==='visual-svg'?b.textContent?.includes('导出 SVG（保留视觉效果'):b.textContent?.trim()==='导出 '+format)!
  expect(target).toBeTruthy()
  const disabled=target.disabled
  await act(async()=>{target.click();await new Promise(resolve=>setTimeout(resolve,100))})
  const calls=format==='FIG'?exportCalls.fig:format==='visual-svg'?exportCalls.visual:exportCalls.image
  expect(disabled).toBe(browsing);expect(calls).toHaveLength(browsing?0:1)
  if(!browsing)expect(Object.keys((calls[0] as {nodes:object}).nodes)).toHaveLength(1)
  if(browsing){const full=[...document.querySelectorAll<HTMLButtonElement>('.file-menu button')].find(b=>b.textContent?.includes('导出完整文件'))!;expect(full.disabled).toBe(false);await act(async()=>full.click());expect(exportFile).toHaveBeenCalledTimes(1)}
 })
}
