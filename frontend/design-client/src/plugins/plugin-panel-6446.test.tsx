// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { DesktopBridge } from '../desktop'
import { Editor } from '../engine'
import { interfacePreference } from '../interface-preference'
import { blank, node, stroke, type DesignDocument } from '../model'
import { PluginPanel } from './PluginPanel'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const sketchRoot = resolve(process.cwd(), '../../testing/fixtures/regression/plugin-compat-20261219/sketch/name-my-color/NameMyColor.sketchplugin/Contents/Sketch')
const manifestText = readFileSync(join(sketchRoot, 'manifest.json'), 'utf8')
const files: Record<string, string> = Object.fromEntries(['manifest.json', 'script.js', 'script-2.js'].map(name => [name, readFileSync(join(sketchRoot, name), 'utf8')]))

let root: Root | undefined
let mount: HTMLDivElement | undefined
const editors: Editor[] = []
beforeEach(() => {
  interfacePreference.set({ locale: 'en', uiMode: 'sketch' })
  mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
})
afterEach(async () => {
  if (root) await act(async () => { root?.unmount() })
  root = undefined
  mount?.remove()
  for (const editor of editors.splice(0)) editor.dispose()
  interfacePreference.reset()
  document.body.replaceChildren()
  vi.restoreAllMocks()
})

function makeDesktop(grant: string): DesktopBridge {
  return {
    plugins: {
      list: async () => ({
        status: 'ok' as const,
        plugins: [{ grant, manifestText, manifestPath: 'NameMyColor.sketchplugin/Contents/Sketch/manifest.json', sketchFiles: ['script.js', 'script-2.js'] }],
      }),
      read: async ({ paths }: { paths: string[] }) => ({
        status: 'ok' as const,
        files: Object.fromEntries(paths.map(path => [path, files[path] ?? ''])),
      }),
      storage: {
        begin: async () => ({ status: 'ok' as const, token: 'lease' }),
        call: async (request: { operation?: { kind?: string } }) => ({ status: 'ok' as const, value: request.operation?.kind === 'keys' ? [] : null }),
        end: async () => ({ status: 'ok' as const }),
      },
      openUi: async () => ({ status: 'ok' as const }),
      closeUi: async () => ({ status: 'ok' as const }),
      postUi: async () => ({ status: 'ok' as const }),
      onUiMessage: () => () => {},
      onUiClosed: () => () => {},
      onUiNotice: () => () => {},
    },
  } as unknown as DesktopBridge
}

/** The reported Group 51 > Vector 5 selection: 10×10, no fill, #2B74FF 2px border. */
function issueDocument(): { doc: DesignDocument; vectorId: string } {
  const doc = blank('117')
  const group = node('group', 100, 100, 100, 100)
  group.name = '组合 51'
  const vector = node('vector', 0, 0, 10, 10)
  vector.name = '矢量 5'
  vector.fills = []
  vector.strokes = [stroke('#2B74FF', 2)]
  group.children = [vector.id]
  doc.nodes[group.id] = group
  doc.nodes[vector.id] = vector
  doc.pages[0].children = [group.id]
  return { doc, vectorId: vector.id }
}

async function settle(check: () => boolean, rounds = 200) {
  for (let i = 0; i < rounds && !check(); i++) await act(async () => { await new Promise(resolve => setTimeout(resolve, 5)) })
  expect(check()).toBe(true)
}

test('#6446 panel reports the no-fill failure closed, then Name your border! names the same selection', async () => {
  const grant = '22222222-2222-4222-8222-222222222644'
  const desktop = makeDesktop(grant)
  const { doc, vectorId } = issueDocument()
  const editor = new Editor(doc)
  editors.push(editor)
  editor.select([vectorId])
  const before = JSON.stringify(editor.authoredDocument)

  await act(async () => {
    root?.render(<PluginPanel editor={editor} desktop={desktop} launch={{ grant, command: 'name-fill', token: 1 }} onClose={() => {}} />)
  })
  await settle(() => (document.querySelector('.plugin-panel [role="alert"]')?.textContent ?? '').includes('color'))
  expect(document.querySelector('.plugin-panel [role="alert"]')?.textContent).toContain('color')
  expect(document.querySelector('.plugin-panel [role="status"]')?.textContent ?? '').toBe('')
  expect(editor.state.selection).toEqual([vectorId])
  expect(JSON.stringify(editor.authoredDocument)).toBe(before)
  expect(editor.canUndo).toBe(false)

  await act(async () => {
    root?.render(<PluginPanel editor={editor} desktop={desktop} launch={{ grant, command: 'name-border', token: 2 }} onClose={() => {}} />)
  })
  await settle(() => document.querySelector('.plugin-panel [role="status"]')?.textContent === 'Dodger Blue Color Named 🎨')
  expect(document.querySelector('.plugin-panel [role="alert"]')?.textContent ?? '').toBe('')
  expect(editor.authoredDocument.nodes[vectorId].name).toBe('矢量 5Dodger Blue')
  const labels = Object.values(editor.authoredDocument.nodes).filter(item => item.kind === 'text')
  expect(labels.map(item => item.name).sort()).toEqual(['#2b74ff', 'Dodger Blue'])
  expect(editor.canUndo).toBe(true)
  editor.undo()
  expect(JSON.stringify(editor.authoredDocument)).toBe(before)
})
