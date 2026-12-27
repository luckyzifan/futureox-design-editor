// @vitest-environment jsdom
// Regression coverage for GitHub issue #5877: Sketch Option-click headers and
// row detail parity for Glass shadows are covered separately in Rust.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { Inspector } from './Inspector'
import { interfacePreference } from './interface-preference'
import { blendModeLabel } from './property-interface-messages'
import { blank, effect, node, paint, type DesignDocument, type DesignNode } from './model'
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

async function mount(target: DesignNode, mutate?: (doc: DesignDocument) => void) {
  const doc = blank('Issue 5877')
  doc.nodes[target.id] = target
  doc.pages[0].children = [target.id]
  mutate?.(doc)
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

async function holdOption() {
  await act(async () => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Alt', code: 'AltLeft', altKey: true, bubbles: true }))
  })
}

function dragData() {
  const values = new Map<string, string>()
  const types: string[] = []
  return {
    effectAllowed: '',
    dropEffect: '',
    types,
    setData(type: string, value: string) {
      values.set(type, value)
      if (!types.includes(type)) types.push(type)
    },
    getData(type: string) { return values.get(type) ?? '' },
  }
}

function fireDrag(target: Element, type: string, data: ReturnType<typeof dragData>) {
  const event = new Event(type, { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'dataTransfer', { value: data })
  target.dispatchEvent(event)
}

test('#5877 Option swaps blur and noise headers to one in-place minus and removes only each section stack', async () => {
  const shape = node('rectangle', 0, 0, 120, 80)
  const blur = effect('gaussian-blur')
  const shadow = effect('shadow')
  const noise = effect('noise')
  const texture = effect('texture')
  shape.effects = [blur, shadow, noise, texture]
  const { editor: ed, host: element } = await mount(shape)
  const blurSection = () => element.querySelector<HTMLElement>('[data-property-section="blur"]')!
  const noiseSection = () => element.querySelector<HTMLElement>('[data-property-section="noise-texture"]')!
  expect(blurSection().querySelector('button[aria-label="添加效果"]')).not.toBeNull()
  expect(noiseSection().querySelector('button[aria-label="添加噪声或纹理"]')).not.toBeNull()

  await holdOption()
  expect(blurSection().querySelector('button[aria-label="添加效果"]')).toBeNull()
  expect(blurSection().querySelectorAll('button[aria-label="移除全部效果"]')).toHaveLength(0)
  const removeBlur = blurSection().querySelectorAll<HTMLButtonElement>('button[aria-label="移除模糊"]')
  expect(removeBlur).toHaveLength(1)
  expect(removeBlur[0].disabled).toBe(false)
  const removeNoise = noiseSection().querySelectorAll<HTMLButtonElement>('button[aria-label="移除噪声与纹理"]')
  expect(noiseSection().querySelector('button[aria-label="添加噪声或纹理"]')).toBeNull()
  expect(removeNoise).toHaveLength(1)
  expect(removeNoise[0].disabled).toBe(false)

  await act(async () => removeBlur[0].click())
  expect(ed.state.doc.nodes[shape.id].effects.map(fx => fx.kind)).toEqual(['shadow', 'noise', 'texture'])
  await act(async () => removeNoise[0].click())
  expect(ed.state.doc.nodes[shape.id].effects.map(fx => fx.kind)).toEqual(['shadow'])
  expect(blurSection().querySelector<HTMLButtonElement>('button[aria-label="移除模糊"]')!.disabled).toBe(true)
  // On-demand (#8137): empty Noise & Texture section unmounts once all noise/texture effects are removed.
  expect(element.querySelector('[data-property-section="noise-texture"]')).toBeNull()
})

test('#5877 Tints and Noise/Texture rows expose blend badges and drag grips', async () => {
  const group = node('group', 0, 0, 160, 120)
  const tintA = { ...paint('#112233'), blend: 'multiply' as const }
  const tintB = paint('#445566')
  group.fills = [tintA, tintB]
  group.effects = [effect('noise'), effect('texture')]
  group.effects[0].blend = 'screen'
  group.effects[1].blend = 'overlay'
  const { host: element } = await mount(group)

  const tints = element.querySelector<HTMLElement>('[data-property-section="tints"]')!
  const tintRows = [...tints.querySelectorAll<HTMLElement>('.sketch-style-row')]
  expect(tintRows).toHaveLength(2)
  expect(tintRows.every(row => row.querySelector('.sketch-style-grip') !== null)).toBe(true)
  expect(tintRows[0].querySelector('.sketch-style-blend-badge')?.getAttribute('aria-label'))
    .toBe(blendModeLabel('multiply', 'zh-CN'))
  expect(tintRows[1].querySelector('.sketch-style-blend-badge')).toBeNull()

  const noiseSection = element.querySelector<HTMLElement>('[data-property-section="noise-texture"]')!
  const effectRows = [...noiseSection.querySelectorAll<HTMLElement>('.sketch-style-row')]
  expect(effectRows).toHaveLength(2)
  expect(effectRows.every(row => row.querySelector('.sketch-style-grip') !== null)).toBe(true)
  expect(effectRows[0].querySelector('.sketch-style-blend-badge')?.getAttribute('aria-label'))
    .toBe(blendModeLabel('screen', 'zh-CN'))
  expect(effectRows[1].querySelector('.sketch-style-blend-badge')?.getAttribute('aria-label'))
    .toBe(blendModeLabel('overlay', 'zh-CN'))

  const data = dragData()
  await act(async () => {
    fireDrag(effectRows[0].querySelector('.sketch-style-grip')!, 'dragstart', data)
    fireDrag(effectRows[1], 'dragover', data)
    fireDrag(effectRows[1], 'drop', data)
  })
  expect(editor!.state.doc.nodes[group.id].effects.map(fx => fx.kind)).toEqual(['texture', 'noise'])
})
