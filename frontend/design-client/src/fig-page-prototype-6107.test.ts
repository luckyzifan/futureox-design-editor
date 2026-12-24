import { expect, test } from 'vitest'
import { blank, node, uid, validateDocument } from './model'
import { createClip } from './animation'
import { export_fig_report_json, export_fig_relaxed_report_json } from './generated/design-kernel/design_kernel'
import { importFig } from './import-fig'
function fixture(mode:'navigation'|'animation'|'same-page'){
  const d=blank();d.schemaVersion=43
  const a=node('frame',0,0,100,100),b=node('frame',160,0,100,100),c=node('frame',0,0,100,100)
  a.name='selected source';b.name='selected destination';c.name='unselected destination'
  d.nodes={[a.id]:a,[b.id]:b,[c.id]:c};d.pages[0].children=[a.id,b.id]
  const other={id:uid(),name:'Outside',background:'#ffffff',children:[c.id]};d.pages.push(other)
  const clip=createClip(d,other.id,[c.id]);d.animations=[clip]
  d.prototype={interactions:{[a.id]:[{trigger:'click',actions:[
    {kind:'navigate',target:b.id},
    ...(mode==='navigation'?[{kind:'navigate' as const,target:c.id}]:mode==='animation'?[{kind:'play-animation' as const,clipId:clip.id}]:[]),
  ]}]}}
  validateDocument(d)
  return d
}
test.each(['navigation','animation','same-page'] as const)('strict selected FIG export %s contract',mode=>{
  const d=fixture(mode)
  if(mode==='same-page'){
    const [bytes]=export_fig_report_json(JSON.stringify(d),d.pages[0].id)
    expect(importFig(bytes).document.pages).toHaveLength(1)
  }else expect(()=>export_fig_report_json(JSON.stringify(d),d.pages[0].id)).toThrow(/outside its scope/)
})
test.each(['navigation','animation'] as const)('explicit compatibility selected FIG export should warn and retain local navigation: %s',mode=>{
  const d=fixture(mode), before=JSON.stringify(d)
  const [bytes,,notes,discarded]=export_fig_relaxed_report_json(before,d.pages[0].id)
  const reopen=validateDocument(importFig(bytes).document)
  expect(reopen.pages).toHaveLength(1)
  expect(Object.values(reopen.nodes).some(n=>n.name==='unselected destination')).toBe(false)
  const a=Object.values(reopen.nodes).find(n=>n.name==='selected source')!,b=Object.values(reopen.nodes).find(n=>n.name==='selected destination')!
  expect(reopen.prototype?.interactions[a.id][0].actions).toEqual([expect.objectContaining({kind:'navigate',target:b.id})])
  expect(discarded).toContain("discarded-prototype-action-outside-page")
  expect(JSON.stringify(d)).toBe(before)
})

test('explicit compatibility preserves an if branch, drops cross-page-only action without promoting else',()=>{
  const d=fixture('same-page')
  const [a,b]=d.pages[0].children,c=d.pages[1].children[0]
  d.prototype!.interactions[a]=[{trigger:'click',actions:[{
    kind:'if',expression:{kind:'literal',value:true},
    thenActions:[{kind:'navigate',target:c}],
    elseActions:[{kind:'navigate',target:b}],
  }]}]
  validateDocument(d)
  expect(()=>export_fig_report_json(JSON.stringify(d),d.pages[0].id)).toThrow(/outside its scope/)
  const [bytes,,,discarded]=export_fig_relaxed_report_json(JSON.stringify(d),d.pages[0].id)
  const reopen=validateDocument(importFig(bytes).document)
  const n=Object.values(reopen.nodes).find(x=>x.name==='selected source')!,dst=Object.values(reopen.nodes).find(x=>x.name==='selected destination')!
  expect(discarded).toContain('discarded-prototype-action-outside-page')
  const action=reopen.prototype?.interactions[n.id][0].actions[0]
  expect(action?.kind).toBe('if');expect(action?.thenActions).toEqual([])
  expect(action?.elseActions).toEqual([expect.objectContaining({kind:'navigate',target:dst.id})])
})

test('compatibility removes cross-page-only interaction and retains same-page action on another source',()=>{
  const d=fixture('same-page')
  const [a,b]=d.pages[0].children,c=d.pages[1].children[0]
  d.prototype!.interactions[a]=[{trigger:'click',actions:[{kind:'navigate',target:c}]}]
  d.prototype!.interactions[b]=[{trigger:'click',actions:[{kind:'navigate',target:a}]}]
  validateDocument(d)
  const [bytes,,,discarded]=export_fig_relaxed_report_json(JSON.stringify(d),d.pages[0].id)
  const reopen=validateDocument(importFig(bytes).document)
  const src=Object.values(reopen.nodes).find(x=>x.name==='selected source')!,dst=Object.values(reopen.nodes).find(x=>x.name==='selected destination')!
  expect(discarded).toContain('discarded-prototype-action-outside-page')
  expect(reopen.prototype?.interactions[src.id]?.length??0).toBe(0)
  expect(reopen.prototype?.interactions[dst.id][0].actions).toEqual([expect.objectContaining({kind:'navigate',target:src.id})])
})
