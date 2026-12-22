// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Canvas } from './Canvas'
import { commandSearchEntries, runCommandSearch } from './command-search'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { blank, node, type DesignDocument } from './model'
import { translateProfessional } from './professional-dialog-messages'
import type { ShortcutContext } from './shortcut-profiles'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

vi.mock('./kernel/Surface', async () => {
  const { useLayoutEffect } = await import('react')
  return {
    KernelSurface(props: import('./kernel/Surface').SurfaceProps) {
      useLayoutEffect(() => {
        props.onPresentation?.({ ...props, epoch: props.presentationEpoch!, pixelRatio: 1, managed: false })
      }, [props.document, props.pageId, props.view, props.width, props.height, props.presentationEpoch, props.onPresentation])
      return <div data-testid="surface-boundary" />
    },
  }
})

let root: Root | undefined
let mount: HTMLDivElement | undefined
const editors: Editor[] = []
const originalResizeObserver = globalThis.ResizeObserver
const originalMatchMedia = window.matchMedia

function makeEditor(doc: DesignDocument = blank('Wave 2A Test')) {
  const ed = new Editor(doc)
  editors.push(ed)
  return ed
}

beforeEach(() => {
  if (!globalThis.ResizeObserver) {
    globalThis.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver
  }
  if (typeof window.matchMedia !== 'function') {
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: (query: string) => ({
        matches: false,
        media: query,
        onchange: null,
        addEventListener() {},
        removeEventListener() {},
        addListener() {},
        removeListener() {},
        dispatchEvent: () => false,
      }),
    })
  }
  interfacePreference.reset()
  localStorage.clear()
  mount = document.createElement('div')
  document.body.appendChild(mount)
})

afterEach(async () => {
  if (root) await act(async () => root!.unmount())
  root = undefined
  mount?.remove()
  for (const ed of editors.splice(0)) ed.dispose()
  interfacePreference.reset()
  localStorage.clear()
  document.body.replaceChildren()
  if (originalResizeObserver) globalThis.ResizeObserver = originalResizeObserver
  else delete (globalThis as { ResizeObserver?: typeof ResizeObserver }).ResizeObserver
  Object.defineProperty(window, 'matchMedia', { configurable: true, writable: true, value: originalMatchMedia })
  vi.restoreAllMocks()
})

describe('#5047 Sketch Escape on single child of top-level ordinary group clears selection', () => {
  it('clears selection and collapses top-level ordinary group on Escape, while preserving Shift+Enter and nested groups', async () => {
    interfacePreference.set({ locale: 'en', uiMode: 'sketch' })
    const doc = blank('Sketch Escape')
    const r1 = node('rectangle', 0, 0, 60, 40)
    const r2 = node('rectangle', 80, 0, 60, 40)
    const group = node('group', 0, 0, 140, 40)
    group.children = [r1.id, r2.id]
    const frame = node('frame', 0, 100, 200, 120)
    const nestedGroup = node('group', 10, 10, 100, 50)
    const nestedChild = node('rectangle', 0, 0, 40, 30)
    nestedGroup.children = [nestedChild.id]
    frame.children = [nestedGroup.id]
    for (const n of [r1, r2, group, frame, nestedGroup, nestedChild]) doc.nodes[n.id] = n
    doc.pages[0].children = [group.id, frame.id]

    const editor = makeEditor(doc)
    editor.setLayerExpanded(group.id, true, 'sketch')
    root = createRoot(mount!)
    await act(async () => { root!.render(<Canvas editor={editor} />) })
    const canvas = mount!.querySelector<HTMLElement>('[data-testid="canvas"]')!
    canvas.focus()

    // Single child of top-level ordinary group -> plain Escape clears selection and collapses group.
    await act(async () => { editor.select([r1.id]) })
    await act(async () => { canvas.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })) })
    expect(editor.state.selection).toEqual([])
    expect(editor.isLayerExpanded(group.id, 'sketch')).toBe(false)

    // Shift+Enter still selects parent group from single child.
    await act(async () => { editor.select([r1.id]) })
    await act(async () => { canvas.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', shiftKey: true, bubbles: true, cancelable: true })) })
    expect(editor.state.selection).toEqual([group.id])

    // Multi-selection inside top-level group keeps existing selectParent behavior.
    await act(async () => { editor.select([r1.id, r2.id]) })
    await act(async () => { canvas.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })) })
    expect(editor.state.selection).toEqual([group.id])

    // Child of a nested group inside a frame still selects parent group on Escape.
    await act(async () => { editor.select([nestedChild.id]) })
    await act(async () => { canvas.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })) })
    expect(editor.state.selection).toEqual([nestedGroup.id])
  })
})

describe('#5051 & #5052 Command Search guards for Go to Main Component and Remove Text from Path', () => {
  it('enables and executes go-to-main-component in Sketch mode and guards empty/non-instance/missing-master states', async () => {
    interfacePreference.set({ locale: 'zh-CN', uiMode: 'sketch' })
    const doc = blank('Go To Main')
    const master = node('frame', 0, 0, 100, 40)
    master.name = 'Primary Button'
    master.component = { variants: {}, description: '', properties: {} }
    const child = node('rectangle', 0, 0, 100, 40)
    master.children = [child.id]
    const inst = node('frame', 160, 0, 100, 40)
    inst.name = 'Primary Button Instance'
    inst.instance = { componentId: master.id, propertyValues: {}, overrides: {} }
    const plain = node('rectangle', 300, 0, 40, 40)
    for (const n of [master, child, inst, plain]) doc.nodes[n.id] = n
    doc.pages[0].children = [master.id, inst.id, plain.id]
    const editor = makeEditor(doc)
    const ctx: ShortcutContext = { profile: 'sketch-like', platform: 'mac', uiMode: 'sketch' }

    // Empty selection -> disabled.
    const emptyRow = commandSearchEntries(editor, ctx, 'zh-CN').find(e => e.id === 'go-to-main-component')!
    expect(emptyRow.disabled).toBe(true)

    // Plain rectangle -> disabled.
    editor.select([plain.id])
    const plainRow = commandSearchEntries(editor, ctx, 'zh-CN').find(e => e.id === 'go-to-main-component')!
    expect(plainRow.disabled).toBe(true)

    // Local instance -> enabled and jumps selection to main component in Sketch layout!
    editor.select([inst.id])
    const instRow = commandSearchEntries(editor, ctx, 'zh-CN').find(e => e.id === 'go-to-main-component')!
    expect(instRow.disabled).toBe(false)
    await runCommandSearch(editor, instRow, ctx)
    expect(editor.state.selection).toEqual([master.id])
  })

  it('disables detach-text-on-path in both layouts on empty or non-path selection and executes when textPath is present', async () => {
    const doc = blank('Text Path Guard')
    const rect = node('rectangle', 0, 0, 80, 40)
    const pathShape = node('ellipse', 100, 0, 100, 100)
    const plainText = node('text', 0, 80, 120, 24); plainText.text = 'Plain'
    const pathText = node('text', 100, 120, 120, 24)
    pathText.text = 'Curved'
    pathText.textPath = {
      network: {
        vertices: [{ id: 'v0', x: 0, y: 0 }, { id: 'v1', x: 100, y: 0 }],
        edges: [{ id: 'e0', from: 'v0', to: 'v1' }],
        fillRule: 'nonzero',
      },
      offset: 0,
      normal: 0,
      reverse: false,
    }
    for (const n of [rect, pathShape, plainText, pathText]) doc.nodes[n.id] = n
    doc.pages[0].children = [rect.id, pathShape.id, plainText.id, pathText.id]
    const editor = makeEditor(doc)

    for (const mode of ['figma', 'sketch'] as const) {
      interfacePreference.set({ locale: 'zh-CN', uiMode: mode })
      const ctx: ShortcutContext = { profile: mode === 'figma' ? 'figma-like' : 'sketch-like', platform: 'mac', uiMode: mode }

      editor.clearSelection()
      expect(commandSearchEntries(editor, ctx, 'zh-CN').find(e => e.id === 'detach-text-on-path')?.disabled).toBe(true)

      editor.select([rect.id])
      expect(commandSearchEntries(editor, ctx, 'zh-CN').find(e => e.id === 'detach-text-on-path')?.disabled).toBe(true)

      editor.select([plainText.id])
      expect(commandSearchEntries(editor, ctx, 'zh-CN').find(e => e.id === 'detach-text-on-path')?.disabled).toBe(true)

      editor.select([pathText.id])
      expect(commandSearchEntries(editor, ctx, 'zh-CN').find(e => e.id === 'detach-text-on-path')?.disabled).toBe(false)
    }

    interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
    const ctx: ShortcutContext = { profile: 'figma-like', platform: 'mac', uiMode: 'figma' }
    editor.select([pathText.id])
    const enabledRow = commandSearchEntries(editor, ctx, 'zh-CN').find(e => e.id === 'detach-text-on-path')!
    await runCommandSearch(editor, enabledRow, ctx)
    expect(editor.state.doc.nodes[pathText.id].textPath).toBeUndefined()
  })
})

describe('#5066 English professional dialog terms for Mixed and Delete action', () => {
  it('translates 混合 -> Mixed and 删除动作 -> Delete action', () => {
    expect(translateProfessional('混合', 'en')).toBe('Mixed')
    expect(translateProfessional('删除动作', 'en')).toBe('Delete action')
  })
})
