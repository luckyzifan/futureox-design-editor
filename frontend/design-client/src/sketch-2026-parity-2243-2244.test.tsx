// @vitest-environment jsdom
import { act, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Editor } from './engine'
import { blank, defaultLayout, defaultSizing, defaultTextStyle, node, paint, validateDocument } from './model'
import { emptySystem } from './design-system'
import { dispatchEditorCommand } from './editor-commands'
import { interfacePreference } from './interface-preference'
import { resolveShortcut, shortcutLabel } from './shortcut-profiles'
import { commandSearchEntries } from './command-search'
import { Inspector } from './Inspector'
import { PendingEditContext } from './pending-edit-context'
import { SketchLayerStyle } from './SketchLayerStyle'
import { SketchCornerControls } from './SketchCornerControls'
import { ViewControls } from './ViewControls'
import { applyAssetTextStyle, editAssetStyles, type Typography } from './sketch-shared-style'
import {
  createSketchTextStyle,
  isSketchTextStyleOverridden,
  sketchSharedStyleMenuState,
  subscribeOpenAssetInView,
} from './sketch-text-style'
import { captureLayerStyle } from './sketch-layer-style'
import { sketchCornerCommandIds } from './sketch-corner-commands'
import { canSizeToFill } from './sketch-sizing-commands'
import { sketchStackMenuState } from './sketch-stack-commands'
import { canSetSketchThumbnail, documentThumbnailId, isSelectionSketchThumbnail } from './sketch-thumbnail'

let mounted: { host: HTMLDivElement; root: Root } | null = null

function mount(element: ReactElement) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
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
})

describe('#2243 — Sketch 2026.4.1 Text Style Picker, Include Color/Alignment/Corners, & Layer > Corners (8 Items)', () => {
  it('renders Sketch Text Style picker when a text layer is selected and supports create, apply, update, reset, detach, select layers, and open in assets view', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const doc = blank('Text Styles')
    doc.schemaVersion = 38
    doc.designSystem = emptySystem()
    const t1 = node('text', 20, 20, 140, 32)
    t1.name = 'Headline'
    t1.text = 'Hello Sketch 2026'
    t1.fontSize = 24
    t1.textStyle = { ...defaultTextStyle(), align: 'center' }
    t1.fills = [paint('#cc1122')]

    const t2 = node('text', 20, 80, 140, 32)
    t2.name = 'Subhead'
    t2.text = 'Secondary Copy'
    t2.fontSize = 14
    t2.textStyle = { ...defaultTextStyle(), align: 'end' }
    t2.fills = [paint('#0055ff')]

    doc.nodes[t1.id] = t1
    doc.nodes[t2.id] = t2
    doc.pages[0].children = [t1.id, t2.id]

    const editor = new Editor(doc)
    try {
      editor.select([t1.id])
      const { host, root } = mount(
        <PendingEditContext.Provider value={editor}>
          <Inspector editor={editor} />
        </PendingEditContext.Provider>,
      )
      const picker = host.querySelector('[data-testid="sketch-text-style"]')
      expect(picker).toBeTruthy()
      expect(picker?.getAttribute('data-style-mode')).toBe('text')
      expect(host.querySelector('[data-testid="sketch-layer-style"]')).toBeNull()

      await act(async () => { await dispatchEditorCommand(editor, 'sketch-style-create') })
      const styleId = editor.state.doc.nodes[t1.id].styleRefs?.textStyle
      expect(styleId).toBeTruthy()
      expect(editor.state.doc.designSystem?.styles[styleId!]?.kind).toBe('text')

      // Apply the created style to t2 via SketchLayerStyle picker select
      act(() => editor.select([t2.id]))
      act(() => root.render(
        <PendingEditContext.Provider value={editor}>
          <Inspector editor={editor} />
        </PendingEditContext.Provider>,
      ))
      const selectEl = host.querySelector<HTMLButtonElement>('[data-testid="sketch-text-style-select"]')!
      expect(selectEl).toBeTruthy()
      expect(selectEl.getAttribute('aria-haspopup')).toBe('listbox')
      await act(async () => { selectEl.click() })
      const styleOption = host.querySelector<HTMLButtonElement>(
        `[role="listbox"] [role="option"][data-value="${styleId}"]`)!
      expect(styleOption).toBeTruthy()
      await act(async () => { styleOption.click() })
      expect(editor.state.doc.nodes[t2.id].fontSize).toBe(24)
      // New Text Styles exclude Color and Alignment by default (official Sketch),
      // so the target layer keeps its own blue color and end alignment.
      expect(editor.state.doc.nodes[t2.id].fills[0].color).toBe('#0055ff')
      expect(editor.state.doc.nodes[t2.id].textStyle?.align).toBe('end')

      // Override fontSize on t2, verify overridden detection, then Reset Overrides
      act(() => editor.update([t2.id], n => { n.fontSize = 30 }, 'Override size'))
      expect(isSketchTextStyleOverridden(editor.state.doc, editor.state.doc.nodes[t2.id])).toBe(true)
      expect(sketchSharedStyleMenuState(editor)).toMatchObject({ kind: 'text', linked: true, overridden: true })

      await act(async () => { await dispatchEditorCommand(editor, 'sketch-style-reset') })
      expect(editor.state.doc.nodes[t2.id].fontSize).toBe(24)
      expect(isSketchTextStyleOverridden(editor.state.doc, editor.state.doc.nodes[t2.id])).toBe(false)

      // Update Style pushes t2's edit to t1
      act(() => editor.update([t2.id], n => { n.fontSize = 28 }, 'Bump size'))
      await act(async () => { await dispatchEditorCommand(editor, 'sketch-style-update') })
      expect(editor.state.doc.nodes[t1.id].fontSize).toBe(28)

      // Select Layers Using Style selects both t1 and t2
      await act(async () => { await dispatchEditorCommand(editor, 'sketch-style-select-layers') })
      expect(new Set(editor.state.selection)).toEqual(new Set([t1.id, t2.id]))

      // Open in Assets View notifies subscriber with { category: 'text', assetId }
      act(() => editor.select([t1.id]))
      const opened: Array<{ category: string; assetId: string; seq: number }> = []
      const unsub = subscribeOpenAssetInView(req => opened.push(req))
      try {
        await act(async () => { await dispatchEditorCommand(editor, 'sketch-style-open-assets') })
        expect(opened).toMatchObject([{ category: 'text', assetId: styleId! }])
      } finally {
        unsub()
      }

      // Detach clears textStyle ref while keeping styling intact
      await act(async () => { await dispatchEditorCommand(editor, 'sketch-style-detach') })
      expect(editor.state.doc.nodes[t1.id].styleRefs?.textStyle).toBeUndefined()
      expect(editor.state.doc.nodes[t1.id].fontSize).toBe(28)
    } finally {
      editor.dispose()
    }
  })

  it('respects Include Color and Include Alignment flags without clobbering target color, variable binding, or alignment', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const doc = blank('Include Flags')
    doc.schemaVersion = 38
    doc.designSystem = emptySystem()
    doc.designSystem.collections['col-1'] = { name: 'Brand', modes: ['m1'], defaultMode: 'm1' }
    doc.designSystem.variables['var-accent'] = {
      name: 'Accent', kind: 'color', collection: 'col-1', values: { m1: '#0088ff' },
    }

    const src = node('text', 0, 0, 120, 30)
    src.fontSize = 20
    src.textStyle = { ...defaultTextStyle(), align: 'start' }
    src.fills = [paint('#ff0000')]

    const target = node('text', 0, 50, 120, 30)
    target.fontSize = 12
    target.textStyle = { ...defaultTextStyle(), align: 'end' }
    target.fills = [paint('#0088ff')]
    target.bindings = { 'fills.0.color': 'var-accent' }

    doc.nodes[src.id] = src
    doc.nodes[target.id] = target
    doc.pages[0].children = [src.id, target.id]

    const editor = new Editor(doc)
    try {
      editor.select([src.id])
      const styleId = createSketchTextStyle(editor, 'Body')!
      expect(styleId).toBeTruthy()

      // New Text Styles exclude Color and Alignment by default (official Sketch).
      const styleValue = editor.state.doc.designSystem!.styles[styleId].value as Typography
      expect(styleValue.includeColor).toBe(false)
      expect(styleValue.includeAlignment).toBe(false)

      editor.change('Apply text style', draft => {
        applyAssetTextStyle(draft, draft.nodes[target.id], styleId, draft.designSystem!.styles[styleId].value as Typography)
        draft.nodes[target.id].styleRefs = { textStyle: styleId }
      })
      const applied = editor.state.doc.nodes[target.id]
      expect(applied.fontSize).toBe(20)
      expect(applied.fills[0].color).toBe('#0088ff')
      expect(applied.bindings?.['fills.0.color']).toBe('var-accent')
      expect(applied.textStyle?.align).toBe('end')

      expect(editAssetStyles(editor, editor.state.doc, [styleId], s => {
        const val = s.value as Typography
        val.fontSize = 26
        val.color = '#111111'
        val.align = 'center'
      })).toBe(true)
      const propagated = editor.state.doc.nodes[target.id]
      expect(propagated.fontSize).toBe(26)
      expect(propagated.fills[0].color).toBe('#0088ff')
      expect(propagated.bindings?.['fills.0.color']).toBe('var-accent')
      expect(propagated.textStyle?.align).toBe('end')

      const view1 = mount(<SketchLayerStyle editor={editor} node={editor.state.doc.nodes[target.id]} />)
      expect(view1.host.querySelector<HTMLInputElement>('[data-testid="sketch-text-style-include-color"]')?.checked).toBe(false)
      expect(view1.host.querySelector<HTMLInputElement>('[data-testid="sketch-text-style-include-alignment"]')?.checked).toBe(false)

      const rect = node('rectangle', 0, 120, 100, 60)
      rect.radii = [10, 10, 10, 10]
      editor.change('Add styled rect', draft => {
        const ls = captureLayerStyle(rect, 'Card')
        draft.designSystem!.styles['ls-1'] = ls
        rect.styleRefs = { fills: 'ls-1' }
        draft.nodes[rect.id] = rect
        draft.pages[0].children.push(rect.id)
      })
      editor.select([rect.id])
      const view2 = mount(<SketchLayerStyle editor={editor} node={editor.state.doc.nodes[rect.id]} />)
      const cornersBox = view2.host.querySelector<HTMLInputElement>('[data-testid="sketch-layer-style-include-corners"]')!
      expect(cornersBox.checked).toBe(true)
      act(() => { cornersBox.click() })
      expect(editor.state.doc.designSystem!.styles['ls-1'].sketchCorners?.enabled).toBe(false)
    } finally {
      editor.dispose()
    }
  })

  it('executes all 8 Layer > Corners commands and supports per-corner context menu (including Smooth) on Frame and Graphic', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const doc = blank('Corners')
    doc.schemaVersion = 38
    const frame = node('frame', 0, 0, 160, 100)
    frame.graphic = true
    frame.radii = [12, 12, 12, 12]
    doc.nodes[frame.id] = frame
    doc.pages[0].children = [frame.id]
    const editor = new Editor(doc)
    try {
      editor.select([frame.id])
      expect(sketchCornerCommandIds).toHaveLength(8)

      await dispatchEditorCommand(editor, 'sketch-corners-auto')
      expect(editor.state.doc.nodes[frame.id].autoCorners).toBe(true)
      expect(editor.state.doc.schemaVersion).toBeGreaterThanOrEqual(38)

      await dispatchEditorCommand(editor, 'sketch-corners-max')
      expect(editor.state.doc.nodes[frame.id].radii[0]).toBeGreaterThan(1000)

      await dispatchEditorCommand(editor, 'sketch-corners-smooth')
      expect(editor.state.doc.nodes[frame.id].smoothing).toBeGreaterThan(0)
      expect(editor.state.doc.nodes[frame.id].cornerStyle).toBeUndefined()

      await dispatchEditorCommand(editor, 'sketch-corners-rounded')
      expect(editor.state.doc.nodes[frame.id].smoothing).toBe(0)

      await dispatchEditorCommand(editor, 'sketch-corners-angled')
      expect(editor.state.doc.nodes[frame.id].cornerStyle).toBe('angled')

      await dispatchEditorCommand(editor, 'sketch-corners-inside-square')
      expect(editor.state.doc.nodes[frame.id].cornerStyle).toBe('inside-square')

      await dispatchEditorCommand(editor, 'sketch-corners-inside-arc')
      expect(editor.state.doc.nodes[frame.id].cornerStyle).toBe('inside-arc')

      await dispatchEditorCommand(editor, 'sketch-corners-reset')
      expect(editor.state.doc.nodes[frame.id].radii).toEqual([0, 0, 0, 0])
      expect(editor.state.doc.nodes[frame.id].cornerStyle).toBeUndefined()
      expect(editor.state.doc.nodes[frame.id].smoothing).toBe(0)

      // Per-corner menu works on Frame & Graphic and includes Smooth!
      const update = vi.fn((fn: (n: typeof frame, d: typeof doc) => void) => {
        editor.change('Corner', draft => fn(draft.nodes[frame.id], draft))
      })
      editor.update([frame.id], n => { n.radii = [12, 12, 12, 12] }, 'Set radii')
      const { host } = mount(
        <PendingEditContext.Provider value={editor}>
          <SketchCornerControls node={editor.state.doc.nodes[frame.id]} update={update} unitScale={1} />
        </PendingEditContext.Provider>,
      )
      const toggle = [...host.querySelectorAll<HTMLButtonElement>('button[aria-pressed]')].at(-1)!
      act(() => { toggle.click() })
      const firstCornerInput = host.querySelector<HTMLInputElement>('.sketch-corner-values input')!
      act(() => {
        firstCornerInput.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 40, clientY: 40 }))
      })
      const menu = document.body.querySelector<HTMLElement>('[role="menu"]')!
      expect(menu).toBeTruthy()
      const menuButtons = [...menu.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]')]
      const labels = menuButtons.map(el => el.getAttribute('aria-label') || el.textContent?.trim())
      expect(labels).toContain('Smooth')
      expect(labels).toContain('Angled')
      const smoothBtn = menuButtons.find(el => el.getAttribute('aria-label') === 'Smooth')!
      act(() => { smoothBtn.click() })
      expect(editor.state.doc.nodes[frame.id].smoothing).toBeGreaterThan(0)
    } finally {
      editor.dispose()
    }
  })
})

describe('#2244 — Sketch 2026.4.1 Size to Fill, Full Arrange > Stack Menu, Set as Thumbnail, & ⌃⌘X Pixel-Bounds Toggle', () => {
  it('Size to Fill works on Stack children (sizing=fill), non-Stack containers (expand to parent bounds), and disables on page roots', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const doc = blank('Size to Fill')
    const stackFrame = node('frame', 0, 0, 320, 200)
    stackFrame.layout = { ...defaultLayout(), mode: 'horizontal', gap: 10, padding: [10, 10, 10, 10], align: 'start', justify: 'start', wrap: false }
    const stackChild = node('rectangle', 10, 10, 80, 40)
    stackChild.sizing = { ...defaultSizing(), width: 'fixed', height: 'fixed' }
    stackFrame.children = [stackChild.id]

    const plainFrame = node('frame', 400, 0, 300, 180)
    const plainChild = node('rectangle', 35, 25, 90, 50)
    plainFrame.children = [plainChild.id]

    const pageRoot = node('rectangle', 10, 300, 100, 60)

    doc.nodes[stackFrame.id] = stackFrame
    doc.nodes[stackChild.id] = stackChild
    doc.nodes[plainFrame.id] = plainFrame
    doc.nodes[plainChild.id] = plainChild
    doc.nodes[pageRoot.id] = pageRoot
    doc.pages[0].children = [stackFrame.id, plainFrame.id, pageRoot.id]

    const editor = new Editor(doc)
    try {
      expect(canSizeToFill(editor.state.doc, [pageRoot.id], editor.parentMap())).toBe(false)

      editor.select([stackChild.id])
      expect(canSizeToFill(editor.state.doc, [stackChild.id], editor.parentMap())).toBe(true)
      await dispatchEditorCommand(editor, 'size-to-fill-width')
      expect(editor.state.doc.nodes[stackChild.id].sizing?.width).toBe('fill')
      expect(editor.state.doc.nodes[stackChild.id].sizing?.height).toBe('fixed')
      await dispatchEditorCommand(editor, 'size-to-fill')
      expect(editor.state.doc.nodes[stackChild.id].sizing?.height).toBe('fill')
      editor.undo()
      expect(editor.state.doc.nodes[stackChild.id].sizing?.height).toBe('fixed')

      editor.select([plainChild.id])
      await dispatchEditorCommand(editor, 'size-to-fill-height')
      expect(editor.state.doc.nodes[plainChild.id].transform.slice(4)).toEqual([35, 0])
      expect(editor.state.doc.nodes[plainChild.id].width).toBe(90)
      expect(editor.state.doc.nodes[plainChild.id].height).toBe(180)

      await dispatchEditorCommand(editor, 'size-to-fill')
      expect(editor.state.doc.nodes[plainChild.id].transform.slice(4)).toEqual([0, 0])
      expect(editor.state.doc.nodes[plainChild.id].width).toBe(300)
      expect(editor.state.doc.nodes[plainChild.id].height).toBe(180)
      editor.undo()
      expect(editor.state.doc.nodes[plainChild.id].width).toBe(90)

      const { host } = mount(
        <PendingEditContext.Provider value={editor}>
          <Inspector editor={editor} />
        </PendingEditContext.Provider>,
      )
      const btn = host.querySelector<HTMLButtonElement>('[data-testid="sketch-size-to-fill"]')!
      expect(btn.disabled).toBe(false)
      await act(async () => { btn.click() })
      expect(editor.state.doc.nodes[plainChild.id].width).toBe(300)
    } finally {
      editor.dispose()
    }
  })

  it('supports all new Sketch 2026 Arrange > Stack commands (Stretch, Wrap, Wrap Alignment, Include Borders, Layering)', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const doc = blank('Stack 2026')
    const stack = node('frame', 0, 0, 300, 200)
    stack.layout = { ...defaultLayout(), mode: 'horizontal', gap: 8, padding: [0, 0, 0, 0], align: 'start', justify: 'start', wrap: false }
    const c1 = node('rectangle', 0, 0, 50, 50)
    const c2 = node('rectangle', 60, 0, 50, 50)
    stack.children = [c1.id, c2.id]
    doc.nodes[stack.id] = stack
    doc.nodes[c1.id] = c1
    doc.nodes[c2.id] = c2
    doc.pages[0].children = [stack.id]

    const editor = new Editor(doc)
    try {
      editor.select([stack.id])

      await dispatchEditorCommand(editor, 'sketch-stack-cross-stretch')
      expect(editor.state.doc.nodes[stack.id].layout?.align).toBe('stretch')

      await dispatchEditorCommand(editor, 'sketch-stack-wrap')
      expect(editor.state.doc.nodes[stack.id].layout?.wrap).toBe(true)

      for (const [cmd, expected] of [
        ['sketch-stack-wrap-start', 'start'],
        ['sketch-stack-wrap-center', 'center'],
        ['sketch-stack-wrap-end', 'end'],
        ['sketch-stack-wrap-between', 'space-between'],
        ['sketch-stack-wrap-evenly', 'space-evenly'],
        ['sketch-stack-wrap-around', 'space-around'],
      ] as const) {
        await dispatchEditorCommand(editor, cmd)
        expect(editor.state.doc.nodes[stack.id].layout?.sketchWrapAlignment).toBe(expected)
      }
      expect(editor.state.doc.schemaVersion).toBeGreaterThanOrEqual(38)

      await dispatchEditorCommand(editor, 'sketch-stack-include-borders')
      expect(editor.state.doc.nodes[stack.id].layout?.bordersAffectLayout).toBe(true)

      await dispatchEditorCommand(editor, 'sketch-stack-layering-first')
      expect(editor.state.doc.nodes[stack.id].layout?.stackingOrder).toBe('first-on-top')
      expect(editor.state.doc.nodes[stack.id].children).toEqual([c2.id, c1.id])

      await dispatchEditorCommand(editor, 'sketch-stack-layering-last')
      expect(editor.state.doc.nodes[stack.id].layout?.stackingOrder).toBe('last-on-top')
      expect(editor.state.doc.nodes[stack.id].children).toEqual([c1.id, c2.id])

      // Enabling Wrap resets cross-axis Stretch to Start (mutually exclusive in Sketch Stack)
      expect(sketchStackMenuState(editor)).toEqual({
        active: true,
        direction: 'horizontal',
        justify: 'start',
        align: 'start',
        wrap: true,
        wrapAlignment: 'space-around',
        includeBorders: true,
        layering: 'last-on-top',
      })
      expect(() => validateDocument(editor.state.doc)).not.toThrow()
    } finally {
      editor.dispose()
    }
  })

  it('toggles Set as Thumbnail on Frames (validates .fd cleanly) and aligns ⌃⌘X to persistent Pixel Fitting toggle + ViewControls', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const doc = blank('Thumb & Pixel Fit')
    const frame = node('frame', 0, 0, 320, 240)
    const rect = node('rectangle', 20, 20, 80, 60)
    frame.children = [rect.id]
    doc.nodes[frame.id] = frame
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [frame.id]

    const editor = new Editor(doc)
    try {
      editor.select([rect.id])
      expect(canSetSketchThumbnail(editor)).toBe(false)
      editor.select([frame.id])
      expect(canSetSketchThumbnail(editor)).toBe(true)
      expect(isSelectionSketchThumbnail(editor)).toBe(false)

      await dispatchEditorCommand(editor, 'sketch-set-thumbnail')
      expect(documentThumbnailId(editor.state.doc)).toBe(frame.id)
      expect(isSelectionSketchThumbnail(editor)).toBe(true)
      expect(() => validateDocument(editor.state.doc)).not.toThrow()

      await dispatchEditorCommand(editor, 'sketch-set-thumbnail')
      expect(documentThumbnailId(editor.state.doc)).toBeUndefined()
      editor.undo()
      expect(documentThumbnailId(editor.state.doc)).toBe(frame.id)

      const ctx = { profile: 'sketch-like' as const, platform: 'mac' as const, desktop: true, uiMode: 'sketch' as const }
      const ctrlCmdX = new KeyboardEvent('keydown', { key: 'x', code: 'KeyX', ctrlKey: true, metaKey: true })
      expect(resolveShortcut(ctrlCmdX, ctx)?.command).toBe('toggle-pixel-snapping')
      expect(shortcutLabel('toggle-pixel-snapping', ctx)).toBe('⌃⌘X')

      const beforeSnap = editor.state.snapPixels
      await dispatchEditorCommand(editor, 'toggle-pixel-snapping')
      expect(editor.state.snapPixels).toBe(!beforeSnap)
      expect(editor.state.message).toContain('Fit layers to pixel bounds')

      await dispatchEditorCommand(editor, 'toggle-pixel-snapping')
      expect(editor.state.snapPixels).toBe(beforeSnap)

      const origPlatform = Object.getOwnPropertyDescriptor(navigator, 'platform')
      Object.defineProperty(navigator, 'platform', { configurable: true, value: 'MacIntel' })
      try {
        const { host } = mount(<ViewControls editor={editor} size={{ width: 800, height: 600 }} fit={() => {}} />)
        expect(host.textContent).toContain('⌃⌘X')
      } finally {
        if (origPlatform) Object.defineProperty(navigator, 'platform', origPlatform)
        else delete (navigator as unknown as { platform?: unknown }).platform
      }

      const entries = commandSearchEntries(editor, ctx, 'en')
      expect(entries.find(e => e.id === 'sketch-move-up')?.label).toBe('Move to Parent')
      expect(entries.find(e => e.id === 'sketch-move-to-top')?.label).toBe('Move to Canvas')
      expect(entries.find(e => e.id === 'size-to-fill')?.label).toBe('Size to Fill')
      expect(entries.find(e => e.id === 'sketch-set-thumbnail')?.label).toBe('Set as Thumbnail')
      expect(entries.find(e => e.id === 'toggle-pixel-snapping')?.label).toBe('Fit Layers to Pixel Bounds')
    } finally {
      editor.dispose()
    }
  })
})
