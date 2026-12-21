// Regression coverage for #4676, #4677, #4678, #4680:
// - #4676: Inspector text-on-path layout & EN localization (zero Chinese leak in toast/history/inspector)
// - #4677: Auto-width text live W/H sync to Inspector while typing & IME composing; crisp SVG U/S toolbar icons; FigmaFontPicker import button non-wrapping label
// - #4678: Figma ⌘C writes cross-app SVG/PNG alongside internal forma; clipboard-adapter prefers structured Figma/Forma text/html over image/svg+xml
// - #4680: ExportFramesPdfDialog notifies via localized toast and auto-closes on success, stays open on cancel/error
import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import * as clipboardExport from './clipboard-export'
import { readEditorClipboard } from './clipboard-adapter'
import { dispatchEditorCommand } from './editor-commands'
import { Editor } from './engine'
import { ExportFramesPdfDialog } from './ExportFramesPdfDialog'
import * as exportFramesPdf from './export-frames-pdf'
import { FigmaFontPicker } from './FigmaFontPicker'
import { Inspector } from './Inspector'
import { interfacePreference } from './interface-preference'
import { clearLiveTextGeometry, setLiveTextGeometry } from './live-text-geometry'
import { blank, defaultTextStyle, node, type DesignNode } from './model'
import { operationStatusText } from './operation-status-messages'
import { translateProfessional } from './professional-dialog-messages'
import { CanvasTextEditor } from './TextEditor'
import { installDom } from './test-dom'

const DOM_GLOBALS = [
  'window',
  'document',
  'navigator',
  'HTMLElement',
  'HTMLInputElement',
  'HTMLTextAreaElement',
  'HTMLButtonElement',
  'SVGElement',
  'Element',
  'Node',
  'Event',
  'KeyboardEvent',
  'MouseEvent',
  'FocusEvent',
  'CustomEvent',
  'getComputedStyle',
  'requestAnimationFrame',
  'cancelAnimationFrame',
] as const

function setupDom() {
  const dom = installDom(DOM_GLOBALS)
  return () => {
    dom.window.close()
    vi.unstubAllGlobals()
  }
}

const cleanups: Array<() => void> = []

afterEach(() => {
  while (cleanups.length) cleanups.pop()?.()
  interfacePreference.reset()
  vi.restoreAllMocks()
})

function mountComponent(element: React.ReactElement): { container: HTMLElement; root: Root; unmount: () => void } {
  const teardownDom = setupDom()
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  act(() => {
    root.render(element)
  })
  const unmount = () => {
    act(() => {
      root.unmount()
    })
    container.remove()
    teardownDom()
  }
  cleanups.push(unmount)
  return { container, root, unmount }
}

describe('#4676 Text on Path Inspector & EN localization', () => {
  test('attaching & detaching text on path uses EN chrome translations with zero Chinese leaks and structured Inspector controls', async () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    const ellipse = node('ellipse', 40, 40, 180, 180)
    const text = node('text', 40, 40, 140, 20)
    text.text = 'Curved Path Text 曲线文字'
    const doc = blank('path-text')
    doc.schemaVersion = 20
    doc.nodes = { [ellipse.id]: ellipse, [text.id]: text }
    doc.pages[0].children = [ellipse.id, text.id]
    const editor = new Editor(doc)
    cleanups.push(() => editor.dispose())

    editor.select([ellipse.id, text.id])
    await dispatchEditorCommand(editor, 'sketch-text-on-path')

    const updated = editor.state.doc.nodes[text.id]
    expect(updated.textPath).toBeDefined()
    expect(translateProfessional(editor.state.message, 'en')).toBe('Attach text to path')
    expect(/[\u4e00-\u9fff]/.test(translateProfessional(editor.state.message, 'en'))).toBe(false)

    const { container } = mountComponent(<Inspector editor={editor} />)
    const controls = container.querySelector('[data-testid="text-path-controls"]')
    expect(controls).not.toBeNull()
    expect(controls?.querySelector('.text-path-reverse-row')).not.toBeNull()
    const detachBtn = container.querySelector<HTMLButtonElement>('[data-testid="detach-text-path"]')
    expect(detachBtn).not.toBeNull()
    expect(detachBtn?.classList.contains('text-path-detach-btn')).toBe(true)
    expect(detachBtn?.textContent).toBe('Remove from path')

    const stylesCss = readFileSync(new URL('./styles.css', import.meta.url), 'utf8')
    expect(stylesCss).toContain('.text-path-controls .number-field > .number-scrub')
    expect(stylesCss).toContain('text-overflow: clip;')
    expect(stylesCss).toContain('.text-path-controls .text-path-reverse-row')
    expect(stylesCss).toContain('.text-path-controls .text-path-detach-btn')

    await act(async () => {
      detachBtn?.click()
    })
    expect(editor.state.doc.nodes[text.id].textPath).toBeUndefined()
    expect(translateProfessional(editor.state.message, 'en')).toBe('Remove text from path')
  })
})

describe('#4677 Rich Text live W/H sync, crisp SVG U/S icons, and FontPicker import button', () => {
  test('live inline text geometry updates Inspector W/H while typing and clears on exit', () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    const text = node('text', 20, 20, 0.01, 17)
    text.text = ''
    text.sizing = { width: 'hug', height: 'hug', minWidth: 0.01, minHeight: 0.01, maxWidth: 1e7, maxHeight: 1e7, absolute: false, alignSelf: null, columnSpan: 1, rowSpan: 1 }
    text.textStyle = { ...defaultTextStyle(), lineHeightAuto: true }
    const doc = blank('live-wh')
    doc.nodes = { [text.id]: text }
    doc.pages[0].children = [text.id]
    const editor = new Editor(doc)
    cleanups.push(() => editor.dispose())
    editor.select([text.id])

    const { container } = mountComponent(<Inspector editor={editor} />)
    const widthInput = () => container.querySelector<HTMLInputElement>('input[aria-label="W"]')
    const heightInput = () => container.querySelector<HTMLInputElement>('input[aria-label="H"]')
    expect(Number(widthInput()?.value)).toBeCloseTo(0.01, 2)

    // Simulate live keystroke / IME measurement published during inline text editing.
    act(() => {
      setLiveTextGeometry(editor, {
        nodeId: text.id,
        session: editor.sessionGeneration,
        page: editor.state.page,
        documentId: editor.state.doc.id,
        width: 56.16,
        height: 17,
      })
    })
    expect(Number(widthInput()?.value)).toBeCloseTo(56.16, 2)
    expect(Number(heightInput()?.value)).toBeCloseTo(17, 2)

    // Simulate IME composition growing text to two lines.
    act(() => {
      setLiveTextGeometry(editor, {
        nodeId: text.id,
        session: editor.sessionGeneration,
        page: editor.state.page,
        documentId: editor.state.doc.id,
        width: 92.4,
        height: 34,
      })
    })
    expect(Number(widthInput()?.value)).toBeCloseTo(92.4, 2)
    expect(Number(heightInput()?.value)).toBeCloseTo(34, 2)

    // Exiting text edit clears live override and returns to committed node dimensions.
    act(() => {
      clearLiveTextGeometry(editor, text.id)
    })
    expect(Number(widthInput()?.value)).toBeCloseTo(0.01, 2)
  })

  test('CanvasTextEditor toolbar renders crisp CSS text-decoration icons for underline and strikethrough without combining characters', () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    const text = node('text', 20, 20, 120, 24)
    text.text = 'Hello'
    const doc = blank('toolbar-icons')
    doc.nodes = { [text.id]: text }
    doc.pages[0].children = [text.id]
    const editor = new Editor(doc)
    cleanups.push(() => editor.dispose())

    const { container } = mountComponent(
      <CanvasTextEditor
        editor={editor}
        document={doc}
        node={text}
        matrix={[1, 0, 0, 1, 0, 0]}
        onPreview={() => {}}
        onClose={() => {}}
      />,
    )
    const underlineBtn = container.querySelector<HTMLButtonElement>('.rich-text-toolbar button[aria-label="Underline"]')
    const strikeBtn = container.querySelector<HTMLButtonElement>('.rich-text-toolbar button[aria-label="Strikethrough"]')
    expect(underlineBtn).not.toBeNull()
    expect(strikeBtn).not.toBeNull()
    expect(underlineBtn?.querySelector('.rich-text-format-underline')?.textContent).toBe('U')
    expect(strikeBtn?.querySelector('.rich-text-format-strike')?.textContent).toBe('S')
    expect(underlineBtn?.textContent).not.toContain('\u0332')
    expect(strikeBtn?.textContent).not.toContain('\u0336')
    const stylesCss = readFileSync(new URL('./styles.css', import.meta.url), 'utf8')
    expect(stylesCss).toMatch(/\.rich-text-format-underline\s*\{[^}]*text-decoration:\s*underline/)
    expect(stylesCss).toMatch(/\.rich-text-format-strike\s*\{[^}]*text-decoration:\s*line-through/)
  })

  test('FigmaFontPicker batch import button uses concise non-wrapping label in EN without mid-word multi-select break', async () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    const editor = new Editor(blank('font-picker-btn'))
    cleanups.push(() => editor.dispose())
    const { container } = mountComponent(
      <FigmaFontPicker
        editor={editor}
        docFonts={{}}
        activeFontId=""
        activeWeight={400}
        activeItalic={false}
        onSelectResolved={() => {}}
        onImportFiles={async () => {}}
      />,
    )
    const trigger = container.querySelector<HTMLButtonElement>('.figma-font-trigger')
    expect(trigger).not.toBeNull()
    await act(async () => {
      trigger?.click()
    })
    const importBtn = document.body.querySelector<HTMLButtonElement>('[data-testid="figma-font-batch-import-btn"]')
    expect(importBtn).not.toBeNull()
    expect(importBtn?.textContent).not.toContain('multi-select')
    expect(importBtn?.textContent).toContain('Import fonts (.ttf, .otf, .ttc)')
    expect(importBtn?.getAttribute('title')).toContain('multi-select')
    const modalCss = readFileSync(new URL('./modal-system.css', import.meta.url), 'utf8')
    expect(modalCss).toMatch(/\.figma-font-import-btn\s*\{[^}]*white-space:\s*nowrap/)
  })
})

describe('#4678 Figma Clipboard Cross-App Interop', () => {
  test('Figma mode ordinary copy writes SVG and PNG alongside internal forma while keeping lossless paste', async () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    const frame = node('frame', 0, 0, 120, 80)
    frame.name = 'Card'
    const doc = blank('figma-copy')
    doc.nodes = { [frame.id]: frame }
    doc.pages[0].children = [frame.id]
    const editor = new Editor(doc)
    cleanups.push(() => editor.dispose())

    cleanups.push(setupDom())

    let written: { forma?: string; text?: string; svg?: string; image?: string } | undefined
    Object.defineProperty(window, 'coreDesktop', {
      configurable: true,
      writable: true,
      value: {
        version: 1,
        clipboard: {
          write: async (payload: typeof written) => {
            written = payload
            return { status: 'ok' as const }
          },
          read: async () => ({ status: 'ok' as const, ...(written ?? {}) }),
        },
      },
    })

    const fakeSvg = '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="80"><rect width="120" height="80" fill="#ffffff"/></svg>'
    const fakePng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg=='
    const renderSpy = vi.spyOn(clipboardExport, 'renderSketchClipboardRepresentations').mockResolvedValue({
      svg: fakeSvg,
      image: fakePng,
    })

    editor.select([frame.id])
    await dispatchEditorCommand(editor, 'copy', {})

    expect(renderSpy).toHaveBeenCalledTimes(1)
    expect(written?.forma).toBeTruthy()
    expect(written?.text).toBe('Card')
    expect(written?.svg).toBe(fakeSvg)
    expect(written?.image).toBe(fakePng)
  })

  test('clipboard-adapter prioritizes structured Figma/Forma text/html over fallback image/svg+xml', async () => {
    cleanups.push(setupDom())

    const figMeta = btoa(JSON.stringify({ fileKey: 'abc', pasteID: 1, dataType: 'scene' }))
    const figBuf = btoa('fig-kiwi-payload')
    const figmaHtml = `<span data-metadata="<!--(figmeta)${figMeta}(/figmeta)-->"></span><span data-buffer="<!--(figma)${figBuf}(/figma)-->"></span>`
    const fallbackSvg = '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"><rect width="20" height="20"/></svg>'

    const makeItem = (map: Record<string, string>) => ({
      types: Object.keys(map),
      getType: async (mime: string) => new Blob([map[mime]], { type: mime }),
    })

    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        read: async () => [makeItem({ 'image/svg+xml': fallbackSvg, 'text/html': figmaHtml })],
      },
    })
    const figmaResult = await readEditorClipboard()
    expect(figmaResult).toEqual({ figma: figBuf, figmaMeta: figMeta })

    // Plain web HTML + explicit image/svg+xml falls back to image/svg+xml.
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        read: async () => [makeItem({ 'text/html': '<div><p>Hello</p></div>', 'image/svg+xml': fallbackSvg })],
      },
    })
    const svgResult = await readEditorClipboard()
    expect(svgResult).toEqual({ svg: fallbackSvg })
  })
})

describe('#4680 ExportFramesPdfDialog auto-close & toast', () => {
  function pdfEditor() {
    const f1: DesignNode = node('frame', 0, 0, 200, 120)
    f1.name = 'Screen 1'
    const doc = blank('pdf-dialog')
    doc.nodes = { [f1.id]: f1 }
    doc.pages[0].children = [f1.id]
    const editor = new Editor(doc)
    cleanups.push(() => editor.dispose())
    return editor
  }

  test('closes dialog automatically and notifies editor on successful desktop save', async () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    const editor = pdfEditor()
    let closed = 0
    const teardownDom = setupDom()
    cleanups.push(teardownDom)
    Object.defineProperty(window, 'coreDesktop', {
      configurable: true,
      writable: true,
      value: {
        version: 1,
        exportProductFile: async () => ({ status: 'ok' as const, displayName: 'Slides.pdf' }),
      },
    })
    const container = document.createElement('div')
    document.body.appendChild(container)
    const root = createRoot(container)
    act(() => {
      root.render(<ExportFramesPdfDialog editor={editor} onClose={() => { closed += 1 }} />)
    })
    cleanups.push(() => {
      act(() => { root.unmount() })
      container.remove()
    })
    vi.spyOn(exportFramesPdf, 'exportFramesToPdfBook').mockResolvedValue({
      blob: new Blob([new Uint8Array([37, 80, 68, 70])], { type: 'application/pdf' }),
      name: 'Slides.pdf',
      pageCount: 1,
      vectorCount: 1,
      rasterFallbackCount: 0,
    })

    const submit = container.querySelector<HTMLButtonElement>('[data-testid="export-frames-pdf-submit"]')
    expect(submit).not.toBeNull()
    await act(async () => {
      submit?.click()
    })
    expect(closed).toBe(1)
    expect(editor.state.messagePresentation?.status.key).toBe('pdfFramesExported')
    expect(operationStatusText(editor.state.message, editor.state.messagePresentation, 'en')).toBe(
      'Exported Slides.pdf (1 page).',
    )
  })

  test('keeps dialog open when desktop save is cancelled or fails', async () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    const editor = pdfEditor()
    let closed = 0
    const teardownDom = setupDom()
    cleanups.push(teardownDom)
    let exportOutcome: { status: 'cancelled' } | { status: 'error'; message: string } = { status: 'cancelled' }
    Object.defineProperty(window, 'coreDesktop', {
      configurable: true,
      writable: true,
      value: {
        version: 1,
        exportProductFile: async () => exportOutcome,
      },
    })
    const container = document.createElement('div')
    document.body.appendChild(container)
    const root = createRoot(container)
    act(() => {
      root.render(<ExportFramesPdfDialog editor={editor} onClose={() => { closed += 1 }} />)
    })
    cleanups.push(() => {
      act(() => { root.unmount() })
      container.remove()
    })
    vi.spyOn(exportFramesPdf, 'exportFramesToPdfBook').mockResolvedValue({
      blob: new Blob([new Uint8Array([37, 80, 68, 70])], { type: 'application/pdf' }),
      name: 'Slides.pdf',
      pageCount: 1,
      vectorCount: 1,
      rasterFallbackCount: 0,
    })

    const submit = container.querySelector<HTMLButtonElement>('[data-testid="export-frames-pdf-submit"]')
    await act(async () => {
      submit?.click()
    })
    expect(closed).toBe(0)

    // Failure keeps dialog open with visible error status.
    exportOutcome = { status: 'error', message: 'Disk full' }
    await act(async () => {
      submit?.click()
    })
    expect(closed).toBe(0)
    expect(container.textContent).toContain('Disk full')
  })
})
