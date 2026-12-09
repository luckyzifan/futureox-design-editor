import { afterEach, expect, test } from 'vitest'
import { canvasContextItems, canvasMenuItems, sketchSelectionCommands } from './canvas-menu-model'
import { commandSearchEntries } from './command-search'
import { Editor } from './engine'
import { dispatchEditorCommand } from './editor-commands'
import { geometry_json } from './generated/design-kernel/design_kernel'
import { allParents, worldMatrix } from './geometry'
import { interfacePreference } from './interface-preference'
import { blank, defaultLayout, node, paint, stroke } from './model'
import type { ShortcutContext } from './shortcut-profiles'

const editors: Editor[] = []
const figmaCtx: ShortcutContext = { profile: 'figma-like', platform: 'mac', desktop: true, uiMode: 'figma' }
const sketchCtx: ShortcutContext = { profile: 'sketch-like', platform: 'mac', desktop: true, uiMode: 'sketch' }

afterEach(() => {
  editors.splice(0).forEach(editor => editor.dispose())
  interfacePreference.reset()
})

function crossParentFixture() {
  const doc = blank('Cross-parent #1895')
  const outsideA = node('rectangle', 20, 30, 80, 50)
  outsideA.name = 'Outside A'
  outsideA.fills = [paint('#3b82f6')]
  outsideA.strokes = [stroke('#111827', 4)]

  const outsideB = node('rectangle', 130, 30, 70, 50)
  outsideB.name = 'Outside B'
  outsideB.fills = [paint('#10b981')]
  outsideB.strokes = [stroke('#065f46', 3)]

  const frame = node('frame', 240, 20, 220, 160)
  frame.name = 'Card Frame'
  frame.fills = [paint('#ffffff')]

  const inside = node('rectangle', 40, 35, 90, 60)
  inside.name = 'Inside C'
  inside.fills = [paint('#ef4444')]
  inside.strokes = [stroke('#991b1b', 2)]

  const siblingInside = node('rectangle', 150, 100, 40, 30)
  siblingInside.name = 'Inside Stay'
  siblingInside.fills = [paint('#f59e0b')]

  frame.children = [inside.id, siblingInside.id]
  doc.nodes = Object.fromEntries([outsideA, outsideB, frame, inside, siblingInside].map(n => [n.id, n]))
  doc.pages[0].children = [outsideA.id, outsideB.id, frame.id]

  const editor = new Editor(doc)
  editors.push(editor)
  return { editor, outsideA, outsideB, frame, inside, siblingInside }
}

function expectSameWorld(before: ReturnType<typeof worldMatrix>, after: ReturnType<typeof worldMatrix>) {
  before.forEach((value, i) => expect(after[i]).toBeCloseTo(value, 6))
}

test('#1895: cross-parent selection enables Group, Frame, Auto Layout, Create Component, Outline Stroke, and Mask in context menu and command search', () => {
  const { editor, outsideA, outsideB, inside } = crossParentFixture()
  editor.select([outsideA.id, outsideB.id, inside.id])

  for (const [mode, ctx] of [['figma', figmaCtx], ['sketch', sketchCtx]] as const) {
    interfacePreference.set({ uiMode: mode, locale: 'zh-CN' })
    const contextMap = new Map(canvasContextItems(editor, ctx, mode, 'canvas').map(item => [item.command, item]))
    const menuMap = new Map(canvasMenuItems(editor, ctx).map(item => [item.command, item]))
    const searchMap = new Map(commandSearchEntries(editor, ctx, 'zh-CN').map(entry => [entry.id, entry]))

    for (const command of ['group', 'frame-selection', 'auto-layout', 'create-component', 'outline-stroke', 'mask-selection'] as const) {
      expect(menuMap.get(command)?.disabled, `${mode} menu ${command}`).toBe(false)
      expect(contextMap.get(command)?.disabled, `${mode} context ${command}`).toBe(false)
      expect(searchMap.get(command)?.disabled, `${mode} search ${command}`).toBe(false)
    }
    if (mode === 'sketch') {
      expect(sketchSelectionCommands(editor).canGroup).toBe(true)
    }
  }
})

test.each(['group', 'frame-selection', 'auto-layout', 'create-component', 'mask-selection'] as const)(
  '#1895: cross-parent %s wraps into LCA preserving exact world transforms and single-step undo',
  async command => {
    interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
    const { editor, outsideA, outsideB, frame, inside, siblingInside } = crossParentFixture()
    const ids = [outsideA.id, outsideB.id, inside.id]
    editor.select(ids)
    const beforeDoc = editor.state.doc
    const worldsBefore = Object.fromEntries(ids.map(id => [id, worldMatrix(beforeDoc, id)]))

    await dispatchEditorCommand(editor, command)

    expect(editor.state.selection).toHaveLength(1)
    const wrapperId = editor.state.selection[0]
    const afterDoc = editor.state.doc
    const wrapper = afterDoc.nodes[wrapperId]
    expect(wrapper).toBeDefined()
    expect(allParents(afterDoc).get(wrapperId)).toBe(afterDoc.pages[0].id)
    expect(new Set(wrapper.children)).toEqual(new Set(ids))
    // Unselected child stays inside Card Frame; moved child leaves Card Frame.
    expect(afterDoc.nodes[frame.id].children).toEqual([siblingInside.id])

    if (command === 'group') {
      expect(wrapper.kind).toBe('group')
      // Figma front-stacking keeps the new group above Card Frame (since Inside C was inside Card Frame).
      expect(afterDoc.pages[0].children).toEqual([frame.id, wrapperId])
    } else if (command === 'frame-selection') {
      expect(wrapper.kind).toBe('frame')
    } else if (command === 'auto-layout') {
      expect(wrapper.kind).toBe('frame')
      expect(wrapper.layout?.mode).not.toBe('none')
    } else if (command === 'create-component') {
      expect(wrapper.component).toBeDefined()
    } else if (command === 'mask-selection') {
      expect(wrapper.kind).toBe('group')
      expect(afterDoc.nodes[wrapper.children[0]].mask).toBe(true)
    }

    if (command !== 'auto-layout') {
      for (const id of ids) {
        expectSameWorld(worldsBefore[id], worldMatrix(afterDoc, id))
      }
    }

    editor.undo()
    expect(editor.state.doc).toEqual(beforeDoc)
    expect(editor.canUndo).toBe(false)
    editor.redo()
    expect(editor.state.doc).toEqual(afterDoc)
  },
)

test('#1895: cross-parent outline-stroke outlines each stroked shape in its own parent preserving positions and undo', async () => {
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  const { editor, outsideA, outsideB, frame, inside, siblingInside } = crossParentFixture()
  Object.assign(editor, { runGeometry: async (payload: unknown) => JSON.parse(geometry_json(JSON.stringify(payload))) })
  const ids = [outsideA.id, outsideB.id, inside.id]
  editor.select(ids)
  const beforeDoc = editor.state.doc
  const beforePageLen = beforeDoc.pages[0].children.length
  const beforeFrameLen = beforeDoc.nodes[frame.id].children.length
  const worldsBefore = new Map(ids.map(id => [id, worldMatrix(beforeDoc, id)]))

  await dispatchEditorCommand(editor, 'outline-stroke')

  const afterDoc = editor.state.doc
  const parentsAfter = allParents(afterDoc)
  expect(editor.state.selection.length).toBe(3)
  expect(afterDoc.nodes[outsideA.id]).toBeUndefined()
  expect(afterDoc.nodes[outsideB.id]).toBeUndefined()
  expect(afterDoc.nodes[inside.id]).toBeUndefined()
  expect(afterDoc.nodes[frame.id].children).toContain(siblingInside.id)
  expect(afterDoc.nodes[frame.id].children.length).toBe(beforeFrameLen)
  expect(afterDoc.pages[0].children.length).toBe(beforePageLen)
  // Outlined replacements stay in their respective original parents and preserve world origins.
  const pageReplacements = editor.state.selection.filter(id => parentsAfter.get(id) === afterDoc.pages[0].id)
  const frameReplacements = editor.state.selection.filter(id => parentsAfter.get(id) === frame.id)
  expect(pageReplacements.length).toBe(2)
  expect(frameReplacements.length).toBe(1)
  expectSameWorld(worldsBefore.get(inside.id)!, worldMatrix(afterDoc, frameReplacements[0]))

  editor.undo()
  expect(editor.state.doc).toEqual(beforeDoc)
})

test('#1895: cross-parent wrap under shared container uses LCA container rather than page root', async () => {
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  const doc = blank('Nested LCA')
  const outer = node('frame', 50, 60, 400, 300)
  const g1 = node('group', 10, 20, 100, 100)
  const g2 = node('group', 180, 40, 100, 100)
  const r1 = node('rectangle', 5, 10, 40, 30)
  const r2 = node('rectangle', 15, 25, 40, 30)
  g1.children = [r1.id]
  g2.children = [r2.id]
  outer.children = [g1.id, g2.id]
  doc.nodes = Object.fromEntries([outer, g1, g2, r1, r2].map(n => [n.id, n]))
  doc.pages[0].children = [outer.id]

  const editor = new Editor(doc)
  editors.push(editor)
  const w1 = worldMatrix(editor.state.doc, r1.id)
  const w2 = worldMatrix(editor.state.doc, r2.id)
  editor.select([r1.id, r2.id])
  await dispatchEditorCommand(editor, 'group')

  const wrapperId = editor.state.selection[0]
  expect(allParents(editor.state.doc).get(wrapperId)).toBe(outer.id)
  expectSameWorld(w1, worldMatrix(editor.state.doc, r1.id))
  expectSameWorld(w2, worldMatrix(editor.state.doc, r2.id))
})

test('#1895: cross-parent grouping still fails closed when a source parent is an active auto-layout frame', () => {
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  const { editor, outsideA, frame, inside } = crossParentFixture()
  editor.change('enable layout', draft => {
    draft.nodes[frame.id].layout = { ...defaultLayout(), mode: 'horizontal' }
  })
  const before = editor.state.doc
  editor.select([outsideA.id, inside.id])
  const result = editor.group()
  expect(result).toMatchObject({ status: 'rejected', code: 'unsupported_layout_topology' })
  expect(editor.state.doc).toBe(before)
})
