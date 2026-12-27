// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { act, useSyncExternalStore } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import postcss from 'postcss'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { AutomationDialog } from './AutomationPanel'
import { Inspector } from './Inspector'
import { SketchLayerStyle } from './SketchLayerStyle'
import { SketchMultiLayerStylePicker } from './SketchMultiLayerStylePicker'
import { PropertiesWorkspace } from './WorkspaceLayoutHosts'
import { ModelPickerPopover, placeFixedPopoverAboveAnchor, type PickerProvider } from './design-ai/ModelPickerPopover'
import { WorkflowTemplatesMenu } from './design-ai/WorkflowTemplatesMenu'
import { saveWorkflowTemplate, deleteWorkflowTemplate } from './design-ai/workflow-templates'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import {
  blank,
  defaultLayout,
  defaultSizing,
  defaultTextStyle,
  node,
  paint,
  stroke,
  validateDocument,
} from './model'
import { pathNetwork } from './path-network'
import { PendingEditContext } from './pending-edit-context'
import { installTestGlobals } from './test-dom'

const SRC_DIR = dirname(fileURLToPath(import.meta.url))

let root: Root | null = null
let mount: HTMLDivElement | null = null
const editors: Editor[] = []
const createdTemplateIds: string[] = []

function track(editor: Editor): Editor {
  editors.push(editor)
  return editor
}

function readCss(name: string): string {
  return readFileSync(resolve(SRC_DIR, name), 'utf8')
}

function stubRegionalLocale(locale: string, uiMode: 'figma' | 'sketch' = 'figma') {
  interfacePreference.set({ locale: 'zh-CN', uiMode })
  const base = interfacePreference.getSnapshot()
  const regionalSnapshot = Object.freeze({ ...base, locale: locale as unknown as 'en', uiMode })
  return vi.spyOn(interfacePreference, 'getSnapshot').mockReturnValue(regionalSnapshot)
}

function LiveInspector({ editor, ...rest }: {
  editor: Editor
  onOpenPageVariables?: () => void
  onOpenPageStyles?: () => void
  onOpenPageExport?: () => void
  onOpenDocumentColors?: () => void
}) {
  useSyncExternalStore(editor.subscribe, editor.panelSnapshot)
  return (
    <PendingEditContext.Provider value={editor}>
      <div className="editor-shell" data-ui-mode={interfacePreference.getSnapshot().uiMode}>
        <div className="properties-workspace">
          <div className="properties-content">
            <Inspector editor={editor} {...rest} />
          </div>
        </div>
      </div>
    </PendingEditContext.Provider>
  )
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

function setInputValue(input: HTMLInputElement, value: string) {
  input.focus()
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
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
  while (createdTemplateIds.length) {
    const id = createdTemplateIds.pop()
    if (id) deleteWorkflowTemplate(id)
  }
  interfacePreference.reset()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('#8072 UI dialogs, workflow templates, Sketch style pickers & model picker', () => {
  test('AutomationDialog renders cleanly under en-US and closes on document-level Escape', async () => {
    stubRegionalLocale('en-US', 'figma')
    const editor = track(new Editor(blank('Automation en-US')))
    const onClose = vi.fn()
    await act(async () => {
      root?.render(<AutomationDialog editor={editor} desktop={null} onClose={onClose} />)
    })
    const dialog = document.body.querySelector<HTMLElement>('[role="dialog"]')
    expect(dialog).not.toBeNull()
    expect(dialog?.textContent).toContain('Design API and MCP')

    // Move focus outside the dialog section and dispatch document-level Escape.
    const outside = document.createElement('button')
    document.body.append(outside)
    outside.focus()
    await act(async () => { dispatchEscape(window) })
    outside.remove()
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  test('WorkflowTemplatesMenu handles en-US and disables actions reactively on busy and interactionActive', async () => {
    const doc = blank('Workflow Busy')
    const rect = node('rectangle', 0, 0, 120, 80)
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]
    const editor = track(new Editor(doc))
    const saved = saveWorkflowTemplate({
      name: 'Test Card Template',
      description: 'Reusable card',
      promptBlueprint: 'Create a card',
    })
    createdTemplateIds.push(saved.id)

    await act(async () => {
      root?.render(
        <WorkflowTemplatesMenu
          editor={editor}
          locale="en-US"
          prompt="Draft prompt"
          onApplied={() => {}}
        />,
      )
    })
    const trigger = mount?.querySelector<HTMLButtonElement>('button')
    expect(trigger?.textContent).toContain('Templates')
    await act(async () => { trigger?.click() })

    // Populate template name so save button is enabled in idle state.
    const nameInput = document.querySelector<HTMLInputElement>('input[aria-label="Template name"]')
    expect(nameInput).not.toBeNull()
    await act(async () => { setInputValue(nameInput!, 'Hero Card') })

    const applyBtn = () => document.querySelector<HTMLButtonElement>('[data-apply-template]')
    const saveBtn = () => document.querySelector<HTMLButtonElement>('[data-testid="save-workflow-template-btn"]')
    expect(applyBtn()?.disabled).toBe(false)
    expect(saveBtn()?.disabled).toBe(false)

    // Busy without mutating doc/page immediately disables both apply and save.
    await act(async () => { editor.set({ busy: true }) })
    expect(applyBtn()?.disabled).toBe(true)
    expect(saveBtn()?.disabled).toBe(true)

    await act(async () => { editor.set({ busy: false }) })
    expect(applyBtn()?.disabled).toBe(false)
    expect(saveBtn()?.disabled).toBe(false)

    // Active canvas interaction disables both apply and save without changing doc/page.
    await act(async () => {
      editor.begin('drag')
      editor.preview({ [rect.id]: { transform: [1, 0, 0, 1, 20, 0] } })
    })
    expect(editor.interactionActive).toBe(true)
    expect(applyBtn()?.disabled).toBe(true)
    expect(saveBtn()?.disabled).toBe(true)

    await act(async () => { editor.cancel() })
    expect(applyBtn()?.disabled).toBe(false)
    expect(saveBtn()?.disabled).toBe(false)
  })

  test('SketchLayerStyle & SketchMultiLayerStylePicker ignore IME composing Escape, respect en-US, and subscribe to busy', async () => {
    stubRegionalLocale('en-US', 'sketch')
    const doc = blank('Sketch Styles IME')
    const a = node('rectangle', 0, 0, 80, 60)
    const b = node('rectangle', 100, 0, 80, 60)
    doc.nodes[a.id] = a
    doc.nodes[b.id] = b
    doc.pages[0].children = [a.id, b.id]
    const editor = track(new Editor(doc))
    editor.select([a.id])

    // Single-node SketchLayerStyle
    await act(async () => {
      root?.render(
        <PendingEditContext.Provider value={editor}>
          <SketchLayerStyle editor={editor} node={a} />
        </PendingEditContext.Provider>,
      )
    })
    const createBtn = mount?.querySelector<HTMLButtonElement>('button[aria-label="Create layer style"]')
    expect(createBtn).not.toBeNull()
    await act(async () => { createBtn?.click() })
    const input = () => mount?.querySelector<HTMLInputElement>('input[aria-label="Layer style name"]')
    expect(input()).not.toBeNull()

    // IME composing Escape must NOT close the inline creation input.
    await act(async () => { dispatchEscape(input()!, { isComposing: true, keyCode: 229 }) })
    expect(input()).not.toBeNull()

    // Busy transition closes the inline form reactively.
    await act(async () => { editor.set({ busy: true }) })
    expect(input()).toBeNull()
    await act(async () => { editor.set({ busy: false }) })

    // Re-open and verify normal Escape closes it.
    await act(async () => { mount?.querySelector<HTMLButtonElement>('button[aria-label="Create layer style"]')?.click() })
    expect(input()).not.toBeNull()
    await act(async () => { dispatchEscape(input()!) })
    expect(input()).toBeNull()

    // Multi-selection SketchMultiLayerStylePicker
    editor.select([a.id, b.id])
    await act(async () => {
      root?.render(
        <PendingEditContext.Provider value={editor}>
          <SketchMultiLayerStylePicker editor={editor} nodes={[a, b]} />
        </PendingEditContext.Provider>,
      )
    })
    const multiCreate = mount?.querySelector<HTMLButtonElement>('button[aria-label="Create Layer Style"]')
    expect(multiCreate).not.toBeNull()
    await act(async () => { multiCreate?.click() })
    const multiInput = () => mount?.querySelector<HTMLInputElement>('input[aria-label="Layer style name"]')
    expect(multiInput()).not.toBeNull()

    await act(async () => { dispatchEscape(multiInput()!, { isComposing: true, keyCode: 229 }) })
    expect(multiInput()).not.toBeNull()

    await act(async () => { editor.set({ busy: true }) })
    expect(multiInput()).toBeNull()
  })

  test('placeFixedPopoverAboveAnchor guards non-finite geometry and ModelPickerPopover updates fallback model label on locale toggle', async () => {
    const safe = placeFixedPopoverAboveAnchor(
      { left: Number.NaN, right: Number.POSITIVE_INFINITY, top: Number.NaN, bottom: Number.NaN },
      { width: Number.NaN, height: 220 },
      { width: 1280, height: 800 },
    )
    expect(Number.isFinite(safe.left)).toBe(true)
    expect(Number.isFinite(safe.top)).toBe(true)
    expect(safe.left).toBeGreaterThanOrEqual(0)
    expect(safe.top).toBeGreaterThanOrEqual(0)

    const clamped = placeFixedPopoverAboveAnchor(
      { left: 100, right: 220, top: 400, bottom: 432 },
      { width: 260, height: 180 },
      { width: 1000, height: 800 },
    )
    expect(clamped).toEqual({ left: 100, top: 214 })

    const providers: PickerProvider[] = [{
      id: 'p1',
      name: 'Custom Host',
      kind: 'openai_compatible',
      model: '',
      active: true,
      models: [],
    }]
    interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
    await act(async () => {
      root?.render(
        <ModelPickerPopover
          providers={providers}
          activeProvider={providers[0]}
          selectedModel=""
          onSelect={() => {}}
          onOpenSettings={() => {}}
        />,
      )
    })
    await act(async () => { mount?.querySelector<HTMLButtonElement>('.nomi-model-trigger')?.click() })
    expect(document.querySelector('.nomi-model-option')?.textContent).toContain('默认')

    // Switching to en updates memoized fallback model label immediately.
    await act(async () => { interfacePreference.set({ locale: 'en', uiMode: 'figma' }) })
    expect(document.querySelector('.nomi-model-option')?.textContent).toContain('Default')

    // Regional en-US snapshot also renders English copy cleanly.
    const spy = stubRegionalLocale('en-US', 'figma')
    await act(async () => {
      root?.render(
        <ModelPickerPopover
          providers={providers}
          activeProvider={providers[0]}
          selectedModel=""
          onSelect={() => {}}
          onOpenSettings={() => {}}
        />,
      )
    })
    expect(document.querySelector('.nomi-model-option')?.textContent).toContain('Default')
    spy.mockRestore()
  })
})

describe('#8088 Sketch 2026 Inspector architecture & layout parity', () => {
  test('PropertiesWorkspace omits Figma Design|Prototype tabs in Sketch mode for both empty and selected layers', async () => {
    const renderHost = async (uiMode: 'sketch' | 'figma', documentView: boolean) => {
      await act(async () => {
        interfacePreference.set({ locale: 'zh-CN', uiMode })
        root?.render(
          <PropertiesWorkspace
            panelRef={{ current: null }}
            resize={null}
            agent={null}
            label="属性"
            documentView={documentView}
            tab="design"
            onTab={() => {}}
            titles={{ design: '设计', prototype: '原型' }}
            prototype={<div>Proto</div>}
          >
            <div>Design</div>
          </PropertiesWorkspace>,
        )
      })
    }

    await renderHost('sketch', false)
    expect(mount?.querySelectorAll('[role="tab"]')).toHaveLength(0)
    await renderHost('sketch', true)
    expect(mount?.querySelectorAll('[role="tab"]')).toHaveLength(0)

    // Negative control: Figma layout retains Design | Prototype tabs.
    await renderHost('figma', false)
    expect(mount?.querySelectorAll('[role="tab"]')).toHaveLength(2)
  })

  test('Sketch standalone rectangle has nowrap header, inline style +, no redundant sizing dropdowns, and 1-row solid fill', async () => {
    interfacePreference.set({ locale: 'zh-CN', uiMode: 'sketch' })
    const doc = blank('Sketch Standalone Rect')
    const rect = node('rectangle', 40, 40, 99, 64)
    rect.name = 'StandaloneRect'
    rect.fills = [paint('#e3a436')]
    const stack = node('frame', 300, 40, 200, 120)
    stack.layout = { ...defaultLayout(), mode: 'horizontal' }
    const child = node('rectangle', 10, 10, 60, 40)
    stack.children = [child.id]
    doc.nodes[rect.id] = rect
    doc.nodes[stack.id] = stack
    doc.nodes[child.id] = child
    doc.pages[0].children = [rect.id, stack.id]

    const editor = track(new Editor(doc))
    editor.select([rect.id])
    await act(async () => { root?.render(<LiveInspector editor={editor} />) })

    // 2. CSS prevents vertical wrapping of 矩形 in .panel-tabs > :first-child.
    const sketchCss = readCss('sketch-workspace.css')
    expect(sketchCss).toMatch(/\.inspector\[data-node-id\] \.panel-tabs > :first-child\s*\{[^}]*flex:\s*0 0 auto;[^}]*white-space:\s*nowrap;/)

    // 3. SketchLayerStyle '+' action sits inside [data-property-section="appearance"] > h3.
    const appearanceHeading = mount?.querySelector('[data-property-section="appearance"] > h3')
    expect(appearanceHeading?.querySelector('.sketch-layer-style-actions button[aria-label="创建图层样式"]')).not.toBeNull()

    // 4. Standalone top-level rectangle omits redundant sizing dropdowns and disabled min/max toggle.
    const layoutSection = mount?.querySelector('[data-property-section="layout"]')
    expect(layoutSection?.querySelector('.sketch-sizing-modes')).toBeNull()
    expect(layoutSection?.querySelector('[data-testid="sketch-constrain-size-toggle"]')).toBeNull()

    // 5. Single solid fill uses compact 1-row Sketch style row without .sketch-style-header or details.paint-options.
    const fillSection = mount?.querySelector('[data-property-section="fill"]')
    expect(fillSection?.querySelector('.sketch-style-row-compact')).not.toBeNull()
    expect(fillSection?.querySelector('.sketch-style-header')).toBeNull()
    expect(fillSection?.querySelector('details.paint-options')).toBeNull()
    expect(fillSection?.querySelector('[data-testid="paint-options-toggle"]')).not.toBeNull()

    // Negative control: child of a Sketch Stack DOES expose sizing modes and constrain-size toggle.
    await act(async () => { editor.select([child.id]) })
    const stackChildLayout = mount?.querySelector('[data-property-section="layout"]')
    expect(stackChildLayout?.querySelectorAll('.sketch-sizing-modes .labeled-select')).toHaveLength(2)
    expect(stackChildLayout?.querySelector('[data-testid="sketch-constrain-size-toggle"]')).not.toBeNull()
  })
})

describe('#8089 Figma 126 Group Inspector parity', () => {
  test('plain non-auto-layout group uses sizingDisclosure, aggregates mixed fill & shared stroke, and edits child corners', async () => {
    interfacePreference.set({ locale: 'en', uiMode: 'figma' })
    const doc = blank('Figma Group 37')
    const frame = node('frame', 0, 0, 400, 300)
    const group = node('group', 20, 20, 200, 120)
    group.name = 'Group 37'
    const a = node('rectangle', 0, 0, 80, 60)
    a.fills = [paint('#e3a436')]
    a.strokes = [stroke('#ffb642', 1)]
    a.radii = [8, 8, 8, 8]
    const b = node('rectangle', 100, 0, 80, 60)
    b.fills = [paint('#2e7be6')]
    b.strokes = [stroke('#ffb642', 3)]
    b.radii = [8, 8, 8, 8]
    group.children = [a.id, b.id]
    frame.children = [group.id]
    for (const item of [frame, group, a, b]) doc.nodes[item.id] = item
    doc.pages[0].children = [frame.id]

    const editor = track(new Editor(doc))
    editor.select([group.id])
    await act(async () => { root?.render(<LiveInspector editor={editor} />) })

    // 1. Plain non-auto-layout group collapses sizing modes into details.layout-options.
    const layoutSection = mount?.querySelector('[data-property-section="layout"]')
    const layoutDetails = layoutSection?.querySelector('details.layout-options')
    expect(layoutDetails).not.toBeNull()
    expect(layoutDetails?.querySelector('.figma-sizing-modes')).not.toBeNull()

    // 2. Group Fill shows mixed content prompt and '+' replaces children without mutating group.fills.
    const fillSection = mount?.querySelector('[data-property-section="fill"]')
    expect(fillSection?.querySelector('[data-testid="figma-group-mixed-fills"]')?.textContent).toBe('Click + to replace mixed content')
    const addFillBtn = fillSection?.querySelector<HTMLButtonElement>('button[aria-label="Add fill"]')
    expect(addFillBtn, `fill buttons: ${[...(fillSection?.querySelectorAll('button') ?? [])].map(b => b.getAttribute('aria-label')).join(', ')}`).not.toBeNull()
    expect(addFillBtn?.disabled).toBe(false)
    await act(async () => { addFillBtn?.click() })
    expect(editor.lastChangeOutcome, `msg=${editor.state.message} groupFills=${editor.state.doc.nodes[group.id].fills.length}`).toBe('committed')
    expect(editor.state.doc.nodes[group.id].fills).toHaveLength(0)
    expect(editor.state.doc.nodes[a.id].fills[0].color).toBe(editor.state.doc.nodes[b.id].fills[0].color)
    expect(fillSection?.querySelector('[data-paint-row]')).not.toBeNull()

    // 3. Group Stroke aggregates shared #FFB642 with Mixed weight and batch-edits children.
    const strokeSection = mount?.querySelector('[data-property-section="stroke"]')
    const strokeRow = strokeSection?.querySelector('[data-paint-row][data-paint-field="strokes"]')
    expect(strokeRow).not.toBeNull()
    const strokeHex = strokeRow?.querySelector<HTMLInputElement>('input.paint-inline-color')
    expect(strokeHex?.value.toUpperCase()).toBe('FFB642')
    const weightInput = strokeRow?.querySelector<HTMLInputElement>('input[aria-label="Stroke weight"]')
    expect(weightInput?.placeholder).toBe('Mixed')

    // 4. Group Appearance renders Opacity + Corner radius side-by-side and batch-edits child corner radii.
    const appearanceRow = mount?.querySelector('[data-property-section="appearance"] .figma-appearance-row')
    expect(appearanceRow?.querySelector('input[aria-label="Opacity %"]')).not.toBeNull()
    const radiusInput = appearanceRow?.querySelector<HTMLInputElement>('input[aria-label="Corner radius"]')
    expect(radiusInput?.value).toBe('8')
    await act(async () => {
      setInputValue(radiusInput!, '16')
      radiusInput!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    })
    expect(editor.state.doc.nodes[a.id].radii).toEqual([16, 16, 16, 16])
    expect(editor.state.doc.nodes[b.id].radii).toEqual([16, 16, 16, 16])
    expect(editor.state.doc.nodes[group.id].radii).toEqual([0, 0, 0, 0])
  })
})

describe('#8099 CSS .inspector-scroll > section parity & Sketch typography cleanup', () => {
  test('all .inspector-scroll > section/details rules in both workspace stylesheets match inside .sketch-locked-fieldset', async () => {
    for (const file of ['sketch-workspace.css', 'figma-editor-workspace.css']) {
      const rootAst = postcss.parse(readCss(file))
      rootAst.walkRules(rule => {
        if (!rule.selector.includes('.inspector-scroll >')) return
        const selectors = rule.selectors.map(s => s.trim())
        const hasDirectSection = selectors.some(s => /\.inspector-scroll\s*>\s*(section|details)\b/.test(s))
        if (hasDirectSection) {
          const hasFieldsetMatch = selectors.some(s => /\.inspector-scroll\s*>\s*\.sketch-locked-fieldset\s*>\s*(section|details)\b/.test(s))
          expect(hasFieldsetMatch, `${file}: ${rule.selector}`).toBe(true)
        }
      })
    }

    // Mounted DOM check: Sketch position section matches the 2-column pin grid selector inside .sketch-locked-fieldset.
    interfacePreference.set({ locale: 'zh-CN', uiMode: 'sketch' })
    const doc = blank('Sketch Text 8099')
    const frame = node('frame', 0, 0, 320, 240)
    const text = node('text', 20, 20, 120, 32)
    text.text = '指标名称'
    const rect = node('rectangle', 20, 80, 80, 40)
    frame.layout = { ...defaultLayout(), mode: 'horizontal' }
    frame.children = [text.id, rect.id]
    doc.nodes[frame.id] = frame
    doc.nodes[text.id] = text
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [frame.id]

    const editor = track(new Editor(doc))
    editor.select([text.id])
    await act(async () => { root?.render(<LiveInspector editor={editor} />) })

    const positionSection = mount?.querySelector<HTMLElement>('[data-property-section="position"]')
    expect(positionSection?.matches('.inspector-scroll > .sketch-locked-fieldset > section')).toBe(true)

    // Sketch typography removes .sketch-text-input-row textarea and moves data button into typography > h3.
    const typeSection = mount?.querySelector('[data-property-section="typography"]')
    expect(typeSection?.querySelector('.sketch-text-input-row')).toBeNull()
    expect(typeSection?.querySelector('textarea')).toBeNull()
    expect(typeSection?.querySelector('h3 [data-testid="sketch-text-data-button"]')).not.toBeNull()

    // Unified Sketch sizing terminology (固定 / 适应 / 填充) between text and rectangle.
    const collectMenuLabels = async (trigger: HTMLButtonElement) => {
      await act(async () => { trigger.click() })
      const labels = [...document.querySelectorAll<HTMLButtonElement>('.menu-select-menu [role="option"]')].map(el => el.textContent)
      await act(async () => { trigger.click() })
      return labels
    }
    const textWidthTrigger = mount?.querySelector<HTMLButtonElement>('.text-sizing-axes button[aria-label="宽度模式"]')
    expect(textWidthTrigger).not.toBeNull()
    const textLabels = await collectMenuLabels(textWidthTrigger!)
    expect(textLabels).toEqual(['固定', '适应', '填充'])

    await act(async () => { editor.select([rect.id]) })
    const rectWidthTrigger = mount?.querySelector<HTMLButtonElement>('.sketch-sizing-modes button[aria-label="宽度模式"]')
    expect(rectWidthTrigger).not.toBeNull()
    const rectLabels = await collectMenuLabels(rectWidthTrigger!)
    expect(rectLabels.slice(0, 3)).toEqual(['固定', '适应', '填充'])
    expect(rectLabels).not.toContain('已固定')
    expect(rectLabels).not.toContain('填满')
  })
})

describe('#8100 Figma 126 Text Inspector & Typography parity', () => {
  test('Figma text Layout places 3-icon segmented sizing bar above W/H, hides ghost fvar header, and restores 2-col typography', async () => {
    interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
    const doc = blank('Figma Text 8100')
    const text = node('text', 10, 10, 120, 24)
    text.text = '指标名称'
    text.fontSize = 12
    text.sizing = { ...defaultSizing(), width: 'fixed', height: 'fixed' }
    text.textStyle = { ...defaultTextStyle() }
    doc.nodes[text.id] = text
    doc.pages[0].children = [text.id]

    const editor = track(new Editor(doc))
    editor.select([text.id])
    await act(async () => { root?.render(<LiveInspector editor={editor} />) })

    // 1. Segmented 3-button bar precedes .geometry-dimensions in DOM order.
    const layout = mount?.querySelector('[data-property-section="layout"]')
    const segmented = layout?.querySelector<HTMLElement>('[data-testid="figma-text-sizing-segmented"]')
    const dims = layout?.querySelector<HTMLElement>('.geometry-dimensions')
    expect(segmented).not.toBeNull()
    expect(dims).not.toBeNull()
    expect(segmented!.compareDocumentPosition(dims!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(segmented!.querySelectorAll('button[role="radio"]')).toHaveLength(3)

    // Clicking Auto width switches sizing to hug/hug with wrap=false.
    await act(async () => {
      segmented!.querySelector<HTMLButtonElement>('button[data-sizing-mode="width"]')?.click()
    })
    expect(editor.state.doc.nodes[text.id].sizing).toMatchObject({ width: 'hug', height: 'hug' })
    expect(editor.state.doc.nodes[text.id].textStyle?.wrap).toBe(false)

    // 2. Variable font axes and baseline row sit inside details.figma-type-advanced after alignment;
    // switching to a static non-variable font removes [data-testid="fvar-axis-controls"] completely (no ghost header).
    const typeSection = mount?.querySelector('[data-property-section="typography"]')
    const advanced = typeSection?.querySelector('details.figma-type-advanced')
    const alignRow = typeSection?.querySelector('.figma-type-align-row')
    const baselineRow = typeSection?.querySelector('[data-testid="text-baseline-row"]')
    const fvarRow = typeSection?.querySelector('[data-testid="fvar-axis-controls"]')
    expect(advanced).not.toBeNull()
    expect(fvarRow?.closest('details.figma-type-advanced')).toBe(advanced)
    expect(baselineRow?.closest('details.figma-type-advanced')).toBe(advanced)
    expect(alignRow!.compareDocumentPosition(baselineRow!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()

    const staticFontData = readFileSync(resolve(SRC_DIR, '../public/fonts/abeezee/ABeeZee-Regular.ttf')).toString('base64')
    await act(async () => {
      editor.change('添加静态字体', draft => {
        draft.fonts = {
          ...(draft.fonts ?? {}),
          'static-sans': {
            family: 'ABeeZee',
            data: staticFontData,
          },
        }
        draft.nodes[text.id].textStyle = { ...defaultTextStyle(), fontId: 'static-sans' }
      })
    })
    expect(editor.lastChangeOutcome, editor.state.message).toBe('committed')
    expect(mount?.querySelector('[data-property-section="typography"] [data-testid="fvar-axis-controls"]')).toBeNull()

    // 3. Figma CSS pairs weight/size and line-height/letter-spacing in 2-column grids.
    const figmaCss = readCss('figma-editor-workspace.css')
    expect(figmaCss).toMatch(/\.editor-shell\[data-ui-mode="figma"\] \.inspector \.field-grid\.figma-type-weight-size\s*\{\s*grid-template-columns:\s*minmax\(0, 1\.15fr\) minmax\(0, 0\.85fr\);/)
    expect(figmaCss).toMatch(/\.editor-shell\[data-ui-mode="figma"\] \.inspector \.field-grid\.figma-type-metrics\s*\{[^}]*grid-template-columns:\s*repeat\(2, minmax\(0, 1fr\)\);/)
  })
})

describe('#8101 Figma 126 Empty Page Inspector & Frame/Vector solid paint rows', () => {
  test('Figma empty Page inspector keeps compact 1-row Page + Variables + Styles(+) + Export and omits Sketch leaks', async () => {
    interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
    const doc = blank('Figma Empty Page 8101')
    doc.pages[0].background = '#ffffff'
    const editor = track(new Editor(doc))
    editor.select([])

    await act(async () => {
      root?.render(
        <LiveInspector
          editor={editor}
          onOpenPageVariables={() => {}}
          onOpenPageStyles={() => {}}
          onOpenPageExport={() => {}}
          onOpenDocumentColors={() => {}}
        />,
      )
    })

    const sections = [...(mount?.querySelectorAll('[data-property-section]') ?? [])]
      .map(el => el.getAttribute('data-property-section'))
    expect(sections).toEqual(['page', 'variables', 'styles', 'export'])
    expect(mount?.querySelector('[data-property-section="color-profile"]')).toBeNull()
    expect(mount?.querySelector('[data-testid="page-check-designs"]')).toBeNull()
    expect(mount?.querySelector('.figma-page-bg-controls')).toBeNull()
    expect(mount?.querySelector('.page-variables-empty')).toBeNull()
    expect(mount?.querySelector('[data-testid="figma-page-bg-row"]')).not.toBeNull()
    expect(mount?.querySelector('[data-testid="page-show-in-exports"]')).toBeNull()

    // Clicking Page options toggle reveals Show in exports on demand.
    await act(async () => {
      mount?.querySelector<HTMLButtonElement>('[data-testid="page-bg-options-toggle"]')?.click()
    })
    expect(mount?.querySelector('[data-testid="page-show-in-exports"]')).not.toBeNull()
  })

  test('Figma Frame and Vector inspectors use compact preset trigger, on-demand smoothing, 1-row solid fill, 2-row stroke, and vector corners/fill-rule gating', async () => {
    interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
    const doc = blank('Figma Frame & Vector 8101')
    const frame = node('frame', 0, 0, 320, 240)
    frame.fills = [paint('#0f172a')]
    frame.strokes = [stroke('#2b74ff', 1)]

    const openPolyVector = node('vector', 400, 0, 100, 100)
    openPolyVector.fills = []
    openPolyVector.strokes = [stroke('#2b74ff', 2)]
    openPolyVector.network = pathNetwork('M 0 0 L 100 0 L 100 100 L 0 100 Z')
    openPolyVector.network.fillRule = 'nonzero'
    doc.nodes[frame.id] = frame
    doc.nodes[openPolyVector.id] = openPolyVector
    doc.pages[0].children = [frame.id, openPolyVector.id]

    const editor = track(new Editor(doc))
    editor.select([frame.id])
    await act(async () => { root?.render(<LiveInspector editor={editor} />) })

    // Frame preset button lives in .layout-heading-actions (not layout body).
    const presetBtn = mount?.querySelector('[data-property-section="layout"] .frame-size-preset')
    expect(presetBtn?.closest('.layout-heading-actions')).not.toBeNull()

    // Corner smoothing disclosure is omitted when smoothing === 0 and appears when independent corners toggle on.
    expect(mount?.querySelector('.figma-appearance-more')).toBeNull()
    expect(mount?.querySelector('input[aria-label="圆角平滑 %"]')).toBeNull()
    await act(async () => {
      mount?.querySelector<HTMLButtonElement>('[data-property-section="appearance"] button[aria-label="独立圆角"]')?.click()
    })
    expect(mount?.querySelector('input[aria-label="圆角平滑 %"]')).not.toBeNull()

    // Solid fill & stroke omit details.paint-options and details.figma-stroke-advanced.
    expect(mount?.querySelector('[data-property-section="fill"] details.paint-options')).toBeNull()
    expect(mount?.querySelector('[data-property-section="fill"] [data-testid="paint-options-toggle"]')).not.toBeNull()
    expect(mount?.querySelector('[data-property-section="stroke"] details.paint-options')).toBeNull()
    expect(mount?.querySelector('[data-property-section="stroke"] details.figma-stroke-advanced')).toBeNull()
    expect(mount?.querySelector('[data-property-section="stroke"] [data-testid="figma-stroke-advanced-toggle"]')).not.toBeNull()

    // Vector with fills: [] hides [data-testid="vector-fill-rule"] and exposes Corner radius in Appearance.
    await act(async () => { editor.select([openPolyVector.id]) })
    expect(mount?.querySelector('[data-property-section="fill"] [data-testid="vector-fill-rule"]')).toBeNull()
    const vecRadius = mount?.querySelector<HTMLInputElement>('[data-property-section="appearance"] input[aria-label="圆角"]')
    expect(vecRadius).not.toBeNull()
    expect(vecRadius?.disabled).toBe(false)
    await act(async () => {
      setInputValue(vecRadius!, '10')
      vecRadius!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    })
    expect(validateDocument(structuredClone(editor.state.doc))).toBeTruthy()

    // Negative control: once the vector has a fill, [data-testid="vector-fill-rule"] appears.
    await act(async () => {
      editor.updateProperties([openPolyVector.id], n => { n.fills = [paint('#336699')] })
    })
    expect(mount?.querySelector('[data-property-section="fill"] [data-testid="vector-fill-rule"]')).not.toBeNull()
  })
})
