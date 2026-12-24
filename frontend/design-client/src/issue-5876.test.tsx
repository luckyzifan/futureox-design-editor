// @vitest-environment jsdom
// Focused #5876 contracts: Sketch perceptual/vibrant picker interpolation,
// interpolated stop insertion, angular CSS previews, and multi/shared style
// interpolation exposure/preservation. jsdom DOM/model checks only.
import { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { MultiStylePanel } from './MultiStylePanel'
import { SketchSharedStyleEditor } from './SketchSharedStyleEditor'
import { GradientPaintDialog, gradientPreview, paintSummarySwatch } from './ColorPickerPopover'
import { gradientStopColor, insertGradientStop } from './canvas-material-handles'
import { parsePickerColor } from './color-field'
import { emptySystem } from './design-system'
import { interfacePreference } from './interface-preference'
import { blank, node, paint, type Paint } from './model'
import { PendingEditContext } from './pending-edit-context'
import { presetPreviewCss } from './gradient-presets'
import { generateDevCode } from './dev-codegen'
import { rememberedGradientInterpolation } from './gradient-presets'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | undefined
let host: HTMLDivElement | undefined
let editor: Editor | undefined

afterEach(async () => {
  if (root) await act(async () => root!.unmount())
  root = undefined
  editor?.dispose()
  editor = undefined
  host?.remove()
  host = undefined
  localStorage.clear()
  interfacePreference.reset()
  vi.restoreAllMocks()
  document.body.replaceChildren()
})

async function render(element: React.ReactElement) {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => root!.render(element))
}

function pointerDownAt(element: Element, clientX: number) {
  const event = new MouseEvent('pointerdown', { bubbles: true, cancelable: true, button: 0, clientX })
  Object.defineProperties(event, { isPrimary: { value: true }, pointerId: { value: 1 }, pointerType: { value: 'mouse' } })
  element.dispatchEvent(event)
}

test('#5876 perceptual and vibrant stop sampling interpolates in Oklab/Oklch without breaking P3 or classic hex', () => {
  const stops = [{ offset: 0, color: '#0000ff' }, { offset: 1, color: '#ffff00' }]
  expect(gradientStopColor(stops, 0.5)).toBe('#808080')
  expect(gradientStopColor(stops, 0.5, 'rgb')).toBe('#808080')
  expect(gradientStopColor(stops, 0.5, 'oklab')).toBe('#6cabc7')
  expect(gradientStopColor(stops, 0.5, 'oklch')).toBe('#00cfbd')
  expect(gradientStopColor(stops, 0.5, 'oklch')).not.toBe('#808080')

  const inserted = insertGradientStop(stops, 0.5, 'oklch')!
  expect(inserted.map(stop => stop.offset)).toEqual([0, 0.5, 1])
  expect(inserted[1].color).toBe('#00cfbd')
  expect(insertGradientStop(stops, 0.5, 'oklch', 'srgb')).not.toBeNull()

  const p3 = [
    { offset: 0, color: 'color(display-p3 1 0 0)' },
    { offset: 1, color: 'color(display-p3 0 0 1)' },
  ]
  expect(gradientStopColor(p3, 0.5)).toBe('color(display-p3 0.5 0 0.5)')
  for (const mode of ['oklab', 'oklch'] as const) {
    const mixed = gradientStopColor(p3, 0.5, mode)
    expect(mixed).toMatch(/^color\(display-p3 /)
    expect(mixed).not.toBe('color(display-p3 0.5 0 0.5)')
    expect(parsePickerColor(mixed)?.editable).toBe(true)
  }

  const alpha = [
    { offset: 0, color: 'color(srgb 1 0 0 / 0.2)' },
    { offset: 1, color: 'color(srgb 0 0 1 / 0.8)' },
  ]
  expect(gradientStopColor(alpha, 0.5, 'oklch')).toContain('/ 0.5)')
})

test('#5876 Sketch gradient picker previews and inserts stops in the selected interpolation mode', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  const initial: Paint = {
    ...paint('#0000ff', 'linear'),
    angle: 0,
    colorInterpolation: 'oklch',
    stops: [{ offset: 0, color: '#0000ff' }, { offset: 1, color: '#ffff00' }],
  }
  const doc = blank('Picker 5876')
  const rect = node('rectangle', 0, 0, 120, 80)
  rect.fills = [initial]
  doc.nodes[rect.id] = rect
  doc.pages[0].children = [rect.id]
  editor = new Editor(doc)
  editor.select([rect.id])
  const anchor = document.createElement('button')
  document.body.append(anchor)
  function Harness() {
    const [current, setCurrent] = useState(initial)
    return <PendingEditContext.Provider value={editor!}>
      <GradientPaintDialog trigger={{ current: anchor }} paint={current}
        onChange={setCurrent} onKind={() => {}} onClose={() => {}} />
    </PendingEditContext.Provider>
  }
  await render(<Harness />)

  const bar = document.querySelector<HTMLElement>('[data-testid="popover-gradient-stops"]')!
  expect(bar).not.toBeNull()
  expect(bar.getAttribute('style')).toContain('in oklch')
  expect(bar.getAttribute('style')).toContain('#0000ff 0%')
  vi.spyOn(bar, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, width: 200, height: 18, right: 200, bottom: 18, x: 0, y: 0, toJSON: () => ({}) } as DOMRect)

  const trigger = document.querySelector<HTMLButtonElement>('.property-color-popover [data-testid="gradient-interpolation-select"]')!
  expect(trigger).not.toBeNull()
  expect(trigger.getAttribute('aria-label')).toBe('Gradient interpolation')
  expect(trigger.textContent).toContain('Vibrant')
  await act(async () => trigger.click())
  const menu = document.querySelector<HTMLElement>('[data-testid="gradient-interpolation-menu"]')!
  expect(menu).not.toBeNull()
  const options = [...menu.querySelectorAll<HTMLButtonElement>('[role="option"]')]
  expect(options.map(option => [option.dataset.value, option.textContent])).toEqual([
    ['classic', 'Classic'], ['oklab', 'Perceptual'], ['oklch', 'Vibrant'],
  ])
  expect(options[2].getAttribute('aria-selected')).toBe('true')

  await act(async () => pointerDownAt(bar, 100))
  const rows = [...document.querySelectorAll<HTMLElement>('[data-testid="gradient-stop-row"]')]
  expect(rows).toHaveLength(3)
  expect(rows[1].querySelector<HTMLInputElement>('.popover-gradient-stop-hex')!.value).toBe('00CFBD')

  await act(async () => trigger.click())
  await act(async () => document.querySelector<HTMLButtonElement>('[data-testid="gradient-interpolation-menu"] [role="option"][data-value="oklab"]')!.click())
  expect(document.querySelector<HTMLElement>('.property-color-popover [data-testid="gradient-interpolation-select"]')!.textContent).toContain('Perceptual')
  expect(rememberedGradientInterpolation()).toBe('oklab')
  expect(document.querySelector<HTMLElement>('[data-testid="popover-gradient-stops"]')!.getAttribute('style')).toContain('in oklab')

  await act(async () => document.querySelector<HTMLButtonElement>('.property-color-popover [data-testid="gradient-interpolation-select"]')!.click())
  await act(async () => document.querySelector<HTMLButtonElement>('[data-testid="gradient-interpolation-menu"] [role="option"][data-value="classic"]')!.click())
  expect(document.querySelector<HTMLElement>('.property-color-popover [data-testid="gradient-interpolation-select"]')!.textContent).toContain('Classic')
  expect(document.querySelector<HTMLElement>('[data-testid="popover-gradient-stops"]')!.getAttribute('style')).not.toContain('in ')
})

test('#5876 multi-selection and shared styles expose interpolation and preserve it on linked paints', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
  const doc = blank('Multi 5876')
  doc.schemaVersion = 38
  doc.designSystem = emptySystem()
  const a = node('rectangle', 0, 0, 80, 60)
  const b = node('rectangle', 100, 0, 80, 60)
  a.fills = [{ ...paint('#0000ff', 'linear'), colorInterpolation: 'oklch', stops: [
    { offset: 0, color: '#0000ff' }, { offset: 1, color: '#ffff00' },
  ] }]
  b.fills = [{ ...paint('#0000ff', 'linear'), colorInterpolation: 'oklab', stops: [
    { offset: 0, color: '#0000ff' }, { offset: 1, color: '#ffff00' },
  ] }]
  doc.nodes[a.id] = a
  doc.nodes[b.id] = b
  doc.pages[0].children = [a.id, b.id]
  editor = new Editor(doc)
  editor.select([a.id, b.id])
  await render(<PendingEditContext.Provider value={editor}>
    <MultiStylePanel editor={editor} nodes={[editor.state.doc.nodes[a.id], editor.state.doc.nodes[b.id]]} field="fills" />
  </PendingEditContext.Provider>)
  const multiTrigger = host!.querySelector<HTMLButtonElement>('button[aria-label="填充 1 渐变插值"]')!
  expect(multiTrigger).not.toBeNull()
  expect(multiTrigger.textContent).toContain('混合')
  await act(async () => multiTrigger.click())
  const multiMenu = document.body.querySelector<HTMLElement>('[role="listbox"][aria-label="填充 1 渐变插值"]')!
  expect(multiMenu).not.toBeNull()
  expect([...multiMenu.querySelectorAll<HTMLButtonElement>('[role="option"]')].map(option => option.dataset.value))
    .toEqual(['', 'classic', 'oklab', 'oklch'])
  await act(async () => multiMenu.querySelector<HTMLButtonElement>('[role="option"][data-value="oklch"]')!.click())
  expect(editor.authoredDocument.nodes[a.id].fills[0].colorInterpolation).toBe('oklch')
  expect(editor.authoredDocument.nodes[b.id].fills[0].colorInterpolation).toBe('oklch')
  const swatch = host!.querySelector<HTMLElement>('.paint-swatch')!
  expect(swatch.getAttribute('style')).toContain('in oklch')
  await act(async () => host!.querySelector<HTMLButtonElement>('button[aria-label="填充 1 渐变插值"]')!.click())
  await act(async () => document.body.querySelector<HTMLButtonElement>('[role="listbox"][aria-label="填充 1 渐变插值"] [role="option"][data-value="classic"]')!.click())
  expect(editor.authoredDocument.nodes[a.id].fills[0].colorInterpolation).toBeUndefined()
  expect(editor.authoredDocument.nodes[b.id].fills[0].colorInterpolation).toBeUndefined()

  // Shared layer style editor exposes interpolation and propagates it to linked layers.
  const sharedDoc = blank('Shared 5876')
  sharedDoc.schemaVersion = 38
  sharedDoc.designSystem = emptySystem()
  const sharedPaint: Paint = {
    ...paint('#0000ff', 'linear'), colorInterpolation: 'oklch',
    stops: [{ offset: 0, color: '#0000ff' }, { offset: 1, color: '#ffff00' }],
  }
  const styleId = 'gradient-style'
  sharedDoc.designSystem.styles[styleId] = { kind: 'paint', name: 'Gradient', value: [structuredClone(sharedPaint)] }
  const linked = node('rectangle', 0, 0, 80, 60)
  linked.fills = [structuredClone(sharedPaint)]
  linked.styleRefs = { fills: styleId }
  sharedDoc.nodes[linked.id] = linked
  sharedDoc.pages[0].children = [linked.id]
  editor.dispose()
  editor = new Editor(sharedDoc)
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  await render(<PendingEditContext.Provider value={editor}>
    <SketchSharedStyleEditor doc={editor.authoredDocument} id={styleId} editor={editor} en disabled={false} />
  </PendingEditContext.Provider>)
  const sharedTrigger = host!.querySelector<HTMLButtonElement>('button[aria-label="Gradient interpolation"]')!
  expect(sharedTrigger).not.toBeNull()
  expect(sharedTrigger.textContent).toContain('Vibrant')
  await act(async () => sharedTrigger.click())
  const sharedMenu = document.body.querySelector<HTMLElement>('[role="listbox"][aria-label="Gradient interpolation"]')!
  expect([...sharedMenu.querySelectorAll<HTMLButtonElement>('[role="option"]')].map(option => option.dataset.value))
    .toEqual(['classic', 'oklab', 'oklch'])
  await act(async () => sharedMenu.querySelector<HTMLButtonElement>('[role="option"][data-value="oklab"]')!.click())
  expect(editor.authoredDocument.designSystem!.styles[styleId].value[0]).toMatchObject({ colorInterpolation: 'oklab' })
  expect(editor.authoredDocument.nodes[linked.id].fills[0].colorInterpolation).toBe('oklab')
  expect(editor.authoredDocument.designSystem!.styles[styleId].value[0].stops).toEqual(sharedPaint.stops)
})

test('#5876 gradient preview and preset CSS carry perceptual interpolation, including angular conic gradients', () => {
  const stops = [{ offset: 0, color: '#0000ff' }, { offset: 1, color: '#ffff00' }]
  const angular: Paint = { ...paint('#0000ff', 'angular'), angle: 0, colorInterpolation: 'oklch', stops }
  expect(gradientPreview(angular)).toBe('conic-gradient(from 90deg in oklch,#0000ff 0%,#ffff00 100%)')
  expect(gradientPreview({ ...angular, kind: 'linear', colorInterpolation: 'oklab' })).toContain('linear-gradient(90deg in oklab,')
  expect(paintSummarySwatch(angular, '#0000ff')).toContain('conic-gradient(from 90deg in oklch,')
  expect(presetPreviewCss({ kind: 'angular', angle: 0, stops, colorInterpolation: 'oklch' }))
    .toBe('conic-gradient(from 90deg in oklch,#0000ff 0%,#ffff00 100%)')
  expect(presetPreviewCss({ kind: 'linear', angle: 45, stops, colorInterpolation: 'oklab' })).toContain(' in oklab,')

  const doc = blank('Codegen 5876')
  const rect = node('rectangle', 0, 0, 100, 60)
  rect.fills = [angular]
  doc.nodes[rect.id] = rect
  doc.pages[0].children = [rect.id]
  const jsx = generateDevCode(doc, { pageId: doc.pages[0].id, nodeIds: [rect.id], platform: 'react-tailwind', unit: 'px' })
  expect(jsx).toContain('bg-[conic-gradient(from_90deg_in_oklch,')
})
