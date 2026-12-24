import { parseDocumentJson } from './document-compact-json'
import { expect, test, afterEach } from 'vitest'
import { replacementFixture } from '../scripts/ghent-replacement-fixture'
import { variantId as id } from '../scripts/ghent-variant-fixture'
import { export_sketch_json, import_sketch_json } from './generated/design-kernel/design_kernel'
import { Editor } from './engine'
import { validateDocument } from './model'
import { interfacePreference } from './interface-preference'
import { defaultSketchFade, writeSharedStyleFade } from './sketch-shared-fade'
import { canReplaceSketchSelection, replacementSelection, replaceSketchSelection } from './sketch-replace-selection'

function setup() {
  interfacePreference.set({uiMode:'sketch'})
  const doc=validateDocument(parseDocumentJson(import_sketch_json(replacementFixture())).document)
  const editor=new Editor(doc)
  editor.select([id(42)])
  return editor
}
afterEach(()=>interfacePreference.reset())

test('replacing an ordinary layer with a component keeps its bounds, identity, parent and order',()=>{
  const editor=setup()
  const initial=editor.authoredDocument
  try {
    const target=replacementSelection(editor,'component')!
    expect(replaceSketchSelection(editor,target,id(4))).toBeUndefined()
    const doc=editor.state.doc
    expect(doc.nodes[id(40)].children).toEqual([id(41),id(42),id(43)])
    expect(doc.nodes[id(42)]).toMatchObject({width:96,height:54,instance:{componentId:id(4)},transform:[1,0,0,1,32,8]})
    expect(doc.nodes[id(42)].exportSettings).toEqual(initial.nodes[id(42)].exportSettings)
    expect(editor.state.selection).toEqual([id(42)])
    const imported = parseDocumentJson(import_sketch_json(export_sketch_json(JSON.stringify(editor.authoredDocument)))).document
    expect(imported.nodes[id(42)]).toMatchObject({width:96,height:54,instance:{componentId:id(4)}})
    editor.undo()
    expect(editor.authoredDocument).toEqual(initial)
    editor.redo()
    expect(editor.state.doc.nodes[id(42)].instance).toBeTruthy()
    editor.switchVariant(id(42),'State','On')
    expect(editor.state.doc.nodes[id(42)]).toMatchObject({width:96,height:54,instance:{componentId:id(5)}})
  } finally {editor.dispose()}
})

test('multi-layer replacement links the shared style and refuses stale, locked and Figma targets',()=>{
  const editor=setup()
  try {
    const stale=replacementSelection(editor,'paint')!
    editor.select([id(42),id(43)])
    expect(replaceSketchSelection(editor,stale,id(50))).toBeDefined()
    const selected=replacementSelection(editor,'paint')!
    expect(replaceSketchSelection(editor,selected,id(50))).toBeUndefined()
    for(const n of [42,43]) {
      expect(editor.authoredDocument.nodes[id(n)].styleRefs!.fills).toBe(id(50))
      expect(editor.state.doc.nodes[id(n)].fills[0].color).toBe('#00ffff')
    }
    editor.undo()
    for(const n of [42,43]) expect(editor.state.doc.nodes[id(n)].styleRefs?.fills).toBeUndefined()
    interfacePreference.set({uiMode:'figma'})
    expect(canReplaceSketchSelection(editor,'paint')).toBe(false)
    interfacePreference.set({uiMode:'sketch'})
    editor.change('lock parent',doc=>{doc.nodes[id(40)].locked=true})
    expect(canReplaceSketchSelection(editor,'component')).toBe(false)
  } finally {editor.dispose()}
})

test('replacing a layer style syncs the shared style Sketch fade and undoes atomically',()=>{
  const editor=setup()
  try {
    const fade={...defaultSketchFade(),radial:true,from:[0.2,0.1] as [number,number],to:[0.8,0.9] as [number,number]}
    editor.change('fade',doc=>{writeSharedStyleFade(doc,id(50),fade)})
    editor.select([id(42),id(43)])
    const target=replacementSelection(editor,'paint')!
    const before=structuredClone(editor.authoredDocument)
    expect(replaceSketchSelection(editor,target,id(50))).toBeUndefined()
    for(const n of [42,43]) {
      expect(editor.authoredDocument.nodes[id(n)].styleRefs!.fills).toBe(id(50))
      expect(editor.authoredDocument.nodes[id(n)].sketchFade).toEqual(fade)
    }
    editor.undo()
    expect(editor.authoredDocument).toEqual(before)
  } finally {editor.dispose()}
})
