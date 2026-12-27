// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import { readFileSync } from 'node:fs'
import { act, useSyncExternalStore } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { Inspector } from './Inspector'
import { FigmaSharedStylePicker } from './FigmaSharedStylePicker'
import { PropertyVariableSlot } from './PropertyVariableSlot'
import { SolidFillColorInput } from './ColorPickerPopover'
import { FigmaFontPicker, FigmaFontStyleSelect } from './FigmaFontPicker'
import { PendingEditContext } from './pending-edit-context'
import { interfacePreference } from './interface-preference'
import { blank, defaultTextStyle, node, paint } from './model'

let dom: JSDOM
let root: Root
let mount: HTMLDivElement
const editors: Editor[] = []

function makeEditor(doc = blank('Transient Preview')) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

beforeEach(() => {
  dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://design.invalid/' })
  for (const name of [
    'window', 'document', 'navigator', 'HTMLElement', 'HTMLButtonElement', 'HTMLInputElement',
    'HTMLSelectElement', 'Element', 'Node', 'Event', 'MouseEvent', 'PointerEvent', 'KeyboardEvent', 'localStorage',
  ]) {
    vi.stubGlobal(name, name === 'window' ? dom.window : (dom.window as unknown as Record<string, unknown>)[name] ?? dom.window.MouseEvent)
  }
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  Object.defineProperty(dom.window.HTMLElement.prototype, 'scrollIntoView', { configurable: true, value() {} })
  interfacePreference.reset()
  interfacePreference.set({ uiMode: 'figma', locale: 'en' })
  mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
})

afterEach(async () => {
  await act(async () => root.unmount())
  editors.splice(0).forEach(e => e.dispose())
  interfacePreference.reset()
  dom.window.close()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

test('Editor.setTransientPreview updates canvasSnapshot live without pushing undo history or dirtying authoredDocument', () => {
  const doc = blank('Transient Core')
  const rect = node('rectangle', 10, 10, 120, 80)
  rect.fills = [paint('#112233')]
  rect.blend = 'pass-through'
  doc.nodes[rect.id] = rect
  doc.pages[0].children = [rect.id]
  const editor = makeEditor(doc)
  editor.select([rect.id])

  const authoredBefore = editor.authoredDocument
  const panelBefore = editor.panelSnapshot()
  const versionBefore = editor.state.version
  const editEvents: unknown[] = []
  const off = editor.subscribeEdits(ev => editEvents.push(ev))

  expect(editor.transientPreviewActive).toBe(false)
  expect(editor.canUndo).toBe(false)
  expect(editor.canRedo).toBe(false)

  const ok = editor.setTransientPreview(draft => {
    draft.nodes[rect.id].blend = 'multiply'
    draft.nodes[rect.id].fills[0].color = '#ff3300'
  })
  expect(ok).toBe(true)
  expect(editor.transientPreviewActive).toBe(true)

  // Canvas snapshot shows the live hovered visual
  expect(editor.canvasSnapshot().doc.nodes[rect.id].blend).toBe('multiply')
  expect(editor.canvasSnapshot().doc.nodes[rect.id].fills[0].color).toBe('#ff3300')

  // Authored document, panel snapshot, version, undo stack, and edit audit stay untouched
  expect(editor.authoredDocument).toBe(authoredBefore)
  expect(editor.authoredDocument.nodes[rect.id].blend).toBe('pass-through')
  expect(editor.panelSnapshot()).toBe(panelBefore)
  expect(editor.state.version).toBe(versionBefore)
  expect(editor.canUndo).toBe(false)
  expect(editor.canRedo).toBe(false)
  expect(editEvents).toHaveLength(0)

  // Clearing restores the exact pre-hover document reference
  editor.clearTransientPreview()
  expect(editor.transientPreviewActive).toBe(false)
  expect(editor.canvasSnapshot().doc).toBe(authoredBefore)
  expect(editor.state.doc).toBe(authoredBefore)
  expect(editor.state.version).toBe(versionBefore)
  expect(editor.canUndo).toBe(false)

  // Selection change auto-clears any lingering transient preview
  editor.setTransientPreview(draft => { draft.nodes[rect.id].opacity = 0.25 })
  expect(editor.canvasSnapshot().doc.nodes[rect.id].opacity).toBe(0.25)
  editor.select([])
  expect(editor.transientPreviewActive).toBe(false)
  expect(editor.canvasSnapshot().doc.nodes[rect.id].opacity).toBe(1)

  // Real change clears transient preview first and commits cleanly in one undoable step
  editor.select([rect.id])
  editor.setTransientPreview(draft => { draft.nodes[rect.id].blend = 'screen' })
  expect(editor.canvasSnapshot().doc.nodes[rect.id].blend).toBe('screen')
  editor.update([rect.id], target => { target.opacity = 0.5 }, 'Set opacity')
  expect(editor.transientPreviewActive).toBe(false)
  expect(editor.state.doc.nodes[rect.id].blend).toBe('pass-through')
  expect(editor.state.doc.nodes[rect.id].opacity).toBe(0.5)
  expect(editor.canUndo).toBe(true)
  editor.undo()
  expect(editor.state.doc).toEqual(authoredBefore)
  off()
})

test('Inspector Blend Mode dropdown live-previews on hover and restores cleanly on mouse leave and Escape', async () => {
  const doc = blank('Blend Hover')
  const ellipse = node('ellipse', 20, 20, 100, 100)
  ellipse.blend = 'pass-through'
  doc.nodes[ellipse.id] = ellipse
  doc.pages[0].children = [ellipse.id]
  const editor = makeEditor(doc)
  editor.select([ellipse.id])

  function Harness() {
    useSyncExternalStore(editor.subscribe, editor.panelSnapshot)
    return <PendingEditContext.Provider value={editor}><Inspector editor={editor} /></PendingEditContext.Provider>
  }
  await act(async () => root.render(<Harness />))

  const authoredBefore = editor.authoredDocument
  const droplet = mount.querySelector<HTMLButtonElement>('[data-testid="appearance-blend-toggle"]')!
  await act(async () => droplet.click())
  const trigger = mount.querySelector<HTMLButtonElement>('button[aria-label="Blend mode"]')!
  await act(async () => trigger.click())
  const menu = document.querySelector<HTMLElement>('[role="listbox"][aria-label="Blend mode"]')!
  const multiply = menu.querySelector<HTMLButtonElement>('[role="option"][data-value="multiply"]')!

  await act(async () => {
    multiply.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
    multiply.dispatchEvent(new MouseEvent('mouseenter', { bubbles: false }))
  })
  expect(editor.transientPreviewActive).toBe(true)
  expect(editor.canvasSnapshot().doc.nodes[ellipse.id].blend).toBe('multiply')
  expect(editor.authoredDocument).toBe(authoredBefore)
  expect(editor.canUndo).toBe(false)

  // Leaving the listbox clears transient preview back to authored blend
  await act(async () => {
    menu.dispatchEvent(new MouseEvent('mouseout', { bubbles: true }))
    menu.dispatchEvent(new MouseEvent('mouseleave', { bubbles: false }))
  })
  expect(editor.transientPreviewActive).toBe(false)
  expect(editor.canvasSnapshot().doc.nodes[ellipse.id].blend).toBe('pass-through')

  // Hover again and press Escape -> restores cleanly without committing
  await act(async () => {
    multiply.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
    multiply.dispatchEvent(new MouseEvent('mouseenter', { bubbles: false }))
  })
  expect(editor.canvasSnapshot().doc.nodes[ellipse.id].blend).toBe('multiply')
  await act(async () => {
    trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
  })
  expect(editor.transientPreviewActive).toBe(false)
  expect(editor.canvasSnapshot().doc.nodes[ellipse.id].blend).toBe('pass-through')
  expect(editor.canUndo).toBe(false)
})

test('ColorPickerPopover live-previews hovered color swatches and blend mode without pushing undo', async () => {
  const doc = blank('Swatch Hover')
  const rectA = node('rectangle', 0, 0, 100, 100)
  rectA.fills = [paint('#112233')]
  const rectB = node('rectangle', 140, 0, 100, 100)
  rectB.fills = [paint('#ee4422')]
  doc.nodes[rectA.id] = rectA
  doc.nodes[rectB.id] = rectB
  doc.pages[0].children = [rectA.id, rectB.id]
  const editor = makeEditor(doc)
  editor.select([rectA.id])

  const authoredBefore = editor.authoredDocument
  function Harness() {
    const snap = useSyncExternalStore(editor.subscribe, editor.panelSnapshot)
    const current = snap.doc.nodes[rectA.id]
    return (
      <PendingEditContext.Provider value={editor}>
        <SolidFillColorInput
          target={{ kind: 'solid-fill', nodeId: rectA.id, fillId: current.fills[0].id, fillIndex: 0 }}
          value={current.fills[0].color}
          label="Fill color"
          kind="solid"
          blend={current.fills[0].blend}
          onBlend={next => editor.update([rectA.id], target => { target.fills[0].blend = next }, 'Fill blend')}
        />
      </PendingEditContext.Provider>
    )
  }
  await act(async () => root.render(<Harness />))

  const trigger = mount.querySelector<HTMLButtonElement>('.color-swatch-trigger')!
  await act(async () => trigger.click())

  // Hover document color swatch #ee4422 (collectFileColors normalizes hex case)
  const swatchBtn = [...document.querySelectorAll<HTMLButtonElement>('[data-testid="document-colors-grid"] button')]
    .find(el => (el.title || '').toLowerCase() === '#ee4422')!
  expect(swatchBtn).toBeTruthy()
  await act(async () => {
    swatchBtn.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
    swatchBtn.dispatchEvent(new MouseEvent('mouseenter', { bubbles: false }))
  })
  expect(editor.canvasSnapshot().doc.nodes[rectA.id].fills[0].color).toBe('#ee4422')
  expect(editor.authoredDocument).toBe(authoredBefore)
  expect(editor.state.version).toBe(0)

  // Leaving swatch restores original color
  await act(async () => {
    swatchBtn.dispatchEvent(new MouseEvent('mouseout', { bubbles: true }))
    swatchBtn.dispatchEvent(new MouseEvent('mouseleave', { bubbles: false }))
  })
  expect(editor.canvasSnapshot().doc.nodes[rectA.id].fills[0].color).toBe('#112233')

  // Hover fill blend mode inside ColorPickerPopover
  const blendTrigger = document.querySelector<HTMLButtonElement>('[data-testid="color-picker-blend"]')!
  await act(async () => blendTrigger.click())
  const screenOpt = document.querySelector<HTMLButtonElement>('[data-testid="color-picker-blend-menu"] [role="option"][data-value="screen"]')!
  await act(async () => {
    screenOpt.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
    screenOpt.dispatchEvent(new MouseEvent('mouseenter', { bubbles: false }))
  })
  expect(editor.canvasSnapshot().doc.nodes[rectA.id].fills[0].blend).toBe('screen')
  expect(editor.authoredDocument).toBe(authoredBefore)

  // Close blend menu with Escape -> restores blend cleanly
  await act(async () => {
    blendTrigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
  })
  expect(editor.canvasSnapshot().doc.nodes[rectA.id].fills[0].blend).toBe('normal')
  expect(editor.authoredDocument).toBe(authoredBefore)
})

test('FigmaSharedStylePicker live-previews hovered shared styles and restores on leave/Escape', async () => {
  const doc = blank('Shared Style Hover')
  doc.schemaVersion = 4
  doc.designSystem = {
    collections: {},
    variables: {},
    activeModes: {},
    libraries: {},
    styles: {
      'st-coral': { name: 'Coral', kind: 'paint', value: [paint('#ff5544')] },
    },
  }
  const rect = node('rectangle', 0, 0, 100, 100)
  rect.fills = [paint('#223344')]
  doc.nodes[rect.id] = rect
  doc.pages[0].children = [rect.id]
  const editor = makeEditor(doc)
  editor.select([rect.id])

  const authoredBefore = editor.authoredDocument
  function Harness() {
    const snap = useSyncExternalStore(editor.subscribe, editor.panelSnapshot)
    return <FigmaSharedStylePicker editor={editor} node={snap.doc.nodes[rect.id]} field="fills" />
  }
  await act(async () => root.render(<Harness />))

  const trigger = mount.querySelector<HTMLButtonElement>('[data-testid="shared-style-trigger-fills"]')!
  await act(async () => trigger.click())
  const option = document.querySelector<HTMLButtonElement>('.figma-shared-style-option')!
  await act(async () => {
    option.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
    option.dispatchEvent(new MouseEvent('mouseenter', { bubbles: false }))
  })
  expect(editor.transientPreviewActive).toBe(true)
  expect(editor.canvasSnapshot().doc.nodes[rect.id].fills[0].color).toBe('#ff5544')
  expect(editor.authoredDocument).toBe(authoredBefore)
  expect(editor.canUndo).toBe(false)

  await act(async () => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
  })
  expect(editor.transientPreviewActive).toBe(false)
  expect(editor.canvasSnapshot().doc.nodes[rect.id].fills[0].color).toBe('#223344')
  expect(editor.canUndo).toBe(false)
})

test('PropertyVariableSlot live-previews hovered variable bindings without dirtying history', async () => {
  const doc = blank('Variable Hover')
  doc.schemaVersion = 6
  doc.designSystem = {
    collections: {
      col1: { name: 'Tokens', modes: ['m1'], defaultMode: 'm1' },
    },
    variables: {
      'var-ghost': { name: 'Ghost Opacity', kind: 'number', collection: 'col1', values: { m1: 0.3 } },
    },
    activeModes: { col1: 'm1' },
    libraries: {},
    styles: {},
  }
  const rect = node('rectangle', 0, 0, 100, 100)
  rect.opacity = 1
  doc.nodes[rect.id] = rect
  doc.pages[0].children = [rect.id]
  const editor = makeEditor(doc)
  editor.select([rect.id])

  const authoredBefore = editor.authoredDocument
  function Harness() {
    useSyncExternalStore(editor.subscribe, editor.panelSnapshot)
    return (
      <PropertyVariableSlot
        editor={editor}
        nodeId={rect.id}
        path="opacity"
        kinds={['number']}
        applyLabel="Apply opacity variable"
        boundPrefix={{ zh: '不透明度变量', en: 'Opacity variable' }}
        unbindLabel="Unbind opacity variable"
        searchLabel="Search variables"
        filterLabel="Collections"
        listLabel="Opacity variables"
        emptyLabel="Empty"
      >
        <span>100%</span>
      </PropertyVariableSlot>
    )
  }
  await act(async () => root.render(<Harness />))

  const applyBtn = mount.querySelector<HTMLButtonElement>('button[aria-label="Apply opacity variable"]')!
  await act(async () => applyBtn.click())
  const option = mount.querySelector<HTMLButtonElement>('[role="option"][data-variable-id="var-ghost"]')!
  expect(option).toBeTruthy()
  await act(async () => {
    option.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
  })
  expect(editor.transientPreviewActive).toBe(true)
  expect(editor.canvasSnapshot().doc.nodes[rect.id].opacity).toBeCloseTo(0.3, 4)
  expect(editor.authoredDocument).toBe(authoredBefore)
  expect(editor.canUndo).toBe(false)

  const host = mount.querySelector<HTMLElement>('.property-variable-picker-host')!
  await act(async () => {
    host.dispatchEvent(new MouseEvent('mouseout', { bubbles: true }))
    host.dispatchEvent(new MouseEvent('mouseleave', { bubbles: false }))
  })
  expect(editor.transientPreviewActive).toBe(false)
  expect(editor.canvasSnapshot().doc.nodes[rect.id].opacity).toBe(1)
})

test('FigmaFontPicker and FontStyle dropdown live-preview hovered fonts & weights non-destructively', async () => {
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'Linux x86_64' })
  const poppinsReg = readFileSync(new URL('../public/fonts/poppins/Poppins-Regular.ttf', import.meta.url)).toString('base64')
  const poppinsBold = readFileSync(new URL('../public/fonts/poppins/Poppins-Bold.ttf', import.meta.url)).toString('base64')
  const interReg = readFileSync(new URL('../public/fonts/inter/Inter-Regular.ttf', import.meta.url)).toString('base64')
  const doc = blank('Font Hover')
  doc.fonts = {
    'doc-sans-reg': { family: 'TestSans', postscript: 'TestSans-Regular', data: poppinsReg, index: 0 },
    'doc-sans-bold': { family: 'TestSans', postscript: 'TestSans-Bold', data: poppinsBold, index: 0 },
    'doc-serif': { family: 'TestSerif', postscript: 'TestSerif-Regular', data: interReg, index: 0 },
  }
  const t = node('text', 20, 20, 200, 40)
  t.text = 'Preview Typography'
  t.textStyle = { ...defaultTextStyle(), fontId: 'doc-sans-reg', weight: 400 }
  doc.nodes[t.id] = t
  doc.pages[0].children = [t.id]
  const editor = makeEditor(doc)
  editor.select([t.id])

  const authoredBefore = editor.authoredDocument
  function Harness() {
    const snap = useSyncExternalStore(editor.subscribe, editor.panelSnapshot)
    const cur = snap.doc.nodes[t.id]
    return (
      <>
        <FigmaFontPicker
          editor={editor}
          docFonts={snap.doc.fonts}
          activeFontId={cur.textStyle?.fontId ?? 'default'}
          activeWeight={cur.textStyle?.weight ?? 400}
          activeItalic={cur.textStyle?.italic ?? false}
          onSelectResolved={() => {}}
          onImportFiles={() => {}}
        />
        <FigmaFontStyleSelect
          editor={editor}
          docFonts={snap.doc.fonts}
          activeFontId={cur.textStyle?.fontId ?? 'default'}
          activeWeight={cur.textStyle?.weight ?? 400}
          activeItalic={cur.textStyle?.italic ?? false}
          onSelectResolved={() => {}}
        />
      </>
    )
  }
  await act(async () => root.render(<Harness />))

  // 1. Hover font family row in FigmaFontPicker
  const familyTrigger = mount.querySelector<HTMLButtonElement>('[data-testid="figma-font-picker-trigger"]')!
  await act(async () => familyTrigger.click())
  const serifOption = [...document.querySelectorAll<HTMLButtonElement>('.figma-font-item')]
    .find(el => el.textContent?.includes('TestSerif'))!
  expect(serifOption).toBeTruthy()
  await act(async () => {
    serifOption.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
    serifOption.dispatchEvent(new MouseEvent('mouseenter', { bubbles: false }))
  })
  expect(editor.transientPreviewActive).toBe(true)
  expect(editor.canvasSnapshot().doc.nodes[t.id].textStyle?.fontId).toBe('doc-serif')
  expect(editor.authoredDocument).toBe(authoredBefore)
  expect(editor.canUndo).toBe(false)

  // Close with Escape restores original font family
  await act(async () => {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
  })
  expect(editor.transientPreviewActive).toBe(false)
  expect(editor.canvasSnapshot().doc.nodes[t.id].textStyle?.fontId).toBe('doc-sans-reg')

  // 2. Hover font style option in LinuxFontStyleMenu
  const styleTrigger = mount.querySelector<HTMLButtonElement>('[data-testid="figma-font-style-select"]')!
  await act(async () => styleTrigger.click())
  const boldOption = [...document.querySelectorAll<HTMLButtonElement>('.figma-font-style-menu [role="option"]')]
    .find(el => el.textContent?.includes('Bold'))!
  expect(boldOption).toBeTruthy()
  await act(async () => {
    boldOption.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
    boldOption.dispatchEvent(new MouseEvent('mouseenter', { bubbles: false }))
  })
  expect(editor.transientPreviewActive).toBe(true)
  expect(editor.canvasSnapshot().doc.nodes[t.id].textStyle?.fontId).toBe('doc-sans-bold')
  expect(editor.canvasSnapshot().doc.nodes[t.id].textStyle?.weight).toBe(700)
  expect(editor.authoredDocument).toBe(authoredBefore)
  expect(editor.canUndo).toBe(false)

  const styleMenu = document.querySelector<HTMLElement>('.figma-font-style-menu')!
  await act(async () => {
    styleMenu.dispatchEvent(new MouseEvent('mouseout', { bubbles: true }))
    styleMenu.dispatchEvent(new MouseEvent('mouseleave', { bubbles: false }))
  })
  expect(editor.transientPreviewActive).toBe(false)
  expect(editor.canvasSnapshot().doc.nodes[t.id].textStyle?.fontId).toBe('doc-sans-reg')
})
