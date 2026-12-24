import { expect,test } from 'vitest'
import { Editor } from './engine'
import { parseDocumentJson } from './document-compact-json'
import { compileSchema,decodeBinarySchema } from 'kiwi-schema'
import { deflateSync,inflateSync } from 'fflate'
import { decodeFig,figArchive,importFig } from './import-fig'
import { blank,node,validateDocument,hasSchema37Features } from './model'
import { export_fig_report_json, forma_encode_json, forma_decode_json } from './generated/design-kernel/design_kernel'
function sample(status:'ready'|'completed'){
  const doc=blank('Delivery state');doc.schemaVersion=37
  const frame=node('frame',20,30,100,80);frame.name='Frame status';frame.devStatus=status
  const section=node('section',200,30,150,100);section.name='Section status';section.devStatus=status
  const plain=node('rectangle',400,30,80,60);plain.name='Plain'
  doc.nodes={[frame.id]:frame,[section.id]:section,[plain.id]:plain};doc.pages[0].children=[frame.id,section.id,plain.id];validateDocument(doc);return doc
}
test.each(['ready','completed'] as const)('#6105 minimal status-only schema survives real FIG export and import %s',status=>{
  const doc=sample(status);const [bytes,,notes]=export_fig_report_json(JSON.stringify(doc));expect(notes).toEqual([])
  const result=importFig(bytes).document
  validateDocument(result);expect(result.schemaVersion).toBeGreaterThanOrEqual(37)
  expect(Object.values(result.nodes).filter(n=>n.devStatus===status)).toHaveLength(2);expect(hasSchema37Features(result)).toBe(true)
  const editor=new Editor(result)
  try{
    const reopened=validateDocument(parseDocumentJson(forma_decode_json(forma_encode_json(JSON.stringify(editor.authoredDocument)))))
    expect(reopened.schemaVersion).toBeGreaterThanOrEqual(37)
    expect(Object.values(reopened.nodes).filter(n=>n.devStatus===status)).toHaveLength(2)
  }finally{editor.dispose()}
})
test('#6105 READY_FOR_DEV wire value re-encoded using the actual exporter Kiwi schema (not an original vendor file)',()=>{
  const doc=sample('ready'),[original]=export_fig_report_json(JSON.stringify(doc))
  const c=figArchive(original)['canvas.fig'];const n=new DataView(c.buffer,c.byteOffset,c.byteLength).getUint32(12,true)
  const schemaPart=c.slice(16,16+n),schema=decodeBinarySchema(inflateSync(schemaPart)),enc=compileSchema(schema)
  const data=decodeFig(original).data
  for(const r of data.nodeChanges){if(r.devStatus==='READY'||r.name==='Plain')r.devStatus='READY_FOR_DEV'}
  const payload=deflateSync(enc.encodeMessage(data)),raw=new Uint8Array(20+schemaPart.length+payload.length)
  const view=new DataView(raw.buffer);raw.set(new TextEncoder().encode('fig-kiwi'));view.setUint32(8,15,true);view.setUint32(12,schemaPart.length,true);raw.set(schemaPart,16);view.setUint32(16+schemaPart.length,payload.length,true);raw.set(payload,20+schemaPart.length)
  expect(decodeFig(raw).data.nodeChanges.filter((r:{devStatus?:string})=>r.devStatus==='READY_FOR_DEV')).toHaveLength(3)
  const d=importFig(raw).document;const statuses=Object.values(d.nodes).map(n=>({name:n.name,status:n.devStatus}))
  expect(statuses.filter(n=>n.status==='ready')).toHaveLength(2);expect(statuses.find(n=>n.name==='Plain')?.status).toBeUndefined()
  expect(d.schemaVersion).toBeGreaterThanOrEqual(37);validateDocument(d)
})

test('#6105 early version admission preserves precise delivery-state error and no feature on a plain document',()=>{
  const base=blank();expect(hasSchema37Features(base)).toBe(false)
  const d=sample('ready');d.schemaVersion=36;expect(hasSchema37Features(d)).toBe(true)
  expect(()=>validateDocument(d)).toThrow('交付状态需要设计文件版本 37，且只能属于画板或分区')
})
