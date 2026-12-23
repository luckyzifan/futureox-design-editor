import {expect,test} from 'vitest'
import {Editor} from './engine'
import {blank,node,validateDocument} from './model'
import {emptySystem,setEffectiveNodeVariableMode} from './design-system'
import {insertInstance,stampKeys} from './components'
import {export_fig_json} from './generated/design-kernel/design_kernel'
import {importFig,decodeFig} from './import-fig'
for(const kind of ['text','boolean'] as const)for(const initial of ['A','B'] as const)for(const rootOverride of [false,true,'both','mixedOpacity'] as const)test('FIG component property variable alias roundtrip '+kind+' '+initial+' root='+rootOverride,()=>{
 const d=blank('Component Alias FIG'),master=node('frame',0,0,120,60),child=node(kind==='text'?'text':'rectangle',10,10,60,30)
 master.name='Master';child.name='Target';child.text=kind==='text'?'Buy':'';child.visible=true;master.children=[child.id];child.componentKey='target'
 master.component={variants:{},properties:{choice:{name:'Choice',kind,targetKey:'target',defaultValue:kind==='text'?'Buy':true}}}
 d.nodes={[master.id]:master,[child.id]:child};d.pages[0].children=[master.id];d.schemaVersion=6;stampKeys(d,master.id)
 const id=insertInstance(d,master.id,d.pages[0].id,{x:160,y:0}),system=d.designSystem=emptySystem();d.nodes[id].name='Instance'
 system.collections.c={name:'Mode',modes:['A','B'],defaultMode:'A'};system.activeModes.c='A';system.variables.v={name:'Value',collection:'c',kind:kind==='text'?'string':'boolean',values:{A:kind==='text'?'Buy':true,B:kind==='text'?'购买':false}}
 if(rootOverride==='both'){
  system.variables.other={name:'Other',collection:'c',kind:kind==='text'?'string':'boolean',values:{A:kind==='text'?'Other':false,B:kind==='text'?'别的':true}}
  d.nodes[id].instance!.overrides.$root={bindings:{'componentOverrides.choice':'other'}}
  d.nodes[id].bindings={'componentOverrides.choice':'v'}
 }else if(rootOverride==='mixedOpacity'){
  system.variables.opacity={name:'Opacity',collection:'c',kind:'number',values:{A:0.5,B:1}}
  d.nodes[id].instance!.overrides.$root={bindings:{'componentOverrides.choice':'v',opacity:'opacity'}}
 }else if(rootOverride)d.nodes[id].instance!.overrides.$root={bindings:{'componentOverrides.choice':'v'}};else d.nodes[id].bindings={'componentOverrides.choice':'v'}
 d.nodes[id].variableModes={c:initial}
 const before=new Editor(validateDocument(d))
 try{
  const bytes=export_fig_json(JSON.stringify(before.authoredDocument));const raw=decodeFig(bytes).data.nodeChanges as any[];const assignment=raw.find(n=>n.type==='INSTANCE')?.componentPropAssignments?.[0];expect(assignment?.varValue?.dataType).toBe('ALIAS');expect(assignment?.varValue?.resolvedDataType).toBe(kind==='text'?'STRING':'BOOLEAN');expect(assignment?.varValue?.value?.alias?.guid).toBeTruthy();const reopened=importFig(bytes).document;const e=new Editor(validateDocument(reopened))
  try{
   const actual=Object.values(e.authoredDocument.nodes).find(n=>n.instance&&n.name==='Instance')??Object.values(e.authoredDocument.nodes).find(n=>n.instance)!
   const variable=Object.entries(e.authoredDocument.designSystem?.variables??{}).find(([,v])=>v.name==='Value')
   const collection=Object.entries(e.authoredDocument.designSystem?.collections??{}).find(([,v])=>v.name==='Mode')
   console.log('FIG_COMPONENT_ALIAS',JSON.stringify({kind,bytes:bytes.length,bindings:actual?.bindings,overrides:actual?.instance?.overrides,propertyValues:actual?.instance?.propertyValues,variable:variable?.[0],collection:collection?.[0]}))
   expect(actual).toBeTruthy();expect(variable).toBeTruthy();expect(collection).toBeTruthy()
   const bindings={...actual.bindings,...actual.instance?.overrides.$root?.bindings as Record<string,string>|undefined};expect(Object.values(bindings)).toContain(variable![0]);if(rootOverride==='mixedOpacity'){const opacity=Object.entries(e.authoredDocument.designSystem!.variables).find(([,v])=>v.name==='Opacity')!;expect(Object.values(bindings)).toContain(opacity[0]);expect(e.state.doc.nodes[actual.id].opacity).toBe(initial==='A'?0.5:1)}const originalTarget=Object.values(e.state.doc.nodes).find(n=>n.instanceOrigin?.owner===actual.id&&n.name==='Target')!;expect(kind==='text'?originalTarget.text:originalTarget.visible).toBe(initial==='A'?(kind==='text'?'Buy':true):(kind==='text'?'购买':false))
   const next=collection![1].modes.find(m=>m===(initial==='A'?'B':'A'))!;e.change('Switch mode',x=>setEffectiveNodeVariableMode(x,actual.id,collection![0],next))
   if(rootOverride==='mixedOpacity')expect(e.state.doc.nodes[actual.id].opacity).toBe(next==='A'?0.5:1);const target=Object.values(e.state.doc.nodes).find(n=>n.instanceOrigin?.owner===actual.id&&n.name==='Target')!
   console.log('FIG_COMPONENT_ALIAS_SWITCH',JSON.stringify({kind,mode:next,visible:target.visible,text:target.text,propertyValues:e.state.doc.nodes[actual.id].instance?.propertyValues}));expect(kind==='text'?target.text:target.visible).toBe(next==='B'?(kind==='text'?'购买':false):(kind==='text'?'Buy':true))
  }finally{e.dispose()}
 }finally{before.dispose()}
})
