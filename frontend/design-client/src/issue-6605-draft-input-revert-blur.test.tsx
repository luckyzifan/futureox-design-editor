// Mounted MixedNumberField / DraftInput / NumberField + real Editor/WASM + DesktopSession
// regression coverage for #6605. jsdom DOM events and authored document state only;
// no Electron/GPU acceptance claim.
import { act, useSyncExternalStore } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { DesktopBridge } from './desktop'
import { DesktopSession, type LeaveDecision } from './desktop-session'
import { DraftInput } from './DraftInput'
import { dispatchEditorCommand } from './editor-commands'
import { Editor } from './engine'
import { NumberField } from './fields'
import { interfacePreference } from './interface-preference'
import { MixedNumberField } from './MixedNumberField'
import { blank, node, uid, type DesignDocument } from './model'
import { propertyExpression } from './numeric-expression'
import { PendingEditContext } from './pending-edit-context'
import {
  commitPendingEdits,
  commitPendingEditsAtPointer,
  hasPendingEdits,
  pendingEditOwnsTarget,
  pendingEditRevertsOnBlur,
  registerPendingEdit,
} from './pending-edits'
import { resizeNodeDimension, selectionMetric, setNodePosition } from './selection-properties'
import { installDom, installTestGlobals } from './test-dom'

const DOM_GLOBALS = [
  'window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'Element', 'Node',
  'Event', 'MouseEvent', 'KeyboardEvent', 'CompositionEvent', 'FocusEvent', 'localStorage', 'SVGElement',
] as const

const bootstrap = await vi.hoisted(async () => {
  const { installDom } = await import('./test-dom')
  return installDom([
    'window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'Element', 'Node',
    'Event', 'MouseEvent', 'KeyboardEvent', 'CompositionEvent', 'FocusEvent', 'localStorage', 'SVGElement',
  ])
})
bootstrap.window.close()

let dom: ReturnType<typeof installDom>
let root: Root
let mount: HTMLDivElement
let canvas: HTMLDivElement
let editor: Editor
let leftId: string
let rightId: string
let page1Id: string
let page2Id: string
let errors: unknown[][]
let sessions: DesktopSession[]

beforeEach(() => {
  interfacePreference.reset()
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  dom = installDom([...DOM_GLOBALS])
  installTestGlobals({ IS_REACT_ACT_ENVIRONMENT: true })
  const doc: DesignDocument = blank('6605')
  const left = node('rectangle', 100, 40, 80, 60)
  left.name = '左侧矩形'
  const right = node('rectangle', 220, 40, 140, 60)
  right.name = '右侧矩形'
  doc.nodes = { [left.id]: left, [right.id]: right }
  doc.pages[0].children = [left.id, right.id]
  page1Id = doc.pages[0].id
  page2Id = uid()
  doc.pages.push({ id: page2Id, name: '页面 2', children: [], background: doc.pages[0].background })
  leftId = left.id
  rightId = right.id
  editor = new Editor(doc)
  editor.select([leftId, rightId])
  mount = document.createElement('div')
  canvas = document.createElement('div')
  canvas.dataset.testid = 'canvas'
  canvas.tabIndex = -1
  document.body.append(canvas, mount)
  root = createRoot(mount)
  errors = []
  sessions = []
  const original = console.error.bind(console)
  vi.spyOn(console, 'error').mockImplementation((...args) => { errors.push(args); original(...args) })
})

afterEach(async () => {
  for (const session of sessions.splice(0)) session.dispose()
  await act(async () => root.unmount())
  editor.dispose()
  dom.window.close()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  expect(errors).toEqual([])
})

function makeSession() {
  const ok = { status: 'ok' } as const
  const bridge = {
    version: 1,
    renderPolicy: Object.freeze({ cpuOnly: true }),
    listCatalog: vi.fn(async () => ({ ...ok, projects: [], directories: [], files: [] })),
    selectCatalogDirectory: vi.fn(async () => ({ status: 'cancelled' as const })),
    scanCatalogDirectory: vi.fn(async () => ({ ...ok, directoryId: 'directory', files: [], truncated: false })),
    openCatalogFile: vi.fn(async () => ({ status: 'cancelled' as const })),
    openDocument: vi.fn(async () => ({ status: 'cancelled' as const })),
    acceptDocument: vi.fn(async () => ok),
    setDirty: vi.fn(async (_dirty: boolean) => {}),
    readRecovery: vi.fn(async () => ({ status: 'cancelled' as const })),
    writeRecovery: vi.fn(async () => ok),
    clearRecovery: vi.fn(async () => ok),
    saveDocument: vi.fn(async (_payload: unknown) => ({ ...ok, handle: 'file-6605', displayName: 'test-6605.fd' })),
  } as unknown as DesktopBridge
  const confirm = vi.fn(async (): Promise<LeaveDecision> => 'cancel')
  const session = new DesktopSession(bridge, editor, confirm)
  sessions.push(session)
  return { session, bridge }
}

function MixedFieldsHarness() {
  const state = useSyncExternalStore(editor.subscribe, editor.snapshot)
  const ids = state.selection.filter(id => !!state.doc.nodes[id])
  const xs = ids.map(id => state.doc.nodes[id].transform[4])
  const ws = ids.map(id => state.doc.nodes[id].width)
  const sharedX = xs.length && xs.every(value => value === xs[0]) ? xs[0] : undefined
  const sharedW = ws.length && ws.every(value => value === ws[0]) ? ws[0] : undefined
  return (
    <PendingEditContext.Provider value={editor}>
      <MixedNumberField
        label="X"
        unit="length"
        diagnosticFamily={2}
        value={sharedX}
        min={-1e6}
        max={1e6}
        bases={xs}
        onExpression={expression => editor.updateProperties(ids, target => {
          setNodePosition(target, 'x', propertyExpression(expression, target.transform[4], 'length'), editor.state.doc)
        }, '修改 X')}
        onChange={value => editor.updateProperties(ids, target => {
          setNodePosition(target, 'x', value, editor.state.doc)
        }, '修改 X')}
      />
      <MixedNumberField
        label="W"
        unit="length"
        diagnosticFamily={3}
        value={sharedW}
        min={0.01}
        max={1e6}
        bases={ws}
        onExpression={expression => editor.updateProperties(ids, target => {
          resizeNodeDimension(target, 'width', propertyExpression(expression, target.width, 'length'), editor.state.doc)
        }, '修改 W')}
        onChange={value => editor.updateProperties(ids, target => {
          resizeNodeDimension(target, 'width', value, editor.state.doc)
        }, '修改 W')}
      />
    </PendingEditContext.Provider>
  )
}

function field(label: string) {
  const el = mount.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)
  expect(el, `Missing input ${label}`).not.toBeNull()
  return el!
}

async function type(input: HTMLInputElement, value: string) {
  await act(async () => {
    input.focus()
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
  })
}

async function press(input: HTMLInputElement, key: string) {
  await act(async () => {
    input.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
  })
}

async function blur(input: HTMLInputElement) {
  await act(async () => {
    input.blur()
  })
}

function positionsX() {
  return [editor.state.doc.nodes[leftId].transform[4], editor.state.doc.nodes[rightId].transform[4]]
}

test('#6605 MixedNumberField invalid text rolls back on blur and unblocks shortcuts, page switch, and save', async () => {
  const { session, bridge } = makeSession()
  await session.start()
  await act(async () => root.render(<MixedFieldsHarness />))
  const before = editor.state.doc

  for (const [label, invalid] of [['X', 'abc'], ['W', '-50'], ['X', '10+']] as const) {
    const input = field(label)
    await type(input, invalid)
    expect(hasPendingEdits(editor)).toBe(true)
    expect(pendingEditOwnsTarget(editor, input)).toBe(true)
    expect(pendingEditRevertsOnBlur(editor, input)).toBe(true)

    await blur(input)
    expect(input.value).toBe('')
    expect(input.validity.customError).toBe(false)
    expect(input.getAttribute('aria-invalid')).toBe('false')
    expect(hasPendingEdits(editor)).toBe(false)
    expect(commitPendingEdits(editor)).toBe(true)
    expect(editor.state.doc).toBe(before)
    expect(editor.canUndo).toBe(false)
  }

  // Shortcuts / editor commands (group, undo, duplicate, delete) are completely unblocked.
  await act(async () => { await dispatchEditorCommand(editor, 'group') })
  expect(editor.state.message).not.toContain('文字输入尚未完成')
  expect(editor.state.selection).toHaveLength(1)
  expect(editor.state.doc.nodes[editor.state.selection[0]].kind).toBe('group')

  await act(async () => { await dispatchEditorCommand(editor, 'undo') })
  expect(new Set(editor.state.selection)).toEqual(new Set([leftId, rightId]))

  await act(async () => { await dispatchEditorCommand(editor, 'duplicate') })
  expect(editor.state.doc.pages[0].children).toHaveLength(4)

  await act(async () => { await dispatchEditorCommand(editor, 'delete') })
  expect(editor.state.doc.pages[0].children).toHaveLength(2)

  // Page switch is unblocked.
  await act(async () => { editor.set({ page: page2Id }) })
  expect(editor.state.page).toBe(page2Id)
  await act(async () => { editor.set({ page: page1Id }) })
  expect(editor.state.page).toBe(page1Id)

  // Save is unblocked.
  expect(await act(async () => session.save())).toBe(true)
  expect(bridge.saveDocument).toHaveBeenCalledTimes(1)
})

test('#6605 MixedNumberField invalid text + canvas click settles without spurious notice and unblocks commands', async () => {
  await act(async () => root.render(<MixedFieldsHarness />))
  const before = editor.state.doc

  for (const pressEnterFirst of [false, true] as const) {
    const input = field('X')
    await type(input, 'abc')
    if (pressEnterFirst) {
      await press(input, 'Enter')
      expect(input.value).toBe('abc')
      expect(input.getAttribute('aria-invalid')).toBe('true')
      expect(hasPendingEdits(editor)).toBe(true)
    }

    const notifySpy = vi.spyOn(editor, 'notify')
    let settled = false
    await act(async () => {
      settled = commitPendingEditsAtPointer(editor, canvas, document.activeElement)
    })

    expect(settled).toBe(true)
    expect(document.activeElement).not.toBe(input)
    expect(input.value).toBe('')
    expect(input.validity.customError).toBe(false)
    expect(hasPendingEdits(editor)).toBe(false)
    expect(commitPendingEdits(editor)).toBe(true)
    expect(editor.state.doc).toBe(before)
    expect(notifySpy).not.toHaveBeenCalled()
    notifySpy.mockRestore()
  }

  // Subsequent group and delete commands succeed cleanly.
  await act(async () => { await dispatchEditorCommand(editor, 'group') })
  expect(editor.state.doc.nodes[editor.state.selection[0]].kind).toBe('group')
  await act(async () => { await dispatchEditorCommand(editor, 'delete') })
  expect(editor.state.doc.pages[0].children).toHaveLength(0)
  await act(async () => { editor.undo(); editor.undo() })
  expect(editor.state.doc).toEqual(before)
})

test('#6605 commitPendingEditsAtPointer forwards deferNavigation when blurring invalid numeric drafts', async () => {
  await act(async () => root.render(<MixedFieldsHarness />))
  const deferredCommit = vi.fn(() => false)
  const unregister = registerPendingEdit(editor, {
    dirty: () => true,
    commit: deferredCommit,
    deferNavigation: true,
  })
  try {
    const input = field('X')
    await type(input, 'abc')

    let settled = false
    await act(async () => {
      settled = commitPendingEditsAtPointer(editor, canvas, document.activeElement, { deferNavigation: true })
    })
    expect(settled).toBe(true)
    expect(input.value).toBe('')
    expect(deferredCommit).not.toHaveBeenCalled()

    // Without deferNavigation, the non-deferred pending edit still vetoes and restores focus.
    await type(input, 'abc')
    let blocked = true
    await act(async () => {
      blocked = commitPendingEditsAtPointer(editor, canvas, document.activeElement)
    })
    expect(blocked).toBe(false)
    expect(deferredCommit).toHaveBeenCalledTimes(1)
    expect(document.activeElement).toBe(input)
  } finally {
    unregister()
  }
})

test('#6605 generic DraftInput reverts invalid text on blur, canvas click, and context-menu dismiss while keeping Enter/direct-commit contracts', async () => {
  function GenericHarness({ revertOnBlur }: { revertOnBlur?: boolean }) {
    const state = useSyncExternalStore(editor.subscribe, editor.snapshot)
    return (
      <PendingEditContext.Provider value={editor}>
        <DraftInput
          aria-label="尖角限制"
          value={String(state.doc.nodes[leftId].width)}
          revertOnBlur={revertOnBlur}
          validate={raw => {
            const num = Number(raw.trim())
            return raw.trim() !== '' && Number.isFinite(num) && num >= 1 && num <= 1000
          }}
          onCommit={raw => editor.updateProperties([leftId], { width: Number(raw.trim()) })}
        />
      </PendingEditContext.Provider>
    )
  }

  await act(async () => root.render(<GenericHarness />))
  const input = field('尖角限制')

  // 1. While focused, Enter and direct commitPendingEdits preserve invalid draft (existing contract).
  await type(input, 'abc')
  expect(pendingEditRevertsOnBlur(editor, input)).toBe(true)
  await press(input, 'Enter')
  expect(input.value).toBe('abc')
  expect(input.validity.customError).toBe(true)
  let directCommit = true
  await act(async () => { directCommit = commitPendingEdits(editor) })
  expect(directCommit).toBe(false)

  // 2. Blur rolls back invalid draft and clears pending edit.
  await blur(input)
  expect(input.value).toBe('80')
  expect(input.validity.customError).toBe(false)
  expect(hasPendingEdits(editor)).toBe(false)
  expect(commitPendingEdits(editor)).toBe(true)

  // 3. Canvas pointerdown capture rolls back invalid draft without spurious notification.
  await type(input, 'xyz')
  const notifySpy = vi.spyOn(editor, 'notify')
  let settled = false
  await act(async () => {
    settled = commitPendingEditsAtPointer(editor, canvas, document.activeElement)
  })
  expect(settled).toBe(true)
  expect(input.value).toBe('80')
  expect(hasPendingEdits(editor)).toBe(false)
  expect(notifySpy).not.toHaveBeenCalled()
  notifySpy.mockRestore()

  // 4. Context-menu blur deferral rolls back invalid draft when dismissing outside menu.
  const menu = document.createElement('div')
  menu.className = 'editable-context-menu'
  const menuButton = document.createElement('button')
  menuButton.type = 'button'
  menu.append(menuButton)
  document.body.append(menu)
  try {
    await type(input, 'bad')
    await act(async () => {
      menuButton.focus()
    })
    expect(document.activeElement).toBe(menuButton)
    expect(hasPendingEdits(editor)).toBe(true)
    await act(async () => {
      canvas.dispatchEvent(new dom.window.MouseEvent('pointerdown', { bubbles: true, cancelable: true }))
    })
    expect(input.value).toBe('80')
    expect(hasPendingEdits(editor)).toBe(false)
    expect(commitPendingEdits(editor)).toBe(true)
  } finally {
    menu.remove()
  }

  // 5. Explicit revertOnBlur={false} opt-out keeps invalid draft across blur.
  await act(async () => root.render(<GenericHarness revertOnBlur={false} />))
  const optedOut = field('尖角限制')
  await type(optedOut, 'still-invalid')
  expect(pendingEditRevertsOnBlur(editor, optedOut)).toBe(false)
  await blur(optedOut)
  expect(optedOut.value).toBe('still-invalid')
  expect(hasPendingEdits(editor)).toBe(true)
  await press(optedOut, 'Escape')
  expect(hasPendingEdits(editor)).toBe(false)
})

test('#6605 valid MixedNumberField edits commit on blur, canvas click, and save with single undo; IME still vetoes', async () => {
  const { session, bridge } = makeSession()
  await session.start()
  await act(async () => root.render(<MixedFieldsHarness />))
  const original = editor.state.doc

  // 1. Valid absolute edit commits on blur and unifies selection, undo restores mixed state.
  await type(field('X'), '160')
  await blur(field('X'))
  expect(positionsX()).toEqual([160, 160])
  expect(hasPendingEdits(editor)).toBe(false)
  await act(async () => { editor.undo() })
  expect(editor.state.doc).toEqual(original)
  expect(positionsX()).toEqual([100, 220])

  // 2. Valid relative expression commits on canvas click (commitPendingEditsAtPointer).
  const mixedInput = field('X')
  await type(mixedInput, '+=15')
  let settled = false
  await act(async () => {
    settled = commitPendingEditsAtPointer(editor, canvas, document.activeElement)
  })
  expect(settled).toBe(true)
  expect(positionsX()).toEqual([115, 235])
  expect(hasPendingEdits(editor)).toBe(false)
  expect(mixedInput.value).toBe('')
  await act(async () => { editor.undo() })
  expect(positionsX()).toEqual([100, 220])

  // 3. Valid relative expression commits atomically on save.
  await type(field('X'), '+=20')
  expect(await act(async () => session.save())).toBe(true)
  expect(positionsX()).toEqual([120, 240])
  expect(hasPendingEdits(editor)).toBe(false)
  expect(bridge.saveDocument).toHaveBeenCalledTimes(1)

  // 4. Active IME composition still vetoes blur, canvas click, and save until compositionend.
  const imeInput = field('X')
  await act(async () => {
    imeInput.focus()
    imeInput.dispatchEvent(new dom.window.CompositionEvent('compositionstart', { bubbles: true }))
  })
  expect(hasPendingEdits(editor)).toBe(true)
  await blur(imeInput)
  expect(hasPendingEdits(editor)).toBe(true)
  await act(async () => {
    imeInput.focus()
    expect(commitPendingEditsAtPointer(editor, canvas, document.activeElement)).toBe(false)
  })
  expect(await act(async () => session.save())).toBe(false)
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(imeInput, '+=5')
    imeInput.dispatchEvent(new dom.window.CompositionEvent('compositionend', { bubbles: true }))
  })
  await blur(imeInput)
  expect(positionsX()).toEqual([125, 245])
  expect(hasPendingEdits(editor)).toBe(false)
})

test('#6605 single-selection NumberField canvas click rolls back invalid draft cleanly without spurious notice', async () => {
  editor.select([leftId])
  function SingleHarness() {
    const state = useSyncExternalStore(editor.subscribe, editor.snapshot)
    const layer = state.doc.nodes[leftId]
    return (
      <PendingEditContext.Provider value={editor}>
        <NumberField
          label="W"
          unit="length"
          value={selectionMetric(layer, 'width', state.doc)}
          min={0.01}
          onChange={value => editor.updateProperties([leftId], target => resizeNodeDimension(target, 'width', value, editor.state.doc))}
        />
      </PendingEditContext.Provider>
    )
  }

  await act(async () => root.render(<SingleHarness />))
  const input = field('W')
  await type(input, 'abc')
  const notifySpy = vi.spyOn(editor, 'notify')
  let settled = false
  await act(async () => {
    settled = commitPendingEditsAtPointer(editor, canvas, document.activeElement)
  })
  expect(settled).toBe(true)
  expect(input.value).toBe('80')
  expect(input.validity.customError).toBe(false)
  expect(hasPendingEdits(editor)).toBe(false)
  expect(notifySpy).not.toHaveBeenCalled()
})
