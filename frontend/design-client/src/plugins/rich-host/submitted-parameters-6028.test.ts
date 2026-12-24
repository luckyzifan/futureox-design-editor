import { expect,test } from 'vitest'
import { submittedPluginParameters } from './parameter-values'
import type { PluginParameter } from './manifest'
const params: PluginParameter[]=[{name:'Icon',key:'icon',type:'string'},{name:'Size',key:'size',type:'string'},{name:'Color',key:'color',type:'string',optional:true},{name:'Enabled',key:'enabled',type:'boolean',optional:true}]
test('required blank rejects and optional blank is omitted before a panel run',()=>{
  expect(submittedPluginParameters(params,{icon:'menu',size:'',color:'',enabled:false},{})).toEqual({ok:false,missing:'Size'})
  const draft={icon:'menu',size:'24',color:'  ',enabled:false};expect(submittedPluginParameters(params,draft,{})).toEqual({ok:true,values:{icon:'menu',size:'24',enabled:false}})
  expect(draft.color).toBe('  ')
})
test('explicit suggestion payloads and zero/false/null survive submission',()=>{
  const data={icon:{name:'menu',id:0},size:0,color:'',enabled:false}
  expect(submittedPluginParameters(params,data,{icon:'Menu',color:'Empty color'})).toEqual({ok:true,values:data})
  const nullOption={icon:null,size:24,color:'red',enabled:false};expect(submittedPluginParameters(params,nullOption,{icon:'None'})).toEqual({ok:true,values:nullOption})
})
