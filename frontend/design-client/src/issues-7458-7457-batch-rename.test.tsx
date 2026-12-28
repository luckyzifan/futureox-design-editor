// @vitest-environment jsdom
// Real React/DOM BatchRenameDialog + real Rust WASM Editor regression coverage for #7458 & #7457.
// jsdom is not evidence of native Electron window layout or GPU rendering.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import { BatchRenameDialog } from './BatchRenameDialog'
import { applyBatchRename, planBatchRename } from './batch-rename'
import { closeBatchRename, requestBatchRename } from './batch-rename-session'
import { dispatchEditorCommand } from './editor-commands'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { blank, node, validateDocument } from './model'

let root: Root
let mount: HTMLDivElement
const editors: Editor[] = []

function makeSixLayerFixture(title = 'BatchRename 7458 7457') {
  const doc = blank(title)
  // page.children is bottom-to-top z-order; layer panel top-to-bottom is:
  // Flag, Card Delta, Card Gamma, Draft Helper, Card Beta, Card Alpha
  const namesBottomToTop = [
    'Card Alpha',
    'Card Beta',
    'Draft Helper',
    'Card Gamma',
    'Card Delta',
    'Flag',
  ] as const
  const byName: Record<string, string> = {}
  const ids: string[] = []
  namesBottomToTop.forEach((layerName, index) => {
    const rect = node('rectangle', index * 120, 20, 100, 60)
    rect.name = layerName
    doc.nodes[rect.id] = rect
    doc.pages[0].children.push(rect.id)
    byName[layerName] = rect.id
    ids.push(rect.id)
  })
  const editor = new Editor(doc)
  editors.push(editor)
  editor.select(ids)
  return { editor, ids, byName }
}

function getDialog(): HTMLElement {
  const el = document.querySelector<HTMLElement>('[role="dialog"]')
  if (!el) throw new Error('BatchRenameDialog not mounted')
  return el
}

function getFieldInput(labelText: string): HTMLInputElement {
  const label = [...getDialog().querySelectorAll<HTMLLabelElement>('label')].find(
    item => item.firstChild?.textContent === labelText,
  )
  const input = label?.querySelector<HTMLInputElement>('input')
  if (!input) throw new Error(`Input not found for label: ${labelText}`)
  return input
}

function getToggleInput(labelText: string): HTMLInputElement {
  const label = [...getDialog().querySelectorAll<HTMLLabelElement>('.batch-rename-toggle')].find(
    item => item.textContent === labelText,
  )
  const input = label?.querySelector<HTMLInputElement>('input')
  if (!input) throw new Error(`Toggle not found: ${labelText}`)
  return input
}

function getButton(labelText: string): HTMLButtonElement {
  const btn = [...getDialog().querySelectorAll<HTMLButtonElement>('button')].find(
    item => item.textContent === labelText,
  )
  if (!btn) throw new Error(`Button not found: ${labelText}`)
  return btn
}

function getTokenButton(labelText: string): HTMLButtonElement {
  const btn = [...getDialog().querySelectorAll<HTMLButtonElement>('.batch-rename-tokens button')].find(
    item => item.textContent === labelText,
  )
  if (!btn) throw new Error(`Token button not found: ${labelText}`)
  return btn
}

async function openMoreOptions() {
  const toggle = getDialog().querySelector<HTMLButtonElement>('[data-testid="batch-rename-more-toggle"]')
  if (toggle && toggle.getAttribute('aria-expanded') !== 'true') {
    await act(async () => { toggle.click() })
  }
}

async function fillInput(input: HTMLInputElement, value: string) {
  await act(async () => {
    input.focus()
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
    setter?.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
    input.dispatchEvent(new Event('change', { bubbles: true }))
  })
}

function previewPairs(): Array<[string, string]> {
  return [...getDialog().querySelectorAll<HTMLTableRowElement>('tbody tr')].map(row => {
    const cells = row.querySelectorAll('td')
    return [cells[0]?.textContent ?? '', cells[1]?.textContent ?? '']
  })
}

beforeEach(() => {
  ;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true
  interfacePreference.reset()
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
})

afterEach(async () => {
  await act(async () => {
    root.unmount()
  })
  mount.remove()
  for (const editor of editors.splice(0)) {
    closeBatchRename(editor)
    editor.dispose()
  }
  interfacePreference.reset()
})

describe('#7458 batch rename with sequence tokens in Replace keeps unmatched layers unchanged', () => {
  test('Figma dialog repro: Card -> Review-$nn starting at 7 preserves sequence slots and leaves Flag / Draft Helper unchanged across commit, duplicate, undo, redo, and reopen', async () => {
    const { editor, byName } = makeSixLayerFixture('Figma 7458')
    const flagBefore = editor.state.doc.nodes[byName['Flag']]
    const draftBefore = editor.state.doc.nodes[byName['Draft Helper']]

    await act(async () => {
      root.render(<BatchRenameDialog editor={editor} />)
    })
    await act(async () => {
      requestBatchRename(editor)
    })

    await openMoreOptions()
    await fillInput(getFieldInput('匹配（可选）'), 'Card')
    await fillInput(getFieldInput('替换为'), 'Review-$nn')

    const inlineStart = getDialog().querySelector<HTMLInputElement>('[data-testid="batch-rename-inline-start"] input')
    expect(inlineStart).not.toBeNull()
    if (!inlineStart) return
    await fillInput(inlineStart, '7')
    expect(getToggleInput('添加连续编号').checked).toBe(false)

    // Preview keeps Flag and Draft Helper unchanged while preserving their sequence slots (7 and 10).
    expect(previewPairs()).toEqual([
      ['Flag', 'Flag'],
      ['Card Delta', 'Review-08 Delta'],
      ['Card Gamma', 'Review-09 Gamma'],
      ['Draft Helper', 'Draft Helper'],
      ['Card Beta', 'Review-11 Beta'],
      ['Card Alpha', 'Review-12 Alpha'],
    ])
    expect(getDialog().querySelectorAll('tbody tr.is-changed')).toHaveLength(4)

    await act(async () => {
      getButton('应用重命名').click()
    })
    expect(document.querySelector('[role="dialog"]')).toBeNull()

    // Unmatched nodes remain untouched in both name and object identity.
    expect(editor.state.doc.nodes[byName['Flag']]).toBe(flagBefore)
    expect(editor.state.doc.nodes[byName['Draft Helper']]).toBe(draftBefore)
    expect(editor.state.doc.nodes[byName['Flag']].name).toBe('Flag')
    expect(editor.state.doc.nodes[byName['Card Delta']].name).toBe('Review-08 Delta')
    expect(editor.state.doc.nodes[byName['Card Gamma']].name).toBe('Review-09 Gamma')
    expect(editor.state.doc.nodes[byName['Draft Helper']].name).toBe('Draft Helper')
    expect(editor.state.doc.nodes[byName['Card Beta']].name).toBe('Review-11 Beta')
    expect(editor.state.doc.nodes[byName['Card Alpha']].name).toBe('Review-12 Alpha')
    expect(() => validateDocument(editor.state.doc)).not.toThrow()

    // Duplicate selection, undo duplicate & rename, redo both steps, then save/reopen.
    editor.duplicate()
    const duplicatedSelectionCount = editor.state.selection.length
    expect(duplicatedSelectionCount).toBe(6)

    editor.undo() // undo duplicate
    editor.undo() // undo batch rename
    expect(editor.state.doc.nodes[byName['Flag']].name).toBe('Flag')
    expect(editor.state.doc.nodes[byName['Card Delta']].name).toBe('Card Delta')
    expect(editor.state.doc.nodes[byName['Card Gamma']].name).toBe('Card Gamma')
    expect(editor.state.doc.nodes[byName['Draft Helper']].name).toBe('Draft Helper')
    expect(editor.state.doc.nodes[byName['Card Beta']].name).toBe('Card Beta')
    expect(editor.state.doc.nodes[byName['Card Alpha']].name).toBe('Card Alpha')

    editor.redo() // redo batch rename
    editor.redo() // redo duplicate
    const reopened = new Editor(JSON.parse(JSON.stringify(editor.state.doc)))
    editors.push(reopened)
    expect(() => validateDocument(reopened.state.doc)).not.toThrow()
    expect(reopened.state.doc.nodes[byName['Flag']].name).toBe('Flag')
    expect(reopened.state.doc.nodes[byName['Draft Helper']].name).toBe('Draft Helper')
    expect(reopened.state.doc.nodes[byName['Card Delta']].name).toBe('Review-08 Delta')
    expect(reopened.state.doc.nodes[byName['Card Gamma']].name).toBe('Review-09 Gamma')
    expect(reopened.state.doc.nodes[byName['Card Beta']].name).toBe('Review-11 Beta')
    expect(reopened.state.doc.nodes[byName['Card Alpha']].name).toBe('Review-12 Alpha')
  })

  test('Sketch dialog repro with reversed order: Card -> Review-%n-Slot-%n (start=100, step=7) keeps Draft Helper and Flag unchanged', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
    const { editor, byName } = makeSixLayerFixture('Sketch 7458')

    await act(async () => {
      root.render(<BatchRenameDialog editor={editor} />)
    })
    await act(async () => {
      requestBatchRename(editor)
    })

    await openMoreOptions()
    await fillInput(getFieldInput('匹配'), 'Card')
    await fillInput(getFieldInput('替换为'), 'Review-%n-Slot-%n')
    await act(async () => {
      getToggleInput('添加连续编号').click()
    })
    await fillInput(getFieldInput('起始编号'), '100')
    await fillInput(getFieldInput('编号步长'), '7')
    await act(async () => {
      const reverseBtn = getDialog().querySelector<HTMLButtonElement>('[data-testid="batch-rename-reverse"]')
      reverseBtn?.click()
    })

    expect(previewPairs()).toEqual([
      ['Card Alpha', 'Review-100-Slot-100 Alpha'],
      ['Card Beta', 'Review-107-Slot-107 Beta'],
      ['Draft Helper', 'Draft Helper'],
      ['Card Gamma', 'Review-121-Slot-121 Gamma'],
      ['Card Delta', 'Review-128-Slot-128 Delta'],
      ['Flag', 'Flag'],
    ])
    expect(getDialog().querySelectorAll('tbody tr.is-changed')).toHaveLength(4)

    await act(async () => {
      getButton('应用重命名').click()
    })
    expect(editor.state.doc.nodes[byName['Draft Helper']].name).toBe('Draft Helper')
    expect(editor.state.doc.nodes[byName['Flag']].name).toBe('Flag')
    expect(editor.state.doc.nodes[byName['Card Alpha']].name).toBe('Review-100-Slot-100 Alpha')
    expect(editor.state.doc.nodes[byName['Card Beta']].name).toBe('Review-107-Slot-107 Beta')
    expect(editor.state.doc.nodes[byName['Card Gamma']].name).toBe('Review-121-Slot-121 Gamma')
    expect(editor.state.doc.nodes[byName['Card Delta']].name).toBe('Review-128-Slot-128 Delta')

    editor.undo()
    expect(editor.state.doc.nodes[byName['Card Alpha']].name).toBe('Card Alpha')
    editor.redo()
    const reopened = new Editor(JSON.parse(JSON.stringify(editor.state.doc)))
    editors.push(reopened)
    expect(() => validateDocument(reopened.state.doc)).not.toThrow()
    expect(reopened.state.doc.nodes[byName['Draft Helper']].name).toBe('Draft Helper')
    expect(reopened.state.doc.nodes[byName['Flag']].name).toBe('Flag')
  })

  test('edge cases: regex replace, escaped tokens, cross-syntax isolation, zero matches, alphabetical tokens, explicit numbering, and Rename with Last Format', async () => {
    const { editor, ids, byName } = makeSixLayerFixture('Edge 7458')
    const doc = editor.state.doc
    const pageId = editor.state.page

    // 1. Regex replace with $nn and capture group leaves unmatched layers untouched.
    const regexPlan = planBatchRename(doc, pageId, ids, {
      find: '^Card\\s+(\\w+)$',
      replace: 'Review-$nn $1',
      useRegex: true,
      tokenSyntax: 'figma',
      numbering: { start: 7, step: 1, padding: 0, position: 'suffix', separator: ' ' },
    })
    expect(regexPlan.entries.map(e => e.to)).toEqual([
      'Flag',
      'Review-08 Delta',
      'Review-09 Gamma',
      'Draft Helper',
      'Review-11 Beta',
      'Review-12 Alpha',
    ])

    // 2. Escaped $$nn is literal (not a number token), so explicit numbering still appends;
    //    $$$nn is literal $ followed by $nn, so unmatched layers stay unchanged.
    const escapedLiteralPlan = planBatchRename(doc, pageId, [byName['Flag'], byName['Card Delta']], {
      find: 'Card',
      replace: 'Review-$$nn',
      tokenSyntax: 'figma',
      numbering: { start: 7, step: 1, padding: 2, position: 'suffix', separator: ' ' },
    })
    expect(escapedLiteralPlan.entries.map(e => e.to)).toEqual(['Flag 07', 'Review-$nn Delta 08'])

    const escapedPlusTokenPlan = planBatchRename(doc, pageId, [byName['Flag'], byName['Card Delta']], {
      find: 'Card',
      replace: 'Review-$$$nn',
      tokenSyntax: 'figma',
      numbering: { start: 7, step: 1, padding: 0, position: 'suffix', separator: ' ' },
    })
    expect(escapedPlusTokenPlan.entries.map(e => e.to)).toEqual(['Flag', 'Review-$08 Delta'])

    // 3. Cross-syntax isolation: Sketch %n in Figma syntax is literal text, not a number token.
    const crossSyntaxPlan = planBatchRename(doc, pageId, [byName['Flag'], byName['Card Delta']], {
      find: 'Card',
      replace: 'Review-%n',
      tokenSyntax: 'figma',
      numbering: { start: 1, step: 1, padding: 2, position: 'suffix', separator: ' ' },
    })
    expect(crossSyntaxPlan.entries.map(e => e.to)).toEqual(['Flag 01', 'Review-%n Delta 02'])

    // 4. Zero-match with sequence token keeps all layers unchanged (no spurious append).
    const noMatchPlan = planBatchRename(doc, pageId, ids, {
      find: 'NoMatch',
      replace: 'Review-$nn',
      tokenSyntax: 'figma',
      numbering: { start: 7, step: 1, padding: 0, position: 'suffix', separator: ' ' },
    })
    expect(noMatchPlan.entries.every(e => e.from === e.to)).toBe(true)
    const noOpCommit = editor.change('noop rename', draft => applyBatchRename(draft, noMatchPlan))
    expect(noOpCommit.status).toBe('unchanged')

    // 5. Sketch alphabetical token (%A) in Replace with descending direction keeps unmatched layers unchanged.
    const alphaPlan = planBatchRename(doc, pageId, ids, {
      find: 'Card',
      replace: 'Review-%A',
      tokenSyntax: 'sketch',
      alphabetical: { direction: 'desc', uppercase: true, position: 'suffix', separator: ' ' },
    })
    expect(alphaPlan.entries.map(e => e.to)).toEqual([
      'Flag',
      'Review-E Delta',
      'Review-D Gamma',
      'Draft Helper',
      'Review-B Beta',
      'Review-A Alpha',
    ])

    // 6. Explicit sequential numbering WITHOUT any number token still appends to every layer.
    const explicitNumberingPlan = planBatchRename(doc, pageId, [byName['Flag'], byName['Card Delta']], {
      find: 'Card',
      replace: 'Review',
      tokenSyntax: 'figma',
      numbering: { start: 7, step: 1, padding: 2, position: 'suffix', separator: ' ' },
    })
    expect(explicitNumberingPlan.entries.map(e => e.to)).toEqual(['Flag 07', 'Review Delta 08'])

    // 7. #5120 control: renameTo with $nn + numbering still never double-numbers.
    const wholeTemplatePlan = planBatchRename(doc, pageId, [byName['Flag'], byName['Card Delta']], {
      renameTo: 'Card-$nn',
      tokenSyntax: 'figma',
      numbering: { start: 10, step: 1, padding: 2, position: 'suffix', separator: ' ' },
    })
    expect(wholeTemplatePlan.entries.map(e => e.to)).toEqual(['Card-10', 'Card-11'])

    // 8. Rename with Last Format preserves unmatched layer names after dialog commit.
    await act(async () => {
      root.render(<BatchRenameDialog editor={editor} />)
    })
    await act(async () => {
      requestBatchRename(editor)
    })
    await openMoreOptions()
    await fillInput(getFieldInput('匹配（可选）'), 'Card')
    await fillInput(getFieldInput('替换为'), 'Review-$nn')
    await act(async () => {
      getButton('应用重命名').click()
    })
    editor.undo()
    await dispatchEditorCommand(editor, 'rename-with-last-format')
    expect(editor.state.doc.nodes[byName['Flag']].name).toBe('Flag')
    expect(editor.state.doc.nodes[byName['Draft Helper']].name).toBe('Draft Helper')
    expect(editor.state.doc.nodes[byName['Card Delta']].name).toBe('Review-02 Delta')
  })
})

describe('#7457 Figma Number ↑ / Number ↓ toolbar buttons insert two-digit $nn / $NN while manual $n / $N stays single-digit', () => {
  test('Figma dialog repro: clicking Number ↑ in Replace inserts $nn and yields Review-02 Delta, Review-03 Gamma, etc.; Number ↓ inserts $NN; manual $n stays single-digit', async () => {
    const { editor } = makeSixLayerFixture('Figma 7457')

    await act(async () => {
      root.render(<BatchRenameDialog editor={editor} />)
    })
    await act(async () => {
      requestBatchRename(editor)
    })

    await openMoreOptions()
    await fillInput(getFieldInput('匹配（可选）'), 'Card')
    const replaceInput = getFieldInput('替换为')
    await fillInput(replaceInput, 'Review-')

    await act(async () => {
      getTokenButton('升序编号 ↑').click()
    })
    expect(replaceInput.value).toBe('Review-$nn')
    expect(previewPairs()).toEqual([
      ['Flag', 'Flag'],
      ['Card Delta', 'Review-02 Delta'],
      ['Card Gamma', 'Review-03 Gamma'],
      ['Draft Helper', 'Draft Helper'],
      ['Card Beta', 'Review-05 Beta'],
      ['Card Alpha', 'Review-06 Alpha'],
    ])

    // Manual single-digit $n continues to produce single-digit unpadded numbers.
    await fillInput(replaceInput, 'Review-$n')
    expect(previewPairs()).toEqual([
      ['Flag', 'Flag'],
      ['Card Delta', 'Review-2 Delta'],
      ['Card Gamma', 'Review-3 Gamma'],
      ['Draft Helper', 'Draft Helper'],
      ['Card Beta', 'Review-5 Beta'],
      ['Card Alpha', 'Review-6 Alpha'],
    ])

    // Clicking Number ↓ inserts $NN (two-digit zero-padded descending).
    await fillInput(replaceInput, 'Review-')
    await act(async () => {
      getTokenButton('降序编号 ↓').click()
    })
    expect(replaceInput.value).toBe('Review-$NN')
    expect(previewPairs()).toEqual([
      ['Flag', 'Flag'],
      ['Card Delta', 'Review-05 Delta'],
      ['Card Gamma', 'Review-04 Gamma'],
      ['Draft Helper', 'Draft Helper'],
      ['Card Beta', 'Review-02 Beta'],
      ['Card Alpha', 'Review-01 Alpha'],
    ])

    // Manual single-digit $N continues to produce single-digit descending numbers.
    await fillInput(replaceInput, 'Review-$N')
    expect(previewPairs()).toEqual([
      ['Flag', 'Flag'],
      ['Card Delta', 'Review-5 Delta'],
      ['Card Gamma', 'Review-4 Gamma'],
      ['Draft Helper', 'Draft Helper'],
      ['Card Beta', 'Review-2 Beta'],
      ['Card Alpha', 'Review-1 Alpha'],
    ])
  })

  test('English Figma locale Number ↑ / Number ↓ insert $nn / $NN, while Sketch layout keeps %n / %N', async () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    const { editor } = makeSixLayerFixture('Locale 7457')

    await act(async () => {
      root.render(<BatchRenameDialog editor={editor} />)
    })
    await act(async () => {
      requestBatchRename(editor)
    })

    const renameInput = getFieldInput('Rename to')
    await fillInput(renameInput, 'Slide-')
    await act(async () => {
      getTokenButton('Number ↑').click()
    })
    expect(renameInput.value).toBe('Slide-$nn')

    await fillInput(renameInput, 'Slide-')
    await act(async () => {
      getTokenButton('Number ↓').click()
    })
    expect(renameInput.value).toBe('Slide-$NN')

    // Sketch layout negative control retains single-width %n / %N tokens inside grouped Sequence chip.
    await act(async () => {
      interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    })
    const sketchRenameInput = getFieldInput('Rename')
    const pickSketchSequence = async (label: string) => {
      await act(async () => {
        getDialog().querySelector<HTMLButtonElement>('[data-testid="batch-rename-chip-sequence"]')?.click()
      })
      const item = [...getDialog().querySelectorAll<HTMLButtonElement>('.batch-rename-token-menu [role="menuitem"]')]
        .find(btn => btn.firstElementChild?.textContent === label)
      if (!item) throw new Error(`Sketch token menu item not found: ${label}`)
      await act(async () => { item.click() })
    }
    await fillInput(sketchRenameInput, 'Slide-')
    await pickSketchSequence('Number ↑')
    expect(sketchRenameInput.value).toBe('Slide-%n')

    await fillInput(sketchRenameInput, 'Slide-')
    await pickSketchSequence('Number ↓')
    expect(sketchRenameInput.value).toBe('Slide-%N')
  })
})
