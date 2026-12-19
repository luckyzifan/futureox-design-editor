import { expect, it } from 'vitest'
import { Editor } from '../../engine'
import { decodeDocumentBinary, encodeDocumentBinary } from '../../kernel/binfmt'
import { blank, type DesignDocument } from '../../model'
import { openPlugin } from './index'
import { buildSketchPluginBundle } from './sketch-plugin'

function bundle(code: string, suffix: string) {
  return buildSketchPluginBundle({
    name: 'Sketch Frame compatibility', identifier: 'local.qa.sketch.frame.' + suffix,
    commands: [{ identifier: 'run', name: 'Run', script: 'probe.js', handler: 'onRun' }],
  }, new Map([['probe.js', `const sketch = require('sketch'); function onRun() { ${code} }`]]))
}

async function run(editor: Editor, code: string, suffix: string) {
  const result = await openPlugin(editor, bundle(code, suffix))
  try { return result.logs.map(log => JSON.parse(log)) }
  finally { result.close() }
}

it.each([false, true])('creates a native fixed-size Sketch Frame (clip=%s)', async (clip) => {
  const editor = new Editor(blank('Sketch frame constructor'))
  try {
    const before = encodeDocumentBinary(editor.authoredDocument)
    const created = await run(editor, `
      const dom = require('sketch/dom')
      const page = sketch.getSelectedDocument().selectedPage
      const frame = new dom.Group.Frame({name:'Outer', parent:page, frame:new dom.Rectangle(20,30,60,40), clipsContents:${clip}})
      const nested = new dom.Group.Frame({name:'Nested', parent:frame, frame:new dom.Rectangle(50,30,24,24)})
      const group = new dom.Group({name:'Regular Group',parent:page})
      frame.clipsContents = ${!clip}
      const flipped = frame.clipsContents
      frame.clipsContents = ${clip}
      console.log(JSON.stringify([frame.isFrame,nested.isFrame,group.isFrame,flipped,frame.clipsContents,
        frame.layers.map(x=>x.name),page.canvasLevelFrames.map(x=>x.name)]))
    `, 'create')
    expect(created).toEqual([[true, true, false, !clip, clip, ['Nested'], ['Outer']]])
    const doc = editor.authoredDocument
    const outer = doc.nodes[doc.pages[0].children[0]]
    const nested = doc.nodes[outer.children[0]]
    expect(outer).toMatchObject({kind:'frame', width:60, height:40, clip, fills:[]})
    expect(nested).toMatchObject({kind:'frame', width:24, height:24, clip:false, fills:[]})
    expect(outer.transform.slice(4,6)).toEqual([20,30])
    expect(nested.transform.slice(4,6)).toEqual([50,30])
    const saved = encodeDocumentBinary(doc)
    const reopened = new Editor(decodeDocumentBinary(saved) as DesignDocument)
    try {
      const read = await run(reopened, `
        const page = sketch.getSelectedDocument().selectedPage
        const frame = page.layers[0]
        const child = frame.layers[0]
        console.log(JSON.stringify([frame.isFrame,frame.clipsContents,child.isFrame,child.frame.x,
          sketch.find('Frame',frame).map(x=>x.name)]))
      `, 'read')
      expect(read).toEqual([[true, clip, true, 50, ['Nested']]])
      expect(encodeDocumentBinary(reopened.authoredDocument)).toEqual(saved)
      expect(reopened.canUndo).toBe(false)
    } finally { reopened.dispose() }
    editor.undo()
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(before)
    expect(editor.canUndo).toBe(false)
  } finally { editor.dispose() }
})
