// @vitest-environment jsdom
// Regression contracts for R10 cohort g3:
// - #5019: Image adjust Escape/unmount interactionActive leak, dark-mode range contrast,
//          video fill draft trim inputs, removal of dead posterTime control, !p.video guards.
// - #5025: Figma dark-mode non-solid paint rows, font popover footer/VF badge, color-modal copy/buttons,
//          MenuSelect listbox Backspace guard, ExportPanel Tab popover guard, ColorPanel pending space + Escape,
//          reversible page inspector sRGB <-> Display P3 toggle, SpecificationDialog Escape confirm / inspector
//          actions / tab-switch dismissal, degenerate single-click connector guard, Cmd+K Nudge amount entry.
// - #5036: Variation axes sibling input click + outside abandon without pointer deadlock,
//          new text layer Cmd+Z preserving the text layer and undoing only the recent step.
// - #5037: Synchronous Hex (f00/f/ab/f008) & CSS flush on Enter/outside-click, gradient stop offset
//          draft input without per-keystroke clamping, SelectionColorsPanel opacityMixed without
//          double-multiplied alpha, eyedropper drag-sample unbinding color variables and paint styles.
// Verification scope: jsdom DOM/CSS/Editor/WASM contracts; no real-GPU Electron acceptance claimed.
import { readFileSync } from 'node:fs'
import { act, useRef, useSyncExternalStore } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import postcss, { type Declaration, type Rule } from 'postcss'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { BoardPanel } from './BoardPanel'
import { ColorPanel } from './ColorPanel'
import { ExportPanel } from './ExportPanel'
import { Inspector } from './Inspector'
import { MenuSelect } from './MenuSelect'
import { PaintEditor } from './PaintEditor'
import { SelectionColorsPanel } from './SelectionColorsPanel'
import { SpecificationDialog } from './SpecificationDialog'
import { CanvasTextEditor } from './TextEditor'
import { TextStylePanel } from './TextStylePanel'
import { pickSelectionColor, useCanvasColorPicker } from './canvas-color-picker'
import { commandSearchEntries, filterCommandSearch } from './command-search'
import { emptySystem } from './design-system'
import { dispatchEditorCommand } from './editor-commands'
import { dispatchEditorShortcut } from './editor-shortcuts'
import { Editor } from './engine'
import { ExportOwner } from './export-ownership'
import { interfacePreference } from './interface-preference'
import { modalOwnsKeyboard } from './modal-keyboard'
import { blank, defaultTextStyle, node, paint, type Paint } from './model'
import { PendingEditContext } from './pending-edit-context'
import { commitPendingEdits, pendingEditOwnsTarget } from './pending-edits'
import { subscribeSettingsSection } from './settings-section'
import { createSpecification } from './specifications'
import { useUtilityTools } from './utility-tools'
import { executeDesignSystemOperation } from './automation/design-system'

const PNG_1X1 =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
// Minimal valid MP4 header (`ftyp` + `isom` brand) matching `isLocalVideoData`.
const MP4_DATA = 'data:video/mp4;base64,AAAAIGZ0eXBpc29tAAACAGlzb21pc28y'

const readCss = (rel: string) => postcss.parse(readFileSync(new URL(rel, import.meta.url), 'utf8'))
const normSelector = (rule: Rule) => rule.selector.replace(/\s+/g, ' ').trim()
const declsOf = (rule: Rule) =>
  Object.fromEntries(
    rule.nodes
      .filter((node): node is Declaration => node.type === 'decl')
      .map((node) => [node.prop, node.value]),
  )

function findRules(css: ReturnType<typeof readCss>, predicate: (selector: string) => boolean) {
  const found: Rule[] = []
  css.walkRules((rule) => {
    if (predicate(normSelector(rule))) found.push(rule)
  })
  return found
}

function parseHexRgb(hex: string): [number, number, number] {
  const clean = hex.trim().replace(/^#/, '')
  const full = clean.length === 3 ? clean.split('').map((c) => c + c).join('') : clean
  return [parseInt(full.slice(0, 2), 16), parseInt(full.slice(2, 4), 16), parseInt(full.slice(4, 6), 16)]
}

function rgbLuminance([r, g, b]: [number, number, number]) {
  const linear = [r, g, b].map((c) => {
    const s = c / 255
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2]
}

function contrast(a: string, b: string) {
  const la = rgbLuminance(parseHexRgb(a))
  const lb = rgbLuminance(parseHexRgb(b))
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05)
}

let root: Root
let mount: HTMLDivElement
const editors: Editor[] = []
const exportOwners: ExportOwner[] = []

function track(editor: Editor) {
  editors.push(editor)
  return editor
}

function setFieldValue(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  Object.getOwnPropertyDescriptor(proto, 'value')?.set?.call(el, value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
}

function pressKey(target: EventTarget, init: KeyboardEventInit) {
  const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })
  target.dispatchEvent(event)
  return event
}

function pointerEvent(target: EventTarget, type: string, x: number, y: number, pointerId = 1) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 })
  Object.defineProperties(event, {
    pointerId: { value: pointerId },
    isPrimary: { value: true },
    pointerType: { value: 'mouse' },
  })
  target.dispatchEvent(event)
  return event
}

async function settle() {
  await act(async () => {
    for (let i = 0; i < 6; i++) await Promise.resolve()
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
}

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'MacIntel' })
  mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
})

afterEach(async () => {
  await act(async () => root.unmount())
  mount.remove()
  document.body.replaceChildren()
  for (const owner of exportOwners.splice(0)) owner.dispose()
  for (const editor of editors.splice(0)) editor.dispose()
  interfacePreference.reset()
  vi.restoreAllMocks()
})

describe('#5019 Image/Video fill & interactionActive deadlock', () => {
  test('ImageAdjustControls Escape and popover unmount never leak editor.interactionActive', async () => {
    const doc = blank('Image adjust Esc #5019')
    const rect = node('rectangle', 20, 20, 120, 80)
    rect.fills = [{ ...paint('#ffffff'), kind: 'image', image: PNG_1X1 }]
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]
    const editor = track(new Editor(doc))
    editor.select([rect.id])

    function Harness() {
      const state = useSyncExternalStore(editor.subscribe, editor.snapshot)
      const current = state.doc.nodes[rect.id]
      return (
        <PendingEditContext.Provider value={editor}>
          <PaintEditor
            value={current.fills[0]}
            maxImagePixels={16_000_000}
            nodeId={rect.id}
            editor={editor}
            onChange={(next: Paint) => {
              editor.updateProperties([rect.id], (draft) => {
                draft.fills[0] = next
              }, '修改图片填充')
            }}
          />
        </PendingEditContext.Provider>
      )
    }

    await act(async () => root.render(<Harness />))
    // Open the image fill popover.
    const swatch = mount.querySelector<HTMLButtonElement>('.paint-color-row .color-swatch-trigger')
    expect(swatch).not.toBeNull()
    await act(async () => swatch?.click())
    const popover = document.body.querySelector<HTMLElement>('.property-color-popover')
    expect(popover).not.toBeNull()
    const slider = popover?.querySelector<HTMLInputElement>('[data-testid="image-adjust-controls"] input[type="range"]')
    expect(slider).not.toBeNull()

    // Non-adjustment keys like Tab must not start a transaction.
    await act(async () => {
      slider?.focus()
      pressKey(slider as HTMLInputElement, { key: 'Tab' })
    })
    expect(editor.interactionActive).toBe(false)

    // Adjustment key opens transaction; first Escape cancels adjustment while keeping
    // the host popover open (#6548), and a second Escape closes the popover cleanly.
    await act(async () => {
      pressKey(slider as HTMLInputElement, { key: 'ArrowRight' })
    })
    expect(editor.interactionActive).toBe(true)
    await act(async () => {
      pressKey(slider as HTMLInputElement, { key: 'Escape' })
    })
    expect(editor.interactionActive).toBe(false)
    expect(document.body.querySelector('.property-color-popover')).not.toBeNull()
    await act(async () => {
      pressKey(slider as HTMLInputElement, { key: 'Escape' })
    })
    expect(document.body.querySelector('.property-color-popover')).toBeNull()
    expect(editor.interactionActive).toBe(false)

    // Inline slider: pressing Escape directly while focused must also not open or leak interactionActive.
    const inlineSlider = mount.querySelector<HTMLInputElement>('[data-testid="image-adjust-controls"] input[type="range"]')
    expect(inlineSlider).not.toBeNull()
    await act(async () => {
      inlineSlider?.focus()
      pressKey(inlineSlider as HTMLInputElement, { key: 'Escape' })
    })
    expect(editor.interactionActive).toBe(false)

    // Unmounting mid-drag releases interactionActive via cleanup.
    await act(async () => {
      pointerEvent(inlineSlider as HTMLInputElement, 'pointerdown', 10, 10)
    })
    expect(editor.interactionActive).toBe(true)
    await act(async () => root.unmount())
    expect(editor.interactionActive).toBe(false)
    root = createRoot(mount)
  })

  test('Figma dark mode styles image adjust slider tracks and thumbs with high contrast', () => {
    const css = readCss('./figma-editor-workspace.css')
    const trackRules = findRules(
      css,
      (sel) =>
        sel.includes(':root[data-figma-appearance="dark"]') &&
        sel.includes('.property-color-popover input[type="range"]:not(.property-color-hue):not(.property-color-opacity)') &&
        sel.includes('.image-adjust-sliders input[type="range"]'),
    )
    expect(trackRules).toHaveLength(1)
    const trackDecls = declsOf(trackRules[0])
    expect(trackDecls.background).toBe('#46464a')

    const thumbRules = findRules(
      css,
      (sel) =>
        sel.includes(':root[data-figma-appearance="dark"]') &&
        sel.includes('::-webkit-slider-thumb') &&
        sel.includes('.image-adjust-sliders'),
    )
    expect(thumbRules).toHaveLength(1)
    const thumbDecls = declsOf(thumbRules[0])
    expect(thumbDecls.background).toBe('#ffffff')
    expect(contrast(thumbDecls.background, trackDecls.background)).toBeGreaterThanOrEqual(4.5)
  })

  test('video fill inspector uses draft trim inputs, hides dead posterTime, and guards static image controls with !p.video', async () => {
    const doc = blank('Video fill #5019')
    const rect = node('rectangle', 10, 10, 160, 90)
    rect.fills = [
      {
        ...paint('#000000'),
        kind: 'image',
        image: PNG_1X1,
        video: MP4_DATA,
        videoSettings: { autoplay: false, loop: true, muted: true, trimStart: 5 },
      },
    ]
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]
    const editor = track(new Editor(doc))
    editor.select([rect.id])

    function Harness() {
      const state = useSyncExternalStore(editor.subscribe, editor.snapshot)
      const current = state.doc.nodes[rect.id]
      return (
        <PendingEditContext.Provider value={editor}>
          <PaintEditor
            value={current.fills[0]}
            maxImagePixels={16_000_000}
            nodeId={rect.id}
            editor={editor}
            onChange={(next: Paint) => {
              editor.updateProperties([rect.id], (draft) => {
                draft.fills[0] = next
              }, '修改视频填充')
            }}
          />
        </PendingEditContext.Provider>
      )
    }

    await act(async () => root.render(<Harness />))
    // Dead posterTime control and static image adjust / bitmap / AI controls must not render on video fills.
    expect(mount.querySelector('[data-testid="video-poster-time"]')).toBeNull()
    expect(mount.querySelector('[data-testid="image-adjust-controls"]')).toBeNull()
    expect(mount.querySelector('.image-adjust')).toBeNull()
    expect(mount.querySelector('[data-testid="bitmap-inspector-actions"]')).toBeNull()
    expect(mount.querySelector('.design-ai-actions')).toBeNull()
    expect(mount.textContent).not.toContain('提升分辨率')

    // Typing "1" then "0" into trimEnd must not clamp per-keystroke into "50" or spam Undo.
    const trimEnd = mount.querySelector<HTMLInputElement>('[data-testid="video-trim-end"]')
    expect(trimEnd).not.toBeNull()
    const versionBefore = editor.state.version
    await act(async () => {
      trimEnd?.focus()
      setFieldValue(trimEnd as HTMLInputElement, '1')
    })
    expect(trimEnd?.value).toBe('1')
    expect(editor.state.version).toBe(versionBefore)
    expect(editor.state.doc.nodes[rect.id].fills[0].videoSettings?.trimEnd).toBeUndefined()

    await act(async () => {
      setFieldValue(trimEnd as HTMLInputElement, '10')
    })
    expect(trimEnd?.value).toBe('10')
    expect(editor.state.version).toBe(versionBefore)

    await act(async () => {
      pressKey(trimEnd as HTMLInputElement, { key: 'Enter' })
    })
    expect(editor.state.doc.nodes[rect.id].fills[0].videoSettings?.trimEnd).toBe(10)
    expect(editor.state.version).toBe(versionBefore + 1)
    expect(trimEnd?.value).toBe('10')

    // Out-of-bounds value clamps only on commit.
    await act(async () => {
      trimEnd?.focus()
      setFieldValue(trimEnd as HTMLInputElement, '2')
    })
    expect(trimEnd?.value).toBe('2')
    await act(async () => {
      trimEnd?.blur()
    })
    expect(editor.state.doc.nodes[rect.id].fills[0].videoSettings?.trimEnd).toBe(5)
    expect(trimEnd?.value).toBe('5')
  })
})

describe('#5025 Dark mode contrast, modal keyboard hijack, color profile, spec dialog, connector & nudge', () => {
  test('dark mode CSS fixes non-solid .paint-color-row, font popover footer/VF badge, and .color-modal rules', () => {
    const figmaCss = readCss('./figma-editor-workspace.css')
    const paintRow = findRules(
      figmaCss,
      (sel) => sel === ':root[data-figma-appearance="dark"] .editor-shell[data-ui-mode="figma"] .paint-color-row',
    )[0]
    expect(paintRow).toBeDefined()
    const paintDecls = declsOf(paintRow)
    expect(paintDecls.background).toBe('#383838')
    expect(paintDecls.color).toBe('#ffffff')
    expect(contrast(paintDecls.color, paintDecls.background)).toBeGreaterThanOrEqual(4.5)

    const modalCss = readCss('./modal-system.css')
    const footerRule = findRules(modalCss, (sel) => sel === ':root[data-figma-appearance="dark"] .figma-font-popover-footer')[0]
    expect(footerRule).toBeDefined()
    expect(declsOf(footerRule).background).toBe('#242426')
    expect(contrast('#b3b3b3', declsOf(footerRule).background)).toBeGreaterThanOrEqual(4.5)

    const badgeRule = findRules(modalCss, (sel) => sel === ':root[data-figma-appearance="dark"] .figma-font-badge')[0]
    expect(badgeRule).toBeDefined()
    const badgeDecls = declsOf(badgeRule)
    expect(contrast(badgeDecls.color, badgeDecls.background)).toBeGreaterThanOrEqual(4.5)

    const stylesCss = readCss('./styles.css')
    const colorModalP = findRules(stylesCss, (sel) => sel === '.color-modal p')[0]
    expect(colorModalP).toBeDefined()
    expect(declsOf(colorModalP).color).toContain('var(--workspace-muted')

    const staleButtonRule = findRules(stylesCss, (sel) => sel.startsWith('.color-modal button:not('))[0]
    expect(staleButtonRule).toBeDefined()
    expect(normSelector(staleButtonRule)).toContain(':not(.dialog-close-btn)')
    expect(normSelector(staleButtonRule)).toContain(":not([role='tab'])")
    expect(normSelector(staleButtonRule)).toContain(':not(.dialog-btn)')
    expect(normSelector(staleButtonRule)).toContain(":not([aria-label='关闭文档设置'])")
  })

  test('open MenuSelect listbox owns keyboard so Backspace does not delete selected canvas layers', async () => {
    const doc = blank('MenuSelect Backspace #5025')
    const rect = node('rectangle', 20, 20, 100, 80)
    rect.name = 'DeleteViaMenuSelect'
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]
    const editor = track(new Editor(doc))
    editor.select([rect.id])

    await act(async () =>
      root.render(
        <MenuSelect
          label="填充类型"
          value="solid"
          options={[
            { value: 'solid', label: '纯色' },
            { value: 'linear', label: '线性渐变' },
          ]}
          onChange={() => {}}
        />,
      ),
    )

    const trigger = mount.querySelector<HTMLButtonElement>('.menu-select-trigger')
    expect(trigger).not.toBeNull()
    await act(async () => trigger?.click())
    const listbox = document.body.querySelector<HTMLElement>('[role="listbox"]')
    expect(listbox).not.toBeNull()
    expect(listbox?.contains(document.activeElement)).toBe(true)
    expect(modalOwnsKeyboard(document.activeElement)).toBe(true)

    const backspace = new KeyboardEvent('keydown', { key: 'Backspace', code: 'Backspace', bubbles: true, cancelable: true })
    Object.defineProperty(backspace, 'target', { value: document.activeElement })
    const handled = await dispatchEditorShortcut(editor, backspace, {
      profile: 'figma-like',
      platform: 'mac',
      uiMode: 'figma',
    })
    expect(handled).toBe(false)
    expect(editor.state.doc.nodes[rect.id]).toBeDefined()
  })

  test('ExportPanel capture-phase Tab does not steal focus out of a nested .property-color-popover', async () => {
    const doc = blank('ExportPanel Tab #5025')
    const rect = node('rectangle', 0, 0, 100, 100)
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]
    const editor = track(new Editor(doc))

    await act(async () => root.render(<ExportPanel editor={editor} onClose={() => {}} />))

    // Simulate a body-portaled color popover owned by ExportPanel (e.g. JPEG matte color picker).
    const popover = document.createElement('div')
    popover.className = 'property-color-popover'
    const innerInput = document.createElement('input')
    popover.append(innerInput)
    document.body.append(popover)
    innerInput.focus()
    expect(document.activeElement).toBe(innerInput)

    await act(async () => {
      pressKey(innerInput, { key: 'Tab' })
    })
    expect(popover.contains(document.activeElement)).toBe(true)
    popover.remove()
  })

  test('ColorPanel keeps pending space selected and cancels pending switch on first Escape before closing', async () => {
    const doc = blank('ColorPanel Escape #5025')
    doc.schemaVersion = 4
    doc.rasterProfile = 'figma'
    doc.colorManagement = { documentSpace: 'srgb', referenceWhiteNits: 203, peakLuminanceNits: 1000 }
    const editor = track(new Editor(doc))
    const exports = new ExportOwner()
    exportOwners.push(exports)
    const onClose = vi.fn()

    await act(async () => root.render(<ColorPanel editor={editor} exports={exports} onClose={onClose} />))
    expect(document.body.querySelector('select[aria-label="默认颜色空间"]')).toBeNull()
    const select = document.body.querySelector<HTMLButtonElement>('button[role="combobox"][aria-label="默认颜色空间"]')
    expect(select).not.toBeNull()
    expect(select?.dataset.value).toBe('srgb')

    await act(async () => { select!.click() })
    await act(async () => {
      document.body.querySelector<HTMLButtonElement>('[role="listbox"] [role="option"][data-value="display-p3"]')!.click()
    })
    expect(select?.dataset.value).toBe('display-p3')
    expect(document.body.querySelector('.color-space-choice')).not.toBeNull()

    // First Escape cancels pending space without closing ColorPanel.
    const dialog = document.body.querySelector<HTMLElement>('[role="dialog"]')
    await act(async () => {
      pressKey(dialog as HTMLElement, { key: 'Escape' })
    })
    expect(onClose).not.toHaveBeenCalled()
    expect(document.body.querySelector('.color-space-choice')).toBeNull()
    expect(select?.dataset.value).toBe('srgb')

    // Second Escape closes ColorPanel.
    await act(async () => {
      pressKey(dialog as HTMLElement, { key: 'Escape' })
    })
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  test('Figma page inspector omits color-profile section (#8101) while Sketch page inspector keeps reversible sRGB <-> Display P3 switch', async () => {
    const doc = blank('Color profile reversible #5025')
    doc.rasterProfile = 'analytic'
    const rect = node('rectangle', 20, 20, 80, 60)
    rect.fills = [paint('#ff0000')]
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]
    const editor = track(new Editor(doc))

    // #8101: Figma empty Page inspector only keeps Page / Variables / Styles / Export.
    await act(async () =>
      root.render(
        <PendingEditContext.Provider value={editor}>
          <Inspector editor={editor} onOpenDocumentColors={() => {}} />
        </PendingEditContext.Provider>,
      ),
    )
    expect(mount.querySelector('[data-property-section="color-profile"]')).toBeNull()
    expect(mount.querySelector('[data-testid="document-color-profile-switch"]')).toBeNull()

    // Sketch document inspector still exposes the color profile switch modal.
    interfacePreference.set({ locale: 'zh-CN', uiMode: 'sketch' })
    await act(async () =>
      root.render(
        <PendingEditContext.Provider value={editor}>
          <Inspector editor={editor} onOpenDocumentColors={() => {}} />
        </PendingEditContext.Provider>,
      ),
    )
    const sketchToggle = mount.querySelector<HTMLButtonElement>('[data-testid="sketch-document-color-profile-switch"]')
    expect(sketchToggle).not.toBeNull()
    expect(editor.state.doc.colorManagement).toBeUndefined()
    expect(editor.state.doc.rasterProfile).toBe('analytic')

    await act(async () => sketchToggle?.click())
    const confirmAssign = document.querySelector<HTMLButtonElement>('[data-testid="sketch-color-profile-assign"]')
    expect(confirmAssign).not.toBeNull()
    await act(async () => confirmAssign?.click())
    expect(editor.state.doc.colorManagement?.documentSpace).toBe('display-p3')
    expect(editor.state.doc.rasterProfile).toBe('figma')
    expect(editor.state.doc.nodes[rect.id].fills[0].color).toBe('#ff0000')
  })

  test('SpecificationDialog confirms unsaved Markdown on Escape, closes on session switch, and BoardPanel exposes spec actions', async () => {
    const doc = blank('Spec #5025')
    const spec = createSpecification('zh-CN', { x: 40, y: 40 })
    doc.schemaVersion = 10
    doc.nodes[spec.id] = spec
    doc.pages[0].children = [spec.id]
    const editor = track(new Editor(doc))
    const onClose = vi.fn()

    await act(async () =>
      root.render(
        <SpecificationDialog
          editor={editor}
          session={{ mode: 'edit', node: spec, session: editor.sessionGeneration, documentId: doc.id, page: doc.pages[0].id }}
          onClose={onClose}
        />,
      ),
    )

    const textarea = document.querySelector<HTMLTextAreaElement>('.specification-editor textarea')
    expect(textarea).not.toBeNull()
    await act(async () => {
      setFieldValue(textarea as HTMLTextAreaElement, '# Updated\nUnsaved paragraphs')
    })

    const dialog = document.querySelector<HTMLElement>('.specification-editor[role="dialog"]')
    await act(async () => {
      pressKey(dialog as HTMLElement, { key: 'Escape' })
    })
    expect(onClose).not.toHaveBeenCalled()
    const confirmBox = document.querySelector<HTMLElement>('[data-testid="specification-discard-confirm"]')
    expect(confirmBox).not.toBeNull()
    expect(confirmBox?.getAttribute('role')).toBe('alertdialog')

    // Second Escape returns to editing without discarding.
    await act(async () => {
      pressKey(dialog as HTMLElement, { key: 'Escape' })
    })
    expect(onClose).not.toHaveBeenCalled()
    expect(document.querySelector('[data-testid="specification-discard-confirm"]')).toBeNull()
    expect(textarea?.value).toBe('# Updated\nUnsaved paragraphs')

    // Switching workspace tab / loading another document automatically closes the dialog.
    await act(async () => {
      editor.load(blank('Next Tab'))
    })
    expect(onClose).toHaveBeenCalledTimes(1)

    // BoardPanel exposes Edit specification and Export Markdown when a spec node is selected.
    const onEditSpec = vi.fn()
    const specEditor = track(new Editor(doc))
    specEditor.select([spec.id])
    await act(async () =>
      root.render(<BoardPanel editor={specEditor} node={specEditor.state.doc.nodes[spec.id]} onEditSpecification={onEditSpec} />),
    )
    const editBtn = mount.querySelector<HTMLButtonElement>('[data-testid="spec-edit-button"]')
    const exportBtn = mount.querySelector<HTMLButtonElement>('[data-testid="spec-export-markdown"]')
    expect(editBtn).not.toBeNull()
    expect(exportBtn).not.toBeNull()
    await act(async () => editBtn?.click())
    expect(onEditSpec).toHaveBeenCalledWith(spec.id)
  })

  test('connector tool single click creates no ghost node while dragging creates a connector, and Cmd+K finds Nudge amount', async () => {
    const doc = blank('Connector & Nudge #5025')
    const editor = track(new Editor(doc))
    editor.set({ tool: 'connector-elbowed' })

    let handlers: ReturnType<typeof useUtilityTools> | null = null
    function ToolHarness() {
      handlers = useUtilityTools(editor, 'connector-elbowed', () => null, 1)
      return null
    }

    await act(async () => root.render(<ToolHarness />))
    const makeEvt = (clientX: number, clientY: number) =>
      ({
        pointerId: 1,
        isPrimary: true,
        button: 0,
        clientX,
        clientY,
        shiftKey: false,
        altKey: false,
        ctrlKey: false,
        metaKey: false,
        currentTarget: { setPointerCapture: () => {} },
      }) as unknown as React.PointerEvent

    // Single click without drag must NOT commit a 0.01x0.01 ghost connector.
    await act(async () => {
      handlers?.start(makeEvt(100, 100), { x: 100, y: 100 }, 1)
      handlers?.end(makeEvt(100, 100), { x: 100, y: 100 })
    })
    expect(Object.keys(editor.state.doc.nodes)).toHaveLength(0)

    // Dragging across the canvas commits a real connector node.
    await act(async () => {
      handlers?.start(makeEvt(100, 100), { x: 100, y: 100 }, 1)
      handlers?.move(makeEvt(240, 180), { x: 240, y: 180 })
      handlers?.end(makeEvt(240, 180), { x: 240, y: 180 })
    })
    expect(Object.keys(editor.state.doc.nodes)).toHaveLength(1)

    // Command search finds Nudge amount in both zh-CN and English, and dispatches to 'input' settings tab.
    const zhEntries = commandSearchEntries(editor, { profile: 'figma-like', platform: 'mac', desktop: true, uiMode: 'figma' }, 'zh-CN')
    expect(filterCommandSearch(zhEntries, '微移').some((item) => item.action.kind === 'command' && item.action.command === 'nudge-amount')).toBe(true)
    const enEntries = commandSearchEntries(editor, { profile: 'figma-like', platform: 'mac', desktop: true, uiMode: 'figma' }, 'en')
    expect(filterCommandSearch(enEntries, 'Nudge amount').some((item) => item.action.kind === 'command' && item.action.command === 'nudge-amount')).toBe(true)

    const sections: string[] = []
    const unsub = subscribeSettingsSection((section) => sections.push(section))
    await dispatchEditorCommand(editor, 'nudge-amount')
    unsub()
    expect(sections).toEqual(['input'])
  })
})

describe('#5036 Font variation axes pointer deadlock & new text Cmd+Z', () => {
  test('typing wdth in variation axes lets user click sibling value input or toolbar without pointer deadlock', async () => {
    const doc = blank('Variation axes #5036')
    const txt = node('text', 20, 20, 180, 40)
    txt.text = 'EditMeText'
    txt.textStyle = defaultTextStyle()
    doc.nodes[txt.id] = txt
    doc.pages[0].children = [txt.id]
    const editor = track(new Editor(doc))
    editor.select([txt.id])

    function AppShellHarness() {
      const state = useSyncExternalStore(editor.subscribe, editor.panelSnapshot ?? editor.snapshot)
      return (
        <div
          onPointerDownCapture={(e) => {
            const target = e.target as Element
            if (target !== document.activeElement && !pendingEditOwnsTarget(editor, target) && !commitPendingEdits(editor)) {
              e.preventDefault()
              e.stopPropagation()
            }
          }}
        >
          <PendingEditContext.Provider value={editor}>
            <TextStylePanel editor={editor} node={state.doc.nodes[txt.id]} ids={[txt.id]} />
          </PendingEditContext.Provider>
          <button type="button" aria-label="画框" onClick={() => editor.set({ tool: 'frame' })}>
            Frame
          </button>
        </div>
      )
    }

    await act(async () => root.render(<AppShellHarness />))
    const addBtn = mount.querySelector<HTMLButtonElement>('button[aria-label="添加变体轴"]')
    expect(addBtn).not.toBeNull()
    await act(async () => addBtn?.click())

    const tag1 = mount.querySelector<HTMLInputElement>('input[aria-label="变体轴标签 1"]')
    const val1 = mount.querySelector<HTMLInputElement>('input[aria-label="变体轴数值 1"]')
    expect(tag1).not.toBeNull()
    expect(val1).not.toBeNull()

    await act(async () => {
      tag1?.focus()
      setFieldValue(tag1 as HTMLInputElement, 'wdth')
    })

    // Clicking sibling value input must NOT be blocked by onPointerDownCapture / commitPendingEdits.
    expect(pendingEditOwnsTarget(editor, val1)).toBe(true)
    const downOnVal = pointerEvent(val1 as HTMLInputElement, 'pointerdown', 10, 10)
    expect(downOnVal.defaultPrevented).toBe(false)
    await act(async () => {
      val1?.focus()
      setFieldValue(val1 as HTMLInputElement, '100')
    })
    await act(async () => {
      val1?.blur()
    })
    expect(editor.state.doc.nodes[txt.id].textStyle?.variations).toEqual([{ tag: 'wdth', value: 100 }])

    // Add a 2nd incomplete row ("slnt", empty value), then click toolbar Frame button to abandon cleanly.
    await act(async () => addBtn?.click())
    const tag2 = mount.querySelector<HTMLInputElement>('input[aria-label="变体轴标签 2"]')
    expect(tag2).not.toBeNull()
    await act(async () => {
      tag2?.focus()
      setFieldValue(tag2 as HTMLInputElement, 'slnt')
    })
    const frameBtn = mount.querySelector<HTMLButtonElement>('button[aria-label="画框"]')
    expect(frameBtn).not.toBeNull()
    let downOnFrame: MouseEvent | undefined
    await act(async () => {
      downOnFrame = pointerEvent(frameBtn as HTMLButtonElement, 'pointerdown', 5, 5)
    })
    expect(downOnFrame?.defaultPrevented).toBe(false)
    await act(async () => frameBtn?.click())
    expect(editor.state.tool).toBe('frame')
    expect(editor.state.doc.nodes[txt.id].textStyle?.variations).toEqual([{ tag: 'wdth', value: 100 }])
  })

  test('Cmd+Z while editing a newly created text layer undoes recent typing/bold instead of deleting the text layer', async () => {
    const doc = blank('New text Cmd+Z #5036')
    const existingRect = node('rectangle', 10, 10, 80, 50)
    doc.nodes[existingRect.id] = existingRect
    doc.pages[0].children = [existingRect.id]
    const editor = track(new Editor(doc))

    // Simulate T-tool creation of a new text layer.
    const freshText = node('text', 120, 80, 100, 24)
    freshText.text = ''
    freshText.textStyle = defaultTextStyle()
    editor.change('新建文字', (draft) => {
      draft.nodes[freshText.id] = freshText
      draft.pages[0].children.push(freshText.id)
    }, [freshText.id])
    expect(Object.keys(editor.state.doc.nodes)).toHaveLength(2)

    await act(async () =>
      root.render(
        <CanvasTextEditor
          node={editor.state.doc.nodes[freshText.id]}
          document={editor.state.doc}
          editor={editor}
          matrix={[1, 0, 0, 1, 0, 0]}
          viewport={{ width: 1000, height: 700 }}
          onClose={vi.fn()}
          onPreview={vi.fn()}
          discardIfEmpty
          newLayer
        />,
      ),
    )

    const textarea = mount.querySelector<HTMLTextAreaElement>('textarea')
    expect(textarea).not.toBeNull()
    await act(async () => {
      setFieldValue(textarea as HTMLTextAreaElement, 'Hello World')
      textarea?.setSelectionRange(11, 11)
    })
    await act(async () => {
      pressKey(textarea as HTMLTextAreaElement, { key: 'b', code: 'KeyB', metaKey: true })
    })
    await act(async () => {
      setFieldValue(textarea as HTMLTextAreaElement, 'Hello World typo')
      textarea?.setSelectionRange(16, 16)
    })
    await act(async () => {
      pressKey(textarea as HTMLTextAreaElement, { key: 'z', code: 'KeyZ', metaKey: true })
    })

    // The newly created text layer MUST survive Cmd+Z and revert only the recent bold " typo" edit.
    expect(Object.keys(editor.state.doc.nodes)).toHaveLength(2)
    expect(editor.state.doc.nodes[freshText.id]).toBeDefined()
    expect(editor.state.doc.nodes[freshText.id].text).toBe('Hello World')

    // Even without Cmd+B, typing into a fresh newLayer and pressing Cmd+Z must keep the text layer alive.
    const plainText = node('text', 260, 80, 100, 24)
    plainText.text = ''
    plainText.textStyle = defaultTextStyle()
    editor.change('新建文字', (draft) => {
      draft.nodes[plainText.id] = plainText
      draft.pages[0].children.push(plainText.id)
    }, [plainText.id])
    expect(Object.keys(editor.state.doc.nodes)).toHaveLength(3)
    await act(async () =>
      root.render(
        <CanvasTextEditor
          key={plainText.id}
          node={editor.state.doc.nodes[plainText.id]}
          document={editor.state.doc}
          editor={editor}
          matrix={[1, 0, 0, 1, 0, 0]}
          viewport={{ width: 1000, height: 700 }}
          onClose={vi.fn()}
          onPreview={vi.fn()}
          discardIfEmpty
          newLayer
        />,
      ),
    )
    const plainArea = mount.querySelector<HTMLTextAreaElement>('textarea')
    await act(async () => {
      setFieldValue(plainArea as HTMLTextAreaElement, 'Draft text')
    })
    await act(async () => {
      pressKey(plainArea as HTMLTextAreaElement, { key: 'z', code: 'KeyZ', metaKey: true })
    })
    expect(Object.keys(editor.state.doc.nodes)).toHaveLength(3)
    expect(editor.state.doc.nodes[plainText.id]).toBeDefined()
    expect(editor.state.doc.nodes[plainText.id].text).toBe('')
  })
})

describe('#5037 Color picker Hex f00, gradient stop offset, selection colors opacity & eyedropper unbind', () => {
  test('InlineColorDialog synchronously commits 3-digit Hex f00 on Enter and shorthand Hex on outside click', async () => {
    const doc = blank('Hex f00 #5037')
    doc.pages[0].background = '#ffe4b5'
    const editor = track(new Editor(doc))

    await act(async () =>
      root.render(
        <PendingEditContext.Provider value={editor}>
          <Inspector editor={editor} />
        </PendingEditContext.Provider>,
      ),
    )

    const swatch = mount.querySelector<HTMLButtonElement>('[data-property-section="page"] .color-swatch-trigger')
    expect(swatch).not.toBeNull()
    await act(async () => swatch?.click())

    const popover = document.body.querySelector<HTMLElement>('.property-color-popover')
    expect(popover).not.toBeNull()
    const hexInput = popover?.querySelector<HTMLInputElement>('input[aria-label="填充颜色值"]')
    expect(hexInput).not.toBeNull()

    await act(async () => {
      setFieldValue(hexInput as HTMLInputElement, 'f00')
    })
    await act(async () => {
      pressKey(hexInput as HTMLInputElement, { key: 'Enter' })
    })
    expect(document.body.querySelector('.property-color-popover')).toBeNull()
    expect(editor.state.doc.pages[0].background).toBe('#ff0000')

    // Reopen and commit 3-digit Hex 0f0 via outside pointerdown.
    await act(async () => swatch?.click())
    const hexInput2 = document.body.querySelector<HTMLInputElement>('.property-color-popover input[aria-label="填充颜色值"]')
    expect(hexInput2).not.toBeNull()
    await act(async () => {
      setFieldValue(hexInput2 as HTMLInputElement, '0f0')
    })
    await act(async () => {
      pointerEvent(document.body, 'pointerdown', 0, 0)
    })
    expect(document.body.querySelector('.property-color-popover')).toBeNull()
    expect(editor.state.doc.pages[0].background).toBe('#00ff00')

    // Reopen and commit 1-digit Hex f -> #ffffff and 2-digit Hex ab -> #ababab on Enter.
    await act(async () => swatch?.click())
    const hexInput3 = document.body.querySelector<HTMLInputElement>('.property-color-popover input[aria-label="填充颜色值"]')
    await act(async () => {
      setFieldValue(hexInput3 as HTMLInputElement, 'f')
    })
    await act(async () => {
      pressKey(hexInput3 as HTMLInputElement, { key: 'Enter' })
    })
    expect(editor.state.doc.pages[0].background).toBe('#ffffff')

    await act(async () => swatch?.click())
    const hexInput4 = document.body.querySelector<HTMLInputElement>('.property-color-popover input[aria-label="填充颜色值"]')
    await act(async () => {
      setFieldValue(hexInput4 as HTMLInputElement, 'ab')
    })
    await act(async () => {
      pressKey(hexInput4 as HTMLInputElement, { key: 'Enter' })
    })
    expect(editor.state.doc.pages[0].background).toBe('#ababab')
  })

  test('gradient stop offset % input uses draft state so typing 80 on a 3-stop gradient commits cleanly', async () => {
    const doc = blank('Gradient stop offset #5037')
    const rect = node('rectangle', 20, 20, 120, 80)
    rect.fills = [
      {
        ...paint('#ff0000'),
        kind: 'linear',
        stops: [
          { offset: 0, color: '#ff0000' },
          { offset: 0.5, color: '#00ff00' },
          { offset: 1, color: '#0000ff' },
        ],
      },
    ]
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]
    const editor = track(new Editor(doc))
    editor.select([rect.id])

    await act(async () =>
      root.render(
        <PendingEditContext.Provider value={editor}>
          <Inspector editor={editor} />
        </PendingEditContext.Provider>,
      ),
    )

    const swatch = mount.querySelector<HTMLButtonElement>('.paint-color-row[data-gradient] .color-swatch-trigger')
    expect(swatch).not.toBeNull()
    await act(async () => swatch?.click())

    const offsets = () => [...document.body.querySelectorAll<HTMLInputElement>('.popover-gradient-stop-offset')]
    expect(offsets()).toHaveLength(3)
    const stop3 = offsets()[2]

    // Typing "8" must stay "8" (never clamped immediately to "50").
    await act(async () => {
      stop3.focus()
      setFieldValue(stop3, '8')
    })
    expect(stop3.value).toBe('8')
    expect(editor.state.doc.nodes[rect.id].fills[0].stops[2].offset).toBe(1)

    // Continuing with "80" and pressing Enter commits 0.8 cleanly.
    await act(async () => {
      setFieldValue(stop3, '80')
    })
    expect(stop3.value).toBe('80')
    await act(async () => {
      pressKey(stop3, { key: 'Enter' })
    })
    expect(editor.state.doc.nodes[rect.id].fills[0].stops.map((s) => s.offset)).toEqual([0, 0.5, 0.8])
  })

  test('SelectionColorsPanel passes opacityMixed so mixed opacity shows Mixed and setting 50 updates paint.opacity without double alpha', async () => {
    const doc = blank('Selection colors mixed opacity #5037')
    const red100 = node('rectangle', 0, 0, 80, 80)
    red100.name = 'Red100'
    red100.fills = [{ ...paint('#ff0000'), opacity: 1 }]
    const red50 = node('rectangle', 100, 0, 80, 80)
    red50.name = 'Red50'
    red50.fills = [{ ...paint('#ff0000'), opacity: 0.5 }]
    doc.nodes[red100.id] = red100
    doc.nodes[red50.id] = red50
    doc.pages[0].children = [red100.id, red50.id]
    const editor = track(new Editor(doc))
    editor.select([red100.id, red50.id])

    await act(async () =>
      root.render(
        <PendingEditContext.Provider value={editor}>
          <SelectionColorsPanel editor={editor} />
        </PendingEditContext.Provider>,
      ),
    )

    const swatch = mount.querySelector<HTMLButtonElement>('.selection-color-row .color-swatch-trigger')
    expect(swatch).not.toBeNull()
    await act(async () => swatch?.click())

    const opacityInput = document.body.querySelector<HTMLInputElement>('.property-color-popover input[aria-label="填充不透明度 %"]')
    expect(opacityInput).not.toBeNull()
    expect(opacityInput?.value).toBe('')
    expect(opacityInput?.placeholder).toBe('混合')

    await act(async () => {
      setFieldValue(opacityInput as HTMLInputElement, '50')
    })
    await act(async () => {
      pressKey(opacityInput as HTMLInputElement, { key: 'Enter' })
    })

    expect(editor.state.doc.nodes[red100.id].fills[0].color).toBe('#ff0000')
    expect(editor.state.doc.nodes[red100.id].fills[0].opacity).toBe(0.5)
    expect(editor.state.doc.nodes[red50.id].fills[0].color).toBe('#ff0000')
    expect(editor.state.doc.nodes[red50.id].fills[0].opacity).toBe(0.5)
  })

  test('eyedropper drag-sample unbinds color variable and paint style so commit does not snap back to original color', async () => {
    const doc = blank('Eyedropper variable unbind #5037')
    doc.schemaVersion = 6
    doc.designSystem = emptySystem()
    const varBlue = node('rectangle', 20, 20, 80, 80)
    varBlue.name = 'VarBlue'
    varBlue.fills = [paint('#0000ff')]
    const styled = node('rectangle', 120, 20, 80, 80)
    styled.name = 'StyledBlue'
    styled.fills = [paint('#0000ff')]
    doc.nodes[varBlue.id] = varBlue
    doc.nodes[styled.id] = styled
    doc.pages[0].children = [varBlue.id, styled.id]
    const editor = track(new Editor(doc))

    let primaryVarId = ''
    let paintStyleId = ''
    const setupResult = editor.change('Bind variable and style', (draft) => {
      const col = executeDesignSystemOperation(draft, 'collection.create', { name: 'Colors', modes: ['Light'] }, { pageId: draft.pages[0].id, selection: [] }).result as { id: string }
      const createdVar = executeDesignSystemOperation(
        draft,
        'variable.create',
        { collectionId: col.id, name: 'Primary', kind: 'color', values: { Light: '#0000ff' } },
        { pageId: draft.pages[0].id, selection: [] },
      ).result as { id: string }
      primaryVarId = createdVar.id
      executeDesignSystemOperation(
        draft,
        'variable.bind',
        { nodeId: varBlue.id, path: 'fills.0.color', variableId: primaryVarId },
        { pageId: draft.pages[0].id, selection: [varBlue.id] },
      )
      const createdStyle = executeDesignSystemOperation(
        draft,
        'style.create',
        { name: 'BrandBlue', kind: 'paint', value: [paint('#0000ff')] },
        { pageId: draft.pages[0].id, selection: [] },
      ).result as { id: string }
      paintStyleId = createdStyle.id
      executeDesignSystemOperation(
        draft,
        'style.apply',
        { nodeId: styled.id, field: 'fills', styleId: paintStyleId },
        { pageId: draft.pages[0].id, selection: [styled.id] },
      )
    })
    expect(setupResult.status).toBe('committed')
    expect(primaryVarId).not.toBe('')
    expect(paintStyleId).not.toBe('')
    expect(editor.state.doc.nodes[varBlue.id].bindings?.['fills.0.color']).toBe(primaryVarId)
    expect(editor.state.doc.nodes[styled.id].styleRefs?.fills).toBe(paintStyleId)
    editor.select([varBlue.id, styled.id])

    function PickerHarness() {
      const host = useRef<HTMLDivElement>(null)
      useCanvasColorPicker(editor, host)
      return (
        <div ref={host} data-testid="canvas-host-drag" style={{ opacity: 1, display: 'block', visibility: 'visible' }}>
          <canvas data-frame-visible="true" width={200} height={200} style={{ opacity: 1, display: 'block', visibility: 'visible' }} />
        </div>
      )
    }

    document.documentElement.style.opacity = '1'
    document.body.style.opacity = '1'
    mount.style.opacity = '1'
    await act(async () => root.render(<PickerHarness />))
    const hostEl = mount.querySelector<HTMLDivElement>('[data-testid="canvas-host-drag"]')
    const canvas = mount.querySelector<HTMLCanvasElement>('canvas')
    expect(hostEl).not.toBeNull()
    expect(canvas).not.toBeNull()
    const rectBox = { left: 0, top: 0, width: 200, height: 200, right: 200, bottom: 200, x: 0, y: 0, toJSON: () => ({}) } as DOMRect
    if (hostEl) hostEl.getBoundingClientRect = () => rectBox
    if (canvas) {
      canvas.getBoundingClientRect = () => rectBox
      canvas.getContext = (() => ({
        getImageData: (_x: number, _y: number, width: number, height: number) => {
          const data = new Uint8ClampedArray(Math.max(1, width) * Math.max(1, height) * 4)
          for (let at = 0; at < data.length; at += 4) {
            data[at] = 0
            data[at + 1] = 255
            data[at + 2] = 0
            data[at + 3] = 255
          }
          return { data }
        },
      })) as unknown as typeof canvas.getContext
    }

    // Press I -> drag loupe across canvas -> release.
    const pickPromise = pickSelectionColor(editor).catch(() => undefined)
    await act(async () => {
      pointerEvent(canvas as HTMLCanvasElement, 'pointerdown', 40, 40)
    })
    await settle()
    await act(async () => {
      pointerEvent(window, 'pointermove', 120, 120)
    })
    await settle()
    await act(async () => {
      pointerEvent(window, 'pointerup', 120, 120)
    })
    await settle()
    await pickPromise

    expect(editor.state.doc.nodes[varBlue.id].fills[0].color).toBe('#00ff00')
    expect(editor.state.doc.nodes[varBlue.id].bindings?.['fills.0.color']).toBeUndefined()
    expect(editor.state.doc.nodes[styled.id].fills[0].color).toBe('#00ff00')
    expect(editor.state.doc.nodes[styled.id].styleRefs?.fills).toBeUndefined()
  })
})
