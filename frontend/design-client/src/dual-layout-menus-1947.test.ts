import { expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { canvasContextItems } from './canvas-menu-model'
import { componentFixture } from './component-fixtures'
import { dispatchEditorCommand } from './editor-commands'
import { bindExportSelectedRequest } from './export-request'
import { interfacePreference } from './interface-preference'
import { formatShortcutCombo, shortcutLabel } from './shortcut-profiles'

const mac = { profile: 'figma-like' as const, platform: 'mac' as const, desktop: true }
const linux = { profile: 'figma-like' as const, platform: 'linux' as const, desktop: true }

test('Figma object menu matches UI3 actions and Linux uses Control', () => {
  interfacePreference.set({ uiMode: 'figma', locale: 'en' })
  const { doc, ids } = componentFixture()
  const editor = new Editor(doc)
  try {
    editor.select([ids.button])
    const main = canvasContextItems(editor, mac, 'figma').map(item => item.command)
    expect(main).not.toContain('create-component')
    expect(main).not.toContain('rotate-180')
    expect(main).not.toContain('copy-fills')

    editor.select([ids.a, ids.b])
    const instances = canvasContextItems(editor, mac, 'figma')
    expect(instances.find(item => item.command === 'detach-instance')?.disabled).toBe(false)
    expect(instances.find(item => item.command === 'go-to-main-component')).toBeUndefined()
    expect(instances.map(item => item.command)).toEqual(expect.arrayContaining(['reset-instance', 'push-instance-changes']))

    editor.select([ids.a])
    const one = canvasContextItems(editor, linux, 'figma')
    expect(one.find(item => item.command === 'paste')?.label).toBe('Paste')
    expect(one.find(item => item.command === 'paste')?.shortcut).toBe('Ctrl+V')
    expect(one.find(item => item.command === 'copy-link')?.shortcut).toBeUndefined()
    expect(one.map(item => item.shortcut).join(' ')).not.toContain('⌘')
    expect(one.find(item => item.command === 'go-to-main-component')?.label).toBe('Go to main component')
  } finally { editor.dispose() }
})

test('pushing instance text updates the main component once and undo restores it', async () => {
  interfacePreference.set({ uiMode: 'figma', locale: 'en' })
  const { doc, ids } = componentFixture()
  const editor = new Editor(doc)
  try {
    editor.select([ids.a])
    editor.setComponentProperty(ids.a, ids.title, 'Pushed')
    const before = editor.state.doc
    expect(canvasContextItems(editor, mac, 'figma').find(item => item.command === 'push-instance-changes')?.disabled).toBe(false)
    await dispatchEditorCommand(editor, 'push-instance-changes')
    expect(editor.state.doc.nodes[ids.label].text).toBe('Pushed')
    expect(editor.state.doc.nodes[ids.button].component!.properties[ids.title].defaultValue).toBe('Pushed')
    expect(editor.state.doc.nodes[ids.a].instance!.propertyValues).toEqual({})
    expect(editor.state.doc.nodes[ids.b].instance!.propertyValues).toEqual({})
    editor.undo()
    expect(editor.state.doc).toEqual(before)
    expect(editor.state.doc.nodes[ids.a].instance!.propertyValues[ids.title]).toBe('Pushed')
  } finally { editor.dispose() }
})

test('detaching two instances is one undo', async () => {
  interfacePreference.set({ uiMode: 'figma', locale: 'en' })
  const { doc, ids } = componentFixture()
  const editor = new Editor(doc)
  try {
    editor.select([ids.a, ids.b])
    const before = editor.state.doc
    await dispatchEditorCommand(editor, 'detach-instance')
    expect(editor.state.doc.nodes[ids.a].instance).toBeUndefined()
    expect(editor.state.doc.nodes[ids.b].instance).toBeUndefined()
    editor.undo()
    expect(editor.state.doc).toEqual(before)
  } finally { editor.dispose() }
})

test('Sketch object menu keeps Copy, Move Forward, and Export Selected on Linux Control chords', () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  const { doc, ids } = componentFixture()
  const editor = new Editor(doc)
  try {
    editor.select([ids.a])
    const items = canvasContextItems(editor, { profile: 'sketch-like', platform: 'linux', desktop: true }, 'sketch')
    expect(items[0]?.command).toBe('cut')
    expect(items.map(item => item.command)).toEqual(expect.arrayContaining(['copy', 'paste', 'delete', 'export-selected']))
    expect(items.map(item => item.command)).not.toContain('paste-to-replace')
    expect(items.find(item => item.command === 'lock-selection')?.label).toBe('Lock Layer')
    expect(items.find(item => item.command === 'bring-forward')?.label).toBe('Move Forward')
    expect(items.find(item => item.command === 'bring-forward')?.shortcut).toBe('Alt+Ctrl+ArrowUp')
    expect(items.find(item => item.command === 'bring-to-front')?.shortcut).toBe('Alt+Shift+Ctrl+ArrowUp')
    expect(items.at(-1)?.command).toBe('export-selected')
    expect(formatShortcutCombo('Mod+C', 'linux')).toBe('Ctrl+C')
    expect(shortcutLabel('copy', { profile: 'sketch-like', platform: 'linux', desktop: true, uiMode: 'sketch' })).toBe('Ctrl+C')
    expect(formatShortcutCombo('Alt+Mod+ArrowUp', 'mac')).toBe('⌥⌘↑')
  } finally { editor.dispose() }
})

test('Sketch Export Selected opens the active source editor panel only', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  const { doc, ids } = componentFixture()
  const parent = new Editor(doc), source = new Editor(doc)
  const openParent = vi.fn(), openSource = vi.fn()
  const unbindParent = bindExportSelectedRequest(parent, openParent)
  const unbindSource = bindExportSelectedRequest(source, openSource)
  try {
    parent.select([ids.a])
    source.select([ids.b])
    await dispatchEditorCommand(source, 'export-selected')
    expect(openSource).toHaveBeenCalledOnce()
    expect(openParent).not.toHaveBeenCalled()

    unbindSource()
    await dispatchEditorCommand(parent, 'export-selected')
    expect(openParent).toHaveBeenCalledOnce()
    expect(openSource).toHaveBeenCalledOnce()
  } finally {
    unbindSource()
    unbindParent()
    source.dispose()
    parent.dispose()
  }
})
