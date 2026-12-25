import { afterEach, expect, test } from 'vitest'
import { Editor } from './engine'
import { dispatchEditorCommand } from './editor-commands'
import { dispatchEditorShortcut } from './editor-shortcuts'
import { allParents, worldMatrix } from './geometry'
import { interfacePreference } from './interface-preference'
import { blank, defaultLayout, defaultSizing, defaultTextStyle, node, type DesignNode } from './model'
import { commandSearchEntries } from './command-search'
import { resolveShortcut, type ShortcutContext } from './shortcut-profiles'

const sketch: ShortcutContext = { uiMode: 'sketch', platform: 'mac', desktop: true, profile: 'figma-like' }
const figma: ShortcutContext = { ...sketch, uiMode: 'figma', profile: 'sketch-like' }
let editor: Editor
afterEach(() => { editor?.dispose(); interfacePreference.reset() })

function open(nodes: DesignNode[], roots = nodes) {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  const doc = blank('Ghent')
  doc.pages[0].children = roots.map(n => n.id)
  doc.nodes = Object.fromEntries(nodes.map(n => [n.id, n]))
  editor = new Editor(doc)
}
function key(letter: string, mods = '') {
  return {
    key: letter, code: 'Key' + letter.toUpperCase(), ctrlKey: mods.includes('⌃'), metaKey: mods.includes('⌘'),
    shiftKey: mods.includes('⇧'), altKey: false, repeat: false, isComposing: false, defaultPrevented: false,
    target: null, preventDefault() {},
  }
}
const press = (letter: string, mods = '') => dispatchEditorShortcut(editor, key(letter, mods), sketch)
const selected = () => editor.state.doc.nodes[editor.state.selection[0]]

test('Sketch assigns S to Section, Control-S to wrapping, and leaves Cmd-K, Figma S and Windows Save alone', () => {
  expect(resolveShortcut(key('s'), sketch)?.command).toBe('set-tool-section')
  expect(resolveShortcut(key('s', '⌃'), sketch)?.command).toBe('section-selection')
  expect(resolveShortcut(key('k', '⌘'), sketch)?.command).toBe('open-command-search')
  expect(resolveShortcut(key('s'), figma)?.command).toBe('set-tool-sticky')
  expect(resolveShortcut(key('s', '⌃⇧'), figma)?.command).toBe('set-tool-slice')
  expect(resolveShortcut(key('s', '⌃'), { ...sketch, platform: 'windows' })).toBeNull()
})

test('Size to Fit fits text, then Control-S, duplicate and undo preserve position and a 50 point inset', async () => {
  const text = node('text', 360, 300, 110, 130)
  text.text = 'Text in a fixed box, ready to fit'
  text.textStyle = { ...defaultTextStyle(), wrap: true }
  text.sizing = defaultSizing()
  open([text]); editor.select([text.id])
  const original = editor.authoredDocument
  await press('f', '⇧⌘')
  const fitted = selected()
  expect(fitted.sizing).toMatchObject({ width: 'hug', height: 'hug' })
  expect(fitted.textStyle?.wrap).toBe(false)
  expect(fitted.width).toBeGreaterThan(110)
  expect(fitted.height).toBeLessThan(130)
  expect(fitted.transform.slice(4)).toEqual([360, 300])
  await press('s', '⌃')
  const section = selected()
  expect(section).toMatchObject({ kind: 'section', fills: [], children: [text.id], clip: false })
  expect(section.transform.slice(4)).toEqual([310, 250])
  expect(section.width).toBeCloseTo(fitted.width + 100)
  expect(worldMatrix(editor.state.doc, text.id)).toEqual(text.transform)
  const child = editor.state.doc.nodes[text.id]
  const right = child.transform[4] + child.width
  editor.select([text.id]); await press('d', '⌘')
  expect(selected().transform.slice(4)).toEqual([right + 50, 50])
  expect(editor.state.doc.nodes[section.id].width).toBeCloseTo(150 + 2 * fitted.width)
  const after = editor.authoredDocument
  editor.undo(); editor.undo(); editor.undo()
  expect(editor.authoredDocument).toEqual(original)
  editor.redo(); editor.redo(); editor.redo()
  expect(editor.authoredDocument).toEqual(after)
})

test('Nested section duplication preserves existing gaps and trailing padding and stops at a Stack', () => {
  const stack = node('section', 20, 20, 600, 200), outer = node('section', 0, 0, 200, 90)
  const inner = node('section', 30, 10, 120, 60)
  const a = node('rectangle', 15, 15, 36, 24), b = node('rectangle', 65, 15, 36, 24)
  stack.layout = { ...defaultLayout(), mode: 'horizontal' }
  stack.children = [outer.id]; outer.children = [inner.id]; inner.children = [a.id, b.id]
  open([stack, outer, inner, a, b], [stack]); editor.select([b.id])
  const before = editor.authoredDocument
  editor.duplicate()
  expect(selected().transform.slice(4)).toEqual([115, 15])
  for (const [layer, expected] of [[inner, 170], [outer, 250], [stack, 600]] as const)
    expect(editor.state.doc.nodes[layer.id].width).toBe(expected)
  editor.undo(); expect(editor.authoredDocument).toEqual(before)
})

test('Conversion unlinks a frame, refuses illegal nested sections and is inert in Figma', async () => {
  const frame = node('frame', 10, 20, 140, 130), child = node('frame', 14, 30, 80, 40)
  const other = node('frame', 300, 300, 250, 250)
  frame.children = [child.id]
  open([frame, child, other], [frame, other])
  editor.change('Links', d => {
    d.prototype = { startNode: frame.id, interactions: {
      [frame.id]: [{ trigger: 'click', actions: [{ kind: 'navigate', target: other.id }] }],
      [other.id]: [{ trigger: 'click', actions: [{ kind: 'navigate', target: frame.id }] }],
    } }
  })
  const before = editor.authoredDocument
  editor.select([child.id])
  await dispatchEditorCommand(editor, 'sketch-container-section')
  expect(editor.authoredDocument).toBe(before)
  editor.select([frame.id])
  await dispatchEditorCommand(editor, 'sketch-container-section')
  expect(selected().kind).toBe('section')
  expect(editor.authoredDocument.prototype?.interactions).toEqual({})
  expect(editor.authoredDocument.prototype?.startNode).toBeUndefined()
  const converted = editor.authoredDocument
  editor.reparent(frame.id, other.id)
  await dispatchEditorCommand(editor, 'rotate-90-left')
  expect(editor.authoredDocument).toBe(converted)
  editor.select([child.id]); await press('s', '⌃')
  editor.select([frame.id]); await dispatchEditorCommand(editor, 'sketch-container-frame')
  expect(selected().kind).toBe('section')
  editor.undo(); editor.undo()
  expect(editor.authoredDocument).toEqual(before)
  interfacePreference.set({ uiMode: 'figma' })
  await dispatchEditorCommand(editor, 'sketch-container-section')
  expect(editor.authoredDocument).toEqual(before)
})

test('⌘Y adds variants to a main component or set without changing instance links', async () => {
  const main = node('frame', 200, 200, 90, 55)
  main.name = 'Button'
  main.component = { variants: {}, properties: {} }
  open([main])
  const instance = editor.insertComponent(main.id)
  editor.select([main.id])
  const before = editor.authoredDocument
  const entry = commandSearchEntries(editor, sketch, 'en').find(item => item.id === 'create-component')
  expect(entry?.label).toBe('Add Variant')
  await press('y', '⌘')
  const doc = editor.state.doc, set = selected()
  expect(allParents(doc).get(main.id)).toBe(set.id)
  const copy = doc.nodes[set.children[1]]
  expect(set).toMatchObject({ kind: 'section', name: 'Button', componentSet: true, children: [main.id, copy.id] })
  expect(doc.nodes[main.id].component?.variants).toEqual({ 'Property 1': 'Value 1' })
  expect(copy.component?.variants).toEqual({ 'Property 1': 'Value 2' })
  expect(worldMatrix(doc, main.id)).toEqual(main.transform)
  expect(doc.nodes[instance].instance?.componentId).toBe(main.id)
  editor.select([set.id]); await press('y', '⌘')
  expect(selected().component?.variants).toEqual({ 'Property 1': 'Value 3' })
  expect(selected().transform[4]).toBeGreaterThan(copy.transform[4])
  editor.undo(); editor.undo()
  expect(editor.authoredDocument).toEqual(before)
})

test('⌘Y combines sibling component paths as property axes; linked instances can switch variants', async () => {
  const dark = node('frame', 10, 30, 50, 50), light = node('frame', 110, 30, 50, 50)
  dark.name = 'Button/Dark/Hover'; light.name = 'Button/Light/Pressed'
  for (const main of [dark, light]) main.component = { variants: {}, properties: {} }
  open([dark, light])
  const instance = editor.insertComponent(dark.id)
  editor.select([dark.id, light.id])
  expect(commandSearchEntries(editor, sketch, 'en').find(item => item.id === 'create-component')?.label).toBe('Combine as Variants')
  await press('y', '⌘')
  expect(selected()).toMatchObject({ name: 'Button', componentSet: true })
  expect(editor.state.doc.nodes[light.id].component?.variants).toEqual({ 'Property 1': 'Light', 'Property 2': 'Pressed' })
  editor.switchVariant(instance, 'Property 1', 'Light')
  expect(editor.state.doc.nodes[instance].instance?.componentId).toBe(light.id)
  editor.undo()
  expect(editor.state.doc.nodes[instance].instance?.componentId).toBe(dark.id)
})

test('Stack directions, removing Stack and Size to Fit keep a Sketch section as a section', async () => {
  const section = node('section', 10, 20, 200, 100)
  const a = node('rectangle', 15, 15, 36, 24), b = node('rectangle', 65, 15, 36, 24)
  section.children = [a.id, b.id]; section.fills = []
  open([section, a, b], [section]); editor.select([section.id])
  const before = editor.authoredDocument
  await press('l', '⌘')
  expect(selected()).toMatchObject({ kind: 'section', id: section.id, layout: { mode: 'horizontal' } })
  editor.autoLayout('vertical')
  expect(selected()).toMatchObject({ kind: 'section', id: section.id, layout: { mode: 'vertical' } })
  await dispatchEditorCommand(editor, 'remove-auto-layout')
  expect(selected().layout).toBeUndefined()
  editor.undo(); editor.undo(); editor.undo()
  expect(editor.authoredDocument).toEqual(before)
  await press('f', '⇧⌘')
  expect(selected()).toMatchObject({ kind: 'section', width: 186, height: 124 })
  expect(worldMatrix(editor.state.doc, a.id)).toEqual(worldMatrix(before, a.id))
})

test('Template insertion uses the nearest selected section in Sketch and the page in Figma', async () => {
  const section = node('section', 0, 0, 180, 200), frame = node('frame', 50, 50, 80, 100)
  section.children = [frame.id]; open([section, frame], [section])
  const { createPresetFrame } = await import('./frame-presets')
  const preset = { name: 'Card', width: 60, height: 80 }
  const before = editor.authoredDocument
  editor.select([frame.id])
  expect(createPresetFrame(editor, preset).ok).toBe(true)
  expect(allParents(editor.state.doc).get(selected().id)).toBe(section.id)
  expect(selected().transform.slice(4)).toEqual([180, 50])
  expect(editor.state.doc.nodes[section.id].width).toBe(290)
  editor.undo()
  expect(editor.authoredDocument).toEqual(before)
  interfacePreference.set({ uiMode: 'figma' })
  editor.select([section.id])
  expect(createPresetFrame(editor, preset).ok).toBe(true)
  expect(allParents(editor.state.doc).get(selected().id)).toBe(editor.state.page)
})

test('A top-level frame converts in place without leaving a redundant instance or moving the source', async () => {
  const frame = node('frame', 50, 50, 200, 230)
  open([frame]); editor.select([frame.id])
  const { createSketchSymbol } = await import('./sketch-symbol')
  const before = editor.authoredDocument
  editor.change('Create component', draft => {
    createSketchSymbol(draft, [frame.id], editor.state.page, 'Buttons/Submit', '', 'Components')
  })
  expect(editor.state.doc.pages[0].children).toEqual([frame.id])
  expect(editor.state.doc.pages).toHaveLength(1)
  expect(selected()).toMatchObject({ name: 'Buttons/Submit', component: { variants: {} }, transform: frame.transform })
  editor.undo(); expect(editor.authoredDocument).toEqual(before)
})
