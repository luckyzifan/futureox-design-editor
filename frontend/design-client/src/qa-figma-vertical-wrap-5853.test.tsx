// @vitest-environment jsdom
import {act,useSyncExternalStore} from 'react'
import {installTestGlobals} from './test-dom'
import {createRoot} from 'react-dom/client'
import {expect,test,vi} from 'vitest'
import {Editor} from './engine'
import {LayoutPanel} from './LayoutPanel'
import {blank,node,defaultLayout,defaultSizing,validateDocument} from './model'
import {interfacePreference} from './interface-preference'
import {encodeDocumentBinary,decodeDocumentBinary} from './kernel/binfmt'
import {export_fig_report_json} from './generated/design-kernel/design_kernel'
import {importFig} from './import-fig'
for(const height of [100,90,89])test(`Figma vertical wrap mounted, height ${height}`,()=>{
 installTestGlobals({IS_REACT_ACT_ENVIRONMENT:true});interfacePreference.set({uiMode:'figma',locale:'en'})
 const d=blank('5853 layout');d.schemaVersion=38;const f=node('frame',0,0,100,height);f.layout={...defaultLayout(),mode:'vertical',wrap:true,padding:[0,0,0,0],gap:10,lineGap:12};f.sizing={...defaultSizing(),width:'hug',height:'fixed'};const kids=[0,1,2].map(()=>node('rectangle',0,0,50,40));f.children=kids.map(n=>n.id);d.pages[0].children=[f.id];for(const n of [f,...kids])d.nodes[n.id]=n
 const e=new Editor(d),r=createRoot(document.body.appendChild(document.createElement('div')));e.select([f.id])
 function Inspector(){const s=useSyncExternalStore(e.subscribe,e.snapshot);return <LayoutPanel editor={e} node={s.doc.nodes[f.id]} ids={[f.id]} uiMode="figma"/>}
 const positions=()=>kids.map(n=>e.state.doc.nodes[n.id].transform.slice(4));const frame=()=>e.state.doc.nodes[f.id]
 try{
  act(()=>r.render(<Inspector/>));const label=[...document.querySelectorAll('label')].find(l=>l.textContent==='Wrap');const wrap=label?.querySelector('input');expect(wrap).toBeTruthy();console.log('5853_MOUNTED',JSON.stringify({height,checked:wrap?.checked,disabled:wrap?.disabled,positions:positions(),width:frame().width}));expect(positions()).toEqual(height>=90?[[0,0],[0,50],[62,0]]:[[0,0],[62,0],[124,0]]);expect(frame().width).toBe(height>=90?112:174)
  expect(wrap?.checked).toBe(true);expect(wrap?.disabled).toBe(false)
  const before=encodeDocumentBinary(e.authoredDocument);act(()=>wrap?.click());expect(frame().layout?.wrap).toBe(false);act(()=>e.undo());expect(encodeDocumentBinary(e.authoredDocument)).toEqual(before)
  const h=document.querySelector<HTMLButtonElement>('button[role="radio"][aria-label="Horizontal layout"]');expect(h).toBeTruthy();act(()=>h?.click());expect(frame().layout?.mode).toBe('horizontal');expect(frame().layout?.wrap).toBe(true);expect(frame().sizing?.width).toBe('fixed');act(()=>e.undo());expect(encodeDocumentBinary(e.authoredDocument)).toEqual(before)
  const [bytes]=export_fig_report_json(JSON.stringify(e.authoredDocument));const reopened=validateDocument(importFig(bytes).document),n=Object.values(reopened.nodes).find(n=>n.kind==='frame');expect(n?.layout?.mode).toBe('vertical');expect(n?.layout?.wrap).toBe(true);expect(encodeDocumentBinary(decodeDocumentBinary(before) as typeof d)).toEqual(before)
 }finally{act(()=>r.unmount());e.dispose();document.body.replaceChildren();interfacePreference.reset();vi.unstubAllGlobals()}
})

test('explicit vertical Wrap pins only the main Hug height, layout switching does not mutate',()=>{
 installTestGlobals({IS_REACT_ACT_ENVIRONMENT:true});interfacePreference.set({uiMode:'figma',locale:'en'})
 const d=blank('vertical Hug');d.schemaVersion=38;const f=node('frame',0,0,100,100),child=node('rectangle',0,0,50,40);f.layout={...defaultLayout(),mode:'vertical',wrap:false,padding:[0,0,0,0]};f.sizing={...defaultSizing(),width:'hug',height:'hug'};f.children=[child.id];d.nodes[f.id]=f;d.nodes[child.id]=child;d.pages[0].children=[f.id];const e=new Editor(d);e.select([f.id]);const r=createRoot(document.body.appendChild(document.createElement('div')))
 function Inspector({mode}:{mode:'figma'|'sketch'}){const s=useSyncExternalStore(e.subscribe,e.snapshot);return <LayoutPanel editor={e} node={s.doc.nodes[f.id]} ids={[f.id]} uiMode={mode}/>}
 try{act(()=>r.render(<Inspector mode="figma"/>));const before=encodeDocumentBinary(e.authoredDocument),wrap=[...document.querySelectorAll('label')].find(l=>l.textContent==='Wrap')?.querySelector('input');expect(wrap?.disabled).toBe(false);act(()=>wrap?.click());const frame=e.state.doc.nodes[f.id];expect(frame.layout?.wrap).toBe(true);expect(frame.sizing).toMatchObject({width:'hug',height:'fixed'});const after=encodeDocumentBinary(e.authoredDocument)
  act(()=>{interfacePreference.set({uiMode:'sketch'});r.render(<Inspector mode="sketch"/>)})
  expect(encodeDocumentBinary(e.authoredDocument)).toEqual(after)
  act(()=>{interfacePreference.set({uiMode:'figma'});r.render(<Inspector mode="figma"/>)})
  expect(encodeDocumentBinary(e.authoredDocument)).toEqual(after);act(()=>e.undo());expect(encodeDocumentBinary(e.authoredDocument)).toEqual(before)
 }finally{act(()=>r.unmount());e.dispose();document.body.replaceChildren();interfacePreference.reset();vi.unstubAllGlobals()}
})
