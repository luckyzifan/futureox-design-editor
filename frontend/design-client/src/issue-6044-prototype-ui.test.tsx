import React, { act } from 'react'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { installCanvasGestureDom } from './canvas-gesture-test-dom'
import { Editor } from './engine'
import { blank, node, uid, validateDocument, type DesignDocument } from './model'
import { interfacePreference } from './interface-preference'
import { scene } from './geometry'
import { SketchInteractionPanel } from './SketchInteractionPanel'
import { SketchScrollControls } from './SketchScrollControls'
import { SketchOverlayOptions } from './SketchOverlayOptions'
import { SketchPrototypePopup } from './SketchPrototypePopup'
import { PrototypeWire } from './PrototypeWire'
import { Layers } from './Layers'
import { PendingEditContext } from './pending-edit-context'
import { createSketchSwatch } from './sketch-swatch'
import { setSketchOverlay, sketchOverlay, sketchBackdrop, writeSketchAlignment, overlayAlignment } from './sketch-overlay'
import { setSketchStart, setSketchNavigation } from './sketch-prototype-actions'
import { sketchVisibility } from './sketch-visibility'
import { PrototypePlayer } from './PrototypePlayer'
import { SketchDesktopPreview } from './SketchDesktopPreview'
import type { PrototypeHost } from './prototype-window-contract'

vi.mock('./kernel/Surface', () => ({
  KernelSurface: () => React.createElement('div', { 'data-testid': 'mock-kernel-surface' }),
}))
vi.mock('./TransparentOverlay', () => ({ TransparentOverlay: () => null }))

let dom: ReturnType<typeof installCanvasGestureDom>['dom']
let root: Root, mount: HTMLDivElement
let editors: Editor[] = []

beforeEach(async () => {
  ;({ dom } = installCanvasGestureDom())
  interfacePreference.reset()
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  dom.window.localStorage.clear()
  mount = document.createElement('div')
  document.body.append(mount)
  root = (await import('react-dom/client')).createRoot(mount)
})

afterEach(async () => {
  await act(async () => root.unmount())
  mount.remove()
  for (const editor of editors) editor.dispose()
  editors = []
  interfacePreference.reset()
  dom.window.close()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function editorFor(doc: DesignDocument) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

async function render(ui: React.ReactElement) {
  await act(async () => { root.render(ui) })
  await act(async () => { for (let i = 0; i < 4; i++) await Promise.resolve() })
}

async function setSelect(control: HTMLElement, value: string) {
  await act(async () => control.click())
  const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(el => el.dataset.value === value)
  expect(option).toBeDefined()
  await act(async () => option?.click())
}

function pointer(target: Element, type: string, x: number, y: number) {
  const event = new dom.window.MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 })
  Object.defineProperties(event, { pointerId: { value: 7 }, isPrimary: { value: true }, pointerType: { value: 'mouse' } })
  target.dispatchEvent(event)
  return event
}

function twoPages() {
  const doc = blank('Two pages')
  doc.schemaVersion = 39
  const first = node('frame', 0, 0, 320, 480); first.name = 'First'
  const second = node('frame', 0, 0, 320, 480); second.name = 'Second'
  doc.nodes = { [first.id]: first, [second.id]: second }
  const page1 = doc.pages[0]
  page1.children = [first.id]
  const page2Id = uid()
  doc.pages.push({ ...page1, id: page2Id, name: 'Page 2', children: [second.id] })
  doc.prototype = { startNode: first.id, interactions: {} }
  return { doc, first, second, page1Id: page1.id, page2Id }
}

test('Sketch prototype panel batch edits linked layers and frame scrolling in one undo step', async () => {
  const doc = blank('Batch prototype')
  doc.schemaVersion = 39
  const target = node('frame', 0, 0, 320, 640); target.name = 'Target'; target.clip = false
  const second = node('frame', 360, 0, 320, 640); second.name = 'Second'; second.clip = false
  const first = node('rectangle', 20, 30, 80, 40); first.name = 'First'
  const other = node('rectangle', 20, 100, 80, 40); other.name = 'Other'
  target.children = [first.id, other.id]
  doc.nodes = { [target.id]: target, [second.id]: second, [first.id]: first, [other.id]: other }
  doc.pages[0].children = [target.id, second.id]
  const editor = editorFor(doc)
  editor.select([first.id, other.id])
  const panel = () => <SketchInteractionPanel editor={editor} doc={editor.state.doc} selection={editor.state.selection} armed={false} />
  await render(panel())
  expect(document.querySelector('.sketch-interaction-panel')).not.toBeNull()
  const link = document.querySelector<HTMLButtonElement>('[aria-label="Link to"]')!
  expect(link).not.toBeNull()
  await setSelect(link, target.id)
  expect(editor.state.doc.prototype?.interactions[first.id][0].actions[0]).toMatchObject({ kind: 'navigate', target: target.id })
  expect(editor.state.doc.prototype?.interactions[other.id][0].actions[0]).toMatchObject({ kind: 'navigate', target: target.id })
  await render(panel())
  await setSelect(document.querySelector<HTMLButtonElement>('[aria-label="Trigger On"]')!, 'hover')
  expect(editor.state.doc.prototype?.interactions[first.id][0].trigger).toBe('hover')
  expect(editor.state.doc.prototype?.interactions[other.id][0].trigger).toBe('hover')
  await act(async () => editor.undo())
  expect(editor.state.doc.prototype?.interactions[first.id][0].trigger).toBe('click')
  expect(editor.state.doc.prototype?.interactions[other.id][0].trigger).toBe('click')
  await act(async () => editor.undo())
  expect(editor.state.doc.prototype?.interactions[first.id]).toBeUndefined()
  expect(editor.state.doc.prototype?.interactions[other.id]).toBeUndefined()
  expect(editor.canUndo).toBe(false)

  editor.select([target.id, second.id])
  await render(panel())
  const scrolling = document.querySelector<HTMLButtonElement>('[aria-label="Scrolling"]')!
  expect(scrolling).not.toBeNull()
  await setSelect(scrolling, 'both')
  expect(editor.state.doc.nodes[target.id]).toMatchObject({ prototypeOverflow: 'both', clip: true })
  expect(editor.state.doc.nodes[second.id]).toMatchObject({ prototypeOverflow: 'both', clip: true })
  await act(async () => editor.undo())
  expect(editor.state.doc.nodes[target.id].prototypeOverflow).toBeUndefined()
  expect(editor.state.doc.nodes[target.id].clip).toBe(false)
  expect(editor.state.doc.nodes[second.id].prototypeOverflow).toBeUndefined()
  expect(editor.state.doc.nodes[second.id].clip).toBe(false)
})

test('Sketch visibility add is disabled for instance-internal layers and title clicks add properties', async () => {
  const doc = blank('Instance visibility')
  doc.schemaVersion = 39
  const home = node('frame', 0, 0, 320, 640); home.clip = false
  const main = node('frame', 500, 0, 160, 120); main.name = 'Card'
  const label = node('rectangle', 10, 10, 60, 30); label.name = 'Label'
  main.children = [label.id]
  const box = node('rectangle', 20, 20, 80, 40); box.name = 'Box'
  doc.nodes = { [home.id]: home, [main.id]: main, [label.id]: label, [box.id]: box }
  doc.pages[0].children = [home.id, main.id, box.id]
  const editor = editorFor(doc)
  editor.select([main.id])
  const componentId = editor.createComponent()
  const instanceId = editor.insertComponent(componentId, { x: 40, y: 40 }, home.id)
  const inner = Object.values(editor.state.doc.nodes).find(value => value.instanceOrigin?.owner === instanceId)
  expect(inner).toBeDefined()
  editor.set({ selection: [inner!.id] })
  await render(<SketchInteractionPanel editor={editor} doc={editor.state.doc} selection={editor.state.selection} armed={false} floating />)
  const visibility = document.querySelector<HTMLButtonElement>('button[aria-label="Add Visibility"]')
  expect(visibility).not.toBeNull()
  expect(visibility?.disabled).toBe(true)
  const version = editor.state.version
  await act(async () => { visibility?.click() })
  expect(editor.state.version).toBe(version)

  editor.select([box.id])
  await render(<SketchInteractionPanel editor={editor} doc={editor.state.doc} selection={editor.state.selection} armed={false} />)
  const title = [...document.querySelectorAll<HTMLElement>('h3')].find(item => item.textContent === 'Interaction')
  expect(title).not.toBeNull()
  await act(async () => { title?.click() })
  expect(editor.state.doc.prototype?.interactions[box.id]?.[0]).toMatchObject({ trigger: 'click' })
  await act(async () => editor.undo())
  expect(editor.state.doc.prototype?.interactions[box.id]).toBeUndefined()
  await render(<SketchInteractionPanel editor={editor} doc={editor.state.doc} selection={editor.state.selection} armed={false} />)
  const visibilityTitle = [...document.querySelectorAll<HTMLElement>('h3')].find(item => item.textContent === 'Visibility')
  await act(async () => { visibilityTitle?.click() })
  expect(sketchVisibility(editor.state.doc, box.id)).toEqual({ mode: 'show', trigger: 'hover' })
  await act(async () => editor.undo())
  expect(sketchVisibility(editor.state.doc, box.id)).toBeUndefined()

  editor.select([home.id])
  await render(<PendingEditContext.Provider value={editor}><SketchScrollControls editor={editor} layer={editor.state.doc.nodes[home.id]} english /></PendingEditContext.Provider>)
  const scrollingTitle = [...document.querySelectorAll<HTMLElement>('h3')].find(item => item.textContent === 'Scrolling')
  await act(async () => { scrollingTitle?.click() })
  expect(editor.state.doc.nodes[home.id]).toMatchObject({ prototypeOverflow: 'vertical', clip: true })
  await act(async () => editor.undo())
  expect(editor.state.doc.nodes[home.id].prototypeOverflow).toBeUndefined()
  expect(editor.state.doc.nodes[home.id].clip).toBe(false)
})

test('Sketch wire auto-wraps loose layers as overlay frames and dragging the head to empty canvas disconnects', async () => {
  const doc = blank('Wire wrap and disconnect')
  doc.schemaVersion = 39
  const home = node('frame', 50, 50, 120, 100); home.name = 'Home'
  const go = node('rectangle', 20, 20, 60, 30); go.name = 'Go'
  const loose = node('rectangle', 320, 90, 100, 80); loose.name = 'Loose'
  const other = node('frame', 520, 50, 120, 100); other.name = 'Other'
  home.children = [go.id]
  doc.nodes = { [home.id]: home, [go.id]: go, [loose.id]: loose, [other.id]: other }
  doc.pages[0].children = [home.id, loose.id, other.id]
  const editor = editorFor(doc)
  editor.select([go.id])
  const entries = () => scene(editor.state.doc, editor.state.page)
  const view = { x: 0, y: 0, zoom: 1 }
  await render(<PrototypeWire editor={editor} entries={entries()} view={view} locale="en" sketch />)
  const handle = document.querySelector<HTMLButtonElement>('[data-testid="prototype-wire-handle"]')!
  await act(async () => {
    pointer(handle, 'pointerdown', 130, 100)
    pointer(handle, 'pointermove', 370, 130)
    pointer(handle, 'pointerup', 370, 130)
  })
  const wrapper = Object.values(editor.state.doc.nodes).find(value => value.kind === 'frame' && value.name === 'Loose')
  expect(wrapper).toBeDefined()
  expect(wrapper?.children).toEqual([loose.id])
  expect(sketchOverlay(editor.state.doc, wrapper)).toBeDefined()
  expect(editor.state.doc.prototype?.interactions[go.id][0].actions[0]).toMatchObject({ target: wrapper?.id })
  await act(async () => editor.undo())
  expect(editor.state.doc.nodes[loose.id]).toBeDefined()
  expect(editor.state.doc.pages[0].children).toEqual([home.id, loose.id, other.id])

  editor.change('Link A to B', draft => { setSketchNavigation(draft, [go.id], other.id) })
  editor.select([go.id])
  await render(<PrototypeWire editor={editor} entries={entries()} view={view} locale="en" sketch />)
  const head = document.querySelector<HTMLButtonElement>('[data-testid="sketch-wire-head"]')!
  expect(head).not.toBeNull()
  await act(async () => {
    pointer(head, 'pointerdown', 580, 100)
    pointer(head, 'pointermove', 800, 600)
    pointer(head, 'pointerup', 800, 600)
  })
  expect(editor.state.doc.prototype?.interactions[go.id]).toBeUndefined()
  await act(async () => editor.undo())
  expect(editor.state.doc.prototype?.interactions[go.id][0].actions[0]).toMatchObject({ target: other.id })
})

test('Sketch layer tree shows start point badges for frames and updates with undo', async () => {
  const doc = blank('Layer start badges')
  doc.schemaVersion = 39
  const home = node('frame', 0, 0, 200, 200); home.name = 'Home'; home.fills = []
  const detail = node('frame', 240, 0, 200, 200); detail.name = 'Detail'; detail.fills = []
  const child = node('rectangle', 0, 0, 20, 20); home.children = [child.id]
  doc.nodes = { [home.id]: home, [detail.id]: detail, [child.id]: child }
  doc.pages[0].children = [home.id, detail.id]
  doc.prototype = { startNode: home.id, interactions: {} }
  const editor = editorFor(doc)
  await render(<Layers editor={editor} showPages={false} />)
  const homeRow = document.querySelector<HTMLElement>(`[data-testid="layer-${home.id}"]`)!
  const detailRow = document.querySelector<HTMLElement>(`[data-testid="layer-${detail.id}"]`)!
  expect(homeRow.querySelector('[data-layer-start-badge]')).not.toBeNull()
  expect(detailRow.querySelector('[data-layer-start-badge]')).toBeNull()
  await act(async () => {
    editor.change('Start detail', draft => { setSketchStart(draft, editor.state.page, detail.id, true) })
  })
  await render(<Layers editor={editor} showPages={false} />)
  expect(document.querySelector(`[data-testid="layer-${detail.id}"] [data-layer-start-badge]`)).not.toBeNull()
  await act(async () => editor.undo())
  await render(<Layers editor={editor} showPages={false} />)
  expect(document.querySelector(`[data-testid="layer-${detail.id}"] [data-layer-start-badge]`)).toBeNull()
})

test('Sketch preview persists display mode and hide-hints across reopen and allows cross-page start flags', async () => {
  const { doc, first, second, page1Id } = twoPages()
  const flagged: Array<[string, boolean]> = []
  const nativePreview = {
    follow: false, floating: false, page: page1Id,
    onCurrent: () => {}, onFlag: (id: string, enabled: boolean) => { flagged.push([id, enabled]) },
    onFollow: () => {}, onFloating: () => {}, onReveal: () => {},
  }
  await render(<PrototypePlayer document={doc} sketch pageId={page1Id} startNode={second.id}
    nativePreview={nativePreview} onClose={() => {}} />)
  const player = () => document.querySelector<HTMLElement>('.prototype-player')!
  const flag = document.querySelector<HTMLButtonElement>('[data-testid="prototype-flag"]')!
  expect(flag.disabled).toBe(false)
  await act(async () => { flag.click() })
  expect(flagged).toEqual([[second.id, true]])
  const trigger = document.querySelector<HTMLButtonElement>('[data-testid="prototype-display-select"]')!
  await act(async () => { trigger.click() })
  const actual = document.querySelector<HTMLButtonElement>('[data-testid="prototype-display-select-menu"] [data-value="actual"]')!
  await act(async () => { actual.click() })
  const hideHints = document.querySelector<HTMLInputElement>('[data-testid="prototype-hide-hints"]')!
  await act(async () => { hideHints.click() })
  expect(player().dataset.scaleMode).toBe('actual')
  expect(hideHints.checked).toBe(true)
  await act(async () => root.render(<div />))
  await render(<PrototypePlayer document={doc} sketch pageId={page1Id} startNode={second.id}
    nativePreview={nativePreview} onClose={() => {}} />)
  expect(player().dataset.scaleMode).toBe('actual')
  expect(document.querySelector<HTMLInputElement>('[data-testid="prototype-hide-hints"]')?.checked).toBe(true)
  expect(first.id).not.toBe(second.id)
})

test('Sketch desktop preview accepts cross-page start flags from the preview window and keeps undo', async () => {
  const { doc, first, second, page1Id, page2Id } = twoPages()
  const editor = editorFor(doc)
  let owner = ''
  let listener: Parameters<PrototypeHost['subscribe']>[0] | undefined
  const ok = async () => ({ status: 'ok' as const })
  const host: PrototypeHost = {
    open: value => { owner = value.owner; return ok() },
    update: ok, close: ok,
    subscribe: callback => { listener = callback; return () => { listener = undefined } },
  }
  await render(<SketchDesktopPreview editor={editor} host={host} locale="en" sequence={1} start={first.id} restart={false} close={() => {}} />)
  expect(owner).not.toBe('')
  await act(async () => {
    listener?.({
      owner, kind: 'flag' as const, id: second.id, page: page2Id, revision: editor.state.version, enabled: true,
    })
    for (let i = 0; i < 4; i++) await Promise.resolve()
  })
  expect(editor.state.page).toBe(page1Id)
  expect(editor.authoredDocument.prototype?.flows?.some(flow => flow.startNode === second.id)).toBe(true)
  await act(async () => editor.undo())
  expect(editor.authoredDocument.prototype?.flows).toBeUndefined()
})

test('#7927 overlay opacity rejects an isolated percent sign without editing the document', async () => {
  const doc = blank('Overlay percent')
  doc.schemaVersion = 39
  const frame = node('frame', 0, 0, 160, 100)
  doc.nodes[frame.id] = frame
  doc.pages[0].children = [frame.id]
  setSketchOverlay(doc, frame.id, 1)
  const editor = editorFor(doc)
  editor.select([frame.id])
  await render(<PendingEditContext.Provider value={editor}><SketchOverlayOptions editor={editor} frame={editor.state.doc.nodes[frame.id]} english /></PendingEditContext.Provider>)
  const field = mount.querySelector<HTMLInputElement>('input[aria-label="Opacity"]')!
  const before = editor.state.doc
  const type = async (value: string) => {
    await act(async () => {
      field.focus()
      Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!.call(field, value)
      field.dispatchEvent(new dom.window.Event('input',{bubbles:true}))
    })
    await act(async () => { field.dispatchEvent(new dom.window.KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true})) })
  }
  await type('%')
  expect(editor.state.doc).toBe(before)
  await type('57%')
  expect(editor.state.doc).not.toBe(before)
})

test('Sketch overlay options reset offset when switching alignment and batch-bind a color variable', async () => {
  const doc = blank('Overlay options')
  doc.schemaVersion = 39
  const first = node('frame', 0, 0, 160, 100)
  const second = node('frame', 200, 0, 160, 100)
  doc.nodes = { [first.id]: first, [second.id]: second }
  doc.pages[0].children = [first.id, second.id]
  setSketchOverlay(doc, first.id, 1)
  setSketchOverlay(doc, second.id, 1)
  const editor = editorFor(doc)
  editor.select([first.id])
  editor.change('Place overlay', draft => {
    const frame = draft.nodes[first.id]
    writeSketchAlignment(draft, frame, undefined, { layer: false, source: { x: 0.5, y: 0.5 }, overlay: { x: 0.5, y: 0.5 }, offset: { x: 12, y: -4 } })
  })
  await render(<PendingEditContext.Provider value={editor}><SketchOverlayOptions editor={editor} frame={editor.state.doc.nodes[first.id]} english /></PendingEditContext.Provider>)
  const layerButton = [...document.querySelectorAll<HTMLButtonElement>('[role="radio"]')].find(button => button.textContent === 'Layer')!
  await act(async () => { layerButton.click() })
  const settings = sketchOverlay(editor.state.doc, editor.state.doc.nodes[first.id])?.settings
  expect(overlayAlignment(settings).offset).toEqual({ x: 0, y: 0 })
  expect(overlayAlignment(settings).layer).toBe(true)
  await act(async () => editor.undo())
  expect(overlayAlignment(sketchOverlay(editor.state.doc, editor.state.doc.nodes[first.id])?.settings).offset).toEqual({ x: 12, y: -4 })

  let swatchId = ''
  editor.change('Add swatch', draft => { swatchId = createSketchSwatch(draft, 'Brand', '#ff0000') })
  editor.select([first.id, second.id])
  await render(<PendingEditContext.Provider value={editor}><SketchOverlayOptions editor={editor} frames={[editor.state.doc.nodes[first.id], editor.state.doc.nodes[second.id]]} english /></PendingEditContext.Provider>)
  expect(document.activeElement?.getAttribute('aria-label')).not.toBe('Horizontal')
  await act(async () => {
    editor.change('Place second overlay', draft => {
      writeSketchAlignment(draft, draft.nodes[second.id], undefined, { layer: false, source: { x: 1, y: 0 }, overlay: { x: 0, y: 1 }, offset: { x: 4, y: 25 } })
    })
  })
  const layer = [...document.querySelectorAll<HTMLButtonElement>('[role="radio"]')].find(b => b.textContent === 'Layer')!
  await act(async () => { layer.click() })
  expect(overlayAlignment(sketchOverlay(editor.state.doc, editor.state.doc.nodes[second.id])?.settings)).toMatchObject({
    layer: true, source: { x: 1, y: 0 }, overlay: { x: 0, y: 1 },
  })
  await act(async () => editor.setMutationRestriction('Read only'))
  expect(layer.disabled).toBe(true)
  await act(async () => editor.setMutationRestriction())
  const variable = document.querySelector<HTMLButtonElement>('[data-testid="sketch-overlay-color-variable"]')!
  expect(variable).not.toBeNull()
  await setSelect(variable, swatchId)
  for (const id of [first.id, second.id]) {
    const overlay = sketchOverlay(editor.state.doc, editor.state.doc.nodes[id])!
    expect(overlay.backdrop?.fill?.color?.swatchID).toBeTruthy()
    expect(sketchBackdrop(overlay.backdrop, editor.state.doc).color).toBe('#ff0000')
  }
  await act(async () => editor.undo())
  for (const id of [first.id, second.id]) expect(sketchOverlay(editor.state.doc, editor.state.doc.nodes[id])?.backdrop?.fill?.color?.swatchID).toBeUndefined()
  expect(validateDocument(editor.state.doc)).toBe(editor.state.doc)
})

test('Sketch prototype popup exposes batch overlay options for multiple selected overlays', async () => {
  const doc = blank('Batch overlays')
  doc.schemaVersion = 39
  const first = node('frame', 0, 0, 160, 100)
  const second = node('frame', 200, 0, 160, 100)
  doc.nodes = { [first.id]: first, [second.id]: second }
  doc.pages[0].children = [first.id, second.id]
  setSketchOverlay(doc, first.id, 0)
  setSketchOverlay(doc, second.id, 0)
  const editor = editorFor(doc)
  editor.select([first.id, second.id])
  await render(<SketchPrototypePopup editor={editor} armed={false} english close={() => {}} />)
  expect(document.querySelector('.sketch-overlay-options')).not.toBeNull()
  expect(document.querySelector('[data-testid="sketch-overlay-color-variable"]')).not.toBeNull()
  expect(document.querySelector('[aria-label="Add interaction"]')).not.toBeNull()
})

test('Prototype preview window reports the current frame page in flag IPC', async () => {
  const { Preview } = await import('./PrototypeWindow')
  const { doc, first, second, page1Id, page2Id } = twoPages()
  doc.prototype = { startNode: first.id, interactions: {} }
  const flags: Array<[string, string, number, boolean]> = []
  let listener: (() => void) | undefined
  const state = {
    locale: 'en' as const, frameOrder: 'ltr' as const, sketchAppearance: 'light' as const,
    revision: 1, start: second.id, page: page1Id, selection: second.id, follow: false, floating: false,
    playbackRequest: 0, snapshot: JSON.stringify(doc),
  }
  const bridge = {
    async close() {},
    async read(last: number | null) {
      return last === state.revision ? { ...state, snapshot: undefined } : state
    },
    onChange(callback: () => void) { listener = callback; return () => { listener = undefined } },
    async follow() {}, async floating() {},
    async flag(id: string, page: string, revision: number, enabled: boolean) { flags.push([id, page, revision, enabled]) },
    async reveal() {},
  }
  await render(<Preview host={bridge} />)
  await vi.waitFor(() => { expect(document.querySelector('[data-testid="prototype-flag"]')).not.toBeNull() })
  const flag = document.querySelector<HTMLButtonElement>('[data-testid="prototype-flag"]')!
  expect(flag.disabled).toBe(false)
  await act(async () => { flag.click(); listener?.(); for (let i = 0; i < 4; i++) await Promise.resolve() })
  expect(flags).toContainEqual([second.id, page2Id, 1, true])
})
