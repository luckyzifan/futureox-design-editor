// @vitest-environment jsdom
import {existsSync,readFileSync} from 'node:fs'
import {resolve} from 'node:path'
import {act} from 'react'
import {createRoot} from 'react-dom/client'
import {test,expect,vi} from 'vitest'
import {Editor} from './engine'
import {Inspector} from './Inspector'
import {DevInspector} from './DevInspector'
import {interfacePreference} from './interface-preference'
import {PendingEditContext} from './pending-edit-context'
import {blank,node,defaultLayout,type DesignDocument} from './model'
import {parseDocumentJson} from './document-compact-json'
import {import_sketch_json} from './generated/design-kernel/design_kernel'
import {installTestGlobals} from './test-dom'
import {devUnitPreference} from './ruler-units'
const fixture=process.env.FUTUREOX_117_SOURCE??resolve(process.cwd(),'../../testing/fixtures/user-regression-20261109/117.sketch')
const originalFixture=existsSync(fixture)?readFileSync(fixture):null
const hasOriginal=!!originalFixture&&!originalFixture.subarray(0,40).toString().startsWith('version https://git-lfs')
for(const locale of ['en','zh-CN'] as const)for(const mode of ['figma','sketch'] as const)for(const kind of ['original','translated','no-frame','rotated','scaled','flipped','section','flow'] as const){
 test.skipIf(kind==='original'&&!hasOriginal)(`#6005 ${locale} ${mode} ${kind} design/dev coordinates`,async()=>{
  installTestGlobals({IS_REACT_ACT_ENVIRONMENT:true});interfacePreference.reset();interfacePreference.set({uiMode:mode,locale});const previousDevUnit=devUnitPreference.getSnapshot();devUnitPreference.set('px')
  let doc:DesignDocument,id:string
  if(kind==='original'){
   if(!originalFixture)throw Error('117 fixture missing');doc=parseDocumentJson(import_sketch_json(originalFixture)).document as DesignDocument;id='0D8C0734-DFAC-4C2B-AC1A-D719D21C6CA5'
  }else{
   doc=blank('dev coordinates');const frame=node(kind==='section'?'section':'frame',100,100,800,600),group=node('group',123,45,300,200),inner=node('group',20,30,120,100),shape=node('rectangle',6,9,20,10);shape.name='Measured subject';id=shape.id
   if(kind==='rotated')inner.transform=[0,1,-1,0,20,30]
   if(kind==='scaled')inner.transform=[2,0,0,3,20,30]
   if(kind==='flipped')inner.transform=[-1,0,0,1,20,30]
   if(kind==='flow')inner.layout={...defaultLayout(),mode:'vertical',gap:4}
   group.children=[inner.id];inner.children=[shape.id];frame.children=[group.id]
   doc.nodes={[group.id]:group,[inner.id]:inner,[shape.id]:shape};if(kind==='no-frame')doc.pages[0].children=[group.id];else{doc.nodes[frame.id]=frame;doc.pages[0].children=[frame.id]}
  }
  const editor=new Editor(doc);editor.select([id]);const mount=document.createElement('div');document.body.append(mount);const root=createRoot(mount);const original=JSON.stringify(editor.authoredDocument)
  try{
   await act(async()=>root.render(<PendingEditContext.Provider value={editor}><Inspector editor={editor}/></PendingEditContext.Provider>))
   const read=(axis:string)=>{const field=mount.querySelector<HTMLInputElement>(`input[aria-label="${axis}"]`);expect(field).not.toBeNull();return Number(field?.getAttribute('aria-valuenow')??field?.value.replaceAll(',',''))}
   const x=read('X'),y=read('Y');expect(Number.isFinite(x)&&Number.isFinite(y)).toBe(true)
   await act(async()=>root.render(<DevInspector editor={editor} document={editor.state.doc} page={editor.state.page} selection={[id]} locale={locale}/>))
   const section=[...mount.querySelectorAll('section')].find(el=>el.getAttribute('aria-label')===doc.nodes[id].name)!;expect(section).toBeDefined()
   const measure=(axis:string)=>{const cell=[...section.querySelectorAll('dl div')].find(el=>el.querySelector('dt')?.textContent===axis);expect(cell).toBeDefined();return Number(cell?.querySelector('dd')?.textContent?.replaceAll(',','').replace(/\s?(px|rem)$/,''))}
   const dx=measure('X'),dy=measure('Y')
   expect(JSON.stringify(editor.authoredDocument)).toBe(original);expect(dx).toBeCloseTo(x,2);expect(dy).toBeCloseTo(y,2)
   if(kind==='translated'){await act(async()=>devUnitPreference.set('rem'));expect(measure('X')).toBeCloseTo(x/16,2);expect(measure('Y')).toBeCloseTo(y/16,2);expect(JSON.stringify(editor.authoredDocument)).toBe(original)}
  }finally{await act(async()=>root.unmount());editor.dispose();mount.remove();devUnitPreference.set(previousDevUnit);interfacePreference.reset();vi.unstubAllGlobals()}
 })
}
