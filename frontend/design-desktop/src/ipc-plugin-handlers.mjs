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
import { assertSender, record, resultError, validHandle } from './security.mjs'
import { SQLITE_OFFTHREAD_BYTES } from './workspace-sqlite-worker-host.mjs'
import { createHostErrorReporter } from './host-error-log.mjs'
import { declaredPluginEcosystem, pluginEcosystemForInterfaceMode, pluginEcosystemMatchesLayout, pluginIdentityKey } from './plugin-ecosystem.mjs'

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
    ...(plugin.disabled ? { disabled: true } : {}),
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
  let pendingPluginLaunchCommand = null
  let pluginCatalog = null
  let activeUiGrant = null
  let activeUiPluginId = null
  let activeUiEcosystem = null
  const activeUiSessions = new Map()
  let activeUiSequence = 0
  let uiOpenSequence = 0
  let interfaceModeEpoch = 0
  const openingUiGrants = new Map()
  let activeStorageGrant = null
  const changingIds = new Set()
  let folderInstallQueue = Promise.resolve()
  const legacyRepairAttempted = new Set()
  const legacyRepairInFlight = new Map()
  let legacyCommit = null
  const pluginRuntimeNetwork = createPluginRuntimeNetwork()
  const nativeSessions = new Map()

  function activeUiKey(grant, pluginId) {
    if (typeof grant === 'string' && grant) return `grant:${grant}`
    if (typeof pluginId === 'string' && pluginId) return `plugin:${pluginId}`
    return 'default'
  }
  function syncActiveUiSummary() {
    let latest = null
    for (const entry of activeUiSessions.values()) {
      if (!latest || entry.sequence > latest.sequence) latest = entry
    }
    activeUiGrant = latest?.grant ?? null
    activeUiPluginId = latest?.pluginId ?? null
    activeUiEcosystem = latest?.ecosystem ?? null
  }
  function activeUiHasPlugin(pluginId, ecosystem = null) {
    if (typeof pluginId !== 'string' || !pluginId) return false
    for (const entry of activeUiSessions.values()) {
      if (entry.pluginId === pluginId && (!ecosystem || !entry.ecosystem || entry.ecosystem === ecosystem)) return true
    }
    return false
  }
  function activeUiHasGrant(grant) {
    if (typeof grant !== 'string' || !grant) return false
    for (const entry of activeUiSessions.values()) if (entry.grant === grant) return true
    return false
  }
  function closeActiveUiEntries(match) {
    const closed = []
    for (const [key, entry] of [...activeUiSessions]) {
      if (match && !match(entry, key)) continue
      activeUiSessions.delete(key)
      try { pluginUi?.close(key) } catch { reportHostError('plugin-ui-close') }
      closed.push(entry)
    }
    if (closed.length) syncActiveUiSummary()
    return closed
  }
  function abortNativeSessions(match, reason = undefined) {
    const sessions = []
    for (const session of nativeSessions.values()) {
      if (match && !match(session)) continue
      sessions.push(session)
      try { session.controller.abort(reason) } catch { /* Session teardown must stay best effort. */ }
    }
    return sessions
  }
  const pluginCatalogNetwork = catalogNetwork ?? createPluginRuntimeNetwork({
    maxBodyBytes: PLUGIN_ZIP_BYTES,
    timeoutMs: 20000,
    maxRedirects: 3,
  })

  // Independent atomic markers avoid lost updates between detached local
  // windows sharing a profile. Hash (ecosystem, id) so cross-layout same-id
  // plugins stay isolated while legacy unscoped markers still fail closed.
  const legacyDisabledMarker = id => path.join(getProfileRoot(), `plugin-disabled-${createHash('sha256').update(id).digest('hex')}`)
  const scopedDisabledMarker = (ecosystem, id) => path.join(getProfileRoot(), `plugin-disabled-${createHash('sha256').update(pluginIdentityKey(ecosystem, id)).digest('hex')}`)
  function enabledStateError() {
    return Object.assign(new Error('Could not read or save the local plugin enabled state.'), { code: 'PLUGIN_ENABLE_STATE' })
  }
  function markerExists(markerPath) {
    try {
      // Any object occupying the marker path fails closed; no symlink reads.
      lstatSync(markerPath)
      return true
    } catch (error) {
      if (error?.code === 'ENOENT') return false
      throw enabledStateError()
    }
  }
  function isDisabled(id, ecosystem = null) {
    if (!id) return false
    if (changingIds.has(id) || (ecosystem && changingIds.has(pluginIdentityKey(ecosystem, id)))) return true
    if (ecosystem && markerExists(scopedDisabledMarker(ecosystem, id))) return true
    return markerExists(legacyDisabledMarker(id))
  }
  function assertPluginEnabled(id, ecosystem = null) {
    if (id && isDisabled(id, ecosystem)) throw Object.assign(new Error('This plugin is disabled.'), { code: 'PLUGIN_DISABLED' })
  }
  function assertGrantLayout(grant) {
    if (typeof grant !== 'string' || !grant) return
    pluginDirectoryHost().assertEnabled(grant)
    const ecosystem = pluginDirectoryHost().grantEcosystem(grant)
    if (ecosystem && !pluginEcosystemMatchesLayout(ecosystem, currentLayoutEcosystem())) {
      throw Object.assign(new Error('This plugin belongs to another editor layout.'), { code: 'PLUGIN_LAYOUT_MISMATCH' })
    }
  }
  async function saveEnabledState(id, enabled, ecosystem = 'figma') {
    try {
      const scoped = scopedDisabledMarker(ecosystem, id)
      if (!enabled) {
        await writeFileAtomic(scoped, '', { mode: 0o600 })
        return
      }
      await rm(scoped, { force: true })
      const legacy = legacyDisabledMarker(id)
      let legacyStat = null
      try { legacyStat = lstatSync(legacy) } catch (error) {
        if (error?.code !== 'ENOENT') throw error
      }
      if (legacyStat) {
        if (legacyStat.isFile()) {
          for (const plugin of localPlugins) {
            const siblingEcosystem = declaredPluginEcosystem(plugin)
            if (plugin.id === id && siblingEcosystem !== ecosystem) {
              await writeFileAtomic(scopedDisabledMarker(siblingEcosystem, id), '', { mode: 0o600 })
            }
          }
        }
        await rm(legacy, { force: true })
      }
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
      assertGrantLayout(grant)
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
    // Neither a watch event nor an explicit list may publish the temporary
    // gap between folder renames or rotate the grant before its refresh.
    if (legacyCommit) return legacyCommit.then(loadDeclaredPlugins)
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
        ...plugin, disabled: isDisabled(plugin.id, declaredPluginEcosystem(plugin)),
      }))
      const changed = next.length !== localPlugins.length || next.some((plugin, index) => plugin.grant !== localPlugins[index]?.grant || plugin.disabled !== localPlugins[index]?.disabled)
      localPlugins = next
      // Another detached document window may have changed the shared marker.
      // Reject any new host call immediately and close active local sessions.
      const denied = (id, ecosystem = null) => !!id && isDisabled(id, ecosystem)
      if (pendingPluginLaunch && denied(pluginDirectoryHost().pluginId(pendingPluginLaunch), pluginDirectoryHost().grantEcosystem(pendingPluginLaunch))) {
        pendingPluginLaunch = null
        pendingPluginLaunchCommand = null
      }
      if (denied(activeStorageGrant?.pluginId, activeStorageGrant?.ecosystem)) {
        activeStorageGrant = null
        pluginStorage.clear()
      }
      closeActiveUiEntries(entry => denied(entry.pluginId, entry.ecosystem))
      for (const session of nativeSessions.values()) if (denied(session.pluginId, 'native')) {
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
        if (channel === 'design-desktop:plugin-ui-closed') {
          const key = typeof value?.pluginKey === 'string' ? value.pluginKey : null
          if (key) activeUiSessions.delete(key)
          else if (typeof value?.pluginId === 'string' && value.pluginId) {
            for (const [entryKey, entry] of [...activeUiSessions]) {
              if (entry.pluginId === value.pluginId) activeUiSessions.delete(entryKey)
            }
          } else activeUiSessions.clear()
          syncActiveUiSummary()
        } else if (activeUiPluginId && isDisabled(activeUiPluginId, activeUiEcosystem)) return
        const win = getWindow()
        const outgoing = channel === 'design-desktop:plugin-ui-closed' ? { closed: true } : value
        if (win && !win.isDestroyed()) win.webContents.send(channel, outgoing)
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
  async function stopPluginRuntimeForOverwrite({ pluginId, ecosystem = null, previousId, previousRoot }) {
    const ids = new Set([pluginId, previousId].filter(value => typeof value === 'string' && value))
    const matchesEcosystem = candidateEcosystem => !ecosystem || !candidateEcosystem || candidateEcosystem === ecosystem
    const matches = (candidateId, candidateGrant, candidateEcosystem = null) => {
      if (typeof candidateId === 'string' && ids.has(candidateId) && matchesEcosystem(candidateEcosystem)) return true
      if (typeof candidateGrant === 'string') {
        const entry = localPlugins.find(plugin => plugin.grant === candidateGrant)
        if (entry && ids.has(entry.id) && matchesEcosystem(declaredPluginEcosystem(entry))) return true
      }
      if (typeof previousRoot === 'string' && previousRoot && candidateGrant) {
        try {
          const info = pluginDirectoryHost().grantInstallIdentity(candidateGrant)
          if (info && path.resolve(info.root) === path.resolve(previousRoot)) return true
        } catch { /* Grant already rotated or invalid. */ }
      }
      return false
    }
    if (pendingPluginLaunch) {
      const pendingEntry = localPlugins.find(plugin => plugin.grant === pendingPluginLaunch)
      if (pendingEntry && ids.has(pendingEntry.id) && matchesEcosystem(declaredPluginEcosystem(pendingEntry))) {
        pendingPluginLaunch = null
        pendingPluginLaunchCommand = null
      }
    }
    if (activeStorageGrant && ids.has(activeStorageGrant.pluginId) && matchesEcosystem(activeStorageGrant.ecosystem)) {
      activeStorageGrant = null
      pluginStorage.clear()
    }
    for (const [grant, opening] of [...openingUiGrants]) {
      const openingId = typeof opening === 'string' ? opening : opening?.pluginId
      const openingEco = typeof opening === 'string' ? null : opening?.ecosystem
      if (matches(openingId, grant, openingEco)) openingUiGrants.delete(grant)
    }
    closeActiveUiEntries(entry => matches(entry.pluginId, entry.grant, entry.ecosystem) || (typeof previousRoot === 'string' && previousRoot && (() => {
      if (!entry.grant) return false
      try {
        const info = pluginDirectoryHost().grantInstallIdentity(entry.grant)
        return Boolean(info && path.resolve(info.root) === path.resolve(previousRoot))
      } catch { return false }
    })()))
    const sessions = abortNativeSessions(session => matches(session.pluginId, session.grant, 'native'), 'overwrite')
    if (sessions.length) await Promise.allSettled(sessions.map(session => session.done))
  }
  async function finishLocalInstall(installed) {
    // Re-importing over a running plugin has already stopped its sessions; a
    // fresh grant revokes stale renderer grants and forces menu/cache refresh
    // even when only script files changed and manifest text stayed identical.
    const ecosystem = installed.ecosystem ?? null
    pluginDirectoryHost().invalidateDeclared(installed.pluginId, ecosystem)
    if (installed.previousId && installed.previousId !== installed.pluginId) {
      pluginDirectoryHost().invalidateDeclared(installed.previousId, ecosystem)
    }
    await loadDeclaredPlugins()
    const matchesInstalled = plugin => plugin.id === installed.pluginId && (!ecosystem || declaredPluginEcosystem(plugin) === ecosystem)
    let entry = localPlugins.find(matchesInstalled)
    if (!entry) {
      // An initial startup scan may have started before the copy committed.
      await loadDeclaredPlugins()
      entry = localPlugins.find(matchesInstalled)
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
  function currentLayoutEcosystem() {
    return getInterfaceMode?.() === 'sketch' ? 'sketch' : 'figma'
  }
  async function installPickedPluginFolder(sourcePath, repairSketchCase) {
    const installed = await installLocalPluginFolder(sourcePath, {
      profileRoot: getProfileRoot(),
      repairSketchCase,
      expectedLayout: currentLayoutEcosystem(),
      beforeCommit: info => stopPluginRuntimeForOverwrite(info),
    })
    return finishLocalInstall(installed)
  }
  async function installPickedPluginArchive(sourcePath, repairSketchCase) {
    const installed = await installLocalPluginArchive(sourcePath, {
      profileRoot: getProfileRoot(),
      repairSketchCase,
      expectedLayout: currentLayoutEcosystem(),
      beforeCommit: info => stopPluginRuntimeForOverwrite(info),
    })
    return finishLocalInstall(installed)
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
    if (!validHandle(grant) || typeof enabled !== 'boolean') {
      throw Object.assign(new Error('Invalid plugin enabled state.'), { code: 'PLUGIN_ENABLE_INVALID' })
    }
    const change = folderInstallQueue.then(async () => {
      const target = pluginDirectoryHost().declaredRemovalTarget(grant)
      const targetKey = pluginIdentityKey(target.ecosystem, target.id)
      if (isDisabled(target.id, target.ecosystem) === !enabled) return { status: 'ok', disabled: !enabled }
      const storageBusy = activeStorageGrant?.pluginId === target.id && (!activeStorageGrant.ecosystem || activeStorageGrant.ecosystem === target.ecosystem)
      const openingBusy = [...openingUiGrants.values()].some(opening => {
        const id = typeof opening === 'string' ? opening : opening?.pluginId
        const eco = typeof opening === 'string' ? null : opening?.ecosystem
        return id === target.id && (!eco || eco === target.ecosystem)
      })
      const nativeBusy = target.ecosystem === 'native' && [...nativeSessions.values()].some(session => session.pluginId === target.id)
      if (storageBusy || activeUiHasPlugin(target.id, target.ecosystem) || openingBusy || nativeBusy) {
        throw Object.assign(new Error('Stop the running plugin before changing its enabled state.'), { code: 'PLUGIN_ENABLE_BUSY' })
      }
      changingIds.add(targetKey)
      try {
        await saveEnabledState(target.id, enabled, target.ecosystem)
        if (!enabled && pendingPluginLaunch === grant) {
          pendingPluginLaunch = null
          pendingPluginLaunchCommand = null
        }
      } finally { changingIds.delete(targetKey) }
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
    if (!validHandle(grant)) {
      throw Object.assign(new Error('The selected plugin cannot be removed.'), { code: 'PLUGIN_REMOVE_INVALID' })
    }
    const removal = folderInstallQueue.then(async () => {
      const target = pluginDirectoryHost().declaredRemovalTarget(grant)
      const nativeBusy = [...nativeSessions.values()].some(session => session.grant === grant)
      if (pluginStorage.isScopeActive(target.storageScope) || activeUiHasGrant(grant) || activeUiHasPlugin(target.id, target.ecosystem) ||
          openingUiGrants.has(grant) || nativeBusy) {
        throw Object.assign(new Error('Stop the running plugin before removing it.'), { code: 'PLUGIN_REMOVE_BUSY' })
      }
      await removeLocalPluginFolder(target.root, { profileRoot: getProfileRoot(), expectedId: target.id, expectedEcosystem: target.ecosystem })
      await saveEnabledState(target.id, true, target.ecosystem).catch(() => { reportHostError('plugin-enabled-state') })
      if (pendingPluginLaunch === grant) {
        pendingPluginLaunch = null
        pendingPluginLaunchCommand = null
      }
      const profile = getProfileRoot()
      if (target.ecosystem === 'native') {
        try {
          purgeNativePluginState(target.id, {
            storagePath: path.join(profile, 'native-plugin-storage.json'),
          })
        } catch { reportHostError('plugin-storage-purge') }
      }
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
    if (!validHandle(grant)) {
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
    if (source !== currentLayoutEcosystem()) {
      throw Object.assign(new Error('This plugin is for another editor layout.'), { code: 'PLUGIN_INSTALL_LAYOUT_MISMATCH' })
    }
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
            return (info.pluginId === pluginId && info.ecosystem === source) || path.resolve(info.root) === targetReal
          }
          const activeStorageGrant = pluginStorage.activeGrant?.()
          const activeUiBusy = [...activeUiSessions.values()].some(entry => matchesTarget(entry.grant))
          if (activeUiBusy || matchesTarget(activeStorageGrant) ||
              [...nativeSessions.values()].some(session => matchesTarget(session.grant))) {
            throw catalogError('PLUGIN_CATALOG_BUSY')
          }
        },
      })
      pluginDirectoryHost().invalidateDeclared(installed.pluginId, source)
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
        }, {
          async beforeCommit() {
            // Only serialize the local commit. Discovery and downloads do
            // not block scans. Honour any revocation by a previous scan.
            legacyCommit = work
            await pluginScan
            assertGrantLayout(grant)
            const current = pluginDirectoryHost().grantInstallIdentity(grant)
            if (pluginWatcherClosed || current?.root !== candidate.root ||
                current?.pluginId !== candidate.expectedManifestId || current?.ecosystem !== source) {
              throw catalogError('PLUGIN_CATALOG_UNUSABLE')
            }
          },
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
      if (legacyCommit === work) legacyCommit = null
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
    assertGrantLayout(value.grant)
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
    assertGrantLayout(value.grant)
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
        assertEnabled: () => assertPluginEnabled(session.pluginId, 'native'),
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
    if (!validHandle(grant)) throw new Error('Invalid native plugin grant')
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
    assertPluginEnabled(session.pluginId, 'native')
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
    const folderGrant = source && typeof source === 'object' ? source.folderGrant : undefined
    activeStorageGrant = {
      token,
      pluginId: pluginDirectoryHost().pluginId(folderGrant),
      ecosystem: pluginDirectoryHost().grantEcosystem(folderGrant),
    }
    return { status: 'ok', token }
  }, false)
  register('plugins-storage-call', async value => {
    const { token, operation } = record(value, ['token', 'operation'])
    if (activeStorageGrant?.token === token) {
      assertPluginEnabled(activeStorageGrant.pluginId, activeStorageGrant.ecosystem)
      if (activeStorageGrant.ecosystem && !pluginEcosystemMatchesLayout(activeStorageGrant.ecosystem, currentLayoutEcosystem())) {
        throw Object.assign(new Error('This plugin belongs to another editor layout.'), { code: 'PLUGIN_LAYOUT_MISMATCH' })
      }
    }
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
    if (value.grant !== undefined) assertGrantLayout(value.grant)
    const allowedDomains = value.grant !== undefined
      ? pluginDirectoryHost().allowedDomains(value.grant)
      : []
    const response = await pluginRuntimeNetwork.fetch(value, allowedDomains)
    if (value.grant !== undefined) assertGrantLayout(value.grant)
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
    if (value.grant !== undefined) assertGrantLayout(value.grant)
    const allowedDomains = value.grant !== undefined
      ? pluginDirectoryHost().allowedDomains(value.grant)
      : []
    const maxUiBytes = value.grant !== undefined
      ? pluginDirectoryHost().uiLimitBytes(value.grant)
      : PLUGIN_UI_BYTES
    const wildcardNetwork = hasWildcardAllowedDomain(allowedDomains)
    const pluginId = pluginDirectoryHost().pluginId(value.grant)
    const sessionPluginId = pluginId ?? value.pluginId ?? null
    const ecosystem = pluginDirectoryHost().grantEcosystem(value.grant)
    const grant = typeof value.grant === 'string' ? value.grant : null
    const key = activeUiKey(grant, sessionPluginId)
    const requestToken = ++uiOpenSequence
    const modeEpoch = interfaceModeEpoch
    if (grant) openingUiGrants.set(grant, { pluginId, ecosystem })
    // Re-opening the same plugin replaces its own window; other plugin
    // windows keep running. Drop only this key's stale active record first.
    if (activeUiSessions.delete(key)) syncActiveUiSummary()
    let opened = false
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
        pluginId: sessionPluginId ?? undefined,
        pluginKey: key,
        grant: grant ?? undefined,
      })
      opened = true
      if (modeEpoch !== interfaceModeEpoch) {
        try { pluginUiHost().close(key) } catch { /* Already closed by layout switch. */ }
        throw Object.assign(new Error('Editor layout changed while opening plugin UI'), { code: 'PLUGIN_UI_LOAD_FAILED' })
      }
      if (value.grant !== undefined) {
        try { assertGrantLayout(value.grant) }
        catch (error) {
          try { pluginUiHost().close(key) } catch { /* Best effort window cleanup. */ }
          throw error
        }
      }
      activeUiSessions.set(key, {
        key, grant, pluginId: sessionPluginId, ecosystem, token: requestToken, sequence: ++activeUiSequence,
      })
      syncActiveUiSummary()
    } catch (error) {
      // A failed concurrent open must never clear the grants of another plugin
      // whose window opened after this request began.
      if (activeUiSessions.get(key)?.token === requestToken) {
        activeUiSessions.delete(key)
        syncActiveUiSummary()
      }
      if (opened && error?.code !== 'PLUGIN_UI_LOAD_FAILED') {
        try { pluginUiHost().close(key) } catch { /* Best effort window cleanup. */ }
      }
      const known = new Set([
        'PLUGIN_DISABLED', 'PLUGIN_LAYOUT_MISMATCH', 'PLUGIN_UI_LOAD_FAILED', 'PLUGIN_UI_NAVIGATION_BLOCKED', 'PLUGIN_UI_LOAD_TIMEOUT', 'PLUGIN_UI_TOO_LARGE',
      ])
      const code = typeof error?.code === 'string' && known.has(error.code) ? error.code : 'PLUGIN_UI_LOAD_FAILED'
      reportHostError('plugin-ui-load')
      return resultError({ code }, getInterfaceLocale?.() === 'en' ? 'en' : 'zh-CN')
    } finally { if (grant) openingUiGrants.delete(grant) }
    return wildcardNetwork
      ? { status: 'ok', warning: 'PLUGIN_NETWORK_WILDCARD_UNSUPPORTED' }
      : { status: 'ok' }
  }, false)
  register('plugins-ui-post', async value => {
    record(value, ['pluginMessage', 'pluginId'])
    if (value.pluginId !== undefined && (typeof value.pluginId !== 'string' || !value.pluginId || value.pluginId.length > 128 || /[\u0000-\u001f\u007f]/.test(value.pluginId))) {
      throw new Error('Plugin UI plugin id is invalid')
    }
    const targetId = value.pluginId ?? activeUiPluginId
    const targetEntry = value.pluginId ? [...activeUiSessions.values()].find(entry => entry.pluginId === value.pluginId) : null
    assertPluginEnabled(targetId, targetEntry ? targetEntry.ecosystem : activeUiEcosystem)
    pluginUiHost().post(value.pluginMessage, targetId ?? undefined)
    return { status: 'ok' }
  }, false)
  register('plugins-ui-close', async value => {
    let key = null
    let pluginId = null
    let grant = null
    if (value !== undefined) {
      const request = record(value, ['pluginId', 'grant'])
      if (request.pluginId !== undefined && (typeof request.pluginId !== 'string' || !request.pluginId || request.pluginId.length > 128 || /[\u0000-\u001f\u007f]/.test(request.pluginId))) {
        throw new Error('Plugin UI plugin id is invalid')
      }
      if (request.grant !== undefined && !validHandle(request.grant)) {
        throw new Error('Plugin UI grant is invalid')
      }
      pluginId = request.pluginId ?? null
      grant = request.grant ?? null
      key = grant || pluginId ? activeUiKey(grant ?? undefined, pluginId ?? undefined) : null
    }
    if (pluginId || grant) {
      const closed = closeActiveUiEntries(entry =>
        (pluginId ? entry.pluginId === pluginId : true) &&
        (grant ? entry.grant === grant : true))
      if (!closed.length && pluginUi) {
        if (grant && !pluginId) pluginUi.close(`grant:${grant}`)
        else if (pluginId && !grant) pluginUi.close(pluginId)
      }
    } else {
      activeUiSessions.clear()
      syncActiveUiSummary()
      if (pluginUi) pluginUi.close()
    }
    return { status: 'ok' }
  }, false)
  register('plugins-ui-resize', async value => {
    const { width, height, pluginId = undefined } = record(value, ['width', 'height', 'pluginId'])
    if (pluginId !== undefined && (typeof pluginId !== 'string' || !pluginId || pluginId.length > 128 || /[\u0000-\u001f\u007f]/.test(pluginId))) {
      throw new Error('Plugin UI plugin id is invalid')
    }
    if (!Number.isFinite(width) || !Number.isFinite(height)) throw new Error('Plugin UI size must be finite')
    const targetId = pluginId ?? activeUiPluginId
    const targetEntry = pluginId ? [...activeUiSessions.values()].find(entry => entry.pluginId === pluginId) : null
    assertPluginEnabled(targetId, targetEntry ? targetEntry.ecosystem : activeUiEcosystem)
    pluginUi?.resize(width, height, targetId ?? undefined)
    return { status: 'ok' }
  }, false)
  register('plugins-ui-visible', async value => {
    const { visible, pluginId = undefined } = record(value, ['visible', 'pluginId'])
    if (pluginId !== undefined && (typeof pluginId !== 'string' || !pluginId || pluginId.length > 128 || /[\u0000-\u001f\u007f]/.test(pluginId))) {
      throw new Error('Plugin UI plugin id is invalid')
    }
    if (typeof visible !== 'boolean') throw new Error('Plugin UI visibility must be boolean')
    const targetId = pluginId ?? activeUiPluginId
    const targetEntry = pluginId ? [...activeUiSessions.values()].find(entry => entry.pluginId === pluginId) : null
    assertPluginEnabled(targetId, targetEntry ? targetEntry.ecosystem : activeUiEcosystem)
    pluginUi?.setVisible(visible, targetId ?? undefined)
    return { status: 'ok' }
  }, false)

  function flushPluginLaunch() {
    const win = getWindow()
    if (!pendingPluginLaunch || !win || win.isDestroyed() || !isRendererReady()) return
    const grant = pendingPluginLaunch
    const command = pendingPluginLaunchCommand
    pendingPluginLaunch = null
    pendingPluginLaunchCommand = null
    if (!localPlugins.some(plugin => plugin.grant === grant && !isDisabled(plugin.id, declaredPluginEcosystem(plugin)))) return
    win.webContents.send('design-desktop:plugin-launch', { grant, ...(command ? { command } : {}) })
  }

  function launchDeclaredPlugin(grant, command = undefined) {
    if (safeMode) return
    const plugin = localPlugins.find(entry => entry.grant === grant)
    const ecosystem = plugin ? declaredPluginEcosystem(plugin) : null
    if (!plugin || isDisabled(plugin.id, ecosystem)) return
    if (!pluginEcosystemMatchesLayout(ecosystem, getInterfaceMode?.())) return
    if (isClosingOrQuitting()) return
    if (command !== undefined && (typeof command !== 'string' || !command || command.length > 80 || /[\u0000-\u001f\u007f]/.test(command))) return
    pendingPluginLaunch = grant
    pendingPluginLaunchCommand = command ?? null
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
        assertGrantLayout(params.grant)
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
    getLocalPlugins: () => safeMode ? [] : localPlugins.filter(plugin => !isDisabled(plugin.id, declaredPluginEcosystem(plugin))),
    loadDeclaredPlugins,
    flushPluginLaunch,
    launchDeclaredPlugin,
    onInterfaceModeChanged() {
      interfaceModeEpoch += 1
      pendingPluginLaunch = null
      pendingPluginLaunchCommand = null
      openingUiGrants.clear()
      activeUiSessions.clear()
      syncActiveUiSummary()
      activeUiGrant = null
      activeUiPluginId = null
      if (pluginUi) pluginUi.close()
      activeStorageGrant = null
      pluginStorage.clear()
      abortNativeSessions(undefined, 'layout')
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
      activeUiSessions.clear()
      syncActiveUiSummary()
      if (pluginUi) pluginUi.close()
      if (pluginDirectories) pluginDirectories.clear()
      activeStorageGrant = null
      pluginStorage.clear()
      pendingPluginLaunch = null
      pendingPluginLaunchCommand = null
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
