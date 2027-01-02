import { parseDocumentJson } from './document-compact-json'
import { expect, test } from 'vitest'
import { decodeDocumentBinary, encodeDocumentBinary } from './kernel/binfmt'
import { effectivePrototypeInteractions, type Interaction } from './prototype'
import { readPrototypeExtendedKey, writePrototypeInteractionKey } from './prototype-key-bindings'
import { editSketchPrototype } from './sketch-prototype-menu'
import { setSketchVisibility } from './sketch-visibility'
import { interfacePreference } from './interface-preference'
import { Editor } from './engine'
import { blank, node, validateDocument, type DesignDocument } from './model'
import {
  canConvertToHotspot, canRemovePrototypeLinks, canSetPrototypeStart,
  convertSelectionToHotspot, removePrototypeLinks, removeSketchNavigation, setPrototypeStart, sketchPreviewFrames, sketchPreviewStart,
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

test('Remove All Interactions clears direct selected interactions and keeps undo history', () => {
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
test('Sketch preview honors page, nested selection and multiple start points', async () => {
  const { editor, frame, other, button } = fixture()
  const { setSketchStart, setSketchNavigation } = await import('./sketch-prototype-actions')
  try {
    editor.reparent(button.id, other.id)
    const page = editor.state.page
    const start = (id: string) => sketchPreviewStart(editor.state.doc, page, id)
    expect(start(button.id)).toBe(other.id)
    editor.change('Link', draft => setSketchNavigation(draft, [button.id], frame.id))
    expect(start(frame.id)).toBe(frame.id)
    expect(sketchPreviewStart(editor.state.doc, page, frame.id, false)).toBe(other.id)
    editor.select([frame.id]); setPrototypeStart(editor)
    expect(start(frame.id)).toBe(frame.id)
    expect(start(other.id)).toBe(other.id)
    editor.change('Unmark', draft => setSketchStart(draft, page, other.id, false))
    expect(start(other.id)).toBe(other.id)
    expect(sketchPreviewStart(editor.state.doc, page)).toBe(frame.id)
    editor.undo()
    expect(start(other.id)).toBe(other.id)
  } finally { editor.dispose() }
})

test('238420 uses the selected screen or the first visible start in Layer List order', () => {
  const doc = blank()
  const [cart, order, welcome, account, profile] = [210, 420, 0, 210, 0].map(x => node('frame', x, 0, 160, 180))
  const group = node('section', 0, 0, 600, 240), child = node('rectangle', 0, 0, 30, 30)
  order.children.push(child.id)
  group.children = [order.id, welcome.id]
  const layers = [cart, order, welcome, group, child, account, profile]
  doc.nodes = Object.fromEntries(layers.map(n => [n.id, n]))
  const page = doc.pages[0]
  page.children = [cart.id, group.id]
  doc.pages.push({ ...page, id: 'other', name: 'Admin', children: [account.id, profile.id] })
  doc.prototype = { startNode: cart.id, interactions: {}, flows: [
    { id: 'two', name: 'Onboarding', startNode: welcome.id },
    { id: 'three', name: 'User profile', startNode: profile.id },
  ] }
  const menu = sketchPreviewFrames(doc, page.id)
  expect(menu.starts).toEqual([profile, welcome, cart])
  expect(menu.currentStarts).toEqual([welcome, cart])
  expect(menu.pages.map(p => p.frames)).toEqual([[welcome, order, cart], [profile, account]])
  expect(sketchPreviewFrames(doc, 'other').pages[0].page.id).toBe('other')
  expect(sketchPreviewStart(doc, page.id)).toBe(welcome.id)
  expect(sketchPreviewStart(doc, page.id, child.id)).toBe(order.id)
  expect(sketchPreviewStart(doc, page.id, profile.id)).toBe(welcome.id)
  page.children.reverse()
  expect(sketchPreviewStart(doc, page.id)).toBe(cart.id)
  group.visible = false
  expect(sketchPreviewFrames(doc, page.id).starts).toEqual([profile, cart])
  expect(sketchPreviewStart(doc, page.id, child.id)).toBe(cart.id)
  expect(doc.prototype.startNode).toBe(cart.id)
})

test('Ghent automatic links follow reordered frames and fall back below, even after a Sketch round-trip', async () => {
  const { editor, frame, other, button } = fixture()
  const { prototypeEvent, initialPrototype } = await import('./prototype')
  const { prototypeLinks } = await import('./canvas-navigation')
  const { dispatchEditorCommand } = await import('./editor-commands')
  const { interfacePreference } = await import('./interface-preference')
  const { export_sketch_json, import_sketch_json } = await import('./generated/design-kernel/design_kernel')
  const { sketchViewport, writeSketchViewport } = await import('./sketch-prototype-viewport')
  try {
    interfacePreference.set({ uiMode: 'sketch' })
    editor.reparent(button.id, frame.id)
    const third = editor.add('frame', { x: 720, y: 0, width: 320, height: 640 })
    editor.select([button.id])
    const before = editor.authoredDocument
    await dispatchEditorCommand(editor, 'sketch-auto-link-right')
    const check = (expected: string | undefined) => {
      const { doc, page } = editor.state
      expect(prototypeLinks(doc, page)[0]?.targetId).toBe(expected)
      const result = prototypeEvent(doc, initialPrototype(doc, frame.id), button.id, 'click')
      expect(result.current).toBe(expected ?? frame.id)
    }
    check(other.id)
    editor.update([other.id], n => { n.transform[4] = 0; n.transform[5] = 700 })
    check(third)
    editor.update([third], { visible: false })
    check(other.id)
    editor.update([other.id], { visible: false })
    check(undefined)
    editor.undo(); editor.undo(); editor.undo(); editor.undo()
    expect(editor.authoredDocument).toEqual(before)
    editor.redo()
    editor.change('Set viewport', draft => {
      draft.nodes[frame.id].prototypeOverflow = 'vertical'
      writeSketchViewport(draft, frame.id, { name: 'Custom', width: 320, height: 420 })
      draft.prototype!.interactions[button.id][0].trigger = 'mouse-down'
    })
    const back = parseDocumentJson(import_sketch_json(export_sketch_json(JSON.stringify(editor.authoredDocument)))).document
    expect(sketchViewport(back, back.nodes[frame.id])).toEqual({ name: 'Custom', width: 320, height: 420 })
    expect(back.nodes[frame.id].height).toBe(640)
    const result = prototypeEvent(back, initialPrototype(back, frame.id), button.id, 'mouse-down')
    expect(result.current).toBe(other.id)
    interfacePreference.set({ uiMode: 'figma' })
    editor.select([third])
    const current = editor.authoredDocument
    await dispatchEditorCommand(editor, 'sketch-auto-link-right')
    expect(editor.authoredDocument).toBe(current)
  } finally { interfacePreference.reset(); editor.dispose() }
})

test('Ghent visibility keeps the same hotspot live when hidden, restores on release, and remains independent of navigation', async () => {
  const { editor, frame, button, other } = fixture()
  const { setSketchVisibility, sketchVisibility } = await import('./sketch-visibility')
  const { setSketchNavigation } = await import('./sketch-prototype-actions')
  const { initialPrototype, prototypeDocument, prototypeEvent, endPrototypeMaintainedTrigger } = await import('./prototype')
  const { export_sketch_json, import_sketch_json } = await import('./generated/design-kernel/design_kernel')
  try {
    editor.reparent(button.id, frame.id)
    const original = editor.authoredDocument
    editor.change('Interaction', doc => {
      setSketchVisibility(doc, button.id, { mode: 'show', trigger: 'both' })
      setSketchNavigation(doc, [button.id], other.id)
    })
    const back = parseDocumentJson(import_sketch_json(export_sketch_json(JSON.stringify(editor.authoredDocument)))).document
    expect(sketchVisibility(back, button.id)).toEqual({mode:'show', trigger:'both'})
    const initial = initialPrototype(back, frame.id, undefined, true)
    const hidden = prototypeDocument(back, initial).nodes[button.id]
    expect(hidden.visible).toBe(false)
    expect(hidden.opacity).toBe(0)
    for (const trigger of ['while-hovering','while-pressing'] as const) {
      const shown = prototypeEvent(back, initial, button.id, trigger)
      expect(prototypeDocument(back, shown).nodes[button.id].opacity).toBe(1)
      const ended = endPrototypeMaintainedTrigger(back, shown, button.id, trigger)
      expect(prototypeDocument(back, ended).nodes[button.id].opacity).toBe(0)
    }
    expect(prototypeEvent(back, initial, button.id, 'click').current).toBe(other.id)
    expect(initialPrototype(back, frame.id).sketchSelfVisibility).toBeUndefined()
    editor.undo()
    expect(editor.authoredDocument).toEqual(original)
  } finally { editor.dispose() }
})

test('Native Sketch menu edits are undoable and leave unrelated visibility reactions intact', async () => {
  const { editor, frame, button, other } = fixture()
  const { dispatchEditorCommand, resolveDesktopEditorCommand } = await import('./editor-commands')
  const { canEditSketchPrototype, sketchPrototypeEditIds } = await import('./sketch-prototype-menu')
  const { setSketchNavigation } = await import('./sketch-prototype-actions')
  const { interfacePreference } = await import('./interface-preference')
  const { sketchVisibility } = await import('./sketch-visibility')
  try {
    interfacePreference.set({ uiMode: 'sketch' })
    editor.reparent(button.id, frame.id)
    editor.select([button.id])
    for (const id of sketchPrototypeEditIds) expect(resolveDesktopEditorCommand(id)).toBe(id)
    expect(canEditSketchPrototype(editor, 'sketch-trigger-hover')).toBe(false)
    editor.change('Navigation', doc => setSketchNavigation(doc, [button.id], other.id))
    await dispatchEditorCommand(editor, 'sketch-trigger-hover')
    await dispatchEditorCommand(editor, 'sketch-visibility-hide')
    await dispatchEditorCommand(editor, 'sketch-visibility-both')
    await dispatchEditorCommand(editor, 'sketch-slide-left')
    const original = editor.authoredDocument
    expect(original.prototype?.interactions[button.id][0]).toMatchObject({
      trigger: 'hover', actions: [{ kind: 'navigate', target: other.id, transitionStyle: 'slide-left', durationMs: 300 }],
    })
    await dispatchEditorCommand(editor, 'sketch-remove-interaction')
    expect(sketchVisibility(editor.authoredDocument, button.id)).toEqual({ mode:'hide', trigger:'both' })
    expect(editor.authoredDocument.prototype?.interactions[button.id].length).toBe(2)
    editor.undo()
    expect(editor.authoredDocument).toEqual(original)
    editor.select([button.id, other.id])
    expect(canEditSketchPrototype(editor, 'sketch-scroll-horizontal')).toBe(false)
    await dispatchEditorCommand(editor, 'sketch-scroll-horizontal')
    expect(editor.authoredDocument).toEqual(original)
    interfacePreference.set({ uiMode: 'figma' }); editor.select([button.id])
    await dispatchEditorCommand(editor, 'sketch-trigger-press')
    expect(editor.authoredDocument).toEqual(original)
  } finally { interfacePreference.reset(); editor.dispose() }
})

test('Maintain Scroll Position replaces a stale reset and playback keeps scroll', async () => {
  const { editor, frame, other, button } = fixture()
  const { dispatchEditorCommand } = await import('./editor-commands')
  const { interfacePreference } = await import('./interface-preference')
  const { initialPrototype, prototypeEvent } = await import('./prototype')
  try {
    interfacePreference.set({ uiMode: 'sketch' })
    editor.reparent(button.id, frame.id)
    editor.select([button.id])
    editor.change('Conflicting reset', doc => {
      doc.schemaVersion = 39
      doc.prototype = {
        startNode: frame.id,
        interactions: {
          [button.id]: [{ trigger: 'click', actions: [
            { kind: 'navigate', target: other.id, transitionStyle: 'none', transitionResetScrollPosition: true },
          ] }],
        },
      }
    })
    const action = () => editor.state.doc.prototype!.interactions![button.id][0].actions[0]
    const play = () => prototypeEvent(
      editor.state.doc, initialPrototype(editor.state.doc, frame.id, undefined, true), button.id, 'click')
    expect(play().navigation?.preserveScroll).toBe(false)
    await dispatchEditorCommand(editor, 'sketch-preserve-scroll')
    expect(action()).toMatchObject({ transitionPreserveScroll: true })
    expect(action().transitionResetScrollPosition).toBeUndefined()
    expect(play().navigation?.preserveScroll).toBe(true)
    editor.undo()
    expect(action().transitionPreserveScroll).toBeUndefined()
    expect(action().transitionResetScrollPosition).toBe(true)
    editor.redo()
    expect(action().transitionPreserveScroll).toBe(true)
    await dispatchEditorCommand(editor, 'sketch-preserve-scroll')
    expect(action().transitionPreserveScroll).toBe(false)
    expect(action().transitionResetScrollPosition).toBeUndefined()
    expect(play().navigation?.preserveScroll).toBe(false)
  } finally { interfacePreference.reset(); editor.dispose() }
})

test('Prototype visibility on an instance affects only that placement and relative links use its own frame', async () => {
  const { editor, frame, other, button } = fixture()
  const { setSketchNavigation } = await import('./sketch-prototype-actions')
  const { setSketchVisibility } = await import('./sketch-visibility')
  const { initialPrototype, prototypeEvent, prototypeDocument } = await import('./prototype')
  const { kernelLayout } = await import('./kernel/picking')
  try {
    editor.select([button.id])
    const main = editor.createComponent()
    editor.update([main], n => { n.transform[4] = 800 })
    const one = editor.insertComponent(main, { x: 80, y: 75 }, frame.id)
    const two = editor.insertComponent(main, { x: 80, y: 185 }, frame.id)
    editor.change('Component interactions', doc => {
      setSketchNavigation(doc, [button.id], null, true)
      setSketchVisibility(doc, button.id, { mode:'hide', trigger:'hover' })
    })
    const doc = editor.state.doc
    const first = doc.nodes[one].children[0], second = doc.nodes[two].children[0]
    const state = initialPrototype(doc, frame.id, undefined, true)
    expect(prototypeEvent(doc, state, first, 'click').current).toBe(other.id)
    const hidden = prototypeEvent(doc, state, first, 'while-hovering')
    expect(hidden.layerVisibility?.[first]).toBe(false)
    const played = kernelLayout(prototypeDocument(doc, hidden))
    expect(played.nodes[first].opacity).toBe(0)
    expect(played.nodes[second].opacity).toBe(1)
    expect(played.nodes[button.id].opacity).toBe(1)
    expect(editor.state.doc).toBe(doc)
  } finally { editor.dispose() }
})


test('Remove All Interactions recursively clears the selection subtree and stays undoable', async () => {
  const { removePrototypeLinks, canRemovePrototypeLinks } = await import('./sketch-prototype-actions')
  const doc = blank('Remove all')
  doc.schemaVersion = 39
  const home = node('frame', 0, 0, 320, 640), group = node('group', 10, 10, 100, 100), leaf = node('rectangle', 5, 5, 30, 30)
  const other = node('frame', 360, 0, 320, 640)
  group.children = [leaf.id]; home.children = [group.id]
  doc.nodes = { [home.id]: home, [group.id]: group, [leaf.id]: leaf, [other.id]: other }
  doc.pages[0].children = [home.id, other.id]
  doc.prototype = { startNode: other.id, interactions: {
    [home.id]: [{ trigger: 'click', actions: [{ kind: 'navigate', target: other.id }] }],
    [group.id]: [{ trigger: 'hover', actions: [{ kind: 'navigate', target: other.id }] }],
    [leaf.id]: [{ trigger: 'click', actions: [{ kind: 'navigate', target: other.id }] }],
    [other.id]: [{ trigger: 'click', actions: [{ kind: 'back' }] }],
  } }
  const editor = new Editor(doc)
  try {
    editor.select([home.id])
    expect(canRemovePrototypeLinks(editor)).toBe(true)
    const before = editor.authoredDocument
    expect(removePrototypeLinks(editor)).toBe(true)
    expect(editor.state.doc.prototype?.interactions?.[home.id]).toBeUndefined()
    expect(editor.state.doc.prototype?.interactions?.[group.id]).toBeUndefined()
    expect(editor.state.doc.prototype?.interactions?.[leaf.id]).toBeUndefined()
    expect(editor.state.doc.prototype?.interactions?.[other.id]).toEqual([{ trigger: 'click', actions: [{ kind: 'back' }] }])
    expect(editor.state.doc.prototype?.startNode).toBe(other.id)
    editor.undo()
    expect(editor.authoredDocument).toEqual(before)
  } finally { editor.dispose() }
})

test('Linking to a loose layer wraps it as an Overlay frame with FD round-trip and undo', async () => {
  const { setSketchNavigation } = await import('./sketch-prototype-actions')
  const { sketchOverlay } = await import('./sketch-overlay')
  const { export_sketch_json, import_sketch_json, forma_encode_json, forma_decode_json } = await import('./generated/design-kernel/design_kernel')
  const { parseDocumentJson } = await import('./document-compact-json')
  const doc = blank('Auto overlay')
  doc.schemaVersion = 39
  const home = node('frame', 0, 0, 320, 640)
  const button = node('rectangle', 20, 30, 80, 40); button.name = 'Open tooltip'
  const loose = node('group', 500, 100, 120, 80); loose.name = 'Tooltip'
  const icon = node('rectangle', 0, 0, 120, 80); icon.name = 'Icon'
  home.children = [button.id]
  loose.children = [icon.id]
  doc.nodes = { [home.id]: home, [button.id]: button, [loose.id]: loose, [icon.id]: icon }
  doc.pages[0].children = [home.id, loose.id]
  doc.prototype = { startNode: home.id, interactions: {} }
  const editor = new Editor(doc)
  try {
    const before = editor.authoredDocument
    editor.select([button.id])
    editor.change('连接原型画框', draft => setSketchNavigation(draft, [button.id], loose.id))
    const after = editor.state.doc
    const wrapperId = after.pages[0].children.find(id => id !== home.id)
    expect(wrapperId).toBeTruthy()
    const wrapper = after.nodes[wrapperId!]
    expect(wrapper.kind).toBe('frame')
    expect(wrapper.name).toBe('Tooltip')
    expect(wrapper.children).toEqual([loose.id])
    expect(wrapper.width).toBe(120)
    expect(wrapper.height).toBe(80)
    expect(after.nodes[loose.id].transform).toEqual([1, 0, 0, 1, 0, 0])
    expect(sketchOverlay(after, wrapper)).toMatchObject({ interaction: 0 })
    expect(after.prototype?.interactions?.[button.id][0].actions[0]).toMatchObject({ kind: 'overlay', target: wrapperId })
    expect(after.prototype?.startNode).toBe(home.id)
    editor.undo()
    expect(editor.authoredDocument).toEqual(before)
    editor.redo()
    const reopened = parseDocumentJson(import_sketch_json(export_sketch_json(JSON.stringify(editor.authoredDocument)))).document as DesignDocument
    const reopenedWrapper = Object.values(reopened.nodes).find(item => item.kind === 'frame' && item.name === 'Tooltip')
    const reopenedButton = Object.values(reopened.nodes).find(item => item.name === 'Open tooltip')
    expect(reopenedWrapper).toBeDefined()
    expect(reopenedButton).toBeDefined()
    expect(sketchOverlay(reopened, reopenedWrapper)).toBeDefined()
    expect(reopened.prototype?.interactions?.[reopenedButton!.id][0].actions[0]).toMatchObject({ target: reopenedWrapper!.id })
    const fd = parseDocumentJson(forma_decode_json(forma_encode_json(JSON.stringify(editor.authoredDocument)))) as DesignDocument
    const fdWrapper = Object.values(fd.nodes).find(item => item.kind === 'frame' && item.name === 'Tooltip')
    const fdButton = Object.values(fd.nodes).find(item => item.name === 'Open tooltip')
    expect(sketchOverlay(fd, fdWrapper)).toMatchObject({ interaction: 0 })
    expect(fd.prototype?.interactions?.[fdButton!.id][0].actions[0]).toMatchObject({ kind: 'overlay', target: fdWrapper!.id })
  } finally { editor.dispose() }
})

test('A non-frame layer inside an existing frame still rejects direct linking', async () => {
  const { setSketchNavigation } = await import('./sketch-prototype-actions')
  const doc = blank('Invalid target')
  doc.schemaVersion = 39
  const home = node('frame', 0, 0, 320, 640)
  const source = node('rectangle', 10, 10, 50, 20), inner = node('rectangle', 30, 30, 20, 20)
  home.children = [source.id, inner.id]
  doc.nodes = { [home.id]: home, [source.id]: source, [inner.id]: inner }
  doc.pages[0].children = [home.id]
  expect(() => setSketchNavigation(doc, [source.id], inner.id)).toThrow('无效的目标画框')
  expect(doc.pages[0].children).toEqual([home.id])
})

test.each(['wire', 'menu', 'visibility', 'clear'])('#6673 Sketch %s edits keep extended keys on their original actions', mode => {
  const { editor, button, frame, other } = fixture()
  const id = button.id
  function keys(doc: DesignDocument) {
    return effectivePrototypeInteractions(doc, id).filter(event => event.trigger === 'key')
      .map(event => [event.key, event.actions[0].target])
  }
  try {
    interfacePreference.set({ uiMode: 'sketch' })
    if (mode === 'visibility') editor.reparent(id, frame.id)
    editor.select([id])
    editor.change('Setup', doc => {
      doc.schemaVersion = 42
      doc.prototype = { startNode: frame.id, interactions: {} }
      if (mode === 'visibility') setSketchVisibility(doc, id, { mode: 'show', trigger: 'both' })
      const events: Interaction[] = doc.prototype.interactions[id] ??= []
      if (mode !== 'visibility') events.push({ trigger: 'click', actions: [{ kind: 'navigate', target: frame.id }] })
      events.push(
        { trigger: 'key', key: 'K', actions: [{ kind: 'navigate', target: other.id }] },
        { trigger: 'key', key: 'G', actions: [{ kind: 'navigate', target: frame.id }] },
      )
      writePrototypeInteractionKey(doc, id, events.length - 2, 'Cmd+K')
    })
    const before = editor.authoredDocument
    const expected = [['Cmd+K', other.id], ['G', frame.id]]
    expect(keys(before)).toEqual(expected)
    if (mode === 'menu') editSketchPrototype(editor, 'sketch-remove-interaction')
    if (mode === 'wire') editor.change('Disconnect', doc => { removeSketchNavigation(doc, [id]) })
    if (mode === 'visibility') editSketchPrototype(editor, 'sketch-visibility-toggle')
    if (mode === 'clear') expect(removePrototypeLinks(editor)).toBe(true)
    const after = editor.authoredDocument
    const remaining = mode === 'clear' ? [] : expected
    expect(keys(after)).toEqual(remaining)
    expect(after.prototype?.interactions[id]?.length ?? 0).toBe(mode === 'clear' ? 0 : mode === 'visibility' ? 3 : 2)
    expect(readPrototypeExtendedKey(after, id, 1)).toBeUndefined()
    expect(readPrototypeExtendedKey(after, id, 2)).toBeUndefined()
    const reopened = validateDocument(decodeDocumentBinary(encodeDocumentBinary(after)))
    expect(keys(reopened)).toEqual(remaining)
    editor.undo()
    expect(editor.authoredDocument).toEqual(before)
    editor.redo()
    expect(editor.authoredDocument).toEqual(after)
  } finally { interfacePreference.reset(); editor.dispose() }
})

test('#6673 Sketch changes only the removed trigger and keeps a surviving multi-action key', () => {
  const { editor, button, frame, other } = fixture()
  const id = button.id
  try {
    interfacePreference.set({ uiMode: 'sketch' })
    editor.select([id])
    editor.change('Setup', doc => {
      doc.schemaVersion = 42
      doc.prototype = { interactions: { [id]: [
        { trigger: 'key', key: 'K', actions: [{ kind: 'navigate', target: frame.id }, { kind: 'back' }] },
        { trigger: 'key', key: 'G', actions: [{ kind: 'navigate', target: other.id }] },
      ] } }
      writePrototypeInteractionKey(doc, id, 0, 'Cmd+K')
      writePrototypeInteractionKey(doc, id, 1, 'Ctrl+Shift+G')
    })
    editSketchPrototype(editor, 'sketch-remove-interaction')
    expect(effectivePrototypeInteractions(editor.authoredDocument, id).map(event => event.key)).toEqual(['Cmd+K', 'Ctrl+Shift+G'])
    expect(editor.authoredDocument.prototype?.interactions[id][0].actions).toEqual([{ kind: 'back' }])
    editSketchPrototype(editor, 'sketch-trigger-hover')
    expect(editor.authoredDocument.prototype?.interactions[id][0].trigger).toBe('hover')
    expect(readPrototypeExtendedKey(editor.authoredDocument, id, 0)).toBeUndefined()
    expect(readPrototypeExtendedKey(editor.authoredDocument, id, 1)).toBe('Ctrl+Shift+G')
    editor.undo()
    expect(readPrototypeExtendedKey(editor.authoredDocument, id, 0)).toBe('Cmd+K')
  } finally { interfacePreference.reset(); editor.dispose() }
})

test('#6673 removing a direct Sketch link leaves active instance override keys alone', () => {
  const doc = blank()
  const owner = node('frame')
  const target = node('frame')
  const layer = node('rectangle')
  for (const item of [owner, target, layer]) doc.nodes[item.id] = item
  doc.pages[0].children = [owner.id, target.id, layer.id]
  const event: Interaction = { trigger: 'key', key: 'G', actions: [{ kind: 'navigate', target: target.id }] }
  layer.instance = { componentId: owner.id, propertyValues: {}, overrides: { $root: { prototypeInteractions: [event] } } }
  doc.prototype = { interactions: { [layer.id]: [{ trigger: 'click', actions: [{ kind: 'navigate', target: target.id }] }] } }
  expect(writePrototypeInteractionKey(doc, layer.id, 0, 'Alt+G')).toBe(true)
  expect(removeSketchNavigation(doc, [layer.id])).toBe(true)
  expect(effectivePrototypeInteractions(doc, layer.id).map(item => item.key)).toEqual(['Alt+G'])
})
