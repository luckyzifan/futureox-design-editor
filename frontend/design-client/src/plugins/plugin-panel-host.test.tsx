// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import { zipSync, strToU8 } from 'fflate'
import { act } from 'react'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { DesktopBridge, PluginUiDrop } from '../desktop'
import type { Editor } from '../engine'
import { interfacePreference } from '../interface-preference'
import { blank } from '../model'
import { PluginPanel } from './PluginPanel'

let root: Root
let dom: JSDOM
let editor: Editor
const editors: Editor[] = []

beforeEach(async () => {
  dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://design.invalid/' })
  for (const name of ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Element', 'Event', 'KeyboardEvent', 'MouseEvent', 'File', 'DOMParser']) {
    vi.stubGlobal(name, name === 'window' ? dom.window : dom.window[name as 'document'])
  }
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  interfacePreference.set({ locale: 'en' })
  const { Editor: EditorClass } = await import('../engine')
  editor = new EditorClass(blank('Plugin panel'))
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

function pluginZip(manifest: Record<string, unknown>, code: string) {
  return zipSync({ 'manifest.json': strToU8(JSON.stringify(manifest)), 'code.js': strToU8(code) })
}

async function renderPanel() {
  await act(async () => { root.render(<PluginPanel editor={editor} onClose={() => {}} />) })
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

const menuManifest = {
  name: 'Two commands', id: 'local.two', api: '1.0.0', main: 'code.js', editorType: ['figma'],
  menu: [{ name: 'Parent', menu: [{ name: 'Create Alpha', command: 'alpha' }, { name: 'Create Beta', command: 'beta' }] }],
}

test('a multi-command archive waits for a choice and runs only the picked command', async () => {
  await renderPanel()
  const version = editor.state.version
  await loadZip(pluginZip(menuManifest, `
    const rect = figma.createRectangle()
    rect.name = 'command-' + figma.command
    figma.closePlugin()
  `))
  expect(editor.state.version).toBe(version)
  expect(Object.values(editor.state.doc.nodes).map(node => node.name)).not.toContain('command-alpha')
  expect(document.body.textContent).toContain('Choose a command')
  expect(document.body.textContent).toContain('Create Alpha')
  expect(document.body.textContent).toContain('Create Beta')
  expect([...document.querySelectorAll('button')].some(button => button.textContent === 'Parent')).toBe(false)
  const beta = [...document.querySelectorAll('button')].find(button => button.textContent === 'Create Beta')
  expect(beta).toBeTruthy()
  await act(async () => { beta!.click() })
  await act(async () => {
    await vi.waitFor(() => {
      expect(Object.values(editor.state.doc.nodes).map(node => node.name)).toContain('command-beta')
    }, { timeout: 20_000 })
  })
  expect(Object.values(editor.state.doc.nodes).map(node => node.name)).not.toContain('command-alpha')
})

test('the production panel forwards editor events and retires listeners on close and document switch', async () => {
  await renderPanel()
  await loadZip(pluginZip({
    name: 'Watch', id: 'local.watch', api: '1.0.0', main: 'code.js', editorType: ['figma'],
  }, `
    let log = ''
    function note(name) { log += name + '|'; figma.notify(log) }
    figma.on('selectionchange', function () { note('selectionchange') })
    figma.on('documentchange', function () { note('documentchange') })
    figma.on('currentpagechange', function () { note('currentpagechange') })
    figma.notify('QA ready')
    figma.createRectangle().name = 'from-plugin'
  `))
  await act(async () => {
    await vi.waitFor(() => {
      expect(Object.values(editor.state.doc.nodes).some(node => node.name === 'from-plugin')).toBe(true)
    }, { timeout: 20_000 })
  })
  expect(editor.state.message).not.toMatch(/selectionchange|documentchange|currentpagechange/)
  const created = Object.values(editor.state.doc.nodes).find(node => node.name === 'from-plugin')!
  await act(async () => { editor.set({ selection: [created.id] }) })
  expect(editor.state.message).toBe('selectionchange|')
  await act(async () => { editor.change('rename external', document => { document.nodes[created.id].name = 'QA external edit' }) })
  expect(editor.state.message).toBe('selectionchange|documentchange|')
  expect(editor.state.doc.nodes[created.id].name).toBe('QA external edit')
  await act(async () => { expect(editor.addPage()).toBe(true) })
  expect(editor.state.message).toContain('currentpagechange')
  expect(editor.state.message.startsWith('selectionchange|documentchange|')).toBe(true)

  const watched = editor
  await act(async () => { root.render(null) })
  watched.change('after close', document => { document.name = 'After close' })
  expect(watched.state.message).toContain('after close')
  expect(watched.state.message).not.toContain('documentchange')

  await act(async () => { root.render(<PluginPanel editor={watched} onClose={() => {}} />) })
  await loadZip(pluginZip({
    name: 'Watch again', id: 'local.watch.again', api: '1.0.0', main: 'code.js', editorType: ['figma'],
  }, `
    figma.on('documentchange', function () { figma.notify('QA documentchange delivered') })
    figma.notify('QA ready')
  `))
  await act(async () => {
    await vi.waitFor(() => expect(watched.state.message).toBe('QA ready'), { timeout: 20_000 })
  })
  expect(watched.load(blank('Other document'))).toBe(true)
  watched.change('after switch', document => { document.name = 'Switched' })
  expect(watched.state.message).toContain('after switch')
  expect(watched.state.message).not.toContain('QA documentchange delivered')
})

test('an async plugin rejection is shown and does not commit the queued rectangle', async () => {
  await renderPanel()
  const version = editor.state.version
  await loadZip(pluginZip({
    name: 'Async fail', id: 'local.async.fail', api: '1.0.0', main: 'code.js', editorType: ['figma'],
  }, `
    ;(async function () {
      const rect = figma.createRectangle()
      rect.name = 'QA before async rejection'
      throw new Error('QA controlled asynchronous failure')
    })()
  `))
  await act(async () => {
    await vi.waitFor(() => {
      expect(document.querySelector('[role="alert"]')?.textContent).toContain('QA controlled asynchronous failure')
    }, { timeout: 20_000 })
  })
  expect(editor.state.version).toBe(version)
  expect(Object.values(editor.state.doc.nodes).map(node => node.name)).not.toContain('QA before async rejection')
  const sample = [...document.querySelectorAll('button')].find(button => button.textContent === 'Run sample plugin')
  const stop = [...document.querySelectorAll('button')].find(button => button.textContent === 'Stop plugin')
  expect(sample?.disabled).toBe(false)
  expect(stop?.disabled).toBe(true)
})

test('command schema overrides defaults, sends entered values only to the chosen command, and an empty schema suppresses the form', async () => {
  await renderPanel()
  const raw = {
    name: 'Command parameters', id: 'qa.panel.command-params', api: '1.0.0', main: 'code.js', editorType: ['figma'],
    parameters: [{name:'Defaults',key:'defaults'}],
    menu: [{name:'Nested',menu:[
      {name:'Resize',command:'resize',parameters:[{name:'Width',key:'width'},{name:'Locked',key:'locked',type:'boolean'}]},
      {name:'Default command',command:'default'},
      {name:'No prompt',command:'skip',parameters:[]},
    ]}],
  }
  const code = `
    figma.on('run', function(e) {
      const keys=Object.keys(e.parameters||{}).sort().join(',')
      figma.createRectangle().name=e.command+':'+keys+':'+String(e.parameters && e.parameters.locked)
      figma.closePlugin()
    })
  `
  async function choose(label: string) {
    await loadZip(pluginZip(raw,code))
    const choice=[...document.querySelectorAll('button')].find(button=>button.textContent===label)
    expect(choice).toBeTruthy()
    await act(async()=>{choice!.click()})
  }

  await choose('Resize')
  expect(document.querySelector('[data-testid="plugin-param-defaults"]')).toBeNull()
  const width=document.querySelector<HTMLInputElement>('[data-testid="plugin-param-width"]')!
  const locked=document.querySelector<HTMLInputElement>('[data-testid="plugin-param-locked"]')!
  expect(width.type).toBe('text')
  expect(locked.type).toBe('checkbox')
  await act(async()=>{locked.click()})
  const form=document.querySelector<HTMLFormElement>('[data-testid="plugin-parameters-form"]')!
  await act(async()=>{form.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}))})
  await act(async()=>{await vi.waitFor(()=>expect(Object.values(editor.state.doc.nodes).some(n=>n.name==='resize:locked,width:true')).toBe(true))})

  await choose('Default command')
  expect(document.querySelector('[data-testid="plugin-param-defaults"]')).not.toBeNull()
  expect(document.querySelector('[data-testid="plugin-param-width"]')).toBeNull()

  await choose('No prompt')
  expect(document.querySelector('[data-testid="plugin-parameters-form"]')).toBeNull()
  await act(async()=>{await vi.waitFor(()=>expect(Object.values(editor.state.doc.nodes).some(n=>n.name==='skip::undefined')).toBe(true))})
})

test('a parameter suggestion rejection is visible in the parameter form', async () => {
  await renderPanel()
  await loadZip(pluginZip({
    name: 'Suggestion failure', id: 'qa.panel.suggestion-failure', api: '1.0.0', main: 'code.js', editorType: ['figma'],
    parameters: [{ name: 'Label', key: 'label' }],
  }, `
    figma.parameters.on('input', function () {
      throw new Error('QA controlled suggestion failure')
    })
  `))
  const input = document.querySelector<HTMLInputElement>('[data-testid="plugin-param-label"]')!
  await act(async () => { input.focus() })
  await act(async () => {
    await vi.waitFor(() => {
      expect(document.querySelector('[data-testid="plugin-parameters-form"] [role="status"]')?.textContent)
        .toContain('QA controlled suggestion failure')
    }, { timeout: 20_000 })
  })
})

test('a one-shot plugin without closePlugin releases the panel, keeps its notification, and allows the next plugin', async () => {
  await renderPanel()
  await loadZip(pluginZip({
    name: 'OneShotNoClose', id: 'local.oneshot.noclose', api: '1.0.0', main: 'code.js', editorType: ['figma'],
  }, `
    const rect = figma.createRectangle()
    rect.name = 'FromPlugin'
    figma.notify('QA_NOTIFY_DONE')
  `))
  await act(async () => {
    await vi.waitFor(() => {
      expect(Object.values(editor.state.doc.nodes).some(node => node.name === 'FromPlugin')).toBe(true)
    }, { timeout: 20_000 })
  })
  await act(async () => {
    await vi.waitFor(() => {
      expect(document.querySelector('[role="status"]')?.textContent).toBe('QA_NOTIFY_DONE')
    }, { timeout: 20_000 })
  })
  await act(async () => {
    await vi.waitFor(() => {
      const sample = [...document.querySelectorAll('button')].find(button => button.textContent === 'Run sample plugin') as HTMLButtonElement | undefined
      const stop = [...document.querySelectorAll('button')].find(button => button.textContent === 'Stop plugin') as HTMLButtonElement | undefined
      expect(sample?.disabled).toBe(false)
      expect(stop?.disabled).toBe(true)
    }, { timeout: 20_000 })
  })
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)) })
  expect(document.querySelector('[role="status"]')?.textContent).toBe('QA_NOTIFY_DONE')
  await loadZip(pluginZip({
    name: 'Second plugin', id: 'local.second.after.oneshot', api: '1.0.0', main: 'code.js', editorType: ['figma'],
  }, `
    figma.createRectangle().name = 'SecondRun'
    figma.closePlugin('second done')
  `))
  await act(async () => {
    await vi.waitFor(() => {
      expect(Object.values(editor.state.doc.nodes).some(node => node.name === 'SecondRun')).toBe(true)
    }, { timeout: 20_000 })
  })
})

test('UI messages posted while a plugin is still starting are buffered and delivered after startup', async () => {
  interfacePreference.set({ locale: 'en' })
  const grant = '00000000-0000-4000-8000-000000000010'
  const manifest = JSON.stringify({
    name: 'Early UI', id: 'local.early.ui', api: '1.0.0', main: 'code.js', ui: 'ui.html', editorType: ['figma'],
  })
  let uiMessage: ((message: { pluginMessage: unknown }) => void) | null = null
  const opened: unknown[] = []
  const desktop = {
    plugins: {
      list: async () => ({ status: 'ok' as const, plugins: [{ grant, manifestText: manifest }] }),
      read: async () => ({
        status: 'ok' as const,
        files: {
          'code.js': `
            figma.showUI(__html__, { width: 320, height: 200 })
            figma.ui.onmessage = function (message) {
              figma.createRectangle().name = 'Early:' + message.name
              figma.closePlugin('QA early handled')
            }
          `,
          'ui.html': '<!doctype html><p>Early UI</p>',
        },
      }),
      openUi: async (request: unknown) => {
        opened.push(request)
        uiMessage?.({ pluginMessage: { name: 'hello' } })
        return { status: 'ok' as const }
      },
      closeUi: async () => ({ status: 'ok' as const }),
      postUi: async () => ({ status: 'ok' as const }),
      onUiMessage: (callback: (message: { pluginMessage: unknown }) => void) => {
        uiMessage = callback
        return () => { if (uiMessage === callback) uiMessage = null }
      },
      onUiClosed: () => () => {},
      onLaunch: () => () => {},
    },
  } as unknown as DesktopBridge
  await act(async () => {
    root.render(<PluginPanel editor={editor} desktop={desktop} launch={{ grant, token: 1 }} onClose={() => {}} />)
  })
  await act(async () => {
    await vi.waitFor(() => {
      expect(opened).toHaveLength(1)
      expect(Object.values(editor.state.doc.nodes).some(node => node.name === 'Early:hello')).toBe(true)
      expect(document.querySelector('[role="status"]')?.textContent).toBe('QA early handled')
    }, { timeout: 20_000 })
  })
})

test('#4932 files-only UI drops are buffered and create SVG nodes while items remain supported', async () => {
  interfacePreference.set({ locale: 'en' })
  const grant = '00000000-0000-4000-8000-000000004932'
  const manifest = JSON.stringify({
    name: 'Official drop', id: 'local.official.drop', api: '1.0.0', main: 'code.js', ui: 'ui.html', editorType: ['figma'],
  })
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24"><path d="M0 0h24v24z" fill="#3459d4"/></svg>'
  let uiDrop: ((message: { pluginDrop: PluginUiDrop }) => void) | null = null
  const desktop = {
    plugins: {
      list: async () => ({ status: 'ok' as const, plugins: [{ grant, manifestText: manifest }] }),
      read: async () => ({
        status: 'ok' as const,
        files: {
          'code.js': `
            figma.showUI(__html__)
            figma.on('drop', event => {
              if (event.files.length === 1) {
                const file = event.files[0]
                if (event.items.length || file.type !== 'image/svg+xml') throw new Error('wrong files event')
                file.getTextAsync().then(text => {
                  const icon = figma.createNodeFromSvg(text)
                  icon.name = 'PanelFile:' + file.name + ':' + event.dropMetadata.parentingStrategy
                  icon.x = event.absoluteX
                  icon.y = event.absoluteY
                })
                return false
              }
              if (event.items.length === 1) {
                const rect = figma.createRectangle()
                rect.name = 'PanelItem:' + event.items[0].data
                return false
              }
            })
          `,
          'ui.html': '<!doctype html><p>Official drop UI</p>',
        },
      }),
      openUi: async () => {
        uiDrop?.({
          pluginDrop: {
            clientX: 40,
            clientY: 56,
            files: [{ name: 'content.svg', type: 'image/svg+xml', base64: btoa(svg) }],
            dropMetadata: { parentingStrategy: 'page' },
          },
        })
        return { status: 'ok' as const }
      },
      closeUi: async () => ({ status: 'ok' as const }),
      postUi: async () => ({ status: 'ok' as const }),
      onUiMessage: () => () => {},
      onUiDrop: (callback: (message: { pluginDrop: PluginUiDrop }) => void) => {
        uiDrop = callback
        return () => { if (uiDrop === callback) uiDrop = null }
      },
      onUiClosed: () => () => {},
      onLaunch: () => () => {},
    },
  } as unknown as DesktopBridge
  await act(async () => {
    root.render(<PluginPanel editor={editor} desktop={desktop} launch={{ grant, token: 1 }} onClose={() => {}} />)
  })
  await act(async () => {
    await vi.waitFor(() => {
      expect(Object.values(editor.state.doc.nodes).some(node => node.name === 'PanelFile:content.svg:page')).toBe(true)
    }, { timeout: 20_000 })
  })
  const dropped = Object.values(editor.state.doc.nodes).find(node => node.name === 'PanelFile:content.svg:page')!
  expect(dropped.transform[4]).toBe(40)
  expect(dropped.transform[5]).toBe(56)

  await act(async () => {
    uiDrop?.({
      pluginDrop: {
        clientX: 0,
        clientY: 0,
        items: [{ type: 'text/plain', data: 'legacy' }],
        files: [{ name: 'ignored.svg', type: 'image/svg+xml', base64: btoa(svg) }],
        dropMetadata: { parentingStrategy: 'immediate' },
      },
    })
    await vi.waitFor(() => {
      expect(Object.values(editor.state.doc.nodes).some(node => node.name === 'PanelItem:legacy')).toBe(true)
    }, { timeout: 20_000 })
  })
  expect(Object.values(editor.state.doc.nodes).some(node => node.name === 'PanelFile:ignored.svg:immediate')).toBe(false)
})

test('closing the plugin UI during async startup stops the run and releases listeners and storage', async () => {
  interfacePreference.set({ locale: 'en' })
  const grant = '00000000-0000-4000-8000-000000000011'
  const manifest = JSON.stringify({
    name: 'Early close', id: 'local.early.close', api: '1.0.0', main: 'code.js', ui: 'ui.html', editorType: ['figma'],
  })
  let uiClosed: (() => void) | null = null
  let uiMessageUnsubscribed = false
  let storageEnded = false
  let storageRequested = false
  const desktop = {
    plugins: {
      list: async () => ({ status: 'ok' as const, plugins: [{ grant, manifestText: manifest }] }),
      read: async () => ({
        status: 'ok' as const,
        files: {
          'code.js': `
            ;(async function () {
              figma.showUI(__html__, { width: 320, height: 200 })
              await figma.clientStorage.getAsync('probe')
              figma.createRectangle().name = 'AfterUiClosed'
              figma.closePlugin('should not close')
            })()
          `,
          'ui.html': '<!doctype html><p>Early close</p>',
        },
      }),
      storage: {
        begin: async () => ({ status: 'ok' as const, token: 'storage-token' }),
        call: async () => {
          storageRequested = true
          uiClosed?.()
          return { status: 'ok' as const, value: null }
        },
        end: async () => { storageEnded = true; return { status: 'ok' as const } },
      },
      openUi: async () => ({ status: 'ok' as const }),
      closeUi: async () => ({ status: 'ok' as const }),
      postUi: async () => ({ status: 'ok' as const }),
      onUiMessage: () => () => { uiMessageUnsubscribed = true },
      onUiClosed: (callback: () => void) => {
        uiClosed = callback
        return () => { if (uiClosed === callback) uiClosed = null }
      },
      onLaunch: () => () => {},
    },
  } as unknown as DesktopBridge
  await act(async () => {
    root.render(<PluginPanel editor={editor} desktop={desktop} launch={{ grant, token: 1 }} onClose={() => {}} />)
  })
  await act(async () => {
    await vi.waitFor(() => {
      expect(storageRequested).toBe(true)
      expect(storageEnded).toBe(true)
      expect(uiMessageUnsubscribed).toBe(true)
      const sample = [...document.querySelectorAll('button')].find(button => button.textContent === 'Run sample plugin') as HTMLButtonElement | undefined
      const stop = [...document.querySelectorAll('button')].find(button => button.textContent === 'Stop plugin') as HTMLButtonElement | undefined
      expect(sample?.disabled).toBe(false)
      expect(stop?.disabled).toBe(true)
    }, { timeout: 20_000 })
  })
  expect(Object.values(editor.state.doc.nodes).some(node => node.name === 'AfterUiClosed')).toBe(false)
  expect(document.querySelector('[role="alert"]')?.textContent ?? '').toBe('')
})

test('#4879 loading a plugin folder refreshes the installed list and can run the installed plugin again', async () => {
  interfacePreference.set({ locale: 'en' })
  const grant = '00000000-0000-4000-8000-000000000487'
  const manifest = JSON.stringify({
    name: 'Folder Local', id: 'local.folder.4879', api: '1.0.0', main: 'code.js', editorType: ['figma'],
  })
  let installed = false
  let listCalls = 0
  const reads: unknown[] = []
  const desktop = {
    plugins: {
      list: async () => {
        listCalls += 1
        return { status: 'ok' as const, plugins: installed ? [{ grant, manifestText: manifest }] : [] }
      },
      pick: async () => {
        installed = true
        return { status: 'ok' as const, grant, manifestText: manifest, displayName: 'Folder Local' }
      },
      read: async (value: unknown) => {
        reads.push(value)
        return {
          status: 'ok' as const,
          files: { 'code.js': "figma.createRectangle().name = 'FolderRun'; figma.closePlugin('Folder run done')" },
        }
      },
      closeUi: async () => ({ status: 'ok' as const }),
      onUiMessage: () => () => {},
      onUiClosed: () => () => {},
      onLaunch: () => () => {},
    },
  } as unknown as DesktopBridge
  await act(async () => {
    root.render(<PluginPanel editor={editor} desktop={desktop} onClose={() => {}} />)
  })
  await act(async () => { await vi.waitFor(() => expect(listCalls).toBeGreaterThanOrEqual(1)) })
  const load = [...document.querySelectorAll('button')].find(button => button.textContent === 'Load plugin folder…')
  expect(load).toBeTruthy()
  await act(async () => { load!.click() })
  await act(async () => {
    await vi.waitFor(() => {
      expect(reads).toHaveLength(1)
      expect(Object.values(editor.state.doc.nodes).some(node => node.name === 'FolderRun')).toBe(true)
      expect(document.body.textContent).toContain('Folder Local')
      expect(document.querySelectorAll('.plugin-local-list li')).toHaveLength(1)
    }, { timeout: 20_000 })
  })
  expect(listCalls).toBeGreaterThanOrEqual(2)
  expect(reads[0]).toEqual({ grant, paths: ['code.js'] })
  await act(async () => {
    await vi.waitFor(() => {
      const run = [...document.querySelectorAll('button')].find(button => button.textContent === 'Run') as HTMLButtonElement | undefined
      expect(run?.disabled).toBe(false)
    }, { timeout: 20_000 })
  })
  const run = [...document.querySelectorAll('button')].find(button => button.textContent === 'Run')
  expect(run).toBeTruthy()
  await act(async () => { run!.click() })
  await act(async () => {
    await vi.waitFor(() => expect(reads).toHaveLength(2), { timeout: 20_000 })
  })
  expect(reads[1]).toEqual({ grant, paths: ['code.js'] })
})

test('#4879 folder install errors and success status use localized copy', async () => {
  interfacePreference.set({ locale: 'zh-CN' })
  const grant = '00000000-0000-4000-8000-000000000488'
  const manifest = JSON.stringify({
    name: '本地文件夹插件', id: 'local.folder.err', api: '1.0.0', main: 'code.js', editorType: ['figma'],
  })
  let shouldFail = true
  const desktop = {
    plugins: {
      list: async () => ({ status: 'ok' as const, plugins: [] }),
      pick: async () => shouldFail
        ? { status: 'error' as const, code: 'PLUGIN_INSTALL_INVALID', message: 'unsafe /private/secret detail' }
        : { status: 'ok' as const, grant, manifestText: manifest, displayName: '本地文件夹插件' },
      read: async () => ({ status: 'error' as const, code: 'PLUGIN_GRANT', message: '测试停止' }),
      closeUi: async () => ({ status: 'ok' as const }),
      onUiMessage: () => () => {},
      onUiClosed: () => () => {},
      onLaunch: () => () => {},
    },
  } as unknown as DesktopBridge
  await act(async () => {
    root.render(<PluginPanel editor={editor} desktop={desktop} onClose={() => {}} />)
  })
  const load = () => [...document.querySelectorAll('button')].find(button => button.textContent === '加载插件文件夹…')
  expect(load()).toBeTruthy()
  await act(async () => { load()!.click() })
  await act(async () => {
    await vi.waitFor(() => {
      expect(document.querySelector('[role="alert"]')?.textContent).toBe('所选文件夹不是有效的插件，未安装插件，已有插件保持不变。')
    })
  })
  expect(document.body.textContent).not.toContain('/private/secret')

  shouldFail = false
  await act(async () => { load()!.click() })
  await act(async () => {
    await vi.waitFor(() => {
      expect(document.body.textContent).toContain('已安装插件：本地文件夹插件')
    })
  })
})

test('the original Sketch tile command waits for explicit local selection confirmation', async () => {
  const { readFileSync } = await import('node:fs')
  const { initializeKernelModule } = await import('../kernel/module')
  const { node, paint } = await import('../model')
  const { encodeDocumentBinary } = await import('../kernel/binfmt')
  await initializeKernelModule(readFileSync(new URL('../../public/kernel/design_kernel_bg.wasm', import.meta.url)))
  const doc=blank('Original Sketch tile panel')
  const tile=node('rectangle',10,20,10,8); tile.name='Tile source'
  const target=node('ellipse',45,25,23,17); target.name='Target'; target.fills=[paint('#336699')]
  doc.nodes[tile.id]=tile;doc.nodes[target.id]=target;doc.pages[0].children=[tile.id,target.id]
  const { Editor: EditorClass }=await import('../engine')
  editor=new EditorClass(doc); editors.push(editor)
  editor.select([tile.id])
  const initial=encodeDocumentBinary(editor.authoredDocument)
  await renderPanel()
  const fixture = new URL('../../../../testing/fixtures/regression/plugin-compat-20261219/sketch/layers-as-tile-pattern/plugin.sketchplugin/Contents/', import.meta.url)
  const files=['Sketch/manifest.json','Sketch/fill-shape-with-layers.js','Sketch/fill-shapes-with-symbol.js','Resources/icon.png']
  const archive=zipSync(Object.fromEntries(files.map(file=>['plugin.sketchplugin/Contents/'+file,
    new Uint8Array(readFileSync(new URL(file,fixture)))])))
  await loadZip(archive)
  const getButton=(name:string)=>[...document.querySelectorAll('button')].find(b=>b.textContent===name)
  const apply='Run plugin action on the new selection'
  const begin = async () => {
    await act(async () => { getButton('Fill Shape with Selected Layers')!.click() })
    await vi.waitFor(async () => {
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)) })
      if (!getButton(apply)) throw new Error('Selection continuation unavailable: ' +
        (document.querySelector('[role=alert]')?.textContent ?? document.querySelector('[role=status]')?.textContent))
    }, { timeout: 15000 })
  }
  await begin()
  await act(async () => { root.render(<PluginPanel editor={editor} open={false} onClose={() => {}} />) })
  await renderPanel()
  expect(getButton(apply)).toBeUndefined()
  expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(initial)
  await loadZip(archive)
  await begin()
  await act(async()=>{getButton(apply)!.click()})
  expect(document.body.textContent).toContain('Select the target layers on the current page first.')
  expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(initial)
  await act(async()=>{editor.select([target.id])})
  expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(initial)
  await act(async()=>{getButton(apply)!.click()})
  await act(async()=>{await vi.waitFor(()=>{expect(editor.authoredDocument.nodes[target.id].mask).toBe(true)}, {timeout:15000})})
  expect(getButton(apply)).toBeUndefined()
  const parent=Object.values(editor.authoredDocument.nodes).find(n=>n.children[0]===target.id)
  expect(parent?.children).toHaveLength(10)
  await act(async()=>{editor.undo()})
  expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(initial)
})


test('an action-only Sketch selection listener starts, reports local selections, stops, and tears down on switch and close', async () => {
  const { readFileSync } = await import('node:fs')
  const { encodeDocumentBinary } = await import('../kernel/binfmt')
  const { node } = await import('../model')
  const doc = blank('Action-only selection listener panel')
  const a = node('rectangle', 0, 0, 20, 20)
  const b = node('ellipse', 30, 0, 20, 20)
  doc.nodes[a.id] = a
  doc.nodes[b.id] = b
  doc.pages[0].children = [a.id, b.id]
  const { Editor: EditorClass } = await import('../engine')
  editor = new EditorClass(doc)
  editors.push(editor)
  editor.select([a.id])
  const initial = encodeDocumentBinary(editor.authoredDocument)
  const version = editor.state.version
  const initialMessage = editor.state.message
  await renderPanel()
  const fixture = new URL('../../../../testing/fixtures/regression/plugin-compat-20261219/sketch/selection-changed/plugin.sketchplugin/Contents/Sketch/', import.meta.url)
  const archive = zipSync({
    'selection-changed.sketchplugin/Contents/Sketch/manifest.json': new Uint8Array(readFileSync(new URL('manifest.json', fixture))),
    'selection-changed.sketchplugin/Contents/Sketch/selection-changed.js': new Uint8Array(readFileSync(new URL('selection-changed.js', fixture))),
  })
  const start = () => document.querySelector<HTMLButtonElement>('[data-testid="plugin-sketch-selection-start"]')
  const stop = () => document.querySelector<HTMLButtonElement>('[data-testid="plugin-sketch-selection-stop"]')
  const listener = () => document.querySelector('[data-testid="plugin-sketch-selection-listener"]')
  const waitFor = (predicate: () => boolean) => vi.waitFor(async () => {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)) })
    if (!predicate()) throw new Error('Expected selection listener state was not reached: ' +
      (document.querySelector('[role=alert]')?.textContent ?? ''))
  }, { timeout: 15_000 })

  await loadZip(archive)
  await waitFor(() => Boolean(start()))
  expect(listener()).toBeNull()
  expect(editor.state.message).toBe(initialMessage)
  expect(editor.state.version).toBe(version)
  expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(initial)
  expect(editor.canUndo).toBe(false)

  await act(async () => { start()!.click() })
  expect(listener()).toBeTruthy()
  expect(editor.state.message).toBe(initialMessage)
  expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(initial)

  await act(async () => { editor.select([b.id]) })
  await waitFor(() => editor.state.message === '1 layer selected')
  await act(async () => { editor.select([a.id, b.id]) })
  await waitFor(() => editor.state.message === '2 layers selected')
  await act(async () => { editor.select([]) })
  await waitFor(() => editor.state.message === 'No layers selected')
  expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(initial)
  expect(editor.state.version).toBe(version)
  expect(editor.canUndo).toBe(false)

  await act(async () => { stop()!.click() })
  expect(listener()).toBeNull()
  const stoppedMessage = editor.state.message
  await act(async () => { editor.select([a.id]) })
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)) })
  expect(editor.state.message).toBe(stoppedMessage)

  await loadZip(archive)
  await waitFor(() => Boolean(start()))
  await act(async () => { start()!.click() })
  expect(listener()).toBeTruthy()
  const switched = blank('Switched selection listener document')
  const other = node('rectangle', 0, 0, 10, 10)
  switched.nodes[other.id] = other
  switched.pages[0].children = [other.id]
  await act(async () => { editor.load(switched) })
  expect(listener()).toBeNull()
  const switchedMessage = editor.state.message
  await act(async () => { editor.select([other.id]) })
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)) })
  expect(editor.state.message).toBe(switchedMessage)

  await loadZip(archive)
  await waitFor(() => Boolean(start()))
  await act(async () => { start()!.click() })
  expect(listener()).toBeTruthy()
  await act(async () => { root.render(<PluginPanel editor={editor} open={false} onClose={() => {}} />) })
  expect(listener()).toBeNull()
  const closedMessage = editor.state.message
  await act(async () => { editor.select([]) })
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)) })
  expect(editor.state.message).toBe(closedMessage)
})


test('a mixed Sketch selection listener keeps history, restores selections, and suppresses its own restore event', async () => {
  const { encodeDocumentBinary } = await import('../kernel/binfmt')
  const { node } = await import('../model')
  const doc = blank('Mixed selection listener history')
  const a = node('rectangle', 0, 0, 20, 20)
  const b = node('ellipse', 30, 0, 20, 20)
  const c = node('star', 60, 0, 20, 20)
  doc.nodes[a.id] = a
  doc.nodes[b.id] = b
  doc.nodes[c.id] = c
  doc.pages[0].children = [a.id, b.id, c.id]
  const { Editor: EditorClass } = await import('../engine')
  editor = new EditorClass(doc)
  editors.push(editor)
  editor.select([a.id])
  const initial = encodeDocumentBinary(editor.authoredDocument)
  await renderPanel()
  const archive = zipSync({
    'history.sketchplugin/Contents/Sketch/manifest.json': strToU8(JSON.stringify({
      name: 'History probe', identifier: 'qa.sketch.history.panel',
      commands: [
        { script: 'selection.js', handlers: { actions: { 'SelectionChanged.finish': 'selectionChanged' } } },
        { identifier: 'restorePreviousSelection', name: 'Restore Previous', script: 'restore.js', handler: 'restore' },
        { identifier: 'noop', name: 'Noop', script: 'noop.js', handler: 'noop' },
      ],
    })),
    'history.sketchplugin/Contents/Sketch/selection.js': strToU8(`
      const Settings = require('sketch/settings')
      exports.selectionChanged = function (context) {
        if (!Settings.sessionVariable('hasReselected')) {
          const selections = Settings.sessionVariable('selections') || []
          const old = context.actionContext.oldSelection
          if (old.length > 0) {
            const ids = []
            for (let i = 0; i < old.length; i++) ids.push(old[i].objectID())
            selections.push(ids)
            Settings.setSessionVariable('selections', selections)
          }
        } else {
          Settings.setSessionVariable('hasReselected', false)
        }
      }
    `),
    'history.sketchplugin/Contents/Sketch/restore.js': strToU8(`
      const sketch = require('sketch')
      const Settings = require('sketch/settings')
      exports.restore = function () {
        const document = sketch.getSelectedDocument()
        const selections = Settings.sessionVariable('selections') || []
        const previous = selections.pop()
        if (previous) {
          document.selectedLayers.clear()
          for (let i = 0; i < previous.length; i++) document.getLayerWithID(previous[i]).selected = true
        }
        Settings.setSessionVariable('selections', selections)
        Settings.setSessionVariable('hasReselected', true)
      }
    `),
    'history.sketchplugin/Contents/Sketch/noop.js': strToU8('exports.noop = function () {}'),
  })
  const waitFor = (predicate: () => boolean) => vi.waitFor(async () => {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)) })
    if (!predicate()) throw new Error('Expected selection history state was not reached')
  }, { timeout: 15_000 })
  const click = (selector: string) => {
    const button = document.querySelector<HTMLButtonElement>(selector)
    if (!button) throw new Error('Missing button ' + selector + ': ' + (document.querySelector('[role=alert]')?.textContent ?? ''))
    button.click()
  }
  await loadZip(archive)
  await waitFor(() => Boolean(document.querySelector('[data-testid="plugin-sketch-selection-start"]')))
  await act(async () => { click('[data-testid="plugin-sketch-selection-start"]') })
  expect(document.querySelector('[data-testid="plugin-sketch-selection-listener"]')).toBeTruthy()
  await act(async () => { editor.select([b.id]) })
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)) })
  await act(async () => { editor.select([c.id]) })
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)) })
  await act(async () => { click('[data-testid="plugin-sketch-selection-command-restorePreviousSelection"]') })
  await waitFor(() => editor.state.selection.length === 1 && editor.state.selection[0] === b.id)
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)) })
  await act(async () => { click('[data-testid="plugin-sketch-selection-command-restorePreviousSelection"]') })
  await waitFor(() => editor.state.selection.length === 1 && editor.state.selection[0] === a.id)
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)) })
  await act(async () => { click('[data-testid="plugin-sketch-selection-command-restorePreviousSelection"]') })
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)) })
  expect(editor.state.selection).toEqual([a.id])
  expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(initial)
  expect(editor.canUndo).toBe(false)
})
