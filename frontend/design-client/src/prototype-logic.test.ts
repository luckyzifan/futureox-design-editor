import { expect,test } from 'vitest'
import { blank,node,validateDocument } from './model'
import { emptySystem } from './design-system'
import { initialPrototype,prototypeEvent,type PrototypeAction } from './prototype'
import { evaluate,expressionType,validateLogicActions, type Expr } from './prototype-logic'
import { interactionExtensions,validatePrototype } from './automation/interactions'
const lit=(value:string|number|boolean):Expr=>({kind:'literal',value})
function fixture(actions:PrototypeAction[]=[]){const d=blank(),n=node('frame');d.nodes[n.id]=n;d.pages[0].children=[n.id];d.schemaVersion=15;const system=emptySystem();d.designSystem=system;system.collections.c={name:'C',modes:['m'],defaultMode:'m'};for(const [id,value] of Object.entries({count:0,ok:false,text:'hello'}))system.variables[id]={name:id,collection:'c',kind:typeof value as 'number'|'boolean'|'string',values:{m:value}};system.variables.color={name:'color',collection:'c',kind:'color',values:{m:'#ff0000'}};d.prototype={startNode:n.id,interactions:{[n.id]:[{trigger:'click',actions}]}};return {d,n,system}}
const assign=(expression:Expr):PrototypeAction=>({kind:'set-variable',target:'count',expression})
test('nested branches execute ordered assignments against actual local state and round-trip JSON',()=>{const {d,n}=fixture([assign(lit(2)),{kind:'if',expression:{kind:'binary',op:'eq',left:{kind:'variable',id:'count'},right:lit(2)},thenActions:[{kind:'if',expression:lit(false),thenActions:[assign(lit(99))],elseActions:[assign({kind:'binary',op:'multiply',left:{kind:'variable',id:'count'},right:lit(3)})]}],elseActions:[assign(lit(10))]}]);const loaded=validateDocument(JSON.parse(JSON.stringify(d)));const initial=initialPrototype(loaded);expect(prototypeEvent(loaded,initial,n.id,'click').values.count).toBe(6);expect(initial.values).toEqual({});expect(d.designSystem!.variables.count.values.m).toBe(0)})
test('bad types in unselected branches, missing IDs, divide by zero and overflow reject atomically',()=>{const {d,n}=fixture([assign(lit(2)),assign({kind:'binary',op:'divide',left:lit(1),right:lit(0)})]);const initial=initialPrototype(d);expect(()=>prototypeEvent(d,initial,n.id,'click')).toThrow('division by zero');expect(initial.values).toEqual({});expect(()=>expressionType({kind:'binary',op:'add',left:lit(true),right:lit(1)},d)).toThrow('type');expect(()=>expressionType({kind:'variable',id:'missing'},d)).toThrow('missing');expect(()=>evaluate({kind:'binary',op:'multiply',left:lit(1e12),right:lit(2)},()=>0,{steps:0})).toThrow('limits');expect(()=>expressionType(lit('😀'.repeat(1025)),d)).toThrow('limits');expect(()=>validateLogicActions(d,[{kind:'if',expression:lit(false),thenActions:[assign(lit('wrong'))],elseActions:[]}])).toThrow('type')})
test('short circuit is deterministic and only counts executed expression steps',()=>{const e:Expr={kind:'binary',op:'and',left:lit(false),right:{kind:'binary',op:'eq',left:{kind:'binary',op:'divide',left:lit(1),right:lit(0)},right:lit(0)}};const budget={steps:0};expect(evaluate(e,()=>0,budget)).toBe(false);expect(budget.steps).toBe(2)})
test('cycles, depth, aggregate nodes and execution budgets reject',()=>{const {d,n}=fixture();const cycle:any={kind:'unary',op:'not'};cycle.arg=cycle;expect(()=>expressionType(cycle,d)).toThrow('cycle');let deep=lit(true);for(let i=0;i<18;i++)deep={kind:'unary',op:'not',arg:deep};expect(()=>expressionType(deep,d)).toThrow('depth');const block:PrototypeAction={kind:'if',expression:lit(true),thenActions:Array.from({length:32},()=>({kind:'back'})),elseActions:[]};expect(()=>validateLogicActions(d,Array.from({length:9},()=>block))).toThrow('budget');d.prototype!.interactions[n.id]=Array.from({length:32},()=>({trigger:'click',actions:Array.from({length:32},()=>({kind:'back'}))}));expect(()=>prototypeEvent(d,initialPrototype(d),n.id,'click')).toThrow('step budget')})
test('small MCP operation validates atomically and shares full graph admission',()=>{const {d,n}=fixture();const op=interactionExtensions.find(t=>t.name==='prototype.interaction.set')!;const ctx={pageId:d.pages[0].id,selection:[],createdIds:[]};op.execute(d,{nodeId:n.id,index:0,interaction:{trigger:'click',actions:[assign(lit(7))]}},ctx);expect(prototypeEvent(d,initialPrototype(d),n.id,'click').values.count).toBe(7);const before=JSON.stringify(d);expect(()=>op.execute(d,{nodeId:n.id,index:0,interaction:{trigger:'click',actions:[assign(lit(false))]}},ctx)).toThrow();expect(JSON.stringify(d)).toBe(before);expect(validatePrototype(d,d.prototype)).toEqual(d.prototype)})
test('unsupported media inside selected branches fails without partial assignment',()=>{const {d,n}=fixture([assign(lit(2)),{kind:'if',expression:lit(true),thenActions:[{kind:'back',mediaAction:'play'}],elseActions:[]}]);const initial=initialPrototype(d);expect(()=>prototypeEvent(d,initial,n.id,'click')).toThrow('媒体');expect(initial.values).toEqual({})})
test('preview event circuit breaker bounds timer/navigation cycles',()=>{const {d,n}=fixture([{kind:'back'}]);expect(()=>prototypeEvent(d,{...initialPrototype(d),eventCount:1024},n.id,'click')).toThrow('event budget')})
test('runtime operands never coerce corrupted variable values',()=>{expect(()=>evaluate({kind:'binary',op:'add',left:{kind:'variable',id:'n'},right:lit(1)},()=> '2',{steps:0})).toThrow('runtime type');expect(()=>evaluate({kind:'unary',op:'not',arg:lit(1)},()=>0,{steps:0})).toThrow('runtime type')})
test('set-variable rejects malformed targets, values, variable data and mode switches',()=>{
  const {d,system}=fixture()
  system.variables.timing={name:'timing',collection:'c',kind:'timing',values:{m:100}}
  system.variables.easing={name:'easing',collection:'c',kind:'easing',values:{m:'linear'}}
  const invalid=(action:Record<string,unknown>)=>expect(()=>validateLogicActions(d,[action as unknown as PrototypeAction])).toThrow()
  invalid({kind:'set-variable',value:1})
  invalid({kind:'set-variable',target:'missing',value:1})
  invalid({kind:'set-variable',target:'count'})
  invalid({kind:'set-variable',target:'count',value:'wrong'})
  invalid({kind:'set-variable',target:'ok',value:'yes'})
  invalid({kind:'set-variable',target:'text',value:false})
  invalid({kind:'set-variable',target:'color',value:12})
  invalid({kind:'set-variable',target:'color',value:'not-a-color'})
  invalid({kind:'set-variable',target:'timing',value:-1})
  invalid({kind:'set-variable',target:'timing',value:1e8})
  invalid({kind:'set-variable',target:'easing',value:'custom-cubic'})
  invalid({kind:'set-variable',target:'count',value:1,expression:lit(1)})
  invalid({kind:'set-variable',target:'count',targetVariableData:'bad',value:1})
  invalid({kind:'set-variable',target:'count',targetVariableData:{id:''},value:1})
  invalid({kind:'set-variable',target:'count',targetVariableData:{modeId:3},value:1})
  invalid({kind:'set-variable',target:'count',targetVariableModeId:'missing',value:1})
  invalid({kind:'set-variable',targetVariableSetId:'c',targetVariableModeId:'missing'})
  invalid({kind:'set-variable',targetVariableSetId:'missing',targetVariableModeId:'m'})
  invalid({kind:'set-variable',targetVariableSetId:'c',targetVariableModeId:'m',value:1})
  invalid({kind:'set-variable',expression:lit(1),targetVariableSetId:'c',targetVariableModeId:'m'})
  expect(()=>validateDocument(fixture([{kind:'set-variable',target:'count',value:'wrong'}]).d)).toThrow()
})
test('set-variable accepts valid literal, expression, mode switch and color/string cases',()=>{
  const {d,n,system}=fixture()
  system.variables.timing={name:'timing',collection:'c',kind:'timing',values:{m:100}}
  system.variables.easing={name:'easing',collection:'c',kind:'easing',values:{m:'linear'}}
  const valid:PrototypeAction[]=[
    {kind:'set-variable',target:'count',value:3},
    {kind:'set-variable',target:'ok',value:true},
    {kind:'set-variable',target:'text',value:'hi'},
    {kind:'set-variable',target:'color',value:'#00ff00'},
    {kind:'set-variable',target:'color',expression:lit('#112233')},
    {kind:'set-variable',target:'timing',value:500},
    {kind:'set-variable',target:'easing',value:'ease-out-cubic'},
    {kind:'set-variable',target:'easing',value:'gentle-spring'},
    {kind:'set-variable',target:'easing',value:'custom-spring'},
    {kind:'set-variable',target:'count',expression:{kind:'binary',op:'add',left:{kind:'variable',id:'count'},right:lit(1)}},
    {kind:'set-variable',targetVariable:'count',targetVariableData:{id:'ignored',modeId:'m',future:1},expression:lit(2)},
    {kind:'set-variable',targetVariableSetId:'c',targetVariableModeId:'m'},
    {kind:'set-variable',targetVariableSetKey:'c',targetVariableData:{modeId:'m'}},
    {kind:'set-variable',target:'color',expression:{kind:'ternary',cond:lit(true),thenExpr:lit('#000000'),elseExpr:{kind:'variable',id:'color'}}},
  ]
  for(const action of valid)expect(()=>validateLogicActions(d,[action])).not.toThrow()
  const colorEq:Expr={kind:'binary',op:'eq',left:{kind:'variable',id:'color'},right:lit('#ff0000')}
  expect(()=>validateLogicActions(d,[{kind:'if',expression:colorEq,thenActions:[],elseActions:[]}])).not.toThrow()
  d.prototype={startNode:n.id,interactions:{[n.id]:[{trigger:'click',actions:valid}]}}
  expect(()=>validateDocument(d)).not.toThrow()
})
