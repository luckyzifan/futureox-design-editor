import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { Editor } from './engine'
import { desktopBridge, type PluginCatalogItem, type PluginCatalogSource } from './desktop'
import { acceptedDeclaredPluginsForHost, pluginMatchesLayout, type DeclaredPlugin } from './plugins/catalog'
import { useInterfacePreferences } from './interface-preference'
import { shortcutPlatform } from './shortcut-profiles'

function fileManagerName(platform: ReturnType<typeof shortcutPlatform>, en: boolean) {
  if (platform === 'mac') return en ? 'Finder' : '访达'
  if (platform === 'windows') return en ? 'File Explorer' : '文件资源管理器'
  return en ? 'File Manager' : '文件管理器'
}

const INSTALLED_CATALOG_KEY = 'futureox.plugin-catalog.installed.v1'
const INSTALLED_CATALOG_META_KEY = 'futureox.plugin-catalog.installed-meta.v1'
type CatalogMeta = { pluginId?: string; version?: string; updated?: string }

function readJsonRecord(key: string): Record<string, unknown> {
  try {
    const raw = typeof localStorage === 'undefined' ? null : localStorage.getItem(key)
    if (!raw) return {}
    const parsed: unknown = JSON.parse(raw)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {}
  } catch (error) {
    void error
    return {}
  }
}

function normalizeMetadataToken(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : undefined
}

function readMeta(): Record<string, CatalogMeta> {
  const raw = readJsonRecord(INSTALLED_CATALOG_META_KEY)
  const out: Record<string, CatalogMeta> = {}
  for (const [key, value] of Object.entries(raw)) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) continue
    const entry = value as Record<string, unknown>
    const version = normalizeMetadataToken(entry.version)
    const updated = normalizeMetadataToken(entry.updated)
    out[key] = {
      ...(typeof entry.pluginId === 'string' ? { pluginId: entry.pluginId } : {}),
      ...(version !== undefined ? { version } : {}),
      ...(updated !== undefined ? { updated } : {}),
    }
  }
  return out
}

function writeJsonRecord(key: string, value: unknown) {
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(key, JSON.stringify(value))
  } catch (error) {
    void error
  }
}

function recordInstalledCatalogPlugin(key: string, name: string, item: PluginCatalogItem) {
  const latestInstalled = readJsonRecord(INSTALLED_CATALOG_KEY)
  latestInstalled[key] = name
  writeJsonRecord(INSTALLED_CATALOG_KEY, latestInstalled)

  const latestMeta = readMeta()
  const version = normalizeMetadataToken(item.version)
  const updated = normalizeMetadataToken(item.updated)
  latestMeta[key] = {
    pluginId: name,
    ...(version !== undefined ? { version } : {}),
    ...(updated !== undefined ? { updated } : {}),
  }
  writeJsonRecord(INSTALLED_CATALOG_META_KEY, latestMeta)
}

function pluginUpdateAvailable(item: PluginCatalogItem, meta: CatalogMeta | undefined) {
  if (!item.downloadable) return false
  const itemVersion = normalizeMetadataToken(item.version)
  const itemUpdated = normalizeMetadataToken(item.updated)
  if (meta === undefined) return itemVersion !== undefined || itemUpdated !== undefined
  const metaVersion = normalizeMetadataToken(meta.version)
  const metaUpdated = normalizeMetadataToken(meta.updated)
  return (itemVersion !== undefined && itemVersion !== metaVersion) ||
    (itemUpdated !== undefined && itemUpdated !== metaUpdated)
}

export function PluginsSettingsPanel({ editor }: { editor: Editor }) {
  const { locale, uiMode } = useInterfacePreferences()
  const en = locale === 'en'
  const fileManager = fileManagerName(shortcutPlatform(), en)
  void editor
  const pluginsBridge = desktopBridge()?.plugins
  const [plugins, setPlugins] = useState<DeclaredPlugin[]>([])
  const [safeMode, setSafeMode] = useState(false)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState('')
  const [error, setError] = useState('')
  const [updatingAll, setUpdatingAll] = useState(false)
  const reloadSeq = useRef(0)
  const mounted = useRef(true)
  const uiModeRef = useRef(uiMode)
  uiModeRef.current = uiMode

  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])

  useEffect(() => {
    setStatus('')
    setError('')
  }, [uiMode])

  const reload = useCallback(async (options?: { keepError?: boolean }) => {
    const seq = ++reloadSeq.current
    const startMode = uiModeRef.current
    if (!pluginsBridge?.list) {
      if (mounted.current && reloadSeq.current === seq) {
        setPlugins([])
        setLoading(false)
      }
      return
    }
    setLoading(true)
    try {
      const result = await pluginsBridge.list()
      if (!mounted.current || reloadSeq.current !== seq) return
      if (result.status === 'ok') {
        setPlugins(acceptedDeclaredPluginsForHost(result.plugins, 'figma'))
        setSafeMode(result.safeMode === true)
        if (!options?.keepError && uiModeRef.current === startMode) setError('')
      } else if (result.status !== 'cancelled' && uiModeRef.current === startMode) {
        setError(en ? 'Could not load plugins.' : '读取插件列表失败。')
      }
    } catch (cause) {
      void cause
      if (!mounted.current || reloadSeq.current !== seq) return
      if (uiModeRef.current === startMode) setError(en ? 'Could not load plugins.' : '读取插件列表失败。')
    } finally {
      if (mounted.current && reloadSeq.current === seq) setLoading(false)
    }
  }, [pluginsBridge, en])

  useEffect(() => { void reload() }, [reload])
  useEffect(() => {
    if (!pluginsBridge?.onChanged) return
    return pluginsBridge.onChanged(() => { void reload() })
  }, [pluginsBridge, reload])

  const visible = useMemo(
    () => plugins.filter(plugin => pluginMatchesLayout(plugin, uiMode))
      .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id)),
    [plugins, uiMode],
  )
  const actionLocked = busy || updatingAll

  async function toggle(plugin: DeclaredPlugin) {
    if (!pluginsBridge?.setEnabled || actionLocked || safeMode) return
    const startMode = uiModeRef.current
    setBusy(true)
    setError('')
    try {
      const enabled = plugin.disabled === true
      const result = await pluginsBridge.setEnabled({ grant: plugin.grant, enabled })
      if (!mounted.current) return
      if (result.status === 'ok') {
        setPlugins(current => current.map(item => item.grant === plugin.grant
          ? { ...item, ...(result.disabled ? { disabled: true as const } : { disabled: undefined }) }
          : item))
        if (uiModeRef.current === startMode) {
          setStatus(en ? `${enabled ? 'Enabled' : 'Disabled'} plugin: ${plugin.name}` : `已${enabled ? '启用' : '停用'}插件：${plugin.name}`)
        }
      } else if (result.status !== 'cancelled' && uiModeRef.current === startMode) {
        setError(en ? 'Could not update plugin state.' : '更新插件启用状态失败。')
      }
    } catch (cause) {
      void cause
      if (mounted.current && uiModeRef.current === startMode) {
        setError(en ? 'Could not update plugin state.' : '更新插件启用状态失败。')
      }
    } finally {
      if (mounted.current) setBusy(false)
    }
  }

  async function reveal(plugin: DeclaredPlugin) {
    if (!pluginsBridge?.reveal || actionLocked) return
    const startMode = uiModeRef.current
    setBusy(true)
    setError('')
    try {
      const result = await pluginsBridge.reveal({ grant: plugin.grant })
      if (!mounted.current || uiModeRef.current !== startMode) return
      if (result.status === 'error' || result.status === 'conflict') {
        setError(en ? `Could not reveal plugin in ${fileManager}.` : `无法在${fileManager}中显示该插件。`)
      }
    } catch (cause) {
      void cause
      if (mounted.current && uiModeRef.current === startMode) {
        setError(en ? `Could not reveal plugin in ${fileManager}.` : `无法在${fileManager}中显示该插件。`)
      }
    } finally {
      if (mounted.current) setBusy(false)
    }
  }

  async function showFolder() {
    if (!pluginsBridge?.showFolder || actionLocked) return
    const startMode = uiModeRef.current
    setBusy(true)
    setError('')
    try {
      const result = await pluginsBridge.showFolder()
      if (!mounted.current || uiModeRef.current !== startMode) return
      if (result.status === 'error' || result.status === 'conflict') {
        setError(en ? `Could not open plugins folder in ${fileManager}.` : `无法在${fileManager}中打开插件文件夹。`)
      }
    } catch (cause) {
      void cause
      if (mounted.current && uiModeRef.current === startMode) {
        setError(en ? `Could not open plugins folder in ${fileManager}.` : `无法在${fileManager}中打开插件文件夹。`)
      }
    } finally {
      if (mounted.current) setBusy(false)
    }
  }

  async function updateAll() {
    if (actionLocked || safeMode) return
    const catalog = pluginsBridge?.catalog
    const install = pluginsBridge?.installCatalog
    if (!catalog || !install) {
      setStatus(en ? 'Plugin catalog updates are unavailable.' : '当前不可用插件目录更新。')
      return
    }
    const startMode = uiModeRef.current
    setUpdatingAll(true)
    setError('')
    setStatus(en ? 'Updating plugins…' : '正在更新插件…')
    try {
      const initialMeta = readMeta()
      const initialInstalled = readJsonRecord(INSTALLED_CATALOG_KEY)
      const keys = [...new Set([...Object.keys(initialMeta), ...Object.keys(initialInstalled)])]
      const sources = [...new Set(keys.map(key => key.split(':')[0]).filter((source): source is PluginCatalogSource => source === startMode))]
      let updated = 0
      let catalogFailed = false
      let installFailureCount = 0
      for (const source of sources) {
        const listed = await catalog({ source })
        if (!mounted.current) return
        if (listed.status !== 'ok') {
          if (listed.status !== 'cancelled') catalogFailed = true
          continue
        }
        const items = new Map(listed.items.map(item => [`${item.source}:${item.id}`, item]))
        for (const key of keys.filter(value => value.startsWith(`${source}:`))) {
          const item = items.get(key)
          const currentMeta = readMeta()[key]
          if (!item || !pluginUpdateAvailable(item, currentMeta)) continue
          const result = await install({ source, id: item.id })
          if (result.status !== 'ok') {
            if (!mounted.current) return
            if (result.status !== 'cancelled') installFailureCount += 1
            continue
          }
          const name = result.pluginId || result.name || item.title || item.id
          recordInstalledCatalogPlugin(key, name, item)
          updated += 1
          if (!mounted.current) return
        }
      }
      const totalFailures = (catalogFailed ? 1 : 0) + installFailureCount
      if (mounted.current && uiModeRef.current === startMode) {
        if (totalFailures > 0) {
          const alertText = catalogFailed && installFailureCount === 0
            ? (en ? 'Failed to query plugin catalog.' : '读取插件目录失败。')
            : catalogFailed
              ? (en ? 'Failed to query plugin catalog and update some plugins.' : '读取插件目录或更新部分插件失败。')
              : (en ? 'Failed to update one or more plugins.' : '更新部分插件失败。')
          setError(alertText)
          setStatus(updated
            ? (en ? `Updated ${updated} plugin(s) with ${totalFailures} error(s).` : `已更新 ${updated} 个插件，另有 ${totalFailures} 项失败。`)
            : '')
        } else {
          setStatus(updated
            ? (en ? `Updated ${updated} plugin(s).` : `已更新 ${updated} 个插件。`)
            : (en ? 'All plugins are up to date.' : '所有插件均为最新版本。'))
        }
      }
      await reload({ keepError: totalFailures > 0 })
    } catch (cause) {
      void cause
      if (mounted.current && uiModeRef.current === startMode) {
        setError(en ? 'Plugin update failed.' : '插件更新失败。')
        setStatus('')
      }
    } finally {
      if (mounted.current) setUpdatingAll(false)
    }
  }

  return (
    <div className="plugins-settings-panel" data-testid="plugins-settings-content">
      <div className="settings-card">
        <h3>{en ? 'Plugins' : '插件'}</h3>
        {safeMode && (
          <p className="settings-help" role="status" data-testid="plugins-safe-mode-banner">
            {en ? 'Safe Mode is active: all local plugins are disabled for this launch.' : '安全模式已启用：本次启动已禁用所有本地插件。'}
          </p>
        )}
        <p className="settings-help">
          {en ? `Enable or disable installed local plugins, reveal them in ${fileManager}, or update catalog plugins.`
            : `启用或停用已安装的本地插件、在${fileManager}中显示，或更新插件目录中的插件。`}
        </p>
        <div className="settings-btn-row">
          <button type="button" data-testid="plugins-update-all" disabled={actionLocked || safeMode} onClick={() => void updateAll()}>
            {updatingAll ? (en ? 'Updating…' : '正在更新…') : (en ? 'Update All' : '全部更新')}
          </button>
          {pluginsBridge?.showFolder && (
            <button type="button" data-testid="plugins-show-folder" disabled={actionLocked} onClick={() => void showFolder()}>
              {en ? 'Show Plugins Folder' : '显示插件文件夹'}
            </button>
          )}
        </div>
        {status && <p role="status" className="settings-help">{status}</p>}
        {error && <p role="alert" className="settings-help">{error}</p>}
        {loading ? <p role="status" className="settings-help">{en ? 'Loading plugins…' : '正在读取插件…'}</p>
          : visible.length === 0 ? <p className="settings-help">{safeMode ? (en ? 'No plugins are loaded in Safe Mode.' : '安全模式下未加载任何插件。') : (en ? 'No local plugins installed.' : '尚未安装本地插件。')}</p>
          : (
            <ul className="sketch-data-settings-list plugins-settings-list">
              {visible.map(plugin => (
                <li key={plugin.grant} className="sketch-data-settings-row plugins-settings-row" data-testid={`plugin-settings-row-${plugin.id}`}>
                  <label className="settings-toggle">
                    <input
                      type="checkbox"
                      data-testid={`plugin-settings-enabled-${plugin.id}`}
                      checked={plugin.disabled !== true}
                      disabled={!pluginsBridge?.setEnabled || actionLocked || safeMode}
                      onChange={() => void toggle(plugin)}
                    />
                    <span>{plugin.name}{plugin.native ? ` · ${en ? 'Native' : '原生'}` : ''}</span>
                  </label>
                  {pluginsBridge?.reveal && (
                    <button type="button" data-testid={`plugin-settings-reveal-${plugin.id}`}
                      disabled={actionLocked}
                      onClick={() => void reveal(plugin)}>
                      {en ? `Show in ${fileManager}` : `在${fileManager}中显示`}
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}
      </div>
    </div>
  )
}
