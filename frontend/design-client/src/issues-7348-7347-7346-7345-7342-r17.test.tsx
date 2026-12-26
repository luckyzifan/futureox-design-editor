// Regression suite for Round-16/17 P1 issues #7348, #7347, #7346, #7345, #7342.
// Real Rust WASM validation/export/Editor + jsdom SketchWindowTools; no Electron/GPU claims.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { unzlibSync } from 'fflate'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { SketchWindowTools } from './SketchWindowTools'
import { interfacePreference } from './interface-preference'
import { SKETCH_TOOLBAR_PREFS_KEY, loadSketchToolbarPrefs } from './sketch-toolbar-prefs'
import {
  emptySystem,
  validateCollectionInheritance,
  variableValue,
} from './design-system'
import {
  exportVariableModeTokens,
  importVariableModeTokens,
  readDtcgTokenMetadata,
} from './variable-tokens'
import { resourceLimits } from './resource-budget'
import { defaultColorSettings } from './color'
import { collectExportablePdfFrames, exportFramesToPdfBook, exportFramesToPdfFiles } from './export-frames-pdf'
import { exportImage, sliceExportTarget, svgSource } from './export'
import { setSliceIncludedLayerIds, setSliceLayerMode } from './export-metadata'
import { initializePicking } from './kernel/picking'
import { blank, defaultLayout, defaultSizing, effect, node, paint, stroke, uid, validateDocument, type DesignDocument } from './model'
import { initialPrototype, normalizedOverrideInteractions, prototypeEvent } from './prototype'
import { insertInstance, stampKeys } from './components'
import { installDom, installTestGlobals } from './test-dom'

const DOM_GLOBALS = [
  'window', 'document', 'navigator', 'HTMLElement', 'HTMLButtonElement', 'HTMLInputElement',
  'HTMLTextAreaElement', 'Element', 'Node', 'Event', 'MouseEvent', 'KeyboardEvent',
  'FocusEvent', 'PointerEvent', 'localStorage', 'getComputedStyle', 'SVGElement', 'DOMRect',
] as const

let dom: ReturnType<typeof installDom> | null = null
let root: Root | null = null
let host: HTMLDivElement | null = null
const editors: Editor[] = []

function makeEditor(doc = blank('R17 Regression')) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

/** Extract all FlateDecode streams from a PDF byte buffer as Latin-1 text. */
function extractPdfContentStreams(pdfBytes: Uint8Array): string {
  const raw = new TextDecoder('latin1').decode(pdfBytes)
  const parts: string[] = []
  let cursor = 0
  while (cursor < pdfBytes.length) {
    const startIdx = raw.indexOf('stream', cursor)
    if (startIdx < 0) break
    let dataStart = startIdx + 6
    if (pdfBytes[dataStart] === 0x0d && pdfBytes[dataStart + 1] === 0x0a) dataStart += 2
    else if (pdfBytes[dataStart] === 0x0a) dataStart += 1
    else {
      cursor = dataStart
      continue
    }
    const endIdx = raw.indexOf('endstream', dataStart)
    if (endIdx < 0) break
    let dataEnd = endIdx
    while (dataEnd > dataStart && (pdfBytes[dataEnd - 1] === 0x0a || pdfBytes[dataEnd - 1] === 0x0d)) {
      dataEnd -= 1
    }
    const slice = pdfBytes.subarray(dataStart, dataEnd)
    try {
      parts.push(new TextDecoder('latin1').decode(unzlibSync(slice)))
    } catch {
      parts.push(new TextDecoder('latin1').decode(slice))
    }
    cursor = endIdx + 9
  }
  return parts.join('\n')
}

beforeEach(async () => {
  await initializePicking()
  dom = installDom(DOM_GLOBALS)
  installTestGlobals({
    IS_REACT_ACT_ENVIRONMENT: true,
    ResizeObserver: class { observe() {} disconnect() {} unobserve() {} },
    requestAnimationFrame: (cb: FrameRequestCallback) => { cb(0); return 1 },
    cancelAnimationFrame: () => {},
  })
  Object.assign(dom.window.HTMLElement.prototype, { attachEvent() {}, detachEvent() {}, scrollTo() {} })
  localStorage.clear()
  interfacePreference.reset()
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  if (root) {
    await act(async () => root?.unmount())
    root = null
  }
  host?.remove()
  host = null
  editors.splice(0).forEach(editor => editor.dispose())
  interfacePreference.reset()
  localStorage.clear()
  dom?.window.close()
  dom = null
  vi.restoreAllMocks()
})

describe('#7348 SketchWindowTools custom toolbar contextual replace buttons, compact width, and Esc modal guard', () => {
  function mountToolbar(editor: Editor, onReplaceTemplate = vi.fn()) {
    const noop = () => {}
    return act(async () => {
      root?.render(
        <SketchWindowTools
          editor={editor}
          disabled={false}
          onPresets={noop}
          onReplaceTemplate={onReplaceTemplate}
          onImages={noop}
          onSystems={noop}
          onShapeBuilder={noop}
          onSection={noop}
          onEditText={noop}
        />,
      )
    })
  }

  async function openCustomizePopover() {
    const toolbar = document.querySelector<HTMLElement>('.sketch-window-tools')
    expect(toolbar).not.toBeNull()
    await act(async () => {
      toolbar?.dispatchEvent(
        new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 80, clientY: 24 }),
      )
    })
    await act(async () => {
      document.querySelector<HTMLButtonElement>('[data-menu-command="customize-toolbar"]')?.click()
    })
    return document.querySelector<HTMLElement>('[data-testid="sketch-customize-toolbar-popover"]')
  }

  test('retains Replace Frame/Graphic Template and Replace Layer/Text Style buttons in custom order and keeps strip compact without flexible space', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const doc = blank('Issue 7348 Toolbar')
    doc.schemaVersion = 23
    const cardFrame = node('frame', 0, 0, 200, 160)
    cardFrame.name = 'Card Frame'
    const graphicFrame = node('frame', 240, 0, 120, 120)
    graphicFrame.name = 'Badge Graphic'
    graphicFrame.graphic = true
    const blueRect = node('rectangle', 10, 10, 80, 60)
    blueRect.name = 'Blue Rect'
    blueRect.fills = [paint('#0044ff')]
    const labelText = node('text', 10, 90, 120, 24)
    labelText.name = 'Headline'
    labelText.text = 'Hello'
    cardFrame.children = [blueRect.id, labelText.id]
    doc.nodes = {
      [cardFrame.id]: cardFrame,
      [graphicFrame.id]: graphicFrame,
      [blueRect.id]: blueRect,
      [labelText.id]: labelText,
    }
    doc.pages[0].children = [cardFrame.id, graphicFrame.id]
    const system = (doc.designSystem = emptySystem())
    system.styles.paintA = { name: 'Blue Surface', kind: 'paint', value: [paint('#0044ff')] }
    system.styles.textA = { name: 'Body', kind: 'text', value: labelText.textStyle ?? {} }

    const editor = makeEditor(doc)
    const onReplaceTemplate = vi.fn()
    editor.select([cardFrame.id])
    await mountToolbar(editor, onReplaceTemplate)

    // Default toolbar shows Replace Frame Template…
    expect(document.querySelector('button[aria-label="Replace Frame Template…"]')).not.toBeNull()

    // Customize toolbar: reorder an item + add fixed Space (no Flexible Space)
    const popover = await openCustomizePopover()
    expect(popover).not.toBeNull()
    await act(async () => {
      popover?.querySelector<HTMLButtonElement>('[data-toolbar-move-down="frame"]')?.click()
    })
    await act(async () => {
      popover?.querySelector<HTMLButtonElement>('[data-testid="sketch-toolbar-add-space"]')?.click()
    })

    const strip = () => document.querySelector<HTMLElement>('[data-sketch-toolbar-custom-order="true"]')
    expect(strip()).not.toBeNull()
    // Without flexible space, the strip stays compact (flex: 0 1 auto) instead of stretching ~750px.
    expect(strip()?.dataset.hasFlexibleSpace).toBe('false')
    expect(strip()?.style.flex).toBe('0 1 auto')

    // Replace Frame Template… remains present and functional even if 'view' item is hidden!
    await act(async () => {
      popover?.querySelector<HTMLInputElement>('[data-toolbar-item-toggle="view"]')?.click()
    })
    const replaceFrameBtn = document.querySelector<HTMLButtonElement>('button[aria-label="Replace Frame Template…"]')
    expect(replaceFrameBtn).not.toBeNull()
    expect(replaceFrameBtn?.closest('[hidden]')).toBeNull()
    await act(async () => { replaceFrameBtn?.click() })
    expect(onReplaceTemplate).toHaveBeenCalledTimes(1)

    // Graphic frame -> Replace Graphic Template…
    await act(async () => { editor.select([graphicFrame.id]) })
    expect(document.querySelector('button[aria-label="Replace Graphic Template…"]')).not.toBeNull()

    // Rectangle -> Replace Layer Style…
    await act(async () => { editor.select([blueRect.id]) })
    const replaceLayerBtn = document.querySelector<HTMLButtonElement>('button[aria-label="Replace Layer Style…"]')
    expect(replaceLayerBtn).not.toBeNull()
    expect(replaceLayerBtn?.disabled).toBe(false)

    // Text -> Replace Text Style…
    await act(async () => { editor.select([labelText.id]) })
    const replaceTextBtn = document.querySelector<HTMLButtonElement>('button[aria-label="Replace Text Style…"]')
    expect(replaceTextBtn).not.toBeNull()
    expect(replaceTextBtn?.disabled).toBe(false)

    // Adding Flexible Space allows the custom strip to grow so flexible spacers expand.
    await act(async () => {
      popover?.querySelector<HTMLButtonElement>('[data-testid="sketch-toolbar-add-flexible-space"]')?.click()
    })
    expect(strip()?.dataset.hasFlexibleSpace).toBe('true')
    expect(strip()?.style.flex).toBe('')
    expect(loadSketchToolbarPrefs().order).toContain('flexible-space:1')
    expect(localStorage.getItem(SKETCH_TOOLBAR_PREFS_KEY)).toBeTruthy()

    // Toggling off the Edit group hides contextual replace just like default order.
    await act(async () => {
      popover?.querySelector<HTMLInputElement>('[data-toolbar-group-toggle="edit"]')?.click()
    })
    expect(document.querySelector('button[aria-label="Replace Text Style…"]')).toBeNull()
  })

  test('customize popover capture-phase Esc yields to active aria-modal="true" dialogs and closes when none is open', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const editor = makeEditor(blank('Issue 7348 Esc'))
    await mountToolbar(editor)

    const popover = await openCustomizePopover()
    expect(popover).not.toBeNull()

    const modal = document.createElement('div')
    modal.setAttribute('role', 'dialog')
    modal.setAttribute('aria-modal', 'true')
    document.body.append(modal)

    let modalReceivedEsc = false
    let modalDefaultPrevented = true
    const onWindowKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        modalReceivedEsc = true
        modalDefaultPrevented = event.defaultPrevented
      }
    }
    window.addEventListener('keydown', onWindowKeyDown)
    try {
      await act(async () => {
        modal.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
      })
      expect(modalReceivedEsc).toBe(true)
      expect(modalDefaultPrevented).toBe(false)
      expect(document.querySelector('[data-testid="sketch-customize-toolbar-popover"]')).not.toBeNull()
    } finally {
      window.removeEventListener('keydown', onWindowKeyDown)
      modal.remove()
    }

    // With no aria-modal dialog open, Esc closes the customize popover.
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    expect(document.querySelector('[data-testid="sketch-customize-toolbar-popover"]')).toBeNull()
  })
})

describe('#7347 importVariableModeTokens extended collection sync, override preservation, and inheritance validation', () => {
  function extendedTokensDoc() {
    const doc = blank('Issue 7347 Extended Tokens')
    doc.schemaVersion = 39
    const system = (doc.designSystem = emptySystem())
    system.collections.primitives = {
      name: 'Primitives',
      modes: ['Light'],
      defaultMode: 'Light',
    }
    system.collections.brand = {
      name: 'Brand',
      modes: ['Light'],
      defaultMode: 'Light',
      extendsCollectionId: 'primitives',
      overrides: {
        accent: { Light: '#ff0000' },
      },
    }
    system.collections.sub = {
      name: 'SubBrand',
      modes: ['Light'],
      defaultMode: 'Light',
      extendsCollectionId: 'brand',
      overrides: {
        accent: { Light: '#00aa00' },
      },
    }
    system.activeModes = { primitives: 'Light', brand: 'Light', sub: 'Light' }
    system.variables.accent = {
      name: 'accent',
      collection: 'primitives',
      kind: 'color',
      values: { Light: '#0000ff' },
    }
    system.variables.bg = {
      name: 'bg',
      collection: 'primitives',
      kind: 'color',
      values: { Light: '#ffffff' },
    }
    system.variables.localGap = {
      name: 'localGap',
      collection: 'brand',
      kind: 'number',
      values: { Light: 8 },
    }
    system.variables.subPad = {
      name: 'subPad',
      collection: 'sub',
      kind: 'number',
      values: { Light: 4 },
    }
    validateDocument(doc)
    return doc
  }

  test('Case A: importing a new mode into a base collection cascades to all extending descendants with seeded values and overrides', () => {
    const doc = extendedTokensDoc()
    // Seed a DTCG dimension override on Brand so collection metadata cloning is also covered.
    importVariableModeTokens(
      doc,
      'primitives',
      JSON.stringify({ space: { $type: 'dimension', $value: { value: 1, unit: 'rem' } } }),
    )
    importVariableModeTokens(
      doc,
      'brand',
      JSON.stringify({ space: { $type: 'dimension', $value: { value: 2, unit: 'rem' } } }),
    )

    importVariableModeTokens(
      doc,
      'primitives',
      JSON.stringify({
        $extensions: { 'com.figma.modeName': 'Dark' },
        accent: { $type: 'color', $value: '#001122' },
        bg: { $type: 'color', $value: '#111111' },
        surface: { $type: 'color', $value: '#222222' },
      }),
    )

    const sys = doc.designSystem
    expect(sys).toBeDefined()
    if (!sys) return
    expect(sys.collections.primitives.modes).toEqual(['Light', 'Dark'])
    expect(sys.collections.brand.modes).toEqual(['Light', 'Dark'])
    expect(sys.collections.sub.modes).toEqual(['Light', 'Dark'])
    expect(sys.variables.accent.values).toEqual({ Light: '#0000ff', Dark: '#001122' })
    expect(sys.variables.localGap.values).toEqual({ Light: 8, Dark: 8 })
    expect(sys.variables.subPad.values).toEqual({ Light: 4, Dark: 4 })
    expect(sys.collections.brand.overrides?.accent).toEqual({ Light: '#ff0000', Dark: '#ff0000' })
    expect(sys.collections.sub.overrides?.accent).toEqual({ Light: '#00aa00', Dark: '#00aa00' })
    expect(variableValue(sys, 'bg', { brand: 'Dark', primitives: 'Dark' }, new Set(), 'brand')).toBe('#111111')
    expect(variableValue(sys, 'accent', { brand: 'Dark', primitives: 'Dark' }, new Set(), 'brand')).toBe('#ff0000')
    expect(variableValue(sys, 'accent', { sub: 'Dark', brand: 'Dark', primitives: 'Dark' }, new Set(), 'sub')).toBe('#00aa00')

    const spaceId = Object.keys(sys.variables).find(id => sys.variables[id].name === 'space')
    expect(spaceId).toBeDefined()
    if (spaceId) {
      expect(readDtcgTokenMetadata(sys, spaceId, 'Dark', 'brand')).toMatchObject({
        type: 'dimension',
        value: { value: 2, unit: 'rem' },
      })
    }
    expect(() => validateCollectionInheritance(sys)).not.toThrow()
    expect(() => validateDocument(doc)).not.toThrow()
  })

  test('Case A limit: fails closed atomically when an extending descendant is at maxVariableModes', () => {
    const doc = extendedTokensDoc()
    const sys = doc.designSystem
    expect(sys).toBeDefined()
    if (!sys) return
    const limit = resourceLimits().maxVariableModes
    while (sys.collections.brand.modes.length < limit) {
      const m = `Extra${sys.collections.brand.modes.length}`
      sys.collections.brand.modes.push(m)
      sys.variables.localGap.values[m] = 8
    }
    const beforeSnapshot = JSON.stringify(doc)
    expect(() =>
      importVariableModeTokens(
        doc,
        'primitives',
        JSON.stringify({
          $extensions: { 'com.figma.modeName': 'Dark' },
          accent: { $type: 'color', $value: '#001122' },
        }),
      ),
    ).toThrow(/模式上限/)
    expect(JSON.stringify(doc)).toBe(beforeSnapshot)
  })

  test('Case B: importing a new mode into an extended child preserves prior overrides, cascades to descendants, and always validates inheritance', () => {
    const doc = extendedTokensDoc()
    importVariableModeTokens(
      doc,
      'brand',
      JSON.stringify({
        $extensions: { 'com.figma.modeName': 'HighContrast' },
        localGap: { $type: 'number', $value: 16 },
      }),
    )

    const sys = doc.designSystem
    expect(sys).toBeDefined()
    if (!sys) return
    expect(sys.collections.primitives.modes).toEqual(['Light'])
    expect(sys.collections.brand.modes).toEqual(['Light', 'HighContrast'])
    expect(sys.collections.sub.modes).toEqual(['Light', 'HighContrast'])
    expect(sys.variables.localGap.values).toEqual({ Light: 8, HighContrast: 16 })
    expect(sys.collections.brand.overrides?.accent).toEqual({ Light: '#ff0000', HighContrast: '#ff0000' })
    expect(sys.collections.sub.overrides?.accent).toEqual({ Light: '#00aa00', HighContrast: '#00aa00' })
    // Brand accent in HighContrast must stay #ff0000 instead of silently falling back to parent #0000ff.
    expect(variableValue(sys, 'accent', { brand: 'HighContrast', primitives: 'Light' }, new Set(), 'brand')).toBe('#ff0000')
    expect(variableValue(sys, 'accent', { sub: 'HighContrast', brand: 'HighContrast', primitives: 'Light' }, new Set(), 'sub')).toBe('#00aa00')
    expect(() => validateCollectionInheritance(sys)).not.toThrow()
    expect(() => validateDocument(doc)).not.toThrow()

    // Explicit token in new mode overrides the seeded value; matching parent value clears the override.
    importVariableModeTokens(
      doc,
      'brand',
      JSON.stringify({
        $extensions: { 'com.figma.modeName': 'UltraContrast' },
        accent: { $type: 'color', $value: '#9900ff' },
      }),
    )
    expect(sys.collections.brand.overrides?.accent?.UltraContrast).toBe('#9900ff')

    importVariableModeTokens(
      doc,
      'brand',
      JSON.stringify({
        $extensions: { 'com.figma.modeName': 'ResetMode' },
        accent: { $type: 'color', $value: '#0000ff' },
      }),
    )
    expect(sys.collections.brand.overrides?.accent?.ResetMode).toBeUndefined()
    expect(variableValue(sys, 'accent', { brand: 'ResetMode', primitives: 'Light' }, new Set(), 'brand')).toBe('#0000ff')
    expect(() => exportVariableModeTokens(doc, 'brand', 'HighContrast')).not.toThrow()

    // Unconditional validateCollectionInheritance catches broken inheritance even on local-only imports and rolls back atomically.
    sys.collections.broken = {
      name: 'Broken',
      modes: ['Light'],
      defaultMode: 'Light',
      extendsCollectionId: 'nonexistent-parent',
    }
    const beforeBroken = JSON.stringify(doc)
    expect(() =>
      importVariableModeTokens(
        doc,
        'brand',
        JSON.stringify({
          $extensions: { 'com.figma.modeName': 'ShouldRollback' },
          localGap: { $type: 'number', $value: 24 },
        }),
      ),
    ).toThrow(/父集合不存在/)
    expect(JSON.stringify(doc)).toBe(beforeBroken)
  })
})

describe('#7346 exportFramesToPdfBook & exportFramesToPdfFiles color-convert specs[].background', () => {
  test('sRGB document exported to Display P3 PDF converts page background to match frame fill (no ΔR seam)', async () => {
    const doc = blank('Issue 7346 sRGB to P3')
    doc.schemaVersion = 10
    doc.rasterProfile = 'figma'
    doc.pages[0].background = '#339966'
    const frame = node('frame', 0, 0, 200, 150)
    frame.name = 'Srgb Frame'
    frame.fills = [paint('#339966')]
    doc.nodes[frame.id] = frame
    doc.pages[0].children = [frame.id]
    validateDocument(doc)

    const book = await exportFramesToPdfBook(doc, {
      frameIds: [frame.id],
      includePageBackground: true,
      colorProfile: 'display-p3',
    })
    expect(book.vectorCount).toBe(1)
    expect(book.rasterFallbackCount).toBe(0)
    const pdfBytes = new Uint8Array(await book.blob.arrayBuffer())
    const streams = extractPdfContentStreams(pdfBytes)
    const rgMatches = [...streams.matchAll(/(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)\s+rg\b/g)]
    expect(rgMatches.length).toBeGreaterThanOrEqual(2)
    // Both page background and frame fill must emit converted Display P3 (0.3205 0.5918 0.4163), never raw sRGB (0.2 0.6 0.4).
    for (const match of rgMatches) {
      expect(Number(match[1])).toBeCloseTo(0.3205, 3)
      expect(Number(match[2])).toBeCloseTo(0.5918, 3)
      expect(Number(match[3])).toBeCloseTo(0.4163, 3)
    }
    expect(streams).not.toContain('0.2 0.6 0.4 rg')

    // Per-frame PDF files share preparePdfPages and also convert specs[].background.
    const perFrame = await exportFramesToPdfFiles(doc, {
      frameIds: [frame.id],
      includePageBackground: true,
      colorProfile: 'display-p3',
    })
    const fileStreams = extractPdfContentStreams(perFrame.files[0].bytes)
    expect(fileStreams).not.toContain('0.2 0.6 0.4 rg')
    expect(fileStreams).toContain('0.3205 0.5918 0.4163 rg')
  })

  test('Display P3 document exported to sRGB PDF converts bare-hex page background and omits background when includePageBackground is false', async () => {
    const doc = blank('Issue 7346 P3 to sRGB')
    doc.schemaVersion = 10
    doc.rasterProfile = 'figma'
    doc.colorManagement = {
      ...defaultColorSettings(),
      documentSpace: 'display-p3',
      compositingSpace: 'display-p3',
    }
    doc.pages[0].background = '#339966'
    const frame = node('frame', 0, 0, 200, 150)
    frame.name = 'P3 Frame'
    frame.fills = [paint('#339966')]
    doc.nodes[frame.id] = frame
    doc.pages[0].children = [frame.id]
    validateDocument(doc)

    const book = await exportFramesToPdfBook(doc, {
      frameIds: [frame.id],
      includePageBackground: true,
      colorProfile: 'srgb',
    })
    const streams = extractPdfContentStreams(new Uint8Array(await book.blob.arrayBuffer()))
    const rgMatches = [...streams.matchAll(/(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)\s+rg\b/g)]
    expect(rgMatches.length).toBeGreaterThanOrEqual(2)
    // Page background and frame fill must have identical sRGB coordinates.
    expect(rgMatches[0][0]).toBe(rgMatches[1][0])

    // Negative control: includePageBackground=false omits page background fill rect.
    const noBgBook = await exportFramesToPdfBook(doc, {
      frameIds: [frame.id],
      includePageBackground: false,
      colorProfile: 'srgb',
    })
    const noBgStreams = extractPdfContentStreams(new Uint8Array(await noBgBook.blob.arrayBuffer()))
    const noBgRg = [...noBgStreams.matchAll(/(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)\s+rg\b/g)]
    expect(noBgRg).toHaveLength(1)
  })
})

describe('#7356 collectExportablePdfFrames Hug auto-layout sizing & frameCommentAnnotations resolved/hidden filtering', () => {
  test('collectExportablePdfFrames resolves Hug auto-layout frame dimensions via kernelLayout to match emitted PDF MediaBox and preflight bounds', async () => {
    const doc = blank('Issue 7356 Hug Frame')
    doc.schemaVersion = 10
    const hugFrame = node('frame', 0, 0, 50, 50)
    hugFrame.name = 'HugFrame'
    hugFrame.fills = [paint('#ffffff')]
    hugFrame.layout = {
      ...defaultLayout(),
      mode: 'horizontal',
      padding: [20, 20, 20, 20],
    }
    hugFrame.sizing = { ...defaultSizing(), width: 'hug', height: 'hug' }

    const child = node('rectangle', 0, 0, 300, 120)
    child.name = 'Wide Child'
    child.fills = [paint('#2563eb')]
    hugFrame.children = [child.id]

    // Second frame whose authored size is tiny (50x50) but hugs a child taller than 14,400 pt -> must be blocked in preflight!
    const hugeHugFrame = node('frame', 500, 0, 50, 50)
    hugeHugFrame.name = 'HugeHugFrame'
    hugeHugFrame.fills = [paint('#ffffff')]
    hugeHugFrame.layout = {
      ...defaultLayout(),
      mode: 'vertical',
      padding: [20, 20, 20, 20],
    }
    hugeHugFrame.sizing = { ...defaultSizing(), width: 'hug', height: 'hug' }
    const hugeChild = node('rectangle', 0, 0, 200, 14400)
    hugeHugFrame.children = [hugeChild.id]

    doc.nodes = {
      [hugFrame.id]: hugFrame,
      [child.id]: child,
      [hugeHugFrame.id]: hugeHugFrame,
      [hugeChild.id]: hugeChild,
    }
    doc.pages[0].children = [hugFrame.id, hugeHugFrame.id]
    validateDocument(doc)

    const preview = collectExportablePdfFrames(doc, { pageId: doc.pages[0].id })
    const hugPreview = preview.find(item => item.id === hugFrame.id)
    const hugePreview = preview.find(item => item.id === hugeHugFrame.id)
    expect(hugPreview).toBeDefined()
    expect(hugPreview?.width).toBeCloseTo(340, 3)
    expect(hugPreview?.height).toBeCloseTo(160, 3)
    expect(hugPreview?.blocked).toBeUndefined()
    // 14400 + 20 + 20 = 14440 > 14400 -> blocked by PDF bounds preflight on laid-out size!
    expect(hugePreview?.height).toBeCloseTo(14440, 3)
    expect(hugePreview?.blocked).toBe('bounds')

    const book = await exportFramesToPdfBook(doc, {
      frameIds: [hugFrame.id],
      pageId: doc.pages[0].id,
    })
    const pdfRaw = new TextDecoder('latin1').decode(new Uint8Array(await book.blob.arrayBuffer()))
    expect(pdfRaw).toContain('/MediaBox [0 0 340 160]')
  })

  test('frameCommentAnnotations excludes resolved:true comments and comments on hidden or effectively hidden layers while keeping active visible comments', async () => {
    const doc = blank('Issue 7356 Comment Filters')
    doc.schemaVersion = 10
    const frame = node('frame', 0, 0, 300, 200)
    frame.name = 'Comment Frame'
    frame.fills = [paint('#ffffff')]

    const visibleRect = node('rectangle', 20, 20, 80, 60)
    visibleRect.name = 'Visible Rect'
    visibleRect.fills = [paint('#3b82f6')]

    const hiddenRect = node('rectangle', 120, 20, 80, 60)
    hiddenRect.name = 'Hidden Rect'
    hiddenRect.visible = false
    hiddenRect.fills = [paint('#ef4444')]

    const hiddenGroup = node('group', 20, 100, 120, 60)
    hiddenGroup.name = 'Hidden Group'
    hiddenGroup.visible = false
    const grandchildInHiddenGroup = node('rectangle', 0, 0, 60, 40)
    grandchildInHiddenGroup.name = 'Grandchild In Hidden Group'
    grandchildInHiddenGroup.visible = true
    grandchildInHiddenGroup.fills = [paint('#10b981')]
    hiddenGroup.children = [grandchildInHiddenGroup.id]

    frame.children = [visibleRect.id, hiddenRect.id, hiddenGroup.id]
    doc.nodes = {
      [frame.id]: frame,
      [visibleRect.id]: visibleRect,
      [hiddenRect.id]: hiddenRect,
      [hiddenGroup.id]: hiddenGroup,
      [grandchildInHiddenGroup.id]: grandchildInHiddenGroup,
    }
    doc.pages[0].children = [frame.id]
    doc.reviews = [
      {
        id: 'c-active-node',
        kind: 'comment',
        pageId: doc.pages[0].id,
        nodeId: visibleRect.id,
        position: { x: 40, y: 40 },
        resolved: false,
        messages: [{ id: 'm1', author: 'Alice', text: 'ACTIVE_VISIBLE_NODE_COMMENT', createdAt: 1700000000000 }],
      },
      {
        id: 'c-active-pos',
        kind: 'comment',
        pageId: doc.pages[0].id,
        position: { x: 250, y: 150 },
        resolved: false,
        messages: [{ id: 'm2', author: 'Bob', text: 'ACTIVE_POSITIONAL_COMMENT', createdAt: 1700000000001 }],
      },
      {
        id: 'c-resolved-node',
        kind: 'comment',
        pageId: doc.pages[0].id,
        nodeId: visibleRect.id,
        position: { x: 45, y: 45 },
        resolved: true,
        messages: [{ id: 'm3', author: 'Carol', text: 'RESOLVED_COMMENT_SHOULD_NOT_EXPORT', createdAt: 1700000000002 }],
      },
      {
        id: 'c-resolved-pos',
        kind: 'comment',
        pageId: doc.pages[0].id,
        position: { x: 260, y: 160 },
        resolved: true,
        messages: [{ id: 'm4', author: 'Dan', text: 'RESOLVED_POSITIONAL_SHOULD_NOT_EXPORT', createdAt: 1700000000003 }],
      },
      {
        id: 'c-hidden-node',
        kind: 'comment',
        pageId: doc.pages[0].id,
        nodeId: hiddenRect.id,
        position: { x: 140, y: 40 },
        resolved: false,
        messages: [{ id: 'm5', author: 'Eve', text: 'HIDDEN_NODE_COMMENT', createdAt: 1700000000004 }],
      },
      {
        id: 'c-hidden-ancestor',
        kind: 'comment',
        pageId: doc.pages[0].id,
        nodeId: grandchildInHiddenGroup.id,
        position: { x: 40, y: 120 },
        resolved: false,
        messages: [{ id: 'm6', author: 'Frank', text: 'HIDDEN_ANCESTOR_COMMENT', createdAt: 1700000000005 }],
      },
    ]
    validateDocument(doc)

    const book = await exportFramesToPdfBook(doc, {
      frameIds: [frame.id],
      pageId: doc.pages[0].id,
      includeComments: true,
    })
    const pdfRaw = new TextDecoder('latin1').decode(new Uint8Array(await book.blob.arrayBuffer()))
    expect(pdfRaw).toContain('ACTIVE_VISIBLE_NODE_COMMENT')
    expect(pdfRaw).toContain('ACTIVE_POSITIONAL_COMMENT')
    expect(pdfRaw).not.toContain('RESOLVED_COMMENT_SHOULD_NOT_EXPORT')
    expect(pdfRaw).not.toContain('RESOLVED_POSITIONAL_SHOULD_NOT_EXPORT')
    expect(pdfRaw).not.toContain('HIDDEN_NODE_COMMENT')
    expect(pdfRaw).not.toContain('HIDDEN_ANCESTOR_COMMENT')
  })
})

describe('#7345 Sketch slice layerOptions: 2 (includedLayerIds) preserves ancestor opacity, blend, and clip in SVG and vector PDF', () => {
  test('50%-opacity Group inside red-filled Frame preserves opacity in SVG and /ca 0.5 ExtGState in pure vector PDF while stripping excluded ancestor paints', async () => {
    const doc = blank('Issue 7345 Slice Opacity')
    doc.schemaVersion = 10
    const redFrame = node('frame', 0, 0, 100, 100)
    redFrame.name = 'Red Frame'
    redFrame.fills = [paint('#ff0000')]
    redFrame.strokes = [stroke('#00ff00', 4)]
    redFrame.effects = [effect('shadow')]
    redFrame.clip = true

    const halfGroup = node('group', 10, 10, 80, 80)
    halfGroup.name = 'Half Group'
    halfGroup.opacity = 0.5

    const blueBox = node('rectangle', 0, 0, 80, 80)
    blueBox.name = 'Blue Box'
    blueBox.fills = [paint('#0000ff')]

    const excludedYellow = node('rectangle', 0, 0, 40, 40)
    excludedYellow.name = 'Excluded Sibling'
    excludedYellow.fills = [paint('#ffff00')]

    const slice = node('slice', 0, 0, 100, 100)
    slice.name = 'Selective Slice'
    halfGroup.children = [blueBox.id, excludedYellow.id]
    redFrame.children = [halfGroup.id, slice.id]
    doc.nodes = {
      [redFrame.id]: redFrame,
      [halfGroup.id]: halfGroup,
      [blueBox.id]: blueBox,
      [excludedYellow.id]: excludedYellow,
      [slice.id]: slice,
    }
    doc.pages[0].children = [redFrame.id]
    setSliceLayerMode(doc, slice, 2)
    setSliceIncludedLayerIds(doc, slice, [blueBox.id])
    validateDocument(doc)

    const target = sliceExportTarget(doc, slice.id)
    expect(target.includedLayerIds).toEqual([blueBox.id])

    // SVG export: preserves Group opacity="0.5", strips Red Frame fill/stroke and Excluded Sibling.
    const svg = svgSource(doc, doc.pages[0].id, target).source
    expect(svg).toContain('#0000ff')
    expect(svg).toContain('opacity="0.5"')
    expect(svg).not.toContain('#ff0000')
    expect(svg).not.toContain('#00ff00')
    expect(svg).not.toContain('#ffff00')

    // Vector PDF export: stays pure vector (no raster fallback), emits /ca 0.5 ExtGState, zero red/yellow fills.
    const pdfAsset = await exportImage(doc, doc.pages[0].id, 'pdf-vector', 1, undefined, undefined, target)
    expect(pdfAsset.vector).toBe(true)
    expect(pdfAsset.fallback).toBeUndefined()
    const pdfBytes = new Uint8Array(await pdfAsset.blob.arrayBuffer())
    const pdfRaw = new TextDecoder('latin1').decode(pdfBytes)
    const pdfStreams = extractPdfContentStreams(pdfBytes)
    expect(pdfRaw).toContain('/ExtGState')
    expect(pdfRaw).toContain('/ca 0.5')
    expect(pdfStreams).toContain('0 0 1 rg')
    expect(pdfStreams).not.toContain('1 0 0 rg')
    expect(pdfStreams).not.toContain('1 1 0 rg')
  })

  test('preserves ancestor blend mode, nested opacity, and clipping frame in SVG and vector PDF, and empty includedLayerIds stays empty', async () => {
    const doc = blank('Issue 7345 Blend Clip')
    doc.schemaVersion = 10
    const clipFrame = node('frame', 0, 0, 100, 100)
    clipFrame.name = 'Clip Frame'
    clipFrame.clip = true
    clipFrame.opacity = 0.8
    clipFrame.fills = [paint('#ff0000')]

    const blendGroup = node('group', 0, 0, 80, 80)
    blendGroup.name = 'Multiply Group'
    blendGroup.opacity = 0.5
    blendGroup.blend = 'multiply'

    const blueBox = node('rectangle', 0, 0, 80, 80)
    blueBox.name = 'Blue Box'
    blueBox.fills = [paint('#0000ff')]

    const slice = node('slice', 0, 0, 100, 100)
    blendGroup.children = [blueBox.id]
    clipFrame.children = [blendGroup.id, slice.id]
    doc.nodes = {
      [clipFrame.id]: clipFrame,
      [blendGroup.id]: blendGroup,
      [blueBox.id]: blueBox,
      [slice.id]: slice,
    }
    doc.pages[0].children = [clipFrame.id]
    setSliceLayerMode(doc, slice, 2, [blueBox.id])
    validateDocument(doc)

    const target = sliceExportTarget(doc, slice.id)
    const svg = svgSource(doc, doc.pages[0].id, target).source
    expect(svg).toContain('#0000ff')
    expect(svg).toContain('opacity="0.5"')
    expect(svg).toContain('opacity="0.8"')
    expect(svg).toContain('mix-blend-mode:multiply')
    expect(svg).toContain('clip-path="url(#clip-')
    expect(svg).not.toContain('#ff0000')

    const pdfAsset = await exportImage(doc, doc.pages[0].id, 'pdf-vector', 1, undefined, undefined, target)
    expect(pdfAsset.vector).toBe(true)
    expect(pdfAsset.fallback).toBeUndefined()
    const pdfBytes = new Uint8Array(await pdfAsset.blob.arrayBuffer())
    const pdfRaw = new TextDecoder('latin1').decode(pdfBytes)
    const pdfStreams = extractPdfContentStreams(pdfBytes)
    expect(pdfRaw).toContain('/ca 0.5 /CA 0.5 /BM /Multiply')
    expect(pdfRaw).toContain('/ca 0.8 /CA 0.8 /BM /Normal')
    expect(pdfStreams).toContain('W* n')
    expect(pdfStreams).not.toContain('1 0 0 rg')

    // Empty includedLayerIds ([]): both SVG and vector PDF emit no layer fills.
    const emptyDoc = structuredClone(doc)
    setSliceLayerMode(emptyDoc, emptyDoc.nodes[slice.id], 2, [])
    const emptyTarget = sliceExportTarget(emptyDoc, slice.id)
    expect(svgSource(emptyDoc, emptyDoc.pages[0].id, emptyTarget).source).not.toContain('#0000ff')
    const emptyPdf = await exportImage(emptyDoc, emptyDoc.pages[0].id, 'pdf-vector', 1, undefined, undefined, emptyTarget)
    const emptyStreams = extractPdfContentStreams(new Uint8Array(await emptyPdf.blob.arrayBuffer()))
    expect(emptyStreams).not.toContain('0 0 1 rg')
  })
})

describe('#7342 Figma cross-page prototype copy/paste strips uncopied cross-page links while preserving internal & Sketch links', () => {
  function twoPagePrototypeDoc() {
    const doc = blank('Local parity flows QA')
    doc.schemaVersion = 38
    const page1 = doc.pages[0]
    page1.name = '01 Nested overlays'
    const page2 = { id: uid(), name: '02 Scroll memory', children: [] as string[], background: '#f5f5f5' }
    doc.pages.push(page2)

    const overlayEntry = node('frame', 0, 0, 320, 480)
    overlayEntry.name = 'Overlay Entry'
    const enterBtn = node('rectangle', 24, 120, 200, 44)
    enterBtn.name = 'Enter overlay screen'
    enterBtn.fills = [paint('#3b82f6')]
    overlayEntry.children = [enterBtn.id]

    const overlayHome = node('frame', 420, 0, 320, 480)
    overlayHome.name = 'Overlay Home'

    doc.nodes = {
      [overlayEntry.id]: overlayEntry,
      [enterBtn.id]: enterBtn,
      [overlayHome.id]: overlayHome,
    }
    page1.children = [overlayEntry.id, overlayHome.id]
    doc.prototype = {
      startNode: overlayEntry.id,
      flows: [{ id: uid(), name: 'Flow 1', startNode: overlayEntry.id }],
      interactions: {
        [enterBtn.id]: [
          {
            trigger: 'click',
            actions: [{ kind: 'navigate', target: overlayHome.id }],
          },
        ],
      },
    }
    validateDocument(doc)
    return { doc, page1, page2, overlayEntry, enterBtn, overlayHome }
  }

  test('Figma layout: copying ONLY start frame across pages strips outbound cross-page navigation, leaves source page untouched, and undoes cleanly', () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    const { doc, page1, page2, overlayEntry, enterBtn, overlayHome } = twoPagePrototypeDoc()
    const editor = makeEditor(doc)

    // Copy ONLY Overlay Entry (Overlay Home stays on Page 1).
    editor.select([overlayEntry.id])
    expect(editor.exportClipboard(false)).toBeTruthy()

    // Switch to Page 2 and paste (Cmd+V -> pasteToSelection(false)).
    expect(editor.switchPage(page2.id)).toBe(true)
    editor.pasteToSelection(false)

    const pastedDoc = editor.state.doc
    const page2Children = pastedDoc.pages.find(p => p.id === page2.id)?.children ?? []
    expect(page2Children).toHaveLength(1)
    const pastedEntryId = page2Children[0]
    const pastedBtnId = pastedDoc.nodes[pastedEntryId]?.children[0]
    expect(pastedBtnId).toBeDefined()
    if (!pastedBtnId) return

    // Pasted button has EMPTY interactions list (cross-page link to Overlay Home was stripped).
    expect(pastedDoc.prototype?.interactions[pastedBtnId]).toBeUndefined()

    // Playing from pasted copy on Page 2 and clicking the button must NOT jump back to Page 1's Overlay Home.
    const playState = prototypeEvent(pastedDoc, initialPrototype(pastedDoc, pastedEntryId), pastedBtnId, 'click')
    expect(playState.current).toBe(pastedEntryId)

    // Original button on Page 1 retains Click -> Navigate to -> Overlay Home untouched.
    expect(pastedDoc.prototype?.interactions[enterBtn.id]).toHaveLength(1)
    expect(pastedDoc.prototype?.interactions[enterBtn.id][0].actions[0]).toMatchObject({
      kind: 'navigate',
      target: overlayHome.id,
    })
    expect(pastedDoc.pages.find(p => p.id === page1.id)?.children).toEqual([overlayEntry.id, overlayHome.id])
    expect(() => validateDocument(pastedDoc)).not.toThrow()

    // Adding a new interaction on the pasted button works cleanly.
    editor.change('Add new action on pasted button', draft => {
      draft.prototype ??= { interactions: {} }
      draft.prototype.interactions[pastedBtnId] = [{ trigger: 'click', actions: [{ kind: 'back' }] }]
    })
    expect(editor.state.doc.prototype?.interactions[pastedBtnId]?.[0].actions[0].kind).toBe('back')

    // Undo restores stripped state, second undo removes the pasted frame.
    editor.undo()
    expect(editor.state.doc.prototype?.interactions[pastedBtnId]).toBeUndefined()
    editor.undo()
    expect(editor.state.doc.pages.find(p => p.id === page2.id)?.children).toEqual([])
    expect(editor.state.doc.prototype?.interactions[enterBtn.id]?.[0].actions[0].target).toBe(overlayHome.id)
    editor.redo()
    const redoneEntryId = editor.state.doc.pages.find(p => p.id === page2.id)?.children[0]
    const redoneBtnId = redoneEntryId ? editor.state.doc.nodes[redoneEntryId]?.children[0] : undefined
    expect(redoneBtnId).toBeDefined()
    if (redoneBtnId) expect(editor.state.doc.prototype?.interactions[redoneBtnId]).toBeUndefined()
  })

  test('Figma layout: copying BOTH start and target frames across pages preserves and remaps internal link to Page 2 target copy', () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    const { doc, page2, overlayEntry, enterBtn, overlayHome } = twoPagePrototypeDoc()
    const editor = makeEditor(doc)

    editor.select([overlayEntry.id, overlayHome.id])
    editor.copy()
    expect(editor.switchPage(page2.id)).toBe(true)
    editor.pasteToSelection(false)

    const pastedDoc = editor.state.doc
    const page2Children = pastedDoc.pages.find(p => p.id === page2.id)?.children ?? []
    expect(page2Children).toHaveLength(2)
    const pastedEntryId = page2Children.find(id => pastedDoc.nodes[id]?.name === 'Overlay Entry')
    const pastedHomeId = page2Children.find(id => pastedDoc.nodes[id]?.name === 'Overlay Home')
    expect(pastedEntryId).toBeDefined()
    expect(pastedHomeId).toBeDefined()
    if (!pastedEntryId || !pastedHomeId) return
    const pastedBtnId = pastedDoc.nodes[pastedEntryId].children[0]

    // Internal link points to the pasted target copy on Page 2, NOT Page 1's original.
    expect(pastedDoc.prototype?.interactions[pastedBtnId]?.[0].actions[0]).toMatchObject({
      kind: 'navigate',
      target: pastedHomeId,
    })
    const playState = prototypeEvent(pastedDoc, initialPrototype(pastedDoc, pastedEntryId), pastedBtnId, 'click')
    expect(playState.current).toBe(pastedHomeId)

    // Source Page 1 original still points to Page 1's original Overlay Home.
    expect(pastedDoc.prototype?.interactions[enterBtn.id]?.[0].actions[0].target).toBe(overlayHome.id)
    expect(() => validateDocument(pastedDoc)).not.toThrow()
  })

  test('Figma layout: same-page paste retains target, mixed actions preserve non-node actions, and instance override cross-page links are pruned', () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    const { doc, page1, page2, overlayEntry, enterBtn, overlayHome } = twoPagePrototypeDoc()
    const system = (doc.designSystem = emptySystem())
    system.collections.vars = { name: 'Vars', modes: ['Default'], defaultMode: 'Default' }
    system.activeModes.vars = 'Default'
    system.variables.clicked = { name: 'clicked', collection: 'vars', kind: 'boolean', values: { Default: false } }

    // Same-page target on Page 2 to test mixed same-page + cross-page targets.
    const page2Target = node('frame', 600, 0, 200, 200)
    page2Target.name = 'Page 2 Target'
    doc.nodes[page2Target.id] = page2Target
    page2.children = [page2Target.id]

    // Mixed actions: set-variable + cross-page navigate + if with cross-page then & non-node else + while-hovering endActions.
    doc.prototype = {
      interactions: {
        [enterBtn.id]: [
          {
            trigger: 'click',
            actions: [
              { kind: 'set-variable', targetVariable: 'clicked', value: true },
              { kind: 'navigate', target: overlayHome.id },
              {
                kind: 'if',
                expression: { kind: 'variable', id: 'clicked' },
                thenActions: [{ kind: 'overlay', target: overlayHome.id }],
                elseActions: [{ kind: 'back' }],
              },
            ],
          },
          {
            trigger: 'while-hovering',
            actions: [{ kind: 'set-visibility', target: overlayHome.id, value: false }],
            endActions: [{ kind: 'set-visibility', target: overlayHome.id, value: true }],
          },
        ],
      },
    }

    // Add a component instance with an override prototype interaction pointing to overlayHome.
    const comp = node('frame', 0, 600, 120, 44)
    comp.name = 'Btn Comp'
    comp.component = { variants: {}, properties: {} }
    const compChild = node('rectangle', 0, 0, 120, 44)
    comp.children = [compChild.id]
    doc.nodes[comp.id] = comp
    doc.nodes[compChild.id] = compChild
    page1.children.push(comp.id)
    stampKeys(doc, comp.id)
    const instId = insertInstance(doc, comp.id, page1.id, { x: 200, y: 600 })
    const inst = doc.nodes[instId]
    if (inst.instance) {
      inst.instance.overrides[compChild.id] = {
        prototypeInteractions: [{ trigger: 'click', actions: [{ kind: 'navigate', target: overlayHome.id }] }],
      }
    }
    validateDocument(doc)

    const editor = makeEditor(doc)

    // 1) Same-page paste in Figma retains link to Overlay Home on Page 1.
    editor.select([overlayEntry.id])
    editor.copy()
    editor.paste(false)
    const samePageCopyId = editor.state.selection[0]
    const samePageBtnId = editor.state.doc.nodes[samePageCopyId].children[0]
    expect(editor.state.doc.prototype?.interactions[samePageBtnId]?.[0].actions.some(a => a.kind === 'navigate' && a.target === overlayHome.id)).toBe(true)

    // 2) Cross-page paste to Page 2 strips ONLY cross-page navigate/overlay/endActions, keeping set-variable and elseActions: [back].
    expect(editor.switchPage(page2.id)).toBe(true)
    editor.paste(false)
    const crossEntryId = editor.state.selection[0]
    const crossBtnId = editor.state.doc.nodes[crossEntryId].children[0]
    const crossEvents = editor.state.doc.prototype?.interactions[crossBtnId] ?? []
    expect(crossEvents).toHaveLength(1) // while-hovering completely pruned
    expect(crossEvents[0].actions).toHaveLength(2) // set-variable + if(else: back)
    expect(crossEvents[0].actions[0]).toMatchObject({ kind: 'set-variable', targetVariable: 'clicked', value: true })
    expect(crossEvents[0].actions[1]).toMatchObject({
      kind: 'if',
      thenActions: [],
      elseActions: [{ kind: 'back' }],
    })

    // 3) Cross-page paste of instance strips its off-page override interaction while keeping Page 1's instance override intact.
    expect(editor.switchPage(page1.id)).toBe(true)
    editor.select([instId])
    editor.copy()
    expect(editor.switchPage(page2.id)).toBe(true)
    editor.paste(false)
    const pastedInstId = editor.state.selection[0]
    const pastedInst = editor.state.doc.nodes[pastedInstId]
    expect(normalizedOverrideInteractions(pastedInst.instance?.overrides[compChild.id])).toEqual([])
    const originalOverrideEvents = normalizedOverrideInteractions(editor.state.doc.nodes[instId].instance?.overrides[compChild.id])
    expect(originalOverrideEvents?.[0].actions[0]).toMatchObject({
      kind: 'navigate',
      target: overlayHome.id,
    })
    expect(() => validateDocument(editor.state.doc)).not.toThrow()
  })

  test('Sketch layout: copying ONLY start frame across pages preserves cross-page link to uncopied source frame', () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const { doc, page2, overlayEntry, overlayHome } = twoPagePrototypeDoc()
    const editor = makeEditor(doc)

    editor.select([overlayEntry.id])
    editor.copy()
    expect(editor.switchPage(page2.id)).toBe(true)
    editor.pasteToSelection(false)

    const pastedDoc = editor.state.doc
    const page2Children = pastedDoc.pages.find(p => p.id === page2.id)?.children ?? []
    expect(page2Children).toHaveLength(1)
    const pastedBtnId = pastedDoc.nodes[page2Children[0]].children[0]

    // Sketch retains same-document cross-page link to original Overlay Home.
    expect(pastedDoc.prototype?.interactions[pastedBtnId]).toHaveLength(1)
    expect(pastedDoc.prototype?.interactions[pastedBtnId][0].actions[0]).toMatchObject({
      kind: 'navigate',
      target: overlayHome.id,
    })
    expect(() => validateDocument(pastedDoc)).not.toThrow()
  })
})
