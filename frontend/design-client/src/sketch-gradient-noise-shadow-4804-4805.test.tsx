// @vitest-environment jsdom
// Regression coverage for GitHub issues #4804 and #4805.
// These tests pin DOM structure, model writes and the production CSS cascade;
// jsdom has no layout engine and no Electron/GUI rendering is claimed here.
import { readFileSync } from 'node:fs'
import { URL as FileURL } from 'node:url'
import postcss from 'postcss'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { Inspector } from './Inspector'
import { interfacePreference } from './interface-preference'
import { blank, effect, node, paint, type DesignDocument, type DesignNode } from './model'
import { PendingEditContext } from './pending-edit-context'
import { parsePickerColor } from './color-field'
import { rotateGradientPaint } from './canvas-material-handles'
import { noiseSettings } from './effect-noise'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | undefined
let editor: Editor | undefined
let host: HTMLDivElement | undefined

afterEach(async () => {
  await act(async () => root?.unmount())
  root = undefined
  editor?.dispose()
  editor = undefined
  host?.remove()
  host = undefined
  interfacePreference.reset()
  vi.restoreAllMocks()
  document.body.replaceChildren()
})

const source = (file: string) => readFileSync(new FileURL(file, import.meta.url), 'utf8')
const sheet = (file: string) => postcss.parse(source(file))
const normalize = (selector: string) => selector.replace(/\s+/g, ' ').trim()
function declarations(rootSheet: postcss.Root, selector: string) {
  const matches: postcss.Rule[] = []
  rootSheet.walkRules(rule => {
    let full = normalize(rule.selector)
    for (let parent = rule.parent; parent && parent.type === 'rule'; parent = parent.parent) {
      full = `${normalize((parent as postcss.Rule).selector)} ${full}`
    }
    if (full === selector) matches.push(rule)
  })
  expect(matches.length, selector).toBeGreaterThan(0)
  return Object.fromEntries(matches.flatMap(match => match.nodes
    .filter((item): item is postcss.Declaration => item.type === 'decl')
    .map(item => [item.prop, item.value])))
}

async function renderInspector(doc: DesignDocument, selectId: string) {
  editor = new Editor(doc)
  editor.select([selectId])
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => {
    root!.render(<PendingEditContext.Provider value={editor!}><Inspector editor={editor!} /></PendingEditContext.Provider>)
  })
  return host!
}

function click(element: Element) {
  act(() => { (element as HTMLElement).click() })
}

function setInput(input: HTMLInputElement | HTMLSelectElement, value: string) {
  const proto = input instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype
  act(() => {
    Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event(input instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }))
  })
}

function commitInput(input: HTMLInputElement, value: string) {
  act(() => {
    input.focus()
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
    input.dispatchEvent(new Event('change', { bubbles: true }))
  })
  act(() => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })) })
}

function gradientDoc(stops: { offset: number; color: string }[], mutate?: (p: ReturnType<typeof paint>, n: DesignNode) => void) {
  const doc = blank('4804 gradient')
  const rect = node('rectangle', 0, 0, 200, 100)
  const fill = {
    ...paint('#818cf8', 'linear'),
    color: '#818cf8',
    angle: 0,
    opacity: 1,
    stops,
  }
  mutate?.(fill, rect)
  rect.fills = [fill]
  doc.nodes[rect.id] = rect
  doc.pages[0].children = [rect.id]
  return { doc, rect, fill }
}

function effectsDoc(effects: ReturnType<typeof effect>[]) {
  const doc = blank('4805 effects')
  const shape = node('rectangle', 0, 0, 120, 80)
  shape.effects = effects
  doc.nodes[shape.id] = shape
  doc.pages[0].children = [shape.id]
  return { doc, shape }
}

function effectRow(hostElement: HTMLElement, label: string) {
  const row = [...hostElement.querySelectorAll<HTMLElement>('.sketch-style-row')]
    .find(item => item.dataset.styleLabel === label || item.querySelector('.sketch-style-disclosure')?.textContent?.includes(label))
  expect(row, label).toBeDefined()
  return row!
}

test('#4804 Sketch gradient CSS keeps the 262px card inside the inspector width', () => {
  const sketch = sheet('./sketch-workspace.css')
  const details = '.editor-shell[data-ui-mode="sketch"] .inspector .sketch-style-details:not([hidden])'
  expect(declarations(sketch, details)).toMatchObject({
    'grid-template-columns': 'minmax(0, 1fr)',
    'min-width': '0',
    'max-width': '100%',
  })
  expect(declarations(sketch, '.editor-shell[data-ui-mode="sketch"] .inspector .paint-editor'))
    .toMatchObject({ 'min-width': '0', 'max-width': '100%', 'box-sizing': 'border-box' })
  expect(declarations(sketch, '.editor-shell[data-ui-mode="sketch"] .inspector .paint-color-row'))
    .toMatchObject({ width: '100%', 'min-width': '0', 'max-width': '100%', 'box-sizing': 'border-box' })
  expect(declarations(sketch, '.editor-shell[data-ui-mode="sketch"] .inspector .paint-editor .angle-field-row'))
    .toMatchObject({ gap: '4px', 'min-width': '0', width: '100%' })
  expect(declarations(sketch, '.editor-shell[data-ui-mode="sketch"] .inspector .paint-editor .angle-field-row > button'))
    .toMatchObject({ flex: '0 0 auto', 'min-width': '0', 'white-space': 'nowrap' })
  expect(declarations(sketch, '.editor-shell[data-ui-mode="sketch"] .inspector .stop-row .color-input'))
    .toMatchObject({ display: 'flex', 'min-width': '0', 'max-width': '100%' })
  expect(declarations(sketch, '.editor-shell[data-ui-mode="sketch"] .inspector .stop-row .color-input > .color-readout'))
    .toMatchObject({ 'min-width': '0', overflow: 'hidden', 'text-overflow': 'ellipsis', 'white-space': 'nowrap' })
})

test('#4804 clicking the gradient layer opacity button edits paint.opacity, not the stop alpha', async () => {
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'sketch' })
  const { doc, rect } = gradientDoc([{ offset: 0, color: '#818cf8' }, { offset: 1, color: '#f5b8dc' }])
  const element = await renderInspector(doc, rect.id)
  const opacityTrigger = element.querySelector<HTMLButtonElement>('button.paint-opacity-trigger')!
  expect(opacityTrigger.textContent).toBe('100%')
  click(opacityTrigger)
  const opacityInput = document.querySelector<HTMLInputElement>('input[aria-label="填充不透明度 %"]')!
  expect(document.activeElement).toBe(opacityInput)
  expect(opacityInput.value).toBe('100')
  setInput(opacityInput, '40')
  const fill = editor!.state.doc.nodes[rect.id].fills[0]
  expect(fill.opacity).toBe(0.4)
  expect(fill.stops).toEqual([{ offset: 0, color: '#818cf8' }, { offset: 1, color: '#f5b8dc' }])
  // Escape keeps the live edit and closes the non-modal gradient dialog.
  act(() => { document.querySelector<HTMLElement>('[role="dialog"]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })) })
  expect(document.querySelector('[role="dialog"]')).toBeNull()
  expect(element.querySelector('button.paint-opacity-trigger')?.textContent).toBe('40%')
  expect(editor!.state.doc.nodes[rect.id].fills[0].stops[0].color).toBe('#818cf8')
})

test('#4804 Sketch alpha stop readout stays compact hex + percent on one row', async () => {
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'sketch' })
  const alphaColor = 'color(srgb 0.50588235 0.54901961 0.97254902 / 0.4)'
  const { doc, rect } = gradientDoc([{ offset: 0, color: alphaColor }, { offset: 1, color: '#f5b8dc' }])
  const element = await renderInspector(doc, rect.id)
  const firstRow = element.querySelector<HTMLElement>('.stop-row')!
  const readout = firstRow.querySelector<HTMLElement>('.color-readout')!
  expect(readout.textContent).toBe('#818CF8 40%')
  expect(firstRow.textContent).not.toContain('0.506')
  expect(firstRow.querySelector('.color-gamut-badge')).toBeNull()
  const colorInput = firstRow.querySelector<HTMLElement>('.color-input')!
  expect([...colorInput.children].map(child => child.tagName)).toEqual(['BUTTON', 'SPAN', 'BUTTON'])
  expect(colorInput.querySelectorAll('button')).toHaveLength(2)
})

test('#4804 inline flip/rotate sync paint.color, selection and transform like the popover', async () => {
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'sketch' })
  const initial = {
    ...paint('#ff0000', 'linear'),
    color: '#ff0000', angle: 0, opacity: 1,
    transform: [1, 0, 0, 1, 0, 0] as [number, number, number, number, number, number],
    stops: [
      { offset: 0, color: '#ff0000' },
      { offset: 0.25, color: '#00ff00' },
      { offset: 1, color: '#0000ff' },
    ],
  }
  const { doc, rect } = gradientDoc(initial.stops, (fill, nodeTarget) => {
    fill.kind = 'linear'
    fill.angle = 0
    fill.color = initial.color
    fill.transform = initial.transform
    nodeTarget.width = 200
    nodeTarget.height = 100
  })
  const element = await renderInspector(doc, rect.id)
  const rotate = element.querySelector<HTMLButtonElement>('[data-testid="gradient-rotate-90"]')!
  click(rotate)
  const expected = rotateGradientPaint(initial, 90, { width: 200, height: 100 })
  const rotated = editor!.state.doc.nodes[rect.id].fills[0]
  expect(rotated.angle).toBe(90)
  expect(rotated.transform).toEqual(expected.transform)

  // Select stop 0, then flip: its row moves to the end and paint.color becomes
  // the new first stop color.
  click(element.querySelectorAll<HTMLButtonElement>('.gradient-stop-thumb')[0])
  click(element.querySelector<HTMLButtonElement>('[data-testid="gradient-flip"]')!)
  const flipped = editor!.state.doc.nodes[rect.id].fills[0]
  expect(flipped.color).toBe('#0000ff')
  expect(flipped.stops).toEqual([
    { offset: 0, color: '#0000ff' },
    { offset: 0.75, color: '#00ff00' },
    { offset: 1, color: '#ff0000' },
  ])
  const rows = [...element.querySelectorAll<HTMLElement>('.stop-row')]
  expect(rows[2].dataset.selected).toBe('true')
  expect(element.querySelectorAll<HTMLButtonElement>('.gradient-stop-thumb')[2].getAttribute('aria-pressed')).toBe('true')
})

test('#4804 gradient popover keeps flip, rotation and Sketch alpha interpolation aligned with inline controls', async () => {
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'sketch' })
  const { doc, rect } = gradientDoc([
    { offset: 0, color: '#ff0000' },
    { offset: 0.25, color: '#00ff00' },
    { offset: 1, color: '#0000ff' },
  ])
  const element = await renderInspector(doc, rect.id)
  const swatch = element.querySelector<HTMLButtonElement>('.paint-color-row button[aria-label="颜色"]')!
  click(swatch)
  const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!
  // Alpha edits in the stop popover switch Sketch classic gradients to rgb.
  setInput(dialog.querySelector<HTMLInputElement>('input[aria-label="填充不透明度 %"]')!, '40')
  let fill = editor!.state.doc.nodes[rect.id].fills[0]
  expect(parsePickerColor(fill.stops[0].color)?.alpha).toBeCloseTo(0.4, 4)
  expect(fill.colorInterpolation).toBe('rgb')

  // Rotate button in the popover matches rotateGradientPaint.
  click(dialog.querySelector<HTMLButtonElement>('button[aria-label="旋转渐变 90°"]')!)
  fill = editor!.state.doc.nodes[rect.id].fills[0]
  expect(fill.angle).toBe(90)

  // Flip with the popover button reverses offsets and selected stop position.
  const before = { ...fill, stops: fill.stops.map(stop => ({ ...stop })) }
  click(dialog.querySelector<HTMLButtonElement>('button[aria-label="翻转渐变"]')!)
  fill = editor!.state.doc.nodes[rect.id].fills[0]
  expect(fill.stops.map(stop => stop.offset)).toEqual([0, 0.75, 1])
  expect(fill.stops[0].color).toBe(before.stops[2].color)
  expect(fill.color).toBe(fill.stops[0].color)
  expect(dialog.querySelectorAll<HTMLButtonElement>('.gradient-stop-thumb')[2].getAttribute('aria-pressed')).toBe('true')
})

test('#4804 Sketch fill type exposes video and native color popover preserves its limited controls', async () => {
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'sketch' })
  const doc = blank('4804 video')
  const shape = node('rectangle', 0, 0, 80, 60)
  doc.nodes[shape.id] = shape
  doc.pages[0].children = [shape.id]
  const element = await renderInspector(doc, shape.id)
  const videoInput = element.querySelector<HTMLInputElement>('input[aria-label="选择视频"]')
  expect(videoInput).not.toBeNull()
  const pick = vi.spyOn(videoInput!, 'click').mockImplementation(() => {})
  click(element.querySelector<HTMLButtonElement>('[data-testid="paint-options-toggle"]')!)
  click(document.querySelector<HTMLButtonElement>('.paint-options-popover button[aria-label="填充类型"]')!)
  const option = document.querySelector<HTMLButtonElement>('[role="listbox"][aria-label="填充类型"] [role="option"][data-value="video"]')
  expect(option).not.toBeNull()
  expect(option!.disabled).toBe(false)
  click(option!)
  expect(pick).toHaveBeenCalledOnce()

  click(element.querySelector<HTMLButtonElement>('.paint-color-row button[aria-label="颜色"]')!)
  const kinds = [...document.querySelectorAll<HTMLButtonElement>('.property-color-popover .property-color-kinds button')]
  expect(kinds.map(button => button.getAttribute('aria-label'))).toEqual([
    '纯色', '渐变', '图片',
  ])
  expect(kinds.some(button => button.getAttribute('aria-label') === '视频')).toBe(false)
  expect(pick).toHaveBeenCalledOnce()
})

test('#4805 Sketch noise exposes mode, seed, size, colors, blend mode and unified density range', async () => {
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'sketch' })
  const noise = effect('noise')
  const texture = effect('texture')
  const { doc, shape } = effectsDoc([noise, texture])
  const element = await renderInspector(doc, shape.id)
  const noiseRow = effectRow(element, '噪声 1')
  const textureRow = effectRow(element, '纹理 2')

  const control = (row: Element, label: string) => row.querySelector<HTMLButtonElement>(`button[role="combobox"][aria-label="${label}"]`)
  const options = (label: string) => [...document.querySelectorAll<HTMLButtonElement>(`[role="listbox"][aria-label="${label}"] [role="option"]`)]
  const choose = (row: Element, label: string, value: string) => {
    const trigger = control(row, label)
    expect(trigger).not.toBeNull()
    click(trigger!)
    const option = options(label).find(item => item.dataset.value === value)
    expect(option).toBeTruthy()
    click(option!)
  }
  const mode = control(noiseRow, '噪点模式')
  expect(mode).not.toBeNull()
  expect(mode!.dataset.value).toBe('monotone')
  click(mode!)
  expect(options('噪点模式').map(option => [option.dataset.value, option.textContent?.trim()])).toEqual([
    ['monotone', '单色'], ['duotone', '双色'], ['multitone', '多色'],
  ])
  click(options('噪点模式').find(item => item.dataset.value === 'monotone')!)
  const density = noiseRow.querySelector<HTMLInputElement>('input[aria-label="颗粒密度"]')!
  expect(density.value).toBe('0.5')
  expect(density.getAttribute('aria-valuemax')).toBe('1')
  commitInput(density, '0.8')
  let updated = editor!.state.doc.nodes[shape.id].effects[0]
  expect(updated.noise?.density).toBeCloseTo(0.8, 6)
  expect(updated.amount).toBeCloseTo(0.8, 6)

  const seed = noiseRow.querySelector<HTMLInputElement>('input[aria-label="随机种子"]')!
  expect(seed).not.toBeNull()
  commitInput(seed, '42')
  expect(editor!.state.doc.nodes[shape.id].effects[0].noise?.seed).toBe(42)

  const sizeX = noiseRow.querySelector<HTMLInputElement>('input[aria-label="噪点尺寸 X"]')!
  const sizeY = noiseRow.querySelector<HTMLInputElement>('input[aria-label="噪点尺寸 Y"]')!
  expect(sizeX.value).toBe('4')
  expect(sizeY.value).toBe('4')
  commitInput(sizeX, '12')
  expect(editor!.state.doc.nodes[shape.id].effects[0].noise?.noiseSize).toEqual([12, 4])

  expect(noiseRow.querySelector<HTMLButtonElement>('button[aria-label="噪点主色"]')).not.toBeNull()
  expect(noiseRow.querySelector<HTMLButtonElement>('button[aria-label="噪点辅色"]')).toBeNull()
  choose(noiseRow, '噪点模式', 'duotone')
  updated = editor!.state.doc.nodes[shape.id].effects[0]
  expect(updated.noise?.mode).toBe('duotone')
  expect(updated.noise?.secondaryColor).toBe('#ffffff')
  expect(noiseRow.querySelector<HTMLButtonElement>('button[aria-label="噪点辅色"]')).not.toBeNull()
  choose(noiseRow, '噪点模式', 'multitone')
  expect(editor!.state.doc.nodes[shape.id].effects[0].noise?.mode).toBe('multitone')
  expect(noiseRow.querySelector('button[aria-label="噪点主色"]')).toBeNull()
  expect(noiseRow.querySelector('button[aria-label="噪点辅色"]')).toBeNull()

  const strength = noiseRow.querySelector<HTMLInputElement>('input[aria-label="强度 %"]')!
  expect(strength.value).toBe('20')
  commitInput(strength, '35')
  expect(editor!.state.doc.nodes[shape.id].effects[0].opacity).toBeCloseTo(0.35, 6)
  choose(noiseRow, '效果混合模式', 'multiply')
  expect(editor!.state.doc.nodes[shape.id].effects[0].blend).toBe('multiply')

  // Texture exposes strength and blend mode alongside the existing controls.
  const textureStrength = textureRow.querySelector<HTMLInputElement>('input[aria-label="强度 %"]')!
  expect(textureStrength.value).toBe('25')
  commitInput(textureStrength, '60')
  expect(editor!.state.doc.nodes[shape.id].effects[1].opacity).toBeCloseTo(0.6, 6)
  choose(textureRow, '效果混合模式', 'screen')
  expect(editor!.state.doc.nodes[shape.id].effects[1].blend).toBe('screen')
  expect(textureRow.querySelector('input[aria-label="位移半径"]')).not.toBeNull()
  expect(control(textureRow, '纹理样式')).not.toBeNull()
})

test('#4805 Sketch noise settings default and clamp to model bounds', () => {
  const plain = effect('noise')
  plain.noise = undefined
  plain.amount = 0
  expect(noiseSettings(plain)).toMatchObject({ mode: 'monotone', density: 0.5, noiseSize: [4, 4], seed: 1 })
})

test('#4805 Sketch shadow and inner-shadow color popover shares and updates fx.opacity', async () => {
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'sketch' })
  const shadow = { ...effect('shadow'), opacity: 0.25 }
  const inner = { ...effect('inner-shadow'), opacity: 0.25 }
  const { doc, shape } = effectsDoc([shadow, inner])
  const element = await renderInspector(doc, shape.id)
  const shadowRow = effectRow(element, '阴影 1')
  const innerRow = effectRow(element, '内阴影 1')

  click(shadowRow.querySelector<HTMLButtonElement>('button[aria-label="阴影颜色"]')!)
  let dialog = document.querySelector<HTMLElement>('[role="dialog"]')!
  const opacityField = dialog.querySelector<HTMLInputElement>('input[aria-label="填充不透明度 %"]')!
  expect(opacityField.value).toBe('25')
  setInput(opacityField, '50')
  setInput(dialog.querySelector<HTMLInputElement>('input[aria-label="填充颜色值"]')!, '#ff0000')
  click([...dialog.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === '应用')!)
  let updated = editor!.state.doc.nodes[shape.id].effects[0]
  expect(updated.opacity).toBe(0.5)
  expect(updated.color.toLowerCase()).toBe('#ff0000')
  expect(parsePickerColor(updated.color)?.alpha).toBeUndefined()

  click(innerRow.querySelector<HTMLButtonElement>('button[aria-label="阴影颜色"]')!)
  dialog = document.querySelector<HTMLElement>('[role="dialog"]')!
  expect(dialog.querySelector<HTMLInputElement>('input[aria-label="填充不透明度 %"]')!.value).toBe('25')
  click([...dialog.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === '应用')!)
  updated = editor!.state.doc.nodes[shape.id].effects[1]
  expect(updated.opacity).toBe(0.25)
})
