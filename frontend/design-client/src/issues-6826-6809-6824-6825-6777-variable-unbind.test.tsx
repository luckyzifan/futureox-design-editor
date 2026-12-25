// Regression tests for #6826, #6809, #6824, #6825, and #6777:
// Real Rust WASM Editor transactions and lightweight TextStylePanel harness checks;
// no Electron window or GPU pixels are claimed here.
import React from 'react'
import { readFile } from 'node:fs/promises'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { Editor } from './engine'
import { blank, defaultLayout, defaultSizing, defaultTextStyle, node, paint, validateDocument, type DesignDocument } from './model'
import { emptySystem } from './design-system'
import { interfacePreference } from './interface-preference'
import { fitSelectionToPixelBounds, roundSelectionToPixels } from './sketch-pixel-alignment'
import { dispatchEditorCommand } from './editor-commands'
import { sketchConvertToOutlines } from './sketch-flatten-bitmap'
import { applySelectionFont, replaceFontReferences } from './font-management'
import { TextStylePanel } from './TextStylePanel'
import { MenuSelect } from './MenuSelect'
import { PropertyVariableSlot } from './PropertyVariableSlot'
import { applyFigmaTextShortcut, commitFigmaTextCommand } from './figma-text-shortcuts'
import { applyCanvasBoldItalicToggle } from './font-style-toggle'
import { dispatchEditorShortcut } from './editor-shortcuts'
import { editSketchTypography } from './sketch-typography'
import { FigmaFontStyleSelect } from './FigmaFontPicker'
import type { ShortcutContext, ShortcutKey } from './shortcut-profiles'

const editors: Editor[] = []
const macFigma: ShortcutContext = { profile: 'figma-like', platform: 'mac', uiMode: 'figma', keyboardLayout: 'us-qwerty' }

let notoFontData = ''
async function loadNotoFontData() {
  if (notoFontData) return notoFontData
  const bytes = new Uint8Array(await readFile(new URL('../public/fonts/NotoSansSC.ttf', import.meta.url)))
  let binary = ''
  for (let i = 0; i < bytes.length; i += 32768) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 32768))
  }
  notoFontData = btoa(binary)
  return notoFontData
}

function addVariable(
  doc: DesignDocument,
  id: string,
  name: string,
  kind: 'number' | 'color' | 'string' | 'boolean',
  value: number | string | boolean,
  scopes?: string[],
) {
  doc.designSystem ??= emptySystem()
  if (!doc.designSystem.collections.c1) {
    doc.designSystem.collections.c1 = { name: 'Tokens', modes: ['m1'], defaultMode: 'm1' }
    doc.designSystem.activeModes.c1 = 'm1'
  }
  doc.designSystem.variables[id] = {
    name,
    collection: 'c1',
    kind,
    values: { m1: value },
    ...(scopes ? { scopes } : {}),
  }
  if (doc.schemaVersion < 4) doc.schemaVersion = 4
}

function makeEditor(doc: DesignDocument): Editor {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

function shortcutKey(
  value: string,
  code: string,
  overrides: Partial<ShortcutKey> = {},
): ShortcutKey & { target: EventTarget | null; preventDefault(): void } {
  return {
    key: value,
    code,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    shiftKey: false,
    repeat: false,
    isComposing: false,
    defaultPrevented: false,
    target: null,
    preventDefault() {},
    ...overrides,
  }
}

function harness() {
  const slots: unknown[] = []
  const effects: { fn: () => unknown; index: number }[] = []
  const layouts: { fn: () => unknown; index: number; cleanup?: () => void }[] = []
  let cursor = 0
  const hooks = {
    useContext() { cursor++; return undefined },
    useCallback(fn: (...args: unknown[]) => unknown) {
      const i = cursor++
      slots[i] ??= fn
      return slots[i]
    },
    useState(init: unknown) {
      const i = cursor++
      if (!(i in slots)) slots[i] = typeof init === 'function' ? (init as () => unknown)() : init
      return [slots[i], (v: unknown) => { slots[i] = typeof v === 'function' ? (v as (prev: unknown) => unknown)(slots[i]) : v }]
    },
    useRef(init: unknown) {
      const i = cursor++
      slots[i] ??= { current: init }
      return slots[i]
    },
    useMemo(fn: () => unknown) { cursor++; return fn() },
    useSyncExternalStore(_: unknown, snapshot: () => unknown) { cursor++; return snapshot() },
    useLayoutEffect(fn: () => unknown, deps?: unknown[]) {
      const i = cursor++
      const old = slots[i] as { deps?: unknown[]; cleanup?: () => void } | undefined
      if (!old || !deps || !old.deps || deps.some((v, j) => !Object.is(v, old.deps?.[j]))) {
        slots[i] = { deps }
        layouts.push({ fn, index: i, cleanup: old?.cleanup })
      }
    },
    useEffect(fn: () => unknown, deps?: unknown[]) {
      const i = cursor++
      const old = slots[i] as { deps?: unknown[]; cleanup?: () => void } | undefined
      if (!old || !deps || !old.deps || deps.some((v, j) => !Object.is(v, old.deps?.[j]))) {
        old?.cleanup?.()
        slots[i] = { deps }
        effects.push({ fn, index: i })
      }
    },
  }
  const internals = (React as unknown as { __CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE: { H: unknown } })
    .__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE
  return {
    render(fn: () => unknown) {
      cursor = 0
      const previous = internals.H
      internals.H = hooks
      let tree: unknown
      try { tree = fn() } finally { internals.H = previous }
      for (const { fn: run, index, cleanup } of layouts.splice(0)) {
        cleanup?.()
        ;(slots[index] as { cleanup?: () => void }).cleanup = run() as (() => void) | undefined
      }
      return tree
    },
    unmount() {
      for (const slot of slots) (slot as { cleanup?: () => void } | undefined)?.cleanup?.()
    },
  }
}

function findElement(tree: unknown, predicate: (value: { type?: unknown; props?: Record<string, unknown> }) => boolean): { type?: unknown; props?: Record<string, unknown> } | undefined {
  if (!tree || typeof tree !== 'object') return undefined
  const el = tree as { type?: unknown; props?: Record<string, unknown> }
  if (predicate(el)) return el
  const children = [el.props?.children].flat(Infinity)
  for (const child of children) {
    const found = findElement(child, predicate)
    if (found) return found
  }
  return undefined
}

beforeEach(() => {
  interfacePreference.reset()
})

afterEach(() => {
  editors.splice(0).forEach(editor => editor.dispose())
  interfacePreference.reset()
})

// ── #6826: Pixel Alignment (Round to Pixel & Fit Selection to Pixel Bounds) ──

test('#6826 roundSelectionToPixels and fitSelectionToPixelBounds unbind changed width/height variables atomically', () => {
  const doc = blank('Pixel alignment vars')
  addVariable(doc, 'vW', 'FracW', 'number', 100.4)
  addVariable(doc, 'vH', 'FracH', 'number', 50.6)
  addVariable(doc, 'vOp', 'HalfOp', 'number', 0.8)

  const roundRect = node('rectangle', 40.4, 340.6, 100.4, 50.6)
  roundRect.name = 'FracRectRound'
  roundRect.bindings = { width: 'vW', height: 'vH', opacity: 'vOp' }

  const fitRect = node('rectangle', 200.4, 340.6, 100.4, 50.6)
  fitRect.name = 'FracRectFit'
  fitRect.bindings = { width: 'vW', height: 'vH' }

  doc.nodes[roundRect.id] = roundRect
  doc.nodes[fitRect.id] = fitRect
  doc.pages[0].children = [roundRect.id, fitRect.id]

  const editor = makeEditor(doc)
  const initial = editor.state.doc

  editor.select([roundRect.id])
  roundSelectionToPixels(editor)
  const rounded = editor.state.doc.nodes[roundRect.id]
  expect(rounded.transform[4]).toBe(40)
  expect(rounded.transform[5]).toBe(341)
  expect(rounded.width).toBe(100)
  expect(rounded.height).toBe(51)
  expect(rounded.bindings).toEqual({ opacity: 'vOp' })
  editor.undo()
  expect(editor.state.doc).toEqual(initial)

  editor.select([fitRect.id])
  fitSelectionToPixelBounds(editor)
  const fitted = editor.state.doc.nodes[fitRect.id]
  expect(fitted.transform[4]).toBe(200)
  expect(fitted.transform[5]).toBe(340)
  expect(fitted.width).toBeCloseTo(101, 6)
  expect(fitted.height).toBeCloseTo(52, 6)
  expect(fitted.bindings).toBeUndefined()
  editor.undo()
  expect(editor.state.doc).toEqual(initial)
})

test('#6826 pixel alignment preserves width/height bindings on axes whose dimensions do not change', () => {
  const doc = blank('Pixel alignment selective unbind')
  addVariable(doc, 'vIntW', 'IntW', 'number', 100)
  addVariable(doc, 'vIntH', 'IntH', 'number', 50)
  addVariable(doc, 'vFracH', 'FracH', 'number', 50.6)

  const partial = node('rectangle', 40.4, 340.6, 100, 50.6)
  partial.bindings = { width: 'vIntW', height: 'vFracH' }

  const originOnly = node('rectangle', 40.4, 340.6, 100, 50)
  originOnly.bindings = { width: 'vIntW', height: 'vIntH' }

  doc.nodes[partial.id] = partial
  doc.nodes[originOnly.id] = originOnly
  doc.pages[0].children = [partial.id, originOnly.id]

  const editor = makeEditor(doc)

  editor.select([partial.id])
  roundSelectionToPixels(editor)
  expect(editor.state.doc.nodes[partial.id].width).toBe(100)
  expect(editor.state.doc.nodes[partial.id].height).toBe(51)
  expect(editor.state.doc.nodes[partial.id].bindings).toEqual({ width: 'vIntW' })

  editor.select([originOnly.id])
  roundSelectionToPixels(editor)
  expect(editor.state.doc.nodes[originOnly.id].transform[4]).toBe(40)
  expect(editor.state.doc.nodes[originOnly.id].transform[5]).toBe(341)
  expect(editor.state.doc.nodes[originOnly.id].width).toBe(100)
  expect(editor.state.doc.nodes[originOnly.id].height).toBe(50)
  expect(editor.state.doc.nodes[originOnly.id].bindings).toEqual({ width: 'vIntW', height: 'vIntH' })
})

// ── #6809: Fit to Content (executeFitFrameContent) ───────────────────────────

test('#6809 fit-frame-content on a bound frame shrinks without teleporting and supports single-axis fit + undo', async () => {
  interfacePreference.set({ uiMode: 'sketch' })
  const doc = blank('Fit frame bound')
  addVariable(doc, 'vFitW', 'FitW', 'number', 320)
  addVariable(doc, 'vFitH', 'FitH', 'number', 200)

  const frame = node('frame', 40, 360, 320, 200)
  frame.name = 'BoundFitFrame'
  frame.bindings = { width: 'vFitW', height: 'vFitH' }

  const child = node('rectangle', 60, 70, 90, 60)
  child.name = 'FitChild'
  frame.children = [child.id]

  doc.nodes[frame.id] = frame
  doc.nodes[child.id] = child
  doc.pages[0].children = [frame.id]

  const editor = makeEditor(doc)
  const initial = editor.state.doc
  editor.select([frame.id])

  // Single-axis width fit unbinds only width and keeps height bound.
  await dispatchEditorCommand(editor, 'fit-frame-width')
  const widthFitted = editor.state.doc.nodes[frame.id]
  expect(widthFitted.transform[4]).toBe(100)
  expect(widthFitted.transform[5]).toBe(360)
  expect(widthFitted.width).toBe(90)
  expect(widthFitted.height).toBe(200)
  expect(widthFitted.bindings).toEqual({ height: 'vFitH' })
  expect(editor.state.doc.nodes[child.id].transform[4]).toBe(0)
  expect(editor.state.doc.nodes[child.id].transform[5]).toBe(70)
  editor.undo()
  expect(editor.state.doc).toEqual(initial)

  // Full fit unbinds both axes and shrinks to child bounds cleanly.
  await dispatchEditorCommand(editor, 'fit-frame-content')
  const fitted = editor.state.doc.nodes[frame.id]
  expect(fitted.transform[4]).toBe(100)
  expect(fitted.transform[5]).toBe(430)
  expect(fitted.width).toBe(90)
  expect(fitted.height).toBe(60)
  expect(fitted.bindings).toBeUndefined()
  expect(editor.state.doc.nodes[child.id].transform[4]).toBe(0)
  expect(editor.state.doc.nodes[child.id].transform[5]).toBe(0)

  editor.undo()
  expect(editor.state.doc).toEqual(initial)
})

test('#6809 fit-frame-content unbinds width/height variables on auto-layout frames, text layers, and instances', async () => {
  interfacePreference.set({ uiMode: 'sketch' })
  const doc = blank('Fit AL text instance')
  addVariable(doc, 'vW', 'W', 'number', 400)
  addVariable(doc, 'vH', 'H', 'number', 200)

  const alFrame = node('frame', 20, 20, 400, 200)
  alFrame.layout = { ...defaultLayout(), mode: 'horizontal', padding: [10, 10, 10, 10] }
  alFrame.sizing = { ...defaultSizing(), width: 'fixed', height: 'fixed' }
  alFrame.bindings = { width: 'vW', height: 'vH' }
  const alChild = node('rectangle', 0, 0, 80, 40)
  alFrame.children = [alChild.id]

  const text = node('text', 20, 260, 400, 200)
  text.text = 'Bound text'
  text.textStyle = { ...defaultTextStyle(), wrap: true }
  text.sizing = { ...defaultSizing(), width: 'fixed', height: 'fixed' }
  text.bindings = { width: 'vW', height: 'vH' }

  const compFrame = node('frame', 500, 20, 320, 200)
  compFrame.layout = { ...defaultLayout(), mode: 'horizontal', padding: [10, 10, 10, 10] }
  const compChild = node('rectangle', 10, 10, 90, 60)
  compFrame.children = [compChild.id]

  doc.nodes[alFrame.id] = alFrame
  doc.nodes[alChild.id] = alChild
  doc.nodes[text.id] = text
  doc.nodes[compFrame.id] = compFrame
  doc.nodes[compChild.id] = compChild
  doc.pages[0].children = [alFrame.id, text.id, compFrame.id]

  const editor = makeEditor(doc)

  // Auto-layout frame: width-only fit unbinds width and keeps height.
  editor.select([alFrame.id])
  await dispatchEditorCommand(editor, 'fit-frame-width')
  expect(editor.state.doc.nodes[alFrame.id].sizing?.width).toBe('hug')
  expect(editor.state.doc.nodes[alFrame.id].bindings).toEqual({ height: 'vH' })
  await dispatchEditorCommand(editor, 'fit-frame-content')
  expect(editor.state.doc.nodes[alFrame.id].sizing).toMatchObject({ width: 'hug', height: 'hug' })
  expect(editor.state.doc.nodes[alFrame.id].bindings).toBeUndefined()

  // Even when already hugging, a stale width binding is still cleared by fit-frame-width.
  editor.change('stale hug width binding', draft => {
    draft.nodes[alFrame.id].bindings = { width: 'vW' }
  })
  await dispatchEditorCommand(editor, 'fit-frame-width')
  expect(editor.state.doc.nodes[alFrame.id].bindings).toBeUndefined()

  // Text layer: height-only fit keeps width binding; width fit forces height hug and unbinds both.
  editor.select([text.id])
  await dispatchEditorCommand(editor, 'fit-frame-height')
  expect(editor.state.doc.nodes[text.id].sizing).toMatchObject({ width: 'fixed', height: 'hug' })
  expect(editor.state.doc.nodes[text.id].bindings).toEqual({ width: 'vW' })
  await dispatchEditorCommand(editor, 'fit-frame-width')
  expect(editor.state.doc.nodes[text.id].sizing).toMatchObject({ width: 'hug', height: 'hug' })
  expect(editor.state.doc.nodes[text.id].bindings).toBeUndefined()

  // Component instance with bound width/height.
  editor.select([compFrame.id])
  const compId = editor.createComponent()
  const instanceId = editor.insertComponent(compId, { x: 500, y: 300 })
  editor.change('bind instance size', draft => {
    draft.nodes[instanceId].bindings = { width: 'vW', height: 'vH' }
  })
  expect(editor.state.doc.nodes[instanceId].width).toBe(400)
  expect(editor.state.doc.nodes[instanceId].height).toBe(200)
  editor.select([instanceId])
  await dispatchEditorCommand(editor, 'fit-frame-content')
  const fittedInst = editor.state.doc.nodes[instanceId]
  expect(fittedInst.width).toBe(110)
  expect(fittedInst.height).toBe(80)
  expect(fittedInst.bindings).toBeUndefined()
})

// ── #6824: Outline Text (clearOutlineSource / applyTextOutlines) ─────────────

test('#6824 outlining rich-text with textRuns.0.color and width/height bindings succeeds without distortion', async () => {
  const doc = blank('Outline bindings')
  addVariable(doc, 'vRunRed', 'RunRed', 'color', '#ef4444')
  addVariable(doc, 'vBoxW', 'TextBoxW', 'number', 240)
  addVariable(doc, 'vBoxH', 'TextBoxH', 'number', 120)
  addVariable(doc, 'vMinW', 'MinW', 'number', 180)
  addVariable(doc, 'vOpacity', 'TextOp', 'number', 0.75)

  const runText = node('text', 20, 20, 240, 60)
  runText.name = 'RunOutlineText'
  runText.text = 'Hello'
  runText.fontSize = 28
  runText.textStyle = defaultTextStyle()
  runText.fills = [paint('#000000')]
  runText.textRuns = [{ start: 0, end: 5, color: '#ef4444' }]
  runText.bindings = { 'textRuns.0.color': 'vRunRed' }

  const widthText = node('text', 20, 120, 240, 120)
  widthText.name = 'WidthOutlineText'
  widthText.text = 'Hi'
  widthText.fontSize = 28
  widthText.textStyle = defaultTextStyle()
  widthText.fills = [paint('#2563eb')]
  widthText.bindings = { width: 'vBoxW', height: 'vBoxH', 'sizing.minWidth': 'vMinW', opacity: 'vOpacity' }

  doc.nodes[runText.id] = runText
  doc.nodes[widthText.id] = widthText
  doc.pages[0].children = [runText.id, widthText.id]

  const editor = makeEditor(doc)
  const initial = editor.state.doc

  // 1. Single-span rich-text color variable must outline instead of failing with Binding property does not exist.
  editor.select([runText.id])
  await sketchConvertToOutlines(editor)
  const outlinedRun = editor.state.doc.nodes[runText.id]
  expect(outlinedRun.kind).toBe('vector')
  expect(outlinedRun.fills[0]?.color).toBe('#ef4444')
  expect(outlinedRun.textRuns).toBeUndefined()
  expect(outlinedRun.bindings).toBeUndefined()
  expect(() => validateDocument(structuredClone(editor.state.doc))).not.toThrow()

  // 2. Width/height-bound text must adopt compact glyph box instead of stretching to 240x120.
  editor.select([widthText.id])
  await sketchConvertToOutlines(editor)
  const outlinedWidth = editor.state.doc.nodes[widthText.id]
  expect(outlinedWidth.kind).toBe('vector')
  expect(outlinedWidth.width).toBeGreaterThan(5)
  expect(outlinedWidth.width).toBeLessThan(80)
  expect(outlinedWidth.height).toBeGreaterThan(5)
  expect(outlinedWidth.height).toBeLessThan(80)
  expect(outlinedWidth.bindings).toEqual({ opacity: 'vOpacity' })
  expect(() => validateDocument(structuredClone(editor.state.doc))).not.toThrow()

  editor.undo()
  editor.undo()
  expect(editor.state.doc).toEqual(initial)
})

test('#6824 outlining multicolor rich text clears textRuns, fills, width, height, and styleRefs on the group', async () => {
  const doc = blank('Outline multicolor bindings')
  addVariable(doc, 'vBaseColor', 'BaseColor', 'color', '#111111')
  addVariable(doc, 'vRunRed', 'RunRed', 'color', '#ef4444')
  addVariable(doc, 'vBoxW', 'BoxW', 'number', 300)
  addVariable(doc, 'vOpacity', 'Opacity', 'number', 0.6)
  doc.designSystem ??= emptySystem()
  doc.designSystem.styles.ts1 = { kind: 'text', name: 'Body', value: { fontId: 'default', fontSize: 28, weight: 400 } }

  const multi = node('text', 10, 10, 300, 60)
  multi.text = 'Hi Yo'
  multi.fontSize = 28
  multi.textStyle = defaultTextStyle()
  multi.fills = [paint('#111111')]
  multi.textRuns = [{ start: 3, end: 5, color: '#ef4444' }]
  multi.styleRefs = { textStyle: 'ts1' }
  multi.bindings = { 'fills.0.color': 'vBaseColor', 'textRuns.0.color': 'vRunRed', width: 'vBoxW', opacity: 'vOpacity' }
  doc.nodes[multi.id] = multi
  doc.pages[0].children = [multi.id]

  const editor = makeEditor(doc)
  editor.select([multi.id])
  await sketchConvertToOutlines(editor)

  const group = editor.state.doc.nodes[multi.id]
  expect(group.kind).toBe('group')
  expect(group.width).toBeLessThan(150)
  expect(group.bindings).toEqual({ opacity: 'vOpacity' })
  expect(group.styleRefs).toBeUndefined()
  expect(group.children.length).toBe(2)
  expect(() => validateDocument(structuredClone(editor.state.doc))).not.toThrow()
})

test('#6824 Figma Shift+Cmd+O outline command handles textRuns.0.color and width bindings without errors', async () => {
  const doc = blank('Outline command bindings')
  addVariable(doc, 'vRunRed', 'RunRed', 'color', '#ef4444')
  addVariable(doc, 'vBoxW', 'BoxW', 'number', 240)
  const t = node('text', 20, 20, 240, 60)
  t.text = 'Hi'
  t.fontSize = 28
  t.textStyle = defaultTextStyle()
  t.fills = [paint('#000000')]
  t.textRuns = [{ start: 0, end: 2, color: '#ef4444' }]
  t.bindings = { 'textRuns.0.color': 'vRunRed', width: 'vBoxW' }
  doc.nodes[t.id] = t
  doc.pages[0].children = [t.id]

  const editor = makeEditor(doc)
  editor.select([t.id])
  await editor.geometry('outline')
  const outlined = editor.state.doc.nodes[t.id]
  expect(outlined.kind).toBe('vector')
  expect(outlined.fills[0]?.color).toBe('#ef4444')
  expect(outlined.width).toBeLessThan(80)
  expect(outlined.bindings).toBeUndefined()
  expect(() => validateDocument(structuredClone(editor.state.doc))).not.toThrow()
})

// ── #6825: applySelectionFont & TextStylePanel typography variable unbind ────

test('#6825 applySelectionFont and replaceFontReferences unbind textStyle.fontId and textStyle.weight', async () => {
  const fontData = await loadNotoFontData()
  const doc = blank('Font variable unbind')
  doc.fonts = { 'custom-font': { family: 'Custom Sans', data: fontData } }
  addVariable(doc, 'vFont', 'BodyFont', 'string', 'default')
  addVariable(doc, 'vWeight', 'BodyWeight', 'number', 400)
  addVariable(doc, 'vLH', 'BodyLH', 'number', 1.5)
  addVariable(doc, 'vLS', 'BodyLS', 'number', 2)

  const t = node('text', 20, 20, 200, 40)
  t.text = 'BoundTypoText'
  t.fontSize = 16
  t.textStyle = { ...defaultTextStyle(), fontId: 'default', weight: 400, lineHeight: 1.5, letterSpacing: 2 }
  t.bindings = {
    'textStyle.fontId': 'vFont',
    'textStyle.weight': 'vWeight',
    'textStyle.lineHeight': 'vLH',
    'textStyle.letterSpacing': 'vLS',
  }
  doc.nodes[t.id] = t
  doc.pages[0].children = [t.id]

  const editor = makeEditor(doc)

  // Switching weight only unbinds textStyle.weight and keeps textStyle.fontId bound.
  const weightRes = applySelectionFont(editor, [t.id], 'default', { weight: 700, detachSharedStyle: true })
  expect(weightRes.status).toBe('committed')
  expect(editor.state.doc.nodes[t.id].textStyle?.weight).toBe(700)
  expect(editor.state.doc.nodes[t.id].bindings).toEqual({
    'textStyle.fontId': 'vFont',
    'textStyle.lineHeight': 'vLH',
    'textStyle.letterSpacing': 'vLS',
  })

  // Switching font family unbinds textStyle.fontId.
  const fontRes = applySelectionFont(editor, [t.id], 'custom-font', { detachSharedStyle: true })
  expect(fontRes.status).toBe('committed')
  expect(editor.state.doc.nodes[t.id].textStyle?.fontId).toBe('custom-font')
  expect(editor.state.doc.nodes[t.id].bindings).toEqual({
    'textStyle.lineHeight': 'vLH',
    'textStyle.letterSpacing': 'vLS',
  })

  // Batch font replacement also unbinds textStyle.fontId if bound to the replaced font.
  editor.change('bind custom-font', draft => {
    addVariable(draft, 'vFontCustom', 'CustomFont', 'string', 'custom-font')
    draft.nodes[t.id].bindings = { ...draft.nodes[t.id].bindings, 'textStyle.fontId': 'vFontCustom' }
  })
  const replaceRes = replaceFontReferences(editor, { kind: 'document' }, 'custom-font', 'default')
  expect(replaceRes.status).toBe('committed')
  expect(editor.state.doc.nodes[t.id].textStyle?.fontId).toBe('default')
  expect(editor.state.doc.nodes[t.id].bindings?.['textStyle.fontId']).toBeUndefined()
})

test('#6825 TextStylePanel unbinds lineHeight, letterSpacing, weight (wght axis), paragraph fields and shows bound font/weight slots', async () => {
  await loadNotoFontData()
  interfacePreference.set({ uiMode: 'figma', letterSpacingUnits: { figma: 'percent', sketch: 'px' } })
  const doc = blank('TextStylePanel var unbind')
  addVariable(doc, 'vFont', 'BodyFont', 'string', 'default')
  addVariable(doc, 'vWeight', 'BodyWeight', 'number', 400)
  addVariable(doc, 'vLH', 'BodyLH', 'number', 1.5)
  addVariable(doc, 'vLS', 'BodyLS', 'number', 2)
  addVariable(doc, 'vPS', 'BodyPS', 'number', 6)
  addVariable(doc, 'vPI', 'BodyPI', 'number', 10)

  const t = node('text', 20, 20, 200, 40)
  t.text = 'BoundTypoText'
  t.fontSize = 16
  t.textStyle = { ...defaultTextStyle(), fontId: 'default', weight: 400, lineHeight: 1.5, letterSpacing: 2, paragraphSpacing: 6, paragraphIndent: 10 }
  t.bindings = {
    'textStyle.fontId': 'vFont',
    'textStyle.weight': 'vWeight',
    'textStyle.lineHeight': 'vLH',
    'textStyle.letterSpacing': 'vLS',
    'textStyle.paragraphSpacing': 'vPS',
    'textStyle.paragraphIndent': 'vPI',
  }
  doc.nodes[t.id] = t
  doc.pages[0].children = [t.id]

  const editor = makeEditor(doc)
  const h = harness()
  const renderPanel = () => h.render(() =>
    TextStylePanel({ editor, node: editor.state.doc.nodes[t.id], ids: [t.id], fontSizeField: <div /> }),
  )

  try {
    // Bound fontId and weight surface preserveField variable slots in Figma mode.
    let tree = renderPanel()
    const fontSlot = findElement(tree, el => el.type === PropertyVariableSlot && el.props?.path === 'textStyle.fontId')
    const weightSlot = findElement(tree, el => el.type === PropertyVariableSlot && el.props?.path === 'textStyle.weight')
    expect(fontSlot?.props?.preserveField).toBe(true)
    expect(weightSlot?.props?.preserveField).toBe(true)

    // Picking Bold in FigmaFontStyleSelect unbinds textStyle.weight and keeps textStyle.fontId bound.
    const styleSelect = findElement(tree, el => el.type === FigmaFontStyleSelect)
    expect(styleSelect).toBeTruthy()
    ;(styleSelect?.props?.onSelectResolved as (selection: { fontId: string; weight: number; italic: boolean }) => void)({
      fontId: 'default',
      weight: 700,
      italic: false,
    })
    expect(editor.state.doc.nodes[t.id].textStyle?.weight).toBe(700)
    expect(editor.state.doc.nodes[t.id].bindings?.['textStyle.weight']).toBeUndefined()
    expect(editor.state.doc.nodes[t.id].bindings?.['textStyle.fontId']).toBe('vFont')

    // Re-bind weight and drag the wght axis slider to 800; unbinds textStyle.weight.
    editor.change('rebind weight', draft => {
      draft.nodes[t.id].bindings = { ...draft.nodes[t.id].bindings, 'textStyle.weight': 'vWeight' }
    })
    tree = renderPanel()
    const wghtSlider = findElement(tree, el => el.props?.['data-testid'] === 'fvar-axis-slider-wght')
    expect(wghtSlider).toBeTruthy()
    ;(wghtSlider?.props?.onChange as (event: { currentTarget: { value: string } }) => void)({ currentTarget: { value: '800' } })
    expect(editor.state.doc.nodes[t.id].textStyle?.weight).toBe(800)
    expect(editor.state.doc.nodes[t.id].bindings?.['textStyle.weight']).toBeUndefined()

    // Editing line height via mode/value unbinds textStyle.lineHeight (both pixels and auto).
    tree = renderPanel()
    const lineHeightModeSelect = findElement(tree, el => el.type === MenuSelect && el.props?.label === '行高模式')
    expect(lineHeightModeSelect).toBeTruthy()
    ;(lineHeightModeSelect?.props?.onChange as (mode: string) => void)('pixels')
    expect(editor.state.doc.nodes[t.id].textStyle?.lineHeightPixels).toBe(24)
    expect(editor.state.doc.nodes[t.id].bindings?.['textStyle.lineHeight']).toBeUndefined()

    // Re-bind lineHeight and switch to auto.
    editor.change('rebind lh', draft => {
      draft.nodes[t.id].bindings = { ...draft.nodes[t.id].bindings, 'textStyle.lineHeight': 'vLH' }
    })
    tree = renderPanel()
    const lineHeightModeSelect2 = findElement(tree, el => el.type === MenuSelect && el.props?.label === '行高模式')
    ;(lineHeightModeSelect2?.props?.onChange as (mode: string) => void)('auto')
    expect(editor.state.doc.nodes[t.id].textStyle?.lineHeightAuto).toBe(true)
    expect(editor.state.doc.nodes[t.id].bindings?.['textStyle.lineHeight']).toBeUndefined()

    // Editing letter spacing in percent mode unbinds textStyle.letterSpacing.
    tree = renderPanel()
    const letterSpacingPct = findElement(tree, el => el.props?.label === '字间距（%）')
    expect(letterSpacingPct).toBeTruthy()
    ;(letterSpacingPct?.props?.onChange as (pct: number) => void)(10)
    expect(editor.state.doc.nodes[t.id].textStyle?.letterSpacing).toBe(1.6)
    expect(editor.state.doc.nodes[t.id].bindings?.['textStyle.letterSpacing']).toBeUndefined()

    // Editing paragraphSpacing and paragraphIndent unbinds their variables.
    tree = renderPanel()
    const psField = findElement(tree, el => el.props?.label === '段落间距')
    const piField = findElement(tree, el => el.props?.label === '首行缩进')
    ;(psField?.props?.onChange as (value: number) => void)(12)
    ;(piField?.props?.onChange as (value: number) => void)(24)
    expect(editor.state.doc.nodes[t.id].textStyle?.paragraphSpacing).toBe(12)
    expect(editor.state.doc.nodes[t.id].textStyle?.paragraphIndent).toBe(24)
    expect(editor.state.doc.nodes[t.id].bindings?.['textStyle.paragraphSpacing']).toBeUndefined()
    expect(editor.state.doc.nodes[t.id].bindings?.['textStyle.paragraphIndent']).toBeUndefined()
  } finally {
    h.unmount()
  }
})

// ── #6777: Typography Shortcuts with Variable Bindings & Shared Text Styles ──

test('#6777 typography shortcuts unbind conflicting variables without polluting undo on clamped bounds', async () => {
  interfacePreference.set({ uiMode: 'figma' })
  const doc = blank('Shortcut variable unbind')
  addVariable(doc, 'vFS', 'Size', 'number', 20)
  addVariable(doc, 'vW', 'Weight', 'number', 400)
  addVariable(doc, 'vLS', 'Tracking', 'number', 0)
  addVariable(doc, 'vLH', 'Leading', 'number', 1.5)
  addVariable(doc, 'vMinFS', 'MinSize', 'number', 1)

  const varText = node('text', 10, 10, 200, 40)
  varText.text = 'VarText'
  varText.fontSize = 20
  varText.textStyle = { ...defaultTextStyle(), weight: 400, letterSpacing: 0, lineHeight: 1.5 }
  varText.bindings = {
    fontSize: 'vFS',
    'textStyle.weight': 'vW',
    'textStyle.letterSpacing': 'vLS',
    'textStyle.lineHeight': 'vLH',
  }

  const clamped = node('text', 10, 80, 200, 40)
  clamped.text = 'Min'
  clamped.fontSize = 1
  clamped.textStyle = defaultTextStyle()
  clamped.bindings = { fontSize: 'vMinFS' }

  doc.nodes[varText.id] = varText
  doc.nodes[clamped.id] = clamped
  doc.pages[0].children = [varText.id, clamped.id]

  const editor = makeEditor(doc)
  const initial = editor.state.doc

  editor.select([varText.id])
  expect(await dispatchEditorShortcut(editor, shortcutKey('>', 'Period', { metaKey: true, shiftKey: true }), macFigma)).toBe(true)
  expect(editor.state.doc.nodes[varText.id].fontSize).toBe(21)
  expect(editor.state.doc.nodes[varText.id].bindings).toEqual({
    'textStyle.weight': 'vW',
    'textStyle.letterSpacing': 'vLS',
    'textStyle.lineHeight': 'vLH',
  })

  expect(await dispatchEditorShortcut(editor, shortcutKey('≥', 'Period', { metaKey: true, altKey: true }), macFigma)).toBe(true)
  expect(editor.state.doc.nodes[varText.id].textStyle?.weight).toBe(500)
  expect(editor.state.doc.nodes[varText.id].bindings).toEqual({
    'textStyle.letterSpacing': 'vLS',
    'textStyle.lineHeight': 'vLH',
  })

  expect(await dispatchEditorShortcut(editor, shortcutKey('≥', 'Period', { altKey: true }), macFigma)).toBe(true)
  expect(editor.state.doc.nodes[varText.id].textStyle?.letterSpacing).toBeCloseTo(0.21)
  expect(editor.state.doc.nodes[varText.id].bindings).toEqual({
    'textStyle.lineHeight': 'vLH',
  })

  expect(await dispatchEditorShortcut(editor, shortcutKey('>', 'Period', { altKey: true, shiftKey: true }), macFigma)).toBe(true)
  expect(editor.state.doc.nodes[varText.id].textStyle?.lineHeight).toBeCloseTo((1.5 * 21 + 1) / 21, 5)
  expect(editor.state.doc.nodes[varText.id].bindings).toBeUndefined()

  // Four atomic undo steps restore original values and all four bindings.
  editor.undo(); editor.undo(); editor.undo(); editor.undo()
  expect(editor.state.doc).toEqual(initial)
  expect(editor.canUndo).toBe(false)

  // Clamped lower bound must not unbind or pollute the undo stack.
  editor.select([clamped.id])
  expect(applyFigmaTextShortcut(editor, 'decrease-font-size')).toBe(false)
  expect(editor.state.doc.nodes[clamped.id].bindings).toEqual({ fontSize: 'vMinFS' })
  expect(editor.canUndo).toBe(false)

  // Inline subrange edit keeps layer-level fontSize binding intact.
  editor.select([varText.id])
  expect(commitFigmaTextCommand(editor, varText.id, 'increase-font-size', [0, 3])).toBe(true)
  expect(editor.state.doc.nodes[varText.id].bindings?.fontSize).toBe('vFS')
  expect(editor.state.doc.nodes[varText.id].textRuns?.[0]).toMatchObject({ start: 0, end: 3, fontSize: 21 })
})

test('#6777 Cmd+B bold toggle and text-kern-default unbind variables cleanly with no empty undo entries', async () => {
  interfacePreference.set({ uiMode: 'figma' })
  const doc = blank('Bold and kern var unbind')
  addVariable(doc, 'vW', 'Weight', 'number', 400)
  addVariable(doc, 'vLS', 'Tracking', 'number', 5)

  const t = node('text', 10, 10, 200, 40)
  t.text = 'BoldText'
  t.textStyle = { ...defaultTextStyle(), weight: 400, letterSpacing: 5 }
  t.bindings = { 'textStyle.weight': 'vW', 'textStyle.letterSpacing': 'vLS' }
  doc.nodes[t.id] = t
  doc.pages[0].children = [t.id]

  const editor = makeEditor(doc)
  const initial = editor.state.doc
  editor.select([t.id])

  expect(applyCanvasBoldItalicToggle(editor, [t.id], 'bold', '切换加粗')).toBe(true)
  expect(editor.state.doc.nodes[t.id].textStyle?.weight).toBe(700)
  expect(editor.state.doc.nodes[t.id].bindings).toEqual({ 'textStyle.letterSpacing': 'vLS' })

  await dispatchEditorCommand(editor, 'text-kern-default')
  expect(editor.state.doc.nodes[t.id].textStyle?.letterSpacing).toBe(0)
  expect(editor.state.doc.nodes[t.id].bindings).toBeUndefined()

  // Re-running text-kern-default when already 0 and unbound must not add an empty Undo entry.
  const versionAfterKern = editor.state.version
  await dispatchEditorCommand(editor, 'text-kern-default')
  expect(editor.state.version).toBe(versionAfterKern)

  editor.undo()
  expect(editor.state.doc.nodes[t.id].textStyle?.letterSpacing).toBe(5)
  expect(editor.state.doc.nodes[t.id].bindings).toEqual({ 'textStyle.letterSpacing': 'vLS' })

  // Inline editSketchTypography text-kern-default also unbinds textStyle.letterSpacing.
  editor.updateProperties([t.id], (target, draft) => editSketchTypography(target, draft, 'text-kern-default', 'all'), '重置字距')
  expect(editor.state.doc.nodes[t.id].textStyle?.letterSpacing).toBe(0)
  expect(editor.state.doc.nodes[t.id].bindings).toBeUndefined()
  editor.undo()
  editor.undo()
  expect(editor.state.doc).toEqual(initial)
  expect(editor.canUndo).toBe(false)
})

test('#6777 Figma shortcuts detach styleRefs.textStyle atomically while preserving snapshot & Sketch keeps local override', async () => {
  interfacePreference.set({ uiMode: 'figma' })
  const doc = blank('Shared text style shortcuts')
  addVariable(doc, 'vFS', 'StyleFS', 'number', 18)
  addVariable(doc, 'vW', 'StyleW', 'number', 400)
  doc.designSystem ??= emptySystem()
  doc.designSystem.styles['ts-body'] = {
    kind: 'text',
    name: 'Body',
    value: { fontId: 'default', fontSize: 18, weight: 400, letterSpacing: 0, lineHeight: 1.4 },
  }
  doc.designSystem.styles['ts-bound'] = {
    kind: 'text',
    name: 'BoundBody',
    value: { fontId: 'default', fontSize: 18, weight: 400, letterSpacing: 5, lineHeight: 1.4 },
    bindings: { fontSize: 'vFS', 'textStyle.weight': 'vW' },
  }
  doc.designSystem.styles['ts-min'] = {
    kind: 'text',
    name: 'MinBody',
    value: { fontId: 'default', fontSize: 1, weight: 400, letterSpacing: 0, lineHeight: 1.4 },
  }

  const styled = node('text', 10, 10, 200, 40)
  styled.text = 'StyledText'
  styled.styleRefs = { textStyle: 'ts-body' }

  const boundStyled = node('text', 10, 70, 200, 40)
  boundStyled.text = 'BoundStyled'
  boundStyled.styleRefs = { textStyle: 'ts-bound' }

  const minStyled = node('text', 10, 130, 200, 40)
  minStyled.text = 'MinStyled'
  minStyled.styleRefs = { textStyle: 'ts-min' }

  doc.nodes[styled.id] = styled
  doc.nodes[boundStyled.id] = boundStyled
  doc.nodes[minStyled.id] = minStyled
  doc.pages[0].children = [styled.id, boundStyled.id, minStyled.id]

  const editor = makeEditor(doc)
  const initial = editor.state.doc

  // Every shortcut in Figma mode detaches styleRefs.textStyle in one undoable step.
  const figmaCases: Array<{ run: () => Promise<boolean> | boolean; assert: (n: ReturnType<typeof node>) => void }> = [
    {
      run: () => applyFigmaTextShortcut(editor, 'increase-font-size'),
      assert: n => { expect(n.fontSize).toBe(19); expect(n.textStyle?.weight).toBe(400); expect(n.textStyle?.lineHeight).toBeCloseTo(1.4) },
    },
    {
      run: () => applyFigmaTextShortcut(editor, 'increase-font-weight'),
      assert: n => { expect(n.textStyle?.weight).toBe(500); expect(n.fontSize).toBe(18) },
    },
    {
      run: () => applyFigmaTextShortcut(editor, 'increase-letter-spacing'),
      assert: n => { expect(n.textStyle?.letterSpacing).toBeCloseTo(0.18); expect(n.fontSize).toBe(18) },
    },
    {
      run: () => applyFigmaTextShortcut(editor, 'increase-line-height'),
      assert: n => { expect(n.textStyle?.lineHeight).toBeCloseTo((1.4 * 18 + 1) / 18, 5); expect(n.fontSize).toBe(18) },
    },
    {
      run: () => applyCanvasBoldItalicToggle(editor, [styled.id], 'bold', '切换加粗'),
      assert: n => { expect(n.textStyle?.weight).toBe(700); expect(n.fontSize).toBe(18) },
    },
    {
      run: () => applyCanvasBoldItalicToggle(editor, [styled.id], 'italic', '切换斜体'),
      assert: n => { expect(n.textStyle?.italic).toBe(true); expect(n.fontSize).toBe(18) },
    },
  ]

  editor.select([styled.id])
  for (const item of figmaCases) {
    expect(await item.run()).toBe(true)
    const after = editor.state.doc.nodes[styled.id]
    expect(after.styleRefs).toBeUndefined()
    item.assert(after)
    editor.undo()
    expect(editor.state.doc).toEqual(initial)
    expect(editor.canUndo).toBe(false)
  }

  // Shared style carrying its own style.bindings: detaching preserves unedited style bindings and unbinds the edited one.
  editor.select([boundStyled.id])
  expect(applyFigmaTextShortcut(editor, 'increase-font-size')).toBe(true)
  const afterBound = editor.state.doc.nodes[boundStyled.id]
  expect(afterBound.styleRefs).toBeUndefined()
  expect(afterBound.fontSize).toBe(19)
  expect(afterBound.bindings).toEqual({ 'textStyle.weight': 'vW' })
  editor.undo()
  expect(editor.state.doc).toEqual(initial)

  // text-kern-default also detaches styleRefs.textStyle in Figma mode when shared style has non-zero letterSpacing.
  await dispatchEditorCommand(editor, 'text-kern-default')
  expect(editor.state.doc.nodes[boundStyled.id].styleRefs).toBeUndefined()
  expect(editor.state.doc.nodes[boundStyled.id].textStyle?.letterSpacing).toBe(0)
  editor.undo()
  expect(editor.state.doc).toEqual(initial)

  // Clamped no-op on a linked shared style must neither detach nor pollute undo.
  editor.select([minStyled.id])
  expect(applyFigmaTextShortcut(editor, 'decrease-font-size')).toBe(false)
  expect(editor.state.doc.nodes[minStyled.id].styleRefs).toEqual({ textStyle: 'ts-min' })
  expect(editor.canUndo).toBe(false)

  // Sketch mode preserves styleRefs.textStyle with sketchTextStyleOverridden local override.
  interfacePreference.set({ uiMode: 'sketch' })
  editor.select([styled.id])
  expect(applyFigmaTextShortcut(editor, 'increase-font-size')).toBe(true)
  expect(editor.state.doc.nodes[styled.id].fontSize).toBe(19)
  expect(editor.state.doc.nodes[styled.id].styleRefs).toEqual({ textStyle: 'ts-body' })
  expect(editor.state.doc.nodes[styled.id].sketchTextStyleOverridden).toBe(true)
  editor.undo()
  expect(editor.state.doc).toEqual(initial)

  expect(applyCanvasBoldItalicToggle(editor, [styled.id], 'bold', '切换加粗')).toBe(true)
  expect(editor.state.doc.nodes[styled.id].textStyle?.weight).toBe(700)
  expect(editor.state.doc.nodes[styled.id].styleRefs).toEqual({ textStyle: 'ts-body' })
  expect(editor.state.doc.nodes[styled.id].sketchTextStyleOverridden).toBe(true)
  editor.undo()
  expect(editor.state.doc).toEqual(initial)
})
