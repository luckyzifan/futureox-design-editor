// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { DevInspector } from './DevInspector'
import { Editor } from './engine'
import { blank, defaultLayout, node, paint } from './model'

let dom: JSDOM, mount: HTMLDivElement, root: Root, editor: Editor | undefined

beforeEach(() => {
  dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://design.invalid/' })
  for (const name of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLButtonElement', 'HTMLInputElement', 'HTMLSelectElement', 'Node', 'Event', 'MouseEvent', 'KeyboardEvent']) {
    vi.stubGlobal(name, name === 'window' ? dom.window : (dom.window as Record<string, unknown>)[name])
  }
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
})

afterEach(async () => {
  await act(async () => root.unmount())
  editor?.dispose()
  editor = undefined
  dom.window.close()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('DevInspector multi-platform recursive codegen UI', () => {
  test('generates recursive React JSX + Tailwind component, SwiftUI, and Jetpack Compose trees and copies output', async () => {
    const doc = blank('Inspector Tree')
    doc.schemaVersion = 42
    const card = node('frame', 0, 0, 320, 180)
    card.name = 'Hero Card'
    card.radii = [16, 16, 16, 16]
    card.fills = [paint('#0f172a', 'solid')]
    card.layout = { ...defaultLayout(), mode: 'vertical', gap: 12, padding: [16, 16, 16, 16] }

    const heading = node('text', 0, 0, 200, 28)
    heading.name = 'Heading'
    heading.text = 'Hello Dev Mode'
    heading.fontSize = 20
    heading.fills = [paint('#ffffff', 'solid')]
    card.children = [heading.id]

    doc.nodes = { [card.id]: card, [heading.id]: heading }
    doc.pages[0].children = [card.id]

    const copied: string[] = []
    Object.defineProperty(dom.window.navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: async (text: string) => { copied.push(text) },
      },
    })

    editor = new Editor(doc)
    editor.select([card.id])
    const pageId = doc.pages[0].id

    await act(async () => {
      root.render(
        <DevInspector editor={editor!} document={editor!.state.doc} page={pageId} selection={[card.id]} locale="en" />,
      )
    })

    const chooseLang = async (value: string) => {
      const trigger = document.querySelector<HTMLButtonElement>('[data-testid="dev-code-lang"]')!
      await act(async () => trigger.click())
      const opt = document.querySelector<HTMLButtonElement>(`[role="listbox"] [role="option"][data-value="${value}"]`)!
      expect(opt).toBeTruthy()
      await act(async () => opt.click())
    }

    // 1. Switch to Tailwind CSS -> enable React JSX component wrapper -> Generate
    await chooseLang('tailwind')
    const reactToggle = document.querySelector<HTMLInputElement>('[data-testid="dev-react-component-toggle"]')!
    expect(reactToggle).toBeTruthy()
    await act(async () => reactToggle.click())
    await act(async () => document.querySelector<HTMLButtonElement>('[data-testid="dev-generate-code"]')!.click())
    const jsxOut = document.querySelector('[data-testid="dev-generated-code"]')?.textContent ?? ''
    expect(jsxOut).toContain('export function HeroCard')
    expect(jsxOut).toContain('Hello Dev Mode')

    // Copy button copies full-tree React JSX output
    const copyBtn = [...document.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.includes('Copy React JSX + Tailwind'))!
    expect(copyBtn).toBeTruthy()
    await act(async () => { copyBtn.click(); await Promise.resolve() })
    expect(copied.at(-1)).toContain('export function HeroCard')

    // 2. Switch to SwiftUI -> Generate full tree
    await chooseLang('swiftui')
    await act(async () => document.querySelector<HTMLButtonElement>('[data-testid="dev-generate-code"]')!.click())
    const swiftOut = document.querySelector('[data-testid="dev-generated-code"]')?.textContent ?? ''
    expect(swiftOut).toContain('VStack(')
    expect(swiftOut).toContain('Text("Hello Dev Mode")')

    // 3. Switch to Compose -> Generate full tree
    await chooseLang('compose')
    await act(async () => document.querySelector<HTMLButtonElement>('[data-testid="dev-generate-code"]')!.click())
    const composeOut = document.querySelector('[data-testid="dev-generated-code"]')?.textContent ?? ''
    expect(composeOut).toContain('Column(')
    expect(composeOut).toContain('text = "Hello Dev Mode"')
  })
})
