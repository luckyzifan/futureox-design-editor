// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import { zipSync, strToU8 } from 'fflate'
import { act } from 'react'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { Editor } from '../engine'
import { interfacePreference } from '../interface-preference'
import { blank, node } from '../model'
import { Inspector } from '../Inspector'
import { PluginPanel } from './PluginPanel'
import { openPlugin, parsePluginManifest } from './rich-host'

let root: Root
let dom: JSDOM
let editor: Editor
const editors: Editor[] = []

beforeEach(async () => {
  dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://design.invalid/' })
  for (const name of ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Element', 'Event', 'KeyboardEvent', 'MouseEvent', 'File']) {
    vi.stubGlobal(name, name === 'window' ? dom.window : dom.window[name as 'document'])
  }
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  interfacePreference.set({ locale: 'en' })
  const { Editor: EditorClass } = await import('../engine')
  editor = new EditorClass(blank('Plugin UI 2168'))
  editors.push(editor)
  const { createRoot } = await import('react-dom/client')
  const mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
})

afterEach(async () => {
  await act(async () => root.unmount())
  for (const current of editors.splice(0)) current.dispose()
  interfacePreference.reset()
  vi.unstubAllGlobals()
  dom.window.close()
})

function pluginZip(files: Record<string, string>) {
  const entries: Record<string, Uint8Array> = {}
  for (const [k, v] of Object.entries(files)) entries[k] = strToU8(v)
  return zipSync(entries)
}

async function loadZip(bytes: Uint8Array) {
  const input = document.querySelector<HTMLInputElement>('[data-testid="plugin-archive"]')
  expect(input).toBeTruthy()
  const copy = bytes.slice()
  const file = { name: 'plugin.zip', arrayBuffer: async () => copy.buffer }
  Object.defineProperty(input, 'files', { configurable: true, value: [file] })
  await act(async () => {
    input!.dispatchEvent(new Event('change', { bubbles: true }))
  })
}

describe('Plugin UI features (#2168)', () => {
  test('PluginPanel renders figma.parameters form and passes entered values to figma.on("run")', async () => {
    await act(async () => { root.render(<PluginPanel editor={editor} onClose={() => {}} />) })

    const manifest = {
      name: 'Parameterized Creator',
      id: 'local.param.creator',
      api: '1.0.0',
      main: 'code.js',
      editorType: ['figma'],
      parameters: [
        { name: 'Title', key: 'title', description: 'Card heading', allowFreeform: true },
        { name: 'Rounded', key: 'rounded', type: 'boolean', optional: true },
      ],
    }
    const code = `
      figma.on('run', ({ parameters }) => {
        const rect = figma.createRectangle()
        rect.name = String(parameters && parameters.title || 'missing')
        rect.cornerRadius = parameters && parameters.rounded ? 16 : 0
        figma.closePlugin()
      })
    `

    await loadZip(pluginZip({ 'manifest.json': JSON.stringify(manifest), 'code.js': code }))

    const form = document.querySelector<HTMLFormElement>('[data-testid="plugin-parameters-form"]')
    expect(form).toBeTruthy()
    const titleInput = document.querySelector<HTMLInputElement>('[data-testid="plugin-param-title"]')
    const roundedInput = document.querySelector<HTMLInputElement>('[data-testid="plugin-param-rounded"]')
    expect(titleInput).toBeTruthy()
    expect(roundedInput).toBeTruthy()

    const nativeValueSetter = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!
    await act(async () => {
      nativeValueSetter.call(titleInput!, 'Pricing Card')
      titleInput!.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
      roundedInput!.click()
    })
    await act(async () => {
      document.querySelector<HTMLButtonElement>('[data-testid="plugin-parameters-submit"]')?.click()
    })

    await act(async () => {
      await vi.waitFor(() => {
        const created = Object.values(editor.state.doc.nodes).find(n => n.name === 'Pricing Card')
        expect(created).toBeTruthy()
        expect(created?.radii?.[0]).toBe(16)
      }, { timeout: 20_000 })
    })
  })

  test('PluginPanel renders interactive prompt UI for Sketch UI.getInputFromUser', async () => {
    // #5422 isolates Sketch plugin bundles to the Sketch layout.
    interfacePreference.set({ locale: 'en', uiMode: 'sketch' })
    await act(async () => { root.render(<PluginPanel editor={editor} onClose={() => {}} />) })

    const manifest = {
      name: 'Sketch Prompt UI',
      identifier: 'sketch.ui.prompt',
      commands: [{ identifier: 'ask', name: 'Ask', script: 'ask.js', handler: 'onRun' }],
    }
    const script = `
      const sketch = require('sketch')
      const UI = require('sketch/ui')
      function onRun() {
        UI.getInputFromUser('Badge label?', { initialValue: 'New' }, function (err, value) {
          if (err) throw err
          const page = sketch.getSelectedDocument().selectedPage
          new sketch.ShapePath({ parent: page, name: 'badge:' + value, frame: { x: 0, y: 0, width: 64, height: 24 } })
        })
      }
    `
    await loadZip(pluginZip({
      'Prompt.sketchplugin/Contents/Sketch/manifest.json': JSON.stringify(manifest),
      'Prompt.sketchplugin/Contents/Sketch/ask.js': script,
    }))

    await vi.waitFor(async () => {
      await act(async () => {})
      const alertText = document.querySelector('[role="alert"]')?.textContent
      expect(alertText ?? '').toBe('')
      expect(document.querySelector('[data-testid="plugin-input-prompt"]')).toBeTruthy()
    }, { timeout: 20_000 })

    const promptInput = document.querySelector<HTMLInputElement>('[data-testid="plugin-prompt-input"]')
    expect(promptInput).toBeTruthy()
    const nativeValueSetter = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!
    await act(async () => {
      nativeValueSetter.call(promptInput!, 'Beta')
      promptInput!.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
    })
    await act(async () => {
      document.querySelector<HTMLButtonElement>('[data-testid="plugin-prompt-confirm"]')?.click()
    })

    await vi.waitFor(async () => {
      await act(async () => {})
      expect(Object.values(editor.state.doc.nodes).map(n => n.name)).toContain('badge:Beta')
    }, { timeout: 20_000 })
  })

  test('#4860 Escape cancels an interactive prompt without hanging the plugin and parameter forms can be cancelled', async () => {
    // #5422 isolates Sketch plugin bundles to the Sketch layout.
    interfacePreference.set({ locale: 'en', uiMode: 'sketch' })
    await act(async () => { root.render(<PluginPanel editor={editor} onClose={() => {}} />) })
    const manifest = {
      name: 'Sketch Prompt Cancel',
      identifier: 'sketch.ui.prompt.cancel',
      commands: [{ identifier: 'ask', name: 'Ask', script: 'ask.js', handler: 'onRun' }],
    }
    const script = `
      const sketch = require('sketch')
      const UI = require('sketch/ui')
      function onRun() {
        UI.getInputFromUser('Cancel label?', { initialValue: 'New' }, function (err, value) {
          const page = sketch.getSelectedDocument().selectedPage
          new sketch.ShapePath({ parent: page, name: err ? 'cancelled-prompt' : 'confirmed:' + value, frame: { x: 0, y: 0, width: 64, height: 24 } })
        })
      }
    `
    await loadZip(pluginZip({
      'PromptCancel.sketchplugin/Contents/Sketch/manifest.json': JSON.stringify(manifest),
      'PromptCancel.sketchplugin/Contents/Sketch/ask.js': script,
    }))
    await vi.waitFor(async () => {
      await act(async () => {})
      expect(document.querySelector('[data-testid="plugin-input-prompt"]')).toBeTruthy()
    }, { timeout: 20_000 })
    const prompt = document.querySelector<HTMLInputElement>('[data-testid="plugin-prompt-input"]')!
    await act(async () => {
      prompt.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    await vi.waitFor(async () => {
      await act(async () => {})
      expect(document.querySelector('[data-testid="plugin-input-prompt"]')).toBeNull()
      expect(Object.values(editor.state.doc.nodes).map(n => n.name)).toContain('cancelled-prompt')
    }, { timeout: 20_000 })

    const paramManifest = {
      name: 'Cancel Params',
      id: 'local.params.cancel',
      api: '1.0.0',
      main: 'code.js',
      editorType: ['figma'],
      parameters: [{ name: 'Title', key: 'title', type: 'string', allowNodeIds: false }],
    }
    // The parameter form belongs to a Figma plugin, so restart the panel in the
    // Figma layout with a fresh mount instead of switching a live panel session.
    await act(async () => root.unmount())
    interfacePreference.set({ locale: 'en', uiMode: 'figma' })
    const { createRoot } = await import('react-dom/client')
    const figmaMount = document.createElement('div')
    document.body.append(figmaMount)
    root = createRoot(figmaMount)
    await act(async () => { root.render(<PluginPanel editor={editor} onClose={() => {}} />) })
    await loadZip(pluginZip({
      'manifest.json': JSON.stringify(paramManifest),
      'code.js': 'figma.notify("should not run")',
    }))
    expect(document.querySelector('[data-testid="plugin-parameters-form"]')).toBeTruthy()
    await act(async () => {
      document.querySelector<HTMLButtonElement>('[data-testid="plugin-parameters-cancel"]')!.click()
    })
    expect(document.querySelector('[data-testid="plugin-parameters-form"]')).toBeNull()
  })

  test('Inspector displays persisted SceneNode.setRelaunchData buttons and triggers onRelaunchPlugin', async () => {
    const rect = node('rectangle', 0, 0, 100, 100)
    editor.change('Add rect', doc => {
      doc.nodes[rect.id] = rect
      doc.pages[0].children.push(rect.id)
    })
    editor.set({ selection: [rect.id] })

    const run = await openPlugin(editor, {
      manifest: parsePluginManifest({
        name: 'Token Sync',
        id: 'local.token.sync',
        api: '1.0.0',
        main: 'code.js',
        editorType: ['figma'],
      }),
      main: `
        const target = figma.currentPage.selection[0]
        target.setRelaunchData({ sync: 'Sync design tokens', inspect: 'Inspect bindings' })
        figma.closePlugin()
      `,
      ui: null,
    })
    run.close()

    const relaunchSpy = vi.fn()
    await act(async () => {
      root.render(<Inspector editor={editor} onRelaunchPlugin={relaunchSpy} />)
    })

    const section = document.querySelector('[data-testid="inspector-relaunch-section"]')
    expect(section).toBeTruthy()
    expect(section!.textContent).toContain('Sync design tokens')
    const syncBtn = document.querySelector<HTMLButtonElement>('[data-testid="relaunch-btn-local.token.sync-sync"]')
    expect(syncBtn).toBeTruthy()
    await act(async () => {
      syncBtn!.click()
    })
    expect(relaunchSpy).toHaveBeenCalledWith({ pluginId: 'local.token.sync', command: 'sync' })
  })
})
