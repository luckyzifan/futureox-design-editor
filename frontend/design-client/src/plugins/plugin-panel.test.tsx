// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import { act } from 'react'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { DesktopBridge } from '../desktop'
import type { Editor } from '../engine'
import { interfacePreference } from '../interface-preference'
import { resetFigmaDevMode, setFigmaDevMode } from '../figma-dev-mode'
import { acceptedDeclaredPlugins } from './catalog'
import { modalOwnsKeyboard } from '../modal-keyboard'
import { PluginPanel } from './PluginPanel'

const manifestText = JSON.stringify({
  name: 'Declared', id: 'local.declared', api: '1.0.0', main: 'code.js', ui: 'ui.html', editorType: ['figma'],
})
const grant = '00000000-0000-4000-8000-000000000001'
const editor = {} as Editor
let root: Root, mount: HTMLDivElement, dom: { window: Window & typeof globalThis }

beforeEach(async () => {
  dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://design.invalid/' })
  for (const name of ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Event', 'KeyboardEvent', 'MouseEvent']) {
    vi.stubGlobal(name, name === 'window' ? dom.window : dom.window[name as 'document'])
  }
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const { createRoot } = await import('react-dom/client')
  mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
})

afterEach(async () => {
  await act(async () => root.unmount())
  interfacePreference.reset()
  resetFigmaDevMode()
  vi.unstubAllGlobals()
  dom.window.close()
})

test('declared plugin records keep the manifest identity and drop paths', () => {
  const accepted = acceptedDeclaredPlugins([
    { grant, name: 'Evil', id: 'evil', displayName: 'Evil', manifestText, root: '/tmp/secret-root' },
    { grant: 'not-a-grant', manifestText },
    { grant: '00000000-0000-4000-8000-000000000002', manifestText: '{"name":"Bad","id":"bad","api":"1","main":"../code.js"}' },
  ])
  expect(accepted).toEqual([{
    grant, id: 'local.declared', name: 'Declared', displayName: 'Declared', manifestText,
    editorType: ['figma'], capabilities: [],
  }])
  const many = Array.from({ length: 70 }, (_, index) => ({
    grant: `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
    manifestText: JSON.stringify({ name: `N${index}`, id: `local.n${index}`, api: '1.0.0', main: 'code.js' }),
  }))
  expect(acceptedDeclaredPlugins(many.slice(0, 40))).toHaveLength(40)
  expect(acceptedDeclaredPlugins(many)).toHaveLength(64)
  expect(acceptedDeclaredPlugins(many).some(plugin => JSON.stringify(plugin).includes('root'))).toBe(false)
  const onlyDev = JSON.stringify({ ...JSON.parse(manifestText), editorType: ['dev'] })
  expect(acceptedDeclaredPlugins([{ grant, manifestText: onlyDev }])).toEqual([])
  expect(acceptedDeclaredPlugins([{ grant, manifestText: onlyDev }], 'dev')).toHaveLength(1)
  const figjam = JSON.stringify({ ...JSON.parse(manifestText), editorType: ['figjam'] })
  expect(acceptedDeclaredPlugins([{ grant, manifestText: figjam }])).toEqual([])
  expect(acceptedDeclaredPlugins([{ grant, manifestText: figjam }], ['figma', 'figjam'])).toHaveLength(1)
  expect(acceptedDeclaredPlugins([{ grant, manifestText: figjam }], ['figma', 'figjam', 'dev', 'slides', 'buzz'])).toHaveLength(1)
})

test('the modeless floating plugin manager lets canvas shortcuts work while owning keyboard focus inside itself (#5064)', async () => {
  const desktop = { plugins: { list: async () => ({ status: 'ok' as const, plugins: [] }) } } as unknown as DesktopBridge
  await act(async () => { root.render(<PluginPanel editor={editor} desktop={desktop} onClose={() => {}} />) })
  const panel = document.querySelector<HTMLElement>('.plugin-panel')
  expect(panel?.getAttribute('aria-modal')).toBe('false')
  expect(document.querySelector('[aria-modal="true"]')).toBeNull()
  expect(document.querySelector('[inert]')).toBeNull()
  expect(document.body.style.overflow).not.toBe('hidden')
  const canvas = document.createElement('div')
  document.body.append(canvas)
  try {
    expect(modalOwnsKeyboard(panel?.querySelector('button') ?? null)).toBe(true)
    expect(modalOwnsKeyboard(canvas)).toBe(false)
  } finally {
    canvas.remove()
  }
})

test('#5211 Close button closes the plugin manager after a plugin UI closes and restores focus, including on reopen', async () => {
  interfacePreference.set({ locale: 'en', uiMode: 'figma' })
  const opened: unknown[] = []
  let uiClosed: (() => void) | null = null
  const desktop = {
    plugins: {
      list: async () => ({ status: 'ok' as const, plugins: [{ grant, manifestText }] }),
      read: async () => ({
        status: 'ok' as const,
        files: {
          'code.js': "figma.showUI(__html__, { width: 300, height: 200 }); figma.notify('ready')",
          'ui.html': '<!doctype html><p>Bar Chart Sample</p>',
        },
      }),
      openUi: async (request: unknown) => { opened.push(request); return { status: 'ok' as const } },
      closeUi: async () => ({ status: 'ok' as const }),
      postUi: async () => ({ status: 'ok' as const }),
      onUiMessage: () => () => {},
      onUiClosed: (callback: () => void) => {
        uiClosed = callback
        return () => { if (uiClosed === callback) uiClosed = null }
      },
      onUiNotice: () => () => {},
      onLaunch: () => () => {},
    },
  } as unknown as DesktopBridge
  const { Editor: EditorClass } = await import('../engine')
  const { blank } = await import('../model')
  const current = new EditorClass(blank('Plugin panel close'))
  const trigger = document.createElement('button')
  trigger.textContent = 'Plugins opener'
  document.body.append(trigger)
  let closed = 0
  const onClose = () => { closed += 1 }
  try {
    await act(async () => {
      root.render(<PluginPanel editor={current} desktop={desktop} open onClose={onClose} returnFocus={trigger} />)
      for (let i = 0; i < 4; i++) await Promise.resolve()
    })
    const run = [...document.querySelectorAll('button')].find(button => button.textContent === 'Run')
    expect(run).toBeTruthy()
    await act(async () => {
      run!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      for (let i = 0; i < 8; i++) await Promise.resolve()
    })
    await vi.waitFor(() => expect(opened).toHaveLength(1))
    await vi.waitFor(() => expect(uiClosed).not.toBeNull())
    // The user closes the plugin's own window; the host syncs panel state.
    await act(async () => {
      uiClosed!()
      for (let i = 0; i < 8; i++) await Promise.resolve()
    })
    const close = document.querySelector<HTMLButtonElement>('.plugin-panel .dialog-close-btn')!
    expect(close).toBeTruthy()
    await act(async () => { close.click() })
    expect(closed).toBe(1)
    await act(async () => {
      root.render(<PluginPanel editor={current} desktop={desktop} open={false} onClose={onClose} returnFocus={trigger} />)
    })
    expect(document.querySelector('.plugin-panel')).toBeNull()
    expect(document.activeElement).toBe(trigger)

    // Reopening keeps the same permanent panel healthy; no close guard sticks.
    await act(async () => {
      root.render(<PluginPanel editor={current} desktop={desktop} open onClose={onClose} returnFocus={trigger} />)
    })
    const reopenedClose = document.querySelector<HTMLButtonElement>('.plugin-panel .dialog-close-btn')!
    await act(async () => { reopenedClose.click() })
    expect(closed).toBe(2)
  } finally {
    trigger.remove()
    current.dispose()
  }
})

test('#5211 closing the manager while a plugin UI runs keeps the UI window alive and preserves Escape and modeless backdrop', async () => {
  interfacePreference.set({ locale: 'en', uiMode: 'figma' })
  let closeUiCalls = 0
  let opened = 0
  const desktop = {
    plugins: {
      list: async () => ({ status: 'ok' as const, plugins: [{ grant, manifestText }] }),
      read: async () => ({
        status: 'ok' as const,
        files: {
          'code.js': "figma.showUI(__html__, { width: 300, height: 200 }); figma.notify('ready')",
          'ui.html': '<!doctype html><p>Running UI</p>',
        },
      }),
      openUi: async () => { opened += 1; return { status: 'ok' as const } },
      closeUi: async () => { closeUiCalls += 1; return { status: 'ok' as const } },
      postUi: async () => ({ status: 'ok' as const }),
      onUiMessage: () => () => {},
      onUiClosed: () => () => {},
      onUiNotice: () => () => {},
      onLaunch: () => () => {},
    },
  } as unknown as DesktopBridge
  const { Editor: EditorClass } = await import('../engine')
  const { blank } = await import('../model')
  const current = new EditorClass(blank('Plugin panel running'))
  const trigger = document.createElement('button')
  trigger.textContent = 'Plugins opener'
  document.body.append(trigger)
  let closed = 0
  const onClose = () => { closed += 1 }
  try {
    await act(async () => {
      root.render(<PluginPanel editor={current} desktop={desktop} open onClose={onClose} returnFocus={trigger} />)
      for (let i = 0; i < 4; i++) await Promise.resolve()
    })
    const run = [...document.querySelectorAll('button')].find(button => button.textContent === 'Run')
    expect(run).toBeTruthy()
    await act(async () => {
      run!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      for (let i = 0; i < 8; i++) await Promise.resolve()
    })
    await vi.waitFor(() => expect(opened).toBe(1))
    const closeUiBefore = closeUiCalls
    const backdrop = document.querySelector<HTMLElement>('.plugin-panel-backdrop')!
    expect(backdrop.classList.contains('is-modal')).toBe(false)
    const close = document.querySelector<HTMLButtonElement>('.plugin-panel .dialog-close-btn')!
    await act(async () => { close.click() })
    expect(closed).toBe(1)
    expect(closeUiCalls).toBe(closeUiBefore)
    await act(async () => {
      root.render(<PluginPanel editor={current} desktop={desktop} open={false} onClose={onClose} returnFocus={trigger} />)
    })
    expect(document.querySelector('.plugin-panel')).toBeNull()
    expect(closeUiCalls).toBe(closeUiBefore)
    expect(document.activeElement).toBe(trigger)

    await act(async () => {
      root.render(<PluginPanel editor={current} desktop={desktop} open onClose={onClose} returnFocus={trigger} />)
      for (let i = 0; i < 4; i++) await Promise.resolve()
    })
    const panel = document.querySelector<HTMLElement>('.plugin-panel')!
    await act(async () => {
      panel.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    expect(closed).toBe(2)
    expect(closeUiCalls).toBe(closeUiBefore)
  } finally {
    trigger.remove()
    current.dispose()
  }
})

test('the live Dev toggle changes the plugin catalog and launches its inspection context', async () => {
  interfacePreference.set({ locale: 'en', uiMode: 'figma' })
  const dev = JSON.stringify({ ...JSON.parse(manifestText), name: 'Only Dev', editorType: ['dev'], capabilities: ['inspect'] })
  const opened: unknown[] = []
  const desktop = {
    plugins: {
      list: async () => ({ status: 'ok' as const, plugins: [{ grant, manifestText: dev }] }),
      read: async () => ({ status: 'ok' as const, files: { 'code.js': 'figma.showUI(figma.editorType + ":" + figma.mode)', 'ui.html': '' } }),
      closeUi: async () => ({ status: 'ok' as const }),
      openUi: async (request: unknown) => { opened.push(request); return { status: 'ok' as const } },
      onUiMessage: () => () => {},
      onUiClosed: () => () => {},
    },
  } as unknown as DesktopBridge
  const { Editor: EditorClass } = await import('../engine')
  const { blank } = await import('../model')
  const current = new EditorClass(blank('Dev plugin panel'))
  try {
    await act(async () => { root.render(<PluginPanel editor={current} desktop={desktop} onClose={() => {}} />) })
    expect(document.body.textContent).not.toContain('Only Dev')
    await act(async () => { setFigmaDevMode(true) })
    expect(document.body.textContent).toContain('Only Dev')
    const run = [...document.querySelectorAll('button')].find(button => button.textContent === 'Run')
    await act(async () => {
      run!.click()
      await vi.waitFor(() => expect(opened[0]).toMatchObject({ html: 'dev:inspect' }))
    })
    await act(async () => { setFigmaDevMode(false) })
    expect(document.body.textContent).not.toContain('Only Dev')
  } finally { current.dispose() }
})

test('a FigJam-only declaration stays enabled and explains the missing editor on launch', async () => {
  interfacePreference.set({ locale: 'en' })
  const board = JSON.stringify({ ...JSON.parse(manifestText), name: 'Board', editorType: ['figjam'] })
  const desktop = {
    plugins: {
      list: async () => ({ status: 'ok' as const, plugins: [{ grant, manifestText: board }] }),
      read: async () => ({ status: 'ok' as const, files: { 'code.js': 'figma.closePlugin()', 'ui.html': '' } }),
      closeUi: async () => ({ status: 'ok' as const }),
      openUi: async () => ({ status: 'ok' as const }),
      onUiMessage: () => () => {},
      onUiClosed: () => () => {},
    },
  } as unknown as DesktopBridge
  await act(async () => { root.render(<PluginPanel editor={editor} desktop={desktop} launch={{ grant, token: 2 }} onClose={() => {}} />) })
  await vi.waitFor(() => expect(document.querySelector('[role="alert"]')?.textContent).toContain('figjam'))
  expect(document.body.textContent).not.toContain('That local plugin is unavailable in this editor mode.')
  expect(document.querySelector('.plugin-local-list')).toBeNull()
})

test('plugin host lists startup plugins and runs only the declared files', async () => {
  interfacePreference.set({ locale: 'en' })
  const calls: unknown[] = []
  const desktop = {
    plugins: {
      list: async () => ({ status: 'ok' as const, plugins: [
        { grant, name: 'Evil', id: 'evil', displayName: 'Evil', manifestText, root: '/tmp/secret-root' },
        { grant: '00000000-0000-4000-8000-000000000002', manifestText: '{"name":"Bad","id":"bad","api":"1","main":"../code.js"}' },
      ] }),
      read: async (value: unknown) => { calls.push(value); return { status: 'error' as const, code: 'PLUGIN_GRANT', message: 'stopped in test' } },
      closeUi: async () => ({ status: 'ok' as const }),
      pick: async () => ({ status: 'cancelled' as const }),
      openUi: async () => ({ status: 'ok' as const }),
      postUi: async () => ({ status: 'ok' as const }),
      onUiMessage: () => () => {},
      onUiClosed: () => () => {},
      onLaunch: () => () => {},
    },
  } as unknown as DesktopBridge
  await act(async () => {
    root.render(<PluginPanel editor={editor} desktop={desktop} onClose={() => {}} />)
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()
  })
  expect(document.body.textContent).toContain('Declared')
  expect(document.body.textContent).toContain('Local plugins')
  expect(document.body.textContent).not.toContain('Evil')
  expect(document.body.textContent).not.toContain('Bad')
  expect(document.body.textContent).not.toContain('/tmp/secret-root')
  const run = [...document.querySelectorAll('button')].find(button => button.textContent === 'Run')
  expect(run).toBeTruthy()
  await act(async () => {
    run!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await Promise.resolve()
    await Promise.resolve()
  })
  expect(calls).toEqual([{ grant, paths: ['code.js', 'ui.html'] }])
  expect(document.body.textContent).toContain('stopped in test')
})

test('a startup menu launch runs that declared plugin', async () => {
  interfacePreference.set({ locale: 'zh-CN' })
  const calls: unknown[] = []
  const desktop = {
    plugins: {
      list: async () => ({ status: 'ok' as const, plugins: [{ grant, manifestText }] }),
      read: async (value: unknown) => { calls.push(value); return { status: 'error' as const, code: 'PLUGIN_GRANT', message: '测试停止' } },
      closeUi: async () => ({ status: 'ok' as const }),
      onUiMessage: () => () => {},
      onUiClosed: () => () => {},
      onLaunch: () => () => {},
    },
  } as unknown as DesktopBridge
  await act(async () => {
    root.render(<PluginPanel editor={editor} desktop={desktop} launch={{ grant, token: 1 }} onClose={() => {}} />)
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()
  })
  expect(document.body.textContent).toContain('本机插件')
  expect(calls).toEqual([{ grant, paths: ['code.js', 'ui.html'] }])
  expect(document.body.textContent).toContain('测试停止')
})

test('an empty catalog tells the desktop user to reopen the panel after adding a plugin', async () => {
  interfacePreference.set({ locale: 'en' })
  const desktop = {
    plugins: {
      list: async () => ({ status: 'ok' as const, plugins: [] }),
      closeUi: async () => ({ status: 'ok' as const }),
      onUiMessage: () => () => {},
      onUiClosed: () => () => {},
      onLaunch: () => () => {},
    },
  } as unknown as DesktopBridge
  await act(async () => {
    root.render(<PluginPanel editor={editor} desktop={desktop} onClose={() => {}} />)
    await Promise.resolve()
    await Promise.resolve()
  })
  expect(document.body.textContent).toContain('No local plugins found. Add a plugin folder and reopen this panel.')
  expect([...document.querySelectorAll('button')].some(button => button.textContent === 'Run')).toBe(false)
})

test('a plugin UI crosses the desktop bridge with only the contracted keys', async () => {
  // #202: the panel used to forward the full UI state, and the host's exact
  // record validation rejected the extra `visible` key, so no plugin window
  // ever opened. Visibility is decided client-side before the call.
  interfacePreference.set({ locale: 'en' })
  const opened: unknown[] = []
  const uiHtml = '<!doctype html><p>QA UI</p>'
  const code = "figma.showUI(__html__, { width: 320, height: 200, title: 'QA UI' }); figma.notify('QA ready')"
  const manifest = JSON.stringify({
    ...JSON.parse(manifestText),
    networkAccess: { allowedDomains: ['https://cdn.example.test'], devAllowedDomains: ['http://localhost:3000'] },
  })
  const desktop = {
    plugins: {
      list: async () => ({ status: 'ok' as const, plugins: [{ grant, manifestText: manifest }] }),
      read: async () => ({ status: 'ok' as const, files: { 'code.js': code, 'ui.html': uiHtml } }),
      openUi: async (request: unknown) => { opened.push(request); return { status: 'ok' as const } },
      closeUi: async () => ({ status: 'ok' as const }),
      postUi: async () => ({ status: 'ok' as const }),
      onUiMessage: () => () => {},
      onUiClosed: () => () => {},
      onLaunch: () => () => {},
    },
  } as unknown as DesktopBridge
  const { Editor: EditorClass } = await import('../engine')
  const { blank } = await import('../model')
  const current = new EditorClass(blank('Plugin panel'))
  try {
    await act(async () => {
      root.render(<PluginPanel editor={current} desktop={desktop} onClose={() => {}} />)
      await Promise.resolve()
      await Promise.resolve()
      await Promise.resolve()
    })
    const run = [...document.querySelectorAll('button')].find(button => button.textContent === 'Run')
    expect(run).toBeTruthy()
    await act(async () => {
      run!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      await vi.waitFor(() => { if (opened.length === 0) throw new Error('openUi was not called') })
    })
    expect(opened).toEqual([{ html: uiHtml, width: 320, height: 200, title: 'QA UI', grant, pluginId: 'local.declared' }])
    expect((opened[0] as Record<string, unknown>).allowedDomains).toBeUndefined()
  } finally {
    current.dispose()
  }
})

test('a desktop folder loads named UI files before running the selected command', async () => {
  interfacePreference.set({ locale: 'en' })
  const manifest = JSON.stringify({
    ...JSON.parse(manifestText), ui: { import: 'import.html', export: 'export.html' },
    menu: [{ name: 'Import variables', command: 'import' }, { name: 'Export variables', command: 'export' }],
  })
  const files: Record<string, string> = {
    'code.js': 'figma.showUI(__uiFiles__[figma.command])',
    'import.html': '<p>Import</p>',
    'export.html': '<p>Export</p>',
  }
  const opened: unknown[] = []
  const reads: string[][] = []
  const desktop = {
    plugins: {
      list: async () => ({ status: 'ok' as const, plugins: [{ grant, manifestText: manifest }] }),
      read: async ({ paths }: { paths: string[] }) => {
        reads.push(paths)
        return { status: 'ok' as const, files: Object.fromEntries(paths.map(path => [path, files[path]])) }
      },
      openUi: async (request: unknown) => { opened.push(request); return { status: 'ok' as const } },
      closeUi: async () => ({ status: 'ok' as const }),
      onUiMessage: () => () => {},
      onUiClosed: () => () => {},
    },
  } as unknown as DesktopBridge
  const { Editor: EditorClass } = await import('../engine')
  const { blank } = await import('../model')
  const current = new EditorClass(blank('Named panels'))
  const button = (label: string) => [...document.querySelectorAll('button')].find(element => element.textContent === label)
  try {
    await act(async () => { root.render(<PluginPanel editor={current} desktop={desktop} onClose={() => {}} />) })
    await act(async () => { button('Run')!.click() })
    expect(reads).toEqual([['code.js', 'import.html'], ['export.html']])
    expect(opened).toEqual([])
    await act(async () => {
      button('Export variables')!.click()
      await vi.waitFor(() => expect(opened).toHaveLength(1))
    })
    expect(opened[0]).toMatchObject({ html: '<p>Export</p>' })
  } finally {
    current.dispose()
  }
})

test('mounted plugin documentchange reports local authored nodes and their changed properties', async () => {
  interfacePreference.set({ locale: 'en' })
  const code = `
    figma.on('documentchange', function (event) {
      const changes = event.documentChanges.map(function (change) {
        return change.type + ':' + change.origin + ':' + (change.node.removed ? 'removed' : change.node.name) +
          (change.properties ? ':' + change.properties.join(',') : '')
      })
      figma.notify(changes.join('|'))
    })
  `
  const desktop = {
    plugins: {
      list: async () => ({ status: 'ok' as const, plugins: [{ grant, manifestText }] }),
      read: async () => ({ status: 'ok' as const, files: { 'code.js': code, 'ui.html': '' } }),
      closeUi: async () => ({ status: 'ok' as const }),
      onUiMessage: () => () => {},
      onUiClosed: () => () => {},
    },
  } as unknown as DesktopBridge
  const { Editor: EditorClass } = await import('../engine')
  const { blank, node } = await import('../model')
  const current = new EditorClass(blank('Document changes'))
  const status = () => document.querySelector('[role="status"]')?.textContent
  try {
    await act(async () => { root.render(<PluginPanel editor={current} desktop={desktop} onClose={() => {}} />) })
    const run = [...document.querySelectorAll('button')].find(button => button.textContent === 'Run')
    await act(async () => { run!.click() })
    await vi.waitFor(() => expect(status()).toBe('Declared'))
    const frame = node('frame', 0, 0, 80, 80)
    const child = node('rectangle', 5, 8, 10, 10)
    frame.name = 'Initial'
    frame.children = [child.id]
    await act(async () => {
      current.change('Create a subtree', doc => {
        doc.nodes[frame.id] = frame
        doc.nodes[child.id] = child
        doc.pages[0].children.push(frame.id)
      })
    })
    expect(status()).toBe('CREATE:LOCAL:Initial')
    await act(async () => { current.change('Rename', doc => { doc.nodes[frame.id].name = 'Renamed' }) })
    expect(status()).toBe('PROPERTY_CHANGE:LOCAL:Renamed:name')
    await act(async () => {
      current.change('Delete subtree', doc => {
        delete doc.nodes[child.id]
        delete doc.nodes[frame.id]
        doc.pages[0].children = []
      })
    })
    expect(status()).toBe('DELETE:LOCAL:removed')
  } finally { current.dispose() }
})

test('a plugin that finishes itself with closePlugin restores the panel load entries', async () => {
  // #207: after the guest called closePlugin the panel kept running=true, so
  // every load entry stayed disabled until the user pressed Stop plugin.
  interfacePreference.set({ locale: 'en' })
  const code = "figma.clientStorage.setAsync('done', true).then(() => { figma.createRectangle().name = 'QA closed cleanly'; figma.closePlugin('QA done') })"
  const storageCalls: unknown[] = []
  const token = 'storage-lease'
  const desktop = {
    plugins: {
      list: async () => ({ status: 'ok' as const, plugins: [{ grant, name: 'QA', id: 'qa', displayName: 'QA', manifestText, root: '/tmp/qa' }] }),
      read: async () => ({ status: 'ok' as const, files: { 'code.js': code, 'ui.html': '<!doctype html><p></p>' } }),
      storage: {
        begin: async (request: unknown) => { storageCalls.push(request); return { status: 'ok' as const, token } },
        call: async (request: unknown) => { storageCalls.push(request); return { status: 'ok' as const, value: null } },
        end: async (request: unknown) => { storageCalls.push(request); return { status: 'ok' as const } },
      },
      openUi: async () => ({ status: 'ok' as const }),
      closeUi: async () => ({ status: 'ok' as const }),
      postUi: async () => ({ status: 'ok' as const }),
      onUiMessage: () => () => {},
      onUiClosed: () => () => {},
      onLaunch: () => () => {},
    },
  } as unknown as DesktopBridge
  const { Editor: EditorClass } = await import('../engine')
  const { blank } = await import('../model')
  const current = new EditorClass(blank('Plugin panel'))
  try {
    await act(async () => {
      root.render(<PluginPanel editor={current} desktop={desktop} onClose={() => {}} />)
      await Promise.resolve()
      await Promise.resolve()
      await Promise.resolve()
    })
    const run = [...document.querySelectorAll('button')].find(button => button.textContent === 'Run')
    expect(run).toBeTruthy()
    await act(async () => {
      run!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      await vi.waitFor(() => {
        expect(Object.values(current.state.doc.nodes).some(node => node.name === 'QA closed cleanly')).toBe(true)
        expect(storageCalls).toHaveLength(3)
      })
    })
    expect(Object.values(current.state.doc.nodes).some(node => node.name === 'QA closed cleanly')).toBe(true)
    expect(document.querySelector('[role="alert"]')?.textContent ?? '').toBe('')
    const stop = [...document.querySelectorAll('button')].find(button => button.textContent === 'Stop plugin')
    expect(stop).toBeUndefined()
    expect(document.querySelector('.plugin-panel')?.getAttribute('data-running')).toBe('false')
    await act(async () => { document.querySelector<HTMLButtonElement>('[data-testid="plugin-dev-tools-toggle"]')?.click() })
    const sample = [...document.querySelectorAll('button')].find(button => button.textContent === 'Run sample plugin') as HTMLButtonElement
    expect(sample?.disabled).toBe(false)
    expect(document.body.textContent).toContain('QA done')
    expect(storageCalls).toEqual([
      { source: { folderGrant: grant } },
      { token, operation: { kind: 'set', key: '0064006f006e0065', value: { kind: 'json', json: 'true' } } },
      { token },
    ])
  } finally {
    current.dispose()
  }
})

test('#2679 headless showUI({ visible: false }) opens a hidden sandbox window and desktop fetch proxies via host grant', async () => {
  interfacePreference.set({ locale: 'en' })
  const opened: unknown[] = []
  const fetched: unknown[] = []
  const uiHtml = '<!doctype html><p>Headless worker</p>'
  const code = `
    ;(async function () {
      figma.showUI(__html__, { visible: false, width: 200, height: 150, title: 'Hidden' })
      const res = await fetch('https://api.example.test/ping')
      const data = await res.json()
      figma.notify('fetched:' + data.ok)
    })()
  `
  const manifest = JSON.stringify({
    ...JSON.parse(manifestText),
    networkAccess: { allowedDomains: ['https://api.example.test'] },
  })
  const desktop = {
    plugins: {
      list: async () => ({ status: 'ok' as const, plugins: [{ grant, manifestText: manifest }] }),
      read: async () => ({ status: 'ok' as const, files: { 'code.js': code, 'ui.html': uiHtml } }),
      fetch: async (req: unknown) => {
        fetched.push(req)
        return {
          status: 'ok' as const,
          response: {
            status: 200,
            headers: { 'content-type': 'application/json' },
            url: 'https://api.example.test/ping',
            base64: btoa('{"ok":"yes"}'),
          },
        }
      },
      openUi: async (request: unknown) => { opened.push(request); return { status: 'ok' as const } },
      closeUi: async () => ({ status: 'ok' as const }),
      postUi: async () => ({ status: 'ok' as const }),
      onUiMessage: () => () => {},
      onUiClosed: () => () => {},
      onLaunch: () => () => {},
    },
  } as unknown as DesktopBridge
  const { Editor: EditorClass } = await import('../engine')
  const { blank } = await import('../model')
  const current = new EditorClass(blank('Headless plugin'))
  try {
    await act(async () => {
      root.render(<PluginPanel editor={current} desktop={desktop} onClose={() => {}} />)
      await Promise.resolve()
      await Promise.resolve()
    })
    const run = [...document.querySelectorAll('button')].find(button => button.textContent === 'Run')
    await act(async () => {
      run!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      await vi.waitFor(() => {
        if (opened.length === 0 || fetched.length === 0) throw new Error('waiting')
        expect(current.state.message).toBe('fetched:yes')
      })
    })
    expect(opened).toEqual([{ html: uiHtml, width: 200, height: 150, title: 'Hidden', visible: false, grant, pluginId: 'local.declared' }])
    expect(fetched).toEqual([{ grant, url: 'https://api.example.test/ping', method: 'GET', headers: {}, body: null }])
  } finally {
    current.dispose()
  }
})

test('PluginPanel loads Sketch bundle resources and forwards synchronous process execution through the desktop grant', async () => {
  interfacePreference.set({ locale: 'en', uiMode: 'sketch' })
  const sketchGrant = '33333333-3333-4333-8333-333333333333'
  const sketchManifest = JSON.stringify({
    name: 'Resource Panel Sketch Plugin',
    identifier: 'com.example.panel.resource',
    commands: [{ name: 'Run Resource', identifier: 'run', script: 'script.js', handler: 'onRun' }],
  })
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR4nGMAAQAABQABDQottAAAAABJRU5ErkJggg=='
  const resourceCalls: unknown[] = []
  const execCalls: unknown[] = []
  const desktop = {
    plugins: {
      list: async () => ({ status: 'ok' as const, plugins: [{
        grant: sketchGrant,
        id: 'com.example.panel.resource',
        name: 'Resource Panel Sketch Plugin',
        displayName: 'Resource Panel Sketch Plugin',
        manifestText: sketchManifest,
        manifestPath: 'Contents/Sketch/manifest.json',
        sketchFiles: ['script.js'],
        sketchResources: ['art/mark.png', 'tool/run.js'],
      }] }),
      read: async () => ({
        status: 'ok' as const,
        files: {
          'script.js': `
            const sketch = require('sketch')
            const { execSync } = require('@skpm/child_process')
            module.exports = function onRun(context) {
              const image = context.plugin.urlForResourceNamed('art/mark.png')
              const tool = context.plugin.urlForResourceNamed('tool/run.js').path()
              const output = execSync(tool, { encoding: 'utf8' })
              const page = sketch.getSelectedDocument().selectedPage
              new sketch.Group({ parent: page, name: 'PanelResource', layers: [
                { type: 'Image', name: 'Mark', frame: { x: 0, y: 0, width: 10, height: 10 }, image },
              ] })
              figma.closePlugin('done:' + output)
            }`,
        },
      }),
      readResources: async ({ grant, paths }: { grant: string; paths: string[] }) => {
        resourceCalls.push({ grant, paths })
        return { status: 'ok' as const, files: {
          'art/mark.png': png,
          'tool/run.js': btoa('#!/usr/bin/env node'),
        } }
      },
      execSync: (request: unknown) => {
        execCalls.push(request)
        return { status: 'ok' as const, result: { status: 0, stdout: 'tool-out', stderr: '' } }
      },
      openUi: async () => ({ status: 'ok' as const }),
      closeUi: async () => ({ status: 'ok' as const }),
      postUi: async () => ({ status: 'ok' as const }),
      onUiMessage: () => () => {},
      onUiClosed: () => () => {},
      onLaunch: () => () => {},
      onChanged: () => () => {},
    },
  } as unknown as DesktopBridge
  const { Editor: EditorClass } = await import('../engine')
  const { blank } = await import('../model')
  const current = new EditorClass(blank('Sketch panel resources'))
  try {
    await act(async () => {
      root.render(<PluginPanel editor={current} desktop={desktop} launch={{ grant: sketchGrant, token: 1 }} onClose={() => {}} />)
    })
    await vi.waitFor(() => {
      const image = Object.values(current.state.doc.nodes).find(node => node.name === 'Mark')
      expect(image?.fills?.some(fill => fill.kind === 'image' && String(fill.image).startsWith('data:image/png;base64,'))).toBe(true)
    })
    expect(Object.values(current.state.doc.nodes).some(node => node.name === 'PanelResource')).toBe(true)
    expect(resourceCalls).toEqual([{ grant: sketchGrant, paths: ['art/mark.png', 'tool/run.js'] }])
    expect(execCalls).toEqual([{ grant: sketchGrant, file: 'Contents/Resources/tool/run.js', args: [], encoding: 'utf8' }])
    await vi.waitFor(() => expect(document.body.textContent).toContain('done:tool-out'))
  } finally { current.dispose() }
})

test('PluginPanel lists native CLI plugins and runs them through the desktop host bridge', async () => {
  interfacePreference.set({ locale: 'en' })
  const nativeGrant = '44444444-4444-4444-8444-444444444444'
  const nativeManifest = JSON.stringify({
    schema: 'futureox.native-plugin@1',
    id: 'com.example.native.echo',
    name: 'Native Echo',
    version: '1.0.0',
    executables: { 'darwin-arm64': 'bin/echo' },
    permissions: ['notify'],
  })
  const calls: unknown[] = []
  const desktop = {
    plugins: {
      list: async () => ({ status: 'ok' as const, plugins: [{
        grant: nativeGrant,
        id: 'com.example.native.echo',
        name: 'Native Echo',
        displayName: 'Native Echo',
        manifestText: nativeManifest,
        manifestPath: 'manifest.json',
        native: true,
        nativePlatforms: ['darwin-arm64'],
      }] }),
      runNative: async (request: unknown) => {
        calls.push(request)
        return { status: 'ok' as const, messages: [{ type: 'notify' as const, text: 'native done' }], result: { ok: true } }
      },
      openUi: async () => ({ status: 'ok' as const }),
      closeUi: async () => ({ status: 'ok' as const }),
      postUi: async () => ({ status: 'ok' as const }),
      onUiMessage: () => () => {},
      onUiClosed: () => () => {},
      onLaunch: () => () => {},
      onChanged: () => () => {},
    },
  } as unknown as DesktopBridge
  const { Editor: EditorClass } = await import('../engine')
  const { blank } = await import('../model')
  const current = new EditorClass(blank('Native plugin panel'))
  try {
    await act(async () => {
      root.render(<PluginPanel editor={current} desktop={desktop} launch={{ grant: nativeGrant, token: 1 }} onClose={() => {}} />)
    })
    await vi.waitFor(() => expect(calls).toEqual([{ grant: nativeGrant, input: {} }]))
    await vi.waitFor(() => expect(document.body.textContent).toContain('native done'))
    expect(document.body.textContent).toContain('Native Echo')
  } finally { current.dispose() }
})

test('PluginPanel mediates native host RPC requests for document writes and sandboxed UI', async () => {
  interfacePreference.set({ locale: 'en' })
  const nativeGrant = '55555555-5555-4555-8555-555555555555'
  const nativeToken = '66666666-6666-4666-8666-666666666666'
  const nativeManifest = JSON.stringify({
    schema: 'futureox.native-plugin@1',
    id: 'com.example.native.rpc',
    name: 'Native RPC',
    version: '1.0.0',
    protocol: 2,
    executables: { 'darwin-arm64': 'bin/native' },
    permissions: ['notify', 'document.write', 'ui'],
  })
  let requestCallback: ((request: unknown) => void) | null = null
  let uiMessageCallback: ((message: { pluginMessage: unknown }) => void) | null = null
  const hostEvents: unknown[] = []
  const responses: unknown[] = []
  const uiCalls: unknown[] = []
  const { node } = await import('../model')
  const { Editor: EditorClass } = await import('../engine')
  const { blank } = await import('../model')
  const doc = blank('Native RPC panel')
  const target = node('rectangle', 0, 0, 10, 10)
  doc.nodes[target.id] = target
  doc.pages[0].children.push(target.id)
  const current = new EditorClass(doc)
  let resolveSecond: ((value: unknown) => void) | null = null
  const desktop = {
    plugins: {
      list: async () => ({ status: 'ok' as const, plugins: [{
        grant: nativeGrant,
        id: 'com.example.native.rpc',
        name: 'Native RPC',
        displayName: 'Native RPC',
        manifestText: nativeManifest,
        manifestPath: 'manifest.json',
        native: true,
        nativePlatforms: ['darwin-arm64'],
      }] }),
      openUi: async (request: unknown) => { uiCalls.push(request); return { status: 'ok' as const } },
      closeUi: async () => ({ status: 'ok' as const }),
      postUi: async () => ({ status: 'ok' as const }),
      onUiMessage: (callback: (message: { pluginMessage: unknown }) => void) => {
        uiMessageCallback = callback
        return () => { uiMessageCallback = null }
      },
      sendNativeHostEvent: async (request: unknown) => { hostEvents.push(request); return { status: 'ok' as const } },
      onUiClosed: () => () => {},
      onNativeHostRequest: (callback: (request: unknown) => void) => {
        requestCallback = callback
        return () => { requestCallback = null }
      },
      respondNativeHostRequest: async (response: { token: string; id: string; ok: boolean; result?: unknown; error?: string }) => {
        responses.push(response)
        if (!response.ok) throw new Error(response.error || 'host request failed')
        if (response.id === '1') {
          uiMessageCallback?.({ pluginMessage: { hello: 'ui' } })
          requestCallback?.({
            token: nativeToken, id: '2', method: 'document.write',
            params: { operations: [{ type: 'update', id: target.id, changes: { name: 'Native Renamed' } }] },
          })
        } else if (response.id === '2') {
          resolveSecond?.({ status: 'ok' as const, messages: [{ type: 'notify' as const, text: 'native rpc done' }], result: { ok: true } })
        }
        return { status: 'ok' as const }
      },
      runNative: async () => new Promise(resolve => {
        resolveSecond = resolve
        requestCallback?.({
          token: nativeToken, id: '1', method: 'ui.open',
          params: { html: '<p>native ui</p>', width: 300, height: 180, title: 'Native UI' },
        })
      }),
    },
  } as unknown as DesktopBridge
  try {
    await act(async () => {
      root.render(<PluginPanel editor={current} desktop={desktop} launch={{ grant: nativeGrant, token: 1 }} onClose={() => {}} />)
    })
    await vi.waitFor(() => expect(current.authoredDocument.nodes[target.id].name).toBe('Native Renamed'))
    expect(responses).toEqual([
      { token: nativeToken, id: '1', ok: true, result: { opened: true } },
      { token: nativeToken, id: '2', ok: true, result: { applied: 1, createdIds: [], revision: current.state.version } },
    ])
    expect(uiCalls).toEqual([{ html: '<p>native ui</p>', width: 300, height: 180, title: 'Native UI', grant: nativeGrant, pluginId: 'com.example.native.rpc' }])
    await vi.waitFor(() => expect(hostEvents).toEqual([{ token: nativeToken, event: 'ui.message', payload: { hello: 'ui' } }]))
    await vi.waitFor(() => expect(document.body.textContent).toContain('native rpc done'))
  } finally { current.dispose() }
})

test('#2679 permanently mounted PluginPanel refreshes stale catalog on reopen and on menu launch, and runs .sketchplugin bundles', async () => {
  interfacePreference.set({ locale: 'en', uiMode: 'sketch' })
  const sketchGrant = '22222222-2222-4222-8222-222222222222'
  const sketchManifest = JSON.stringify({
    name: 'Late Sketch Plugin',
    identifier: 'com.example.late.sketch',
    commands: [{ name: 'Make Layer', identifier: 'make-layer', script: 'script.js', handler: 'onRun' }],
  })
  let plugins: Array<Record<string, unknown>> = []
  let listCalls = 0
  const desktop = {
    plugins: {
      list: async () => {
        listCalls += 1
        return { status: 'ok' as const, plugins }
      },
      read: async ({ grant: g }: { grant: string }) => {
        if (g === sketchGrant) {
          return {
            status: 'ok' as const,
            files: {
              'script.js': 'const dom = require("sketch/dom"); module.exports = function onRun() { new dom.ShapePath({ name: "FromSketch", frame: { x: 10, y: 20, width: 50, height: 50 } }) }',
            },
          }
        }
        return { status: 'error' as const, code: 'PLUGIN_GRANT', message: 'missing' }
      },
      openUi: async () => ({ status: 'ok' as const }),
      closeUi: async () => ({ status: 'ok' as const }),
      postUi: async () => ({ status: 'ok' as const }),
      onUiMessage: () => () => {},
      onUiClosed: () => () => {},
      onLaunch: () => () => {},
    },
  } as unknown as DesktopBridge
  const { Editor: EditorClass } = await import('../engine')
  const { blank } = await import('../model')
  const current = new EditorClass(blank('Stale catalog'))
  try {
    // Initially mounted hidden with empty catalog (per #2625)
    await act(async () => {
      root.render(<PluginPanel editor={current} desktop={desktop} open={false} onClose={() => {}} />)
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(listCalls).toBe(1)

    // User installs a new .sketchplugin later while panel stays mounted
    plugins = [{
      grant: sketchGrant,
      id: 'com.example.late.sketch',
      name: 'Late Sketch Plugin',
      displayName: 'Late Sketch Plugin',
      manifestText: sketchManifest,
      manifestPath: 'Contents/Sketch/manifest.json',
      sketchFiles: ['script.js'],
    }]

    // Native menu launch arrives with new grant — must refresh list() and run the Sketch plugin!
    await act(async () => {
      root.render(<PluginPanel editor={current} desktop={desktop} open={false} launch={{ grant: sketchGrant, token: 1 }} onClose={() => {}} />)
    })
    await vi.waitFor(() => {
      expect(Object.values(current.state.doc.nodes).some(n => n.name === 'FromSketch')).toBe(true)
    }, { timeout: 20_000 })
    expect(listCalls).toBeGreaterThanOrEqual(2)

    // Reopening panel also refreshes list() and shows the new Sketch plugin
    const beforeReopen = listCalls
    await act(async () => {
      root.render(<PluginPanel editor={current} desktop={desktop} open={true} launch={{ grant: sketchGrant, token: 1 }} onClose={() => {}} />)
    })
    await vi.waitFor(() => expect(document.body.textContent).toContain('Late Sketch Plugin'))
    expect(listCalls).toBeGreaterThan(beforeReopen)
  } finally {
    current.dispose()
  }
})

test('a collapsed local plugin panel is not shown at a clamped native size (#4545)', async () => {
  interfacePreference.set({ locale: 'en' })
  const calls: unknown[] = []
  const html = '<!doctype html><p>Local panel</p>'
  const code = `
    figma.showUI(__html__, { width: 70, height: 0 });
    figma.ui.postMessage("collapsed");
    figma.ui.onmessage = () => {
      figma.ui.resize(380, 200);
      figma.ui.hide();
      figma.ui.resize(0, 0);
      figma.ui.resize(420, 210);
      figma.ui.postMessage("still hidden");
      figma.ui.show();
    };
  `
  let receive!: (request: { pluginMessage: unknown }) => void
  const desktop = {
    plugins: {
      list: async () => ({ status: 'ok', plugins: [{ grant, manifestText }] }),
      read: async () => ({ status: 'ok', files: { 'code.js': code, 'ui.html': html } }),
      openUi: async (x: unknown) => { calls.push(['open', x]); return { status: 'ok' } },
      closeUi: async () => ({ status: 'ok' }),
      postUi: async (x: unknown) => { calls.push(['post', x]); return { status: 'ok' } },
      resizeUi: async (x: unknown) => { calls.push(['resize', x]); return { status: 'ok' } },
      setUiVisible: async (x: unknown) => { calls.push(['visible', x]); return { status: 'ok' } },
      onUiMessage: (listener: typeof receive) => { receive = listener; return () => {} },
      onUiClosed: () => () => {},
    },
  } as unknown as DesktopBridge
  const { Editor: EditorClass } = await import('../engine')
  const { blank } = await import('../model')
  const current = new EditorClass(blank('Collapsed plugin UI'))
  try {
    await act(async () => root.render(<PluginPanel editor={current} desktop={desktop} onClose={() => {}} />))
    const run = [...document.querySelectorAll('button')].find(button => button.textContent === 'Run')
    expect(run).toBeTruthy()
    await act(async () => {
      run!.click()
      await vi.waitFor(() => expect(calls).toHaveLength(2))
    })
    expect(calls).toEqual([
      ['open', { html, width: 80, height: 0, title: 'Declared', grant, visible: false, pluginId: 'local.declared' }],
      ['post', { pluginMessage: 'collapsed', pluginId: 'local.declared' }],
    ])
    await act(async () => {
      receive({ pluginMessage: {} })
      await vi.waitFor(() => expect(calls).toHaveLength(8))
    })
    expect(calls.slice(2)).toEqual([
      ['resize', { width: 380, height: 200, pluginId: 'local.declared' }],
      ['visible', { visible: true, pluginId: 'local.declared' }],
      ['visible', { visible: false, pluginId: 'local.declared' }],
      ['resize', { width: 420, height: 210, pluginId: 'local.declared' }],
      ['post', { pluginMessage: 'still hidden', pluginId: 'local.declared' }],
      ['visible', { visible: true, pluginId: 'local.declared' }],
    ])
  } finally { current.dispose() }
})

// Use the real rich-host codegen controller behind a fake desktop package list.
test('the codegen units control switches actual generated output without editing the document', async () => {
  interfacePreference.set({ locale: 'en', uiMode: 'figma' })
  setFigmaDevMode(true)
  const manifestText = JSON.stringify({
    name: 'Scaled sample', id: '4912', api: '1.0.0', main: 'code.js',
    editorType: ['dev'], capabilities: ['codegen'],
    codegenLanguages: [{ label: 'CSS', value: 'css' }],
    codegenPreferences: [{ itemType: 'unit', scaledUnit: 'Example unit', defaultScaleFactor: .7 }],
  })
  const desktop = { plugins: {
    list: async () => ({ status: 'ok' as const, plugins: [{ grant, manifestText }] }),
    read: async () => ({ status: 'ok' as const, files: {
      'code.js': `figma.codegen.on('generate', ({ codegenPreferences: p }) => [{
        language: 'PLAINTEXT', code: p.unit + (p.scaleFactor ? '/' + p.scaleFactor : ''),
      }])`,
    } }),
    closeUi: async () => ({ status: 'ok' as const }),
    onUiMessage: () => () => {},
    onUiClosed: () => () => {},
  } } as unknown as DesktopBridge
  const { Editor: EditorClass } = await import('../engine')
  const { blank,node } = await import('../model')
  const doc=blank('Dev codegen units')
  const shape=node('rectangle',1,2,40,50)
  doc.nodes[shape.id]=shape
  doc.pages[0].children=[shape.id]
  const current=new EditorClass(doc)
  current.select([shape.id])
  const before=current.authoredDocument
  try {
    await act(async () => { root.render(<PluginPanel editor={current} desktop={desktop} onClose={() => {}} />) })
    const launch=[...document.querySelectorAll('button')].find(button => button.textContent === 'Generate code')
    expect(launch).toBeDefined()
    await act(async () => { launch!.click() })
    const observeCode=async (code: string) => vi.waitFor(async () => {
      await act(async () => { await Promise.resolve() })
      expect(document.querySelector('.plugin-codegen code')?.textContent,
        document.querySelector('[role="alert"]')?.textContent ?? undefined).toBe(code)
    }, { timeout: 6000 })
    await observeCode('PIXEL')
    const units=document.querySelector<HTMLButtonElement>('.plugin-codegen [role="combobox"]')
    expect(units).not.toBeNull()
    expect(units?.closest('label')?.textContent).toContain('Code generation units')
    expect(units?.dataset.value).toBe('PIXEL')
    for(const [unit,code] of [['SCALED','SCALED/0.7'],['PIXEL','PIXEL']]){
      await act(async () => units?.click())
      const option = document.querySelector<HTMLButtonElement>(`[role="option"][data-value="${unit}"]`)
      if (!option) throw Error('Missing code generation unit')
      await act(async () => option.click())
      await observeCode(code)
      expect(units?.dataset.value).toBe(unit)
    }
    expect(current.authoredDocument).toBe(before)
    expect(current.canUndo).toBe(false)
  } finally {
    await act(async () => root.render(null))
    current.dispose()
  }
})

test('#5390 installed Figma and Sketch plugin rows and stale launches stay isolated across layout switches', async () => {
  const { readFileSync } = await import('node:fs')
  const { Editor: EditorClass } = await import('../engine')
  const { blank } = await import('../model')
  const sketchGrant = '00000000-0000-4000-8000-000000000002'
  const sketchManifest = readFileSync(new URL('../../../../testing/fixtures/regression/plugin-compat-20261219/sketch/hello-world/plugin.sketchplugin/Contents/Sketch/manifest.json', import.meta.url), 'utf8')
  const figmaManifest = readFileSync(new URL('../../../../testing/fixtures/regression/plugin-compat-20261219/figma/piechart/manifest.json', import.meta.url), 'utf8')
  const reads: unknown[] = []
  const desktop = {
    plugins: {
      list: async () => ({ status: 'ok' as const, plugins: [
        { grant, manifestText: figmaManifest },
        { grant: sketchGrant, manifestText: sketchManifest, manifestPath: 'Contents/Sketch/manifest.json', sketchFiles: ['hello-world.js'] },
      ] }),
      read: async (value: unknown) => { reads.push(value); return { status: 'error' as const, message: 'read probe' } },
      closeUi: async () => ({ status: 'ok' as const }),
      onUiMessage: () => () => {}, onUiClosed: () => () => {},
    },
  } as unknown as DesktopBridge
  const current = new EditorClass(blank('Layout isolation'))
  const figmaName = JSON.parse(figmaManifest).name, sketchName = JSON.parse(sketchManifest).name
  const rows = () => [...document.querySelectorAll('.plugin-local-list li')].map(li => li.textContent ?? '')
  const render = async (layout: 'figma' | 'sketch', launch: {grant:string;token:number}|null = null) => {
    await act(async () => {
      interfacePreference.set({ locale:'en', uiMode:layout })
      root.render(<PluginPanel editor={current} desktop={desktop} open launch={launch} onClose={() => {}} />)
    })
    await vi.waitFor(() => expect(rows()).toHaveLength(1))
  }
  try {
    await render('figma')
    expect(rows()[0]).toContain(figmaName); expect(rows()[0]).not.toContain(sketchName)
    await render('sketch', {grant,token:101})
    expect(rows()[0]).toContain(sketchName); expect(rows()[0]).not.toContain(figmaName)
    expect(document.querySelector('.plugin-panel')?.textContent).toContain('unavailable in this editor mode')
    expect(reads).toEqual([])
    await render('figma', {grant:sketchGrant,token:102})
    expect(rows()[0]).toContain(figmaName); expect(rows()[0]).not.toContain(sketchName)
    expect(reads).toEqual([])
  } finally { current.dispose() }
})
