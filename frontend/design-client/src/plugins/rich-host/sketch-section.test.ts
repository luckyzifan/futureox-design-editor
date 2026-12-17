import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { it, expect } from 'vitest'
import { Editor } from '../../engine'
import { blank } from '../../model'
import { worldMatrix } from '../../geometry'
import { openPlugin } from './index'
import { buildSketchPluginBundle } from './sketch-plugin'
import { pluginBundleFromSources, parsePluginManifest } from './manifest'

const setup = `const sketch = require('sketch')
const doc = sketch.getSelectedDocument()
const page = doc.selectedPage
const frame1 = page.layers.find(l => l.name === 'Frame 1')
const frame2 = page.layers.find(l => l.name === 'Frame 2')`
const officialCreation = `
const section = new sketch.Group.Section({
  name: 'My Section',
  layers: [frame1, frame2],
})
`

async function execute(editor: Editor, code: string) {
  const result = await openPlugin(editor, buildSketchPluginBundle({
    name: 'Sketch Section test', identifier: 'local.qa.sketch.section',
    commands: [{ identifier: 'run', name: 'Run', script: 'plugin.js', handler: 'onRun' }],
  }, new Map([['plugin.js', 'function onRun() {\n' + setup + '\n' + code + '\n}']])))
  try { return [...result.logs] } finally { result.close() }
}
async function fixture(run: (editor: Editor) => Promise<void>) {
  const hash = process.env.FUTUREOX_EXPECT_KERNEL_SHA256
  if (hash) expect(createHash('sha256').update(readFileSync(new URL('../../generated/design-kernel/design_kernel_bg.wasm', import.meta.url))).digest('hex')).toBe(hash)
  const editor = new Editor(blank('Sections'))
  try {
    await execute(editor, `
      new sketch.Artboard({parent: page, name:'Frame 1', frame:new sketch.Rectangle(12,30,100,80)})
      new sketch.Artboard({parent: page, name:'Frame 2', frame:new sketch.Rectangle(160,30,100,80)})
    `)
    await run(editor)
  } finally { editor.dispose() }
}
const model = (e: Editor) => e.authoredDocument
const named = (e: Editor, name: string) => Object.values(model(e).nodes).find(n => n.name === name)!

it('constructs a detached Section without a document write', () => fixture(async e => {
  const old = JSON.stringify(model(e))
  const rev = e.state.version
  expect(await execute(e, officialCreation + `
    if (section.type !== 'Group' || !section.isSection || section.parent !== null || section.id !== null ||
        section.layers.length !== 2 || frame1.parent.id !== page.id || frame2.parent.id !== page.id) throw Error('detached contract')
  `)).toEqual([])
  expect(JSON.stringify(model(e))).toBe(old)
  expect(e.state.version).toBe(rev)
}))

it('rejects a frame parent; attaches to Page with same child world pose and undo/redo', () => fixture(async e => {
  const old = JSON.stringify(model(e))
  await execute(e, officialCreation + `
    let rejected = false
    try { section.parent = frame1 } catch (e) { rejected = /Section parent/.test(e.message) }
    if (!rejected || section.parent !== null || frame2.parent.id !== page.id) throw Error('invalid parent not rolled back')
    section.parent = page
    const found = doc.getLayerWithID(section.id)
    if (section.parent.id !== page.id || section.layers.length !== 2 || found.type !== 'Group' || !found.isSection ||
        frame1.parent.id !== section.id || frame2.parent.id !== section.id) throw Error('staged read-after-write')
  `)
  const section = named(e, 'My Section')
  expect(section.kind).toBe('section')
  expect(model(e).pages[0].children).toEqual([section.id])
  expect(section.children).toEqual([named(e,'Frame 1').id, named(e,'Frame 2').id])
  expect(worldMatrix(model(e), named(e,'Frame 1').id)).toEqual([1,0,0,1,12,30])
  expect(worldMatrix(model(e), named(e,'Frame 2').id)).toEqual([1,0,0,1,160,30])
  const final = JSON.stringify(model(e))
  e.undo()
  expect(JSON.stringify(model(e))).toBe(old)
  e.redo()
  expect(JSON.stringify(model(e))).toBe(final)
}))

it('does not queue part of a locked-second-layer attach even on later successful flush', () => fixture(async e => {
  await execute(e, 'frame2.locked = true')
  await execute(e, officialCreation + `
    let rejected = false
    try { section.parent = page } catch (e) { rejected = /locked/.test(e.message) }
    if (!rejected || section.parent !== null || frame1.parent.id !== page.id) throw Error('partially attached')
    frame1.name = 'Unrelated write'
  `)
  expect(named(e,'My Section')).toBeUndefined()
  expect(model(e).pages[0].children).toEqual([named(e,'Unrelated write').id, named(e,'Frame 2').id])
  expect(named(e,'Frame 2').locked).toBe(true)
  e.undo()
  expect(named(e,'Frame 1')).toBeDefined()
  expect(named(e,'Frame 2').locked).toBe(true)
}))

it('uses one guarded attach for explicit constructor parent and preserves subsequent local edits', () => fixture(async e => {
  await execute(e, `
    const outer = new sketch.Group.Section({name:'Outer', parent:page, layers:[frame1, frame2]})
    const extra = new sketch.Artboard({parent:page, name:'Same turn', frame:new sketch.Rectangle(250,40,75,40)})
    const inner = new sketch.Group.Section({name:'Inner', parent:outer, layers:[frame2, extra]})
    if (inner.parent.id !== outer.id || inner.layers[0].frame.x !== 0 || extra.frame.x !== 90) throw Error('wrong fit/ownership')
    extra.frame.x = 5
    const empty = new sketch.Group.Section({name:'Empty', parent:outer})
    const reread = doc.getLayerWithID(empty.id)
    if (reread.type !== 'Group' || !reread.isSection || reread.frame.width !== 100 || reread.frame.height !== 100) throw Error('empty section')
  `)
  expect(model(e).pages[0].children).toEqual([named(e,'Outer').id])
  expect(named(e, 'Outer').children).toEqual([named(e,'Frame 1').id, named(e,'Inner').id, named(e,'Empty').id])
  expect(named(e, 'Inner').children).toEqual([named(e,'Frame 2').id, named(e,'Same turn').id])
  expect(worldMatrix(model(e), named(e,'Frame 2').id)).toEqual([1,0,0,1,160,30])
  expect(worldMatrix(model(e), named(e,'Same turn').id)).toEqual([1,0,0,1,165,40])
}))

it('does not install the Sketch section command on a regular Figma plugin bundle', () => fixture(async e => {
  const old = JSON.stringify(model(e))
  const manifest = parsePluginManifest({name:'Figma fixture', id:'local.qa.figma', api:'1.0.0', main:'main.js'})
  const bundle = pluginBundleFromSources(manifest, new Map([['main.js', `
    let blocked = false
    try { host('sketchSectionAttach', {}) } catch (err) { blocked = /^unsupported_api:/.test(err.message) }
    if (!blocked) throw Error('Sketch-only contract')
    figma.closePlugin()
  `]]))
  const result = await openPlugin(e, bundle)
  result.close()
  expect(JSON.stringify(model(e))).toBe(old)
}))

it('preserves the existing Sketch wrapper parent setter for a section already in the document', () => fixture(async e => {
  const manifest = parsePluginManifest({name:'Existing section', id:'local.qa.section.seed', api:'1.0.0', main:'main.js'})
  const seed = await openPlugin(e, pluginBundleFromSources(manifest, new Map([['main.js', `
    const section = figma.createSection()
    section.name = 'Existing Section'
    figma.closePlugin()
  `]])))
  seed.close()
  const existing = named(e, 'Existing Section')
  expect(existing.kind).toBe('section')
  await execute(e, `
    const existing = doc.getLayerWithID('${existing.id}')
    const elsewhere = new sketch.Page({name:'Elsewhere'})
    existing.parent = elsewhere
    if (existing.parent.id !== elsewhere.id) throw Error('existing wrapper parent setter')
  `)
  expect(model(e).pages.find(p => p.name === 'Elsewhere')?.children).toEqual([existing.id])
}))

it('keeps prior Group.adjustToFit behavior in the same Sketch plugin turn as attaching a Section', () => fixture(async e => {
  await execute(e, `
    const group = new sketch.Group({parent:page, name:'Ordinary group', frame:new sketch.Rectangle(280,100,300,200)})
    const child = new sketch.ShapePath({parent:group, name:'Group child', frame:new sketch.Rectangle(17,13,35,27)})
    if (group.adjustToFit() !== group || group.frame.x !== 297 || group.frame.y !== 113 || group.frame.width !== 35 ||
        child.frame.x !== 0 || child.frame.y !== 0) throw Error('prior group fit changed')
    const section = new sketch.Group.Section({name:'Mixed Section', parent:page, layers:[group, frame1]})
    const reread = doc.getLayerWithID(section.id)
    if (reread.adjustToFit() !== reread || !reread.isSection) throw Error('Section must not take ordinary group fit route')
  `)
  expect(named(e, 'Mixed Section').children).toEqual([named(e,'Ordinary group').id, named(e,'Frame 1').id])
  expect(worldMatrix(model(e), named(e,'Group child').id)).toEqual([1,0,0,1,297,113])
  expect(worldMatrix(model(e), named(e,'Frame 1').id)).toEqual([1,0,0,1,12,30])
}))
