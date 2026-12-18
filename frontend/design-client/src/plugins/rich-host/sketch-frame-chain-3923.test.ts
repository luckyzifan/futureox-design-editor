import { expect, it } from 'vitest'
import { Editor } from '../../engine'
import { blank, node } from '../../model'
import { openPlugin } from './index'
import { buildSketchPluginBundle } from './sketch-plugin'

const cases = [
  {id:'stable-layer-frame', action:'same = frame === layer.frame && frame.offset(1,2) === layer.frame',
    want:[11,22,30,40], writes:true, same:true},
  {id:'live-offset-first', action:'same = frame.offset(5,-4).scale(2,0.5) === frame', want:[15,16,60,20], writes:true, same:true},
  {id:'live-scale-first', action:'same = frame.scale(2).offset(-3,8) === frame', want:[7,28,60,80], writes:true, same:true},
  {id:'live-separate-control', action:'frame.offset(5,-4); frame.scale(2,0.5)', want:[15,16,60,20], writes:true, same:null},
  {id:'live-exact-identity-default', action:'const moved=frame.offset(2,3); const scaled=frame.scale(0.5); same=(moved===frame && scaled===frame)',
    want:[12,23,15,20], writes:true, same:true},
  {id:'missing-offset-required', action:'frame.offset()', want:[10,20,30,40], writes:false, same:null, rejects:true},
  {id:'missing-scale-required', action:'frame.scale()', want:[10,20,30,40], writes:false, same:null, rejects:true},
  {id:'plain-control', action:'frame = new sketch.Rectangle(10,20,30,40); same = frame.offset(5,-4).scale(2,0.5) === frame',
   want:[15,16,60,20], writes:false, same:true},
  {id:'frame-assignment-control', action:'layer.frame = new sketch.Rectangle(10,20,30,40).offset(5,-4).scale(2,0.5); frame=layer.frame',
   want:[15,16,60,20], writes:true, same:null},
]
it.each(cases)('$id: Rectangle frame contract at real Sketch plugin entry', async row => {
  const doc=blank('Sketch nested layer frame')
  const parent=node('frame',80,90,190,170), shape=node('rectangle',10,20,30,40)
  shape.name='Nested shape'
  parent.children=[shape.id]; doc.pages[0].children=[parent.id]
  doc.nodes[parent.id]=parent; doc.nodes[shape.id]=shape
  const editor=new Editor(doc), before=editor.authoredDocument
  try {
    const session=await openPlugin(editor,buildSketchPluginBundle(
      {name:'Sketch frame chain test',identifier:'qa.sketch.frame.chain',commands:[{identifier:'run',name:'Run',script:'command.js',handler:'onRun'}]},
      new Map([['command.js',`
        const sketch=require('sketch/dom')
        function onRun(){
          'use strict'
          const layer=sketch.getSelectedDocument().getLayerWithID(${JSON.stringify(shape.id)})
          let frame=layer.frame, error=null, same=null
          const read=r=>[r.x,r.y,r.width,r.height]
          const base=read(frame)
          try { ${row.action} } catch(e) { error=e.name }
          console.log(JSON.stringify({base,frame:read(frame),fresh:read(layer.frame),same,error}))
        }
      `]])))
    try {
      const observed=JSON.parse(session.logs[0])
      const packed=editor.authoredDocument.nodes[shape.id], container=editor.authoredDocument.nodes[parent.id]
      const stored=[packed.transform[4],packed.transform[5],packed.width,packed.height]
      const parentUnchanged=JSON.stringify(container)===JSON.stringify(before.nodes[parent.id])
      const undo=row.writes
        ? editor.undo()?.status==='committed' && !editor.canUndo &&
          JSON.stringify(editor.authoredDocument)===JSON.stringify(before)
        : !editor.canUndo && editor.authoredDocument===before
      console.log('SKETCH_FRAME_CHAIN '+JSON.stringify({id:row.id,...observed,stored,parentUnchanged,undo}))
      expect(observed.base).toEqual([10,20,30,40])
      expect(parentUnchanged).toBe(true)
      expect(undo).toBe(true)
      if(row.rejects) expect(observed.error).toBe('Error')
      else expect(observed.error).toBeNull()
      expect(observed.frame).toEqual(row.want)
      expect(observed.same).toBe(row.same)
      expect(observed.fresh).toEqual(row.writes?row.want:[10,20,30,40])
      expect(stored).toEqual(row.writes?row.want:[10,20,30,40])
    } finally { session.close() }
  } finally { editor.dispose() }
})
