// @vitest-environment jsdom
import { act, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Editor } from './engine'
import { blank, defaultTextStyle, node, paint, stroke, validateDocument } from './model'
import { emptySystem } from './design-system'
import { applyWholeTextStyle } from './text'
import { interfacePreference } from './interface-preference'
import { Inspector } from './Inspector'
import { PendingEditContext } from './pending-edit-context'
import { installTestGlobals } from './test-dom'
import { MultiSelectionInspector } from './MultiSelectionInspector'
import { dispatchEditorCommand } from './editor-commands'
import { applyCanvasBoldItalicToggle } from './font-style-toggle'
import { adjustTextNode } from './figma-text-shortcuts'
import { parseRichTextHtml, parseRichTextRtf, type ParsedRichText } from './rich-text-paste'
import { bindInlineTypography } from './sketch-typography'
import { canSketchConvertToOutlines, sketchConvertToOutlines } from './sketch-flatten-bitmap'
import { geometry_json } from './generated/design-kernel/design_kernel'
import {
  applyAssetTextStyle, type Typography,
} from './sketch-shared-style'
import {
  captureTextStyle, isSketchTextStyleOverridden, keepSketchTextStyleEdit,
  resetSketchTextStyle, updateSketchTextStyle,
} from './sketch-text-style'
import { inheritSketchTypography } from './sketch-library-resources'
import { replacementSelection, replaceSketchSelection } from './sketch-replace-selection'
import { unmatchedEditableSourceFonts, pruneNonEmbeddedFontReferences } from './font-management'
import { applyFontSubstitutions } from './font-substitution'
import type { FontDecision } from './font-substitution'

let mounted: { host: HTMLDivElement; root: Root } | null = null
function mount(element: ReactElement) {
  installTestGlobals({ IS_REACT_ACT_ENVIRONMENT: true })
  if (mounted) {
    act(() => mounted!.root.unmount())
    mounted.host.remove()
  }
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  act(() => root.render(element))
  mounted = { host, root }
  return { host, root }
}
afterEach(() => {
  if (mounted) {
    act(() => mounted!.root.unmount())
    mounted.host.remove()
    mounted = null
  }
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function makeStyleDoc() {
  const doc = blank('Text Style 5261')
  doc.schemaVersion = 40
  doc.designSystem = emptySystem()
  const t1 = node('text', 20, 20, 200, 40)
  t1.name = 'Headline'
  t1.text = 'Hello'
  t1.fontSize = 16
  t1.textStyle = { ...defaultTextStyle(), weight: 400, align: 'start', letterSpacing: 0 }
  t1.fills = [paint('#112233')]
  const t2 = node('text', 20, 80, 200, 40)
  t2.name = 'Body'
  t2.text = 'World'
  t2.fontSize = 16
  t2.textStyle = { ...defaultTextStyle(), weight: 400, align: 'start', letterSpacing: 0 }
  t2.fills = [paint('#112233')]
  doc.nodes[t1.id] = t1
  doc.nodes[t2.id] = t2
  doc.pages[0].children = [t1.id, t2.id]
  doc.designSystem.styles.body = {
    name: 'Body', kind: 'text',
    value: { ...defaultTextStyle(), fontSize: 16, weight: 400, align: 'start', letterSpacing: 0, color: '#112233' } as Typography,
  }
  return { doc, t1, t2 }
}

describe('#5261 Sketch text styles, inspector, override marker and rich paste', () => {
  it('keeps local Sketch text style overrides linked and resets/updates through the shared definition', () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const { doc, t1, t2 } = makeStyleDoc()
    t1.styleRefs = { textStyle: 'body' }
    t2.styleRefs = { textStyle: 'body' }
    const editor = new Editor(doc)
    try {
      editor.select([t1.id])
      editor.updateProperties([t1.id], n => {
        n.fontSize = 24
        n.textStyle = { ...n.textStyle!, weight: 700, align: 'center', letterSpacing: 2 }
      }, '修改文字排版')
      const overridden = editor.state.doc.nodes[t1.id]
      expect(overridden.styleRefs?.textStyle).toBe('body')
      expect(overridden.sketchTextStyleOverridden).toBe(true)
      expect(overridden.fontSize).toBe(24)
      expect(overridden.textStyle).toMatchObject({ weight: 700, align: 'center', letterSpacing: 2 })
      expect(isSketchTextStyleOverridden(editor.state.doc, overridden)).toBe(true)

      expect(resetSketchTextStyle(editor)).toBe(true)
      const reset = editor.state.doc.nodes[t1.id]
      expect(reset.sketchTextStyleOverridden).toBeUndefined()
      expect(reset.styleRefs?.textStyle).toBe('body')
      expect(reset.fontSize).toBe(16)
      expect(reset.textStyle).toMatchObject({ weight: 400, align: 'start', letterSpacing: 0 })

      editor.updateProperties([t1.id], n => { n.fontSize = 24; n.textStyle = { ...n.textStyle!, weight: 700 } }, '修改文字排版')
      expect(updateSketchTextStyle(editor)).toBe(true)
      expect(editor.state.doc.nodes[t1.id].sketchTextStyleOverridden).toBeUndefined()
      expect(editor.state.doc.nodes[t2.id]).toMatchObject({ fontSize: 24 })
      expect(editor.state.doc.nodes[t2.id].textStyle?.weight).toBe(700)
      expect((editor.state.doc.designSystem?.styles.body.value as Typography).fontSize).toBe(24)
    } finally {
      editor.dispose()
    }
  })

  it('applies and captures vertical alignment, clears run overrides, inherit flags and replace color', () => {
    const { doc, t1 } = makeStyleDoc()
    const target = structuredClone(t1)
    target.fontSize = 12
    target.textStyle = { ...defaultTextStyle(), align: 'end', verticalAlign: 'center' }
    target.fills = [paint('#0000ff')]
    target.textRuns = [
      { start: 0, end: 2, fontSize: 14, weight: 300, italic: true, color: '#ff0000' },
      { start: 2, end: 5, fontSize: 18, weight: 600 },
    ]
    const shared: Typography = {
      ...defaultTextStyle(), fontSize: 20, weight: 700, align: 'center', verticalAlign: 'top',
      letterSpacing: 1, color: '#00aa00', underline: true, strikethrough: true,
      includeColor: true, includeAlignment: true,
    }
    applyAssetTextStyle(doc, target, 'body', shared)
    expect(target.fontSize).toBe(20)
    expect(target.textStyle?.verticalAlign).toBe('top')
    expect(target.textStyle?.align).toBe('center')
    expect(target.fills[0].color).toBe('#00aa00')
    expect(target.textRuns?.every(run => run.fontSize === undefined && run.weight === undefined && run.italic === undefined)).toBe(true)
    expect(target.textRuns?.every(run => run.underline && run.strikethrough)).toBe(true)
    const captured = captureTextStyle(target, 'Captured')
    expect((captured.value as Typography).underline).toBe(true)
    expect((captured.value as Typography).strikethrough).toBe(true)

    const node2 = node('text', 0, 0, 120, 30)
    node2.text = 'Hi'
    node2.fills = [paint('#00aa00')]
    node2.textStyle = { ...defaultTextStyle(), italic: false, textCase: 'original', align: 'start' }
    inheritSketchTypography(node2, {
      color: '#ff0000', includeColor: false, italic: false, textCase: 'original',
      align: 'start', includeAlignment: true, fontSize: 16, weight: 400,
    }, {
      color: '#0000ff', includeColor: true, italic: true, textCase: 'upper',
      align: 'center', includeAlignment: true, fontSize: 16, weight: 400,
    })
    expect(node2.textStyle?.italic).toBe(true)
    expect(node2.textStyle?.textCase).toBe('upper')
    expect(node2.fills[0].color).toBe('#0000ff')
    node2.styleRefs = { textStyle: 'body' }
    doc.designSystem!.styles.body.value = { ...defaultTextStyle(), italic: true, textCase: 'upper', align: 'center', color: '#0000ff' } as Typography
    expect(isSketchTextStyleOverridden(doc, node2)).toBe(false)
    node2.textStyle = { ...node2.textStyle!, italic: false }
    expect(isSketchTextStyleOverridden(doc, node2)).toBe(true)

    // Replace Text Style applies color and font size.
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const replaceDoc = blank('Replace')
    replaceDoc.schemaVersion = 40
    replaceDoc.designSystem = emptySystem()
    replaceDoc.designSystem.styles.red = { name: 'Red', kind: 'text', value: { ...defaultTextStyle(), fontSize: 16, color: '#ff0000' } as Typography }
    replaceDoc.designSystem.styles.blue = { name: 'Blue', kind: 'text', value: { ...defaultTextStyle(), fontSize: 24, color: '#0000ff' } as Typography }
    const text = node('text', 0, 0, 100, 30)
    text.text = 'A'
    text.fontSize = 16
    text.textStyle = { ...defaultTextStyle(), wrap: false }
    text.fills = [paint('#ff0000')]
    text.styleRefs = { textStyle: 'red' }
    replaceDoc.nodes[text.id] = text
    replaceDoc.pages[0].children = [text.id]
    const editor = new Editor(replaceDoc)
    try {
      editor.select([text.id])
      const targetSelection = replacementSelection(editor, 'text')!
      expect(replaceSketchSelection(editor, targetSelection, 'blue')).toBeUndefined()
      expect(editor.state.doc.nodes[text.id].fills[0].color).toBe('#0000ff')
      expect(editor.state.doc.nodes[text.id].fontSize).toBe(24)
    } finally {
      editor.dispose()
    }
  })

  it('renders Sketch underline/strikethrough controls and preserves AppKit line metrics on line-height edits', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const doc = blank('Sketch decoration')
    doc.schemaVersion = 40
    const text = node('text', 0, 0, 180, 40)
    text.text = 'Decorated'
    text.fontSize = 18
    text.textStyle = { ...defaultTextStyle(), lineHeightAuto: true, lineBoxBaseline: 'sketch-font-leading' }
    text.fills = [paint('#111111')]
    doc.nodes[text.id] = text
    doc.pages[0].children = [text.id]
    const editor = new Editor(doc)
    try {
      editor.select([text.id])
      const { host } = mount(<PendingEditContext.Provider value={editor}><Inspector editor={editor} /></PendingEditContext.Provider>)
      expect(host.querySelector('[data-testid="text-decoration-controls"]')).toBeTruthy()
      const underline = host.querySelector<HTMLButtonElement>('button[aria-label="Underline"]')!
      const strike = host.querySelector<HTMLButtonElement>('button[aria-label="Strikethrough"]')!
      await act(async () => { underline.click() })
      expect(editor.state.doc.nodes[text.id].textRuns?.some(run => run.underline)).toBe(true)
      await act(async () => { strike.click() })
      expect(editor.state.doc.nodes[text.id].textRuns?.some(run => run.strikethrough)).toBe(true)

      const node2 = structuredClone(editor.state.doc.nodes[text.id])
      adjustTextNode(node2, 'increase-line-height', 'all', 'sketch')
      expect(node2.textStyle?.lineBoxBaseline).toBe('sketch-font-leading')
      const toolbarNode = node('text', 0, 0, 100, 30)
      toolbarNode.text = 'A'
      toolbarNode.textStyle = { ...defaultTextStyle(), lineHeightAuto: true, lineBoxBaseline: 'sketch-font-leading' }
      applyWholeTextStyle(toolbarNode, { lineHeightAuto: true })
      expect(toolbarNode.textStyle?.lineBoxBaseline).toBe('sketch-font-leading')
    } finally {
      editor.dispose()
    }
  })

  it('blocks bold/italic/underline mutations under a locked parent and exposes Sketch Text menu Strikethrough', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const doc = blank('Locked parent')
    doc.schemaVersion = 40
    const group = node('group', 0, 0, 200, 60)
    group.locked = true
    const text = node('text', 10, 10, 160, 30)
    text.text = 'Protected'
    text.fontSize = 16
    text.textStyle = defaultTextStyle()
    text.fills = [paint('#000000')]
    group.children = [text.id]
    doc.nodes[group.id] = group
    doc.nodes[text.id] = text
    doc.pages[0].children = [group.id]
    const editor = new Editor(doc)
    try {
      expect(applyCanvasBoldItalicToggle(editor, [text.id], 'bold', '粗体')).toBe(false)
      expect(applyCanvasBoldItalicToggle(editor, [text.id], 'italic', '斜体')).toBe(false)
      await dispatchEditorCommand(editor, 'text-underline')
      await dispatchEditorCommand(editor, 'text-strikethrough')
      expect(editor.state.doc.nodes[text.id].textStyle?.weight).toBe(400)
      expect(editor.state.doc.nodes[text.id].textRuns?.some(run => run.underline || run.strikethrough || run.italic) ?? false).toBe(false)
      const menus = (await import('./app-menu-bar')).buildAppMenuBarModel('sketch')
      expect(JSON.stringify(menus)).toContain('text-strikethrough')
    } finally {
      editor.dispose()
    }
  })

  it('renders Sketch multi-selection text style, px/Auto line height and list options; linked font edits keep the style link', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const { doc, t1, t2 } = makeStyleDoc()
    t1.styleRefs = { textStyle: 'body' }
    const editor = new Editor(doc)
    try {
      editor.select([t1.id, t2.id])
      const { host } = mount(
        <PendingEditContext.Provider value={editor}>
          <MultiSelectionInspector editor={editor} nodes={[editor.state.doc.nodes[t1.id], editor.state.doc.nodes[t2.id]]} />
        </PendingEditContext.Provider>,
      )
      expect(host.querySelector('[data-testid="multi-sketch-text-style-select"]')).toBeTruthy()
      expect(host.querySelector('[data-testid="data-layer-list-type"]')).toBeTruthy()
      expect(host.querySelector('[data-testid="multi-line-height-mode"]')).toBeTruthy()
      expect(host.querySelector('button[role="combobox"][data-layer-typeface]')).toBeTruthy()

      await act(async () => { host.querySelector<HTMLButtonElement>('[data-testid="multi-sketch-text-style-select"]')!.click() })
      await act(async () => { document.querySelector<HTMLButtonElement>('[role="listbox"] [role="option"][data-value="body"]')!.click() })
      expect(editor.state.doc.nodes[t1.id].styleRefs?.textStyle).toBe('body')
      expect(editor.state.doc.nodes[t2.id].styleRefs?.textStyle).toBe('body')

      await act(async () => { host.querySelector<HTMLButtonElement>('[data-testid="multi-line-height-mode"]')!.click() })
      await act(async () => { document.querySelector<HTMLButtonElement>('[role="listbox"] [role="option"][data-value="auto"]')!.click() })
      expect(editor.state.doc.nodes[t1.id].textStyle?.lineHeightAuto).toBe(true)
      expect(editor.state.doc.nodes[t2.id].textStyle?.lineHeightAuto).toBe(true)
      await act(async () => { host.querySelector<HTMLButtonElement>('[data-testid="multi-line-height-mode"]')!.click() })
      await act(async () => { document.querySelector<HTMLButtonElement>('[role="listbox"] [role="option"][data-value="pixels"]')!.click() })
      expect(editor.state.doc.nodes[t1.id].textStyle?.lineHeightPixels).toBeGreaterThan(0)

      await act(async () => { host.querySelector<HTMLButtonElement>('[data-testid="data-layer-list-type"]')!.click() })
      await act(async () => { document.querySelector<HTMLButtonElement>('[role="listbox"] [role="option"][data-value="bullet"]')!.click() })
      expect(editor.state.doc.nodes[t1.id].textStyle?.list).toBe('bullet')

      // Changing a linked font in Sketch keeps the style reference and marks a local override.
      editor.updateProperties([t1.id], n => {
        n.styleRefs = { textStyle: 'body' }
        n.textStyle = { ...n.textStyle!, fontId: 'default' }
      }, '修改文字排版')
      const before = editor.state.doc.nodes[t1.id]
      const moved = structuredClone(before)
      moved.sketchTextStyleOverridden = true
      moved.fontSize = 30
      const copy = structuredClone(before)
      keepSketchTextStyleEdit({ ...editor.state.doc, designSystem: editor.state.doc.designSystem }, moved, copy)
      expect(moved.sketchTextStyleOverridden).toBe(true)
    } finally {
      editor.dispose()
    }
  })

  it('pastes HTML and RTF rich text on the canvas and parses inline rich clipboard data', async () => {
    const item = (values: Record<string, unknown>) => ({
      types: Object.keys(values),
      getType: vi.fn(async (type: string) => new Blob([String(values[type])], { type })),
    })
    const editor = new Editor(blank('Rich paste'))
    try {
      installTestGlobals({ navigator: { clipboard: { read: async () => [item({
        'text/html': '<b>Bold</b><i>Italic</i><u>Under</u><s>Strike</s>',
        'text/plain': 'BoldItalicUnderStrike',
      })] } } })
      await dispatchEditorCommand(editor, 'paste-as-rich-text')
      const pasted = editor.state.doc.nodes[editor.state.selection[0]]
      expect(pasted.kind).toBe('text')
      expect(pasted.text).toBe('BoldItalicUnderStrike')
      expect(pasted.textRuns).toEqual(expect.arrayContaining([
        expect.objectContaining({ weight: 700 }),
        expect.objectContaining({ italic: true }),
        expect.objectContaining({ underline: true }),
        expect.objectContaining({ strikethrough: true }),
      ]))
      editor.undo()

      installTestGlobals({ navigator: { clipboard: { read: async () => [item({
        'text/rtf': '{\\rtf1\\ansi \\b Bold\\b0  \\i Italic\\i0}',
      })] } } })
      await dispatchEditorCommand(editor, 'paste-as-rich-text')
      const rtf = editor.state.doc.nodes[editor.state.selection[0]]
      expect(rtf.kind).toBe('text')
      expect(rtf.text).toContain('Bold')
      expect(rtf.textRuns?.some(run => run.weight === 700)).toBe(true)
      expect(rtf.textRuns?.some(run => run.italic)).toBe(true)

      expect(parseRichTextHtml('<p><strong>Bold</strong> <em>Italic</em></p>')?.text).toBe('Bold Italic')
      expect(parseRichTextRtf('{\\rtf1\\ansi {\\b Bold} {\\i Italic}}')?.text).toContain('Bold')
      expect(parseRichTextRtf('{\\rtf1{\\*\\generator Test;}\\b Bold}')?.text).toBe('Bold')

      const field = document.createElement('textarea')
      document.body.append(field)
      field.focus()
      const inline: { parsed?: ParsedRichText } = {}
      const unbind = bindInlineTypography(editor, {
        field, apply: () => false,
        pasteRichText: parsed => { inline.parsed = parsed; return true },
      })
      try {
        installTestGlobals({ navigator: { clipboard: { read: async () => [item({ 'text/html': '<b>Inline</b>' })] } } })
        const version = editor.state.version
        await dispatchEditorCommand(editor, 'paste-as-rich-text')
        expect(inline.parsed?.text).toBe('Inline')
        expect(inline.parsed?.runs[0]).toMatchObject({ start: 0, end: 6, weight: 700 })
        expect(editor.state.version).toBe(version)
      } finally {
        unbind()
        field.remove()
      }
    } finally {
      editor.dispose()
    }
  })

  it('converts mixed text and stroked vectors to outlines and updates multi-color group bounds', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const doc = blank('Mixed outlines')
    doc.schemaVersion = 40
    const text = node('text', 0, 0, 240, 60)
    text.text = 'Hi'
    text.fontSize = 28
    text.textStyle = defaultTextStyle()
    text.fills = [paint('#000000')]
    const shape = node('rectangle', 260, 0, 80, 40)
    shape.fills = []
    shape.strokes = [stroke('#ff0000', 2)]
    doc.nodes[text.id] = text
    doc.nodes[shape.id] = shape
    doc.pages[0].children = [text.id, shape.id]
    const editor = new Editor(doc)
    Object.assign(editor, {
      runGeometry: async (payload: unknown) => JSON.parse(geometry_json(JSON.stringify(payload))),
    })
    try {
      editor.select([text.id, shape.id])
      expect(canSketchConvertToOutlines(editor)).toBe(true)
      await sketchConvertToOutlines(editor)
      const convertedText = editor.state.doc.nodes[text.id]
      expect(convertedText.kind).toBe('vector')
      expect(editor.state.selection.some(id => editor.state.doc.nodes[id]?.kind === 'vector')).toBe(true)
      expect(editor.state.doc.nodes[shape.id]?.kind === 'vector' || editor.state.selection.some(id => id !== text.id)).toBe(true)

      const rich = blank('Multi color bounds')
      rich.schemaVersion = 40
      const multi = node('text', 10, 20, 240, 60)
      multi.text = 'Hello World'
      multi.fontSize = 28
      multi.textStyle = defaultTextStyle()
      multi.fills = [paint('#000000')]
      multi.textRuns = [{ start: 6, end: 11, color: '#ff0000' }]
      rich.nodes[multi.id] = multi
      rich.pages[0].children = [multi.id]
      const richEditor = new Editor(rich)
      try {
        richEditor.select([multi.id])
        await sketchConvertToOutlines(richEditor)
        const group = richEditor.state.doc.nodes[multi.id]
        expect(group.kind).toBe('group')
        expect(group.width).not.toBe(240)
        const children = group.children.map(id => richEditor.state.doc.nodes[id])
        expect(group.width).toBeGreaterThan(0)
        expect(children.every(child => child.kind === 'vector')).toBe(true)
      } finally { richEditor.dispose() }
    } finally {
      editor.dispose()
    }
  })

  it('#5367 local detach preserves the shared definition, locked linked layer and source metadata', () => {
    const doc = blank('Detach missing local font')
    doc.schemaVersion = 40
    doc.designSystem = emptySystem()
    const textStyle = { ...defaultTextStyle(), fontId: 'default' }
    doc.designSystem.styles.body = { name: 'Body', kind: 'text', value: { ...textStyle } }
    const editable = node('text', 0, 0, 100, 30)
    const locked = node('text', 0, 40, 100, 30)
    for (const text of [editable, locked]) {
      text.text = 'Missing'
      text.textStyle = { ...textStyle }
      text.styleRefs = { textStyle: 'body' }
      doc.nodes[text.id] = text
      doc.pages[0].children.push(text.id)
    }
    locked.locked = true
    doc.designSystem.fontSources = {
      [editable.id]: { style: 'Missing Shared' }, [locked.id]: { style: 'Missing Shared' },
    }
    doc.designSystem.sketchContainers = {
      sharedStyleFidelity: { body: { model: { value: { ...textStyle, fontId: 'Missing Shared' } } } },
      nonEmbeddedFontReferences: [{ _class: 'fontReference', fontFamilyName: 'Missing Shared', postscriptNames: ['Missing Shared'] }],
    }
    const styleBefore = structuredClone(doc.designSystem.styles.body)
    const lockedBefore = structuredClone(locked)
    const containersBefore = structuredClone(doc.designSystem.sketchContainers)
    const applied = applyFontSubstitutions(doc, [{ name: 'Missing Shared', fontId: 'default', weight: 700 }], { detachSharedStyle: true })
    expect(applied.changedNodes).toBe(1)
    expect(editable.styleRefs?.textStyle).toBeUndefined()
    expect(editable.textStyle?.weight).toBe(700)
    expect(locked).toEqual(lockedBefore)
    expect(doc.designSystem.styles.body).toEqual(styleBefore)
    expect(doc.designSystem.sketchContainers).toEqual(containersBefore)
    expect(unmatchedEditableSourceFonts(doc)).toContain('Missing Shared')
  })

  it('detects/replaces shared-style missing fonts, clears variations and prunes nonEmbedded references', () => {
    const doc = blank('Missing shared font')
    doc.schemaVersion = 40
    doc.designSystem = emptySystem()
    const value: Typography = { ...defaultTextStyle(), fontId: 'default', variations: [{ tag: 'wdth', value: 75 }] } as Typography
    doc.designSystem.styles.body = { name: 'Body', kind: 'text', value }
    doc.designSystem.sketchContainers = {
      sharedStyleFidelity: { body: { model: { value: { fontId: 'Missing Shared', variations: [{ tag: 'wdth', value: 75 }] } } } },
      nonEmbeddedFontReferences: [
        { _class: 'fontReference', fontFamilyName: 'Other', postscriptNames: ['Other-Regular'] },
        { _class: 'fontReference', fontFamilyName: 'Missing Shared', postscriptNames: ['Missing Shared'] },
      ],
    }
    expect(unmatchedEditableSourceFonts(doc)).toContain('Missing Shared')
    const decision: FontDecision = { name: 'Missing Shared', fontId: 'default', weight: 700, italic: true }
    const detached = structuredClone(doc)
    const detachedResult = applyFontSubstitutions(detached, [decision], { detachSharedStyle: true })
    expect(detachedResult.changedReferences).toBe(0)
    expect(unmatchedEditableSourceFonts(detached)).toContain('Missing Shared')
    expect(detached.designSystem?.styles.body.value).toEqual(doc.designSystem.styles.body.value)
    expect(detached.designSystem?.sketchContainers).toEqual(doc.designSystem.sketchContainers)
    const applied = applyFontSubstitutions(doc, [decision])
    expect(applied.changedReferences).toBeGreaterThan(0)
    expect(unmatchedEditableSourceFonts(doc)).toEqual([])
    expect((doc.designSystem.styles.body.value as Typography).fontId).toBe('default')
    expect((doc.designSystem.styles.body.value as Typography).variations).toBeUndefined()
    expect((doc.designSystem.styles.body.value as Typography).weight).toBe(700)
    expect((doc.designSystem.styles.body.value as Typography).italic).toBe(true)
    expect((doc.designSystem.sketchContainers?.nonEmbeddedFontReferences as unknown[]).length).toBe(1)
    const remaining = { designSystem: doc.designSystem! }
    pruneNonEmbeddedFontReferences(remaining as typeof doc, ['Other-Regular'])
    expect(doc.designSystem.sketchContainers?.nonEmbeddedFontReferences).toBeUndefined()
  })
})
