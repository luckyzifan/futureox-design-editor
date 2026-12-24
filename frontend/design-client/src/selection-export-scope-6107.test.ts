import {expect,test} from 'vitest'
import {displayColorHex} from './color'
import {importFig} from './import-fig'
import {parseDocumentJson} from './document-compact-json'
import {blank,node,validateDocument} from './model'
import {emptySystem,createExtendedCollection,setCollectionOverride,resolveCollectionVariableValue} from './design-system'
import {selectedFigDocument,selectedSketchDocument} from './sketch-selection-export'
import {export_fig_report_json,export_sketch_report_json,import_sketch_json} from './generated/design-kernel/design_kernel'
test('#6107 selected FIG with unrelated overridden variable collection must stay valid',()=>{
 const doc=blank('Variable scopes');doc.schemaVersion=42;const a=node('rectangle'),z=node('rectangle',220,0,100,100)
 doc.nodes={[a.id]:a,[z.id]:z};doc.pages[0].children=[a.id,z.id]
 const s=doc.designSystem=emptySystem();s.collections.base={name:'Base',modes:['Light','Dark'],defaultMode:'Light'};s.activeModes.base='Light'
 s.variables.used={name:'Selected opacity',collection:'base',kind:'number',values:{Light:0.5,Dark:0.8}}
 s.variables.unused={name:'Other opacity',collection:'base',kind:'number',values:{Light:0.2,Dark:0.3}}
 a.bindings={opacity:'used'};z.bindings={opacity:'unused'}
 const ext=createExtendedCollection(doc,'base','Unrelated extended');setCollectionOverride(doc,ext,'unused','Light',0.7);validateDocument(doc)
 const projected=selectedFigDocument(doc,[a.id],'Selected',doc.pages[0].id);validateDocument(projected);expect(projected.designSystem?.variables.unused).toBeUndefined();expect(projected.designSystem?.collections[ext]).toBeUndefined();expect(export_fig_report_json(JSON.stringify(projected))[0].length).toBeGreaterThan(0)
})
test('#6107 selected document uses owning page background for FIG and Sketch',()=>{
 const doc=blank('Background');doc.pages[0].background='#ff5500'
 const a=node('rectangle');doc.nodes[a.id]=a;doc.pages[0].children=[a.id]
 const fig=selectedFigDocument(doc,[a.id],'Fig',doc.pages[0].id),sketch=selectedSketchDocument(doc,[a.id],'Sketch')
 expect(fig.pages[0].background).toBe('#ff5500');expect(sketch.pages[0].background).toBe('#ff5500')
 const [fb,,fnotes]=export_fig_report_json(JSON.stringify(fig)),[sb,snotes]=export_sketch_report_json(JSON.stringify(sketch))
 expect(fnotes).toEqual([]);expect(snotes).toEqual([])
 const fr=validateDocument(importFig(fb).document),sr=validateDocument(parseDocumentJson(import_sketch_json(sb)).document)
 expect(displayColorHex(fr.pages[0].background)).toBe('#FF5500')
 expect(displayColorHex(sr.pages[0].background)).toBe('#FF5500')
})

test('#6107 selecting from second page retains its background and only page mode override dependencies',()=>{
 const doc=blank('Two pages');doc.schemaVersion=42
 const a=node('rectangle'),other=node('rectangle');doc.nodes={[a.id]:a,[other.id]:other};doc.pages[0].children=[other.id]
 const page={id:crypto.randomUUID(),name:'Second',children:[a.id],background:'#336699',variableModes:{} as Record<string,string>};doc.pages.push(page)
 const s=doc.designSystem=emptySystem()
 s.collections.base={name:'Base',modes:['Light','Dark'],defaultMode:'Light'};s.activeModes.base='Light'
 s.variables.used={name:'Selected opacity',collection:'base',kind:'number',values:{Light:0.5,Dark:0.8}}
 s.variables.aliasValue={name:'Required alias',collection:'base',kind:'number',values:{Light:0.4,Dark:0.6}}
 s.variables.unused={name:'Unrelated',collection:'base',kind:'number',values:{Light:0.2,Dark:0.3}}
 a.bindings={opacity:'used'};other.bindings={opacity:'unused'}
 const ext=createExtendedCollection(doc,'base','Page theme')
 setCollectionOverride(doc,ext,'used','Dark',{alias:'aliasValue'})
 setCollectionOverride(doc,ext,'unused','Light',0.7)
 page.variableModes[ext]='Dark';validateDocument(doc)
 const d=selectedFigDocument(doc,[a.id],'Selected');validateDocument(d)
 expect(d.pages[0].background).toBe('#336699')
 expect(selectedSketchDocument(doc,[a.id],'Selected').pages[0].background).toBe('#336699')
 expect(Object.keys(d.designSystem!.variables).sort()).toEqual(['aliasValue','used'])
 expect(d.designSystem!.collections[ext].overrides).toEqual({used:{Dark:{alias:'aliasValue'}}})
 expect(d.pages[0].variableModes).toEqual({[ext]:'Dark'})
 expect(resolveCollectionVariableValue(d.designSystem!,ext,'used',{[ext]:'Dark'})).toBe(0.6)
 expect(d.nodes[a.id].bindings?.opacity).toBe('used')
})
