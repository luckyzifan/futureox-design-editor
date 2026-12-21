import { compileSchema, decodeBinarySchema } from 'kiwi-schema'
import { deflateSync, inflateSync, unzipSync, zipSync } from 'fflate'
import { expect, test } from 'vitest'
import { insertInstance, stampKeys } from './components'
import { export_fig_report_json } from './generated/design-kernel/design_kernel'
import { importFig, decodeFig } from './import-fig'
import { Editor } from './engine'
import { originNode } from './component-fixtures'
import { encodeDocumentBinary, decodeDocumentBinary } from './kernel/binfmt'
import { blank, node, type DesignDocument, type DesignNode } from './model'

type RatioNode = DesignNode & { targetAspectRatio?: [number, number] }
function fixture() {
  const d = blank('Component aspect capture')
  if (d.schemaVersion < 7) d.schemaVersion = 7
  const main = node('frame', 0, 0, 120, 100)
  const child = node('rectangle', 8, 6, 50, 25) as RatioNode
  main.component = { variants: {}, properties: {} }
  main.children = [child.id]
  child.constrainProportions = true
  child.targetAspectRatio = [2, 1]
  d.nodes[main.id] = main
  d.nodes[child.id] = child
  d.pages[0].children = [main.id]
  stampKeys(d, main.id)
  const owner = insertInstance(d, main.id, d.pages[0].id, { x: 180, y: 20 })
  const sibling = insertInstance(d, main.id, d.pages[0].id, { x: 360, y: 20 })
  const editor = new Editor(d)
  try { return { d: structuredClone(editor.state.doc) as DesignDocument, child: child.id, owner, sibling } }
  finally { editor.dispose() }
}



test.each([{ratio:[3,1]},{ratio:[4,3]}])('front-end FIG import consumes persisted positive instance ratio $ratio', ({ratio}) => {
 const {d,child,owner,sibling}=fixture()
 d.nodes[owner].name='Edited ratio instance'
 d.nodes[sibling].name='Unedited sibling'
 const map=d.nodes[owner].instance!.overrides as Record<string,Record<string,unknown>>
 map[child]={name:'Intentionally edited child',targetAspectRatio:ratio,constrainProportions:true}
 const [bytes,omitted]=export_fig_report_json(JSON.stringify(d),undefined,undefined) as [Uint8Array,string[]]
 expect(bytes.byteLength).toBeGreaterThan(0);expect(omitted).toEqual([])
 const wire=(decodeFig(bytes).data as any).nodeChanges
 const record=wire.find((n:any)=>n.name==='Edited ratio instance')
 const w=record.symbolData.symbolOverrides.find((v:any)=>v.name==='Intentionally edited child')
 expect(w.targetAspectRatio).toEqual({value:{x:ratio[0],y:ratio[1]}})
 expect(w.proportionsConstrained).toBe(true)
 const imported=importFig(bytes,'aspect-regression.fig')
 const cold=decodeDocumentBinary(encodeDocumentBinary(imported.document)) as DesignDocument
 const edited=Object.values(cold.nodes).find(n=>n.name==='Edited ratio instance')!
 const other=Object.values(cold.nodes).find(n=>n.name==='Unedited sibling')!
 expect(edited.instance).toBeDefined();expect(other.instance).toBeDefined()
 const found=Object.entries(edited.instance!.overrides).find(([,f])=>f.name==='Intentionally edited child')
 expect(found).toBeDefined()
 expect(found![1].constrainProportions).toBe(true)
 expect(Object.values(other.instance!.overrides).some(f=>Object.hasOwn(f,'targetAspectRatio'))).toBe(false)
 expect((found![1] as Record<string,unknown>).targetAspectRatio).toEqual([...ratio])
})
test('separate import control: explicit unlock still reaches correct instance child',()=>{
 const {d,child,owner}=fixture()
 d.nodes[owner].name='Unlock control'
 const map=d.nodes[owner].instance!.overrides as Record<string,Record<string,unknown>>
 map[child]={name:'Unlock control child',constrainProportions:false}
 const [bytes]=export_fig_report_json(JSON.stringify(d),undefined,undefined) as [Uint8Array,string[]]
 const rec=(decodeFig(bytes).data as any).nodeChanges.find((n:any)=>n.name==='Unlock control')
 expect(rec.symbolData.symbolOverrides.find((x:any)=>x.name==='Unlock control child').proportionsConstrained).toBe(false)
 const revived=decodeDocumentBinary(encodeDocumentBinary(importFig(bytes).document)) as DesignDocument
 const n=Object.values(revived.nodes).find(n=>n.name==='Unlock control')!
 expect(Object.values(n.instance!.overrides).find(f=>f.name==='Unlock control child')).toMatchObject({constrainProportions:false})
})
test.each(['absent','present-empty','zero-axis'] as const)('FIG import leaves the ratio untouched for %s wire carrier', kind => {
 const {d,child,owner}=fixture()
 d.nodes[owner].name='Wire control instance'
 const map=d.nodes[owner].instance!.overrides as Record<string,Record<string,unknown>>
 map[child]={name:'Wire control child',targetAspectRatio:[3,1],constrainProportions:true}
 const [fig]=export_fig_report_json(JSON.stringify(d),undefined,undefined) as [Uint8Array,string[]]
 const files=unzipSync(fig),canvas=files['canvas.fig']
 const dv=new DataView(canvas.buffer,canvas.byteOffset,canvas.byteLength),parts:Uint8Array[]=[]
 for(let n=12;n<canvas.length;){const len=dv.getUint32(n,true);parts.push(canvas.subarray(n+4,n+4+len));n+=4+len}
 const codec=compileSchema(decodeBinarySchema(inflateSync(parts[0]))) as {encodeMessage(data:unknown):Uint8Array}
 const wire=decodeFig(fig).data as any
 const t=wire.nodeChanges.find((n:any)=>n.name==='Wire control instance').symbolData.symbolOverrides.find((x:any)=>x.name==='Wire control child')
 if(kind==='absent')delete t.targetAspectRatio
 else t.targetAspectRatio=kind==='present-empty'?{}:{value:{x:0,y:1}}
 const bytes=[parts[0],deflateSync(codec.encodeMessage(wire)),...parts.slice(2)]
 const bin=new Uint8Array(12+bytes.reduce((n,b)=>n+4+b.length,0))
 bin.set(canvas.subarray(0,12));const wv=new DataView(bin.buffer)
 let n=12;for(const b of bytes){wv.setUint32(n,b.length,true);bin.set(b,n+4);n+=4+b.length}
 const decoded=importFig(zipSync({...files,'canvas.fig':bin}))
 const n1=Object.values(decoded.document.nodes).find(n=>n.name==='Wire control instance')!
 const f=Object.values(n1.instance!.overrides).find(f=>f.name==='Wire control child')!
 expect(f.constrainProportions).toBe(true)
 expect(Object.hasOwn(f,'targetAspectRatio')).toBe(false)
 expect(decoded.warnings.some(w=>w.includes('targetAspectRatio'))).toBe(kind!=='absent')
})
