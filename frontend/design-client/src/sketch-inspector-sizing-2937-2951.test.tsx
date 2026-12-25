// Issue #2937 (the Sketch effects Blur heading wrapped between its two CJK
// glyphs) and #2951 (the Sketch width field stopped at the decimal point).
// CSS checks assert the cascade contract only; they are not a browser pixel
// layout or a native GUI result.
// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, test } from 'vitest'
import { Editor } from './engine'
import { Inspector } from './Inspector'
import { interfacePreference } from './interface-preference'
import { blank, defaultSizing, defaultTextStyle, node } from './model'
import { PendingEditContext } from './pending-edit-context'

// Read the production stylesheet as text. This asserts the cascade contract,
// not a browser pixel layout or a native GUI result.
const sketchWorkspaceCss = readFileSync(join(process.cwd(), 'src', 'sketch-workspace.css'), 'utf8')

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | undefined
let editor: Editor | undefined

afterEach(async () => {
  await act(async () => root?.unmount())
  editor?.dispose()
  root = editor = undefined
  interfacePreference.reset()
  document.body.replaceChildren()
})

/** The reported 223.86 × 37.8 is a 28 px hug text layer. */
function textDoc() {
  const doc = blank('inspect sketch')
  const text = node('text', 20, 20, 223.86, 37.8)
  text.text = '测试文字 Linux UI'
  text.fontSize = 28
  text.textStyle = { ...defaultTextStyle(), wrap: false }
  text.sizing = { ...defaultSizing(), width: 'hug', height: 'hug' }
  doc.nodes[text.id] = text
  doc.pages[0].children.push(text.id)
  return { doc, text }
}

async function mountTextInspector() {
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
  const { doc, text } = textDoc()
  const instance = editor = new Editor(doc)
  instance.select([text.id])
  const host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => root!.render(<PendingEditContext.Provider value={instance}><Inspector editor={instance} /></PendingEditContext.Provider>))
  return host
}

test('the Sketch size row gives the full two-decimal width a readable track (#2951)', () => {
  // The row is W, H, lock, scale. The icon buttons only carry 15px glyphs.
  const row = sketchWorkspaceCss.match(/\.inspector \.geometry-dimensions:not\(\.geometry-multiple-dimensions\) \{[^}]*\}/)?.[0] ?? ''
  expect(row).toContain('grid-template-columns: repeat(2, minmax(0, 1fr)) 22px 22px')
  expect(row).toContain('gap: 4px')
  // 7px side padding left a 30px input at 240px; 4px is the shared Sketch field pad.
  const field = sketchWorkspaceCss.match(/\.inspector \.geometry-dimensions \.number-field \{[^}]*\}/)?.[0] ?? ''
  expect(field).toContain('padding-inline: 4px')
})

test('the mounted width field still carries the exact 223.86 value (#2951)', async () => {
  const host = await mountTextInspector()
  const width = host.querySelector<HTMLInputElement>('input[aria-label="W"]')
  const height = host.querySelector<HTMLInputElement>('input[aria-label="H"]')
  expect(width?.value).toBe('223.86')
  expect(height?.value).toBe('37.8')
  // This row only exists in the Sketch inspector and is what narrowed the fields.
  expect(host.querySelector('button[aria-label="缩放"]')).toBeTruthy()
})

test('a Sketch effects heading never shrinks or breaks its CJK title (#2937)', () => {
  // The blur header carries a leading switch and an add select, so it is the
  // widest of Shadow / Inner Shadow / Blur / Noise & Texture. A shrinkable CJK
  // title broke mid-word on Linux once the row ran out of space.
  const disclosure = sketchWorkspaceCss.match(/\.sketch-style-section-heading \.sketch-style-disclosure \{[^}]*\}/)?.[0] ?? ''
  expect(disclosure).toContain('flex: none')
  expect(disclosure).toContain('white-space: nowrap')
  const actions = sketchWorkspaceCss.match(/\.sketch-style-section-heading \.sketch-style-section-actions \{[^}]*\}/)?.[0] ?? ''
  expect(actions).toContain('display: flex')
  expect(actions).toContain('min-width: 0')
})
