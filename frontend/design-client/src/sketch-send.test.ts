import { afterEach, expect, test } from 'vitest'
import { insertInstance, stampKeys } from './components'
import { installLibrary, prepareSketchLibrary } from './design-system'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { blank, node, uid } from './model'
import { setSketchNodeBinding } from './sketch-node-bindings'
import { revealSentLayers, sendSelection, sendSketchLayers, sendTargets, suggestedSendPage } from './sketch-send'

const editors: Editor[] = []
afterEach(() => {
  editors.splice(0).forEach(editor => editor.dispose())
  interfacePreference.reset()
})

function sample() {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  const doc = blank('Transfer'), from = doc.pages[0]
  from.name = 'Draft'
  const to = { id: uid(), name: 'Archive', children: [] as string[], background: from.background }
  doc.pages.push(to)
  const art = node('frame', -40, 50, 260, 180), block = node('rectangle', 10,20,60,40)
  const local = node('section',400,180,300,300), existing = node('frame',30,40,80,150)
  const graphic = node('frame',160,300,160,60), mark = node('frame',0,300,110,60)
  const remote = node('section',-300,-200,360,200), one = node('frame',50,50,80,100)
  const screen = node('frame',600,40,110,250)
  graphic.graphic = true
  mark.component = { properties:{}, variants:{} }
  art.children.push(block.id); local.children.push(existing.id); remote.children.push(one.id)
  from.children.push(art.id,local.id,mark.id,graphic.id)
  to.children.push(remote.id,screen.id)
  for (const n of [art,block,local,existing,graphic,mark,remote,one,screen]) doc.nodes[n.id] = n
  stampKeys(doc, mark.id)
  const placed = insertInstance(doc, mark.id, from.id, {x:10,y:100}, art.id)
  doc.prototype = { startNode: art.id, interactions: {
    [screen.id]: [{ trigger:'click', actions:[{kind:'navigate',target:art.id}] }],
  } }
  doc.schemaVersion = 38
  const editor = new Editor(doc)
  editors.push(editor)
  editor.select([art.id])
  return {editor, from, to, art, block, local, existing, graphic, remote, mark, placed}
}

test('same-page section grows from the existing left inset; no automatic page or selection jump', () => {
  const { editor, art, local, from } = sample(), before = editor.authoredDocument
  const done = sendSketchLayers(editor,sendSelection(editor)!,{id:local.id})!
  expect(editor.state.page).toBe(from.id)
  expect(editor.state.selection).toEqual([])
  expect(done.doc.nodes[art.id].transform.slice(4)).toEqual([160,40])
  expect(done.doc.nodes[local.id]).toMatchObject({width:450,height:300})
  editor.undo()
  expect(editor.authoredDocument).toEqual(before)
  expect(revealSentLayers(editor,done,{width:700,height:600})).toBe(false)
})

// Actual 2026.4.1 preview of a reverse-clicked Art + Decoration
// selection. Archive spans (-300,-200)..(710,290). Remote starts
// with a single 80 × 100 child at (50,50).
test.each(['page','section'] as const)('multiple layers tile in a row in a different %s', where => {
  const {editor,from,to,art,graphic,remote} = sample()
  editor.select([graphic.id,art.id])
  const before = editor.authoredDocument
  const done = sendSketchLayers(editor,sendSelection(editor)!,{id:where==='page'?to.id:remote.id})!
  expect(editor.state.page).toBe(from.id)
  expect(editor.state.selection).toEqual([])
  expect(done.roots).toEqual([art.id,graphic.id])
  expect(done.doc.nodes[art.id].transform.slice(4)).toEqual(where==='page'?[810,-200]:[180,50])
  expect(done.doc.nodes[graphic.id].transform.slice(4)).toEqual(where==='page'?[1170,-200]:[490,50])
  expect(done.doc.prototype).toEqual(before.prototype)
  expect(revealSentLayers(editor,done,{width:700,height:600})).toBe(true)
  expect(editor.state.page).toBe(to.id)
  expect(editor.state.selection).toEqual(done.roots)
  editor.undo()
  expect(editor.state.page).toBe(from.id)
  expect(editor.authoredDocument).toEqual(before)
  expect(editor.canUndo).toBe(false)
})

test('new section page and moved tree are one transaction; stale and invalid requests are inert', () => {
  const {editor,from,local,existing,art} = sample(), before = editor.authoredDocument
  editor.select([local.id])
  const owner = sendSelection(editor)!
  expect(suggestedSendPage(owner,true)).toBe(local.name)
  expect(sendTargets(editor,owner).some(t=>t.id===local.id || t.id===existing.id)).toBe(false)
  for (const target of [{id:local.id},{id:from.id},{newPage:' '}])
    expect(sendSketchLayers(editor,owner,target)).toBeUndefined()
  expect(editor.authoredDocument).toBe(before)
  editor.select([art.id])
  expect(sendSketchLayers(editor,owner,{newPage:'Stale'})).toBeUndefined()
  editor.select([local.id])
  const done = sendSketchLayers(editor,sendSelection(editor)!,{newPage:'Sections'})!
  expect(done.doc.pages.map(p=>p.name)).toEqual(['Draft','Sections','Archive'])
  expect(done.doc.nodes[local.id].transform.slice(4)).toEqual([0,0])
  expect(done.doc.nodes[existing.id].transform.slice(4)).toEqual([30,40])
  editor.undo()
  expect(editor.authoredDocument).toEqual(before)
  expect(editor.canUndo).toBe(false)
})

test.each(['Archive','Symbols','Components','组件'])('component page respects %s and live instance IDs', name => {
  const {editor,mark,placed} = sample()
  editor.change('Page name',d=> {d.pages[1].name = name})
  editor.select([mark.id])
  const before = editor.authoredDocument
  const done = sendSketchLayers(editor,sendSelection(editor)!,{components:true})!
  expect(done.doc.pages.length).toBe(name==='Archive'?3:2)
  expect(done.doc.pages.at(-1)!.children).toContain(mark.id)
  expect(done.doc.nodes[placed].instance?.componentId).toBe(mark.id)
  editor.undo()
  expect(editor.authoredDocument).toEqual(before)
})

test('mixed locks, nested or derived layers, foreign sources and Figma cannot send', () => {
  const {editor,art,block,placed,local,mark} = sample()
  editor.change('Guard', doc => {
    doc.nodes[local.id].locked = true
    setSketchNodeBinding(doc, doc.nodes[mark.id], 'sketchForeignLibraryID', uid())
  })
  for (const selection of [[block.id], [placed], [art.id,local.id], [mark.id]]) {
    editor.set({selection}); expect(sendSelection(editor)).toBeUndefined()
  }
  editor.select([art.id])
  const before = editor.authoredDocument, request = sendSelection(editor)!
  expect(sendSketchLayers(editor,request,{id:local.id})).toBeUndefined()
  interfacePreference.set({uiMode:'figma'})
  expect(sendSketchLayers(editor,request,{newPage:'Wrong mode'})).toBeUndefined()
  expect(editor.authoredDocument).toBe(before)
})

test('the page managed by an installed library is never a destination', async () => {
  const { editor, art } = sample()
  const library = sample().editor.authoredDocument
  const release = await prepareSketchLibrary(library, editor.authoredDocument)
  expect(editor.change('Install library', draft => installLibrary(draft, release)).status).toBe('committed')
  editor.select([art.id])
  const doc = editor.authoredDocument, managed = doc.designSystem!.libraries[release.id].pageId!
  expect(managed).toBeTruthy()
  const selection = sendSelection(editor)!
  expect(sendTargets(editor, selection).some(target => target.page === managed)).toBe(false)
  expect(sendSketchLayers(editor, selection, { id: managed })).toBeUndefined()
  expect(editor.authoredDocument).toBe(doc)
})
