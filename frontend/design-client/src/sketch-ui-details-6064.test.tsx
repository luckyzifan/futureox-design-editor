// Mounted UI/DOM + static CSS/source contracts for #6064. No real-GPU claim.
import { readFileSync } from 'node:fs'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Inspector } from './Inspector'
import { ComponentPanel } from './ComponentPanel'
import { Layers } from './Layers'
import { SolidFillColorInput } from './ColorPickerPopover'
import { ColorInput } from './ColorInput'
import { SketchAssetInspector } from './SketchAssetInspector'
import { Editor } from './engine'
import { emptySystem } from './design-system'
import { interfacePreference } from './interface-preference'
import { blank, node, paint, type DesignDocument } from './model'
import { PendingEditContext } from './pending-edit-context'
import { installDom, installTestGlobals } from './test-dom'

const source = (relative: string) => readFileSync(new URL(relative, import.meta.url), 'utf8')
const NATIVE_SELECT_FILES = [
  'SketchInteractionPanel.tsx', 'SketchStyleSections.tsx', 'SketchStackControls.tsx',
  'SketchSharedStyleEditor.tsx', 'SketchLibraryReplacement.tsx', 'MultiStylePanel.tsx',
  'SketchScrollControls.tsx', 'NodeExportPanel.tsx', 'SpatialEffectsPanel.tsx',
  'SketchAssetPicker.tsx', 'SketchAssetInspector.tsx', 'SketchOverlayOptions.tsx',
  'PrototypeWire.tsx', 'SketchInsertionDialog.tsx', 'SketchTemplateBrowser.tsx',
  'SketchSymbolDialog.tsx', 'SketchSmartLayoutDialog.tsx', 'SketchSendControls.tsx',
  'SketchPointControls.tsx', 'SketchMultiEffectFields.tsx', 'MultiSelectionInspector.tsx',
  'GlassEffectPanel.tsx', 'StrokeProfilePanel.tsx', 'VariablePicker.tsx', 'TextStylePanel.tsx',
]

let dom: any
let root: Root
let mount: HTMLDivElement
const editors: Editor[] = []
beforeEach(() => {
  dom = installDom(['window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'HTMLButtonElement',
    'HTMLTextAreaElement', 'HTMLSelectElement', 'HTMLDetailsElement', 'SVGElement', 'Node', 'Element', 'Event',
    'MouseEvent', 'PointerEvent', 'KeyboardEvent', 'FocusEvent', 'CompositionEvent', 'CustomEvent', 'localStorage',
    'getComputedStyle', 'DOMRect'])
  installTestGlobals({ IS_REACT_ACT_ENVIRONMENT: true, ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
    requestAnimationFrame: (frame: FrameRequestCallback) => { frame(0); return 1 }, cancelAnimationFrame: () => {} })
  interfacePreference.reset()
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN', sketchAppearance: 'light' })
  mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
})
afterEach(async () => {
  await act(async () => root.unmount())
  mount.remove()
  editors.splice(0).forEach(editor => editor.dispose())
  interfacePreference.reset()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})
function makeEditor(doc: DesignDocument) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}
const button = (label: string) => [...document.querySelectorAll<HTMLButtonElement>('button')]
  .find(item => item.textContent === label || item.getAttribute('aria-label') === label)

test('#6064 section jump AppSelect is an invisible overlay and topbar/dark chrome CSS is tokenized', () => {
  const css = source('./sketch-workspace.css')
  expect(css).toContain('.sketch-section-jump .app-select')
  expect(css).toContain('.sketch-section-jump > .app-select > .app-select-trigger')
  expect(css).toContain('.sketch-section-jump .app-select-label')
  expect(css).toMatch(/\.sketch-section-jump > \.app-select > \.app-select-trigger[^}]*opacity:\s*0/)
  expect(css).toContain('box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.14)')
  expect(css).not.toContain('border: 1px solid #d7d7d7')
  expect(css).toContain('border: 1px solid var(--workspace-border)')
  expect(css).toContain('.layers-panel .layer-row:not([aria-level="1"])::before')
  expect(css).not.toContain('.layer-row:not([aria-level="1"]):not(.selected)::before')
  expect(css).toContain('repeating-linear-gradient')
  expect(css).toContain('.layers-panel[data-option-active] .layer-row:is(:hover,:focus-within) > .layer-actions > button[data-layer-toggle="lock"]')
})

test('#6064 every listed Sketch core surface has no native select element', () => {
  for (const file of NATIVE_SELECT_FILES) {
    const text = source(`./${file}`)
    expect(text, file).not.toMatch(/<select\b/)
    expect(text, file).not.toContain('</select>')
  }
})

test('#6064 Layers section jump renders the in-app combobox and header layer name appears in the inspector', async () => {
  const doc = blank('Layers details')
  const section = node('section', 0, 0, 320, 240)
  section.name = '封面分区'
  const shape = node('rectangle', 20, 20, 80, 60)
  shape.name = 'Hero Card'
  section.children = [shape.id]
  doc.nodes = { [section.id]: section, [shape.id]: shape }
  doc.pages[0].children = [section.id]
  const editor = makeEditor(doc)
  editor.select([shape.id])
  await act(async () => root.render(<Layers editor={editor} />))
  expect(mount.querySelector('.sketch-section-jump .app-select')).not.toBeNull()
  expect(mount.querySelector('.sketch-section-jump button[aria-label="转到分区…"]')).not.toBeNull()
  await act(async () => root.render(<PendingEditContext.Provider value={editor}><Inspector editor={editor} /></PendingEditContext.Provider>))
  expect(mount.querySelector('[data-testid="inspector-layer-name"]')?.textContent).toBe('Hero Card')
})

test('#6064 Sketch Layers Focus Mode defaults on, breadcrumbs select ancestors, and boolean glyphs are distinct', async () => {
  const doc = blank('Focus and booleans')
  doc.schemaVersion = 4
  const frame = node('frame', 0, 0, 360, 260)
  frame.name = 'Outer Frame'
  const child = node('rectangle', 20, 20, 80, 60)
  child.name = 'Child Shape'
  frame.children = [child.id]
  const operands: ReturnType<typeof node>[] = []
  const ops = (['union', 'subtract', 'intersect', 'exclude'] as const).map(operation => {
    const item = node('vector', 0, 0, 40, 40)
    item.name = operation
    item.booleanOperation = operation
    const operand = node('rectangle', 0, 0, 20, 20)
    item.children = [operand.id]
    operands.push(operand)
    return item
  })
  doc.nodes = Object.fromEntries([frame, child, ...ops, ...operands].map(item => [item.id, item]))
  doc.pages[0].children = [frame.id, ...ops.map(item => item.id)]
  const editor = makeEditor(doc)
  editor.select([child.id])
  await act(async () => root.render(<Layers editor={editor} showPages={false} />))
  const focus = mount.querySelector<HTMLButtonElement>('.sketch-focus-list')!
  expect(focus.getAttribute('aria-pressed')).toBe('true')
  const breadcrumb = mount.querySelector<HTMLElement>('[data-testid="sketch-layer-breadcrumb"]')!
  const ancestor = breadcrumb.querySelector<HTMLButtonElement>(`button[data-layer-path-id="${frame.id}"]`)!
  expect(ancestor.tagName).toBe('BUTTON')
  await act(async () => ancestor.click())
  expect(editor.state.selection).toEqual([frame.id])
  await act(async () => editor.select([ops[0].id, ops[1].id, ops[2].id, ops[3].id]))
  // Select each boolean layer alone to read the rendered glyph without virtual-window ambiguity.
  for (const operation of ['union', 'subtract', 'intersect', 'exclude'] as const) {
    const item = ops.find(entry => entry.booleanOperation === operation)!
    await act(async () => editor.select([item.id]))
    const icon = mount.querySelector(`[data-testid="layer-${item.id}"] [data-layer-icon-kind="boolean"]`)!
    expect(icon.getAttribute('data-layer-boolean')).toBe(operation)
  }
  await act(async () => editor.select([ops[1].id]))
  expect(mount.querySelector(`[data-testid="layer-${ops[1].id}"] [data-sketch-glyph="subtract"]`)).not.toBeNull()
  expect(mount.querySelector(`[data-testid="layer-${ops[1].id}"] .draw-layer-thumbnail`)?.getAttribute('title')).toContain('减去')
})

test('#6064 Sketch inspector hides dead design-check and Figma-only arc, 3D, repeat, HTML and encoding controls', async () => {
  const doc = blank('Sketch leaks')
  const section = node('section', 0, 0, 300, 200)
  section.name = 'Section'
  const ellipse = node('ellipse', 20, 20, 80, 60)
  ellipse.name = 'Ellipse'
  const frame = node('frame', 0, 0, 300, 200)
  frame.name = 'Frame'
  frame.spatial = undefined
  frame.component = { variants: {}, properties: {} }
  doc.nodes = { [section.id]: section, [ellipse.id]: ellipse, [frame.id]: frame }
  doc.pages[0].children = [section.id, ellipse.id, frame.id]
  const editor = makeEditor(doc)
  const renderInspector = async (id: string) => {
    await act(async () => editor.select([id]))
    await act(async () => root.render(<PendingEditContext.Provider value={editor}><Inspector editor={editor} /></PendingEditContext.Provider>))
  }
  await renderInspector(section.id)
  expect(button('检查设计')).toBeUndefined()
  expect(mount.textContent).not.toContain('检查设计')
  expect(mount.querySelector('[data-property-section="spatial-effects"]')).toBeNull()
  expect(mount.textContent).not.toContain('变换效果')
  expect(mount.textContent).not.toContain('重复变换')
  expect(mount.textContent).not.toContain('复制为 HTML')
  expect(mount.textContent).not.toContain('导出 HTML 包')
  await renderInspector(ellipse.id)
  expect(mount.querySelector('input[aria-label="圆弧起始 °"]')).toBeNull()
  expect(mount.querySelector('input[aria-label="圆环内径 %"]')).toBeNull()
  await renderInspector(frame.id)
  expect(mount.querySelector('input[aria-label="图层导出输出编码"]')).toBeNull()
  expect(mount.querySelector('[data-property-section="spatial-effects"]')).toBeNull()
  expect(mount.textContent).not.toContain('复制为 HTML')
  expect(mount.querySelector('.component-html-handoff')).toBeNull()
  await act(async () => root.render(<PendingEditContext.Provider value={editor}><ComponentPanel editor={editor} node={editor.state.doc.nodes[frame.id]} ids={[frame.id]} /></PendingEditContext.Provider>))
  expect(mount.querySelector('.component-html-handoff')).toBeNull()
  expect(mount.textContent).not.toContain('复制为 HTML')
})

test('#6064 Sketch color picker omits Figma fill kinds, exposes labeled variables tab and Option-click opens it', async () => {
  const doc = blank('Picker details')
  doc.schemaVersion = 6
  const system = doc.designSystem = emptySystem()
  system.collections.theme = { name: 'Theme', defaultMode: 'Light', modes: ['Light'] }
  system.variables.brand = { name: 'Brand/Accent', kind: 'color', collection: 'theme', values: { Light: '#123456' } }
  const shape = node('rectangle', 0, 0, 80, 60)
  shape.fills[0].color = '#123456'
  doc.nodes[shape.id] = shape
  doc.pages[0].children = [shape.id]
  const editor = makeEditor(doc)
  editor.select([shape.id])
  const target = { kind: 'solid-fill' as const, nodeId: shape.id, fillId: shape.fills[0].id, fillIndex: 0 }
  await act(async () => root.render(<PendingEditContext.Provider value={editor}>
    <SolidFillColorInput target={target} value="#123456" label="颜色" kind="solid" onKind={() => {}} />
  </PendingEditContext.Provider>))
  await act(async () => button('颜色')!.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, altKey: true })))
  const dialog = document.querySelector<HTMLElement>('.property-color-popover')!
  expect(dialog).not.toBeNull()
  expect(dialog.querySelector('.property-color-tabs button[aria-selected="true"]')?.textContent).toBe('颜色变量')
  expect(dialog.textContent).not.toContain('资料库')
  const variables = dialog.querySelector<HTMLElement>('[data-testid="color-variables-panel"]')!
  expect(variables.querySelector('input[aria-label="搜索颜色变量"]')).not.toBeNull()
  expect(variables.textContent).toContain('Brand/Accent')
  expect(variables.textContent).toContain('Theme')
  expect(variables.querySelector('button[aria-label="复制颜色"]')).not.toBeNull()
  expect(variables.querySelector('button[aria-label="列表视图"]')).not.toBeNull()
  expect(variables.querySelector('button[aria-label="网格视图"]')).not.toBeNull()
  expect(variables.querySelector('button[aria-label="颜色变量 Brand/Accent"]')).not.toBeNull()
  await act(async () => dialog.querySelector<HTMLButtonElement>('.property-color-tabs button')!.click())
  const kinds = [...dialog.querySelectorAll<HTMLButtonElement>('.property-color-kinds button')].map(item => item.getAttribute('aria-label'))
  expect(kinds).toEqual(['纯色', '渐变', '图片'])
  expect(dialog.querySelector('.property-color-kinds')!.compareDocumentPosition(dialog.querySelector('.property-color-tabs')!) & dom.window.Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  expect(dialog.textContent).not.toContain('菱形渐变')
  expect(dialog.textContent).not.toContain('网格渐变')
  expect(dialog.textContent).not.toContain('图案')
  expect(dialog.textContent).not.toContain('视频')
  expect(dialog.querySelector('button[aria-label="新建本地颜色变量"]')).not.toBeNull()
})

test('#6064 page background picker never compares a background with itself or draws a boundary', async () => {
  const doc = blank('Page background')
  const editor = makeEditor(doc)
  await act(async () => root.render(<PendingEditContext.Provider value={editor}>
    <ColorInput label="页面背景" value="#f5f5f5" editableHex onChange={() => {}} />
  </PendingEditContext.Provider>))
  await act(async () => mount.querySelector<HTMLButtonElement>('.color-swatch-trigger')!.click())
  const dialog = document.querySelector<HTMLElement>('.property-color-popover')!
  expect(dialog).not.toBeNull()
  expect(dialog.querySelector('.property-color-contrast')).toBeNull()
  expect(dialog.querySelector('.property-color-contrast-line')).toBeNull()
  expect(dialog.textContent).not.toContain('对比度 1.00')
})

test('#6064 / #8173 empty asset inspector preserves structured disabled fields with No selection placeholder and Background select', async () => {
  const doc = blank('Assets empty')
  const editor = makeEditor(doc)
  await act(async () => root.render(<SketchAssetInspector items={[]} doc={doc} editor={editor} en={false}
    title="组件" nameRef={{ current: null }} rename={() => true} describe={() => true} editable={false} finish={() => {}} />))
  expect(mount.querySelector('.asset-inspector-empty')).toBeNull()
  const emptyName = mount.querySelector<HTMLInputElement>('input[aria-label="资源名称"]')!
  const emptyKeywords = mount.querySelector<HTMLTextAreaElement>('textarea[aria-label="资源关键词"]')!
  expect(emptyName).not.toBeNull()
  expect(emptyKeywords).not.toBeNull()
  expect(emptyName.disabled).toBe(true)
  expect(emptyKeywords.disabled).toBe(true)
  expect(emptyName.placeholder).toBe('无选择')
  expect(emptyKeywords.placeholder).toBe('无选择')
  expect(mount.querySelector<HTMLButtonElement>('[data-testid="asset-preview-backdrop"]')?.textContent).toContain('应用外观')
  const asset = { id: 'component-1', name: 'Badge' }
  await act(async () => root.render(<SketchAssetInspector items={[asset]} doc={doc} editor={editor} en={false}
    title="组件" nameRef={{ current: null }} rename={() => true} describe={() => true} editable finish={() => {}} />))
  expect(mount.textContent).toContain('资源名称')
  expect(mount.textContent).toContain('资源关键词')
  expect(mount.querySelector<HTMLInputElement>('input[aria-label="资源名称"]')!.disabled).toBe(false)
  expect(mount.querySelector<HTMLTextAreaElement>('textarea[aria-label="资源关键词"]')!.disabled).toBe(false)
})
