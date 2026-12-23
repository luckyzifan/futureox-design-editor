// Regression tests for Issue #5765 (jsdom + real Editor/WASM/Inspector/menu
// formatters). Covers Sketch multi-selection and single-selection rotation
// labels, exact geometry, undo/redo restoration, and zh/en native Edit menu
// labels. Does NOT claim real-GPU Electron acceptance.
import { installDom, installTestGlobals } from './test-dom'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { dispatchEditorCommand } from './editor-commands'
import { apply, worldMatrix } from './geometry'
import { blank, node, type DesignDocument } from './model'
import { interfacePreference } from './interface-preference'
import { PendingEditContext } from './pending-edit-context'
import { MultiSelectionInspector } from './MultiSelectionInspector'
import { Inspector } from './Inspector'
import { localizeEditHistoryLabel, translateProfessional } from './professional-dialog-messages'
// @ts-expect-error desktop menu builder has no .d.ts file.
import { editHistoryMenuLabels } from '../../design-desktop/src/application-menu.mjs'

let dom: ReturnType<typeof installDom>
let mount: HTMLDivElement
let root: Root
let editor: Editor | undefined

beforeEach(() => {
  dom = installDom([
    'window', 'document', 'navigator', 'HTMLElement', 'HTMLButtonElement', 'HTMLInputElement',
    'HTMLTextAreaElement', 'HTMLSelectElement', 'HTMLDetailsElement', 'SVGElement', 'Node', 'Element',
    'Event', 'MouseEvent', 'PointerEvent', 'KeyboardEvent', 'FocusEvent', 'CustomEvent',
    'localStorage', 'getComputedStyle', 'DOMRect',
  ])
  installTestGlobals({
    IS_REACT_ACT_ENVIRONMENT: true,
    ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
    devicePixelRatio: 1,
  })
  dom.window.matchMedia = (() => ({
    matches: false, media: '', onchange: null,
    addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent: () => false,
  })) as typeof window.matchMedia
  dom.window.HTMLElement.prototype.scrollTo = function () {}
  mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
  interfacePreference.reset()
})

afterEach(async () => {
  await act(async () => root.unmount())
  editor?.dispose()
  editor = undefined
  interfacePreference.reset()
  dom.window.close()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function issueFixture() {
  const doc = blank('117')
  const group = node('group', 1120, 260, 238, 10)
  const left = node('vector', 0, 0, 10, 10)
  const right = node('vector', 228, 0, 10, 10)
  left.name = '矢量 2'
  right.name = '矢量 3'
  group.name = '组合 51'
  group.children = [left.id, right.id]
  doc.nodes = { [group.id]: group, [left.id]: left, [right.id]: right }
  doc.pages[0].children = [group.id]
  return { doc, left, right }
}

function menuFor(current: Editor, locale: 'zh-CN' | 'en', uiMode: 'sketch' | 'figma') {
  return editHistoryMenuLabels(locale, {
    canUndo: current.canUndo,
    canRedo: current.canRedo,
    undoLabel: localizeEditHistoryLabel(current.undoLabel, locale, uiMode),
    redoLabel: localizeEditHistoryLabel(current.redoLabel, locale, uiMode),
  })
}

function center(current: Editor, id: string) {
  return apply(worldMatrix(current.state.doc, id), { x: 5, y: 5 })
}

function selectionBox(current: Editor) {
  const box = current.selectionBounds()!
  return { x: box.x, y: box.y, width: box.width, height: box.height }
}

async function renderInspector(current: Editor, ids: string[], multi = true) {
  await act(async () => {
    root.render(
      <PendingEditContext.Provider value={current}>
        {multi
          ? <MultiSelectionInspector editor={current} nodes={ids.map(id => current.state.doc.nodes[id])} />
          : <Inspector editor={current} />}
      </PendingEditContext.Provider>,
    )
  })
}

test('#5765 Sketch multi-selection rotate button and CCW command keep geometry, undo/redo and menu labels aligned', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
  const { doc, left, right } = issueFixture()
  editor = new Editor(doc)
  editor.select([left.id, right.id])
  const before = editor.authoredDocument
  await renderInspector(editor, [left.id, right.id])

  const button = mount.querySelector<HTMLButtonElement>('.geometry-rotation .geometry-actions button')!
  expect(button.getAttribute('aria-label')).toBe('顺时针旋转 90°')
  expect(button.title).toBe('顺时针旋转 90°')

  // Inspector's single rotate button is clockwise (left layer moves to top,
  // right layer moves to bottom), matching the clockwise tooltip and label.
  await act(async () => button.click())
  expect(center(editor, left.id)).toMatchObject({ x: 1239, y: 151 })
  expect(center(editor, right.id)).toMatchObject({ x: 1239, y: 379 })
  expect(selectionBox(editor)).toMatchObject({ x: 1234, y: 146, width: 10, height: 238 })
  expect(editor.undoLabel).toBe('顺时针旋转 90°')
  expect(editor.redoLabel).toBeUndefined()
  expect(translateProfessional(editor.state.message, 'en')).toBe('Rotate 90° Right')
  expect(menuFor(editor, 'zh-CN', 'sketch')).toEqual({ undo: '撤销 顺时针旋转 90°', redo: '重做' })
  expect(menuFor(editor, 'en', 'sketch')).toEqual({ undo: 'Undo Rotate 90° Right', redo: 'Redo' })
  const clockwise = editor.authoredDocument

  await act(async () => { await dispatchEditorCommand(editor!, 'undo') })
  expect(editor.authoredDocument).toEqual(before)
  expect(editor.undoLabel).toBeUndefined()
  expect(editor.redoLabel).toBe('顺时针旋转 90°')
  expect(translateProfessional(editor.state.message, 'en')).toBe('Undo: Rotate 90° Right')
  expect(menuFor(editor, 'zh-CN', 'sketch')).toEqual({ undo: '撤销', redo: '重做 顺时针旋转 90°' })
  expect(menuFor(editor, 'en', 'sketch')).toEqual({ undo: 'Undo', redo: 'Redo Rotate 90° Right' })

  await act(async () => { await dispatchEditorCommand(editor!, 'redo') })
  expect(editor.authoredDocument).toEqual(clockwise)
  expect(editor.undoLabel).toBe('顺时针旋转 90°')
  expect(menuFor(editor, 'en', 'sketch')).toEqual({ undo: 'Undo Rotate 90° Right', redo: 'Redo' })
  expect(translateProfessional(editor.state.message, 'en')).toBe('Redo: Rotate 90° Right')

  await act(async () => { await dispatchEditorCommand(editor!, 'undo') })
  expect(editor.authoredDocument).toEqual(before)

  // The explicit counterclockwise command rotates the opposite way and must
  // report a left/counterclockwise undo label (never right/clockwise).
  await act(async () => { await dispatchEditorCommand(editor!, 'rotate-90-left') })
  expect(center(editor, left.id)).toMatchObject({ x: 1239, y: 379 })
  expect(center(editor, right.id)).toMatchObject({ x: 1239, y: 151 })
  expect(selectionBox(editor)).toMatchObject({ x: 1234, y: 146, width: 10, height: 238 })
  expect(editor.undoLabel).toBe('逆时针旋转 90°')
  expect(editor.undoLabel).not.toContain('向右')
  expect(editor.redoLabel).toBeUndefined()
  expect(translateProfessional(editor.state.message, 'en')).toBe('Rotate 90° Left')
  expect(menuFor(editor, 'zh-CN', 'sketch')).toEqual({ undo: '撤销 逆时针旋转 90°', redo: '重做' })
  expect(menuFor(editor, 'en', 'sketch')).toEqual({ undo: 'Undo Rotate 90° Left', redo: 'Redo' })
  const counterclockwise = editor.authoredDocument

  await act(async () => { await dispatchEditorCommand(editor!, 'undo') })
  expect(editor.authoredDocument).toEqual(before)
  expect(editor.redoLabel).toBe('逆时针旋转 90°')
  expect(translateProfessional(editor.state.message, 'en')).toBe('Undo: Rotate 90° Left')
  expect(menuFor(editor, 'zh-CN', 'sketch')).toEqual({ undo: '撤销', redo: '重做 逆时针旋转 90°' })
  expect(menuFor(editor, 'en', 'sketch')).toEqual({ undo: 'Undo', redo: 'Redo Rotate 90° Left' })

  await act(async () => { await dispatchEditorCommand(editor!, 'redo') })
  expect(editor.authoredDocument).toEqual(counterclockwise)
  expect(editor.undoLabel).toBe('逆时针旋转 90°')
  expect(menuFor(editor, 'en', 'sketch')).toEqual({ undo: 'Undo Rotate 90° Left', redo: 'Redo' })
  expect(translateProfessional(editor.state.message, 'en')).toBe('Redo: Rotate 90° Left')
})

test.each(['sketch', 'figma'] as const)('#5765 English %s Inspector and command labels match rotation direction', async uiMode => {
  interfacePreference.set({ uiMode, locale: 'en' })
  const { doc, left, right } = issueFixture()
  editor = new Editor(doc)
  editor.select([left.id, right.id])
  const before = editor.authoredDocument
  await renderInspector(editor, [left.id, right.id])

  const button = mount.querySelector<HTMLButtonElement>('.geometry-rotation .geometry-actions button')!
  expect(button.getAttribute('aria-label')).toBe('Rotate 90° right')
  expect(button.title).toBe('Rotate 90° right')
  await act(async () => button.click())
  expect(center(editor, left.id)).toMatchObject({ x: 1239, y: 151 })
  expect(center(editor, right.id)).toMatchObject({ x: 1239, y: 379 })
  expect(editor.undoLabel).toBe('顺时针旋转 90°')
  expect(localizeEditHistoryLabel(editor.undoLabel, 'en', uiMode)).toBe('Rotate 90° Right')
  expect(menuFor(editor, 'en', uiMode)).toEqual({ undo: 'Undo Rotate 90° Right', redo: 'Redo' })

  await act(async () => { await dispatchEditorCommand(editor!, 'undo') })
  expect(editor.authoredDocument).toEqual(before)
  await act(async () => { await dispatchEditorCommand(editor!, 'rotate-90-left') })
  expect(center(editor, left.id)).toMatchObject({ x: 1239, y: 379 })
  expect(center(editor, right.id)).toMatchObject({ x: 1239, y: 151 })
  expect(editor.undoLabel).toBe('逆时针旋转 90°')
  expect(localizeEditHistoryLabel(editor.undoLabel, 'en', uiMode)).toBe('Rotate 90° Left')
  expect(menuFor(editor, 'en', uiMode)).toEqual({ undo: 'Undo Rotate 90° Left', redo: 'Redo' })
})

test('#5765 single-selection Inspector and multi-frame local rotation keep direction labels', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
  const single = node('rectangle', 20, 30, 80, 40)
  const doc = blank('Single')
  doc.nodes[single.id] = single
  doc.pages[0].children = [single.id]
  editor = new Editor(doc)
  editor.select([single.id])
  const beforeSingle = editor.authoredDocument
  await renderInspector(editor, [single.id], false)
  const button = mount.querySelector<HTMLButtonElement>('.geometry-actions button[aria-label="顺时针旋转 90°"]')!
  await act(async () => button.click())
  expect(editor.state.doc.nodes[single.id].transform.slice(0, 4)).toEqual([0, 1, -1, 0])
  expect(editor.undoLabel).toBe('顺时针旋转 90°')
  expect(menuFor(editor, 'en', 'sketch').undo).toBe('Undo Rotate 90° Right')
  await act(async () => { await dispatchEditorCommand(editor!, 'undo') })
  expect(editor.authoredDocument).toEqual(beforeSingle)

  await act(async () => { await dispatchEditorCommand(editor!, 'rotate-90-left') })
  expect(editor.state.doc.nodes[single.id].transform.slice(0, 4).map(value => Math.round(value))).toEqual([0, -1, 1, 0])
  expect(editor.undoLabel).toBe('逆时针旋转 90°')
  expect(menuFor(editor, 'en', 'sketch').undo).toBe('Undo Rotate 90° Left')

  // Multi-frame selections take multiFrameLocalTransform(); its history labels
  // must use the same clockwise/counterclockwise wording.
  const multiDoc: DesignDocument = blank('Multi frame labels')
  const frameA = node('frame', 0, 0, 200, 200)
  const frameB = node('frame', 300, 0, 200, 200)
  const childA = node('rectangle', 20, 30, 40, 20)
  const childB = node('rectangle', 20, 30, 40, 20)
  frameA.children = [childA.id]
  frameB.children = [childB.id]
  multiDoc.nodes = { [frameA.id]: frameA, [frameB.id]: frameB, [childA.id]: childA, [childB.id]: childB }
  multiDoc.pages[0].children = [frameA.id, frameB.id]
  editor.dispose()
  editor = new Editor(multiDoc)
  editor.select([childA.id, childB.id])
  const beforeMulti = editor.authoredDocument
  const local = (id: string) => editor!.state.doc.nodes[id].transform.slice(0, 4).map(value => Math.round(value))
  await act(async () => { await dispatchEditorCommand(editor!, 'rotate-90-right') })
  expect(local(childA.id)).toEqual([0, 1, -1, 0])
  expect(local(childB.id)).toEqual([0, 1, -1, 0])
  expect(editor.undoLabel).toBe('顺时针旋转 90°')
  expect(menuFor(editor, 'en', 'sketch').undo).toBe('Undo Rotate 90° Right')
  await act(async () => { await dispatchEditorCommand(editor!, 'undo') })
  expect(editor.authoredDocument).toEqual(beforeMulti)
  await act(async () => { await dispatchEditorCommand(editor!, 'rotate-90-left') })
  expect(local(childA.id)).toEqual([0, -1, 1, 0])
  expect(local(childB.id)).toEqual([0, -1, 1, 0])
  expect(editor.undoLabel).toBe('逆时针旋转 90°')
  expect(menuFor(editor, 'en', 'sketch').undo).toBe('Undo Rotate 90° Left')
})
