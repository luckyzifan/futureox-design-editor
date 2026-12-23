import assert from 'node:assert/strict'
import { lstat, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { createDesktopPluginHost } from '../src/ipc-plugin-handlers.mjs'
import { PLUGIN_UI_BYTES } from '../src/plugin-package.mjs'
import { resultError } from '../src/security.mjs'

async function writePluginFolder(root, manifest, files = {}) {
  await mkdir(root, { recursive: true })
  await writeFile(path.join(root, 'manifest.json'), JSON.stringify(manifest))
  for (const [relative, content] of Object.entries(files)) {
    const target = path.join(root, ...relative.split('/'))
    await mkdir(path.dirname(target), { recursive: true })
    await writeFile(target, content)
  }
}

function createHost(profileRoot, selection) {
  const handlers = new Map()
  const sent = []
  const commands = []
  const dialogCalls = []
  let menuRebuilds = 0
  const current = { selection }
  const win = { isDestroyed: () => false, webContents: { send: (...args) => sent.push(args) } }
  const host = createDesktopPluginHost({
    app: { getPath: () => profileRoot },
    BrowserWindow: class {},
    dialog: {
      async showOpenDialog(...args) {
        dialogCalls.push(args)
        return current.selection
          ? { canceled: false, filePaths: [current.selection] }
          : { canceled: true, filePaths: [] }
      },
    },
    ipcMain: { on() {}, handle() {} },
    session: { fromPartition: () => ({ setPermissionRequestHandler() {}, webRequest: { onBeforeRequest() {}, onHeadersReceived() {} } }) },
    here: profileRoot,
    register: (name, fn) => handlers.set(name, fn),
    sqliteCodec: null,
    getBackend: () => ({ request: async () => [] }),
    getWindow: () => win,
    getProfileRoot: () => profileRoot,
    getInterfaceLocale: () => 'en',
    isRendererReady: () => true,
    isClosingOrQuitting: () => false,
    isQuitRequested: () => false,
    rebuildApplicationMenu: () => { menuRebuilds += 1 },
    sendCommand: command => { commands.push(command); sent.push(['design-desktop:command', command]) },
  })
  return { host, handlers, sent, commands, current, dialogCalls, get menuRebuilds() { return menuRebuilds } }
}

function removeRoot(root) {
  return rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 25 })
}

async function disposeHost(entry) {
  entry.host.onWindowClosed()
  await entry.host.closeWatcher()
}

async function waitFor(predicate, timeout = 2000) {
  const deadline = Date.now() + timeout
  while (!predicate() && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 10))
  assert.ok(predicate(), 'condition was not reached before timeout')
}

function leftoverEntries(names) {
  return names.filter(name => name.startsWith('.plugin-install-'))
}

test('#4879 folder pick installs manifest, scripts and nested assets into the profile plugins directory and refreshes menus', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'futureox-folder-install-4879-'))
  const source = path.join(root, 'source', 'labeled-local')
  const assetBytes = Buffer.from([0x00, 0x01, 0x7f, 0x80, 0xff])
  const manifest = {
    name: 'Labeled Local',
    id: 'local.labeled.4879',
    api: '1.0.0',
    main: 'dist/code.js',
    ui: 'ui.html',
    editorType: ['figma'],
  }
  await writePluginFolder(source, manifest, {
    'dist/code.js': 'figma.notify("installed")',
    'ui.html': '<!doctype html><p>Local asset UI</p>',
    'assets/nested/data.bin': assetBytes,
  })
  const hostState = createHost(root, source)
  try {
    const picked = await hostState.handlers.get('plugins-pick')()
    assert.equal(picked.status, 'ok')
    assert.equal(picked.displayName, 'Labeled Local')
    assert.match(picked.grant, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/)
    assert.equal(picked.manifestText.includes('local.labeled.4879'), true)
    assert.equal(JSON.stringify(picked).includes(root), false)

    const installed = path.join(root, 'plugins', 'labeled-local')
    assert.equal((await lstat(installed)).isDirectory(), true)
    assert.deepEqual(JSON.parse(await readFile(path.join(installed, 'manifest.json'), 'utf8')), manifest)
    assert.equal(await readFile(path.join(installed, 'dist', 'code.js'), 'utf8'), 'figma.notify("installed")')
    assert.equal(await readFile(path.join(installed, 'ui.html'), 'utf8'), '<!doctype html><p>Local asset UI</p>')
    assert.deepEqual(await readFile(path.join(installed, 'assets', 'nested', 'data.bin')), assetBytes)
    assert.equal(await readFile(path.join(source, 'dist', 'code.js'), 'utf8'), 'figma.notify("installed")')
    assert.deepEqual(leftoverEntries(await readdir(root)), [])
    assert.deepEqual(await readdir(path.join(root, 'plugins')), ['labeled-local'])

    const listed = await hostState.handlers.get('plugins-list')(undefined)
    assert.equal(listed.status, 'ok')
    assert.equal(listed.plugins.length, 1)
    assert.equal(listed.plugins[0].id, 'local.labeled.4879')
    assert.equal(listed.plugins[0].name, 'Labeled Local')
    assert.equal(listed.plugins[0].grant, picked.grant)
    assert.equal(JSON.stringify(listed).includes(root), false)
    assert.ok(hostState.menuRebuilds >= 1)
    assert.ok(hostState.sent.some(([channel, value]) => channel === 'design-desktop:plugins-changed' && value?.changed === true))

    const read = await hostState.handlers.get('plugins-read')({ grant: picked.grant, paths: ['dist/code.js', 'ui.html'] })
    assert.deepEqual(read, {
      status: 'ok',
      files: { 'dist/code.js': 'figma.notify("installed")', 'ui.html': '<!doctype html><p>Local asset UI</p>' },
    })

    hostState.sent.length = 0
    hostState.host.launchDeclaredPlugin(picked.grant)
    assert.deepEqual(hostState.sent, [
      ['design-desktop:command', 'plugins'],
      ['design-desktop:plugin-launch', { grant: picked.grant }],
    ])
  } finally {
    await disposeHost(hostState)
  }

  // Restarting the host scans the installed folder without any picker.
  const restarted = createHost(root, null)
  try {
    const listed = await restarted.handlers.get('plugins-list')(undefined)
    assert.equal(listed.status, 'ok')
    assert.equal(listed.plugins.length, 1)
    assert.equal(listed.plugins[0].id, 'local.labeled.4879')
    assert.equal(listed.plugins[0].name, 'Labeled Local')
    const read = await restarted.handlers.get('plugins-read')({ grant: listed.plugins[0].grant, paths: ['dist/code.js'] })
    assert.equal(read.files['dist/code.js'], 'figma.notify("installed")')
  } finally {
    await disposeHost(restarted)
    await removeRoot(root)
  }
})

test('#4879 duplicate folder installs update their own plugin and never overwrite unrelated folders', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'futureox-folder-duplicates-4879-'))
  const sourceA = path.join(root, 'sources', 'a', 'same-name')
  const sourceB = path.join(root, 'sources', 'b', 'same-name')
  await writePluginFolder(sourceA, {
    name: 'Duplicate One', id: 'local.duplicate.one', api: '1.0.0', main: 'code.js', editorType: ['figma'],
  }, { 'code.js': 'figma.notify("one-v1")', 'stale.txt': 'remove me', 'assets/one.bin': Buffer.from('one') })
  await writePluginFolder(sourceB, {
    name: 'Duplicate Two', id: 'local.duplicate.two', api: '1.0.0', main: 'code.js', editorType: ['figma'],
  }, { 'code.js': 'figma.notify("two-v1")', 'assets/two.bin': Buffer.from('two') })

  const manual = path.join(root, 'plugins', 'same-name')
  await writePluginFolder(manual, {
    name: 'Manual Existing', id: 'local.manual.existing', api: '1.0.0', main: 'code.js', editorType: ['figma'],
  }, { 'code.js': 'figma.notify("manual")' })

  const state = createHost(root, sourceA)
  try {
    const first = await state.handlers.get('plugins-pick')()
    assert.equal(first.status, 'ok')
    assert.equal(first.displayName, 'Duplicate One')
    // The existing unrelated `same-name` folder is untouched.
    assert.equal(await readFile(path.join(manual, 'code.js'), 'utf8'), 'figma.notify("manual")')
    assert.deepEqual(await readdir(path.join(root, 'plugins')), ['same-name', 'same-name-2'])
    assert.equal(await readFile(path.join(root, 'plugins', 'same-name-2', 'code.js'), 'utf8'), 'figma.notify("one-v1")')
    assert.deepEqual(await readFile(path.join(root, 'plugins', 'same-name-2', 'assets', 'one.bin')), Buffer.from('one'))

    state.current.selection = sourceB
    const second = await state.handlers.get('plugins-pick')()
    assert.equal(second.status, 'ok')
    assert.equal(second.displayName, 'Duplicate Two')
    assert.deepEqual(await readdir(path.join(root, 'plugins')), ['same-name', 'same-name-2', 'same-name-3'])
    assert.equal(await readFile(path.join(root, 'plugins', 'same-name-3', 'code.js'), 'utf8'), 'figma.notify("two-v1")')

    // Reinstalling source B updates same-name-3 instead of allocating another folder.
    await rm(path.join(sourceB, 'assets', 'two.bin'), { force: true })
    await writePluginFolder(sourceB, {
      name: 'Duplicate Two', id: 'local.duplicate.two', api: '1.0.0', main: 'code.js', editorType: ['figma'],
    }, { 'code.js': 'figma.notify("two-v2")' })
    const secondAgain = await state.handlers.get('plugins-pick')()
    assert.equal(secondAgain.status, 'ok')
    assert.deepEqual(await readdir(path.join(root, 'plugins')), ['same-name', 'same-name-2', 'same-name-3'])
    assert.equal(await readFile(path.join(root, 'plugins', 'same-name-3', 'code.js'), 'utf8'), 'figma.notify("two-v2")')
    await assert.rejects(() => lstat(path.join(root, 'plugins', 'same-name-3', 'assets', 'two.bin')))

    // Reinstalling source A replaces its own same-name-2 folder and removes stale files.
    await rm(path.join(sourceA, 'stale.txt'), { force: true })
    await writePluginFolder(sourceA, {
      name: 'Duplicate One Renamed', id: 'local.duplicate.one', api: '1.0.0', main: 'code.js', editorType: ['figma'],
    }, { 'code.js': 'figma.notify("one-v2")', 'assets/one.bin': Buffer.from('one-v2') })
    state.current.selection = sourceA
    const firstAgain = await state.handlers.get('plugins-pick')()
    assert.equal(firstAgain.status, 'ok')
    assert.equal(firstAgain.displayName, 'Duplicate One Renamed')
    assert.deepEqual(await readdir(path.join(root, 'plugins')), ['same-name', 'same-name-2', 'same-name-3'])
    assert.equal(await readFile(path.join(root, 'plugins', 'same-name-2', 'code.js'), 'utf8'), 'figma.notify("one-v2")')
    await assert.rejects(() => lstat(path.join(root, 'plugins', 'same-name-2', 'stale.txt')))
    assert.equal(await readFile(path.join(root, 'plugins', 'same-name', 'code.js'), 'utf8'), 'figma.notify("manual")')

    const listed = await state.handlers.get('plugins-list')(undefined)
    assert.deepEqual(listed.plugins.map(plugin => plugin.id).sort(), [
      'local.duplicate.one', 'local.duplicate.two', 'local.manual.existing',
    ])
    assert.equal(listed.plugins.find(plugin => plugin.id === 'local.duplicate.one').name, 'Duplicate One Renamed')
    assert.deepEqual(leftoverEntries(await readdir(root)), [])
    assert.equal((await readdir(path.join(root, 'plugins'))).some(name => name.startsWith('.plugin-install-')), false)
  } finally {
    await disposeHost(state)
    await removeRoot(root)
  }

  // Same manifest id from a differently named source updates the existing installed plugin.
  const sameIdRoot = await mkdtemp(path.join(tmpdir(), 'futureox-folder-same-id-4879-'))
  const alpha = path.join(sameIdRoot, 'sources', 'alpha')
  const beta = path.join(sameIdRoot, 'sources', 'beta')
  await writePluginFolder(alpha, {
    name: 'Same Identity', id: 'local.same.identity', api: '1.0.0', main: 'code.js', editorType: ['figma'],
  }, { 'code.js': 'figma.notify("alpha")' })
  await writePluginFolder(beta, {
    name: 'Same Identity', id: 'local.same.identity', api: '1.0.0', main: 'code.js', editorType: ['figma'],
  }, { 'code.js': 'figma.notify("beta")' })
  const sameIdState = createHost(sameIdRoot, alpha)
  try {
    await sameIdState.handlers.get('plugins-pick')()
    assert.deepEqual(await readdir(path.join(sameIdRoot, 'plugins')), ['alpha'])
    sameIdState.current.selection = beta
    await sameIdState.handlers.get('plugins-pick')()
    assert.deepEqual(await readdir(path.join(sameIdRoot, 'plugins')), ['alpha'])
    assert.equal(await readFile(path.join(sameIdRoot, 'plugins', 'alpha', 'code.js'), 'utf8'), 'figma.notify("beta")')
    const listed = await sameIdState.handlers.get('plugins-list')(undefined)
    assert.equal(listed.plugins.length, 1)
    assert.equal(listed.plugins[0].id, 'local.same.identity')
  } finally {
    await disposeHost(sameIdState)
    await removeRoot(sameIdRoot)
  }
})

test('#4879 folder install fails closed for invalid folders, missing files and symlinks without touching existing plugins', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'futureox-folder-invalid-4879-'))
  const keep = path.join(root, 'plugins', 'keep')
  await writePluginFolder(keep, {
    name: 'Keep Me', id: 'local.keep.4879', api: '1.0.0', main: 'code.js', editorType: ['figma'],
  }, { 'code.js': 'figma.notify("keep")' })
  const outside = path.join(root, 'outside-secret.txt')
  await writeFile(outside, 'outside secret')
  const badFolders = []
  const empty = path.join(root, 'bad', 'empty')
  await mkdir(empty, { recursive: true })
  badFolders.push(empty)
  const badJson = path.join(root, 'bad', 'bad-json')
  await mkdir(badJson, { recursive: true })
  await writeFile(path.join(badJson, 'manifest.json'), '{ not json')
  badFolders.push(badJson)
  const missingMain = path.join(root, 'bad', 'missing-main')
  await writePluginFolder(missingMain, {
    name: 'Missing Main', id: 'local.bad.missing-main', api: '1.0.0', main: 'code.js', editorType: ['figma'],
  })
  badFolders.push(missingMain)
  const escapedMain = path.join(root, 'bad', 'escaped-main')
  await writePluginFolder(escapedMain, {
    name: 'Escaped Main', id: 'local.bad.escaped-main', api: '1.0.0', main: '../escape.js', editorType: ['figma'],
  }, { 'code.js': 'figma.closePlugin()' })
  badFolders.push(escapedMain)
  const symlinked = path.join(root, 'bad', 'symlinked')
  await writePluginFolder(symlinked, {
    name: 'Symlinked', id: 'local.bad.symlink', api: '1.0.0', main: 'code.js', editorType: ['figma'],
  }, { 'code.js': 'figma.closePlugin()' })
  await mkdir(path.join(symlinked, 'assets'), { recursive: true })
  await symlink(outside, path.join(symlinked, 'assets', 'secret.txt'))
  badFolders.push(symlinked)

  const state = createHost(root, empty)
  try {
    for (const folder of badFolders) {
      state.current.selection = folder
      await assert.rejects(() => state.handlers.get('plugins-pick')(), error => {
        assert.equal(error.code, 'PLUGIN_INSTALL_INVALID')
        assert.equal(error.message.includes(root), false)
        return true
      })
      assert.deepEqual(await readdir(path.join(root, 'plugins')), ['keep'])
      assert.equal(await readFile(path.join(keep, 'code.js'), 'utf8'), 'figma.notify("keep")')
      assert.deepEqual(leftoverEntries(await readdir(root)), [])
    }
    const listed = await state.handlers.get('plugins-list')(undefined)
    assert.equal(listed.plugins.length, 1)
    assert.equal(listed.plugins[0].id, 'local.keep.4879')
  } finally {
    await disposeHost(state)
    await removeRoot(root)
  }
})

test('#4879 folder install supports manifests without an id and keeps localized install error codes', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'futureox-folder-no-id-4879-'))
  const source = path.join(root, 'sources', 'no-id-plugin')
  const sourceDir = path.join(source, 'plugin-profile-source')
  await writePluginFolder(sourceDir, {
    name: 'No Id Local', api: '1.0.0', main: 'code.js', editorType: ['figma'],
  }, { 'code.js': 'figma.closePlugin()' })
  const state = createHost(root, sourceDir)
  try {
    const first = await state.handlers.get('plugins-pick')()
    assert.equal(first.status, 'ok')
    const listedFirst = await state.handlers.get('plugins-list')(undefined)
    assert.equal(listedFirst.plugins.length, 1)
    assert.match(listedFirst.plugins[0].id, /^futureox\.local\.folder:[0-9a-f]{64}$/)
    const firstId = listedFirst.plugins[0].id
    const second = await state.handlers.get('plugins-pick')()
    assert.equal(second.status, 'ok')
    const listedSecond = await state.handlers.get('plugins-list')(undefined)
    assert.equal(listedSecond.plugins.length, 1)
    assert.equal(listedSecond.plugins[0].id, firstId)
    assert.deepEqual(await readdir(path.join(root, 'plugins')), ['plugin-profile-source'])
    // Staged validation uses the final path hash once committed; no reserve-id manifest is written.
    assert.equal(JSON.parse(await readFile(path.join(root, 'plugins', 'plugin-profile-source', 'manifest.json'), 'utf8')).id, undefined)
  } finally {
    await disposeHost(state)
    await removeRoot(root)
  }

  for (const code of ['PLUGIN_INSTALL_INVALID', 'PLUGIN_INSTALL_LIMIT', 'PLUGIN_INSTALL_FAILED']) {
    const english = resultError({ code }, 'en')
    const chinese = resultError({ code }, 'zh-CN')
    assert.equal(english.status, 'error')
    assert.equal(chinese.status, 'error')
    assert.equal(english.code, code)
    assert.equal(chinese.code, code)
    assert.notEqual(english.message, chinese.message)
    assert.match(english.message, /plugin/i)
    assert.match(chinese.message, /插件/)
  }
})

test('#4926 folder installs beyond 32 plugins remain launchable and keep package validation and size limits', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'futureox-folder-install-4926-'))
  const state = createHost(root, null)
  try {
    for (let index = 0; index < 32; index++) {
      await writePluginFolder(path.join(root, 'plugins', `existing-${String(index).padStart(2, '0')}`), {
        name: `Existing ${index}`, id: `local.existing.4926.${index}`, api: '1.0.0', main: 'code.js', editorType: ['figma'],
      }, { 'code.js': `figma.closePlugin(${index})` })
    }
    await writePluginFolder(path.join(root, 'plugins', 'existing-32-oversized'), {
      name: 'Oversized Installed', id: 'local.oversized.4926', api: '1.0.0', main: 'code.js', ui: 'ui.html', editorType: ['figma'],
    }, { 'code.js': 'figma.closePlugin()', 'ui.html': Buffer.alloc(PLUGIN_UI_BYTES + 1, 120) })

    const empty = path.join(root, 'sources', 'empty')
    await mkdir(empty, { recursive: true })
    const oversized = path.join(root, 'sources', 'oversized')
    await writePluginFolder(oversized, {
      name: 'Oversized Source', id: 'local.oversized.source.4926', api: '1.0.0', main: 'code.js', ui: 'ui.html', editorType: ['figma'],
    }, { 'code.js': 'figma.closePlugin()', 'ui.html': Buffer.alloc(PLUGIN_UI_BYTES + 1, 120) })
    for (const source of [empty, oversized]) {
      state.current.selection = source
      await assert.rejects(() => state.handlers.get('plugins-pick')(), error => error.code === 'PLUGIN_INSTALL_INVALID')
      assert.equal((await readdir(path.join(root, 'plugins'))).length, 33)
    }

    const first = path.join(root, 'sources', 'component-kit')
    const second = path.join(root, 'sources', 'nester')
    await writePluginFolder(first, {
      name: 'Component Kit', id: 'local.component-kit.4926', api: '1.0.0', main: 'code.js', editorType: ['figma'],
    }, { 'code.js': 'figma.closePlugin("component-kit")' })
    await writePluginFolder(second, {
      name: 'Nester', id: 'local.nester.4926', api: '1.0.0', main: 'code.js', editorType: ['figma'],
    }, { 'code.js': 'figma.closePlugin("nester")' })
    state.current.selection = first
    assert.equal((await state.handlers.get('plugins-pick')()).status, 'ok')
    state.current.selection = second
    assert.equal((await state.handlers.get('plugins-pick')()).status, 'ok')

    const listed = await state.handlers.get('plugins-list')(undefined)
    assert.equal(listed.status, 'ok')
    assert.equal(listed.plugins.length, 34)
    assert.equal(listed.plugins.some(plugin => plugin.id === 'local.oversized.4926'), false)
    assert.ok(listed.plugins.some(plugin => plugin.id === 'local.component-kit.4926'))
    assert.ok(listed.plugins.some(plugin => plugin.id === 'local.nester.4926'))
    await waitForDeclaredPluginScopes(root, 34)

    for (const plugin of listed.plugins) {
      const sentBefore = state.sent.length
      state.host.launchDeclaredPlugin(plugin.grant)
      assert.deepEqual(state.sent.slice(sentBefore), [
        ['design-desktop:command', 'plugins'],
        ['design-desktop:plugin-launch', { grant: plugin.grant }],
      ])
      const read = await state.handlers.get('plugins-read')({ grant: plugin.grant, paths: ['code.js'] })
      assert.equal(read.status, 'ok')
      assert.match(read.files['code.js'], /figma\.closePlugin/)
      const opened = await state.handlers.get('plugins-storage-begin')({ source: { folderGrant: plugin.grant } })
      assert.equal(opened.status, 'ok')
      assert.deepEqual(await state.handlers.get('plugins-storage-call')({ token: opened.token, operation: { kind: 'keys' } }), {
        status: 'ok', value: [],
      })
      assert.deepEqual(await state.handlers.get('plugins-storage-end')({ token: opened.token }), { status: 'ok' })
    }
    assert.equal((await readdir(path.join(root, 'plugins'))).length, 35)
    assert.deepEqual(leftoverEntries(await readdir(root)), [])
  } finally {
    await disposeHost(state)
    await removeRoot(root)
  }
})

async function waitForDeclaredPluginScopes(root, expected) {
  const registryPath = path.join(root, 'plugin-storage-scopes.json')
  const deadline = Date.now() + 2000
  while (Date.now() < deadline) {
    try {
      const registry = JSON.parse(await readFile(registryPath, 'utf8'))
      if (registry.declared?.length === expected) return
    } catch {}
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  assert.fail(`plugin storage registry did not reconcile ${expected} declared scopes`)
}
