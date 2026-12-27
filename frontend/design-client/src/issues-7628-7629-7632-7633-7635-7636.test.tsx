// @vitest-environment jsdom
import { act, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { registerActiveTextEdit, notifyActiveTextEditChanged } from './active-text-edit'
import { CodeConnectDialog } from './CodeConnectPanel'
import { clearCodeConnectStore, listCodeConnectMappings, saveCodeConnectMapping } from './code-connect'
import { LoosePaintColor, SolidFillColorInput } from './ColorPickerPopover'
import { DesignTools } from './DesignTools'
import { emptySystem } from './design-system'
import { Editor } from './engine'
import { resetFigmaDevMode, setFigmaDevMode } from './figma-dev-mode'
import { isProtectedPage } from './fig-document'
import { interfacePreference } from './interface-preference'
import { blank, defaultTextStyle, node, paint, type DesignDocument, type DesignNode } from './model'
import { MultiStylePanel } from './MultiStylePanel'
import { NodeExportPanel } from './NodeExportPanel'
import { PendingEditContext } from './pending-edit-context'
import { readPrototypeDevicePreset } from './prototype-presentation'
import { ReviewsPanel } from './ReviewsPanel'
import { SketchInteractionPanel } from './SketchInteractionPanel'
import { TextStylePanel } from './TextStylePanel'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const editors: Editor[] = []
const roots: Root[] = []

function makeEditor(doc: DesignDocument): Editor {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

async function mount(element: ReactElement) {
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  roots.push(root)
  await act(async () => { root.render(element) })
  return {
    container,
    root,
    rerender: async (next: ReactElement) => {
      await act(async () => { root.render(next) })
    },
  }
}

function setInputValue(input: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto = input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
  setter?.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
  input.dispatchEvent(new Event('change', { bubbles: true }))
}

async function commitTextInput(input: HTMLInputElement, value: string) {
  await act(async () => {
    input.focus()
    setInputValue(input, value)
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
  })
}

function addProtectedLibraryPage(doc: DesignDocument, nodesOnPage: DesignNode[]) {
  const libPageId = '22222222-2222-4222-8222-222222222222'
  doc.schemaVersion = Math.max(doc.schemaVersion, 10) as DesignDocument['schemaVersion']
  doc.designSystem = doc.designSystem ?? emptySystem()
  doc.designSystem.libraries['ext-lib-r82'] = {
    name: 'External Read-Only Library',
    version: 1,
    digest: 'sha256:abcdef0123456789',
    pageId: libPageId,
    componentIds: [],
    nodeMap: {},
  }
  doc.pages.push({
    id: libPageId,
    name: 'External Library Components',
    children: nodesOnPage.map(item => item.id),
    background: '#ffffff',
  })
  for (const item of nodesOnPage) doc.nodes[item.id] = item
  expect(isProtectedPage(doc, libPageId)).toBe(true)
  return libPageId
}

async function openMenuOptions(trigger: HTMLButtonElement): Promise<HTMLButtonElement[]> {
  await act(async () => { trigger.click() })
  const controlsId = trigger.getAttribute('aria-controls')
  const list = controlsId ? document.getElementById(controlsId) : document.querySelector('[role="listbox"]')
  return list ? [...list.querySelectorAll<HTMLButtonElement>('[role="option"]')] : []
}

beforeEach(() => {
  localStorage.clear()
  clearCodeConnectStore()
  interfacePreference.reset()
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
  resetFigmaDevMode()
  document.body.replaceChildren()
})

afterEach(async () => {
  for (const root of roots.splice(0)) {
    await act(async () => { root.unmount() })
  }
  for (const editor of editors.splice(0)) {
    editor.dispose()
  }
  clearCodeConnectStore()
  resetFigmaDevMode()
  interfacePreference.reset()
  localStorage.clear()
  document.body.replaceChildren()
  vi.restoreAllMocks()
})

describe('#7628: NodeExportPanel and ExportPresetsManager read-only and protected-page guards', () => {
  test('disables export mutations and preset apply in read-only mode across Figma and Sketch while preserving local export', async () => {
    const doc = blank('NodeExport ReadOnly')
    doc.schemaVersion = 10
    const hero = node('frame', 0, 0, 200, 120)
    hero.name = 'ExportHero'
    hero.exportSettings = [{ id: 'exp-1', scale: 1, suffix: '', format: 'png' }]
    doc.nodes = { [hero.id]: hero }
    doc.pages[0].children = [hero.id]
    const editor = makeEditor(doc)
    editor.select([hero.id])

    const view = await mount(
      <PendingEditContext.Provider value={editor}>
        <NodeExportPanel editor={editor} node={editor.state.doc.nodes[hero.id]} figmaMode />
      </PendingEditContext.Provider>,
    )

    const manageBtn = () => view.container.querySelector<HTMLButtonElement>('[data-testid="toggle-export-presets-manager"]')!
    const addBtn = () => view.container.querySelector<HTMLButtonElement>('button[aria-label="添加图层导出设置"]')!
    const transparentCb = () => view.container.querySelector<HTMLInputElement>('input[aria-label="透明背景"]')!
    const removeRowBtn = () => view.container.querySelector<HTMLButtonElement>('button[aria-label="删除导出设置 1"]')!
    const presetSelect = () => view.container.querySelector<HTMLButtonElement>('[aria-label="导出预设"]')!
    const exportRunBtn = () => [...view.container.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.includes('导出 ExportHero'))!

    // Editable baseline: open Manage presets popover and confirm Apply is enabled.
    expect(addBtn().disabled).toBe(false)
    expect(manageBtn().disabled).toBe(false)
    expect(transparentCb().disabled).toBe(false)
    expect(removeRowBtn().disabled).toBe(false)
    expect(presetSelect().disabled).toBe(false)
    await act(async () => { manageBtn().click() })
    const presetApplyBtns = () => [...view.container.querySelectorAll<HTMLButtonElement>('[data-testid="export-presets-manager"] button')]
      .filter(b => b.textContent === '应用')
    expect(presetApplyBtns().length).toBeGreaterThan(0)
    expect(presetApplyBtns()[0].disabled).toBe(false)

    // Activate read-only restriction live: every write control and embedded Apply button disables immediately.
    await act(async () => { editor.setMutationRestriction('Read-only') })
    expect(addBtn().disabled).toBe(true)
    expect(manageBtn().disabled).toBe(true)
    expect(transparentCb().disabled).toBe(true)
    expect(removeRowBtn().disabled).toBe(true)
    expect(presetSelect().disabled).toBe(true)
    expect(presetApplyBtns()[0].disabled).toBe(true)
    // Read-only viewing/local export of existing presets stays available.
    expect(exportRunBtn().disabled).toBe(false)

    // Sketch layout in read-only mode disables the consolidated ≡ presets/manage/slice menu, Include fills, Trim, and +.
    await act(async () => { interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' }) })
    await view.rerender(
      <PendingEditContext.Provider value={editor}>
        <NodeExportPanel editor={editor} node={editor.state.doc.nodes[hero.id]} figmaMode={false} />
      </PendingEditContext.Provider>,
    )
    const sketchPresetsTrigger = () => view.container.querySelector<HTMLButtonElement>('[data-testid="sketch-export-presets-trigger"]')!
    const includeFillCb = view.container.querySelector<HTMLInputElement>('input[aria-label="导出中包含背景色"]')!
    const trimCb = view.container.querySelector<HTMLInputElement>('input[aria-label="修剪透明像素"]')!
    expect(sketchPresetsTrigger().disabled).toBe(true)
    expect(includeFillCb.disabled).toBe(true)
    expect(trimCb.disabled).toBe(true)
    expect(addBtn().disabled).toBe(true)

    // Negative control: clearing read-only restores editable state; locking the layer blocks again.
    await act(async () => { editor.setMutationRestriction(undefined) })
    expect(sketchPresetsTrigger().disabled).toBe(false)
    expect(addBtn().disabled).toBe(false)
    await act(async () => {
      editor.change('Lock', d => { d.nodes[hero.id].locked = true })
    })
    expect(editor.state.doc.nodes[hero.id].locked).toBe(true)
    await view.rerender(
      <PendingEditContext.Provider value={editor}>
        <NodeExportPanel editor={editor} node={editor.state.doc.nodes[hero.id]} figmaMode={false} />
      </PendingEditContext.Provider>,
    )
    expect(addBtn().disabled).toBe(true)
  })

  test('blocks mutating exportSettings on external read-only library pages', async () => {
    const doc = blank('NodeExport Library')
    const userBox = node('frame', 0, 0, 120, 80)
    const libHero = node('frame', 0, 0, 200, 120)
    libHero.name = 'LibHero'
    doc.nodes = { [userBox.id]: userBox }
    doc.pages[0].children = [userBox.id]
    const libPageId = addProtectedLibraryPage(doc, [libHero])

    const editor = makeEditor(doc)
    editor.set({ page: libPageId, selection: [libHero.id] })
    const versionBefore = editor.state.version

    const view = await mount(
      <PendingEditContext.Provider value={editor}>
        <NodeExportPanel editor={editor} node={editor.state.doc.nodes[libHero.id]} figmaMode />
      </PendingEditContext.Provider>,
    )

    const addBtn = view.container.querySelector<HTMLButtonElement>('button[aria-label="添加图层导出设置"]')!
    const manageBtn = view.container.querySelector<HTMLButtonElement>('[data-testid="toggle-export-presets-manager"]')!
    const transparentCb = view.container.querySelector<HTMLInputElement>('input[aria-label="透明背景"]')!
    expect(addBtn.disabled).toBe(true)
    expect(manageBtn.disabled).toBe(true)
    expect(transparentCb.disabled).toBe(true)

    await act(async () => { addBtn.click() })
    expect(editor.state.doc.nodes[libHero.id].exportSettings ?? []).toHaveLength(0)
    expect(editor.state.version).toBe(versionBefore)
  })
})

describe('#7629: TextStylePanel subrange decoration, Sketch checklist isolation, and read-only/library guards', () => {
  test('toggleDecoration respects activeTextRange instead of overwriting the whole text layer', async () => {
    const doc = blank('Subrange Text Decoration')
    const text = node('text', 20, 20, 240, 48)
    text.text = 'Hello World'
    doc.nodes = { [text.id]: text }
    doc.pages[0].children = [text.id]
    const editor = makeEditor(doc)
    editor.select([text.id])

    let activeRange: [number, number] = [0, 5]
    const unregister = registerActiveTextEdit(editor, {
      nodeId: text.id,
      editorSession: editor.sessionGeneration,
      isActive: () => true,
      selection: () => activeRange,
      applyStyle: () => false,
    })

    try {
      const view = await mount(
        <TextStylePanel editor={editor} node={editor.state.doc.nodes[text.id]} ids={[text.id]} />,
      )
      const rerenderCurrent = () => view.rerender(
        <TextStylePanel editor={editor} node={editor.state.doc.nodes[text.id]} ids={[text.id]} />,
      )

      const italicBtn = () => view.container.querySelector<HTMLButtonElement>('button[aria-label="斜体"]')!
      const underlineBtn = () => view.container.querySelector<HTMLButtonElement>('button[aria-label="下划线"]')!
      const strikeBtn = () => view.container.querySelector<HTMLButtonElement>('button[aria-label="删除线"]')!
      const noneBtn = () => view.container.querySelector<HTMLButtonElement>('button[aria-label="无装饰"]')!

      // Italic on [0, 5] only.
      await act(async () => { italicBtn().click() })
      await rerenderCurrent()
      expect(editor.state.doc.nodes[text.id].textRuns).toEqual([
        expect.objectContaining({ start: 0, end: 5, italic: true }),
      ])

      // Underline on [0, 5] MUST NOT bleed onto " World" (5..11).
      await act(async () => { underlineBtn().click() })
      await rerenderCurrent()
      const runsAfterUnderline = editor.state.doc.nodes[text.id].textRuns ?? []
      expect(runsAfterUnderline).toEqual([
        expect.objectContaining({ start: 0, end: 5, italic: true, underline: true }),
      ])
      expect(runsAfterUnderline.some(r => r.end > 5 && r.underline)).toBe(false)
      expect(underlineBtn().getAttribute('aria-pressed')).toBe('true')

      // Strikethrough on [0, 5] only.
      await act(async () => { strikeBtn().click() })
      await rerenderCurrent()
      expect(editor.state.doc.nodes[text.id].textRuns).toEqual([
        expect.objectContaining({ start: 0, end: 5, italic: true, underline: true, strikethrough: true }),
      ])

      // Also underline " World" [5, 11], then switch back to [0, 5] and click None -> " World" keeps underline!
      activeRange = [5, 11]
      await act(async () => { notifyActiveTextEditChanged(editor) })
      await rerenderCurrent()
      expect(underlineBtn().getAttribute('aria-pressed')).toBe('false')
      await act(async () => { underlineBtn().click() })
      await rerenderCurrent()

      activeRange = [0, 5]
      await act(async () => { notifyActiveTextEditChanged(editor) })
      await rerenderCurrent()
      await act(async () => { noneBtn().click() })
      await rerenderCurrent()
      const runsAfterNone = editor.state.doc.nodes[text.id].textRuns ?? []
      expect(runsAfterNone.find(r => r.start === 0 && r.end === 5)?.underline).toBeUndefined()
      expect(runsAfterNone.find(r => r.start === 0 && r.end === 5)?.strikethrough).toBeUndefined()
      expect(runsAfterNone.find(r => r.start === 5 && r.end === 11)?.underline).toBe(true)
    } finally {
      await act(async () => { unregister() })
    }
  })

  test('hides Figma-only checklist option in Sketch layout while preserving read-only compatibility for existing checklist', async () => {
    const doc = blank('Sketch List Isolation')
    const text = node('text', 0, 0, 200, 40)
    text.text = 'Item one'
    doc.nodes = { [text.id]: text }
    doc.pages[0].children = [text.id]
    const editor = makeEditor(doc)
    editor.select([text.id])

    interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
    const view = await mount(
      <TextStylePanel editor={editor} node={editor.state.doc.nodes[text.id]} ids={[text.id]} />,
    )

    const listTrigger = () => view.container.querySelector<HTMLButtonElement>('[data-testid="data-layer-list-type"]')!
    const sketchOptions = await openMenuOptions(listTrigger())
    expect(sketchOptions.map(o => o.dataset.value)).not.toContain('checklist')
    await act(async () => { listTrigger().click() })

    const paraListTrigger = view.container.querySelector<HTMLButtonElement>('button[aria-label="本段列表样式"]')!
    const paraOptions = await openMenuOptions(paraListTrigger)
    expect(paraOptions.map(o => o.dataset.value)).not.toContain('checklist')
    await act(async () => { paraListTrigger.click() })

    // Existing checklist in Sketch shows as disabled compatibility item rather than exposing an active authoring choice.
    await act(async () => {
      editor.updateProperties([text.id], n => { n.textStyle = { ...defaultTextStyle(), list: 'checklist' } }, 'Set checklist')
    })
    await view.rerender(
      <TextStylePanel editor={editor} node={editor.state.doc.nodes[text.id]} ids={[text.id]} />,
    )
    const compatOptions = await openMenuOptions(listTrigger())
    const compatChecklist = compatOptions.find(o => o.dataset.value === 'checklist')
    expect(compatChecklist).toBeTruthy()
    expect(compatChecklist?.disabled || compatChecklist?.getAttribute('aria-disabled') === 'true').toBe(true)
    await act(async () => { listTrigger().click() })

    // Negative control: Figma layout exposes active checklist option.
    await act(async () => { interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' }) })
    await view.rerender(
      <TextStylePanel editor={editor} node={editor.state.doc.nodes[text.id]} ids={[text.id]} />,
    )
    const figmaOptions = await openMenuOptions(listTrigger())
    const figmaChecklist = figmaOptions.find(o => o.dataset.value === 'checklist')
    expect(figmaChecklist).toBeTruthy()
    expect(figmaChecklist?.disabled).toBe(false)
  })

  test('disables typography controls and font import in read-only mode and blocks external library page edits', async () => {
    const doc = blank('TextStylePanel Guards')
    const userText = node('text', 0, 0, 180, 40)
    userText.text = 'Editable'
    const libText = node('text', 0, 0, 180, 40)
    libText.text = 'Library Copy'
    doc.nodes = { [userText.id]: userText }
    doc.pages[0].children = [userText.id]
    const libPageId = addProtectedLibraryPage(doc, [libText])
    const editor = makeEditor(doc)
    editor.select([userText.id])

    const view = await mount(
      <TextStylePanel editor={editor} node={editor.state.doc.nodes[userText.id]} ids={[userText.id]} />,
    )

    const importBtn = () => [...view.container.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.includes('导入 TTF / OTF 字体'))!
    const underlineBtn = () => view.container.querySelector<HTMLButtonElement>('button[aria-label="下划线"]')!
    const fvarSlider = () => view.container.querySelector<HTMLInputElement>('[data-testid="fvar-axis-slider-wght"]')!

    expect(importBtn().disabled).toBe(false)
    expect(underlineBtn().disabled).toBe(false)
    expect(fvarSlider().disabled).toBe(false)

    await act(async () => { editor.setMutationRestriction('Read-only') })
    expect(importBtn().disabled).toBe(true)
    expect(underlineBtn().disabled).toBe(true)
    expect(fvarSlider().disabled).toBe(true)

    // External read-only library page blocks all edits even when session read-only is cleared.
    await act(async () => {
      editor.setMutationRestriction(undefined)
      editor.set({ page: libPageId, selection: [libText.id] })
    })
    await view.rerender(
      <TextStylePanel editor={editor} node={editor.state.doc.nodes[libText.id]} ids={[libText.id]} />,
    )
    const versionBefore = editor.state.version
    expect(importBtn().disabled).toBe(true)
    expect(underlineBtn().disabled).toBe(true)
    expect(fvarSlider().disabled).toBe(true)
    await act(async () => { underlineBtn().click() })
    expect(editor.state.doc.nodes[libText.id].textRuns).toBeUndefined()
    expect(editor.state.version).toBe(versionBefore)
  })
})

describe('#7632: SolidFillColorInput, LoosePaintColor, and setTransientPreview guards', () => {
  test('SolidFillColorInput blocks locked layers, read-only sessions, and external library pages even with bound color variables', async () => {
    const doc = blank('ColorPicker Guards')
    doc.schemaVersion = 10
    doc.designSystem = emptySystem()
    doc.designSystem.collections.brand = { name: 'Brand', defaultMode: 'Default', modes: ['Default'] }
    doc.designSystem.variables['var-brand-red'] = {
      name: 'brand/red',
      kind: 'color',
      collection: 'brand',
      values: { Default: '#ef4444' },
    }
    const lockedBox = node('rectangle', 0, 0, 80, 80)
    lockedBox.name = 'LockedBoundBox'
    lockedBox.locked = true
    lockedBox.fills = [{ ...paint('#ef4444'), opacity: 1 }]
    lockedBox.bindings = { 'fills.0.color': 'var-brand-red' }

    const unlockedBox = node('rectangle', 100, 0, 80, 80)
    unlockedBox.name = 'UnlockedBoundBox'
    unlockedBox.fills = [{ ...paint('#ef4444'), opacity: 1 }]
    unlockedBox.bindings = { 'fills.0.color': 'var-brand-red' }

    const libBox = node('rectangle', 0, 0, 80, 80)
    libBox.name = 'LibBoundBox'
    libBox.fills = [{ ...paint('#ef4444'), opacity: 1 }]
    libBox.bindings = { 'fills.0.color': 'var-brand-red' }

    doc.nodes = { [lockedBox.id]: lockedBox, [unlockedBox.id]: unlockedBox }
    doc.pages[0].children = [lockedBox.id, unlockedBox.id]
    const libPageId = addProtectedLibraryPage(doc, [libBox])
    const editor = makeEditor(doc)

    // 1. Locked bound layer: trigger disabled, clicking does NOT open dialog or alter opacity.
    editor.select([lockedBox.id])
    const lockedView = await mount(
      <PendingEditContext.Provider value={editor}>
        <SolidFillColorInput
          label="填充颜色"
          value="#ef4444"
          target={{ kind: 'solid-fill', nodeId: lockedBox.id, fillId: lockedBox.fills[0].id, fillIndex: 0 }}
        />
      </PendingEditContext.Provider>,
    )
    const lockedTrigger = lockedView.container.querySelector<HTMLButtonElement>('.color-swatch-trigger')!
    expect(lockedTrigger.disabled).toBe(true)
    await act(async () => { lockedTrigger.click() })
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    expect(editor.state.doc.nodes[lockedBox.id].fills[0].opacity).toBe(1)

    // 2. Unlocked bound layer: opens normally when editable, closes & disables on read-only, and blocks setTransientPreview.
    editor.select([unlockedBox.id])
    await lockedView.rerender(
      <PendingEditContext.Provider value={editor}>
        <SolidFillColorInput
          label="填充颜色"
          value="#ef4444"
          target={{ kind: 'solid-fill', nodeId: unlockedBox.id, fillId: unlockedBox.fills[0].id, fillIndex: 0 }}
        />
      </PendingEditContext.Provider>,
    )
    const unlockedTrigger = lockedView.container.querySelector<HTMLButtonElement>('.color-swatch-trigger')!
    expect(unlockedTrigger.disabled).toBe(false)
    await act(async () => { unlockedTrigger.click() })
    expect(document.querySelector('[role="dialog"]')).not.toBeNull()

    await act(async () => { editor.setMutationRestriction('Read-only') })
    expect(unlockedTrigger.disabled).toBe(true)
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    await act(async () => { unlockedTrigger.click() })
    expect(document.querySelector('[role="dialog"]')).toBeNull()

    const previewOk = editor.setTransientPreview(draft => {
      draft.nodes[unlockedBox.id].fills[0].blend = 'multiply'
    })
    expect(previewOk).toBe(false)
    expect(editor.state.doc.nodes[unlockedBox.id].fills[0].blend).not.toBe('multiply')

    // 3. External read-only library page bound layer: trigger disabled, no dialog, opacity untouched.
    await act(async () => {
      editor.setMutationRestriction(undefined)
      editor.set({ page: libPageId, selection: [libBox.id] })
    })
    await lockedView.rerender(
      <PendingEditContext.Provider value={editor}>
        <SolidFillColorInput
          label="填充颜色"
          value="#ef4444"
          target={{ kind: 'solid-fill', nodeId: libBox.id, fillId: libBox.fills[0].id, fillIndex: 0 }}
        />
      </PendingEditContext.Provider>,
    )
    const libTrigger = lockedView.container.querySelector<HTMLButtonElement>('.color-swatch-trigger')!
    expect(libTrigger.disabled).toBe(true)
    await act(async () => { libTrigger.click() })
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    expect(editor.state.doc.nodes[libBox.id].fills[0].opacity).toBe(1)
    expect(editor.state.doc.nodes[libBox.id].bindings?.['fills.0.color']).toBe('var-brand-red')
  })

  test('LoosePaintColor disables triggers and blocks opening under read-only, locked selection, and protected pages', async () => {
    const doc = blank('LoosePaintColor Guards')
    const box = node('rectangle', 0, 0, 80, 80)
    const locked = node('rectangle', 100, 0, 80, 80)
    locked.locked = true
    const libBox = node('rectangle', 0, 0, 80, 80)
    doc.nodes = { [box.id]: box, [locked.id]: locked }
    doc.pages[0].children = [box.id, locked.id]
    const libPageId = addProtectedLibraryPage(doc, [libBox])
    const editor = makeEditor(doc)
    editor.select([box.id])
    const onChange = vi.fn()

    const view = await mount(
      <PendingEditContext.Provider value={editor}>
        <LoosePaintColor label="描边颜色" color="#112233" opacity={1} hex="112233" paint={box.fills[0]} onChange={onChange} />
      </PendingEditContext.Provider>,
    )
    const swatchBtn = () => view.container.querySelector<HTMLButtonElement>('.color-swatch-trigger')!
    const alphaBtn = () => view.container.querySelector<HTMLButtonElement>('.paint-opacity-trigger')!

    expect(swatchBtn().disabled).toBe(false)
    expect(alphaBtn().disabled).toBe(false)

    await act(async () => { editor.setMutationRestriction('Read-only') })
    expect(swatchBtn().disabled).toBe(true)
    expect(alphaBtn().disabled).toBe(true)
    await act(async () => { swatchBtn().click() })
    expect(document.querySelector('[role="dialog"]')).toBeNull()

    await act(async () => {
      editor.setMutationRestriction(undefined)
      editor.select([locked.id])
    })
    await view.rerender(
      <PendingEditContext.Provider value={editor}>
        <LoosePaintColor label="描边颜色" color="#112233" opacity={1} hex="112233" paint={locked.fills[0]} onChange={onChange} />
      </PendingEditContext.Provider>,
    )
    expect(swatchBtn().disabled).toBe(true)
    expect(alphaBtn().disabled).toBe(true)

    await act(async () => { editor.set({ page: libPageId, selection: [libBox.id] }) })
    await view.rerender(
      <PendingEditContext.Provider value={editor}>
        <LoosePaintColor label="描边颜色" color="#112233" opacity={1} hex="112233" paint={libBox.fills[0]} onChange={onChange} />
      </PendingEditContext.Provider>,
    )
    expect(swatchBtn().disabled).toBe(true)
    expect(alphaBtn().disabled).toBe(true)
    expect(onChange).not.toHaveBeenCalled()
  })
})

describe('#7633: MultiStylePanel and MultiPaintFields opacity unbinding, atomic 3D lock guard, and read-only/library guards', () => {
  test('onOpacityExpression clears fills.0.opacity variable binding so Rust WASM layout does not revert it', async () => {
    const doc = blank('Multi Opacity Binding')
    doc.schemaVersion = 10
    doc.designSystem = emptySystem()
    doc.designSystem.collections.alpha = { name: 'Alpha', defaultMode: 'Default', modes: ['Default'] }
    doc.designSystem.variables['var-op-50'] = {
      name: 'alpha/50',
      kind: 'number',
      collection: 'alpha',
      values: { Default: 0.5 },
    }
    const bound = node('rectangle', 0, 0, 80, 80)
    bound.fills = [{ ...paint('#2266aa'), opacity: 0.5 }]
    bound.bindings = { 'fills.0.opacity': 'var-op-50' }

    const unbound = node('rectangle', 100, 0, 80, 80)
    unbound.fills = [{ ...paint('#2266aa'), opacity: 0.8 }]

    doc.nodes = { [bound.id]: bound, [unbound.id]: unbound }
    doc.pages[0].children = [bound.id, unbound.id]
    const editor = makeEditor(doc)
    editor.select([bound.id, unbound.id])

    const view = await mount(
      <PendingEditContext.Provider value={editor}>
        <MultiStylePanel editor={editor} nodes={[editor.state.doc.nodes[bound.id], editor.state.doc.nodes[unbound.id]]} field="fills" />
      </PendingEditContext.Provider>,
    )

    const opacityInput = view.container.querySelector<HTMLInputElement>('input[aria-label="填充 1 不透明度 %"]')!
    expect(opacityInput).not.toBeNull()
    await commitTextInput(opacityInput, '+20')

    expect(editor.state.doc.nodes[bound.id].bindings?.['fills.0.opacity']).toBeUndefined()
    expect(editor.state.doc.nodes[bound.id].fills[0].opacity).toBeCloseTo(0.7, 4)
    expect(editor.state.doc.nodes[unbound.id].fills[0].opacity).toBeCloseTo(1, 4)
  })

  test('Figma 3D transform updatePoseField rejects mixed locked selections atomically without mutating unlocked layers', async () => {
    const doc = blank('Mixed 3D Lock')
    doc.schemaVersion = 24
    const unlocked3d = node('rectangle', 0, 0, 80, 80)
    unlocked3d.spatial = { pose: { rotateX: 10, rotateY: 0, rotateZ: 0, depth: 0, origin: [0.5, 0.5], backfaceVisible: true, visible: true } }
    const locked3d = node('rectangle', 100, 0, 80, 80)
    locked3d.locked = true
    locked3d.spatial = { pose: { rotateX: 10, rotateY: 0, rotateZ: 0, depth: 0, origin: [0.5, 0.5], backfaceVisible: true, visible: true } }
    doc.nodes = { [unlocked3d.id]: unlocked3d, [locked3d.id]: locked3d }
    doc.pages[0].children = [unlocked3d.id, locked3d.id]
    const editor = makeEditor(doc)
    editor.select([unlocked3d.id, locked3d.id])

    interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
    const view = await mount(
      <PendingEditContext.Provider value={editor}>
        <MultiStylePanel editor={editor} nodes={[editor.state.doc.nodes[unlocked3d.id], editor.state.doc.nodes[locked3d.id]]} field="effects" />
      </PendingEditContext.Provider>,
    )

    const rotXInput = view.container.querySelector<HTMLInputElement>('input[aria-label="3D 旋转 X °"]')!
    await commitTextInput(rotXInput, '45')

    expect(editor.state.doc.nodes[unlocked3d.id].spatial?.pose?.rotateX).toBe(10)
    expect(editor.state.doc.nodes[locked3d.id].spatial?.pose?.rotateX).toBe(10)

    // Discard rejected draft with Escape, then unlock both -> positive control edits both together.
    await act(async () => {
      rotXInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    await act(async () => {
      editor.change('Unlock', d => { d.nodes[locked3d.id].locked = false })
    })
    expect(editor.state.doc.nodes[locked3d.id].locked).toBe(false)
    await view.rerender(
      <PendingEditContext.Provider value={editor}>
        <MultiStylePanel editor={editor} nodes={[editor.state.doc.nodes[unlocked3d.id], editor.state.doc.nodes[locked3d.id]]} field="effects" />
      </PendingEditContext.Provider>,
    )
    await commitTextInput(view.container.querySelector<HTMLInputElement>('input[aria-label="3D 旋转 X °"]')!, '45')
    expect(editor.state.doc.nodes[unlocked3d.id].spatial?.pose?.rotateX).toBe(45)
    expect(editor.state.doc.nodes[locked3d.id].spatial?.pose?.rotateX).toBe(45)
  })

  test('disables MultiStylePanel and MultiPaintFields controls in read-only mode and blocks external library page mutations', async () => {
    const doc = blank('MultiStyle Guards')
    const a = node('rectangle', 0, 0, 80, 80)
    const b = node('rectangle', 100, 0, 80, 80)
    const libA = node('rectangle', 0, 0, 80, 80)
    const libB = node('rectangle', 100, 0, 80, 80)
    doc.nodes = { [a.id]: a, [b.id]: b }
    doc.pages[0].children = [a.id, b.id]
    const libPageId = addProtectedLibraryPage(doc, [libA, libB])
    const editor = makeEditor(doc)
    editor.select([a.id, b.id])

    const view = await mount(
      <PendingEditContext.Provider value={editor}>
        <MultiStylePanel editor={editor} nodes={[editor.state.doc.nodes[a.id], editor.state.doc.nodes[b.id]]} field="fills" />
      </PendingEditContext.Provider>,
    )

    const addFillBtn = () => view.container.querySelector<HTMLButtonElement>('button[aria-label="批量添加填充"]')!
    const swatchBtn = () => view.container.querySelector<HTMLButtonElement>('.multi-fill-row .color-swatch-trigger')!
    const hexInput = () => view.container.querySelector<HTMLInputElement>('.multi-fill-hex')!
    const removeBtn = () => view.container.querySelector<HTMLButtonElement>('button[aria-label="删除填充 1"]')!

    expect(addFillBtn().disabled).toBe(false)
    expect(swatchBtn().disabled).toBe(false)

    await act(async () => { editor.setMutationRestriction('Read-only') })
    expect(addFillBtn().disabled).toBe(true)
    expect(swatchBtn().disabled).toBe(true)
    expect(hexInput().disabled).toBe(true)
    expect(removeBtn().disabled).toBe(true)

    await act(async () => {
      editor.setMutationRestriction(undefined)
      editor.set({ page: libPageId, selection: [libA.id, libB.id] })
    })
    await view.rerender(
      <PendingEditContext.Provider value={editor}>
        <MultiStylePanel editor={editor} nodes={[editor.state.doc.nodes[libA.id], editor.state.doc.nodes[libB.id]]} field="fills" />
      </PendingEditContext.Provider>,
    )
    expect(addFillBtn().disabled).toBe(true)
    expect(swatchBtn().disabled).toBe(true)
    await act(async () => { addFillBtn().click() })
    expect(editor.state.doc.nodes[libA.id].fills).toHaveLength(1)
    expect(editor.state.doc.nodes[libB.id].fills).toHaveLength(1)
  })
})

describe('#7635: Figma DesignTools prototype inspector and SketchInteractionPanel guards & scoping', () => {
  test('DesignTools reacts live to read-only, blocks protected library device frame writes, and hides scopes:[] variables', async () => {
    const doc = blank('Figma Proto Guards')
    doc.schemaVersion = 38
    const home = node('frame', 0, 0, 320, 640); home.name = 'HomeScreen'
    const detail = node('frame', 360, 0, 320, 640); detail.name = 'DetailScreen'
    const libFrame = node('frame', 0, 0, 320, 640); libFrame.name = 'ExternalLibSecretNode'
    doc.nodes = { [home.id]: home, [detail.id]: detail }
    doc.pages[0].children = [home.id, detail.id]
    const libPageId = addProtectedLibraryPage(doc, [libFrame])

    doc.designSystem = doc.designSystem ?? emptySystem()
    doc.designSystem.collections.motion = { name: 'Motion', defaultMode: 'Default', modes: ['Default'] }
    doc.designSystem.variables['var-hidden-ms'] = {
      name: 'secret/hidden-ms',
      kind: 'number',
      collection: 'motion',
      values: { Default: 250 },
      scopes: [],
    }
    doc.designSystem.variables['var-visible-ms'] = {
      name: 'motion/fast-ms',
      kind: 'number',
      collection: 'motion',
      values: { Default: 180 },
    }
    doc.prototype = {
      interactions: {
        [home.id]: [{
          trigger: 'click',
          actions: [{ kind: 'navigate', target: detail.id, transitionStyle: 'dissolve', durationMs: 300, easingCurve: 'ease-out' }],
        }],
      },
    }

    const editor = makeEditor(doc)
    editor.select([home.id])
    const view = await mount(
      <DesignTools editor={editor} initialTab="prototype" embedded onClose={() => {}} />,
    )

    // Hidden variable scopes:[] must not appear in condition variable, timing variable, or advanced target variable pickers.
    const condVarBtn = view.container.querySelector<HTMLButtonElement>('button[aria-label="条件变量"]')!
    const condOptions = await openMenuOptions(condVarBtn)
    expect(condOptions.map(o => o.dataset.value)).not.toContain('var-hidden-ms')
    expect(condOptions.map(o => o.dataset.value)).toContain('var-visible-ms')
    await act(async () => { condVarBtn.click() })

    const timingVarBtn = view.container.querySelector<HTMLButtonElement>('button[aria-label="时长变量"]')!
    const timingOptions = await openMenuOptions(timingVarBtn)
    expect(timingOptions.map(o => o.dataset.value)).not.toContain('var-hidden-ms')
    expect(timingOptions.map(o => o.dataset.value)).toContain('var-visible-ms')
    await act(async () => { timingVarBtn.click() })

    const targetVarBtn = view.container.querySelector<HTMLButtonElement>('button[aria-label="目标变量"]')!
    const targetOptions = await openMenuOptions(targetVarBtn)
    expect(targetOptions.map(o => o.dataset.value)).not.toContain('var-hidden-ms')
    expect(targetOptions.map(o => o.dataset.value)).toContain('var-visible-ms')
    await act(async () => { targetVarBtn.click() })

    // Live read-only restriction disables overflow, device frame, add interaction, and condition variable.
    const overflowBtn = () => view.container.querySelector<HTMLButtonElement>('[data-testid="prototype-overflow-scroll"]')!
    const deviceBtn = () => view.container.querySelector<HTMLButtonElement>('[data-testid="prototype-device-frame"]')!
    const addIntBtn = () => [...view.container.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent === '添加交互')!
    expect(overflowBtn().disabled).toBe(false)
    expect(deviceBtn().disabled).toBe(false)
    expect(addIntBtn().disabled).toBe(false)

    await act(async () => { editor.setMutationRestriction('Read-only') })
    expect(overflowBtn().disabled).toBe(true)
    expect(deviceBtn().disabled).toBe(true)
    expect(addIntBtn().disabled).toBe(true)
    expect(view.container.querySelector<HTMLButtonElement>('button[aria-label="条件变量"]')!.disabled).toBe(true)

    // External read-only library page disables device frame & overflow and never writes sketchContainers.
    await act(async () => {
      editor.setMutationRestriction(undefined)
      editor.set({ page: libPageId, selection: [libFrame.id] })
    })
    expect(overflowBtn().disabled).toBe(true)
    expect(deviceBtn().disabled).toBe(true)
    expect(addIntBtn().disabled).toBe(true)
    expect(readPrototypeDevicePreset(editor.state.doc, editor.state.doc.nodes[libFrame.id])).toBe('none')
  })

  test('SketchInteractionPanel scopes toggleableLayers to current non-protected page and never auto-targets external library frames', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
    const doc = blank('Sketch Proto Isolation')
    const home = node('frame', 0, 0, 320, 640); home.name = 'HomeScreen'
    const otherPageLayer = node('rectangle', 10, 10, 80, 40); otherPageLayer.name = 'OtherPageSecretLayer'
    const libFrame = node('frame', 0, 0, 320, 640); libFrame.name = 'ExternalLibSecretNode'

    const page2Id = '33333333-3333-4333-8333-333333333333'
    doc.nodes = { [home.id]: home, [otherPageLayer.id]: otherPageLayer }
    doc.pages[0].children = [home.id]
    doc.pages.push({ id: page2Id, name: 'Page 2', children: [otherPageLayer.id], background: '#ffffff' })
    addProtectedLibraryPage(doc, [libFrame])

    const editor = makeEditor(doc)
    editor.select([home.id])
    const view = await mount(
      <SketchInteractionPanel editor={editor} doc={editor.state.doc} selection={editor.state.selection} armed={false} />,
    )

    // Visibility target dropdown lists current-page HomeScreen only (never ExternalLibSecretNode or Page 2 layer).
    const visTrigger = view.container.querySelector<HTMLButtonElement>('[role="combobox"][aria-label="添加显隐目标"]')!
    const visOptions = await openMenuOptions(visTrigger)
    const visValues = visOptions.map(o => o.dataset.value)
    expect(visValues).toContain(home.id)
    expect(visValues).not.toContain(libFrame.id)
    expect(visValues).not.toContain(otherPageLayer.id)
    await act(async () => { visTrigger.click() })

    // Link-to target dropdown also never leaks ExternalLibSecretNode.
    const linkTrigger = view.container.querySelector<HTMLButtonElement>('[role="combobox"][aria-label="链接到"]')!
    const linkOptions = await openMenuOptions(linkTrigger)
    expect(linkOptions.map(o => o.dataset.value)).not.toContain(libFrame.id)
    await act(async () => { linkTrigger.click() })

    // Clicking + on single-frame Page 1 MUST NOT auto-navigate to ExternalLibSecretNode!
    const addBtn = view.container.querySelector<HTMLButtonElement>('button[aria-label="新增交互"]')!
    await act(async () => { addBtn.click() })
    const created = editor.state.doc.prototype?.interactions[home.id] ?? []
    expect(created).toHaveLength(1)
    expect(created[0].actions.some(a => a.target === libFrame.id)).toBe(false)
    expect(created[0].actions).toEqual([])

    // Live read-only disables link & add controls reactively.
    await act(async () => { editor.setMutationRestriction('Read-only') })
    expect(view.container.querySelector<HTMLButtonElement>('[role="combobox"][aria-label="链接到"]')!.disabled).toBe(true)
    expect(view.container.querySelector<HTMLButtonElement>('button[aria-label="新增交互"]')!.disabled).toBe(true)
  })
})

describe('#7636: CodeConnectDialog and ReviewsPanel read-only guards, stale count, and document switch reset', () => {
  test('CodeConnectDialog guards read-only writes, reports quota-consistent stale count, and resets draft on doc switch', async () => {
    const docA = blank('Doc A')
    const primaryBtn = node('frame', 0, 0, 120, 40)
    primaryBtn.name = 'PrimaryButton'
    primaryBtn.component = { variants: {}, properties: {} }
    const oldBtn = node('frame', 160, 0, 120, 40)
    oldBtn.name = 'OldButton'
    oldBtn.component = { variants: {}, properties: {} }
    docA.nodes = { [primaryBtn.id]: primaryBtn, [oldBtn.id]: oldBtn }
    docA.pages[0].children = [primaryBtn.id, oldBtn.id]

    const saved = saveCodeConnectMapping(docA, {
      nodeId: oldBtn.id,
      label: 'Vue',
      componentName: 'OldButton',
      source: './OldButton.vue',
    })
    expect(saved.ok).toBe(true)
    // Delete OldButton so the saved mapping becomes stale while still occupying quota.
    delete docA.nodes[oldBtn.id]
    docA.pages[0].children = [primaryBtn.id]

    const editor = makeEditor(docA)
    editor.select([primaryBtn.id])
    await mount(<CodeConnectDialog editor={editor} initialNodeId={primaryBtn.id} onClose={() => {}} locale="zh-CN" />)

    // Title count reflects total quota-consuming mappings (1) and explicitly annotates stale count.
    expect(document.querySelectorAll('[data-testid="code-connect-mapping"][data-stale="true"]')).toHaveLength(1)
    expect(document.querySelector('[data-testid="code-connect-mapping-count"]')?.textContent).toContain('1 / 200（含 1 条已失效）')

    // Read-only disables form fields, Save, Edit, and Remove and blocks submission.
    await act(async () => { editor.setMutationRestriction('Read-only') })
    const saveBtn = () => document.querySelector<HTMLButtonElement>('[data-testid="code-connect-save"]')!
    const labelInput = () => document.querySelector<HTMLInputElement>('[data-testid="code-connect-label"]')!
    const nameInput = () => document.querySelector<HTMLInputElement>('[data-testid="code-connect-component-name"]')!
    const sourceInput = () => document.querySelector<HTMLInputElement>('[data-testid="code-connect-source"]')!
    const removeBtn = () => document.querySelector<HTMLButtonElement>('[data-testid="code-connect-remove"]')!

    expect(saveBtn().disabled).toBe(true)
    expect(labelInput().disabled).toBe(true)
    expect(nameInput().disabled).toBe(true)
    expect(sourceInput().disabled).toBe(true)
    expect(removeBtn().disabled).toBe(true)

    await act(async () => {
      document.querySelector<HTMLFormElement>('[data-testid="code-connect-form"]')?.dispatchEvent(
        new Event('submit', { bubbles: true, cancelable: true }),
      )
    })
    expect(listCodeConnectMappings(docA.id)).toHaveLength(1)

    // Positive control: Figma Dev Mode alone keeps Code Connect usable, while a file-readonly lock overrides Dev Mode.
    await act(async () => {
      editor.setMutationRestriction(undefined)
      setFigmaDevMode(true)
      editor.setMutationRestriction('开发模式只能查看，不能修改文档', 'figma-dev')
    })
    expect(saveBtn().disabled).toBe(false)
    await act(async () => {
      editor.setMutationRestriction(undefined, 'figma-dev')
      editor.setMutationRestriction('此文件为只读或已锁定，不能修改。', 'file-readonly')
      editor.setMutationRestriction('开发模式只能查看，不能修改文档', 'figma-dev')
    })
    expect(saveBtn().disabled).toBe(true)

    // Clear restrictions, start editing a valid mapping, then switch document -> form & editingKey must reset!
    await act(async () => {
      editor.setMutationRestriction(undefined, 'file-readonly')
      editor.setMutationRestriction(undefined, 'figma-dev')
      setFigmaDevMode(false)
    })
    await act(async () => {
      setInputValue(labelInput(), 'React')
      setInputValue(nameInput(), 'PrimaryButton')
      setInputValue(sourceInput(), './PrimaryButton.tsx')
    })
    await act(async () => { saveBtn().click() })
    expect(listCodeConnectMappings(docA.id)).toHaveLength(2)
    expect(document.querySelector('[data-testid="code-connect-mapping-count"]')?.textContent).toContain('2 / 200（含 1 条已失效）')

    const editBtns = [...document.querySelectorAll<HTMLButtonElement>('[data-testid="code-connect-edit"]')]
    const activeEditBtn = editBtns.find(b => !b.disabled)!
    await act(async () => { activeEditBtn.click() })
    expect(document.querySelector('[data-testid="code-connect-cancel-edit"]')).not.toBeNull()
    expect(nameInput().value).toBe('PrimaryButton')

    const docB = blank('Doc B')
    const cardComp = node('frame', 0, 0, 140, 80)
    cardComp.name = 'CardB'
    cardComp.component = { variants: {}, properties: {} }
    docB.nodes = { [cardComp.id]: cardComp }
    docB.pages[0].children = [cardComp.id]
    await act(async () => { editor.load(docB) })

    expect(document.querySelector('[data-testid="code-connect-cancel-edit"]')).toBeNull()
    expect(labelInput().value).toBe('')
    expect(nameInput().value).toBe('')
    expect(sourceInput().value).toBe('')
    expect(document.querySelector<HTMLButtonElement>('[data-testid="code-connect-target-select"]')?.dataset.value).toBe(cardComp.id)
  })

  test('ReviewsPanel disables annotation category, pinned properties, edit/delete/resolve, and reply controls in read-only mode', async () => {
    const doc = blank('Reviews ReadOnly')
    const box = node('rectangle', 20, 20, 120, 60)
    doc.nodes = { [box.id]: box }
    doc.pages[0].children = [box.id]
    const reviewId = 'review-ann-1'
    doc.reviews = [{
      id: reviewId,
      pageId: doc.pages[0].id,
      nodeId: box.id,
      position: { x: 10, y: 10 },
      kind: 'annotation',
      category: 'development',
      properties: ['width'],
      pinnedProperties: ['width'],
      resolved: false,
      messages: [{ id: 'msg-1', author: 'Designer', text: 'Check padding', createdAt: Date.now() }],
    }]

    const editor = makeEditor(doc)
    editor.set({ tool: 'annotate', commentSelection: reviewId })
    const view = await mount(<ReviewsPanel editor={editor} />)

    const catSelect = () => view.container.querySelector<HTMLButtonElement>('[data-testid="annotation-category-select"]')!
    const pinWidth = () => view.container.querySelector<HTMLInputElement>('[data-testid="annotation-pin-width"]')!
    const editMsgBtn = () => view.container.querySelector<HTMLButtonElement>('button[aria-label="编辑此条消息"]')!
    const delMsgBtn = () => view.container.querySelector<HTMLButtonElement>('button[aria-label="删除此条消息"]')!
    const resolveBtn = () => [...view.container.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent === '标为已解决')!
    const deleteAnnBtn = () => [...view.container.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent === '删除标注')!
    const replyArea = () => view.container.querySelector<HTMLTextAreaElement>('textarea[aria-label="回复正文"]')!

    expect(catSelect().disabled).toBe(false)
    expect(pinWidth().disabled).toBe(false)
    expect(editMsgBtn().disabled).toBe(false)
    expect(delMsgBtn().disabled).toBe(false)
    expect(resolveBtn().disabled).toBe(false)
    expect(deleteAnnBtn().disabled).toBe(false)
    expect(replyArea().disabled).toBe(false)

    // Session read-only disables all mutation controls.
    await act(async () => { editor.setMutationRestriction('Read-only') })
    expect(catSelect().disabled).toBe(true)
    expect(pinWidth().disabled).toBe(true)
    expect(editMsgBtn().disabled).toBe(true)
    expect(delMsgBtn().disabled).toBe(true)
    expect(resolveBtn().disabled).toBe(true)
    expect(deleteAnnBtn().disabled).toBe(true)
    expect(replyArea().disabled).toBe(true)

    // Positive control: Figma Dev Mode alone allows annotating, while a file-readonly lock overrides Dev Mode.
    await act(async () => {
      editor.setMutationRestriction(undefined)
      setFigmaDevMode(true)
      editor.setMutationRestriction('开发模式只能查看，不能修改文档', 'figma-dev')
    })
    expect(catSelect().disabled).toBe(false)
    expect(pinWidth().disabled).toBe(false)
    expect(resolveBtn().disabled).toBe(false)
    await act(async () => {
      editor.setMutationRestriction(undefined, 'figma-dev')
      editor.setMutationRestriction('此文件为只读或已锁定，不能修改。', 'file-readonly')
      editor.setMutationRestriction('开发模式只能查看，不能修改文档', 'figma-dev')
    })
    expect(catSelect().disabled).toBe(true)
    expect(pinWidth().disabled).toBe(true)
    expect(resolveBtn().disabled).toBe(true)
  })
})
