// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { act, useSyncExternalStore } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { Inspector } from './Inspector'
import { SketchSharedStyleEditor } from './SketchSharedStyleEditor'
import { PendingEditContext } from './pending-edit-context'
import { interfacePreference } from './interface-preference'
import { blank, node, defaultTextStyle } from './model'
import { emptySystem } from './design-system'
import { bundledTypefaceOptions } from './bundled-import-fonts'
import { installTestGlobals } from './test-dom'
import { encodeDocumentBinary, decodeDocumentBinary } from './kernel/binfmt'
import type { Typography } from './sketch-shared-style'
const variants={'multi-figma':'Regular','multi-sketch':'Medium','shared-linked':'Bold','shared-unlinked':'SemiBold'} as const
for(const kind of ['multi-figma','multi-sketch','shared-linked','shared-unlinked'] as const){
 test(`#6017 ${kind} selects real unembedded Poppins atomically`,async()=>{
  const mode=kind==='multi-figma'?'figma':'sketch'
  const variant=variants[kind]
  const actualBytes=readFileSync(`public/fonts/poppins/Poppins-${variant}.ttf`)
  const face=bundledTypefaceOptions.find(f=>f.label===`Poppins ${variant} (v4)`)!
  interfacePreference.set({uiMode:mode,locale:'en'})
  const fetchFont=vi.fn(async(path:RequestInfo|URL)=>{
   if(!String(path).endsWith(`/fonts/poppins/Poppins-${variant}.ttf`))throw Error('Unexpected asset path '+String(path))
   return new Response(actualBytes,{headers:{'Content-Length':String(actualBytes.length)}})
  })
  installTestGlobals({IS_REACT_ACT_ENVIRONMENT:true,fetch:fetchFont})
  const doc=blank('Embedded font selection');doc.schemaVersion=40
  const a=node('text',0,0,140,40),b=node('text',0,60,140,40)
  for(const n of [a,b]){n.text='Font sample';n.textStyle={...defaultTextStyle(),fontId:'default'};doc.nodes[n.id]=n;doc.pages[0].children.push(n.id)}
  if(kind.startsWith('shared')){
   doc.designSystem=emptySystem();doc.designSystem.styles.body={kind:'text',name:'Body',value:{...defaultTextStyle(),fontId:'default'}}
   if(kind==='shared-linked')for(const n of [a,b])n.styleRefs={textStyle:'body'}
  }
  const editor=new Editor(doc);editor.select([a.id,b.id]);const mount=document.createElement('div');document.body.append(mount);const root=createRoot(mount)
  function Panel(){const state=useSyncExternalStore(fn=>editor.subscribe(fn),()=>editor.state)
   return <PendingEditContext.Provider value={editor}>{kind.startsWith('multi')?<Inspector editor={editor}/>:<SketchSharedStyleEditor doc={editor.authoredDocument} id="body" editor={editor} disabled={false} en/>}</PendingEditContext.Provider>}
  try{
   const before=editor.authoredDocument
   await act(async()=>root.render(<Panel/>))
   const sel=mount.querySelector<HTMLSelectElement>(kind.startsWith('multi')?'select[data-layer-typeface]':'select[aria-label="Font"]')!
   expect(sel).not.toBeNull();expect(sel.querySelector(`option[value="${face.id}"]`)).not.toBeNull()
   expect([...sel.options].filter(o=>o.value==='default')).toHaveLength(1)
   await act(async()=>{sel.value=face.id;sel.dispatchEvent(new Event('change',{bubbles:true}));await new Promise(r=>setTimeout(r,50))})
   for(let i=0;i<25&&!editor.authoredDocument.fonts?.[face.id];i++)await act(async()=>{await new Promise(r=>setTimeout(r,10))})
   const after=editor.authoredDocument
   expect(after.fonts?.[face.id]).toBeDefined()
   expect(fetchFont).toHaveBeenCalledTimes(1)
   expect(Buffer.from(after.fonts![face.id].data,'base64')).toEqual(actualBytes)
   if(kind.startsWith('shared'))expect((after.designSystem!.styles.body.value as Typography).fontId).toBe(face.id)
   if(kind!=='shared-unlinked')for(const n of [a,b])expect(after.nodes[n.id].textStyle?.fontId).toBe(face.id)
   const cold=decodeDocumentBinary(encodeDocumentBinary(after)) as typeof doc
   expect(cold.fonts?.[face.id]?.data).toBe(after.fonts?.[face.id]?.data)
   await act(async()=>{editor.undo()});expect(editor.authoredDocument).toEqual(before)
   await act(async()=>{editor.redo()});expect(editor.authoredDocument).toEqual(after)
  }finally{await act(async()=>root.unmount());editor.dispose();mount.remove();interfacePreference.reset();vi.unstubAllGlobals()}
 })
}

for(const kind of ['multi','shared'] as const){
 test(`#6017 old ${kind} bundled font load cannot overwrite a changed target`,async()=>{
  interfacePreference.set({uiMode:kind==='multi'?'figma':'sketch',locale:'en'})
  const variant=kind==='multi'?'Italic':'MediumItalic'
  const label=kind==='multi'?'Italic':'Medium Italic'
  const face=bundledTypefaceOptions.find(f=>f.label===`Poppins ${label} (v4)`)!
  const bytes=readFileSync(`public/fonts/poppins/Poppins-${variant}.ttf`)
  let resolveFetch!:(r:Response)=>void
  const fetchFont=vi.fn(()=>new Promise<Response>(resolve=>{resolveFetch=resolve}))
  installTestGlobals({IS_REACT_ACT_ENVIRONMENT:true,fetch:fetchFont})
  const doc=blank('Font load ownership');doc.schemaVersion=40
  const nodes=[0,1,2].map(i=>{const n=node('text',0,i*50,140,40);n.text='Font sample';n.textStyle={...defaultTextStyle(),fontId:'default'};return n})
  for(const n of nodes){doc.nodes[n.id]=n;doc.pages[0].children.push(n.id)}
  doc.designSystem=emptySystem()
  doc.designSystem.styles.body={kind:'text',name:'Body',value:{...defaultTextStyle(),fontId:'default'}}
  const editor=new Editor(doc);editor.select(nodes.slice(0,2).map(n=>n.id));const mount=document.createElement('div');document.body.append(mount);const root=createRoot(mount)
  function Panel(){useSyncExternalStore(fn=>editor.subscribe(fn),()=>editor.state);return <PendingEditContext.Provider value={editor}>{kind==='multi'?<Inspector editor={editor}/>:<SketchSharedStyleEditor doc={editor.authoredDocument} id="body" editor={editor} disabled={false} en/>}</PendingEditContext.Provider>}
  try{
   await act(async()=>root.render(<Panel/>))
   const sel=mount.querySelector<HTMLSelectElement>(kind==='multi'?'select[data-layer-typeface]':'select[aria-label="Font"]')!
   await act(async()=>{sel.value=face.id;sel.dispatchEvent(new Event('change',{bubbles:true}));await new Promise(r=>setTimeout(r,5))})
   expect(fetchFont).toHaveBeenCalledTimes(1)
   await act(async()=>{if(kind==='multi')editor.select(nodes.slice(1).map(n=>n.id));else editor.change('Unrelated edit',d=>{d.name='Different snapshot'})})
   const beforeResolve=editor.authoredDocument
   await act(async()=>{resolveFetch(new Response(bytes,{headers:{'Content-Length':String(bytes.length)}}));await new Promise(r=>setTimeout(r,100))})
   expect(editor.authoredDocument).toBe(beforeResolve)
   expect(editor.authoredDocument.fonts?.[face.id]).toBeUndefined()
   for(const n of nodes)expect(editor.authoredDocument.nodes[n.id].textStyle?.fontId).toBe('default')
  }finally{await act(async()=>root.unmount());editor.dispose();mount.remove();interfacePreference.reset();vi.unstubAllGlobals()}
 })
}
