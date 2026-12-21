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

it('keeps legacy children() recursive and ordered without changing shallow layers() or FD', async () => {
  const doc = blank('Legacy descendants')
  const frame = node('frame', 0, 0, 300, 300), middle = node('group', 0, 0, 160, 140)
  const deep = node('group', 0, 0, 70, 50), leaf = node('rectangle', 4, 5, 10, 12)
  const adjacent = node('ellipse', 75, 5, 12, 14), sibling = node('rectangle', 195, 12, 45, 46)
  for (const layer of [frame, middle, deep, leaf, adjacent, sibling]) doc.nodes[layer.id] = layer
  doc.pages[0].children = [frame.id]
  frame.children = [middle.id, sibling.id]
  middle.children = [deep.id, adjacent.id]
  deep.children = [leaf.id]
  const ed = new Editor(doc)
  editors.push(ed)
  ed.select([frame.id])
  const before = ed.authoredDocument
  const data: unknown[] = []
  const bundle = buildSketchPluginBundle(
    {identifier:'qa.sketch.legacy.descendants',commands:[{identifier:'read',name:'Read',script:'code.js'}]},
    new Map([['code.js', `
      function onRun(context) {
        const root = context.selection[0], shallow = root.layers(), all = root.children()
        figma.ui.postMessage({
          directIds: shallow.map(x => x.objectID()),
          allIds: all.map(x => x.objectID()),
          count: all.count(),
          selectedChild: all.objectAtIndex(0) === shallow[0],
          leafCount: all.objectAtIndex(2).children().count(),
          reread: root.children().map(x => x.objectID()),
        })
      }
    `]]),
  )
  const controller = await openPlugin(ed, bundle, {onPostMessage:x=>data.push(x)})
  controller.close()
  const ordered = [middle.id, deep.id, leaf.id, adjacent.id, sibling.id]
  expect(data).toEqual([{directIds:[middle.id,sibling.id],allIds:ordered,count:5,selectedChild:true,leafCount:0,reread:ordered}])
  expect(ed.authoredDocument).toBe(before)
  expect(ed.state.selection).toEqual([frame.id])
  expect(ed.canUndo).toBe(false)
})
