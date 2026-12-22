import { expect, it } from 'vitest'
import { Editor } from '../../engine'
import { blank, node } from '../../model'
import { encodeDocumentBinary } from '../../kernel/binfmt'
import { buildSketchPluginBundle, openPlugin } from './index'

const bundle = buildSketchPluginBundle({
  identifier: 'qa.selection.context', name: 'Selection action probe',
  commands: [
    {script:'a.js', handlers:{actions:{'SelectionChanged.finish':'selectionChanged'}}},
    {identifier:'manual', name:'Manual', script:'a.js', handler:'manual'},
  ],
}, new Map([['a.js', `
  const sketch = require('sketch/dom')
  exports.manual = function () {
    const selected = sketch.getSelectedDocument().selectedLayers.layers
    figma.ui.postMessage(selected.map(layer => typeof layer.objectID))
  }
  exports.selectionChanged = function (context) {
    const pair = layer => [layer.id, layer.objectID(), Object.getOwnPropertyDescriptor(layer,'objectID').writable]
    figma.ui.postMessage({
      old: context.actionContext.oldSelection.map(pair),
      next: context.actionContext.newSelection.map(pair),
    })
  }
`]]))

it.each([false,true])('legacy selection action exposes real immutable object IDs only in the action (%s overlapping)', async overlap => {
  const d = blank('Local selection')
  const a = node('rectangle',0,0,20,20), b = node('ellipse',40,0,20,20)
  d.nodes = {[a.id]:a,[b.id]:b}; d.pages[0].children = [a.id,b.id]
  const e = new Editor(d), next = overlap ? [a.id,b.id] : [b.id]
  e.select(next)
  try {
    const before = encodeDocumentBinary(e.authoredDocument), observed: unknown[] = []
    let run = await openPlugin(e,bundle,{
      sketchSelection:{documentId:e.authoredDocument.id,generation:e.sessionGeneration,pageId:e.state.page,oldIds:[a.id]},
      onPostMessage:m=>observed.push(m),
    })
    run.close()
    expect(observed).toEqual([{old:[[a.id,a.id,false]],next:next.map(id=>[id,id,false])}])
    observed.length=0
    run=await openPlugin(e,bundle,{command:'manual',onPostMessage:m=>observed.push(m)})
    run.close()
    expect(observed).toEqual([next.map(()=> 'undefined')])
    expect(e.state.selection).toEqual(next)
    expect(encodeDocumentBinary(e.authoredDocument)).toEqual(before)
  } finally { e.dispose() }
})
