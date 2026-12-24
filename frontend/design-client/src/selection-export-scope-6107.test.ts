import {expect,test} from 'vitest'
import {displayColorHex} from './color'
import {importFig} from './import-fig'
import {parseDocumentJson} from './document-compact-json'
import {blank,node,uid,validateDocument} from './model'
import {createClip} from './animation'
import {emptySystem,createExtendedCollection,setCollectionOverride,resolveCollectionVariableValue} from './design-system'
import {pageFdDocument,pageSketchDocument,selectedFigDocument,selectedSketchDocument} from './sketch-selection-export'
import {export_fig_report_json,export_sketch_report_json,forma_decode_json,forma_encode_json,import_sketch_json} from './generated/design-kernel/design_kernel'
test('#6107 selected FIG with unrelated overridden variable collection must stay valid',()=>{
 const doc=blank('Variable scopes');doc.schemaVersion=42;const a=node('rectangle'),z=node('rectangle',220,0,100,100)
 doc.nodes={[a.id]:a,[z.id]:z};doc.pages[0].children=[a.id,z.id]
 const s=doc.designSystem=emptySystem();s.collections.base={name:'Base',modes:['Light','Dark'],defaultMode:'Light'};s.activeModes.base='Light'
 s.variables.used={name:'Selected opacity',collection:'base',kind:'number',values:{Light:0.5,Dark:0.8}}
 s.variables.unused={name:'Other opacity',collection:'base',kind:'number',values:{Light:0.2,Dark:0.3}}
 a.bindings={opacity:'used'};z.bindings={opacity:'unused'}
 const ext=createExtendedCollection(doc,'base','Unrelated extended');setCollectionOverride(doc,ext,'unused','Light',0.7);validateDocument(doc)
 const projected=selectedFigDocument(doc,[a.id],'Selected',doc.pages[0].id);validateDocument(projected);expect(projected.designSystem?.variables.unused).toBeUndefined();expect(projected.designSystem?.collections[ext]).toBeUndefined();expect(export_fig_report_json(JSON.stringify(projected))[0].length).toBeGreaterThan(0)
})
test('#6107 selected document uses owning page background for FIG and Sketch',()=>{
 const doc=blank('Background');doc.pages[0].background='#ff5500'
 const a=node('rectangle');doc.nodes[a.id]=a;doc.pages[0].children=[a.id]
 const fig=selectedFigDocument(doc,[a.id],'Fig',doc.pages[0].id),sketch=selectedSketchDocument(doc,[a.id],'Sketch')
 expect(fig.pages[0].background).toBe('#ff5500');expect(sketch.pages[0].background).toBe('#ff5500')
 const [fb,,fnotes]=export_fig_report_json(JSON.stringify(fig)),[sb,snotes]=export_sketch_report_json(JSON.stringify(sketch))
 expect(fnotes).toEqual([]);expect(snotes).toEqual([])
 const fr=validateDocument(importFig(fb).document),sr=validateDocument(parseDocumentJson(import_sketch_json(sb)).document)
 expect(displayColorHex(fr.pages[0].background)).toBe('#FF5500')
 expect(displayColorHex(sr.pages[0].background)).toBe('#FF5500')
})

test('#6107 selecting from second page retains its background and only page mode override dependencies',()=>{
 const doc=blank('Two pages');doc.schemaVersion=42
 const a=node('rectangle'),other=node('rectangle');doc.nodes={[a.id]:a,[other.id]:other};doc.pages[0].children=[other.id]
 const page={id:crypto.randomUUID(),name:'Second',children:[a.id],background:'#336699',variableModes:{} as Record<string,string>};doc.pages.push(page)
 const s=doc.designSystem=emptySystem()
 s.collections.base={name:'Base',modes:['Light','Dark'],defaultMode:'Light'};s.activeModes.base='Light'
 s.variables.used={name:'Selected opacity',collection:'base',kind:'number',values:{Light:0.5,Dark:0.8}}
 s.variables.aliasValue={name:'Required alias',collection:'base',kind:'number',values:{Light:0.4,Dark:0.6}}
 s.variables.unused={name:'Unrelated',collection:'base',kind:'number',values:{Light:0.2,Dark:0.3}}
 a.bindings={opacity:'used'};other.bindings={opacity:'unused'}
 const ext=createExtendedCollection(doc,'base','Page theme')
 setCollectionOverride(doc,ext,'used','Dark',{alias:'aliasValue'})
 setCollectionOverride(doc,ext,'unused','Light',0.7)
 page.variableModes[ext]='Dark';validateDocument(doc)
 const d=selectedFigDocument(doc,[a.id],'Selected');validateDocument(d)
 expect(d.pages[0].background).toBe('#336699')
 expect(selectedSketchDocument(doc,[a.id],'Selected').pages[0].background).toBe('#336699')
 expect(Object.keys(d.designSystem!.variables).sort()).toEqual(['aliasValue','used'])
 expect(d.designSystem!.collections[ext].overrides).toEqual({used:{Dark:{alias:'aliasValue'}}})
 expect(d.pages[0].variableModes).toEqual({[ext]:'Dark'})
 expect(resolveCollectionVariableValue(d.designSystem!,ext,'used',{[ext]:'Dark'})).toBe(0.6)
 expect(d.nodes[a.id].bindings?.opacity).toBe('used')
})

test('#6107 selected Sketch preserves bound custom Sketch Data datasets and motion catalogs', () => {
  const doc = blank('Sketch data'); doc.schemaVersion = 40
  const text = node('text', 0, 0, 80, 20); text.text = 'One'
  text.sketchData = { datasetId: 'names', cursor: 0, order: 'sequential' }
  const other = node('text', 120, 0, 80, 20); other.text = 'Other'
  doc.nodes = { [text.id]: text, [other.id]: other }; doc.pages[0].children = [text.id, other.id]
  doc.designSystem = {
    ...emptySystem(),
    sketchDatasets: {
      names: { id: 'names', name: 'Names', kind: 'text', items: ['One', 'Two'] },
      unused: { id: 'unused', name: 'Unused', kind: 'text', items: ['Unused'] },
    },
    motionTextStyles: {
      bounce: { name: 'Bounce', effects: [{ property: 'y', unit: 'character', amount: 12, durationMs: 200, staggerMs: 10, reverse: false, exit: false, easing: { kind: 'linear' } }] },
    },
  }
  validateDocument(doc)
  const sketch = selectedSketchDocument(doc, [text.id], 'Selected', doc.pages[0].id)
  validateDocument(sketch)
  expect(sketch.designSystem?.sketchDatasets).toEqual({ names: doc.designSystem.sketchDatasets!.names })
  expect(sketch.designSystem?.motionTextStyles).toEqual(doc.designSystem.motionTextStyles)
  const [bytes] = export_sketch_report_json(JSON.stringify(sketch))
  expect(bytes.length).toBeGreaterThan(0)
})

test('#6107 selected FIG trims unselected annotation categories and whole-document fig receipt payloads', () => {
  const doc = blank('Receipt scope'); doc.schemaVersion = 43
  const a = node('frame', 0, 0, 100, 100)
  const b = node('frame', 200, 0, 100, 100)
  doc.nodes = { [a.id]: a, [b.id]: b }; doc.pages[0].children = [a.id, b.id]
  const otherPage = { id: crypto.randomUUID(), name: 'Other', children: [], background: '#ffffff' }
  doc.pages.push(otherPage)
  doc.designSystem = {
    ...emptySystem(),
    annotationCategories: [
      { id: 'used', label: 'Used', color: '#ff0000' },
      { id: 'unused', label: 'Unused', color: '#0000ff' },
    ],
    sketchContainers: {
      figDocument: {
        source: 'figma', documentId: 'whole-doc', colorProfile: 'SRGB',
        internalPages: [otherPage.id],
        notes: ['whole-document note'],
        variables: { variableCollections: [{ name: 'Whole collection' }] },
      },
    },
  }
  doc.reviews = [
    { id: 'kept', pageId: doc.pages[0].id, nodeId: a.id, position: { x: 1, y: 2 }, kind: 'annotation', resolved: false, category: { id: 'used', label: 'Used', color: '#ff0000' }, messages: [{ id: 'm1', author: 'QA', text: 'Kept', createdAt: 1 }] },
    { id: 'dropped', pageId: doc.pages[0].id, nodeId: b.id, position: { x: 3, y: 4 }, kind: 'annotation', resolved: false, category: { id: 'unused', label: 'Unused', color: '#0000ff' }, messages: [{ id: 'm2', author: 'QA', text: 'Dropped', createdAt: 2 }] },
  ]
  validateDocument(doc)
  const selected = selectedFigDocument(doc, [a.id], 'Selected', doc.pages[0].id)
  validateDocument(selected)
  expect(selected.reviews?.map(review => review.id)).toEqual(['kept'])
  expect(selected.designSystem?.annotationCategories).toEqual([{ id: 'used', label: 'Used', color: '#ff0000' }])
  const receipt = selected.designSystem?.sketchContainers?.figDocument as Record<string, unknown>
  expect(receipt).toMatchObject({ source: 'figma', colorProfile: 'SRGB' })
  expect(receipt).not.toHaveProperty('variables')
  expect(receipt).not.toHaveProperty('notes')
  expect(receipt).not.toHaveProperty('internalPages')
  expect(JSON.stringify(selected)).not.toContain('Whole collection')
  expect(JSON.stringify(selected)).not.toContain(otherPage.id)
})

test('#6107 page .fd and .sketch scopes isolate only the active page and keep its catalogs', () => {
  const doc = blank('Two page export'); doc.schemaVersion = 40
  const first = node('frame', 0, 0, 80, 60); first.name = 'First'
  const second = node('frame', 120, 0, 80, 60); second.name = 'Second'
  doc.nodes = { [first.id]: first, [second.id]: second }
  doc.pages[0] = { ...doc.pages[0], background: '#112233', children: [first.id] }
  const pageTwo = { id: crypto.randomUUID(), name: 'Page Two', children: [second.id], background: '#ff5500', guides: [{ id: 'g', axis: 'x' as const, position: 12 }], variableModes: { theme: 'Dark' } }
  doc.pages.push(pageTwo)
  const system = doc.designSystem = emptySystem()
  system.collections.theme = { name: 'Theme', modes: ['Light', 'Dark'], defaultMode: 'Light' }
  system.activeModes.theme = 'Light'
  system.variables.opacity = { name: 'Opacity', collection: 'theme', kind: 'number', values: { Light: 0.5, Dark: 0.8 } }
  system.annotationCategories = [{ id: 'custom', label: 'Custom', color: '#ff0000' }]
  system.motionTextStyles = { bounce: { name: 'Bounce', effects: [{ property: 'y', unit: 'character', amount: 12, durationMs: 200, staggerMs: 10, reverse: false, exit: false, easing: { kind: 'linear' } }] } }
  second.bindings = { opacity: 'opacity' }
  doc.reviews = [{ id: 'review-two', pageId: pageTwo.id, nodeId: second.id, position: { x: 1, y: 2 }, kind: 'annotation', resolved: false, category: { id: 'custom', label: 'Custom', color: '#ff0000' }, messages: [{ id: 'm', author: 'QA', text: 'Second page', createdAt: 1 }] }]
  validateDocument(doc)
  const fd = pageFdDocument(doc, pageTwo.id, 'Page Two')
  validateDocument(fd)
  expect(fd.pages).toHaveLength(1); expect(fd.pages[0]).toMatchObject({ name: 'Page Two', background: '#ff5500' })
  expect(fd.pages[0].guides).toEqual(pageTwo.guides); expect(fd.pages[0].variableModes).toEqual(pageTwo.variableModes)
  expect(Object.keys(fd.nodes)).toEqual([second.id])
  expect(fd.nodes[second.id].bindings).toEqual({ opacity: 'opacity' })
  expect(fd.designSystem?.variables).toMatchObject({ opacity: system.variables.opacity })
  expect(fd.designSystem?.collections.theme).toBeDefined()
  expect(fd.reviews?.map(review => review.id)).toEqual(['review-two'])
  expect(fd.designSystem?.annotationCategories).toEqual(system.annotationCategories)
  expect(fd.designSystem?.motionTextStyles).toEqual(system.motionTextStyles)
  const fdBytes = forma_encode_json(JSON.stringify(fd))
  expect(validateDocument(JSON.parse(forma_decode_json(fdBytes))).pages[0].background).toBe('#ff5500')
  const sketch = pageSketchDocument(doc, pageTwo.id, 'Page Two')
  validateDocument(sketch)
  expect(sketch.pages).toHaveLength(1); expect(sketch.pages[0]).toMatchObject({ name: 'Page Two', background: '#ff5500' })
  expect(Object.keys(sketch.nodes)).toEqual([second.id])
  const [sketchBytes] = export_sketch_report_json(JSON.stringify(sketch))
  const reopened = validateDocument(parseDocumentJson(import_sketch_json(sketchBytes)).document)
  expect(reopened.pages).toHaveLength(1); expect(Object.keys(reopened.nodes)).toHaveLength(1)
})

test('#6107 page .fd and .sketch prune prototype actions and clips outside the page', () => {
  const doc = blank('Page prototype'); doc.schemaVersion = 43
  const a = node('frame', 0, 0, 100, 100), b = node('frame', 160, 0, 100, 100), c = node('frame', 0, 0, 100, 100)
  doc.nodes = { [a.id]: a, [b.id]: b, [c.id]: c }; doc.pages[0].children = [a.id, b.id]
  const other = { id: uid(), name: 'Outside', background: '#ffffff', children: [c.id] }
  doc.pages.push(other)
  const clip = createClip(doc, other.id, [c.id]); doc.animations = [clip]
  doc.prototype = { interactions: { [a.id]: [{ trigger: 'click', actions: [
    { kind: 'navigate', target: b.id },
    { kind: 'navigate', target: c.id },
    { kind: 'play-animation', clipId: clip.id },
  ] }] } }
  validateDocument(doc)
  for (const document of [pageFdDocument(doc, doc.pages[0].id, 'Page'), pageSketchDocument(doc, doc.pages[0].id, 'Page')]) {
    validateDocument(document)
    expect(document.prototype?.interactions[a.id]).toEqual([expect.objectContaining({
      actions: [expect.objectContaining({ kind: 'navigate', target: b.id })],
    })])
    expect(document.pages).toHaveLength(1)
    expect(document.nodes[c.id]).toBeUndefined()
  }
})
