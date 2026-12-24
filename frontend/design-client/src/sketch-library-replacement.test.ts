import { parseDocumentJson } from './document-compact-json'
import { expect, test } from 'vitest'
import { localLibraries, libraryA, libraryB, remoteId } from '../scripts/parity-library-fixture'
import { variantId as id } from '../scripts/ghent-variant-fixture'
import { emptySystem, installLibrary,prepareSketchLibrary } from './design-system'
import { insertInstance, stampKeys } from './components'
import { Editor } from './engine'
import { export_sketch_json,forma_decode_json,forma_encode_json,import_sketch_json,import_sketch_library_json } from './generated/design-kernel/design_kernel'
import { interfacePreference } from './interface-preference'
import { blank, node, paint, uid, validateDocument } from './model'
import { defaultSketchFade, writeSharedStyleFade } from './sketch-shared-fade'
import { previewLibraryResources, previewLibrarySwaps,replaceLibraryInstances } from './sketch-library-replacement'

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

test('nested swapComponent replacements apply deepest-first and remap nested keys to the destination library', () => {
  const build = (id: string, name: string, childKey: string) => {
    const doc = blank(name)
    doc.id = id
    doc.schemaVersion = 4
    const make = (componentName: string, childName: string, key: string) => {
      const master = node('frame', 0, 0, 80, 40)
      master.name = componentName
      master.component = { variants: {}, properties: {} }
      const part = node('rectangle', 0, 0, 80, 40)
      part.name = childName
      part.componentKey = key
      master.children = [part.id]
      doc.nodes[master.id] = master
      doc.nodes[part.id] = part
      doc.pages[0].children.push(master.id)
      stampKeys(doc, master.id)
      return master
    }
    const outer = make('Outer', 'Leaf', 'leaf')
    const inner = make('Inner', 'Part', childKey)
    const icon = make('Icon', 'Glyph', 'glyph')
    return { doc, outer, inner, icon }
  }
  const libAId = uid(), libBId = uid()
  const a = build(libAId, 'Lib A', 'oldChild'), b = build(libBId, 'Lib B', 'newChild')
  const consumer = blank('Nested swaps')
  consumer.schemaVersion = 4
  installLibrary(consumer, { format: 'forma-library', id: libAId, name: 'Lib A', version: 1, digest: 'a1', document: a.doc })
  installLibrary(consumer, { format: 'forma-library', id: libBId, name: 'Lib B', version: 1, digest: 'b1', document: b.doc })
  const mapA = consumer.designSystem!.libraries[libAId].nodeMap
  const mapB = consumer.designSystem!.libraries[libBId].nodeMap
  const instanceId = insertInstance(consumer, mapA[a.outer.id], consumer.pages[0].id, { x: 10, y: 10 })
  consumer.nodes[instanceId].instance!.overrides = {
    leaf: { swapComponent: mapA[a.inner.id] },
    'leaf/oldChild': { swapComponent: mapA[a.icon.id] },
  }
  const editor = new Editor(consumer)
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  try {
    const base = editor.authoredDocument
    validateDocument(base)
    const rows = previewLibraryResources(base, libAId, libBId, 'all')
    expect(rows.every(row => row.to && !row.problem)).toBe(true)
    expect(rows.some(row => row.overrideKey === 'leaf')).toBe(true)
    expect(rows.some(row => row.overrideKey === 'leaf/oldChild')).toBe(true)
    // Deliberately pass the outer swap before the deepest swap; commit order restores deepest-first.
    const orderedInput = [
      ...rows.filter(row => row.overrideKey === 'leaf'),
      ...rows.filter(row => row.overrideKey === 'leaf/oldChild'),
      ...rows.filter(row => row.overrideKey === undefined),
    ]
    expect(replaceLibraryInstances(editor, base, libAId, libBId, orderedInput)).toBe(true)
    const instance = editor.authoredDocument.nodes[instanceId].instance!
    expect(instance.componentId).toBe(mapB[b.outer.id])
    expect(instance.overrides.leaf.swapComponent).toBe(mapB[b.inner.id])
    expect(instance.overrides['leaf/newChild'].swapComponent).toBe(mapB[b.icon.id])
    expect(instance.overrides['leaf/oldChild']).toBeUndefined()
    editor.undo()
    expect(editor.authoredDocument).toEqual(base)
    editor.redo()
    expect(editor.authoredDocument.nodes[instanceId].instance!.overrides['leaf/newChild'].swapComponent).toBe(mapB[b.icon.id])
  } finally {
    editor.dispose()
    interfacePreference.reset()
  }
})

test('library resource replacement applies the destination shared Sketch fade to linked layers', () => {
  const build = (id: string, name: string) => {
    const doc = blank(name)
    doc.id = id
    doc.schemaVersion = 4
    doc.designSystem = emptySystem()
    doc.designSystem.styles.surface = { name: 'Surface', kind: 'paint', value: [paint('#112233')], strokes: [] }
    const comp = node('frame', 0, 0, 80, 40)
    comp.name = 'Card'
    comp.component = { variants: {}, properties: {} }
    doc.nodes[comp.id] = comp
    doc.pages[0].children = [comp.id]
    stampKeys(doc, comp.id)
    return doc
  }
  const libAId = uid(), libBId = uid()
  const consumer = blank('Fade replacement')
  consumer.schemaVersion = 38
  installLibrary(consumer, { format: 'forma-library', id: libAId, name: 'A', version: 1, digest: 'a1', document: build(libAId, 'A') })
  installLibrary(consumer, { format: 'forma-library', id: libBId, name: 'B', version: 1, digest: 'b1', document: build(libBId, 'B') })
  const layer = node('rectangle', 0, 50, 80, 40)
  layer.styleRefs = { fills: `${libAId}/surface` }
  consumer.nodes[layer.id] = layer
  consumer.pages[0].children.push(layer.id)
  const fade = { ...defaultSketchFade(), radial: true }
  writeSharedStyleFade(consumer, `${libBId}/surface`, fade)
  const editor = new Editor(consumer)
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  try {
    const base = editor.authoredDocument
    const rows = previewLibraryResources(base, libAId, libBId, 'layer')
    expect(rows).toHaveLength(1)
    expect(rows[0].to).toBe(`${libBId}/surface`)
    expect(replaceLibraryInstances(editor, base, libAId, libBId, rows)).toBe(true)
    expect(editor.authoredDocument.nodes[layer.id].styleRefs!.fills).toBe(`${libBId}/surface`)
    expect(editor.authoredDocument.nodes[layer.id].sketchFade).toEqual(fade)
  } finally {
    editor.dispose()
    interfacePreference.reset()
  }
})
