import { parseDocumentJson } from './document-compact-json'
import {expect,test} from 'vitest'
import {blank,node,type CurveCommand} from './model'
import {resizedNode} from './selection-properties'
import {sourceNodeEdit} from './source-scene-patch'
import { sourceSubtreeEdits } from './source-scene-patch'
import { duplicateGraph } from './duplicate-graph'
import { setSketchNodeBinding } from './sketch-node-bindings'
import { emptySystem } from './design-system'

test('a copied layer carries only its native export bindings in the source edit', () => {
  const before = blank('Source')
  const root = node('group'), bitmap = node('rectangle')
  bitmap.exportSettings = [{ id: 'preset', format: 'png', scale: 0, suffix: '-wide' }]
  const fields = JSON.stringify([{ index: 0, fields: { visibleScaleType: 1, absoluteSize: 96 } }])
  setSketchNodeBinding(before, bitmap, 'sketchExportFormatFields', fields)
  setSketchNodeBinding(before, bitmap, 'sketchTrimTransparentPixels', 'true')
  setSketchNodeBinding(before, bitmap, 'sketchUserDescription', 'Source-only note')
  before.nodes[root.id] = root
  before.nodes[bitmap.id] = bitmap
  root.children = [bitmap.id]
  before.pages[0].children = [root.id]
  const after = structuredClone(before)
  const [copy] = duplicateGraph(after, {
    nodes: { [bitmap.id]: bitmap }, roots: [bitmap.id], document: before,
  }).roots
  expect(sourceSubtreeEdits(before, after, root.id)).toMatchObject({
    subtree: { [copy]: { exportSettings: bitmap.exportSettings } },
    copiedExportMetadata: { [copy]: {
      sketchExportFormatFields: fields,
      sketchTrimTransparentPixels: 'true',
    } },
  })
  setSketchNodeBinding(after, after.nodes[copy], 'sketchUserDescription', 'Unrelated metadata')
  expect(() => sourceSubtreeEdits(before, after, root.id)).toThrow()
})
test('large unchanged paths stay out of placement updates; proven scale is sent as an operation',()=>{
  const shape=node('vector',0,0,20000,100)
  const fill:CurveCommand[]=[{move:[0,0]},...Array.from({length:12000},(_,i)=>({line:[i+0.123456789012345,20] as [number,number]})),{line:[0,0]},'close']
  shape.vectorGeometry={fillRule:'nonzero',fill}
  const moved={...shape,transform:[1,0,0,1,15,18] as typeof shape.transform}
  expect(sourceNodeEdit(shape,moved)).toEqual({patch:{transform:moved.transform}})
  const resized={...shape,...resizedNode(shape,[2,0,0,1,0,0])}
  const update=sourceNodeEdit(shape,resized)!
  expect(update).toEqual({patch:{width:40000},geometryScale:[2,1]})
  expect(JSON.stringify(update).length).toBeLessThan(100)
  const changed=structuredClone(shape);(changed.vectorGeometry!.fill[1] as {line:number[]}).line[0]+=0.25
  expect(sourceNodeEdit(shape,changed)?.geometryScale).toBeUndefined()
  expect(sourceNodeEdit(shape,changed)?.patch.vectorGeometry).toEqual(changed.vectorGeometry)
})
test('source saves keep Boolean operands authoritative across derived geometry changes',()=>{
 const shape=node('vector',0,0,40,40);shape.booleanOperation='union';shape.children=['a','b']
 const first={fillRule:'evenodd' as const,fill:[{move:[0,0] as [number,number]},{line:[40,0] as [number,number]},{line:[0,40] as [number,number]},'close' as const]}
 shape.vectorGeometry=first
 const changed={...shape,vectorGeometry:{...first,fill:[{move:[0,0] as [number,number]},{line:[50,0] as [number,number]},{line:[0,40] as [number,number]},'close' as const]}}
 expect(sourceNodeEdit(shape,changed)).toBeNull()
 expect(sourceNodeEdit(shape,{...changed,opacity:.5})).toEqual({patch:{opacity:.5}})
 const detached={...changed,booleanOperation:undefined,children:[]}
 expect(sourceNodeEdit(shape,detached)?.patch.vectorGeometry).toBeDefined()
})

test('only the active source page swatch and node edits can share a metadata transaction',async()=>{
  const {sourceSceneEdits}=await import('./source-scene-patch')
  const {setSketchPageColor}=await import('./sketch-page-color')
  const {blank}=await import('./model')
  const before=blank('Source'), rect=node('rectangle')
  before.nodes[rect.id]=rect
  before.pages[0].children.push(rect.id)
  const after=structuredClone(before), pageId=before.pages[0].id
  after.nodes[rect.id].name='Changed'
  setSketchPageColor(after,pageId,{enabled:true,color:'#123456'})
  expect(sourceSceneEdits(before,after)).toEqual({
    pageColor:{pageId,background:'#123456',value:{enabled:true,color:'#123456'}},
    nodes:{[rect.id]:{patch:{name:'Changed'}}},
  })
  setSketchPageColor(after,pageId,{enabled:false,color:'#123456'})
  expect(sourceSceneEdits(before,after)).toMatchObject({pageColor:{value:{enabled:false,color:'#123456'}}})
  expect(sourceSceneEdits(after,before)).toMatchObject({pageColor:{value:null}})
  after.pages[0].name='unauthorized'
  expect(()=>sourceSceneEdits(before,after)).toThrow()
})

test('sourceSubtreeEdits allows interaction-only edits on a single-root working set', () => {
  const root = node('frame', 0, 0, 320, 480)
  root.name = 'Screen'
  const target = node('frame', 360, 0, 320, 480)
  const before = blank('Prototype source subtree')
  before.schemaVersion = 41
  before.nodes = { [root.id]: root, [target.id]: target }
  before.pages[0].children = [root.id]
  before.prototype = { interactions: {} }
  const after = structuredClone(before)
  const interaction = {
    trigger: 'click' as const,
    actions: [{ kind: 'navigate' as const, target: target.id, transitionStyle: 'none' as const }],
  }
  after.prototype!.interactions[root.id] = [interaction]
  expect(sourceSubtreeEdits(before, after, root.id)).toEqual({
    subtree: {},
    nodePatches: { [root.id]: { set: {} } },
    prototypeInteractions: after.prototype!.interactions,
  })
  const removed = structuredClone(after)
  delete removed.prototype
  expect(sourceSubtreeEdits(after, removed, root.id)).toEqual({
    subtree: {},
    nodePatches: { [root.id]: { set: {} } },
    prototypeInteractions: {},
  })
})

test('source prototype interactions share the existing layer edit transaction without widening document settings', async () => {
 const { sourceSceneEdits } = await import('./source-scene-patch')
 const { blank, node } = await import('./model')
 const before = blank('Prototype source'), image = node('rectangle'), target = node('frame')
 before.schemaVersion = 41
 before.nodes[image.id] = image
 before.nodes[target.id] = target
 before.pages[0].children = [image.id, target.id]
 before.prototype = { interactions: { [image.id]: [
  { trigger: 'click', actions: [{ kind: 'navigate', target: target.id, transitionStyle: 'none' }] },
  { trigger: 'while-hovering', actions: [{ kind: 'set-visibility', target: image.id, value: 'show' }] },
 ] } }
 const after = structuredClone(before)
 after.prototype!.interactions[image.id][0].actions[0].transitionPreserveScroll = true
 after.prototype!.interactions[image.id][1].actions[0].value = 'hide'
 after.nodes[image.id].fixedToViewport = true
 expect(sourceSceneEdits(before, after)).toEqual({
  nodes: { [image.id]: { patch: { fixedToViewport: true } } },
  prototypeInteractions: after.prototype!.interactions,
 })
 const removed = structuredClone(before)
 delete removed.prototype
 expect(sourceSceneEdits(before, removed)).toEqual({
  nodes: { [image.id]: { patch: {} } },
  prototypeInteractions: {},
 })
 const start = structuredClone(after)
 start.prototype!.startNode = target.id
 expect(() => sourceSceneEdits(before, start)).toThrow()
 const otherHeader = structuredClone(after)
 otherHeader.pages[0].name = 'unauthorized'
 expect(() => sourceSceneEdits(before, otherHeader)).toThrow()
})

test('a source swap sends the actual symbol link without inserting or deleting generated children',async()=>{
  const {matchingVariantFixture,variantId:id}=await import('../scripts/ghent-variant-fixture')
  const {import_sketch_json}=await import('./generated/design-kernel/design_kernel')
  const {sourceSceneEdits}=await import('./source-scene-patch')
  const {Editor}=await import('./engine')
  const doc=parseDocumentJson(import_sketch_json(matchingVariantFixture())).document
  doc.rasterProfile='analytic'
  const editor=new Editor(doc)
  try{
    const old=editor.authoredDocument
    expect(editor.swapInstance(id(8),id(92)).status).toBe('committed')
    const next=editor.authoredDocument, view=next.nodes[id(8)]
    expect(view.children).toHaveLength(1)
    expect(view.children[0]).not.toBe(old.nodes[id(8)].children[0])
    expect(sourceSceneEdits(old,next)).toEqual({[id(8)]:{patch:{instance:view.instance}}})
    expect(sourceSceneEdits(next,old)).toEqual({[id(8)]:{patch:{instance:old.nodes[id(8)].instance}}})
    const broken=structuredClone(next)
    delete broken.nodes[view.children[0]].instanceOrigin
    expect(()=>sourceSceneEdits(old,broken)).toThrow()
    const added=structuredClone(next), real=node('rectangle')
    added.nodes[real.id]=real
    added.pages[0].children.push(real.id)
    expect(()=>sourceSceneEdits(old,added)).toThrow()
    const customized=structuredClone(next)
    customized.nodes[id(8)].instance!.overrides.$root={name:'Other'}
    expect(()=>sourceSceneEdits(old,customized)).toThrow()
  }finally{editor.dispose()}
})

test('source family replacement remaps only a complete, unique set of equal-valued overrides',async()=>{
  const {matchingOverrideFixture,variantId:id}=await import('../scripts/ghent-variant-fixture')
  const {import_sketch_json}=await import('./generated/design-kernel/design_kernel')
  const {sourceSceneEdits}=await import('./source-scene-patch')
  const {Editor}=await import('./engine')
  const {interfacePreference}=await import('./interface-preference')
  const doc=parseDocumentJson(import_sketch_json(matchingOverrideFixture())).document
  doc.rasterProfile='analytic'
  interfacePreference.set({uiMode:'sketch'})
  const editor=new Editor(doc)
  try{
    const before=editor.authoredDocument
    expect(editor.swapInstance(id(8),id(92)).status).toBe('committed')
    const next=editor.authoredDocument
    expect(next.nodes[id(8)].instance!.overrides).toEqual({[id(65)]:{text:'Ada'},[id(72)]:{visible:false}})
    const [host]=next.nodes[id(8)].children
    const [label,marker]=next.nodes[host].children
    expect(next.nodes[label].text).toBe('Ada')
    expect(next.nodes[marker].visible).toBe(false)
    expect(sourceSceneEdits(before,next)).toEqual({[id(8)]:{patch:{instance:next.nodes[id(8)].instance}}})
    expect(sourceSceneEdits(next,before)).toEqual({[id(8)]:{patch:{instance:before.nodes[id(8)].instance}}})
    const forged=structuredClone(next)
    forged.nodes[id(8)].instance!.overrides[id(65)].text='altered'
    expect(()=>sourceSceneEdits(before,forged)).toThrow()
    editor.undo()
    editor.change('Duplicate label',doc=>{
      doc.nodes[id(83)]={...doc.nodes[id(65)],id:id(83),componentKey:id(83)}
      doc.nodes[id(64)].children.push(id(83))
    })
    const ambiguous=editor.authoredDocument
    expect(editor.swapInstance(id(8),id(92)).status).not.toBe('committed')
    expect(editor.authoredDocument).toBe(ambiguous)
    editor.undo()
    editor.change('Different path',doc=>{doc.nodes[id(64)].name='Another group'})
    expect(editor.swapInstance(id(8),id(92)).status).not.toBe('committed')
  }finally{editor.dispose();interfacePreference.reset()}
})

test('a local nested symbol replacement carries its own label across two sets and back',async()=>{
  const {matchingOverrideFixture,variantId:id}=await import('../scripts/ghent-variant-fixture')
  const {import_sketch_json}=await import('./generated/design-kernel/design_kernel')
  const {sourceSceneEdits}=await import('./source-scene-patch')
  const {Editor}=await import('./engine')
  const {interfacePreference}=await import('./interface-preference')
  const document=parseDocumentJson(import_sketch_json(matchingOverrideFixture(true))).document
  document.rasterProfile='analytic'
  const editor=new Editor(document)
  interfacePreference.set({uiMode:'sketch'})
  try {
    const before=editor.authoredDocument
    expect(editor.swapInstance(id(8),id(92)).status).toBe('committed')
    const after=editor.authoredDocument
    const overrides=after.nodes[id(8)].instance!.overrides
    expect(overrides[id(77)]).toEqual({swapComponent:id(170)})
    expect(overrides[id(77)+'/'+id(172)]).toEqual({text:'Tag'})
    expect(Object.values(after.nodes).find(n=>n.instanceOrigin?.owner===id(8)&&n.instanceOrigin.source===id(172))?.text).toBe('Tag')
    expect(sourceSceneEdits(before,after)).toEqual({[id(8)]:{patch:{instance:after.nodes[id(8)].instance}}})
    editor.undo()
    expect(editor.authoredDocument).toEqual(before)
    expect(sourceSceneEdits(after,before)).toEqual({[id(8)]:{patch:{instance:before.nodes[id(8)].instance}}})
  }finally{editor.dispose();interfacePreference.reset()}
})

test('a complete source root emits insert and delete deltas without page metadata', () => {
  const root = node('group', 0, 0)
  const old = node('rectangle', 0, 0)
  const added = node('rectangle', 10, 10)
  root.children = [old.id]
  const before = blank('artboard')
  before.pages[0].children = [root.id]
  before.nodes[root.id] = root
  before.nodes[old.id] = old
  const nextRoot = { ...root, children: [added.id] }
  const after = { ...before, nodes: { [root.id]: nextRoot, [added.id]: added } }
  expect(sourceSubtreeEdits(before, after, root.id)).toEqual({
    subtree: { [old.id]: null, [added.id]: added },
    nodePatches: { [root.id]: { set: { children: [added.id] } } },
  })
  expect(sourceSubtreeEdits(before, after, old.id)).toBeUndefined()
})

test('duplicating Sketch bitmap and hotspot layers preserves sketchSourceBitmap and sketchSourceHotspot', () => {
  const before = blank('Source')
  const root = node('group'), bitmap = node('rectangle'), hotspot = node('rectangle')
  setSketchNodeBinding(before, bitmap, 'sketchSourceBitmap', 'true')
  setSketchNodeBinding(before, bitmap, 'sketchTrimTransparentPixels', 'true')
  setSketchNodeBinding(before, hotspot, 'sketchSourceHotspot', 'true')
  before.nodes[root.id] = root
  before.nodes[bitmap.id] = bitmap
  before.nodes[hotspot.id] = hotspot
  root.children = [bitmap.id, hotspot.id]
  before.pages[0].children = [root.id]
  const after = structuredClone(before)
  const [bitmapCopy] = duplicateGraph(after, {
    nodes: { [bitmap.id]: bitmap }, roots: [bitmap.id], document: before,
  }).roots
  const [hotspotCopy] = duplicateGraph(after, {
    nodes: { [hotspot.id]: hotspot }, roots: [hotspot.id], document: before,
  }).roots
  expect(sourceSubtreeEdits(before, after, root.id)).toMatchObject({
    copiedExportMetadata: {
      [bitmapCopy]: { sketchSourceBitmap: 'true', sketchTrimTransparentPixels: 'true' },
      [hotspotCopy]: { sketchSourceHotspot: 'true' },
    },
  })
})

test('sourceSubtreeEdits strips materialized instanceOrigin children on symbolInstance delete and duplicate', async () => {
  const { matchingVariantFixture, variantId: id } = await import('../scripts/ghent-variant-fixture')
  const { import_sketch_json } = await import('./generated/design-kernel/design_kernel')
  const { Editor } = await import('./engine')
  const doc = parseDocumentJson(import_sketch_json(matchingVariantFixture())).document
  doc.rasterProfile = 'analytic'
  // Add a wrapper container root around the symbolInstance so single-object structural edits apply.
  const instId = id(8)
  const wrapper = node('frame', 0, 0, 300, 300)
  wrapper.children = [...doc.pages[0].children]
  doc.nodes[wrapper.id] = wrapper
  doc.pages[0].children = [wrapper.id]
  const editor = new Editor(doc)
  try {
    const initial = editor.authoredDocument
    const materializedChild = initial.nodes[instId].children[0]
    expect(materializedChild).toBeTruthy()
    expect(initial.nodes[materializedChild].instanceOrigin?.owner).toBe(instId)

    // Delete symbolInstance: subtree must omit materialized instanceOrigin children.
    editor.select([instId])
    editor.remove()
    const deleted = editor.authoredDocument
    const deleteWire = sourceSubtreeEdits(initial, deleted, wrapper.id)
    expect(deleteWire).toBeDefined()
    expect(deleteWire!.subtree).toEqual({ [instId]: null })
    expect(deleteWire!.subtree[materializedChild]).toBeUndefined()
    expect(deleteWire!.nodePatches).toEqual({
      [wrapper.id]: { set: { children: initial.nodes[wrapper.id].children.filter(c => c !== instId) } },
    })

    // Undo and duplicate symbolInstance: subtree must contain only the normalized instance with children: [].
    editor.undo()
    editor.select([instId])
    editor.duplicate()
    const duplicated = editor.authoredDocument
    const copyId = editor.state.selection[0]
    expect(copyId).not.toBe(instId)
    expect(duplicated.nodes[copyId].children.length).toBeGreaterThan(0)
    const dupWire = sourceSubtreeEdits(initial, duplicated, wrapper.id)
    expect(dupWire).toBeDefined()
    expect(Object.keys(dupWire!.subtree)).toEqual([copyId])
    expect(dupWire!.subtree[copyId]?.children).toEqual([])
    expect(dupWire!.subtree[copyId]?.clip).toBe(false)
    expect(dupWire!.subtree[copyId]?.radii).toEqual([0, 0, 0, 0])
  } finally {
    editor.dispose()
  }
})

test('delete -> autosave -> undo cleans and restores Sketch nodeMetadata cleanly', async () => {
  const { Editor } = await import('./engine')
  const before = blank('UndoMeta')
  before.schemaVersion = 8
  const root = node('frame', 0, 0, 200, 200)
  const bitmap = node('rectangle', 10, 10, 40, 40)
  bitmap.exportSettings = [{ id: 'p1', format: 'png', scale: 2, suffix: '@2x' }]
  const formatFields = JSON.stringify([{ index: 0, fields: { visibleScaleType: 1 } }])
  before.nodes[root.id] = root
  before.nodes[bitmap.id] = bitmap
  root.children = [bitmap.id]
  before.pages[0].children = [root.id]
  before.designSystem = {
    ...emptySystem(),
    sketchContainers: {
      nodeMetadata: {
        [bitmap.id]: {
          bindings: {
            sketchSourceBitmap: 'true',
            sketchExportFormatFields: formatFields,
            sketchTrimTransparentPixels: 'true',
            sketchUserDescription: 'original note',
          },
          styleRefs: {},
        },
      },
    },
  }
  const editor = new Editor(before)
  try {
    const initial = editor.authoredDocument
    const sessionMetadata = structuredClone(
      initial.designSystem!.sketchContainers!.nodeMetadata as Record<string, { bindings?: Record<string, string>; styleRefs?: Record<string, string> }>,
    )
    editor.select([bitmap.id])
    editor.remove()
    const afterDelete = editor.authoredDocument
    expect((afterDelete.designSystem?.sketchContainers?.nodeMetadata as Record<string, unknown> | undefined)?.[bitmap.id]).toBeUndefined()
    const deleteWire = sourceSubtreeEdits(initial, afterDelete, root.id, false, sessionMetadata)
    expect(deleteWire).toEqual({
      subtree: { [bitmap.id]: null },
      nodePatches: { [root.id]: { set: { children: [] } } },
    })

    // Autosave completed: baseline is now afterDelete. Press undo (Cmd+Z).
    editor.undo()
    const afterUndo = editor.authoredDocument
    const restoreWire = sourceSubtreeEdits(afterDelete, afterUndo, root.id, false, sessionMetadata)
    expect(restoreWire).toMatchObject({
      subtree: { [bitmap.id]: { id: bitmap.id } },
      nodePatches: { [root.id]: { set: { children: [bitmap.id] } } },
      restoredNodeMetadata: { [bitmap.id]: sessionMetadata[bitmap.id] },
    })
  } finally {
    editor.dispose()
  }
})

test('automatic schemaVersion promotion succeeds in sourceSceneEdits and sourceSubtreeEdits', async () => {
  const { sourceSceneEdits } = await import('./source-scene-patch')
  const { Editor } = await import('./engine')
  const doc = blank('SchemaUpgrade')
  doc.schemaVersion = 4
  const frame = node('frame', 0, 0, 200, 200)
  const rect = node('rectangle', 10, 10, 80, 40)
  rect.strokes = [{ id: 's1', width: 2, align: 'center', cap: 'butt', join: 'miter', miterLimit: 4, dash: '', dashOffset: 0, visible: true, paint: { id: 'p1', kind: 'solid', color: '#000000', opacity: 1, visible: true, blend: 'normal', angle: 0, stops: [], fit: 'cover' } }]
  frame.children = [rect.id]
  doc.nodes[frame.id] = frame
  doc.nodes[rect.id] = rect
  doc.pages[0].children = [frame.id]
  const editor = new Editor(doc)
  try {
    const v4 = editor.authoredDocument
    expect(v4.schemaVersion).toBe(4)
    editor.change('Side weights', d => {
      d.nodes[rect.id].strokes[0].sideWeights = [1, 2, 3, 4]
    })
    const v38 = editor.authoredDocument
    expect(v38.schemaVersion).toBe(38)
    expect(sourceSceneEdits(v4, v38)).toMatchObject({
      [rect.id]: { patch: { strokes: [{ sideWeights: [1, 2, 3, 4] }] } },
    })
    // Undo back to v4 must also be accepted by sourceSceneEdits.
    editor.undo()
    expect(sourceSceneEdits(v38, editor.authoredDocument)).toMatchObject({
      [rect.id]: { patch: { strokes: expect.any(Array) } },
    })
    // Structural edit with schema promotion must also pass sourceSubtreeEdits.
    editor.change('Add individual-stroke sibling', d => {
      const sibling = node('rectangle', 20, 20, 40, 40)
      sibling.strokes = [{ ...rect.strokes[0], id: 's2', sideWeights: [2, 2, 2, 2] }]
      d.nodes[sibling.id] = sibling
      d.nodes[frame.id].children.push(sibling.id)
    })
    const withNew = editor.authoredDocument
    expect(withNew.schemaVersion).toBe(38)
    expect(sourceSubtreeEdits(v4, withNew, frame.id)).toBeDefined()
  } finally {
    editor.dispose()
  }
})

test('Editor.paste inherits Sketch export presets and bitmap metadata and stays inside the active container', async () => {
  const { Editor } = await import('./engine')
  const doc = blank('PasteInArtboard')
  doc.schemaVersion = 8
  const art1 = node('frame', 100, 50, 300, 300)
  const r1 = node('rectangle', 20, 30, 60, 40)
  r1.exportSettings = [{ id: 'exp1', format: 'png', scale: 2, suffix: '@2x' }]
  const fields = JSON.stringify([{ index: 0, fields: { visibleScaleType: 0 } }])
  setSketchNodeBinding(doc, r1, 'sketchExportFormatFields', fields)
  setSketchNodeBinding(doc, r1, 'sketchTrimTransparentPixels', 'true')
  setSketchNodeBinding(doc, r1, 'sketchSourceBitmap', 'true')
  art1.children = [r1.id]
  doc.nodes[art1.id] = art1
  doc.nodes[r1.id] = r1
  doc.pages[0].children = [art1.id]
  const editor = new Editor(doc)
  try {
    const before = editor.authoredDocument
    editor.select([r1.id])
    editor.copy()
    editor.paste()
    const after = editor.authoredDocument
    const pastedId = editor.state.selection[0]
    expect(pastedId).toBeTruthy()
    expect(pastedId).not.toBe(r1.id)
    expect(after.pages[0].children).toEqual([art1.id])
    expect(after.nodes[art1.id].children).toEqual([r1.id, pastedId])
    const wire = sourceSubtreeEdits(before, after, art1.id)
    expect(wire).toMatchObject({
      subtree: { [pastedId]: { exportSettings: r1.exportSettings } },
      copiedExportMetadata: {
        [pastedId]: {
          sketchExportFormatFields: fields,
          sketchTrimTransparentPixels: 'true',
          sketchSourceBitmap: 'true',
        },
      },
    })
  } finally {
    editor.dispose()
  }
})
