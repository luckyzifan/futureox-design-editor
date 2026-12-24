// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { Layers } from './Layers'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { blank, node } from './model'
import { shortcutPreference } from './shortcut-preference'
import { resolveShortcut, type ShortcutContext, type ShortcutKey } from './shortcut-profiles'
import { sketchTextStyleInsertionChord } from './sketch-insertion-shortcut'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const originalPlatform = Object.getOwnPropertyDescriptor(navigator, 'platform')
let root: Root | undefined
let host: HTMLDivElement | undefined
let editor: Editor | undefined

function setPlatform(value: string) {
  Object.defineProperty(navigator, 'platform', { configurable: true, value })
}
function key(value: string, code: string, overrides: Partial<ShortcutKey> = {}): ShortcutKey {
  return {
    key: value, code, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false,
    repeat: false, isComposing: false, defaultPrevented: false, ...overrides,
  }
}

beforeEach(() => {
  interfacePreference.reset()
  shortcutPreference.reset()
})

afterEach(async () => {
  if (root) await act(async () => root!.unmount())
  root = undefined
  host?.remove()
  host = undefined
  editor?.dispose()
  editor = undefined
  interfacePreference.reset()
  shortcutPreference.reset()
  document.body.replaceChildren()
  if (originalPlatform) Object.defineProperty(navigator, 'platform', originalPlatform)
  else Reflect.deleteProperty(navigator, 'platform')
})

for (const platform of ['windows', 'linux'] as const) {
  test(`#6136 ${platform} Sketch/Figma expose collision-free non-Mac chords`, () => {
    const sketch: ShortcutContext = { profile: 'sketch-like', platform, uiMode: 'sketch', desktop: true }
    const figma: ShortcutContext = { profile: 'figma-like', platform, uiMode: 'figma', desktop: true }
    expect(resolveShortcut(key('c', 'KeyC', { ctrlKey: true, altKey: true, shiftKey: true }), sketch)?.command).toBe('sketch-collapse-layers')
    expect(resolveShortcut(key('g', 'KeyG', { altKey: true, shiftKey: true }), sketch)?.command).toBe('section-selection')
    expect(resolveShortcut(key('v', 'KeyV', { altKey: true, shiftKey: true }), sketch)?.command).toBe('paste-properties-no-corners')
    expect(resolveShortcut(key('a', 'KeyA', { ctrlKey: true, altKey: true, shiftKey: true }), sketch)?.command).toBe('select-all-force')
    expect(resolveShortcut(key('j', 'KeyJ', { ctrlKey: true, shiftKey: true }), figma)?.command).toBe('smooth-join')
    // Existing Sketch typeface and rich-paste chords stay distinct.
    expect(resolveShortcut(key('t', 'KeyT', { ctrlKey: true }), sketch)?.command).toBe('text-change-typeface')
    expect(resolveShortcut(key('v', 'KeyV', { ctrlKey: true, altKey: true, shiftKey: true }), sketch)?.command).toBe('paste-as-rich-text')
    // The old Win+Ctrl+C chord does not consume collapse.
    expect(resolveShortcut(key('c', 'KeyC', { ctrlKey: true, metaKey: true }), sketch)?.command).not.toBe('sketch-collapse-layers')
  })

  test(`#6136 ${platform} Layers collapses with Ctrl+Alt+Shift+C and ignores Win+Ctrl+C`, async () => {
    setPlatform(platform === 'windows' ? 'Win32' : 'Linux x86_64')
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const doc = blank('Collapse layers')
    const group = node('group', 0, 0, 80, 40), child = node('rectangle', 8, 8, 20, 20)
    doc.nodes = { [group.id]: group, [child.id]: child }
    doc.pages[0].children = [group.id]
    group.children = [child.id]
    editor = new Editor(doc)
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    await act(async () => root!.render(<Layers editor={editor!} />))
    const row = (id: string) => document.querySelector(`[data-layer-id="${id}"]`)
    expect(row(group.id)?.getAttribute('aria-expanded')).toBe('false')
    await act(async () => row(group.id)!.querySelector<HTMLButtonElement>('button.disclosure')!.click())
    expect(row(group.id)?.getAttribute('aria-expanded')).toBe('true')
    const press = (init: KeyboardEventInit) => {
      const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })
      window.dispatchEvent(event)
      return event
    }
    let wrong!: KeyboardEvent
    await act(async () => { wrong = press({ key: 'c', code: 'KeyC', ctrlKey: true, metaKey: true }) })
    expect(wrong.defaultPrevented).toBe(false)
    expect(row(group.id)?.getAttribute('aria-expanded')).toBe('true')
    let collapse!: KeyboardEvent
    await act(async () => { collapse = press({ key: 'c', code: 'KeyC', ctrlKey: true, altKey: true, shiftKey: true }) })
    expect(collapse.defaultPrevented).toBe(true)
    expect(row(group.id)?.getAttribute('aria-expanded')).toBe('false')
    expect(row(child.id)).toBeNull()
  })
}

test('#6136 macOS Sketch and Figma keep their existing chords', () => {
  const sketch: ShortcutContext = { profile: 'sketch-like', platform: 'mac', uiMode: 'sketch', desktop: true }
  const figma: ShortcutContext = { profile: 'figma-like', platform: 'mac', uiMode: 'figma', desktop: true }
  expect(resolveShortcut(key('c', 'KeyC', { metaKey: true, ctrlKey: true }), sketch)?.command).toBe('sketch-collapse-layers')
  expect(resolveShortcut(key('s', 'KeyS', { ctrlKey: true }), sketch)?.command).toBe('section-selection')
  expect(resolveShortcut(key('v', 'KeyV', { metaKey: true, ctrlKey: true, altKey: true }), sketch)?.command).toBe('paste-properties-no-corners')
  expect(resolveShortcut(key('a', 'KeyA', { metaKey: true, ctrlKey: true }), sketch)?.command).toBe('select-all-force')
  expect(resolveShortcut(key('v', 'KeyV', { ctrlKey: true, altKey: true }), figma)?.command).toBe('distribute-vertical')
  expect(resolveShortcut(key('j', 'KeyJ', { metaKey: true, shiftKey: true }), figma)?.command).toBe('smooth-join')
})

test('#6136 insert text style stays reachable on Windows/Linux without stealing selected-text typeface', () => {
  for (const platform of ['windows', 'linux'] as const) {
    const ctrlT = key('t', 'KeyT', { ctrlKey: true })
    expect(sketchTextStyleInsertionChord(ctrlT, platform, false)).toBe(true)
    expect(sketchTextStyleInsertionChord(ctrlT, platform, true)).toBe(false)
  }
  const ctrlT = key('t', 'KeyT', { ctrlKey: true })
  expect(sketchTextStyleInsertionChord(ctrlT, 'mac', false)).toBe(true)
  expect(sketchTextStyleInsertionChord(ctrlT, 'mac', true)).toBe(true)
  expect(sketchTextStyleInsertionChord(key('t', 'KeyT', { metaKey: true }), 'windows', false)).toBe(false)
})
