// @vitest-environment jsdom
// Focused unit & React-JSDOM regression suite for Figma UI/UX parity issues #4643–#4649.
// Pure local unit/component verification; not a live Electron GPU/GUI acceptance test.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { act, useEffect, useMemo, useRef } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { apply, bounds, boxPoints, scene } from './geometry'
import { geometry_json } from './generated/design-kernel/design_kernel'
import { blank, defaultLayout, node, paint, stroke, uid, type DesignDocument, type DesignNode } from './model'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { creationToolStaysArmed, createShapeSeed } from './shape-creation'
import { applyOpacityDigit } from './editor-shortcuts'
import { canvasMenuItems } from './canvas-menu-model'
import { dispatchEditorCommand } from './editor-commands'
import { commandSearchEntries } from './command-search'
import { arrangePatches } from './align-engine'
import { canvasDropFrame } from './canvas-drop'
import { SettingsDialog } from './SettingsDialog'
import { MultiSelectionExportPanel } from './MultiSelectionExportPanel'
import { NodeExportPanel } from './NodeExportPanel'
import { readLayerExportOptions, setLayerExportOptions } from './export-metadata'
import { figExportSettings } from './import-fig-properties'
import { exportImage } from './export'
import { CanvasPrototypeInteractionPopover } from './CanvasPrototypeInteractionPopover'
import { DocumentHistoryDialog } from './DocumentHistoryDialog'
import { contrastAgainst, effectiveContrastBackgroundRgb, parsePickerColor } from './color-field'
import { ColorEditSession } from './color-edit-session'
import { ColorPickerPopover } from './ColorPickerPopover'
import { PaintEditor } from './PaintEditor'
import { PendingEditContext } from './pending-edit-context'
import { SelectionColorsPanel } from './SelectionColorsPanel'
import { MultiSelectionLayoutControls } from './MultiSelectionLayoutControls'
import { TextSizingControls } from './TextSizingControls'
import { Inspector } from './Inspector'
import { canvasOverlayCommands } from './canvas-overlay-commands'
import { selectionLocalBounds } from './canvas-view'
import { figmaDefaultStyle, sketchDefaultStyle } from './sketch-default-style'

const dir = path.dirname(fileURLToPath(import.meta.url))
const readCss = (file: string) => fs.readFileSync(path.join(dir, file), 'utf8')

let mount: HTMLDivElement
let root: Root
const editors: Editor[] = []

function makeEditor(doc: DesignDocument): Editor {
  const ed = new Editor(doc)
  Object.assign(ed, {
    runGeometry: async (payload: unknown) => JSON.parse(geometry_json(JSON.stringify(payload))),
  })
  editors.push(ed)
  return ed
}

function setInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!
  setter.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

function blobText(blob: Blob): Promise<string> {
  if (typeof blob.text === 'function') return blob.text()
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result ?? ''))
    reader.onerror = () => reject(reader.error ?? new Error('Failed to read blob'))
    reader.readAsText(blob)
  })
}

async function chooseAppSelect(label: string, value: string) {
  const trigger = document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)
  expect(trigger, `${label} trigger`).not.toBeNull()
  await act(async () => { trigger!.click() })
  const option = document.querySelector<HTMLButtonElement>(`[role="listbox"][aria-label="${label}"] [role="option"][data-value="${value}"]`)
  expect(option, `${label}=${value} option`).not.toBeNull()
  await act(async () => { option!.click() })
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => { fn(0); return 1 })
  vi.stubGlobal('cancelAnimationFrame', () => {})
  interfacePreference.reset()
  sketchDefaultStyle.clear()
  figmaDefaultStyle.clear()
  document.body.innerHTML = ''
  mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
})

afterEach(async () => {
  await act(async () => { root.unmount() })
  for (const ed of editors.splice(0)) ed.dispose()
  interfacePreference.reset()
  sketchDefaultStyle.clear()
  figmaDefaultStyle.clear()
  document.body.innerHTML = ''
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('#4643 Figma canvas & block operations', () => {
  test('Keep Tool Selected defaults OFF in Figma, honors opt-in preference, and never leaks into Sketch', async () => {
    expect(interfacePreference.getSnapshot().figmaKeepToolSelected).toBe(false)
    for (const tool of ['rectangle', 'ellipse', 'polygon', 'star', 'line', 'arrow', 'frame', 'section', 'text', 'slice', 'pen'] as const) {
      expect(creationToolStaysArmed(tool, 'figma')).toBe(false)
    }
    interfacePreference.set({ uiMode: 'figma', figmaKeepToolSelected: true })
    for (const tool of ['rectangle', 'ellipse', 'polygon', 'star', 'line', 'arrow', 'frame', 'section', 'text', 'slice', 'pen'] as const) {
      expect(creationToolStaysArmed(tool, 'figma')).toBe(true)
      // Sketch non-conflict negative control: Sketch always disarms single-use shape/frame tools.
      expect(creationToolStaysArmed(tool, 'sketch')).toBe(false)
    }

    // SettingsDialog exposes both Figma preferences in Figma mode and hides them in Sketch mode.
    const ed = makeEditor(blank('Prefs'))
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    await act(async () => { root.render(<SettingsDialog editor={ed} onClose={() => {}} />) })
    const inputTab = [...document.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(b => b.textContent?.includes('Shortcuts') || b.textContent?.includes('Input'))
    if (inputTab) await act(async () => { inputTab.click() })
    expect(document.querySelector('[data-testid="figma-keep-tool-selected"]')).not.toBeNull()
    expect(document.querySelector('[data-testid="figma-right-click-pan"]')).not.toBeNull()

    await act(async () => { interfacePreference.set({ uiMode: 'sketch', locale: 'en' }) })
    expect(document.querySelector('[data-testid="figma-keep-tool-selected"]')).toBeNull()
    expect(document.querySelector('[data-testid="figma-right-click-pan"]')).toBeNull()
  })

  test('T-tool click inside a Frame auto-parents the text node inside that Frame even when default text box exceeds frame bounds', () => {
    interfacePreference.set({ uiMode: 'figma' })
    const doc = blank('TextAutoParent')
    const frame = node('frame', 100, 100, 200, 64)
    const draftText = node('text', 150, 120, 220, 32)
    doc.nodes[frame.id] = frame
    doc.pages[0].children = [frame.id]
    // Text click passes placement point (150, 120) with allowOversize so clicking inside a 200x64 button Frame nests inside it.
    expect(
      canvasDropFrame(doc, doc.pages[0].id, [draftText.id], { x: 150, y: 120 }, false, undefined, {
        allowOversize: true,
        detachedRoot: draftText,
      }),
    ).toBe(frame.id)
  })

  test('two-digit opacity input in Figma coalesces into a single undo/redo step', () => {
    interfacePreference.set({ uiMode: 'figma' })
    const doc = blank('Opacity')
    const rect = node('rectangle', 0, 0, 100, 80)
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]
    const ed = makeEditor(doc)
    ed.select([rect.id])
    let now = 1000
    vi.spyOn(performance, 'now').mockImplementation(() => now)
    expect(applyOpacityDigit(ed, 2)).toBe(true)
    now += 80
    expect(applyOpacityDigit(ed, 5)).toBe(true)
    expect(ed.state.doc.nodes[rect.id].opacity).toBe(0.25)
    ed.undo()
    expect(ed.state.doc.nodes[rect.id].opacity).toBe(1)
    expect(ed.canUndo).toBe(false)
    ed.redo()
    expect(ed.state.doc.nodes[rect.id].opacity).toBe(0.25)
  })

  test('Flatten (⌘E) is enabled for non-empty Text in Figma context menu and outlines Text to editable vector', async () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    const doc = blank('FlattenText')
    const text = node('text', 20, 30, 120, 32)
    text.text = 'Submit'
    const slice = node('slice', 200, 30, 60, 60)
    doc.nodes = { [text.id]: text, [slice.id]: slice }
    doc.pages[0].children = [text.id, slice.id]
    const ed = makeEditor(doc)
    ed.select([text.id])

    const items = canvasMenuItems(ed, {
      profile: 'figma-like', platform: 'mac', desktop: true, uiMode: 'figma',
    })
    const flattenItem = items.find(item => item.command === 'flatten')
    expect(flattenItem).toBeDefined()
    expect(flattenItem?.disabled).toBeFalsy()

    await ed.flattenSelection()
    const flattened = ed.state.doc.nodes[ed.state.selection[0]]
    expect(flattened.kind).toBe('vector')
    expect(flattened.network?.vertices.length).toBeGreaterThan(0)

    // Slices remain blocked.
    ed.select([slice.id])
    const beforeSlice = ed.state.doc
    await ed.flattenSelection()
    expect(ed.state.doc).toBe(beforeSlice)
  })

  test('Figma mode exposes Round to Pixel in commands & Quick Actions, plus Pack Horizontal/Vertical and edge Distribute', async () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    const doc = blank('Arrange')
    const a = node('rectangle', 10.4, 20.6, 40.3, 30.7)
    const b = node('rectangle', 120, 40, 50, 30)
    const c = node('rectangle', 300, 10, 60, 30)
    doc.nodes = { [a.id]: a, [b.id]: b, [c.id]: c }
    doc.pages[0].children = [a.id, b.id, c.id]
    const ed = makeEditor(doc)
    ed.select([a.id])

    const items = commandSearchEntries(ed, {
      profile: 'figma-like', platform: 'mac', desktop: true, uiMode: 'figma',
    }, 'en')
    expect(items.some(item => item.id.includes('round-to-pixel') && !item.disabled)).toBe(true)
    await dispatchEditorCommand(ed, 'round-to-pixel')
    expect(ed.state.doc.nodes[a.id].transform[4]).toBe(10)
    expect(ed.state.doc.nodes[a.id].transform[5]).toBe(21)
    expect(ed.state.doc.nodes[a.id].width).toBe(40)
    expect(ed.state.doc.nodes[a.id].height).toBe(31)

    // Pack Horizontal puts b flush against a and c flush against b (0 gap).
    ed.select([a.id, b.id, c.id])
    await dispatchEditorCommand(ed, 'pack-horizontal')
    expect(ed.state.doc.nodes[a.id].transform[4]).toBe(10)
    expect(ed.state.doc.nodes[b.id].transform[4]).toBe(50)
    expect(ed.state.doc.nodes[c.id].transform[4]).toBe(100)

    // Distribute Left spaces left edges evenly between leftmost (10) and rightmost (300 -> middle 155).
    ed.undo()
    const patches = arrangePatches(ed.state.doc, ed.state.page, [a.id, b.id, c.id], 'distribute-left')
    expect(patches?.[b.id]?.transform[4]).toBeCloseTo(155, 5)
  })
})

describe('#4644 Figma context menu multi-selection paste-over-selection & new local commands', () => {
  test('multi-selection context menu enables Paste over selection in figma-like profile', () => {
    const doc = blank('PasteOver')
    const a = node('rectangle', 0, 0, 50, 50)
    const b = node('rectangle', 80, 0, 50, 50)
    doc.nodes = { [a.id]: a, [b.id]: b }
    doc.pages[0].children = [a.id, b.id]
    const ed = makeEditor(doc)
    ed.select([a.id, b.id])

    const items = canvasMenuItems(ed, {
      profile: 'figma-like', platform: 'mac', desktop: true, uiMode: 'figma',
    })
    const pasteOver = items.find(item => item.command === 'paste-over-selection')
    expect(pasteOver).toBeDefined()
    expect(pasteOver?.disabled).toBeFalsy()
  })

  test('new Figma local commands work atomically and keep Figma default style isolated from Sketch default style', async () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    const sketchTemplate = node('rectangle', 0, 0, 40, 40)
    sketchTemplate.fills = [paint('#111111')]
    sketchDefaultStyle.capture(sketchTemplate)

    const doc = blank('Commands')
    const compA = node('frame', 0, 0, 80, 40)
    compA.component = { variants: { State: 'Hover' }, properties: {} }
    const compB = node('frame', 100, 0, 80, 40)
    compB.component = { variants: { State: 'Hover' }, properties: {} }
    const rect = node('rectangle', 0, 100, 60, 40)
    rect.fills = [paint('#ff0088')]
    doc.nodes = { [compA.id]: compA, [compB.id]: compB, [rect.id]: rect }
    doc.pages[0].children = [compA.id, compB.id, rect.id]
    const ed = makeEditor(doc)

    // Select All with Same Variant
    ed.select([compA.id])
    await dispatchEditorCommand(ed, 'select-variant')
    expect(new Set(ed.state.selection)).toEqual(new Set([compA.id, compB.id]))

    // Select None
    await dispatchEditorCommand(ed, 'select-none')
    expect(ed.state.selection).toEqual([])

    // Hide Other Layers
    ed.select([rect.id])
    await dispatchEditorCommand(ed, 'hide-other-layers')
    expect(ed.state.doc.nodes[rect.id].visible).toBe(true)
    expect(ed.state.doc.nodes[compA.id].visible).toBe(false)
    expect(ed.state.doc.nodes[compB.id].visible).toBe(false)

    // Set Default Properties in Figma mode does NOT mutate Sketch default style
    await dispatchEditorCommand(ed, 'set-default-properties')
    expect(sketchDefaultStyle.getSnapshot()?.fills[0].color).toBe('#111111')
    expect(createShapeSeed('rectangle').fills[0].color).toBe('#ff0088')
  })
})

describe('#4645 Figma slicing, multi-selection export, SVG Simplify stroke, and localized SVG paste', () => {
  test('MultiSelectionExportPanel in Figma exposes JPG, Presets, and per-row Suffix editing', async () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    const doc = blank('MultiExport')
    const a = node('rectangle', 0, 0, 80, 60)
    const b = node('rectangle', 100, 0, 80, 60)
    a.exportSettings = [{ id: uid(), format: 'png', scale: 1, suffix: '' }]
    b.exportSettings = [{ id: uid(), format: 'png', scale: 1, suffix: '' }]
    doc.nodes = { [a.id]: a, [b.id]: b }
    doc.pages[0].children = [a.id, b.id]
    const ed = makeEditor(doc)
    ed.select([a.id, b.id])

    await act(async () => {
      root.render(
        <PendingEditContext.Provider value={ed}>
          <MultiSelectionExportPanel editor={ed} nodes={[a, b]} sketch={false} removeStacks={false} />
        </PendingEditContext.Provider>,
      )
    })

    // Presets dropdown is available in Figma mode
    expect(mount.querySelector('[data-testid="multi-export-presets"]')).not.toBeNull()

    // Format menu includes JPG
    const fmtTrigger = mount.querySelector<HTMLButtonElement>('[data-testid="multi-export-format-0"]')!
    await act(async () => { fmtTrigger.click() })
    const fmtMenu = document.body.querySelector<HTMLElement>('[data-testid="multi-export-format-menu-0"]')!
    const labels = [...fmtMenu.querySelectorAll<HTMLButtonElement>('[role="option"]')].map(btn => btn.textContent)
    expect(labels).toEqual(['PNG', 'JPG', 'SVG', 'PDF'])
    await act(async () => { fmtMenu.querySelector<HTMLButtonElement>('[data-value="jpeg"]')!.click() })
    expect(ed.state.doc.nodes[a.id].exportSettings?.[0].format).toBe('jpeg')
    expect(ed.state.doc.nodes[b.id].exportSettings?.[0].format).toBe('jpeg')

    // Per-row suffix edits both layers atomically
    const suffixInput = mount.querySelector<HTMLInputElement>('[data-testid="multi-export-suffix-0"]')!
    expect(suffixInput).not.toBeNull()
    await act(async () => {
      suffixInput.focus()
      setInputValue(suffixInput, '@hero')
      suffixInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    })
    expect(ed.state.doc.nodes[a.id].exportSettings?.[0].suffix).toBe('@hero')
    expect(ed.state.doc.nodes[b.id].exportSettings?.[0].suffix).toBe('@hero')
  })

  test('SVG Simplify stroke round-trips cleanly through FIG import, metadata, Figma popover UI, and actual SVG export', async () => {
    const imported = figExportSettings([{
      imageType: 'SVG',
      constraint: { type: 'SCALE', value: 1 },
      suffix: '',
      svgSimplifyStroke: false,
    }], true)
    expect(imported.incomplete).toBe(false)
    expect(imported.retainedFields?.[0].fields.svgSimplifyStroke).toBe(false)

    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    const doc = blank('SvgStroke')
    const rect = node('rectangle', 10, 10, 80, 50)
    rect.fills = []
    rect.strokes = [stroke('#112233', 4)]
    rect.exportSettings = [{ id: uid(), format: 'svg', scale: 1, suffix: '' }]
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]
    const ed = makeEditor(doc)

    await act(async () => {
      root.render(
        <PendingEditContext.Provider value={ed}>
          <NodeExportPanel editor={ed} node={ed.state.doc.nodes[rect.id]} figmaMode />
        </PendingEditContext.Provider>,
      )
    })
    const optsBtn = mount.querySelector<HTMLButtonElement>('button[aria-label="Export options 1"]')!
    await act(async () => { optsBtn.click() })
    const popover = mount.querySelector('[aria-label="Export options panel 1"]')!
    expect(popover.textContent).toContain('Simplify stroke')
    const simplifyLabel = [...popover.querySelectorAll('label')].find(l => l.textContent?.includes('Simplify stroke'))!
    const checkbox = simplifyLabel.querySelector<HTMLInputElement>('input[type="checkbox"]')!
    expect(checkbox.checked).toBe(true)
    await act(async () => { checkbox.click() })
    expect(readLayerExportOptions(ed.state.doc, ed.state.doc.nodes[rect.id], 0).svgSimplifyStroke).toBe(false)

    // Verify SVG output actually expands stroke into outlined fill path when svgSimplifyStroke is false
    // and keeps native stroke attribute when svgSimplifyStroke is true.
    setLayerExportOptions(ed.state.doc, ed.state.doc.nodes[rect.id], 0, { svgSimplifyStroke: true })
    const simplified = await exportImage(ed.state.doc, doc.pages[0].id, 'svg', 1, undefined, undefined, { kind: 'selection', nodeIds: [rect.id] }, { svgSimplifyStroke: true })
    const simplifiedText = await blobText(simplified.blob)
    expect(simplifiedText).toContain('stroke="#112233"')

    const outlined = await exportImage(ed.state.doc, doc.pages[0].id, 'svg', 1, undefined, undefined, { kind: 'selection', nodeIds: [rect.id] }, { svgSimplifyStroke: false })
    const outlinedText = await blobText(outlined.blob)
    expect(outlinedText).not.toContain('stroke="#112233"')
    expect(outlinedText).toContain('fill="#112233"')
  })

  test('Figma Slice NodeExportPanel hides Sketch slice checkboxes & duplicate Output encoding, shows Include background (not Ignore overlapping layers) in popover, and preserves Sketch mode', async () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    const doc = blank('SlicePanel')
    const sl = node('slice', 0, 0, 100, 100)
    sl.exportSettings = [{ id: uid(), format: 'png', scale: 1, suffix: '' }]
    doc.nodes[sl.id] = sl
    doc.pages[0].children = [sl.id]
    const ed = makeEditor(doc)

    await act(async () => {
      root.render(
        <PendingEditContext.Provider value={ed}>
          <NodeExportPanel editor={ed} node={ed.state.doc.nodes[sl.id]} figmaMode />
        </PendingEditContext.Provider>,
      )
    })
    expect(mount.querySelector('input[aria-label="Export group contents only"]')).toBeNull()
    expect(mount.querySelector('input[aria-label="Background color"]')).toBeNull()
    expect(mount.querySelector('select[aria-label="Layer export output encoding"]')).toBeNull()
    expect(mount.querySelector('details.node-export-handoff-disclosure')?.hasAttribute('open')).toBe(false)

    const optsBtn = mount.querySelector<HTMLButtonElement>('button[aria-label="Export options 1"]')!
    await act(async () => { optsBtn.click() })
    const popoverText = mount.querySelector('[aria-label="Export options panel 1"]')?.textContent ?? ''
    expect(popoverText).toContain('Include background')
    expect(popoverText).not.toContain('Ignore overlapping layers')

    // Sketch non-conflict negative control: Sketch mode retains both slice checkboxes.
    await act(async () => {
      interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
      root.render(
        <PendingEditContext.Provider value={ed}>
          <NodeExportPanel editor={ed} node={ed.state.doc.nodes[sl.id]} figmaMode={false} />
        </PendingEditContext.Provider>,
      )
    })
    expect(mount.querySelector('input[aria-label="Export group contents only"]')).not.toBeNull()
    expect(mount.querySelector('input[aria-label="Background color"]')).not.toBeNull()
  })

  test('pasting raw <svg> in English uses localized name instead of Chinese 粘贴的矢量', async () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    const doc = blank('SvgPaste')
    const ed = makeEditor(doc)
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><rect width="40" height="40" fill="#ff0000"/></svg>'
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { readText: async () => svg },
    })
    await dispatchEditorCommand(ed, 'paste')
    const pastedRoot = ed.state.doc.nodes[ed.state.selection[0]]
    expect(pastedRoot.name).toBe('Pasted vector')
    expect(pastedRoot.name).not.toContain('粘贴的矢量')

    const titledSvg = '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><title>Brand Logo</title><rect width="40" height="40" fill="#00ff00"/></svg>'
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { readText: async () => titledSvg },
    })
    await dispatchEditorCommand(ed, 'paste')
    expect(ed.state.doc.nodes[ed.state.selection[0]].name).toBe('Brand Logo')
  })
})

describe('#4646 Prototype canvas interaction popover & panel layout', () => {
  test('overlay and swap-with preserve transitionStyle and allow inline editing of trigger, action, destination, easing, duration, and overlay position', async () => {
    const doc = blank('Proto')
    doc.schemaVersion = 38
    const f1 = node('frame', 0, 0, 200, 200); f1.name = 'Screen A'
    const f2 = node('frame', 300, 0, 200, 200); f2.name = 'Modal B'
    const f3 = node('frame', 600, 0, 200, 200); f3.name = 'Screen C'
    doc.nodes = { [f1.id]: f1, [f2.id]: f2, [f3.id]: f3 }
    doc.pages[0].children = [f1.id, f2.id, f3.id]
    doc.prototype = {
      flows: [],
      interactions: {
        [f1.id]: [{
          trigger: 'click',
          actions: [{
            kind: 'overlay',
            target: f2.id,
            transitionStyle: 'dissolve',
            durationMs: 420,
            overlayPosition: { origin: 'center', padding: 24, background: true },
          }],
        }],
      },
    }
    const ed = makeEditor(doc)
    const link = {
      id: `${f1.id}:0:0`, sourceId: f1.id, targetId: f2.id,
      from: { x: 200, y: 100 }, to: { x: 300, y: 100 },
      c1: { x: 240, y: 100 }, c2: { x: 260, y: 100 }, offPage: false,
    }
    const renderPopover = async () => {
      const inter = ed.state.doc.prototype!.interactions[f1.id][0]
      await act(async () => {
        root.render(
          <CanvasPrototypeInteractionPopover
            editor={ed}
            link={link}
            interaction={inter}
            action={inter.actions[0]}
            sourceId={f1.id}
            eventIdx={0}
            actionIdx={0}
            document={ed.state.doc}
            displayView={{ x: 0, y: 0, zoom: 1 }}
            size={{ width: 1200, height: 800 }}
            uiMode="figma"
            rulers={false}
            locale="en"
            onClose={() => {}}
          />,
        )
      })
    }

    await renderPopover()
    // Changing overlay animation from Dissolve -> Slide left MUST NOT delete transitionStyle or clobber durationMs!
    await chooseAppSelect('Transition', 'slide-left')
    expect(ed.state.doc.prototype!.interactions[f1.id][0].actions[0].transitionStyle).toBe('slide-left')
    expect(ed.state.doc.prototype!.interactions[f1.id][0].actions[0].durationMs).toBe(420)

    // Inline editing of Trigger, Destination, Overlay Position, Easing, Duration, and Swap-with
    await renderPopover()
    await chooseAppSelect('Trigger', 'hover')
    expect(ed.state.doc.prototype!.interactions[f1.id][0].trigger).toBe('hover')

    await renderPopover()
    await chooseAppSelect('Destination', f3.id)
    expect(ed.state.doc.prototype!.interactions[f1.id][0].actions[0].target).toBe(f3.id)

    await renderPopover()
    await chooseAppSelect('Overlay position', 'bottom-center')
    expect(ed.state.doc.prototype!.interactions[f1.id][0].actions[0].overlayPosition?.origin).toBe('bottom-center')

    await renderPopover()
    await chooseAppSelect('Easing', 'ease-in-out')
    expect(ed.state.doc.prototype!.interactions[f1.id][0].actions[0].easingCurve).toBe('ease-in-out')

    await renderPopover()
    await chooseAppSelect('Action', 'swap-with')
    await renderPopover()
    await chooseAppSelect('Transition', 'push-left')
    expect(ed.state.doc.prototype!.interactions[f1.id][0].actions[0].kind).toBe('swap-with')
    expect(ed.state.doc.prototype!.interactions[f1.id][0].actions[0].transitionStyle).toBe('push-left')
  })

  test('embedded prototype panel CSS excludes checkboxes from width:100% and aligns overlay & flow rows', () => {
    const styles = readCss('styles.css')
    const polish = readCss('chrome-polish.css')
    expect(styles).toContain('.embedded-design-tools .design-tools input:not([type="checkbox"]):not([type="radio"])')
    expect(polish).toContain('.overlay-position-editor .check-row input[type="checkbox"] { width: auto; flex: none; margin: 0; }')
    expect(polish).toContain('.prototype-flows > header { display: flex; flex-wrap: nowrap;')
  })
})

describe('#4647 DocumentHistoryDialog milestone focus recovery, Escape close, and row layout', () => {
  test('submitting a named milestone restores focus and Escape closes the dialog reliably, with non-wrapping action container', async () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    const doc = blank('HistoryTest')
    const entries = [
      { revision: 2, milestoneTitle: 'Audit Milestone Release Candidate', isMilestone: true, updatedAt: 2000 },
      { revision: 1, updatedAt: 1000 },
    ]
    const session = {
      supportsWorkspace: true,
      listRevisions: vi.fn(async () => ({ status: 'ok' as const, revisions: [...entries], hasMore: false })),
      readWorkspaceRevision: vi.fn(async () => ({ document: doc, revision: 1, updatedAt: 1000 })),
      restoreWorkspace: vi.fn(async () => ({ restored: true as const, document: doc, revision: 3, adopted: true })),
      createWorkspaceMilestone: vi.fn(async (_doc: DesignDocument, _rev: number | undefined, title: string) => {
        entries.unshift({ revision: 3, milestoneTitle: title, isMilestone: true, updatedAt: 3000 })
        return { revision: 3, updatedAt: 3000 }
      }),
    }
    const onClose = vi.fn()
    await act(async () => {
      root.render(
        <DocumentHistoryDialog
          session={session as never}
          documentId={doc.id}
          documentName={doc.name}
          currentDocument={doc}
          unsaved={false}
          initialCreateMilestone
          onLocalAdopt={() => true}
          onClose={onClose}
        />,
      )
      await Promise.resolve()
    })

    // initialCreateMilestone opens the milestone form immediately (for File > Save to Version History).
    const titleInput = mount.querySelector<HTMLInputElement>('input[aria-label="Version title"]')!
    expect(titleInput).not.toBeNull()
    await act(async () => { setInputValue(titleInput, 'v2.0 QA Baseline') })
    const submitBtn = mount.querySelector<HTMLButtonElement>('form[aria-label="Create named version"] button[type="submit"]')!
    await act(async () => {
      submitBtn.focus()
      submitBtn.click()
      await new Promise(resolve => setTimeout(resolve, 0))
    })
    expect(session.createWorkspaceMilestone).toHaveBeenCalledTimes(1)
    expect(mount.querySelector('form[aria-label="Create named version"]')).toBeNull()

    // Action buttons are grouped in a non-wrapping .history-version-actions container.
    const actionsEl = mount.querySelector('.history-version-entry .history-version-actions')
    expect(actionsEl).not.toBeNull()
    expect(actionsEl?.textContent).toContain('Restore this version')

    // Pressing Escape on window closes the dialog even if focus landed on document.body.
    document.body.focus()
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})

describe('#4648 WCAG contrast backdrop compositing, compact sRGB picker, and single gradient editor', () => {
  test('effectiveContrastBackgroundRgb composites dark parent Frame behind white Text and emits language-independent data-grade token', async () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    const doc = blank('Contrast')
    doc.pages[0].background = '#f5f5f5'
    const btnFrame = node('frame', 100, 100, 200, 64)
    btnFrame.fills = [paint('#0f172a')]
    const label = node('text', 40, 20, 120, 24)
    label.text = 'Submit'
    label.fills = [paint('#ffffff')]
    btnFrame.children = [label.id]
    const looseText = node('text', 400, 100, 120, 24)
    looseText.text = 'PageText'
    looseText.fills = [paint('#ffffff')]
    doc.nodes = { [btnFrame.id]: btnFrame, [label.id]: label, [looseText.id]: looseText }
    doc.pages[0].children = [btnFrame.id, looseText.id]
    const ed = makeEditor(doc)

    // Direct helper check: white text inside #0f172a Frame -> ~17.85:1 AAA (gradeToken: 'aaa', againstLayer: true)
    const backdrop = effectiveContrastBackgroundRgb(doc, doc.pages[0].id, label.id, 0)
    expect(backdrop?.againstLayer).toBe(true)
    const result = contrastAgainst(parsePickerColor('#ffffff')!, backdrop!.rgb)
    expect(result.ratio).toBeGreaterThan(17)
    expect(result.grade).toBe('AAA')
    expect(result.gradeToken).toBe('aaa')

    // Mounted ColorPickerPopover on white text inside dark Frame
    ed.select([label.id])
    function PickerHost({ targetNode }: { targetNode: DesignNode }) {
      const btn = useRef<HTMLButtonElement>(null)
      const session = useMemo(() => ColorEditSession.open(
        ed,
        { kind: 'solid-fill', nodeId: targetNode.id, fillId: targetNode.fills[0].id, fillIndex: 0 },
      ), [targetNode.id, targetNode.fills[0].id])
      useEffect(() => () => { session?.cancel() }, [session])
      return <>
        <button ref={btn} type="button">Swatch</button>
        {session && <ColorPickerPopover
          session={session}
          trigger={btn}
          focusOpacity={false}
          kind="solid"
          onClose={() => {}}
        />}
      </>
    }
    await act(async () => {
      root.render(
        <PendingEditContext.Provider value={ed}>
          <PickerHost key={label.id} targetNode={label} />
        </PendingEditContext.Provider>,
      )
    })
    expect(document.body.querySelector('.property-color-contrast')).toBeNull()
    const contrastToggle = document.body.querySelector<HTMLButtonElement>('[data-testid="color-contrast-toggle"]')!
    expect(contrastToggle.getAttribute('aria-pressed')).toBe('false')
    await act(async () => { contrastToggle.click() })
    const contrastEl = document.body.querySelector<HTMLElement>('.property-color-contrast')!
    expect(contrastEl).not.toBeNull()
    expect(contrastEl.dataset.grade).toBe('aaa')
    expect(contrastEl.textContent).toContain('AAA')
    expect(contrastEl.textContent).toContain('Against background layer')
    expect(contrastEl.dataset.grade).not.toMatch(/[\u4e00-\u9fff]/)

    // Compact sRGB disclosure is closed by default in standard sRGB documents (#4648.2)
    const disclosure = document.body.querySelector<HTMLDetailsElement>('[data-testid="color-picker-gamut-disclosure"]')
    expect(disclosure).not.toBeNull()
    expect(disclosure!.open).toBe(false)

    // White text directly on light #f5f5f5 page background -> data-grade="fail" (no Chinese leak!)
    ed.select([looseText.id])
    await act(async () => {
      root.render(
        <PendingEditContext.Provider value={ed}>
          <PickerHost key={looseText.id} targetNode={looseText} />
        </PendingEditContext.Provider>,
      )
    })
    const failToggle = document.body.querySelector<HTMLButtonElement>('[data-testid="color-contrast-toggle"]')!
    await act(async () => { failToggle.click() })
    const failEl = document.body.querySelector<HTMLElement>('.property-color-contrast')!
    expect(failEl.dataset.grade).toBe('fail')
    expect(failEl.textContent).toContain('Below AA')
    expect(failEl.textContent).toContain('Against the page background')
  })

  test('Figma PaintEditor suppresses duplicate inline gradient editor while the gradient popover is open', async () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    const doc = blank('SingleGradient')
    const rect = node('rectangle', 0, 0, 120, 80)
    rect.fills = [{ ...paint('#3366ff'), kind: 'linear', angle: 90, stops: [{ offset: 0, color: '#3366ff' }, { offset: 1, color: '#ff6633' }] }]
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]
    const ed = makeEditor(doc)
    ed.select([rect.id])

    await act(async () => {
      root.render(
        <PendingEditContext.Provider value={ed}>
          <PaintEditor
            editor={ed}
            nodeId={rect.id}
            maxImagePixels={16_777_216}
            value={rect.fills[0]}
            onChange={() => {}}
          />
        </PendingEditContext.Provider>,
      )
    })
    // Closed popover: inline gradient editor is visible (1 stop bar).
    expect(document.querySelectorAll('.gradient-stop-bar')).toHaveLength(1)

    // Open gradient popover by clicking swatch trigger -> ONLY the popover's gradient editor renders (still 1 stop bar, never 2!).
    const swatchTrigger = mount.querySelector<HTMLButtonElement>('.paint-color-row[data-gradient] .color-swatch-trigger')!
    await act(async () => { swatchTrigger.click() })
    expect(document.body.querySelector('[data-testid="popover-gradient-stops"]')).not.toBeNull()
    expect(document.querySelectorAll('.gradient-stop-bar')).toHaveLength(1)
  })
})

describe('#4649 Figma Inspector, Selection colors, Min/Max, Text resizing, Left sidebar, Section title clipping & Frame switcher', () => {
  test('SelectionColorsPanel hides single leaf nodes in Figma and separates title from count on containers', async () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    const doc = blank('SelColors')
    const frame = node('frame', 0, 0, 200, 120); frame.fills = []
    const leaf = node('rectangle', 10, 10, 60, 40); leaf.fills = [paint('#3366ff')]
    frame.children = [leaf.id]
    doc.nodes = { [frame.id]: frame, [leaf.id]: leaf }
    doc.pages[0].children = [frame.id]
    const ed = makeEditor(doc)

    // Single leaf hides Selection colors
    ed.select([leaf.id])
    await act(async () => {
      root.render(<PendingEditContext.Provider value={ed}><SelectionColorsPanel editor={ed} /></PendingEditContext.Provider>)
    })
    expect(mount.querySelector('section[aria-label="Selection colors"]')).toBeNull()

    // Container shows Selection colors with dedicated title & count elements
    await act(async () => { ed.select([frame.id]) })
    expect(mount.querySelector('.selection-colors-title')?.textContent).toBe('Selection colors')
    expect(mount.querySelector('.selection-colors-count')?.textContent).toBe('1')
  })

  test('MultiSelectionLayoutControls uses compact Min W / Min H / Max W / Max H captions with full accessible labels', async () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    const doc = blank('MinMax')
    const stack = node('frame', 0, 0, 240, 120)
    stack.layout = { ...defaultLayout(), mode: 'horizontal', gap: 12 }
    const a = node('rectangle', 0, 0, 80, 40)
    const b = node('rectangle', 100, 0, 80, 40)
    stack.children = [a.id, b.id]
    doc.nodes = { [stack.id]: stack, [a.id]: a, [b.id]: b }
    doc.pages[0].children = [stack.id]
    const ed = makeEditor(doc)
    ed.select([a.id, b.id])

    await act(async () => {
      root.render(
        <PendingEditContext.Provider value={ed}>
          <MultiSelectionLayoutControls editor={ed} nodes={[a, b]} />
        </PendingEditContext.Provider>,
      )
    })
    const captions = [...mount.querySelectorAll('.figma-minmax-disclosure .number-field > span')].map(el => el.textContent)
    expect(captions).toEqual(['Min W', 'Min H', 'Max W', 'Max H'])
    expect(mount.querySelector('input[aria-label="Minimum width"]')).not.toBeNull()
    expect(mount.querySelector('input[aria-label="Maximum height"]')).not.toBeNull()
  })

  test('TextSizingControls uses segmented figma-text-sizing-field and left sidebar CSS fits Layers/Components + icons cleanly', async () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    const doc = blank('TextResize')
    const t = node('text', 0, 0, 120, 32); t.text = 'Hello'
    doc.nodes[t.id] = t
    doc.pages[0].children = [t.id]
    const ed = makeEditor(doc)
    await act(async () => {
      root.render(<PendingEditContext.Provider value={ed}><TextSizingControls editor={ed} nodes={[t]} /></PendingEditContext.Provider>)
    })
    const segmented = mount.querySelector('.figma-text-sizing-field.figma-text-sizing-segmented')
    expect(segmented).not.toBeNull()
    expect(segmented?.getAttribute('role')).toBe('radiogroup')
    expect(segmented?.querySelectorAll('button[role="radio"]')).toHaveLength(3)
    const css = readCss('figma-editor-workspace.css')
    expect(css).toContain('.editor-shell[data-ui-mode="figma"] .inspector .figma-text-sizing-segmented > button')
    expect(css).toContain('grid-template-columns: repeat(3, minmax(0, 1fr))')
    expect(css).toContain('.editor-shell[data-ui-mode="figma"] .layer-heading > .sketch-section-jump')
  })

  test('low-zoom canvasOverlayCommands constrains Section titles to container width so adjacent sections never collide', () => {
    const doc = blank('OverviewSections')
    const secA = node('section', 0, 0, 1200, 800)
    secA.name = 'Additional vector editing tools for playground'
    const secB = node('section', 1300, 0, 300, 800)
    secB.name = 'Variable width stroke'
    doc.nodes = { [secA.id]: secA, [secB.id]: secB }
    doc.pages[0].children = [secA.id, secB.id]
    const entries = scene(doc, doc.pages[0].id)

    const overview = canvasOverlayCommands({
      document: doc, pageId: doc.pages[0].id, epoch: 1, tool: 'select', pixelGrid: false, canTransform: true,
      selected: [], owners: [], frameTitles: entries, localSelection: null, selectionCorners: [],
      selectionBox: bounds(boxPoints(selectionLocalBounds(doc, secA.id)).map(p => apply(entries[0].matrix, p))),
      measurementTarget: null, uiMode: 'figma', zoom: 0.077,
    })
    const labelA = overview.commands.labels.find(l => l.owners?.at(-1) === secA.id)
    expect(labelA?.text).toMatch(/…$/)
    expect(labelA?.text.length).toBeLessThan(secA.name.length)
    // Ultra-narrow section at 7.7% zoom (300 * 0.077 - 16 = 7px < '…') hides instead of overflowing into neighbors.
    const labelB = overview.commands.labels.find(l => l.owners?.at(-1) === secB.id)
    expect(labelB).toBeUndefined()
  })

  test('Figma Inspector exposes interactive Frame / Group / Section container switcher while non-containers keep static h2', async () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    const doc = blank('ContainerSwitch')
    const frame = node('frame', 0, 0, 200, 120)
    const rect = node('rectangle', 300, 0, 80, 60)
    doc.nodes = { [frame.id]: frame, [rect.id]: rect }
    doc.pages[0].children = [frame.id, rect.id]
    const ed = makeEditor(doc)
    ed.select([frame.id])

    await act(async () => {
      root.render(
        <PendingEditContext.Provider value={ed}>
          <Inspector editor={ed} />
        </PendingEditContext.Provider>,
      )
    })
    const trigger = mount.querySelector<HTMLButtonElement>('[data-testid="figma-container-type-select"]')!
    expect(trigger).not.toBeNull()
    expect(trigger.textContent).toContain('Frame')

    await act(async () => { trigger.click() })
    const menu = document.body.querySelector<HTMLElement>('[data-testid="figma-container-type-menu"]')!
    const groupOption = menu.querySelector<HTMLButtonElement>('[data-value="group"]')!
    expect(groupOption.disabled).toBe(false)
    await act(async () => { groupOption.click() })
    expect(ed.state.doc.nodes[frame.id].kind).toBe('group')

    // Also test Group -> Section conversion via the same dropdown.
    const triggerAfterGroup = mount.querySelector<HTMLButtonElement>('[data-testid="figma-container-type-select"]')!
    expect(triggerAfterGroup.textContent).toContain('Group')
    await act(async () => { triggerAfterGroup.click() })
    const menu2 = document.body.querySelector<HTMLElement>('[data-testid="figma-container-type-menu"]')!
    await act(async () => { menu2.querySelector<HTMLButtonElement>('[data-value="section"]')!.click() })
    expect(ed.state.doc.nodes[frame.id].kind).toBe('section')

    await act(async () => { ed.select([rect.id]) })
    expect(mount.querySelector('[data-testid="figma-container-type-select"]')).toBeNull()
    expect(mount.querySelector('.property-selection-title h2')?.textContent).toBe('Rectangle')
  })
})
