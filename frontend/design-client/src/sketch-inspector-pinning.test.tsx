// @vitest-environment jsdom
import { parseDocumentJson } from './document-compact-json'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { strFromU8, unzipSync, zipSync } from 'fflate'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { export_sketch_json, import_sketch_json } from './generated/design-kernel/design_kernel'
import { Inspector } from './Inspector'
import { Editor } from './engine'
import { PendingEditContext } from './pending-edit-context'
import { interfacePreference } from './interface-preference'
import { blank, defaultLayout, node, type Constraints, type DesignDocument, type Matrix } from './model'
import { selectionParentBounds } from './canvas-view'

let root: Root | undefined
let editor: Editor | undefined

beforeEach(() => interfacePreference.reset())
afterEach(async () => {
  await act(async () => root?.unmount())
  editor?.dispose()
  root = editor = undefined
  document.body.replaceChildren()
})

async function mount({ pins, transform, at = [20, 30], flow = false, uiMode = 'sketch' }: {
  pins?: Constraints; transform?: Matrix; at?: [number, number]; flow?: boolean; uiMode?: 'sketch' | 'figma'
} = {}) {
  interfacePreference.set({ uiMode })
  const doc = blank('Inspector pins')
  const parent = node('frame', 50, 60, 300, 200)
  const child = node('rectangle', at[0], at[1], 40, 50)
  if (pins) child.constraints = pins
  if (transform) child.transform = transform
  if (flow) parent.layout = { ...defaultLayout(), mode: 'horizontal' }
  parent.children = [child.id]
  doc.nodes = { [parent.id]: parent, [child.id]: child }
  doc.pages[0].children = [parent.id]
  const instance = editor = new Editor(doc)
  instance.select([child.id])
  const host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => root!.render(<PendingEditContext.Provider value={instance}><Inspector editor={instance} /></PendingEditContext.Provider>))
  return { editor: instance, childId: child.id, constraints: () => instance.authoredDocument.nodes[child.id].constraints,
    bounds: () => selectionParentBounds(instance.state.doc, child.id) }
}

function pin(edge: string) {
  const button = document.querySelector<HTMLButtonElement>(`.constraint-box .edge-${edge}`)
  expect(button).not.toBeNull()
  return button!
}

async function click(target: Element, modifiers: MouseEventInit = {}) {
  await act(async () => target.dispatchEvent(new MouseEvent('click', { bubbles: true, ...modifiers })))
}

function pressed() {
  return ['left', 'right', 'top', 'bottom'].filter(edge => pin(edge).getAttribute('aria-pressed') === 'true')
}

async function menuItem(label: string) {
  await act(async () => pin('left').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 })))
  const target = [...document.querySelectorAll('[role="menuitem"]')].find(element => element.textContent === label)
  expect(target).toBeDefined()
  await click(target!)
}

async function setInput(label: string, input: string) {
  const field = document.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!
  await act(async () => {
    field.focus()
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, input)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await act(async () => field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })))
}
const setDimension = (label: 'W' | 'H', input: string) => setInput(label, input)

test('Sketch edges reflect authored pins and Option switches or clears the axis', async () => {
  const model = await mount()
  expect(model.constraints()).toBeUndefined()
  expect(pressed()).toEqual([])
  await click(pin('left'))
  expect(pressed()).toEqual(['left'])
  expect(model.constraints()).toMatchObject({ horizontal: 'start', vertical: 'scale' })
  await click(pin('right'), { altKey: true })
  expect(pressed()).toEqual(['right'])
  await click(pin('right'))
  expect(pressed()).toEqual([])
  expect(model.constraints()).toMatchObject({ horizontal: 'scale', vertical: 'scale' })
  await click(pin('right'), { altKey: true })
  expect(pressed()).toEqual(['left', 'right'])
  await click(pin('left'), { altKey: true })
  expect(pressed()).toEqual([])
  await click(pin('top'))
  await click(pin('bottom'))
  expect(pressed()).toEqual(['top', 'bottom'])
  await click(pin('top'), { shiftKey: true })
  expect(pressed()).toEqual(['bottom'])
})

test('Sketch Auto Pin reuses the selection command and pin menu edits undo in one step', async () => {
  const model = await mount({ at: [246, 137] })
  const revision = model.editor.state.version
  expect(pin('center').getAttribute('aria-label')).toBe('自动固定选区')
  await click(pin('center'))
  expect(model.editor.state.version).toBe(revision + 1)
  expect(pressed()).toEqual(['right', 'bottom'])
  await click(pin('center'))
  expect(model.constraints()).toBeUndefined()
  await menuItem('恢复默认固定')
  expect(pressed()).toEqual(['left', 'top'])
  expect(model.constraints()).toMatchObject({ horizontal: 'start', vertical: 'start' })
  await menuItem('固定全部边')
  expect(pressed()).toEqual(['left', 'right', 'top', 'bottom'])
  await act(async () => model.editor.undo())
  expect(pressed()).toEqual(['left', 'top'])
  await menuItem('取消全部固定')
  expect(model.constraints()).toMatchObject({ horizontal: 'scale', vertical: 'scale' })
  expect(pressed()).toEqual([])
  // Unpinned fixed layer floats its center proportionally on parent resize.
  const parentId = model.editor.state.doc.pages[0].children[0]
  const beforePos = model.editor.state.doc.nodes[model.childId].transform.slice(4)
  await act(async () => model.editor.update([parentId], frame => { frame.width = 400; frame.height = 300 }, '缩放画板'))
  expect(model.editor.state.doc.nodes[model.childId].transform.slice(4)).toEqual([(beforePos[0] + 20) * (400 / 300) - 20, (beforePos[1] + 25) * (300 / 200) - 25])
  await act(async () => model.editor.undo())
  await menuItem('自动固定选区')
  expect(pressed()).toEqual(['right', 'bottom'])
})

test('Figma keeps its existing default and Shift transitions', async () => {
  const model = await mount({ uiMode: 'figma' })
  expect(pressed()).toEqual(['left', 'top'])
  await click(pin('right'), { shiftKey: true })
  expect(model.constraints()?.horizontal).toBe('stretch')
  expect(pressed()).toEqual(['left', 'right', 'top'])
  await click(pin('center'))
  expect(pin('center').getAttribute('aria-pressed')).toBe('true')
})

test('Sketch fixed children can keep their width when switching to relative in a plain frame', async () => {
  const model = await mount()
  const trigger = document.querySelector<HTMLButtonElement>('button[aria-label="宽度模式"]')!
  expect(trigger).not.toBeNull()
  expect(trigger.getAttribute('aria-haspopup')).toBe('listbox')
  await click(trigger)
  const relative = document.querySelector<HTMLButtonElement>('[role="listbox"][aria-label="宽度模式"] [role="option"][data-value="relative"]')!
  expect(relative).not.toBeNull()
  expect(relative.disabled).toBe(false)
  await click(relative)
  expect(document.querySelector('[role="listbox"][aria-label="宽度模式"]')).toBeNull()
  const edited = model.editor.authoredDocument.nodes[model.childId]
  expect(edited.sizing).toMatchObject({ width: 'relative', widthRatio: 40 / 300 })
  expect(edited.width).toBe(40)
  expect(edited.constraints).toBeUndefined()
})

test('Figma plain frames keep the existing ordinary sizing choices', async () => {
  await mount({ uiMode: 'figma' })
  expect(document.querySelector('select[aria-label="宽度模式"]')).toBeNull()
  const trigger = document.querySelector<HTMLButtonElement>('button[aria-label="宽度模式"]')!
  expect(trigger.getAttribute('aria-haspopup')).toBe('listbox')
  await click(trigger)
  const menu = document.querySelector<HTMLElement>('[role="listbox"][aria-label="宽度模式"]')!
  expect(menu).not.toBeNull()
  expect(menu.querySelector('[data-value="relative"]')).toBeNull()
  await act(async () => { menu.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })) })
  expect(document.querySelector('[role="listbox"][aria-label="宽度模式"]')).toBeNull()
})

test.each([
  { label: 'W' as const, value: '80', pins: { horizontal: 'end', vertical: 'center' } as const, change: { x: -20, width: 80 } },
  { label: 'H' as const, value: '100', pins: { horizontal: 'center', vertical: 'end' } as const, change: { y: -20, height: 100 } },
  { label: 'W' as const, value: '80', pins: { horizontal: 'start', vertical: 'center' } as const, change: { x: 20, width: 80 } },
  { label: 'W' as const, value: '80l', pins: { horizontal: 'end', vertical: 'center' } as const, change: { x: 20, width: 80 } },
])('Sketch $label=$value preserves the appropriate edge and undoes once', async ({ label, value, pins, change }) => {
  const model = await mount({ pins })
  const before = model.bounds()
  await setDimension(label, value)
  expect(model.bounds()).toEqual({ ...before, ...change })
  await act(async () => model.editor.undo())
  expect(model.bounds()).toEqual(before)
  expect(model.editor.canUndo).toBe(false)
})

test('Sketch uses the parent-space right edge of a mirrored child', async () => {
  const model = await mount({ transform: [-1, 0, 0, 1, 60, 30], pins: { horizontal: 'end', vertical: 'center' } })
  expect(model.bounds().x).toBe(20)
  await setDimension('W', '80')
  expect(model.bounds()).toMatchObject({ x: -20, width: 80 })
})

test('Sketch leaves flow placement under stack control', async () => {
  const model = await mount({ flow: true, pins: { horizontal: 'end', vertical: 'end' } })
  const before = model.bounds()
  await setDimension('W', '80')
  expect(model.bounds()).toEqual({ ...before, width: 80 })
})

test.each([
  { mask: 27, expectedPins: ['left', 'top'], resized: [20, 30, 80, 17.5] },
  { mask: 11, expectedPins: ['left', 'top'], resized: [20, 30, 80, 10] },
  { mask: 54, expectedPins: ['right', 'bottom'], resized: [80, 82.5, 80, 17.5] },
] as const)('Sketch imported mask $mask shows its single pinned edges, resizes proportionally on multi-root pages, undoes, and round-trips', async ({ mask, expectedPins, resized }) => {
  interfacePreference.set({ uiMode: 'sketch' })
  const encode = (value: unknown) => new TextEncoder().encode(JSON.stringify(value))
  const docId = '11111111-1111-4111-8111-111111111111'
  const pageId = '22222222-2222-4222-8222-222222222222'
  const frameId = '33333333-3333-4333-8333-333333333333'
  const siblingBoardId = '44444444-4444-4444-8444-444444444444'
  const childId = '55555555-5555-4555-8555-555555555555'
  const bytes = zipSync({
    'meta.json': encode({ app: 'com.bohemiancoding.sketch3', appVersion: '69.2', version: 134 }),
    'document.json': encode({ _class: 'document', do_objectID: docId, pages: [{ _ref: `pages/${pageId}` }] }),
    [`pages/${pageId}.json`]: encode({
      _class: 'page', do_objectID: pageId, name: 'Page',
      layers: [
        {
          _class: 'artboard', do_objectID: frameId, name: 'Frame',
          frame: { _class: 'rect', x: 0, y: 0, width: 100, height: 80 },
          layers: [{
            _class: 'rectangle', do_objectID: childId, name: 'Child',
            frame: { _class: 'rect', x: 20, y: 30, width: 40, height: 10 },
            resizingConstraint: mask,
          }],
        },
        {
          _class: 'artboard', do_objectID: siblingBoardId, name: 'Sibling',
          frame: { _class: 'rect', x: 240, y: 0, width: 100, height: 80 },
          layers: [],
        },
      ],
    }),
  })
  const report = parseDocumentJson(import_sketch_json(bytes)) as { document: DesignDocument }
  const instance = editor = new Editor(report.document)
  instance.select([childId])
  const host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => root!.render(<PendingEditContext.Provider value={instance}><Inspector editor={instance} /></PendingEditContext.Provider>))
  expect(pressed()).toEqual([...expectedPins])

  const box = () => {
    const n = instance.state.doc.nodes[childId]
    return [n.transform[4], n.transform[5], n.width, n.height]
  }
  expect(box()).toEqual([20, 30, 40, 10])

  await act(async () => instance.update([frameId], frame => { frame.width = 200; frame.height = 140 }, '缩放画板'))
  expect(box()).toEqual([...resized])

  const exportedZip = unzipSync(new Uint8Array(export_sketch_json(JSON.stringify(instance.authoredDocument))))
  const pageEntry = Object.entries(exportedZip).find(([name]) => name.startsWith('pages/'))!
  const exportedPage = JSON.parse(strFromU8(pageEntry[1])) as { layers: Array<{ do_objectID: string; layers: Array<{ resizingConstraint: number }> }> }
  const exportedFrame = exportedPage.layers.find(layer => layer.do_objectID === frameId.toUpperCase() || layer.layers?.length === 1)!
  expect(exportedFrame.layers[0].resizingConstraint).toBe(mask)

  await act(async () => instance.undo())
  expect(box()).toEqual([20, 30, 40, 10])
  expect(instance.canUndo).toBe(false)
})

test('Sketch fixed dimensions use the parent for bare percentages and the child for arithmetic', async () => {
  const { editor, childId } = await mount()
  const child = () => editor.state.doc.nodes[childId]
  const transform = child().transform
  await setDimension('W', '50%')
  await setDimension('H', '50%')
  await setDimension('W', '50%')
  expect(child()).toMatchObject({ width: 150, height: 100, transform })
  await act(async () => { editor.undo() })
  expect(child()).toMatchObject({ width: 150, height: 50 })
  await act(async () => { editor.redo() })
  expect(child().height).toBe(100)
  await setDimension('W', '*50%')
  await setDimension('H', '/2')
  expect(child()).toMatchObject({ width: 75, height: 50 })
})

test('Figma fixed dimensions retain the current field as the percentage base', async () => {
  const { editor, childId } = await mount({ uiMode: 'figma' })
  await setDimension('W', '50%')
  expect(editor.state.doc.nodes[childId].width).toBe(20)
})

test('Sketch arrow steps publish immediately and Escape only discards unfinished typing', async () => {
  const { editor, childId } = await mount()
  const width = () => editor.state.doc.nodes[childId].width
  const field = document.querySelector<HTMLInputElement>('input[aria-label="W"]')!
  const press = async (key: string, shiftKey = false) => act(async () => {
    field.dispatchEvent(new KeyboardEvent('keydown', { key, shiftKey, cancelable: true, bubbles: true }))
  })
  await act(async () => field.focus())
  await press('ArrowUp')
  expect(width()).toBe(41)
  await press('ArrowUp', true)
  expect(width()).toBe(51)
  await press('Escape')
  expect(document.activeElement).not.toBe(field)
  expect(width()).toBe(51)
  await act(async () => { editor.undo() })
  expect(width()).toBe(41)
  await act(async () => {
    field.focus()
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, '41+16')
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await press('Escape')
  expect(width()).toBe(41)
  expect(field.value).toBe('41')
  await act(async () => { editor.undo() })
  expect(width()).toBe(40)
  await act(async () => field.focus())
  for (let i = 0; i < 3; i++) await press('ArrowUp')
  expect(width()).toBe(43)
  await press('Escape')
  expect(width()).toBe(43)
  expect(document.activeElement).not.toBe(field)
})

test('Sketch geometry fields resolve w/h/x/y variables and arithmetic', async () => {
  const { editor, childId } = await mount()
  const child = () => editor.state.doc.nodes[childId]
  await setInput('H', 'w')
  expect(child()).toMatchObject({ width: 40, height: 40 })
  await setInput('W', 'h/2')
  expect(child().width).toBe(20)
  await setInput('W', 'h * 2')
  expect(child().width).toBe(80)
  await setInput('X', 'w + x / 2')
  expect(selectionParentBounds(editor.state.doc, childId).x).toBeCloseTo(90, 6)
  await setInput('Y', 'y + h / 2')
  expect(selectionParentBounds(editor.state.doc, childId).y).toBeCloseTo(50, 6)
  await act(async () => { editor.undo() })
  expect(selectionParentBounds(editor.state.doc, childId).y).toBeCloseTo(30, 6)
  await act(async () => { editor.undo() })
  expect(selectionParentBounds(editor.state.doc, childId).x).toBeCloseTo(20, 6)
})

test('Sketch percentage dimensions use the immediate group parent bounds', async () => {
  interfacePreference.set({ uiMode: 'sketch' })
  const doc = blank('Group percent')
  const group = node('group', 0, 0, 300, 100)
  const child = node('rectangle', 0, 0, 100, 100)
  group.children = [child.id]
  doc.nodes = { [group.id]: group, [child.id]: child }
  doc.pages[0].children = [group.id]
  const instance = editor = new Editor(doc)
  instance.select([child.id])
  const host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => root!.render(<PendingEditContext.Provider value={instance}><Inspector editor={instance} /></PendingEditContext.Provider>))
  await setDimension('W', '100%')
  expect(instance.state.doc.nodes[child.id].width).toBe(300)
  await setDimension('H', '50%')
  expect(instance.state.doc.nodes[child.id].height).toBe(50)
})
