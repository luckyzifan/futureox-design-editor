// Local plugin directory, catalog watcher, SQLite plugin storage, and Plugin UI IPC host.
import { createHash, randomUUID } from 'node:crypto'
import path from 'node:path'
import { lstatSync } from 'node:fs'
import { mkdir, rm } from 'node:fs/promises'
import { writeFileAtomic } from './atomic-replace.mjs'
import { desktopText } from './native-locale.mjs'
import { catalogError, createPluginCatalog } from './plugin-catalog.mjs'
import { PLUGIN_UI_BYTES, PLUGIN_ZIP_BYTES, createPluginCatalogWatcher, createPluginDirectoryHost, installLocalPluginArchive, installLocalPluginFolder, removeLocalPluginFolder, scanDeclaredPlugins } from './plugin-package.mjs'
import { createPluginStorageHost } from './plugin-storage-host.mjs'
import { compilePluginTypeScript } from './plugin-source.mjs'
import { purgeNativePluginState } from './native-plugin-host.mjs'
import { createPluginRuntimeNetwork, hasWildcardAllowedDomain } from './plugin-ui-network.mjs'
import { createPluginUiHost } from './plugin-ui.mjs'
import { assertSender, record, resultError } from './security.mjs'
import { SQLITE_OFFTHREAD_BYTES } from './workspace-sqlite-worker-host.mjs'
import { createHostErrorReporter } from './host-error-log.mjs'
import { declaredPluginEcosystem, pluginEcosystemForInterfaceMode } from './plugin-ecosystem.mjs'

const reportHostError = createHostErrorReporter()

function publicDeclaredPlugin(plugin) {
  return {
    grant: plugin.grant,
    id: plugin.id,
    ...(plugin.disabled ? { disabled: true } : {}),
    name: plugin.name,
    displayName: plugin.displayName,
    manifestText: plugin.manifestText,
    ...(plugin.sketchFiles ? { sketchFiles: plugin.sketchFiles, manifestPath: plugin.manifestPath } : {}),
    ...(plugin.sketchResources ? { sketchResources: plugin.sketchResources } : {}),
    ...(plugin.sketchCommandIndex ? { sketchCommandIndex: plugin.sketchCommandIndex } : {}),
    ...(plugin.sketchCommandSubset ? { sketchCommandSubset: plugin.sketchCommandSubset } : {}),
    ...(plugin.native ? { native: true, nativePlatforms: plugin.nativePlatforms, manifestPath: plugin.manifestPath } : {}),
  }
}

function publicPluginDirectoryGrant(plugin) {
  return {
    grant: plugin.grant,
    manifestText: plugin.manifestText,
    displayName: plugin.displayName,
    ...(plugin.sketchFiles ? { sketchFiles: plugin.sketchFiles, manifestPath: plugin.manifestPath } : {}),
    ...(plugin.sketchResources ? { sketchResources: plugin.sketchResources } : {}),
    ...(plugin.sketchCommandIndex ? { sketchCommandIndex: plugin.sketchCommandIndex } : {}),
    ...(plugin.sketchCommandSubset ? { sketchCommandSubset: plugin.sketchCommandSubset } : {}),
    ...(plugin.native ? { native: true, nativePlatforms: plugin.nativePlatforms, manifestPath: plugin.manifestPath } : {}),
  }
}

export function createDesktopPluginHost({
  runSketchResource,
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  session,
  here,
  register,
  sqliteCodec,
  getBackend,
  getWindow,
  getProfileRoot = () => app.getPath('userData'),
  getInterfaceLocale,
  getInterfaceMode = () => 'figma',
  shell = null,
  getTheme = () => 'light',
  isRendererReady,
  isClosingOrQuitting,
  isQuitRequested,
  rebuildApplicationMenu,
  sendCommand,
  catalogNetwork = null,
  safeMode = false,
}) {
  let pluginDirectories = null
  let pluginUi = null
  let localPlugins = []
  let pluginScan = null
  let pluginCatalogWatcher = null
  let pluginWatcherClosed = false
  let pluginWatcherClosePromise = null
  let pendingPluginLaunch = null
  let pluginCatalog = null
  let activeUiGrant = null
  let activeUiPluginId = null
  const openingUiGrants = new Map()
  let activeStorageGrant = null
  const changingIds = new Set()
  let folderInstallQueue = Promise.resolve()
  const legacyRepairAttempted = new Set()
  const legacyRepairInFlight = new Map()
  const pluginRuntimeNetwork = createPluginRuntimeNetwork()
  const nativeSessions = new Map()
  const pluginCatalogNetwork = catalogNetwork ?? createPluginRuntimeNetwork({
    maxBodyBytes: PLUGIN_ZIP_BYTES,
    timeoutMs: 20000,
    maxRedirects: 3,
  })

  // Independent atomic markers avoid lost updates between detached local
  // windows sharing a profile. Hash identity so manifest text is never a path.
  const disabledMarker = id => path.join(getProfileRoot(), `plugin-disabled-${createHash('sha256').update(id).digest('hex')}`)
  function enabledStateError() {
    return Object.assign(new Error('Could not read or save the local plugin enabled state.'), { code: 'PLUGIN_ENABLE_STATE' })
  }
  function isDisabled(id) {
    if (changingIds.has(id)) return true
    try {
      // Any object occupying the marker path fails closed; no symlink reads.
      lstatSync(disabledMarker(id))
      return true
    } catch (error) {
      if (error?.code === 'ENOENT') return false
      throw enabledStateError()
    }
  }
  function assertPluginEnabled(id) {
    if (id && isDisabled(id)) throw Object.assign(new Error('This plugin is disabled.'), { code: 'PLUGIN_DISABLED' })
  }
  async function saveEnabledState(id, enabled) {
    try {
      if (enabled) await rm(disabledMarker(id), { force: true })
      else await writeFileAtomic(disabledMarker(id), '', { mode: 0o600 })
    } catch { throw enabledStateError() }
  }

  function pluginDirectoryHost() {
    if (!pluginDirectories) {
      pluginDirectories = createPluginDirectoryHost({
        runSketchResource,
        isDisabled,
        nativePolicyPath: path.join(getProfileRoot(), 'native-plugin-policy.json'),
        nativeStoragePath: path.join(getProfileRoot(), 'native-plugin-storage.json'),
      })
    }
    return pluginDirectories
  }

  function pluginCatalogHost() {
    if (!pluginCatalog) {
      pluginCatalog = createPluginCatalog({
        profileRoot: getProfileRoot(),
        network: pluginCatalogNetwork,
      })
    }
    return pluginCatalog
  }

  const pluginStorage = createPluginStorageHost({
    folderScope: grant => {
      pluginDirectoryHost().assertEnabled(grant)
      return pluginDirectoryHost().storageScope(grant)
    },
    registryPath: () => path.join(app.getPath('userData'), 'plugin-storage-scopes.json'),
    request: async (method, params, bytes, assertCurrent) => {
      const backend = getBackend()
      if (bytes < SQLITE_OFFTHREAD_BYTES) return backend.request(method, params)
      const id = randomUUID()
      const prepared = await sqliteCodec.encodeRequest(id, method, params)
      assertCurrent()
      return backend.requestFrame(method, id, prepared.frame, prepared.wireBytes)
    },
  })

  function loadDeclaredPlugins() {
    if (safeMode) { localPlugins = []; return Promise.resolve() }
    if (pluginWatcherClosed) return Promise.resolve()
    if (pluginScan) return pluginScan
    pluginScan = (async () => {
      const profile = getProfileRoot()
      pluginCatalogWatcher ??= createPluginCatalogWatcher(profile, async () => {
        try {
          await pluginScan
          if (!pluginWatcherClosed && !isQuitRequested()) await loadDeclaredPlugins()
        } catch {
          reportHostError('plugin-refresh')
        }
      })
      const watchFolders = new Set()
      let scanned
      let scanOk = false
      try {
        scanned = await scanDeclaredPlugins(path.join(profile, 'plugins'), { watchFolders })
        scanOk = true
      } catch {
        scanned = { plugins: [], skipped: 0, truncated: false }
        reportHostError('plugin-scan')
      }
      pluginCatalogWatcher.update(watchFolders)
      const next = pluginDirectoryHost().enableDeclared(scanned.plugins).map(plugin => ({
        ...plugin, disabled: isDisabled(plugin.id),
      }))
      const changed = next.length !== localPlugins.length || next.some((plugin, index) => plugin.grant !== localPlugins[index]?.grant || plugin.disabled !== localPlugins[index]?.disabled)
      localPlugins = next
      // Another detached document window may have changed the shared marker.
      // Reject any new host call immediately and close active local sessions.
      const denied = id => !!id && isDisabled(id)
      if (pendingPluginLaunch && denied(pluginDirectoryHost().pluginId(pendingPluginLaunch))) pendingPluginLaunch = null
      if (denied(activeStorageGrant?.pluginId)) {
        activeStorageGrant = null
        pluginStorage.clear()
      }
      if (denied(activeUiPluginId)) { activeUiGrant = null; activeUiPluginId = null; pluginUi?.close() }
      for (const session of nativeSessions.values()) if (denied(session.pluginId)) {
        session.controller.abort('disabled')
      }
      if (scanOk) {
        const activeScopes = next.map(plugin => {
          try { return pluginDirectoryHost().storageScope(plugin.grant) } catch { return null }
        }).filter(Boolean)
        void pluginStorage.reconcileDeclaredScopes(activeScopes).catch(() => { reportHostError('plugin-storage-reconcile') })
      }
      if (changed) {
        rebuildApplicationMenu()
        // Grants rotate on every catalog rescan. The renderer must drop its
        // cached list or the native menu and PluginPanel disagree until restart.
        const target = getWindow()
        if (target && !target.isDestroyed()) target.webContents.send('design-desktop:plugins-changed', { changed: true })
      }
    })().finally(() => { pluginScan = null })
    return pluginScan
  }

  function pluginUiHost() {
    if (!pluginUi) pluginUi = createPluginUiHost({
      BrowserWindow,
      session,
      ipcMain,
      preloadPath: path.join(here, 'plugin-ui-preload.cjs'),
      reportError: reportHostError,
      dialog,
      getParent: getWindow,
      getLocale: () => getInterfaceLocale?.() === 'en' ? 'en' : 'zh-CN',
      recoveryDir: typeof app?.getPath === 'function' ? () => path.join(app.getPath('userData'), 'recovery') : null,
      send: (channel, value) => {
        if (channel === 'design-desktop:plugin-ui-closed') { activeUiGrant = null; activeUiPluginId = null }
        else if (activeUiPluginId && isDisabled(activeUiPluginId)) return
        const win = getWindow()
        if (win && !win.isDestroyed()) win.webContents.send(channel, value)
      },
    })
    return pluginUi
  }

  function pluginDialogText() {
    const locale = getInterfaceLocale() === 'en' ? 'en' : 'zh-CN'
    const text = desktopText[locale]
    const sketch = typeof getInterfaceMode === 'function' && getInterfaceMode() === 'sketch'
    return { text, sketch }
  }
  function openPluginDialog(options) {
    const parent = getWindow?.()
    return parent && !parent.isDestroyed?.()
      ? dialog.showOpenDialog(parent, options)
      : dialog.showOpenDialog(options)
  }
  async function installedPluginEntry(installed) {
    await loadDeclaredPlugins()
    let entry = localPlugins.find(plugin => plugin.id === installed.pluginId)
    if (!entry) {
      // An initial startup scan may have started before the copy committed.
      await loadDeclaredPlugins()
      entry = localPlugins.find(plugin => plugin.id === installed.pluginId)
    }
    if (!entry) {
      throw Object.assign(new Error('Could not install the local plugin. Existing plugins were kept.'), { code: 'PLUGIN_INSTALL_FAILED' })
    }
    return entry
  }
  function pluginPickRepairOption(value) {
    if (value === undefined) return false
    if (!value || typeof value !== 'object' || Array.isArray(value) ||
        Object.keys(value).some(key => key !== 'repairSketchCase') ||
        (value.repairSketchCase !== undefined && typeof value.repairSketchCase !== 'boolean')) {
      throw new Error('Invalid plugin pick request')
    }
    return value.repairSketchCase === true
  }
  async function installPickedPluginFolder(sourcePath, repairSketchCase) {
    return installedPluginEntry(await installLocalPluginFolder(sourcePath, { profileRoot: getProfileRoot(), repairSketchCase }))
  }
  async function installPickedPluginArchive(sourcePath, repairSketchCase) {
    return installedPluginEntry(await installLocalPluginArchive(sourcePath, { profileRoot: getProfileRoot(), repairSketchCase }))
  }
  register('plugins-pick', async value => {
    const repairSketchCase = pluginPickRepairOption(value)
    const { text, sketch } = pluginDialogText()
    const selected = await openPluginDialog({
      title: text[sketch ? 'openPluginFolderSketch' : 'openPluginFolderFigma'],
      properties: ['openDirectory'],
    })
    if (selected.canceled || selected.filePaths.length !== 1) return { status: 'cancelled' }
    const install = folderInstallQueue.then(() => installPickedPluginFolder(selected.filePaths[0], repairSketchCase))
    folderInstallQueue = install.then(() => undefined, () => undefined)
    const entry = await install
    return { status: 'ok', ...publicPluginDirectoryGrant(entry) }
  }, false)
  register('plugins-pick-archive', async value => {
    const repairSketchCase = pluginPickRepairOption(value)
    const { text, sketch } = pluginDialogText()
    const selected = await openPluginDialog({
      title: text[sketch ? 'openPluginArchiveSketch' : 'openPluginArchiveFigma'],
      properties: ['openFile'],
      filters: [{ name: text.pluginArchiveFilter, extensions: ['zip', 'figma', 'sketchplugin', 'nativeplugin'] }],
    })
    if (selected.canceled || selected.filePaths.length !== 1) return { status: 'cancelled' }
    const install = folderInstallQueue.then(() => installPickedPluginArchive(selected.filePaths[0], repairSketchCase))
    folderInstallQueue = install.then(() => undefined, () => undefined)
    const entry = await install
    return { status: 'ok', ...publicPluginDirectoryGrant(entry) }
  }, false)
  register('plugins-list', async value => {
    if (value !== undefined) throw new Error('Unexpected arguments')
    if (safeMode) return { status: 'ok', plugins: [], safeMode: true }
    await loadDeclaredPlugins()
    return { status: 'ok', plugins: localPlugins.map(publicDeclaredPlugin) }
  }, false)
  register('plugins-set-enabled', async value => {
    const { grant, enabled } = record(value, ['grant', 'enabled'])
    if (typeof grant !== 'string' || !/^[0-9a-f-]{36}$/.test(grant) || typeof enabled !== 'boolean') {
      throw Object.assign(new Error('Invalid plugin enabled state.'), { code: 'PLUGIN_ENABLE_INVALID' })
    }
    const change = folderInstallQueue.then(async () => {
      const target = pluginDirectoryHost().declaredRemovalTarget(grant)
      if (isDisabled(target.id) === !enabled) return { status: 'ok', disabled: !enabled }
      if (activeStorageGrant?.pluginId === target.id || activeUiPluginId === target.id ||
          [...openingUiGrants.values()].includes(target.id) || [...nativeSessions.values()].some(session => session.pluginId === target.id)) {
        throw Object.assign(new Error('Stop the running plugin before changing its enabled state.'), { code: 'PLUGIN_ENABLE_BUSY' })
      }
      changingIds.add(target.id)
      try {
        await saveEnabledState(target.id, enabled)
        if (!enabled && pendingPluginLaunch === grant) pendingPluginLaunch = null
      } finally { changingIds.delete(target.id) }
      // Refresh after any scan that was already in flight, so its snapshot
      // cannot restore an obsolete enabled state in the panel/menu.
      await pluginScan
      await loadDeclaredPlugins()
      return { status: 'ok', disabled: !enabled }
    })
    folderInstallQueue = change.then(() => undefined, () => undefined)
    return change
  }, false)
  register('plugins-remove', async value => {
    const { grant } = record(value, ['grant'])
    if (typeof grant !== 'string' || !/^[0-9a-f-]{36}$/.test(grant)) {
      throw Object.assign(new Error('The selected plugin cannot be removed.'), { code: 'PLUGIN_REMOVE_INVALID' })
    }
    const removal = folderInstallQueue.then(async () => {
      const target = pluginDirectoryHost().declaredRemovalTarget(grant)
      const nativeBusy = [...nativeSessions.values()].some(session => session.grant === grant)
      if (pluginStorage.isScopeActive(target.storageScope) || activeUiGrant === grant || openingUiGrants.has(grant) || nativeBusy) {
        throw Object.assign(new Error('Stop the running plugin before removing it.'), { code: 'PLUGIN_REMOVE_BUSY' })
      }
      await removeLocalPluginFolder(target.root, { profileRoot: getProfileRoot(), expectedId: target.id })
      await saveEnabledState(target.id, true).catch(() => { reportHostError('plugin-enabled-state') })
      if (pendingPluginLaunch === grant) pendingPluginLaunch = null
      const profile = getProfileRoot()
      try {
        purgeNativePluginState(target.id, {
          storagePath: path.join(profile, 'native-plugin-storage.json'),
        })
      } catch { reportHostError('plugin-storage-purge') }
      await pluginStorage.purgeScope(target.storageScope).catch(() => { reportHostError('plugin-storage-purge') })
      await loadDeclaredPlugins()
      return { id: target.id, name: target.name }
    })
    folderInstallQueue = removal.then(() => undefined, () => undefined)
    const removed = await removal
    return { status: 'ok', id: removed.id, name: removed.name }
  }, false)
  register('plugins-reveal', async value => {
    const { grant } = record(value, ['grant'])
    if (safeMode) throw Object.assign(new Error('Plugins are disabled in Safe Mode.'), { code: 'PLUGIN_SAFE_MODE' })
    if (typeof grant !== 'string' || !/^[0-9a-f-]{36}$/.test(grant)) {
      throw Object.assign(new Error('The selected plugin cannot be revealed.'), { code: 'PLUGIN_REVEAL_INVALID' })
    }
    const target = pluginDirectoryHost().declaredRemovalTarget(grant)
    if (typeof shell?.showItemInFolder === 'function') {
      shell.showItemInFolder(target.root)
      return { status: 'ok' }
    }
    if (typeof shell?.openPath === 'function') {
      const failure = await shell.openPath(target.root)
      if (failure) throw new Error('Could not reveal the local plugin folder')
      return { status: 'ok' }
    }
    throw new Error('Revealing the local plugin folder is unavailable')
  }, false)
  register('plugins-show-folder', async value => {
    if (value !== undefined) throw new Error('Unexpected arguments')
    const directory = path.join(getProfileRoot(), 'plugins')
    await mkdir(directory, { recursive: true })
    if (typeof shell?.openPath === 'function') {
      const failure = await shell.openPath(directory)
      if (failure) throw new Error('Could not open the local plugins folder')
    } else if (typeof shell?.showItemInFolder === 'function') {
      shell.showItemInFolder(directory)
    } else {
      throw new Error('Opening the local plugins folder is unavailable')
    }
    return { status: 'ok' }
  }, false)
  register('plugins-catalog', async value => {
    const { source } = record(value, ['source'])
    return { status: 'ok', ...await pluginCatalogHost().list({ source }) }
  }, false)
  register('plugins-install-catalog', async value => {
    const { source, id } = record(value, ['source', 'id'])
    const install = folderInstallQueue.then(async () => {
      const installed = await pluginCatalogHost().install({ source, id }, {
        beforeCommit: ({ pluginId, targetPath }) => {
          const targetReal = path.resolve(targetPath)
          const grantInfo = grant => {
            if (typeof grant !== 'string' || !grant) return null
            try { return pluginDirectoryHost().grantInstallIdentity(grant) } catch { return null }
          }
          const matchesTarget = grant => {
            const info = grantInfo(grant)
            if (!info) return false
            return info.pluginId === pluginId || path.resolve(info.root) === targetReal
          }
          const activeStorageGrant = pluginStorage.activeGrant?.()
          if (matchesTarget(activeUiGrant) || matchesTarget(activeStorageGrant) ||
              [...nativeSessions.values()].some(session => matchesTarget(session.grant))) {
            throw catalogError('PLUGIN_CATALOG_BUSY')
          }
        },
      })
      await loadDeclaredPlugins()
      return installed
    })
    folderInstallQueue = install.then(() => undefined, () => undefined)
    const installed = await install
    return { status: 'ok', source: installed.source, id: installed.id, pluginId: installed.pluginId, name: installed.name }
  }, false)
  async function maybeRepairLegacyGrant(grant, source = 'sketch') {
    if (typeof grant !== 'string' || !grant) return null
    const pluginsDir = path.join(getProfileRoot(), 'plugins')
    let candidate
    try {
      candidate = source === 'figma'
        ? await pluginDirectoryHost().legacyFigmaCatalogRepairCandidate(grant, pluginsDir)
        : await pluginDirectoryHost().legacySketchCatalogRepairCandidate(grant, pluginsDir)
    } catch {
      return null
    }
    if (!candidate) return null
    const existingFlight = legacyRepairInFlight.get(candidate.catalogId)
    if (existingFlight) {
      const done = await existingFlight
      if (!done?.plugin) return null
      return pluginDirectoryHost().refreshDeclaredGrantInPlace(grant, done.plugin)
    }
    if (legacyRepairAttempted.has(candidate.catalogId)) return null
    legacyRepairAttempted.add(candidate.catalogId)
    const work = folderInstallQueue.then(async () => {
      try {
        const host = pluginCatalogHost()
        const repair = source === 'figma' ? host.repairLegacyFigmaBuiltBundle : host.repairLegacySketchResources
        const result = await repair.call(host, {
          id: candidate.catalogId,
          expectedManifestId: candidate.expectedManifestId,
        })
        if (!result?.repaired || !result.plugin) return null
        return result
      } catch {
        return null
      }
    })
    folderInstallQueue = work.then(() => undefined, () => undefined)
    legacyRepairInFlight.set(candidate.catalogId, work)
    let result = null
    try {
      result = await work
    } finally {
      if (legacyRepairInFlight.get(candidate.catalogId) === work) {
        legacyRepairInFlight.delete(candidate.catalogId)
      }
    }
    if (!result?.repaired || !result.plugin) return null
    const refreshed = pluginDirectoryHost().refreshDeclaredGrantInPlace(grant, result.plugin)
    if (!refreshed) return null
    localPlugins = localPlugins.map(item => (item.grant === grant
      ? {
          ...item,
          name: result.plugin.name,
          displayName: result.plugin.name,
          manifestText: refreshed.manifestText,
          ...(refreshed.sketchFiles ? { sketchFiles: refreshed.sketchFiles } : {}),
          ...(refreshed.sketchResources ? { sketchResources: refreshed.sketchResources } : {}),
        }
      : item))
    const target = getWindow()
    if (target && !target.isDestroyed()) {
      target.webContents.send('design-desktop:plugins-changed', { changed: true })
    }
    return refreshed
  }
  register('plugins-read', async value => {
    record(value, ['grant', 'paths'])
    const repaired = await maybeRepairLegacyGrant(value.grant)
    let requestedPaths = value.paths
    if (repaired && Array.isArray(repaired.sketchFiles) && repaired.sketchFiles.length > 0 && Array.isArray(value.paths)) {
      const declaredSet = new Set(repaired.sketchFiles)
      const overlapping = value.paths.filter(item => typeof item === 'string' && declaredSet.has(item))
      requestedPaths = overlapping.length > 0 ? overlapping : repaired.sketchFiles.slice(0, 2)
    }
    let result
    try {
      result = await pluginDirectoryHost().read(value.grant, requestedPaths)
    } catch (error) {
      if ((error?.code !== 'PLUGIN_SOURCE_UNSUPPORTED' && error?.code !== 'PLUGIN_FILE_MISSING') ||
          !await maybeRepairLegacyGrant(value.grant, 'figma')) throw error
      result = await pluginDirectoryHost().read(value.grant, requestedPaths)
    }
    return {
      status: 'ok',
      ...result,
      ...(repaired ? {
        manifestText: repaired.manifestText,
        sketchFiles: repaired.sketchFiles,
        sketchResources: repaired.sketchResources,
        ...(repaired.sketchCommandIndex ? { sketchCommandIndex: repaired.sketchCommandIndex } : {}),
        ...(repaired.sketchCommandSubset ? { sketchCommandSubset: repaired.sketchCommandSubset } : {}),
      } : {}),
    }
  }, false)
  register('plugins-read-resources', async value => {
    record(value, ['grant', 'paths'])
    return { status: 'ok', ...await pluginDirectoryHost().readResources(value.grant, value.paths) }
  }, false)
  function requestNativeHost(session, method, params) {
    return new Promise((resolve, reject) => {
      const win = getWindow()
      if (!win || win.isDestroyed() || win.webContents !== session.webContents) {
        reject(Object.assign(new Error('Native plugin host bridge is unavailable'), { code: 'NATIVE_HOST_ERROR' }))
        return
      }
      const id = randomUUID()
      const timer = setTimeout(() => {
        session.pending.delete(id)
        reject(Object.assign(new Error('Native plugin host request timed out'), { code: 'NATIVE_HOST_ERROR' }))
      }, 15_000)
      timer.unref?.()
      session.pending.set(id, { resolve, reject, timer })
      try {
        win.webContents.send('design-desktop:native-plugin-host-request', { token: session.token, id, method, params })
      } catch {
        clearTimeout(timer)
        session.pending.delete(id)
        reject(Object.assign(new Error('Native plugin host bridge is unavailable'), { code: 'NATIVE_HOST_ERROR' }))
      }
    })
  }
  register('plugins-native-run', async value => {
    const { grant, input } = record(value, ['grant', 'input'])
    if (typeof grant !== 'string') throw new Error('Invalid native plugin grant')
    pluginDirectoryHost().assertEnabled(grant)
    const win = getWindow()
    if (!win || win.isDestroyed() || !isRendererReady()) {
      throw Object.assign(new Error('Native plugin sender is not authorized'), { code: 'NATIVE_HOST_ERROR' })
    }
    const controller = new AbortController()
    let settleDone
    const done = new Promise(resolve => { settleDone = resolve })
    const session = {
      token: randomUUID(), grant, pluginId: pluginDirectoryHost().pluginId(grant), webContents: win.webContents, pending: new Map(), sendEvent: null,
      controller, done,
    }
    nativeSessions.set(session.token, session)
    try {
      const result = await pluginDirectoryHost().runNative(grant, input, {
        assertEnabled: () => assertPluginEnabled(session.pluginId),
        networkFetch: (request, domains) => pluginRuntimeNetwork.fetch(request, domains),
        hostRequest: (method, params) => requestNativeHost(session, method, params),
        onEventWriter: writer => { session.sendEvent = writer },
        signal: controller.signal,
      })
      return { status: 'ok', ...result }
    } catch (error) {
      if (error?.code === 'NATIVE_CANCELLED') {
        if (controller.signal.reason === 'disabled') {
          throw Object.assign(new Error('Native plugin stopped'), { code: 'NATIVE_PLUGIN_FAILED' })
        }
        return { status: 'cancelled' }
      }
      throw error
    } finally {
      for (const pending of session.pending.values()) {
        clearTimeout(pending.timer)
        pending.reject(Object.assign(new Error('Native plugin session ended'), { code: 'NATIVE_HOST_ERROR' }))
      }
      session.pending.clear()
      nativeSessions.delete(session.token)
      settleDone()
    }
  }, false)
  register('plugins-native-cancel', async value => {
    const { grant } = record(value, ['grant'])
    if (typeof grant !== 'string' || !/^[0-9a-f-]{36}$/.test(grant)) throw new Error('Invalid native plugin grant')
    const sessions = [...nativeSessions.values()].filter(session => session.grant === grant)
    for (const session of sessions) session.controller.abort()
    await Promise.all(sessions.map(session => session.done))
    return { status: 'ok' }
  }, false)
  register('plugins-native-host-response', async value => {
    const { token, id, ok, result, error, code } = record(value, ['token', 'id', 'ok', 'result', 'error', 'code'])
    if (typeof token !== 'string' || typeof id !== 'string' || typeof ok !== 'boolean') {
      throw new Error('Invalid native plugin host response')
    }
    const session = nativeSessions.get(token)
    const win = getWindow()
    if (!session || !win || win.isDestroyed() || win.webContents !== session.webContents) {
      throw new Error('Native plugin session is not active')
    }
    const pending = session.pending.get(id)
    if (!pending) throw new Error('Unknown native plugin host request')
    session.pending.delete(id)
    clearTimeout(pending.timer)
    if (ok) pending.resolve(result === undefined ? null : result)
    else {
      const errorCode = typeof code === 'string' && /^[A-Z][A-Z0-9_]{0,63}$/.test(code) ? code : 'NATIVE_HOST_ERROR'
      pending.reject(Object.assign(new Error(typeof error === 'string' ? error.slice(0, 300) : 'Native plugin host request failed'), { code: errorCode }))
    }
    return { status: 'ok' }
  }, false)
  register('plugins-native-event', async value => {
    const { token, event, payload } = record(value, ['token', 'event', 'payload'])
    if (typeof token !== 'string' || typeof event !== 'string' || !event || event.length > 80) {
      throw new Error('Invalid native plugin event')
    }
    const session = nativeSessions.get(token)
    if (!session || typeof session.sendEvent !== 'function') throw new Error('Native plugin session is not active')
    assertPluginEnabled(session.pluginId)
    session.sendEvent(event, payload ?? null)
    return { status: 'ok' }
  }, false)
  register('plugins-compile-source', async value => {
    const { source } = record(value, ['source'])
    return { status: 'ok', script: await compilePluginTypeScript(source) }
  }, false)
  register('plugins-storage-begin', async value => {
    const { source } = record(value, ['source'])
    const token = pluginStorage.begin(source)
    activeStorageGrant = { token, pluginId: pluginDirectoryHost().pluginId(source.folderGrant) }
    return { status: 'ok', token }
  }, false)
  register('plugins-storage-call', async value => {
    const { token, operation } = record(value, ['token', 'operation'])
    if (activeStorageGrant?.token === token) assertPluginEnabled(activeStorageGrant.pluginId)
    return { status: 'ok', value: await pluginStorage.call(token, operation) }
  }, false)
  register('plugins-storage-end', async value => {
    const { token } = record(value, ['token'])
    pluginStorage.end(token)
    if (activeStorageGrant?.token === token) activeStorageGrant = null
    return { status: 'ok' }
  }, false)
  register('plugins-fetch', async value => {
    record(value, ['grant', 'url', 'method', 'headers', 'body'])
    const allowedDomains = value.grant !== undefined
      ? pluginDirectoryHost().allowedDomains(value.grant)
      : []
    const response = await pluginRuntimeNetwork.fetch(value, allowedDomains)
    if (value.grant !== undefined) pluginDirectoryHost().assertEnabled(value.grant)
    return { status: 'ok', response }
  }, false)
  register('plugins-ui-open', async value => {
    // Host-owned policy: never accept caller-supplied allowedDomains. Derive strictly from grant manifest.
    record(value, ['html', 'width', 'height', 'title', 'visible', 'grant', 'themeColors', 'pluginId'])
    if (value.pluginId !== undefined && (typeof value.pluginId !== 'string' || !value.pluginId || value.pluginId.length > 128 || /[\u0000-\u001f\u007f]/.test(value.pluginId))) {
      throw new Error('Plugin UI plugin id is invalid')
    }
    if (value.visible !== undefined && typeof value.visible !== 'boolean') {
      throw new Error('Plugin UI visibility must be boolean')
    }
    if (value.themeColors !== undefined && typeof value.themeColors !== 'boolean') {
      throw new Error('Plugin UI themeColors must be boolean')
    }
    const allowedDomains = value.grant !== undefined
      ? pluginDirectoryHost().allowedDomains(value.grant)
      : []
    const maxUiBytes = value.grant !== undefined
      ? pluginDirectoryHost().uiLimitBytes(value.grant)
      : PLUGIN_UI_BYTES
    const wildcardNetwork = hasWildcardAllowedDomain(allowedDomains)
    const pluginId = pluginDirectoryHost().pluginId(value.grant)
    if (typeof value.grant === 'string') openingUiGrants.set(value.grant, pluginId)
    try {
      await pluginUiHost().open({
        html: value.html,
        width: value.width,
        height: value.height,
        title: value.title,
        visible: value.visible,
        themeColors: value.themeColors === true,
        theme: getTheme?.() === 'dark' ? 'dark' : 'light',
        parent: getWindow(),
        allowedDomains,
        maxUiBytes,
        pluginId: value.pluginId,
      })
      if (value.grant !== undefined) {
        try { assertPluginEnabled(pluginId) }
        catch (error) { pluginUiHost().close(); throw error }
      }
      activeUiGrant = typeof value.grant === 'string' ? value.grant : null
      activeUiPluginId = pluginId
    } catch (error) {
      activeUiGrant = null
      activeUiPluginId = null
      const known = new Set([
        'PLUGIN_DISABLED', 'PLUGIN_UI_LOAD_FAILED', 'PLUGIN_UI_NAVIGATION_BLOCKED', 'PLUGIN_UI_LOAD_TIMEOUT', 'PLUGIN_UI_TOO_LARGE',
      ])
      const code = typeof error?.code === 'string' && known.has(error.code) ? error.code : 'PLUGIN_UI_LOAD_FAILED'
      reportHostError('plugin-ui-load')
      return resultError({ code }, getInterfaceLocale?.() === 'en' ? 'en' : 'zh-CN')
    } finally { openingUiGrants.delete(value.grant) }
    return wildcardNetwork
      ? { status: 'ok', warning: 'PLUGIN_NETWORK_WILDCARD_UNSUPPORTED' }
      : { status: 'ok' }
  }, false)
  register('plugins-ui-post', async value => {
    record(value, ['pluginMessage', 'pluginId'])
    if (value.pluginId !== undefined && (typeof value.pluginId !== 'string' || !value.pluginId || value.pluginId.length > 128 || /[\u0000-\u001f\u007f]/.test(value.pluginId))) {
      throw new Error('Plugin UI plugin id is invalid')
    }
    assertPluginEnabled(activeUiPluginId)
    pluginUiHost().post(value.pluginMessage, value.pluginId)
    return { status: 'ok' }
  }, false)
  register('plugins-ui-close', async value => {
    if (value !== undefined) throw new Error('Unexpected arguments')
    activeUiGrant = null
    activeUiPluginId = null
    if (pluginUi) pluginUi.close()
    return { status: 'ok' }
  }, false)
  register('plugins-ui-resize', async value => {
    const { width, height } = record(value, ['width', 'height'])
    if (!Number.isFinite(width) || !Number.isFinite(height)) throw new Error('Plugin UI size must be finite')
    assertPluginEnabled(activeUiPluginId)
    pluginUi?.resize(width, height)
    return { status: 'ok' }
  }, false)
  register('plugins-ui-visible', async value => {
    const { visible } = record(value, ['visible'])
    if (typeof visible !== 'boolean') throw new Error('Plugin UI visibility must be boolean')
    assertPluginEnabled(activeUiPluginId)
    pluginUi?.setVisible(visible)
    return { status: 'ok' }
  }, false)

  function flushPluginLaunch() {
    const win = getWindow()
    if (!pendingPluginLaunch || !win || win.isDestroyed() || !isRendererReady()) return
    const grant = pendingPluginLaunch
    pendingPluginLaunch = null
    if (!localPlugins.some(plugin => plugin.grant === grant && !isDisabled(plugin.id))) return
    win.webContents.send('design-desktop:plugin-launch', { grant })
  }

  function launchDeclaredPlugin(grant) {
    if (safeMode) return
    const plugin = localPlugins.find(entry => entry.grant === grant)
    if (!plugin || isDisabled(plugin.id)) return
    if (plugin.native !== true && (plugin.pluginLayout ?? declaredPluginEcosystem(plugin)) !== pluginEcosystemForInterfaceMode(getInterfaceMode?.())) return
    if (isClosingOrQuitting()) return
    pendingPluginLaunch = grant
    sendCommand('plugins')
    flushPluginLaunch()
  }

  if (typeof ipcMain.on === 'function') {
    ipcMain.on('design-desktop:plugins-exec', (event, value) => {
      try {
        const win = getWindow()
        const deny = () => Object.assign(new Error('Plugin process sender is not authorized'), { code: 'PLUGIN_PROCESS_DENIED' })
        if (!win || win.isDestroyed() || !isRendererReady()) throw deny()
        try { assertSender(event, win) } catch { throw deny() }
        const params = record(value, ['grant', 'file', 'args', 'cwd', 'timeoutMs', 'input', 'encoding'])
        const result = pluginDirectoryHost().exec(params.grant, params)
        event.returnValue = { status: 'ok', result }
      } catch (error) {
        const code = typeof error?.code === 'string' && /^[A-Z][A-Z0-9_]{0,63}$/.test(error.code)
          ? error.code
          : 'PLUGIN_PROCESS_FAILED'
        const safe = resultError({ code }, getInterfaceLocale?.() === 'en' ? 'en' : 'zh-CN')
        event.returnValue = { status: 'error', code: safe.code, message: safe.message }
      }
    })
  }

  return {
    safeMode,
    getLocalPlugins: () => safeMode ? [] : localPlugins.filter(plugin => !isDisabled(plugin.id)),
    loadDeclaredPlugins,
    flushPluginLaunch,
    launchDeclaredPlugin,
    onInterfaceModeChanged() {
      pendingPluginLaunch = null
      activeUiGrant = null
      activeUiPluginId = null
      if (pluginUi) pluginUi.close()
    },
    clearStorage: () => { activeStorageGrant = null; pluginStorage.clear() },
    onWindowClosed() {
      for (const session of nativeSessions.values()) {
        session.controller.abort()
        for (const pending of session.pending.values()) {
          clearTimeout(pending.timer)
          pending.reject(Object.assign(new Error('Native plugin session ended'), { code: 'NATIVE_HOST_ERROR' }))
        }
        session.pending.clear()
      }
      nativeSessions.clear()
      activeUiGrant = null
      activeUiPluginId = null
      if (pluginUi) pluginUi.close()
      if (pluginDirectories) pluginDirectories.clear()
      activeStorageGrant = null
      pluginStorage.clear()
      pendingPluginLaunch = null
    },
    closeWatcher() {
      if (pluginWatcherClosePromise) return pluginWatcherClosePromise
      pluginWatcherClosed = true
      pluginCatalogWatcher?.close()
      // Stop new scans first, then finish their asynchronous registry writes
      // before callers remove the local profile or close its database.
      pluginWatcherClosePromise = (async () => {
        try { await pluginScan } catch { reportHostError('plugin-scan') }
        await pluginStorage.flush()
      })()
      return pluginWatcherClosePromise
    },
  }
}
