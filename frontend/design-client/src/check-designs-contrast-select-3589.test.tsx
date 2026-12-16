// @vitest-environment jsdom
// Focused regression contract for #3589: the Figma 检查设计 (Check designs)
// panel's 对比度 (Contrast) dropdown is the in-app AppSelect listbox, never a
// native <select> whose popup Linux Electron draws as an OS list. jsdom DOM
// contracts only: no real Linux Electron window or visual acceptance was run.
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { CheckDesignsPanel } from './CheckDesignsPanel'
import { emptySystem } from './design-system'
import { Editor } from './engine'
import { resetFigmaDevMode, setFigmaDevMode } from './figma-dev-mode'
import { interfacePreference } from './interface-preference'
import { blank, node, paint, type DesignDocument } from './model'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | undefined
let host: HTMLDivElement | undefined
let editor: Editor | undefined

beforeEach(() => {
  localStorage.clear()
  interfacePreference.reset()
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
  resetFigmaDevMode()
  setFigmaDevMode(false)
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  if (root) await act(async () => root!.unmount())
  root = undefined
  editor?.dispose()
  editor = undefined
  host?.remove()
  host = undefined
  interfacePreference.reset()
  resetFigmaDevMode()
  localStorage.clear()
  vi.restoreAllMocks()
  document.body.replaceChildren()
})

function lowContrastDocument() {
  const doc = blank('Check designs contrast 3589')
  doc.pages[0].background = '#ffffff'
  const frame = node('frame', 0, 0, 200, 100)
  frame.name = 'Blue Card'
  frame.fills = [paint('#ffffff')]
  const text = node('text', 10, 10, 100, 24)
  text.name = 'Muted Caption'
  text.text = 'Hello'
  text.fills = [paint('#cccccc')]
  frame.children = [text.id]
  doc.nodes[frame.id] = frame
  doc.nodes[text.id] = text
  doc.pages[0].children = [frame.id]
  return { doc, frame }
}

function withVariableSuggestion(doc: DesignDocument, frameId: string) {
  doc.schemaVersion = 4
  const shape = node('rectangle', 0, 120, 80, 80)
  shape.name = 'Token Swatch'
  shape.fills = [paint('#112233')]
  doc.nodes[shape.id] = shape
  const system = doc.designSystem = emptySystem()
  system.collections.tokens = { name: 'Tokens', modes: ['light'], defaultMode: 'light' }
  system.variables.ink = {
    name: 'Ink', collection: 'tokens', kind: 'color', scopes: ['SHAPE_FILL'], values: { light: '#334455' },
  }
  const frame = doc.nodes[frameId]
  frame.children = [...(frame.children ?? []), shape.id]
  return shape
}

async function mountPanel(doc: DesignDocument, options: { close?: () => void } = {}) {
  editor = new Editor(doc)
  const close = options.close ?? vi.fn()
  await act(async () => {
    root!.render(
      <CheckDesignsPanel
        editor={editor!}
        scope={{ pageId: doc.pages[0].id, nodeIds: doc.pages[0].children, session: editor!.sessionGeneration, opener: null }}
        close={close}
        onVisual={() => {}}
      />,
    )
  })
  const panel = document.body.querySelector<HTMLElement>('.check-designs-panel')!
  expect(panel).not.toBeNull()
  const details = panel.querySelector<HTMLDetailsElement>('details')!
  expect(details).not.toBeNull()
  await act(async () => { details.open = true })
  return { panel, close }
}

function contrastTrigger() {
  return document.body.querySelector<HTMLButtonElement>('.check-designs-contrast button.app-select-trigger')!
}

function contrastLabel() {
  return contrastTrigger().querySelector<HTMLElement>('.app-select-label')!.textContent
}

function contrastMenu() {
  return document.body.querySelector<HTMLElement>('[role="listbox"][aria-label="对比度"]')
}

function footerApplyAll(panel: HTMLElement) {
  return [...panel.querySelectorAll<HTMLButtonElement>('footer button')].find(button => button.textContent === '全部应用')!
}

test('#3589 对比度 renders as an app combobox listbox with the original options, labels and id', async () => {
  const { doc } = lowContrastDocument()
  const { panel } = await mountPanel(doc)
  expect(panel.querySelector('.check-designs-contrast select')).toBeNull()
  expect(panel.querySelector('select[id$="-contrast"]')).toBeNull()

  const label = panel.querySelector<HTMLLabelElement>('.check-designs-contrast label')!
  expect(label.textContent).toBe('对比度')
  const trigger = contrastTrigger()
  expect(trigger).not.toBeNull()
  expect(trigger.tagName).toBe('BUTTON')
  expect(trigger.id).toBe(label.getAttribute('for'))
  expect(trigger.id).toMatch(/-contrast$/)
  expect(trigger.getAttribute('role')).toBe('combobox')
  expect(trigger.getAttribute('aria-haspopup')).toBe('listbox')
  expect(trigger.getAttribute('aria-expanded')).toBe('false')
  expect(trigger.getAttribute('aria-label')).toBe('对比度')
  expect(trigger.querySelector('.app-select-label')!.textContent).toBe('关闭')

  await act(async () => { trigger.click() })
  expect(trigger.getAttribute('aria-expanded')).toBe('true')
  const menu = contrastMenu()!
  expect(menu).not.toBeNull()
  expect(menu.className).toContain('app-select-menu')
  expect(menu.closest('[role="dialog"]')).toBe(panel)
  const options = [...menu.querySelectorAll<HTMLButtonElement>('[role="option"]')]
  expect(options.map(option => [option.dataset.value, option.textContent, option.tagName, option.getAttribute('aria-selected')])).toEqual([
    ['', '关闭', 'BUTTON', 'true'],
    ['AA', 'AA', 'BUTTON', 'false'],
    ['AAA', 'AAA', 'BUTTON', 'false'],
  ])
})

test('#3589 对比度 listbox closes on Escape or a repeated trigger click without changing the value', async () => {
  const { doc } = lowContrastDocument()
  const close = vi.fn()
  const { panel } = await mountPanel(doc, { close })
  const contrastRowCount = () => panel.querySelectorAll('[data-check-field="Contrast"]').length
  expect(contrastRowCount()).toBe(0)

  // Repeated trigger click dismisses the listbox.
  await act(async () => { contrastTrigger().click() })
  expect(contrastMenu()).not.toBeNull()
  await act(async () => { contrastTrigger().click() })
  expect(contrastMenu()).toBeNull()
  expect(contrastLabel()).toBe('关闭')
  expect(contrastTrigger().getAttribute('aria-expanded')).toBe('false')
  expect(contrastRowCount()).toBe(0)
  expect(close).not.toHaveBeenCalled()

  // Escape closes only the listbox and restores focus to the trigger.
  await act(async () => { contrastTrigger().click() })
  expect(contrastMenu()).not.toBeNull()
  await act(async () => {
    contrastTrigger().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
  })
  expect(contrastMenu()).toBeNull()
  expect(contrastLabel()).toBe('关闭')
  expect(contrastTrigger().getAttribute('aria-expanded')).toBe('false')
  expect(document.activeElement).toBe(contrastTrigger())
  expect(contrastRowCount()).toBe(0)
  expect(close).not.toHaveBeenCalled()

  // Selecting AA updates the control and re-runs the contrast check.
  await act(async () => { contrastTrigger().click() })
  const aa = contrastMenu()!.querySelector<HTMLButtonElement>('[role="option"][data-value="AA"]')!
  expect(aa).not.toBeNull()
  await act(async () => { aa.click() })
  expect(contrastMenu()).toBeNull()
  expect(contrastLabel()).toBe('AA')
  expect(contrastTrigger().getAttribute('aria-expanded')).toBe('false')
  expect(document.activeElement).toBe(contrastTrigger())
  expect(contrastRowCount()).toBeGreaterThan(0)
  expect(panel.textContent).toContain('未达到 WCAG AA 标准')
  expect(panel.textContent).not.toContain('fails WCAG')
  expect(close).not.toHaveBeenCalled()

  // Reopening marks the current value, selecting AAA updates it, and Off clears it.
  await act(async () => { contrastTrigger().click() })
  const reopened = [...contrastMenu()!.querySelectorAll<HTMLButtonElement>('[role="option"]')]
  expect(reopened.map(option => option.getAttribute('aria-selected'))).toEqual(['false', 'true', 'false'])
  await act(async () => { reopened[2].click() })
  expect(contrastLabel()).toBe('AAA')
  expect(panel.textContent).toContain('未达到 WCAG AAA 标准')

  await act(async () => { contrastTrigger().click() })
  const off = contrastMenu()!.querySelector<HTMLButtonElement>('[role="option"][data-value=""]')!
  await act(async () => { off.click() })
  expect(contrastLabel()).toBe('关闭')
  expect(contrastRowCount()).toBe(0)
  expect(close).not.toHaveBeenCalled()
})

test('#3589 全部应用 still applies editable findings after choosing a contrast level', async () => {
  const { doc, frame } = lowContrastDocument()
  const shape = withVariableSuggestion(doc, frame.id)
  const { panel } = await mountPanel(doc)
  const applyAll = footerApplyAll(panel)
  expect(applyAll).not.toBeNull()
  expect(applyAll.textContent).toBe('全部应用')
  expect(applyAll.disabled).toBe(false)

  await act(async () => { contrastTrigger().click() })
  await act(async () => {
    contrastMenu()!.querySelector<HTMLButtonElement>('[role="option"][data-value="AA"]')!.click()
  })
  expect(panel.querySelectorAll('[data-check-field="Contrast"]').length).toBeGreaterThan(0)
  expect(footerApplyAll(panel).disabled).toBe(false)
  await act(async () => { footerApplyAll(panel).click() })
  expect(editor!.authoredDocument.nodes[shape.id].bindings?.['fills.0.color']).toBe('ink')
  expect(contrastLabel()).toBe('AA')
})
