// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { URL as FileURL } from 'node:url'
import { act, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, test, vi } from 'vitest'
import postcss from 'postcss'
import { Editor } from './engine'
import { componentFixture } from './component-fixtures'
import { interfacePreference } from './interface-preference'
import { detachSketchSymbols } from './sketch-detach'
import { SketchDataDialog } from './SketchDataDialog'
import { SketchDetachDialog } from './SketchDetachDialog'

const framePresets = postcss.parse(readFileSync(new FileURL('./frame-presets.css', import.meta.url), 'utf8'))

function declarations(selector: string) {
  const found: Record<string, string>[] = []
  framePresets.walkRules(rule => {
    if (rule.selector.replace(/\s+/g, ' ').trim() !== selector) return
    found.push(Object.fromEntries(rule.nodes.filter(node => node.type === 'decl').map(decl => [decl.prop, decl.value])))
  })
  return found
}

let mounted: { host: HTMLDivElement; root: Root } | null = null

function mount(element: ReactElement) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  if (mounted) {
    act(() => mounted!.root.unmount())
    mounted.host.remove()
  }
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  act(() => root.render(element))
  mounted = { host, root }
  return { host, root }
}

afterEach(() => {
  if (mounted) {
    act(() => mounted!.root.unmount())
    mounted.host.remove()
    mounted = null
  }
  document.body.innerHTML = ''
  interfacePreference.reset()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

test('#3046 the compact sketch panel pads its body once, not only a form', () => {
  const panel = declarations('.frame-preset-panel')
  expect(panel).toHaveLength(1)
  expect(panel[0].padding).toBe('0')

  const body = declarations('.sketch-replacement-panel > form, .sketch-replacement-panel > .frame-preset-body')
  expect(body).toHaveLength(1)
  expect(body[0].padding).toBe('14px 16px')
  expect(body[0].margin).toBe('0')

  // The padding is scoped to the panel body, so a form is never padded twice.
  expect(declarations('.sketch-replacement-panel form')).toHaveLength(0)
})

test('#3046 Sketch Data renders copy and actions inside a padded panel body', () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  const { doc } = componentFixture()
  const editor = new Editor(doc)
  try {
    mount(<SketchDataDialog editor={editor} onClose={() => {}} />)
    const panel = document.querySelector<HTMLElement>('[data-testid="sketch-data-dialog"]')!
    expect(panel).not.toBeNull()
    const body = panel.querySelector<HTMLElement>(':scope > .frame-preset-body')
    expect(body).not.toBeNull()
    expect(body!.className).toBe('frame-preset-body')
    expect(body!.hasAttribute('style')).toBe(false)
    // The copy and the action row live inside that one padded box.
    expect(body!.querySelector('.dialog-status-note')).not.toBeNull()
    expect(body!.querySelector('.sketch-dialog-actions')).not.toBeNull()
    expect(panel.querySelector(':scope > header')?.contains(body)).toBe(false)
  } finally {
    editor.dispose()
  }
})

test('#3046 Detach Data body text and buttons share the padded panel body', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  const { doc, ids } = componentFixture()
  const editor = new Editor(doc)
  try {
    editor.select([ids.button])
    mount(<SketchDetachDialog editor={editor} />)
    await act(async () => { detachSketchSymbols(editor, 'instance') })
    const panel = document.querySelector<HTMLElement>('.sketch-replacement-panel[role="dialog"]')
    expect(panel).not.toBeNull()
    const body = panel!.querySelector<HTMLElement>(':scope > .frame-preset-body')
    expect(body).not.toBeNull()
    expect(body!.querySelector('p.dialog-status-note')?.textContent).toBeTruthy()
    expect(body!.querySelector('.sketch-dialog-actions')).not.toBeNull()
    expect(panel!.querySelectorAll(':scope > p, :scope > .sketch-dialog-actions')).toHaveLength(0)
  } finally {
    editor.dispose()
  }
})
