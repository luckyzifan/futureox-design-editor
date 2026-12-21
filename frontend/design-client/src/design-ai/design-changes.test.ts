import { expect, test } from 'vitest'
import { Editor } from '../engine'
import { blank, defaultLayout, defaultSizing, effect, node, paint, type DesignDocument } from '../model'
import { emptySystem } from '../design-system'
import { captureCanvasSnapshot, diffCanvasSnapshots, revertDesignChange, revertDesignChanges } from './design-changes'

function setup() {
  const doc: DesignDocument = blank('Revert')
  // Variable bindings are a schema-4+ feature and need a design system variable.
  doc.schemaVersion = 4
  doc.designSystem = {
    ...emptySystem(),
    collections: { base: { name: 'Base', modes: ['light'], defaultMode: 'light' } },
    variables: { 'var-opacity': { name: 'Opacity', collection: 'base', kind: 'number', values: { light: 0.8 } } },
    activeModes: { base: 'light' },
  }
  const hero = node('frame', 0, 0, 320, 200)
  hero.name = 'Hero'
  const card = node('rectangle', 16, 16, 120, 80)
  card.name = 'Card'
  hero.children = [card.id]
  doc.nodes[hero.id] = hero
  doc.nodes[card.id] = card
  doc.pages[0].children = [hero.id]
  const editor = new Editor(doc)
  return { editor, heroId: hero.id, cardId: card.id }
}

test('a modified layer revert restores layout, sizing, constraints, effects, blend, bindings, and interactions', () => {
  const { editor, heroId } = setup()
  const before = captureCanvasSnapshot(editor)

  const outcome = editor.change('AI 自动布局与投影', draft => {
    const hero = draft.nodes[heroId]
    hero.layout = { ...defaultLayout(), mode: 'vertical', gap: 12 }
    hero.sizing = { ...defaultSizing(), width: 'hug' }
    hero.constraints = { horizontal: 'center', vertical: 'end' }
    hero.effects = [effect('shadow')]
    hero.blend = 'multiply'
    hero.clip = false
    hero.bindings = { opacity: 'var-opacity' }
    draft.prototype = { interactions: { [heroId]: [{ trigger: 'click', actions: [{ kind: 'navigate', target: heroId }] }] } }
  })
  expect(outcome.status, JSON.stringify(outcome)).toBe('committed')
  const after = captureCanvasSnapshot(editor)
  const diffs = diffCanvasSnapshots(before, after, 'design_batch_apply')
  const change = diffs.find(item => item.nodeId === heroId && item.changeType === 'modified')!
  expect(change).toBeTruthy()
  expect(change.props.some(prop => prop.field === 'attributes')).toBe(true)
  expect(change.props.some(prop => prop.field === 'interactions')).toBe(true)

  // Sanity: the AI change really landed.
  expect(editor.state.doc.nodes[heroId].effects).toHaveLength(1)

  expect(revertDesignChange(editor, change)).toBe(true)
  const hero = editor.state.doc.nodes[heroId]
  expect(hero.layout).toBeUndefined()
  expect(hero.sizing).toBeUndefined()
  expect(hero.constraints).toBeUndefined()
  expect(hero.effects).toEqual([])
  expect(hero.blend).toBe('normal')
  expect(hero.clip).toBe(true)
  expect(hero.bindings).toBeUndefined()
  expect(editor.state.doc.prototype?.interactions[heroId]).toBeUndefined()

  // One atomic history step: undo brings the whole AI change back, redo removes it again.
  editor.undo()
  expect(editor.state.doc.nodes[heroId].effects).toHaveLength(1)
  expect(editor.state.doc.nodes[heroId].layout?.mode).toBe('vertical')
  expect(editor.state.doc.prototype?.interactions[heroId]).toBeTruthy()
  editor.redo()
  expect(editor.state.doc.nodes[heroId].effects).toEqual([])
})

test('a modified revert drops AI-added children and reclaims reparented children safely', () => {
  const { editor, heroId } = setup()
  const before = captureCanvasSnapshot(editor)
  const extra = node('text', 8, 8, 200, 24)
  extra.name = 'AI Added'
  editor.change('AI 修改层级', draft => {
    draft.nodes[extra.id] = extra
    draft.nodes[heroId].children.push(extra.id)
    draft.nodes[heroId].name = 'Hero 改名'
  })
  const diffs = diffCanvasSnapshots(before, captureCanvasSnapshot(editor))
  const change = diffs.find(item => item.nodeId === heroId && item.changeType === 'modified')!
  expect(revertDesignChange(editor, change)).toBe(true)
  expect(editor.state.doc.nodes[heroId].name).toBe('Hero')
  expect(editor.state.doc.nodes[extra.id]).toBeUndefined()
  expect(editor.state.doc.nodes[heroId].children.every(id => !!editor.state.doc.nodes[id])).toBe(true)
})

test('one atomic transaction reverts the whole AI turn and behaves like one undo step', () => {
  const { editor, heroId, cardId } = setup()
  const before = captureCanvasSnapshot(editor)
  editor.change('AI 单轮多步', draft => {
    draft.nodes[heroId].name = 'Hero AI'
    draft.nodes[heroId].fills = [paint('#ff0000')]
    draft.nodes[cardId].effects = [effect('shadow')]
    draft.nodes[cardId].opacity = 0.4
  })
  const diffs = diffCanvasSnapshots(before, captureCanvasSnapshot(editor), 'design_batch_apply')
  expect(diffs.length).toBeGreaterThanOrEqual(2)

  const reverted = revertDesignChanges(editor, diffs)
  expect(reverted).toHaveLength(diffs.length)
  expect(editor.state.doc.nodes[heroId].name).toBe('Hero')
  expect(editor.state.doc.nodes[cardId].effects).toEqual([])
  expect(editor.state.doc.nodes[cardId].opacity).toBe(1)

  // The revert itself is a single history entry: undo restores the whole AI batch.
  editor.undo()
  expect(editor.state.doc.nodes[heroId].name).toBe('Hero AI')
  expect(editor.state.doc.nodes[cardId].effects).toHaveLength(1)
  expect(editor.state.doc.nodes[cardId].opacity).toBe(0.4)
  editor.redo()
  expect(editor.state.doc.nodes[heroId].name).toBe('Hero')
})
function parentCount(doc: DesignDocument, id: string) {
  let count = doc.pages.reduce((sum, page) => sum + page.children.filter(child => child === id).length, 0)
  for (const item of Object.values(doc.nodes)) {
    count += item.children.filter(child => child === id).length
  }
  return count
}

test('issue #4488: reverting an added AI container restores a pre-existing layer it captured instead of deleting it', () => {
  const doc = blank('Capture')
  const rect = node('rectangle', 20, 30, 100, 60)
  rect.name = 'User Rect A'
  doc.nodes[rect.id] = rect
  doc.pages[0].children = [rect.id]
  const editor = new Editor(doc)
  const before = captureCanvasSnapshot(editor)
  const frame = node('frame', 0, 0, 300, 200)
  frame.name = 'AI Container'
  editor.change('AI wrap layer', draft => {
    draft.nodes[frame.id] = frame
    draft.nodes[frame.id].children = [rect.id]
    draft.nodes[rect.id].transform[4] = 20
    draft.nodes[rect.id].transform[5] = 30
    draft.pages[0].children = [frame.id]
  })
  const diffs = diffCanvasSnapshots(before, captureCanvasSnapshot(editor), 'design_batch_apply')
  expect(diffs.some(item => item.changeType === 'added' && item.nodeId === frame.id)).toBe(true)
  expect(diffs.some(item => item.changeType === 'modified' && item.nodeId === rect.id)).toBe(true)

  revertDesignChanges(editor, diffs)
  expect(editor.state.doc.nodes[frame.id]).toBeUndefined()
  expect(editor.state.doc.nodes[rect.id]).toBeTruthy()
  expect(editor.state.doc.nodes[rect.id].name).toBe('User Rect A')
  expect(editor.state.doc.pages[0].children).toEqual([rect.id])
  expect(parentCount(editor.state.doc, rect.id)).toBe(1)
  editor.dispose()
})

test('issue #4488: reverting a single added container still restores a user layer moved into it', () => {
  const doc = blank('Capture Single')
  const rect = node('rectangle', 10, 10, 80, 40)
  rect.name = 'User Rect'
  doc.nodes[rect.id] = rect
  doc.pages[0].children = [rect.id]
  const editor = new Editor(doc)
  const before = captureCanvasSnapshot(editor)
  const frame = node('frame', 0, 0, 240, 160)
  frame.name = 'AI Wrap'
  editor.change('AI wrap', draft => {
    draft.nodes[frame.id] = frame
    draft.nodes[frame.id].children = [rect.id]
    draft.pages[0].children = [frame.id]
  })
  const diffs = diffCanvasSnapshots(before, captureCanvasSnapshot(editor))
  const added = diffs.find(item => item.changeType === 'added' && item.nodeId === frame.id)!
  expect(revertDesignChange(editor, added)).toBe(true)
  expect(editor.state.doc.nodes[frame.id]).toBeUndefined()
  expect(editor.state.doc.nodes[rect.id]).toBeTruthy()
  expect(editor.state.doc.pages[0].children).toEqual([rect.id])
  expect(parentCount(editor.state.doc, rect.id)).toBe(1)
  editor.dispose()
})

test('issue #4488: moving a layer between existing containers reverts without deleting or double-parenting it', () => {
  const doc = blank('Move')
  const containerA = node('frame', 0, 0, 240, 160)
  containerA.name = 'Container A'
  const containerB = node('frame', 300, 0, 240, 160)
  containerB.name = 'Container B'
  const rect = node('rectangle', 20, 20, 80, 40)
  rect.name = 'Moved Rect'
  containerA.children = [rect.id]
  doc.nodes[containerA.id] = containerA
  doc.nodes[containerB.id] = containerB
  doc.nodes[rect.id] = rect
  doc.pages[0].children = [containerA.id, containerB.id]
  const editor = new Editor(doc)
  const before = captureCanvasSnapshot(editor)
  editor.change('AI move layer', draft => {
    draft.nodes[containerA.id].children = []
    draft.nodes[containerB.id].children = [rect.id]
  })
  const diffs = diffCanvasSnapshots(before, captureCanvasSnapshot(editor))
  expect(diffs.some(item => item.nodeId === rect.id && item.changeType === 'modified')).toBe(true)
  revertDesignChanges(editor, [...diffs].reverse())
  expect(editor.state.doc.nodes[containerA.id].children).toEqual([rect.id])
  expect(editor.state.doc.nodes[containerB.id].children).toEqual([])
  expect(editor.state.doc.nodes[rect.id]).toBeTruthy()
  expect(parentCount(editor.state.doc, rect.id)).toBe(1)
  editor.dispose()
})

test('issue #4488: reverting deleted parent and child layers restores parents first with a single parent link', () => {
  const doc = blank('Delete Tree')
  const frame = node('frame', 0, 0, 300, 200)
  frame.name = 'Parent Frame'
  const child = node('rectangle', 16, 16, 80, 40)
  child.name = 'Child Layer'
  frame.children = [child.id]
  doc.nodes[frame.id] = frame
  doc.nodes[child.id] = child
  doc.pages[0].children = [frame.id]
  const editor = new Editor(doc)
  const before = captureCanvasSnapshot(editor)
  editor.change('AI delete tree', draft => {
    delete draft.nodes[child.id]
    delete draft.nodes[frame.id]
    draft.pages[0].children = []
  })
  const diffs = diffCanvasSnapshots(before, captureCanvasSnapshot(editor))
  expect(diffs.filter(item => item.changeType === 'deleted')).toHaveLength(2)
  // Pass the child before the parent to verify parent-first transaction ordering.
  const deleted = diffs.filter(item => item.changeType === 'deleted')
  const childItem = deleted.find(item => item.nodeId === child.id)!
  const parentItem = deleted.find(item => item.nodeId === frame.id)!
  revertDesignChanges(editor, [childItem, parentItem, ...diffs.filter(item => item.changeType !== 'deleted')])
  expect(editor.state.doc.nodes[frame.id]).toBeTruthy()
  expect(editor.state.doc.nodes[child.id]).toBeTruthy()
  expect(editor.state.doc.nodes[frame.id].children).toEqual([child.id])
  expect(editor.state.doc.pages[0].children).toEqual([frame.id])
  expect(parentCount(editor.state.doc, child.id)).toBe(1)
  editor.dispose()
})
