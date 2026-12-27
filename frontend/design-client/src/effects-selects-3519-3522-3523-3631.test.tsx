// @vitest-environment jsdom
// Regression coverage for Linux Sketch inspector effects listboxes
// (#3519 #3522 #3523 #3631):
// - #3519: the Sketch Blur row "+ Add" menu is an in-app AppSelect listbox
//   instead of an OS-drawn native <select>, and choosing a kind adds that
//   effect while the menu returns to "+ Add".
// - #3522: the Sketch Noise & Texture row "+ Add" menu is an in-app listbox and
//   adds noise or texture; it stays disabled at the trusted resource effect cap.
// - #3523 / #6064: Sketch must not expose Figma-only 3D transform or perspective controls.
// - #3631: the Sketch Blur Type dropdown is an in-app listbox that switches the
//   blur kind and keeps the Layer blur naming.
// DOM contracts only: jsdom has no OS popup or layout engine, and no Linux
// Electron window or pixel acceptance was run.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { Inspector } from './Inspector'
import { interfacePreference } from './interface-preference'
import { blank, effect, node, type DesignNode } from './model'
import { PendingEditContext } from './pending-edit-context'
import { resourceLimits } from './resource-budget'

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
    ['fade', '渐隐'],
    ['gaussian-blur', '图层模糊'],
    ['motion-blur', '运动和缩放模糊'],
    ['background-blur', '背景模糊'],
    ['glass', '玻璃'],
    ['noise', '噪声'],
    ['texture', '纹理'],
    ['color-controls', '色彩调整'],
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

  // Current Sketch behavior allows multiple blur rows. Exercise actual addition
  // instead of treating the legacy single-blur limitation as an invariant.
  const afterBlur = trigger()
  const afterMenu = await openSelect(afterBlur)
  for (const value of ['gaussian-blur', 'motion-blur', 'background-blur', 'glass']) {
    expect(afterMenu.querySelector<HTMLButtonElement>(`[role="option"][data-value="${value}"]`)!.disabled, value).toBe(false)
  }
  await act(async () => { afterMenu.querySelector<HTMLButtonElement>('[role="option"][data-value="gaussian-blur"]')!.click() })
  expect(ed.state.doc.nodes[shape.id].effects.map(fx => fx.kind)).toEqual(['motion-blur', 'gaussian-blur'])
  await choose(trigger(), 'fade')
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
  // On-demand (#8137): empty shape omits placeholder Noise & Texture section until added via Effects +.
  expect(host.querySelector('[data-property-section="noise-texture"]')).toBeNull()
  const effectsSection = host.querySelector('[data-property-section="blur"]')!
  await choose(appTrigger(effectsSection, '添加效果'), 'noise')
  expect(ed.state.doc.nodes[shape.id].effects.map(fx => fx.kind)).toEqual(['noise'])

  expect(document.querySelector('select[aria-label="添加噪声或纹理"]')).toBeNull()
  const section = host.querySelector('[data-property-section="noise-texture"]')!
  const trigger = () => appTrigger(section, '添加噪声或纹理')
  expect(trigger().textContent).toContain('＋ 添加')

  const first = trigger()
  const menu = await openSelect(first)
  expect(optionPairs(menu)).toEqual([['', '＋ 添加'], ['noise', '噪声'], ['texture', '纹理']])
  expect(menu.querySelector('[role="option"][data-value=""]')?.getAttribute('aria-selected')).toBe('true')

  const versionBeforeEscape = ed.state.version
  const escaped = await pressEscape(section, '添加噪声或纹理')
  expect(document.querySelector('[role="listbox"][aria-label="添加噪声或纹理"]')).toBeNull()
  expect(document.activeElement).toBe(escaped)
  expect(ed.state.doc.nodes[shape.id].effects).toHaveLength(1)
  expect(ed.state.version).toBe(versionBeforeEscape)

  const second = trigger()
  await openSelect(second)
  await act(async () => { second.click() })
  expect(document.querySelector('[role="listbox"][aria-label="添加噪声或纹理"]')).toBeNull()
  expect(ed.state.doc.nodes[shape.id].effects).toHaveLength(1)
  expect(ed.state.version).toBe(versionBeforeEscape)

  expect(host.querySelector('[data-property-section="noise-texture"]')?.textContent).not.toContain('无噪声或纹理')
  await choose(trigger(), 'texture')
  expect(ed.state.doc.nodes[shape.id].effects.map(fx => fx.kind)).toEqual(['noise', 'texture'])
  expect(trigger().textContent).toContain('＋ 添加')
})

test('#3522 Sketch noise and texture add menu stays disabled at the trusted resource effect cap', async () => {
  const shape = node('rectangle', 0, 0, 120, 80)
  const cap = resourceLimits().maxEffectsPerLayer
  shape.effects = [effect('noise'), ...Array.from({ length: cap - 1 }, () => effect('shadow'))]
  const { host } = await mountInspector(shape)
  const trigger = appTrigger(host.querySelector('[data-property-section="noise-texture"]')!, '添加噪声或纹理')
  expect(trigger.disabled).toBe(true)
  await act(async () => { trigger.click() })
  expect(document.querySelector('[role="listbox"][aria-label="添加噪声或纹理"]')).toBeNull()
})

test('#3523 / #6064 Sketch hides Figma-only 3D transform creation for shapes', async () => {
  const shape = node('rectangle', 0, 0, 120, 80)
  const { editor: ed, host } = await mountInspector(shape)
  expect(host.querySelector('[data-property-section="spatial-effects"]')).toBeNull()
  expect(host.querySelector('[aria-label="添加 3D 效果"]')).toBeNull()
  expect(ed.state.doc.nodes[shape.id].spatial).toBeUndefined()
  expect(ed.state.version).toBe(0)
})

test('#3523 / #6064 Sketch hides Figma-only perspective creation for frames', async () => {
  const frame = node('frame', 0, 0, 160, 120)
  const { editor: ed, host } = await mountInspector(frame)
  expect(host.querySelector('[data-property-section="spatial-effects"]')).toBeNull()
  expect(host.querySelector('[aria-label="添加 3D 效果"]')).toBeNull()
  expect(ed.state.doc.nodes[frame.id].spatial).toBeUndefined()
  expect(ed.state.version).toBe(0)
})

test('#3631 Sketch blur type dropdown lives in the blur popover header as an app listbox and switches the blur kind', async () => {
  const shape = node('rectangle', 0, 0, 120, 80)
  shape.effects = [effect('gaussian-blur')]
  const { editor: ed, host } = await mountInspector(shape)
  expect(document.querySelector('select[aria-label="模糊类型"]')).toBeNull()
  const entry = host.querySelector('.sketch-blur-entry')!
  // #8137: no duplicate inline blur-type dropdown above the trigger row.
  expect(entry.querySelector('button[role="combobox"][aria-label="模糊类型"]')).toBeNull()
  await act(async () => { entry.querySelector<HTMLButtonElement>('.blur-settings-trigger')!.click() })
  const popover = entry.querySelector<HTMLElement>('.blur-settings-popover')!
  const trigger = () => appTrigger(popover, '模糊类型')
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

  const escaped = await pressEscape(popover, '模糊类型')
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
  shape.effects = [effect('gaussian-blur'), effect('noise')]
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
    ['noise', 'Noise'],
    ['texture', 'Texture'],
    ['color-controls', 'Color Adjust'],
  ])
  await pressEscape(blurSection, 'Add effect')
  expect(document.querySelector('[role="listbox"][aria-label="Add effect"]')).toBeNull()

  const entry = host.querySelector('.sketch-blur-entry')!
  await act(async () => { entry.querySelector<HTMLButtonElement>('.blur-settings-trigger')!.click() })
  const popover = entry.querySelector<HTMLElement>('.blur-settings-popover')!
  const typeTrigger = appTrigger(popover, 'Blur type')
  expect(typeTrigger.textContent).toContain('Layer blur')
  const typeMenu = await openSelect(typeTrigger)
  expect(optionPairs(typeMenu)).toEqual([
    ['gaussian-blur', 'Layer blur'],
    ['motion-blur', 'Motion Blur'],
    ['zoom-blur', 'Zoom Blur'],
    ['background-blur', 'Background Blur'],
  ])
  await pressEscape(popover, 'Blur type')
  expect(document.querySelector('[role="listbox"][aria-label="Blur type"]')).toBeNull()

  const noiseSection = host.querySelector('[data-property-section="noise-texture"]')!
  const noiseTrigger = appTrigger(noiseSection, 'Add Noise or Texture')
  const noiseMenu = await openSelect(noiseTrigger)
  expect(optionPairs(noiseMenu)).toEqual([['', '＋ Add'], ['noise', 'Noise'], ['texture', 'Texture']])
  await pressEscape(noiseSection, 'Add Noise or Texture')
  expect(document.querySelector('[role="listbox"][aria-label="Add Noise or Texture"]')).toBeNull()

  expect(host.querySelector('[data-property-section="spatial-effects"]')).toBeNull()
  expect(host.querySelector('[aria-label="Add 3D effect"]')).toBeNull()

})
