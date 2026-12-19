import { parseDocumentJson } from './document-compact-json'
import { strFromU8, unzipSync } from 'fflate'
import { afterEach, expect, test } from 'vitest'
import { dispatchEditorCommand, resolveDesktopEditorCommand } from './editor-commands'
import { Editor } from './engine'
import { resolveEditorShortcut } from './editor-shortcuts'
import { export_sketch_json, import_sketch_json } from './generated/design-kernel/design_kernel'
import { worldMatrix } from './geometry'
import { interfacePreference } from './interface-preference'
import { blank, node, type DesignDocument } from './model'

const editors: Editor[] = []
afterEach(() => { editors.splice(0).forEach(editor => editor.dispose()); interfacePreference.reset() })

function sample() {
  interfacePreference.set({ uiMode: 'sketch' })
  const doc = blank('Move Up')
  const frame = node('frame', 0, 0, 360, 240), outside = node('group', 500, 0, 100, 90)
  const a = node('group', 45, 40, 175, 140), b = node('group', 30, 30, 90, 70)
  const target = node('rectangle', 55, 32, 30, 30), bs = node('rectangle', 0, 0, 28, 32)
  const as = node('rectangle', 135, 77, 25, 25)
  doc.pages[0].children = [frame.id, outside.id]
  frame.children = [a.id]; a.children = [b.id, as.id]; b.children = [bs.id, target.id]
  doc.nodes = Object.fromEntries([frame, outside, a, b, target, as, bs].map(layer => [layer.id, layer]))
  const editor = new Editor(doc)
  editor.select([target.id])
  editors.push(editor)
  return { editor, frame, outside, a, b, target, bs, as }
}

test.each(['sketch-move-up', 'sketch-move-to-top'] as const)('%s preserves the native target, stacking and world position', async command => {
  const { editor, frame, outside, a, b, target, as, bs } = sample()
  const before = editor.authoredDocument
  expect(resolveDesktopEditorCommand(command)).toBe(command)
  await dispatchEditorCommand(editor, command)
  const after = editor.authoredDocument
  expect(after.nodes[b.id].children).toEqual([bs.id])
  expect(after.nodes[a.id].children).toEqual(command === 'sketch-move-up' ? [b.id, target.id, as.id] : [b.id, as.id])
  expect(after.pages[0].children).toEqual(command === 'sketch-move-up' ? [frame.id, outside.id] : [frame.id, outside.id, target.id])
  expect(after.nodes[target.id].transform.slice(4)).toEqual(command === 'sketch-move-up' ? [85, 62] : [130, 102])
  expect(worldMatrix(after, target.id)).toEqual(worldMatrix(before, target.id))
  editor.undo()
  expect(editor.authoredDocument).toEqual(before)
  editor.redo()
  expect(editor.authoredDocument).toEqual(after)
})

test('simultaneous layer promotions preserve painter order, transformed parents and one undo boundary', async () => {
  const { editor, frame, a, b, target, as, bs } = sample()
  editor.update([b.id], n => { n.transform = [0, 1, -1, 0, 30, 30] })
  editor.select([as.id, target.id])
  const before = editor.authoredDocument
  await dispatchEditorCommand(editor, 'sketch-move-up')
  const after = editor.authoredDocument
  expect(after.nodes[frame.id].children).toEqual([a.id, as.id])
  expect(after.nodes[a.id].children).toEqual([b.id, target.id])
  expect(after.nodes[b.id].children).toEqual([bs.id])
  for (const id of [as.id, target.id]) expect(worldMatrix(after, id)).toEqual(worldMatrix(before, id))
  editor.undo()
  expect(editor.authoredDocument).toEqual(before)
})

test('the native Move Up chord keeps the large crop chord on an editable frame', () => {
  const { editor, frame } = sample()
  const event = { key: 'ArrowUp', code: 'ArrowUp', metaKey: true, altKey: true, shiftKey: true,
    ctrlKey: false, repeat: false, isComposing: false, defaultPrevented: false }
  const context = { uiMode: 'sketch', profile: 'sketch-like', platform: 'mac', desktop: true } as const
  expect(resolveEditorShortcut(editor, event, context)?.command).toBe('sketch-move-up')
  editor.select([frame.id])
  expect(resolveEditorShortcut(editor, event, context)).toMatchObject({ command: 'resize-height-decrease-large', preserveFrameContents: true })
})

function roundTripSketchDocument(doc: DesignDocument): { reopened: DesignDocument; rawPage: Record<string, unknown> } {
  const archive = export_sketch_json(JSON.stringify(doc))
  const entries = unzipSync(archive)
  const pageEntry = Object.entries(entries).find(([path]) => path.startsWith('pages/') && path.endsWith('.json'))
  expect(pageEntry).toBeDefined()
  const reopened = parseDocumentJson(import_sketch_json(archive)).document as DesignDocument
  return { reopened, rawPage: JSON.parse(strFromU8(pageEntry![1])) as Record<string, unknown> }
}

test('Issue #1652: two single-child groups (Page -> Group A -> Group B -> sole Target) never produce an empty page on Move Up, preserve world (130, 102), undo in one step, and round-trip .sketch', async () => {
  interfacePreference.set({ uiMode: 'sketch' })
  const doc = blank('Sole-Child Two-Group Chain')
  const a = node('group', 45, 40, 175, 140)
  a.name = 'Group A'
  const b = node('group', 30, 30, 90, 70)
  b.name = 'Group B'
  const target = node('rectangle', 55, 32, 30, 30)
  target.name = 'Target'
  doc.pages[0].children = [a.id]
  a.children = [b.id]
  b.children = [target.id]
  doc.nodes = Object.fromEntries([a, b, target].map(layer => [layer.id, layer]))

  const editor = new Editor(doc)
  editors.push(editor)
  const before = editor.authoredDocument
  expect(worldMatrix(before, target.id).slice(4)).toEqual([130, 102])

  // Select All -> Group A, then Select Children twice -> Group B -> Target
  expect(resolveDesktopEditorCommand('select-children')).toBe('select-children')
  await dispatchEditorCommand(editor, 'select-all')
  expect(editor.state.selection).toEqual([a.id])
  await dispatchEditorCommand(editor, 'select-children')
  expect(editor.state.selection).toEqual([b.id])
  await dispatchEditorCommand(editor, 'select-children')
  expect(editor.state.selection).toEqual([target.id])

  // Arrange -> Move Up promotes Target from B into A without cascading deletion or producing an empty page
  await dispatchEditorCommand(editor, 'sketch-move-up')
  const after = editor.authoredDocument
  expect(after.pages[0].children).toEqual([a.id])
  expect(after.nodes[a.id].children).toEqual([b.id, target.id])
  expect(after.nodes[b.id].children).toEqual([])
  expect(after.nodes[target.id].transform.slice(4)).toEqual([85, 62])
  expect(worldMatrix(after, target.id).slice(4)).toEqual([130, 102])
  expect(editor.state.selection).toEqual([target.id])

  // .sketch export -> reopen preserves Group A, empty Group B, and Target at world (130, 102)
  const { reopened, rawPage } = roundTripSketchDocument(after)
  expect((rawPage.layers as unknown[]).length).toBe(1)
  expect(reopened.pages[0].children).toEqual([a.id])
  expect(reopened.nodes[a.id].children).toEqual([b.id, target.id])
  expect(reopened.nodes[b.id].children).toEqual([])
  expect(worldMatrix(reopened, target.id).slice(4)).toEqual([130, 102])

  // Single Undo restores original A -> B -> Target hierarchy, IDs, and local/world coordinates
  editor.undo()
  expect(editor.authoredDocument).toEqual(before)
  expect(editor.authoredDocument.pages[0].children).toEqual([a.id])
  expect(editor.authoredDocument.nodes[a.id].children).toEqual([b.id])
  expect(editor.authoredDocument.nodes[b.id].children).toEqual([target.id])
  expect(editor.authoredDocument.nodes[target.id].transform.slice(4)).toEqual([55, 32])
  expect(worldMatrix(editor.authoredDocument, target.id).slice(4)).toEqual([130, 102])
})

test('Issue #1652 sibling control: Page -> Group A (with sibling) -> Group B (with sibling + Target) promotes Target to A at world (130, 102), keeps B with its sibling, undoes in one step, and round-trips .sketch', async () => {
  interfacePreference.set({ uiMode: 'sketch' })
  const doc = blank('Sibling Control Two-Group Chain')
  const a = node('group', 45, 40, 175, 140)
  a.name = 'Group A'
  const aSibling = node('rectangle', 135, 77, 25, 25)
  aSibling.name = 'A Sibling'
  const b = node('group', 30, 30, 90, 70)
  b.name = 'Group B'
  const bSibling = node('rectangle', 0, 0, 28, 32)
  bSibling.name = 'B Sibling'
  const target = node('rectangle', 55, 32, 30, 30)
  target.name = 'Target'
  doc.pages[0].children = [a.id]
  a.children = [b.id, aSibling.id]
  b.children = [bSibling.id, target.id]
  doc.nodes = Object.fromEntries([a, aSibling, b, bSibling, target].map(layer => [layer.id, layer]))

  const editor = new Editor(doc)
  editors.push(editor)
  editor.select([target.id])
  const before = editor.authoredDocument
  expect(worldMatrix(before, target.id).slice(4)).toEqual([130, 102])

  await dispatchEditorCommand(editor, 'sketch-move-up')
  const after = editor.authoredDocument
  expect(after.pages[0].children).toEqual([a.id])
  expect(after.nodes[a.id].children).toEqual([b.id, target.id, aSibling.id])
  expect(after.nodes[b.id].children).toEqual([bSibling.id])
  expect(after.nodes[target.id].transform.slice(4)).toEqual([85, 62])
  expect(worldMatrix(after, target.id).slice(4)).toEqual([130, 102])

  const { reopened } = roundTripSketchDocument(after)
  expect(reopened.pages[0].children).toEqual([a.id])
  expect(reopened.nodes[a.id].children).toEqual([b.id, target.id, aSibling.id])
  expect(reopened.nodes[b.id].children).toEqual([bSibling.id])
  expect(worldMatrix(reopened, target.id).slice(4)).toEqual([130, 102])

  editor.undo()
  expect(editor.authoredDocument).toEqual(before)
})

test('Move to Frame lifts across groups and nested frames in one undoable transaction', async () => {
  const { editor, frame, b, as, target } = sample()
  const section = node('section', 510, 0, 500, 400), second = node('frame', 80, 40, 210, 120)
  const nested = node('frame', 20, 10, 140, 80), child = node('rectangle', 20, 15, 55, 30)
  section.children = [second.id]; second.children = [nested.id]; nested.children = [child.id]
  editor.change('Fixture', draft => {
    draft.nodes[b.id].transform = [0, 1, -1, 0, 100, 35]
    for (const n of [section, second, nested, child]) draft.nodes[n.id] = n
    draft.pages[0].children.push(section.id)
  })
  editor.select([child.id, as.id, target.id])
  const before = editor.authoredDocument, revision = editor.state.version
  const { canvasContextItems } = await import('./canvas-menu-model')
  const menu = (uiMode: 'figma' | 'sketch') => canvasContextItems(editor,
    { profile: 'sketch-like', platform: 'mac', uiMode }, uiMode, 'layers').find(item => item.command === 'sketch-move-to-frame')
  expect(menu('figma')).toBeUndefined()
  expect(menu('sketch')?.disabled).toBe(false)
  expect(resolveDesktopEditorCommand('sketch-move-to-frame')).toBe('sketch-move-to-frame')
  await dispatchEditorCommand(editor, 'sketch-move-to-frame')
  const after = editor.authoredDocument
  expect(editor.state.version).toBe(revision + 1)
  expect(after.nodes[frame.id].children.slice(-2)).toEqual([target.id, as.id])
  expect(after.nodes[second.id].children).toContain(child.id)
  expect(after.nodes[nested.id].children).toEqual([])
  for (const id of [target.id, as.id, child.id]) expect(worldMatrix(after, id)).toEqual(worldMatrix(before, id))
  expect(editor.state.selection).toEqual([target.id, as.id, child.id])
  expect(menu('sketch')?.disabled).toBe(true)
  editor.undo(); expect(editor.authoredDocument).toEqual(before)
  editor.redo(); expect(editor.authoredDocument).toEqual(after)
})

test('Move to Frame is inert in Figma and rejects a mixed locked selection without partial moves', async () => {
  const { editor, target, as } = sample()
  interfacePreference.set({uiMode:'figma'})
  let before = editor.authoredDocument
  await dispatchEditorCommand(editor, 'sketch-move-to-frame')
  expect(editor.authoredDocument).toBe(before)
  interfacePreference.set({uiMode:'sketch'})
  editor.update([as.id], {locked:true})
  before = editor.authoredDocument
  editor.select([target.id, as.id])
  await dispatchEditorCommand(editor, 'sketch-move-to-frame')
  expect(editor.authoredDocument).toBe(before)
})

test('Move to a Sketch Stack inserts at its leading edge and reflows in a single undo step', async () => {
  const { editor, frame, target, a } = sample()
  const strip = node('rectangle', 0, 0, 64, 140)
  const { defaultLayout } = await import('./model')
  editor.change('Stack', doc => {
    doc.schemaVersion = 38
    const outer = doc.nodes[frame.id]
    outer.children = [a.id, strip.id]
    doc.nodes[strip.id] = strip
    outer.layout = { ...defaultLayout(), mode:'horizontal', gap:15, padding:[10,10,10,10], stackingOrder:'last-on-top' }
    doc.nodes[a.id].kind = 'frame'
    doc.nodes[a.id].width = 128
    doc.nodes[target.id].width = 48
  })
  editor.select([target.id])
  const before = editor.authoredDocument
  await dispatchEditorCommand(editor, 'sketch-move-to-frame')
  const result = editor.state.doc
  expect(result.nodes[frame.id].children).toEqual([target.id, a.id, strip.id])
  expect([target, a, strip].map(n => result.nodes[n.id].transform[4])).toEqual([10,73,216])
  editor.selectSibling(1)
  expect(editor.state.selection).toEqual([a.id])
  editor.undo()
  expect(editor.authoredDocument).toEqual(before)
})
