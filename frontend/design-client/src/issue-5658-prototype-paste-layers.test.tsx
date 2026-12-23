import { installCanvasGestureDom } from './canvas-gesture-test-dom'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import App from './App'
import { Editor } from './engine'
import { dispatchEditorCommand } from './editor-commands'
import { applyInterfaceLayout } from './interface-layout'
import { interfacePreference } from './interface-preference'
import { setPrototypeTab } from './prototype-chrome'
import { blank, node } from './model'
import type { SourceWorkspace } from './LargeDocumentWorkspace'

vi.mock('./kernel/Surface', async () => {
  const { useLayoutEffect } = await import('react')
  return { KernelSurface(props: import('./kernel/Surface').SurfaceProps) {
    useLayoutEffect(() => { props.onPresentation?.({ ...props, epoch: props.presentationEpoch!, pixelRatio: 1, managed: false }) }, [props.document, props.pageId, props.view, props.width, props.height, props.presentationEpoch, props.onPresentation])
    return <div data-testid="surface-boundary" />
  } }
})

let dom: any, root: Root, editor: Editor
beforeEach(() => {
  ;({ dom } = installCanvasGestureDom())
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'Linux x86_64' })
  dom.window.HTMLElement.prototype.scrollTo = function () {}
  vi.spyOn(console, 'error').mockImplementation(() => {})
  applyInterfaceLayout('figma')
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  setPrototypeTab('design')
  const mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
})
afterEach(async () => {
  await act(async () => root.unmount())
  editor?.dispose()
  interfacePreference.reset()
  setPrototypeTab('design')
  delete (window as any).coreDesktop
  dom.window.close()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

test('#5658 a throwing early subscriber cannot leave the prototype-tab layer list stale after paste', async () => {
  const doc = blank('117')
  doc.schemaVersion = 38
  const frame = node('frame', 0, 0, 1920, 1080); frame.name = '117'
  const original = node('vector', 672.18, 70.57, 33.44, 19.43); original.name = '矩形 3'
  const sibling = node('vector', 712.18, 110.57, 33.44, 19.43); sibling.name = '矩形 3'
  frame.children = [original.id, sibling.id]
  doc.nodes = { [frame.id]: frame, [original.id]: original, [sibling.id]: sibling }
  doc.pages[0].children = [frame.id]
  doc.prototype = {
    flows: [{ id: 'flow-1', name: 'Flow 1', startNode: frame.id }],
    interactions: { [original.id]: [{ trigger: 'click', actions: [{ kind: 'navigate', target: frame.id, transitionStyle: 'none' }] }] },
  }
  editor = new Editor(doc)
  editor.load(doc)
  editor.setLayerExpanded(frame.id, true, 'figma')
  editor.select([original.id])
  const initialDoc = editor.state.doc, initialSelection = editor.state.selection[0], initialVersion = editor.state.version
  const reported: unknown[] = []
  const global = globalThis as typeof globalThis & { reportError?: (error: unknown) => void }
  const previousReportError = global.reportError
  global.reportError = error => { reported.push(error) }
  const failure = new Error('early subscriber failure')
  editor.subscribe(() => {
    if (editor.state.doc !== initialDoc || editor.state.selection[0] !== initialSelection) throw failure
  })
  let stored: Record<string, unknown> = {}
  Object.defineProperty(window, 'coreDesktop', { configurable: true, value: { version: 1, onCommand: () => () => {}, onCloseRequested: () => () => {},
    setDirty: async () => ({ status: 'ok' }), clipboard: {
      write: async (next: Record<string, unknown>) => { stored = { ...next }; return { status: 'ok' } },
      read: async () => ({ status: 'ok', ...stored }),
    } } })
  const source: SourceWorkspace = {
    prepareExport: open => open(), editor, ready: true, busy: false, locked: false, dirty: false,
    name: '117', notice: '', error: '', canvas: { current: null }, navigation: null, showLayers: true, warnings: [],
    dismissWarnings() {}, cancel() {}, save: async () => {}, exportFile: async () => {}, leave: async () => {}, openFile: async () => {},
  }
  try {
    await act(async () => {
      root.render(<App sourceWorkspace={source} />)
      for (let i = 0; i < 20; i++) await Promise.resolve()
    })
    const prototypeTab = document.querySelector<HTMLButtonElement>('#prototype-properties-tab')!
    await act(async () => {
      prototypeTab.click()
      for (let i = 0; i < 20; i++) await Promise.resolve()
    })
    expect(prototypeTab.getAttribute('aria-selected')).toBe('true')
    expect(document.querySelector('.embedded-design-tools')).not.toBeNull()
    const visibleRectRows = () => [...document.querySelectorAll<HTMLElement>('[role="treeitem"]')]
      .filter(element => element.getAttribute('aria-label') === '矩形 3').length
    expect(visibleRectRows()).toBe(2)
    await act(async () => {
      await dispatchEditorCommand(editor, 'copy')
      for (let i = 0; i < 20; i++) await Promise.resolve()
    })
    await act(async () => {
      await dispatchEditorCommand(editor, 'paste')
      for (let i = 0; i < 20; i++) await Promise.resolve()
    })
    const pastedId = editor.state.selection[0]
    expect(editor.state.version).toBe(initialVersion + 1)
    expect(pastedId).not.toBe(original.id)
    expect(editor.state.doc.nodes[pastedId]).toMatchObject({ name: '矩形 3' })
    expect(editor.state.doc.nodes[frame.id].children).toContain(pastedId)
    expect(document.querySelector(`[data-testid="layer-${pastedId}"]`)).not.toBeNull()
    expect(visibleRectRows()).toBe(3)
    expect(prototypeTab.getAttribute('aria-selected')).toBe('true')
    expect(document.querySelector('.embedded-design-tools')).not.toBeNull()
    expect(reported).toEqual([failure])
  } finally {
    if (previousReportError === undefined) Reflect.deleteProperty(global, 'reportError')
    else global.reportError = previousReportError
  }
})
