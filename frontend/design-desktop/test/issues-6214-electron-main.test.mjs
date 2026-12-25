import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { createDesktopPluginHost } from '../src/ipc-plugin-handlers.mjs'
import { APP_URL } from '../src/security.mjs'

const manifest = JSON.stringify({
  name: 'Exec Guard Demo',
  identifier: 'com.example.exec-guard',
  version: '1.0.0',
  commands: [{ identifier: 'run', name: 'Run', script: 'run.js', handler: 'onRun' }],
})

async function writeSketchPlugin(root) {
  const sketch = path.join(root, 'Contents', 'Sketch')
  const resources = path.join(root, 'Contents', 'Resources', 'work')
  await mkdir(sketch, { recursive: true })
  await mkdir(resources, { recursive: true })
  await writeFile(path.join(sketch, 'manifest.json'), manifest)
  await writeFile(path.join(sketch, 'run.js'), 'function onRun() {}')
  await writeFile(path.join(resources, 'run.js'), '#!/usr/bin/env node\n')
}

test('#6214 plugins-exec requires the live APP_URL main frame and returns redacted errors', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'futureox-exec-6214-'))
  const handlers = new Map()
  let execListener = null
  let locale = 'en'
  let execCalls = 0
  let failure = null
  const win = {
    isDestroyed: () => false,
    webContents: Object.assign(new EventEmitter(), { send() {}, mainFrame: { url: APP_URL } }),
  }
  const desktopHost = createDesktopPluginHost({
    app: { getPath: () => root },
    BrowserWindow: class extends EventEmitter {},
    dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }) },
    ipcMain: {
      on: (name, listener) => { if (name === 'design-desktop:plugins-exec') execListener = listener },
      handle: () => {},
    },
    session: {},
    here: root,
    register: (name, fn) => handlers.set(name, fn),
    sqliteCodec: null,
    getBackend: () => ({ request: async () => null }),
    getWindow: () => win,
    getProfileRoot: () => root,
    getInterfaceLocale: () => locale,
    getInterfaceMode: () => 'sketch',
    isRendererReady: () => true,
    isClosingOrQuitting: () => false,
    isQuitRequested: () => false,
    rebuildApplicationMenu: () => {},
    sendCommand: () => {},
    runSketchResource: () => {
      execCalls += 1
      if (failure) throw failure
      return { status: 0, stdout: 'ok', stderr: '' }
    },
  })
  try {
    await writeSketchPlugin(path.join(root, 'plugins', 'Exec Guard.sketchplugin'))
    const listed = await handlers.get('plugins-list')(undefined)
    assert.equal(listed.status, 'ok')
    const grant = listed.plugins[0].grant
    assert.equal(typeof execListener, 'function')
    const request = { grant, file: 'work/run.js', args: [] }
    const invoke = (event, value = request) => {
      const target = { sender: win.webContents, senderFrame: win.webContents.mainFrame, returnValue: undefined, ...event }
      execListener(target, value)
      return target.returnValue
    }

    assert.deepEqual(invoke({}), { status: 'ok', result: { status: 0, stdout: 'ok', stderr: '' } })
    assert.equal(execCalls, 1)
    execCalls = 0

    for (const event of [
      { sender: {} },
      { senderFrame: undefined },
      { senderFrame: { url: APP_URL } },
    ]) {
      const denied = invoke(event)
      assert.equal(denied.status, 'error')
      assert.equal(denied.code, 'PLUGIN_PROCESS_DENIED')
      assert.equal(denied.message, 'This plugin process request is not authorized.')
      assert.deepEqual(Object.keys(denied).sort(), ['code', 'message', 'status'])
    }
    assert.equal(execCalls, 0, 'unauthorized senders must not execute resources')

    win.webContents.mainFrame.url = `${APP_URL}#untrusted-frame`
    try {
      const wrongUrl = invoke({})
      assert.equal(wrongUrl.status, 'error')
      assert.equal(wrongUrl.code, 'PLUGIN_PROCESS_DENIED')
    } finally {
      win.webContents.mainFrame.url = APP_URL
    }
    assert.equal(execCalls, 0)

    locale = 'zh-CN'
    try {
      const localizedDenied = invoke({ senderFrame: undefined })
      assert.equal(localizedDenied.message, '未授权执行此插件进程请求。')
    } finally {
      locale = 'en'
    }

    failure = new Error('spawn /private/secret/plugin/tool ENOENT: no such file or directory')
    const failed = invoke({})
    assert.equal(failed.status, 'error')
    assert.equal(failed.code, 'PLUGIN_PROCESS_FAILED')
    assert.equal(failed.message, 'The plugin process request could not be completed.')
    assert.equal(failed.message.includes('/private'), false)
    assert.equal(failed.message.includes('spawn'), false)
    assert.deepEqual(Object.keys(failed).sort(), ['code', 'message', 'status'])

    failure = Object.assign(new Error('open /private/secret/plugin/tool failed'), { code: 'EACCES' })
    const deniedByPolicy = invoke({})
    assert.equal(deniedByPolicy.status, 'error')
    assert.equal(deniedByPolicy.code, 'EACCES')
    assert.equal(deniedByPolicy.message.includes('/private'), false)
    assert.equal(deniedByPolicy.message.includes('open'), false)
  } finally {
    desktopHost.onWindowClosed()
    await desktopHost.closeWatcher()
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 25 })
  }
})
