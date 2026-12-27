// @vitest-environment jsdom
// Regression contracts for #3516 #3517 #3520 #3521 #3558: stroke inspector
// selects are app-owned AppSelect listboxes in both layouts, update stroke
// state, keep copy/order/disabled states, dismiss without edits, and the
// width profile list fits/flips/scrolls inside the viewport so its last
// option stays reachable. jsdom DOM contracts only: no Linux Electron visual
// acceptance was run.
import { readFileSync } from 'node:fs'
import { URL as FileURL } from 'node:url'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { Inspector } from './Inspector'
import { interfacePreference } from './interface-preference'
import { blank, node, stroke } from './model'
import { PendingEditContext } from './pending-edit-context'
import { SketchBorderControls } from './SketchBorderControls'
import { StrokeProfilePanel } from './StrokeProfilePanel'
import { profilePreset } from './stroke-profile'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | undefined
let host: HTMLDivElement | undefined
let editor: Editor | undefined

beforeEach(() => {
  localStorage.clear()
  interfacePreference.reset()
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  if (root) await act(async () => root!.unmount())
  root = undefined
  editor?.dispose()
  editor = undefined
  host?.remove()
  host = undefined
  interfacePreference.reset()
  localStorage.clear()
  vi.restoreAllMocks()
  document.body.replaceChildren()
})

function trigger(label: string) {
  return document.body.querySelector<HTMLButtonElement>(`button[role="combobox"][aria-label="${label}"]`)
}

function menu(label: string) {
  return document.body.querySelector<HTMLElement>(`[role="listbox"][aria-label="${label}"]`)
}

function triggerLabel(label: string) {
  return trigger(label)?.querySelector('.app-select-label')?.textContent
}

function optionRow(option: HTMLButtonElement) {
  return [option.dataset.value, option.textContent, option.getAttribute('aria-selected')]
}

async function openMenu(label: string) {
  const button = trigger(label)
  expect(button, `${label} trigger`).not.toBeNull()
  await act(async () => { button!.click() })
  const listbox = menu(label)
  expect(listbox, `${label} listbox`).not.toBeNull()
  return { button: button!, listbox: listbox! }
}

async function choose(label: string, value: string) {
  const { listbox } = await openMenu(label)
  const option = listbox.querySelector<HTMLButtonElement>(`[role="option"][data-value="${value}"]`)
  expect(option, `${label} option ${value}`).not.toBeNull()
  await act(async () => { option!.click() })
}

async function renderLine(uiMode: 'figma' | 'sketch', locale: 'zh-CN' | 'en' = 'zh-CN') {
  interfacePreference.set({ uiMode, locale })
  const doc = blank('Stroke inspector selects')
  const line = node('line', 120, 40, 200, 1)
  line.fills = []
  line.strokes = [{ ...stroke('#111111', 2), align: 'center', cap: 'butt', join: 'miter' }]
  doc.nodes[line.id] = line
  doc.pages[0].children.push(line.id)
  editor = new Editor(doc)
  editor.select([line.id])
  const current = editor
  await act(async () => root!.render(
    <PendingEditContext.Provider value={current}>
      <Inspector editor={current} />
    </PendingEditContext.Provider>,
  ))
  // Open on-demand advanced stroke panel: Figma via inline toggle (#8101), Sketch via ⚙ floating Border Settings popover (#8130).
  const advToggle = host!.querySelector<HTMLButtonElement>(
    uiMode === 'sketch' ? '[data-testid="sketch-border-settings-toggle"]' : '[data-testid="figma-stroke-advanced-toggle"]',
  )
  if (advToggle && advToggle.getAttribute('aria-expanded') !== 'true') {
    await act(async () => { advToggle.click() })
  }
  return { line, editor: current }
}

function layer(id: string) {
  return editor!.authoredDocument.nodes[id]
}

for (const uiMode of ['figma', 'sketch'] as const) {
  test(`#3516 #3517 #3520 ${uiMode} stroke inspector selects are app listboxes and update stroke state`, async () => {
    const { line } = await renderLine(uiMode)
    const positionLabel = uiMode === 'sketch' ? '边框位置' : '描边位置'
    const listboxLabels = uiMode === 'sketch'
      ? [positionLabel, '起点箭头', '终点箭头', '宽度轮廓']
      : [positionLabel, '端点', '连接', '起点箭头', '终点箭头', '宽度轮廓']
    for (const label of listboxLabels) {
      expect(document.body.querySelector(`select[aria-label="${label}"]`), `${label} native select`).toBeNull()
      const button = trigger(label)
      expect(button, `${label} trigger`).not.toBeNull()
      expect(button!.getAttribute('aria-haspopup')).toBe('listbox')
      expect(button!.getAttribute('aria-expanded')).toBe('false')
    }

    // Stroke position (#3516, #6141): open lines only support centered stroke alignment.
    expect(triggerLabel(positionLabel)).toBe('居中')
    const align = await openMenu(positionLabel)
    expect(align.listbox.closest('[role="dialog"]')).toBeNull()
    expect([...align.listbox.querySelectorAll<HTMLButtonElement>('[role="option"]')].map(optionRow)).toEqual([
      ['center', '居中', 'true'],
      ['inside', '内部', 'false'],
      ['outside', '外部', 'false'],
    ])
    const insideOption = align.listbox.querySelector<HTMLButtonElement>('[data-value="inside"]')!
    const outsideOption = align.listbox.querySelector<HTMLButtonElement>('[data-value="outside"]')!
    expect(insideOption.disabled).toBe(true)
    expect(outsideOption.disabled).toBe(true)
    await act(async () => { insideOption.click() })
    expect(menu(positionLabel)).not.toBeNull()
    expect(triggerLabel(positionLabel)).toBe('居中')
    expect(layer(line.id).strokes[0].align).toBe('center')
    await act(async () => { align.button.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })) })
    expect(menu(positionLabel)).toBeNull()

    if (uiMode === 'sketch') {
      // #8130: Sketch floating Border Settings popover uses 3-icon segmented radiogroups for Cap & Join.
      const capGroup = document.body.querySelector<HTMLElement>('[data-testid="sketch-border-cap-segmented"]')!
      expect(capGroup).not.toBeNull()
      expect([...capGroup.querySelectorAll<HTMLButtonElement>('[role="radio"]')].map(b => [b.dataset.value, b.getAttribute('aria-checked')])).toEqual([
        ['butt', 'true'],
        ['round', 'false'],
        ['square', 'false'],
      ])
      await act(async () => { capGroup.querySelector<HTMLButtonElement>('[data-value="round"]')!.click() })
      expect(layer(line.id).strokes[0].cap).toBe('round')

      const joinGroup = document.body.querySelector<HTMLElement>('[data-testid="sketch-border-join-segmented"]')!
      expect(joinGroup).not.toBeNull()
      expect(document.body.querySelector('input[aria-label="尖角限制"]')).not.toBeNull()
      await act(async () => { joinGroup.querySelector<HTMLButtonElement>('[data-value="bevel"]')!.click() })
      expect(layer(line.id).strokes[0].join).toBe('bevel')
      expect(document.body.querySelector('input[aria-label="尖角限制"]')).toBeNull()
    } else {
      // Cap (#3517): butt / round / square.
      expect(triggerLabel('端点')).toBe('平头')
      const cap = await openMenu('端点')
      expect([...cap.listbox.querySelectorAll<HTMLButtonElement>('[role="option"]')].map(optionRow)).toEqual([
        ['butt', '平头', 'true'],
        ['round', '圆头', 'false'],
        ['square', '方头', 'false'],
      ])
      await act(async () => { cap.listbox.querySelector<HTMLButtonElement>('[data-value="round"]')!.click() })
      expect(layer(line.id).strokes[0].cap).toBe('round')
      expect(triggerLabel('端点')).toBe('圆头')

      // Join (#3517): round / miter / bevel; leaving miter hides the miter limit field.
      expect(triggerLabel('连接')).toBe('尖角')
      const join = await openMenu('连接')
      expect([...join.listbox.querySelectorAll<HTMLButtonElement>('[role="option"]')].map(optionRow)).toEqual([
        ['round', '圆角连接', 'false'],
        ['miter', '尖角', 'true'],
        ['bevel', '斜角', 'false'],
      ])
      expect(host!.querySelector('input[aria-label="尖角限制"]')).not.toBeNull()
      await act(async () => { join.listbox.querySelector<HTMLButtonElement>('[data-value="bevel"]')!.click() })
      expect(layer(line.id).strokes[0].join).toBe('bevel')
      expect(triggerLabel('连接')).toBe('斜角')
      expect(host!.querySelector('input[aria-label="尖角限制"]')).toBeNull()
    }

    // Start / end arrows (#3517): same ordered marker list, independent values.
    const markerOptions = [
      ['none', '无', 'true'],
      ['arrow', '线条箭头', 'false'],
      ['triangle', '实心三角', 'false'],
      ['reversed-triangle', '反向三角', 'false'],
      ['circle', '实心圆', 'false'],
      ['open-circle', '空心圆', 'false'],
      ['diamond', '实心菱形', 'false'],
      ['square', '实心方形', 'false'],
      ['open-square', '空心方形', 'false'],
      ['bar', '垂线', 'false'],
    ]
    const start = await openMenu('起点箭头')
    expect([...start.listbox.querySelectorAll<HTMLButtonElement>('[role="option"]')].map(optionRow)).toEqual(markerOptions)
    await act(async () => { start.listbox.querySelector<HTMLButtonElement>('[data-value="arrow"]')!.click() })
    expect(layer(line.id).strokes[0].startMarker).toBe('arrow')
    const end = await openMenu('终点箭头')
    expect([...end.listbox.querySelectorAll<HTMLButtonElement>('[role="option"]')].map(optionRow)).toEqual(markerOptions)
    await act(async () => { end.listbox.querySelector<HTMLButtonElement>('[data-value="square"]')!.click() })
    expect(layer(line.id).strokes[0].endMarker).toBe('square')
    expect(layer(line.id).strokes[0].startMarker).toBe('arrow')

    // Width profile (#3520): all presets in order; choosing one writes widthProfile.
    expect(triggerLabel('宽度轮廓')).toBe('等宽')
    const profile = await openMenu('宽度轮廓')
    expect([...profile.listbox.querySelectorAll<HTMLButtonElement>('[role="option"]')].map(optionRow)).toEqual([
      ['uniform', '等宽', 'true'],
      ['spindle', '两端收尖', 'false'],
      ['taper', '末端收尖', 'false'],
      ['grow', '起点收尖', 'false'],
      ['wave', '起伏', 'false'],
      ['one-side', '单侧收尖', 'false'],
      ['custom', '自定义控制点', 'false'],
    ])
    await act(async () => { profile.listbox.querySelector<HTMLButtonElement>('[data-value="spindle"]')!.click() })
    expect(layer(line.id).strokes[0].widthProfile).toEqual(profilePreset('spindle', false))
    expect(triggerLabel('宽度轮廓')).toBe('两端收尖')
  })

  test(`#3516 #3517 #3520 ${uiMode} Escape and repeated trigger click dismiss without changing stroke`, async () => {
    const { line } = await renderLine(uiMode)
    const positionLabel = uiMode === 'sketch' ? '边框位置' : '描边位置'
    const dismissLabels = uiMode === 'sketch'
      ? [positionLabel, '起点箭头', '终点箭头', '宽度轮廓']
      : [positionLabel, '端点', '连接', '起点箭头', '终点箭头', '宽度轮廓']
    for (const label of dismissLabels) {
      const before = JSON.stringify(layer(line.id).strokes[0])
      const { button } = await openMenu(label)
      await act(async () => {
        button.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
      })
      expect(menu(label), `${label} closes on Escape`).toBeNull()
      expect(document.activeElement).toBe(button)
      expect(JSON.stringify(layer(line.id).strokes[0]), `${label} Escape keeps stroke`).toBe(before)
      expect(button.getAttribute('aria-expanded')).toBe('false')

      const opened = await openMenu(label)
      await act(async () => { opened.button.click() })
      expect(menu(label), `${label} closes on repeated click`).toBeNull()
      expect(JSON.stringify(layer(line.id).strokes[0]), `${label} repeat click keeps stroke`).toBe(before)
      expect(opened.button.getAttribute('aria-expanded')).toBe('false')
    }
  })
}

test('#3521 Figma width profile menu flips, clamps and scrolls inside the viewport with the last item reachable', async () => {
  const { line } = await renderLine('figma')
  const originalWidth = window.innerWidth
  const originalHeight = window.innerHeight
  const originalScrollIntoView = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollIntoView')
  const scrollIntoView = vi.fn()
  try {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1280 })
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 200 })
    Object.defineProperty(Element.prototype, 'scrollIntoView', { configurable: true, value: scrollIntoView })
    const button = trigger('宽度轮廓')!
    vi.spyOn(button, 'getBoundingClientRect').mockReturnValue({
      x: 1000, y: 150, left: 1000, top: 150, width: 180, height: 25, right: 1180, bottom: 175, toJSON() { return {} },
    } as DOMRect)
    await act(async () => { button.click() })
    const listbox = menu('宽度轮廓')!
    expect(listbox).not.toBeNull()
    const top = Number.parseFloat(listbox.style.top)
    const maxHeight = Number.parseFloat(listbox.style.maxHeight)
    // Seven 30px rows want 220px. Only 138px fits above the trigger near the
    // 200px window bottom, so the menu flips above and caps/scrolls instead of
    // clipping the custom control-point option at the window edge.
    expect(top).toBe(8)
    expect(maxHeight).toBe(138)
    expect(top + maxHeight).toBeLessThanOrEqual(192)
    expect(top + maxHeight).toBeLessThan(150)
    const options = [...listbox.querySelectorAll<HTMLButtonElement>('[role="option"]')]
    expect(options.map(option => option.dataset.value)).toEqual([
      'uniform', 'spindle', 'taper', 'grow', 'wave', 'one-side', 'custom',
    ])
    expect(options.at(-1)!.textContent).toBe('自定义控制点')
    expect(listbox.style.maxHeight).toBe(`${maxHeight}px`)

    // End moves the active option to the last row and scrolls it into view.
    await act(async () => {
      button.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true, cancelable: true }))
    })
    expect(options.at(-1)!.classList.contains('is-active')).toBe(true)
    expect(scrollIntoView).toHaveBeenCalled()
    expect(layer(line.id).strokes[0].widthProfile).toBeUndefined()

    const css = readFileSync(new FileURL('./app-select.css', import.meta.url), 'utf8')
    expect(css).toMatch(/\.app-select-menu\s*\{[^}]*overflow-y:\s*auto/s)
    expect(css).toMatch(/\.app-select-menu\s*\{[^}]*position:\s*fixed/s)

    await act(async () => {
      button.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    expect(menu('宽度轮廓')).toBeNull()
    expect(layer(line.id).strokes[0].widthProfile).toBeUndefined()
  } finally {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: originalWidth })
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: originalHeight })
    if (originalScrollIntoView) Object.defineProperty(Element.prototype, 'scrollIntoView', originalScrollIntoView)
    else delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView
  }
})

test('#3558 Sketch border sides picker is an app listbox with the icon preview and border state preserved', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
  const doc = blank('Border sides')
  const rect = node('rectangle', 20, 20, 120, 80)
  rect.fills = []
  rect.strokes = [{ ...stroke('#222222', 2), align: 'center', cap: 'butt', join: 'miter' }]
  doc.nodes[rect.id] = rect
  doc.pages[0].children.push(rect.id)
  editor = new Editor(doc)
  editor.select([rect.id])
  const current = editor
  await act(async () => root!.render(
    <PendingEditContext.Provider value={current}>
      <Inspector editor={current} />
    </PendingEditContext.Provider>,
  ))
  expect(host!.querySelector('select[aria-label="边框 1 边"]')).toBeNull()
  const button = trigger('边框 1 边')
  expect(button).not.toBeNull()
  expect(button!.getAttribute('role')).toBe('combobox')
  expect(host!.querySelector('.sketch-border-picker [data-side="all"]')).not.toBeNull()
  expect(triggerLabel('边框 1 边')).toBe('全部')

  const sides = await openMenu('边框 1 边')
  expect([...sides.listbox.querySelectorAll<HTMLButtonElement>('[role="option"]')].map(optionRow)).toEqual([
    ['all', '全部', 'true'],
    ['top', '上', 'false'],
    ['left', '左', 'false'],
    ['bottom', '下', 'false'],
    ['right', '右', 'false'],
    ['custom', '自定义', 'false'],
  ])
  await act(async () => { sides.listbox.querySelector<HTMLButtonElement>('[data-value="bottom"]')!.click() })
  expect(layer(rect.id).strokes[0].sideWeights).toEqual([0, 0, 2, 0])
  expect(layer(rect.id).strokes[0].width).toBe(2)
  expect(triggerLabel('边框 1 边')).toBe('下')
  expect(host!.querySelector('.sketch-border-picker [data-side="bottom"]')).not.toBeNull()

  await choose('边框 1 边', 'custom')
  expect(host!.querySelector('input[aria-label="下边粗细"]')).not.toBeNull()
  expect(host!.querySelector('.sketch-border-picker [data-side="custom"]')).not.toBeNull()

  await act(async () => interfacePreference.set({ uiMode: 'figma' }))
  expect(trigger('边框 1 边')).toBeNull()
})

test('#3558 Sketch border sides keeps the mixed row disabled and does not call update for it', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
  const a = node('rectangle', 0, 0, 40, 40)
  const b = node('rectangle', 50, 0, 40, 40)
  a.strokes = [{ ...stroke('#000000', 2), sideWeights: [2, 0, 0, 0] }]
  b.strokes = [stroke('#000000', 2)]
  const update = vi.fn()
  await act(async () => root!.render(
    <SketchBorderControls nodes={[a, b]} index={0} update={update} scale={() => 1}
      widthField={<span>width</span>} positionField={<span>position</span>} />,
  ))
  const { listbox } = await openMenu('边框 1 边')
  const options = [...listbox.querySelectorAll<HTMLButtonElement>('[role="option"]')]
  expect(options.map(option => [option.dataset.value, option.textContent, option.disabled])).toEqual([
    ['', '混合', true],
    ['all', '全部', false],
    ['top', '上', false],
    ['left', '左', false],
    ['bottom', '下', false],
    ['right', '右', false],
    ['custom', '自定义', false],
  ])
  expect(options[0].getAttribute('aria-disabled')).toBe('true')
  await act(async () => { options[0].click() })
  expect(update).not.toHaveBeenCalled()
  expect(menu('边框 1 边')).not.toBeNull()
  await act(async () => { options[1].click() })
  expect(update).toHaveBeenCalledTimes(1)
  expect(menu('边框 1 边')).toBeNull()
})

test('#3520 width profile keeps disabled state for text strokes and English copy/order', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
  const doc = blank('Disabled profile')
  const text = node('text', 0, 0, 80, 40)
  text.strokes = [stroke('#000000', 2)]
  const textEditor = new Editor(doc)
  try {
    await act(async () => root!.render(
      <StrokeProfilePanel n={text} index={0} editor={textEditor} update={() => {}} />,
    ))
    expect(host!.querySelector('select[aria-label="宽度轮廓"]')).toBeNull()
    const disabled = trigger('宽度轮廓')!
    expect(disabled.disabled).toBe(true)
    await act(async () => { disabled.click() })
    expect(menu('宽度轮廓')).toBeNull()

    await act(async () => { interfacePreference.set({ uiMode: 'figma', locale: 'en' }) })
    const line = node('line', 0, 0, 160, 1)
    line.strokes = [stroke('#000000', 2)]
    await act(async () => root!.render(
      <StrokeProfilePanel n={line} index={0} editor={textEditor} update={() => {}} />,
    ))
    expect(host!.querySelector('select[aria-label="Width profile"]')).toBeNull()
    expect(triggerLabel('Width profile')).toBe('Uniform')
    const { listbox } = await openMenu('Width profile')
    expect([...listbox.querySelectorAll<HTMLButtonElement>('[role="option"]')].map(optionRow)).toEqual([
      ['uniform', 'Uniform', 'true'],
      ['spindle', 'Taper both ends', 'false'],
      ['taper', 'Taper the end', 'false'],
      ['grow', 'Taper the start', 'false'],
      ['wave', 'Wave', 'false'],
      ['one-side', 'Taper one side', 'false'],
      ['custom', 'Custom points', 'false'],
    ])
  } finally {
    textEditor.dispose()
  }
})

test('#3516 #3517 #3558 English copy keeps app listbox labels and option order', async () => {
  const { line } = await renderLine('figma', 'en')
  for (const label of ['Stroke position', 'Cap', 'Join', 'Start marker', 'End marker', 'Width profile']) {
    expect(host!.querySelector(`select[aria-label="${label}"]`), `${label} native select`).toBeNull()
    expect(trigger(label), `${label} trigger`).not.toBeNull()
  }
  const align = await openMenu('Stroke position')
  expect([...align.listbox.querySelectorAll<HTMLButtonElement>('[role="option"]')].map(option => option.textContent)).toEqual([
    'Center', 'Inside', 'Outside',
  ])
  await act(async () => { align.button.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })) })
  const cap = await openMenu('Cap')
  expect([...cap.listbox.querySelectorAll<HTMLButtonElement>('[role="option"]')].map(option => option.textContent)).toEqual([
    'None', 'Round', 'Square',
  ])
  await act(async () => { cap.button.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })) })
  const marker = await openMenu('Start marker')
  expect([...marker.listbox.querySelectorAll<HTMLButtonElement>('[role="option"]')].map(option => option.textContent)).toEqual([
    'None', 'Line arrow', 'Filled triangle', 'Reversed triangle', 'Filled circle', 'Open circle', 'Filled diamond', 'Filled square', 'Open square', 'Perpendicular line',
  ])
  await act(async () => { marker.button.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })) })
  expect(layer(line.id).strokes[0].align).toBe('center')

  // Sketch border sides English copy and order.
  await act(async () => { interfacePreference.set({ uiMode: 'sketch' }) })
  const doc = blank('English sides')
  const rect = node('rectangle', 0, 0, 80, 40)
  rect.fills = []
  rect.strokes = [stroke('#000000', 2)]
  doc.nodes[rect.id] = rect
  doc.pages[0].children.push(rect.id)
  const rectEditor = new Editor(doc)
  try {
    rectEditor.select([rect.id])
    await act(async () => root!.render(
      <PendingEditContext.Provider value={rectEditor}>
        <Inspector editor={rectEditor} />
      </PendingEditContext.Provider>,
    ))
    expect(host!.querySelector('select[aria-label="Border 1 sides"]')).toBeNull()
    const sides = await openMenu('Border 1 sides')
    expect([...sides.listbox.querySelectorAll<HTMLButtonElement>('[role="option"]')].map(option => option.textContent)).toEqual([
      'All', 'Top', 'Left', 'Bottom', 'Right', 'Custom',
    ])
  } finally {
    rectEditor.dispose()
  }
})
