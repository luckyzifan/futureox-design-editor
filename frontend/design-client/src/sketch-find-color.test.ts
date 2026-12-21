import { afterEach, expect, test } from 'vitest'
import { Editor } from './engine'
import { emptySystem } from './design-system'
import { interfacePreference } from './interface-preference'
import { blank, effect, node, paint, uid } from './model'
import { colorPlan, documentColorChoices, replaceDocumentColors, type FindColorOptions } from './sketch-find-color'
import { inheritLibraryTextSize } from './sketch-library-resources'
import { previewLibraryResources } from './sketch-library-replacement'

afterEach(()=>interfacePreference.reset())

test('document replacement searches across pages and preserves intrinsic stop alpha without rewriting linked resources',()=>{
  interfacePreference.set({uiMode:'sketch'})
  const doc=blank(), a=node('rectangle'), b=node('rectangle')
  a.fills=[{...paint('#ff0000'),opacity:0.4}]
  b.fills=[{...paint('#ffffff'),kind:'linear',stops:[
    {offset:0,color:'color(srgb 1 0 0 / 0.6)'},{offset:1,color:'#000000'}]}]
  doc.pages[0].children=[a.id]
  doc.pages.push({...doc.pages[0],id:uid(),children:[b.id]})
  doc.nodes={[a.id]:a,[b.id]:b}
  const opts:FindColorOptions={find:{color:'#ff0000',opacity:.4},replace:{color:'#0000ff',opacity:1},
    allOpacities:false,preserveOpacity:true}
  expect(colorPlan(doc,opts).changes).toHaveLength(1)
  opts.allOpacities=true
  const ed=new Editor(doc)
  try {
    const original=ed.state.doc
    expect(replaceDocumentColors(ed,original,opts)).toBe(true)
    expect(ed.state.doc.nodes[b.id].fills[0].stops[0].color).toBe('color(srgb 0 0 1 / 0.6)')
    expect(ed.state.doc.nodes[a.id].fills[0].opacity).toBe(0.4)
    expect(replaceDocumentColors(ed,original,opts)).toBe(false)
    ed.undo()
    expect(ed.state.doc).toEqual(original)
    interfacePreference.set({uiMode:'figma'})
    expect(replaceDocumentColors(ed,ed.state.doc,opts)).toBe(false)
  } finally {ed.dispose()}
})

test('replacement requires the same component kind and complete group path and refuses ambiguous names',()=>{
  const doc=blank(), layer=node('rectangle')
  const s=doc.designSystem=emptySystem()
  for(const lib of ['A','B'])s.libraries[lib]={name:lib,componentIds:[],nodeMap:{},digest:'',version:1}
  const style={kind:'paint' as const,name:'Cards/Accent',value:[paint('#dd1133')]}
  s.styles['A/one']=style
  s.styles['B/other']={...style,name:'Icons/Accent'}
  layer.styleRefs={fills:'A/one'}
  doc.nodes[layer.id]=layer
  doc.pages[0].children=[layer.id]
  const row=()=>previewLibraryResources(doc,'A','B','layer')[0]
  expect(row().problem).toBe('missing')
  s.styles['B/unique']=style
  expect(row().to).toBe('B/unique')
  layer.sketchLayerStyleOverridden=true
  expect(row().problem).toBe('incompatible')
  delete layer.sketchLayerStyleOverridden
  s.styles['B/conflict']=style
  expect(row().problem).toBe('ambiguous')
})

test('#4860 duo noise secondary color writes back to the document effect',()=>{
  interfacePreference.set({uiMode:'sketch'})
  const doc=blank(), layer=node('rectangle')
  const noise=effect('noise')
  noise.color='#0000ff'
  noise.opacity=1
  noise.noise={mode:'duotone',density:0.5,noiseSize:[4,4],secondaryColor:'#ff0000'}
  layer.effects=[noise]
  doc.nodes[layer.id]=layer
  doc.pages[0].children=[layer.id]
  const options:FindColorOptions={find:{color:'#ff0000',opacity:1},replace:{color:'#00ff00',opacity:1},allOpacities:false,preserveOpacity:true}
  expect(colorPlan(doc,options).changes).toHaveLength(1)
  const editor=new Editor(doc)
  try {
    expect(replaceDocumentColors(editor,editor.state.doc,options)).toBe(true)
    expect(editor.state.doc.nodes[layer.id].effects[0].noise?.secondaryColor).toBe('#00ff00')
  } finally { editor.dispose() }
})

test('#4860 eight-digit hex alpha is parsed instead of forced opaque',()=>{
  interfacePreference.set({uiMode:'sketch'})
  const doc=blank(), layer=node('rectangle')
  layer.fills=[{...paint('#ff0000'),color:'#ff000080',opacity:1}]
  doc.nodes[layer.id]=layer
  doc.pages[0].children=[layer.id]
  const options:FindColorOptions={find:{color:'#ff000080',opacity:1},replace:{color:'#0000ff',opacity:1},allOpacities:false,preserveOpacity:true}
  const plan=colorPlan(doc,options)
  expect(plan.changes).toHaveLength(1)
  expect(plan.changes[0].next.opacity).toBeCloseTo(128/255,5)
  const editor=new Editor(doc)
  try {
    expect(replaceDocumentColors(editor,editor.state.doc,options)).toBe(true)
    const fill=editor.state.doc.nodes[layer.id].fills[0]
    expect(fill.color).toBe('#0000ff')
    expect(fill.opacity).toBeCloseTo(128/255,5)
  } finally { editor.dispose() }
})

test('#4860 sketch find color ignores unrelated instances, missing nodes and auxiliary pages',()=>{
  interfacePreference.set({uiMode:'sketch'})
  const doc=blank(), normal=node('rectangle'), matching=node('frame'), unrelated=node('frame'), hidden=node('rectangle')
  normal.fills=[paint('#ff0000')]
  matching.fills=[paint('#ff0000')]
  matching.instance={componentId:'component',overrides:{},propertyValues:{}}
  unrelated.fills=[paint('#00ff00')]
  unrelated.instance={componentId:'component',overrides:{},propertyValues:{}}
  hidden.fills=[paint('#123456')]
  doc.nodes[normal.id]=normal; doc.nodes[matching.id]=matching; doc.nodes[unrelated.id]=unrelated; doc.nodes[hidden.id]=hidden
  const auxiliary={id:uid(),name:'Auxiliary',background:'#ffffff',children:[hidden.id]}
  doc.pages.push(auxiliary)
  const sys=emptySystem()
  sys.sketchContainers={sketchAuxiliaryPages:{[auxiliary.id]:auxiliary.name}}
  doc.designSystem=sys
  doc.pages[0].children=[normal.id,matching.id,unrelated.id,'missing-node']
  const options:FindColorOptions={find:{color:'#ff0000',opacity:1},replace:{color:'#0000ff',opacity:1},allOpacities:true,preserveOpacity:true}
  const plan=colorPlan(doc,options)
  expect(plan.changes.map(change=>change.id)).toEqual([normal.id])
  expect(plan.skipped).toBe(1)
  expect(documentColorChoices(doc).some(choice=>choice.color==='#123456')).toBe(false)
})

test('library font size changes keep explicit mixed runs and manual layer overrides',()=>{
  const label=node('text')
  label.fontSize=14
  label.textRuns=[{start:0,end:1,fontSize:14},{start:1,end:2,fontSize:11}]
  inheritLibraryTextSize(label,{fontSize:14},{fontSize:20})
  expect([label.fontSize,...label.textRuns.map(r=>r.fontSize)]).toEqual([20,20,11])
  inheritLibraryTextSize(label,{fontSize:14},{fontSize:36})
  expect(label.fontSize).toBe(20)
})
