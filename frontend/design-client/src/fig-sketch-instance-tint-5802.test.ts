import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'
import { parseDocumentJson } from './document-compact-json'
import { validateDocument, uid, type DesignDocument } from './model'
import { importFig } from './import-fig'
import { allParents } from './geometry'
import { export_fig_report_json, import_sketch_json, VectorEngine } from './generated/design-kernel/design_kernel'
const original=new URL('../../../testing/fixtures/sketch-public-20261105/semantic-ui-kit-for-sketch/semantic-ui-kit.sketch',import.meta.url)
const font=readFileSync(new URL('../public/fonts/NotoSansSC.ttf',import.meta.url))
function source(){const bytes=readFileSync(original);expect(createHash('sha256').update(bytes).digest('hex')).toBe('1364a42f5c8ec1aac5e7188046a17c45cbbd043e6c024ad323173185e69d3332');return validateDocument(parseDocumentJson(import_sketch_json(bytes)).document)}
function render(d:DesignDocument,opt:Record<string,unknown>){const e=new VectorEngine();try{e.load_font(font);e.load_document(JSON.stringify(d));return e.render_rgba(JSON.stringify(opt))}finally{e.free()}}
test('legacy Sketch single-shape instance tint survives as standard FIG child fill override (#5802)',()=>{
 const doc=source(),[bytes,,notes]=export_fig_report_json(JSON.stringify(doc),undefined,font),out=validateDocument(importFig(bytes).document)
 expect(Object.keys(out.nodes)).toHaveLength(Object.keys(doc.nodes).length)
 const p=doc.pages.find(p=>p.name==='Page 1')!,q=out.pages.find(p=>p.name==='Page 1')!,n=p.children.map(id=>doc.nodes[id]).find(n=>n.name==='Buttons')!,o=q.children.map(id=>out.nodes[id]).find(n=>n.name==='Buttons')!
 const descend=(d:DesignDocument,id:string):string[]=>[id,...(d.nodes[id].children||[]).flatMap(c=>descend(d,c))]
 const targets=descend(out,o.id).map(id=>out.nodes[id]).filter(n=>['shopping69','star60','save8'].includes(n.name)&&n.instance);expect(targets).toHaveLength(3)
 for(const n of targets){const child=out.nodes[out.nodes[n.instance!.componentId].children![0]],key=child.componentKey||child.id,fields=n.instance!.overrides?.[key];expect(fields?.fills).toBeDefined();expect((fields!.fills as any[])[0].color).toBe('#000000');expect(n.fills).toEqual([])}
 for(const factor of [1,2,4]){const z=220/Math.max(n.width,n.height)*factor,opt={pageId:p.id,width:256,height:256,view:{x:15-n.transform[4]*z,y:15-n.transform[5]*z,zoom:z},transparent:true,grid:false,rasterProfile:'figma'};expect(render(out,{...opt,pageId:q.id})).toEqual(render(doc,opt))}
 // Other legacy tint topologies may still be lossy; a note is allowed for those.
 expect(Array.isArray(notes)).toBe(true)
})
test('non-opaque simple tint remains explicitly warned, not silently claimed as preserved',()=>{
 const doc=source(),n=Object.values(doc.nodes).find(n=>n.instance&&n.fills.some(f=>f.id==='sketch-instance-tint'))!;n.fills.find(f=>f.id==='sketch-instance-tint')!.opacity=.5
 const [,,notes]=export_fig_report_json(JSON.stringify(doc),undefined,font)
 expect(notes).toContain('sketch-instance-tint-omitted-in-fig')
})


test('simple tint remains an editable child override while sibling and master stay untinted (#5802)',()=>{
 const doc=source(),page=doc.pages.find(p=>p.name==='Page 1')!,buttons=page.children.map(id=>doc.nodes[id]).find(n=>n.name==='Buttons')!;
 const descendants=(id:string):string[]=>[id,...(doc.nodes[id].children||[]).flatMap(descendants)];
 const target=descendants(buttons.id).map(id=>doc.nodes[id]).find(n=>n.name==='shopping69'&&n.instance&&n.fills.some(f=>f.id==='sketch-instance-tint'))!;
 const master=doc.nodes[target.instance!.componentId],child=doc.nodes[master.children![0]],key=child.componentKey||child.id;expect(child.fills[0].color).toBe('#ffffff')
 target.instance!.overrides['$root']={opacity:.8}
 const parent=doc.nodes[allParents(doc).get(target.id)!],sibling=structuredClone(target);sibling.id=uid();sibling.componentKey=sibling.id;sibling.name='Untinted sibling probe';sibling.fills=[];sibling.transform[4]+=50;doc.nodes[sibling.id]=sibling;parent.children!.push(sibling.id)
 const containers=doc.designSystem!.sketchContainers!,metadata=containers.nodeMetadata as Record<string,unknown>;metadata[sibling.id]=structuredClone(metadata[target.id])
 const [bytes]=export_fig_report_json(JSON.stringify(doc),undefined,font),reopen=validateDocument(importFig(bytes).document)
 const restored=Object.values(reopen.nodes).find(n=>n.name==='shopping69'&&n.instance&&n.instance.overrides&&Object.values(n.instance.overrides).some(fields=>Array.isArray(fields.fills)))!,other=Object.values(reopen.nodes).find(n=>n.name==='Untinted sibling probe')!
 expect(restored.instance!.componentId).toBe(other.instance!.componentId)
 const newMaster=reopen.nodes[other.instance!.componentId],newChild=reopen.nodes[newMaster.children![0]],newKey=newChild.componentKey||newChild.id
 expect(newChild.fills[0].color).toBe('#ffffff');expect(restored.instance!.overrides['$root']?.opacity).toBeCloseTo(.8,6);expect((restored.instance!.overrides[newKey]?.fills as any[])[0].color).toBe('#000000');expect(other.instance!.overrides['$root']?.opacity).toBeCloseTo(.8,6);expect(other.instance!.overrides[newKey]?.fills).toBeUndefined()
 const p=doc.pages.find(p=>p.name==='Page 1')!,q=reopen.pages.find(p=>p.name==='Page 1')!,root=p.children.map(id=>doc.nodes[id]).find(n=>n.name==='Buttons')!;const z=440/Math.max(root.width,root.height),opt={pageId:p.id,width:512,height:512,view:{x:15-root.transform[4]*z,y:15-root.transform[5]*z,zoom:z},transparent:true,grid:false,rasterProfile:'figma'};expect(render(reopen,{...opt,pageId:q.id})).toEqual(render(doc,opt))
})
