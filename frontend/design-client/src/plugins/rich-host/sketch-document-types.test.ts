import { afterEach, expect, it } from 'vitest'
import { Editor } from '../../engine'
import { blank, node } from '../../model'
import { buildSketchPluginBundle, openPlugin } from './index'

const editors: Editor[]=[]
afterEach(()=>{ for(const ed of editors.splice(0)) ed.dispose() })

it('keeps the Sketch command context Document and its selected layers through fromNative', async()=>{
  const doc=blank('Sketch command context'), text=node('text',15,25,90,55), box=node('rectangle',4,4,40,40)
  text.text='Sketch\n中文'
  doc.nodes[text.id]=text;doc.nodes[box.id]=box;doc.pages[0].children=[text.id,box.id]
  const ed=new Editor(doc);editors.push(ed);ed.select([text.id,box.id])
  const data:unknown[]=[]
  const bundle=buildSketchPluginBundle({identifier:'qa.sketch.context-types',commands:[{identifier:'run',name:'Run',script:'code.js'}]},new Map([['code.js',`
    const sketch=require('sketch'), dom=require('sketch/dom')
    function onRun(context) {
      const doc=sketch.fromNative(context.document)
      const result=[]
      doc.selectedLayers.forEach(layer=>result.push({
        id: layer.id,
        type:layer.type,
        isText:layer.type===sketch.Types.Text,
        wrappedAgain:dom.fromNative(layer).id,
      }))
      figma.ui.postMessage({sameContext:doc===context.document,type:doc.type,documentType:dom.Types.Document,
        sameTypes:sketch.Types===dom.Types, page:dom.fromNative(doc.selectedPage).type,result})
    }
  `]]))
  const before=ed.authoredDocument
  const p=await openPlugin(ed,bundle,{onPostMessage:x=>data.push(x)})
  p.close()
  expect(data).toEqual([{sameContext:true,type:'Document',documentType:'Document',sameTypes:true,page:'Page',
    result:[{id:text.id,type:'Text',isText:true,wrappedAgain:text.id},
      {id:box.id,type:'ShapePath',isText:false,wrappedAgain:box.id}]}])
  expect(ed.authoredDocument).toEqual(before)
  expect(ed.state.selection).toEqual([text.id,box.id])
})
