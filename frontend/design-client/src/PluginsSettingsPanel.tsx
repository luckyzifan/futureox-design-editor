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

function readMeta(): Record<string, CatalogMeta> {
  const raw = readJsonRecord(INSTALLED_CATALOG_META_KEY)
  const out: Record<string, CatalogMeta> = {}
  for (const [key, value] of Object.entries(raw)) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) continue
    const entry = value as Record<string, unknown>
    out[key] = {
      ...(typeof entry.pluginId === 'string' ? { pluginId: entry.pluginId } : {}),
      ...(typeof entry.version === 'string' ? { version: entry.version } : {}),
      ...(typeof entry.updated === 'string' ? { updated: entry.updated } : {}),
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

function pluginUpdateAvailable(item: PluginCatalogItem, meta: CatalogMeta | undefined) {
  if (!item.downloadable) return false
  if (meta === undefined) return item.version !== undefined || item.updated !== undefined
  return (item.version !== undefined && item.version !== meta.version) ||
    (item.updated !== undefined && item.updated !== meta.updated)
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

  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])

  const reload = useCallback(async (options?: { keepError?: boolean }) => {
    const seq = ++reloadSeq.current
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
        if (!options?.keepError) setError('')
      } else if (result.status !== 'cancelled') {
        setError(result.message)
      }
    } catch (cause) {
      if (!mounted.current || reloadSeq.current !== seq) return
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      if (mounted.current && reloadSeq.current === seq) setLoading(false)
    }
  }, [pluginsBridge])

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

  async function toggle(plugin: DeclaredPlugin) {
    if (!pluginsBridge?.setEnabled || busy) return
    setBusy(true)
    setError('')
    try {
      const enabled = plugin.disabled === true
      const result = await pluginsBridge.setEnabled({ grant: plugin.grant, enabled })
      if (result.status === 'ok') {
        setPlugins(current => current.map(item => item.grant === plugin.grant
          ? { ...item, ...(result.disabled ? { disabled: true as const } : { disabled: undefined }) }
          : item))
        setStatus(en ? `${enabled ? 'Enabled' : 'Disabled'} plugin: ${plugin.name}` : `已${enabled ? '启用' : '停用'}插件：${plugin.name}`)
      } else if (result.status !== 'cancelled') setError(result.message)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
    }
  }

  async function reveal(plugin: DeclaredPlugin) {
    if (!pluginsBridge?.reveal) return
    setError('')
    try {
      const result = await pluginsBridge.reveal({ grant: plugin.grant })
      if (result.status === 'error' || result.status === 'conflict') setError(result.message)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    }
  }

  async function showFolder() {
    if (!pluginsBridge?.showFolder) return
    setError('')
    try {
      const result = await pluginsBridge.showFolder()
      if (result.status === 'error' || result.status === 'conflict') setError(result.message)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    }
  }

  async function updateAll() {
    const catalog = pluginsBridge?.catalog
    const install = pluginsBridge?.installCatalog
    if (!catalog || !install || updatingAll) {
      setStatus(en ? 'Plugin catalog updates are unavailable.' : '当前不可用插件目录更新。')
      return
    }
    setUpdatingAll(true)
    setError('')
    setStatus(en ? 'Updating plugins…' : '正在更新插件…')
    try {
      const meta = readMeta()
      const installed = readJsonRecord(INSTALLED_CATALOG_KEY)
      const keys = [...new Set([...Object.keys(meta), ...Object.keys(installed)])]
      const sources = [...new Set(keys.map(key => key.split(':')[0]).filter((source): source is PluginCatalogSource => source === uiMode))]
      let updated = 0
      const failures: string[] = []
      for (const source of sources) {
        const listed = await catalog({ source })
        if (listed.status !== 'ok') {
          if (listed.status !== 'cancelled') failures.push(listed.message || (en ? `Failed to query ${source} catalog.` : `读取 ${source} 插件目录失败。`))
          continue
        }
        const items = new Map(listed.items.map(item => [`${item.source}:${item.id}`, item]))
        for (const key of keys.filter(value => value.startsWith(`${source}:`))) {
          const item = items.get(key)
          if (!item || !pluginUpdateAvailable(item, meta[key])) continue
          const result = await install({ source, id: item.id })
          if (result.status !== 'ok') {
            if (result.status !== 'cancelled') failures.push(result.message || (en ? `Failed to update ${item.title || item.id}.` : `更新插件 ${item.title || item.id} 失败。`))
            continue
          }
          const name = result.pluginId || result.name || item.title || item.id
          installed[key] = name
          meta[key] = {
            pluginId: name,
            ...(item.version ? { version: item.version } : {}),
            ...(item.updated ? { updated: item.updated } : {}),
          }
          updated += 1
        }
      }
      writeJsonRecord(INSTALLED_CATALOG_KEY, installed)
      writeJsonRecord(INSTALLED_CATALOG_META_KEY, meta)
      if (failures.length > 0) {
        setError(failures.join(' '))
        setStatus(updated
          ? (en ? `Updated ${updated} plugin(s) with ${failures.length} error(s).` : `已更新 ${updated} 个插件，另有 ${failures.length} 项失败。`)
          : '')
      } else {
        setStatus(updated
          ? (en ? `Updated ${updated} plugin(s).` : `已更新 ${updated} 个插件。`)
          : (en ? 'All plugins are up to date.' : '所有插件均为最新版本。'))
      }
      await reload({ keepError: failures.length > 0 })
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
      setStatus('')
    } finally {
      setUpdatingAll(false)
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
          <button type="button" data-testid="plugins-update-all" disabled={updatingAll} onClick={() => void updateAll()}>
            {updatingAll ? (en ? 'Updating…' : '正在更新…') : (en ? 'Update All' : '全部更新')}
          </button>
          {pluginsBridge?.showFolder && (
            <button type="button" data-testid="plugins-show-folder" onClick={() => void showFolder()}>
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
                      disabled={!pluginsBridge?.setEnabled || busy || safeMode}
                      onChange={() => void toggle(plugin)}
                    />
                    <span>{plugin.name}{plugin.native ? ` · ${en ? 'Native' : '原生'}` : ''}</span>
                  </label>
                  {pluginsBridge?.reveal && (
                    <button type="button" data-testid={`plugin-settings-reveal-${plugin.id}`}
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
