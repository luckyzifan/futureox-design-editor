// Mounted App keyboard routing. navigator.platform selects the Mac or Windows
// chord. This is not Electron receiving a real macOS key.
// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import React, { act } from 'react'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import App from './App'
import { Editor } from './engine'
import { applyInterfaceLayout } from './interface-layout'
import { interfacePreference } from './interface-preference'
import { blank, node, uid } from './model'
import * as localStore from './local-store'
import { shortcutPreference } from './shortcut-preference'
import * as startupPreview from './startup-preview'

// The inline player loads on first use; have the module ready so a flow can
// be read right after it opens the player.
await import('./PrototypePlayer')

vi.mock('./kernel/Surface', async () => {
  const { useLayoutEffect } = await import('react')
  return { KernelSurface(props: import('./kernel/Surface').SurfaceProps) {
    useLayoutEffect(() => { props.onPresentation?.({ ...props, epoch: props.presentationEpoch!, pixelRatio: 1, managed: false }) }, [props.document, props.pageId, props.view, props.width, props.height, props.presentationEpoch, props.onPresentation])
    return <div data-testid="surface-boundary" />
  } }
})

let dom: any, root: Root, editor: Editor | undefined, errors: unknown[][]
beforeEach(async () => {
  dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://design.invalid/' })
  for (const name of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLButtonElement', 'HTMLInputElement', 'HTMLTextAreaElement', 'HTMLCanvasElement', 'Element', 'Node', 'Event', 'MouseEvent', 'KeyboardEvent', 'localStorage'])
    vi.stubGlobal(name, name === 'window' ? dom.window : dom.window[name])
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('devicePixelRatio', 1)
  vi.stubGlobal('CSS', { escape: (value: string) => value.replace(/[^a-zA-Z0-9_-]/g, character => `\\${character}`) })
  dom.window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.stubGlobal('requestAnimationFrame', () => 1)
  vi.stubGlobal('cancelAnimationFrame', () => {})
  dom.window.HTMLElement.prototype.scrollTo = function () {}
  Object.defineProperties(dom.window.HTMLElement.prototype, {
    clientWidth: { configurable: true, get: () => 1000 },
    clientHeight: { configurable: true, get: () => 800 },
  })
  vi.spyOn(dom.window.HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, right: 1000, bottom: 800, width: 1000, height: 800, x: 0, y: 0, toJSON() {} })
  vi.spyOn(dom.window.HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  vi.spyOn(localStore, 'localOpen').mockResolvedValue(null)
  vi.spyOn(localStore, 'localList').mockResolvedValue([])
  vi.spyOn(localStore.SaveCoordinator.prototype, 'save').mockResolvedValue()
  vi.spyOn(localStore, 'localSelect').mockResolvedValue()
  vi.spyOn(startupPreview, 'readStartupPreview').mockResolvedValue(undefined)
  const set = Editor.prototype.set
  editor = undefined
  vi.spyOn(Editor.prototype, 'set').mockImplementation(function (this: Editor, patch) { editor ??= this; return set.call(this, patch) })
  errors = []
  vi.spyOn(console, 'error').mockImplementation((...args) => errors.push(args))
  interfacePreference.reset()
  shortcutPreference.set('figma-like')
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'MacIntel' })
  const mount = document.createElement('div')
  document.body.append(mount)
  root = (await import('react-dom/client')).createRoot(mount)
})
afterEach(async () => {
  await act(async () => root.unmount())
  editor?.dispose()
  interfacePreference.reset()
  shortcutPreference.set('figma-like')
  dom.window.close()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  expect(errors).toEqual([])
})

const canvas = () => document.querySelector<HTMLElement>('[data-testid="canvas"]')!
const player = () => document.querySelector<HTMLElement>('.prototype-player:not([data-history-preview])')
async function render() {
  await act(async () => { root.render(<App />); for (let i = 0; i < 30; i++) await Promise.resolve() })
  const resume = [...document.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent?.includes('继续编辑'))!
  expect(resume.disabled).toBe(false)
  await act(async () => resume.click())
  expect(canvas()).not.toBeNull()
}
async function press(target: EventTarget, value: string, options: KeyboardEventInit = {}) {
  const event = new KeyboardEvent('keydown', { key: value, bubbles: true, cancelable: true, ...options, code: options.code ?? value })
  await act(async () => {
    target.dispatchEvent(event)
    for (let i = 0; i < 6; i++) await Promise.resolve()
  })
  return event
}
async function closePlayer() {
  const active = document.activeElement
  expect(player()?.contains(active)).toBe(true)
  await press(active!, 'Escape', { code: 'Escape' })
  expect(player()).toBeNull()
  expect(document.activeElement).toBe(canvas())
}
// The DeferredPanel loads the PrototypePlayer chunk on first use; a click only
// schedules the mount. Yield event-loop turns until the panel is actually
// mounted so the following assertions still inspect the real player (#5818, #5904).
async function waitForPlayer() {
  await act(async () => {
    for (let i = 0; i < 200 && !player(); i++) await new Promise(resolve => setTimeout(resolve, 0))
  })
  expect(player()).not.toBeNull()
}
test('Sketch page inspector plays any local start without editing or selecting it, then reveals a frame', async () => {
  applyInterfaceLayout('sketch')
  await render()
  const doc = blank('Two starts')
  doc.schemaVersion = 35
  const left = node('frame', 0, 0, 160, 180), right = node('frame', 210, 0, 160, 180)
  left.name = 'Cart'; right.name = 'Welcome'
  doc.pages[0].children.push(left.id, right.id)
  doc.nodes[left.id] = left; doc.nodes[right.id] = right
  doc.prototype = { interactions: {}, startNode: left.id,
    flows: [{ id: 'onboarding', name: 'Onboarding', startNode: right.id }] }
  await act(async () => { editor!.load(doc); canvas().focus() })
  const before = editor!.authoredDocument, version = editor!.state.version
  const starts = () => [...document.querySelectorAll<HTMLButtonElement>('.sketch-start-point button:first-child')]
  expect(starts().map(btn => btn.textContent)).toEqual(['Welcome','Cart'])
  await act(async () => starts()[1].click())
  await waitForPlayer()
  const picker = player()!.querySelector<HTMLElement>('[data-testid="prototype-frame-picker"]')!
  expect(picker.dataset.current).toBe(left.id)
  expect(picker.textContent).toContain('起点')
  expect(picker.textContent).toContain('当前页')
  await closePlayer()
  unchanged(before, version, [])
  await act(async () => (starts()[0].nextElementSibling as HTMLButtonElement).click())
  unchanged(before, version, [right.id])
  expect(starts()).toHaveLength(0)
  await act(async () => { editor!.select([]); applyInterfaceLayout('figma') })
  expect(starts()).toHaveLength(0)
})


test('Sketch preview exposes cross-page frames through a nested Other Pages disclosure', async () => {
  applyInterfaceLayout('sketch')
  await render()
  const doc = blank('Nested pages')
  doc.schemaVersion = 35
  const home = node('frame', 0, 0, 160, 180), account = node('frame', 0, 0, 120, 140)
  home.name = 'Main'; account.name = 'Account'
  doc.pages[0].name = 'Main Page'
  doc.pages.push({ id: uid(), name: 'Admin', background: '#ffffff', children: [account.id] })
  doc.nodes[home.id] = home; doc.nodes[account.id] = account
  doc.pages[0].children.push(home.id)
  doc.prototype = { interactions: {}, startNode: home.id }
  await act(async () => { editor!.load(doc); canvas().focus() })
  const starts = () => [...document.querySelectorAll<HTMLButtonElement>('.sketch-start-point button:first-child')]
  await act(async () => starts()[0].click())
  await waitForPlayer()
  const picker = player()!.querySelector<HTMLDetailsElement>('[data-testid="prototype-frame-picker"]')!
  expect(picker.dataset.current).toBe(home.id)
  expect(picker.textContent).toContain('当前页')
  expect(picker.textContent).toContain('其他页面')
  expect(picker.textContent).toContain('Admin')
  await act(async () => { picker.querySelector<HTMLElement>(':scope > summary')!.click() })
  const pages = [...picker.querySelectorAll<HTMLDetailsElement>('.prototype-frame-picker-pages')]
  expect(pages).toHaveLength(1)
  await act(async () => { pages[0].open = true })
  const admin = [...pages[0].querySelectorAll<HTMLDetailsElement>('.prototype-frame-picker-page')].find(page => page.textContent?.includes('Admin'))!
  await act(async () => { admin.open = true })
  const target = [...admin.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === 'Account')!
  await act(async () => target.click())
  expect(picker.dataset.current).toBe(account.id)
  expect(picker.open).toBe(false)
  await closePlayer()
})

function unchanged(before: unknown, version: number, selection: readonly string[]) {
  expect(editor!.authoredDocument).toBe(before)
  expect(editor!.state.version).toBe(version)
  expect(editor!.canUndo).toBe(false)
  expect(editor!.state.selection).toEqual(selection)
  expect(editor!.state.tool).toBe('select')
}

test('Figma Shift+Space opens the inline preview only from the focused canvas when the page has a frame', async () => {
  applyInterfaceLayout('figma')
  await render()
  const doc = blank('Inline preview')
  const frame = node('frame', 0, 0, 240, 160)
  const text = node('text', 280, 40, 120, 40)
  doc.nodes = { [frame.id]: frame, [text.id]: text }
  doc.pages[0].children = [frame.id, text.id]
  await act(async () => { editor!.load(doc); editor!.select([frame.id]); canvas().focus() })
  const before = editor!.authoredDocument
  const version = editor!.state.version
  const selection = [...editor!.state.selection]

  const space = await press(canvas(), ' ', { code: 'Space' })
  expect(space.defaultPrevented).toBe(true)
  expect(canvas().classList.contains('canvas-space-held')).toBe(true)
  expect(player()).toBeNull()
  await act(async () => canvas().dispatchEvent(new KeyboardEvent('keyup', { key: ' ', code: 'Space', bubbles: true })))
  expect(canvas().classList.contains('canvas-space-held')).toBe(false)

  const preview = await press(canvas(), ' ', { code: 'Space', shiftKey: true })
  expect(preview.defaultPrevented).toBe(true)
  await waitForPlayer()
  expect(player()).not.toBeNull()
  expect(player()?.getAttribute('aria-modal')).toBeNull()
  expect(canvas().closest('[inert]')).toBeNull()
  expect(canvas().classList.contains('canvas-space-held')).toBe(false)
  unchanged(before, version, selection)
  await press(canvas(), ' ', { code: 'Space', shiftKey: true, repeat: true })
  expect(document.querySelectorAll('.prototype-player:not([data-history-preview])')).toHaveLength(1)
  unchanged(before, version, selection)
  await closePlayer()
  unchanged(before, version, selection)

  const shapes = blank('No frame')
  const shape = node('rectangle', 40, 40, 80, 50)
  shapes.nodes = { [shape.id]: shape }
  shapes.pages[0].children = [shape.id]
  await act(async () => { editor!.load(shapes); canvas().focus() })
  const shapeDoc = editor!.authoredDocument
  await press(canvas(), ' ', { code: 'Space', shiftKey: true })
  expect(player()).toBeNull()
  expect(canvas().classList.contains('canvas-space-held')).toBe(true)
  expect(editor!.authoredDocument).toBe(shapeDoc)
  expect(editor!.canUndo).toBe(false)
  await act(async () => canvas().dispatchEvent(new KeyboardEvent('keyup', { key: ' ', code: 'Space', bubbles: true, shiftKey: true })))

  await act(async () => { editor!.load(doc); editor!.select([text.id]); canvas().focus() })
  const textDoc = editor!.authoredDocument
  await press(canvas(), 'Enter', { code: 'Enter' })
  const field = document.querySelector<HTMLTextAreaElement>('.rich-text-editor textarea')!
  expect(field).not.toBeNull()
  await act(async () => field.focus())
  const typed = await press(field, ' ', { code: 'Space', shiftKey: true })
  expect(typed.defaultPrevented).toBe(false)
  expect(player()).toBeNull()
  expect(document.querySelector('.rich-text-editor')).not.toBeNull()
  expect(editor!.authoredDocument).toBe(textDoc)

  await act(async () => { applyInterfaceLayout('sketch'); canvas().focus() })
  await press(canvas(), ' ', { code: 'Space', shiftKey: true })
  expect(player()).toBeNull()
  expect(canvas().classList.contains('canvas-space-held')).toBe(true)
  expect(editor!.authoredDocument).toBe(textDoc)
  expect(editor!.canUndo).toBe(false)
})

test('Figma Option-Command-Return presents the existing prototype and Escape returns focus', async () => {
  applyInterfaceLayout('figma')
  await render()
  const doc = blank('Present')
  const frame = node('frame', 0, 0, 240, 160)
  const child = node('rectangle', 20, 20, 40, 30)
  const text = node('text', 280, 20, 100, 40)
  frame.children = [child.id]
  doc.nodes = { [frame.id]: frame, [child.id]: child, [text.id]: text }
  doc.pages[0].children = [frame.id, text.id]
  await act(async () => { editor!.load(doc); editor!.select([frame.id]); canvas().focus() })
  const before = editor!.authoredDocument
  const version = editor!.state.version
  const selection = [...editor!.state.selection]

  const mac = await press(canvas(), 'Enter', { code: 'Enter', metaKey: true, altKey: true })
  expect(mac.defaultPrevented).toBe(true)
  await waitForPlayer()
  expect(player()).not.toBeNull()
  unchanged(before, version, selection)
  await closePlayer()
  unchanged(before, version, selection)

  await act(async () => { editor!.select([]); canvas().focus() })
  await press(canvas(), 'Enter', { code: 'Enter', ctrlKey: true, altKey: true })
  expect(player()).toBeNull()
  expect(editor!.authoredDocument).toBe(before)
  expect(editor!.state.selection).toEqual([])
  expect(editor!.canUndo).toBe(false)
  await act(async () => { editor!.select([frame.id]); canvas().focus() })

  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'Win32' })
  const windows = await press(canvas(), 'Enter', { code: 'Enter', ctrlKey: true, altKey: true })
  expect(windows.defaultPrevented).toBe(true)
  await waitForPlayer()
  expect(player()).not.toBeNull()
  unchanged(before, version, selection)
  await closePlayer()
  await act(async () => { editor!.select([]); canvas().focus() })
  await press(canvas(), 'Enter', { code: 'Enter', metaKey: true, altKey: true })
  expect(player()).toBeNull()
  expect(editor!.authoredDocument).toBe(before)
  expect(editor!.canUndo).toBe(false)
  await act(async () => { editor!.select([frame.id]); canvas().focus() })

  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'Linux x86_64' })
  const linux = await press(canvas(), 'Enter', { code: 'Enter', ctrlKey: true, altKey: true })
  expect(linux.defaultPrevented).toBe(true)
  await waitForPlayer()
  expect(player()).not.toBeNull()
  unchanged(before, version, selection)
  await closePlayer()

  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'MacIntel' })
  await act(async () => { editor!.select([text.id]); canvas().focus() })
  await press(canvas(), 'Enter', { code: 'Enter' })
  const field = document.querySelector<HTMLTextAreaElement>('.rich-text-editor textarea')!
  expect(field).not.toBeNull()
  await act(async () => field.focus())
  const textDoc = editor!.authoredDocument
  const edited = await press(field, 'Enter', { code: 'Enter', metaKey: true, altKey: true })
  expect(player()).toBeNull()
  expect(document.querySelector('.rich-text-editor')).toBeNull()
  expect(editor!.authoredDocument).toBe(textDoc)
  expect(editor!.canUndo).toBe(false)
  expect(edited.defaultPrevented).toBe(true)

  await act(async () => { applyInterfaceLayout('sketch'); canvas().focus() })
  await press(canvas(), 'Enter', { code: 'Enter', metaKey: true, altKey: true })
  expect(player()).toBeNull()
  expect(editor!.authoredDocument).toBe(textDoc)
  expect(editor!.canUndo).toBe(false)
})

test('Sketch Command-P opens Preview Prototype without editing history', async () => {
  applyInterfaceLayout('sketch')
  await render()
  const doc = blank('Sketch preview chord')
  doc.schemaVersion = 35
  const frame = node('frame', 0, 0, 240, 160)
  doc.nodes[frame.id] = frame
  doc.pages[0].children = [frame.id]
  await act(async () => { editor!.load(doc); editor!.select([]); canvas().focus() })
  const before = editor!.authoredDocument, version = editor!.state.version
  const pressed = await press(canvas(), 'p', { metaKey: true })
  expect(pressed.defaultPrevented).toBe(true)
  await waitForPlayer()
  expect(player()).not.toBeNull()
  unchanged(before, version, [])
  await closePlayer()
})

test('Sketch positions a view overlay at its configured origin and a second overlay relative to its trigger', async () => {
  const { PrototypePlayer } = await import('./PrototypePlayer')
  const { setSketchNodeBinding } = await import('./sketch-node-bindings')
  const doc = blank('Anchors')
  const screen = node('frame', -300, 30, 320, 460), menu = node('frame', 400, -90, 100, 60),
    badge = node('frame', 900, 20, 30, 18), chip = node('rectangle', 5, 20, 40, 15)
  chip.name = 'Show badge'; screen.name = 'Open menu'
  doc.pages[0].children = [screen.id, menu.id, badge.id]
  menu.children = [chip.id]
  for (const layer of [screen, menu, badge, chip]) doc.nodes[layer.id] = layer
  for (const [layer, overlayType, offset, sourceAnchor, overlayAnchor] of [
    [menu, 0, '{-8, -20}', '{1, 1}', '{1, 1}'],
    [badge, 1, '{4, 2}', '{1, 0.5}', '{0, 0.5}'],
  ] as const) setSketchNodeBinding(doc, layer, 'sketchOverlay', JSON.stringify({
    interaction: 1, settings: { _class: 'MSImmutableFlowOverlaySettings', overlayType, sourceAnchor, overlayAnchor, offset },
  }))
  doc.prototype = { startNode: screen.id, interactions: {
    [screen.id]: [{trigger: 'click', actions: [{kind: 'navigate', target: menu.id}]}],
    [chip.id]: [{trigger: 'click', actions: [{kind: 'navigate', target: badge.id}]}],
  } }
  await act(async () => root.render(<PrototypePlayer document={doc} sketch startNode={screen.id} onClose={() => {}} />))
  const click = (label: string) => act(async () => document.querySelector<HTMLButtonElement>('.prototype-hotspot[aria-label="' + label + '"]')!.click())
  const positions = () => Array.from(document.querySelectorAll<HTMLElement>('.prototype-overlay'), el =>
    [el.parentElement!.style.left, el.parentElement!.style.top])
  await click('Open menu')
  expect(positions()).toEqual([['212px', '380px']])
  await click('Show badge')
  expect(positions()).toEqual([['212px', '380px'], ['261px', '400.5px']])
})

test('the Sketch window omits loose canvas layers and archive receipts', async () => {
  const { SketchDesktopPreview } = await import('./SketchDesktopPreview')
  const { emptySystem } = await import('./design-system')
  const doc = blank('Snapshot')
  const frame = node('frame', 0, 0, 320, 460), loose = node('rectangle', 600, 30, 40, 30)
  doc.schemaVersion = 4
  doc.designSystem = { ...emptySystem(), sketchContainers: { archiveReceipt: 'Editor only' } }
  doc.nodes[frame.id] = frame; doc.nodes[loose.id] = loose
  doc.pages[0].children = [frame.id, loose.id]
  const owner = editor = new Editor(doc)
  let sent = ''
  const ok = async () => ({ status: 'ok' } as const)
  await act(async () => root.render(<SketchDesktopPreview editor={owner} locale="en" sequence={1} start={frame.id}
    host={{ open: ({ snapshot }) => { sent = snapshot; return ok() },
      close: ok, update: ok, subscribe: () => () => {} }} close={() => {}} />))
  expect(JSON.parse(sent).pages[0].children).toEqual([frame.id])
  expect(sent).not.toContain('Editor only')
  expect(owner.authoredDocument.nodes[loose.id]).toBeDefined()
})

test.each(['open','update'])('oversized %s does not send a partial or oversized prototype to the host',async when=>{
  const {SketchDesktopPreview}=await import('./SketchDesktopPreview')
  const limits=await import('./prototype-snapshot')
  const fits=vi.spyOn(limits,'fitsPreviewWindow')
  const doc=blank('Large'),frame=node('frame',0,0,120,120)
  doc.pages[0].children=[frame.id]
  doc.nodes[frame.id]=frame
  const owner=editor=new Editor(doc)
  owner.select([frame.id])
  const ok=async()=>({status:'ok'} as const)
  const host={open:vi.fn(ok),update:vi.fn(ok),close:vi.fn(ok),subscribe:()=>()=>{}}
  const exit=vi.fn()
  const present=()=>act(async()=>root.render(
    <SketchDesktopPreview editor={owner} locale="en" sequence={1} start={frame.id} host={host} close={exit}/>))
  try {
    if(when==='update') {
      await present()
      expect(host.open).toHaveBeenCalledTimes(1)
      owner.change('Resize',d=>{d.nodes[frame.id].width=130})
    }
    const before=owner.authoredDocument
    fits.mockReturnValue(false)
    await present()
    expect(host.open).toHaveBeenCalledTimes(when==='open'?0:1)
    expect(host.update).not.toHaveBeenCalled()
    expect(host.close).toHaveBeenCalledTimes(1)
    // The inline fallback mounts through DeferredPanel on its first load, so
    // wait for the module promise before asserting on the player (#5904).
    await waitForPlayer()
    expect(document.querySelector('.prototype-local-notice')?.textContent).toContain('64 MiB')
    const target=when==='open'?document.querySelector('.prototype-player')!:document.body
    // Real Esc input is cancelable: the inline player claims Escape first on
    // the window capture target, so exactly one handler may close (#5817).
    let prevented=false
    await act(async()=>{prevented=!target.dispatchEvent(new window.KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}))})
    expect(exit).toHaveBeenCalledTimes(1)
    expect(prevented).toBe(true)
    expect(owner.authoredDocument).toBe(before)
    expect(owner.state.selection).toEqual([frame.id])
  }finally{ fits.mockRestore() }
})
