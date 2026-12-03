import { afterEach, expect, test } from 'vitest'
import { Editor } from './engine'
import { emptySystem } from './design-system'
import { interfacePreference } from './interface-preference'
import { blank, node, paint, uid } from './model'
import { colorPlan, replaceDocumentColors, type FindColorOptions } from './sketch-find-color'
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

test('library font size changes keep explicit mixed runs and manual layer overrides',()=>{
  const label=node('text')
  label.fontSize=14
  label.textRuns=[{start:0,end:1,fontSize:14},{start:1,end:2,fontSize:11}]
  inheritLibraryTextSize(label,{fontSize:14},{fontSize:20})
  expect([label.fontSize,...label.textRuns.map(r=>r.fontSize)]).toEqual([20,20,11])
  inheritLibraryTextSize(label,{fontSize:14},{fontSize:36})
  expect(label.fontSize).toBe(20)
})
