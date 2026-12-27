// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, test } from 'vitest'
import { commandSearchEntries, filterCommandSearch, runCommandSearch } from './command-search'
import { Editor } from './engine'
import { Inspector } from './Inspector'
import { interfacePreference } from './interface-preference'
import { blank, effect, node } from './model'
import { OPEN_PLUGINS_EVENT } from './plugins/open-plugins'
import { PendingEditContext } from './pending-edit-context'
import type { ShortcutContext } from './shortcut-profiles'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const figmaCtx: ShortcutContext = { uiMode: 'figma', profile: 'figma-like', platform: 'mac' }

afterEach(() => {
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  document.body.innerHTML = ''
})

test('issue #1910: Quick Actions indexes effects (blur/shadow/glass), style fills/strokes, view toggles, and plugins', async () => {
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  const doc = blank()
  const rect = node('rectangle', 10, 20, 120, 80)
  doc.nodes[rect.id] = rect
  doc.pages[0].children.push(rect.id)
  const editor = new Editor(doc)
  editor.select([rect.id])

  let pluginEvents = 0
  const onPlugin = () => { pluginEvents++ }
  window.addEventListener(OPEN_PLUGINS_EVENT, onPlugin)
  try {
    const entries = commandSearchEntries(editor, figmaCtx, 'zh-CN')

    const blurHits = filterCommandSearch(entries, '模糊')
    expect(blurHits.some(e => e.id === 'effect-add-layer-blur')).toBe(true)
    expect(blurHits.some(e => e.id === 'effect-add-background-blur')).toBe(true)

    const shadowHits = filterCommandSearch(entries, '投影')
    expect(shadowHits.some(e => e.id === 'effect-add-drop-shadow')).toBe(true)

    const glassHits = filterCommandSearch(entries, '玻璃')
    expect(glassHits.some(e => e.id === 'effect-add-glass')).toBe(true)

    const viewHits = filterCommandSearch(entries, '标尺')
    expect(viewHits.some(e => e.id === 'toggle-rulers')).toBe(true)

    const pluginHits = filterCommandSearch(entries, '插件')
    expect(pluginHits.some(e => e.id === 'open-plugins')).toBe(true)

    await runCommandSearch(editor, blurHits.find(e => e.id === 'effect-add-layer-blur')!, figmaCtx)
    expect(editor.state.doc.nodes[rect.id].effects.some(fx => fx.kind === 'blur')).toBe(true)

    await runCommandSearch(editor, shadowHits.find(e => e.id === 'effect-add-drop-shadow')!, figmaCtx)
    expect(editor.state.doc.nodes[rect.id].effects.some(fx => fx.kind === 'shadow')).toBe(true)

    const addStroke = entries.find(e => e.id === 'style-add-stroke')!
    await runCommandSearch(editor, addStroke, figmaCtx)
    expect(editor.state.doc.nodes[rect.id].strokes.length).toBe(1)

    await runCommandSearch(editor, pluginHits.find(e => e.id === 'open-plugins')!, figmaCtx)
    expect(pluginEvents).toBe(1)
  } finally {
    window.removeEventListener(OPEN_PLUGINS_EVENT, onPlugin)
    editor.dispose()
  }
})

test('issue #1907 & #1891: Inspector shows open Figma constraint diagram, shadow blend & behind-transparent toggle, and fill popover blend selector', () => {
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  const doc = blank()
  const frame = node('frame', 0, 0, 300, 200)
  const child = node('rectangle', 40, 30, 100, 60)
  child.effects = [effect('shadow')]
  frame.children = [child.id]
  doc.nodes[frame.id] = frame
  doc.nodes[child.id] = child
  doc.pages[0].children = [frame.id]

  const editor = new Editor(doc)
  editor.select([child.id])
  const mount = document.createElement('div')
  document.body.appendChild(mount)
  const root = createRoot(mount)

  try {
    act(() => { root.render(<PendingEditContext.Provider value={editor}><Inspector editor={editor} /></PendingEditContext.Provider>) })

    // #1907: Constraints diagram is immediately open in Figma mode for a frame child.
    const disclosure = mount.querySelector<HTMLDetailsElement>('details.figma-constraints-disclosure')
    expect(disclosure).not.toBeNull()
    expect(disclosure!.open).toBe(true)
    expect(mount.querySelector('.constraint-box')).not.toBeNull()

    // #1907 / #8190: Drop shadow opens left settings popover with effect blend mode and Show behind transparent areas.
    const shadowTrigger = mount.querySelector<HTMLButtonElement>('[data-testid="figma-effect-settings-trigger"]')!
    expect(shadowTrigger).not.toBeNull()
    act(() => { shadowTrigger.click() })
    const effectBlend = mount.querySelector<HTMLButtonElement>('button[aria-label="效果混合模式"]')!
    expect(effectBlend).not.toBeNull()
    act(() => { effectBlend.click() })
    act(() => {
      document.querySelector<HTMLButtonElement>('[role="listbox"][aria-label="效果混合模式"] [role="option"][data-value="multiply"]')!.click()
    })
    expect(editor.state.doc.nodes[child.id].effects[0].blend).toBe('multiply')

    const behindToggle = mount.querySelector<HTMLInputElement>('input[aria-label="透明区域后显示"]')!
    expect(behindToggle).not.toBeNull()
    expect(behindToggle.checked).toBe(true)
    act(() => { behindToggle.click() })
    expect(editor.state.doc.nodes[child.id].effects[0].showShadowBehindNode).toBe(false)
    expect(editor.state.doc.nodes[child.id].effects[0].shadowKnockout).toBeUndefined()
    act(() => { behindToggle.click() })
    expect(editor.state.doc.nodes[child.id].effects[0].showShadowBehindNode).toBe(true)
    expect(editor.state.doc.nodes[child.id].effects[0].shadowKnockout).toBeUndefined()

    // #1891: Solid fill ColorPickerPopover exposes fill blend mode selector in Figma mode.
    const swatch = mount.querySelector<HTMLButtonElement>('[data-property-section="fill"] .color-swatch-trigger')!
    expect(swatch).not.toBeNull()
    act(() => { swatch.click() })
    const popoverBlend = document.body.querySelector<HTMLButtonElement>('[data-color-popover-blend] [data-testid="color-picker-blend"]')!
    expect(popoverBlend).not.toBeNull()
    expect(document.body.querySelector('[data-color-popover-blend] select')).toBeNull()
    act(() => { popoverBlend.click() })
    const screenOption = document.body.querySelector<HTMLButtonElement>('[data-testid="color-picker-blend-menu"] [data-value="screen"]')!
    expect(screenOption).not.toBeNull()
    act(() => { screenOption.click() })
    expect(editor.state.doc.nodes[child.id].fills[0].blend).toBe('screen')
  } finally {
    act(() => { root.unmount() })
    editor.dispose()
  }
})
