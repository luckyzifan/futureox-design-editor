import { expect, test } from 'vitest'
import { Editor } from './engine'
import { blank, node, defaultTextStyle } from './model'
import { emptySystem } from './design-system'
import { applyFontSubstitutions, substituteMissingFonts } from './font-substitution'
import { bundledTypefaceOptions, loadBundledTypeface } from './bundled-import-fonts'
import { unmatchedSourceFonts } from './font-matching'
import { encodeDocumentBinary, decodeDocumentBinary } from './kernel/binfmt'
import type { Typography } from './sketch-shared-style'
const missing='Missing Shared'
const face=bundledTypefaceOptions.find(f=>f.label==='Poppins Bold Italic (v4)')!
function fixture(linked=false,fidelityOnly=false){
 const doc=blank('Missing source font');doc.schemaVersion=40;doc.designSystem=emptySystem()
 const n=node('text',0,0,140,40);n.text='Text sample';n.textStyle={...defaultTextStyle(),fontId:'default',weight:400}
 doc.nodes[n.id]=n;doc.pages[0].children=[n.id];doc.designSystem.fontSources={[n.id]:{style:missing}}
 if(linked){
  doc.designSystem.styles.body={kind:'text',name:'Body',value:{...defaultTextStyle(),fontId:'default',weight:400}}
  n.styleRefs={textStyle:'body'}
  if(!fidelityOnly)doc.designSystem.fontSources.body={style:missing}
  doc.designSystem.sketchContainers={sharedStyleFidelity:{body:{model:{value:{fontId:missing,weight:400}}}}}
 }
 return {doc,n}
}
test('#6017 one missing layer reference counts once, original identity preserved',()=>{
 const {doc,n}=fixture();const result=applyFontSubstitutions(doc,[{name:missing,fontId:'default',weight:700,italic:true}])
 expect(result.changedNodes).toBe(1)
 expect(result.changedReferences).toBe(1)
 expect(n.textStyle?.weight).toBe(700)
 expect(n.textStyle?.italic).toBe(true)
 expect(unmatchedSourceFonts(doc,n)).toEqual([])
 expect(doc.designSystem?.fontSources?.[n.id].resolved).toEqual([missing])
})
test('#6017 two explicit runs same source name count two not metadata',()=>{
 const {doc,n}=fixture()
 delete doc.designSystem!.fontSources![n.id].style
 doc.designSystem!.fontSources![n.id].runs={0:missing,1:missing}
 n.textRuns=[{start:0,end:1},{start:1,end:2}]
 const result=applyFontSubstitutions(doc,[{name:missing,fontId:'default'}])
 expect(result.changedReferences).toBe(2)
 expect(unmatchedSourceFonts(doc,n)).toEqual([])
})
for(const fidelityOnly of [false,true]){
 test(`#6017 linked genuine font replacement (fidelityOnly=${fidelityOnly}) keeps definition metadata and typography`,async()=>{
  const {doc,n}=fixture(true,fidelityOnly);const resource=await loadBundledTypeface(face.id,new AbortController().signal)
  const editor=new Editor(doc)
  try{
   const before=editor.authoredDocument
   const result=substituteMissingFonts(editor,[{name:missing,fontId:face.id,resource,weight:700,italic:true}])
   const after=editor.authoredDocument,v=after.designSystem!.styles.body.value as Typography
   const f=(after.designSystem!.sketchContainers!.sharedStyleFidelity as Record<string, { model: { value: Typography } }>).body.model.value
   expect(result.status).toBe('committed')
   expect(result.changedReferences).toBe(2)
   expect(v.fontId).toBe(face.id)
   expect(v.weight).toBe(700);expect(v.italic).toBe(true)
   expect(after.designSystem!.fontSources?.body?.resolved).toEqual([missing])
   expect(f.fontId).toBe(face.id);expect(f.weight).toBe(700);expect(f.italic).toBe(true)
   expect(after.fonts?.[face.id]?.data).toBe(resource.data)
   const cold=decodeDocumentBinary(encodeDocumentBinary(after)) as typeof doc
   expect((cold.designSystem!.styles.body.value as Typography).weight).toBe(700)
   editor.undo();expect(editor.authoredDocument).toEqual(before);editor.redo();expect(editor.authoredDocument).toEqual(after)
  }finally{editor.dispose()}
 })
}
test('#6017 explicit detach changes only layer, not shared source definition',()=>{
 const {doc,n}=fixture(true);const old=structuredClone(doc.designSystem!.styles.body)
 const result=applyFontSubstitutions(doc,[{name:missing,fontId:'default',weight:700,italic:true}],{detachSharedStyle:true})
 expect(result.changedReferences).toBe(1)
 expect(n.styleRefs?.textStyle).toBeUndefined();expect(doc.designSystem!.styles.body).toEqual(old)
})

test('#6017 shared definition alone confirms exactly one default face and remains idempotent', () => {
  const { doc, n } = fixture(true, true)
  delete n.styleRefs
  delete doc.designSystem!.fontSources![n.id]
  const decision = { name: missing, fontId: 'default', weight: 600, italic: false }
  const result = applyFontSubstitutions(doc, [decision])
  expect(result.changedNodes).toBe(0)
  expect(result.changedReferences).toBe(1)
  expect((doc.designSystem!.styles.body.value as Typography).weight).toBe(600)
  const fidelity = (doc.designSystem!.sketchContainers!.sharedStyleFidelity as Record<string, {model: {value: Typography}}>).body.model.value
  expect(fidelity.fontId).toBe(missing)
  expect(fidelity.weight).toBe(600)
  expect(doc.designSystem!.fontSources!.body.resolved).toEqual([missing])
  expect(applyFontSubstitutions(doc, [decision]).changedReferences).toBe(0)
})
