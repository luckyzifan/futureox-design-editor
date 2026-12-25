import { afterEach, expect, test, vi } from 'vitest'
// @ts-expect-error .mjs desktop menu builder has no .d.ts file.
import { buildSketchMenus } from '../../design-desktop/src/application-menu.mjs'
import { dispatchEditorCommand } from './editor-commands'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { blank, node, paint } from './model'
import { sketchDefaultStyle } from './sketch-default-style'
import { sketchLayerPreference } from './sketch-layer-preference'
import { createShapeSeed } from './shape-creation'
import { bindMakeGridDialog, requestMakeGrid, getMakeGridPreview, adjustMakeGridPreview, clearMakeGridPreview, setMakeGridPreview, type MakeGridTarget } from './sketch-make-grid'

const editors: Editor[] = []
afterEach(() => {
  editors.splice(0).forEach(editor => editor.dispose())
  sketchDefaultStyle.clear()
  sketchLayerPreference.reset()
  interfacePreference.reset()
})

function sketchMenus(sendCommand: (command: string) => void = () => {}) {
  return buildSketchMenus({
    platform: 'darwin', interfaceLocale: 'en', sketchPrototypeMenu: {},
    sketchLibraryEdit: 'none', sketchFrameOrder: 'ltr', sketchPathAction: 'none',
    sendCommand,
  }) as { label: string; submenu: { label?: string; submenu?: { label?: string; click?: () => void }[] }[] }[]
}
function labels(submenu: { label?: string }[] | undefined) {
  return (submenu ?? []).map(item => item.label)
}
function submenu(menu: string, item: string) {
  const top = sketchMenus().find(entry => entry.label === menu)
  return top?.submenu.find(entry => entry.label === item)?.submenu
}

test('Sketch 2026.4 Layer menu exposes Style tints, Pin directions, Width/Height modes, and Clip Content', () => {
  const style = labels(submenu('Layer', 'Style'))
  expect(style).toEqual(expect.arrayContaining(['Move Fills to Tints', 'Copy Fills to Tints', 'Set as Default Style', 'Remove Unused Styles']))
  const pin = labels(submenu('Layer', 'Pin'))
  expect(pin).toEqual(expect.arrayContaining(['Pin to Left', 'Pin to Right', 'Pin to Top', 'Pin to Bottom', 'Pin to All', 'Pin to None', 'Reset Pins to Default']))
  const sizingLabels = ['Fixed', 'Fit', 'Fill', 'Relative', undefined, 'Size to Fit', 'Size to Fill']
  expect(labels(submenu('Layer', 'Width'))).toEqual(sizingLabels)
  expect(labels(submenu('Layer', 'Height'))).toEqual(sizingLabels)
  expect(labels(sketchMenus().find(entry => entry.label === 'Layer')?.submenu)).toContain('Clip Content')
  expect(labels(submenu('Layer', 'Path'))).toContain('Offset…')
})

test('Set as Default Style applies the captured fills, strokes, and radii to a new Sketch shape', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  const source = node('rectangle', 0, 0, 40, 20)
  source.fills = [paint('#3366ff')]
  source.radii = [6, 6, 6, 6]
  const doc = blank('default style')
  doc.nodes[source.id] = source
  doc.pages[0].children = [source.id]
  const editor = new Editor(doc)
  editors.push(editor)
  editor.select([source.id])
  await dispatchEditorCommand(editor, 'style-set-default-style')
  expect(sketchDefaultStyle.getSnapshot()?.fills[0]).toMatchObject({ kind: 'solid', color: '#3366ff' })
  const seed = createShapeSeed('ellipse')
  expect(seed.fills[0]).toMatchObject({ kind: 'solid', color: '#3366ff' })
  expect(seed.radii).toEqual([0, 0, 0, 0])
  const rectangle = createShapeSeed('rectangle')
  expect(rectangle.radii).toEqual([6, 6, 6, 6])
})

test('Move Fills to Tints converts one instance background fill into the supported tint paint', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  const master = node('frame', 0, 0, 80, 40)
  master.component = { variants: {}, properties: {} }
  const instance = node('frame', 0, 80, 80, 40)
  instance.instance = { componentId: master.id, overrides: {}, propertyValues: {} }
  instance.fills = [paint('#cc2200')]
  const doc = blank('instance tint')
  doc.nodes = { [master.id]: master, [instance.id]: instance }
  doc.pages[0].children = [master.id, instance.id]
  const editor = new Editor(doc)
  editors.push(editor)
  editor.select([instance.id])
  await dispatchEditorCommand(editor, 'style-move-fills-to-tints')
  expect(editor.state.doc.nodes[instance.id].fills[0].id).toBe('sketch-instance-tint')
})

test('converting a tinted group to a frame fails closed instead of turning the tint into a frame background', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  const group = node('group', 0, 0, 100, 80)
  const child = node('rectangle', 10, 10, 40, 40)
  group.children = [child.id]
  group.fills = [paint('#007aff')]
  const doc = blank('tinted group')
  doc.nodes = { [group.id]: group, [child.id]: child }
  doc.pages[0].children = [group.id]
  const editor = new Editor(doc)
  editors.push(editor)
  const notify = vi.spyOn(editor, 'notify')
  editor.select([group.id])
  await dispatchEditorCommand(editor, 'sketch-container-frame')
  expect(editor.state.doc.nodes[group.id].kind).toBe('group')
  expect(editor.state.doc.nodes[group.id].fills).toHaveLength(1)
  expect(notify).toHaveBeenCalledWith(expect.stringContaining('Remove the group tints'))
})

test('Make Grid canvas handles adjust the live preview without writing the document', () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  const a = node('rectangle', 0, 0, 40, 40)
  const b = node('rectangle', 60, 0, 40, 40)
  const doc = blank('grid handles')
  doc.nodes = { [a.id]: a, [b.id]: b }
  doc.pages[0].children = [a.id, b.id]
  const editor = new Editor(doc)
  editors.push(editor)
  let target: MakeGridTarget | undefined
  const unbind = bindMakeGridDialog(editor, selected => { target = selected })
  editor.select([a.id, b.id])
  requestMakeGrid(editor)
  unbind()
  expect(target).toBeDefined()
  setMakeGridPreview(editor, { target: target!, options: { ...target!.source.existing } })
  const before = editor.state.doc
  expect(adjustMakeGridPreview(editor, { rows: 3, columns: 3, gapX: 8, gapY: 6 })).toBe(true)
  expect(getMakeGridPreview(editor)?.options).toEqual({ rows: 3, columns: 3, gapX: 8, gapY: 6 })
  expect(editor.state.doc).toBe(before)
  clearMakeGridPreview(editor)
})

test('Sketch duplicate preferences preserve the default behavior and opt into native offset/rename', () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  const art = node('frame', 0, 0, 200, 200)
  const child = node('rectangle', 10, 10, 40, 40)
  art.children = [child.id]
  const doc = blank('duplicate preference')
  doc.nodes = { [art.id]: art, [child.id]: child }
  doc.pages[0].children = [art.id]
  const editor = new Editor(doc)
  editors.push(editor)
  editor.select([child.id])
  const original = editor.state.doc.nodes[child.id]
  const defaultCopy = editor.duplicate()
  expect(defaultCopy?.status).toBe('committed')
  const defaultId = editor.state.selection[0]
  expect(editor.state.doc.nodes[defaultId].transform.slice(4)).toEqual(original.transform.slice(4))
  // #5383 numeric sibling names apply whenever renameDuplicates is enabled.
  expect(editor.state.doc.nodes[defaultId].name).toBe(`${original.name} 2`)
  // Default duplication is stationary and keeps native graphic numbering on repeat.
  editor.duplicate()
  const repeatId = editor.state.selection[0]
  expect(editor.state.doc.nodes[repeatId].transform.slice(4)).toEqual(original.transform.slice(4))
  expect(editor.state.doc.nodes[repeatId].name).toBe(`${original.name} 3`)
  expect(editor.state.doc.nodes[child.id].name).toBe(original.name)

  sketchLayerPreference.set({ duplicateOffset: true, renameDuplicates: false })
  editor.select([child.id])
  editor.duplicate()
  const offsetId = editor.state.selection[0]
  expect(editor.state.doc.nodes[offsetId].transform.slice(4)).toEqual([original.transform[4] + 10, original.transform[5] + 10])
  expect(editor.state.doc.nodes[offsetId].name).toBe(original.name)
})

test('Sketch width and height fit/fill menu items invoke the exact axis commands (#4621)', () => {
  const send=vi.fn()
  const layer=sketchMenus(send).find(entry=>entry.label==='Layer')
  for (const [name, axis] of [['Width','width'],['Height','height']] as const) {
    const submenu=layer?.submenu.find(entry=>entry.label===name)?.submenu
    const fit=submenu?.find(entry=>entry.label==='Size to Fit')
    const fill=submenu?.find(entry=>entry.label==='Size to Fill')
    expect(fit?.click).toBeTypeOf('function')
    expect(fill?.click).toBeTypeOf('function')
    fit?.click?.()
    fill?.click?.()
    expect(send).toHaveBeenNthCalledWith(axis==='width'?1:3,`fit-frame-${axis}`)
    expect(send).toHaveBeenNthCalledWith(axis==='width'?2:4,`size-to-fill-${axis}`)
  }
  expect(send).toHaveBeenCalledTimes(4)
})
