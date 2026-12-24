import { afterEach, expect, test } from 'vitest'
import { commandSearchEntries, quickInsertEntries, runCommandSearch } from './command-search'
import { commandRecentRank, resetCommandSearchRecent } from './command-recent'
import { insertInstance } from './components'
import { emptySystem } from './design-system'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { blank, node, paint, type DesignDocument } from './model'
import { shortcutPreference } from './shortcut-preference'
import type { ShortcutContext } from './shortcut-profiles'

const editors: Editor[] = []
const figma: ShortcutContext = { profile: 'figma-like', platform: 'mac', desktop: true, uiMode: 'figma' }
const figmaDev: ShortcutContext = { ...figma, figmaDev: true }

afterEach(() => {
  editors.splice(0).forEach(editor => editor.dispose())
  interfacePreference.reset()
  shortcutPreference.reset()
  resetCommandSearchRecent()
})

function devFixture() {
  const doc = blank('Dev read-only')
  doc.schemaVersion = 12
  const system = doc.designSystem = emptySystem()
  system.collections.theme = { name: 'Theme', defaultMode: 'Light', modes: ['Light'] }
  system.variables.size = { name: 'Size', kind: 'number', collection: 'theme', values: { Light: 48 } }
  system.styles.brand = { name: 'Brand', kind: 'paint', value: [paint('#ff0000')] }
  const a = node('rectangle', 0, 0, 80, 40)
  const b = node('rectangle', 100, 0, 80, 40)
  a.fills = [paint('#ffffff')]
  b.fills = [paint('#ffffff')]
  const masterA = node('frame', 0, 100, 100, 60)
  const masterB = node('frame', 120, 100, 100, 60)
  masterA.component = { variants: {}, properties: {} }
  masterB.component = { variants: {}, properties: {} }
  doc.nodes = { [a.id]: a, [b.id]: b, [masterA.id]: masterA, [masterB.id]: masterB }
  doc.pages[0].children = [a.id, b.id, masterA.id, masterB.id]
  const instanceId = insertInstance(doc, masterA.id, doc.pages[0].id, { x: 240, y: 100 })
  const editor = new Editor(doc)
  editors.push(editor)
  return { editor, a, b, masterA, masterB, instanceId }
}

test('#6213 Figma Dev Mode read-only disables write palette rows, library rows and quick insert writes', () => {
  interfacePreference.set({ uiMode: 'figma', locale: 'en' })
  shortcutPreference.set('figma-like')
  const { editor, a, b, masterA, masterB, instanceId } = devFixture()
  editor.select([a.id, b.id])
  const writeIds = [
    'paste', 'paste-in-place', 'group', 'flatten', 'new-page',
    'effect-add-drop-shadow', 'style-add-fill', 'style-add-stroke',
    'apply-style-brand', 'bind-variable-size', 'align-x-start',
  ]
  const normal = commandSearchEntries(editor, figma, 'en')
  for (const id of writeIds) {
    const row = normal.find(entry => entry.id === id)
    expect(row, id).toBeDefined()
    expect(row?.disabled, id).toBe(false)
  }

  editor.setMutationRestriction('开发模式只能查看，不能修改文档', 'figma-dev')
  const readOnly = commandSearchEntries(editor, figmaDev, 'en')
  for (const id of writeIds) {
    const row = readOnly.find(entry => entry.id === id)
    expect(row, id).toBeDefined()
    expect(row?.disabled, id).toBe(true)
    expect(row?.reason, id).toBeTruthy()
  }
  for (const id of ['copy', 'select-all', 'toggle-rulers', 'panel-dev-mode', 'set-tool-default']) {
    const row = readOnly.find(entry => entry.id === id)
    expect(row, id).toBeDefined()
    expect(row?.disabled, id).toBe(false)
  }

  editor.select([masterA.id, masterB.id])
  const combine = commandSearchEntries(editor, figmaDev, 'en').find(entry => entry.id === 'combine-as-variants')!
  expect(combine.disabled).toBe(true)
  expect(combine.reason).toBeTruthy()

  editor.select([instanceId])
  const reset = commandSearchEntries(editor, figmaDev, 'en').find(entry => entry.id === 'reset-instance')!
  expect(reset.disabled).toBe(true)
  expect(reset.reason).toBeTruthy()

  editor.select([a.id, b.id])
  const quick = quickInsertEntries(editor, 'en')
  for (const id of ['apply-style-brand', 'bind-variable-size', `insert-${masterA.id}`]) {
    const row = quick.find(entry => entry.id === id)
    expect(row, id).toBeDefined()
    expect(row?.disabled, id).toBe(true)
    expect(row?.reason, id).toBeTruthy()
  }
})

test('#6213 Figma Dev Mode rejected align/command calls do not pollute recent-used history', async () => {
  interfacePreference.set({ uiMode: 'figma', locale: 'en' })
  shortcutPreference.set('figma-like')
  const { editor, a, b } = devFixture()
  editor.setMutationRestriction('开发模式只能查看，不能修改文档', 'figma-dev')
  editor.select([a.id, b.id])
  resetCommandSearchRecent()
  const entries = commandSearchEntries(editor, figmaDev, 'en')
  const beforeDoc = editor.state.doc
  const beforeVersion = editor.state.version
  const stale = (id: string) => ({ ...entries.find(entry => entry.id === id)!, disabled: false, reason: undefined })
  await runCommandSearch(editor, stale('align-x-start'), figmaDev)
  await runCommandSearch(editor, stale('group'), figmaDev)
  await runCommandSearch(editor, stale('new-page'), figmaDev)
  expect(editor.state.doc).toBe(beforeDoc)
  expect(editor.state.version).toBe(beforeVersion)
  for (const id of ['align-x-start', 'group', 'new-page'])
    expect(commandRecentRank(id), id).toBe(Number.MAX_SAFE_INTEGER)
})

test('#6213 mixed frame+rectangle Add perspective only targets non-graphic frames and commits', async () => {
  interfacePreference.set({ uiMode: 'figma', locale: 'en' })
  shortcutPreference.set('figma-like')
  const doc: DesignDocument = blank('Perspective mixed')
  doc.schemaVersion = 24
  const frame = node('frame', 0, 0, 320, 200)
  const rect = node('rectangle', 360, 0, 80, 40)
  const otherFrame = node('frame', 0, 240, 200, 120)
  otherFrame.spatial = { perspective: { distance: 500, visible: true } }
  doc.nodes = { [frame.id]: frame, [rect.id]: rect, [otherFrame.id]: otherFrame }
  doc.pages[0].children = [frame.id, rect.id, otherFrame.id]
  const editor = new Editor(doc)
  editors.push(editor)

  editor.select([frame.id, rect.id])
  const row = commandSearchEntries(editor, figma, 'en').find(entry => entry.id === 'effect-add-perspective')!
  expect(row.disabled).toBe(false)
  expect(row.reason).toBeUndefined()
  const beforeVersion = editor.state.version
  await runCommandSearch(editor, row, figma)
  expect(editor.state.version).toBeGreaterThan(beforeVersion)
  expect(editor.state.doc.nodes[frame.id].spatial?.perspective).toMatchObject({ visible: true })
  expect(editor.state.doc.nodes[frame.id].spatial?.perspective?.distance).toBeGreaterThan(0)
  expect(editor.state.doc.nodes[rect.id].spatial).toBeUndefined()

  // Once the only eligible frame already has perspective, the mixed row is disabled.
  const applied = commandSearchEntries(editor, figma, 'en').find(entry => entry.id === 'effect-add-perspective')!
  expect(applied.disabled).toBe(true)
  expect(applied.reason).toBe('Perspective is already applied')

  editor.select([rect.id])
  const noFrame = commandSearchEntries(editor, figma, 'en').find(entry => entry.id === 'effect-add-perspective')!
  expect(noFrame.disabled).toBe(true)
  expect(noFrame.reason).toBe('Perspective requires a frame')

  // A mixed selection with one remaining eligible frame stays enabled and still skips non-frames.
  const secondFrame = node('frame', 420, 0, 160, 100)
  editor.change('add frame', draft => {
    draft.nodes[secondFrame.id] = secondFrame
    draft.pages[0].children.push(secondFrame.id)
  })
  editor.select([otherFrame.id, secondFrame.id, rect.id])
  const mixedFrames = commandSearchEntries(editor, figma, 'en').find(entry => entry.id === 'effect-add-perspective')!
  expect(mixedFrames.disabled).toBe(false)
  await runCommandSearch(editor, mixedFrames, figma)
  expect(editor.state.doc.nodes[otherFrame.id].spatial?.perspective).toEqual({ distance: 500, visible: true })
  expect(editor.state.doc.nodes[secondFrame.id].spatial?.perspective).toMatchObject({ visible: true })
  expect(editor.state.doc.nodes[rect.id].spatial).toBeUndefined()
})
