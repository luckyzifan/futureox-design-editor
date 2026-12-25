// @vitest-environment jsdom
// Focused jsdom/React regressions for #6595:
// 1. Inline rename inputs survive right-click editable context menu focus transfer,
//    Escape dismisses only the menu without destroying rename, and abandoned menus
//    (outside pointerdown / outside wheel) cleanly exit unmodified or modified renames.
// 2. ActionContextMenu closes on external wheel events (canvas/panel scroll) while
//    preserving wheel scrolling inside the menu itself.
// No real browser/Electron GPU acceptance claim.
import { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { ActionContextMenu } from './ActionContextMenu'
import { EditableContextMenuHost, deferBlurForEditableContextMenu } from './EditableContextMenuHost'
import { Layers } from './Layers'
import { WorkspaceTabs } from './WorkspaceTabs'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { blank, node, type DesignDocument } from './model'

let root: Root
let mount: HTMLDivElement
const editors: Editor[] = []

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  if (typeof globalThis.ResizeObserver !== 'function') {
    globalThis.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver
  }
  if (typeof globalThis.requestAnimationFrame !== 'function') {
    globalThis.requestAnimationFrame = (frame: FrameRequestCallback) => { frame(0); return 1 }
    globalThis.cancelAnimationFrame = () => {}
  }
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1280 })
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: 720 })
  const captured = new Map<HTMLElement, Set<number>>()
  HTMLElement.prototype.setPointerCapture = function (id: number) {
    let set = captured.get(this)
    if (!set) { set = new Set(); captured.set(this, set) }
    set.add(id)
  }
  HTMLElement.prototype.hasPointerCapture = function (id: number) { return captured.get(this)?.has(id) ?? false }
  HTMLElement.prototype.releasePointerCapture = function (id: number) { captured.get(this)?.delete(id) }
  interfacePreference.reset()
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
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

function installTextBridge() {
  const performTextCommand = vi.fn(async (_command: string) => ({ status: 'ok' as const }))
  Object.defineProperty(window, 'coreDesktop', {
    configurable: true,
    value: { version: 1, performTextCommand },
  })
  return performTextCommand
}

function rightClick(target: Element, clientX = 24, clientY = 32) {
  target.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, cancelable: true, button: 2, clientX, clientY }))
  target.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 2, clientX, clientY }))
  const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX, clientY })
  target.dispatchEvent(event)
  return event
}

function dispatchWheel(target: Element, deltaY = 300) {
  const WheelCtor = typeof WheelEvent === 'function' ? WheelEvent : Event
  const event = typeof WheelEvent === 'function'
    ? new WheelCtor('wheel', { bubbles: true, cancelable: true, deltaY })
    : new Event('wheel', { bubbles: true, cancelable: true })
  target.dispatchEvent(event)
  return event
}

test('#6595 layer inline rename survives right-click menu, Escape returns focus without cancelling rename, and outside click/wheel cleanly exits', async () => {
  const doc = blank('Layer rename')
  const card = node('frame', 0, 0, 200, 120)
  card.name = 'GlassCard'
  doc.nodes = { [card.id]: card }
  doc.pages[0].children = [card.id]
  const editor = makeEditor(doc)
  editor.select([card.id])
  const perform = installTextBridge()

  await act(async () => root.render(<><Layers editor={editor} showPages={false} /><EditableContextMenuHost /></>))

  const layerName = document.querySelector<HTMLElement>(`[data-testid="layer-${card.id}"] .layer-name`)
  expect(layerName).not.toBeNull()
  if (!layerName) return
  await act(async () => {
    layerName.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }))
  })
  const input = document.querySelector<HTMLInputElement>('.layer-rename input')
  expect(input).not.toBeNull()
  if (!input) return
  expect(document.activeElement).toBe(input)
  expect(input.selectionStart).toBe(0)
  expect(input.selectionEnd).toBe('GlassCard'.length)

  // Right-click opens editable menu without destroying the rename input.
  await act(async () => { rightClick(input) })
  const menu = document.querySelector<HTMLElement>('.editable-context-menu')
  expect(menu).not.toBeNull()
  expect(input.isConnected).toBe(true)
  expect(document.querySelector('.layer-rename input')).toBe(input)

  // Pressing Escape closes ONLY the editable menu and restores focus to the rename input.
  await act(async () => {
    const active = document.activeElement
    expect(active && menu?.contains(active)).toBe(true)
    active?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    await Promise.resolve()
  })
  expect(document.querySelector('.editable-context-menu')).toBeNull()
  expect(input.isConnected).toBe(true)
  expect(document.querySelector('.layer-rename input')).toBe(input)
  expect(document.activeElement).toBe(input)

  // Clicking a text command runs it and keeps the rename input mounted and focused.
  input.setSelectionRange(0, 5)
  await act(async () => { rightClick(input) })
  const copyBtn = document.querySelector<HTMLButtonElement>('.editable-context-menu [data-menu-command="copy"]')
  expect(copyBtn && !copyBtn.disabled).toBe(true)
  await act(async () => {
    copyBtn?.click()
    await Promise.resolve()
  })
  expect(perform).toHaveBeenCalledWith('copy')
  expect(input.isConnected).toBe(true)
  expect(document.activeElement).toBe(input)

  // Right-clicking and then scrolling outside closes the menu and cleanly exits unmodified rename.
  await act(async () => { rightClick(input) })
  expect(document.querySelector('.editable-context-menu')).not.toBeNull()
  const outside = document.createElement('div')
  document.body.append(outside)
  await act(async () => {
    dispatchWheel(outside, 300)
    await Promise.resolve()
  })
  expect(document.querySelector('.editable-context-menu')).toBeNull()
  expect(document.querySelector('.layer-rename input')).toBeNull()
  expect(editor.state.renamingLayer).toBeNull()

  // Re-enter rename, right-click without editing, and click outside -> exits cleanly (never stuck unfocused).
  const layerNameAgain = document.querySelector<HTMLElement>(`[data-testid="layer-${card.id}"] .layer-name`)
  await act(async () => {
    layerNameAgain?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }))
  })
  const input2 = document.querySelector<HTMLInputElement>('.layer-rename input')
  expect(input2).not.toBeNull()
  if (!input2) return
  await act(async () => { rightClick(input2) })
  expect(document.querySelector('.editable-context-menu')).not.toBeNull()
  await act(async () => {
    outside.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, cancelable: true, button: 0 }))
    await Promise.resolve()
  })
  expect(document.querySelector('.editable-context-menu')).toBeNull()
  expect(document.querySelector('.layer-rename input')).toBeNull()
  expect(editor.state.renamingLayer).toBeNull()
})

test('#6595 frame-title-style inline rename and document tab rename stay alive on right-click and clean up on abandoned menu', async () => {
  function FrameTitleHarness({ onCommit }: { onCommit: (value: string) => void }) {
    const [editing, setEditing] = useState(true)
    const [draft, setDraft] = useState('HeroFrame')
    const commit = (value: string) => {
      setEditing(false)
      onCommit(value)
    }
    return editing ? (
      <input
        className="canvas-frame-title-input"
        data-testid="canvas-frame-title-input"
        autoFocus
        value={draft}
        onChange={event => setDraft(event.currentTarget.value)}
        onBlur={event => {
          const el = event.currentTarget
          if (deferBlurForEditableContextMenu(event, () => commit(el.value))) return
          commit(el.value)
        }}
      />
    ) : <span data-testid="committed-title">{draft}</span>
  }

  const committed: string[] = []
  await act(async () => root.render(<><FrameTitleHarness onCommit={value => committed.push(value)} /><EditableContextMenuHost /></>))
  const frameInput = document.querySelector<HTMLInputElement>('[data-testid="canvas-frame-title-input"]')
  expect(frameInput).not.toBeNull()
  if (!frameInput) return
  frameInput.focus()
  frameInput.setSelectionRange(0, 4)

  await act(async () => { rightClick(frameInput) })
  expect(document.querySelector('.editable-context-menu')).not.toBeNull()
  expect(frameInput.isConnected).toBe(true)
  expect(committed).toEqual([])

  // Escape closes the editable menu and returns focus to frame title input without committing.
  await act(async () => {
    document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    await Promise.resolve()
  })
  expect(document.querySelector('.editable-context-menu')).toBeNull()
  expect(frameInput.isConnected).toBe(true)
  expect(document.activeElement).toBe(frameInput)
  expect(committed).toEqual([])

  // Abandoning via external wheel commits and closes cleanly.
  await act(async () => { rightClick(frameInput) })
  expect(document.querySelector('.editable-context-menu')).not.toBeNull()
  const outside = document.createElement('div')
  document.body.append(outside)
  await act(async () => {
    dispatchWheel(outside, 240)
    await Promise.resolve()
  })
  expect(document.querySelector('.editable-context-menu')).toBeNull()
  expect(document.querySelector('[data-testid="canvas-frame-title-input"]')).toBeNull()
  expect(committed).toEqual(['HeroFrame'])

  // Document tab unmodified rename also exits cleanly when menu is dismissed by outside pointerdown.
  const doc = blank('TabDoc')
  const editor = makeEditor(doc)
  const tabs = [{ id: doc.id, name: 'TabDoc', persisted: true }]
  const session = {
    subscribeTabs: () => () => {},
    tabsSnapshot: () => tabs,
    requestWorkspaceTab: async () => true,
    closeWorkspaceTab: async () => true,
    duplicateDocument: async () => true,
    replace: async () => false,
  } as never
  await act(async () => root.render(<><WorkspaceTabs session={session} activeId={doc.id} editor={editor} /><EditableContextMenuHost /></>))
  const tab = document.querySelector<HTMLButtonElement>('.workspace-tab [role="tab"]')
  await act(async () => {
    tab?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }))
  })
  const tabInput = document.querySelector<HTMLInputElement>('.sketch-document-rename input')
  expect(tabInput).not.toBeNull()
  if (!tabInput) return
  await act(async () => { rightClick(tabInput) })
  expect(document.querySelector('.editable-context-menu')).not.toBeNull()
  expect(tabInput.isConnected).toBe(true)
  await act(async () => {
    outside.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, cancelable: true, button: 0 }))
    await Promise.resolve()
  })
  expect(document.querySelector('.editable-context-menu')).toBeNull()
  expect(document.querySelector('.sketch-document-rename input')).toBeNull()
})

test('#6595 ActionContextMenu closes on external canvas/inspector wheel events while preserving internal menu scrolling', async () => {
  function MenuHarness() {
    const [open, setOpen] = useState(true)
    return (
      <>
        <div data-testid="canvas" />
        <div className="inspector-scroll" data-testid="inspector-scroll" />
        <button type="button" data-testid="reopen" onClick={() => setOpen(true)}>Reopen</button>
        {open && (
          <ActionContextMenu
            className="inspector-row-context-menu"
            point={{ x: 960, y: 180 }}
            label="Fill actions"
            onClose={() => setOpen(false)}
          >
            <button type="button" role="menuitem">Copy</button>
            <button type="button" role="menuitem">Delete</button>
          </ActionContextMenu>
        )}
      </>
    )
  }

  await act(async () => root.render(<MenuHarness />))
  const menu = document.querySelector<HTMLElement>('.inspector-row-context-menu')
  expect(menu).not.toBeNull()
  if (!menu) return

  // Wheel scrolling inside the menu itself keeps it open.
  const menuItem = menu.querySelector<HTMLElement>('[role="menuitem"]')
  expect(menuItem).not.toBeNull()
  if (menuItem) {
    await act(async () => { dispatchWheel(menuItem, 120) })
  }
  expect(document.querySelector('.inspector-row-context-menu')).not.toBeNull()

  // Wheel scrolling on the canvas closes the context menu.
  const canvas = document.querySelector<HTMLElement>('[data-testid="canvas"]')
  expect(canvas).not.toBeNull()
  if (canvas) {
    await act(async () => { dispatchWheel(canvas, 300) })
  }
  expect(document.querySelector('.inspector-row-context-menu')).toBeNull()

  // Reopen and verify wheel scrolling on the inspector scroll container also closes it.
  const reopen = document.querySelector<HTMLButtonElement>('[data-testid="reopen"]')
  await act(async () => { reopen?.click() })
  expect(document.querySelector('.inspector-row-context-menu')).not.toBeNull()

  const inspectorScroll = document.querySelector<HTMLElement>('[data-testid="inspector-scroll"]')
  expect(inspectorScroll).not.toBeNull()
  if (inspectorScroll) {
    await act(async () => { dispatchWheel(inspectorScroll, 300) })
  }
  expect(document.querySelector('.inspector-row-context-menu')).toBeNull()
})
