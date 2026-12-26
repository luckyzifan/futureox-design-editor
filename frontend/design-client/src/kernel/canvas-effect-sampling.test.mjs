import assert from 'node:assert/strict'
import test from 'node:test'
import { effectRepairBounds, needsEffectViewport, pageHasFilteredContent } from './canvas-effect-sampling.ts'

const node = (id, patch = {}) => ({ id, visible: true, children: [], effects: [], ...patch })
const effect = (kind = 'shadow', visible = true) => ({ kind, visible })
const document = nodes => ({
  nodes: Object.fromEntries(nodes.map(value => [value.id, value])),
  pages: [{ id: 'current', children: ['root'] }, { id: 'other', children: ['other-root'] }],
})

test('other-page effects do not disable the current page reusable zoom density', () => {
  const doc = document([node('root'), node('other-root', { effects: [effect()] })])
  assert.equal(pageHasFilteredContent(doc, 'current'), false)
  assert.equal(pageHasFilteredContent(doc, 'other'), true)
})

test('detached effect definitions do not change page sampling', () => {
  assert.equal(pageHasFilteredContent(document([node('root'), node('detached', { effects: [effect()] })]), 'current'), false)
})

test('hidden nodes and the complete subtree of hidden ancestors do not change page sampling', () => {
  const doc = document([
    node('root', { children: ['hidden', 'hidden-parent'] }),
    node('hidden', { visible: false, effects: [effect()] }),
    node('hidden-parent', { visible: false, children: ['visible-child'] }),
    node('visible-child', { effects: [effect('blur')] }),
  ])
  assert.equal(pageHasFilteredContent(doc, 'current'), false)
  doc.nodes['hidden-parent'].visible = true
  assert.equal(pageHasFilteredContent(doc, 'current'), true)
})

test('each visible filtering effect in nested page content preserves native-density scheduling', () => {
  for (const kind of ['blur', 'background-blur', 'shadow', 'inner-shadow', 'glass']) {
    const doc = document([node('root', { children: ['nested'] }), node('nested', { effects: [effect(kind)] })])
    assert.equal(pageHasFilteredContent(doc, 'current'), true, kind)
  }
})

test('disabled effects and unrelated material effects keep existing sampling eligibility', () => {
  const doc = document([node('root', { effects: [effect('shadow', false), effect('noise'), effect('texture')] })])
  assert.equal(pageHasFilteredContent(doc, 'current'), false)
})

test('offscreen effects remain conservative because shadow and blur support can reach the viewport', () => {
  const doc = document([node('root', { transform: [1, 0, 0, 1, 100000, 100000], effects: [effect()] })])
  assert.equal(pageHasFilteredContent(doc, 'current'), true)
})

test('unknown pages and missing child references are harmless', () => {
  const doc = document([node('root', { children: ['missing'] })])
  assert.equal(pageHasFilteredContent(doc, 'missing'), false)
  assert.equal(pageHasFilteredContent(doc, 'current'), false)
})

test('shared descendants and malformed cycles cannot cause unbounded traversal', () => {
  const doc = document([node('root', { children: ['child', 'child'] }), node('child', { children: ['root'] })])
  assert.equal(pageHasFilteredContent(doc, 'current'), false)
  doc.nodes.child.effects = [effect()]
  assert.equal(pageHasFilteredContent(doc, 'current'), true)
})


test('visible instances retain exact scheduling even with no authored children', () => {
  const doc = document([node('root', { instance: { componentId: 'detached-component' } }),
    node('detached-component', { effects: [effect('blur')] })])
  assert.equal(pageHasFilteredContent(doc, 'current'), true)
})
test('shared styles retain exact scheduling before kernel effect resolution', () => {
  const doc = document([node('root', { styleRefs: { effects: 'shared-effects' } })])
  assert.equal(pageHasFilteredContent(doc, 'current'), true)
})
test('hidden instances and style references do not affect visible page content', () => {
  const doc = document([node('root', { children: ['instance', 'styled'] }),
    node('instance', { visible: false, instance: { componentId: 'master' } }),
    node('styled', { visible: false, styleRefs: { effects: 'shared' } })])
  assert.equal(pageHasFilteredContent(doc, 'current'), false)
})

test('filtered history and clipped textures keep the canonical sampling domain', () => {
  const clip = { ...effect('texture'), texture: { clipToShape: true } }
  const leaf = node('leaf', { effects: [effect('background-blur'), clip] })
  assert.equal(needsEffectViewport(true, false, undefined, true), true)
  assert.equal(needsEffectViewport(true, false, undefined, false), false)
  assert.equal(needsEffectViewport(true, false, leaf, false), true)
  assert.equal(needsEffectViewport(true, true, leaf, true), false)
  assert.equal(needsEffectViewport(false, false, node('plain'), true), false)
  for (const fx of [{ ...clip, visible: false }, { ...clip, texture: { clipToShape: false } }]) {
    assert.equal(needsEffectViewport(true, false, node('leaf', { effects: [fx] }), false), false)
  }
  const damage = { x: 72, y: 408, w: 400, h: 912 }
  assert.deepEqual(effectRepairBounds(damage, 1918, 1804, true), { x: 0, y: 0, w: 1918, h: 1804 })
  assert.equal(effectRepairBounds(damage, 1918, 1804, false), damage)
  assert.equal(effectRepairBounds(damage, 4096, 2048, true), damage)
  assert.equal(effectRepairBounds(undefined, 1918, 1804, true), undefined)
})

test('filtered vector shadow and nested contour edits use the same sampling domain as undo and redo', () => {
  for (const shape of [
    node('button', { kind: 'vector', effects: [effect('shadow')] }),
    node('dots', { kind: 'vector', children: ['first', 'second'] }),
  ]) {
    assert.equal(needsEffectViewport(true, false, shape, false), true)
    assert.equal(needsEffectViewport(true, false, shape, true), true)
    assert.equal(needsEffectViewport(false, false, shape, false), false)
    assert.equal(needsEffectViewport(true, true, shape, false), false)
    assert.equal(needsEffectViewport(true, true, shape, true), false)
  }
  for (const shape of [node('plain', { kind: 'vector' }), node('label', { kind: 'text' }),
    node('off', { kind: 'vector', effects: [effect('shadow', false)] })])
    assert.equal(needsEffectViewport(true, false, shape, false), false)
})
