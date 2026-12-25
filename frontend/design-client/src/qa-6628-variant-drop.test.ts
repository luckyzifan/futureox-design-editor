import { expect,test,afterEach } from 'vitest'
import { Editor } from './engine'
import { blank,node } from './model'
import { canReparentRoots,layerDropPlan } from './layer-drop'
import { allParents,worldMatrix } from './geometry'
import { stampKeys } from './components'
import { interfacePreference } from './interface-preference'

afterEach(()=>interfacePreference.reset())

function fixture(kind:'frame'|'section') {
  interfacePreference.set({uiMode:kind==='frame'?'figma':'sketch'})
  const doc=blank('Variants'),set=node(kind,40,40,280,200)
  set.componentSet=true
  const variants=['Default','Hover','Press','Empty'].map((state,index)=>{
    const n=node('frame',index*110+10,20,90,60)
    n.name='State='+state;n.component={variants:{State:state},properties:{}}
    doc.nodes[n.id]=n
    if(index!==3){
      const icon=node('rectangle',12,12,30,20),text=node('text',46,12,30,20)
      text.text=state
      doc.nodes[icon.id]=icon;doc.nodes[text.id]=text;n.children=[icon.id,text.id]
    }
    return n
  })
  const [a,b,c,empty]=variants
  set.children=[a.id,b.id];doc.nodes[set.id]=set
  const ordinary=node('rectangle',620,10,12,12);doc.nodes[ordinary.id]=ordinary
  doc.pages[0].children=[set.id,c.id,empty.id,ordinary.id]
  for(const n of variants)stampKeys(doc,n.id)
  const editor=new Editor(doc)
  return {editor,set,a,b,c,empty,ordinary}
}
test.each(['frame','section'] as const)('populated %s variant can enter a set and reorder without breaking descendants',kind=>{
  const {editor,set,a,b,c,empty,ordinary}=fixture(kind)
  try{
    const doc=editor.state.doc,page=editor.state.page
    expect(canReparentRoots(doc,set.id,[empty.id])).toBe(true)
    expect(canReparentRoots(doc,set.id,[ordinary.id])).toBe(false)
    const before=editor.state.doc
    const matrices=[c.id,...c.children].map(id=>worldMatrix(before,id))
    expect(canReparentRoots(before,set.id,[c.id])).toBe(true)
    const plan=layerDropPlan(before,page,[c.id],set.id,'inside')!
    expect(plan?.parent).toBe(set.id)
    expect(editor.reparentMany([c.id],plan.parent,plan.before)?.status).toBe('committed')
    expect(allParents(editor.state.doc).get(c.id)).toBe(set.id)
    expect([c.id,...c.children].map(id=>worldMatrix(editor.state.doc,id))).toEqual(matrices)
    expect(editor.state.doc.nodes[c.id].children).toEqual(c.children)
    editor.undo();expect(editor.state.doc).toEqual(before)
    const old=editor.state.doc
    expect(canReparentRoots(old,set.id,[a.id])).toBe(true)
    expect(editor.reparentMany([a.id],set.id)?.status).toBe('committed')
    expect(editor.state.doc.nodes[set.id].children).toEqual([b.id,a.id])
    editor.undo();expect(editor.state.doc).toEqual(old)
  }finally{editor.dispose()}
})

test.each(['frame','section'] as const)('variant member traversal stops at component contents, not at unauthorized plain section (%s)',kind=>{
  const {editor,set,c,ordinary,empty}=fixture(kind)
  try{
    const wrapper=node('section',0,0,240,160),nested=node('section',20,20,180,100)
    wrapper.children=[nested.id];nested.children=[c.id]
    const bad=node('section',300,0,100,100);bad.children=[ordinary.id]
    expect(editor.change('wrap',doc=>{
      for(const x of [wrapper,nested,bad])doc.nodes[x.id]=x
      doc.pages[0].children=doc.pages[0].children.filter(id=>id!==c.id&&id!==ordinary.id)
      doc.pages[0].children.push(wrapper.id,bad.id)
    }).status).toBe('committed')
    const before=editor.state.doc
    expect(canReparentRoots(before,set.id,[bad.id])).toBe(false)
    expect(canReparentRoots(before,set.id,[wrapper.id])).toBe(kind==='section')
    if(kind==='section'){
      const plan=layerDropPlan(before,editor.state.page,[wrapper.id],set.id,'inside')!
      expect(editor.reparentMany([wrapper.id],plan.parent,plan.before)?.status).toBe('committed')
      expect(allParents(editor.state.doc).get(wrapper.id)).toBe(set.id)
      expect(allParents(editor.state.doc).get(c.id)).toBe(nested.id)
      editor.undo();expect(editor.state.doc).toEqual(before)
    }
    expect(canReparentRoots(editor.state.doc,set.id,[empty.id,ordinary.id])).toBe(false)
  }finally{editor.dispose()}
})
test.each(['frame','section'] as const)('duplicate variant axes still fail atomic kernel admission (%s)',kind=>{
  const {editor,set,a,c}=fixture(kind)
  try{
    expect(editor.change('duplicate variant',doc=>{
      doc.nodes[c.id].component!.variants={State:'Default'}
      doc.nodes[c.id].name='State=Default'
    }).status).toBe('committed')
    const before=editor.state.doc
    expect(canReparentRoots(before,set.id,[c.id])).toBe(true)
    expect(editor.reparentMany([c.id],set.id)?.status).toBe('rejected')
    expect(editor.state.doc).toEqual(before)
    expect(editor.state.doc.nodes[set.id].children).toContain(a.id)
  }finally{editor.dispose()}
})
