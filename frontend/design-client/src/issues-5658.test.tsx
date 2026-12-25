// #5658: Figma layout, Prototype tab, copying Rectangle 3 from the large 117
// document and pasting into its frame. Copying must render only the copied
// subgraph for the optional cross-app SVG/PNG representations, and the layer
// list must show the committed third sibling without switching back to Design.
import { readFileSync } from 'node:fs'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Layers } from './Layers'
import { Editor } from './engine'
import { dispatchEditorCommand } from './editor-commands'
import { interfacePreference } from './interface-preference'
import { setPrototypeTab } from './prototype-chrome'
import { layerTreeRows } from './layer-tree'
import type { DesignNode } from './model'
import { parseDocumentJson } from './document-compact-json'
import { import_sketch_json } from './generated/design-kernel/design_kernel'
import * as clipboardExport from './clipboard-export'
import { installDom, installTestGlobals } from './test-dom'

let dom: ReturnType<typeof installDom>, root: Root, editor: Editor, stored: Record<string, unknown>
beforeEach(() => {
  dom = installDom(['window', 'document', 'navigator', 'HTMLElement', 'HTMLButtonElement', 'HTMLInputElement', 'Element', 'Node', 'Event'], '<!doctype html><html><body></body></html>', 'https://design.invalid/')
  installTestGlobals({
    IS_REACT_ACT_ENVIRONMENT: true,
    ResizeObserver: class { observe() {} disconnect() {} },
    requestAnimationFrame: (callback: FrameRequestCallback) => { callback(0); return 1 },
    cancelAnimationFrame: () => {},
  })
  stored = {}
  Object.defineProperty(dom.window, 'coreDesktop', {
    configurable: true,
    value: {
      version: 1,
      clipboard: {
        write: async (payload: Record<string, unknown>) => { stored = payload; return { status: 'ok' as const } },
        read: async () => ({ status: 'ok' as const, ...stored }),
      },
    },
  })
  interfacePreference.reset()
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  setPrototypeTab('prototype')
})
afterEach(async () => {
  if (root) await act(async () => root.unmount())
  editor?.dispose()
  setPrototypeTab('design')
  interfacePreference.reset()
  dom.window.close()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

test('#5658 copy renders the selected vector only and paste adds the third 矩形 3 to the prototype-tab layer list', async () => {
  const raw = readFileSync(new URL('../../../testing/fixtures/user-regression-20261109/117.sketch', import.meta.url))
  const doc = parseDocumentJson(import_sketch_json(raw)).document
  const frameId = doc.pages[0].children[0], frame = doc.nodes[frameId]
  const target = (Object.values(doc.nodes) as DesignNode[]).find(node => node.name === '矩形 3')!
  // QA's workspace already had a second Rectangle 3 beside the original when the
  // recorded copy/paste happened.
  const existing = structuredClone(target)
  existing.id = crypto.randomUUID()
  existing.transform = [1, 0, 0, 1, target.transform[4] + 10, target.transform[5] + 10]
  doc.nodes[existing.id] = existing
  frame.children.splice(frame.children.indexOf(target.id) + 1, 0, existing.id)
  editor = new Editor(doc)
  editor.setLayerExpanded(frameId, true, 'figma')
  editor.select([target.id])
  const expansion = { rootFramesOpen: false, overrides: editor.layerDisclosureOverrides('figma') }
  const rows = layerTreeRows(editor.state.doc, editor.state.page, expansion, '', true)

  const host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => { root.render(<Layers editor={editor} showPages={false} />); for (let i = 0; i < 4; i++) await Promise.resolve() })
  const list = document.querySelector<HTMLElement>('.layer-list')!
  await act(async () => {
    list.scrollTop = Math.max(0, rows.length * 32 - 500)
    list.dispatchEvent(new Event('scroll', { bubbles: true }))
    for (let i = 0; i < 4; i++) await Promise.resolve()
  })
  const rectRows = () => [...document.querySelectorAll<HTMLElement>('[role="treeitem"]')]
    .filter(row => row.getAttribute('aria-label') === '矩形 3')
  expect(rectRows()).toHaveLength(2)

  const renderSpy = vi.spyOn(clipboardExport, 'renderSketchClipboardRepresentations')
    .mockResolvedValue({ svg: '<svg/>', image: 'data:image/png;base64,AA==' })
  await dispatchEditorCommand(editor, 'copy')
  expect(renderSpy).toHaveBeenCalledTimes(1)
  const [representationDoc, , representationSelection] = renderSpy.mock.calls[0]
  // Cross-app SVG/PNG rendering is bounded to the copied subgraph instead of
  // traversing the rest of the 752-node document before paste can run.
  expect(Object.keys(representationDoc.nodes)).toEqual([target.id])
  expect(representationSelection).toEqual([target.id])
  expect(renderSpy.mock.calls[0][0].name).toBe(doc.name)
  expect(stored).toMatchObject({ svg: '<svg/>', image: 'data:image/png;base64,AA==' })

  await act(async () => {
    await dispatchEditorCommand(editor, 'paste')
    for (let i = 0; i < 8; i++) await Promise.resolve()
  })
  const copies = Object.values(editor.state.doc.nodes).filter(node => node.name === '矩形 3')
  expect(copies).toHaveLength(3)
  const pastedId = editor.state.selection[0]
  expect(copies.some(node => node.id === pastedId)).toBe(true)
  expect(editor.parentMap(editor.state.doc).get(pastedId)).toBe(frameId)
  const pasted = editor.state.doc.nodes[pastedId]
  expect(pasted.transform[4]).toBeCloseTo(target.transform[4] + 10, 4)
  expect(pasted.transform[5]).toBeCloseTo(target.transform[5] + 10, 4)
  expect(editor.panelSnapshot().doc.nodes[pastedId]?.name).toBe('矩形 3')
  expect(rectRows()).toHaveLength(3)
  expect(document.querySelector(`[data-testid="layer-${pastedId}"]`)?.getAttribute('aria-selected')).toBe('true')
})
