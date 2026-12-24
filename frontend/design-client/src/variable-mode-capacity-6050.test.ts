import {expect,test} from 'vitest'
import {blank,node,paint,validateDocument,type DesignDocument} from './model'
import {emptySystem} from './design-system'
import {addVariableMode,createVariableCollection,createVariable,setVariableCell} from './variable-editing'
import {MAX_DOCUMENT_VARIABLE_MODES,selectResourceLimits,resourceLimits} from './resource-budget'
import {export_fig_json,VectorEngine} from './generated/design-kernel/design_kernel'
import {importFig} from './import-fig'
import {encodeDocumentBinary,decodeDocumentBinary} from './kernel/binfmt'
import {importVariableModeTokens} from './variable-tokens'
import {Editor} from './engine'
import {openPlugin,parsePluginManifest} from './plugins/rich-host'
const names=Array.from({length:41},(_,i)=>`M${i+1}`)
function docWithModes(n:number){
  const d=blank('Mode capacity'),r=node('rectangle',0,0,16,16)
  r.fills=[paint('#ffffff')];r.bindings={'fills.0.color':'color'};d.nodes[r.id]=r;d.pages[0].children=[r.id]
  const s=d.designSystem=emptySystem(),modes=names.slice(0,n)
  s.collections.theme={name:'Theme',modes,defaultMode:modes[0]};s.activeModes.theme=modes[modes.length-1]
  s.variables.color={name:'Paint',kind:'color',collection:'theme',values:Object.fromEntries(modes.map((m,i)=>[m,`#${(i+1).toString(16).padStart(2,'0')}1122`]))}
  d.schemaVersion=6;return d
}
function rgba(d:DesignDocument){const w=new VectorEngine();try{w.load_document(JSON.stringify(d));const a=w.render_rgba(JSON.stringify({pageId:d.pages[0].id,width:20,height:20,view:{x:0,y:0,zoom:1},grid:false,transparent:true,rasterProfile:'analytic'}));return Array.from(a.slice(4*(8*20+8),4*(8*20+8)+4))}finally{w.free()}}
test('document structural limit agrees with the host capacity, preserving smaller device budgets',()=>{
  expect(MAX_DOCUMENT_VARIABLE_MODES).toBe(40);expect(selectResourceLimits({memoryBytes:512*1024**2}).maxVariableModes).toBe(32)
  expect(selectResourceLimits({memoryBytes:4*1024**3}).maxVariableModes).toBe(40);expect(resourceLimits().maxVariableModes).toBe(40)
})
test('creation, all four cell types, and token import stop at the same effective mode limit without partial mutation',()=>{
  const d=blank('Modes'),c=createVariableCollection(d,'Theme',true),ids=['number','color','string','boolean'].map(k=>createVariable(d,c,k as 'number'|'color'|'string'|'boolean',true))
  for(const m of names.slice(1,40))addVariableMode(d,c,m)
  const s=d.designSystem!;expect(s.collections[c].modes).toHaveLength(40)
  ids.forEach(id=>expect(Object.keys(s.variables[id].values)).toHaveLength(40))
  setVariableCell(d,ids[0],'M40',40);setVariableCell(d,ids[1],'M40','#284444');setVariableCell(d,ids[2],'M40','last');setVariableCell(d,ids[3],'M40',true)
  const old=JSON.stringify(d);expect(()=>addVariableMode(d,c,'M41')).toThrow(/模式上限/);expect(JSON.stringify(d)).toBe(old)
  expect(()=>importVariableModeTokens(d,c,JSON.stringify({$extensions:{'com.figma.modeName':'M41'},Spacing:{$type:'number',$value:41}}))).toThrow(/模式上限/)
  expect(JSON.stringify(d)).toBe(old)
})
for(const n of [32,33,40])test(`real FD/FIG retain every mode and resolve the last mode to matching CPU pixels (${n})`,()=>{
  const d=docWithModes(n),fd=decodeDocumentBinary(encodeDocumentBinary(d)) as DesignDocument,fig=importFig(export_fig_json(JSON.stringify(d))).document
  for(const o of [fd,fig]){
    validateDocument(o);const c=Object.values(o.designSystem!.collections)[0],v=Object.values(o.designSystem!.variables)[0]
    expect(c.modes).toEqual(names.slice(0,n));expect(v.values).toEqual(d.designSystem!.variables.color.values)
    const cid=Object.keys(o.designSystem!.collections)[0];o.designSystem!.activeModes[cid]=names[n-1];expect(rgba(o)).toEqual(rgba(d))
    expect(rgba(o)).toEqual([n,17,34,255])
  }
})
test('41 modes still fail closed in both actual encoders',()=>{const d=docWithModes(41);expect(()=>encodeDocumentBinary(d)).toThrow(/collection modes/i);expect(()=>export_fig_json(JSON.stringify(d))).toThrow(/collection modes/i)})

test('real QuickJS plugin receives the same 40-mode limit before queueing an overflowing mode',async()=>{
  const editor=new Editor(blank('Plugin mode capacity'))
  try {
    const manifest=parsePluginManifest({name:'Modes',id:'qa.mode.capacity',api:'1.0.0',main:'code.js',editorType:['figma']})
    const run=await openPlugin(editor,{manifest,ui:null,main:`
      const c=figma.variables.createVariableCollection('Theme');
      const v=figma.variables.createVariable('Spacing',c,'FLOAT');
      for(let i=2;i<=40;i++){const mode=c.addMode('M'+i);v.setValueForMode(mode,i)}
      let stopped=false;try{c.addMode('M41')}catch(e){stopped=String(e).includes('mode limit')}
      figma.closePlugin(stopped && c.modes.length===40?'limit-ok':'unexpected');
    `});
    try{expect(run.closeMessage).toBe('limit-ok');const s=editor.authoredDocument.designSystem!;expect(Object.values(s.collections)[0].modes).toHaveLength(40);expect(Object.values(s.variables)[0].values.M40).toBe(40)}finally{run.close()}
  }finally{editor.dispose()}
},30000)
