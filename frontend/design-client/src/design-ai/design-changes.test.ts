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