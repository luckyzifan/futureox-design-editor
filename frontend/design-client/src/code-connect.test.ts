import { beforeEach, describe, expect, test } from 'vitest'
import {
  CODE_CONNECT_LABELS,
  CODE_CONNECT_LIMITS,
  clearCodeConnectStore,
  codeConnectMappingKey,
  codeConnectSelectionTarget,
  codeConnectTargetForNode,
  collectCodeConnectTargets,
  listCodeConnectMappings,
  removeCodeConnectMapping,
  saveCodeConnectMapping,
  subscribeCodeConnectStore,
  type CodeConnectTarget,
} from './code-connect'
import { blank, node, type DesignDocument } from './model'

function componentNode(name: string): ReturnType<typeof node> {
  const item = node('frame')
  item.name = name
  item.component = { variants: {}, properties: {} }
  return item
}

function instanceNode(name: string, componentId: string): ReturnType<typeof node> {
  const item = node('frame')
  item.name = name
  item.instance = { componentId, overrides: {}, propertyValues: {} }
  return item
}

function fixture(): { doc: DesignDocument; button: ReturnType<typeof node>; card: ReturnType<typeof node>; instance: ReturnType<typeof node>; child: ReturnType<typeof node> } {
  const doc = blank('Code Connect fixture')
  const button = componentNode('Button')
  const card = componentNode('Card')
  const instance = instanceNode('Button instance', button.id)
  const child = node('rectangle')
  child.name = 'Label background'
  instance.children = [child.id]
  const plain = node('rectangle')
  plain.name = 'Plain'
  doc.nodes = {
    [button.id]: button,
    [card.id]: card,
    [instance.id]: instance,
    [child.id]: child,
    [plain.id]: plain,
  }
  doc.pages[0].children = [button.id, card.id, instance.id, plain.id]
  return { doc, button, card, instance, child }
}

const draft = (nodeId: string, overrides: Partial<Parameters<typeof saveCodeConnectMapping>[1]> = {}) => ({
  nodeId,
  label: 'React',
  componentName: 'Button',
  source: "import { Button } from './Button'",
  snippet: 'export function Button() { return <button /> }',
  ...overrides,
})

describe('local Code Connect targets', () => {
  test('lists main components, component sets, and instances but not plain layers', () => {
    const { doc, button, card, instance } = fixture()
    const set = componentNode('Button set')
    set.componentSet = true
    doc.nodes[set.id] = set
    doc.pages[0].children.push(set.id)
    const result = collectCodeConnectTargets(doc)
    expect(result.total).toBe(4)
    expect(result.truncated).toBe(false)
    expect(result.targets.map(target => [target.nodeId, target.name, target.role, target.componentId])).toEqual([
      [button.id, 'Button', 'component', button.id],
      [card.id, 'Card', 'component', card.id],
      [instance.id, 'Button instance', 'instance', button.id],
      [set.id, 'Button set', 'component', set.id],
    ])
    expect(codeConnectTargetForNode(doc, doc.pages[0].children[doc.pages[0].children.length - 2])).toBeNull()
  })

  test('bounds the target list and reports truncation', () => {
    const doc = blank('Bounded targets')
    const ids: string[] = []
    for (let index = 0; index < CODE_CONNECT_LIMITS.maxTargets + 5; index++) {
      const item = componentNode(`Component ${index}`)
      doc.nodes[item.id] = item
      ids.push(item.id)
    }
    doc.pages[0].children = ids
    const result = collectCodeConnectTargets(doc)
    expect(result.targets).toHaveLength(CODE_CONNECT_LIMITS.maxTargets)
    expect(result.total).toBe(CODE_CONNECT_LIMITS.maxTargets + 5)
    expect(result.truncated).toBe(true)
    expect(collectCodeConnectTargets(doc, 3)).toMatchObject({ targets: { length: 3 }, truncated: true })
  })

  test('selection context resolves a selected component, instance, and descendant', () => {
    const { doc, button, instance, child } = fixture()
    expect(codeConnectSelectionTarget(doc, [button.id])).toMatchObject({ nodeId: button.id, role: 'component' })
    expect(codeConnectSelectionTarget(doc, [instance.id])).toMatchObject({ nodeId: instance.id, role: 'instance', componentId: button.id })
    expect(codeConnectSelectionTarget(doc, [child.id])).toMatchObject({ nodeId: instance.id, role: 'instance', componentId: button.id })
    expect(codeConnectSelectionTarget(doc, [doc.pages[0].children[3]])).toBeNull()
  })
})

describe('session-local Code Connect mappings', () => {
  beforeEach(() => {
    clearCodeConnectStore()
  })

  test('saves, lists, updates, moves, and removes mappings per document', () => {
    const { doc, button, instance } = fixture()
    let notifications = 0
    const unsubscribe = subscribeCodeConnectStore(() => { notifications += 1 })
    try {
      const added = saveCodeConnectMapping(doc, draft(button.id))
      expect(added).toMatchObject({ ok: true, created: true, mapping: { nodeId: button.id, componentId: button.id, label: 'React', snippet: draft(button.id).snippet } })
      const instanceAdded = saveCodeConnectMapping(doc, draft(instance.id, { componentName: 'IconButton', label: 'Vue' }))
      expect(instanceAdded).toMatchObject({ ok: true, mapping: { nodeId: instance.id, componentId: button.id, label: 'Vue' } })
      expect(listCodeConnectMappings(doc.id)).toHaveLength(2)
      expect(listCodeConnectMappings('another-document')).toEqual([])
      expect(notifications).toBe(2)

      const same = saveCodeConnectMapping(doc, draft(button.id))
      expect(same).toMatchObject({ ok: true, created: false })
      expect(notifications).toBe(2)

      const key = codeConnectMappingKey(button.id, 'React')
      const edited = saveCodeConnectMapping(doc, draft(button.id, { componentName: 'PrimaryButton', source: "import { PrimaryButton } from './PrimaryButton'" }), { originalKey: key })
      expect(edited).toMatchObject({ ok: true, created: false, mapping: { componentName: 'PrimaryButton' } })
      expect(listCodeConnectMappings(doc.id).find(item => item.nodeId === button.id && item.label === 'React')?.componentName).toBe('PrimaryButton')

      const moved = saveCodeConnectMapping(doc, draft(button.id, { label: 'Svelte' }), { originalKey: key })
      expect(moved).toMatchObject({ ok: true, created: true, mapping: { label: 'Svelte' } })
      expect(listCodeConnectMappings(doc.id).some(item => item.nodeId === button.id && item.label === 'React')).toBe(false)
      expect(listCodeConnectMappings(doc.id).some(item => item.nodeId === button.id && item.label === 'Svelte')).toBe(true)

      expect(removeCodeConnectMapping(doc.id, codeConnectMappingKey(instance.id, 'Vue'))).toBe(true)
      expect(removeCodeConnectMapping(doc.id, codeConnectMappingKey(instance.id, 'Vue'))).toBe(false)
      expect(listCodeConnectMappings(doc.id)).toHaveLength(1)
    } finally {
      unsubscribe()
    }
  })

  test('validates node identity and mirrored field bounds', () => {
    const { doc, button } = fixture()
    const plainId = doc.pages[0].children[3]
    expect(saveCodeConnectMapping(doc, draft('missing'))).toEqual({ ok: false, code: 'not_found', field: 'nodeId' })
    expect(saveCodeConnectMapping(doc, draft(plainId))).toEqual({ ok: false, code: 'not_a_component', field: 'nodeId' })
    expect(saveCodeConnectMapping(doc, draft(''))).toEqual({ ok: false, code: 'invalid_field', field: 'nodeId' })
    expect(saveCodeConnectMapping(doc, draft(button.id, { label: '   ' }))).toEqual({ ok: false, code: 'invalid_field', field: 'label' })
    expect(saveCodeConnectMapping(doc, draft(button.id, { componentName: '' }))).toEqual({ ok: false, code: 'invalid_field', field: 'componentName' })
    expect(saveCodeConnectMapping(doc, draft(button.id, { source: '  ' }))).toEqual({ ok: false, code: 'invalid_field', field: 'source' })
    expect(saveCodeConnectMapping(doc, draft(button.id, { label: 'x'.repeat(CODE_CONNECT_LIMITS.maxLabel + 1) }))).toEqual({ ok: false, code: 'invalid_field', field: 'label' })
    expect(saveCodeConnectMapping(doc, draft(button.id, { componentName: 'x'.repeat(CODE_CONNECT_LIMITS.maxComponentName + 1) }))).toEqual({ ok: false, code: 'invalid_field', field: 'componentName' })
    expect(saveCodeConnectMapping(doc, draft(button.id, { source: 'x'.repeat(CODE_CONNECT_LIMITS.maxSource + 1) }))).toEqual({ ok: false, code: 'invalid_field', field: 'source' })
    expect(saveCodeConnectMapping(doc, draft(button.id, { snippet: 'x'.repeat(CODE_CONNECT_LIMITS.maxSnippet + 1) }))).toEqual({ ok: false, code: 'invalid_field', field: 'snippet' })
    expect(listCodeConnectMappings(doc.id)).toEqual([])

    expect(saveCodeConnectMapping(doc, draft(button.id, {
      label: 'x'.repeat(CODE_CONNECT_LIMITS.maxLabel),
      componentName: 'x'.repeat(CODE_CONNECT_LIMITS.maxComponentName),
      source: 'x'.repeat(CODE_CONNECT_LIMITS.maxSource),
      snippet: 'x'.repeat(CODE_CONNECT_LIMITS.maxSnippet),
    }))).toMatchObject({ ok: true })
  })

  test('reports conflicts for duplicate node+label keys and allows explicit replacement', () => {
    const { doc, button } = fixture()
    expect(saveCodeConnectMapping(doc, draft(button.id))).toMatchObject({ ok: true })
    expect(saveCodeConnectMapping(doc, draft(button.id, { source: "import { Other } from './Other'" }))).toEqual({ ok: false, code: 'mapping_conflict', field: 'label' })
    const replaced = saveCodeConnectMapping(doc, draft(button.id, { source: "import { Other } from './Other'" }), { replace: true })
    expect(replaced).toMatchObject({ ok: true, created: false, mapping: { source: "import { Other } from './Other'" } })
    expect(listCodeConnectMappings(doc.id)).toHaveLength(1)
  })

  test('bounds mappings per document and documents per session', () => {
    const { doc, button } = fixture()
    for (let index = 0; index < CODE_CONNECT_LIMITS.maxMappings; index++) {
      expect(saveCodeConnectMapping(doc, draft(button.id, { label: `Label ${index}` }))).toMatchObject({ ok: true })
    }
    expect(listCodeConnectMappings(doc.id)).toHaveLength(CODE_CONNECT_LIMITS.maxMappings)
    expect(saveCodeConnectMapping(doc, draft(button.id, { label: 'Overflow' }))).toEqual({ ok: false, code: 'limit_reached', field: 'nodeId' })
    const originalKey = codeConnectMappingKey(button.id, 'Label 0')
    expect(saveCodeConnectMapping(doc, draft(button.id, { label: 'Renamed at limit' }), { originalKey })).toMatchObject({ ok: true })
    expect(listCodeConnectMappings(doc.id).some(item => item.label === 'Renamed at limit')).toBe(true)

    for (let index = 0; index < CODE_CONNECT_LIMITS.maxDocuments; index++) {
      const other = blank(`Doc ${index}`)
      const item = componentNode('Chip')
      other.nodes[item.id] = item
      other.pages[0].children = [item.id]
      saveCodeConnectMapping(other, draft(item.id, { label: 'React' }))
    }
    // The oldest document was evicted when the session store reached its cap.
    expect(listCodeConnectMappings(doc.id)).toEqual([])
  })
})

test('target types and labels stay bounded constants', () => {
  const targets: CodeConnectTarget[] = []
  expect(targets).toHaveLength(0)
  expect(CODE_CONNECT_LIMITS.maxMappings).toBeLessThanOrEqual(2000)
  expect(CODE_CONNECT_LIMITS.maxSnippet).toBe(65536)
  expect(CODE_CONNECT_LABELS).toContain('React')
  expect(CODE_CONNECT_LABELS).toContain('Vue')
})
