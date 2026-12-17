import { expect, it } from 'vitest'
import { Editor } from '../../engine'
import { blank, node, uid } from '../../model'
import { openPlugin } from './index'
import { buildSketchPluginBundle } from './sketch-plugin'

const cases = [
  {id:'batch-ordered', action:'sel.layers=[c,b]', want:['C','B']},
  {id:'duplicate-first', action:'sel.layers=[c,b,c,b]', want:['C','B']},
  {id:'assign-empty', action:'sel.layers=[]', want:[]},
  {id:'canonical-layer-types', action:'sel.layers=[hidden,locked]', want:['H','L']},
  {id:'invalid-entry', action:'sel.layers=[b,null]', want:['A'], rejects:true},
  {id:'not-an-array', action:'sel.layers=b', want:['A'], rejects:true},
  {id:'foreign-document-data', action:'sel.layers=[b,otherDocumentLayer]', want:['A'], rejects:true},
  {id:'page-is-not-layer', action:'sel.layers=[b,doc.selectedPage]', want:['A'], rejects:true},
  {id:'inactive-member', action:'sel.layers=[b,d]', want:['A'], rejects:true},
  {id:'invalid-does-not-poison-queued-selection',
    before:'b.selected=true', action:'sel.layers=[c,d]', want:['A','B'], rejects:true},
  {id:'stale-selection-object',
    before:'doc.selectedPage=doc.pages[1]; d.selected=true', action:'sel.layers=[d]', want:['D'], rejects:true, newPage:true},
  {id:'ordinary-layer-selected', action:'a.selected=false; c.selected=true; b.selected=true', want:['C','B']},
  {id:'clear-chain', action:'chain=sel.clear()===sel', want:[]},
  {id:'read-map', action:'void 0', want:['A']},
]
it.each(cases)('$id: Sketch selection preserves adapter and Editor invariants', async row => {
  const doc=blank('Sketch selection local')
  const a=node('rectangle',10,10,30,30), b=node('ellipse',65,10,50,50), c=node('rectangle',130,10,45,25)
  const frame=node('frame',5,5,180,180)
  const d=node('rectangle',15,15,30,30), hidden=node('rectangle',25,25,30,30), locked=node('rectangle',38,16,30,30)
  a.name='A'; b.name='B'; c.name='C'; d.name='D'; hidden.name='H'; locked.name='L'
  hidden.visible=false; locked.locked=true; frame.children=[c.id]
  doc.pages[0].children=[a.id,b.id,frame.id,hidden.id,locked.id]
  doc.pages.push({id:uid(),name:'Second local page',children:[d.id],background:'#ffffff'})
  for(const n of [a,b,frame,c,d,hidden,locked]) doc.nodes[n.id]=n
  const foreign=blank('Other local document')
  const external=node('rectangle',0,0,12,12)
  foreign.nodes[external.id]=external; foreign.pages[0].children=[external.id]
  const editor=new Editor(doc)
  editor.select([a.id])
  const baseline=editor.authoredDocument, version=editor.state.version
  const names=() => editor.state.selection.map(id=>baseline.nodes[id].name)
  const observedChanges:string[][]=[]
  const unsubscribe=editor.subscribe(() => {
    const current=names()
    if (JSON.stringify(current)!==JSON.stringify(observedChanges.at(-1)??['A'])) observedChanges.push(current)
  })
  const ids=JSON.stringify([a,b,c,d,hidden,locked].map(n=>n.id))
  try {
    const session=await openPlugin(editor,buildSketchPluginBundle(
      {name:'Sketch selection test',identifier:'qa.sketch.selection.3898',commands:[{identifier:'run',name:'Run',script:'command.js',handler:'onRun'}]},
      new Map([['command.js',`
        const sketch=require('sketch/dom')
        function onRun() {
          'use strict'
          const doc=sketch.getSelectedDocument()
          const [a,b,c,d,hidden,locked]=${ids}.map(id=>doc.getLayerWithID(id))
          const otherDocumentLayer=${JSON.stringify({id:external.id,name:external.name,type:'ShapePath'})}
          const sel=doc.selectedLayers
          const initial=sel.map(layer=>layer.name)
          let chain=null,error=null
          ${row.before ?? ''}
          try { ${row.action} } catch(e) { error=String(e.message).split(':')[0] }
          const current=doc.selectedLayers
          console.log(JSON.stringify([initial,sel.layers.map(n=>n.name),current.map(n=>n.name),
            current.length,current.isEmpty,error,chain,[a,b,c,d,hidden,locked].map(n=>n.selected)]))
        }
      `]])))
    try {
      const [initial,readSame,readFresh,length,empty,error,chain,flags]=JSON.parse(session.logs[0])
      const actual=names()
      const unchanged=editor.authoredDocument===baseline && editor.state.version===version && !editor.canUndo && !editor.canRedo
      console.log('SKETCH_3898 '+JSON.stringify({id:row.id,initial,readSame,readFresh,length,empty,error,chain,flags,actual,unchanged,observedChanges,flushes:session.flushes}))
      expect(initial).toEqual(['A'])
      expect(unchanged).toBe(true)
      expect(editor.state.page).toBe(doc.pages[row.newPage ? 1 : 0].id)
      if(row.rejects) {
        const expected = row.id==='not-an-array' ? /must be an array/
          : row.id==='inactive-member' || row.id==='invalid-does-not-poison-queued-selection' || row.newPage
            ? /invalid_selection/ : /Selection\.layers requires layers/
        expect(error).toMatch(expected)
      } else expect(error).toBeNull()
      expect(readSame).toEqual(row.newPage ? [] : row.want)
      expect(readFresh).toEqual(row.want)
      expect(actual).toEqual(row.want)
      expect(length).toBe(row.want.length)
      expect(empty).toBe(row.want.length===0)
      expect(flags).toEqual([a,b,c,d,hidden,locked].map(n=>row.want.includes(n.name)))
      expect(observedChanges).toEqual(row.newPage ? [[],row.want] : row.want.join()==='A' ? [] : [row.want])
      if(row.id==='batch-ordered' || row.id==='duplicate-first' || row.id==='assign-empty') expect(session.flushes).toBe(1)
      if(row.id==='inactive-member' || row.id==='invalid-entry') expect(session.flushes).toBe(0)
      if(row.id==='clear-chain') expect(chain).toBe(true)
    } finally { session.close() }
  } finally { unsubscribe(); editor.dispose() }
})
