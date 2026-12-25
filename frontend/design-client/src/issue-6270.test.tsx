// @vitest-environment jsdom
// Focused jsdom regressions for #6270: modal focus-trap menu exemptions,
// inline rename context-menu blur retention, non-modal HUD Escape layering,
// and AppMenuBar hover focus/Escape ownership. No real browser/GPU claim.
import { act, useRef, useSyncExternalStore } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { AppMenuBar } from './AppMenuBar'
import { EditableContextMenuHost } from './EditableContextMenuHost'
import { Layers } from './Layers'
import { WorkspaceTabs } from './WorkspaceTabs'
import { SketchFadeSection, defaultSketchFade } from './SketchFadeSection'
import { SketchMakeGridDialog } from './SketchMakeGridDialog'
import { SketchRotateCopiesDialog } from './SketchRotateCopiesDialog'
import { Editor } from './engine'
import { modalKeyDown, useModalOwnership } from './modal-keyboard'
import { interfacePreference } from './interface-preference'
import { blank, node, type DesignDocument } from './model'
import { PendingEditContext } from './pending-edit-context'
import { requestMakeGrid } from './sketch-make-grid'
import { requestRotateCopies } from './sketch-rotate-copies'

let root: Root
let mount: HTMLDivElement
const editors: Editor[] = []

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  if (typeof globalThis.ResizeObserver !== 'function') {
    globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver
  }
  if (typeof globalThis.requestAnimationFrame !== 'function') {
    globalThis.requestAnimationFrame = (frame: FrameRequestCallback) => { frame(0); return 1 }
    globalThis.cancelAnimationFrame = () => {}
  }
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1440 })
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: 900 })
  const captured = new Map<HTMLElement, Set<number>>()
  HTMLElement.prototype.setPointerCapture = function (id: number) {
    let set = captured.get(this)
    if (!set) { set = new Set(); captured.set(this, set) }
    set.add(id)
  }
  HTMLElement.prototype.hasPointerCapture = function (id: number) { return captured.get(this)?.has(id) ?? false }
  HTMLElement.prototype.releasePointerCapture = function (id: number) { captured.get(this)?.delete(id) }
  interfacePreference.reset()
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  localStorage.clear()
  mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
})

afterEach(async () => {
  await act(async () => root.unmount())
  mount.remove()
  Reflect.deleteProperty(window as unknown as Record<string, unknown>, 'coreDesktop')
  editors.splice(0).forEach(editor => editor.dispose())
  interfacePreference.reset()
  vi.restoreAllMocks()
  document.body.replaceChildren()
})

function makeEditor(doc: DesignDocument) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

function textBridge() {
  const performTextCommand = vi.fn(async (_command: string) => ({ status: 'ok' as const }))
  Object.defineProperty(window, 'coreDesktop', {
    configurable: true,
    value: { version: 1, performTextCommand },
  })
  return performTextCommand
}

function contextMenu(target: Element) {
  const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 12, clientY: 18 })
  target.dispatchEvent(event)
  return event
}

function ModalHarness({ onClose }: { onClose: () => void }) {
  const dialog = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLInputElement>(null)
  useModalOwnership(dialog, input)
  return <div ref={dialog} role="dialog" aria-modal="true" tabIndex={-1}
    onKeyDown={event => modalKeyDown(event, onClose)}>
    <input ref={input} aria-label="Layer name" defaultValue="Layer Alpha" />
    <button type="button">After</button>
  </div>
}

test('#6270 modal focus trap keeps editable context menu focus and Escape closes only the menu', async () => {
  const onClose = vi.fn()
  await act(async () => root.render(<><ModalHarness onClose={onClose} /><EditableContextMenuHost /></>))
  const input = document.querySelector<HTMLInputElement>('[role="dialog"] input')!
  expect(document.activeElement).toBe(input)
  input.setSelectionRange(0, 5)
  await act(async () => { contextMenu(input) })
  const menu = document.querySelector<HTMLElement>('.editable-context-menu')!
  expect(menu).not.toBeNull()
  expect(menu.contains(document.activeElement)).toBe(true)

  await act(async () => {
    document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
  })
  expect(document.querySelector('.editable-context-menu')).toBeNull()
  expect(document.querySelector('[role="dialog"]')).not.toBeNull()
  expect(onClose).not.toHaveBeenCalled()
  expect(document.activeElement).toBe(input)
})

test('#6270 inline layer rename keeps its input alive through the editable context menu and returns focus', async () => {
  interfacePreference.set({ uiMode: 'figma', locale: 'en' })
  const doc = blank('Layer rename')
  const shape = node('rectangle', 0, 0, 40, 40)
  shape.name = 'Alpha'
  doc.nodes = { [shape.id]: shape }
  doc.pages[0].children = [shape.id]
  const editor = makeEditor(doc)
  editor.select([shape.id])
  const perform = textBridge()
  await act(async () => root.render(<><Layers editor={editor} showPages={false} /><EditableContextMenuHost /></>))
  const row = document.querySelector<HTMLElement>(`[data-testid="layer-${shape.id}"]`)!
  row.focus()
  await act(async () => { row.dispatchEvent(new KeyboardEvent('keydown', { key: 'F2', bubbles: true, cancelable: true })) })
  const input = document.querySelector<HTMLInputElement>('.layer-rename input')!
  expect(input).not.toBeNull()
  expect(document.activeElement).toBe(input)

  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'Beta')
  await act(async () => { input.dispatchEvent(new Event('input', { bubbles: true })) })
  input.setSelectionRange(0, 2)
  await act(async () => { contextMenu(input) })
  const menu = document.querySelector<HTMLElement>('.editable-context-menu')!
  expect(menu).not.toBeNull()
  expect(menu.contains(document.activeElement)).toBe(true)
  expect(document.querySelector('.layer-rename input')).toBe(input)
  expect(input.isConnected).toBe(true)

  const copy = menu.querySelector<HTMLButtonElement>('[data-menu-command="copy"]')!
  expect(copy.disabled).toBe(false)
  await act(async () => { copy.click(); await Promise.resolve() })
  expect(perform).toHaveBeenCalledWith('copy')
  expect(document.activeElement).toBe(input)
  expect(document.querySelector('.layer-rename input')).toBe(input)
  expect(input.value).toBe('Beta')

  await act(async () => { input.blur() })
  expect(document.querySelector('.layer-rename input')).toBeNull()
  expect(editor.state.doc.nodes[shape.id].name).toBe('Beta')
})

test('#6270 inline document tab rename keeps its input alive through the editable context menu and returns focus', async () => {
  interfacePreference.set({ uiMode: 'figma', locale: 'en' })
  const doc = blank('Alpha')
  const editor = makeEditor(doc)
  const tabs = [{ id: doc.id, name: 'Alpha', persisted: true }]
  const session = {
    subscribeTabs: () => () => {},
    tabsSnapshot: () => tabs,
    requestWorkspaceTab: async () => true,
    closeWorkspaceTab: async () => true,
    duplicateDocument: async () => true,
    replace: async () => false,
  } as never
  const perform = textBridge()
  await act(async () => root.render(<><WorkspaceTabs session={session} activeId={doc.id} editor={editor} /><EditableContextMenuHost /></>))
  const tab = document.querySelector<HTMLButtonElement>('.workspace-tab [role="tab"]')!
  await act(async () => { tab.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true })) })
  const input = document.querySelector<HTMLInputElement>('.sketch-document-rename input')!
  expect(input).not.toBeNull()
  expect(document.activeElement).toBe(input)

  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'Beta')
  await act(async () => { input.dispatchEvent(new Event('input', { bubbles: true })) })
  input.setSelectionRange(0, 2)
  await act(async () => { contextMenu(input) })
  const menu = document.querySelector<HTMLElement>('.editable-context-menu')!
  expect(menu).not.toBeNull()
  expect(menu.contains(document.activeElement)).toBe(true)
  expect(document.querySelector('.sketch-document-rename input')).toBe(input)
  expect(input.isConnected).toBe(true)

  const copy = menu.querySelector<HTMLButtonElement>('[data-menu-command="copy"]')!
  await act(async () => { copy.click(); await Promise.resolve() })
  expect(perform).toHaveBeenCalledWith('copy')
  expect(document.activeElement).toBe(input)
  expect(document.querySelector('.sketch-document-rename input')).toBe(input)

  await act(async () => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })) })
  expect(document.querySelector('.sketch-document-rename input')).toBeNull()
  expect(editor.state.doc.name).toBe('Beta')
})

function FadeHarness({ editor, nodeId }: { editor: Editor; nodeId: string }) {
  useSyncExternalStore(editor.subscribe, editor.snapshot)
  const shape = editor.state.doc.nodes[nodeId]
  return <PendingEditContext.Provider value={editor}>
    <SketchFadeSection editor={editor} node={shape} doc={editor.state.doc}
      update={fn => editor.updateProperties([nodeId], fn)} />
  </PendingEditContext.Provider>
}

test('#6270 Rotate Copies, Make Grid, and Fade capture Escape yield to open menu/listbox overlays', async () => {
  const doc = blank('HUD Escape')
  const shape = node('rectangle', 20, 20, 80, 60)
  shape.sketchFade = defaultSketchFade()
  doc.schemaVersion = 38
  doc.nodes = { [shape.id]: shape }
  doc.pages[0].children = [shape.id]
  const editor = makeEditor(doc)
  editor.select([shape.id])

  const expectOverlayLayering = async (isOpen: () => boolean) => {
    expect(isOpen()).toBe(true)
    for (const role of ['menu', 'listbox']) {
      const overlay = document.createElement('div')
      overlay.setAttribute('role', role)
      document.body.append(overlay)
      const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
      await act(async () => { window.dispatchEvent(event) })
      expect(event.defaultPrevented).toBe(false)
      expect(isOpen()).toBe(true)
      overlay.remove()
    }
    await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })) })
    expect(isOpen()).toBe(false)
  }

  await act(async () => root.render(<SketchRotateCopiesDialog editor={editor} />))
  await act(async () => { requestRotateCopies(editor) })
  await expectOverlayLayering(() => !!document.querySelector('[data-testid="rotate-copies-dialog"]'))

  await act(async () => root.render(<SketchMakeGridDialog editor={editor} />))
  await act(async () => { requestMakeGrid(editor) })
  await expectOverlayLayering(() => !!document.querySelector('[data-testid="make-grid-dialog"]'))

  await act(async () => {
    editor.set({ sketchFadeEdit: { id: shape.id, stop: 0 } })
    root.render(<FadeHarness editor={editor} nodeId={shape.id} />)
  })
  await expectOverlayLayering(() => !!document.querySelector('.sketch-fade-popup'))
  expect(editor.state.sketchFadeEdit).toBeUndefined()
})

test('#6270 AppMenuBar hover switches focus ownership and global Escape closes an open menu', async () => {
  await act(async () => root.render(<AppMenuBar uiMode="figma" locale="zh-CN" onCommand={() => {}} />))
  const items = [...mount.querySelectorAll<HTMLElement>('.app-menu-item')]
  const triggers = items.map(item => item.querySelector<HTMLButtonElement>('.app-menu-trigger')!)
  const openMenuLabel = () => document.querySelector<HTMLElement>('.app-menu-dropdown')
    ?.closest('.app-menu-item')?.querySelector('.app-menu-trigger')?.textContent
  const firstItem = () => document.querySelector<HTMLElement>('.app-menu-dropdown button:not(:disabled)')

  triggers[0].focus()
  await act(async () => { triggers[0].click() })
  expect(openMenuLabel()).toBe(triggers[0].textContent)

  await act(async () => {
    items[1].dispatchEvent(new MouseEvent('pointerover', { bubbles: true, relatedTarget: document.body }))
  })
  expect(openMenuLabel()).toBe(triggers[1].textContent)
  expect(document.activeElement).toBe(triggers[1])

  await act(async () => {
    triggers[1].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }))
  })
  expect(document.activeElement).toBe(firstItem())

  await act(async () => {
    document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }))
  })
  expect(openMenuLabel()).toBe(triggers[2].textContent)
  expect(document.activeElement).toBe(triggers[2])

  // Hovering while an item is focused must not strand focus on document.body.
  await act(async () => { triggers[2].click() })
  triggers[2].focus()
  await act(async () => { triggers[2].click() })
  expect(openMenuLabel()).toBe(triggers[2].textContent)
  await act(async () => {
    triggers[2].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }))
  })
  expect(document.activeElement).toBe(firstItem())
  await act(async () => {
    items[0].dispatchEvent(new MouseEvent('pointerover', { bubbles: true, relatedTarget: document.body }))
  })
  expect(openMenuLabel()).toBe(triggers[0].textContent)
  expect(document.activeElement).toBe(triggers[0])

  // Global Escape fallback still closes and restores focus if focus fell to body.
  ;(document.activeElement as HTMLElement).blur()
  expect(document.activeElement).toBe(document.body)
  const escape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
  await act(async () => { document.body.dispatchEvent(escape) })
  expect(escape.defaultPrevented).toBe(true)
  expect(document.querySelector('.app-menu-dropdown')).toBeNull()
  expect(document.activeElement).toBe(triggers[0])
})
