import { expect, test } from 'vitest'
import { blank, node, paint } from './model'
import { emptySystem } from './design-system'
import { diffDocuments, equal } from './document-diff'

test('more than 100 variables still report the changed semantic name and value', () => {
  const before = blank()
  before.designSystem = emptySystem()
  before.designSystem.collections.theme = { name: 'Theme', modes: ['Light'], defaultMode: 'Light' }
  before.designSystem.activeModes.theme = 'Light'
  for (let index = 0; index < 105; index++) {
    before.designSystem.variables[`variable-${index}`] = {
      name: `scale/${index}`,
      collection: 'theme',
      kind: 'number',
      values: { Light: index },
    }
  }
  before.designSystem.variables['variable-42'].values.Light = 168
  const after = structuredClone(before)
  after.designSystem!.variables['variable-42'].values.Light = 999
  const changes = diffDocuments(before, after)
  expect(changes).toHaveLength(1)
  expect(changes[0].field).toContain('scale/42')
  expect(changes[0].field).not.toContain('designSystem.variables')
  expect(changes[0].before).toBe('168')
  expect(changes[0].after).toBe('999')
  expect(JSON.stringify(changes)).not.toContain('variable-42')
})

test('solid paint changes filter internal ids and unused gradient stops', () => {
  const before = blank(), rect = node('rectangle')
  const oldPaint = { ...paint('#3b82f6'), id: '11111111-1111-4111-8111-111111111111' }
  oldPaint.stops = [{ offset: 0, color: '#3b82f6' }, { offset: 1, color: '#3b82f6' }]
  rect.fills = [oldPaint]
  before.nodes[rect.id] = rect
  before.pages[0].children = [rect.id]
  const after = structuredClone(before)
  const newPaint = { ...paint('#ef4444'), id: '22222222-2222-4222-8222-222222222222' }
  newPaint.stops = [{ offset: 0, color: '#ef4444' }, { offset: 1, color: '#f5b8dc' }]
  after.nodes[rect.id].fills = [newPaint]
  const changes = diffDocuments(before, after)
  expect(changes).toEqual([
    expect.objectContaining({ id: rect.id, kind: 'style', field: '填充.0.color', before: '#3b82f6', after: '#ef4444' }),
  ])
  const report = JSON.stringify(changes)
  expect(report).not.toContain('11111111-1111-4111-8111-111111111111')
  expect(report).not.toContain('22222222-2222-4222-8222-222222222222')
  expect(report).not.toContain('stops')
})

test('transform changes are decomposed into readable position, rotation and scale values', () => {
  const before = blank(), rect = node('rectangle')
  rect.transform = [1, 0, 0, 1, 100, 100]
  before.nodes[rect.id] = rect
  before.pages[0].children = [rect.id]
  const moved = structuredClone(before)
  moved.nodes[rect.id].transform = [1, 0, 0, 1, 180, 130]
  expect(diffDocuments(before, moved)).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: rect.id, kind: 'move', field: '位置 / 变换.X', before: '100', after: '180' }),
    expect.objectContaining({ id: rect.id, kind: 'move', field: '位置 / 变换.Y', before: '100', after: '130' }),
  ]))
  expect(diffDocuments(before, moved).some(change => /位置 \/ 变换\.\d/.test(change.field))).toBe(false)
  const rotated = structuredClone(before)
  rotated.nodes[rect.id].transform = [0, 1, -1, 0, 100, 100]
  expect(diffDocuments(before, rotated)).toEqual(expect.arrayContaining([
    expect.objectContaining({ field: '位置 / 变换.旋转', before: '0', after: '90' }),
  ]))
  const scaled = structuredClone(before)
  scaled.nodes[rect.id].transform = [2, 0, 0, 2, 100, 100]
  expect(diffDocuments(before, scaled)).toEqual(expect.arrayContaining([
    expect.objectContaining({ field: '位置 / 变换.缩放.X', before: '1', after: '2' }),
    expect.objectContaining({ field: '位置 / 变换.缩放.Y', before: '1', after: '2' }),
  ]))
})

test('deep equality distinguishes empty arrays and empty objects', () => {
  expect(equal([], {})).toBe(false)
  expect(equal({}, [])).toBe(false)
  expect(equal([], [])).toBe(true)
  expect(equal({}, {})).toBe(true)
  expect(equal([1], { 0: 1 })).toBe(false)
  const before = blank(), rect = node('rectangle')
  ;(rect as unknown as Record<string, unknown>).custom = []
  before.nodes[rect.id] = rect
  before.pages[0].children = [rect.id]
  const after = structuredClone(before)
  ;(after.nodes[rect.id] as unknown as Record<string, unknown>).custom = {}
  expect(diffDocuments(before, after)).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: rect.id, field: 'custom', before: '0 项', after: '已设置' }),
  ]))
})

test('moving one sibling among 100 reports one move, not 100 shifted siblings', () => {
  const before = blank()
  const children = Array.from({ length: 100 }, (_, index) => {
    const child = node('rectangle', index * 10, 0, 8, 8)
    child.name = `Child ${index}`
    before.nodes[child.id] = child
    return child.id
  })
  before.pages[0].children = children
  const after = structuredClone(before)
  after.pages[0].children = [...children.slice(1, 50), children[0], ...children.slice(50)]
  const moves = diffDocuments(before, after).filter(change => change.field === '所属容器 / 顺序')
  expect(moves).toHaveLength(1)
  expect(moves[0].id).toBe(children[0])
})

test('arrays of paint objects match by stable id across reorder without leaking ids', () => {
  const before = blank(), rect = node('rectangle')
  const red = { ...paint('#ff0000'), id: 'paint-a' }
  const blue = { ...paint('#0000ff'), id: 'paint-b' }
  rect.fills = [red, blue]
  before.nodes[rect.id] = rect
  before.pages[0].children = [rect.id]
  const after = structuredClone(before)
  after.nodes[rect.id].fills = [after.nodes[rect.id].fills[1], after.nodes[rect.id].fills[0]]
  const changes = diffDocuments(before, after)
  expect(changes).toEqual([expect.objectContaining({ id: rect.id, field: '填充.顺序' })])
  expect(JSON.stringify(changes)).not.toContain('paint-a')
  expect(JSON.stringify(changes)).not.toContain('paint-b')
})
