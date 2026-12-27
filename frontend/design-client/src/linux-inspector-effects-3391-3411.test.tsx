// @vitest-environment jsdom
// Regression contract for the Linux inspector/effects batch
// (#3391 #3393 #3395 #3396 #3397 #3405 #3407 #3408 #3411).
// These assertions pin rendered DOM structure, the production CSS cascade and
// the Editor/color-session behaviour only. jsdom has no layout engine; this is
// not a pixel measurement and does not replace a Linux Electron GUI run.
import { readFileSync } from 'node:fs'
import { URL as FileURL } from 'node:url'
import postcss from 'postcss'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, test, vi } from 'vitest'
import { DesignTools } from './DesignTools'
import { Editor } from './engine'
import { Inspector } from './Inspector'
import { interfacePreference } from './interface-preference'
import { blank, effect, node, paint } from './model'
import { PendingEditContext } from './pending-edit-context'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const source = (file: string) => readFileSync(new FileURL(file, import.meta.url), 'utf8')
const sheet = (file: string) => postcss.parse(source(file))
const normalize = (selector: string) => selector.replace(/\s+/g, ' ').trim()
function declarations(root: postcss.Root, selector: string) {
  const matches: postcss.Rule[] = []
  root.walkRules(rule => {
    if (normalize(rule.selector) === selector) matches.push(rule)
  })
  expect(matches.length, selector).toBeGreaterThan(0)
  return Object.fromEntries(matches.flatMap(match => match.nodes
    .filter((item): item is postcss.Declaration => item.type === 'decl')
    .map(item => [item.prop, item.value])))
}

let root: Root | undefined
let editor: Editor | undefined
let host: HTMLDivElement | undefined

async function teardown() {
  await act(async () => root?.unmount())
  root = undefined
  editor?.dispose()
  editor = undefined
  host?.remove()
  host = undefined
  interfacePreference.reset()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  document.body.replaceChildren()
}

afterEach(teardown)

function mount() {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  return host
}

async function render(element: React.ReactNode) {
  await act(async () => { root!.render(element) })
}

function click(element: Element) {
  act(() => { (element as HTMLElement).click() })
}

function setInput(input: HTMLInputElement, value: string) {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

function setSelect(select: HTMLSelectElement, value: string) {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(select, value)
    select.dispatchEvent(new Event('change', { bubbles: true }))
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

function renderInspector() {
  return render(<PendingEditContext.Provider value={editor!}><Inspector editor={editor!} /></PendingEditContext.Provider>)
}

function noiseEditor() {
  const doc = blank('3391-3411 noise')
  const shape = node('rectangle', 0, 0, 80, 80)
  const noise = effect('noise')
  noise.noise = { mode: 'monotone', density: 0.5, noiseSize: [4, 4], seed: 1 }
  shape.effects = [noise]
  doc.nodes[shape.id] = shape
  doc.pages[0].children = [shape.id]
  editor = new Editor(doc)
  editor.select([shape.id])
  return shape
}

function textureEditor() {
  const doc = blank('3396 texture')
  const shape = node('rectangle', 0, 0, 80, 80)
  const texture = effect('texture')
  texture.texture = { noise: 'figma', noiseSize: [8, 8], clipToShape: true }
  shape.effects = [texture]
  doc.nodes[shape.id] = shape
  doc.pages[0].children = [shape.id]
  editor = new Editor(doc)
  editor.select([shape.id])
  return shape
}

function solidEditor(color = '#8291A9') {
  const doc = blank('3407-3411 fill')
  const shape = node('rectangle', 10, 20, 80, 60)
  shape.fills = [paint(color)]
  doc.nodes[shape.id] = shape
  doc.pages[0].children = [shape.id]
  editor = new Editor(doc)
  editor.select([shape.id])
  return shape
}

test('#3391 Sketch tint opacity field gets the full inspector row instead of a truncated label', async () => {
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'sketch' })
  const doc = blank('3391 tint')
  const group = node('group', 20, 20, 200, 40)
  group.fills = [paint('#007aff')]
  const child = node('rectangle', 0, 0, 20, 20)
  group.children = [child.id]
  doc.nodes[group.id] = group
  doc.nodes[child.id] = child
  doc.pages[0].children = [group.id]
  editor = new Editor(doc)
  editor.select([group.id])
  const element = mount()
  await render(<Inspector editor={editor} />)
  const grid = element.querySelector<HTMLElement>('[data-property-section="tints"] .sketch-tint-fields')!
  expect(grid).not.toBeNull()
  expect(grid.classList.contains('field-grid')).toBe(true)
  // Color, opacity and blend stack as full-width rows; the opacity label is the
  // complete "Opacity" caption, not a 2-column squeeze.
  expect(grid.children).toHaveLength(3)
  const opacity = grid.querySelector<HTMLInputElement>('input[aria-label="不透明度 %"]')!
  expect(opacity).not.toBeNull()
  const scrub = opacity.closest('.number-field')!.querySelector('.number-scrub')!
  expect(scrub.textContent).toBe('不透明度')
  expect(grid.querySelector('.labeled-select [role="combobox"][aria-label^="色调混合模式"]')).not.toBeNull()
  const sketch = sheet('./sketch-workspace.css')
  expect(declarations(sketch, '.editor-shell[data-ui-mode="sketch"] .inspector .sketch-tint-fields.field-grid'))
    .toMatchObject({ 'grid-template-columns': 'minmax(0, 1fr)' })
})

test('#3393 Figma noise mode shows pure Chinese option labels and keeps English names', async () => {
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
  const shape = noiseEditor()
  const element = mount()
  await renderInspector()
  const mode = element.querySelector<HTMLButtonElement>('button[aria-label="噪点模式"]')!
  expect(mode).not.toBeNull()
  click(mode)
  const options = [...document.querySelectorAll<HTMLButtonElement>('[role="listbox"][aria-label="噪点模式"] [role="option"]')]
    .map(option => [option.dataset.value, option.textContent])
  expect(options).toEqual([
    ['monotone', '单色'],
    ['duotone', '双色'],
    ['multitone', '多色'],
  ])
  for (const [, text] of options) expect(text).not.toMatch(/[A-Za-z()]/)
  click(document.querySelector<HTMLButtonElement>('[role="listbox"][aria-label="噪点模式"] [role="option"][data-value="duotone"]')!)
  expect(editor!.state.doc.nodes[shape.id].effects[0].noise?.mode).toBe('duotone')
  expect(editor!.state.doc.nodes[shape.id].effects[0].noise?.secondaryColor).toBeTruthy()

  await teardown()
  interfacePreference.set({ locale: 'en', uiMode: 'figma' })
  noiseEditor()
  const english = mount()
  await renderInspector()
  const enMode = english.querySelector<HTMLButtonElement>('button[aria-label="Noise type"]')!
  click(enMode)
  expect([...document.querySelectorAll<HTMLButtonElement>('[role="listbox"][aria-label="Noise type"] [role="option"]')]
    .map(option => option.textContent)).toEqual(['Mono', 'Duo', 'Multi'])
})

test('#3395 Figma noise seed label owns its full row and has no overlay control', async () => {
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
  noiseEditor()
  const element = mount()
  await renderInspector()
  const seed = element.querySelector<HTMLInputElement>('.noise-effect-controls input[aria-label="随机种子"]')!
  expect(seed).not.toBeNull()
  const field = seed.closest('.number-field')!
  const scrub = field.querySelector('.number-scrub')!
  expect(scrub.textContent).toBe('随机种子')
  expect(scrub.getAttribute('aria-label')).toBe('拖动调整 随机种子')
  // Only the scrub caption and the value input live in the seed field; there is
  // no icon or button positioned over the first glyph.
  expect([...field.children].map(child => child.className)).toEqual(['number-scrub', ''])
  expect(field.querySelectorAll('button, svg, img').length).toBe(0)
  const grid = field.parentElement!
  expect(grid.classList.contains('field-grid')).toBe(true)
  expect(grid.classList.contains('effect-fields')).toBe(true)

  const figma = sheet('./figma-editor-workspace.css')
  expect(declarations(figma, '.editor-shell[data-ui-mode="figma"] .inspector .effect-fields .number-field > .number-scrub'))
    .toMatchObject({
      flex: 'none',
      'min-width': 'max-content',
      'max-width': 'none',
      overflow: 'visible',
      'text-overflow': 'clip',
      'white-space': 'nowrap',
    })
  const shared = sheet('./styles.css')
  expect(declarations(shared, '.properties-content .effect-fields .number-field'))
    .toMatchObject({ display: 'grid', 'grid-template-columns': 'minmax(0, 1fr) auto' })
  expect(declarations(shared, '.properties-content .effect-fields .number-scrub'))
    .toMatchObject({ 'grid-column': '1 / -1' })
  // The effect-field rule must stay after the 64px `.field-grid` scrub cap so
  // its `max-width: none` wins the cascade at the same specificity.
  const figmaSource = source('./figma-editor-workspace.css')
  expect(figmaSource.indexOf('.editor-shell[data-ui-mode="figma"] .inspector .effect-fields .number-field > .number-scrub'))
    .toBeGreaterThan(figmaSource.indexOf('.editor-shell[data-ui-mode="figma"] .inspector .field-grid .number-field > .number-scrub'))
})

test('#3396 Figma texture controls use the effect field row and stay inside the inspector width', async () => {
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
  const shape = textureEditor()
  const element = mount()
  await renderInspector()
  const style = element.querySelector<HTMLButtonElement>('button[aria-label="纹理样式"]')!
  expect(style).not.toBeNull()
  const styleLabel = style.closest('label')!
  expect(styleLabel.classList.contains('labeled-select')).toBe(true)
  expect(styleLabel.querySelector('span')?.textContent).toBe('纹理样式')
  const x = element.querySelector<HTMLInputElement>('input[aria-label="纹理尺寸 X"]')!
  const y = element.querySelector<HTMLInputElement>('input[aria-label="纹理尺寸 Y"]')!
  expect(x).not.toBeNull()
  expect(y).not.toBeNull()
  for (const input of [x, y]) {
    const grid = input.closest('.field-grid')!
    expect(grid.classList.contains('effect-fields')).toBe(true)
    expect(grid.querySelectorAll('.number-field')).toHaveLength(2)
  }
  const clip = [...element.querySelectorAll<HTMLLabelElement>('label')]
    .find(label => label.textContent?.trim() === '裁剪到形状')!
  expect(clip).toBeDefined()
  expect(clip.classList.contains('check-row')).toBe(true)
  expect(clip.querySelector<HTMLInputElement>('input[type="checkbox"]')!.checked).toBe(true)
  // Editing the values still targets the texture effect.
  commitInput(x, '12')
  expect(editor!.state.doc.nodes[shape.id].effects[0].texture?.noiseSize[0]).toBe(12)
  act(() => { clip.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click() })
  expect(editor!.state.doc.nodes[shape.id].effects[0].texture?.clipToShape).toBe(false)

  const figma = sheet('./figma-editor-workspace.css')
  expect(declarations(figma, '.editor-shell[data-ui-mode="figma"] .inspector .effect-fields .number-field input'))
    .toMatchObject({ 'min-width': '0', width: '100%', 'min-height': '22px' })
  expect(declarations(figma, '.editor-shell[data-ui-mode="figma"] .inspector .labeled-select select'))
    .toMatchObject({ 'min-width': '0', 'max-width': '100%' })
  expect(declarations(sheet('./styles.css'), '.effect-fields .number-field input'))
    .toMatchObject({ 'min-width': '0' })
})

test('#3397 Sketch blur type uses 图层模糊 / Layer blur everywhere the same layer blur appears', async () => {
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'sketch' })
  const doc = blank('3397 blur')
  const shape = node('rectangle', 0, 0, 80, 80)
  shape.effects = [effect('gaussian-blur')]
  doc.nodes[shape.id] = shape
  doc.pages[0].children = [shape.id]
  editor = new Editor(doc)
  editor.select([shape.id])
  const element = mount()
  await renderInspector()
  const blurTrigger = element.querySelector<HTMLButtonElement>('.blur-settings-trigger')!
  expect(blurTrigger).not.toBeNull()
  click(blurTrigger)
  expect(element.querySelector('select[aria-label="模糊类型"]')).toBeNull()
  const type = element.querySelector<HTMLButtonElement>('button[aria-label="模糊类型"]')!
  expect(type).not.toBeNull()
  expect(type.classList.contains('app-select-trigger')).toBe(true)
  expect(type.textContent).toContain('图层模糊')
  click(type)
  const typeMenu = document.querySelector<HTMLElement>('[role="listbox"][aria-label="模糊类型"]')!
  expect(typeMenu).not.toBeNull()
  expect(typeMenu.querySelector('[role="option"][data-value="gaussian-blur"]')?.getAttribute('aria-selected')).toBe('true')
  expect(typeMenu.querySelector('[role="option"][data-value="gaussian-blur"]')?.textContent).toBe('图层模糊')
  click(type)
  expect(element.querySelector('select[aria-label="添加效果"]')).toBeNull()
  const add = element.querySelector<HTMLButtonElement>('button[aria-label="添加效果"]')!
  expect(add).not.toBeNull()
  expect(add.classList.contains('app-select-trigger')).toBe(true)
  click(add)
  const addMenu = document.querySelector<HTMLElement>('[role="listbox"][aria-label="添加效果"]')!
  expect(addMenu).not.toBeNull()
  expect(addMenu.querySelector('[role="option"][data-value="gaussian-blur"]')?.textContent).toBe('图层模糊')
  click(add)
  expect(document.querySelector('[role="listbox"][aria-label="添加效果"]')).toBeNull()
  const row = element.querySelector('.sketch-blur-entry')!
  expect(row.textContent).toContain('图层模糊')
  expect(row.querySelector('.blur-settings-trigger')?.textContent).toContain('图层模糊')

  await teardown()
  interfacePreference.set({ locale: 'en', uiMode: 'sketch' })
  const enDoc = blank('3397 blur en')
  const enShape = node('rectangle', 0, 0, 80, 80)
  enShape.effects = [effect('gaussian-blur')]
  enDoc.nodes[enShape.id] = enShape
  enDoc.pages[0].children = [enShape.id]
  editor = new Editor(enDoc)
  editor.select([enShape.id])
  const english = mount()
  await renderInspector()
  const enBlurTrigger = english.querySelector<HTMLButtonElement>('.blur-settings-trigger')!
  expect(enBlurTrigger).not.toBeNull()
  click(enBlurTrigger)
  expect(english.querySelector('select[aria-label="Blur type"]')).toBeNull()
  const enType = english.querySelector<HTMLButtonElement>('button[aria-label="Blur type"]')!
  expect(enType).not.toBeNull()
  expect(enType.textContent).toContain('Layer blur')
  click(enType)
  const enTypeMenu = document.querySelector<HTMLElement>('[role="listbox"][aria-label="Blur type"]')!
  expect(enTypeMenu.querySelector('[role="option"][data-value="gaussian-blur"]')?.textContent).toBe('Layer blur')
  click(enType)
  expect(english.querySelector('select[aria-label="Add effect"]')).toBeNull()
  const enAdd = english.querySelector<HTMLButtonElement>('button[aria-label="Add effect"]')!
  expect(enAdd).not.toBeNull()
  click(enAdd)
  const enAddMenu = document.querySelector<HTMLElement>('[role="listbox"][aria-label="Add effect"]')!
  expect(enAddMenu.querySelector('[role="option"][data-value="gaussian-blur"]')?.textContent).toBe('Layer blur')
  click(enAdd)
  expect(english.querySelector('.sketch-blur-entry')?.textContent).toContain('Layer blur')
})

test('#3405 Figma OpenType feature row splits label and input into separate grid tracks', async () => {
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
  const doc = blank('3405 opentype')
  const text = node('text', 20, 20, 200, 40)
  text.text = 'Hello OpenType'
  doc.nodes[text.id] = text
  doc.pages[0].children = [text.id]
  editor = new Editor(doc)
  editor.select([text.id])
  const element = mount()
  await renderInspector()
  for (const [name, aria] of [['OpenType 特性', 'OpenType 特性'], ['后备字体', '后备字体']] as const) {
    const label = [...element.querySelectorAll<HTMLLabelElement>('label.text-style-text-field')]
      .find(item => item.querySelector('.text-style-field-label')?.textContent === name)!
    expect(label, name).toBeDefined()
    expect([...label.children].map(child => child.className || child.tagName)).toEqual(['text-style-field-label', 'INPUT'])
    expect(label.querySelector<HTMLInputElement>(`input[aria-label="${aria}"]`)).not.toBeNull()
  }
  const styles = sheet('./styles.css')
  expect(declarations(styles, '.text-style-panel label.text-style-text-field'))
    .toMatchObject({
      display: 'grid',
      'grid-template-columns': 'max-content minmax(0, 1fr)',
      'column-gap': '8px',
      'min-width': '0',
    })
  expect(declarations(styles, '.text-style-panel .text-style-text-field > input'))
    .toMatchObject({ 'min-width': '0', flex: '1 1 auto', width: '100%' })
  expect(declarations(styles, '.text-style-panel .text-style-field-label'))
    .toMatchObject({ flex: '0 0 auto', 'white-space': 'nowrap' })
})

test('#3407/#8118 Figma color popover fill-kind row fits single-row primary kinds and Sketch places top kinds above tabs', async () => {
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
  solidEditor()
  const element = mount()
  await renderInspector()
  const swatch = element.querySelector<HTMLButtonElement>('.paint-color-row button[aria-label="颜色"]')!
  expect(swatch).not.toBeNull()
  click(swatch)
  const popover = document.querySelector<HTMLElement>('.property-color-popover')!
  expect(popover).not.toBeNull()
  const kinds = popover.querySelector<HTMLElement>('.property-color-kinds')!
  expect(kinds).not.toBeNull()
  const buttons = [...kinds.querySelectorAll<HTMLButtonElement>('button')]
  expect(buttons.map(button => button.getAttribute('aria-label'))).toEqual([
    '纯色', '渐变', '图片', '视频', '图案', '对比度检查', '填充混合模式',
  ])
  expect(buttons.every(button => button.querySelector('svg') !== null || button.dataset.testid === 'color-contrast-toggle' || button.dataset.testid === 'color-picker-blend')).toBe(true)
  expect(kinds.querySelector('.property-color-blend-glyph svg')).not.toBeNull()
  const styles = sheet('./styles.css')
  expect(declarations(styles, '.property-color-kinds'))
    .toMatchObject({ display: 'flex', 'flex-wrap': 'nowrap', gap: '2px' })
  expect(declarations(styles, '.property-color-kinds button'))
    .toMatchObject({ width: '24px', 'min-width': '24px', height: '26px' })
  expect(declarations(styles, '.property-color-popover'))
    .toMatchObject({ width: 'min(252px, calc(100vw - 16px))', padding: '10px 8px 12px', 'overflow-x': 'hidden', 'box-sizing': 'border-box' })
  // #8118: 252px popover - 16px horizontal padding - 2px border = 234px
  // content; 7 single-row 24px icons plus gaps easily fit on one row without wrapping.
  expect(7 * 24 + 6 * 2).toBeLessThanOrEqual(252 - 16 - 2)

  await teardown()
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'sketch' })
  solidEditor()
  const sketch = mount()
  await renderInspector()
  const sketchSwatch = sketch.querySelector<HTMLButtonElement>('.paint-color-row button[aria-label="颜色"]')!
  expect(sketchSwatch).not.toBeNull()
  click(sketchSwatch)
  const sketchButtons = [...document.querySelectorAll<HTMLButtonElement>('.property-color-popover .property-color-kinds button')]
  // Sketch exposes [Solid | Gradient | Image] in the top row above tabs (#8118).
  expect(sketchButtons.map(button => button.getAttribute('aria-label'))).toEqual([
    '纯色', '渐变', '图片',
  ])
})

test('#3408 closing the fill color picker without edits does not announce a fill/opacity change', async () => {
  for (const uiMode of ['figma', 'sketch'] as const) {
    interfacePreference.set({ locale: 'zh-CN', uiMode })
    const shape = solidEditor()
    const element = mount()
    await renderInspector()
    const before = editor!.state.message
    const serial = editor!.state.messageSerial
    const open = () => {
      const swatch = element.querySelector<HTMLButtonElement>('.paint-color-row button[aria-label="颜色"]')!
      expect(swatch, uiMode).not.toBeNull()
      click(swatch)
      expect(document.querySelector('.property-color-popover'), uiMode).not.toBeNull()
    }
    open()
    const close = document.querySelector<HTMLButtonElement>('.property-color-popover .property-color-close')!
    expect(close.getAttribute('aria-label')).toBe('关闭颜色编辑')
    click(close)
    expect(document.querySelector('.property-color-popover')).toBeNull()
    expect(editor!.state.version).toBe(0)
    expect(editor!.propertyPreviewActive).toBe(false)
    expect(editor!.state.message).toBe(before)
    expect(editor!.state.message).not.toBe('修改填充颜色和不透明度')
    expect(editor!.state.messageSerial).toBe(serial)

    // A real color edit still commits once and announces the change.
    open()
    const colorField = document.querySelector<HTMLInputElement>('.property-color-popover input[aria-label="填充颜色值"]')!
    expect(colorField, uiMode).not.toBeNull()
    setInput(colorField, '#aabbcc')
    click(document.querySelector<HTMLButtonElement>('.property-color-popover .property-color-close')!)
    expect(document.querySelector('.property-color-popover')).toBeNull()
    expect(editor!.state.version).toBe(1)
    expect(editor!.state.message).toBe('修改填充颜色和不透明度')
    expect(editor!.state.messageSerial).toBeGreaterThan(serial)
    expect(editor!.authoredDocument.nodes[shape.id].fills[0].color.toLowerCase()).toBe('#aabbcc')
    await teardown()
  }
})

test('#3411 fill type uses the app listbox instead of a native select in both layouts', async () => {
  for (const uiMode of ['figma', 'sketch'] as const) {
    interfacePreference.set({ locale: 'zh-CN', uiMode })
    const shape = solidEditor()
    const element = mount()
    await renderInspector()
    const section = element.querySelector('[data-property-section="fill"]')!
    expect(section.querySelector('details.paint-options')).toBeNull()
    const optionsToggle = section.querySelector<HTMLButtonElement>('[data-testid="paint-options-toggle"]')!
    expect(optionsToggle, uiMode).not.toBeNull()
    click(optionsToggle)
    const popover = document.querySelector<HTMLElement>('.paint-options-popover')!
    expect(popover, uiMode).not.toBeNull()
    expect(popover.querySelector('select[aria-label="填充类型"]')).toBeNull()
    const trigger = popover.querySelector<HTMLButtonElement>('button[aria-label="填充类型"]')!
    expect(trigger, uiMode).not.toBeNull()
    expect(trigger.classList.contains('menu-select-trigger')).toBe(true)
    expect(trigger.getAttribute('aria-haspopup')).toBe('listbox')
    expect(trigger.textContent).toContain('纯色')
    click(trigger)
    const menu = document.querySelector<HTMLElement>('[role="listbox"][aria-label="填充类型"]')!
    expect(menu).not.toBeNull()
    const options = [...menu.querySelectorAll<HTMLButtonElement>('[role="option"]')]
    expect(options.map(option => option.dataset.value)).toEqual([
      'solid', 'linear', 'radial', 'angular', 'diamond', 'mesh', 'image', 'pattern',
      'shader', 'video', 'noise-image',
    ])
    expect(options.find(option => option.dataset.value === 'shader')?.textContent).toBe('着色器')
    expect(options.every(option => option.tagName === 'BUTTON')).toBe(true)
    click(options.find(option => option.dataset.value === 'linear')!)
    expect(document.querySelector('[role="listbox"][aria-label="填充类型"]')).toBeNull()
    expect(editor!.state.doc.nodes[shape.id].fills[0].kind).toBe('linear')
    await teardown()
  }
  const styles = sheet('./styles.css')
  expect(declarations(styles, '.menu-select-trigger')).toMatchObject({ 'border-radius': '6px', height: '28px' })
  expect(declarations(styles, '.menu-select-menu')).toMatchObject({ 'border-radius': '8px' })
  expect(declarations(styles, '.menu-select-menu > button')).toMatchObject({ 'border-radius': '5px' })
  expect(declarations(styles, '.menu-select-menu > button:hover:not(:disabled), .menu-select-menu > button.is-active'))
    .toMatchObject({ background: 'var(--workspace-hover, #f5f5f5)' })
  const sketch = sheet('./sketch-workspace.css')
  expect(declarations(sketch, '.editor-shell[data-ui-mode="sketch"] .properties-content .inspector .labeled-select .menu-select-trigger'))
    .toMatchObject({ height: 'var(--sketch-row, 25px)', 'border-radius': '8px' })
})

test('#3411 prototype scroll behavior uses the app listbox instead of a native select', async () => {
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
  const doc = blank('3411 prototype')
  const frame = node('frame', 0, 0, 320, 480)
  frame.name = 'Screen'
  const child = node('rectangle', 10, 10, 80, 40)
  child.name = 'Card'
  frame.children = [child.id]
  doc.nodes[frame.id] = frame
  doc.nodes[child.id] = child
  doc.pages[0].children = [frame.id]
  editor = new Editor(doc)
  editor.select([child.id])
  const element = mount()
  await render(<PendingEditContext.Provider value={editor!}><DesignTools editor={editor!} onClose={() => {}} initialTab="prototype" /></PendingEditContext.Provider>)
  expect(element.querySelector('select[data-testid="prototype-scroll-behavior"]')).toBeNull()
  expect(element.querySelector('select[aria-label="滚动定位"]')).toBeNull()
  const trigger = element.querySelector<HTMLButtonElement>('button[data-testid="prototype-scroll-behavior"]')!
  expect(trigger).not.toBeNull()
  expect(trigger.classList.contains('menu-select-trigger')).toBe(true)
  expect(trigger.getAttribute('aria-label')).toBe('滚动定位')
  expect(trigger.getAttribute('aria-haspopup')).toBe('listbox')
  expect(trigger.textContent).toContain('随内容滚动')
  click(trigger)
  const menu = document.querySelector<HTMLElement>('[role="listbox"][aria-label="滚动定位"]')!
  expect(menu).not.toBeNull()
  const options = [...menu.querySelectorAll<HTMLButtonElement>('[role="option"]')]
  expect(options.map(option => [option.dataset.value, option.textContent])).toEqual([
    ['scroll', '随内容滚动'],
    ['fixed', '固定位置'],
    ['sticky', '吸顶'],
  ])
  expect(options[0].getAttribute('aria-selected')).toBe('true')
  click(options[1])
  expect(document.querySelector('[role="listbox"][aria-label="滚动定位"]')).toBeNull()
  expect(editor!.state.doc.nodes[child.id].fixedToViewport).toBe(true)
  expect(trigger.dataset.value).toBe('fixed')
  expect(trigger.textContent).toContain('固定位置')
  click(trigger)
  click(document.querySelector<HTMLButtonElement>('[role="listbox"][aria-label="滚动定位"] [role="option"][data-value="sticky"]')!)
  expect(editor!.state.doc.nodes[child.id].stickyScroll).toBe(true)
  expect(editor!.state.doc.nodes[child.id].fixedToViewport).not.toBe(true)
  // The listbox closes on Escape and returns focus to its trigger.
  click(trigger)
  const openMenu = document.querySelector<HTMLElement>('[role="listbox"][aria-label="滚动定位"]')!
  act(() => { openMenu.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })) })
  expect(document.querySelector('[role="listbox"][aria-label="滚动定位"]')).toBeNull()
  expect(document.activeElement).toBe(trigger)

  await teardown()
  interfacePreference.set({ locale: 'en', uiMode: 'figma' })
  const enDoc = blank('3411 prototype en')
  const enFrame = node('frame', 0, 0, 320, 480)
  const enChild = node('rectangle', 10, 10, 80, 40)
  enFrame.children = [enChild.id]
  enDoc.nodes[enFrame.id] = enFrame
  enDoc.nodes[enChild.id] = enChild
  enDoc.pages[0].children = [enFrame.id]
  editor = new Editor(enDoc)
  editor.select([enChild.id])
  const english = mount()
  await render(<PendingEditContext.Provider value={editor!}><DesignTools editor={editor!} onClose={() => {}} initialTab="prototype" /></PendingEditContext.Provider>)
  const enTrigger = english.querySelector<HTMLButtonElement>('button[aria-label="Scroll behavior"]')!
  expect(enTrigger).not.toBeNull()
  expect(enTrigger.textContent).toContain('Scroll with parent')
  click(enTrigger)
  const enMenu = document.querySelector<HTMLElement>('[role="listbox"][aria-label="Scroll behavior"]')!
  expect([...enMenu.querySelectorAll<HTMLButtonElement>('[role="option"]')].map(option => option.textContent))
    .toEqual(['Scroll with parent', 'Fixed', 'Sticky'])
})
