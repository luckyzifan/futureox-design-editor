// Issue #5840: inside a stack, `Layer > Width > Fill` (Size to Fill) and the
// panel's `Relative Size (%)` assigned `target.sizing` directly and
// never enabled text wrapping, so an auto-width (`hug` + `wrap: false`) text
// kept refusing to wrap and overflowed the stack (#5431 fixed the
// `sketch-width-fixed` menu path; these are the two remaining sibling paths).
// jsdom + real Editor / real LayoutPanel handlers; not a real-Electron result.
// @vitest-environment jsdom
import React from 'react'
import { expect, test } from 'vitest'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { LayoutPanel } from './LayoutPanel'
import { MenuSelect } from './MenuSelect'
import { blank, defaultLayout, defaultSizing, defaultTextStyle, node } from './model'
import { sizeSelectionToFill } from './sketch-sizing-commands'

function find(tree: unknown, predicate: (value: { type?: unknown; props?: Record<string, unknown> }) => boolean):
    { type: unknown; props: Record<string, unknown> } | undefined {
  if (!tree || typeof tree !== 'object') return undefined
  const item = tree as { type?: unknown; props?: Record<string, unknown> }
  if (predicate(item)) return item as { type: unknown; props: Record<string, unknown> }
  for (const child of [item.props?.children].flat(Infinity)) {
    const found = find(child, predicate)
    if (found) return found
  }
  return undefined
}

/** Shallow-render the real LayoutPanel with mocked hooks (same harness as
 * layout-command-ui.test.tsx) so the real onChange handlers run. */
function panel(e: Editor, id: string, uiMode: 'figma' | 'sketch', geometry: React.ReactNode = undefined) {
  const slots: unknown[] = []
  let cursor = 0
  const hooks = {
    useEffect() { cursor++ },
    useSyncExternalStore(_subscribe: unknown, snapshot: () => unknown) { return snapshot() },
    useState(initial: unknown) {
      const index = cursor++
      if (!(index in slots)) slots[index] = initial
      return [slots[index], (value: unknown) => { slots[index] = value }]
    },
  }
  return () => {
    cursor = 0
    const internals = (React as unknown as {
      __CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE: { H: unknown }
    }).__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE
    const previous = internals.H
    internals.H = hooks
    try {
      return LayoutPanel({ editor: e, node: e.state.doc.nodes[id], ids: [id], uiMode, geometry })
    } finally { internals.H = previous }
  }
}

function stackTextFixture() {
  const doc = blank('Stack text wrap')
  const stack = node('frame', 0, 0, 200, 100)
  stack.layout = { ...defaultLayout(), mode: 'horizontal', padding: [0, 0, 0, 0], gap: 0 }
  const text = node('text', 0, 0, 223.86, 37.8)
  text.name = 'Title'
  text.text = 'Hello Sketch wrapping text'
  text.fontSize = 28
  text.sizing = { ...defaultSizing(), width: 'hug', height: 'hug' }
  text.textStyle = { ...defaultTextStyle(), wrap: false }
  stack.children = [text.id]
  doc.nodes[stack.id] = stack
  doc.nodes[text.id] = text
  doc.pages[0].children = [stack.id]
  return { doc, stack, text, editor: new Editor(doc) }
}

test('#5840 Size to Fill width on a stack child wraps an auto-width text', () => {
  interfacePreference.set({ uiMode: 'sketch' })
  const { editor, text } = stackTextFixture()
  try {
    editor.select([text.id])
    expect(sizeSelectionToFill(editor, ['width'])).toBe(true)
    expect(editor.state.doc.nodes[text.id].sizing).toMatchObject({ width: 'fill' })
    expect(editor.state.doc.nodes[text.id].textStyle?.wrap, editor.state.message).toBe(true)
    // The height axis untouched by a width-only fill keeps its own mode.
    expect(editor.state.doc.nodes[text.id].sizing).toMatchObject({ height: 'hug' })
  } finally {
    editor.dispose()
    interfacePreference.reset()
  }
})

test('#5840 LayoutPanel relative width on a stack child wraps an auto-width text', () => {
  // Sketch-mode text reaches Relative through the `sketch-width-relative`
  // command (wrap fixed in #5431); `setRelativeSize` is the panel's shared
  // relative path for stack children, so drive it through the real component.
  interfacePreference.set({ uiMode: 'figma' })
  const { editor, text } = stackTextFixture()
  try {
    editor.update([text.id], target => {
      target.sizing = { ...defaultSizing(), width: 'relative', widthRatio: 1 }
      target.textStyle = { ...defaultTextStyle(), wrap: false }
    }, '预置相对宽度')
    editor.select([text.id])
    const render = panel(editor, text.id, 'figma', <div />)
    const widthMode = find(render(), value => value.type === MenuSelect && value.props?.label === '宽度模式')
    expect(widthMode).toBeDefined()
    ;(widthMode!.props.onChange as (mode: string) => void)('relative')
    expect(editor.state.doc.nodes[text.id].sizing).toMatchObject({ width: 'relative' })
    expect(editor.state.doc.nodes[text.id].textStyle?.wrap).toBe(true)
    editor.undo()
    expect(editor.state.doc.nodes[text.id].textStyle?.wrap).toBe(false)
  } finally {
    editor.dispose()
    interfacePreference.reset()
  }
})
