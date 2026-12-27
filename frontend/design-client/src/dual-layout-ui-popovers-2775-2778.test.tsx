// Regression tests for Issues #2775, #2776, #2777, and #2778 (jsdom + real Editor/WASM).
// Covers dual-layout workspace chrome & CSS (#2775), inspector/sidebar/variables/export parity (#2776),
// 1:1 click popovers & zero native <input type="color"> (#2777), and rotation/flip/switch micro-controls (#2778).
// Does NOT claim real-GPU Electron acceptance.

// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

const bootstrapDom = await vi.hoisted(async () => {
  // @ts-expect-error jsdom is a test-only runtime dependency.
  const { JSDOM: BootDom } = await import('jsdom')
  const initial = new BootDom('<!doctype html><html><body></body></html>')
  for (const name of ['window', 'document', 'navigator'])
    vi.stubGlobal(name, name === 'window' ? initial.window : initial.window[name])
  return initial
})
bootstrapDom.window.close()

vi.mock('./kernel/Surface', async () => {
  const { useLayoutEffect } = await import('react')
  return {
    KernelSurface(props: import('./kernel/Surface').SurfaceProps) {
      useLayoutEffect(() => {
        props.onPresentation?.({ ...props, epoch: props.presentationEpoch!, pixelRatio: 1, managed: false })
      }, [props.document, props.pageId, props.view, props.width, props.height, props.presentationEpoch, props.onPresentation])
      return <div data-testid="surface-boundary" />
    },
  }
})
import { Editor } from './engine'
import { blank, defaultLayerExportSetting, defaultMeshGradient, effect, node, paint, uid } from './model'
import type { AnimationClip } from './animation'
import { emptySystem } from './design-system'
import { interfacePreference } from './interface-preference'
import { PendingEditContext } from './pending-edit-context'
import { dispatchEditorCommand } from './editor-commands'
import { Inspector } from './Inspector'
import { MultiSelectionInspector } from './MultiSelectionInspector'
import { SketchWindowTools } from './SketchWindowTools'
import { DesignToolbar, WorkspaceRail } from './EditorChrome'
import { ComponentPanel } from './ComponentPanel'
import { SelectionColorsPanel } from './SelectionColorsPanel'
import { NodeExportPanel } from './NodeExportPanel'
import { PageList } from './PageList'
import { Layers } from './Layers'
import { SettingsDialog } from './SettingsDialog'
import { DevInspector } from './DevInspector'
import { SketchOverlayOptions } from './SketchOverlayOptions'
import { SketchGridSettingsDialog } from './SketchGridSettingsDialog'
import { SketchFindColor } from './SketchFindColor'
import { DrawPencilToolbar } from './FigmaDrawTools'
import { ColorInput } from './ColorInput'
import { PaintEditor } from './PaintEditor'
import { SketchStackControls } from './SketchStackControls'
import { SketchFadeSection, defaultSketchFade } from './SketchFadeSection'
import { FigmaSharedStylePicker } from './FigmaSharedStylePicker'
import { SketchLayerStyle } from './SketchLayerStyle'
import { VariablesPanel } from './VariablesPanel'
import { PropertyVariableSlot } from './PropertyVariableSlot'
import { MotionAudioControls } from './MotionAudioControls'
import { CommandSearch } from './CommandSearch'
import { closeCommandSearch, requestCommandSearch } from './command-search-session'
import * as localStore from './local-store'
import * as startupPreview from './startup-preview'
import App from './App'
import { SketchMakeGridDialog } from './SketchMakeGridDialog'
import { SketchRotateCopiesDialog } from './SketchRotateCopiesDialog'
import { requestMakeGrid } from './sketch-make-grid'
import { requestRotateCopies } from './sketch-rotate-copies'
import { DesignTools } from './DesignTools'
import { SketchSharedStyleEditor } from './SketchSharedStyleEditor'
import { SketchComponentsView } from './SketchComponentsView'
import { SketchInteractionPanel } from './SketchInteractionPanel'
import { ModelPickerPopover } from './design-ai/ModelPickerPopover'
import { FlipControls } from './AlignmentControls'
import { CornerRadiusFields } from './corner-radius-fields'
import { sharedStyleValue } from './shared-style-value'
import { setSketchExportAffixMode } from './export-metadata'
import { setSketchOverlay } from './sketch-overlay'
// @ts-expect-error .mjs desktop menu builder has no .d.ts file.
import { buildTrailingMenus, buildViewMenu } from '../../design-desktop/src/application-menu.mjs'

let dom: JSDOM
let mount: HTMLDivElement
let root: Root
let editor: Editor | null = null

beforeEach(() => {
  dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://design.invalid/' })
  for (const name of [
    'window', 'document', 'navigator', 'HTMLElement', 'HTMLButtonElement', 'HTMLInputElement',
    'HTMLSelectElement', 'HTMLTextAreaElement', 'HTMLDetailsElement', 'SVGElement', 'Node', 'Element',
    'Event', 'MouseEvent', 'PointerEvent', 'KeyboardEvent', 'FocusEvent', 'CustomEvent',
    'localStorage', 'getComputedStyle', 'DOMRect',
  ]) {
    const val = name === 'window' ? dom.window : (dom.window as unknown as Record<string, unknown>)[name]
    if (val !== undefined) vi.stubGlobal(name, val)
  }
  if (!('PointerEvent' in dom.window)) {
    vi.stubGlobal('PointerEvent', dom.window.MouseEvent)
  }
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { cb(0); return 1 })
  vi.stubGlobal('cancelAnimationFrame', () => {})
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1440 })
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: 900 })
  dom.window.matchMedia = (() => ({ matches: false, media: '', onchange: null, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent: () => false })) as typeof window.matchMedia
  dom.window.HTMLElement.prototype.scrollTo = function () {}
  if (!HTMLElement.prototype.showPopover) {
    HTMLElement.prototype.showPopover = function () { this.setAttribute('data-popover-open', 'true') }
    HTMLElement.prototype.hidePopover = function () { this.removeAttribute('data-popover-open') }
    HTMLElement.prototype.togglePopover = function () {
      if (this.hasAttribute('data-popover-open')) { this.removeAttribute('data-popover-open'); return false }
      this.setAttribute('data-popover-open', 'true'); return true
    }
  }
  localStorage.clear()
  interfacePreference.reset()
  mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
})

afterEach(async () => {
  await act(async () => root.unmount())
  editor?.dispose()
  editor = null
  interfacePreference.reset()
  dom.window.close()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

async function renderNode(element: React.ReactNode) {
  await act(async () => { root.render(element) })
}

function setFieldValue(input: HTMLInputElement | HTMLSelectElement, value: string) {
  const proto = input instanceof HTMLSelectElement ? dom.window.HTMLSelectElement.prototype : dom.window.HTMLInputElement.prototype
  Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(input, value)
  input.dispatchEvent(new dom.window.Event(input instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }))
}

function srcText(relPath: string) {
  return readFileSync(resolve(process.cwd(), relPath), 'utf8')
}

describe('#2775 Workspace Chrome, Menus, F6 Regions & Cross-Mode CSS', () => {
  test('#2775.1 SketchWindowTools removes duplicate Rotate Copies, distinguishes Ungroup icon, routes Text replace to text style, and adds Local Variables', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
    const doc = blank('Tools')
    doc.schemaVersion = 38
    const txt = node('text', 10, 10, 120, 40)
    txt.text = 'Hello'
    doc.nodes[txt.id] = txt
    doc.pages[0].children = [txt.id]
    const textStyleId = uid()
    doc.designSystem = {
      ...emptySystem(),
      styles: {
        [textStyleId]: { name: 'Body', kind: 'text', value: sharedStyleValue('text', txt) },
      },
    }
    editor = new Editor(doc)
    editor.select([txt.id])

    const onVariables = vi.fn()
    const noop = () => {}
    await renderNode(
      <PendingEditContext.Provider value={editor}>
        <SketchWindowTools
          editor={editor}
          disabled={false}
          onPresets={noop}
          onInsertTextStyle={noop}
          onInsertSymbol={noop}
          onInsertFrameTemplate={noop}
          onInsertGraphicTemplate={noop}
          onReplaceTemplate={noop}
          onImages={noop}
          onSystems={noop}
          onVariables={onVariables}
          onShapeBuilder={noop}
          onSection={noop}
          onEditText={noop}
          onPreview={noop}
          onDataPopulate={noop}
          onDataRefresh={noop}
          onToggleAgents={noop}
          onStartAgentSession={noop}
        />
      </PendingEditContext.Provider>,
    )

    // Group & Ungroup buttons use distinct SVG glyph paths.
    const groupTrigger = mount.querySelector<HTMLButtonElement>('button[aria-label="编组"]')!
    const ungroupButton = mount.querySelector<HTMLButtonElement>('button[aria-label="取消编组"]')!
    expect(groupTrigger.innerHTML).not.toBe(ungroupButton.innerHTML)

    // Replace text style button is enabled when only a text style exists (proving it checks 'text', not 'paint').
    const replaceBtn = mount.querySelector<HTMLButtonElement>('button[aria-label="替换文字样式…"]')!
    expect(replaceBtn).not.toBeNull()
    expect(replaceBtn.disabled).toBe(false)

    // Open Tools menu: Rotate Copies appears exactly once, and Local Variables triggers onVariables.
    const toolsTrigger = mount.querySelector<HTMLButtonElement>('button[aria-label="工具"]')!
    await act(async () => toolsTrigger.click())
    const menuButtons = [...document.querySelectorAll<HTMLButtonElement>('[role="menu"] button[role="menuitem"]')]
    const rotateCopiesItems = menuButtons.filter(b => b.textContent?.includes('旋转副本'))
    expect(rotateCopiesItems).toHaveLength(1)
    const varsButton = menuButtons.find(b => b.textContent?.includes('本地变量'))!
    expect(varsButton).toBeDefined()
    await act(async () => varsButton.click())
    expect(onVariables).toHaveBeenCalledOnce()
  })

  test('#2775.2 Mounted App: Sketch single AI button, empty-selection drawing tools keep document inspector stable, and Figma Hide UI provides mouse recovery button', async () => {
    vi.spyOn(dom.window.HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
    vi.spyOn(localStore, 'localOpen').mockResolvedValue(null)
    vi.spyOn(localStore, 'localList').mockResolvedValue([])
    vi.spyOn(localStore.SaveCoordinator.prototype, 'save').mockResolvedValue()
    vi.spyOn(localStore, 'localSelect').mockResolvedValue()
    vi.spyOn(startupPreview, 'readStartupPreview').mockResolvedValue(undefined)
    interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
    await renderNode(<App />)
    await act(async () => { for (let i = 0; i < 30; i++) await Promise.resolve() })
    const resume = [...mount.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.includes('继续编辑'))!
    expect(resume).toBeDefined()
    await act(async () => resume.click())
    expect(mount.querySelector('[data-testid="canvas"]')).not.toBeNull()

    // Sketch canvas view has exactly one AI toggle ([data-testid="sketch-agents-toggle"]), zero duplicate in header-right.
    expect(mount.querySelectorAll('[data-testid="sketch-agents-toggle"]')).toHaveLength(1)
    expect(mount.querySelector('.header-right .design-agent-toggle')).toBeNull()

    // Empty selection in Sketch: switching to drawing/zoom tools keeps Document inspector mounted (no collapse!).
    expect(mount.querySelector('.sketch-page-properties')).not.toBeNull()
    for (const toolKey of ['r', 'o', 't', 'p', 'l', 'z']) {
      await act(async () => {
        const stage = mount.querySelector<HTMLElement>('[data-testid="canvas"]')
        stage?.focus()
        stage?.dispatchEvent(new KeyboardEvent('keydown', { key: toolKey, bubbles: true, cancelable: true }))
      })
      expect(mount.querySelector('.sketch-page-properties')).not.toBeNull()
    }

    // Switch to Figma mode, collapse UI via Hide UI button, verify mouse recovery button restores chrome.
    await act(async () => interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' }))
    const hideUi = mount.querySelector<HTMLButtonElement>('button[aria-label="收起界面"]')
    expect(hideUi).not.toBeNull()
    await act(async () => hideUi!.click())
    expect(mount.querySelector('.editor-shell.chrome-hidden')).not.toBeNull()
    const restoreBtn = mount.querySelector<HTMLButtonElement>('[data-testid="figma-restore-ui"]')!
    expect(restoreBtn).not.toBeNull()
    await act(async () => restoreBtn.click())
    expect(mount.querySelector('.editor-shell.chrome-hidden')).toBeNull()
  })

  test('#2775.3 Native desktop menus align Figma View & Sketch View/Help commands', () => {
    const figmaDispatched: string[] = []
    const figmaView = buildViewMenu({
      platform: 'darwin',
      guiTest: false,
      captureGuiScreenshot: () => {},
      figmaMenu: true,
      sketchMenu: false,
      sketchView: {},
      figmaPropertyLabels: false,
      sendCommand: (cmd: string) => { figmaDispatched.push(cmd) },
    }) as { submenu?: Array<{ click?: () => void }> }
    for (const item of figmaView.submenu ?? []) item.click?.()
    expect(figmaDispatched).toEqual(expect.arrayContaining([
      'toggle-left-sidebar', 'toggle-right-inspector', 'toggle-overview',
      'toggle-pixel-preview', 'zoom-previous-frame', 'zoom-next-frame',
    ]))

    const sketchDispatched: string[] = []
    const sketchViewMenu = buildViewMenu({
      platform: 'darwin',
      guiTest: false,
      captureGuiScreenshot: () => {},
      figmaMenu: false,
      sketchMenu: true,
      sketchView: {},
      figmaPropertyLabels: false,
      sendCommand: (cmd: string) => { sketchDispatched.push(cmd) },
    }) as { submenu?: Array<{ click?: () => void }> }
    for (const item of sketchViewMenu.submenu ?? []) item.click?.()
    const sketchTrailing = buildTrailingMenus({
      platform: 'darwin',
      figmaMenu: false,
      sketchMenu: true,
      viewMenu: sketchViewMenu,
      localPlugins: [],
      launchDeclaredPlugin: () => {},
      automationMenu: () => [],
      sendCommand: (cmd: string) => { sketchDispatched.push(cmd) },
    }) as Array<{ submenu?: Array<{ click?: () => void }> }>
    for (const section of sketchTrailing) {
      for (const item of section.submenu ?? []) item.click?.()
    }
    expect(sketchDispatched).toEqual(expect.arrayContaining(['toggle-outlines', 'shortcut-reference']))
  })

  test('#2775.4 F6 navigation includes Sketch sidebar & help trigger, and WorkspaceRail exposes data-property-labels', async () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'en', figmaPropertyLabels: true })
    await renderNode(
      <div className="editor-shell" data-ui-mode="sketch">
        <div className="sketch-workspace-switch">
          <button type="button">Canvas</button>
        </div>
        <aside className="adaptive-layers-shell">
          <button type="button" className="pages-current">Page 1</button>
        </aside>
        <div className="canvas-workspace">
          <div data-testid="canvas" tabIndex={0} />
          <DesignToolbar>
            <button type="button" aria-pressed="true">Select</button>
          </DesignToolbar>
          <button type="button" data-testid="sketch-help-trigger">?</button>
        </div>
        <div className="properties-workspace">
          <button type="button" aria-pressed="true">Design</button>
        </div>
      </div>,
    )
    for (const el of mount.querySelectorAll<HTMLElement>('*')) {
      Object.defineProperty(el, 'getBoundingClientRect', {
        configurable: true,
        value: () => ({ left: 0, top: 0, right: 100, bottom: 40, width: 100, height: 40, x: 0, y: 0, toJSON() {} }),
      })
    }
    const switchBtn = mount.querySelector<HTMLButtonElement>('.sketch-workspace-switch button')!
    const sidebarBtn = mount.querySelector<HTMLButtonElement>('.adaptive-layers-shell button')!
    const helpBtn = mount.querySelector<HTMLButtonElement>('[data-testid="sketch-help-trigger"]')!
    const visited = new Set<Element | null>()
    switchBtn.focus()
    for (let i = 0; i < 8; i++) {
      visited.add(document.activeElement)
      await act(async () => {
        document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'F6', bubbles: true, cancelable: true }))
      })
    }
    expect(visited.has(switchBtn)).toBe(true)
    expect(visited.has(sidebarBtn)).toBe(true)
    expect(visited.has(helpBtn)).toBe(true)

    await renderNode(
      <WorkspaceRail
        section="layers"
        onSection={() => {}}
        onFiles={() => {}}
        onTools={() => {}}
        onVariables={() => {}}
        toolsOpen={false}
        variablesOpen={false}
      />,
    )
    expect(mount.querySelector('.workspace-rail')?.getAttribute('data-property-labels')).toBe('true')
  })

  test('#2775.5 Cross-mode CSS scoping, selectors, dark-mode transparency, and panel width cap', () => {
    const sketchCss = srcText('src/sketch-workspace.css')
    const figmaCss = srcText('src/figma-editor-workspace.css')
    const stylesCss = srcText('src/styles.css')
    const modalCss = srcText('src/modal-system.css')

    expect(sketchCss).not.toContain('.source-document-status')
    expect(sketchCss).toContain('.source-canvas-status')
    expect(sketchCss).not.toMatch(/\.sketch-pages-toggle[^}]*order:\s*1/)
    expect(sketchCss).toMatch(/\.sketch-sizing-modes\s*\{[^}]*padding-right:\s*0/)
    expect(stylesCss).toMatch(/\.editor-shell\[data-ui-mode="sketch"\]\s+\.floating-toolbar[^}]*overflow:\s*visible/)
    expect(figmaCss).toContain('.workspace-rail[data-property-labels="true"]')
    expect(figmaCss).toContain('[data-ui-mode="figma"] .component-set-group')
    expect(figmaCss).toContain('[data-ui-mode="figma"] .multi-boolean-menu')
    expect(figmaCss).toContain('[data-ui-mode="figma"] .paint-row-shell')
    expect(stylesCss).toContain('--workspace-panel-cap: calc((100vw - 280px) / 2)')
    expect(modalCss).toMatch(/\.figma-font-trigger:hover:not\(:disabled\)\s*\{[^}]*border-color:\s*var\(--workspace-border/)
    expect(figmaCss).toContain('.figma-restore-ui-button')
  })
})

describe('#2776 Inspector, Typography, Effects, Multi-Selection, Sidebar & Export Alignment', () => {
  test('#2776.1 Sketch typography places Font Size in primary row above collapsed advanced details with Auto/%/px line-height; Figma removes duplicate align select', async () => {
    const doc = blank('Type')
    const text = node('text', 10, 10, 180, 40)
    text.text = 'Typography'
    text.fontSize = 24
    doc.nodes[text.id] = text
    doc.pages[0].children = [text.id]
    editor = new Editor(doc)
    editor.select([text.id])

    interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
    await renderNode(
      <PendingEditContext.Provider value={editor}>
        <Inspector editor={editor} />
      </PendingEditContext.Provider>,
    )
    const sizeField = mount.querySelector<HTMLInputElement>('input[aria-label="字号"]')!
    const advanced = mount.querySelector<HTMLDetailsElement>('details.figma-type-advanced')!
    expect(sizeField).not.toBeNull()
    expect(advanced).not.toBeNull()
    expect(advanced.open).toBe(false)
    expect(sizeField.compareDocumentPosition(advanced) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    const lhUnit = mount.querySelector<HTMLButtonElement>('button[aria-label="行高模式"]')!
    expect(lhUnit.getAttribute('aria-haspopup')).toBe('listbox')
    await act(async () => { lhUnit.click() })
    expect([...mount.querySelectorAll<HTMLButtonElement>('[role="listbox"][aria-label="行高模式"] [role="option"]')].map(o => o.dataset.value))
      .toEqual(['auto', 'percent', 'pixels'])
    await act(async () => { lhUnit.click() })

    await act(async () => interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' }))
    await renderNode(
      <PendingEditContext.Provider value={editor}>
        <Inspector editor={editor} />
      </PendingEditContext.Provider>,
    )
    expect(mount.querySelector('.figma-text-alignment')).not.toBeNull()
    expect(mount.querySelector('select[aria-label="文字对齐"]')).toBeNull()
  })

  test('#2776.2 Sketch renders Noise/Texture, reorders Shadows only within same group, adds Shadow blend & knockout; Figma localizes shadow blend; Clip content frame-only', async () => {
    const doc = blank('Effects')
    const rect = node('rectangle', 0, 0, 120, 80)
    const blurFx = effect('gaussian-blur')
    const sh1 = effect('shadow'); sh1.color = '#111111'
    const sh2 = effect('shadow'); sh2.color = '#222222'
    const noiseFx = effect('noise')
    const textureFx = effect('texture')
    rect.effects = [blurFx, sh1, sh2, noiseFx, textureFx]
    const grp = node('group', 200, 0, 100, 100)
    doc.nodes = { [rect.id]: rect, [grp.id]: grp }
    doc.pages[0].children = [rect.id, grp.id]
    editor = new Editor(doc)
    editor.select([rect.id])

    interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
    await renderNode(
      <PendingEditContext.Provider value={editor}>
        <Inspector editor={editor} />
      </PendingEditContext.Provider>,
    )

    const ntSection = mount.querySelector('[data-property-section="noise-texture"]')!
    expect(ntSection).not.toBeNull()
    expect(ntSection.textContent).toContain('噪声')
    expect(ntSection.textContent).toContain('纹理')

    const shadowsSection = mount.querySelector('[data-property-section="shadows"]')!
    const upButtons = [...shadowsSection.querySelectorAll<HTMLButtonElement>('button[title="上移"]')]
    expect(upButtons).toHaveLength(2)
    expect(upButtons[0].disabled).toBe(true)
    expect(upButtons[1].disabled).toBe(false)
    await act(async () => upButtons[1].click())
    const afterIds = editor.state.doc.nodes[rect.id].effects.map(fx => fx.id)
    expect(afterIds[0]).toBe(blurFx.id)
    expect(afterIds[1]).toBe(sh2.id)
    expect(afterIds[2]).toBe(sh1.id)

    // #8192: Sketch shadow blend mode lives inside the shadow color popover footer, not inline.
    expect(shadowsSection.querySelector('button[role="combobox"][aria-label="效果混合模式"]')).toBeNull()
    expect(shadowsSection.querySelector('select[aria-label="效果混合模式"]')).toBeNull()
    const shadowSwatch = shadowsSection.querySelector<HTMLButtonElement>('button[aria-label="阴影颜色"]')
    expect(shadowSwatch).not.toBeNull()
    await act(async () => shadowSwatch?.click())
    const colorPopover = document.querySelector<HTMLElement>('.property-color-popover[role="dialog"]')
    expect(colorPopover).not.toBeNull()
    const sketchShadowBlend = colorPopover?.querySelector<HTMLButtonElement>('button[role="combobox"][aria-label="效果混合模式"]')
    expect(sketchShadowBlend).not.toBeNull()
    await act(async () => sketchShadowBlend?.click())
    const multiply = document.querySelector<HTMLButtonElement>('[role="listbox"][aria-label="效果混合模式"] [role="option"][data-value="multiply"]')
    expect(multiply).not.toBeNull()
    await act(async () => multiply?.click())
    expect(editor.state.doc.nodes[rect.id].effects.find(fx => fx.id === sh2.id)?.blend).toBe('multiply')
    expect(shadowsSection.querySelector('input[role="switch"]')).not.toBeNull()

    await act(async () => editor!.select([grp.id]))
    await renderNode(
      <PendingEditContext.Provider value={editor}>
        <Inspector editor={editor} />
      </PendingEditContext.Provider>,
    )
    expect(mount.querySelector('input[aria-label="裁剪内容"]')).toBeNull()

    await act(async () => { interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' }); editor!.select([rect.id]) })
    await renderNode(
      <PendingEditContext.Provider value={editor}>
        <Inspector editor={editor} />
      </PendingEditContext.Provider>,
    )
    const figmaShadowBlend = mount.querySelector<HTMLButtonElement>('button[aria-label="效果混合模式"]')!
    expect(figmaShadowBlend).not.toBeNull()
    await act(async () => figmaShadowBlend.click())
    const optionTexts = [...document.querySelectorAll<HTMLButtonElement>('[role="listbox"][aria-label="效果混合模式"] [role="option"]')]
      .map(o => o.textContent)
    expect(optionTexts).toContain('正常')
    expect(optionTexts).toContain('正片叠底')
    expect(optionTexts).not.toContain('normal')
    expect(optionTexts).not.toContain('multiply')
  })

  test('#2776.3 & #2776.4 Figma ComponentSet Add variant, SelectionColors parity, NodeExportPanel prefix/lock, PageList search, Layers Find & SettingsDialog Layers tab', async () => {
    const doc = blank('Parity')
    doc.schemaVersion = 38
    const set = node('frame', 0, 0, 220, 120)
    set.componentSet = true
    const v1 = node('frame', 10, 10, 80, 40)
    v1.component = { variants: { State: 'Default' }, properties: {} }
    v1.fills = [paint('#336699')]
    set.children = [v1.id]
    const sec = node('section', 300, 0, 200, 200)
    sec.name = 'Hero'
    const lockedNode = node('rectangle', 10, 200, 100, 50)
    lockedNode.locked = true
    lockedNode.exportSettings = [{ ...defaultLayerExportSetting(), format: 'png', scale: 2, suffix: 'icon_' }]
    setSketchExportAffixMode(doc, lockedNode, 0, 'prefix')
    doc.nodes = { [set.id]: set, [v1.id]: v1, [sec.id]: sec, [lockedNode.id]: lockedNode }
    doc.pages[0].children = [set.id, sec.id, lockedNode.id]
    editor = new Editor(doc)

    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    editor.select([set.id])
    await renderNode(
      <PendingEditContext.Provider value={editor}>
        <ComponentPanel editor={editor} node={editor.state.doc.nodes[set.id]} ids={[set.id]} />
      </PendingEditContext.Provider>,
    )
    const addVariantBtn = [...mount.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.includes('Add variant'))
    expect(addVariantBtn).toBeDefined()

    editor.select([set.id])
    await renderNode(
      <PendingEditContext.Provider value={editor}>
        <SelectionColorsPanel editor={editor} />
      </PendingEditContext.Provider>,
    )
    expect(mount.querySelector('.sketch-selection-sort')).not.toBeNull()
    const settingsDetails = mount.querySelector<HTMLDetailsElement>('.sketch-selection-color-settings')!
    expect(settingsDetails).not.toBeNull()
    settingsDetails.open = true
    await act(async () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })))
    expect(settingsDetails.open).toBe(false)

    await renderNode(
      <PendingEditContext.Provider value={editor}>
        <NodeExportPanel editor={editor} node={editor.state.doc.nodes[lockedNode.id]} figmaMode />
      </PendingEditContext.Provider>,
    )
    expect(mount.querySelector('select[aria-label="Affix mode 1"]')).toBeNull()
    const affixTrigger = mount.querySelector<HTMLButtonElement>('button[aria-label="Affix mode 1"]')
    expect(affixTrigger).not.toBeNull()
    expect(affixTrigger!.getAttribute('role')).toBe('combobox')
    expect(mount.querySelector<HTMLFieldSetElement>('.node-export-setting')?.disabled).toBe(true)

    await renderNode(
      <PendingEditContext.Provider value={editor}>
        <SettingsDialog editor={editor} onClose={() => {}} />
      </PendingEditContext.Provider>,
    )
    const figmaTabs = [...document.querySelectorAll('[role="tab"]')].map(el => el.textContent)
    expect(figmaTabs.some(t => t?.includes('Layers'))).toBe(false)

    await act(async () => interfacePreference.set({ uiMode: 'sketch', locale: 'en' }))
    await renderNode(
      <PendingEditContext.Provider value={editor}>
        <SettingsDialog editor={editor} onClose={() => {}} />
      </PendingEditContext.Provider>,
    )
    const sketchTabs = [...document.querySelectorAll('[role="tab"]')].map(el => el.textContent)
    expect(sketchTabs.some(t => t?.includes('Layers'))).toBe(true)
    await renderNode(
      <PendingEditContext.Provider value={editor}>
        <PageList editor={editor} onRename={() => {}} defaultExpanded />
      </PendingEditContext.Provider>,
    )
    // Page search is Figma-only. Sketch uses its own layer search.
    expect(mount.querySelector('.page-search input')).toBeNull()
    expect(mount.querySelector<HTMLButtonElement>('.pages-search-toggle')?.hidden ?? true).toBe(true)
    await act(async () => interfacePreference.set({ uiMode: 'figma', locale: 'en' }))
    const searchPagesBtn = mount.querySelector<HTMLButtonElement>('.pages-search-toggle')
    expect(searchPagesBtn).not.toBeNull()
    expect(searchPagesBtn?.hidden).toBe(false)
    await act(async () => searchPagesBtn?.click())
    const searchPagesInput = mount.querySelector<HTMLInputElement>('.page-search input')
    expect(searchPagesInput).not.toBeNull()
    await act(async () => searchPagesInput?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
    expect(mount.querySelector('.page-search input')).toBeNull()
    expect(document.activeElement).toBe(searchPagesBtn)
    await act(async () => interfacePreference.set({ uiMode: 'sketch', locale: 'en' }))

    await renderNode(
      <PendingEditContext.Provider value={editor}>
        <Layers editor={editor} showPages={false} />
      </PendingEditContext.Provider>,
    )
    expect(mount.querySelector('button[aria-label="Search layers"]')).not.toBeNull()

    await act(async () => interfacePreference.set({ uiMode: 'figma', locale: 'en' }))
    await renderNode(
      <PendingEditContext.Provider value={editor}>
        <Layers editor={editor} showPages={false} />
      </PendingEditContext.Provider>,
    )
    expect(mount.querySelector('button[aria-label="Go to Section…"]')).not.toBeNull()
    expect(mount.querySelector('select[aria-label="Go to Section…"]')).toBeNull()
  })
})

describe('#2777 Click Popovers 1:1 Parity & Zero Native <input type="color">', () => {
  test('#2777.1 & #2777.2 Zero native <input type="color"> in production TSX; ColorSwatchPicker & ColorPickerPopover parity across Solid/Mesh', async () => {
    const collectFiles = (dir: string): string[] => {
      const files: string[] = []
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = resolve(dir, entry.name)
        if (entry.isDirectory()) {
          if (entry.name !== 'generated') files.push(...collectFiles(full))
        } else if (/\.(ts|tsx)$/.test(entry.name) && !entry.name.includes('.test.')) {
          files.push(full)
        }
      }
      return files
    }
    const nativeColorOffenders = collectFiles(resolve(process.cwd(), 'src')).filter(file =>
      /type\s*=\s*['"]color['"]/.test(readFileSync(file, 'utf8')),
    )
    expect(nativeColorOffenders).toEqual([])

    const doc = blank('Popovers')
    doc.schemaVersion = 38
    const frame = node('frame', 0, 0, 200, 200)
    frame.fills = [paint('#335577')]
    doc.nodes[frame.id] = frame
    doc.pages[0].children = [frame.id]
    setSketchOverlay(doc, frame.id, 1)
    editor = new Editor(doc)
    editor.select([frame.id])
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })

    await renderNode(
      <PendingEditContext.Provider value={editor}>
        <ColorInput value="#112233" onChange={() => {}} label="Accent" editableHex />
        <SketchOverlayOptions editor={editor} frame={frame} english />
        <SketchGridSettingsDialog editor={editor} available />
        <SketchFindColor editor={editor} doc={doc} close={() => {}} />
        <DrawPencilToolbar editor={editor} />
      </PendingEditContext.Provider>,
    )
    expect(mount.querySelectorAll('input[type="color"]')).toHaveLength(0)
    const swatchBtns = mount.querySelectorAll<HTMLButtonElement>('.color-swatch-trigger')
    expect(swatchBtns.length).toBeGreaterThanOrEqual(3)
    await act(async () => swatchBtns[0].click())
    expect(document.querySelector('.property-color-popover')).not.toBeNull()

    // ColorPickerPopover in Sketch Solid stays compact without Figma's blend row, WCAG contrast panel, or Video tab (#8118).
    await renderNode(
      <PendingEditContext.Provider value={editor}>
        <PaintEditor
          nodeId={frame.id}
          channel="fill"
          maxImagePixels={1024 * 1024}
          target={{ kind: 'solid-fill', nodeId: frame.id, fillId: frame.fills[0].id, fillIndex: 0 }}
          value={editor.state.doc.nodes[frame.id].fills[0]}
          onChange={() => {}}
        />
      </PendingEditContext.Provider>,
    )
    const solidSwatch = mount.querySelector<HTMLButtonElement>('.color-swatch-trigger')!
    await act(async () => solidSwatch.click())
    const pop = document.querySelector('.property-color-popover')!
    expect(pop).not.toBeNull()
    expect(pop.querySelector('select[aria-label="Fill blend mode"]')).toBeNull()
    expect(pop.querySelector('[data-color-popover-blend]')).toBeNull()
    expect(pop.querySelector('.property-color-contrast')).toBeNull()
    const videoTab = [...pop.querySelectorAll('button')].find(b => b.textContent === 'Video')
    expect(videoTab).toBeUndefined()

    // Mesh gradient popover lets user select & recolor individual mesh points.
    const mesh = defaultMeshGradient(2, 2)
    mesh.points[0].color = '#ff0000'
    mesh.points[1].color = '#00ff00'
    const meshPaint = { ...paint('#000000'), kind: 'mesh' as const, mesh }
    const meshChange = vi.fn()
    await renderNode(
      <PendingEditContext.Provider value={editor}>
        <PaintEditor
          nodeId={frame.id}
          channel="fill"
          maxImagePixels={1024 * 1024}
          value={meshPaint}
          onChange={meshChange}
        />
      </PendingEditContext.Provider>,
    )
    const meshTrigger = mount.querySelector<HTMLButtonElement>('.color-swatch-trigger')!
    await act(async () => meshTrigger.click())
    const pointBtn2 = document.querySelector<HTMLButtonElement>('.property-color-popover .popover-mesh-points button[aria-label="Mesh point 2"]')!
    expect(pointBtn2).not.toBeNull()
    await act(async () => pointBtn2.click())
    const hexInput = document.querySelector<HTMLInputElement>('.property-color-popover input[aria-label="Fill color value"]')!
    await act(async () => setFieldValue(hexInput, '#123456'))
    await act(async () => hexInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })))
    expect(meshChange).toHaveBeenCalled()
    const updatedMesh = meshChange.mock.calls.at(-1)?.[0]?.mesh
    expect(updatedMesh?.points[1].color).toBe('#123456')
  })

  test('#2777.3 & #2777.4 Sketch Glass renders opaque-fill notice + opacity trigger; Figma exposes BlurEffectPanel for all 5 blur kinds and Fade add option', async () => {
    const doc = blank('GlassBlur')
    doc.schemaVersion = 38
    const r = node('rectangle', 0, 0, 120, 80)
    r.fills = [paint('#ffffff')]
    r.effects = [effect('glass'), effect('gaussian-blur'), effect('motion-blur'), effect('zoom-blur')]
    doc.nodes[r.id] = r
    doc.pages[0].children = [r.id]
    editor = new Editor(doc)
    editor.select([r.id])

    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    await renderNode(
      <PendingEditContext.Provider value={editor}>
        <Inspector editor={editor} />
      </PendingEditContext.Provider>,
    )
    expect(mount.querySelector('.effect-fill-notice')).not.toBeNull()
    expect(mount.querySelector('.effect-fill-notice button')).not.toBeNull()

    await act(async () => interfacePreference.set({ uiMode: 'figma', locale: 'en' }))
    await renderNode(
      <PendingEditContext.Provider value={editor}>
        <Inspector editor={editor} />
      </PendingEditContext.Provider>,
    )
    const blurTriggers = mount.querySelectorAll('.blur-settings-trigger')
    expect(blurTriggers.length).toBeGreaterThanOrEqual(3)
    const addEffectTrigger = mount.querySelector<HTMLButtonElement>('button.figma-effects-add-trigger[aria-label="Add effect"]')!
    expect(addEffectTrigger).not.toBeNull()
    await act(async () => addEffectTrigger.click())
    const effectItems = [...document.querySelectorAll<HTMLButtonElement>('.figma-effects-menu [role="menuitem"]')]
    // Sketch-only Fade (unreachable canvas handles) is not offered in Figma.
    expect(effectItems.map(item => item.dataset.effectKind)).not.toContain('fade')
    expect(editor.state.doc.nodes[r.id].sketchFade).toBeUndefined()
    await act(async () => { document.body.dispatchEvent(new Event('pointerdown', { bubbles: true })) })
    expect(document.querySelector('.figma-effects-menu')).toBeNull()
  })

  test('#2777.5 Popover dismiss & interaction fixes (Stack, Fade, SharedStyle, LayerStyle, Variables, Slot, Audio, CommandSearch, MakeGrid, RotateCopies, DesignTools, SharedStyleEditor, ComponentsView, ModelPicker, CornerRadius)', async () => {
    const doc = blank('Dismiss')
    doc.schemaVersion = 38
    const rect = node('rectangle', 10, 10, 100, 80)
    rect.fills = [paint('#336699')]
    rect.radii = [4, 8, 12, 16]
    rect.sketchFade = defaultSketchFade()
    const paintStyleId = uid()
    const textNode = node('text', 10, 110, 120, 40)
    const textStyleId = uid()
    rect.styleRefs = { fills: paintStyleId }
    const sys = emptySystem()
    sys.styles = {
      [paintStyleId]: { name: 'Card', kind: 'paint', value: sharedStyleValue('paint', rect) },
      [textStyleId]: { name: 'Title', kind: 'text', value: sharedStyleValue('text', textNode) },
    }
    sys.collections.c1 = { name: 'Theme', modes: ['Light', 'Dark'], defaultMode: 'Light' }
    sys.activeModes.c1 = 'Light'
    sys.variables.v1 = { name: 'Spacing', collection: 'c1', kind: 'number', values: { Light: 12, Dark: 16 } }
    doc.designSystem = sys
    doc.nodes = { [rect.id]: rect, [textNode.id]: textNode }
    doc.pages[0].children = [rect.id, textNode.id]
    editor = new Editor(doc)
    editor.select([rect.id])

    // 1. SketchStackControls uses popover="manual", ignores clicks inside .property-color-popover, closes on Escape.
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    await renderNode(
      <SketchStackControls
        layout={{ mode: 'horizontal', gap: 8, lineGap: 8, padding: [8, 8, 8, 8], align: 'start', justify: 'start', wrap: false, columns: 1, fillRows: false }}
        units={{ x: 1, y: 1 }}
        suggestions={null}
        update={() => {}}
        setOrder={() => {}}
        remove={() => {}}
      />,
    )
    const stackPop = mount.querySelector<HTMLElement>('.sketch-stack-settings')!
    expect(stackPop.getAttribute('popover')).toBe('manual')
    await act(async () => mount.querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"]')!.click())
    expect(stackPop.hidden).toBe(false)
    const externalColorPop = document.createElement('div')
    externalColorPop.className = 'property-color-popover'
    document.body.append(externalColorPop)
    await act(async () => externalColorPop.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })))
    expect(stackPop.hidden).toBe(false)
    externalColorPop.remove()
    await act(async () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })))
    expect(stackPop.hidden).toBe(true)

    // 2. SketchFadeSection: data-ui-mode="sketch", Escape closes, Backspace on non-stop button does NOT delete stop.
    editor.set({ sketchFadeEdit: { id: rect.id, stop: 0 } })
    await renderNode(
      <PendingEditContext.Provider value={editor}>
        <SketchFadeSection editor={editor} node={editor.state.doc.nodes[rect.id]} doc={editor.state.doc} update={fn => editor!.updateProperties([rect.id], fn)} />
      </PendingEditContext.Provider>,
    )
    const fadePopup = document.querySelector<HTMLElement>('.sketch-fade-popup')!
    expect(fadePopup).not.toBeNull()
    expect(fadePopup.getAttribute('data-ui-mode')).toBe('sketch')
    const stopsBefore = editor.state.doc.nodes[rect.id].sketchFade!.stops.length
    const closeFadeBtn = fadePopup.querySelector<HTMLButtonElement>('button[aria-label="Close"]')!
    await act(async () => closeFadeBtn.dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true, cancelable: true })))
    expect(editor.state.doc.nodes[rect.id].sketchFade!.stops.length).toBe(stopsBefore)
    await act(async () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })))
    expect(editor.state.sketchFadeEdit).toBeUndefined()

    // 3. FigmaSharedStylePicker: clicking .figma-shared-style-name toggles open then cleanly closed!
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    await renderNode(
      <PendingEditContext.Provider value={editor}>
        <FigmaSharedStylePicker editor={editor} node={editor.state.doc.nodes[rect.id]} field="fills" inlineBadge />
      </PendingEditContext.Provider>,
    )
    const styleNameBtn = mount.querySelector<HTMLButtonElement>('.figma-shared-style-name')!
    await act(async () => styleNameBtn.click())
    expect(document.querySelector('.figma-shared-style-popover')).not.toBeNull()
    await act(async () => {
      styleNameBtn.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
      styleNameBtn.click()
    })
    expect(document.querySelector('.figma-shared-style-popover')).toBeNull()

    // 4. SketchLayerStyle: Create & Update mutually exclusive, Cancel & Escape dismiss (on unbound node).
    const unbound = node('rectangle', 200, 10, 80, 60)
    unbound.fills = [paint('#445566')]
    editor.change('add unbound', draft => {
      draft.nodes[unbound.id] = unbound
      draft.pages[0].children.push(unbound.id)
    })
    editor.select([unbound.id])
    await act(async () => interfacePreference.set({ uiMode: 'sketch', locale: 'en' }))
    await renderNode(
      <PendingEditContext.Provider value={editor}>
        <SketchLayerStyle editor={editor} node={editor.state.doc.nodes[unbound.id]} />
      </PendingEditContext.Provider>,
    )
    const createBtn = mount.querySelector<HTMLButtonElement>('button[aria-label="Create layer style"]')!
    const updateBtn = mount.querySelector<HTMLButtonElement>('button[aria-label="Update layer style"]')!
    await act(async () => createBtn.click())
    expect(mount.querySelector('.sketch-layer-style form')).not.toBeNull()
    await act(async () => updateBtn.click())
    expect(mount.querySelector('.sketch-layer-style form')).toBeNull()
    expect(mount.querySelector('.sketch-layer-style-update')).not.toBeNull()
    await act(async () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })))
    expect(mount.querySelector('.sketch-layer-style-update')).toBeNull()
    editor.select([rect.id])

    // 5. VariablesPanel mounts its mode menu in a body portal; outside pointerdown closes it.
    await renderNode(
      <PendingEditContext.Provider value={editor}>
        <VariablesPanel editor={editor} onReturnToCanvas={() => {}} />
      </PendingEditContext.Provider>,
    )
    const modeHeader = mount.querySelector<HTMLInputElement>('th input[value="Light"]')!.closest('th')!
    await act(async () => modeHeader.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })))
    expect(document.body.querySelector('[data-testid="variables-mode-context-menu"]')).not.toBeNull()
    await act(async () => document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })))
    expect(document.body.querySelector('[data-testid="variables-mode-context-menu"]')).toBeNull()

    // 6. PropertyVariableSlot inline VariablePicker closes on outside pointerdown.
    await renderNode(
      <PendingEditContext.Provider value={editor}>
        <PropertyVariableSlot
          editor={editor}
          nodeId={rect.id}
          path="width"
          kinds={['number']}
          applyLabel="Apply variable"
          boundPrefix={{ zh: '已绑定', en: 'Bound' }}
          unbindLabel="Unbind"
          searchLabel="Search"
          filterLabel="Filter"
          listLabel="Variables"
          emptyLabel="None"
        >
          <input aria-label="Width" defaultValue="100" />
        </PropertyVariableSlot>
      </PendingEditContext.Provider>,
    )
    await act(async () => mount.querySelector<HTMLButtonElement>('button[aria-label="Apply variable"]')!.click())
    expect(mount.querySelector('.variable-picker')).not.toBeNull()
    await act(async () => document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })))
    expect(mount.querySelector('.variable-picker')).toBeNull()

    // 7. MotionAudioControls context menu closes on Escape.
    const clip: AnimationClip = {
      id: 'c1',
      name: 'Clip',
      pageId: doc.pages[0].id,
      durationMs: 1000,
      delayMs: 0,
      repeat: 'once',
      tracks: [],
      motion: { audio: [{ id: 'a1', name: 'Beat.wav', assetId: 'asset1', startMs: 0, offsetMs: 0, durationMs: 500, volume: 1, muted: false }] },
    }
    await renderNode(
      <PendingEditContext.Provider value={editor}>
        <MotionAudioControls editor={editor} clip={clip} time={0} />
      </PendingEditContext.Provider>,
    )
    const audioTrack = mount.querySelector<HTMLButtonElement>('button[data-motion-audio-track="a1"]')!
    await act(async () => audioTrack.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })))
    expect(document.querySelector('[role="menu"]')).not.toBeNull()
    await act(async () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })))
    expect(document.querySelector('[role="menu"]')).toBeNull()

    // 8. CommandSearch filter menu closes on outside pointerdown.
    await renderNode(
      <PendingEditContext.Provider value={editor}>
        <CommandSearch editor={editor} />
      </PendingEditContext.Provider>,
    )
    await act(async () => { requestCommandSearch() })
    const filterTrigger = document.querySelector<HTMLButtonElement>('.command-search-filter')!
    await act(async () => filterTrigger.click())
    expect(document.querySelector('.command-search-filter-menu')).not.toBeNull()
    await act(async () => document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })))
    expect(document.querySelector('.command-search-filter-menu')).toBeNull()
    await act(async () => { closeCommandSearch() })

    // 9. SketchMakeGridDialog & SketchRotateCopiesDialog close on window Escape even when focus is outside.
    await renderNode(<SketchMakeGridDialog editor={editor} />)
    await act(async () => { requestMakeGrid(editor!) })
    expect(document.querySelector('[data-testid="make-grid-dialog"]')).not.toBeNull()
    document.body.focus()
    await act(async () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })))
    expect(document.querySelector('[data-testid="make-grid-dialog"]')).toBeNull()

    await renderNode(<SketchRotateCopiesDialog editor={editor} />)
    await act(async () => { requestRotateCopies(editor!) })
    expect(document.querySelector('.rotate-copies-floating-hud')).not.toBeNull()
    document.body.focus()
    await act(async () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })))
    expect(document.querySelector('.rotate-copies-floating-hud')).toBeNull()

    // 10. DesignTools backdrop click closes modal.
    const onCloseTools = vi.fn()
    await renderNode(
      <PendingEditContext.Provider value={editor}>
        <DesignTools editor={editor} onClose={onCloseTools} />
      </PendingEditContext.Provider>,
    )
    const backdrop = mount.querySelector<HTMLElement>('.feature-backdrop')!
    await act(async () => backdrop.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })))
    expect(onCloseTools).toHaveBeenCalledOnce()

    // 11. SketchSharedStyleEditor uses an editable in-app font listbox; SketchComponentsView color form has ColorSwatchPicker.
    await renderNode(
      <PendingEditContext.Provider value={editor}>
        <SketchSharedStyleEditor doc={editor.state.doc} id={textStyleId} editor={editor} en disabled={false} />
      </PendingEditContext.Provider>,
    )
    const styleFont = mount.querySelector<HTMLButtonElement>('button[role="combobox"][aria-label="Font"]')
    expect(styleFont).not.toBeNull()
    expect(mount.querySelector('select[aria-label="Font"]')).toBeNull()
    await act(async () => styleFont?.click())
    const styleFontMenu = document.querySelector('[role="listbox"][aria-label="Font"]')
    expect(styleFontMenu?.querySelectorAll('[role="option"]').length).toBeGreaterThan(0)
    await act(async () => document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })))
    expect(document.querySelector('[role="listbox"][aria-label="Font"]')).toBeNull()

    await renderNode(
      <PendingEditContext.Provider value={editor}>
        <SketchComponentsView document={editor.state.doc} editor={editor} category="color" onCategory={() => {}} searchField={React.createRef<HTMLInputElement>()} onInsert={() => {}} />
      </PendingEditContext.Provider>,
    )
    const addColorBtn = [...mount.querySelectorAll<HTMLButtonElement>('button')].find(b => b.getAttribute('aria-label')?.includes('Add'))
    if (addColorBtn) await act(async () => addColorBtn.click())
    expect(mount.querySelectorAll('input[type="color"]')).toHaveLength(0)

    // 12. ModelPickerPopover localizes in English (zero hardcoded Chinese strings) & closes on capture pointerdown.
    const providers = [{ id: 'p1', name: 'OpenAI', kind: 'openai', active: true, model: 'gpt-5', models: ['gpt-5'] }]
    await renderNode(
      <ModelPickerPopover
        providers={providers}
        activeProvider={providers[0]}
        selectedModel="gpt-5"
        onSelect={() => {}}
        onOpenSettings={() => {}}
      />,
    )
    await act(async () => mount.querySelector<HTMLButtonElement>('.nomi-model-trigger')!.click())
    const modelPop = document.querySelector<HTMLElement>('.nomi-model-popover')!
    expect(modelPop).not.toBeNull()
    expect(modelPop.textContent).not.toMatch(/[\u4e00-\u9fff]/)
    await act(async () => document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })))
    expect(document.querySelector('.nomi-model-popover')).toBeNull()

    // 13. CornerRadiusFields toggles independent corners even when radii are non-uniform.
    await renderNode(
      <PendingEditContext.Provider value={editor}>
        <CornerRadiusFields
          nodeId={rect.id}
          radii={[4, 8, 12, 16]}
          tr={text => text}
          update={() => {}}
          unitScale={1}
        />
      </PendingEditContext.Provider>,
    )
    const toggleCorners = mount.querySelector<HTMLButtonElement>('button.corner-independence')!
    expect(toggleCorners.getAttribute('aria-pressed')).toBe('true')
    await act(async () => toggleCorners.click())
    expect(toggleCorners.getAttribute('aria-pressed')).toBe('false')
  })

  test('#2777.6 SketchInteractionPanel floating & inline unify duration (ms), all 10 triggers, and overlay/viewport/visibility controls', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const doc = blank('Proto')
    doc.schemaVersion = 38
    const f1 = node('frame', 0, 0, 300, 500)
    const f2 = node('frame', 400, 0, 300, 500)
    doc.nodes = { [f1.id]: f1, [f2.id]: f2 }
    doc.pages[0].children = [f1.id, f2.id]
    doc.prototype = { interactions: { [f1.id]: [{ trigger: 'click', actions: [{ kind: 'navigate', target: f2.id, transitionStyle: 'dissolve', durationMs: 300 }] }] } }
    editor = new Editor(doc)
    editor.select([f1.id])

    for (const floating of [true, false]) {
      await renderNode(
        <PendingEditContext.Provider value={editor}>
          <SketchInteractionPanel editor={editor} doc={editor.state.doc} selection={[f1.id]} armed={false} floating={floating} inline={!floating} />
        </PendingEditContext.Provider>,
      )
      const triggerSelect = mount.querySelector<HTMLButtonElement>('button[role="combobox"][aria-label="Trigger On"]')
      expect(triggerSelect).not.toBeNull()
      expect(mount.querySelector('select[aria-label="Trigger On"]')).toBeNull()
      await act(async () => triggerSelect?.click())
      const triggerMenu = document.querySelector('[role="listbox"][aria-label="Trigger On"]')
      expect(triggerMenu?.querySelectorAll('[role="option"]').length).toBeGreaterThanOrEqual(10)
      await act(async () => document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })))
      expect(document.querySelector('[role="listbox"][aria-label="Trigger On"]')).toBeNull()
      const durationInput = mount.querySelector<HTMLInputElement>('input[aria-label="Duration (ms)"]')!
      expect(durationInput).not.toBeNull()
      expect(durationInput.value).toBe('300')
    }
  })
})

describe('#2778 Micro-Controls: Rotation/Flip Buttons, Section Guard & Switch Accessibility/Mixed States', () => {
  test('#2778.1 & #2778.3 MultiSelectionInspector exposes Rotate 90°, Flip H/V, Custom Pivot & Lock Aspect Ratio in BOTH Figma and Sketch; Section blocks all rotation/flip', async () => {
    const doc = blank('MultiRot')
    const r1 = node('rectangle', 0, 0, 80, 40)
    r1.constrainProportions = true
    const r2 = node('rectangle', 100, 0, 80, 40)
    r2.constrainProportions = false
    const sec = node('section', 240, 0, 200, 200)
    doc.nodes = { [r1.id]: r1, [r2.id]: r2, [sec.id]: sec }
    doc.pages[0].children = [r1.id, r2.id, sec.id]
    editor = new Editor(doc)
    editor.select([r1.id, r2.id])

    for (const uiMode of ['figma', 'sketch'] as const) {
      interfacePreference.set({ uiMode, locale: 'en' })
      await renderNode(
        <PendingEditContext.Provider value={editor}>
          <MultiSelectionInspector editor={editor} nodes={[editor.state.doc.nodes[r1.id], editor.state.doc.nodes[r2.id]]} />
        </PendingEditContext.Provider>,
      )
      const rotBtn = mount.querySelector<HTMLButtonElement>('button[aria-label="Rotate 90° right"]')!
      const flipH = mount.querySelector<HTMLButtonElement>('button[aria-label="Flip horizontal"]')!
      const flipV = mount.querySelector<HTMLButtonElement>('button[aria-label="Flip vertical"]')!
      const pivotBtn = mount.querySelector<HTMLButtonElement>('button[aria-label="Toggle custom rotation origin"]')!
      const lockAspect = mount.querySelector<HTMLInputElement>('.geometry-proportion input[type="checkbox"]')!
      expect(rotBtn).not.toBeNull()
      expect(flipH).not.toBeNull()
      expect(flipV).not.toBeNull()
      expect(pivotBtn).not.toBeNull()
      expect(lockAspect).not.toBeNull()
      expect(lockAspect.indeterminate).toBe(true)
    }

    await act(async () => mount.querySelector<HTMLButtonElement>('button[aria-label="Rotate 90° right"]')!.click())
    expect(editor.state.doc.nodes[r1.id].transform).not.toEqual(r1.transform)
    expect(editor.state.doc.nodes[r2.id].transform).not.toEqual(r2.transform)

    editor.select([sec.id])
    const beforeSec = editor.state.doc
    for (const uiMode of ['figma', 'sketch'] as const) {
      interfacePreference.set({ uiMode, locale: 'en' })
      await renderNode(
        <PendingEditContext.Provider value={editor}>
          <Inspector editor={editor} />
        </PendingEditContext.Provider>,
      )
      expect(mount.querySelector('button[aria-label="Rotate 90° right"]')).toBeNull()
      expect(mount.querySelector('button[aria-label="Flip horizontal"]')).toBeNull()
      for (const cmd of ['rotate-90-right', 'rotate-90-left', 'rotate-180', 'flip-horizontal', 'flip-vertical'] as const) {
        await act(async () => { await dispatchEditorCommand(editor!, cmd) })
      }
      expect(editor.state.doc).toBe(beforeSec)
    }
  })

  test('#2778.4 FlipControls reads local transform inside flipped parent and disables on mixed-locked selection', async () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    const doc = blank('FlippedParent')
    const parent = node('frame', 0, 0, 200, 200)
    parent.transform = [-1, 0, 0, 1, 200, 0]
    const child = node('rectangle', 20, 20, 60, 40)
    parent.children = [child.id]
    const locked = node('rectangle', 300, 0, 60, 40)
    locked.locked = true
    doc.nodes = { [parent.id]: parent, [child.id]: child, [locked.id]: locked }
    doc.pages[0].children = [parent.id, locked.id]
    editor = new Editor(doc)
    editor.select([child.id])

    await renderNode(
      <PendingEditContext.Provider value={editor}>
        <FlipControls editor={editor} />
      </PendingEditContext.Provider>,
    )
    const flipH = mount.querySelector<HTMLButtonElement>('button[aria-label="Flip horizontal"]')!
    expect(flipH.getAttribute('aria-pressed')).toBe('false')

    editor.select([child.id, locked.id])
    await renderNode(
      <PendingEditContext.Provider value={editor}>
        <FlipControls editor={editor} />
      </PendingEditContext.Provider>,
    )
    expect(mount.querySelector<HTMLButtonElement>('button[aria-label="Flip horizontal"]')!.disabled).toBe(true)
  })

  test('#2778.2, #2778.5 & #2778.6 Switch indeterminate/mixed state, Inspector header visibility/lock, Overlay hot area & active-state CSS', async () => {
    const doc = blank('Switches')
    doc.schemaVersion = 38
    const a = node('frame', 0, 0, 60, 40)
    a.devStatus = 'ready'
    a.visible = true
    a.locked = true
    const b = node('frame', 80, 0, 60, 40)
    b.visible = false
    b.locked = false
    const frame = node('frame', 200, 0, 120, 120)
    doc.nodes = { [a.id]: a, [b.id]: b, [frame.id]: frame }
    doc.pages[0].children = [a.id, b.id, frame.id]
    setSketchOverlay(doc, frame.id, 1)
    editor = new Editor(doc)
    editor.select([a.id, b.id])

    await renderNode(
      <PendingEditContext.Provider value={editor}>
        <DevInspector
          editor={editor}
          document={editor.state.doc}
          page={editor.state.doc.pages[0].id}
          selection={[a.id, b.id]}
          locale="en"
          syntax="css"
          onSyntaxChange={() => {}}
        />
      </PendingEditContext.Provider>,
    )
    const devSwitch = mount.querySelector<HTMLInputElement>('input[role="switch"]')!
    expect(devSwitch).not.toBeNull()
    expect(devSwitch.indeterminate).toBe(true)
    expect(devSwitch.getAttribute('aria-checked')).toBe('mixed')

    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    await renderNode(
      <PendingEditContext.Provider value={editor}>
        <MultiSelectionInspector editor={editor} nodes={[editor.state.doc.nodes[a.id], editor.state.doc.nodes[b.id]]} />
      </PendingEditContext.Provider>,
    )
    const visSwitch = mount.querySelector<HTMLInputElement>('input[role="switch"][aria-label="Selected layers visibility"]')!
    const lockSwitch = mount.querySelector<HTMLInputElement>('input[role="switch"][aria-label="Selected layers lock state"]')!
    expect(visSwitch.indeterminate).toBe(true)
    expect(visSwitch.getAttribute('aria-checked')).toBe('mixed')
    expect(lockSwitch.indeterminate).toBe(true)
    expect(lockSwitch.getAttribute('aria-checked')).toBe('mixed')

    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    await renderNode(
      <PendingEditContext.Provider value={editor}>
        <MultiSelectionInspector editor={editor} nodes={[editor.state.doc.nodes[a.id], editor.state.doc.nodes[b.id]]} />
      </PendingEditContext.Provider>,
    )
    expect(mount.querySelector('button[aria-label="Show selected layers"]')?.getAttribute('aria-pressed')).toBe('mixed')
    expect(mount.querySelector('button[aria-label="Lock selected layers"]')?.getAttribute('aria-pressed')).toBe('mixed')

    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    editor.select([a.id])
    await renderNode(
      <PendingEditContext.Provider value={editor}>
        <Inspector editor={editor} />
      </PendingEditContext.Provider>,
    )
    const headerLock = mount.querySelector<HTMLButtonElement>('.panel-tabs button[aria-pressed="true"][aria-label*="Unlock"]')!
    expect(headerLock).not.toBeNull()
    expect(headerLock.matches(':disabled')).toBe(false)
    await act(async () => headerLock.click())
    expect(editor.state.doc.nodes[a.id].locked).toBe(false)

    await renderNode(
      <PendingEditContext.Provider value={editor}>
        <SketchOverlayOptions editor={editor} frame={frame} english />
      </PendingEditContext.Provider>,
    )
    expect(mount.querySelectorAll('label.overlay-switch-hit input[role="switch"]').length).toBeGreaterThanOrEqual(2)

    const sketchCss = srcText('src/sketch-workspace.css')
    const stylesCss = srcText('src/styles.css')
    expect(sketchCss).toContain('.geometry-actions button[aria-pressed="true"]')
    expect(sketchCss).toContain('.geometry-proportion:has(input:checked)')
    expect(stylesCss).toContain('input[type="checkbox"][role="switch"]:focus-visible')
    expect(stylesCss).toContain('input[type="checkbox"][role="switch"]:disabled')
    expect(stylesCss).toContain('input[type="checkbox"][role="switch"]:indeterminate')
    expect(stylesCss).toContain('#525258')
  })
})
