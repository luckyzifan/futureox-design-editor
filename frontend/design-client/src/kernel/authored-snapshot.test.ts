import { serializeDocumentJson } from '../document-compact-json'
import { expect, test } from 'vitest'
import { blank, node } from '../model'
import { applyDocumentPatch, equalValue } from '../document-patch'
import { readAuthoredPatch, readAuthoredSnapshot } from './authored-snapshot'

test('identical validated envelopes share authored records while edits stay isolated',()=>{
  const doc=blank(),a=node('rectangle',0,0,20,20),b=node('rectangle',40,0,20,20)
  doc.nodes={[a.id]:a,[b.id]:b};doc.pages[0].children=[a.id,b.id]
  const json=JSON.stringify(doc),canvas=readAuthoredSnapshot(json)
  const interaction=readAuthoredSnapshot(json,{json,document:canvas})
  expect(interaction).toBe(canvas)
  const patch={nodes:{[a.id]:{...a,transform:[1,0,0,1,12.375,0] as typeof a.transform}},fields:{}}
  const committed=applyDocumentPatch(canvas,patch),posed=applyDocumentPatch(interaction,patch)
  expect(committed.nodes[b.id]).toBe(posed.nodes[b.id]);expect(equalValue(committed,posed)).toBe(true)
  expect(canvas.nodes[a.id].transform[4]).toBe(0)
  const changed=JSON.stringify({...doc,name:'another revision'})
  expect(readAuthoredSnapshot(changed,{json,document:canvas})).not.toBe(canvas)
  expect(()=>readAuthoredSnapshot('',{json:'',document:canvas})).toThrow()
})

test('a native compact resize restores authored defaults and preserves deletions', () => {
  const doc = blank()
  const board = node('frame', 0, 0, 100, 100)
  const removed = node('rectangle', 5, 5, 20, 20)
  doc.nodes = { [board.id]: board, [removed.id]: removed }
  doc.pages[0].children = [board.id]
  const next = { ...board, width: 112 }
  const patch = { nodes: { [board.id]: next, [removed.id]: null }, fields: {} }
  // The editor patch codec preserves explicit resets. The native compact
  // row codec can omit defaults. Both forms must restore the identical node.
  const resets = serializeDocumentJson(patch)
  expect(JSON.parse(resets).nodes[board.id].children).toEqual([])
  const compact = JSON.stringify({ ...patch, nodes: { ...patch.nodes, [board.id]: JSON.parse(serializeDocumentJson(next)) } })
  expect(JSON.parse(compact).nodes[board.id]).not.toHaveProperty('children')
  const full = applyDocumentPatch(doc, patch)
  expect(applyDocumentPatch(doc, readAuthoredPatch(resets))).toEqual(full)
  const restored = applyDocumentPatch(doc, readAuthoredPatch(compact))
  expect(restored).toEqual(full)
  expect(restored.nodes[board.id].children).toHaveLength(0)
  expect(restored.nodes[board.id].effects).toEqual([])
  expect(restored.nodes[removed.id]).toBeUndefined()
  expect(doc.nodes[board.id].width).toBe(100)
})
