import { expect, test } from 'vitest'
import { Editor } from './engine'
import { blank, defaultTextStyle, node, type DesignDocument } from './model'
import { replaceFontReferences, removeEmbeddedFont } from './font-management'
import { encodeDocumentBinary, decodeDocumentBinary } from './kernel/binfmt'
import { fontTestBytes } from './font-test-fixtures'
import { componentFixture, originNode } from './component-fixtures'
const old = {family:'Original Latin',data:fontTestBytes('noto-latin').toString('base64'),index:0}
const replacement = {family:'Replacement CJK',data:fontTestBytes('noto-cjk').toString('base64'),index:0}
const axis = [{tag:'wdth',value:78}]
test.each(['replace','remove'] as const)('font-axis ownership on $0 preserves explicitly different runs', action=>{
  const d=blank('Axis ownership control');d.schemaVersion=38;d.fonts={old,replacement}
  const n=node('text',0,0,180,40);n.text='ABC';n.textStyle={...defaultTextStyle(),fontId:'old',variations:axis};
  n.textRuns=[
    {start:0,end:1,variations:axis,color:'#123456'},
    {start:1,end:2,fontId:'old',variations:axis},
    {start:2,end:3,fontId:'replacement',variations:[{tag:'opsz',value:22}]},
  ];
  d.nodes[n.id]=n;d.pages[0].children=[n.id]
  const e=new Editor(d)
  try{
    const before=encodeDocumentBinary(e.authoredDocument)
    const q=action==='replace'?replaceFontReferences(e,{kind:'selection',ids:[n.id]},'old','replacement'):removeEmbeddedFont(e,'old','replacement');
    expect(q.status).toBe('committed')
    const result=e.authoredDocument.nodes[n.id];
    const cold=(decodeDocumentBinary(encodeDocumentBinary(e.authoredDocument)) as DesignDocument).nodes[n.id]
    for(const value of [result,cold]){
      expect(value.textStyle?.variations).toBeUndefined()
      expect(value.textRuns?.[1].variations).toBeUndefined()
      expect(value.textRuns?.[2].variations).toEqual([{tag:'opsz',value:22}])
      expect(value.textRuns?.[0].color).toBe('#123456')
      expect.soft(value.textRuns?.[0].variations,'inherited-font run axes from previous face').toBeUndefined()
    }
    e.undo();expect(encodeDocumentBinary(e.authoredDocument)).toEqual(before)
  }finally{e.dispose()}
})
test('removing embedded font clears explicitly replaced instance-run axes without changing the master', ()=>{
  const {doc,ids}=componentFixture();doc.schemaVersion=38;doc.fonts={old,replacement}
  doc.nodes[ids.label].textStyle={...defaultTextStyle(),fontId:'replacement'}
  const e=new Editor(doc)
  try {
    const instanceChild=originNode(e.state.doc,ids.a,ids.label)
    e.updateProperties([instanceChild.id],n=>{n.textRuns=[{start:0,end:1,fontId:'old',variations:axis,underline:true}]})
    const before=encodeDocumentBinary(e.authoredDocument)
    expect(Object.values(e.authoredDocument.nodes[ids.a].instance!.overrides).some(f=>Array.isArray(f.textRuns) && JSON.stringify(f.textRuns).includes('wdth'))).toBe(true)
    expect(removeEmbeddedFont(e,'old','replacement').status).toBe('committed')
    const nodes=e.authoredDocument.nodes
    const fields=Object.values(nodes[ids.a].instance!.overrides).find(f=>Array.isArray(f.textRuns))!;
    expect((fields.textRuns as any[])[0]).toMatchObject({fontId:'replacement',underline:true})
    expect.soft((fields.textRuns as any[])[0].variations,'authored instance override axes').toBeUndefined()
    expect(nodes[ids.label].textStyle?.fontId).toBe('replacement')
    const cold=decodeDocumentBinary(encodeDocumentBinary(e.authoredDocument)) as DesignDocument
    expect.soft((Object.values(cold.nodes[ids.a].instance!.overrides).find(f=>Array.isArray(f.textRuns))!.textRuns as any[])[0].variations,'cold FD').toBeUndefined()
    e.undo();expect(encodeDocumentBinary(e.authoredDocument)).toEqual(before)
  } finally{e.dispose()}
})
