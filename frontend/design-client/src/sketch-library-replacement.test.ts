import { parseDocumentJson } from './document-compact-json'
import { expect, test } from 'vitest'
import { localLibraries, libraryA, libraryB, remoteId } from '../scripts/parity-library-fixture'
import { variantId as id } from '../scripts/ghent-variant-fixture'
import { installLibrary,prepareSketchLibrary } from './design-system'
import { Editor } from './engine'
import { export_sketch_json,forma_decode_json,forma_encode_json,import_sketch_json,import_sketch_library_json } from './generated/design-kernel/design_kernel'
import { interfacePreference } from './interface-preference'
import { validateDocument } from './model'
import { previewLibrarySwaps,replaceLibraryInstances } from './sketch-library-replacement'

test('replace only matching installed library instances and keep their overrides across refresh and FD reopen',async()=>{
  const {a,b,update,consumer}=localLibraries()
  const read=(data:Uint8Array)=>validateDocument(parseDocumentJson(import_sketch_json(data)).document)
  const editor=new Editor(read(consumer))
  const install=async(bytes:Uint8Array)=>{
    const library=await prepareSketchLibrary(validateDocument(parseDocumentJson(import_sketch_library_json(bytes)).document),editor.authoredDocument)
    expect(editor.change('Install',doc=>installLibrary(doc,library)).status).toBe('committed')
  }
  interfacePreference.set({uiMode:'sketch'})
  try {
    await install(a)
    await install(b)
    const base=editor.authoredDocument
    const first=base.designSystem!.libraries[libraryA].nodeMap[id(4)]
    const target=base.designSystem!.libraries[libraryB].nodeMap[remoteId(4)]
    expect(first).toBe(id(4))
    expect(target).not.toBe(remoteId(4))
    const rows=previewLibrarySwaps(base,libraryA,libraryB)
    expect(rows.map(row=>row.to??row.problem)).toEqual([target,target,'ambiguous','missing'])
    expect(replaceLibraryInstances(editor,base,libraryA,libraryB,rows)).toBe(false)
    expect(replaceLibraryInstances(editor,base,libraryA,libraryB,[rows[0],rows[0]])).toBe(false)
    const selected=[id(8)]
    editor.select(selected)
    const preview=previewLibrarySwaps(base,libraryA,libraryB,selected)
    expect(preview).toEqual([rows[0]])
    interfacePreference.set({uiMode:'figma'})
    expect(replaceLibraryInstances(editor,base,libraryA,libraryB,preview,selected)).toBe(false)
    interfacePreference.set({uiMode:'sketch'})
    expect(replaceLibraryInstances(editor,base,libraryA,libraryB,preview,selected)).toBe(true)
    const instance=editor.authoredDocument.nodes[id(8)].instance!
    expect(instance.componentId).toBe(target)
    expect(instance.overrides).toEqual({[remoteId(61)]:{text:'Ada'},[remoteId(70)]:{visible:false}})
    expect(editor.authoredDocument.nodes[id(208)].instance!.componentId).toBe(first)
    expect(replaceLibraryInstances(editor,base,libraryA,libraryB,[rows[1]])).toBe(false)
    editor.undo()
    expect(editor.authoredDocument).toEqual(base)
    editor.redo()
    await install(update)
    const doc=parseDocumentJson(forma_decode_json(forma_encode_json(JSON.stringify(editor.authoredDocument))))
    expect(doc.designSystem.libraries[libraryB].version).toBe(2)
    expect(doc.nodes[id(8)].instance).toEqual(instance)
    expect(doc.nodes[id(8)].fills[0].color).toBe('#00ffff')
    const sketch=read(export_sketch_json(JSON.stringify(doc)))
    expect(sketch.nodes[id(8)].instance?.componentId).toBe(target)
    const linked=new Editor(sketch)
    try {
      const library=await prepareSketchLibrary(validateDocument(parseDocumentJson(import_sketch_library_json(b)).document),linked.authoredDocument)
      expect(linked.change('Reattach B',doc=>installLibrary(doc,library)).status).toBe('committed')
      const attached=linked.authoredDocument
      expect(attached.designSystem!.libraries[libraryB].nodeMap[remoteId(4)]).toBe(target)
      expect(attached.nodes[id(8)].instance!.overrides).toEqual(instance.overrides)
      expect(attached.nodes[id(8)].fills[0].color).toBe('#00ff00')
    } finally {linked.dispose()}
  }finally{editor.dispose();interfacePreference.reset()}
})
