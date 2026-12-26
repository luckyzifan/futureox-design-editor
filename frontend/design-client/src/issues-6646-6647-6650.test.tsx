// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, test } from 'vitest'
import { AppStatusFooter } from './app-status-chrome'
import { ComponentPanel } from './ComponentPanel'
import {
  insertInstance,
  instanceHasChanges,
  pushInstanceChanges,
  stampKeys,
} from './components'
import { originNode } from './component-fixtures'
import { emptySystem } from './design-system'
import { dispatchEditorCommand } from './editor-commands'
import { Editor } from './engine'
import { resetFigmaDevMode, setFigmaDevMode } from './figma-dev-mode'
import { interfacePreference } from './interface-preference'
import { canReplaceLayerFindTarget, replaceLayerFindTextDetailed } from './layer-find'
import { LayerFindPanel } from './LayerFindPanel'
import { closeLayerFind, requestLayerFind } from './layer-find-session'
import { blank, node, paint, validateDocument, type DesignDocument, type DesignNode } from './model'
import { editMultiEditText, multiFrameLocalTransform } from './multi-edit'
import { PendingEditContext } from './pending-edit-context'
import { localizeEditHistoryLabel, translateProfessional } from './professional-dialog-messages'
import { replaceText, styleTextRange } from './text'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const editors: Editor[] = []
const roots: Array<{ root: Root; host: HTMLElement }> = []

afterEach(() => {
  for (const { root, host } of roots.splice(0)) {
    act(() => { root.unmount() })
    host.remove()
  }
  for (const editor of editors.splice(0)) editor.dispose()
  closeLayerFind()
  resetFigmaDevMode()
  interfacePreference.reset()
})

function makeEditor(doc: DesignDocument) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

function mount(element: React.ReactElement) {
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  act(() => { root.render(element) })
  roots.push({ root, host })
  return host
}

function addColorVars(doc: DesignDocument, colors: Record<string, string>) {
  doc.schemaVersion = Math.max(doc.schemaVersion, 6) as DesignDocument['schemaVersion']
  const system = (doc.designSystem = doc.designSystem ?? emptySystem())
  system.collections.theme = { name: 'Theme', modes: ['Light'], defaultMode: 'Light' }
  system.activeModes.theme = 'Light'
  for (const [id, hex] of Object.entries(colors)) {
    system.variables[id] = { name: id, kind: 'color', collection: 'theme', values: { Light: hex } }
  }
}

function setInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
  setter?.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
  input.dispatchEvent(new Event('change', { bubbles: true }))
}

// ---------------------------------------------------------------------------
// Issue #6646: Push changes to main component (rich text, bindings, toast)
// ---------------------------------------------------------------------------

test('#6646: pushing instance rich-text textRuns preserves formatting on both main component and instance', () => {
  const doc = blank('Push rich text')
  doc.schemaVersion = 4
  const main = node('frame', 0, 0, 140, 48)
  main.name = 'ButtonMain'
  main.component = { variants: {}, properties: {} }
  const label = node('text', 12, 12, 116, 24)
  label.name = 'Label'
  label.text = 'Submit'
  main.children = [label.id]
  doc.nodes[main.id] = main
  doc.nodes[label.id] = label
  doc.pages[0].children = [main.id]
  stampKeys(doc, main.id)
  const instId = insertInstance(doc, main.id, doc.pages[0].id, { x: 200, y: 0 })

  const editor = makeEditor(doc)
  const instLabel = originNode(editor.state.doc, instId, label.id)
  const editRes = editor.change('编辑富文本', draft => {
    const target = draft.nodes[instLabel.id]
    replaceText(target, 'Save Now')
    styleTextRange(target, 5, 8, { weight: 700, color: '#e11d48' })
  })
  expect(editRes.status).toBe('committed')

  const pushRes = editor.change('将更改推送到主组件', draft => {
    expect(pushInstanceChanges(draft, instId)).toBe(true)
  })
  expect(pushRes.status).toBe('committed')

  const mainAfter = editor.state.doc.nodes[label.id]
  const instAfter = originNode(editor.state.doc, instId, label.id)
  expect(mainAfter.text).toBe('Save Now')
  expect(mainAfter.textRuns).toEqual([{ start: 5, end: 8, weight: 700, color: '#e11d48' }])
  expect(instAfter.text).toBe('Save Now')
  expect(instAfter.textRuns).toEqual([{ start: 5, end: 8, weight: 700, color: '#e11d48' }])
  expect(instanceHasChanges(editor.state.doc, instId)).toBe(false)
  expect(() => validateDocument(editor.state.doc)).not.toThrow()
})

test('#6646: pushing nested instance rich-text textRuns preserves formatting on inner main and nested instance', () => {
  const doc = blank('Push nested rich text')
  doc.schemaVersion = 4
  const innerBtn = node('frame', 0, 0, 120, 40)
  innerBtn.name = 'InnerBtn'
  const innerLabel = node('text', 8, 8, 100, 24)
  innerLabel.name = 'BtnLabel'
  innerLabel.text = 'Submit'
  innerBtn.children = [innerLabel.id]
  const outerCard = node('frame', 200, 0, 220, 120)
  outerCard.name = 'OuterCard'
  const outerTitle = node('text', 10, 10, 160, 24)
  outerTitle.name = 'CardTitle'
  outerTitle.text = 'Card'
  outerCard.children = [outerTitle.id]
  for (const n of [innerBtn, innerLabel, outerCard, outerTitle]) doc.nodes[n.id] = n
  doc.pages[0].children = [innerBtn.id, outerCard.id]

  const editor = makeEditor(doc)
  editor.select([innerBtn.id])
  const innerMainId = editor.createComponent()
  editor.insertComponent(innerMainId, { x: 210, y: 60 }, outerCard.id)
  editor.select([outerCard.id])
  const outerMainId = editor.createComponent()
  const outerInstId = editor.insertComponent(outerMainId, { x: 480, y: 0 })

  const nestedBtn = Object.values(editor.state.doc.nodes).find(
    n => n.instanceOrigin?.owner === outerInstId && !!n.instance,
  ) as DesignNode
  const nestedLabel = Object.values(editor.state.doc.nodes).find(
    n => n.instanceOrigin?.owner === outerInstId && n.name === 'BtnLabel',
  ) as DesignNode

  const editRes = editor.change('编辑嵌套富文本', draft => {
    const target = draft.nodes[nestedLabel.id]
    replaceText(target, 'Save Now')
    styleTextRange(target, 5, 8, { weight: 700, color: '#e11d48' })
  })
  expect(editRes.status).toBe('committed')

  const pushRes = editor.change('将更改推送到主组件', draft => {
    expect(pushInstanceChanges(draft, nestedBtn.id)).toBe(true)
  })
  expect(pushRes.status).toBe('committed')

  const innerMainLabelAfter = editor.state.doc.nodes[innerLabel.id]
  const nestedLabelAfter = Object.values(editor.state.doc.nodes).find(
    n => n.instanceOrigin?.owner === outerInstId && n.name === 'BtnLabel',
  ) as DesignNode
  expect(innerMainLabelAfter.text).toBe('Save Now')
  expect(innerMainLabelAfter.textRuns).toEqual([{ start: 5, end: 8, weight: 700, color: '#e11d48' }])
  expect(nestedLabelAfter.text).toBe('Save Now')
  expect(nestedLabelAfter.textRuns).toEqual([{ start: 5, end: 8, weight: 700, color: '#e11d48' }])
  expect(() => validateDocument(editor.state.doc)).not.toThrow()
})

test('#6646: shortening text on an instance of a textRuns.0.color-bound master pushes cleanly without kernel rejection', () => {
  const doc = blank('Push shortened bound text')
  addColorVars(doc, { pink: '#ff3366', bg: '#111827' })
  const main = node('frame', 0, 0, 180, 48)
  main.name = 'BoundMain'
  main.component = { variants: {}, properties: {} }
  const label = node('text', 12, 12, 150, 24)
  label.name = 'Label'
  label.text = 'Hello World'
  label.fills = [paint('#111827')]
  label.textRuns = [{ start: 6, end: 11, color: '#ff3366', weight: 700 }]
  label.bindings = { 'textRuns.0.color': 'pink', 'fills.0.color': 'bg' }
  main.children = [label.id]
  doc.nodes[main.id] = main
  doc.nodes[label.id] = label
  doc.pages[0].children = [main.id]
  stampKeys(doc, main.id)
  const instId = insertInstance(doc, main.id, doc.pages[0].id, { x: 240, y: 0 })

  const editor = makeEditor(doc)
  const instLabel = originNode(editor.state.doc, instId, label.id)
  const editRes = editor.change('缩短实例文字', draft => {
    replaceText(draft.nodes[instLabel.id], 'Hi')
  })
  expect(editRes.status).toBe('committed')
  expect(originNode(editor.state.doc, instId, label.id).textRuns ?? []).toEqual([])
  expect(originNode(editor.state.doc, instId, label.id).bindings).toEqual({ 'fills.0.color': 'bg' })

  const pushRes = editor.change('将更改推送到主组件', draft => {
    expect(pushInstanceChanges(draft, instId)).toBe(true)
  })
  expect(pushRes.status).toBe('committed')
  expect(editor.state.doc.nodes[label.id].text).toBe('Hi')
  expect(editor.state.doc.nodes[label.id].textRuns ?? []).toEqual([])
  expect(editor.state.doc.nodes[label.id].bindings).toEqual({ 'fills.0.color': 'bg' })
  expect(instanceHasChanges(editor.state.doc, instId)).toBe(false)
  expect(() => validateDocument(editor.state.doc)).not.toThrow()
})

test('#6646: pushing text-only property override and nested shortened bound text both prune stale textRuns.0.color bindings', () => {
  // Part A: text ComponentProperty override (no explicit textRuns override)
  {
    const doc = blank('Push text property bound')
    addColorVars(doc, { pink: '#ff3366' })
    const main = node('frame', 0, 0, 180, 48)
    main.name = 'PropMain'
    const label = node('text', 12, 12, 150, 24)
    label.name = 'Label'
    label.text = 'Hello World'
    label.textRuns = [{ start: 6, end: 11, color: '#ff3366', weight: 700 }]
    label.bindings = { 'textRuns.0.color': 'pink' }
    main.children = [label.id]
    main.component = {
      variants: {},
      properties: { pText: { name: 'Text', kind: 'text', targetKey: label.id, defaultValue: 'Hello World' } },
    }
    doc.nodes[main.id] = main
    doc.nodes[label.id] = label
    doc.pages[0].children = [main.id]
    stampKeys(doc, main.id)
    const instId = insertInstance(doc, main.id, doc.pages[0].id, { x: 240, y: 0 })

    const editor = makeEditor(doc)
    editor.setComponentProperty(instId, 'pText', 'Hi')
    const pushRes = editor.change('将更改推送到主组件', draft => {
      expect(pushInstanceChanges(draft, instId)).toBe(true)
    })
    expect(pushRes.status).toBe('committed')
    expect(editor.state.doc.nodes[label.id].text).toBe('Hi')
    expect(editor.state.doc.nodes[label.id].textRuns ?? []).toEqual([])
    expect(editor.state.doc.nodes[label.id].bindings).toBeUndefined()
    expect(() => validateDocument(editor.state.doc)).not.toThrow()
  }

  // Part B: nested instance shortened text on textRuns.0.color-bound inner master
  {
    const doc = blank('Push nested shortened bound')
    addColorVars(doc, { pink: '#ff3366' })
    const inner = node('frame', 0, 0, 160, 40)
    inner.name = 'InnerBound'
    const innerLabel = node('text', 8, 8, 140, 24)
    innerLabel.name = 'InnerLabel'
    innerLabel.text = 'Hello World'
    innerLabel.textRuns = [{ start: 6, end: 11, color: '#ff3366', weight: 700 }]
    innerLabel.bindings = { 'textRuns.0.color': 'pink' }
    inner.children = [innerLabel.id]
    const outer = node('frame', 200, 0, 220, 100)
    outer.name = 'OuterBound'
    for (const n of [inner, innerLabel, outer]) doc.nodes[n.id] = n
    doc.pages[0].children = [inner.id, outer.id]

    const editor = makeEditor(doc)
    editor.select([inner.id])
    const innerMainId = editor.createComponent()
    editor.insertComponent(innerMainId, { x: 210, y: 20 }, outer.id)
    editor.select([outer.id])
    const outerMainId = editor.createComponent()
    const outerInstId = editor.insertComponent(outerMainId, { x: 460, y: 0 })
    const nestedInst = Object.values(editor.state.doc.nodes).find(
      n => n.instanceOrigin?.owner === outerInstId && !!n.instance,
    ) as DesignNode
    const nestedLabel = Object.values(editor.state.doc.nodes).find(
      n => n.instanceOrigin?.owner === outerInstId && n.name === 'InnerLabel',
    ) as DesignNode

    const editRes = editor.change('缩短嵌套文字', draft => {
      replaceText(draft.nodes[nestedLabel.id], 'Hi')
    })
    expect(editRes.status).toBe('committed')
    const pushRes = editor.change('将更改推送到主组件', draft => {
      expect(pushInstanceChanges(draft, nestedInst.id)).toBe(true)
    })
    expect(pushRes.status).toBe('committed')
    expect(editor.state.doc.nodes[innerLabel.id].text).toBe('Hi')
    expect(editor.state.doc.nodes[innerLabel.id].textRuns ?? []).toEqual([])
    expect(editor.state.doc.nodes[innerLabel.id].bindings).toBeUndefined()
    expect(instanceHasChanges(editor.state.doc, nestedInst.id)).toBe(false)
    expect(() => validateDocument(editor.state.doc)).not.toThrow()
  }
})

test('#6646: English UI Push changes to main component shows localized English toast and Undo label', () => {
  interfacePreference.set({ uiMode: 'figma', locale: 'en' })
  const doc = blank('English push toast')
  doc.schemaVersion = 4
  const main = node('frame', 0, 0, 120, 40)
  main.name = 'Btn'
  main.component = { variants: {}, properties: {} }
  const label = node('text', 8, 8, 100, 24)
  label.name = 'Label'
  label.text = 'Submit'
  main.children = [label.id]
  doc.nodes[main.id] = main
  doc.nodes[label.id] = label
  doc.pages[0].children = [main.id]
  stampKeys(doc, main.id)
  const instId = insertInstance(doc, main.id, doc.pages[0].id, { x: 200, y: 0 })

  const editor = makeEditor(doc)
  const instLabel = originNode(editor.state.doc, instId, label.id)
  editor.update([instLabel.id], { text: 'Updated' })
  editor.select([instId])

  const host = mount(
    <PendingEditContext.Provider value={editor}>
      <ComponentPanel editor={editor} node={editor.state.doc.nodes[instId]} ids={[instId]} />
      <AppStatusFooter editor={editor} uiMode="figma" locale="en" figmaScreenReader={false} />
    </PendingEditContext.Provider>,
  )
  const pushBtn = host.querySelector<HTMLButtonElement>('[data-testid="push-instance-changes"]')
  expect(pushBtn).not.toBeNull()
  expect(pushBtn?.disabled).toBe(false)
  act(() => { pushBtn?.click() })

  const statusText = host.querySelector('footer [role="status"]')?.textContent ?? ''
  expect(statusText).toBe('Push changes to main component')
  expect(statusText).not.toMatch(/[\u3400-\u9fff]/)
  expect(translateProfessional('推送覆盖至主组件', 'en')).toBe('Push changes to main component')
  expect(localizeEditHistoryLabel('推送覆盖至主组件', 'en')).toBe('Push Changes to Main Component')
  expect(localizeEditHistoryLabel('将更改推送到主组件', 'en')).toBe('Push Changes to Main Component')
})

// ---------------------------------------------------------------------------
// Issue #6647: Remap & prune textRuns.N.color bindings across edits & splits
// ---------------------------------------------------------------------------

test('#6647: deleting first bound run via Find & Replace or replaceText remaps remaining binding instead of rejecting', () => {
  const buildBoundTwoRuns = () => {
    const doc = blank('BoundRich2')
    addColorVars(doc, { red: '#e11d48', blue: '#2563eb' })
    const t = node('text', 0, 0, 200, 32)
    t.name = 'BoundRich2'
    t.text = 'Hello World'
    t.textRuns = [
      { start: 0, end: 5, color: '#e11d48' },
      { start: 6, end: 11, color: '#2563eb' },
    ]
    t.bindings = { 'textRuns.0.color': 'red', 'textRuns.1.color': 'blue' }
    doc.nodes[t.id] = t
    doc.pages[0].children = [t.id]
    return { doc, textId: t.id }
  }

  // Path A: Find & Replace ("Hello" -> "")
  {
    const { doc, textId } = buildBoundTwoRuns()
    const editor = makeEditor(doc)
    const outcome = replaceLayerFindTextDetailed(editor, [{ id: textId }], 'Hello', '', true, false, 'one')
    expect(outcome.rejection).toBeUndefined()
    expect(outcome.changed).toBe(1)
    const after = editor.state.doc.nodes[textId]
    expect(after.text).toBe(' World')
    expect(after.textRuns).toEqual([{ start: 1, end: 6, color: '#2563eb' }])
    expect(after.bindings).toEqual({ 'textRuns.0.color': 'blue' })
    expect(() => validateDocument(editor.state.doc)).not.toThrow()
  }

  // Path B: Direct replaceText(' World')
  {
    const { doc, textId } = buildBoundTwoRuns()
    const editor = makeEditor(doc)
    const res = editor.change('编辑文字', draft => {
      replaceText(draft.nodes[textId], ' World')
    })
    expect(res.status).toBe('committed')
    const after = editor.state.doc.nodes[textId]
    expect(after.text).toBe(' World')
    expect(after.textRuns).toEqual([{ start: 1, end: 6, color: '#2563eb' }])
    expect(after.bindings).toEqual({ 'textRuns.0.color': 'blue' })
    expect(() => validateDocument(editor.state.doc)).not.toThrow()
  }
})

test('#6647: deleting first run of 3-run rich text preserves BB green binding and keeps CC blue unbound', () => {
  const doc = blank('BoundRich3')
  addColorVars(doc, { red: '#e11d48', green: '#16a34a' })
  const t = node('text', 0, 0, 240, 32)
  t.name = 'BoundRich3'
  t.text = 'AA BB CC'
  t.textRuns = [
    { start: 0, end: 2, weight: 700, color: '#e11d48' },
    { start: 3, end: 5, italic: true, color: '#16a34a' },
    { start: 6, end: 8, underline: true, color: '#2563eb' },
  ]
  t.bindings = { 'textRuns.0.color': 'red', 'textRuns.1.color': 'green' }
  doc.schemaVersion = 27
  doc.nodes[t.id] = t
  doc.pages[0].children = [t.id]

  const editor = makeEditor(doc)
  const outcome = replaceLayerFindTextDetailed(editor, [{ id: t.id }], 'AA', '', true, false, 'one')
  expect(outcome.rejection).toBeUndefined()
  expect(outcome.changed).toBe(1)

  const after = editor.state.doc.nodes[t.id]
  expect(after.text).toBe(' BB CC')
  expect(after.textRuns).toEqual([
    { start: 1, end: 3, italic: true, color: '#16a34a' },
    { start: 4, end: 6, underline: true, color: '#2563eb' },
  ])
  expect(after.bindings).toEqual({ 'textRuns.0.color': 'green' })
  expect(() => validateDocument(editor.state.doc)).not.toThrow()
})

test('#6647: partial bold split inherits original run color binding without hijacking adjacent bindings, and explicit recolor unbinds only the edited range', () => {
  const doc = blank('SplitBound')
  addColorVars(doc, { red: '#e11d48', blue: '#2563eb' })
  const t = node('text', 0, 0, 220, 32)
  t.name = 'SplitBound'
  t.text = 'Hello World'
  t.textRuns = [
    { start: 0, end: 5, color: '#e11d48' },
    { start: 6, end: 11, color: '#2563eb' },
  ]
  t.bindings = { 'textRuns.0.color': 'red', 'textRuns.1.color': 'blue' }
  doc.nodes[t.id] = t
  doc.pages[0].children = [t.id]

  const editor = makeEditor(doc)
  const boldRes = editor.change('局部加粗', draft => {
    styleTextRange(draft.nodes[t.id], 2, 4, { weight: 700 })
  })
  expect(boldRes.status).toBe('committed')
  const afterBold = editor.state.doc.nodes[t.id]
  expect(afterBold.textRuns).toEqual([
    { start: 0, end: 2, color: '#e11d48' },
    { start: 2, end: 4, color: '#e11d48', weight: 700 },
    { start: 4, end: 5, color: '#e11d48' },
    { start: 6, end: 11, color: '#2563eb' },
  ])
  expect(afterBold.bindings).toEqual({
    'textRuns.0.color': 'red',
    'textRuns.1.color': 'red',
    'textRuns.2.color': 'red',
    'textRuns.3.color': 'blue',
  })

  // Explicit literal recolor on "ll" unbinds only run 1 while keeping surrounding bindings intact.
  const recolorRes = editor.change('局部改色', draft => {
    styleTextRange(draft.nodes[t.id], 2, 4, { color: '#059669' })
  })
  expect(recolorRes.status).toBe('committed')
  const afterRecolor = editor.state.doc.nodes[t.id]
  expect(afterRecolor.textRuns?.[1].color).toBe('#059669')
  expect(afterRecolor.bindings).toEqual({
    'textRuns.0.color': 'red',
    'textRuns.2.color': 'red',
    'textRuns.3.color': 'blue',
  })
  expect(() => validateDocument(editor.state.doc)).not.toThrow()
})

test('#6647: distinct variable bindings with identical hex never merge, and whole-layer underline toggle & multi-edit text keep bindings valid', async () => {
  const doc = blank('SameHexDistinctVars')
  addColorVars(doc, { primary: '#e11d48', accent: '#e11d48' })
  const t = node('text', 0, 0, 220, 32)
  t.name = 'TwoVars'
  t.text = 'Hello World'
  t.textRuns = [
    { start: 0, end: 5, color: '#e11d48' },
    { start: 6, end: 11, color: '#e11d48' },
  ]
  t.bindings = { 'textRuns.0.color': 'primary', 'textRuns.1.color': 'accent' }
  doc.nodes[t.id] = t
  doc.pages[0].children = [t.id]

  const editor = makeEditor(doc)
  // Deleting the space makes the two runs adjacent with the exact same hex; they must stay separate to keep distinct vars.
  const mergeCheck = editor.change('删除空格', draft => {
    replaceText(draft.nodes[t.id], 'HelloWorld')
  })
  expect(mergeCheck.status).toBe('committed')
  expect(editor.state.doc.nodes[t.id].textRuns).toHaveLength(2)
  expect(editor.state.doc.nodes[t.id].bindings).toEqual({
    'textRuns.0.color': 'primary',
    'textRuns.1.color': 'accent',
  })

  // Toggle underline on and off across the whole layer: compactEmptyTextRuns must preserve bindings cleanly.
  editor.select([t.id])
  await dispatchEditorCommand(editor, 'text-underline')
  await dispatchEditorCommand(editor, 'text-underline')
  expect(editor.state.doc.nodes[t.id].bindings).toEqual({
    'textRuns.0.color': 'primary',
    'textRuns.1.color': 'accent',
  })

  // Multi-edit text replacement clears textRuns and must also prune textRuns.N.color bindings.
  const multiRes = editMultiEditText(editor, [t.id], 'Plain')
  expect(multiRes.applied).toBe(true)
  expect(editor.state.doc.nodes[t.id].text).toBe('Plain')
  expect(editor.state.doc.nodes[t.id].textRuns ?? []).toEqual([])
  expect(editor.state.doc.nodes[t.id].bindings).toBeUndefined()
  expect(() => validateDocument(editor.state.doc)).not.toThrow()
})

// ---------------------------------------------------------------------------
// Issue #6650: Multi-frame ancestor lock & Dev Mode Find & Replace read-only
// ---------------------------------------------------------------------------

test('#6650: multiFrameLocalTransform and flip/rotate commands skip ancestor-locked frame children while transforming unlocked frame children', async () => {
  const doc = blank('MultiFrameAncestorLock')
  const lockedParent = node('frame', 0, 0, 200, 200)
  lockedParent.name = 'LockedParentA'
  lockedParent.locked = true
  const childLocked = node('rectangle', 20, 20, 60, 40)
  childLocked.name = 'ChildInLockedA'
  lockedParent.children = [childLocked.id]

  const unlockedParent = node('frame', 260, 0, 200, 200)
  unlockedParent.name = 'UnlockedParentB'
  const childUnlocked = node('rectangle', 20, 20, 60, 40)
  childUnlocked.name = 'ChildInUnlockedB'
  unlockedParent.children = [childUnlocked.id]

  for (const n of [lockedParent, childLocked, unlockedParent, childUnlocked]) doc.nodes[n.id] = n
  doc.pages[0].children = [lockedParent.id, unlockedParent.id]

  const editor = makeEditor(doc)
  const lockedBefore = [...editor.state.doc.nodes[childLocked.id].transform]
  const unlockedBefore = [...editor.state.doc.nodes[childUnlocked.id].transform]

  // Direct multiFrameLocalTransform: skips ChildInLockedA, flips ChildInUnlockedB.
  expect(multiFrameLocalTransform(editor, [childLocked.id, childUnlocked.id], 'flip-horizontal')).toBe(true)
  expect(editor.state.doc.nodes[childLocked.id].transform).toEqual(lockedBefore)
  expect(editor.state.doc.nodes[childUnlocked.id].transform[0]).toBeCloseTo(-1, 6)
  expect(editor.state.doc.nodes[childUnlocked.id].transform).not.toEqual(unlockedBefore)

  editor.undo()
  expect(editor.state.doc.nodes[childUnlocked.id].transform).toEqual(unlockedBefore)

  // Commands reject the entire mixed selection before invoking the local transform.
  editor.select([childLocked.id, childUnlocked.id])
  const beforeMixed = editor.authoredDocument
  for (const command of ['flip-horizontal', 'rotate-90-right'] as const) {
    await dispatchEditorCommand(editor, command)
    expect(editor.authoredDocument).toBe(beforeMixed)
    expect(editor.state.doc.nodes[childLocked.id].transform).toEqual(lockedBefore)
    expect(editor.state.doc.nodes[childUnlocked.id].transform).toEqual(unlockedBefore)
  }
  editor.select([childUnlocked.id])
  await dispatchEditorCommand(editor, 'flip-horizontal')
  expect(editor.state.doc.nodes[childLocked.id].transform).toEqual(lockedBefore)
  expect(editor.state.doc.nodes[childUnlocked.id].transform[0]).toBeCloseTo(-1, 6)

  editor.undo()
  await dispatchEditorCommand(editor, 'rotate-90-right')
  expect(editor.state.doc.nodes[childLocked.id].transform).toEqual(lockedBefore)
  expect(editor.state.doc.nodes[childUnlocked.id].transform[1]).toBeCloseTo(1, 6)

  // When every target has a locked ancestor, multiFrameLocalTransform returns false with no history entry.
  editor.undo()
  editor.update([unlockedParent.id], { locked: true })
  const versionBefore = editor.state.version
  expect(multiFrameLocalTransform(editor, [childLocked.id, childUnlocked.id], 'flip-horizontal')).toBe(false)
  expect(editor.state.version).toBe(versionBefore)
})

test('#6650: Figma Dev Mode locks LayerFindPanel to Find-only, disables Replace controls & Option+Cmd+F, and localizes rejection notices', () => {
  interfacePreference.set({ uiMode: 'figma', locale: 'en' })
  const doc = blank('DevModeFind')
  const scaled = node('text', 0, 0, 160, 28)
  scaled.name = 'Scaled'
  scaled.text = 'Scaled copy'
  const flag = node('text', 0, 40, 160, 28)
  flag.name = 'Flag'
  flag.text = '🇯X🇵'
  doc.nodes[scaled.id] = scaled
  doc.nodes[flag.id] = flag
  doc.pages[0].children = [scaled.id, flag.id]

  const editor = makeEditor(doc)
  const parents = editor.parentMap()

  // Turn on Figma Dev Mode + mutation restriction.
  setFigmaDevMode(true)
  editor.setMutationRestriction('开发模式只能查看，不能修改文档', 'figma-dev')

  expect(canReplaceLayerFindTarget(editor.state.doc, scaled.id, parents, undefined, true)).toBe(false)
  const blocked = replaceLayerFindTextDetailed(editor, [{ id: scaled.id }], 'Scaled', 'HACKED', false, false, 'one')
  expect(blocked).toEqual({ changed: 0, editable: 0 })
  expect(editor.state.doc.nodes[scaled.id].text).toBe('Scaled copy')

  // Opening with requested 'replace' in Dev Mode still locks LayerFindPanel into Find mode.
  requestLayerFind(null, 'replace')
  const host = mount(<LayerFindPanel editor={editor} generation={1} refocus={0} />)
  const findBtn = host.querySelector<HTMLButtonElement>('[data-find-mode="find"]')
  const replaceModeBtn = host.querySelector<HTMLButtonElement>('[data-find-mode="replace"]')
  expect(findBtn?.getAttribute('aria-pressed')).toBe('true')
  expect(replaceModeBtn?.disabled).toBe(true)
  expect(replaceModeBtn?.getAttribute('aria-pressed')).toBe('false')
  expect(host.querySelector('.layer-find-replace')).toBeNull()
  expect(host.querySelector('[data-find-actions]')).toBeNull()

  // Option+Cmd+F inside LayerFindPanel cannot enter replace mode while Dev Mode is active.
  const panelEl = host.querySelector<HTMLElement>('.layer-find')
  act(() => {
    panelEl?.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', code: 'KeyF', metaKey: true, altKey: true, bubbles: true, cancelable: true }))
  })
  expect(host.querySelector('.layer-find-replace')).toBeNull()
  expect(host.querySelector('[data-find-actions]')).toBeNull()

  // Leaving Dev Mode allows Replace mode; re-entering Dev Mode forces it back to Find mode.
  act(() => {
    setFigmaDevMode(false)
    editor.setMutationRestriction(undefined, 'figma-dev')
  })
  expect(host.querySelector<HTMLButtonElement>('[data-find-mode="replace"]')?.disabled).toBe(false)
  act(() => { host.querySelector<HTMLButtonElement>('[data-find-mode="replace"]')?.click() })
  expect(host.querySelector('.layer-find-replace')).not.toBeNull()

  act(() => {
    setFigmaDevMode(true)
    editor.setMutationRestriction('开发模式只能查看，不能修改文档', 'figma-dev')
  })
  expect(host.querySelector('.layer-find-replace')).toBeNull()
  expect(host.querySelector('[data-find-actions]')).toBeNull()

  // In editable English mode, a grapheme rejection notice is localized (never raw Chinese).
  act(() => {
    setFigmaDevMode(false)
    editor.setMutationRestriction(undefined, 'figma-dev')
  })
  act(() => { host.querySelector<HTMLButtonElement>('[data-find-mode="replace"]')?.click() })
  const queryInput = host.querySelector<HTMLInputElement>('.layer-find .layer-search input')
  expect(queryInput).not.toBeNull()
  act(() => {
    if (queryInput) setInputValue(queryInput, 'X')
  })
  act(() => { host.querySelector<HTMLButtonElement>('[data-find-action="replace-all"]')?.click() })
  const notice = host.querySelector('.layer-find-locked-notice')?.textContent ?? ''
  expect(notice).toMatch(/grapheme/i)
  expect(notice).not.toMatch(/[\u3400-\u9fff]/)
  expect(editor.state.doc.nodes[flag.id].text).toBe('🇯X🇵')
})
