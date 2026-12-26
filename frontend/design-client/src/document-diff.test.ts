import { expect, test } from 'vitest'
import { emptySystem } from './design-system'
import { blank, node, paint } from './model'
import { diffDocuments } from './document-diff'

test('stable IDs classify additions, removals, movement, text and style field values', () => {
  const a = blank(), text = node('text'), removed = node('rectangle'), added = node('ellipse')
  text.text = 'Before'; text.fills = [paint('#ff0000')]
  a.nodes = { [text.id]: text, [removed.id]: removed }; a.pages[0].children = [text.id, removed.id]
  const b = structuredClone(a)
  b.nodes[text.id].text = 'After'; b.nodes[text.id].fills[0].color = '#0000ff'
  b.nodes[text.id].transform[4] = 42
  delete b.nodes[removed.id]; b.nodes[added.id] = added; b.pages[0].children = [added.id, text.id]
  const changes = diffDocuments(a, b)
  expect(changes).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: text.id, kind: 'text', before: 'Before', after: 'After' }),
    expect.objectContaining({ id: text.id, kind: 'style', field: '填充.0.color', before: '#ff0000', after: '#0000ff' }),
    expect.objectContaining({ id: text.id, kind: 'move', field: '位置 / 变换.X', after: '42' }),
    expect.objectContaining({ id: removed.id, kind: 'delete' }),
    expect.objectContaining({ id: added.id, kind: 'add' }),
  ]))
  // Adding and removing siblings must not report the unchanged text layer as moved.
  expect(changes.some(change => change.id === text.id && change.field === '所属容器 / 顺序')).toBe(false)
  expect(diffDocuments(a, structuredClone(a))).toEqual([])
})
test('asset payloads never appear in diff; key ordering is immaterial', () => {
  const a = blank(), n = node('rectangle'); n.fills = [paint()]; n.fills[0].image = 'short-secret-image'
  a.nodes[n.id] = n; a.pages[0].children = [n.id]
  const b = structuredClone(a); b.nodes[n.id].fills[0].image = 'different-secret-image'
  b.fonts = { test: { family: 'Test', data: 'secret-font-payload' } }
  const report = JSON.stringify(diffDocuments(a, b))
  expect(report).not.toContain('secret'); expect(report).toContain('字体资源'); expect(report).toContain('资源内容已省略')
  const c = structuredClone(a); c.nodes[n.id] = Object.fromEntries(Object.entries(n).reverse()) as typeof n
  expect(diffDocuments(a, c)).toEqual([])
})
test('reordered node keys still report changed fields, parent moves and added pages', () => {
  const a = blank(), first = node('rectangle'), second = node('ellipse')
  a.nodes = { [first.id]: first, [second.id]: second }; a.pages[0].children = [first.id, second.id]
  const b = structuredClone(a)
  b.nodes[second.id] = Object.fromEntries(Object.entries(b.nodes[second.id]).reverse()) as typeof second
  b.nodes[second.id].name = 'Moved child'; b.nodes[second.id].opacity = 0.25
  b.pages[0].children = [second.id, first.id]
  b.pages.push({ id: 'page-2', name: 'Page 2', children: [], background: '#ffffff' })
  expect(diffDocuments(a, b)).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: second.id, field: '名称', after: 'Moved child' }),
    expect.objectContaining({ id: second.id, field: '不透明度', after: '0.25' }),
    expect.objectContaining({ id: first.id, kind: 'move', field: '所属容器 / 顺序' }),
    expect.objectContaining({ id: 'page-2', kind: 'add', field: '页面' }),
  ]))
  // A single sibling swap reports the one moved layer, not every shifted sibling.
  expect(diffDocuments(a, b).filter(change => change.field === '所属容器 / 顺序')).toHaveLength(1)
})

test.each(['data','image','bytes','fonts','Theme.data.red'])('resource-like token name %s preserves actual values', name => {
  const a = blank()
  a.designSystem = emptySystem()
  a.designSystem.variables.data = {name,kind:'color',collection:'theme',values:{Default:'#111111'}}
  const b = structuredClone(a)
  b.designSystem!.variables.data.values.Default = '#222222'
  const changes = diffDocuments(a,b)
  expect(changes).toHaveLength(1)
  expect(changes[0]).toMatchObject({before:'#111111',after:'#222222'})
  expect(changes[0].field).toContain(name)
})
