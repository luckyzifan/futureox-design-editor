import { parseDocumentJson, serializeDocumentJson } from './document-compact-json'
/// <reference types="node" />
import { beforeAll, test, expect } from 'vitest'
import { readFile } from 'node:fs/promises'
import { initializePicking, kernelLayout } from './kernel/picking'
import { componentFixture, originNode } from './component-fixtures'
import { Editor } from './engine'
import { dispatchEditorCommand } from './editor-commands'
import { blank, node, paint, validateDocument } from './model'
import { detachMissing, family, insertInstance, setOverride } from './components'
import { interfacePreference } from './interface-preference'
import { setSketchNodeBinding } from './sketch-node-bindings'
import { worldMatrix } from './geometry'
import { produceDraft } from './draft'
beforeAll(async () => {
  await initializePicking({
    wasm: new Uint8Array(
      await readFile(new URL('../public/kernel/design_kernel_bg.wasm', import.meta.url)),
    ),
    font: new Uint8Array(
      await readFile(new URL('../public/fonts/NotoSansSC.ttf', import.meta.url)),
    ),
  })
})

test('a disabled Sketch source override rejects an instance property write', () => {
  const previous = interfacePreference.getSnapshot()
  interfacePreference.set({ uiMode: 'sketch' })
  const doc = blank('Source override'), source = node('frame', 10, 10, 100, 60)
  const label = node('text', 10, 10, 80, 30)
  source.children = [label.id]
  source.component = { variants: {}, properties: {
    label: { name: 'Label', kind: 'text', targetKey: label.id, defaultValue: label.text },
  } }
  doc.nodes[source.id] = source
  doc.nodes[label.id] = label
  doc.pages[0].children = [source.id]
  const override = { _class: 'overrideProperty', overrideName: `${label.id}_stringValue`, canOverride: false }
  setSketchNodeBinding(doc, source, 'sketchOverrideProperties', JSON.stringify([override]))
  const instance = insertInstance(doc, source.id, doc.pages[0].id, { x: 160, y: 10 })
  const editor = new Editor(doc)
  try {
    const before = editor.authoredDocument
    editor.setComponentProperty(instance, 'label', 'A disabled property')
    expect(editor.authoredDocument).toBe(before)
    expect(editor.canUndo).toBe(false)
    editor.updateProperties([source.id], (layer, draft) =>
      setSketchNodeBinding(draft, layer, 'sketchOverrideProperties', JSON.stringify([{ ...override, canOverride: true }])))
    editor.setComponentProperty(instance, 'label', 'An enabled property')
    expect(editor.authoredDocument.nodes[instance].instance?.propertyValues.label).toBe('An enabled property')
  } finally {
    editor.dispose()
    interfacePreference.set(previous)
  }
})
function setup() {
  const { doc, ids } = componentFixture()
  return { e: new Editor(doc), ids }
}
test('dependency cleanup preserves resolved component identity when nothing is missing', () => {
  const { e } = setup()
  try {
    const before = e.state.doc
    const after = produceDraft(before, draft => { expect(detachMissing(before, draft)).toBe(false) })
    expect(after).toBe(before)
    for (const n of Object.values(before.nodes).filter(n => n.component)) {
      expect(after.nodes[n.id]).toBe(n)
      expect(after.nodes[n.id].component).toBe(n.component)
    }
  } finally { e.dispose() }
})
test.each(['missing-target', 'wrong-text-kind', 'missing-swap-definition'] as const)(
  'dependency cleanup still removes the actual %s property without touching other definitions', variant => {
    const { e, ids } = setup()
    try {
      const before = e.state.doc
      const property = variant === 'missing-swap-definition' ? ids.icon : ids.title
      const authored = produceDraft(before, draft => {
        const p = draft.nodes[ids.button].component!.properties[property]
        if (variant === 'missing-target') p.targetKey = 'missing-target'
        else if (variant === 'wrong-text-kind') draft.nodes[ids.label].kind = 'rectangle'
        else p.defaultValue = 'missing-component'
      })
      const after = produceDraft(authored, draft => { detachMissing(authored, draft) })
      expect(after.nodes[ids.button].component!.properties[property]).toBeUndefined()
      expect(authored.nodes[ids.button].component!.properties[property]).toBeDefined()
      expect(before.nodes[ids.button].component!.properties[property]).toBeDefined()
      expect(after.nodes[ids.iconB]).toBe(before.nodes[ids.iconB])
      expect(after.nodes[ids.iconB].component).toBe(before.nodes[ids.iconB].component)
      for (const key of Object.keys(authored.nodes[ids.button].component!.properties))
        if (key !== property) expect(after.nodes[ids.button].component!.properties[key]).toEqual(authored.nodes[ids.button].component!.properties[key])
    } finally { e.dispose() }
  },
)
test('real main-layer removal prunes its native property and one undo restores the complete document', () => {
  const { e, ids } = setup()
  try {
    const before = e.state.doc
    e.select([ids.label]); e.remove()
    const after = e.state.doc
    expect(after.nodes[ids.button].component!.properties[ids.title]).toBeUndefined()
    expect(after).toEqual(kernelLayout(after))
    expect(before.nodes[ids.button].component!.properties[ids.title]).toBeDefined()
    e.undo(); expect(e.state.doc).toEqual(before)
    e.redo(); expect(e.state.doc).toEqual(after)
  } finally { e.dispose() }
})
test('master edits propagate while text overrides remain local', () => {
  const { e, ids } = setup()
  e.setComponentProperty(ids.a, ids.title, '提交')
  e.update([ids.label], { text: '默认更新' })
  expect(originNode(e.state.doc, ids.a, e.state.doc.nodes[ids.label].componentKey!).text).toBe(
    '提交',
  )
  expect(originNode(e.state.doc, ids.b, e.state.doc.nodes[ids.label].componentKey!).text).toBe(
    '默认更新',
  )
  expect(e.state.doc.nodes[ids.button].component!.properties[ids.title].defaultValue).toBe(
    '默认更新',
  )
})
test('generic inspector edits capture overrides and reset restores the main style', () => {
  const { e, ids } = setup()
  const child = originNode(e.state.doc, ids.a, e.state.doc.nodes[ids.label].componentKey!)
  e.update([child.id], { fills: [paint('#ff0000')] })
  e.update([ids.label], { fills: [paint('#0000ff')] })
  expect(e.state.doc.nodes[child.id].fills[0].color).toBe('#ff0000')
  e.resetInstance(child.id)
  expect(e.state.doc.nodes[child.id].fills[0].color).toBe('#0000ff')
})
test('boolean and nested swap properties affect layout and rendered references', () => {
  const { e, ids } = setup()
  const width = e.state.doc.nodes[ids.a].width
  e.setComponentProperty(ids.a, ids.show, false)
  expect(e.state.doc.nodes[ids.a].width).toBeLessThan(width)
  e.setComponentProperty(ids.a, ids.icon, ids.iconB)
  const slot = originNode(e.state.doc, ids.a, e.state.doc.nodes[ids.slot].componentKey!)
  expect(slot.instance!.componentId).toBe(ids.iconB)
  e.undo()
  expect(
    originNode(e.state.doc, ids.a, e.state.doc.nodes[ids.slot].componentKey!).instance!.componentId,
  ).toBe(ids.iconA)
})
test('variants keep overrides, stable descendant IDs and placement', () => {
  const { e, ids } = setup()
  e.setComponentProperty(ids.a, ids.title, '实例覆盖')
  const key = e.state.doc.nodes[ids.label].componentKey!,
    before = originNode(e.state.doc, ids.a, key).id
  const variant = e.addVariant(ids.button)
  expect(e.state.doc.nodes[variant].component).toBeTruthy()
  e.update([variant], { fills: [paint('#ffccee')] })
  e.swapInstance(ids.a, variant)
  expect(e.state.doc.nodes[ids.a].instance!.componentId).toBe(variant)
  expect(originNode(e.state.doc, ids.a, key).id).toBe(before)
  expect(e.state.doc.nodes[before].text).toBe('实例覆盖')
  expect(e.state.doc.nodes[ids.a].transform[4]).toBe(350)
  expect(e.state.doc.nodes[ids.a].fills[0].color).toBe('#ffccee')
  e.undo()
  expect(e.state.doc.nodes[ids.a].instance!.componentId).toBe(ids.button)
  expect(family(e.state.doc, variant)).toBeTruthy()
})
test('master structure additions and removal do not leave unreachable nodes', () => {
  const { e, ids } = setup()
  const labelKey = e.state.doc.nodes[ids.label].componentKey!,
    old = originNode(e.state.doc, ids.a, labelKey).id
  e.select([ids.label])
  e.remove()
  expect(e.state.doc.nodes[old]).toBeUndefined()
  expect(() => validateDocument(e.state.doc)).not.toThrow()
  e.undo()
  expect(e.state.doc.nodes[old]).toBeTruthy()
  const added = e.add('rectangle', { x: 0, y: 0, width: 12, height: 12 }, ids.button)
  expect(originNode(e.state.doc, ids.a, added)).toBeTruthy()
})
test('instance structure edits are rejected atomically; deleting a child hides it', () => {
  const { e, ids } = setup()
  const before = e.state.doc
  e.add('rectangle', { x: 0, y: 0, width: 5, height: 5 }, ids.a)
  expect(e.state.doc).toBe(before)
  const child = originNode(e.state.doc, ids.a, e.state.doc.nodes[ids.label].componentKey!)
  e.select([child.id])
  e.remove()
  expect(e.state.doc.nodes[child.id].visible).toBe(false)
  expect(e.state.doc.nodes[ids.label].visible).toBe(true)
})
test('detach stops propagation and undo restores links', () => {
  const { e, ids } = setup()
  e.detachInstance(ids.a)
  expect(e.state.doc.nodes[ids.a].instance).toBeUndefined()
  expect(Object.values(e.state.doc.nodes).some((n) => n.instanceOrigin?.owner === ids.a)).toBe(
    false,
  )
  e.undo()
  expect(e.state.doc.nodes[ids.a].instance).toBeTruthy()
})
test('deleting a master preserves appearances and undo restores all references', () => {
  const { e, ids } = setup()
  e.select([ids.iconA])
  e.remove()
  expect(e.state.doc.nodes[ids.iconA]).toBeUndefined()
  expect(e.state.doc.nodes[ids.slot].instance).toBeUndefined()
  expect(e.state.doc.nodes[ids.a].instance).toBeTruthy()
  expect(() => validateDocument(e.state.doc)).not.toThrow()
  e.undo()
  expect(e.state.doc.nodes[ids.iconA].component).toBeTruthy()
  expect(e.state.doc.nodes[ids.slot].instance).toBeTruthy()
})
test('duplicate masters creates instances and cross-document paste imports dependencies', () => {
  const { e, ids } = setup()
  e.select([ids.button])
  e.duplicate()
  expect(e.state.doc.nodes[e.state.selection[0]].instance!.componentId).toBe(ids.button)
  e.select([ids.a])
  e.copy()
  e.load(blank('目标文件'))
  e.paste()
  expect(e.state.doc.nodes[e.state.selection[0]].instance!.componentId).toBe(ids.button)
  expect(e.state.doc.nodes[ids.iconA].component).toBeTruthy()
  expect(() => validateDocument(e.state.doc)).not.toThrow()
})
test('component serialization is idempotent and returns to the same pixels after reload', () => {
  const { e } = setup()
  const saved = serializeDocumentJson(e.state.doc)
  e.load(parseDocumentJson(saved))
  expect(serializeDocumentJson(e.state.doc)).toBe(saved)
  expect(serializeDocumentJson(kernelLayout(e.state.doc))).toBe(saved)
})
test('circular component dependencies fail without replacing the current document', () => {
  const { e, ids } = setup()
  const before = e.state.doc
  e.insertComponent(ids.button, { x: 0, y: 0 }, ids.button)
  expect(e.state.doc).toBe(before)
  expect(e.state.message).toMatch(/Cyclic/)
})

test('variant families and non-default nested swaps survive cross-document paste', () => {
  const { e, ids } = setup()
  const variant = e.addVariant(ids.button)
  e.swapInstance(ids.a, variant)
  e.setComponentProperty(ids.a, ids.icon, ids.iconB)
  e.select([ids.a])
  e.copy()
  e.load(blank('跨文件变体'))
  e.paste()
  const inserted = e.state.doc.nodes[e.state.selection[0]]
  expect(inserted.instance?.componentId).toBe(variant)
  expect(family(e.state.doc, variant)).toBeTruthy()
  expect(e.state.doc.nodes[ids.iconB]?.component).toBeTruthy()
  expect(() => validateDocument(e.state.doc)).not.toThrow()
})
test('copying an instance child creates an independently editable layer', () => {
  const { e, ids } = setup()
  const label = originNode(e.state.doc, ids.a, e.state.doc.nodes[ids.label].componentKey!)
  e.select([label.id])
  e.copy()
  e.paste()
  const pasted = e.state.doc.nodes[e.state.selection[0]]
  expect(pasted.instanceOrigin).toBeUndefined()
  expect(pasted.text).toBe(label.text)
})
test('swapping independent components remaps overrides by layer names and reset stays reset', () => {
  const { e, ids } = setup()
  const d = e.state.doc,
    other = node('frame', 200, 300, 200, 60),
    label = node('text', 10, 10, 100, 30)
  label.name = '标题'
  label.text = '另一个默认'
  other.children = [label.id]
  e.change('添加独立组件', (next) => {
    next.nodes[other.id] = other
    next.nodes[label.id] = label
    next.pages[0].children.push(other.id)
  })
  e.select([other.id])
  const target = e.createComponent()
  const old = originNode(e.state.doc, ids.a, d.nodes[ids.label].componentKey!)
  e.update([old.id], { fills: [paint('#ff0000')] })
  e.swapInstance(ids.a, target)
  const current = originNode(e.state.doc, ids.a, e.state.doc.nodes[label.id].componentKey!)
  expect(current.fills[0].color).toBe('#ff0000')
  e.resetInstance(current.id)
  e.swapInstance(ids.a, ids.button)
  expect(originNode(e.state.doc, ids.a, d.nodes[ids.label].componentKey!).fills[0].color).toBe(
    d.nodes[ids.label].fills[0].color,
  )
})

test('editing one nested property does not freeze another property inherited from the main component', () => {
  const { e, ids } = setup()
  const star = e.state.doc.nodes[ids.iconA].children[0]
  e.exposeComponentProperty(star, 'boolean', '显示星形')
  const text = e.add('text', { x: 0, y: 0, width: 30, height: 20 }, ids.iconA)
  e.update([text], { name: '图标文字', text: '默认' })
  e.exposeComponentProperty(text, 'text', '图标文案')
  const props = e.state.doc.nodes[ids.iconA].component!.properties,
    show = Object.keys(props).find((id) => props[id].name === '显示星形')!,
    caption = Object.keys(props).find((id) => props[id].name === '图标文案')!
  e.setComponentProperty(ids.slot, show, true)
  const nested = originNode(e.state.doc, ids.a, e.state.doc.nodes[ids.slot].componentKey!)
  e.setComponentProperty(nested.id, caption, '局部')
  e.setComponentProperty(ids.slot, show, false)
  const prefix = e.state.doc.nodes[ids.slot].componentKey!
  expect(
    originNode(e.state.doc, ids.a, `${prefix}/${e.state.doc.nodes[star].componentKey!}`).visible,
  ).toBe(false)
  expect(
    originNode(e.state.doc, ids.a, `${prefix}/${e.state.doc.nodes[text].componentKey || text}`)
      .text,
  ).toBe('局部')
})

test('deleting an override-selected nested component detaches only affected instances and keeps appearance', () => {
  const { e, ids } = setup()
  e.setComponentProperty(ids.a, ids.icon, ids.iconB)
  const beforeWidth = e.state.doc.nodes[ids.a].width
  e.select([ids.iconB])
  e.remove()
  expect(e.state.doc.nodes[ids.iconB]).toBeUndefined()
  expect(e.state.doc.nodes[ids.a].instance).toBeUndefined()
  expect(e.state.doc.nodes[ids.b].instance).toBeTruthy()
  expect(e.state.doc.nodes[ids.a].width).toBe(beforeWidth)
  expect(() => validateDocument(e.state.doc)).not.toThrow()
  e.undo()
  expect(e.state.doc.nodes[ids.a].instance?.propertyValues[ids.icon]).toBe(ids.iconB)
})

test('removing a default nested master does not erase an alternate swap override', () => {
  const { e, ids } = setup()
  e.setComponentProperty(ids.a, ids.icon, ids.iconB)
  e.select([ids.iconA])
  e.remove()
  expect(e.state.doc.nodes[ids.a].instance).toBeUndefined()
  expect(e.state.doc.nodes[ids.b].instance).toBeTruthy()
  const descendants: string[] = []
  const walk = (id: string) => {
    descendants.push(id)
    e.state.doc.nodes[id].children.forEach(walk)
  }
  walk(ids.a)
  expect(descendants.some((id) => e.state.doc.nodes[id].kind === 'ellipse')).toBe(true)
  expect(() => validateDocument(e.state.doc)).not.toThrow()
})

test('Select Containing Symbol selects the enclosing component instance/source while Enter Component Source reaches the master', async () => {
  const { e, ids } = setup()
  try {
    // A root component instance has no outer containing component; it must
    // not jump to the master page.
    e.select([ids.a])
    await dispatchEditorCommand(e, 'select-containing-symbol')
    expect(e.state.selection).toEqual([ids.a])

    const child = originNode(e.state.doc, ids.a, e.state.doc.nodes[ids.label].componentKey!)
    e.select([child.id])
    await dispatchEditorCommand(e, 'select-containing-symbol')
    expect(e.state.selection).toEqual([ids.a])

    // ⌘Return / Edit Component still reaches the master source.
    e.select([ids.a])
    await dispatchEditorCommand(e, 'edit-selection')
    expect(e.state.selection).toEqual([ids.button])

    e.select([ids.iconA])
    const version = e.state.version
    await dispatchEditorCommand(e, 'select-containing-symbol')
    expect(e.state.selection).toEqual([ids.iconA])
    expect(e.state.version).toBe(version)
  } finally { e.dispose() }
})

test.each([false, true])('batch components preserve both frame origins and undo atomically (set=%s)', asSet => {
  const doc = blank(), a = node('frame', 32, 50, 178, 136), b = node('frame', 248, 50, 178, 136)
  a.name = 'Small'
  b.name = 'Large'
  doc.nodes = { [a.id]: a, [b.id]: b }
  doc.pages[0].children = [a.id, b.id]
  const editor = new Editor(doc)
  try {
    editor.select([a.id, b.id])
    const before = editor.state.doc
    expect(editor.createSelectedComponents(asSet).status).toBe('committed')
    const after = editor.state.doc
    for (const n of [a, b]) {
      expect(after.nodes[n.id].component).toBeDefined()
      expect(after.nodes[n.id].name).toBe(n.name)
      expect(worldMatrix(after, n.id)).toEqual(worldMatrix(before, n.id))
      if (asSet) expect(after.nodes[n.id].component!.variants['Property 1']).toBe(n.name)
    }
    expect(after.pages[0].children).toHaveLength(asSet ? 1 : 2)
    if (asSet) expect(after.nodes[after.pages[0].children[0]].componentSet).toBe(true)
    editor.undo()
    expect(editor.state.doc).toEqual(before)
    expect(editor.canUndo).toBe(false)
    editor.redo()
    expect(editor.state.doc).toEqual(after)
    editor.undo()
    editor.update([b.id], { locked: true })
    editor.select([a.id, b.id])
    const locked = editor.state.doc
    expect(editor.createSelectedComponents(asSet).status).toBe('rejected')
    expect(editor.state.doc).toBe(locked)
  } finally { editor.dispose() }
})

test.each(['property', 'nested override'] as const)('push to main carries a %s swap with text and undoes both together', async mode => {
  const { doc, ids } = componentFixture()
  if (mode === 'nested override') delete doc.nodes[ids.button].component!.properties[ids.icon]
  const editor = new Editor(doc)
  try {
    const iconFor = (owner: string) => originNode(editor.state.doc, owner, ids.slot).instance!.componentId
    const captionFor = (owner: string) => originNode(editor.state.doc, owner, ids.label).text
    editor.setComponentProperty(ids.a, ids.title, 'Promoted label')
    editor.change('Import duplicate text representation', draft => {
      setOverride(draft, ids.a, ids.label, { text: 'Promoted label' })
    })
    if (mode === 'property') editor.setComponentProperty(ids.a, ids.icon, ids.iconB)
    else editor.swapInstance(originNode(editor.state.doc, ids.a, ids.slot).id, ids.iconB)
    expect(iconFor(ids.a)).toBe(ids.iconB)
    editor.select([ids.a])
    await dispatchEditorCommand(editor, 'push-instance-changes')
    for (const id of [ids.a, ids.b]) {
      expect(iconFor(id)).toBe(ids.iconB)
      expect(captionFor(id)).toBe('Promoted label')
    }
    expect(editor.state.doc.nodes[ids.slot].instance?.componentId).toBe(ids.iconB)
    expect(editor.state.doc.nodes[ids.a].instance?.overrides[ids.label]?.text).toBeUndefined()
    editor.undo()
    expect(iconFor(ids.a)).toBe(ids.iconB)
    expect(iconFor(ids.b)).toBe(ids.iconA)
    expect(captionFor(ids.b)).toBe('继续')
  } finally { editor.dispose() }
})

test('push keeps a nested descendant override that it cannot apply to the source', async () => {
  const { e, ids } = setup()
  try {
    const glyphId = e.state.doc.nodes[ids.iconA].children[0]
    const local = () => originNode(e.state.doc, ids.a, `${ids.slot}/${glyphId}`)
    e.update([local().id], { opacity: 0.5 })
    e.setComponentProperty(ids.a, ids.title, 'Promoted label')
    e.select([ids.a])
    await dispatchEditorCommand(e, 'push-instance-changes')
    expect(e.state.doc.nodes[ids.label].text).toBe('Promoted label')
    expect(e.state.doc.nodes[glyphId].opacity).toBe(1)
    expect(local().opacity).toBe(0.5)
  } finally { e.dispose() }
})
