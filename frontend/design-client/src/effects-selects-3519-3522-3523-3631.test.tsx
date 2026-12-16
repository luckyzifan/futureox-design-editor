// @vitest-environment jsdom
// Regression coverage for Linux Sketch inspector effects listboxes
// (#3519 #3522 #3523 #3631):
// - #3519: the Sketch 模糊 row 「＋ 添加」 menu is an in-app AppSelect listbox
//   instead of an OS-drawn native <select>, and choosing a kind adds that
//   effect while the menu returns to 「＋ 添加」.
// - #3522: the Sketch 噪声与纹理 row 「＋ 添加」 menu is an in-app listbox and
//   adds noise or texture; it stays disabled at the 16-effect cap.
// - #3523: the Sketch 变换效果 row 「＋ 添加」 menu is an in-app listbox and
//   adds 3D transform / perspective with the existing disabled rules.
// - #3631: the Sketch 模糊类型 dropdown is an in-app listbox that switches the
//   blur kind and keeps the 图层模糊 / Layer blur naming.
// DOM contracts only: jsdom has no OS popup or layout engine, and no Linux
// Electron window or pixel acceptance was run.
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { Inspector } from './Inspector'
import { interfacePreference } from './interface-preference'
import { blank, effect, node, type DesignNode } from './model'
import { PendingEditContext } from './pending-edit-context'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | undefined
let host: HTMLDivElement | undefined
let editor: Editor | undefined

beforeEach(() => {
  document.body.replaceChildren()
  localStorage.clear()
  interfacePreference.reset()
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'sketch' })
})

afterEach(async () => {
  await act(async () => root?.unmount())
  root = undefined
  host?.remove()
  host = undefined
  editor?.dispose()
  editor = undefined
  interfacePreference.reset()
  localStorage.clear()
  document.body.replaceChildren()
  vi.restoreAllMocks()
})

async function mountInspector(target: DesignNode, locale: 'zh-CN' | 'en' = 'zh-CN') {
  const doc = blank('Effects selects')
  doc.nodes[target.id] = target
  doc.pages[0].children = [target.id]
  interfacePreference.set({ locale, uiMode: 'sketch' })
  editor = new Editor(doc)
  editor.select([target.id])
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => {
    root!.render(
      <PendingEditContext.Provider value={editor!}>
        <Inspector editor={editor!} />
      </PendingEditContext.Provider>,
    )
  })
  return { editor: editor!, host: host! }
}

function findTrigger(scope: ParentNode, label: string): HTMLButtonElement {
  const trigger = scope.querySelector<HTMLButtonElement>(`button[role="combobox"][aria-label="${label}"]`)
  expect(trigger, label).not.toBeNull()
  expect(trigger!.classList.contains('app-select-trigger')).toBe(true)
  expect(trigger!.getAttribute('aria-haspopup')).toBe('listbox')
  return trigger!
}

function appTrigger(scope: ParentNode, label: string): HTMLButtonElement {
  const trigger = findTrigger(scope, label)
  expect(trigger.getAttribute('aria-expanded')).toBe('false')
  return trigger
}

async function openSelect(trigger: HTMLButtonElement): Promise<HTMLElement> {
  await act(async () => { trigger.click() })
  expect(trigger.getAttribute('aria-expanded')).toBe('true')
  const menu = document.querySelector<HTMLElement>(`[role="listbox"][aria-label="${trigger.getAttribute('aria-label')}"]`)
  expect(menu).not.toBeNull()
  expect(menu!.classList.contains('app-select-menu')).toBe(true)
  return menu!
}

function optionPairs(menu: HTMLElement): [string | undefined, string | null][] {
  return [...menu.querySelectorAll<HTMLButtonElement>('[role="option"]')]
    .map(option => [option.dataset.value, option.textContent])
}

async function choose(trigger: HTMLButtonElement, value: string) {
  const menu = await openSelect(trigger)
  const option = menu.querySelector<HTMLButtonElement>(`[role="option"][data-value="${value}"]`)
  expect(option, value).not.toBeNull()
  expect(option!.disabled).toBe(false)
  await act(async () => { option!.click() })
  expect(document.querySelector(`[role="listbox"][aria-label="${trigger.getAttribute('aria-label')}"]`)).toBeNull()
}

async function pressEscape(scope: ParentNode, label: string): Promise<HTMLButtonElement> {
  const trigger = findTrigger(scope, label)
  expect(trigger.getAttribute('aria-expanded')).toBe('true')
  await act(async () => {
    trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
  })
  return trigger
}

test('#3519 Sketch blur add menu is an app listbox and adds the selected effect', async () => {
  const shape = node('rectangle', 0, 0, 120, 80)
  const { editor: ed, host } = await mountInspector(shape)
  expect(document.querySelector('select[aria-label="添加效果"]')).toBeNull()
  const section = host.querySelector('[data-property-section="blur"]')!
  const trigger = () => appTrigger(section, '添加效果')
  expect(trigger().textContent).toContain('＋ 添加')

  const first = trigger()
  const menu = await openSelect(first)
  expect(optionPairs(menu)).toEqual([
    ['', '＋ 添加'],
    ['fade', '淡化'],
    ['gaussian-blur', '图层模糊'],
    ['motion-blur', '运动和缩放模糊'],
    ['background-blur', '背景模糊'],
    ['glass', '玻璃'],
  ])
  expect(menu.querySelector('[role="option"][data-value=""]')?.getAttribute('aria-selected')).toBe('true')

  // Escape closes without adding an effect or changing history.
  const escaped = await pressEscape(section, '添加效果')
  expect(document.querySelector('[role="listbox"][aria-label="添加效果"]')).toBeNull()
  expect(document.activeElement).toBe(escaped)
  expect(ed.state.doc.nodes[shape.id].effects).toHaveLength(0)
  expect(ed.state.version).toBe(0)

  // Clicking the open trigger again dismisses it without adding an effect.
  const second = trigger()
  await openSelect(second)
  await act(async () => { second.click() })
  expect(document.querySelector('[role="listbox"][aria-label="添加效果"]')).toBeNull()
  expect(ed.state.doc.nodes[shape.id].effects).toHaveLength(0)
  expect(ed.state.version).toBe(0)

  await choose(trigger(), 'motion-blur')
  expect(ed.state.doc.nodes[shape.id].effects).toMatchObject([{ kind: 'motion-blur', radius: 10 }])
  expect(trigger().textContent).toContain('＋ 添加')

  // A second blur-family option is disabled; fade remains selectable.
  const afterBlur = trigger()
  const afterMenu = await openSelect(afterBlur)
  for (const value of ['gaussian-blur', 'motion-blur', 'background-blur', 'glass']) {
    expect(afterMenu.querySelector<HTMLButtonElement>(`[role="option"][data-value="${value}"]`)!.disabled, value).toBe(true)
  }
  expect(afterMenu.querySelector<HTMLButtonElement>('[role="option"][data-value="fade"]')!.disabled).toBe(false)
  await act(async () => { afterMenu.querySelector<HTMLButtonElement>('[role="option"][data-value="fade"]')!.click() })
  expect(ed.state.doc.nodes[shape.id].sketchFade?.enabled).toBe(true)

  const fadeMenu = await openSelect(trigger())
  expect(fadeMenu.querySelector<HTMLButtonElement>('[role="option"][data-value="fade"]')!.disabled).toBe(true)
  // The active fade editor owns Escape, so dismiss this menu via the trigger.
  const effectsBeforeDismiss = ed.state.doc.nodes[shape.id].effects.length
  await act(async () => { findTrigger(section, '添加效果').click() })
  expect(document.querySelector('[role="listbox"][aria-label="添加效果"]')).toBeNull()
  expect(ed.state.doc.nodes[shape.id].effects).toHaveLength(effectsBeforeDismiss)
})

test('#3522 Sketch noise and texture add menu is an app listbox and adds both effects', async () => {
  const shape = node('rectangle', 0, 0, 120, 80)
  const { editor: ed, host } = await mountInspector(shape)
  expect(document.querySelector('select[aria-label="添加噪声或纹理"]')).toBeNull()
  const section = host.querySelector('[data-property-section="noise-texture"]')!
  const trigger = () => appTrigger(section, '添加噪声或纹理')
  expect(trigger().textContent).toContain('＋ 添加')

  const first = trigger()
  const menu = await openSelect(first)
  expect(optionPairs(menu)).toEqual([['', '＋ 添加'], ['noise', '噪声'], ['texture', '纹理']])
  expect(menu.querySelector('[role="option"][data-value=""]')?.getAttribute('aria-selected')).toBe('true')

  const escaped = await pressEscape(section, '添加噪声或纹理')
  expect(document.querySelector('[role="listbox"][aria-label="添加噪声或纹理"]')).toBeNull()
  expect(document.activeElement).toBe(escaped)
  expect(ed.state.doc.nodes[shape.id].effects).toHaveLength(0)
  expect(ed.state.version).toBe(0)

  const second = trigger()
  await openSelect(second)
  await act(async () => { second.click() })
  expect(document.querySelector('[role="listbox"][aria-label="添加噪声或纹理"]')).toBeNull()
  expect(ed.state.doc.nodes[shape.id].effects).toHaveLength(0)
  expect(ed.state.version).toBe(0)

  await choose(trigger(), 'noise')
  expect(ed.state.doc.nodes[shape.id].effects.map(fx => fx.kind)).toEqual(['noise'])
  expect(host.querySelector('[data-property-section="noise-texture"]')?.textContent).not.toContain('无噪声或纹理')
  expect(trigger().textContent).toContain('＋ 添加')

  await choose(trigger(), 'texture')
  expect(ed.state.doc.nodes[shape.id].effects.map(fx => fx.kind)).toEqual(['noise', 'texture'])
  expect(trigger().textContent).toContain('＋ 添加')
})

test('#3522 Sketch noise and texture add menu stays disabled at the 16 effect cap', async () => {
  const shape = node('rectangle', 0, 0, 120, 80)
  shape.effects = Array.from({ length: 16 }, () => effect('shadow'))
  const { host } = await mountInspector(shape)
  const trigger = appTrigger(host.querySelector('[data-property-section="noise-texture"]')!, '添加噪声或纹理')
  expect(trigger.disabled).toBe(true)
  await act(async () => { trigger.click() })
  expect(document.querySelector('[role="listbox"][aria-label="添加噪声或纹理"]')).toBeNull()
})

test('#3523 Sketch transform effects add menu is an app listbox and adds 3D transform', async () => {
  const shape = node('rectangle', 0, 0, 120, 80)
  const { editor: ed, host } = await mountInspector(shape)
  expect(document.querySelector('select[aria-label="添加 3D 效果"]')).toBeNull()
  const section = host.querySelector('[data-property-section="spatial-effects"]')!
  expect(section.querySelector('.app-select.sketch-effects-add-select > button.app-select-trigger')).not.toBeNull()
  const trigger = () => appTrigger(section, '添加 3D 效果')
  expect(trigger().textContent).toContain('＋ 添加')

  const first = trigger()
  const menu = await openSelect(first)
  expect(optionPairs(menu)).toEqual([['', '＋ 添加'], ['pose', '3D 变换'], ['perspective', '透视']])
  expect(menu.querySelector<HTMLButtonElement>('[role="option"][data-value="pose"]')!.disabled).toBe(false)
  expect(menu.querySelector<HTMLButtonElement>('[role="option"][data-value="perspective"]')!.disabled).toBe(true)

  const escaped = await pressEscape(section, '添加 3D 效果')
  expect(document.querySelector('[role="listbox"][aria-label="添加 3D 效果"]')).toBeNull()
  expect(document.activeElement).toBe(escaped)
  expect(ed.state.doc.nodes[shape.id].spatial).toBeUndefined()
  expect(ed.state.version).toBe(0)

  const second = trigger()
  await openSelect(second)
  await act(async () => { second.click() })
  expect(document.querySelector('[role="listbox"][aria-label="添加 3D 效果"]')).toBeNull()
  expect(ed.state.doc.nodes[shape.id].spatial).toBeUndefined()
  expect(ed.state.version).toBe(0)

  await choose(trigger(), 'pose')
  expect(ed.state.doc.nodes[shape.id].spatial?.pose).toMatchObject({
    rotateX: 0, rotateY: 0, rotateZ: 0, visible: true,
  })
  expect(trigger().textContent).toContain('＋ 添加')

  const afterMenu = await openSelect(trigger())
  expect(afterMenu.querySelector<HTMLButtonElement>('[role="option"][data-value="pose"]')!.disabled).toBe(true)
  expect(afterMenu.querySelector<HTMLButtonElement>('[role="option"][data-value="perspective"]')!.disabled).toBe(true)
  await pressEscape(section, '添加 3D 效果')
})

test('#3523 Sketch transform effects perspective stays available for frames', async () => {
  const frame = node('frame', 0, 0, 160, 120)
  const { editor: ed, host } = await mountInspector(frame)
  const trigger = () => appTrigger(host.querySelector('[data-property-section="spatial-effects"]')!, '添加 3D 效果')
  const t = trigger()
  const menu = await openSelect(t)
  expect(menu.querySelector<HTMLButtonElement>('[role="option"][data-value="perspective"]')!.disabled).toBe(false)
  await act(async () => { menu.querySelector<HTMLButtonElement>('[role="option"][data-value="perspective"]')!.click() })
  expect(ed.state.doc.nodes[frame.id].spatial?.perspective).toMatchObject({ visible: true })
})

test('#3631 Sketch blur type dropdown is an app listbox and switches the blur kind', async () => {
  const shape = node('rectangle', 0, 0, 120, 80)
  shape.effects = [effect('gaussian-blur')]
  const { editor: ed, host } = await mountInspector(shape)
  expect(document.querySelector('select[aria-label="模糊类型"]')).toBeNull()
  const entry = host.querySelector('.sketch-blur-entry')!
  const trigger = () => appTrigger(entry, '模糊类型')
  expect(trigger().textContent).toContain('图层模糊')

  const first = trigger()
  const menu = await openSelect(first)
  expect(optionPairs(menu)).toEqual([
    ['gaussian-blur', '图层模糊'],
    ['motion-blur', '动感模糊'],
    ['zoom-blur', '缩放模糊'],
    ['background-blur', '背景模糊'],
  ])
  expect(menu.querySelector('[role="option"][data-value="gaussian-blur"]')?.getAttribute('aria-selected')).toBe('true')

  const escaped = await pressEscape(entry, '模糊类型')
  expect(document.querySelector('[role="listbox"][aria-label="模糊类型"]')).toBeNull()
  expect(document.activeElement).toBe(escaped)
  expect(ed.state.doc.nodes[shape.id].effects[0].kind).toBe('gaussian-blur')
  expect(ed.state.version).toBe(0)

  const second = trigger()
  await openSelect(second)
  await act(async () => { second.click() })
  expect(document.querySelector('[role="listbox"][aria-label="模糊类型"]')).toBeNull()
  expect(ed.state.doc.nodes[shape.id].effects[0].kind).toBe('gaussian-blur')
  expect(ed.state.version).toBe(0)

  await choose(trigger(), 'zoom-blur')
  expect(ed.state.doc.nodes[shape.id].effects[0].kind).toBe('zoom-blur')
  expect(ed.state.doc.schemaVersion).toBeGreaterThanOrEqual(19)
  expect(trigger().textContent).toContain('缩放模糊')
})

test('#3519 #3522 #3523 #3631 en locale keeps English labels for the Sketch effects listboxes', async () => {
  const shape = node('rectangle', 0, 0, 120, 80)
  shape.effects = [effect('gaussian-blur')]
  const { host } = await mountInspector(shape, 'en')
  expect(document.querySelector('select[aria-label="Add effect"]')).toBeNull()
  expect(document.querySelector('select[aria-label="Blur type"]')).toBeNull()
  expect(document.querySelector('select[aria-label="Add Noise or Texture"]')).toBeNull()
  expect(document.querySelector('select[aria-label="Add 3D effect"]')).toBeNull()

  const blurSection = host.querySelector('[data-property-section="blur"]')!
  const blurTrigger = () => appTrigger(blurSection, 'Add effect')
  const blurMenu = await openSelect(blurTrigger())
  expect(optionPairs(blurMenu)).toEqual([
    ['', '＋ Add'],
    ['fade', 'Fade'],
    ['gaussian-blur', 'Layer blur'],
    ['motion-blur', 'Motion & Zoom Blur'],
    ['background-blur', 'Background blur'],
    ['glass', 'Glass'],
  ])
  await pressEscape(blurSection, 'Add effect')
  expect(document.querySelector('[role="listbox"][aria-label="Add effect"]')).toBeNull()

  const entry = host.querySelector('.sketch-blur-entry')!
  const typeTrigger = appTrigger(entry, 'Blur type')
  expect(typeTrigger.textContent).toContain('Layer blur')
  const typeMenu = await openSelect(typeTrigger)
  expect(optionPairs(typeMenu)).toEqual([
    ['gaussian-blur', 'Layer blur'],
    ['motion-blur', 'Motion Blur'],
    ['zoom-blur', 'Zoom Blur'],
    ['background-blur', 'Background Blur'],
  ])
  await pressEscape(entry, 'Blur type')
  expect(document.querySelector('[role="listbox"][aria-label="Blur type"]')).toBeNull()

  const noiseSection = host.querySelector('[data-property-section="noise-texture"]')!
  const noiseTrigger = appTrigger(noiseSection, 'Add Noise or Texture')
  const noiseMenu = await openSelect(noiseTrigger)
  expect(optionPairs(noiseMenu)).toEqual([['', '＋ Add'], ['noise', 'Noise'], ['texture', 'Texture']])
  await pressEscape(noiseSection, 'Add Noise or Texture')
  expect(document.querySelector('[role="listbox"][aria-label="Add Noise or Texture"]')).toBeNull()

  const spatialSection = host.querySelector('[data-property-section="spatial-effects"]')!
  const spatialTrigger = appTrigger(spatialSection, 'Add 3D effect')
  const spatialMenu = await openSelect(spatialTrigger)
  expect(optionPairs(spatialMenu)).toEqual([['', '＋ Add'], ['pose', '3D transform'], ['perspective', 'Perspective']])
  await pressEscape(spatialSection, 'Add 3D effect')
  expect(document.querySelector('[role="listbox"][aria-label="Add 3D effect"]')).toBeNull()
})
