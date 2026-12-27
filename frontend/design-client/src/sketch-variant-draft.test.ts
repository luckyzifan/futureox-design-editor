import { parseDocumentJson } from './document-compact-json'
import {expect,test} from 'vitest'
import {strFromU8,unzipSync} from 'fflate'
import {variantFixture,variantId as id} from '../scripts/ghent-variant-fixture'
import {export_sketch_json,import_sketch_json,forma_encode_json,forma_decode_json} from './generated/design-kernel/design_kernel'
import {Editor} from './engine'
import {blank,validateDocument,type DesignDocument} from './model'
import {commitVariantDraft,editVariantProperty,newProperty,newValue,readVariantDraft,removeVariantProperty,variantIssues} from './sketch-variant-draft'
import {sketchComponentEntries,variantMembers,renameSketchVariantAxis} from './sketch-variants'
import {family} from './components'
import {installLibrary,prepareSketchLibrary} from './design-system'
import {interfacePreference} from './interface-preference'

const source = (conflict:boolean,updated=false):DesignDocument =>
  validateDocument(parseDocumentJson(import_sketch_json(variantFixture(conflict,updated))).document)
const native = (doc:DesignDocument) => {
  const file=export_sketch_json(forma_decode_json(forma_encode_json(JSON.stringify(doc))))
  const parts=unzipSync(file)
  return JSON.parse(strFromU8(parts['pages/'+id(2)+'.json'])).layers[0]
}

test('duplicate and incomplete nested sources resolve in one undoable edit without changing symbol or property IDs',()=>{
  const editor = new Editor(source(true))
  try {
    const owner = id(3), base = editor.authoredDocument
    const draft = readVariantDraft(base,base.nodes[owner])!
    expect(variantIssues(draft)).toEqual(['duplicate','duplicate','incomplete'])
    draft.rows[1].values[0]='On'
    expect(commitVariantDraft(editor,owner,base,draft)).toBe(false)
    expect(editor.authoredDocument).toBe(base)
    draft.rows[2].values[0]='Hover'
    expect(commitVariantDraft(editor,owner,base,draft)).toBe(true)
    expect(family(editor.authoredDocument,id(5))?.id).toBe(owner)
    expect(sketchComponentEntries(editor.authoredDocument)).toEqual([{id:id(4),name:'Button'}])
    expect(variantMembers(editor.authoredDocument,editor.authoredDocument.nodes[owner])).toEqual([id(4),id(5),id(6)])
    expect(native(editor.authoredDocument).layers[1].layers[0].variantSpecs).toEqual({[id(30)]:id(32)})
    editor.undo()
    expect(native(editor.authoredDocument).layers[1].layers[0].variantSpecs).toEqual({[id(30)]:id(31)})
    editor.redo()
    renameSketchVariantAxis(editor,owner,'State','Status')
    expect(native(editor.authoredDocument).variantProperties[0]).toMatchObject({name:'Status',do_objectID:id(30)})
    editor.switchVariant(id(8),'Status','On')
    expect(editor.authoredDocument.nodes[id(8)].instance!.componentId).toBe(id(5))
    expect(commitVariantDraft(editor,owner,base,draft)).toBe(false)
  } finally { editor.dispose() }
})

test('updating a local Sketch library retains nested section, source IDs, instance link and native catalog',async()=>{
  const editor=new Editor(blank('Consumer'))
  interfacePreference.set({uiMode:'sketch'})
  try {
    const invalid = source(true)
    const one = await prepareSketchLibrary(invalid,editor.authoredDocument)
    expect(editor.change('install',doc=>installLibrary(doc,one)).status).toBe('committed')
    const library = editor.authoredDocument.designSystem!.libraries[one.id]
    const root = library.nodeMap[id(3)]
    const draft = readVariantDraft(editor.authoredDocument,editor.authoredDocument.nodes[root])!
    expect(variantIssues(draft)).toEqual(['duplicate','duplicate','incomplete'])
    const placed = editor.insertComponent(library.nodeMap[id(4)])
    const two = await prepareSketchLibrary(source(false,true),editor.authoredDocument)
    expect(editor.change('refresh',doc=>installLibrary(doc,two)).status).toBe('committed')
    const doc = editor.authoredDocument
    expect(doc.designSystem!.libraries[one.id].nodeMap).toEqual(library.nodeMap)
    expect(doc.nodes[root].componentSet).toBe(true)
    expect(doc.nodes[placed].instance!.componentId).toBe(library.nodeMap[id(4)])
    editor.switchVariant(placed,'State','On')
    expect(editor.authoredDocument.nodes[placed].instance!.componentId).toBe(library.nodeMap[id(5)])
    expect(editor.authoredDocument.nodes[library.nodeMap[id(5)]].fills[0].color).toBe('#00ffff')
  } finally { editor.dispose();interfacePreference.reset() }
})

test('local template-only libraries provide editable frame and graphic copies independent of refresh',async()=>{
  const { templateFixture } = await import('../scripts/ghent-variant-fixture')
  const { placeSketchTemplate,sketchTemplates } = await import('./sketch-templates')
  const editor = new Editor(blank())
  interfacePreference.set({uiMode:'sketch'})
  const load=async(updated:boolean)=>{
    const doc=validateDocument(parseDocumentJson(import_sketch_json(templateFixture(updated))).document)
    const library=await prepareSketchLibrary(doc,editor.authoredDocument)
    expect(editor.change('Install',draft=>installLibrary(draft,library)).status).toBe('committed')
    return library.id
  }
  try{
    const key=await load(false)
    const [{node:card,library}] = sketchTemplates(editor.authoredDocument,false)
    expect(library).toBe(key)
    const [{node:badge}] = sketchTemplates(editor.authoredDocument,true)
    const copy=placeSketchTemplate(editor,card.id)!
    const mark=placeSketchTemplate(editor,badge.id)!
    expect(editor.authoredDocument.nodes[copy].guides?.[0].position).toBe(14.5)
    expect(editor.authoredDocument.nodes[copy].sketchTemplate).toBeFalsy()
    expect(editor.authoredDocument.nodes[mark].graphic).toBe(true)
    expect(editor.authoredDocument.nodes[mark].children[0]).not.toBe(badge.children[0])
    await load(true)
    expect(editor.authoredDocument.nodes[card.id].width).toBe(150)
    expect(editor.authoredDocument.nodes[copy].width).toBe(100)
  }finally{editor.dispose();interfacePreference.reset()}
})

test('matching layers use the parent variant set across subsections only in Sketch mode',async()=>{
  const {matchingVariantFixture}=await import('../scripts/ghent-variant-fixture')
  const {querySelection}=await import('./selection-queries')
  const doc=validateDocument(parseDocumentJson(import_sketch_json(matchingVariantFixture())).document)
  expect(querySelection(doc,id(2),[id(61)],'matching','sketch')).toEqual([id(61),id(63)])
  expect(querySelection(doc,id(2),[id(61)],'matching','figma')).toEqual([id(61)])
  doc.nodes[id(62)].name='Changed path'
  expect(querySelection(doc,id(2),[id(61)],'matching','sketch')).toEqual([id(61)])
})

test('editing a property swaps labels by UUID, keeps every linked source and rejects ambiguous removal',()=>{
  const editor=new Editor(source(false))
  const root=id(3), draft=()=>readVariantDraft(editor.authoredDocument,editor.authoredDocument.nodes[root])!
  interfacePreference.set({uiMode:'sketch'})
  try {
    const property={...newProperty('Theme'),values:[newValue('Dark'),newValue('Light')]}
    const withTheme=editVariantProperty(draft(),property)!
    expect(commitVariantDraft(editor,root,editor.authoredDocument,withTheme)).toBe(true)
    const base=draft()
    expect(removeVariantProperty(base,0)).toBeUndefined()
    const renamed=structuredClone(base.properties[1])
    renamed.values[0].name='Light'
    expect(editVariantProperty(base,renamed)).toBeUndefined()
    renamed.values[1].name='Dark'
    expect(commitVariantDraft(editor,root,editor.authoredDocument,editVariantProperty(base,renamed)!)).toBe(true)
    const saved=native(editor.authoredDocument)
    expect(saved.variantProperties[1].do_objectID).toBe(property.do_objectID)
    expect(saved.variantProperties[1].values[0]).toMatchObject({name:'Light',do_objectID:property.values[0].do_objectID})
    expect(saved.layers[0].variantSpecs[property.do_objectID]).toBe(property.values[0].do_objectID)
    expect(draft().rows.map(row=>row.values[1])).toEqual(['Light','Light','Light'])
    expect(commitVariantDraft(editor,root,editor.authoredDocument,removeVariantProperty(draft(),1)!)).toBe(true)
    expect(editor.authoredDocument.nodes[id(5)].name).toBe('On')
    editor.undo()
    expect(draft().properties[1]).toEqual(renamed)
    expect(editor.authoredDocument.nodes[id(8)].instance!.componentId).toBe(id(4))
  } finally {editor.dispose();interfacePreference.reset()}
})

test.each(['toggle','multi'])('copying a %s variant retains native values until the conflict is resolved',async mode=>{
  const {matchingVariantFixture}=await import('../scripts/ghent-variant-fixture')
  const doc=validateDocument(parseDocumentJson(import_sketch_json(matchingVariantFixture())).document)
  const editor=new Editor(doc), root=id(3)
  const draft=()=>readVariantDraft(editor.authoredDocument,editor.authoredDocument.nodes[root])!
  interfacePreference.set({uiMode:'sketch'})
  try {
    let setup=draft()
    if (mode==='toggle') setup.properties[0].values.splice(2)
    else setup=editVariantProperty(setup,{...newProperty('Size'),values:[newValue('Small')]})!
    expect(commitVariantDraft(editor,root,editor.authoredDocument,setup)).toBe(true)
    const original=editor.authoredDocument, originalSet=native(original)
    const copy=editor.addVariant(id(5))
    expect(editor.authoredDocument.nodes[copy]?.component?.variants).toEqual({})
    expect(editor.authoredDocument.nodes[root].componentSet).toBeFalsy()
    expect(variantIssues(draft())).toEqual([undefined,'duplicate','duplicate'])
    const written=native(editor.authoredDocument)
    expect(written.groupBehavior).toBe(3)
    expect(written.variantProperties).toEqual(originalSet.variantProperties)
    const [existing,duplicate]=written.layers[1].layers
    expect(existing.symbolID).toBe(id(15))
    expect(duplicate.symbolID).not.toBe(existing.symbolID)
    expect(duplicate.variantSpecs).toEqual(existing.variantSpecs)
    expect(editor.authoredDocument.nodes[id(8)].instance!.componentId).toBe(id(4))
    editor.undo()
    expect(editor.authoredDocument).toEqual(original)
    editor.redo()
    const fix=draft()
    const index=mode==='toggle' ? 0 : 1
    fix.rows[2].values[index]='Other'
    expect(commitVariantDraft(editor,root,editor.authoredDocument,fix)).toBe(true)
    editor.switchVariant(id(8),fix.properties[index].name,'Other')
    expect(editor.authoredDocument.nodes[id(8)].instance!.componentId).toBe(copy)
  } finally {editor.dispose();interfacePreference.reset()}
})
