// @vitest-environment jsdom
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { act } from 'react'
import {createRoot} from 'react-dom/client'
import {test,expect,vi} from 'vitest'
import {DevInspector} from './DevInspector'
import {Editor} from './engine'
import {blank,node,paint,stroke,type DesignDocument} from './model'
import {parseDocumentJson} from './document-compact-json'
import {import_sketch_json} from './generated/design-kernel/design_kernel'
import {paintReadout} from './color-field'
import {installTestGlobals} from './test-dom'
const fixture = process.env.FUTUREOX_117_SOURCE ?? resolve(process.cwd(), '../../testing/fixtures/user-regression-20261109/117.sketch')
const original = existsSync(fixture) ? readFileSync(fixture) : null
const hasOriginal = !!original && !original.subarray(0,40).toString().startsWith('version https://git-lfs')
const byteColor='color(srgb 0.168627455830574 0.4549019634723663 1 / 1)'
const colors=[byteColor,'color(srgb 0.1 0.2 0.3 / 1)','color(display-p3 0.9 0.3 0.1 / 1)','color(srgb 0.168627455830574 0.4549019634723663 1 / 0.5)','color(srgb 1.25 -0.1 0.2 / 1)','#ff0000','color(srgb 0.168627455830574 0.4549019634723663 1 / 0.9999999)','color(srgb 1.00000001 0 0 / 1)']
for(const locale of ['en','zh-CN'] as const)for(const mode of ['original','synthetic'] as const){
 test.skipIf(mode==='original' && !hasOriginal)(`#6006 ${locale} ${mode} Dev color readout`,async()=>{
  installTestGlobals({IS_REACT_ACT_ENVIRONMENT:true});const mount=document.createElement('div');document.body.append(mount);const root=createRoot(mount)
  let doc:DesignDocument, id:string
  if(mode==='original'){
    if (!original) throw Error('117 fixture missing')
    doc=parseDocumentJson(import_sketch_json(original)).document as DesignDocument
    id='0D8C0734-DFAC-4C2B-AC1A-D719D21C6CA5';expect(doc.nodes[id]).toBeDefined()
  }else{
    doc=blank('color readouts');const n=node('rectangle',0,0,100,100);n.name='Color subject';n.fills=[...colors.map(c=>paint(c)),{...paint(byteColor,'linear'),stops:[{offset:0,color:byteColor},{offset:1,color:colors[2]}]}];n.strokes=[...colors.map(c=>stroke(c,2)),{...stroke(byteColor,2),paint:{...paint(byteColor,'linear'),stops:[{offset:0,color:byteColor},{offset:1,color:colors[2]}]}}];doc.nodes[n.id]=n;doc.pages[0].children.push(n.id);id=n.id
  }
  const editor=new Editor(doc);editor.select([id]);const target=doc.nodes[id];const before=JSON.stringify(editor.authoredDocument)
  try{
    await act(async()=>root.render(<DevInspector editor={editor} document={editor.state.doc} page={doc.pages[0].id} selection={[id]} locale={locale}/>))
    const sections=[...mount.querySelectorAll('section')].find(el=>el.getAttribute('aria-label')===target.name)!;expect(sections).toBeDefined()
    const label=locale==='en'?'Stroke':'描边';const rows=[...sections.querySelectorAll('dl div')].filter(el=>el.querySelector('dt')?.textContent===label).map(el=>el.querySelector('dd')?.textContent??'')
    const authored=target.strokes.filter(s=>s.visible&&s.paint.visible).map(s=>s.paint.color)
    expect(JSON.stringify(editor.authoredDocument)).toBe(before)
    if(mode==='original'){
      expect(authored.some(c=>c&&paintReadout(c)==='2B74FF')).toBe(true)
      expect(rows.some(s=>s.includes('2B74FF'))).toBe(true)
    }else{
      const fillLabel=locale==='en'?'Fill':'填充';const fills=[...sections.querySelectorAll('dl div')].filter(el=>el.querySelector('dt')?.textContent===fillLabel).map(el=>el.querySelector('dd')?.textContent??'')
      expect(rows).toHaveLength(colors.length+1);expect(fills).toHaveLength(colors.length+1)
      expect(rows[0]).toContain('#2B74FF');expect(fills[0]).toContain('#2B74FF')
      for(let i=1;i<colors.length;i++){expect(rows[i]).toContain(colors[i]);expect(fills[i]).toContain(colors[i])}
      expect(rows.at(-1)).toContain('#2B74FF 0%');expect(fills.at(-1)).toContain('#2B74FF 0%')
      expect(rows.at(-1)).toContain(colors[2]);expect(fills.at(-1)).toContain(colors[2])
    }
  }finally{await act(async()=>root.unmount());editor.dispose();mount.remove();vi.unstubAllGlobals()}
 })
}
