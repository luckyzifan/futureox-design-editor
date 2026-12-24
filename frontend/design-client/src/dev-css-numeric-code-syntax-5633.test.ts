import type { DesignDocument } from "./model"
import {expect,test} from 'vitest'
import {Editor} from './engine'
import {blank,node,defaultLayout} from './model'
import {emptySystem} from './design-system'
import {devHandoffCode} from './dev-handoff'
import {generateDevCode} from './dev-codegen'
import {exportDesignCode} from './automation/export'
import {encodeDocumentBinary,decodeDocumentBinary} from './kernel/binfmt'

for(const mode of ['horizontal','vertical','grid'] as const) for(const theme of ['Compact','Spacious'] as const) for(const unit of ['px','pt','rem'] as const) {
 test(`Dev CSS numeric token scope ${mode}/${theme}/${unit}`,()=>{
  const d=blank('Numeric handoff'); d.schemaVersion=6;d.pages[0].variableModes={density:theme}
  const s=d.designSystem=emptySystem();s.collections.density={name:'Density',modes:['Compact','Spacious'],defaultMode:'Compact'}
  for(const [id,small,large,token] of [['width',100,200,'var(--width-16px)'],['height',80,160,'var(--height)'],['gap',8,16,'var(--gap)'],['line',4,12,'var(--line-gap)'],['top',4,10,'var(--top)'],['right',6,14,'var(--right)'],['bad',5,11,'var(--bad);background:url(https://example.invalid)'],['negative',-4,-8,'var(--negative)']] as const)s.variables[id]={name:id,kind:'number',collection:'density',values:{Compact:small,Spacious:large},codeSyntax:{WEB:token}}
  s.variables.widthAlias={name:'width alias',kind:'number',collection:'density',values:{Compact:{alias:'width'},Spacious:{alias:'width'}},codeSyntax:{WEB:'var(--width-16px)'}}
  const f=node('frame',0,0,100,80);f.layout={...defaultLayout(),mode,gap:8,lineGap:4,padding:[4,6,5,6]};f.bindings={width:'widthAlias',height:'height','layout.gap':'gap','layout.lineGap':'line','layout.padding.0':'top','layout.padding.1':'right','layout.padding.2':'bad'}
  const other=node('frame',220,0,100,80);other.layout={...defaultLayout(),mode,gap:8,lineGap:4,padding:[4,6,5,6]};other.bindings={'layout.gap':'negative'}
  d.nodes={[f.id]:f,[other.id]:other};d.pages[0].children=[f.id,other.id];const e=new Editor(d)
  try{const doc=e.state.doc,opts={pageId:d.pages[0].id,nodeIds:[f.id,other.id]},before=encodeDocumentBinary(e.authoredDocument);const literal=exportDesignCode(doc,opts);expect(literal.css).not.toContain('var(--');const verify=(code:string)=>{
   const first=code.split('\n').find(line=>line.startsWith('#design-node-1{'))!,second=code.split('\n').find(line=>line.startsWith('#design-node-2{'))!;
   expect(first).toContain('width:var(--width-16px)');expect(first).toContain('height:var(--height)');expect(first).toContain(`gap:${mode==='vertical'?'var(--gap) var(--line-gap)':'var(--line-gap) var(--gap)'}`);expect(first).toContain('padding:var(--top) var(--right) ');expect(first).not.toContain('var(--bad)');expect(code).not.toContain('example.invalid');expect(second).not.toContain('var(--width-16px)');expect(second).not.toContain('var(--negative)')
  };const live=devHandoffCode(doc,opts.pageId,opts.nodeIds,'css',unit);expect(live.error).toBeUndefined();verify(live.text);verify(generateDevCode(doc,{...opts,platform:'css',unit}));expect(encodeDocumentBinary(e.authoredDocument)).toEqual(before);expect(encodeDocumentBinary((decodeDocumentBinary(before) as DesignDocument))).toEqual(before)}finally{e.dispose()}
 })
}

test('clamped geometry stays literal instead of a mismatched numeric token',()=>{
 const d=blank('Clamped token');d.schemaVersion=6;const s=d.designSystem=emptySystem();s.collections.c={name:'Values',modes:['m'],defaultMode:'m'};s.variables.n={name:'Clamp',kind:'number',collection:'c',values:{m:-10},codeSyntax:{WEB:'var(--clamp)'}};const n=node('rectangle',0,0,30,20);n.bindings={width:'n'};d.nodes[n.id]=n;d.pages[0].children=[n.id];const e=new Editor(d)
 try{const opts={pageId:d.pages[0].id,nodeIds:[n.id]};const plain=exportDesignCode(e.state.doc,opts).css;const actual=devHandoffCode(e.state.doc,opts.pageId,opts.nodeIds,'css');expect(actual.error).toBeUndefined();expect(actual.text).toContain('#design-node-1{width:0.01px');expect(actual.text).not.toContain('*{box-sizing');expect(actual.text).not.toContain('html,body');expect(actual.text).not.toContain('.design-scene');expect(actual.text).not.toContain('var(--clamp)');expect(plain).not.toContain('var(--clamp)')}finally{e.dispose()}
})
