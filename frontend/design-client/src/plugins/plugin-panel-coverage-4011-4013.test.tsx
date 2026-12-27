// @vitest-environment jsdom
// Regression coverage for #4011 (Sketch layout) and #4013 (Figma layout):
// Linux plugin-host "API coverage" rows broke API names mid-identifier, leaving a
// single trailing letter on the next line. The panel exposes `<wbr>` wrap
// points at dot and camelCase boundaries without changing the rendered name.
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test } from 'vitest'
import type { Editor } from '../engine'
import { interfacePreference } from '../interface-preference'
import { PluginPanel } from './PluginPanel'
import { PLUGIN_API_COVERAGE } from './rich-host/coverage'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | undefined
let mount: HTMLDivElement | undefined

beforeEach(() => {
  localStorage.clear()
  interfacePreference.reset()
  mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
})

afterEach(async () => {
  if (root) await act(async () => root!.unmount())
  root = undefined
  mount?.remove()
  mount = undefined
  interfacePreference.reset()
  localStorage.clear()
  document.body.replaceChildren()
})

async function renderPanel(uiMode: 'sketch' | 'figma', locale: 'zh-CN' | 'en' = 'zh-CN') {
  await act(async () => { interfacePreference.set({ uiMode, locale }) })
  await act(async () => { root!.render(<PluginPanel editor={{} as Editor} onClose={() => {}} />) })
  // #8172: API coverage table is tucked inside explicit Development tools.
  expect(mount!.querySelector('.plugin-coverage-table')).toBeNull()
  const devToggle = mount!.querySelector<HTMLButtonElement>('[data-testid="plugin-dev-tools-toggle"]')
  expect(devToggle).toBeTruthy()
  await act(async () => { devToggle!.click() })
}

/** Offsets where a readable wrap is allowed: after a dot, or before a
 * camelCase word (including the start of an acronym such as `showUI`). */
function expectedBreakOffsets(api: string): number[] {
  const offsets: number[] = []
  for (let index = 1; index < api.length; index += 1) {
    const previous = api[index - 1]
    const current = api[index]
    const next = api[index + 1] ?? ''
    const afterDot = previous === '.'
    const camelCase = /[A-Z]/.test(current) && (
      /[a-z0-9]/.test(previous) || (/[A-Z]/.test(previous) && /[a-z]/.test(next))
    )
    if (afterDot || camelCase) offsets.push(index)
  }
  return offsets
}

/** Character offsets of the rendered `<wbr>` break opportunities. */
function renderedBreakOffsets(code: Element): number[] {
  let offset = 0
  const offsets: number[] = []
  for (const node of code.childNodes) {
    if (node.nodeType === Node.TEXT_NODE) offset += node.textContent?.length ?? 0
    else if (node.nodeName === 'WBR') offsets.push(offset)
  }
  return offsets
}

/** Text pieces separated by `<wbr>`; joining them must equal the API name. */
function renderedParts(code: Element): string[] {
  const parts = ['']
  for (const node of code.childNodes) {
    if (node.nodeName === 'WBR') parts.push('')
    else if (node.nodeType === Node.TEXT_NODE) parts[parts.length - 1] += node.textContent ?? ''
  }
  return parts
}

for (const uiMode of ['sketch', 'figma'] as const) {
  test(`#4011 #4013 ${uiMode}: every API name exposes break opportunities only at dot/camelCase boundaries and keeps textContent`, async () => {
    await renderPanel(uiMode)
    const rows = [...mount!.querySelectorAll<HTMLTableRowElement>('.plugin-coverage-table tbody tr')]
    expect(rows.length).toBe(PLUGIN_API_COVERAGE.length)
    for (const [index, entry] of PLUGIN_API_COVERAGE.entries()) {
      const code = rows[index].querySelector('.plugin-coverage-api code')!
      expect(code.textContent, entry.api).toBe(entry.api)
      expect(renderedBreakOffsets(code), entry.api).toEqual(expectedBreakOffsets(entry.api))
      // No spaces or other visible characters are added at the wrap points.
      expect(renderedParts(code).join(''), entry.api).toBe(entry.api)
    }
  })
}

test('#4011 #4013 reported API names break into readable camelCase pieces, never a lone trailing letter', async () => {
  await renderPanel('sketch')
  const codes = [...mount!.querySelectorAll<Element>('.plugin-coverage-api code')]
  const parts = (api: string) => renderedParts(codes.find(code => code.textContent === api)!)
  expect(parts('figma.createRectangle')).toEqual(['figma.', 'create', 'Rectangle'])
  expect(parts('figma.createComponentFromNode')).toEqual(['figma.', 'create', 'Component', 'From', 'Node'])
  expect(parts('figma.currentPage.findAllWithCriteria')).toEqual(['figma.', 'current', 'Page.', 'find', 'All', 'With', 'Criteria'])
  // Acronyms and digits stay attached to their word instead of forming single-letter pieces.
  expect(parts('figma.showUI')).toEqual(['figma.', 'show', 'UI'])
  expect(parts('figma.base64Encode')).toEqual(['figma.', 'base64', 'Encode'])
  expect(parts('SceneNode.resizeWithoutConstraints')).toEqual(['Scene', 'Node.', 'resize', 'Without', 'Constraints'])
})
