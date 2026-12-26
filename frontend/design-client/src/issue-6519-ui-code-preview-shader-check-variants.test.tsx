// @vitest-environment jsdom
// Focused regression tests for #6519:
// - InteractiveCodePreview dark-mode contrast, AppSelect replacements, Dev Mode readonly guard
// - ShaderControls negative/empty numeric & name drafts, ColorInput (no native color input)
// - CodeLayerPanel commit-on-blur/run (no per-keystroke undo/QuickJS restart), lock guard, initial status
// - CheckDesignsPanel Dev Mode / readOnly write guards
// - MultiEditVariants skipping locked/hidden variants and hiding Dev Mode floating actions
// jsdom + React unit/DOM contracts only; no real-GPU Electron acceptance is claimed.
import { readFileSync } from 'node:fs'
import { URL as FileURL } from 'node:url'
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { installDom, installTestGlobals } from './test-dom'
import { Editor } from './engine'
import { blank, node, paint, type DesignDocument } from './model'
import { emptySystem } from './design-system'
import { interfacePreference } from './interface-preference'
import { resetFigmaDevMode, setFigmaDevMode } from './figma-dev-mode'
import { InteractiveCodePreview } from './InteractiveCodePreview'
import { CODE_PREVIEW_CHANNEL, codePreviewSourceFromDesignCode } from './code-preview-source'
import { exportDesignCode } from './automation/export'
import { ShaderControls } from './ShaderControls'
import { defaultShaderDefinition, type ShaderDefinition } from './shader-model'
import { commitPendingEdits, hasPendingEdits } from './pending-edits'
import { CodeLayerPanel, CodeLayerSection, DEFAULT_CODE_LAYER_SOURCE } from './CodeLayerPanel'
import * as codeLayerSandbox from './code-layer-sandbox'
import { CheckDesignsPanel } from './CheckDesignsPanel'
import { CanvasSelectionFloatingActions } from './CanvasSelectionFloatingActions'
import { multiEditVariantsStatus, toggleMultiEditVariants } from './multi-edit-variants'
import { commandSearchEntries } from './command-search'
import { PendingEditContext } from './pending-edit-context'
import { shortcutPreference } from './shortcut-preference'

let dom: ReturnType<typeof installDom>
const roots: Root[] = []
const editors: Editor[] = []

function readLocal(relativePath: string): string {
  return readFileSync(new FileURL(relativePath, import.meta.url), 'utf8')
}

function makeEditor(doc = blank('Issue 6519')) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

function mount(element: ReactNode) {
  const host = document.createElement('div')
  document.body.append(host)
  const mounted = createRoot(host)
  roots.push(mounted)
  return {
    host,
    render: (next: ReactNode = element) => act(async () => { mounted.render(next) }),
  }
}

function setFieldValue(input: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto = input instanceof dom.window.HTMLTextAreaElement
    ? dom.window.HTMLTextAreaElement.prototype
    : dom.window.HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
  setter?.call(input, value)
  input.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
  input.dispatchEvent(new dom.window.Event('change', { bubbles: true }))
}

function relativeLuminance(hex: string): number {
  const clean = hex.replace('#', '')
  const channels = [0, 2, 4].map(offset => {
    const s = parseInt(clean.slice(offset, offset + 2), 16) / 255
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2]
}

function contrastRatio(fgHex: string, bgHex: string): number {
  const l1 = relativeLuminance(fgHex)
  const l2 = relativeLuminance(bgHex)
  const [light, dark] = l1 > l2 ? [l1, l2] : [l2, l1]
  return (light + 0.05) / (dark + 0.05)
}

function parseToken(css: string, selectorRegex: RegExp, token: string): string | undefined {
  const match = selectorRegex.exec(css)
  if (!match) return undefined
  const body = match[1]
  const prop = new RegExp(`${token}\\s*:\\s*(#[0-9a-fA-F]{6})`).exec(body)
  return prop?.[1]
}

function componentSetWithStates() {
  const doc = blank('Variants 6519')
  doc.schemaVersion = 39
  const set = node('section', 0, 0, 560, 140)
  set.name = 'Button'
  set.componentSet = true
  const makeVariant = (x: number, stateName: string, opts: { locked?: boolean; visible?: boolean } = {}) => {
    const v = node('frame', x, 20, 100, 60)
    v.name = `State=${stateName}`
    v.component = { variants: { State: stateName }, properties: {} }
    if (opts.locked) v.locked = true
    if (opts.visible === false) v.visible = false
    const label = node('text', 8, 8, 80, 20)
    label.name = 'Label'
    label.text = stateName
    v.children = [label.id]
    doc.nodes[v.id] = v
    doc.nodes[label.id] = label
    return { variant: v, label }
  }
  const a = makeVariant(10, 'Default')
  const b = makeVariant(130, 'Hover')
  const c = makeVariant(250, 'Locked', { locked: true })
  const d = makeVariant(370, 'Hidden', { visible: false })
  set.children = [a.variant.id, b.variant.id, c.variant.id, d.variant.id]
  doc.nodes[set.id] = set
  doc.pages[0].children = [set.id]
  return { doc, set, a, b, c, d }
}

beforeEach(() => {
  dom = installDom([
    'window', 'document', 'navigator', 'HTMLElement', 'HTMLButtonElement', 'HTMLInputElement',
    'HTMLSelectElement', 'HTMLTextAreaElement', 'HTMLIFrameElement', 'Element', 'Node',
    'Event', 'MouseEvent', 'KeyboardEvent', 'MessageEvent', 'FocusEvent', 'CompositionEvent',
    'PointerEvent', 'CustomEvent', 'localStorage',
  ], '<!doctype html><html><body></body></html>', 'https://design.invalid/')
  installTestGlobals({
    IS_REACT_ACT_ENVIRONMENT: true,
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
  })
  interfacePreference.reset()
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  shortcutPreference.set('figma-like')
  resetFigmaDevMode()
  setFigmaDevMode(false)
})

afterEach(async () => {
  for (const mounted of roots.splice(0)) await act(async () => mounted.unmount())
  for (const editor of editors.splice(0)) editor.dispose()
  interfacePreference.reset()
  shortcutPreference.set('figma-like')
  resetFigmaDevMode()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  dom.window.close()
})

describe('#6519 Defect 1: InteractiveCodePreview contrast, AppSelect, and Dev Mode readonly guard', () => {
  it('uses theme tokens for code-preview inputs and badge with WCAG AA contrast in light and dark themes', () => {
    const previewCss = readLocal('./code-preview.css')
    const figmaCss = readLocal('./figma-editor-workspace.css')
    const baseCss = readLocal('./styles.css')

    // No hardcoded white field background or low-contrast #1d4ed8 badge ink.
    expect(previewCss).toMatch(/\.code-preview-badge\s*\{[^}]*background:\s*var\(--badge-info-bg/)
    expect(previewCss).toMatch(/\.code-preview-badge\s*\{[^}]*color:\s*var\(--badge-info-fg/)
    const inputRule = /\.code-preview-fields input[^{]*\{([^}]*)\}/.exec(previewCss)?.[1] ?? ''
    expect(inputRule).toContain('var(--workspace-field')
    expect(inputRule).toContain('var(--workspace-text')
    expect(inputRule).not.toMatch(/background:\s*#fff\b/i)

    // Verify computed dark-mode contrast ratios from actual theme tokens (Figma Dark + Sketch Dark).
    const figmaDarkBlock = /:root\[data-figma-appearance="dark"\]\s*\{([\s\S]*?)\n\}/
    const figmaField = parseToken(figmaCss, figmaDarkBlock, '--workspace-field')
    const figmaText = parseToken(figmaCss, figmaDarkBlock, '--workspace-text')
    const figmaBadgeBg = parseToken(figmaCss, figmaDarkBlock, '--badge-info-bg')
    const figmaBadgeFg = parseToken(figmaCss, figmaDarkBlock, '--badge-info-fg')
    expect(figmaField && figmaText && figmaBadgeBg && figmaBadgeFg).toBeTruthy()
    expect(contrastRatio(figmaText!, figmaField!)).toBeGreaterThanOrEqual(4.5)
    expect(contrastRatio(figmaBadgeFg!, figmaBadgeBg!)).toBeGreaterThanOrEqual(4.5)

    const sketchBadgeBlock = /:root\[data-sketch-appearance="dark"\]\s*\{([^}]*--badge-info-bg[^}]*)\}/
    const sketchBadgeBg = parseToken(baseCss, sketchBadgeBlock, '--badge-info-bg')
    const sketchBadgeFg = parseToken(baseCss, sketchBadgeBlock, '--badge-info-fg')
    expect(sketchBadgeBg && sketchBadgeFg).toBeTruthy()
    expect(contrastRatio(sketchBadgeFg!, sketchBadgeBg!)).toBeGreaterThanOrEqual(4.5)
  })

  it('replaces all 3 native selects with AppSelect and disables Copy as Design Layers in Dev Mode / readOnly', async () => {
    const doc = blank('Preview 6519')
    doc.schemaVersion = 38
    const box = node('frame', 0, 0, 200, 100)
    box.name = 'Card'
    box.component = { variants: {}, properties: {} }
    const label = node('text', 10, 10, 120, 24)
    label.name = 'Headline'
    label.text = 'Hello'
    box.children = [label.id]
    doc.nodes = { [box.id]: box, [label.id]: label }
    doc.pages[0].children = [box.id]

    const editor = makeEditor(doc)
    editor.setMutationRestriction('开发模式只能查看，不能修改文档', 'figma-dev')
    const exported = exportDesignCode(doc)
    const source = codePreviewSourceFromDesignCode(exported)

    const { host, render } = mount(
      <InteractiveCodePreview editor={editor} initialSource={source} initialName="Dev preview" locale="en" />,
    )
    await render()

    // Copy as Design Layers button must be disabled in readOnly/Dev Mode and must not mutate doc.
    const copyBtn = host.querySelector<HTMLButtonElement>('[data-testid="copy-as-design-layers"]')!
    expect(copyBtn).not.toBeNull()
    expect(copyBtn.disabled).toBe(true)
    const beforeDoc = editor.state.doc
    await act(async () => { copyBtn.click() })
    expect(editor.state.doc).toBe(beforeDoc)

    // Clear restriction but enter Figma Dev Mode directly: button stays disabled.
    editor.setMutationRestriction(undefined, 'figma-dev')
    await act(async () => { setFigmaDevMode(true) })
    expect(host.querySelector<HTMLButtonElement>('[data-testid="copy-as-design-layers"]')!.disabled).toBe(true)
    await act(async () => { setFigmaDevMode(false) })
    expect(host.querySelector<HTMLButtonElement>('[data-testid="copy-as-design-layers"]')!.disabled).toBe(false)

    // Select an element in preview -> toolbar mounts with 0 native <select> and 3 AppSelect triggers.
    const frame = host.querySelector<HTMLIFrameElement>('iframe')!
    await act(async () => {
      window.dispatchEvent(new dom.window.MessageEvent('message', {
        source: frame.contentWindow,
        data: {
          channel: CODE_PREVIEW_CHANNEL,
          version: 1,
          type: 'select',
          selection: {
            tag: 'div',
            nodeId: label.id,
            elementId: exported.nodeIdMap[label.id]?.elementId ?? '',
            path: [0, 0, 0],
            name: 'Headline',
            component: '',
            layout: '',
            text: 'Hello',
            rect: { x: 10, y: 10, width: 120, height: 24 },
            style: { display: 'block', 'flex-direction': 'row' },
          },
        },
      }))
    })
    expect(host.querySelectorAll('select')).toHaveLength(0)

    const displayTrigger = host.querySelector<HTMLButtonElement>('button[role="combobox"][aria-label="Display"]')!
    const directionTrigger = host.querySelector<HTMLButtonElement>('button[role="combobox"][aria-label="Layout direction"]')!
    const componentTrigger = host.querySelector<HTMLButtonElement>('button[role="combobox"][aria-label="Swap component"]')!
    expect(displayTrigger).not.toBeNull()
    expect(directionTrigger).not.toBeNull()
    expect(componentTrigger).not.toBeNull()

    await act(async () => { displayTrigger.click() })
    await act(async () => {
      document.body.querySelector<HTMLButtonElement>('[role="listbox"][aria-label="Display"] [role="option"][data-value="grid"]')!.click()
    })
    expect(host.querySelector<HTMLTextAreaElement>('textarea[aria-label="HTML source"]')!.value).toContain('display:grid')

    await act(async () => { directionTrigger.click() })
    await act(async () => {
      document.body.querySelector<HTMLButtonElement>('[role="listbox"][aria-label="Layout direction"] [role="option"][data-value="column"]')!.click()
    })
    expect(host.querySelector<HTMLTextAreaElement>('textarea[aria-label="HTML source"]')!.value).toContain('flex-direction:column')
  })
})

describe('#6519 Defect 2: ShaderControls drafts/ColorInput and CodeLayerPanel debounce/lock/status', () => {
  it('ShaderControls allows typing negative numbers, clearing min>0 / name fields, and uses ColorInput without native color picker', async () => {
    let current: ShaderDefinition = {
      ...defaultShaderDefinition('s-6519', 'Initial Shader'),
      uniforms: [
        { key: 'scale', label: 'Scale', type: 'float', value: 1, min: 0.5, max: 10, step: 0.1 },
        { key: 'offset', label: 'Offset', type: 'int', value: 2, min: -10, max: 10, step: 1 },
        { key: 'dir', label: 'Direction', type: 'vec2', value: [1, 2], step: 0.1 },
        { key: 'tint', label: 'Tint', type: 'color', value: '#5b8cff' },
      ],
    }
    const changes: ShaderDefinition[] = []
    const onChange = (next: ShaderDefinition) => {
      current = next
      changes.push(next)
    }

    const { host, render } = mount(<ShaderControls shader={current} onChange={onChange} />)
    await render()

    // Zero native <input type="color"> elements.
    expect(host.querySelector('input[type="color"]')).toBeNull()
    const swatch = host.querySelector<HTMLButtonElement>('.shader-uniform-field button.color-swatch-trigger')!
    expect(swatch).not.toBeNull()
    const hexInput = host.querySelector<HTMLInputElement>('input[aria-label="Tint"]')!
    expect(hexInput).not.toBeNull()

    // Clearing min > 0 float field keeps empty draft while editing, then commits new value on Enter.
    const scaleInput = host.querySelector<HTMLInputElement>('input[aria-label="Scale"]')!
    await act(async () => { setFieldValue(scaleInput, '') })
    expect(scaleInput.value).toBe('')
    expect(changes).toHaveLength(0)
    await act(async () => {
      setFieldValue(scaleInput, '2.5')
      scaleInput.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    })
    expect(current.uniforms?.[0].value).toBe(2.5)

    // Typing '-' then '-3' into int and '-1.25' into vec2.x works without dropping '-'.
    await render(<ShaderControls shader={current} onChange={onChange} />)
    const offsetInput = host.querySelector<HTMLInputElement>('input[aria-label="Offset"]')!
    await act(async () => { setFieldValue(offsetInput, '-') })
    expect(offsetInput.value).toBe('-')
    await act(async () => {
      setFieldValue(offsetInput, '-3')
      offsetInput.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    })
    expect(current.uniforms?.[1].value).toBe(-3)

    await render(<ShaderControls shader={current} onChange={onChange} />)
    const dirX = host.querySelector<HTMLInputElement>('input[aria-label="Direction.x"]')!
    await act(async () => { setFieldValue(dirX, '-') })
    expect(dirX.value).toBe('-')
    await act(async () => {
      setFieldValue(dirX, '-1.25')
      dirX.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    })
    expect(current.uniforms?.[2].value).toEqual([-1.25, 2])

    // Clearing shader name keeps empty draft while typing and commits on Enter (or reverts if blurred empty).
    await render(<ShaderControls shader={current} onChange={onChange} />)
    const nameInput = host.querySelector<HTMLInputElement>('input[aria-label="着色器名称"]')!
    await act(async () => {
      nameInput.focus()
      setFieldValue(nameInput, '')
    })
    expect(nameInput.value).toBe('')
    await act(async () => {
      nameInput.blur()
    })
    expect(nameInput.value).toBe('Initial Shader')

    await act(async () => {
      setFieldValue(nameInput, 'Neon Glow')
      nameInput.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    })
    expect(current.name).toBe('Neon Glow')

    // Editing color via ColorInput hex field updates shader uniform.
    await render(<ShaderControls shader={current} onChange={onChange} />)
    const hexField = host.querySelector<HTMLInputElement>('input[aria-label="Tint"]')!
    await act(async () => {
      setFieldValue(hexField, '#ff3366')
      hexField.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    })
    expect(current.uniforms?.[3].value).toBe('#ff3366')
  })

  it('#7881 code layer draft survives IME escape and editability follows restrictions', async () => {
    const doc = blank()
    doc.schemaVersion = 44
    const frame = node('frame'), empty = node('frame')
    frame.codeLayer = { language: 'javascript', source: DEFAULT_CODE_LAYER_SOURCE, entry: 'render' }
    doc.nodes = { [frame.id]: frame, [empty.id]: empty }
    doc.pages[0].children = [frame.id, empty.id]
    const editor = makeEditor(doc)
    vi.spyOn(codeLayerSandbox, 'runCodeLayer').mockResolvedValue({ ok: true, commands: [], width: 160, height: 120, elapsedMs: 1 })
    const { host, render } = mount(<><CodeLayerSection editor={editor} node={frame} /><CodeLayerSection editor={editor} node={empty} /></>)
    await render()
    const source = host.querySelector('textarea')!
    const add = host.querySelector<HTMLButtonElement>('[data-testid="code-layer-add"] button')!
    const draft = DEFAULT_CODE_LAYER_SOURCE + '\n// 草稿'
    await act(async () => { setFieldValue(source, draft) })
    for (const options of [{ isComposing: true }, { keyCode: 229 }, { metaKey: true }, { shiftKey: true }]) {
      await act(async () => { source.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, ...options })) })
      expect(source.value).toBe(draft)
    }
    await act(async () => editor.setMutationRestriction('Read only'))
    expect(source.disabled && add.disabled).toBe(true)
    expect(source.value).toBe(draft)
    expect(hasPendingEdits(editor)).toBe(true)
    expect(host.querySelector<HTMLButtonElement>('.code-layer-actions button')?.disabled).toBe(true)
    await act(async () => { expect(commitPendingEdits(editor)).toBe(true) })
    expect(source.value).toBe(DEFAULT_CODE_LAYER_SOURCE)
    expect(hasPendingEdits(editor)).toBe(false)
    expect(editor.state.doc.nodes[frame.id].codeLayer?.source).toBe(DEFAULT_CODE_LAYER_SOURCE)
    expect(editor.canUndo).toBe(false)
    await render(null)
    await act(async () => editor.setMutationRestriction(undefined))
    await render()
    expect(host.querySelector('textarea')?.disabled).toBe(false)
    expect(host.querySelector('textarea')?.value).toBe(draft)
    expect(hasPendingEdits(editor)).toBe(true)
    await act(async () => { editor.updateProperties([frame.id], item => { item.width = 342; item.height = 234 }, 'Resize') })
    expect(host.querySelector('textarea')?.value).toBe(draft)
    await act(async () => { expect(commitPendingEdits(editor)).toBe(true) })
    expect(editor.state.doc.nodes[frame.id].codeLayer?.source).toBe(draft)
    expect(hasPendingEdits(editor)).toBe(false)
    expect(host.querySelector('canvas')?.width).toBe(342)
    expect(host.querySelector('canvas')?.height).toBe(234)
  })

  it('CodeLayerPanel does not flash error on first render, avoids per-keystroke undo/QuickJS restart, and respects lock state', async () => {
    const doc = blank('CodeLayer 6519')
    doc.schemaVersion = 44
    const frame = node('frame', 0, 0, 200, 120)
    frame.name = 'Code Frame'
    frame.codeLayer = { language: 'javascript', source: DEFAULT_CODE_LAYER_SOURCE, entry: 'render' }
    const lockedFrame = node('frame', 240, 0, 200, 120)
    lockedFrame.name = 'Locked Frame'
    lockedFrame.locked = true
    doc.nodes = { [frame.id]: frame, [lockedFrame.id]: lockedFrame }
    doc.pages[0].children = [frame.id, lockedFrame.id]

    const editor = makeEditor(doc)

    // Synchronous initial markup before effects run must show '…', never the execution-failed message.
    const initialHtml = renderToStaticMarkup(<CodeLayerPanel editor={editor} node={frame} />)
    expect(initialHtml).toContain('data-testid="code-layer-status">…<')
    expect(initialHtml).not.toContain('代码图层执行失败')

    // Mock runCodeLayer so we count exact sandbox invocations without WASM overhead.
    const runSpy = vi.spyOn(codeLayerSandbox, 'runCodeLayer').mockResolvedValue({
      ok: true,
      commands: [{ op: 'clear', color: '#101820' }],
      width: 200,
      height: 120,
      elapsedMs: 2,
    })

    const { host, render } = mount(
      <PendingEditContext.Provider value={editor}>
        <CodeLayerPanel editor={editor} node={frame} />
      </PendingEditContext.Provider>,
    )
    await render()
    await vi.waitFor(() => expect(host.querySelector('[data-testid="code-layer-status"]')?.textContent).toContain('1 · 2ms'))
    expect(runSpy).toHaveBeenCalledTimes(1)
    expect(editor.canUndo).toBe(false)

    // Typing multiple incremental drafts must NOT push undo entries or restart QuickJS.
    const textarea = host.querySelector<HTMLTextAreaElement>('textarea[aria-label="代码图层源码"]')!
    const v1 = `${DEFAULT_CODE_LAYER_SOURCE}\n// a`
    const v2 = `${DEFAULT_CODE_LAYER_SOURCE}\n// ab`
    const v3 = `${DEFAULT_CODE_LAYER_SOURCE}\n// abc`
    await act(async () => { setFieldValue(textarea, v1) })
    await act(async () => { setFieldValue(textarea, v2) })
    await act(async () => { setFieldValue(textarea, v3) })
    expect(editor.canUndo).toBe(false)
    expect(editor.state.doc.nodes[frame.id].codeLayer?.source).toBe(DEFAULT_CODE_LAYER_SOURCE)
    expect(runSpy).toHaveBeenCalledTimes(1)

    // Blur commits ONCE -> 1 undo entry, 1 QuickJS run for the committed source.
    await act(async () => {
      textarea.focus()
      textarea.blur()
    })
    await vi.waitFor(() => expect(runSpy).toHaveBeenCalledTimes(2))
    expect(editor.state.doc.nodes[frame.id].codeLayer?.source).toBe(v3)
    expect(editor.canUndo).toBe(true)
    editor.undo()
    expect(editor.state.doc.nodes[frame.id].codeLayer?.source).toBe(DEFAULT_CODE_LAYER_SOURCE)
    expect(editor.canUndo).toBe(false)

    // Locked frame disables Add Code Layer in CodeLayerSection and disables Remove + textarea in CodeLayerPanel.
    await render(<CodeLayerSection editor={editor} node={lockedFrame} />)
    const addBtn = host.querySelector<HTMLButtonElement>('[data-testid="code-layer-add"] button')!
    expect(addBtn.disabled).toBe(true)
    await act(async () => { addBtn.click() })
    expect(editor.state.doc.nodes[lockedFrame.id].codeLayer).toBeUndefined()

    editor.update([frame.id], { locked: true }, 'lock frame')
    await render(<CodeLayerPanel editor={editor} node={editor.state.doc.nodes[frame.id]} />)
    expect(host.querySelector<HTMLButtonElement>('button[aria-label="移除代码图层"]')!.disabled).toBe(true)
    expect(host.querySelector<HTMLTextAreaElement>('textarea[aria-label="代码图层源码"]')!.disabled).toBe(true)
  })
})

describe('#6519 Defect 3: CheckDesignsPanel Dev Mode readonly & MultiEditVariants lock/hidden/Dev Mode', () => {
  it('CheckDesignsPanel disables Apply and Apply all in Dev Mode and read-only documents without spurious conflict errors', async () => {
    const doc = blank('Check 6519')
    doc.schemaVersion = 4
    const shape = node('rectangle', 0, 0, 80, 80)
    shape.name = 'Swatch'
    shape.fills = [paint('#112233')]
    doc.nodes[shape.id] = shape
    doc.pages[0].children = [shape.id]
    const system = doc.designSystem = emptySystem()
    system.collections.tokens = { name: 'Tokens', modes: ['light'], defaultMode: 'light' }
    system.variables.ink = {
      name: 'Ink', collection: 'tokens', kind: 'color', scopes: ['SHAPE_FILL'], values: { light: '#334455' },
    }

    const editor = makeEditor(doc)
    setFigmaDevMode(true)
    editor.setMutationRestriction('开发模式只能查看，不能修改文档', 'figma-dev')
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })

    const { render } = mount(
      <CheckDesignsPanel
        editor={editor}
        scope={{ pageId: doc.pages[0].id, nodeIds: [shape.id], session: editor.sessionGeneration, opener: null }}
        close={() => {}}
        onVisual={() => {}}
      />,
    )
    await render()

    const panel = document.body.querySelector<HTMLElement>('.check-designs-panel')!
    const applyBtn = [...panel.querySelectorAll<HTMLButtonElement>('.check-designs-actions button')].find(b => b.textContent === 'Apply')!
    const applyAllBtn = [...panel.querySelectorAll<HTMLButtonElement>('footer button')].find(b => b.textContent === 'Apply all')!
    expect(applyBtn.disabled).toBe(true)
    expect(applyAllBtn.disabled).toBe(true)

    const beforeDoc = editor.state.doc
    await act(async () => { applyBtn.click(); applyAllBtn.click() })
    expect(editor.state.doc).toBe(beforeDoc)
    expect(panel.textContent).not.toContain('The selected values could not be applied together.')

    // Leaving Dev Mode and clearing readOnly re-enables Apply / Apply all.
    editor.setMutationRestriction(undefined, 'figma-dev')
    await act(async () => { setFigmaDevMode(false) })
    const applyBtnAfter = [...panel.querySelectorAll<HTMLButtonElement>('.check-designs-actions button')].find(b => b.textContent === 'Apply')!
    const applyAllAfter = [...panel.querySelectorAll<HTMLButtonElement>('footer button')].find(b => b.textContent === 'Apply all')!
    expect(applyBtnAfter.disabled).toBe(false)
    expect(applyAllAfter.disabled).toBe(false)
  })

  it('MultiEditVariants skips locked and hidden variants/nested layers and hides floating button in Dev Mode', async () => {
    const { doc, set, a, b, c, d } = componentSetWithStates()
    // Add a 5th unlocked/visible variant whose nested Label is locked, and a 6th whose Label is hidden.
    const eVariant = node('frame', 490, 20, 100, 60)
    eVariant.name = 'State=LockedLabel'
    eVariant.component = { variants: { State: 'LockedLabel' }, properties: {} }
    const eLabel = node('text', 8, 8, 80, 20)
    eLabel.name = 'Label'
    eLabel.text = 'LockedLabel'
    eLabel.locked = true
    eVariant.children = [eLabel.id]
    const fVariant = node('frame', 610, 20, 100, 60)
    fVariant.name = 'State=HiddenLabel'
    fVariant.component = { variants: { State: 'HiddenLabel' }, properties: {} }
    const fLabel = node('text', 8, 8, 80, 20)
    fLabel.name = 'Label'
    fLabel.text = 'HiddenLabel'
    fLabel.visible = false
    fVariant.children = [fLabel.id]
    doc.nodes[eVariant.id] = eVariant
    doc.nodes[eLabel.id] = eLabel
    doc.nodes[fVariant.id] = fVariant
    doc.nodes[fLabel.id] = fLabel
    set.children = [...set.children, eVariant.id, fVariant.id]

    const editor = makeEditor(doc)
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })

    // Selecting component set expands ONLY unlocked & visible variants (skips c locked, d hidden).
    editor.select([set.id])
    expect(toggleMultiEditVariants(editor)).toBe(true)
    expect(editor.state.selection).toEqual([a.variant.id, b.variant.id, eVariant.id, fVariant.id])
    expect(editor.state.selection).not.toContain(c.variant.id)
    expect(editor.state.selection).not.toContain(d.variant.id)

    // Selecting nested Label in variant A skips locked/hidden variants (c, d) AND locked/hidden nested labels (eLabel, fLabel).
    editor.select([a.label.id])
    expect(toggleMultiEditVariants(editor)).toBe(true)
    expect(editor.state.selection).toEqual([a.label.id, b.label.id])

    // Selecting a locked or hidden variant directly does not activate multi-edit.
    editor.select([c.variant.id])
    expect(multiEditVariantsStatus(editor).available).toBe(false)
    expect(toggleMultiEditVariants(editor)).toBe(false)
    editor.select([d.variant.id])
    expect(multiEditVariantsStatus(editor).available).toBe(false)

    // In Figma Dev Mode, CanvasSelectionFloatingActions hides the multi-edit & add-variant buttons and command search disables the command.
    editor.select([set.id])
    const { host, render } = mount(
      <CanvasSelectionFloatingActions
        editor={editor}
        node={set}
        matrix={[1, 0, 0, 1, 0, 0]}
        uiMode="figma"
        locale="en"
        displayView={{ x: 0, y: 0, zoom: 1 }}
        size={{ width: 800, height: 600 }}
        onRestoreFocus={() => {}}
      />,
    )
    await render()
    expect(host.querySelector('[data-testid="multi-edit-variants-toggle"]')).not.toBeNull()
    expect(host.querySelector('[data-testid="canvas-add-variant-btn"]')).not.toBeNull()

    await act(async () => { setFigmaDevMode(true) })
    expect(host.querySelector('[data-testid="multi-edit-variants-toggle"]')).toBeNull()
    expect(host.querySelector('[data-testid="canvas-add-variant-btn"]')).toBeNull()
    expect(multiEditVariantsStatus(editor).available).toBe(false)
    const devEntry = commandSearchEntries(editor, { profile: 'figma-like', platform: 'mac', desktop: true, uiMode: 'figma', figmaDev: true }, 'en')
      .find(entry => entry.id === 'toggle-multi-edit-variants')
    expect(devEntry?.disabled).toBe(true)
  })
})
