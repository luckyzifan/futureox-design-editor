// @vitest-environment jsdom
// Round-19L regression suite:
// - #7484: Smart typography nested quotes & selection replacement, inline CanvasTextEditor
//          collapsed-caret typingStyle preservation on `--`/`...` + synchronous caret sync,
//          and syncLinkedTextPaths tracking text-node parent movement/rotation/reparenting.
// - #7498: Sketch desktop mode default restoring last document zoom & viewport on save/close/reopen
//          while preserving Sketch explicit opt-out, Figma default fit, and #4044 guarantees.
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { InterfaceSettings } from './AdaptivePanels'
import { CAMERA_STATE_KEY } from './camera-state'
import type { DesktopBridge, WorkspaceOpened } from './desktop'
import { DesktopSession } from './desktop-session'
import { Editor } from './engine'
import { allParents, worldMatrix } from './geometry'
import { applyInterfaceLayout } from './interface-layout'
import {
  createInterfacePreference,
  DEFAULT_INTERFACE_PREFERENCES,
  DEFAULT_REMEMBER_VIEWPORT_BY_MODE,
  INTERFACE_PREFERENCE_KEY,
  interfacePreference,
  interfaceText,
} from './interface-preference'
import { blank, node, validateDocument, type DesignDocument, type Matrix } from './model'
import { shortcutPlatform } from './shortcut-profiles'
import { applySmartTypographyEdit } from './smart-typography'
import {
  linkTextPathToSource,
  linkedTextPathSourceId,
  produceTextPathSyncedDraft,
  resolveLinkedTextPath,
  syncLinkedTextPaths,
} from './text-path-link'
import { CanvasTextEditor } from './TextEditor'

const editors: Editor[] = []
const sessions: DesktopSession[] = []
let roots: { root: Root; host: HTMLElement }[] = []

function trackEditor(doc: DesignDocument): Editor {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

function mountNode(): { root: Root; host: HTMLDivElement } {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  roots.push({ root, host })
  return { root, host }
}

function setTextareaValue(area: HTMLTextAreaElement, value: string, caret: number, inputType?: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set
  setter?.call(area, value)
  area.setSelectionRange(caret, caret)
  const ev = typeof InputEvent === 'function' && inputType
    ? new InputEvent('input', { bubbles: true, inputType })
    : new Event('input', { bubbles: true })
  area.dispatchEvent(ev)
}

function dispatchBeforeInput(area: HTMLTextAreaElement, start: number, end = start) {
  area.setSelectionRange(start, end)
  const ev = typeof InputEvent === 'function'
    ? new InputEvent('beforeinput', { bubbles: true, cancelable: true, inputType: 'insertText' })
    : new Event('beforeinput', { bubbles: true, cancelable: true })
  area.dispatchEvent(ev)
}

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  localStorage.clear()
  interfacePreference.reset()
})

afterEach(async () => {
  for (const { root, host } of roots.splice(0)) {
    await act(async () => root.unmount())
    host.remove()
  }
  for (const session of sessions.splice(0)) session.dispose()
  for (const editor of editors.splice(0)) editor.dispose()
  localStorage.clear()
  interfacePreference.reset()
  vi.restoreAllMocks()
})

describe('#7484 smart typography: nested quotes, CJK opening delimiters, and selection replacement', () => {
  test('nested quotes produce matching opening and closing curly quotes in both nesting orders', () => {
    // "'hello'" -> “ ‘ h e l l o ’ ”
    let text = ''
    for (const ch of `"'hello'"`) {
      const next = text + ch
      const smart = applySmartTypographyEdit(text, next, next.length)
      text = smart ? smart.text : next
    }
    expect(text).toBe('\u201c\u2018hello\u2019\u201d')

    // '"hello"' -> ‘ “ h e l l o ” ’
    let reverse = ''
    for (const ch of `'"hello"'`) {
      const next = reverse + ch
      const smart = applySmartTypographyEdit(reverse, next, next.length)
      reverse = smart ? smart.text : next
    }
    expect(reverse).toBe('\u2018\u201chello\u201d\u2019')
  })

  test('CJK and fullwidth opening delimiters precede opening curly quotes', () => {
    for (const opener of ['（', '【', '「', '『', '《', '〈', '〔', '｛', '［']) {
      expect(applySmartTypographyEdit(opener, `${opener}"`, 2)).toEqual({ text: `${opener}\u201c`, caret: 2 })
      expect(applySmartTypographyEdit(opener, `${opener}'`, 2)).toEqual({ text: `${opener}\u2018`, caret: 2 })
    }
  })

  test('replacing a selected range with a single quote, dash, or dot applies smart typography without breaking paste or deletion guards', () => {
    // Replace entire text with `"` -> opening curly quote
    expect(applySmartTypographyEdit('hello', '"', 1)).toEqual({ text: '\u201c', caret: 1 })
    // Replace word after space with `"` -> opening curly quote
    expect(applySmartTypographyEdit('hello world', 'hello "', 7)).toEqual({ text: 'hello \u201c', caret: 7 })
    // Replace trailing selection after text with `"` -> closing curly quote
    expect(applySmartTypographyEdit('\u201chello world', '\u201chello"', 7)).toEqual({ text: '\u201chello\u201d', caret: 7 })
    // Replace single character in middle with `'` -> opening curly single quote
    expect(applySmartTypographyEdit('hello x world', "hello ' world", 7)).toEqual({ text: 'hello \u2018 world', caret: 7 })
    // Replace selection after `-` or `..` with `-` or `.` -> em-dash / ellipsis
    expect(applySmartTypographyEdit('a-xyz', 'a--', 3)).toEqual({ text: 'a\u2014', caret: 2 })
    expect(applySmartTypographyEdit('wait..xyz', 'wait...', 7)).toEqual({ text: 'wait\u2026', caret: 5 })
    // Explicit replacedRange allows replacing straight-quoted selection cleanly
    expect(applySmartTypographyEdit('"hello"', '"', 1, [0, 7])).toEqual({ text: '\u201c', caret: 1 })

    // Negative controls: deletions and multi-char pastes must return null
    expect(applySmartTypographyEdit('a"b', 'a"', 2)).toBeNull()
    expect(applySmartTypographyEdit('a--b', 'a--', 3)).toBeNull()
    expect(applySmartTypographyEdit('wait...x', 'wait...', 7)).toBeNull()
    expect(applySmartTypographyEdit('a"b', 'a"', 2, [3, 3])).toBeNull()
    expect(applySmartTypographyEdit('', 'pasted "quotes" -- ...', 22)).toBeNull()
    expect(applySmartTypographyEdit('0123456789', '0ab"89', 4)).toBeNull()
    expect(applySmartTypographyEdit('0123456789', '0ab"89', 4, [1, 8])).toBeNull()
  })
})

describe('#7484 CanvasTextEditor: typingStyle preservation on --/... and synchronous caret sync', () => {
  async function mountCanvasText(initialText: string) {
    interfacePreference.set({ uiMode: 'figma', figmaSmartQuotes: true })
    const doc = blank('Smart Typography Inline')
    const txt = node('text', 20, 20, 260, 60)
    txt.text = initialText
    doc.nodes[txt.id] = txt
    doc.pages[0].children = [txt.id]
    const editor = trackEditor(doc)
    const onClose = vi.fn()
    const onPreview = vi.fn()
    const { root, host } = mountNode()
    const matrix: Matrix = [1, 0, 0, 1, 0, 0]
    await act(async () => {
      root.render(
        <CanvasTextEditor
          node={editor.state.doc.nodes[txt.id]}
          document={editor.state.doc}
          editor={editor}
          matrix={matrix}
          viewport={{ width: 900, height: 600 }}
          onClose={onClose}
          onPreview={onPreview}
        />,
      )
    })
    const area = host.querySelector<HTMLTextAreaElement>('textarea[data-canvas-text-editor]')
    if (!area) throw new Error('CanvasTextEditor textarea missing')
    const unmount = async () => {
      await act(async () => root.unmount())
      host.remove()
      roots = roots.filter(entry => entry.root !== root)
    }
    return { editor, txt, area, host, onClose, onPreview, unmount }
  }

  test('typing -- and ... preserves collapsed-caret bold typingStyle on the produced symbol and subsequent characters, and syncs caret before rAF', async () => {
    const rafCallbacks: FrameRequestCallback[] = []
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation(cb => {
      rafCallbacks.push(cb)
      return rafCallbacks.length
    })

    // 1. Em-dash `--` -> `—` preserves bold typingStyle at collapsed caret offset 3
    const dash = await mountCanvasText('Hi-')
    await act(async () => {
      dash.area.focus()
      dash.area.setSelectionRange(3, 3)
      dash.area.dispatchEvent(new Event('select', { bubbles: true }))
    })
    // Activate bold typingStyle at offset 3 (⌘B on mac / Ctrl+B otherwise)
    const isMac = shortcutPlatform() === 'mac'
    const boldDash = new KeyboardEvent('keydown', { key: 'b', code: 'KeyB', metaKey: isMac, ctrlKey: !isMac, bubbles: true, cancelable: true })
    await act(async () => {
      dash.area.dispatchEvent(boldDash)
    })
    expect(boldDash.defaultPrevented).toBe(true)
    await act(async () => {
      dispatchBeforeInput(dash.area, 3, 3)
      setTextareaValue(dash.area, 'Hi--', 4, 'insertText')
    })

    // Synchronous caret sync: textarea value & caret are already updated BEFORE any rAF runs
    expect(dash.area.value).toBe('Hi\u2014')
    expect(dash.area.selectionStart).toBe(3)
    expect(dash.area.selectionEnd).toBe(3)
    expect(rafCallbacks).toHaveLength(0)

    const dashDraft = dash.onPreview.mock.calls.at(-1)?.[0]
    expect(dashDraft?.text).toBe('Hi\u2014')
    expect(dashDraft?.textRuns).toEqual(
      expect.arrayContaining([expect.objectContaining({ start: 2, end: 3, weight: 700 })]),
    )

    // Typing 'a' immediately after `—` (without waiting for rAF) inserts at caret 3 and stays bold
    await act(async () => {
      const pos = dash.area.selectionStart
      dispatchBeforeInput(dash.area, pos, pos)
      setTextareaValue(dash.area, `${dash.area.value.slice(0, pos)}a${dash.area.value.slice(pos)}`, pos + 1, 'insertText')
    })
    await act(async () => {
      dash.area.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    const committedDash = dash.editor.state.doc.nodes[dash.txt.id]
    expect(committedDash.text).toBe('Hi\u2014a')
    expect(committedDash.textRuns?.some(r => r.start <= 2 && r.end >= 3 && r.weight === 700)).toBe(true)
    expect(committedDash.textRuns?.some(r => r.start <= 3 && r.end >= 4 && r.weight === 700)).toBe(true)
    await dash.unmount()

    // 2. Ellipsis `...` -> `…` preserves bold typingStyle at collapsed caret offset 6
    const dots = await mountCanvasText('wait..')
    await act(async () => {
      dots.area.focus()
      dots.area.setSelectionRange(6, 6)
      dots.area.dispatchEvent(new Event('select', { bubbles: true }))
    })
    const boldDots = new KeyboardEvent('keydown', { key: 'b', code: 'KeyB', metaKey: isMac, ctrlKey: !isMac, bubbles: true, cancelable: true })
    await act(async () => {
      dots.area.dispatchEvent(boldDots)
    })
    expect(boldDots.defaultPrevented).toBe(true)
    await act(async () => {
      dispatchBeforeInput(dots.area, 6, 6)
      setTextareaValue(dots.area, 'wait...', 7, 'insertText')
    })

    expect(dots.area.value).toBe('wait\u2026')
    expect(dots.area.selectionStart).toBe(5)
    expect(dots.area.selectionEnd).toBe(5)
    expect(rafCallbacks).toHaveLength(0)

    const dotsDraft = dots.onPreview.mock.calls.at(-1)?.[0]
    expect(dotsDraft?.text).toBe('wait\u2026')
    expect(dotsDraft?.textRuns).toEqual(
      expect.arrayContaining([expect.objectContaining({ start: 4, end: 5, weight: 700 })]),
    )

    // Rapid follow-up 'a' keeps bold and lands right after `…`
    await act(async () => {
      const pos = dots.area.selectionStart
      dispatchBeforeInput(dots.area, pos, pos)
      setTextareaValue(dots.area, `${dots.area.value.slice(0, pos)}a${dots.area.value.slice(pos)}`, pos + 1, 'insertText')
    })
    await act(async () => {
      dots.area.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    const committedDots = dots.editor.state.doc.nodes[dots.txt.id]
    expect(committedDots.text).toBe('wait\u2026a')
    expect(committedDots.textRuns?.some(r => r.start <= 4 && r.end >= 5 && r.weight === 700)).toBe(true)
    expect(committedDots.textRuns?.some(r => r.start <= 5 && r.end >= 6 && r.weight === 700)).toBe(true)
    await dots.unmount()

    // 3. Control: ordinary bold character insertion at the same offset still works cleanly
    const plain = await mountCanvasText('Hi-')
    await act(async () => {
      plain.area.focus()
      plain.area.setSelectionRange(3, 3)
      plain.area.dispatchEvent(new Event('select', { bubbles: true }))
    })
    const boldPlain = new KeyboardEvent('keydown', { key: 'b', code: 'KeyB', metaKey: isMac, ctrlKey: !isMac, bubbles: true, cancelable: true })
    await act(async () => { plain.area.dispatchEvent(boldPlain) })
    expect(boldPlain.defaultPrevented).toBe(true)
    await act(async () => {
      dispatchBeforeInput(plain.area, 3, 3)
      setTextareaValue(plain.area, 'Hi-a', 4, 'insertText')
    })
    expect(plain.onPreview.mock.calls.at(-1)?.[0]?.textRuns).toEqual(
      expect.arrayContaining([expect.objectContaining({ start: 3, end: 4, weight: 700 })]),
    )
    await plain.unmount()
  })

  test('mid-text rapid --a / ...a typing, nested quotes, selection replacement, and negative controls work in CanvasTextEditor', async () => {
    // Mid-text `--a` never misplaces caret onto following text
    const mid = await mountCanvasText('Hi-world')
    await act(async () => {
      mid.area.focus()
      mid.area.setSelectionRange(3, 3)
      mid.area.dispatchEvent(new Event('select', { bubbles: true }))
    })
    await act(async () => {
      dispatchBeforeInput(mid.area, 3, 3)
      setTextareaValue(mid.area, 'Hi--world', 4, 'insertText')
    })
    expect(mid.area.value).toBe('Hi\u2014world')
    expect(mid.area.selectionStart).toBe(3)
    await act(async () => {
      const pos = mid.area.selectionStart
      dispatchBeforeInput(mid.area, pos, pos)
      setTextareaValue(mid.area, `${mid.area.value.slice(0, pos)}a${mid.area.value.slice(pos)}`, pos + 1, 'insertText')
    })
    expect(mid.area.value).toBe('Hi\u2014aworld')
    expect(mid.area.selectionStart).toBe(4)
    await mid.unmount()

    // Mid-text `...a` synchronously places caret right after `…`
    const midDots = await mountCanvasText('go..now')
    await act(async () => {
      midDots.area.focus()
      midDots.area.setSelectionRange(4, 4)
      midDots.area.dispatchEvent(new Event('select', { bubbles: true }))
    })
    await act(async () => {
      dispatchBeforeInput(midDots.area, 4, 4)
      setTextareaValue(midDots.area, 'go...now', 5, 'insertText')
    })
    expect(midDots.area.value).toBe('go\u2026now')
    expect(midDots.area.selectionStart).toBe(3)
    await act(async () => {
      const pos = midDots.area.selectionStart
      dispatchBeforeInput(midDots.area, pos, pos)
      setTextareaValue(midDots.area, `${midDots.area.value.slice(0, pos)}a${midDots.area.value.slice(pos)}`, pos + 1, 'insertText')
    })
    expect(midDots.area.value).toBe('go\u2026anow')
    expect(midDots.area.selectionStart).toBe(4)
    await midDots.unmount()

    // Nested quotes typed interactively produce “ ‘hello’ ”
    const nested = await mountCanvasText('')
    await act(async () => {
      nested.area.focus()
      nested.area.setSelectionRange(0, 0)
      nested.area.dispatchEvent(new Event('select', { bubbles: true }))
    })
    for (const ch of `"'hello'"`) {
      await act(async () => {
        const pos = nested.area.selectionStart
        dispatchBeforeInput(nested.area, pos, pos)
        setTextareaValue(nested.area, nested.area.value + ch, pos + 1, 'insertText')
      })
    }
    expect(nested.area.value).toBe('\u201c\u2018hello\u2019\u201d')
    await nested.unmount()

    // Selection replacement in CanvasTextEditor turns straight quote into curly quote
    const sel = await mountCanvasText('hello world')
    await act(async () => {
      sel.area.focus()
      sel.area.setSelectionRange(6, 11)
      sel.area.dispatchEvent(new Event('select', { bubbles: true }))
    })
    await act(async () => {
      dispatchBeforeInput(sel.area, 6, 11)
      setTextareaValue(sel.area, 'hello "', 7, 'insertText')
    })
    expect(sel.area.value).toBe('hello \u201c')
    expect(sel.area.selectionStart).toBe(7)
    await sel.unmount()

    // Negative control: insertFromPaste and figmaSmartQuotes:false do not rewrite ASCII
    const paste = await mountCanvasText('hello')
    await act(async () => {
      paste.area.focus()
      paste.area.setSelectionRange(5, 5)
      dispatchBeforeInput(paste.area, 5, 5)
      setTextareaValue(paste.area, 'hello"', 6, 'insertFromPaste')
    })
    expect(paste.area.value).toBe('hello"')

    await act(async () => {
      interfacePreference.set({ figmaSmartQuotes: false })
    })
    await act(async () => {
      dispatchBeforeInput(paste.area, 6, 6)
      setTextareaValue(paste.area, 'hello""', 7, 'insertText')
    })
    expect(paste.area.value).toBe('hello""')
    await paste.unmount()
  })
})

describe('#7484 syncLinkedTextPaths tracks text-node parent move, rotation, ancestor shift, and reparenting', () => {
  function linkedGroupDoc() {
    const doc = blank('Linked text parent sync')
    doc.schemaVersion = 42
    const circle = node('ellipse', 0, 0, 120, 120)
    const grp = node('group', 0, 0, 120, 120)
    const txt = node('text', 0, 0, 120, 120)
    txt.text = 'Along circle'
    grp.children = [txt.id]
    doc.nodes[circle.id] = circle
    doc.nodes[grp.id] = grp
    doc.nodes[txt.id] = txt
    doc.pages[0].children = [circle.id, grp.id]

    const parents = allParents(doc)
    const resolved = resolveLinkedTextPath(doc, circle, parents, grp.id)
    if (!resolved) throw new Error('expected resolved circle textPath')
    txt.textPath = { network: resolved.network, offset: 0, normal: 0, reverse: false }
    txt.transform = resolved.transform
    txt.width = resolved.width
    txt.height = resolved.height
    linkTextPathToSource(txt, circle.id)
    return { doc, circle, grp, txt }
  }

  function expectSameMatrix(actual: readonly number[], expected: readonly number[]) {
    expect(actual).toHaveLength(6)
    actual.forEach((v, i) => expect(v).toBeCloseTo(expected[i], 5))
  }

  test('moving or rotating the text parent group keeps path text aligned with root source with zero snap-back on subsequent source nudge', () => {
    const { doc, circle, grp, txt } = linkedGroupDoc()
    const editor = trackEditor(doc)

    // 1. Move group by (+150, +80) while source circle stays at page root (0, 0)
    const moveRes = editor.change('Move text group', draft => {
      draft.nodes[grp.id].transform = [1, 0, 0, 1, 150, 80]
    })
    expect(moveRes.status).toBe('committed')
    validateDocument(editor.authoredDocument)

    let parents = allParents(editor.state.doc)
    expectSameMatrix(
      worldMatrix(editor.state.doc, txt.id, parents),
      worldMatrix(editor.state.doc, circle.id, parents),
    )
    expect(editor.state.doc.nodes[txt.id].transform).toEqual([1, 0, 0, 1, -150, -80])

    // 2. Subsequent +1px source nudge moves path text smoothly +1px (never snaps -149px)
    editor.change('Nudge source +1px', draft => {
      draft.nodes[circle.id].transform = [1, 0, 0, 1, 1, 0]
    })
    parents = allParents(editor.state.doc)
    expectSameMatrix(
      worldMatrix(editor.state.doc, txt.id, parents),
      [1, 0, 0, 1, 1, 0],
    )
    expect(editor.state.doc.nodes[txt.id].transform).toEqual([1, 0, 0, 1, -149, -80])

    // 3. Rotate group 45 degrees -> world transform of path text still matches source exactly
    const c = Math.SQRT1_2
    editor.change('Rotate text group 45deg', draft => {
      draft.nodes[grp.id].transform = [c, c, -c, c, 200, 120]
    })
    parents = allParents(editor.state.doc)
    expectSameMatrix(
      worldMatrix(editor.state.doc, txt.id, parents),
      worldMatrix(editor.state.doc, circle.id, parents),
    )

    // Undo restores cleanly
    editor.undo()
    parents = allParents(editor.state.doc)
    expectSameMatrix(
      worldMatrix(editor.state.doc, txt.id, parents),
      [1, 0, 0, 1, 1, 0],
    )
  })

  test('reparenting linked path text (root <-> group, group A -> group B, or ancestor move) keeps world alignment while respecting lock and singular guards', () => {
    const { doc, circle, grp, txt } = linkedGroupDoc()
    const grpB = node('frame', 240, 110, 300, 300)
    const outer = node('frame', 40, 30, 500, 500)
    outer.children = [grpB.id]
    doc.nodes[grpB.id] = grpB
    doc.nodes[outer.id] = outer
    doc.pages[0].children.push(outer.id)

    const editor = trackEditor(doc)

    // Reparent txt from grp (0, 0) into grpB (world 280, 140) without manual transform rebase
    editor.change('Reparent text into nested frame', draft => {
      draft.nodes[grp.id].children = []
      draft.nodes[grpB.id].children.push(txt.id)
    })
    let parents = allParents(editor.state.doc)
    expectSameMatrix(
      worldMatrix(editor.state.doc, txt.id, parents),
      worldMatrix(editor.state.doc, circle.id, parents),
    )
    expect(editor.state.doc.nodes[txt.id].transform).toEqual([1, 0, 0, 1, -280, -140])

    // Move outer ancestor -> nested text stays world-aligned to root circle
    editor.change('Move outer ancestor', draft => {
      draft.nodes[outer.id].transform = [1, 0, 0, 1, 100, 90]
    })
    parents = allParents(editor.state.doc)
    expectSameMatrix(
      worldMatrix(editor.state.doc, txt.id, parents),
      worldMatrix(editor.state.doc, circle.id, parents),
    )
    expect(editor.state.doc.nodes[txt.id].transform).toEqual([1, 0, 0, 1, -340, -200])

    // Reparent txt out to page root -> local transform resets to match root circle (0, 0)
    editor.change('Reparent text to page root', draft => {
      draft.nodes[grpB.id].children = draft.nodes[grpB.id].children.filter(id => id !== txt.id)
      draft.pages[0].children.push(txt.id)
    })
    parents = allParents(editor.state.doc)
    expectSameMatrix(
      worldMatrix(editor.state.doc, txt.id, parents),
      worldMatrix(editor.state.doc, circle.id, parents),
    )
    expect(editor.state.doc.nodes[txt.id].transform).toEqual([1, 0, 0, 1, 0, 0])
    expect(linkedTextPathSourceId(editor.state.doc.nodes[txt.id])).toBe(circle.id)

    // Direct produceTextPathSyncedDraft + negative control: locked text is never mutated on parent move
    const locked = linkedGroupDoc()
    locked.doc.nodes[locked.txt.id].locked = true
    const afterLockedMove = produceTextPathSyncedDraft(locked.doc, draft => {
      draft.nodes[locked.grp.id].transform = [1, 0, 0, 1, 90, 45]
    })
    expect(afterLockedMove.nodes[locked.txt.id].transform).toEqual([1, 0, 0, 1, 0, 0])

    // Negative control: singular parent matrix never throws
    const singular = linkedGroupDoc()
    const nextSingular = structuredClone(singular.doc)
    nextSingular.nodes[singular.grp.id].transform = [0, 0, 0, 1, 50, 50]
    expect(() => syncLinkedTextPaths(singular.doc, nextSingular)).not.toThrow()
    expect(nextSingular.nodes[singular.txt.id].transform).toEqual([1, 0, 0, 1, 0, 0])
  })
})

describe('#7498 Sketch desktop mode default restores last document zoom & viewport while preserving Figma default & #4044', () => {
  function desktopFixture() {
    const alpha = blank('Doc A')
    const beta = blank('Doc B')
    const rows = new Map<string, WorkspaceOpened>()
    const row = (document: DesignDocument, revision = 1): WorkspaceOpened => ({
      id: document.id,
      name: document.name,
      revision,
      hash: `hash-${revision}`,
      updatedAt: revision,
      deleted: false,
      documentJson: JSON.stringify(document),
    })
    rows.set(alpha.id, row(alpha))
    rows.set(beta.id, row(beta))
    const open = vi.fn(async ({ id }: { id: string }) => rows.has(id)
      ? { status: 'ok' as const, ...rows.get(id)! }
      : { status: 'error' as const, code: 'WORKSPACE_NOT_FOUND', message: 'missing' })
    const commit = vi.fn(async ({ id, documentJson, expectedRevision }: { id: string; documentJson: string; expectedRevision: number }) => {
      const parsed = JSON.parse(documentJson) as DesignDocument
      const next = row(parsed, expectedRevision + 1)
      rows.set(id, next)
      return { status: 'ok' as const, ...next }
    })
    const bridge = {
      version: 1,
      workspace: { open, commit, list: async () => ({ status: 'ok' as const, documents: [] }) },
      readRecovery: async () => ({ status: 'cancelled' as const }),
      clearRecovery: async () => ({ status: 'ok' as const }),
      writeRecovery: async () => ({ status: 'ok' as const }),
      setDirty: async () => {},
    } as unknown as DesktopBridge
    const editor = trackEditor(blank())
    const session = new DesktopSession(bridge, editor, async () => 'discard')
    sessions.push(session)
    return { alpha, beta, rows, bridge, editor, session }
  }

  test('fresh Sketch workspace defaults rememberViewport to true, Figma defaults to false, and legacy storage migrates cleanly', () => {
    expect(DEFAULT_REMEMBER_VIEWPORT_BY_MODE).toEqual({ figma: false, sketch: true })
    expect(DEFAULT_INTERFACE_PREFERENCES.rememberViewport).toBe(false)
    expect(DEFAULT_INTERFACE_PREFERENCES.rememberViewportByMode).toEqual({ figma: false, sketch: true })

    // Fresh Sketch mode storage
    const freshSketch = createInterfacePreference(() => ({ getItem: () => JSON.stringify({ uiMode: 'sketch' }), setItem() {} }))
    expect(freshSketch.getSnapshot().uiMode).toBe('sketch')
    expect(freshSketch.getSnapshot().rememberViewport).toBe(true)
    expect(freshSketch.getSnapshot().rememberViewportByMode).toEqual({ figma: false, sketch: true })

    // Legacy pre-#7498 storage with serialized default rememberViewport:false in Sketch upgrades to true
    const legacySketchDefault = createInterfacePreference(() => ({
      getItem: () => JSON.stringify({ uiMode: 'sketch', rememberViewport: false }),
      setItem() {},
    }))
    expect(legacySketchDefault.getSnapshot().rememberViewport).toBe(true)
    expect(legacySketchDefault.getSnapshot().rememberViewportByMode).toEqual({ figma: false, sketch: true })

    // Legacy pre-#7498 explicit opt-in rememberViewport:true stays true in both modes
    const legacyOptIn = createInterfacePreference(() => ({
      getItem: () => JSON.stringify({ uiMode: 'figma', rememberViewport: true }),
      setItem() {},
    }))
    expect(legacyOptIn.getSnapshot().rememberViewport).toBe(true)
    expect(legacyOptIn.getSnapshot().rememberViewportByMode).toEqual({ figma: true, sketch: true })

    // Live layout switch via applyInterfaceLayout adopts each mode's default independently
    applyInterfaceLayout('sketch')
    expect(interfacePreference.getSnapshot().rememberViewport).toBe(true)
    applyInterfaceLayout('figma')
    expect(interfacePreference.getSnapshot().rememberViewport).toBe(false)

    // reset({ uiMode: 'sketch' }) adopts Sketch's true default, while explicit rememberViewport:false is respected
    interfacePreference.reset({ uiMode: 'sketch' })
    expect(interfacePreference.getSnapshot().rememberViewport).toBe(true)
    interfacePreference.reset({ uiMode: 'sketch', rememberViewport: false })
    expect(interfacePreference.getSnapshot().rememberViewport).toBe(false)
  })

  test('mounted InterfaceSettings shows checked by default in Sketch mode and persists explicit opt-out across reload', async () => {
    interfacePreference.set({ uiMode: 'sketch' })
    const { root, host } = mountNode()
    await act(async () => root.render(<InterfaceSettings />))

    const label = [...host.querySelectorAll('label')].find(el => el.textContent === interfaceText['zh-CN'].rememberViewport)
    const checkbox = label?.querySelector<HTMLInputElement>('input[type="checkbox"]')
    expect(checkbox?.checked).toBe(true)
    expect(host.textContent).toContain(interfaceText['zh-CN'].rememberViewportHelpSketch)

    // User explicitly unchecks in Sketch mode -> persists false across reload while Figma stays unaffected
    await act(async () => { checkbox?.click() })
    expect(checkbox?.checked).toBe(false)
    const reloaded = createInterfacePreference(() => localStorage)
    expect(reloaded.getSnapshot().uiMode).toBe('sketch')
    expect(reloaded.getSnapshot().rememberViewport).toBe(false)
    expect(reloaded.getSnapshot().rememberViewportByMode).toEqual({ figma: false, sketch: false })

    // Switching to Figma shows Figma default unchecked + Figma help copy
    await act(async () => { interfacePreference.set({ uiMode: 'figma' }) })
    expect(checkbox?.checked).toBe(false)
    expect(host.textContent).toContain(interfaceText['zh-CN'].rememberViewportHelp)
    expect(localStorage.getItem(INTERFACE_PREFERENCE_KEY)).toContain('"rememberViewportByMode"')
  })

  test('Sketch desktop default restores exact zoom & pan after save, close (active or inactive tab), and reopen, including across app restart', async () => {
    const sketchView = { x: -394.25, y: -422.5, zoom: 6.957 }

    // 1. Fresh Sketch workspace (NO manual rememberViewport toggle!)
    interfacePreference.set({ uiMode: 'sketch' })
    expect(interfacePreference.getSnapshot().rememberViewport).toBe(true)

    for (const closeActive of [false, true]) {
      localStorage.removeItem(CAMERA_STATE_KEY)
      const f = desktopFixture()
      expect(await f.session.openWorkspace(f.alpha.id)).toBe(true)
      expect(await f.session.openWorkspace(f.beta.id)).toBe(true)
      f.editor.set({ view: { ...sketchView } })
      expect(await f.session.save()).toBe(true)
      if (!closeActive) expect(await f.session.openWorkspace(f.alpha.id)).toBe(true)
      expect(await f.session.closeWorkspaceTab(f.beta.id)).toBe(true)
      expect(await f.session.openWorkspace(f.beta.id)).toBe(true)
      expect(f.editor.state.doc.id).toBe(f.beta.id)
      expect(f.editor.state.view).toEqual(sketchView)
      expect(f.editor.initialFitSession).not.toBe(f.editor.sessionGeneration)
    }

    // 2. Across full app restart (sole tab closed, editor disposed flushing cameraState to localStorage)
    localStorage.removeItem(CAMERA_STATE_KEY)
    const first = desktopFixture()
    expect(await first.session.openWorkspace(first.beta.id)).toBe(true)
    first.editor.set({ view: { ...sketchView } })
    expect(await first.session.save()).toBe(true)
    expect(await first.session.closeWorkspaceTab(first.beta.id)).toBe(true)
    first.session.dispose()
    first.editor.dispose()

    const restartedEditor = trackEditor(blank())
    const restartedSession = new DesktopSession(first.bridge, restartedEditor, async () => 'discard')
    sessions.push(restartedSession)
    expect(await restartedSession.openWorkspace(first.beta.id)).toBe(true)
    expect(restartedEditor.state.doc.id).toBe(first.beta.id)
    expect(restartedEditor.state.view).toEqual(sketchView)
    expect(restartedEditor.restoredCamera).toBe(true)
    expect(restartedEditor.initialFitSession).not.toBe(restartedEditor.sessionGeneration)

    // 3. Sketch mode with user explicit opt-out (rememberViewport: false) resets to default fit
    interfacePreference.set({ uiMode: 'sketch', rememberViewport: false })
    const optedOut = desktopFixture()
    expect(await optedOut.session.openWorkspace(optedOut.beta.id)).toBe(true)
    optedOut.editor.set({ view: { ...sketchView } })
    expect(await optedOut.session.closeWorkspaceTab(optedOut.beta.id)).toBe(true)
    expect(await optedOut.session.openWorkspace(optedOut.beta.id)).toBe(true)
    expect(optedOut.editor.state.view).toEqual({ x: 40, y: 40, zoom: 1 })
    expect(optedOut.editor.initialFitSession).toBe(optedOut.editor.sessionGeneration)

    // 4. Negative control: fresh Figma mode defaults to NOT restoring closed tab view (#4044)
    interfacePreference.reset()
    expect(interfacePreference.getSnapshot().uiMode).toBe('figma')
    expect(interfacePreference.getSnapshot().rememberViewport).toBe(false)
    const figma = desktopFixture()
    expect(await figma.session.openWorkspace(figma.beta.id)).toBe(true)
    figma.editor.set({ view: { ...sketchView } })
    expect(await figma.session.closeWorkspaceTab(figma.beta.id)).toBe(true)
    expect(await figma.session.openWorkspace(figma.beta.id)).toBe(true)
    expect(figma.editor.state.view).toEqual({ x: 40, y: 40, zoom: 1 })
    expect(figma.editor.initialFitSession).toBe(figma.editor.sessionGeneration)

    // 5. Closing a tab in Sketch mode then switching to Figma before reopen must NOT resurrect stale tab view
    interfacePreference.reset({ uiMode: 'sketch' })
    const switched = desktopFixture()
    expect(await switched.session.openWorkspace(switched.alpha.id)).toBe(true)
    expect(await switched.session.openWorkspace(switched.beta.id)).toBe(true)
    switched.editor.set({ view: { ...sketchView } })
    expect(await switched.session.closeWorkspaceTab(switched.beta.id)).toBe(true)
    interfacePreference.set({ uiMode: 'figma' })
    expect(await switched.session.openWorkspace(switched.beta.id)).toBe(true)
    expect(switched.editor.state.view).toEqual({ x: 40, y: 40, zoom: 1 })
    expect(switched.editor.initialFitSession).toBe(switched.editor.sessionGeneration)
  })
})
