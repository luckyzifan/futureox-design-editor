import { expect, test, vi } from 'vitest'
import { resolveTypedPluginParameters } from './parameter-values'
import type { PluginParameter } from './manifest'
const icon: PluginParameter = { name: 'Icon', key: 'icon', type: 'string' }
const size: PluginParameter = { name: 'Size', key: 'size', type: 'string', allowFreeform: true }
const color: PluginParameter = { name: 'Color', key: 'color', type: 'string', optional: true }
const current = () => true
const svg = '<svg/>'
test('resolves in manifest order and keeps identical duplicate suggestions and freeform', async () => {
  const suggest = vi.fn(async (key: string) => ({ suggestions: key === 'icon' ? [{name:'menu',data:svg}] : [{name:'black',data:'black'},{name:'black',data:'black'}], error: null }))
  expect(await resolveTypedPluginParameters([icon,size,color], {icon:'menu',size:'27',color:'black'}, {}, suggest, current)).toEqual({ok:true,values:{icon:svg,size:'27',color:'black'}})
  expect(suggest.mock.calls).toEqual([['icon','menu',{}],['color','black',{icon:svg,size:'27'}]])
})
test('does not guess between different payloads with same label or partial names', async () => {
  const choices={suggestions:[{name:'menu',data:svg},{name:'menu',data:'different'}],error:null}
  for(const query of ['menu','men','no-such-icon']) expect(await resolveTypedPluginParameters([icon],{icon:query},{},async()=>choices,current)).toEqual({ok:false,invalid:icon,choices})
})
test('preserves selected null, absent optional, explicit false, and arbitrary freeform', async () => {
  const suggest=vi.fn();const bool:PluginParameter={name:'Enabled',key:'enabled',type:'boolean'}
  const values={icon:null,size:'25.5',enabled:false} as const
  expect(await resolveTypedPluginParameters([icon,size,color,bool],values,{icon:'None'},suggest,current)).toEqual({ok:true,values})
  expect(suggest).not.toHaveBeenCalled()
})
test('query error refuses to launch even with an exact label', async () => {
  const choices={suggestions:[{name:'menu',data:svg}],error:'No selection'}
  expect(await resolveTypedPluginParameters([icon],{icon:'menu'},{},async()=>choices,current)).toEqual({ok:false,invalid:icon,choices})
})
test('cancel while awaiting does not resolve or query the next field', async () => {
  let active=true;const suggest=vi.fn(async()=>{active=false;return {suggestions:[{name:'menu',data:svg}],error:null}})
  expect(await resolveTypedPluginParameters([icon,color],{icon:'menu',color:'black'},{},suggest,()=>active)).toBeNull()
  expect(suggest).toHaveBeenCalledTimes(1)
})
