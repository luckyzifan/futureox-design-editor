import { expect, test } from 'vitest'
import { Editor } from './engine'
import { blank, node } from './model'
import { dispatchEditorCommand } from './editor-commands'
import { interfacePreference } from './interface-preference'
import {
  autoLinkFrames, canAutoLinkFrames, canConvertToHotspot, canFixLayerPosition, canRemovePrototypeLinks, canSetPrototypeStart,
  convertSelectionToHotspot, removePrototypeLinks, setPrototypeStart, toggleFixedLayerPosition,
} from './sketch-prototype-actions'

function fixture() {
  const doc = blank('Prototype actions')
  const frame = node('frame', 0, 0, 320, 640)
  frame.name = 'Home'
  const other = node('frame', 360, 0, 320, 640)
  other.name = 'Detail'
  const button = node('rectangle', 20, 30, 80, 40)
  button.name = 'Button'
  doc.nodes[frame.id] = frame
  doc.nodes[other.id] = other
  doc.nodes[button.id] = button
  doc.pages[0].children = [frame.id, other.id, button.id]
  return { editor: new Editor(doc), frame, other, button }
}

test('Use Frame as Start Point commits one undoable prototype edit', () => {
  const { editor, frame, button } = fixture()
  try {
    editor.select([button.id])
    expect(canSetPrototypeStart(editor)).toBe(false)
    expect(setPrototypeStart(editor)).toBe(false)
    editor.select([frame.id])
    expect(canSetPrototypeStart(editor)).toBe(true)
    expect(setPrototypeStart(editor)).toBe(true)
    expect(editor.state.doc.prototype?.startNode).toBe(frame.id)
    editor.undo()
    expect(editor.state.doc.prototype?.startNode).toBeUndefined()
    editor.select([frame.id])
    editor.updateProperties([frame.id], value => { value.locked = true })
    expect(canSetPrototypeStart(editor)).toBe(false)
  } finally { editor.dispose() }
})

test('Convert to Hotspot Layer reuses the importer metadata and stays undoable', () => {
  const { editor, frame, button } = fixture()
  try {
    editor.select([frame.id])
    expect(canConvertToHotspot(editor)).toBe(false)
    editor.select([button.id])
    expect(canConvertToHotspot(editor)).toBe(true)
    expect(convertSelectionToHotspot(editor)).toBe(true)
    const hotspot = editor.state.doc.nodes[button.id]
    expect(hotspot.fills).toEqual([])
    expect(hotspot.strokes).toEqual([])
    expect((editor.state.doc.designSystem?.sketchContainers?.nodeMetadata as Record<string, unknown> | undefined)?.[button.id])
      .toEqual({ bindings: { sketchSourceHotspot: 'true' } })
    expect(editor.state.doc.prototype?.interactions[button.id]).toEqual([{ trigger: 'click', actions: [] }])
    expect(canConvertToHotspot(editor)).toBe(false)
    editor.undo()
    expect(editor.state.doc.nodes[button.id].fills.length).toBeGreaterThan(0)
    expect((editor.state.doc.designSystem?.sketchContainers?.nodeMetadata as Record<string, unknown> | undefined)?.[button.id])
      .toBeUndefined()
  } finally { editor.dispose() }
})

test('Remove Links drops only the selected interactions and keeps undo history', () => {
  const { editor, frame, button } = fixture()
  try {
    editor.change('author links', draft => {
      draft.prototype = {
        startNode: frame.id,
        interactions: {
          [button.id]: [{ trigger: 'click', actions: [{ kind: 'navigate', target: frame.id }] }],
          [frame.id]: [{ trigger: 'click', actions: [{ kind: 'navigate', target: frame.id }] }],
        },
      }
    })
    editor.select([button.id])
    expect(canRemovePrototypeLinks(editor)).toBe(true)
    expect(removePrototypeLinks(editor)).toBe(true)
    expect(editor.state.doc.prototype?.interactions?.[button.id]).toBeUndefined()
    expect(editor.state.doc.prototype?.interactions?.[frame.id]).toEqual([{ trigger: 'click', actions: [{ kind: 'navigate', target: frame.id }] }])
    expect(editor.state.doc.prototype?.startNode).toBe(frame.id)
    editor.undo()
    expect(editor.state.doc.prototype?.interactions?.[button.id]).toHaveLength(1)
  } finally { editor.dispose() }
})

test('Fix Layer Position when Scrolling pins and clears in one undo step and raises schema 37', () => {
  const { editor, rectangle, frame } = (() => {
    const { editor, button, frame } = fixture()
    return { editor, rectangle: button, frame }
  })()
  try {
    interfacePreference.set({ uiMode: 'sketch' })
    editor.select([])
    expect(canFixLayerPosition(editor)).toBe(false)
    editor.select([rectangle.id])
    expect(toggleFixedLayerPosition(editor)).toBe(true)
    expect(editor.state.doc.nodes[rectangle.id].fixedToViewport).toBe(true)
    expect(editor.state.doc.schemaVersion).toBe(37)
    expect(editor.state.doc.nodes[frame.id].fixedToViewport).toBeUndefined()
    editor.undo()
    expect(editor.state.doc.nodes[rectangle.id].fixedToViewport).toBeUndefined()
    expect(editor.state.doc.schemaVersion).toBe(2)
    editor.redo()
    expect(editor.state.doc.nodes[rectangle.id].fixedToViewport).toBe(true)
    expect(toggleFixedLayerPosition(editor)).toBe(true)
    expect(editor.state.doc.nodes[rectangle.id].fixedToViewport).toBeUndefined()
  } finally { editor.dispose(); interfacePreference.reset() }
})

test('Auto Link uses the frame to the right, and Link to Previous Frame uses the frame to the left', () => {
  const doc = blank('Prototype links')
  const frame = node('frame', 0, 0, 320, 640)
  const other = node('frame', 360, 0, 320, 640)
  const below = node('frame', 0, 700, 320, 640)
  frame.name = 'Home'
  other.name = 'Detail'
  below.name = 'Below'
  doc.nodes[frame.id] = frame
  doc.nodes[other.id] = other
  doc.nodes[below.id] = below
  doc.pages[0].children = [frame.id, other.id, below.id]
  const editor = new Editor(doc)
  try {
    editor.select([frame.id])
    expect(canAutoLinkFrames(editor, 'right')).toBe(true)
    expect(autoLinkFrames(editor, 'right')).toBe(true)
    expect(editor.state.doc.prototype?.interactions[frame.id]).toEqual([
      { trigger: 'click', actions: [{ kind: 'navigate', target: other.id, transitionStyle: 'none' }] },
    ])
    const before = editor.state.doc
    editor.select([other.id])
    expect(autoLinkFrames(editor, 'right')).toBe(true)
    expect(editor.state.doc.prototype?.interactions[other.id][0].actions[0].target).toBe(below.id)
    editor.undo()
    editor.select([other.id])
    expect(autoLinkFrames(editor, 'left')).toBe(true)
    expect(editor.state.doc.prototype?.interactions[other.id][0].actions[0]).toMatchObject({ kind: 'navigate', target: frame.id })
    editor.undo()
    expect(editor.state.doc).toEqual(before)
    editor.select([below.id])
    expect(autoLinkFrames(editor, 'right')).toBe(true)
    expect(editor.state.doc.prototype?.interactions[below.id][0].actions[0].target).toBe(other.id)
    editor.undo()
    expect(editor.state.doc.prototype?.interactions[below.id]).toBeUndefined()
    const stacked = blank('stacked')
    const top = node('frame', 0, 0, 200, 200)
    const lower = node('frame', 0, 240, 200, 200)
    stacked.nodes[top.id] = top
    stacked.nodes[lower.id] = lower
    stacked.pages[0].children = [top.id, lower.id]
    const vertical = new Editor(stacked)
    try {
      vertical.select([top.id])
      expect(autoLinkFrames(vertical, 'right')).toBe(true)
      expect(vertical.state.doc.prototype?.interactions[top.id][0].actions[0].target).toBe(lower.id)
    } finally { vertical.dispose() }
  } finally { editor.dispose() }
})

test('Show Pixels toggles the view flag without a document undo step', async () => {
  const { editor } = fixture()
  try {
    interfacePreference.set({ uiMode: 'sketch' })
    const before = editor.state.doc
    expect(editor.state.pixelGrid).toBe(true)
    await dispatchEditorCommand(editor, 'toggle-pixel-grid')
    expect(editor.state.pixelGrid).toBe(false)
    expect(editor.state.doc).toBe(before)
    expect(editor.canUndo).toBe(false)
    await dispatchEditorCommand(editor, 'toggle-pixel-grid')
    expect(editor.state.pixelGrid).toBe(true)
  } finally { editor.dispose(); interfacePreference.reset() }
})