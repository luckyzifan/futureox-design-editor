// @vitest-environment jsdom
import { afterEach, expect, test } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Inspector } from './Inspector'
import { MultiStylePanel } from './MultiStylePanel'
import { Editor } from './engine'
import { dispatchEditorCommand } from './editor-commands'
import { blank, node, paint } from './model'
import { interfacePreference } from './interface-preference'
import { VectorEngine } from './generated/design-kernel/design_kernel'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | null = null
let host: HTMLDivElement | null = null

afterEach(() => {
  if (root) act(() => root!.unmount())
  root = null
  host?.remove()
  host = null
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
})

function mountInspector(editor: Editor) {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  act(() => {
    root!.render(<Inspector editor={editor} />)
  })
  return host
}

test('#1458: Chinese Figma inspector localizes blend modes (separating pass-through and normal) and boolean operations', () => {
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
  const doc = blank('Blend & Boolean')
  doc.schemaVersion = 4
  const a = node('rectangle', 0, 0, 80, 80)
  const b = node('ellipse', 30, 30, 80, 80)
  a.fills = [paint('#e85d4c')]
  b.fills = [paint('#3b82f6')]
  doc.nodes[a.id] = a
  doc.nodes[b.id] = b
  doc.pages[0].children = [a.id, b.id]

  const editor = new Editor(doc)
  editor.select([a.id, b.id])
  dispatchEditorCommand(editor, 'boolean-union')
  const container = mountInspector(editor)

  // #3518 + #8128: default blend mode is tucked behind the droplet icon until clicked, then renders AppSelect listbox.
  expect(container.querySelector('select[aria-label="混合模式"]')).toBeNull()
  expect(container.querySelector('button[aria-label="混合模式"]')).toBeNull()
  const droplet = container.querySelector<HTMLButtonElement>('[data-testid="appearance-blend-toggle"]')!
  expect(droplet).toBeTruthy()
  act(() => { droplet.click() })
  const blendTrigger = container.querySelector<HTMLButtonElement>('button[aria-label="混合模式"]')!
  expect(blendTrigger).toBeTruthy()
  expect(blendTrigger.getAttribute('role')).toBe('combobox')
  expect(blendTrigger.getAttribute('aria-haspopup')).toBe('listbox')
  act(() => { blendTrigger.click() })
  const blendMenu = document.querySelector<HTMLElement>('[role="listbox"][aria-label="混合模式"]')!
  expect(blendMenu).toBeTruthy()
  const blendOptionElements = [...blendMenu.querySelectorAll<HTMLButtonElement>('[role="option"]')]
  const blendOptions = blendOptionElements.map((o) => [o.dataset.value, o.textContent])
  expect(blendOptions[0]).toEqual(['pass-through', '穿透'])
  expect(blendOptions[1]).toEqual(['normal', '正常'])
  expect(blendOptions[2]).toEqual(['multiply', '正片叠底'])
  expect(blendOptions[3]).toEqual(['screen', '滤色'])
  expect(blendOptions[4]).toEqual(['overlay', '叠加'])
  // Every blend option is localized in Chinese (no raw ASCII kebab-case values).
  expect(blendOptions.every(([, text]) => text && !/^[a-z-]+$/.test(text))).toBe(true)

  // #3603 #3605 #4792: standard boolean operations use only the segmented strip;
  // the app listbox is reserved for compound paths and never duplicated below it.
  expect(container.querySelector('select[aria-label="布尔运算"]')).toBeNull()
  expect(container.querySelector('button[aria-label="布尔运算"]')).toBeNull()
  const boolStrip = [...container.querySelectorAll<HTMLButtonElement>('.boolean-op-strip button')]
  expect(boolStrip.map(button => [button.dataset.booleanOp, button.textContent])).toEqual([
    ['union', '联集'],
    ['subtract', '减去'],
    ['intersect', '相交'],
    ['exclude', '排除'],
  ])
  expect(boolStrip[0].getAttribute('aria-pressed')).toBe('true')

  // Switching to multiply updates the authored model and renders multiply compositing.
  act(() => { blendOptionElements[2].click() })
  const selectedId = editor.state.selection[0]
  expect(editor.state.doc.nodes[selectedId].blend).toBe('multiply')
  expect(container.querySelector<HTMLButtonElement>('button[aria-label="混合模式"]')!.textContent).toContain('正片叠底')

  // Verify English locale still shows English labels.
  act(() => interfacePreference.set({ locale: 'en', uiMode: 'figma' }))
  const enTrigger = container.querySelector<HTMLButtonElement>('button[aria-label="Blend mode"]')!
  expect(enTrigger).toBeTruthy()
  act(() => { enTrigger.click() })
  const enMenu = document.querySelector<HTMLElement>('[role="listbox"][aria-label="Blend mode"]')!
  expect([...enMenu.querySelectorAll<HTMLButtonElement>('[role="option"]')].slice(0, 3).map((o) => [o.dataset.value, o.textContent])).toEqual([
    ['pass-through', 'Pass through'],
    ['normal', 'Normal'],
    ['multiply', 'Multiply'],
  ])
})

test('#1462: Fill options expose visible gradient/image type selector and localized fill blend modes', () => {
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
  const doc = blank('Fill options')
  const ellipse = node('ellipse', 20, 20, 120, 120)
  ellipse.fills = [paint('#d9d9d9')]
  doc.nodes[ellipse.id] = ellipse
  doc.pages[0].children = [ellipse.id]

  const editor = new Editor(doc)
  editor.select([ellipse.id])
  const container = mountInspector(editor)

  // #8101: Solid fills collapse Fill type / Blend mode behind an inline options trigger instead of a second <details> row.
  expect(container.querySelector('details.paint-options')).toBeNull()
  const optionsToggle = container.querySelector<HTMLButtonElement>('[data-testid="paint-options-toggle"]')!
  expect(optionsToggle).toBeTruthy()
  act(() => { optionsToggle.click() })
  const optionsHost = () => (document.querySelector('.paint-options-popover') ?? container.querySelector('details.paint-options')) as HTMLElement
  expect(optionsHost()).toBeTruthy()
  // #3411: the fill type control is an in-app rounded listbox, not a native <select>.
  expect(optionsHost().querySelector('select[aria-label="填充类型"]')).toBeNull()
  const getKindTrigger = () => optionsHost().querySelector('button[aria-label="填充类型"]') as HTMLButtonElement
  const kindTrigger = getKindTrigger()
  expect(kindTrigger).toBeTruthy()
  expect(kindTrigger.getAttribute('aria-haspopup')).toBe('listbox')
  expect(kindTrigger.textContent).toContain('纯色')
  const openKinds = () => {
    const trigger = getKindTrigger()
    if (!document.querySelector('[role="listbox"][aria-label="填充类型"]')) act(() => { trigger.click() })
    const menu = document.querySelector<HTMLElement>('[role="listbox"][aria-label="填充类型"]')!
    expect(menu).toBeTruthy()
    return menu
  }
  const chooseKind = (value: string) => {
    const option = openKinds().querySelector<HTMLButtonElement>(`[role="option"][data-value="${value}"]`)!
    expect(option).toBeTruthy()
    act(() => { option.click() })
  }
  const kindOptions = [...openKinds().querySelectorAll<HTMLButtonElement>('[role="option"]')]
    .map((o) => [o.dataset.value, o.textContent])
  expect(kindOptions).toContainEqual(['solid', '纯色'])
  expect(kindOptions).toContainEqual(['linear', '线性渐变'])
  expect(kindOptions).toContainEqual(['radial', '径向渐变'])
  expect(kindOptions).toContainEqual(['angular', '角度渐变'])
  expect(kindOptions).toContainEqual(['diamond', '菱形渐变'])
  expect(kindOptions).toContainEqual(['image', '图片'])
  act(() => { getKindTrigger().click() })
  expect(document.querySelector('[role="listbox"][aria-label="填充类型"]')).toBeNull()

  // #3621: the fill blend mode is an in-app listbox, not a native <select>.
  expect(optionsHost().querySelector('select[aria-label="填充混合模式"]')).toBeNull()
  const fillBlend = optionsHost().querySelector<HTMLButtonElement>('button[aria-label="填充混合模式"]')!
  expect(fillBlend).toBeTruthy()
  expect(fillBlend.getAttribute('aria-haspopup')).toBe('listbox')
  expect(fillBlend.textContent).toContain('正常')
  act(() => { fillBlend.click() })
  const blendMenu = document.querySelector<HTMLElement>('[role="listbox"][aria-label="填充混合模式"]')!
  const blendOptions = [...blendMenu.querySelectorAll<HTMLButtonElement>('[role="option"]')]
  expect(blendOptions[0].textContent).toBe('正常')
  expect(blendOptions[1].textContent).toBe('正片叠底')
  act(() => { fillBlend.click() })
  expect(document.querySelector('[role="listbox"][aria-label="填充混合模式"]')).toBeNull()

  chooseKind('linear')
  expect(editor.state.doc.nodes[ellipse.id].fills[0].kind).toBe('linear')
  expect(editor.state.doc.nodes[ellipse.id].fills[0].stops).toHaveLength(2)

  chooseKind('image')
  expect(editor.state.doc.nodes[ellipse.id].fills[0].kind).toBe('image')
})

test('#1458: multiply blend mode changes composited pixels and MultiStylePanel localizes blend options', () => {
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
  const doc = blank('Multiply pixels')
  const base = node('rectangle', 0, 0, 64, 64)
  base.fills = [paint('#ff8080')]
  const top = node('rectangle', 0, 0, 64, 64)
  top.fills = [paint('#8080ff')]
  doc.nodes[base.id] = base
  doc.nodes[top.id] = top
  doc.pages[0].children = [base.id, top.id]

  const editor = new Editor(doc)
  editor.select([top.id])
  const container = mountInspector(editor)
  const droplet = container.querySelector<HTMLButtonElement>('[data-testid="appearance-blend-toggle"]')!
  act(() => { droplet.click() })
  const blendTrigger = container.querySelector<HTMLButtonElement>('button[aria-label="混合模式"]')!
  expect(blendTrigger.classList.contains('app-select-trigger')).toBe(true)
  act(() => { blendTrigger.click() })
  const multiply = document.querySelector<HTMLButtonElement>('[role="listbox"][aria-label="混合模式"] [role="option"][data-value="multiply"]')!
  act(() => { multiply.click() })
  expect(editor.state.doc.nodes[top.id].blend).toBe('multiply')

  const engine = new VectorEngine()
  engine.load_document(JSON.stringify(editor.state.doc))
  const rgba = engine.render_rgba(
    JSON.stringify({ pageId: editor.state.page, width: 64, height: 64, view: { x: 0, y: 0, zoom: 1 } }),
  )
  // Center pixel: #ff8080 (255,128,128) * #8080ff (128,128,255) -> ~(128, 64, 128), not normal (128, 128, 255).
  const at = (32 * 64 + 32) * 4
  expect(rgba[at]).toBeGreaterThan(120)
  expect(rgba[at]).toBeLessThan(136)
  expect(rgba[at + 1]).toBeGreaterThan(56)
  expect(rgba[at + 1]).toBeLessThan(72)
  expect(rgba[at + 2]).toBeGreaterThan(120)
  expect(rgba[at + 2]).toBeLessThan(136)

  act(() => {
    root!.render(<MultiStylePanel editor={editor} nodes={[editor.state.doc.nodes[base.id], editor.state.doc.nodes[top.id]]} field="fills" />)
  })
  expect(container.querySelector('select[aria-label="填充 1 混合模式"]')).toBeNull()
  const multiBlend = container.querySelector<HTMLButtonElement>('button[aria-label="填充 1 混合模式"]')!
  expect(multiBlend).toBeTruthy()
  expect(multiBlend.getAttribute('role')).toBe('combobox')
  act(() => { multiBlend.click() })
  const multiMenu = document.querySelector<HTMLElement>('[role="listbox"][aria-label="填充 1 混合模式"]')!
  const multiOptions = [...multiMenu.querySelectorAll<HTMLButtonElement>('[role="option"]')]
    .filter((o) => o.dataset.value).map((o) => [o.dataset.value, o.textContent])
  expect(multiOptions[0]).toEqual(['normal', '正常'])
  expect(multiOptions[1]).toEqual(['multiply', '正片叠底'])
})
