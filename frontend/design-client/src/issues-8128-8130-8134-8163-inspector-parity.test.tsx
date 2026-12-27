// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { act, useSyncExternalStore } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { AssetsPanel } from './AssetsPanel'
import { Inspector } from './Inspector'
import { NodeExportPanel } from './NodeExportPanel'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { blank, defaultLayout, defaultSizing, effect, node, paint, stroke, validateDocument } from './model'
import { PendingEditContext } from './pending-edit-context'
import { installTestGlobals } from './test-dom'

const SRC_DIR = dirname(fileURLToPath(import.meta.url))

let root: Root | null = null
let mount: HTMLDivElement | null = null
const editors: Editor[] = []

function track(editor: Editor): Editor {
  editors.push(editor)
  return editor
}

function readCss(name: string): string {
  return readFileSync(resolve(SRC_DIR, name), 'utf8')
}

function LiveInspector({ editor }: { editor: Editor }) {
  useSyncExternalStore(editor.subscribe, editor.panelSnapshot)
  return (
    <PendingEditContext.Provider value={editor}>
      <div className="editor-shell" data-ui-mode={interfacePreference.getSnapshot().uiMode}>
        <div className="properties-workspace">
          <div className="properties-content">
            <Inspector editor={editor} />
          </div>
        </div>
      </div>
    </PendingEditContext.Provider>
  )
}

function setInputValue(input: HTMLInputElement, value: string) {
  input.focus()
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

function commitInput(input: HTMLInputElement, value: string) {
  setInputValue(input, value)
  input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
}

function dispatchEscape(target: EventTarget, opts: { isComposing?: boolean; keyCode?: number } = {}) {
  const event = new KeyboardEvent('keydown', {
    key: 'Escape',
    bubbles: true,
    cancelable: true,
    isComposing: !!opts.isComposing,
  })
  if (typeof opts.keyCode === 'number') {
    Object.defineProperty(event, 'keyCode', { value: opts.keyCode })
  }
  target.dispatchEvent(event)
  return event
}

beforeEach(() => {
  installTestGlobals({
    IS_REACT_ACT_ENVIRONMENT: true,
    ResizeObserver: class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
    requestAnimationFrame: (cb: FrameRequestCallback) => {
      cb(0)
      return 1
    },
    cancelAnimationFrame: () => {},
  })
  interfacePreference.reset()
  mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
})

afterEach(async () => {
  if (root) {
    await act(async () => { root?.unmount() })
    root = null
  }
  mount?.remove()
  mount = null
  while (editors.length) editors.pop()?.dispose()
  interfacePreference.reset()
  vi.restoreAllMocks()
  document.body.replaceChildren()
})

describe('#8128 Figma 126 Auto Layout Frame Inspector parity', () => {
  test('uses 画板 in Figma container dropdown (preserving 画框 in Sketch), places Clip content below alignment/padding, compacts Auto layout, and gates default blend behind droplet icon', async () => {
    interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
    const doc = blank('Figma Auto Layout 8128')
    const outer = node('frame', 20, 20, 507, 292)
    outer.name = 'Outer horizontal'
    outer.blend = 'normal'
    outer.clip = true
    outer.layout = { ...defaultLayout(), mode: 'horizontal', gap: 12, padding: [16, 16, 16, 16] }
    outer.sizing = { ...defaultSizing(), width: 'fixed', height: 'fixed' }
    outer.fills = [paint('#ffffff')]
    const child = node('rectangle', 0, 0, 100, 60)
    outer.children = [child.id]
    doc.nodes[outer.id] = outer
    doc.nodes[child.id] = child
    doc.pages[0].children = [outer.id]

    const editor = track(new Editor(doc))
    editor.select([outer.id])
    await act(async () => { root?.render(<LiveInspector editor={editor} />) })

    // AC1: Figma container trigger uses 画板 (never Sketch term 画框).
    const containerTrigger = mount?.querySelector<HTMLButtonElement>('[data-testid="figma-container-type-select"]')
    expect(containerTrigger?.textContent).toContain('画板')
    expect(containerTrigger?.textContent).not.toContain('画框')

    // AC2: Clip content sits strictly AFTER 3x3 alignment pad and padding controls;
    // standalone padding heading and duplicate outer min/max disclosure are collapsed away.
    const layoutSection = mount?.querySelector<HTMLElement>('[data-property-section="layout"]')
    expect(layoutSection).not.toBeNull()
    const alignPad = layoutSection?.querySelector<HTMLElement>('.align-pad')
    const paddingToggle = layoutSection?.querySelector<HTMLElement>('[data-testid="toggle-individual-padding"]')
    const clipCheck = layoutSection?.querySelector<HTMLElement>('.geometry-clip')
    expect(alignPad).not.toBeNull()
    expect(paddingToggle).not.toBeNull()
    expect(clipCheck).not.toBeNull()
    expect(alignPad!.compareDocumentPosition(clipCheck!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(paddingToggle!.compareDocumentPosition(clipCheck!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(layoutSection?.querySelector('.layout-padding-heading')).toBeNull()
    expect(layoutSection?.querySelector('.figma-minmax-disclosure')).toBeNull()
    // Min/max inputs remain accessible inside the single advanced layout disclosure.
    expect(layoutSection?.querySelector('.figma-autolayout-advanced input[aria-label="最小宽度"]')).not.toBeNull()

    // AC3: Default blend ('normal' or 'pass-through') does NOT occupy an extra blend row in Appearance;
    // clicking the header droplet icon reveals it and choosing a non-default blend keeps it visible.
    const appearance = mount?.querySelector<HTMLElement>('[data-property-section="appearance"]')
    expect(appearance?.querySelector('button.app-select-trigger[aria-label="混合模式"]')).toBeNull()
    const droplet = appearance?.querySelector<HTMLButtonElement>('[data-testid="appearance-blend-toggle"]')
    expect(droplet).not.toBeNull()
    expect(droplet?.getAttribute('aria-expanded')).toBe('false')

    await act(async () => { droplet?.click() })
    const blendTrigger = appearance?.querySelector<HTMLButtonElement>('button.app-select-trigger[aria-label="混合模式"]')
    expect(blendTrigger).not.toBeNull()
    await act(async () => { blendTrigger?.click() })
    const multiplyOption = document.body.querySelector<HTMLButtonElement>('[role="listbox"][aria-label="混合模式"] [role="option"][data-value="multiply"]')
    await act(async () => { multiplyOption?.click() })
    expect(editor.state.doc.nodes[outer.id].blend).toBe('multiply')
    // Non-default blend stays visible even after deselecting and reselecting the frame.
    await act(async () => { editor.select([]) })
    await act(async () => { editor.select([outer.id]) })
    expect(mount?.querySelector('[data-property-section="appearance"] button.app-select-trigger[aria-label="混合模式"]')?.textContent).toContain('正片叠底')

    // Negative control: Sketch mode retains 画框 in its container selector.
    await act(async () => { interfacePreference.set({ locale: 'zh-CN', uiMode: 'sketch' }) })
    expect(mount?.querySelector('.sketch-container-type')?.textContent).toContain('画框')
  })
})

describe('#8130 Sketch 2026 Borders & Export Preset Header parity', () => {
  test('renders flat Borders heading with ⚙ floating Border Settings popover, compact 1-row border, and 2-icon [≡][+] Export header', async () => {
    interfacePreference.set({ locale: 'zh-CN', uiMode: 'sketch' })
    const doc = blank('Sketch Borders & Export 8130')
    const rect = node('rectangle', 20, 20, 140, 90)
    rect.name = 'Card'
    rect.fills = [paint('#ffffff')]
    rect.strokes = [{ ...stroke('#6d45c5', 8), align: 'center', cap: 'butt', join: 'miter' }]
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]

    const editor = track(new Editor(doc))
    editor.select([rect.id])
    await act(async () => { root?.render(<LiveInspector editor={editor} />) })

    // AC1: Flat Borders header (no disclosure chevron) + ⚙ button directly left of +.
    const strokeSection = mount?.querySelector<HTMLElement>('[data-property-section="stroke"]')
    expect(strokeSection).not.toBeNull()
    expect(strokeSection?.querySelector('h3 .sketch-style-disclosure')).toBeNull()
    const headingActions = strokeSection?.querySelector<HTMLElement>('h3 .inspector-heading-actions')
    const settingsBtn = headingActions?.querySelector<HTMLButtonElement>('[data-testid="sketch-border-settings-toggle"]')
    const addBtn = headingActions?.querySelector<HTMLButtonElement>('button[aria-label="添加边框"]')
    expect(settingsBtn).not.toBeNull()
    expect(addBtn).not.toBeNull()
    expect(settingsBtn!.compareDocumentPosition(addBtn!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()

    // AC1: Compact single border row omits visible '边框1', inline Hex, inline alpha, '边框选项', and inline advancedStrokeBody.
    expect(strokeSection?.querySelector('[data-testid="sketch-border-inline-row"]')).not.toBeNull()
    expect(strokeSection?.querySelector('input[aria-label="启用 边框 1"]')).not.toBeNull()
    expect(strokeSection?.querySelector('button[aria-label="边框位置"]')).not.toBeNull()
    expect(strokeSection?.querySelector('input[aria-label="粗细"]')).not.toBeNull()
    expect(strokeSection?.querySelector('input.paint-inline-color')).toBeNull()
    expect(strokeSection?.querySelector('.paint-inline-alpha')).toBeNull()
    expect(strokeSection?.querySelector('details.paint-options')).toBeNull()
    expect(strokeSection?.querySelector('.stroke-advanced-fields')).toBeNull()
    expect(strokeSection?.textContent).not.toContain('边框1')
    expect(strokeSection?.textContent).not.toContain('边框选项')
    expect(strokeSection?.textContent).not.toContain('在拐角居中')

    // AC2: Clicking ⚙ opens floating Border Settings popover with 3-icon segmented Cap & Join, dashes, and Center on corners switch.
    await act(async () => { settingsBtn?.click() })
    const popover = document.body.querySelector<HTMLElement>('[data-testid="sketch-border-settings-popover"]')
    expect(popover).not.toBeNull()
    const capBtns = [...popover!.querySelectorAll<HTMLButtonElement>('[data-testid="sketch-border-cap-segmented"] button[role="radio"]')]
    const joinBtns = [...popover!.querySelectorAll<HTMLButtonElement>('[data-testid="sketch-border-join-segmented"] button[role="radio"]')]
    expect(capBtns.map(b => b.dataset.value)).toEqual(['butt', 'round', 'square'])
    expect(joinBtns.map(b => b.dataset.value)).toEqual(['miter', 'round', 'bevel'])

    await act(async () => { capBtns[1].click() })
    await act(async () => { joinBtns[2].click() })
    const centerSwitch = popover!.querySelector<HTMLInputElement>('input[role="switch"][aria-label="在拐角居中"]')
    expect(centerSwitch).not.toBeNull()
    await act(async () => { centerSwitch?.click() })

    expect(editor.state.doc.nodes[rect.id].strokes[0]).toMatchObject({
      cap: 'round',
      join: 'bevel',
      centerDashes: true,
    })

    // IME composing Escape does not close popover; normal Escape closes it.
    await act(async () => { dispatchEscape(window, { isComposing: true, keyCode: 229 }) })
    expect(document.body.querySelector('[data-testid="sketch-border-settings-popover"]')).not.toBeNull()
    await act(async () => { dispatchEscape(window) })
    expect(document.body.querySelector('[data-testid="sketch-border-settings-popover"]')).toBeNull()

    // AC3: Sketch Export header has strictly 2 direct interactive controls: [≡] and [＋].
    const exportActions = mount?.querySelector<HTMLElement>('[data-property-section="export"] .node-export-title-actions')
    expect(exportActions?.querySelectorAll(':scope > button')).toHaveLength(2)
    const exportMenuBtn = exportActions?.querySelector<HTMLButtonElement>('[data-testid="sketch-export-presets-trigger"]')
    expect(exportMenuBtn).not.toBeNull()
    await act(async () => { exportMenuBtn?.click() })
    const exportMenu = document.body.querySelector<HTMLElement>('[role="listbox"][aria-label="导出预设"]')
    expect(exportMenu).not.toBeNull()
    expect(exportMenu?.querySelector('[data-value="__manage_presets__"]')).not.toBeNull()
    expect(exportMenu?.querySelector('[data-value="__create_slice__"]')).not.toBeNull()

    // Opening Manage presets from the ≡ menu mounts ExportPresetsManager cleanly.
    await act(async () => { exportMenu?.querySelector<HTMLButtonElement>('[data-value="__manage_presets__"]')?.click() })
    expect(mount?.querySelector('[data-testid="export-presets-manager"]')).not.toBeNull()

    // Negative control: Figma NodeExportPanel still retains Presets…, Manage, and +.
    await act(async () => {
      interfacePreference.set({ locale: 'en', uiMode: 'figma' })
      root?.render(
        <PendingEditContext.Provider value={editor}>
          <NodeExportPanel editor={editor} node={editor.state.doc.nodes[rect.id]} figmaMode />
        </PendingEditContext.Provider>,
      )
    })
    expect(mount?.querySelector('[data-testid="toggle-export-presets-manager"]')).not.toBeNull()
    expect(mount?.querySelector('.node-export-title-actions .menu-select-trigger')?.textContent).toContain('Presets…')
  })
})

describe('#8134 Figma 126 Container Type Dropdown & Left Assets Panel parity', () => {
  test('renders dark #1e1e1e container menu in Section/Frame/Group order with ✓ and inline device preset submenus, and deduplicates empty AssetsPanel actions', async () => {
    interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
    const doc = blank('Figma Container & Assets 8134')
    const frame = node('frame', 0, 0, 320, 240)
    frame.name = 'Screen'
    doc.nodes[frame.id] = frame
    doc.pages[0].children = [frame.id]

    const editor = track(new Editor(doc))
    editor.select([frame.id])
    await act(async () => { root?.render(<LiveInspector editor={editor} />) })

    // AC1: Open container type dropdown -> dark data-ui-mode="figma" menu, native Section/Frame/Group order + ✓ + device preset categories.
    const trigger = mount?.querySelector<HTMLButtonElement>('[data-testid="figma-container-type-select"]')
    await act(async () => { trigger?.click() })
    const menu = document.body.querySelector<HTMLElement>('[data-testid="figma-container-type-menu"]')
    expect(menu).not.toBeNull()
    expect(menu?.getAttribute('data-ui-mode')).toBe('figma')
    const containerOptions = [...menu!.querySelectorAll<HTMLButtonElement>('[role="option"]')]
    expect(containerOptions.map(el => el.dataset.value)).toEqual(['section', 'frame', 'group'])
    expect(containerOptions.map(el => el.querySelector('.app-select-option-label')?.textContent)).toEqual(['分区', '画板', '编组'])
    expect(containerOptions[1].querySelector('.figma-menu-check')?.textContent).toBe('✓')
    expect(menu?.querySelector('[role="separator"]')).not.toBeNull()

    // Hover/click Desktop category -> opens dark submenu and applies Desktop 1440×1024 preset cleanly.
    const desktopCat = menu?.querySelector<HTMLButtonElement>('[data-preset-category="desktop"]')
    expect(desktopCat).not.toBeNull()
    await act(async () => { desktopCat?.click() })
    const submenu = document.body.querySelector<HTMLElement>('[data-testid="figma-container-preset-submenu"]')
    expect(submenu).not.toBeNull()
    expect(submenu?.getAttribute('data-ui-mode')).toBe('figma')
    const desktopPreset = [...submenu!.querySelectorAll<HTMLButtonElement>('[data-preset-id]')]
      .find(btn => btn.textContent?.includes('Desktop') && btn.textContent?.includes('1440 × 1024'))
    expect(desktopPreset).toBeDefined()
    await act(async () => { desktopPreset?.click() })
    expect(editor.state.doc.nodes[frame.id].width).toBe(1440)
    expect(editor.state.doc.nodes[frame.id].height).toBe(1024)
    expect(validateDocument(structuredClone(editor.state.doc))).toBeTruthy()

    // CSS defines dark #1e1e1e AppSelect menu rules for Figma mode.
    const figmaCss = readCss('figma-editor-workspace.css')
    expect(figmaCss).toMatch(/\.app-select-menu\[data-ui-mode="figma"\]\s*\{[^}]*background:\s*#1e1e1e;/)
    expect(figmaCss).toMatch(/\.app-select-menu\[data-ui-mode="figma"\][^}]*background:\s*#0d99ff;/)

    // AC2: Empty AssetsPanel moves Libraries into the compact search bar icon button and never duplicates create/library actions.
    const onOpenLibraries = vi.fn()
    await act(async () => {
      root?.render(
        <PendingEditContext.Provider value={editor}>
          <AssetsPanel editor={editor} onOpenLibraries={onOpenLibraries} />
        </PendingEditContext.Provider>,
      )
    })
    expect(mount?.querySelector('.assets-library-entry')).toBeNull()
    const libBtn = mount?.querySelector<HTMLButtonElement>('.assets-search [data-testid="assets-libraries-button"]')
    expect(libBtn).not.toBeNull()
    await act(async () => { libBtn?.click() })
    expect(onOpenLibraries).toHaveBeenCalledTimes(1)

    // Only ONE '◇ 从选择创建组件' button exists in the entire empty Assets panel (inside .assets-empty-actions).
    const createButtons = [...(mount?.querySelectorAll<HTMLButtonElement>('button') ?? [])]
      .filter(btn => btn.textContent?.includes('从选择创建组件'))
    expect(createButtons).toHaveLength(1)
    expect(createButtons[0].closest('.assets-empty-actions')).not.toBeNull()
    expect(mount?.querySelector('.assets-panel > button.text-button')).toBeNull()
  })
})

describe('#8163 Sketch 2026 Scale Mode Inspector parity', () => {
  test('embeds Layout · Scale inline without blanking inspector sections, uses % factor + origin hint + Done button, and fixes input box-sizing', async () => {
    interfacePreference.set({ locale: 'zh-CN', uiMode: 'sketch' })
    const doc = blank('Sketch Scale 8163')
    const rect = node('rectangle', 20, 20, 222, 174)
    rect.fills = [paint('#3b82f6')]
    rect.strokes = [stroke('#1e293b', 2)]
    rect.effects = [effect('shadow')]
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]

    const editor = track(new Editor(doc))
    editor.select([rect.id])
    editor.set({ tool: 'scale' })
    await act(async () => { root?.render(<LiveInspector editor={editor} />) })

    // AC1: Inline embedded Layout · Scale replaces Layout while keeping all other Sketch sections intact.
    expect(mount?.querySelector('[data-scale-tool="standalone"]')).toBeNull()
    const scaleSection = mount?.querySelector<HTMLElement>('[data-scale-tool="embedded"][data-property-section="scale"]')
    expect(scaleSection).not.toBeNull()
    expect(scaleSection?.querySelector('h3')?.textContent).toContain('布局 · 缩放')
    expect(mount?.querySelector('[data-property-section="layout"]')).toBeNull()
    expect(mount?.querySelector('[data-property-section="position"]')).not.toBeNull()
    expect(mount?.querySelector('[data-property-section="appearance"]')).not.toBeNull()
    expect(mount?.querySelector('[data-property-section="fill"]')).not.toBeNull()
    expect(mount?.querySelector('[data-property-section="stroke"]')).not.toBeNull()
    expect(mount?.querySelector('[data-property-section="export"]')).not.toBeNull()

    // AC2: Sketch displays 100% percentage factor, accepts % input (e.g. 200%), shows origin hint, and Done exits scale tool.
    const factorInput = scaleSection?.querySelector<HTMLInputElement>('input[aria-label="缩放倍率"]')
    expect(factorInput?.value).toBe('100%')
    const hint = scaleSection?.querySelector<HTMLElement>('[data-testid="scale-anchor-hint"]')
    expect(hint?.textContent).toBe('从中心扩展')
    const topLeftAnchor = scaleSection?.querySelector<HTMLButtonElement>('.scale-anchor button[aria-label="左上"]')
    await act(async () => { topLeftAnchor?.click() })
    expect(hint?.textContent).toBe('从左上角扩展')

    await act(async () => { commitInput(factorInput!, '200%') })
    expect(editor.state.doc.nodes[rect.id].width).toBe(444)
    expect(editor.state.doc.nodes[rect.id].height).toBe(348)

    const doneBtn = scaleSection?.querySelector<HTMLButtonElement>('[data-testid="scale-done-button"]')
    expect(doneBtn?.textContent).toBe('完成')
    await act(async () => { doneBtn?.click() })
    expect(editor.state.tool).toBe('select')
    expect(mount?.querySelector('[data-property-section="layout"]')).not.toBeNull()

    // CSS rule includes box-sizing: border-box on .scale-inspector input to prevent 262px right-edge clipping.
    const stylesCss = readCss('styles.css')
    expect(stylesCss).toMatch(/\.scale-inspector input\s*\{[^}]*box-sizing:\s*border-box;/)

    // Negative control: Figma scale mode keeps 1x format.
    await act(async () => {
      interfacePreference.set({ locale: 'en', uiMode: 'figma' })
      editor.set({ tool: 'scale' })
    })
    const figmaFactor = mount?.querySelector<HTMLInputElement>('[data-property-section="scale"] input[aria-label="Scale factor"]')
    expect(figmaFactor?.value).toBe('1x')
  })
})
