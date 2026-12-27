// @vitest-environment jsdom
// Regression contracts for #5153: modernized Sketch device presets, template
// browser query+swap, Sketch Inspector visible orientation swap, AnimationPanel
// & LocalHome inertness, editor.load() editingVertex cleanup, Settings Libraries
// Edit / editable persistent Data / alpha canvas colors & new-doc color profile /
// Restore Defaults completeness / Sketch Labs tab.
// Note: Mounted React/jsdom and Editor/model tests; no real Electron GPU acceptance claimed.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { Inspector } from './Inspector'
import { LocalHome } from './LocalHome'
import { PendingEditContext } from './pending-edit-context'
import { SettingsDialog } from './SettingsDialog'
import { SketchFrameTemplates } from './SketchTemplateBrowser'
import {
  DEFAULT_SKETCH_GUIDE_COLOR,
  DEFAULT_SKETCH_MEASURE_COLOR,
  DEFAULT_SKETCH_PROTOTYPE_COLOR,
  interfacePreference,
  validSketchGuideColor,
} from './interface-preference'
import {
  filterFramePresets,
  framePresets,
  sketchFrameCategories,
  sketchFramePresets,
} from './frame-presets'
import { blank, blankForLocale, node } from './model'
import { bindLibraryActions } from './sketch-library-links'
import { registerSketchLibrary, resetSketchLibraryRegistry } from './sketch-library-registry'
import {
  SKETCH_DATA_REGISTRY_KEY,
  isSketchDatasetEnabled,
  listSketchDatasets,
  parseTxtDataset,
  registerGlobalSketchDataset,
  removeGlobalSketchDataset,
  setSketchDatasetEnabled,
} from './sketch-data'
import { guidesLockedPreference } from './guides-preferences'
import { setSketchGridDefault, sketchGridDefaults, initialSketchGrids } from './sketch-canvas-grids'
import { EXPERIMENTAL_OPT_IN_FLAGS, RUST_KERNEL_OPT_IN_FLAGS } from './kernel/render-flag-policy'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | undefined
let host: HTMLDivElement | undefined
let editor: Editor | undefined

beforeEach(() => {
  localStorage.clear()
  interfacePreference.reset()
  guidesLockedPreference.reset()
  resetSketchLibraryRegistry()
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root?.unmount())
  root = undefined
  editor?.dispose()
  editor = undefined
  host?.remove()
  host = undefined
  document.body.replaceChildren()
  localStorage.clear()
  interfacePreference.reset()
  guidesLockedPreference.reset()
  resetSketchLibraryRegistry()
  delete (window as { coreDesktop?: unknown }).coreDesktop
})

async function setInput(input: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

async function setSelect(select: HTMLButtonElement, value: string) {
  await act(async () => select.click())
  const menu = document.getElementById(select.getAttribute('aria-controls') ?? '')
  const option = menu?.querySelector<HTMLButtonElement>(`[role="option"][data-value="${value}"]`)
  if (!option) throw new Error('Missing template library option')
  await act(async () => option.click())
}

test('#5153.1 modernized Sketch presets exclude Figma plugin category, fix iPhone SE, and update tablet/desktop/watch/Android', () => {
  expect('plugin' in sketchFrameCategories).toBe(false)
  expect(sketchFramePresets.some(p => p.category === 'plugin')).toBe(false)
  expect(sketchFramePresets.find(p => p.name === 'iPhone SE')).toMatchObject({ width: 375, height: 667 })
  expect(sketchFramePresets.find(p => p.name === 'Pixel 9')).toMatchObject({ category: 'phone', width: 412, height: 915 })
  expect(sketchFramePresets.find(p => p.name === 'Galaxy S25')).toMatchObject({ category: 'phone', width: 412, height: 915 })
  expect(sketchFramePresets.find(p => p.name === 'iPad Pro 11"')).toMatchObject({ category: 'tablet', width: 834, height: 1194 })
  expect(sketchFramePresets.find(p => p.name === 'iPad Pro 13"')).toMatchObject({ category: 'tablet', width: 1032, height: 1376 })
  expect(sketchFramePresets.find(p => p.name === 'MacBook Pro 14"')).toMatchObject({ category: 'desktop', width: 1512, height: 982 })
  expect(sketchFramePresets.find(p => p.name === 'Desktop 1920')).toMatchObject({ category: 'desktop', width: 1920, height: 1080 })
  expect(sketchFramePresets.find(p => p.name === 'Apple Watch Series 10 46mm')).toMatchObject({ category: 'watch', width: 208, height: 248 })
  expect(sketchFramePresets.find(p => p.name === 'Apple Watch Ultra 49mm')).toMatchObject({ category: 'watch', width: 205, height: 251 })
  expect(sketchFramePresets.some(p => p.name === 'Macintosh 128k' || p.name === 'Google Pixel 2')).toBe(false)
  // Figma presets keep legacy archive/plugin catalogue intact
  expect(framePresets.some(p => p.category === 'plugin')).toBe(true)
  expect(filterFramePresets('iPad Pro 13', 'tablet', 'sketch')).toHaveLength(1)
})

test('#5153.1 SketchTemplateBrowser applies query filter and swap orientation to document templates', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  const doc = blank('Template filter & swap')
  const mobile = node('frame', 0, 0, 390, 844)
  mobile.name = 'Mobile Checkout'
  mobile.sketchTemplate = true
  const banner = node('frame', 500, 0, 1200, 400)
  banner.name = 'Hero Banner'
  banner.sketchTemplate = true
  doc.nodes = { [mobile.id]: mobile, [banner.id]: banner }
  doc.pages[0].children = [mobile.id, banner.id]
  editor = new Editor(doc)
  await act(async () => root!.render(<SketchFrameTemplates editor={editor!} />))

  const librarySelect = host!.querySelector<HTMLButtonElement>('button[role="combobox"][aria-label="Template Library"]')!
  expect(librarySelect).not.toBeNull()
  await setSelect(librarySelect, 'local')
  expect(host!.querySelectorAll('[data-template-source]')).toHaveLength(2)

  const search = host!.querySelector<HTMLInputElement>('input[aria-label="Search frame presets"]')!
  await setInput(search, 'Checkout')
  const buttons = host!.querySelectorAll<HTMLButtonElement>('[data-template-source]')
  expect(buttons).toHaveLength(1)
  expect(buttons[0].textContent).toContain('Mobile Checkout')
  expect(buttons[0].textContent).toContain('390 × 844')

  const swap = host!.querySelector<HTMLInputElement>('.sketch-frame-template-tools input[type="checkbox"]')!
  await act(async () => swap.click())
  expect(host!.querySelector<HTMLButtonElement>('[data-template-source]')!.textContent).toContain('844 × 390')

  await act(async () => host!.querySelector<HTMLButtonElement>('[data-template-source]')!.click())
  const placedId = editor.state.selection[0]
  expect(placedId).toBeTruthy()
  expect(editor.state.doc.nodes[placedId]).toMatchObject({ width: 844, height: 390 })
})

test('#5153.1 Sketch Inspector exposes portrait/landscape swap without Option/Alt', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  const doc = blank('Sketch frame orientation')
  const frame = node('frame', 0, 0, 393, 852)
  doc.nodes = { [frame.id]: frame }
  doc.pages[0].children = [frame.id]
  editor = new Editor(doc)
  editor.select([frame.id])
  await act(async () => {
    root!.render(<PendingEditContext.Provider value={editor!}><Inspector editor={editor!} /></PendingEditContext.Provider>)
  })
  const btn = host!.querySelector<HTMLButtonElement>('[data-testid="geometry-change-orientation"]')!
  expect(btn).not.toBeNull()
  expect(btn.disabled).toBe(false)
  await act(async () => btn.click())
  expect(editor.state.doc.nodes[frame.id]).toMatchObject({ width: 852, height: 393 })
})

test('#5153.2 & #5153.3 LocalHome inerts sibling animation dock and editor.load clears editingVertex', async () => {
  const doc1 = blank('Doc 1')
  const rect = node('rectangle', 0, 0, 100, 100)
  doc1.nodes = { [rect.id]: rect }
  doc1.pages[0].children = [rect.id]
  editor = new Editor(doc1)
  editor.set({ tool: 'vector', editingVertex: 'v0', editingVertices: ['v0', 'v1'] })
  expect(editor.state.editingVertex).toBe('v0')
  expect(editor.load(blank('Doc 2'))).toBe(true)
  expect(editor.state.editingVertex).toBeNull()
  expect(editor.state.editingVertices).toEqual([])

  const source = { kind: 'web-local' as const, list: vi.fn(async () => []), open: vi.fn(async () => true) }
  await act(async () => {
    root!.render(
      <div className="app-shell">
        <header>Top</header>
        <main className="editor-workspace">Canvas</main>
        <section data-testid="sibling-animation-panel">Animation</section>
        <LocalHome source={source} ready currentName="Doc 2" onResume={() => {}} onNew={async () => true} onOpenFile={async () => true} onSettings={() => {}} />
      </div>,
    )
    await Promise.resolve()
  })
  expect(host!.querySelector('[data-testid="sibling-animation-panel"]')?.hasAttribute('inert')).toBe(true)
  expect(host!.querySelector('main.editor-workspace')?.hasAttribute('inert')).toBe(true)
  expect(host!.querySelector('[aria-label="本机设计首页"]')?.hasAttribute('inert')).toBe(false)
})

test('#5153.4 Settings Libraries Edit triggers from modal/home, Data persists globally with controls, Canvas accepts alpha colors & profile, Labs exposes opt-in flags, and Restore resets all stores', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  const doc = blank('Settings Sketch 5153')
  doc.schemaVersion = 38
  doc.designSystem = {
    styles: {},
    collections: {},
    variables: {},
    activeModes: {},
    libraries: {
      'lib-ui': { name: 'UI Kit', version: 1, digest: 'abc123', pageId: doc.pages[0].id, componentIds: [], nodeMap: {} },
    },
  }
  editor = new Editor(doc)
  registerSketchLibrary({
    id: 'lib-ui',
    name: 'UI Kit',
    version: 1,
    digest: 'abc123',
    file: new File(['{}'], 'ui-kit.sketch', { type: 'application/zip' }),
  })
  const editSpy = vi.fn()
  const unbind = bindLibraryActions(editor, { edit: editSpy, visit: vi.fn() })
  try {
    // Seed non-default grid, locked guides, preview prefs, and alpha colors
    setSketchGridDefault('square', { ...initialSketchGrids.square, blockSize: 24 })
    guidesLockedPreference.set(true)
    localStorage.setItem('futureox.sketch.preview', JSON.stringify({ follow: false, floating: true }))

    // 1. Alpha color validation & new document color profile
    expect(validSketchGuideColor('#f24822')).toBe(true)
    expect(validSketchGuideColor('#33669980')).toBe(true)
    expect(validSketchGuideColor('color(srgb 0.2 0.4 0.8 / 0.5)')).toBe(true)
    expect(validSketchGuideColor('rgba(16, 32, 48, 0.45)')).toBe(true)
    expect(validSketchGuideColor('not-a-color')).toBe(false)
    interfacePreference.set({
      sketchGuideColor: 'color(srgb 0.2 0.4 0.8 / 0.5)',
      sketchMeasureColor: '#112233cc',
      sketchPrototypeColor: 'rgba(255, 128, 0, 0.75)',
      sketchNewDocumentColorProfile: 'display-p3',
    })
    expect(interfacePreference.getSnapshot()).toMatchObject({
      sketchGuideColor: 'color(srgb 0.2 0.4 0.8 / 0.5)',
      sketchMeasureColor: '#112233cc',
      sketchPrototypeColor: 'rgba(255, 128, 0, 0.75)',
      sketchNewDocumentColorProfile: 'display-p3',
    })
    const p3Blank = blankForLocale('en', 'P3 Doc', interfacePreference.getSnapshot().sketchNewDocumentColorProfile)
    expect(p3Blank.colorManagement).toMatchObject({ documentSpace: 'display-p3', compositingSpace: 'display-p3' })

    // 2. Render SettingsDialog on Libraries tab and verify Edit Library button works
    await act(async () => root!.render(<SettingsDialog editor={editor!} initialSection="libraries" onClose={() => {}} />))
    const editBtn = [...document.querySelectorAll<HTMLButtonElement>('[data-testid="libraries-settings-panel"] button')]
      .find(b => b.textContent === 'Edit Library')!
    expect(editBtn).not.toBeNull()
    expect(editBtn.disabled).toBe(false)
    await act(async () => editBtn.click())
    expect(editSpy).toHaveBeenCalledWith({ category: 'symbols', library: 'lib-ui', id: '' }, { fromHome: true })

    // 3. Switch to Data tab: verify interactive controls & global persistence across documents
    const dataTab = [...document.querySelectorAll<HTMLButtonElement>('.settings-dialog [role="tab"]')]
      .find(t => t.textContent === 'Data')!
    await act(async () => dataTab.click())
    const dataPanel = document.querySelector<HTMLElement>('[data-testid="sketch-data-settings-panel"]')!
    expect(dataPanel.querySelector('[data-testid="sketch-data-add-text"]')).not.toBeNull()
    expect(dataPanel.querySelector('[data-testid="sketch-data-add-images"]')).not.toBeNull()
    expect(dataPanel.querySelector('[data-testid="sketch-data-add-folder"]')).not.toBeNull()

    const custom = parseTxtDataset('Cities.txt', 'Zurich\nKyoto\nLisbon')
    await act(async () => { registerGlobalSketchDataset(custom) })
    expect(localStorage.getItem(SKETCH_DATA_REGISTRY_KEY)).toContain('Cities')
    // Available in a completely fresh blank document
    const freshDoc = blank('Fresh')
    expect(listSketchDatasets(freshDoc, 'en').some(d => d.id === custom.id)).toBe(true)

    // Toggle builtin disabled and verify listSketchDatasets filters it out
    const namesCheckbox = dataPanel.querySelector<HTMLInputElement>('li[data-dataset-id="builtin-names"] input[type="checkbox"]')!
    expect(namesCheckbox.checked).toBe(true)
    await act(async () => namesCheckbox.click())
    expect(isSketchDatasetEnabled('builtin-names')).toBe(false)
    expect(listSketchDatasets(freshDoc, 'en').some(d => d.id === 'builtin-names')).toBe(false)
    expect(listSketchDatasets(freshDoc, 'en', { includeDisabled: true }).some(d => d.id === 'builtin-names')).toBe(true)

    // Remove custom dataset via UI button
    const removeBtn = dataPanel.querySelector<HTMLButtonElement>(`[data-testid="sketch-data-remove-${custom.id}"]`)!
    expect(removeBtn).not.toBeNull()
    await act(async () => removeBtn.click())
    expect(listSketchDatasets(freshDoc, 'en').some(d => d.id === custom.id)).toBe(false)
    removeGlobalSketchDataset(custom.id)

    // 4. Switch to Labs via the secondary Advanced drawer (#8157): verify local toggles, host lock, and opt-in flag list
    const advToggle = document.querySelector<HTMLButtonElement>('[data-testid="sketch-settings-advanced-toggle"]')!
    expect(advToggle).not.toBeNull()
    await act(async () => advToggle.click())
    const labsBtn = document.querySelector<HTMLButtonElement>('[data-sketch-advanced-section="labs"]')!
    expect(labsBtn).not.toBeNull()
    await act(async () => labsBtn.click())
    const labsPanel = document.querySelector<HTMLElement>('[data-testid="sketch-labs-settings-panel"]')!
    const mipsToggle = labsPanel.querySelector<HTMLInputElement>('[data-testid="sketch-lab-mips"]')!
    expect(mipsToggle.checked).toBe(false)
    await act(async () => mipsToggle.click())
    expect(localStorage.getItem('forma.render.mips')).toBe('1')
    expect(labsPanel.querySelectorAll('[data-testid="sketch-labs-flag-list"] li')).toHaveLength(
      EXPERIMENTAL_OPT_IN_FLAGS.length + RUST_KERNEL_OPT_IN_FLAGS.length,
    )
    const flagSearch = labsPanel.querySelector<HTMLInputElement>('[data-testid="sketch-labs-flag-search"]')!
    await setInput(flagSearch, 'TILE_BATCH')
    expect(labsPanel.querySelectorAll('[data-testid="sketch-labs-flag-list"] li')).toHaveLength(1)

    // 5. Restore Defaults resets grid defaults, locked guides, preview prefs, data disabled, canvas colors, and local lab flags
    const restoreBtn = [...document.querySelectorAll<HTMLButtonElement>('.settings-footer button')]
      .find(b => b.textContent === 'Restore preference defaults')!
    await act(async () => restoreBtn.click())
    expect(sketchGridDefaults().square.blockSize).toBe(initialSketchGrids.square.blockSize)
    expect(guidesLockedPreference.getSnapshot()).toBe(false)
    expect(localStorage.getItem('futureox.sketch.preview')).toBeNull()
    expect(localStorage.getItem('forma.render.mips')).toBeNull()
    expect(isSketchDatasetEnabled('builtin-names')).toBe(true)
    expect(interfacePreference.getSnapshot()).toMatchObject({
      sketchGuideColor: DEFAULT_SKETCH_GUIDE_COLOR,
      sketchMeasureColor: DEFAULT_SKETCH_MEASURE_COLOR,
      sketchPrototypeColor: DEFAULT_SKETCH_PROTOTYPE_COLOR,
      sketchNewDocumentColorProfile: 'unmanaged',
    })
    setSketchDatasetEnabled('builtin-names', true)
  } finally {
    unbind()
  }
})
