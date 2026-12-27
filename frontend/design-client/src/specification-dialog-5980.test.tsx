// @vitest-environment jsdom
// Regression tests for #5980 specification save page consistency, Markdown
// export naming, and dynamic overlong text messaging. No Electron/GPU claim.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { BoardPanel } from './BoardPanel'
import { pageOfNode } from './canvas-navigation'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { blank, node } from './model'
import * as persistence from './persistence'
import { SpecificationDialog } from './SpecificationDialog'
import { createSpecification, isSpecification } from './specifications'
import { resetResourceLimitsForTests } from './resource-budget'

const PAGE2 = '22222222-2222-4222-8222-222222222222'
const GiB = 1024 * 1024 * 1024

const editors: Editor[] = []
let root: Root | undefined
let host: HTMLDivElement | undefined

function makeEditor(doc = blank('Spec 5980')) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

function twoPageDocument() {
  const doc = blank('Spec 5980')
  doc.schemaVersion = 10
  const target = node('rectangle', 40, 40, 120, 80)
  target.name = 'Page2Target'
  doc.nodes[target.id] = target
  doc.pages.push({ id: PAGE2, name: 'Page 2', children: [target.id], background: '#ffffff' })
  return { doc, page1: doc.pages[0].id, page2: PAGE2, target }
}

function setFieldValue(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
}

function findButton(text: string) {
  return Array.from(document.querySelectorAll('button')).find(button => button.textContent === text) as HTMLButtonElement | undefined
}

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  interfacePreference.reset()
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => { root?.unmount() })
  root = undefined
  host?.remove()
  host = undefined
  editors.splice(0).forEach(editor => editor.dispose())
  interfacePreference.reset()
  resetResourceLimitsForTests()
  vi.restoreAllMocks()
})

describe('#5980 SpecificationDialog and spec Markdown export', () => {
  test('preview link to another page followed by insert Save returns to session.page with selection on the active page', async () => {
    interfacePreference.set({ locale: 'en' })
    const { doc, page1, page2, target } = twoPageDocument()
    const editor = makeEditor(doc)
    const draft = createSpecification('en', { x: 100, y: 100 })
    const onClose = vi.fn()

    await act(async () => {
      root!.render(
        <SpecificationDialog
          editor={editor}
          session={{ mode: 'insert', node: draft, session: editor.sessionGeneration, documentId: doc.id, page: page1 }}
          onClose={onClose}
        />,
      )
    })
    const textarea = document.querySelector<HTMLTextAreaElement>('.specification-editor textarea')!
    await act(async () => {
      setFieldValue(textarea, `Jump to [Page2Target](layer:${target.id})`)
    })
    const pill = document.querySelector<HTMLButtonElement>(`button[data-layer-ref="${target.id}"]`)
    expect(pill).not.toBeNull()
    await act(async () => { pill!.click() })
    expect(editor.state.page).toBe(page2)
    expect(editor.state.selection).toEqual([target.id])

    await act(async () => { findButton('Save')!.click() })
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(editor.state.page).toBe(page1)
    expect(editor.state.selection).toHaveLength(1)
    const selected = editor.state.doc.nodes[editor.state.selection[0]]
    expect(isSpecification(selected)).toBe(true)
    expect(pageOfNode(editor.state.doc, selected.id)).toBe(page1)
    expect(pageOfNode(editor.state.doc, target.id)).toBe(page2)
    const page1Node = editor.state.doc.pages.find(page => page.id === page1)!
    const page2Node = editor.state.doc.pages.find(page => page.id === page2)!
    expect(page1Node.children).toContain(selected.id)
    expect(page2Node.children).not.toContain(selected.id)
  })

  test('normal insert Save keeps the created specification selected on the current page with one undo step', async () => {
    interfacePreference.set({ locale: 'en' })
    const doc = blank('Spec Normal Save')
    doc.schemaVersion = 10
    const editor = makeEditor(doc)
    const page1 = editor.state.page
    const before = editor.state.doc
    const draft = createSpecification('en', { x: 80, y: 80 })
    const onClose = vi.fn()

    await act(async () => {
      root!.render(
        <SpecificationDialog
          editor={editor}
          session={{ mode: 'insert', node: draft, session: editor.sessionGeneration, documentId: doc.id, page: page1 }}
          onClose={onClose}
        />,
      )
    })
    const nameInput = document.querySelector<HTMLInputElement>('.specification-editor input')!
    const textarea = document.querySelector<HTMLTextAreaElement>('.specification-editor textarea')!
    await act(async () => {
      setFieldValue(nameInput, 'Normal Spec')
      setFieldValue(textarea, '# Normal\n\nBody')
    })
    await act(async () => { findButton('Save')!.click() })
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(editor.state.page).toBe(page1)
    expect(editor.state.selection).toHaveLength(1)
    const selected = editor.state.doc.nodes[editor.state.selection[0]]
    expect(isSpecification(selected)).toBe(true)
    expect(selected.name).toBe('Normal Spec')
    expect(pageOfNode(editor.state.doc, selected.id)).toBe(page1)
    await act(async () => { editor.undo() })
    expect(editor.state.doc).toEqual(before)
  })

  test('edit Save after a cross-page preview link returns to the specification page and selects it', async () => {
    interfacePreference.set({ locale: 'en' })
    const { doc, page1, page2, target } = twoPageDocument()
    const spec = createSpecification('en', { x: 20, y: 20 })
    doc.nodes[spec.id] = spec
    doc.pages[0].children = [spec.id]
    const editor = makeEditor(doc)
    editor.select([spec.id])
    const onClose = vi.fn()

    await act(async () => {
      root!.render(
        <SpecificationDialog
          editor={editor}
          session={{ mode: 'edit', node: spec, session: editor.sessionGeneration, documentId: doc.id, page: page1 }}
          onClose={onClose}
        />,
      )
    })
    const textarea = document.querySelector<HTMLTextAreaElement>('.specification-editor textarea')!
    await act(async () => {
      setFieldValue(textarea, `Updated [Page2Target](layer:${target.id})`)
    })
    const pill = document.querySelector<HTMLButtonElement>(`button[data-layer-ref="${target.id}"]`)
    expect(pill).not.toBeNull()
    await act(async () => { pill!.click() })
    expect(editor.state.page).toBe(page2)

    await act(async () => { findButton('Save')!.click() })
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(editor.state.page).toBe(page1)
    expect(editor.state.selection).toEqual([spec.id])
    expect(editor.state.doc.nodes[spec.id].text).toBe(`Updated [Page2Target](layer:${target.id})`)
    expect(pageOfNode(editor.state.doc, spec.id)).toBe(page1)
  })

  test.each([
    ['API.md', 'API.md'],
    ['API.MD', 'API.md'],
    ['API.md.md', 'API.md'],
    ['v1.2.notes.Md', 'v1.2.notes.md'],
    ['Release Notes', 'Release Notes.md'],
  ])('BoardPanel Export Markdown writes %s as %s without duplicating the extension', async (name, expected) => {
    const downloads: string[] = []
    vi.spyOn(persistence, 'download').mockImplementation((downloadName: string) => { downloads.push(downloadName) })
    const { doc } = twoPageDocument()
    const spec = createSpecification('en', { x: 20, y: 20 })
    spec.name = name
    spec.text = '# Export me'
    doc.nodes[spec.id] = spec
    doc.pages[0].children = [spec.id]
    const editor = makeEditor(doc)
    editor.select([spec.id])
    await act(async () => {
      root!.render(<BoardPanel editor={editor} node={editor.state.doc.nodes[spec.id]} />)
    })
    await act(async () => {
      host!.querySelector<HTMLButtonElement>('[data-testid="spec-export-markdown"]')!.click()
    })
    expect(downloads).toEqual([expected])
  })

  test.each([
    ['API.md', 'API.md'],
    ['API.MD', 'API.md'],
    ['API.md.md', 'API.md'],
    ['v1.2.notes.Md', 'v1.2.notes.md'],
  ])('SpecificationDialog Export Markdown writes %s as %s without duplicating the extension', async (name, expected) => {
    interfacePreference.set({ locale: 'en' })
    const downloads: string[] = []
    vi.spyOn(persistence, 'download').mockImplementation((downloadName: string) => { downloads.push(downloadName) })
    const doc = blank('Spec Export')
    doc.schemaVersion = 10
    const editor = makeEditor(doc)
    const draft = createSpecification('en', { x: 20, y: 20 })
    draft.name = name
    draft.text = '# Export me'
    await act(async () => {
      root!.render(
        <SpecificationDialog
          editor={editor}
          session={{ mode: 'insert', node: draft, session: editor.sessionGeneration, documentId: doc.id, page: doc.pages[0].id }}
          onClose={() => {}}
        />,
      )
    })
    await act(async () => { findButton('Export Markdown')!.click() })
    expect(downloads).toEqual([expected])
  })

  test('overlong Markdown message follows the host-expanded MAX_TEXT_CODE_UNITS value', async () => {
    const previousCoreDesktop = Object.prototype.hasOwnProperty.call(window, 'coreDesktop')
      ? (window as unknown as { coreDesktop?: unknown }).coreDesktop
      : undefined
    resetResourceLimitsForTests()
    vi.resetModules()
    Object.defineProperty(window, 'coreDesktop', {
      configurable: true,
      writable: true,
      value: {
        resourceBudget: Object.freeze({
          memoryBytes: 4 * GiB,
          diskAvailableBytes: 64 * GiB,
          diskTotalBytes: 128 * GiB,
        }),
      },
    })
    try {
      const fresh = await import('./specifications')
      expect(fresh.specificationText.en.tooLong).toContain('1,048,576')
      expect(fresh.specificationText.en.tooLong).not.toContain('100,000')
      expect(fresh.specificationText['zh-CN'].tooLong).toContain('1,048,576')
      expect(fresh.specificationText['zh-CN'].tooLong).not.toContain('100,000')
    } finally {
      if (previousCoreDesktop === undefined) Reflect.deleteProperty(window, 'coreDesktop')
      else Object.defineProperty(window, 'coreDesktop', { configurable: true, writable: true, value: previousCoreDesktop })
      resetResourceLimitsForTests()
      vi.resetModules()
    }
  })
})

