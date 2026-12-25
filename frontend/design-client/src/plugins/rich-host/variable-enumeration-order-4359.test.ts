import {expect,it} from 'vitest'
import {Editor} from '../../engine'
import {blank,type DesignDocument} from '../../model'
import {encodeDocumentBinary,decodeDocumentBinary} from '../../kernel/binfmt'
import {createPluginSession} from './session'

it('keeps collection and variable enumeration deterministic across FD cold reopen, without changing authored modes or membership',()=>{
 const d=blank('Offline variable enum order');d.schemaVersion=4
 d.designSystem={
  collections:{
   zSame:{name:'Shared',modes:['Night','Day'],defaultMode:'Night'},
   zAscii:{name:'Alpha',modes:['One'],defaultMode:'One'},
   aSame:{name:'Shared',modes:['Default'],defaultMode:'Default',hiddenFromPublishing:true},
   cn:{name:'变量',modes:['Default'],defaultMode:'Default'},
  },
  variables:{
   vZSame:{name:'Same',kind:'number',collection:'zSame',values:{Night:19,Day:21}},
   vZColor:{name:'ZColor',kind:'color',collection:'zSame',values:{Night:'#112233',Day:'#ffffff'}},
   vASame:{name:'Same',kind:'number',collection:'zSame',values:{Night:7,Day:8}},
   alpha:{name:'Alpha',kind:'number',collection:'zSame',values:{Night:4,Day:6}},
   other:{name:'Other',kind:'number',collection:'aSame',values:{Default:1}},
  },activeModes:{},libraries:{},styles:{},
 }
 const authored=encodeDocumentBinary(d)
 const expected={
  collections:[{id:'zAscii'},{id:'aSame'},{id:'zSame'},{id:'cn'}],
  all:[{id:'alpha'},{id:'other'},{id:'vASame'},{id:'vZSame'},{id:'vZColor'}],
  numbers:[{id:'alpha'},{id:'other'},{id:'vASame'},{id:'vZSame'}],
  group:{id:'zSame',name:'Shared',hiddenFromPublishing:false,defaultModeId:'Night',modes:[{modeId:'Night',name:'Night'},{modeId:'Day',name:'Day'}],variableIds:['alpha','vASame','vZSame','vZColor']},
  privateGroup:{id:'aSame',name:'Shared',hiddenFromPublishing:true,defaultModeId:'Default',modes:[{modeId:'Default',name:'Default'}],variableIds:['other']},
 }
 for(const doc of [d,decodeDocumentBinary(authored) as DesignDocument]){
  const e=new Editor(doc)
  try{
   const before=encodeDocumentBinary(e.authoredDocument)
   const p=createPluginSession(e,{name:'Order QA',pluginId:'qa.variable.enumeration.order',uiHtml:null})
   const observed={
    collections:p.call('collectionList',null),
    all:p.call('variableList',null),
    numbers:p.call('variableList',{type:'FLOAT'}),
    group:p.call('collectionRead',{id:'zSame'}),
    privateGroup:p.call('collectionRead',{id:'aSame'}),
   }
   expect(observed).toEqual(expected)
   expect(e.canUndo).toBe(false)
   expect(encodeDocumentBinary(e.authoredDocument)).toEqual(before)
  }finally{e.dispose()}
 }
})
