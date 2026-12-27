// @vitest-environment jsdom
// Unit & mounted regression tests for #2661 (Figma Specs #2547); no Electron/GPU claim.
import { parseDocumentJson } from './document-compact-json'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { dispatchEditorCommand } from './editor-commands'
import { interfacePreference } from './interface-preference'
import { blank, node, validateDocument } from './model'
import { sketchConvertToOutlines } from './sketch-flatten-bitmap'
import { createSpecification, isSpecification } from './specifications'
import { SpecificationDialog } from './SpecificationDialog'
import { MarkdownView, tokenizeInlineMarkdown } from './design-ai/MarkdownView'
import { LAYER_REF_PATTERN, parseLayerRefs } from './design-ai/layer-references'
import { forma_decode_json, forma_encode_json } from './generated/design-kernel/design_kernel'

const editors: Editor[] = []
let root: Root | undefined
let host: HTMLDivElement | undefined

function makeEditor(doc = blank('Specs 2661')) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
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
})

describe('#2661 Figma Specs regressions', () => {
  test('MarkdownView inline tokenizer and parseLayerRefs finish ReDoS payloads in < 10ms', () => {
    const redos54 = '[' + '\\'.repeat(26) + 'a'
    const redosLarge = '[' + '\\'.repeat(4000) + 'a'
    const nestedBrackets = '['.repeat(4000) + '](layer:abc'
    const repeatedStars = '*'.repeat(4000) + 'a'

    const start = performance.now()
    const parts54 = tokenizeInlineMarkdown(redos54)
    const elapsed54 = performance.now() - start
    expect(elapsed54).toBeLessThan(10)
    expect(parts54).toEqual([redos54])

    const startLarge = performance.now()
    expect(tokenizeInlineMarkdown(redosLarge)).toEqual([redosLarge])
    expect(tokenizeInlineMarkdown(nestedBrackets)).toEqual([nestedBrackets])
    expect(tokenizeInlineMarkdown(repeatedStars)).toEqual([repeatedStars])
    expect(parseLayerRefs(redos54)).toEqual([])
    expect(parseLayerRefs(redosLarge)).toEqual([])
    expect(parseLayerRefs(nestedBrackets)).toEqual([])
    expect(LAYER_REF_PATTERN.test(redos54)).toBe(false)
    expect(performance.now() - startLarge).toBeLessThan(100)

    // Escaped layer labels, bold, italic, and inline code still parse accurately.
    expect(tokenizeInlineMarkdown('See [Hero \\[Main\\]](layer:n1), `code`, **bold**, *italic*')).toEqual([
      'See ',
      { kind: 'layer', label: 'Hero [Main]', id: 'n1' },
      ', ',
      { kind: 'code', value: 'code' },
      ', ',
      { kind: 'bold', value: 'bold' },
      ', ',
      { kind: 'italic', value: 'italic' },
    ])
  })

  test('outlining a specification node clears board metadata and validates in TS + WASM', async () => {
    const doc = blank('Spec Outline')
    doc.schemaVersion = 10
    const spec = createSpecification('en', { x: 40, y: 40 })
    spec.text = 'Spec Title'
    doc.nodes[spec.id] = spec
    doc.pages[0].children = [spec.id]

    const editor = makeEditor(doc)
    editor.select([spec.id])
    await dispatchEditorCommand(editor, 'outline-stroke')

    const converted = editor.state.doc.nodes[spec.id]
    expect(converted.kind).toBe('vector')
    expect(converted.board).toBeUndefined()
    expect(isSpecification(converted)).toBe(false)
    expect(() => validateDocument(structuredClone(editor.state.doc))).not.toThrow()
    const encoded = new Uint8Array(forma_encode_json(JSON.stringify(editor.state.doc)))
    expect(parseDocumentJson(forma_decode_json(encoded))).toEqual(editor.state.doc)

    // Multi-color rich text specification outlined into a group also clears board metadata.
    const doc2 = blank('Spec Outline Multi')
    doc2.schemaVersion = 10
    const spec2 = createSpecification('en', { x: 40, y: 40 })
    spec2.text = 'Hello World'
    spec2.textRuns = [{ start: 6, end: 11, color: '#ff0000' }]
    doc2.nodes[spec2.id] = spec2
    doc2.pages[0].children = [spec2.id]
    const editor2 = makeEditor(doc2)
    editor2.select([spec2.id])
    await sketchConvertToOutlines(editor2)
    const group = editor2.state.doc.nodes[spec2.id]
    expect(group.kind).toBe('group')
    expect(group.board).toBeUndefined()
    expect(() => validateDocument(structuredClone(editor2.state.doc))).not.toThrow()
    const encoded2 = new Uint8Array(forma_encode_json(JSON.stringify(editor2.state.doc)))
    expect(parseDocumentJson(forma_decode_json(encoded2))).toEqual(editor2.state.doc)
  })

  test('SpecificationDialog insert mode leaves zero orphans on Cancel and writes one atomic undo step on Save', async () => {
    interfacePreference.set({ locale: 'en' })
    const doc = blank('Spec Insert Atomic')
    const existing = node('rectangle', 20, 20, 120, 80)
    existing.name = 'Card'
    doc.nodes[existing.id] = existing
    doc.pages[0].children = [existing.id]
    const editor = makeEditor(doc)
    const beforeDoc = editor.state.doc

    // 1. Open in insert mode and Cancel -> zero mutations, zero orphan spec layers.
    const draft1 = createSpecification('en', { x: 100, y: 100 })
    const onClose1 = vi.fn()
    await act(async () => {
      root!.render(
        <SpecificationDialog
          editor={editor}
          session={{ mode: 'insert', node: draft1, session: editor.sessionGeneration, documentId: doc.id, page: doc.pages[0].id }}
          onClose={onClose1}
        />,
      )
    })
    const cancelBtn = Array.from(document.querySelectorAll('button')).find(b => b.textContent === 'Cancel')!
    await act(async () => { cancelBtn.click() })
    expect(onClose1).toHaveBeenCalledTimes(1)
    expect(editor.state.doc).toBe(beforeDoc)
    expect(Object.values(editor.state.doc.nodes).filter(isSpecification)).toHaveLength(0)
    expect(editor.canUndo).toBe(false)

    // 2. Open in insert mode, edit name + markdown, Save -> 1 atomic undo step.
    const draft2 = createSpecification('en', { x: 120, y: 120 })
    const onClose2 = vi.fn()
    await act(async () => {
      root!.render(
        <SpecificationDialog
          editor={editor}
          session={{ mode: 'insert', node: draft2, session: editor.sessionGeneration, documentId: doc.id, page: doc.pages[0].id }}
          onClose={onClose2}
        />,
      )
    })
    const nameInput = document.querySelector<HTMLInputElement>('.specification-editor input')!
    expect(nameInput.maxLength).toBe(200)
    const textarea = document.querySelector<HTMLTextAreaElement>('.specification-editor textarea')!
    const setNativeValue = (el: HTMLInputElement | HTMLTextAreaElement, value: string) => {
      const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
      Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, value)
      el.dispatchEvent(new Event('input', { bubbles: true }))
    }
    await act(async () => {
      setNativeValue(nameInput, 'Checkout Spec')
      setNativeValue(textarea, `# Checkout\n\nInspect [Card](layer:${existing.id})`)
    })

    // Canvas jump link renders as clickable button and selects/reveals layer on canvas.
    const revealSpy = vi.spyOn(editor, 'requestReveal')
    const pill = document.querySelector<HTMLButtonElement>(`button[data-layer-ref="${existing.id}"]`)
    expect(pill).not.toBeNull()
    expect(pill!.title).toContain('Locate layer on canvas')
    await act(async () => { pill!.click() })
    expect(editor.state.selection).toEqual([existing.id])
    expect(revealSpy).toHaveBeenCalledWith([existing.id])

    const saveBtn = Array.from(document.querySelectorAll('button')).find(b => b.textContent === 'Save')!
    await act(async () => { saveBtn.click() })
    expect(onClose2).toHaveBeenCalledTimes(1)
    const specsAfterSave = Object.values(editor.state.doc.nodes).filter(isSpecification)
    expect(specsAfterSave).toHaveLength(1)
    expect(specsAfterSave[0].name).toBe('Checkout Spec')
    expect(specsAfterSave[0].text).toBe(`# Checkout\n\nInspect [Card](layer:${existing.id})`)

    // Single Cmd+Z reverts straight back to beforeDoc (no intermediate placeholder step).
    await act(async () => { editor.undo() })
    expect(editor.state.doc).toEqual(beforeDoc)
    expect(editor.canUndo).toBe(false)
  })

  test('SpecificationDialog shows localized English error for overlong name and MarkdownView localizes Copy button', async () => {
    interfacePreference.set({ locale: 'en' })
    const doc = blank('Spec Locale')
    const draft = createSpecification('en', { x: 40, y: 40 })
    const editor = makeEditor(doc)

    await act(async () => {
      root!.render(
        <SpecificationDialog
          editor={editor}
          session={{ mode: 'insert', node: draft, session: editor.sessionGeneration, documentId: doc.id, page: doc.pages[0].id }}
          onClose={() => {}}
        />,
      )
    })
    const nameInput = document.querySelector<HTMLInputElement>('.specification-editor input')!
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(nameInput, 'x'.repeat(205))
      nameInput.dispatchEvent(new Event('input', { bubbles: true }))
    })
    const alert = document.querySelector('.specification-editor [role="alert"]')
    expect(alert?.textContent).toBe('Name must be at most 200 characters.')
    const saveBtn = Array.from(document.querySelectorAll('button')).find(b => b.textContent === 'Save') as HTMLButtonElement
    expect(saveBtn.disabled).toBe(true)

    await act(async () => {
      root!.render(<MarkdownView text={'```ts\nconst x = 1\n```'} />)
    })
    const copyBtn = host!.querySelector<HTMLButtonElement>('.nomi-md-copy')!
    expect(copyBtn.getAttribute('aria-label')).toBe('Copy code')
    expect(copyBtn.textContent).toBe('Copy')

    await act(async () => {
      interfacePreference.set({ locale: 'zh-CN' })
      root!.render(<MarkdownView text={'```ts\nconst x = 1\n```'} />)
    })
    expect(host!.querySelector<HTMLButtonElement>('.nomi-md-copy')!.getAttribute('aria-label')).toBe('复制代码')
    expect(host!.querySelector<HTMLButtonElement>('.nomi-md-copy')!.textContent).toBe('复制')
  })
})
