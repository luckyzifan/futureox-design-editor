// @vitest-environment jsdom
import {existsSync,readFileSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {stripTypeScriptTypes} from 'node:module'
import {zipSync} from 'fflate'
import {act} from 'react'
import {createRoot} from 'react-dom/client'
import {test,expect,vi} from 'vitest'
import {Editor} from '../engine'
import {PluginPanel} from './PluginPanel'
import {interfacePreference} from '../interface-preference'
import {blank,type DesignDocument} from '../model'
import {parseDocumentJson} from '../document-compact-json'
import {import_sketch_json,VectorEngine} from '../generated/design-kernel/design_kernel'
import {installTestGlobals} from '../test-dom'
import {encodeDocumentBinary} from '../kernel/binfmt'
const sourceRoot=resolve(process.cwd(),'../../testing/fixtures/regression/plugin-compat-20261219/figma/svg-inserter')
const manifest=readFileSync(join(sourceRoot,'manifest.json'))
const compiled=stripTypeScriptTypes(readFileSync(join(sourceRoot,'code.ts'),'utf8'))
const bytes=zipSync({'manifest.json':manifest,'code.js':new TextEncoder().encode(compiled)})
const fixture=process.env.FUTUREOX_117_SOURCE??resolve(process.cwd(),'../../testing/fixtures/user-regression-20261109/117.sketch')
const original=existsSync(fixture)?readFileSync(fixture):null
const hasOriginal=!!original&&!original.subarray(0,40).toString().startsWith('version https://git-lfs')
for(const [kind,scenario] of [['blank','missing-size'],['blank','default-color'],['blank','cleared-color'],['blank','red'],['original','missing-size'],['original','default-color'],['blank','retry-size']] as const)for(const locale of ['en','zh-CN'] as const){
 test.skipIf(kind==='original'&&!hasOriginal)(`#6028 actual SVG Inserter ${locale} ${kind} ${scenario}`,async()=>{
  installTestGlobals({IS_REACT_ACT_ENVIRONMENT:true});interfacePreference.reset();interfacePreference.set({uiMode:'figma',locale});localStorage.clear()
  const doc=kind==='original'&&original?parseDocumentJson(import_sketch_json(original)).document as DesignDocument:blank('SVG param');const editor=new Editor(doc);editor.setViewportSize(320,320);editor.select([])
  const mount=document.createElement('div');document.body.append(mount);const root=createRoot(mount);const before=encodeDocumentBinary(editor.authoredDocument);const oldIds=new Set(Object.keys(editor.authoredDocument.nodes))
  const form=()=>mount.querySelector<HTMLFormElement>('[data-testid="plugin-parameters-form"]')
  const click=async(el:HTMLElement|undefined|null)=>{expect(el).toBeTruthy();await act(async()=>el?.click())}
  const set=async(key:string,value:string)=>{const field=mount.querySelector<HTMLInputElement>(`[data-testid="plugin-param-${key}"]`)!;await act(async()=>{Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(field,value);field.dispatchEvent(new Event('input',{bubbles:true}))})}
  try{
   await act(async()=>root.render(<PluginPanel editor={editor} onClose={()=>{}}/>))
   const input=mount.querySelector<HTMLInputElement>('[data-testid="plugin-archive"]')!;expect(input).toBeTruthy();const copy=bytes.slice();const file={name:'original-svg-inserter.zip',arrayBuffer:async()=>copy.buffer}
   await act(async()=>{Object.defineProperty(input,'files',{configurable:true,value:[file]});input.dispatchEvent(new Event('change',{bubbles:true}))})
   await vi.waitFor(()=>expect(form()).toBeTruthy(),{timeout:20000});const choice=()=>[...mount.querySelectorAll<HTMLButtonElement>('[role="option"]')].find(e=>e.textContent==='menu')
   await vi.waitFor(()=>expect(choice()).toBeTruthy(),{timeout:20000});await click(choice());if(scenario!=='missing-size'&&scenario!=='retry-size')await set('size','24');if(scenario==='red')await set('color','red');if(scenario==='cleared-color'){await set('color','red');await set('color','')}
   const submit=mount.querySelector<HTMLButtonElement>('[data-testid="plugin-parameters-submit"]');await click(submit);await act(async()=>{await new Promise(r=>setTimeout(r,300))})
   if(scenario==='retry-size'){expect(form()).toBeTruthy();expect(mount.querySelector('[role=alert]')?.textContent).toContain('Size');expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(before);await set('size','24');await click(mount.querySelector<HTMLButtonElement>('[data-testid="plugin-parameters-submit"]'));await act(async()=>{await new Promise(r=>setTimeout(r,300))})}
   const out=editor.authoredDocument,created=Object.values(out.nodes).filter(n=>!oldIds.has(n.id));const alert=mount.querySelector('[role="alert"]')?.textContent??''
   const rootId=out.pages[0].children.find(id=>!oldIds.has(id));let painted=0,opaque=0,matching=0
   if(rootId){
    const local=blank('isolated inserted SVG'),walk=(id:string)=>{const n=out.nodes[id];local.nodes[id]=n;n.children.forEach(walk)};walk(rootId);local.pages[0].children=[rootId];const n=out.nodes[rootId],w=new VectorEngine();try{w.load_document(JSON.stringify(local));const a=w.render_rgba(JSON.stringify({pageId:local.pages[0].id,width:64,height:64,view:{x:10-n.transform[4],y:10-n.transform[5],zoom:1},grid:false,transparent:true,rasterProfile:'analytic'}));for(let i=3;i<a.length;i+=4){if(a[i])painted++;if(a[i]===255){opaque++;if(a[i-3]===(scenario==='red'?255:0)&&a[i-2]===0&&a[i-1]===0)matching++}}}finally{w.free()}
   }
   if(scenario==='missing-size'){expect(created).toHaveLength(0);expect(form()).toBeTruthy();expect(alert).toContain('Size');expect(encodeDocumentBinary(out)).toEqual(before)}else{expect(created.length).toBeGreaterThan(0);expect(opaque).toBeGreaterThan(0);expect(matching).toBe(opaque);expect(form()).toBeNull();await act(async()=>editor.undo());expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(before)}
  }finally{await act(async()=>root.unmount());editor.dispose();mount.remove();interfacePreference.reset();localStorage.clear();vi.unstubAllGlobals()}
 },90000)
}
