import { expect, test } from 'vitest'
import { blank, node, paint, stroke, effect, defaultLayout, defaultSizing, type DesignNode } from '../model'
import { Editor } from '../engine'
import { worldMatrix } from '../geometry'
import { kernelLayout } from '../kernel/picking'
import { dispatchEditorCommand } from '../editor-commands'
import { interfacePreference } from '../interface-preference'
import { sketchBooleanCommandIds, sketchBooleanCommands } from '../sketch-boolean-commands'
import { resourceLimits } from '../resource-budget'
import { prepareBooleanCreate, applyBooleanCreate, booleanOperationLabel, type LiveBooleanOperation } from './boolean-command'
function fixture() {
  const doc = blank(), parent = node('frame', 30, 60, 500, 500), a = node('ellipse', 0, 0, 100, 100), b = node('ellipse', 40, 0, 100, 100)
  parent.transform = [1.3, .2, -.4, .8, 30, 60]
  a.fills = [paint('#ff0000')]; b.fills = [paint('#0000ff')]
  doc.nodes = Object.fromEntries([parent, a, b].map(n => [n.id, n])); doc.pages[0].children = [parent.id]; parent.children = [a.id, b.id]
  return { doc, parent, a, b }
}
for (const operation of ['union', 'subtract', 'intersect', 'exclude'] as LiveBooleanOperation[]) test(`${operation}: authored order, paint oracle, preserved operands and world transforms`, () => {
  const f = fixture(), before = structuredClone(f.doc)
  f.b.effects = [effect('shadow')]
  const p = prepareBooleanCreate(f.doc, [f.b.id, f.a.id], { operation, id: '30000000-0000-4000-8000-000000000001' }, { fresh: true }, 'verified-fill')
  expect(p.wrap.ids).toEqual([f.a.id, f.b.id])
  expect(p.styleSourceId).toBe(operation === 'subtract' ? f.a.id : f.b.id)
  expect(p.wrapper.fills).toEqual(f.doc.nodes[p.styleSourceId].fills)
  expect(p.wrapper.effects).toEqual(f.doc.nodes[p.styleSourceId].effects)
  applyBooleanCreate(f.doc, p)
  expect(f.doc.nodes['30000000-0000-4000-8000-000000000001'].children).toEqual([f.a.id, f.b.id]); expect(f.doc.nodes['30000000-0000-4000-8000-000000000001'].network).toBeUndefined()
  for (const id of [f.a.id, f.b.id]) {
    worldMatrix(f.doc, id).forEach((value, i) => expect(value).toBeCloseTo(worldMatrix(before, id)[i], 10))
    expect(f.doc.nodes[id].fills).toEqual(before.nodes[id].fills)
  }
})
test('UI booleans inherit front style for union/intersect/exclude, bottom for subtract, preserve effects and undo labels', () => {
  const f = fixture()
  f.a.strokes = [stroke('#ff0000', 4)]; f.a.effects = [effect('shadow')]
  f.b.strokes = [stroke('#0000ff', 2)]; f.b.effects = [effect('inner-shadow'), effect('blur')]
  const e = new Editor(f.doc)
  try {
    for (const [operation, source] of [['union', f.b], ['intersect', f.b], ['exclude', f.b], ['subtract', f.a]] as const) {
      e.select([f.b.id, f.a.id])
      const before = e.state.doc
      e.group(false, operation)
      const result = e.state.doc.nodes[e.state.selection[0]], styled = e.state.doc.nodes[source.id]
      expect(result.booleanOperation).toBe(operation)
      expect(result.fills.map(fill => fill.color)).toEqual(styled.fills.map(fill => fill.color))
      expect(result.strokes).toEqual(styled.strokes)
      expect(result.effects).toEqual(styled.effects)
      expect(e.undoLabel).toBe(booleanOperationLabel(operation))
      e.undo()
      expect(e.state.doc).toEqual(before)
      expect(e.canUndo).toBe(false)
    }
  } finally { e.dispose() }
  expect(() => prepareBooleanCreate(f.doc, [f.a.id, f.b.id], { operation: 'union' }, { fresh: true }, 'verified-fill')).toThrow(/outline visible strokes/)
})
test.each([['zh-CN', '形状结合'], ['en', 'Combined Shape']] as const)(
  'new Sketch combined shapes use their localized container name in %s',
  async (locale, name) => {
    const original = interfacePreference.getSnapshot()
    interfacePreference.set({ uiMode: 'sketch', locale })
    const f = fixture(), editor = new Editor(f.doc)
    const operands = [f.a.id, f.b.id]
    try {
      for (const command of sketchBooleanCommandIds) {
        editor.select(operands)
        const before = editor.state.doc
        await dispatchEditorCommand(editor, command)
        const [id] = editor.state.selection
        expect(editor.state.doc.nodes[id]).toMatchObject({
          name, booleanOperation: sketchBooleanCommands[command].operation, children: operands,
        })
        editor.undo()
        expect(editor.state.doc).toEqual(before)
        expect(editor.state.selection).toEqual(operands)
      }
      await dispatchEditorCommand(editor, 'boolean-subtract')
      const [id] = editor.state.selection
      editor.update([id], { name: 'My combined layer' }, '重命名图层')
      editor.update([id], { booleanOperation: 'union' }, '切换布尔运算')
      expect(editor.state.doc.nodes[id].name).toBe('My combined layer')
      editor.undo()
      editor.redo()
      expect(editor.state.doc.nodes[id].name).toBe('My combined layer')
    } finally {
      editor.dispose()
      interfacePreference.set(original)
    }
  },
)
test('combined shapes admit editable text and frames in the UI policy while sections, slices and groups stay fail-closed (#6034)', () => {
  for (const kind of ['frame', 'text'] as const) {
    const f = fixture(); f.a.kind = kind
    expect(prepareBooleanCreate(f.doc, [f.a.id, f.b.id], { operation: 'subtract' }, { fresh: true }, 'existing-fill').wrapper.booleanOperation).toBe('subtract')
    expect(() => prepareBooleanCreate(f.doc, [f.a.id, f.b.id], { operation: 'subtract' }, { fresh: true }, 'verified-fill')).toThrow(/text, frames and Symbols/)
  }
  for (const kind of ['section', 'slice', 'group'] as const) {
    const f = fixture(); f.a.kind = kind
    expect(() => prepareBooleanCreate(f.doc, [f.a.id, f.b.id], { operation: 'subtract' }, { fresh: true }, 'existing-fill')).toThrow(/cannot be combined/)
    expect(() => prepareBooleanCreate(f.doc, [f.a.id, f.b.id], { operation: 'subtract' }, { fresh: true }, 'verified-fill')).toThrow(/text, frames and Symbols/)
  }
})
for (const edit of [
  (n: DesignNode) => { n.locked = true },
  (n: DesignNode) => { n.kind = 'text' },
  (n: DesignNode) => { n.mask = true },
  (n: DesignNode) => { n.strokes = [stroke()] },
]) test('unsupported mixed operands reject without partial writes', () => {
  const f = fixture(); edit(f.b); const before = structuredClone(f.doc)
  expect(() => prepareBooleanCreate(f.doc, [f.a.id, f.b.id], { operation: 'subtract' }, { fresh: true }, 'verified-fill')).toThrow()
  expect(f.doc).toEqual(before)
})
test('nested locked operand and stale derived geometry reject before writes', () => {
  const f = fixture(), nested = node('vector', 0, 0, 100, 100)
  nested.booleanOperation = 'union'; nested.fills = [paint()]; nested.strokes = []; nested.children = [f.a.id]
  f.doc.nodes[nested.id] = nested; f.parent.children = [nested.id, f.b.id]
  f.a.locked = true
  expect(() => prepareBooleanCreate(f.doc, [nested.id, f.b.id], { operation: 'subtract' }, { fresh: true }, 'verified-fill')).toThrow(/locked/)
  f.a.locked = false
  expect(() => prepareBooleanCreate(f.doc, [nested.id, f.b.id], { operation: 'subtract' }, { fresh: false }, 'verified-fill')).toThrow(/not yet proven fresh/)
})

test('one operand above the host limit rejects without native work', () => {
  const limit = resourceLimits().maxBooleanOperands
  const doc = blank(), nodes = Array.from({ length: limit + 1 }, () => node('ellipse'))
  doc.nodes = Object.fromEntries(nodes.map(n => [n.id, n])); doc.pages[0].children = nodes.map(n => n.id)
  expect(() => prepareBooleanCreate(doc, nodes.map(n => n.id), { operation: 'union' }, { fresh: true }, 'verified-fill')).toThrow(`Live boolean creation requires 2–${limit} unique operands`)
})
test('union takes the front-most sibling slot and freezes operand sizing', () => {
  const doc = blank(), frame = node('frame', 0, 0, 400, 200)
  const a = node('rectangle', 10, 20, 40, 40), mid = node('rectangle', 80, 20, 20, 20), c = node('rectangle', 140, 30, 50, 30)
  for (const shape of [a, mid, c]) shape.fills = [paint('#3366ff')]
  a.sizing = { ...defaultSizing(), width: 'hug', height: 'fill' }
  frame.children = [a.id, mid.id, c.id]
  doc.nodes = Object.fromEntries([frame, a, mid, c].map(item => [item.id, item]))
  doc.pages[0].children = [frame.id]
  const before = structuredClone(doc)
  const plan = prepareBooleanCreate(doc, [c.id, a.id], { operation: 'union', id: '30000000-0000-4000-8000-000000000010' }, { fresh: true }, 'existing-fill')
  expect(plan.wrap.index).toBe(2)
  expect(plan.wrapper.name).toBe('联集')
  applyBooleanCreate(doc, plan)
  expect(frame.children.map(id => doc.nodes[id].booleanOperation ? 'union' : id)).toEqual([mid.id, 'union'])
  expect(doc.nodes[plan.wrapper.id].children).toEqual([a.id, c.id])
  expect(doc.nodes[a.id].sizing).toMatchObject({ width: 'fixed', height: 'fixed' })
  for (const id of [a.id, mid.id, c.id]) worldMatrix(doc, id).forEach((value, index) => expect(value).toBeCloseTo(worldMatrix(before, id)[index], 8))
})

test('union inside auto layout becomes one fixed flow item and keeps operand spacing', () => {
  const doc = blank(), frame = node('frame', 0, 0, 320, 80)
  frame.layout = { ...defaultLayout(), mode: 'horizontal', gap: 10, padding: [0, 0, 0, 0] }
  const a = node('rectangle', 0, 0, 40, 40), b = node('rectangle', 0, 0, 40, 40), c = node('rectangle', 0, 0, 30, 20)
  for (const shape of [a, b, c]) shape.fills = [paint('#2244aa')]
  frame.children = [a.id, b.id, c.id]
  doc.nodes = Object.fromEntries([frame, a, b, c].map(item => [item.id, item]))
  doc.pages[0].children = [frame.id]
  const editor = new Editor(doc)
  try {
    const before = editor.state.doc
    const dx = worldMatrix(before, c.id)[4] - worldMatrix(before, a.id)[4]
    const span = worldMatrix(before, c.id)[4] + before.nodes[c.id].width - worldMatrix(before, a.id)[4]
    editor.select([a.id, c.id])
    editor.group(false, 'union')
    const parent = editor.state.doc.nodes[frame.id]
    const booleanId = parent.children.find(id => editor.state.doc.nodes[id].booleanOperation)
    expect(booleanId).toBeTruthy()
    expect(parent.children).toEqual([b.id, booleanId])
    expect(parent.layout?.mode).toBe('horizontal')
    const result = editor.state.doc.nodes[booleanId!]
    expect(result.name).toBe('联集')
    expect(result.layout).toBeUndefined()
    expect(result.children).toEqual([a.id, c.id])
    expect(result.width).toBeCloseTo(span, 6)
    expect(worldMatrix(editor.state.doc, c.id)[4] - worldMatrix(editor.state.doc, a.id)[4]).toBeCloseTo(dx, 6)
    expect(kernelLayout(editor.state.doc).nodes[booleanId!].children).toEqual([a.id, c.id])
  } finally { editor.dispose() }
})

test('verified-fill allows an auto-layout parent and still rejects a masked ancestor', () => {
  const doc = blank(), frame = node('frame', 0, 0, 200, 80)
  frame.layout = { ...defaultLayout(), padding: [0, 0, 0, 0] }
  const a = node('ellipse', 0, 0, 40, 40), b = node('ellipse', 60, 0, 40, 40)
  a.fills = [paint('#ff0000')]; b.fills = [paint('#0000ff')]
  frame.children = [a.id, b.id]
  doc.nodes = Object.fromEntries([frame, a, b].map(item => [item.id, item]))
  doc.pages[0].children = [frame.id]
  expect(prepareBooleanCreate(doc, [a.id, b.id], { operation: 'subtract' }, { fresh: true }, 'verified-fill').wrap.index).toBe(1)
  frame.mask = true
  expect(() => prepareBooleanCreate(doc, [a.id, b.id], { operation: 'subtract' }, { fresh: true }, 'verified-fill')).toThrow(/masked ancestors/)
})

test('non-UUID requested wrapper ID rejects before mutation', () => {
  const f = fixture(), before = structuredClone(f.doc)
  expect(() => prepareBooleanCreate(f.doc, [f.a.id, f.b.id], { operation: 'subtract', id: 'invalid-wrapper' }, { fresh: true }, 'verified-fill')).toThrow(/UUID/)
  expect(f.doc).toEqual(before)
})

test('default boolean names follow the interface language while preserving Chinese', () => {
  const original = interfacePreference.getSnapshot()
  try {
    const expected = {
      en: { union: 'Union', subtract: 'Subtract', intersect: 'Intersect', exclude: 'Exclude' },
      'zh-CN': { union: '联集', subtract: '减去', intersect: '相交', exclude: '排除' },
    } as const
    for (const locale of ['en', 'zh-CN'] as const) {
      interfacePreference.set({ locale, uiMode: 'figma' })
      for (const operation of ['union', 'subtract', 'intersect', 'exclude'] as const) {
        const f = fixture()
        const plan = prepareBooleanCreate(f.doc, [f.a.id, f.b.id], { operation }, { fresh: true }, 'existing-fill')
        expect(plan.wrapper.name).toBe(expected[locale][operation])
        expect(booleanOperationLabel(operation, locale)).toBe(expected[locale][operation])
      }
    }
    interfacePreference.set({ locale: 'en', uiMode: 'figma' })
    const f = fixture(), editor = new Editor(f.doc)
    try {
      editor.select([f.a.id, f.b.id])
      editor.group(false, 'union')
      expect(editor.state.doc.nodes[editor.state.selection[0]].name).toBe('Union')
      expect(editor.undoLabel).toBe('Union')
    } finally { editor.dispose() }
    interfacePreference.set({ locale: 'en', uiMode: 'sketch' })
    const sketch = fixture()
    expect(prepareBooleanCreate(sketch.doc, [sketch.a.id, sketch.b.id], { operation: 'union' }, { fresh: true }, 'existing-fill').wrapper.name).toBe('Combined Shape')
    interfacePreference.set({ locale: 'zh-CN', uiMode: 'sketch' })
    const sketchZh = fixture()
    expect(prepareBooleanCreate(sketchZh.doc, [sketchZh.a.id, sketchZh.b.id], { operation: 'union' }, { fresh: true }, 'existing-fill').wrapper.name).toBe('形状结合')
    interfacePreference.set({ locale: 'en', uiMode: 'figma' })
    const compound = fixture()
    expect(prepareBooleanCreate(compound.doc, [compound.a.id, compound.b.id], { operation: 'compoundEvenodd' }, { fresh: true }, 'existing-fill').wrapper.name).toBe('Combined Shape')
  } finally {
    interfacePreference.set(original)
  }
})

test('Sketch combine results all use the localized default name and keep user renames', () => {
  const previous = interfacePreference.getSnapshot().uiMode
  interfacePreference.set({ uiMode: 'sketch' })
  const f = fixture(), editor = new Editor(f.doc)
  try {
    const before = editor.state.doc
    for (const operation of ['compoundEvenodd', 'union', 'subtract', 'intersect', 'exclude'] as const) {
      editor.select([f.a.id, f.b.id])
      editor.group(false, operation)
      const result = editor.state.doc.nodes[editor.state.selection[0]]
      expect(result.booleanOperation).toBe(operation)
      expect(result.name).toBe('形状结合')
      editor.undo()
      expect(editor.state.doc).toEqual(before)
    }
    editor.select([f.a.id, f.b.id])
    editor.group(false, 'subtract')
    const id = editor.state.selection[0]
    editor.update([id], node => { node.name = '自定义形状' }, '重命名')
    editor.update([id], node => { node.booleanOperation = 'intersect' }, '切换布尔运算')
    expect(editor.state.doc.nodes[id]).toMatchObject({ name: '自定义形状', booleanOperation: 'intersect' })
  } finally {
    editor.dispose()
    interfacePreference.set({ uiMode: previous })
  }
})
