// @vitest-environment jsdom
// Regression coverage for the Linux OS-native dropdowns reported in #3526 and
// #3528 (fill rule in Sketch/Figma), #3620 and #3621 (fill options blend mode
// in Sketch/Figma) and #3626 (Sketch gradient interpolation). These inspector
// controls must use the app-owned AppSelect listbox, keep the existing option
// values/order/labels and zh-CN/en copy, update the document state, and leave
// the value untouched on Escape or repeat-trigger dismissal.
//
// jsdom DOM/model contracts only: no Linux Electron visual acceptance is
// claimed here.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, test } from 'vitest'
import { Editor } from './engine'
import { Inspector } from './Inspector'
import { interfacePreference } from './interface-preference'
import { blank, node, paint, type DesignDocument } from './model'
import { pathNetwork } from './path-network'
import { PendingEditContext } from './pending-edit-context'
import { PAINT_BLENDS } from './PaintEditor'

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
  interfacePreference.reset()
  localStorage.clear()
  document.body.replaceChildren()
})

function mountInspector(doc: DesignDocument) {
  editor = new Editor(doc)
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  return editor
}

async function renderInspector(locale: 'zh-CN' | 'en', uiMode: 'sketch' | 'figma', nodeId: string) {
  interfacePreference.set({ locale, uiMode })
  editor!.select([nodeId])
  await act(async () => {
    root!.render(
      <PendingEditContext.Provider value={editor!}>
        <Inspector editor={editor!} />
      </PendingEditContext.Provider>,
    )
  })
}

function pressEscape(target: HTMLElement) {
  target.focus()
  target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
}

function fillRuleDoc() {
  const doc = blank('Fill rule selects')
  const vector = node('vector', 10, 10, 100, 100)
  vector.name = 'Closed vector'
  vector.network = pathNetwork('M 0 0 L 100 0 L 100 100 L 0 100 Z')
  vector.network.fillRule = 'nonzero'
  vector.fills = [paint('#0d99ff')]
  const locked = node('vector', 150, 10, 100, 100)
  locked.name = 'Locked closed vector'
  locked.network = pathNetwork('M 0 0 L 100 0 L 100 100 L 0 100 Z')
  locked.locked = true
  locked.fills = [paint('#ff0000')]
  doc.nodes[vector.id] = vector
  doc.nodes[locked.id] = locked
  doc.pages[0].children = [vector.id, locked.id]
  return { doc, vector, locked }
}

function solidFillDoc() {
  const doc = blank('Fill blend selects')
  const rect = node('rectangle', 20, 20, 120, 80)
  rect.name = 'Fill blend shape'
  rect.fills = [paint('#d9d9d9')]
  doc.nodes[rect.id] = rect
  doc.pages[0].children = [rect.id]
  return { doc, rect }
}

function linearFillDoc() {
  const doc = blank('Gradient interpolation selects')
  const rect = node('rectangle', 20, 20, 200, 120)
  rect.name = 'Gradient shape'
  rect.fills = [{
    ...paint('#ff0000'),
    kind: 'linear',
    stops: [{ color: '#ff0000', offset: 0 }, { color: '#0000ff', offset: 1 }],
  }]
  doc.nodes[rect.id] = rect
  doc.pages[0].children = [rect.id]
  return { doc, rect }
}

const FILL_BLEND_ZH = [
  '正常', '正片叠底', '滤色', '叠加', '变暗', '变亮', '颜色减淡', '颜色加深', '强光',
  '柔光', '差值', '排除', '色相', '饱和度', '颜色', '明度', '线性加深', '线性减淡',
  '线性加深（添加）', '线性减淡（添加）',
]
const FILL_BLEND_EN = [
  'Normal', 'Multiply', 'Screen', 'Overlay', 'Darken', 'Lighten', 'Color dodge', 'Color burn',
  'Hard light', 'Soft light', 'Difference', 'Exclusion', 'Hue', 'Saturation', 'Color',
  'Luminosity', 'Linear burn', 'Linear dodge', 'Plus darker', 'Plus lighter',
]

for (const uiMode of ['sketch', 'figma'] as const) {
  const issue = uiMode === 'sketch' ? '#3526' : '#3528'

  test(`${issue} ${uiMode}: fill rule is an app listbox with matching options, updates state and dismisses without change`, async () => {
    const { doc, vector } = fillRuleDoc()
    const ed = mountInspector(doc)
    await renderInspector('zh-CN', uiMode, vector.id)

    const wrapper = document.querySelector<HTMLElement>('[data-testid="vector-fill-rule"]')!
    expect(wrapper).not.toBeNull()
    expect(wrapper.querySelector('select')).toBeNull()
    expect(document.querySelector('select[aria-label="填充规则"]')).toBeNull()
    const trigger = wrapper.querySelector<HTMLButtonElement>('[data-testid="vector-fill-rule-select"]')!
    expect(trigger).not.toBeNull()
    expect(trigger.tagName).toBe('BUTTON')
    expect(trigger.getAttribute('role')).toBe('combobox')
    expect(trigger.getAttribute('aria-haspopup')).toBe('listbox')
    expect(trigger.getAttribute('aria-label')).toBe('填充规则')
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
    expect(trigger.textContent).toContain('非零')

    await act(async () => trigger.click())
    const menu = document.querySelector<HTMLElement>('[data-testid="vector-fill-rule-menu"]')!
    expect(menu).not.toBeNull()
    expect(menu.getAttribute('role')).toBe('listbox')
    expect(menu.getAttribute('aria-label')).toBe('填充规则')
    expect(menu.classList.contains('app-select-menu')).toBe(true)
    const options = [...menu.querySelectorAll<HTMLButtonElement>('[role="option"]')]
    expect(options.map(option => [option.dataset.value, option.textContent])).toEqual([
      ['nonzero', '非零'],
      ['evenodd', '奇偶'],
    ])
    expect(options[0].getAttribute('aria-selected')).toBe('true')

    await act(async () => options[1].click())
    expect(document.querySelector('[data-testid="vector-fill-rule-menu"]')).toBeNull()
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
    expect(trigger.textContent).toContain('奇偶')
    expect(ed.state.doc.nodes[vector.id].network?.fillRule).toBe('evenodd')

    // Escape closes the listbox and keeps the selected rule.
    await act(async () => trigger.click())
    expect(document.querySelector('[data-testid="vector-fill-rule-menu"]')).not.toBeNull()
    await act(async () => pressEscape(trigger))
    expect(document.querySelector('[data-testid="vector-fill-rule-menu"]')).toBeNull()
    expect(trigger.textContent).toContain('奇偶')
    expect(ed.state.doc.nodes[vector.id].network?.fillRule).toBe('evenodd')

    // Clicking the same trigger again closes the listbox without changing the rule.
    await act(async () => trigger.click())
    expect(document.querySelector('[data-testid="vector-fill-rule-menu"]')).not.toBeNull()
    await act(async () => trigger.click())
    expect(document.querySelector('[data-testid="vector-fill-rule-menu"]')).toBeNull()
    expect(trigger.textContent).toContain('奇偶')
    expect(ed.state.doc.nodes[vector.id].network?.fillRule).toBe('evenodd')

    // English copy keeps the same values and order.
    await renderInspector('en', uiMode, vector.id)
    const enWrapper = document.querySelector<HTMLElement>('[data-testid="vector-fill-rule"]')!
    expect(enWrapper.textContent).toContain('Fill Rule')
    expect(enWrapper.querySelector('select')).toBeNull()
    const enTrigger = enWrapper.querySelector<HTMLButtonElement>('[data-testid="vector-fill-rule-select"]')!
    expect(enTrigger.getAttribute('aria-label')).toBe('Fill Rule')
    expect(enTrigger.textContent).toContain('Even-Odd')
    await act(async () => enTrigger.click())
    const enOptions = [...document.querySelectorAll<HTMLButtonElement>('[data-testid="vector-fill-rule-menu"] [role="option"]')]
    expect(enOptions.map(option => [option.dataset.value, option.textContent])).toEqual([
      ['nonzero', 'Non-Zero'],
      ['evenodd', 'Even-Odd'],
    ])
    expect(enOptions[1].getAttribute('aria-selected')).toBe('true')
    await act(async () => enOptions[0].click())
    expect(ed.state.doc.nodes[vector.id].network?.fillRule).toBe('nonzero')
    expect(enTrigger.textContent).toContain('Non-Zero')
  })

  test(`${issue} ${uiMode}: locked layer keeps the fill rule listbox disabled`, async () => {
    const { doc, locked } = fillRuleDoc()
    mountInspector(doc)
    await renderInspector('zh-CN', uiMode, locked.id)
    const trigger = document.querySelector<HTMLButtonElement>('[data-testid="vector-fill-rule-select"]')!
    expect(trigger).not.toBeNull()
    expect(trigger.disabled).toBe(true)
    await act(async () => trigger.click())
    expect(document.querySelector('[data-testid="vector-fill-rule-menu"]')).toBeNull()
  })
}

for (const uiMode of ['sketch', 'figma'] as const) {
  const issue = uiMode === 'sketch' ? '#3620' : '#3621'

  test(`${issue} ${uiMode}: fill options blend mode is an app listbox with all 20 options, updates state and dismisses without change`, async () => {
    const { doc, rect } = solidFillDoc()
    const ed = mountInspector(doc)
    await renderInspector('zh-CN', uiMode, rect.id)

    const section = document.querySelector<HTMLElement>('[data-property-section="fill"]')!
    expect(section).not.toBeNull()
    expect(section.querySelector('details.paint-options')).toBeNull()
    const optionsToggle = section.querySelector<HTMLButtonElement>('[data-testid="paint-options-toggle"]')!
    expect(optionsToggle).not.toBeNull()
    await act(async () => optionsToggle.click())
    const popover = document.querySelector<HTMLElement>('.paint-options-popover')!
    expect(popover).not.toBeNull()
    expect(popover.querySelector('select[aria-label="填充混合模式"]')).toBeNull()
    const trigger = popover.querySelector<HTMLButtonElement>('[data-testid="paint-blend-select"]')!
    expect(trigger).not.toBeNull()
    expect(trigger.tagName).toBe('BUTTON')
    expect(trigger.getAttribute('role')).toBe('combobox')
    expect(trigger.getAttribute('aria-haspopup')).toBe('listbox')
    expect(trigger.getAttribute('aria-label')).toBe('填充混合模式')
    expect(trigger.textContent).toContain('正常')

    await act(async () => trigger.click())
    const menu = document.querySelector<HTMLElement>('[data-testid="paint-blend-menu"]')!
    expect(menu).not.toBeNull()
    expect(menu.getAttribute('role')).toBe('listbox')
    expect(menu.getAttribute('aria-label')).toBe('填充混合模式')
    expect(menu.classList.contains('app-select-menu')).toBe(true)
    const options = [...menu.querySelectorAll<HTMLButtonElement>('[role="option"]')]
    expect(options.map(option => option.dataset.value)).toEqual(PAINT_BLENDS)
    expect(options.map(option => option.textContent)).toEqual(FILL_BLEND_ZH)
    expect(options[0].getAttribute('aria-selected')).toBe('true')

    const multiply = options.find(option => option.dataset.value === 'multiply')!
    await act(async () => multiply.click())
    expect(document.querySelector('[data-testid="paint-blend-menu"]')).toBeNull()
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
    expect(trigger.textContent).toContain('正片叠底')
    expect(ed.state.doc.nodes[rect.id].fills[0].blend).toBe('multiply')

    // Escape closes the listbox and keeps the blend mode.
    await act(async () => trigger.click())
    expect(document.querySelector('[data-testid="paint-blend-menu"]')).not.toBeNull()
    await act(async () => pressEscape(trigger))
    expect(document.querySelector('[data-testid="paint-blend-menu"]')).toBeNull()
    expect(trigger.textContent).toContain('正片叠底')
    expect(ed.state.doc.nodes[rect.id].fills[0].blend).toBe('multiply')

    // Clicking the same trigger again closes the listbox without changing the blend mode.
    await act(async () => trigger.click())
    expect(document.querySelector('[data-testid="paint-blend-menu"]')).not.toBeNull()
    await act(async () => trigger.click())
    expect(document.querySelector('[data-testid="paint-blend-menu"]')).toBeNull()
    expect(trigger.textContent).toContain('正片叠底')
    expect(ed.state.doc.nodes[rect.id].fills[0].blend).toBe('multiply')

    // English labels keep the same values and order and still update the model.
    await renderInspector('en', uiMode, rect.id)
    const enTrigger = document.querySelector<HTMLButtonElement>('[data-testid="paint-blend-select"]')!
    expect(enTrigger.getAttribute('aria-label')).toBe('Fill blend mode')
    expect(enTrigger.textContent).toContain('Multiply')
    await act(async () => enTrigger.click())
    const enMenu = document.querySelector<HTMLElement>('[data-testid="paint-blend-menu"]')!
    expect(enMenu.getAttribute('aria-label')).toBe('Fill blend mode')
    const enOptions = [...enMenu.querySelectorAll<HTMLButtonElement>('[role="option"]')]
    expect(enOptions.map(option => option.dataset.value)).toEqual(PAINT_BLENDS)
    expect(enOptions.map(option => option.textContent)).toEqual(FILL_BLEND_EN)
    expect(enOptions.find(option => option.dataset.value === 'multiply')!.getAttribute('aria-selected')).toBe('true')
    const screen = enOptions.find(option => option.dataset.value === 'screen')!
    await act(async () => screen.click())
    expect(enTrigger.textContent).toContain('Screen')
    expect(ed.state.doc.nodes[rect.id].fills[0].blend).toBe('screen')
  })
}

test('#3626 sketch: gradient interpolation is an app listbox with classic/perceptual/vibrant, updates state and dismisses without change', async () => {
  const { doc, rect } = linearFillDoc()
  const ed = mountInspector(doc)
  await renderInspector('zh-CN', 'sketch', rect.id)

  expect(document.querySelector('select[aria-label="渐变插值"]')).toBeNull()
  const trigger = document.querySelector<HTMLButtonElement>('[data-testid="gradient-interpolation-select"]')!
  expect(trigger).not.toBeNull()
  expect(trigger.tagName).toBe('BUTTON')
  expect(trigger.getAttribute('role')).toBe('combobox')
  expect(trigger.getAttribute('aria-haspopup')).toBe('listbox')
  expect(trigger.getAttribute('aria-label')).toBe('渐变插值')
  expect(trigger.textContent).toContain('经典')

  await act(async () => trigger.click())
  const menu = document.querySelector<HTMLElement>('[data-testid="gradient-interpolation-menu"]')!
  expect(menu).not.toBeNull()
  expect(menu.getAttribute('role')).toBe('listbox')
  expect(menu.getAttribute('aria-label')).toBe('渐变插值')
  expect(menu.classList.contains('app-select-menu')).toBe(true)
  const options = [...menu.querySelectorAll<HTMLButtonElement>('[role="option"]')]
  expect(options.map(option => [option.dataset.value, option.textContent])).toEqual([
    ['classic', '经典'],
    ['oklab', '感知'],
    ['oklch', '鲜艳'],
  ])
  expect(options[0].getAttribute('aria-selected')).toBe('true')

  await act(async () => options[1].click())
  expect(document.querySelector('[data-testid="gradient-interpolation-menu"]')).toBeNull()
  expect(trigger.getAttribute('aria-expanded')).toBe('false')
  expect(trigger.textContent).toContain('感知')
  expect(ed.state.doc.nodes[rect.id].fills[0].colorInterpolation).toBe('oklab')

  await act(async () => trigger.click())
  expect(document.querySelector('[data-testid="gradient-interpolation-menu"]')).not.toBeNull()
  await act(async () => pressEscape(trigger))
  expect(document.querySelector('[data-testid="gradient-interpolation-menu"]')).toBeNull()
  expect(trigger.textContent).toContain('感知')
  expect(ed.state.doc.nodes[rect.id].fills[0].colorInterpolation).toBe('oklab')

  await act(async () => trigger.click())
  expect(document.querySelector('[data-testid="gradient-interpolation-menu"]')).not.toBeNull()
  await act(async () => trigger.click())
  expect(document.querySelector('[data-testid="gradient-interpolation-menu"]')).toBeNull()
  expect(trigger.textContent).toContain('感知')
  expect(ed.state.doc.nodes[rect.id].fills[0].colorInterpolation).toBe('oklab')

  await renderInspector('en', 'sketch', rect.id)
  const enTrigger = document.querySelector<HTMLButtonElement>('[data-testid="gradient-interpolation-select"]')!
  expect(enTrigger.getAttribute('aria-label')).toBe('Gradient interpolation')
  expect(enTrigger.textContent).toContain('Perceptual')
  await act(async () => enTrigger.click())
  const enMenu = document.querySelector<HTMLElement>('[data-testid="gradient-interpolation-menu"]')!
  expect(enMenu.getAttribute('aria-label')).toBe('Gradient interpolation')
  const enOptions = [...enMenu.querySelectorAll<HTMLButtonElement>('[role="option"]')]
  expect(enOptions.map(option => [option.dataset.value, option.textContent])).toEqual([
    ['classic', 'Classic'],
    ['oklab', 'Perceptual'],
    ['oklch', 'Vibrant'],
  ])
  expect(enOptions[1].getAttribute('aria-selected')).toBe('true')
  await act(async () => enOptions[2].click())
  expect(enTrigger.textContent).toContain('Vibrant')
  expect(ed.state.doc.nodes[rect.id].fills[0].colorInterpolation).toBe('oklch')

  await act(async () => enTrigger.click())
  await act(async () => document.querySelector<HTMLButtonElement>('[data-testid="gradient-interpolation-menu"] [role="option"][data-value="classic"]')!.click())
  expect(enTrigger.textContent).toContain('Classic')
  expect(ed.state.doc.nodes[rect.id].fills[0].colorInterpolation).toBeUndefined()
})

test('#3626 figma layout omits the gradient interpolation control and its native select', async () => {
  const { doc, rect } = linearFillDoc()
  mountInspector(doc)
  await renderInspector('zh-CN', 'figma', rect.id)
  expect(document.querySelector('[data-testid="gradient-interpolation-select"]')).toBeNull()
  expect(document.querySelector('select[aria-label="渐变插值"]')).toBeNull()
  expect(document.querySelector('select[aria-label="Gradient interpolation"]')).toBeNull()
})
