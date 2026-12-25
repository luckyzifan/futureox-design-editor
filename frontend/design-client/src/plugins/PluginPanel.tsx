import { resolveTypedPluginParameters, submittedPluginParameters, type PluginParameterValue } from './rich-host/parameter-values'
import { AppSelect } from '../AppSelect'
import { HostFileInput } from '../HostFileInput'
import { bindLocalPngDrop } from './local-png-drop'
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { initialPromptFormValues, PluginPromptDialog, type PluginPromptFormValues } from './PluginPromptDialog'
import type { Editor } from '../engine'
import { desktopBridge, type DesktopBridge, type NativePluginHostRequest, type PluginCatalogItem, type PluginCatalogSource, type PluginStorageOrigin, type PluginUiDrop } from '../desktop'
import { interfacePreference, useInterfacePreferences } from '../interface-preference'
import { figmaDevMode, useFigmaDevMode } from '../figma-dev-mode'
import { modalKeyDown, modalOwnsKeyboard } from '../modal-keyboard'
import { acceptedDeclaredPluginsForHost, declaredPluginMatchesLayout, type DeclaredPlugin } from './catalog'
import { PLUGIN_API_COVERAGE, pluginApiNotes } from './rich-host/coverage'
import { PluginApiError } from './rich-host/errors'
import { base64ToBytes } from '../shared/encoding'
import { pluginBundleFromZip } from './rich-host/load-zip'
import type { PluginStorageRequest } from './rich-host/client-storage'
import { pluginDocumentChanges } from './rich-host/document-changes'
import { PLUGIN_LIMITS } from './rich-host/limits'
import {
  assertPluginSource, missingPluginSource, parsePluginManifest as parseRichManifest, pluginBundleFromSources, pluginEditorType, pluginLaunchContext, pluginParametersForCommand, pluginUiLimitBytes, pluginUiPaths,
  type PluginBundle, type PluginEditorType, type PluginLaunchMode,
} from './rich-host/manifest'
import type { PluginFetch } from './rich-host/network'
import { openPlugin, openPluginParameterDiscovery, type PluginController } from './rich-host/runtime'
import { desktopSystemFontRead } from './rich-host/system-font-source'
import type { PluginCodegenOutput, PluginPaletteFileOpenRequest, PluginPaletteFileOpenResult, PluginPaletteFileSaveRequest, PluginPaletteFileSaveResult, PluginPromptRequest, PluginPromptResult } from './rich-host/session'
import {
  buildSketchPluginBundle, isSketchPluginManifest, parseSketchManifest,
  type SketchCommandIndex, type SketchManifestSubsetInfo,
} from './rich-host/sketch-plugin'
import { SketchScriptCaseRepairRequiredError, type SketchScriptCaseRepair } from './rich-host/sketch-script-case-repair'
import { createSketchSelectionListener, type SketchSelectionListener } from './rich-host/sketch-selection-listener'
import { isNativePluginManifest, parseNativePluginManifest, type NativePluginManifest } from './rich-host/native-plugin'
import { createNativeDocumentTransaction } from './native-plugin-rpc'
import { pluginEditorEvents } from './rich-host/ui-document'
import { samplePlugin, upgradeLegacyBundledSampleFiles } from './sample-plugin'
import { clearLastPlugin, lastPluginLaunch, rememberLastPlugin } from './last-plugin'
import type { PluginDevAction } from './open-plugins'
import { currentSketchTheme } from '../sketch-appearance'
import './plugin-panel.css'

const copy = {
  'zh-CN': {
    title: '插件',
    close: '关闭',
    sample: '运行示例插件',
    load: '加载插件文件夹…',
    archive: '加载插件压缩包…',
    stop: '停止插件',
    finished: (name: string) => `插件已结束：${name}`,
    console: '插件控制台',
    consoleToggle: '显示/隐藏控制台',
    consoleEmpty: '暂无控制台输出。',
    clearConsole: '清除控制台',
    hotReloadUnavailable: '找不到可热重载的本机插件。',
    hotReloaded: (name: string) => `已重新加载插件：${name}`,
    applySketchSelection: '对新选区运行插件动作',
    chooseSketchSelection: '请先在当前页面选择目标图层。',
    startSelectionListener: '启用监听',
    stopSelectionListener: '停止监听',
    selectionListenerReady: (name: string) => `选区动作插件“${name}”已加载，点击“启用监听”开始响应选区变化。`,
    selectionListenerActive: (name: string) => `正在监听选区变化：${name}`,
    intro: '示例会在当前页面创建三个带标签的矩形。桌面版会扫描本机 plugins 文件夹。也可以手动加载含 manifest.json 的文件夹（会安装到本机 plugins 文件夹）或 .zip / .figma 压缩包。',
    desktopUi: '插件界面在单独的沙箱窗口中打开。',
    webUi: '插件主程序已运行。插件界面窗口只在桌面版提供。',
    uiNetworkBlocked: '本机离线沙箱策略已阻止插件界面访问外部网络资源。',
    uiNetworkWildcardUnsupported: '此插件声明了通配网络权限 allowedDomains ["*"]，本机宿主安全策略不支持通配域名，外部网络请求已被拒绝。',
    wildcardNetworkBadge: '不支持通配域名 ["*"]',
    uiMessageRejected: '插件界面发送了宿主无法处理的消息，操作未完成。',
    downloadRejected: '插件导出下载未通过安全校验或已失败，未保存文件。',
    downloadCancelled: '已取消保存插件导出文件。',
    downloadSaved: (name: string) => `已保存插件导出文件：${name}`,
    matrix: 'API 覆盖',
    coverageSummary: (supported: number, partial: number, unsupported: number) =>
      `API 覆盖：${supported} 项已支持、${partial} 项部分支持、${unsupported} 项未支持`,
    coverageStatus: {
      supported: '已支持',
      partial: '部分支持',
      unsupported: '未支持',
    },
    path: '示例文件夹：frontend/design-client/plugins/labeled-rectangles',
    enabled: '本机插件',
    run: '运行',
    enablePlugin: '启用',
    disablePlugin: '禁用',
    pluginDisabled: '此插件已禁用。',
    enableBusy: '请先停止正在运行的插件，再更改其启用状态。',
    enableFailed: '无法更改本机插件启用状态。',
    enableChanged: (name: string, enabled: boolean) => `已${enabled ? '启用' : '禁用'}插件：${name}`,
    remove: '移除',
    removing: '移除中…',
    confirmRemoveTitle: '移除本机插件',
    confirmRemovePrompt: (name: string) => `确认移除本机插件“${name}”？此操作会删除其本机插件文件夹及存储数据。`,
    confirmRemoveAction: '确认移除',
    pluginRemoved: (name: string) => `已移除插件：${name}`,
    showFolder: '显示插件文件夹',
    removeErrors: {
      invalid: '无法移除所选插件。',
      notFound: '该插件未安装或已被移除。',
      busy: '请先停止正在运行的插件，再执行移除。',
      failed: '移除本机插件失败。',
    },
    generate: '生成代码',
    codegen: '生成的代码',
    codegenLanguageLabel: '代码生成语言',
    codegenUnitLabel: '代码生成单位',
    codegenPixels: '像素',
    codegenEmpty: '选中一个图层后生成代码。',
    commands: '选择要运行的命令',
    previousPage: '上一页',
    nextPage: '下一页',
    commandPage: (page: number, pages: number, count: number, total: number) => `命令索引第 ${page}/${pages} 页（本页 ${count} 条，共 ${total} 条）`,
    sketchCommandSubset: (admitted: number, total: number) =>
      `该 Sketch 插件清单声明 ${total} 条可运行命令，超过本地 64 KiB / 40 条命令的准入上限。宿主用有界命令索引按每页 40 条显示（当前页 ${admitted} 条）；清单仍保持 64 KiB 预算，未放宽任何权限或执行限制。`,
    parameters: '填写插件参数',
    runWithParams: '使用参数运行',
    requiredParameter: (name: string) => `请填写必填插件参数：${name}`,
    chooseParameter: (name: string) => `请选择有效的插件参数：${name}`,
    inputPrompt: '插件输入',
    confirm: '确定',
    cancel: '取消',
    cancelCommands: '取消',
    none: '未找到本机插件。放入插件文件夹后重新打开此面板。',
    rescan: '重新扫描',
    missing: '当前编辑模式无法运行这个本机插件。',
    nativeUnavailable: '原生插件需要桌面宿主执行。',
    tabsLabel: '插件视图',
    installedTab: '已安装',
    discoverTab: '下载',
    catalogSourceLabel: '插件来源',
    catalogSources: { figma: 'Figma', sketch: 'Sketch' },
    refresh: '刷新',
    refreshCatalog: '刷新插件目录',
    catalogSearch: '搜索插件',
    catalogSearchPlaceholder: '按名称、描述或作者搜索',
    catalogListLabel: '插件目录',
    catalogLoading: '正在加载插件目录…',
    catalogEmpty: '没有可下载的插件。',
    catalogSearchEmpty: (query: string) => `没有匹配“${query}”的插件。`,
    catalogResultCount: (count: number) => `共 ${count} 个结果`,
    catalogTruncated: '目录结果已截断，仅显示前一部分可用插件。',
    loadMore: '加载更多',
    install: '安装',
    installing: '安装中…',
    installed: '已安装',
    update: '更新',
    unavailable: '不可下载',
    catalogBy: (author: string) => `作者：${author}`,
    catalogVersion: (version: string) => `版本 ${version}`,
    catalogUpdated: (updated: string) => `更新于 ${updated}`,
    catalogLicense: (license: string) => `许可证：${license}`,
    catalogInstalling: (name: string) => `正在安装 ${name}…`,
    catalogInstallSuccess: (name: string) => `已安装插件：${name}`,
    folderInstalled: (name: string) => `已安装插件：${name}`,
    sketchCaseRepairTitle: '修复 Sketch 脚本路径大小写',
    sketchCaseRepairPrompt: '此 Sketch 插件清单中的脚本路径大小写与包内文件不一致。确认后将仅在导入的内存副本或安装副本中修正这些路径，原始插件包不会被修改。',
    sketchCaseRepairPromptDesktop: '此 Sketch 插件清单中的脚本路径大小写与包内文件不一致。确认修复并重新选择同一个插件包后，将导入修正副本，原始插件包不会被修改。',
    sketchCaseRepairConfirm: '确认修复并导入',
    sketchCaseRepairMappings: '将修正的脚本路径',
    folderErrors: {
      invalid: '所选文件夹不是有效的插件，未安装插件，已有插件保持不变。',
      limit: '已达到本机插件数量上限，请先移除插件后再加载。',
      failed: '安装本机插件失败，已有插件保持不变。',
      platformUnsupported: '此原生插件不包含适用于当前平台和架构的可执行文件，未安装插件，已有插件保持不变。',
      layoutMismatch: '此插件属于另一编辑器布局。请先切换布局再导入；未安装插件。',
      sketchCaseRepair: 'Sketch 插件清单中的脚本路径大小写与包内文件不一致。确认修复后将导入修正副本，原始插件包不会被修改。',
      sketchCaseAmbiguous: 'Sketch 插件包含仅大小写不同的歧义脚本路径，已拒绝导入。',
    },
    catalogPage: '打开页面',
    catalogErrors: {
      invalidSource: '不支持的插件目录来源',
      unavailable: '此版本不支持插件目录',
      network: '无法连接插件目录，请检查网络后重试',
      networkDenied: '插件目录请求被本机网络安全策略拦截（目标域名解析到了受限网段或不在允许范围内）',
      fetchFailed: '加载插件目录失败，请重试',
      timeout: '插件目录请求超时',
      cancelled: '已取消插件目录请求',
      notFound: '找不到该插件，它可能已被移除',
      notDownloadable: '该插件不支持应用内下载',
      invalid: '插件目录请求或返回内容无效',
      download: '插件下载失败或超出允许的大小限制',
      archive: '插件压缩包无效或超出允许的限制',
      manifest: '插件压缩包必须包含一个有效的插件清单',
      unusable: '插件包缺少清单所需的文件，无法加载',
      conflict: '已安装其他使用相同插件 ID 的插件，请先移除',
      busy: '请先停止正在运行的插件，再更新该插件',
      limit: '已达到本机插件数量上限，请先移除插件',
      installFailed: '安装插件失败，请重试',
      generic: '插件目录请求失败',
    },
  },
  en: {
    title: 'Plugins',
    close: 'Close',
    sample: 'Run sample plugin',
    load: 'Load plugin folder…',
    archive: 'Load plugin archive…',
    stop: 'Stop plugin',
    finished: (name: string) => `Plugin finished: ${name}`,
    console: 'Plugin console',
    consoleToggle: 'Show/Hide console',
    consoleEmpty: 'No console output yet.',
    clearConsole: 'Clear console',
    hotReloadUnavailable: 'No local plugin is available to hot reload.',
    hotReloaded: (name: string) => `Reloaded plugin: ${name}`,
    applySketchSelection: 'Run plugin action on the new selection',
    chooseSketchSelection: 'Select the target layers on the current page first.',
    startSelectionListener: 'Start listening',
    stopSelectionListener: 'Stop listening',
    selectionListenerReady: (name: string) => `Selection plugin "${name}" is loaded. Click Start listening to enable.`,
    selectionListenerActive: (name: string) => `Listening for selection changes: ${name}`,
    intro: 'The sample creates three labeled rectangles on the current page. The desktop app scans its local plugins folder. You can also load a folder with manifest.json (it is installed into the local plugins folder) or a .zip / .figma archive.',
    desktopUi: 'The plugin interface opens in its own sandboxed window.',
    webUi: 'The plugin main script ran. The plugin UI window is available in the desktop app.',
    uiNetworkBlocked: 'Local sandbox policy blocked the plugin UI from accessing external network resources.',
    uiNetworkWildcardUnsupported: 'This plugin declares wildcard network access allowedDomains ["*"], which is not supported by the local host policy. External network requests are blocked.',
    wildcardNetworkBadge: 'Wildcard ["*"] unsupported',
    uiMessageRejected: 'The plugin UI sent a message the host could not process. The action did not complete.',
    downloadRejected: 'The plugin export download was rejected or failed; no file was saved.',
    downloadCancelled: 'Plugin export save was cancelled.',
    downloadSaved: (name: string) => `Saved plugin export: ${name}`,
    matrix: 'API coverage',
    coverageSummary: (supported: number, partial: number, unsupported: number) =>
      `API coverage: ${supported} supported, ${partial} partial, ${unsupported} unsupported`,
    coverageStatus: {
      supported: 'supported',
      partial: 'partial',
      unsupported: 'unsupported',
    },
    path: 'Sample folder: frontend/design-client/plugins/labeled-rectangles',
    enabled: 'Local plugins',
    run: 'Run',
    enablePlugin: 'Enable',
    disablePlugin: 'Disable',
    pluginDisabled: 'This plugin is disabled.',
    enableBusy: 'Stop the running plugin before changing its enabled state.',
    enableFailed: 'Could not change the local plugin enabled state.',
    enableChanged: (name: string, enabled: boolean) => `${enabled ? 'Enabled' : 'Disabled'} plugin: ${name}`,
    remove: 'Remove',
    removing: 'Removing…',
    confirmRemoveTitle: 'Remove local plugin',
    confirmRemovePrompt: (name: string) => `Remove local plugin “${name}”? This deletes its local plugin folder and stored data.`,
    confirmRemoveAction: 'Remove plugin',
    pluginRemoved: (name: string) => `Removed plugin: ${name}`,
    showFolder: 'Show Plugins Folder',
    removeErrors: {
      invalid: 'The selected plugin cannot be removed.',
      notFound: 'The plugin is no longer installed.',
      busy: 'Stop the running plugin before removing it.',
      failed: 'Could not remove the local plugin.',
    },
    generate: 'Generate code',
    codegen: 'Generated code',
    codegenLanguageLabel: 'Code generation language',
    codegenUnitLabel: 'Code generation units',
    codegenPixels: 'Pixels',
    codegenEmpty: 'Select a layer to generate code.',
    commands: 'Choose a command',
    previousPage: 'Previous',
    nextPage: 'Next',
    commandPage: (page: number, pages: number, count: number, total: number) => `Command index page ${page} of ${pages} (${count} on this page, ${total} total)`,
    sketchCommandSubset: (admitted: number, total: number) =>
      `This Sketch manifest declares ${total} runnable commands, above the local 64 KiB / 40-command admission budget. The host exposes a bounded command index in pages of 40 (${admitted} on this page); the admitted manifest stays within the 64 KiB budget and no permission or execution limit is widened.`,
    parameters: 'Plugin parameters',
    runWithParams: 'Run with parameters',
    requiredParameter: (name: string) => `Fill in required plugin parameter: ${name}`,
    chooseParameter: (name: string) => `Choose a valid plugin parameter: ${name}`,
    inputPrompt: 'Plugin input',
    confirm: 'Confirm',
    cancel: 'Cancel',
    cancelCommands: 'Cancel',
    none: 'No local plugins found. Add a plugin folder and reopen this panel.',
    rescan: 'Rescan',
    missing: 'That local plugin is unavailable in this editor mode.',
    nativeUnavailable: 'Native plugins require the desktop host.',
    tabsLabel: 'Plugin views',
    installedTab: 'Installed',
    discoverTab: 'Discover',
    catalogSourceLabel: 'Plugin source',
    catalogSources: { figma: 'Figma', sketch: 'Sketch' },
    refresh: 'Refresh',
    refreshCatalog: 'Refresh plugin catalog',
    catalogSearch: 'Search plugins',
    catalogSearchPlaceholder: 'Search by name, description, or author',
    catalogListLabel: 'Plugin catalog',
    catalogLoading: 'Loading plugin catalog…',
    catalogEmpty: 'No plugins available to download.',
    catalogSearchEmpty: (query: string) => `No plugins match "${query}".`,
    catalogResultCount: (count: number) => `${count} ${count === 1 ? 'result' : 'results'}`,
    catalogTruncated: 'Catalog results were truncated; only part of the available plugins is shown.',
    loadMore: 'Load more',
    install: 'Install',
    installing: 'Installing…',
    installed: 'Installed',
    update: 'Update',
    unavailable: 'Unavailable',
    catalogBy: (author: string) => `By ${author}`,
    catalogVersion: (version: string) => `Version ${version}`,
    catalogUpdated: (updated: string) => `Updated ${updated}`,
    catalogLicense: (license: string) => `License: ${license}`,
    catalogInstalling: (name: string) => `Installing ${name}…`,
    catalogInstallSuccess: (name: string) => `Installed plugin: ${name}`,
    folderInstalled: (name: string) => `Installed plugin: ${name}`,
    sketchCaseRepairTitle: 'Repair Sketch script path case',
    sketchCaseRepairPrompt: 'This Sketch plugin manifest declares script paths whose letter case differs from the package files. Confirming repairs only the imported in-memory or installed copy; the original package is not modified.',
    sketchCaseRepairPromptDesktop: 'This Sketch plugin manifest declares script paths whose letter case differs from the package files. Confirm repair and choose the same package again to import a corrected copy; the original package is not modified.',
    sketchCaseRepairConfirm: 'Confirm repair and import',
    sketchCaseRepairMappings: 'Script paths to repair',
    folderErrors: {
      invalid: 'The selected folder is not a valid plugin. No plugin was installed and existing plugins were kept.',
      limit: 'The local plugin limit has been reached. Remove a plugin before loading another.',
      failed: 'Could not install the local plugin. Existing plugins were kept.',
      platformUnsupported: 'This native plugin does not include an executable for this platform and architecture. No plugin was installed and existing plugins were kept.',
      layoutMismatch: 'This plugin is for another editor layout. Switch layouts before importing it; no plugin was installed.',
      sketchCaseRepair: 'The Sketch plugin manifest has case-mismatched script paths. Confirm repair to import a corrected copy; the original package is not modified.',
      sketchCaseAmbiguous: 'The Sketch plugin contains ambiguous script paths that differ only by letter case. Import was refused.',
    },
    catalogPage: 'Page',
    catalogErrors: {
      invalidSource: 'Unsupported plugin catalog source',
      unavailable: 'The plugin catalog is unavailable in this version',
      network: 'Could not reach the plugin catalog. Check your connection and try again.',
      networkDenied: 'The plugin catalog request was blocked by host network policy (restricted IP or disallowed address).',
      fetchFailed: 'Could not load the plugin catalog. Try again.',
      timeout: 'The plugin catalog request timed out',
      cancelled: 'The plugin catalog request was cancelled',
      notFound: 'That plugin was not found. It may have been removed',
      notDownloadable: 'This plugin cannot be downloaded in the app',
      invalid: 'The plugin catalog response or request was invalid.',
      download: 'The plugin download failed or exceeded the allowed size limit.',
      archive: 'The plugin archive is invalid or exceeds the allowed limits.',
      manifest: 'The plugin archive must contain one valid plugin manifest.',
      unusable: 'The plugin package does not contain the files its manifest requires.',
      conflict: 'Another installed plugin already uses the same plugin id. Remove it before installing this catalog plugin.',
      busy: 'Stop the running plugin before updating it.',
      limit: 'The local plugin limit has been reached. Remove a plugin before installing another.',
      installFailed: 'Could not install the plugin. Try again.',
      generic: 'The plugin catalog request failed.',
    },
  },
} as const

type PluginCopy = typeof copy['zh-CN'] | typeof copy['en']
type CatalogErrorKey = keyof typeof copy.en.catalogErrors
const CATALOG_ERROR_COPY: Record<string, CatalogErrorKey> = {
  PLUGIN_CATALOG_INVALID_SOURCE: 'invalidSource',
  PLUGIN_CATALOG_UNSUPPORTED_SOURCE: 'invalidSource',
  PLUGIN_CATALOG_UNAVAILABLE: 'unavailable',
  PLUGIN_CATALOG_NETWORK: 'network',
  PLUGIN_CATALOG_NETWORK_ERROR: 'network',
  PLUGIN_CATALOG_NETWORK_DENIED: 'networkDenied',
  PLUGIN_CATALOG_FETCH_FAILED: 'fetchFailed',
  PLUGIN_CATALOG_TIMEOUT: 'timeout',
  PLUGIN_CATALOG_CANCELLED: 'cancelled',
  PLUGIN_CATALOG_NOT_FOUND: 'notFound',
  PLUGIN_CATALOG_ITEM_NOT_FOUND: 'notFound',
  PLUGIN_CATALOG_NOT_DOWNLOADABLE: 'notDownloadable',
  PLUGIN_CATALOG_DOWNLOAD_FAILED: 'installFailed',
  PLUGIN_CATALOG_INSTALL_FAILED: 'installFailed',
  PLUGIN_CATALOG_INVALID_ARCHIVE: 'installFailed',
  PLUGIN_CATALOG_INTEGRITY_FAILED: 'installFailed',
  PLUGIN_CATALOG_VERIFY_FAILED: 'installFailed',
  PLUGIN_CATALOG_TOO_LARGE: 'installFailed',
  PLUGIN_CATALOG_LIMIT: 'limit',
  PLUGIN_CATALOG_INVALID: 'invalid',
  PLUGIN_CATALOG_DOWNLOAD: 'download',
  PLUGIN_CATALOG_ARCHIVE: 'archive',
  PLUGIN_CATALOG_MANIFEST: 'manifest',
  PLUGIN_CATALOG_UNUSABLE: 'unusable',
  PLUGIN_CATALOG_CONFLICT: 'conflict',
  PLUGIN_CATALOG_BUSY: 'busy',
}

const FOLDER_INSTALL_ERROR_COPY: Record<string, keyof typeof copy.en.folderErrors> = {
  PLUGIN_INSTALL_INVALID: 'invalid',
  PLUGIN_INSTALL_LIMIT: 'limit',
  PLUGIN_INSTALL_FAILED: 'failed',
  PLUGIN_INSTALL_PLATFORM_UNSUPPORTED: 'platformUnsupported',
  PLUGIN_INSTALL_LAYOUT_MISMATCH: 'layoutMismatch',
  PLUGIN_INSTALL_SKETCH_CASE_REPAIR: 'sketchCaseRepair',
  PLUGIN_INSTALL_SKETCH_CASE_AMBIGUOUS: 'sketchCaseAmbiguous',
}

const REMOVE_ERROR_COPY: Record<string, keyof typeof copy.en.removeErrors> = {
  PLUGIN_REMOVE_INVALID: 'invalid',
  PLUGIN_REMOVE_NOT_FOUND: 'notFound',
  PLUGIN_REMOVE_BUSY: 'busy',
  PLUGIN_REMOVE_FAILED: 'failed',
}

function declaredPluginHasCommands(plugin: DeclaredPlugin): boolean {
  try {
    const raw = JSON.parse(plugin.manifestText)
    if (isNativePluginManifest(raw)) return false
    if (isSketchPluginManifest(raw, plugin.manifestPath ?? '')) return parseSketchManifest(raw).commands.length > 0
    return parseRichManifest(raw).commands.length > 0
  } catch {
    return false
  }
}

function manifestDeclaresWildcardNetwork(manifestText: string): boolean {
  try {
    const parsed = JSON.parse(manifestText) as { networkAccess?: { allowedDomains?: unknown } } | null
    const domains = parsed?.networkAccess?.allowedDomains
    return Array.isArray(domains) && domains.some(item => typeof item === 'string' && item.trim() === '*')
  } catch (err) {
    void err
    return false
  }
}

function formatCatalogError(code: string | undefined, message: string, text: PluginCopy, locale: 'zh-CN' | 'en'): string {
  if (code?.startsWith('PLUGIN_CATALOG_')) {
    const key = CATALOG_ERROR_COPY[code]
    if (key) return text.catalogErrors[key]
  }
  return formatPluginError(message || text.catalogErrors.generic, locale)
}

function formatCatalogUpdated(value: string): string {
  const trimmed = value.trim()
  const date = /^(\d{4}-\d{2}-\d{2})(?:$|[T\s])/.exec(trimmed)
  return date ? date[1] : trimmed
}

function safeCatalogExternalUrl(value: string | undefined): string | null {
  if (!value) return null
  try {
    const url = new URL(value.trim())
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.toString() : null
  } catch {
    return null
  }
}

const CATALOG_SOURCES: readonly PluginCatalogSource[] = ['figma', 'sketch']
const CATALOG_PAGE_SIZE = 60
const COMMAND_PAGE_SIZE = 40
const INSTALLED_CATALOG_KEY = 'futureox.plugin-catalog.installed.v1'
const NO_CATALOG_ITEMS: PluginCatalogItem[] = []

function readInstalledCatalogMap(): Record<string, string> {
  try {
    const raw = typeof window === 'undefined' ? null : window.localStorage?.getItem(INSTALLED_CATALOG_KEY)
    if (!raw) return {}
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    return Object.fromEntries(Object.entries(parsed).filter(([key, value]) =>
      typeof key === 'string' && key.length <= 200 && typeof value === 'string' && value.length <= 200))
  } catch { return {} }
}

function writeInstalledCatalogMap(map: Record<string, string>) {
  try {
    if (typeof window !== 'undefined') window.localStorage?.setItem(INSTALLED_CATALOG_KEY, JSON.stringify(map))
  } catch { return }
}

function normalizeCatalogPluginName(value: string): string {
  return value.trim().replace(/\s+/g, ' ').toLowerCase()
}
const INSTALLED_CATALOG_META_KEY = 'futureox.plugin-catalog.installed-meta.v1'
type InstalledCatalogMeta = { pluginId?: string; version?: string; updated?: string }
function readInstalledCatalogMeta(): Record<string, InstalledCatalogMeta> {
  try {
    const raw = typeof window === 'undefined' ? null : window.localStorage?.getItem(INSTALLED_CATALOG_META_KEY)
    if (!raw) return {}
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const out: Record<string, InstalledCatalogMeta> = {}
    for (const [key, value] of Object.entries(parsed)) {
      if (typeof key !== 'string' || key.length > 200 || !value || typeof value !== 'object' || Array.isArray(value)) continue
      const entry = value as Record<string, unknown>
      out[key] = {
        ...(typeof entry.pluginId === 'string' && entry.pluginId.length <= 200 ? { pluginId: entry.pluginId } : {}),
        ...(typeof entry.version === 'string' && entry.version.length <= 200 ? { version: entry.version } : {}),
        ...(typeof entry.updated === 'string' && entry.updated.length <= 200 ? { updated: entry.updated } : {}),
      }
    }
    return out
  } catch { return {} }
}
function writeInstalledCatalogMeta(map: Record<string, InstalledCatalogMeta>) {
  try {
    if (typeof window !== 'undefined') window.localStorage?.setItem(INSTALLED_CATALOG_META_KEY, JSON.stringify(map))
  } catch { return }
}
type CatalogLoadState =
  | { state: 'loading' }
  | { state: 'ready'; items: PluginCatalogItem[]; truncated: boolean; fetchedAt: number }
  | { state: 'error'; code?: string; message: string }

function formatPluginError(message: string, locale: 'zh-CN' | 'en'): string {
  if (locale === 'en') return message
  const zh: Record<string, string> = {
    'Plugin archive is not a valid zip': '插件压缩包不是有效的 ZIP 文件',
    'Plugin archive expands too far': '插件压缩包解压后超出大小限制',
    'Plugin archive is too large': '插件压缩包超出大小限制',
    'Plugin archive has too many entries': '插件压缩包包含过多文件条目',
    'Plugin archive contains an invalid path': '插件压缩包包含无效文件路径',
    'Plugin archive is missing manifest.json': '插件压缩包缺少 manifest.json',
    'Plugin source compilation cancelled': '已取消插件源码编译',
  }
  if (zh[message]) return zh[message]
  if (/^Plugin UI is too large\b/i.test(message) || /exceeds the \d+ (?:KiB|MiB) (?:plugin|offline codegen plugin) UI limit/i.test(message) || /Plugin UI exceeds \d+ UTF-8 bytes/i.test(message) || /Offline codegen plugin UI exceeds/i.test(message)) {
    if (/2097152|2 MiB/i.test(message)) return '离线代码生成插件界面文件超过 2 MiB 大小限制。'
    return '插件界面文件超过 512 KiB 大小限制。'
  }
  return message
}

/**
 * #4011/#4013: expose wrap points at identifier boundaries (after a dot and
 * before a camelCase word) so long API names never break mid-identifier with
 * a single trailing letter on the next line. `<wbr>` adds no visible text, so
 * `textContent` stays exactly the API name.
 */
function pluginApiIdentifier(api: string): ReactNode[] {
  const parts = api.split(/(?<=\.)|(?<=[a-z0-9])(?=[A-Z])|(?<=[A-Z])(?=[A-Z][a-z])/)
  const nodes: ReactNode[] = []
  parts.forEach((part, index) => {
    if (index > 0) nodes.push(<wbr key={`wbr-${index}`} />)
    nodes.push(part)
  })
  return nodes
}

export function PluginPanel({ editor, desktop = desktopBridge(), launch = null, devAction = null, open = true, onClose, returnFocus = null }: {
  editor: Editor
  desktop?: DesktopBridge
  launch?: { grant?: string; pluginId?: string; command?: string; token: number } | null
  devAction?: { action: PluginDevAction; token: number } | null
  /** Closing hides the manager while a running plugin keeps its UI window. */
  open?: boolean
  onClose: () => void
  returnFocus?: HTMLElement | null
}) {
  const { locale, uiMode } = useInterfacePreferences()
  const devMode = useFigmaDevMode()
  const mode: PluginLaunchMode = uiMode === 'figma' && devMode ? 'inspect' : 'default'
  const editorType: PluginEditorType = pluginEditorType(mode)
  const text = copy[locale]
  const counts = {
    supported: PLUGIN_API_COVERAGE.filter(entry => entry.status === 'supported').length,
    partial: PLUGIN_API_COVERAGE.filter(entry => entry.status === 'partial').length,
    unsupported: PLUGIN_API_COVERAGE.filter(entry => entry.status === 'unsupported').length,
  }
  const [status, setStatus] = useState('')
  const [error, setError] = useState('')
  const [sketchContinuation, setSketchContinuation] = useState<{
    bundle: PluginBundle; source?: PluginStorageOrigin; documentId: string; generation: number; pageId: string; oldIds: string[]
  } | null>(null)
  const panelOpen = useRef(open)
  panelOpen.current = open
  useEffect(() => { if (!open) setSketchContinuation(null) }, [open])
  const [warnings, setWarnings] = useState<string[]>([])
  const [sketchCaseRepair, setSketchCaseRepair] = useState<
    | { kind: 'archive'; bytes: Uint8Array; repairs: readonly SketchScriptCaseRepair[] }
    | { kind: 'desktop-folder' }
    | { kind: 'desktop-archive' }
    | null
  >(null)
  const [consoleOpen, setConsoleOpen] = useState(false)
  const [consoleLogs, setConsoleLogs] = useState<string[]>([])
  const [running, setRunning] = useState(false)
  const runningRef = useRef(false)
  const [runningGrant, setRunningGrant] = useState<string | null>(null)
  const runningGrantRef = useRef<string | null>(null)
  const changeRunning = (value: boolean, grant: string | null = null) => {
    runningRef.current = value
    setRunning(value)
    const nextGrant = value ? grant : null
    runningGrantRef.current = nextGrant
    setRunningGrant(nextGrant)
  }
  const [activeSelectionGrant, setActiveSelectionGrant] = useState<string | null>(null)
  const [pending, setPending] = useState<{
    bundle: PluginBundle
    source?: PluginStorageOrigin
    launch?: PluginLaunchMode
    command?: string
    notes: string[]
    step: 'commands' | 'parameters' | 'selection-action'
  } | null>(null)
  const [commandPage, setCommandPage] = useState(0)
  const [paramValues, setParamValues] = useState<Record<string, PluginParameterValue>>({})
  const [paramLabels, setParamLabels] = useState<Record<string, string>>({})
  const [paramChoices, setParamChoices] = useState<{key: string; items: Array<{name: string; data: PluginParameterValue; icon?: string}>; error: string | null} | null>(null)
  const discovery = useRef<Promise<Awaited<ReturnType<typeof openPluginParameterDiscovery>> | null> | null>(null)
  const discoveryCleanup = useRef<(() => void) | null>(null)
  const discoverySequence = useRef(0)
  const submittingParameters = useRef(false)
  const [parameterBusy, setParameterBusy] = useState(false)
  const parameterDialog = pending?.step === 'parameters' ? pending : null

  // Palette file access is always host-owned: the renderer only receives bytes
  // from a user-chosen picker or writes through a host Save dialog. No paths
  // cross into the plugin guest.
  const paletteFileOpen = async (request: PluginPaletteFileOpenRequest): Promise<PluginPaletteFileOpenResult> => {
    if (!desktop?.pickFiles) throw new PluginApiError('permission_denied', 'Local palette file picker is unavailable in this host')
    const picked = await desktop.pickFiles({
      filters: [{ name: 'Sketch Palette', extensions: [request.extension] }],
      multiple: false,
    })
    if (picked.status === 'cancelled') return { cancelled: true }
    if (picked.status !== 'ok') throw new PluginApiError(picked.code === 'EXPORT_SAVE_REJECTED' ? 'invalid_value' : 'permission_denied', picked.message)
    const file = picked.files[0]
    if (!file || picked.files.length !== 1) throw new PluginApiError('invalid_value', 'Choose one local sketchpalette file')
    if (file.bytes.byteLength > request.maxBytes) throw new PluginApiError('plugin_limit', 'Sketch palette file exceeds the host palette limit')
    let text: string
    try { text = new TextDecoder('utf-8', { fatal: true }).decode(file.bytes) }
    catch { throw new PluginApiError('invalid_value', 'Sketch palette file is not valid UTF-8 text') }
    return { cancelled: false, name: file.displayName, text }
  }
  const paletteFileSave = async (request: PluginPaletteFileSaveRequest): Promise<PluginPaletteFileSaveResult> => {
    if (!desktop?.saveExportFile) throw new PluginApiError('permission_denied', 'Local palette save dialog is unavailable in this host')
    const bytes = new TextEncoder().encode(request.text)
    if (bytes.byteLength > request.maxBytes) throw new PluginApiError('plugin_limit', 'Sketch palette file exceeds the host palette limit')
    const saved = await desktop.saveExportFile({
      defaultName: request.suggestedName,
      bytes,
      filters: [{ name: 'Sketch Palette', extensions: [request.extension] }],
    })
    if (saved.status === 'cancelled') return { cancelled: true }
    if (saved.status !== 'ok') throw new PluginApiError(saved.code === 'EXPORT_SAVE_REJECTED' ? 'invalid_value' : 'permission_denied', saved.message)
    return { cancelled: false, name: saved.displayName }
  }

  const makeDesktopFetch = (grant?: string): PluginFetch | undefined => desktop?.plugins?.fetch
    ? async (input, init) => {
        const fetched = await desktop.plugins!.fetch!({
          ...(grant ? { grant } : {}),
          url: input,
          method: init.method,
          headers: init.headers,
          body: init.body ?? null,
        })
        if (fetched.status !== 'ok') {
          const message = fetched.status === 'cancelled' ? 'Plugin fetch cancelled' : fetched.message
          throw new PluginApiError('network_denied', message)
        }
        return {
          status: fetched.response.status,
          headers: fetched.response.headers,
          url: fetched.response.url,
          body: base64ToBytes(fetched.response.base64),
        }
      }
    : undefined

  useEffect(() => { setCommandPage(0) }, [pending?.step, pending?.bundle])

  useEffect(() => {
    // Do not start parameter discovery for a queued plugin while another
    // plugin is running: the desktop host owns one plugin UI window and one
    // message bridge, so discovery would observe or close the active run.
    if (!open || !parameterDialog || parameterDialog.bundle.sketchAdapter || running) return
    const abort = new AbortController()
    const grant = parameterDialog.source && 'folderGrant' in parameterDialog.source ? parameterDialog.source.folderGrant : undefined
    let activeDiscovery: Awaited<ReturnType<typeof openPluginParameterDiscovery>> | null = null
    let discoveryUiOpen = false
    const earlyMessages: unknown[] = []
    let cleaned = false
    const offMessage = desktop?.plugins?.onUiMessage?.(message => {
      if (cleaned || abort.signal.aborted) return
      if (!activeDiscovery) {
        if (earlyMessages.length < PLUGIN_LIMITS.pendingTurns) earlyMessages.push(message.pluginMessage)
        return
      }
      try {
        const delivered = activeDiscovery.deliver(message.pluginMessage)
        if (delivered) void delivered.catch(error => { void error })
      } catch (error) { void error }
    })
    const cleanup = () => {
      if (cleaned) return
      cleaned = true
      if (discoveryCleanup.current === cleanup) discoveryCleanup.current = null
      offMessage?.()
      if (discoveryUiOpen) {
        discoveryUiOpen = false
        closeUiQuietly()
      }
    }
    discoveryCleanup.current = cleanup
    const handle = openPluginParameterDiscovery(editor, parameterDialog.bundle, {
      command: parameterDialog.command,
      mode: parameterDialog.launch,
      signal: abort.signal,
      fetch: makeDesktopFetch(grant),
      onUi: ui => {
        if (cleaned || abort.signal.aborted || !desktop?.plugins) return
        if (ui.closed) {
          if (discoveryUiOpen) {
            discoveryUiOpen = false
            closeUiQuietly()
          }
          return
        }
        if (ui.visible !== false) return
        discoveryUiOpen = true
        void desktop.plugins.openUi({
          html: ui.html,
          width: ui.width,
          height: ui.height,
          title: ui.title,
          visible: false,
          ...(ui.themeColors ? { themeColors: true } : {}),
          ...(grant ? { grant } : {}),
          ...(parameterDialog.bundle.manifest.id ? { pluginId: parameterDialog.bundle.manifest.id } : {}),
        }).catch(error => { void error })
      },
      onPostMessage: message => {
        if (!cleaned && !abort.signal.aborted) void desktop?.plugins?.postUi?.({
          pluginMessage: message,
          ...(parameterDialog.bundle.manifest.id ? { pluginId: parameterDialog.bundle.manifest.id } : {}),
        })
      },
    }).then(context => {
      if (cleaned || abort.signal.aborted) { context.close(); return null }
      activeDiscovery = context
      for (const msg of earlyMessages.splice(0)) {
        try {
          const delivered = context.deliver(msg)
          if (delivered) void delivered.catch(error => { void error })
        } catch (error) { void error }
      }
      return context
    }).catch(() => null)
    discovery.current = handle
    return () => {
      ++discoverySequence.current
      discovery.current = null
      abort.abort()
      cleanup()
      void handle.then(context => context?.close())
    }
  }, [desktop, editor, open, parameterDialog, running])

  async function lookupParam(key: string, query: string, values: Record<string, PluginParameterValue>) {
    if (submittingParameters.current) return
    const sequence = ++discoverySequence.current
    const handle = discovery.current
    if (!handle) return
    try {
      const context = await handle
      if (!context || sequence !== discoverySequence.current || handle !== discovery.current) return
      const found = await context.suggest(key, query, values)
      if (sequence !== discoverySequence.current || handle !== discovery.current) return
      setParamChoices({ key, items: found.suggestions, error: found.error?.slice(0, 512) ?? null })
    } catch (cause) {
      if (sequence === discoverySequence.current) {
        const message = cause instanceof Error ? cause.message : String(cause)
        setParamChoices({ key, items: [], error: message.slice(0, 512) })
      }
    }
  }

  const [promptState, setPromptState] = useState<{
    request: PluginPromptRequest
    value: string
    formValues: PluginPromptFormValues
  } | null>(null)
  const [confirmRemove, setConfirmRemove] = useState<DeclaredPlugin | null>(null)
  const [removingGrant, setRemovingGrant] = useState<string | null>(null)
  const promptResolveRef = useRef<((result: PluginPromptResult) => void) | null>(null)
  const cancelPrompt = () => {
    const resolve = promptResolveRef.current
    promptResolveRef.current = null
    setPromptState(null)
    if (resolve) {
      try { resolve({ cancelled: true }) } catch (error) { void error }
    }
  }
  const closePanel = () => {
    // A host-owned prompt has no separate UI window to keep alive. Closing the
    // manager while a prompt is unanswered cancels and stops that run so the
    // plugin cannot stay stuck hidden with every Run button disabled. Plugins
    // with their own sandbox UI keep running when the manager closes (#5211).
    try {
      if (promptState || promptResolveRef.current) {
        setPending(null)
        stop()
      }
    } finally {
      setConfirmRemove(null)
      onClose()
    }
  }
  const closePanelRef = useRef(closePanel)
  closePanelRef.current = closePanel
  const escapePanel = () => {
    if (promptState || promptResolveRef.current) {
      cancelPrompt()
      return
    }
    if (confirmRemove) {
      setConfirmRemove(null)
      return
    }
    closePanel()
  }
  const escapePanelRef = useRef(escapePanel)
  escapePanelRef.current = escapePanel
  const [codegen, setCodegen] = useState<PluginCodegenOutput[]>([])
  const [enabled, setEnabled] = useState<DeclaredPlugin[] | null>(null)
  const [rescan, setRescan] = useState(0)
  const [activeTab, setActiveTab] = useState<'installed' | 'discover'>('installed')
  const [catalogSource, setCatalogSource] = useState<PluginCatalogSource>(() => uiMode === 'sketch' ? 'sketch' : 'figma')
  const [catalogState, setCatalogState] = useState<Partial<Record<PluginCatalogSource, CatalogLoadState>>>({})
  const [catalogQuery, setCatalogQuery] = useState('')
  const [catalogLimit, setCatalogLimit] = useState(CATALOG_PAGE_SIZE)
  const [installing, setInstalling] = useState<{ source: PluginCatalogSource; id: string; key: string; title: string } | null>(null)
  const [installError, setInstallError] = useState<{ code?: string; message: string } | null>(null)
  const [installSuccessName, setInstallSuccessName] = useState<string | null>(null)
  const installedCatalogRef = useRef<Record<string, string>>(readInstalledCatalogMap())
  const installedCatalogMetaRef = useRef<Record<string, InstalledCatalogMeta>>(readInstalledCatalogMeta())
  const [installedKeys, setInstalledKeys] = useState<Set<string>>(() => new Set(Object.keys(installedCatalogRef.current)))
  const installedCatalogNames = useMemo(() => {
    const names = new Set<string>()
    for (const plugin of enabled ?? []) {
      for (const value of [plugin.id, plugin.name, plugin.displayName]) {
        if (typeof value === 'string' && value.trim()) names.add(normalizeCatalogPluginName(value))
      }
    }
    return names
  }, [enabled])
  function reconcileInstalledCatalog(plugins: DeclaredPlugin[]) {
    const live = new Set<string>()
    for (const plugin of plugins) {
      if (plugin.id) live.add(plugin.id)
      if (plugin.name) live.add(plugin.name)
      if (plugin.displayName) live.add(plugin.displayName)
    }
    const current = installedCatalogRef.current
    const entries = Object.entries(current).filter(([, value]) => live.has(value))
    if (entries.length !== Object.keys(current).length) {
      const next = Object.fromEntries(entries)
      installedCatalogRef.current = next
      writeInstalledCatalogMap(next)
    }
    setInstalledKeys(new Set(Object.keys(installedCatalogRef.current)))
  }
  const catalogRequests = useRef<Record<PluginCatalogSource, number>>({ figma: 0, sketch: 0 })
  const catalogAlive = useRef(true)
  const catalogAvailable = Boolean(desktop?.plugins?.catalog)
  const catalogEntry = catalogState[catalogSource]
  const catalogItems = catalogEntry?.state === 'ready' ? catalogEntry.items : NO_CATALOG_ITEMS
  const normalizedCatalog = useMemo(() => catalogItems.map(item => ({
    item,
    // Precompute once per fetched list so typing never lowercases every item.
    haystack: `${item.title}\n${item.description}\n${item.author ?? ''}`.toLowerCase(),
  })), [catalogItems])
  const catalogNeedle = useMemo(() => catalogQuery.trim().toLowerCase(), [catalogQuery])
  const filteredCatalog = useMemo(
    () => catalogNeedle ? normalizedCatalog.filter(entry => entry.haystack.includes(catalogNeedle)) : normalizedCatalog,
    [normalizedCatalog, catalogNeedle],
  )
  const visibleCatalog = filteredCatalog.slice(0, catalogLimit)
  const showDiscover = catalogAvailable && activeTab === 'discover'
  // The panel lists the plugins this editor context can launch. Every granted
  // declaration stays in the catalog so a menu launch can still explain a
  // FigJam, Slides, or Buzz manifest.
  const visible = enabled?.filter(plugin => plugin.editorType.includes(editorType) && declaredPluginMatchesLayout(plugin, uiMode)) ?? null
  const activePluginId = useRef<string | undefined>(undefined)
  const controller = useRef<PluginController | null>(null)
  const selectionListener = useRef<SketchSelectionListener | null>(null)
  const runAbort = useRef<AbortController | null>(null)
  const nativeRun = useRef<{ grant: string } | null>(null)
  const pendingNativeCancel = useRef<Promise<void>>(Promise.resolve())
  const endStorage = useRef<(() => void) | null>(null)
  const backdrop = useRef<HTMLDivElement>(null)
  const closeButton = useRef<HTMLButtonElement>(null)
  const panelBodyRef = useRef<HTMLElement>(null)
  const activeStepRef = useRef<HTMLDivElement>(null)
  const promptRequest = promptState?.request ?? null
  const pendingStep = pending?.step ?? null
  // Keep in-panel command pickers, parameter forms, prompts, remove dialogs,
  // and errors visibly revealed at the top even if the user scrolled down a
  // long installed plugin list (#5348, #5349, #5350).
  useEffect(() => {
    if (!open || showDiscover) return
    if (!pending && !promptRequest && !confirmRemove && !error) return
    if (panelBodyRef.current) panelBodyRef.current.scrollTop = 0
    activeStepRef.current?.scrollIntoView?.({ block: 'nearest' })
    if (pendingStep === 'commands') {
      activeStepRef.current?.querySelector<HTMLButtonElement>('.plugin-command-list ul button:not(:disabled)')?.focus({ preventScroll: true })
    } else if (pendingStep === 'parameters') {
      activeStepRef.current?.querySelector<HTMLInputElement>('[data-testid="plugin-parameters-form"] input:not(:disabled)')?.focus({ preventScroll: true })
    } else if (pendingStep === 'selection-action') {
      activeStepRef.current?.querySelector<HTMLButtonElement>('[data-testid="plugin-selection-action-start"]:not(:disabled)')?.focus({ preventScroll: true })
    }
  }, [open, showDiscover, pending, pendingStep, promptRequest, confirmRemove, error])
  // The manager floats beside the canvas: it must not inert the page while a
  // plugin watches selection, document changes or codegen.
  useEffect(() => {
    if (open) closeButton.current?.focus({ preventScroll: true })
    else if (returnFocus?.isConnected) returnFocus.focus({ preventScroll: true })
  }, [open, returnFocus])
  useEffect(() => () => {
    if (returnFocus?.isConnected) returnFocus.focus({ preventScroll: true })
  }, [returnFocus])
  // A disabled focused control drops focus to BODY. Re-home only that case;
  // a deliberate canvas click or in-panel focus move must keep ownership.
  // Defer blur recovery past Blink's focusout microtask checkpoint so moving
  // between controls inside the panel never yanks focus back to Close.
  useEffect(() => {
    if (!open) return
    const root = backdrop.current
    if (!root) return
    let blurTimer: ReturnType<typeof setTimeout> | null = null
    const cancelPendingBlur = () => {
      if (blurTimer !== null) {
        clearTimeout(blurTimer)
        blurTimer = null
      }
    }
    const onFocusIn = (event: FocusEvent) => {
      if (event.target instanceof Node && root.contains(event.target)) cancelPendingBlur()
    }
    const retainAfterBlur = (event: FocusEvent) => {
      if (!(event.target instanceof Node) || !root.contains(event.target)) return
      if (event.relatedTarget instanceof Node) {
        cancelPendingBlur()
        return
      }
      cancelPendingBlur()
      blurTimer = setTimeout(() => {
        blurTimer = null
        if (!root.isConnected) return
        const active = document.activeElement
        if (active && active !== document.body && root.contains(active)) return
        if (active === document.body) closeButton.current?.focus({ preventScroll: true })
      }, 0)
    }
    document.addEventListener('focusin', onFocusIn)
    document.addEventListener('focusout', retainAfterBlur)
    return () => {
      cancelPendingBlur()
      document.removeEventListener('focusin', onFocusIn)
      document.removeEventListener('focusout', retainAfterBlur)
    }
  }, [open])
  useEffect(() => {
    if (!open) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.repeat || event.isComposing || event.keyCode === 229) return
      const root = backdrop.current
      if (!root || !root.isConnected) return
      if (document.querySelector('[aria-modal="true"], [role="alertdialog"]')) return
      const target = event.target
      if (modalOwnsKeyboard(target)) return
      const isNode = typeof Node !== 'undefined' && target instanceof Node
      const panel = root.querySelector('.plugin-panel')
      if (isNode && panel?.contains(target)) return
      const active = document.activeElement
      const activeInPanel = root.contains(active)
      const targetDetached = !isNode || target === document.body || target === document.documentElement
      const activeDetached = activeInPanel || !active || active === document.body || active === document.documentElement ||
        (active instanceof HTMLElement && !!active.closest('[inert]'))
      if (!targetDetached && !activeDetached) return
      if (!activeInPanel && targetDetached && active && active !== document.body && active !== document.documentElement &&
          !(active instanceof HTMLElement && active.closest('[inert]'))) return
      event.preventDefault()
      event.stopPropagation()
      escapePanelRef.current()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [open])
  const archive = useRef<HTMLInputElement>(null)
  const launchSeen = useRef<number | null>(null)
  const devActionSeen = useRef<number | null>(null)
  const runListedRef = useRef<(plugin: DeclaredPlugin, launch?: PluginLaunchMode, command?: string, request?: number) => Promise<void>>(async () => {})
  const generation = useRef(0)
  // Tracks the latest user/menu launch intent across async manifest/archive
  // reads and pending command/parameter choices. It is intentionally separate
  // from `generation` (the active plugin run token): stopping or finishing the
  // currently running plugin must not silently swallow a queued launch request.
  const launchRequests = useRef(0)
  const beginLaunchRequest = () => ++launchRequests.current
  const isCurrentLaunchRequest = (request: number) => request === launchRequests.current
  const cancelLaunchRequests = () => { launchRequests.current += 1 }
  const uiOpen = useRef(false)
  const uiRequest = useRef(0)
  const uiState = useRef<{ html: string; width: number; height: number; visible: boolean; closed?: boolean } | null>(null)
  const unlisten = useRef<(() => void) | null>(null)
  const unbindDrop = useRef<(() => void) | null>(null)
  const nativeCleanup = useRef<(() => void) | null>(null)
  const stopRef = useRef<(clearStatus?: boolean) => Promise<void>>(() => Promise.resolve())
  const lastMode = useRef({ mode, uiMode })
  const lastEditor = useRef(editor)
  const lastOpen = useRef(open)

  function closeUiQuietly(pluginId = activePluginId.current) {
    try {
      const pending = pluginId
        ? desktop?.plugins?.closeUi?.({ pluginId })
        : desktop?.plugins?.closeUi?.()
      if (pending && typeof pending.catch === 'function') void pending.catch(error => { void error })
    } catch (error) { void error }
  }

  function stop(clearStatus = false): Promise<void> {
    setSketchContinuation(null)
    generation.current += 1
    const closingPluginId = activePluginId.current
    activePluginId.current = undefined
    // Reset the manager immediately; cleanup below must never leave every row
    // disabled if a host/runtime teardown fails or races a late promise.
    changeRunning(false)
    // Capture and clear every ref before invoking cleanup so a failure in
    // QuickJS teardown or storage/drop cleanup can never leave the plugin
    // running, the UI window open, or load buttons disabled (#4651, #4652).
    const hadUi = uiOpen.current || uiState.current !== null
    const promptResolve = promptResolveRef.current
    promptResolveRef.current = null
    const abortController = runAbort.current
    runAbort.current = null
    const activeNative = nativeRun.current
    nativeRun.current = null
    const releaseStorage = endStorage.current
    endStorage.current = null
    const releaseDrop = unbindDrop.current
    unbindDrop.current = null
    const activeController = controller.current
    controller.current = null
    const activeSelection = selectionListener.current
    selectionListener.current = null
    setActiveSelectionGrant(null)
    const releaseListeners = unlisten.current
    unlisten.current = null
    const releaseDiscovery = discoveryCleanup.current
    discoveryCleanup.current = null
    const releaseNative = nativeCleanup.current
    nativeCleanup.current = null
    uiOpen.current = false
    uiState.current = null
    try { abortController?.abort() } catch (error) { void error }
    if (promptResolve) {
      try { promptResolve({ cancelled: true }) } catch (error) { void error }
    }
    setPromptState(null)
    try { releaseStorage?.() } catch (error) { void error }
    try { releaseDrop?.() } catch (error) { void error }
    try { activeController?.close() } catch (error) { void error }
    try { activeSelection?.stop('user') } catch (error) { void error }
    try { releaseListeners?.() } catch (error) { void error }
    try { releaseDiscovery?.() } catch (error) { void error }
    try { releaseNative?.() } catch (error) { void error }
    // No-UI plugins (for example layout-kit) never created a sandbox window;
    // do not send a spurious closeUi request through the desktop host.
    if (hadUi) closeUiQuietly(closingPluginId)
    let cancelPromise: Promise<void> = Promise.resolve()
    if (activeNative) {
      const cancelNative = desktop?.plugins?.cancelNative
      if (cancelNative) {
        cancelPromise = Promise.resolve()
          .then(() => cancelNative({ grant: activeNative.grant }))
          .then(() => undefined, error => { void error })
      }
    }
    pendingNativeCancel.current = pendingNativeCancel.current.then(() => cancelPromise, () => cancelPromise)
    setCodegen([])
    if (clearStatus) {
      setStatus('')
    } else {
      setStatus(current => (current === text.desktopUi || current === text.webUi ? '' : current))
    }
    return pendingNativeCancel.current
  }

  useEffect(() => () => { cancelLaunchRequests(); stop() }, [desktop])
  useEffect(() => {
    const offNotice = desktop?.plugins?.onUiNotice?.(notice => {
      if (notice.kind === 'download-saved') {
        setStatus(notice.filename ? text.downloadSaved(notice.filename) : text.downloadSaved('export'))
        return
      }
      if (notice.kind === 'download-cancelled') {
        setStatus(text.downloadCancelled)
        return
      }
      if (notice.kind === 'download-rejected') {
        setError(text.downloadRejected)
        return
      }
      if (notice.kind === 'network-wildcard-unsupported') {
        setWarnings(prev => prev.includes(text.uiNetworkWildcardUnsupported) ? prev : [...prev, text.uiNetworkWildcardUnsupported])
        return
      }
      if (notice.kind === 'network-blocked') {
        setWarnings(prev => prev.includes(text.uiNetworkBlocked) ? prev : [...prev, text.uiNetworkBlocked])
        return
      }
      if (notice.kind === 'dismiss-host') {
        if (open) closePanelRef.current()
        return
      }
      if (notice.kind === 'message-rejected') {
        setError(text.uiMessageRejected)
      }
    })
    return () => { offNotice?.() }
  }, [desktop, open, text])
  stopRef.current = stop
  useEffect(() => {
    if (lastMode.current.mode === mode && lastMode.current.uiMode === uiMode) return
    lastMode.current = { mode, uiMode }
    cancelLaunchRequests()
    setPending(null)
    setStatus('')
    setError('')
    setWarnings([])
    setConsoleLogs([])
    setSketchContinuation(null)
    stopRef.current(true)
  }, [mode, uiMode])

  useEffect(() => {
    if (lastEditor.current === editor) return
    lastEditor.current = editor
    cancelLaunchRequests()
    setPending(null)
    setStatus('')
    setError('')
    setWarnings([])
    setConsoleLogs([])
    stopRef.current()
  }, [editor])

  useEffect(() => {
    if (lastOpen.current === open) return
    lastOpen.current = open
    // Closing or reopening the manager drops stale diagnostics/status from an
    // earlier run instead of leaving a previous NSPanel error on screen (#5305).
    setError('')
    setStatus('')
    if (!open && promptResolveRef.current) stopRef.current()
  }, [open])
  const lastLayoutMode = useRef(uiMode)
  useEffect(() => {
    if (lastLayoutMode.current === uiMode) return
    lastLayoutMode.current = uiMode
    if (promptResolveRef.current) stopRef.current()
  }, [uiMode])

  useEffect(() => {
    if (typeof editor.subscribe !== 'function') return
    let watch = {
      pageId: editor.state.page, selection: editor.state.selection.join('\0'), revision: editor.state.version,
      documentId: editor.state.doc.id, session: editor.sessionGeneration,
      authored: editor.authoredDocument,
    }
    return editor.subscribe(() => {
      const next = {
        pageId: editor.state.page, selection: editor.state.selection.join('\0'), revision: editor.state.version,
        documentId: editor.state.doc.id, session: editor.sessionGeneration,
        authored: editor.authoredDocument,
      }
      const previous = watch
      watch = next
      const active = controller.current
      if (next.documentId !== previous.documentId || next.session !== previous.session) {
        cancelLaunchRequests()
        if (active || discovery.current || selectionListener.current || runAbort.current || promptResolveRef.current || runningRef.current) stopRef.current()
        setError('')
        setStatus('')
        setWarnings([])
        setPending(null)
        setSketchContinuation(null)
        return
      }
      if (next.pageId !== previous.pageId) setSketchContinuation(null)
      if (!active || active.closed) return
      const events = pluginEditorEvents(previous, next, active.applying)
      const failed = (failure: unknown) => {
        if (controller.current !== active) return
        setError(failure instanceof Error ? failure.message : String(failure))
        stopRef.current()
      }
      for (const event of events) {
        if (!active.watches(event)) continue
        try {
          const changes = event === 'documentchange' ? pluginDocumentChanges(previous.authored, next.authored) : undefined
          const delivered = active.emit(event, changes)
          if (delivered) void delivered.catch(failed)
        } catch (failure) { failed(failure) }
      }
      if (active.mode === 'codegen' && next.selection !== previous.selection) {
        try {
          void active.requestCodegen().then(requested => {
            if (controller.current === active && !requested) setCodegen([{ sections: [] }])
          }).catch(failed)
        } catch (failure) { failed(failure) }
      }
    })
  }, [editor])

  useEffect(() => {
    const list = desktop?.plugins?.list
    if (!list) return
    let live = true
    let requestGeneration = 0
    const refresh = () => {
      const request = ++requestGeneration
      void list().then(result => {
        if (!live || request !== requestGeneration) return
        if (result.status === 'ok') {
          const accepted = acceptedDeclaredPluginsForHost(result.plugins, editorType)
          setEnabled(accepted)
          if (activePluginId.current && accepted.some(plugin => plugin.id === activePluginId.current && declaredPluginMatchesLayout(plugin, uiMode) && plugin.disabled)) {
            stop()
            setError(text.pluginDisabled)
          }
          reconcileInstalledCatalog(accepted)
        }
        else if (result.status === 'error' || result.status === 'conflict') { setEnabled([]); setError(result.message) }
        else setEnabled([])
      }).catch(cause => {
        if (live && request === requestGeneration) { setEnabled([]); setError(cause instanceof Error ? cause.message : String(cause)) }
      })
    }
    refresh()
    const off = desktop.plugins?.onChanged?.(refresh)
    return () => { live = false; off?.() }
  }, [desktop, editorType, open, rescan])

  useEffect(() => {
    catalogAlive.current = true
    return () => { catalogAlive.current = false }
  }, [])

  useEffect(() => {
    setCatalogSource(uiMode === 'sketch' ? 'sketch' : 'figma')
  }, [uiMode])

  useEffect(() => {
    setCatalogLimit(CATALOG_PAGE_SIZE)
  }, [catalogSource, catalogQuery])

  useEffect(() => {
    if (!open || !catalogAvailable || activeTab !== 'discover') return
    if (catalogState[catalogSource]) return
    void loadCatalog(catalogSource)
  }, [open, catalogAvailable, activeTab, catalogSource, catalogState])

  async function loadCatalog(source: PluginCatalogSource, force = false) {
    const catalog = desktop?.plugins?.catalog
    if (!catalog) return
    if (!force && catalogState[source]) return
    catalogRequests.current[source] += 1
    const requestId = catalogRequests.current[source]
    setCatalogState(prev => ({ ...prev, [source]: { state: 'loading' } }))
    try {
      const result = await catalog({ source })
      if (!catalogAlive.current || catalogRequests.current[source] !== requestId) return
      if (result.status === 'ok') {
        setCatalogState(prev => ({
          ...prev,
          [source]: {
            state: 'ready',
            items: Array.isArray(result.items) ? result.items : [],
            truncated: Boolean(result.truncated),
            fetchedAt: typeof result.fetchedAt === 'number' ? result.fetchedAt : Date.now(),
          },
        }))
      } else if (result.status === 'cancelled') {
        setCatalogState(prev => ({ ...prev, [source]: { state: 'error', code: 'PLUGIN_CATALOG_CANCELLED', message: '' } }))
      } else {
        setCatalogState(prev => ({ ...prev, [source]: { state: 'error', code: result.code, message: result.message } }))
      }
    } catch (cause) {
      if (!catalogAlive.current || catalogRequests.current[source] !== requestId) return
      setCatalogState(prev => ({
        ...prev,
        [source]: { state: 'error', message: cause instanceof Error ? cause.message : String(cause) },
      }))
    }
  }

  async function installCatalogItem(item: PluginCatalogItem) {
    const install = desktop?.plugins?.installCatalog
    if (!install || installing || !item.downloadable) return
    const source = item.source
    const key = `${source}:${item.id}`
    setInstalling({ source, id: item.id, key, title: item.title })
    setInstallError(null)
    setInstallSuccessName(null)
    try {
      const result = await install({ source, id: item.id })
      if (!catalogAlive.current) return
      if (result.status === 'ok') {
        const name = result.name || item.title || item.id
        installedCatalogRef.current = { ...installedCatalogRef.current, [key]: result.pluginId || name }
        writeInstalledCatalogMap(installedCatalogRef.current)
        installedCatalogMetaRef.current = {
          ...installedCatalogMetaRef.current,
          [key]: {
            pluginId: result.pluginId || name,
            ...(item.version ? { version: item.version } : {}),
            ...(item.updated ? { updated: item.updated } : {}),
          },
        }
        writeInstalledCatalogMeta(installedCatalogMetaRef.current)
        setInstalledKeys(prev => new Set(prev).add(key))
        setInstallSuccessName(name)
        setRescan(value => value + 1)
      } else if (result.status === 'cancelled') {
        setInstallError({ code: 'PLUGIN_CATALOG_CANCELLED', message: '' })
      } else {
        setInstallError({ code: result.code, message: result.message })
      }
    } catch (cause) {
      if (catalogAlive.current) setInstallError({ message: cause instanceof Error ? cause.message : String(cause) })
    } finally {
      if (catalogAlive.current) setInstalling(current => current?.key === key ? null : current)
    }
  }

  async function run(manifestText: string, mainSource: string, uiHtml: string, notes: string[], command?: string) {
    try {
      const manifest = parseRichManifest(JSON.parse(manifestText))
      await runBundle({ manifest, main: mainSource, ui: uiHtml || null }, notes, { sample: true }, command)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
      if (!runningRef.current) {
        setPending(null)
        stop()
      }
    }
  }

  async function startSelectionListener(bundle: PluginBundle, source?: PluginStorageOrigin) {
    await stop()
    setPending(null)
    const token = generation.current
    const launchUiMode = interfacePreference.getSnapshot().uiMode
    setError('')
    setWarnings([])
    try {
      pluginLaunchContext(bundle.manifest, 'default')
      const grant = source && 'folderGrant' in source ? source.folderGrant : undefined
      activePluginId.current = bundle.manifest.id
      const nativeStorage = desktop?.plugins?.storage
      let storageRequest: PluginStorageRequest | undefined
      if (nativeStorage) {
        if (!source) throw new PluginApiError('storage_failed', 'Plugin storage needs an authorized package')
        const opened = await nativeStorage.begin({ source })
        if (opened.status !== 'ok') throw new PluginApiError('storage_failed', 'Could not open plugin storage')
        const lease = opened.token
        const end = () => { void nativeStorage.end({ token: lease }).catch(error => { void error }) }
        if (token !== generation.current) { end(); return }
        endStorage.current = end
        storageRequest = async operation => {
          const saved = await nativeStorage.call({ token: lease, operation })
          if (saved.status === 'ok') return saved.value
          if (saved.status === 'cancelled') throw new PluginApiError('storage_failed', 'Plugin storage request cancelled')
          const code = saved.code === 'PLUGIN_STORAGE_LIMIT' ? 'plugin_limit' : 'storage_failed'
          throw new PluginApiError(code, saved.message)
        }
      }
      const execSketchCommand = desktop?.plugins?.execSync
      const listener = createSketchSelectionListener(editor, bundle, {
        locale: typeof navigator === 'undefined' ? undefined : navigator.language,
        getTheme: currentSketchTheme,
        storageRequest,
        storageScope: bundle.storageScope,
        runSketchCommand: execSketchCommand && grant ? request => {
          const reply = execSketchCommand({ grant, ...request })
          if (reply.status !== 'ok') throw new PluginApiError(reply.code === 'PLUGIN_PROCESS_DENIED' ? 'process_denied' : 'process_failed', reply.message)
          return reply.result
        } : undefined,
        isModeCurrent: () => interfacePreference.getSnapshot().uiMode === launchUiMode &&
          mode === (interfacePreference.getSnapshot().uiMode === 'figma' && figmaDevMode() ? 'inspect' : 'default'),
        onNotify: message => { if (token === generation.current) setStatus(message) },
        onError: failure => {
          if (token !== generation.current) return
          setError(failure instanceof Error ? failure.message : String(failure))
          stop()
        },
        onStop: reason => {
          if (selectionListener.current === listener) {
            selectionListener.current = null
            setActiveSelectionGrant(null)
            changeRunning(false)
            const releaseStorage = endStorage.current
            endStorage.current = null
            try { releaseStorage?.() } catch (releaseError) { void releaseError }
            if (reason === 'document_changed' && token === generation.current) setStatus('')
          }
        },
      })
      listener.start()
      if (token !== generation.current) { listener.stop('dispose'); return }
      selectionListener.current = listener
      setActiveSelectionGrant(grant ?? '__archive__')
      setPending(null)
      changeRunning(true, grant ?? null)
      setStatus(text.selectionListenerActive(bundle.manifest.name))
    } catch (cause) {
      if (token === generation.current) {
        setError(cause instanceof Error ? cause.message : String(cause))
        stop()
      }
    }
  }

  async function runBundle(
    bundle: PluginBundle,
    notes: string[],
    source?: PluginStorageOrigin,
    command?: string,
    launch: PluginLaunchMode = mode,
    parameters?: Record<string, PluginParameterValue>,
    sketchSelection?: NonNullable<Parameters<typeof openPlugin>[2]>['sketchSelection'],
    explicitStart = false,
    request?: number,
  ) {
    const requestToken = request ?? beginLaunchRequest()
    if (!isCurrentLaunchRequest(requestToken)) return
    if (Boolean(bundle.sketchAdapter) !== (uiMode === 'sketch')) { setError(text.missing); return }
    if (enabled?.some(plugin => plugin.id === bundle.manifest.id && declaredPluginMatchesLayout(plugin, uiMode) && plugin.disabled)) { setError(text.pluginDisabled); return }
    const launchUiMode = interfacePreference.getSnapshot().uiMode
    const hasWildcardNetwork = bundle.manifest.networkDomains.some(domain => domain.trim() === '*')
    const initialWarnings = hasWildcardNetwork && !notes.includes(text.uiNetworkWildcardUnsupported)
      ? [...notes, text.uiNetworkWildcardUnsupported]
      : notes
    try { pluginLaunchContext(bundle.manifest, launch, command) }
    catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); return }
    // A pending command/parameter/selection choice is not a running plugin yet.
    // Keep any currently running plugin (and its UI/storage) alive until the
    // user actually confirms the choice and the new run starts.
    const queued = runningRef.current
    if (!queued) {
      setError('')
      setWarnings(initialWarnings)
    }
    // Action-only Sketch SelectionChanged plugins NEVER auto-run on discovery,
    // install, or archive load (#5137). Start only on explicit user action.
    if (!sketchSelection && bundle.sketchSelectionActionOnly) {
      if (explicitStart) {
        if (!isCurrentLaunchRequest(requestToken)) return
        await startSelectionListener(bundle, source)
        return
      }
      setPending({ bundle, source, launch, notes, step: 'selection-action' })
      if (!queued) setStatus(text.selectionListenerReady(bundle.manifest.name))
      return
    }
    // A manifest menu is a choice. Loading the file must not run commands[0].
    // Dev Mode codegen launches the plugin's codegen handler directly rather than
    // presenting standard interactive menu commands.
    if (!sketchSelection && command === undefined && launch !== 'codegen' && bundle.manifest.commands.length > 0) {
      setPending({ bundle, source, launch, notes, step: 'commands' })
      if (!queued) setStatus('')
      return
    }
    // Collect manifest parameters in the panel before starting the plugin.
    const definitions = pluginParametersForCommand(bundle.manifest, command)
    if (parameters === undefined && definitions.length > 0) {
      const defaults: Record<string, PluginParameterValue> = {}
      for (const param of definitions) {
        defaults[param.key] = param.type === 'boolean' ? false : ''
      }
      setParamValues(defaults)
      setParamLabels({})
      setParamChoices(null)
      setPending({ bundle, source, launch, command, notes, step: 'parameters' })
      if (!queued) setStatus('')
      return
    }
    if (!isCurrentLaunchRequest(requestToken)) return
    await stop()
    const token = generation.current
    const initialSelection = { documentId: editor.authoredDocument?.id ?? editor.state?.doc?.id ?? '', generation: editor.sessionGeneration,
      pageId: editor.state?.page ?? '', oldIds: [...(editor.state?.selection ?? [])] }
    setPending(null)
    setError('')
    setStatus('')
    setWarnings(initialWarnings)
    setConsoleLogs([])
    changeRunning(true, source && 'folderGrant' in source ? source.folderGrant : null)
    const abort = new AbortController()
    runAbort.current = abort
    const failed = (failure: unknown) => {
      if (token !== generation.current) return
      setError(failure instanceof Error ? failure.message : String(failure))
      stop()
      setStatus('')
    }
    try {
      const manifest = bundle.manifest
      const grant = source && 'folderGrant' in source ? source.folderGrant : undefined
      activePluginId.current = manifest.id
      if (grant) rememberLastPlugin({ grant, pluginId: manifest.id, ...(command === undefined ? {} : { command }) }, launchUiMode)
      const nativeStorage = desktop?.plugins?.storage
      let storageRequest: PluginStorageRequest | undefined
      if (nativeStorage) {
        if (!source) throw new PluginApiError('storage_failed', 'Plugin storage needs an authorized package')
        const opened = await nativeStorage.begin({ source })
        if (opened.status !== 'ok') throw new PluginApiError('storage_failed', 'Could not open plugin storage')
        const lease = opened.token
        const end = () => { void nativeStorage.end({ token: lease }).catch(error => { void error }) }
        if (token !== generation.current) { end(); return }
        endStorage.current = end
        storageRequest = async operation => {
          const saved = await nativeStorage.call({ token: lease, operation })
          if (saved.status === 'ok') return saved.value
          if (saved.status === 'cancelled') throw new PluginApiError('storage_failed', 'Plugin storage request cancelled')
          const code = saved.code === 'PLUGIN_STORAGE_LIMIT' ? 'plugin_limit' : 'storage_failed'
          throw new PluginApiError(code, saved.message)
        }
      }
      const execSketchCommand = desktop?.plugins?.execSync
      const desktopFetch = makeDesktopFetch(grant)
      const storageScope = source && 'sample' in source ? 'bundled:labeled-rectangles' : bundle.storageScope
      let activePlugin: PluginController | null = null
      let notified = false
      let uiPresented = false
      const earlyUiEvents: Array<{ kind: 'message'; pluginMessage: unknown } | { kind: 'drop'; pluginDrop: PluginUiDrop }> = []
      const deliverMessage = (target: PluginController, pluginMessage: unknown) => {
        if (token !== generation.current || target.closed) return
        try {
          const delivered = target.deliver(pluginMessage)
          if (delivered) void delivered.catch(failed)
        } catch (failure) { failed(failure) }
      }
      const deliverDrop = (target: PluginController, drop: PluginUiDrop) => {
        if (token !== generation.current || target.closed || !target.watches('drop')) return
        const { clientX, clientY, items, files, dropMetadata } = drop
        void target.dispatchUiDrop(
          { items, files },
          Number.isFinite(clientX) ? clientX : 0,
          Number.isFinite(clientY) ? clientY : 0,
          dropMetadata,
          () => token === generation.current && controller.current === target && !target.closed,
        ).catch(failed)
      }
      // Register UI bridge listeners before startup opens the Electron plugin
      // window: UI handshake messages and an early close can arrive while the
      // guest is still awaiting fonts or clientStorage.
      if (desktop?.plugins) {
        const plugins = desktop.plugins
        const offMessage = plugins.onUiMessage(message => {
          if (token !== generation.current) return
          if (!activePlugin) {
            if (earlyUiEvents.length >= PLUGIN_LIMITS.pendingTurns) {
              failed(new PluginApiError('plugin_limit', 'Too many pending plugin UI messages'))
              return
            }
            earlyUiEvents.push({ kind: 'message', pluginMessage: message.pluginMessage })
            return
          }
          deliverMessage(activePlugin, message.pluginMessage)
        })
        const offDrop = plugins.onUiDrop?.(message => {
          if (token !== generation.current) return
          if (!activePlugin) {
            if (earlyUiEvents.length >= PLUGIN_LIMITS.pendingTurns) {
              failed(new PluginApiError('plugin_limit', 'Too many pending plugin UI messages'))
              return
            }
            earlyUiEvents.push({ kind: 'drop', pluginDrop: message.pluginDrop })
            return
          }
          deliverDrop(activePlugin, message.pluginDrop)
        })
        const offClosed = plugins.onUiClosed(() => { if (token === generation.current) stop(true) })
        const offSketchUrl = plugins.onUiSketchUrl?.(message => {
          if (token !== generation.current || bundle.sketchAdapter !== true) return
          const active = controller.current ?? activePlugin
          if (!active || active.closed) return
          try {
            const pending = active.dispatchSketchUrl(message.url)
            if (pending) void pending.catch(failed)
          } catch (failure) { failed(failure) }
        })
        unlisten.current = () => { offMessage(); offDrop?.(); offClosed(); offSketchUrl?.() }
      }
      setStatus(manifest.name)
      const next = await openPlugin(editor, bundle, {
        command,
        sketchSelection,
        locale: typeof navigator === 'undefined' ? undefined : navigator.language,
        parameters,
        mode: launch,
        runSketchCommand: execSketchCommand && grant ? request => {
          const reply = execSketchCommand({ grant, ...request })
          if (reply.status !== 'ok') throw new PluginApiError(reply.code === 'PLUGIN_PROCESS_DENIED' ? 'process_denied' : 'process_failed', reply.message)
          return reply.result
        } : undefined,
        onPromptInput: request =>
          new Promise<PluginPromptResult>(resolve => {
            if (token !== generation.current) { resolve({ cancelled: true }); return }
            const previous = promptResolveRef.current
            promptResolveRef.current = resolve
            if (previous && previous !== resolve) {
              try { previous({ cancelled: true }) } catch (error) { void error }
            }
            const initial =
              request.type === 'selection' && request.possibleValues?.length
                ? request.initialValue ?? request.possibleValues[0]
                : request.initialValue ?? ''
            setPromptState({ request, value: initial, formValues: initialPromptFormValues(request.fields) })
          }),
        openPaletteFile: paletteFileOpen,
        savePaletteFile: paletteFileSave,
        isModeCurrent: () => interfacePreference.getSnapshot().uiMode === launchUiMode &&
          mode === (interfacePreference.getSnapshot().uiMode === 'figma' && figmaDevMode() ? 'inspect' : 'default'),
        onCodegen: output => { if (token === generation.current) setCodegen([output]) },
        signal: abort.signal,
        onError: failed,
        storageRequest,
        storageScope,
        getTheme: currentSketchTheme,
        fetch: desktopFetch,
        systemFonts: desktop?.fonts ? {
          list: async () => { const fonts = desktop.fonts!; let listed = await fonts.list(); for (let pages = 0; listed.status === 'ok' && listed.complete === false && pages < 64; pages++) listed = await fonts.list(); return listed.status === 'ok' ? listed.fonts : null },
          read: async request => { const read = await desktop.fonts!.read(request); return read.status === 'ok' ? desktopSystemFontRead(read) : null },
        } : undefined,
        openExternal: url => {
          const pending = desktop?.openExternalLink?.({ url })
          if (pending && typeof pending.then === 'function') void pending.catch(() => {})
        },
        onNotify: message => { if (token === generation.current) { notified = true; setStatus(message) } },
        onLog: message => {
          if (token === generation.current) setConsoleLogs(previous => previous.length >= PLUGIN_LIMITS.logLines ? previous : [...previous, message])
        },
        onLogClear: () => { if (token === generation.current) setConsoleLogs([]) },
        onUi: ui => {
          if (token !== generation.current) return
          const previous = uiState.current
          if (ui.closed) {
            uiState.current = null
            uiOpen.current = false
            closeUiQuietly(manifest.id)
            return
          }
          // Keep collapsed panels running without showing a clamped native window.
          const visible = ui.visible && ui.height > 0
          if (visible) uiPresented = true
          uiState.current = { html: ui.html, width: ui.width, height: ui.height, visible }
          if (!desktop?.plugins) { if (!notified) setStatus(text.webUi); return }
          if (uiOpen.current && previous && previous.html === ui.html) {
            if (ui.height > 0 && (previous.width !== ui.width || previous.height !== ui.height))
              void desktop.plugins.resizeUi?.({ width: ui.width, height: ui.height, ...(manifest.id ? { pluginId: manifest.id } : {}) })
            if (previous.visible !== visible) {
              const toggled = desktop.plugins.setUiVisible?.({ visible, ...(manifest.id ? { pluginId: manifest.id } : {}) })
              void toggled?.then(result => { if (result?.status === 'error') setError(result.message) })
            }
            return
          }
          // Headless figma.showUI(..., { visible: false }) still opens a hidden
          // sandbox window so its script loads and can exchange postMessages.
          // Allowed network domains are strictly host-derived from the grant.
          uiOpen.current = true
          const requestId = ++uiRequest.current
          void desktop.plugins.openUi({
            html: ui.html,
            width: ui.width,
            height: ui.height,
            title: ui.title,
            ...(!visible ? { visible: false } : {}),
            ...(ui.themeColors ? { themeColors: true } : {}),
            ...(grant ? { grant } : {}),
            ...(manifest.id ? { pluginId: manifest.id } : {}),
          }).then(opened => {
            if (token !== generation.current) {
              // The run was stopped while Electron was opening the sandbox
              // window. Close a late window so it cannot outlive its run.
              if (uiRequest.current === requestId) closeUiQuietly(manifest.id)
              return
            }
            if (opened.status === 'cancelled') { stop(true); return }
            if (opened.status !== 'ok') {
              failed(new PluginApiError('plugin_failed', opened.message))
              return
            }
            if (opened.warning === 'PLUGIN_NETWORK_WILDCARD_UNSUPPORTED') {
              setWarnings(prev => prev.includes(text.uiNetworkWildcardUnsupported) ? prev : [...prev, text.uiNetworkWildcardUnsupported])
            }
            if (visible && !notified) setStatus(text.desktopUi)
          }).catch(failed)
        },
        onPostMessage: message => {
          if (token === generation.current) void desktop?.plugins?.postUi({ pluginMessage: message, ...(manifest.id ? { pluginId: manifest.id } : {}) })
        },
        onClose: message => {
          // closePlugin runs inside a guest host call; finalize the panel only
          // after that turn returns, so a finished plugin frees its window,
          // subscriptions and load entries without a manual stop (#207).
          queueMicrotask(() => {
            if (token !== generation.current) return
            stop()
            if (message) setStatus(message)
            else if (!notified && !uiPresented) setStatus(text.finished(manifest.name))
            const associated = bundle.sketchSelectionFinished
            if (!sketchSelection && launch === 'default' && panelOpen.current &&
                (editor.authoredDocument?.id ?? editor.state?.doc?.id ?? '') === initialSelection.documentId &&
                editor.sessionGeneration === initialSelection.generation && editor.state?.page === initialSelection.pageId &&
                associated && (command !== undefined ? associated.includes(command) : associated.length === 1 && !bundle.manifest.commands.length)) {
              setSketchContinuation({ bundle, source, ...initialSelection })
            }
          })
        },
      })
      if (token !== generation.current) { next.close(); return }
      controller.current = next
      activePlugin = next
      for (const event of earlyUiEvents.splice(0)) {
        if (token !== generation.current || next.closed) break
        if (event.kind === 'message') deliverMessage(next, event.pluginMessage)
        else deliverDrop(next, event.pluginDrop)
        if (next.closed) break
      }
      if (next.mode === 'default' && !next.closed) unbindDrop.current = bindLocalPngDrop(editor, next, failed)
      if (next.mode === 'codegen') void next.requestCodegen().then(requested => {
        if (token === generation.current && !requested) setCodegen([{ sections: [] }])
      }).catch(failed)
    } catch (cause) { failed(cause) }
  }

  async function runSample() {
    await run(samplePlugin.manifestText, samplePlugin.mainSource, samplePlugin.uiHtml, [], 'run')
  }

  async function runNativeGrant(grant: string, manifest: NativePluginManifest, command?: string) {
    const plugins = desktop?.plugins
    const runNative = plugins?.runNative
    if (!runNative) { setError(text.nativeUnavailable); return }
    await stop()
    setPending(null)
    const token = generation.current
    const launchUiMode = interfacePreference.getSnapshot().uiMode
    setError('')
    setWarnings([])
    setStatus('')
    let uiUnsubscribe: (() => void) | null = null
    let offRequest: (() => void) | null = null
    let uiOpened = false
    let nativeToken = ''
    let tokenBound = false
    let nativeClosed = false
    const nativeTransaction = createNativeDocumentTransaction(editor)
    const cleanupNative = () => {
      nativeClosed = true
      uiUnsubscribe?.()
      uiUnsubscribe = null
      offRequest?.()
      offRequest = null
      if (uiOpened) { uiOpened = false; closeUiQuietly(manifest.id) }
    }
    const handleRequest = async (request: NativePluginHostRequest) => {
      const respond = plugins?.respondNativeHostRequest
      if (!respond) return
      if (!tokenBound) {
        nativeToken = request.token
        tokenBound = true
      }
      if (request.token !== nativeToken) {
        try { await respond({ token: request.token, id: request.id, ok: false, error: 'Native plugin session is not active' }) }
        catch (error) { void error }
        return
      }
      if (nativeClosed || token !== generation.current || interfacePreference.getSnapshot().uiMode !== launchUiMode) {
        try { await respond({ token: request.token, id: request.id, ok: false, error: 'Plugin stopped' }) }
        catch (error) { void error }
        return
      }
      try {
        let result: unknown
        if (request.method === 'document.read') result = nativeTransaction.read(request.params)
        else if (request.method === 'document.write') result = nativeTransaction.write(request.params)
        else if (request.method === 'ui.open') {
          if (!plugins?.openUi) throw new Error('Plugin UI window is unavailable')
          const raw = request.params && typeof request.params === 'object' && !Array.isArray(request.params)
            ? request.params as Record<string, unknown> : {}
          const html = typeof raw.html === 'string' ? raw.html : ''
          if (!html || html.length > PLUGIN_LIMITS.uiBytes) throw new Error('Native plugin UI document is invalid')
          const width = typeof raw.width === 'number' && Number.isFinite(raw.width) ? Math.max(80, Math.min(2400, Math.floor(raw.width))) : 300
          const height = typeof raw.height === 'number' && Number.isFinite(raw.height) ? Math.max(40, Math.min(1600, Math.floor(raw.height))) : 200
          const title = typeof raw.title === 'string' && raw.title.trim() ? raw.title.trim().slice(0, 120) : manifest.name
          const opened = await plugins.openUi({ html, width, height, title, ...(raw.visible === false ? { visible: false } : {}), grant, ...(manifest.id ? { pluginId: manifest.id } : {}) })
          if (token !== generation.current || interfacePreference.getSnapshot().uiMode !== launchUiMode) {
            // The layout switched while Electron was opening the window. Close
            // the late native UI so it cannot survive into the other layout.
            closeUiQuietly(manifest.id)
            throw new Error('Plugin stopped')
          }
          if (opened.status === 'cancelled') throw new Error('Plugin UI opening was cancelled')
          if (opened.status !== 'ok') throw new Error(opened.message)
          if (!uiUnsubscribe && plugins.onUiMessage) {
            uiUnsubscribe = plugins.onUiMessage(message => {
              if (!nativeToken) return
              void plugins.sendNativeHostEvent?.({ token: nativeToken, event: 'ui.message', payload: message.pluginMessage })
            })
          }
          uiOpened = true
          result = { opened: true }
        } else if (request.method === 'ui.post') {
          const raw = request.params && typeof request.params === 'object' && !Array.isArray(request.params)
            ? request.params as Record<string, unknown> : {}
          const posted = await plugins?.postUi?.({ pluginMessage: raw.message ?? null, ...(manifest.id ? { pluginId: manifest.id } : {}) })
          if (posted && posted.status === 'error') throw new Error(posted.message)
          result = { posted: true }
        } else if (request.method === 'ui.close') {
          await plugins?.closeUi?.(manifest.id ? { pluginId: manifest.id } : undefined)
          uiUnsubscribe?.()
          uiUnsubscribe = null
          uiOpened = false
          result = { closed: true }
        } else {
          throw Object.assign(new Error('Unsupported native plugin host method'), { code: 'NATIVE_PROTOCOL_ERROR' })
        }
        await respond({ token: request.token, id: request.id, ok: true, result })
      } catch (cause) {
        const message = cause instanceof Error ? cause.message.slice(0, 300) : 'Native plugin host request failed'
        const rawCode = (cause as { code?: unknown } | null)?.code
        const code = typeof rawCode === 'string' && /^[A-Z][A-Z0-9_]{0,63}$/.test(rawCode) ? rawCode : undefined
        try { await respond({ token: request.token, id: request.id, ok: false, ...(code ? { code } : {}), error: message }) }
        catch (error) { if (token === generation.current) setError(error instanceof Error ? error.message : 'Native plugin host request failed') }
      }
    }
    offRequest = plugins?.onNativeHostRequest?.(request => { void handleRequest(request) }) ?? null
    nativeCleanup.current = cleanupNative
    changeRunning(true, grant)
    activePluginId.current = manifest.id
    const activeNative = { grant }
    nativeRun.current = activeNative
    rememberLastPlugin({ grant, pluginId: manifest.id, ...(command === undefined ? {} : { command }) }, launchUiMode)
    try {
      const reply = await runNative({ grant, input: command === undefined ? {} : { command } })
      const currentRun = token === generation.current && !nativeClosed
      if (reply.status === 'ok' && currentRun) nativeTransaction.commit()
      else if (!nativeTransaction.rollback() && currentRun) {
        setError('Native plugin document changes could not be rolled back')
        return
      }
      if (!currentRun) return
      if (reply.status === 'cancelled') return
      if (reply.status !== 'ok') { setError(reply.message); return }
      const message = reply.messages.length ? reply.messages[reply.messages.length - 1].text : ''
      setStatus(message || text.finished(manifest.name))
    } catch (cause) {
      if (!nativeTransaction.rollback() && token === generation.current) {
        setError('Native plugin document changes could not be rolled back')
        return
      }
      if (token === generation.current) setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      if (nativeTransaction.active) nativeTransaction.rollback()
      if (nativeCleanup.current === cleanupNative) nativeCleanup.current = null
      cleanupNative()
      if (nativeRun.current === activeNative) nativeRun.current = null
      if (token === generation.current) { activePluginId.current = undefined; changeRunning(false) }
    }
  }

  async function runManifest(
    grant: string,
    manifestText: string,
    launch: PluginLaunchMode = mode,
    sketchFiles?: string[],
    manifestPath?: string,
    command?: string,
    sketchResources?: string[],
    explicitStart = false,
    request: number = beginLaunchRequest(),
    sketchCommandIndex?: SketchCommandIndex,
    sketchCommandSubset?: SketchManifestSubsetInfo,
  ) {
    const plugins = desktop?.plugins
    if (!plugins || !isCurrentLaunchRequest(request)) return
    const rawManifest = JSON.parse(manifestText)
    if (isNativePluginManifest(rawManifest)) {
      await runNativeGrant(grant, parseNativePluginManifest(rawManifest), command)
      return
    }
    const sketchManifest = isSketchPluginManifest(rawManifest, manifestPath ?? '')
    if (sketchManifest !== (uiMode === 'sketch')) { setError(text.missing); return }
    if (sketchManifest) {
      let effectiveManifest = rawManifest
      let effectiveSketchCommandIndex = sketchCommandIndex
      let effectiveSketchCommandSubset = sketchCommandSubset
      const parsed = parseSketchManifest(rawManifest)
      // Host folder scans may cap the auxiliary sketchFiles list; always include
      // declared command scripts authorized by the same grant so admission does
      // not drop declared local commands.
      const declaredPaths = [
        ...(effectiveSketchCommandIndex?.commands.map(cmd => cmd.script) ?? parsed.commands.map(cmd => cmd.script)),
        ...(parsed.selectionFinished ? [parsed.selectionFinished.script] : []),
      ]
      const paths = [...new Set([...(sketchFiles ?? []), ...declaredPaths])]
      let effectiveSketchResources = sketchResources ?? []
      const files = new Map<string, string>()
      for (let first = 0; first < paths.length; first += 2) {
        const requested = paths.slice(first, first + 2)
        const read = await plugins.read({ grant, paths: requested })
        if (!isCurrentLaunchRequest(request) || read.status === 'cancelled') return
        if (read.status !== 'ok') { setPending(null); setError(read.message); return }
        if (typeof read.manifestText === 'string') {
          try { effectiveManifest = JSON.parse(read.manifestText) } catch { /* keep initial manifest */ }
        }
        if (read.sketchCommandIndex) effectiveSketchCommandIndex = read.sketchCommandIndex
        if (read.sketchCommandSubset) effectiveSketchCommandSubset = read.sketchCommandSubset
        if (Array.isArray(read.sketchResources)) {
          effectiveSketchResources = read.sketchResources
        }
        if (Array.isArray(read.sketchFiles)) {
          for (const candidate of read.sketchFiles) {
            if (typeof candidate === 'string' && !paths.includes(candidate)) paths.push(candidate)
          }
        }
        for (const path of requested) {
          const content = read.files[path]
          if (typeof content === 'string') files.set(path, content)
        }
      }
      const resources = new Map<string, Uint8Array>()
      const resourcePaths = effectiveSketchResources
      if (resourcePaths.length && plugins.readResources) {
        for (let first = 0; first < resourcePaths.length; first += 16) {
          const requested = resourcePaths.slice(first, first + 16)
          const read = await plugins.readResources({ grant, paths: requested })
          if (!isCurrentLaunchRequest(request) || read.status === 'cancelled') return
          if (read.status !== 'ok') { setPending(null); setError(read.message); return }
          for (const path of requested) {
            const encoded = read.files[path]
            if (typeof encoded !== 'string') continue
            resources.set(path, base64ToBytes(encoded))
          }
        }
      }
      if (!isCurrentLaunchRequest(request)) return
      const bundle = buildSketchPluginBundle(effectiveManifest, files, resources, {
        ...(effectiveSketchCommandIndex ? { sketchCommandIndex: effectiveSketchCommandIndex } : {}),
        ...(effectiveSketchCommandSubset ? { sketchCommandSubset: effectiveSketchCommandSubset } : {}),
      })
      await runBundle(bundle, [], { folderGrant: grant }, command, launch, undefined, undefined, explicitStart, request)
      return
    }
    const manifest = parseRichManifest(rawManifest, { desktopFolder: true })
    const paths = [manifest.main, ...pluginUiPaths(manifest)]
    const files = new Map<string, string>()
    let remaining = pluginUiLimitBytes(manifest)
    for (let first = 0; first < paths.length; first += 2) {
      const requested = paths.slice(first, first + 2)
      const read = await plugins.read({ grant, paths: requested })
      if (!isCurrentLaunchRequest(request) || read.status === 'cancelled') return
      if (read.status !== 'ok') { setPending(null); setError(read.message); return }
      for (const path of requested) {
        const content = read.files[path]
        if (typeof content !== 'string') throw missingPluginSource(manifest, path)
        if (path !== manifest.main) remaining -= assertPluginSource(content, path, remaining)
        files.set(path, content)
      }
    }
    if (!isCurrentLaunchRequest(request)) return
    await runBundle(pluginBundleFromSources(manifest, upgradeLegacyBundledSampleFiles(manifest, files)), [], { folderGrant: grant }, command, launch, undefined, undefined, false, request)
  }

  async function runListed(plugin: DeclaredPlugin, launch: PluginLaunchMode = mode, command?: string, request: number = beginLaunchRequest()) {
    if (!isCurrentLaunchRequest(request)) return
    if (!runningRef.current) {
      setError('')
      setStatus('')
      setWarnings([])
    }
    if (!declaredPluginMatchesLayout(plugin, uiMode)) { setError(text.missing); return }
    if (plugin.disabled) { setError(text.pluginDisabled); return }
    try {
      if (plugin.native) {
        await runNativeGrant(plugin.grant, parseNativePluginManifest(JSON.parse(plugin.manifestText)), command)
        return
      }
      await runManifest(plugin.grant, plugin.manifestText, launch, plugin.sketchFiles, plugin.manifestPath, command, plugin.sketchResources, true, request, plugin.sketchCommandIndex, plugin.sketchCommandSubset)
    }
    catch (cause) {
      if (!isCurrentLaunchRequest(request)) return
      setError(cause instanceof Error ? cause.message : String(cause))
      if (!runningRef.current) {
        setPending(null)
        stop()
      }
    }
  }
  runListedRef.current = runListed

  useEffect(() => {
    if (!launch || launchSeen.current === launch.token) return
    if (launch.grant && enabled === null) return
    if (!launch.grant && launch.pluginId && enabled === null && desktop?.plugins?.list) return
    launchSeen.current = launch.token
    const request = beginLaunchRequest()
    const findPlugin = (plugins: DeclaredPlugin[]) => (launch.pluginId
      ? plugins.find(plugin => {
          try {
            const raw = JSON.parse(plugin.manifestText) as { id?: unknown }
            const id = typeof raw.id === 'string'
              ? raw.id
              : typeof raw.id === 'number' && Number.isSafeInteger(raw.id) && raw.id > 0
                ? String(raw.id)
                : isSketchPluginManifest(raw, plugin.manifestPath ?? '') ? parseSketchManifest(raw).id : ''
            return id === launch.pluginId
          } catch { return false }
        })
      : undefined) ?? (launch.grant ? plugins.find(plugin => plugin.grant === launch.grant) : undefined)
    const entry = enabled ? findPlugin(enabled) : undefined
    if (entry) {
      void runListedRef.current(entry, mode, launch.command, request)
      return
    }
    const list = desktop?.plugins?.list
    if (!list) {
      setError(launch.pluginId ? `${text.missing} (${launch.pluginId}${launch.command ? ` · ${launch.command}` : ''})` : text.missing)
      return
    }
    let live = true
    void list().then(result => {
      if (!live || !isCurrentLaunchRequest(request)) return
      if (result.status !== 'ok') {
        if (result.status === 'error' || result.status === 'conflict') setError(result.message)
        else setError(text.missing)
        return
      }
      const fresh = acceptedDeclaredPluginsForHost(result.plugins, editorType)
      setEnabled(fresh)
      const refreshed = findPlugin(fresh)
      if (!refreshed) {
        setError(launch.pluginId ? `${text.missing} (${launch.pluginId}${launch.command ? ` · ${launch.command}` : ''})` : text.missing)
        return
      }
      void runListedRef.current(refreshed, mode, launch.command, request)
    }).catch(cause => {
      if (live && isCurrentLaunchRequest(request)) setError(cause instanceof Error ? cause.message : String(cause))
    })
    return () => { live = false }
  }, [launch, enabled, desktop, mode, text.missing])

  async function loadArchiveBytes(bytes: Uint8Array, repairSketchCase = false, existingRequest?: number) {
    const request = existingRequest ?? beginLaunchRequest()
    try {
      const compileSource = desktop?.plugins?.compileSource
      const compile = compileSource ? async (source: string) => {
        const compiled = await compileSource({ source })
        if (compiled.status === 'ok') return compiled.script
        throw new PluginApiError('invalid_plugin', compiled.status === 'cancelled' ? 'Plugin source compilation cancelled' : compiled.message)
      } : undefined
      const options = repairSketchCase ? { repairSketchCase: true } : {}
      const bundle = compile
        ? await pluginBundleFromZip(bytes, compile, options)
        : pluginBundleFromZip(bytes, options)
      if (!isCurrentLaunchRequest(request)) return
      setSketchCaseRepair(null)
      await runBundle(bundle, [], undefined, undefined, mode, undefined, undefined, false, request)
    } catch (cause) {
      if (!isCurrentLaunchRequest(request)) return
      if (!repairSketchCase && cause instanceof SketchScriptCaseRepairRequiredError) {
        setSketchCaseRepair({ kind: 'archive', bytes, repairs: cause.repairs })
        setError('')
        return
      }
      setSketchCaseRepair(null)
      setError(cause instanceof Error ? cause.message : String(cause))
      if (!runningRef.current) {
        setPending(null)
        stop()
      }
    }
  }

  async function loadArchive(file: File) {
    const request = beginLaunchRequest()
    try {
      if (file.size > PLUGIN_LIMITS.zipBytes) throw new PluginApiError('plugin_too_large', `Plugin archive exceeds ${Math.floor(PLUGIN_LIMITS.zipBytes / (1024 * 1024))} MB`)
      const bytes = new Uint8Array(await file.arrayBuffer())
      if (!isCurrentLaunchRequest(request)) return
      await loadArchiveBytes(bytes, false, request)
    } catch (cause) {
      if (!isCurrentLaunchRequest(request)) return
      setError(cause instanceof Error ? cause.message : String(cause))
      if (!runningRef.current) {
        setPending(null)
        stop()
      }
    }
  }

  async function pickDesktopArchive(repairSketchCase = false) {
    const pickArchive = desktop?.plugins?.pickArchive
    if (!pickArchive) {
      archive.current?.click()
      return
    }
    const request = beginLaunchRequest()
    const picked = repairSketchCase ? await pickArchive({ repairSketchCase: true }) : await pickArchive()
    if (!isCurrentLaunchRequest(request) || picked.status === 'cancelled') return
    if (picked.status !== 'ok') {
      if (!repairSketchCase && picked.code === 'PLUGIN_INSTALL_SKETCH_CASE_REPAIR') {
        setSketchCaseRepair({ kind: 'desktop-archive' })
        setError('')
        return
      }
      setSketchCaseRepair(null)
      const key = picked.code ? FOLDER_INSTALL_ERROR_COPY[picked.code] : undefined
      setError(key ? text.folderErrors[key] : picked.message)
      return
    }
    setSketchCaseRepair(null)
    setRescan(value => value + 1)
    setStatus(text.folderInstalled(picked.displayName))
    if (picked.disabled) { setError(''); return }
    try { await runManifest(picked.grant, picked.manifestText, mode, picked.sketchFiles, picked.manifestPath, undefined, picked.sketchResources, false, request, picked.sketchCommandIndex, picked.sketchCommandSubset) }
    catch (cause) {
      if (!isCurrentLaunchRequest(request)) return
      setStatus('')
      setError(cause instanceof Error ? cause.message : String(cause))
      if (!runningRef.current) {
        setPending(null)
        stop()
      }
    }
  }

  async function toggleInstalledPlugin(plugin: DeclaredPlugin) {
    const setEnabledOnHost = desktop?.plugins?.setEnabled
    if (!setEnabledOnHost || removingGrant !== null) return
    const targetRunning = runningRef.current && (
      runningGrantRef.current === plugin.grant ||
      (!runningGrantRef.current && activePluginId.current === plugin.id)
    )
    if (targetRunning) { setError(text.enableBusy); return }
    // Changing an idle sibling's enabled state must not tear down another
    // running plugin. Clear local pending state only when nothing else runs.
    if (!runningRef.current) stop()
    setRemovingGrant(plugin.grant)
    setError('')
    try {
      const enabled = plugin.disabled === true
      const result = await setEnabledOnHost({ grant: plugin.grant, enabled })
      if (result.status === 'cancelled') return
      if (result.status !== 'ok') { setError(result.message); return }
      setEnabled(current => current?.map(item => item.grant === plugin.grant
        ? { ...item, disabled: result.disabled ? true : undefined } : item) ?? null)
      if (!enabled) {
        clearLastPlugin({ grant: plugin.grant, pluginId: plugin.id })
      }
      setStatus(text.enableChanged(plugin.name, enabled))
      setRescan(value => value + 1)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : text.enableFailed)
    } finally { setRemovingGrant(current => current === plugin.grant ? null : current) }
  }

  async function removeInstalledPlugin(plugin: DeclaredPlugin) {
    const remove = desktop?.plugins?.remove
    if (!remove || removingGrant !== null) return
    if (runningRef.current && runningGrantRef.current === plugin.grant) {
      setError(text.removeErrors.busy)
      setConfirmRemove(null)
      return
    }
    setRemovingGrant(plugin.grant)
    setError('')
    try {
      const removed = await remove({ grant: plugin.grant })
      if (removed.status === 'cancelled') return
      if (removed.status !== 'ok') {
        const key = removed.code ? REMOVE_ERROR_COPY[removed.code] : undefined
        setError(key ? text.removeErrors[key] : removed.message)
        return
      }
      setConfirmRemove(null)
      if (pending?.source && 'folderGrant' in pending.source && pending.source.folderGrant === plugin.grant) {
        setPending(null)
      }
      clearLastPlugin({ grant: plugin.grant, pluginId: plugin.id })
      reconcileInstalledCatalog((enabled ?? []).filter(entry => entry.id !== plugin.id))
      const nextStored = installedCatalogRef.current
      const nextMeta = Object.fromEntries(
        Object.entries(installedCatalogMetaRef.current).filter(([key, meta]) =>
          Object.hasOwn(nextStored, key) && meta.pluginId !== plugin.id),
      )
      installedCatalogMetaRef.current = nextMeta
      writeInstalledCatalogMeta(nextMeta)
      setStatus(text.pluginRemoved(removed.name || plugin.name))
      setRescan(value => value + 1)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : text.removeErrors.failed)
    } finally {
      setRemovingGrant(current => current === plugin.grant ? null : current)
    }
  }

  async function openPluginsFolder() {
    const showFolder = desktop?.plugins?.showFolder
    if (!showFolder) return
    try {
      const result = await showFolder()
      if (result.status === 'error' || result.status === 'conflict') setError(result.message)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    }
  }

  async function loadFolder(repairSketchCase = false) {
    const plugins = desktop?.plugins
    if (!plugins) return
    const request = beginLaunchRequest()
    const picked = repairSketchCase ? await plugins.pick({ repairSketchCase: true }) : await plugins.pick()
    if (!isCurrentLaunchRequest(request) || picked.status === 'cancelled') return
    if (picked.status !== 'ok') {
      if (!repairSketchCase && picked.code === 'PLUGIN_INSTALL_SKETCH_CASE_REPAIR') {
        setSketchCaseRepair({ kind: 'desktop-folder' })
        setError('')
        return
      }
      setSketchCaseRepair(null)
      const key = picked.code ? FOLDER_INSTALL_ERROR_COPY[picked.code] : undefined
      setError(key ? text.folderErrors[key] : picked.message)
      return
    }
    setSketchCaseRepair(null)
    setRescan(value => value + 1)
    setStatus(text.folderInstalled(picked.displayName))
    if (picked.disabled) { setError(''); return }
    try { await runManifest(picked.grant, picked.manifestText, mode, picked.sketchFiles, picked.manifestPath, undefined, picked.sketchResources, false, request, picked.sketchCommandIndex, picked.sketchCommandSubset) }
    catch (cause) {
      if (!isCurrentLaunchRequest(request)) return
      setStatus('')
      setError(cause instanceof Error ? cause.message : String(cause))
      if (!runningRef.current) {
        setPending(null)
        stop()
      }
    }
  }

  async function hotReloadPlugin() {
    const plugins = desktop?.plugins
    if (!plugins) { setError(text.hotReloadUnavailable); return }
    const last = lastPluginLaunch(uiMode)
    const targetId = activePluginId.current ?? last?.pluginId
    const targetGrant = runningGrantRef.current ?? last?.grant
    if (!targetId && !targetGrant) { setError(text.hotReloadUnavailable); return }
    let entries: DeclaredPlugin[] | null = null
    if (plugins.list) {
      try {
        const result = await plugins.list()
        if (result.status !== 'ok') { setError(text.hotReloadUnavailable); return }
        entries = acceptedDeclaredPluginsForHost(result.plugins, editorType)
        setEnabled(entries)
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : String(cause))
        return
      }
    }
    const source = entries ?? enabled
    const plugin = (targetId ? source?.find(item => item.id === targetId) : undefined) ??
      (targetGrant ? source?.find(item => item.grant === targetGrant) : undefined)
    if (!plugin || plugin.disabled) { setError(text.hotReloadUnavailable); return }
    const command = last && ((targetId && last.pluginId === targetId) || (targetGrant && last.grant === targetGrant))
      ? last.command : undefined
    setStatus(text.hotReloaded(plugin.name))
    await runListed(plugin, mode, command)
  }

  useEffect(() => {
    if (!open || !devAction || devActionSeen.current === devAction.token) return
    devActionSeen.current = devAction.token
    if (devAction.action === 'toggle-console') { setConsoleOpen(value => !value); return }
    if (devAction.action === 'import-plugin') { void loadFolder(); return }
    if (devAction.action === 'hot-reload') { void hotReloadPlugin(); return }
  }, [devAction, open, enabled, desktop, editor, mode, uiMode])

  const discoverView = (
    <div id="plugin-panel-discover" role="tabpanel" aria-labelledby="plugin-tab-discover" className="plugin-tab-panel plugin-discover-view">
      <div className="plugin-catalog-toolbar">
        <div className="plugin-catalog-sources" role="group" aria-label={text.catalogSourceLabel}>
          {CATALOG_SOURCES.map(source => (
            <button
              key={source}
              type="button"
              className={`plugin-catalog-source-btn${catalogSource === source ? ' is-active' : ''}`}
              aria-pressed={catalogSource === source}
              data-testid={`plugin-catalog-source-${source}`}
              onClick={() => {
                setCatalogSource(source)
                setCatalogLimit(CATALOG_PAGE_SIZE)
              }}
            >
              {text.catalogSources[source]}
            </button>
          ))}
        </div>
        <button
          type="button"
          data-testid="plugin-catalog-refresh"
          disabled={catalogEntry?.state === 'loading'}
          onClick={() => void loadCatalog(catalogSource, true)}
        >
          {text.refresh}
        </button>
      </div>
      <div className="plugin-catalog-search">
        <label htmlFor="plugin-catalog-search-input">{text.catalogSearch}</label>
        <input
          id="plugin-catalog-search-input"
          type="search"
          data-testid="plugin-catalog-search"
          value={catalogQuery}
          placeholder={text.catalogSearchPlaceholder}
          autoComplete="off"
          spellCheck={false}
          onChange={event => {
            setCatalogQuery(event.currentTarget.value)
            setCatalogLimit(CATALOG_PAGE_SIZE)
          }}
        />
      </div>
      {installError ? (
        <p role="alert" data-testid="plugin-catalog-install-error">
          {formatCatalogError(installError.code, installError.message, text, locale)}
        </p>
      ) : null}
      {installSuccessName ? (
        <div className="plugin-running-bar plugin-catalog-success">
          <p role="status" data-testid="plugin-catalog-install-status">{text.catalogInstallSuccess(installSuccessName)}</p>
        </div>
      ) : null}
      {installing ? (
        <div
          className="plugin-catalog-progress"
          role="status"
          data-testid="plugin-catalog-installing"
          data-installing-id={`${installing.source}:${installing.id}`}
        >
          <span className="plugin-catalog-spinner" aria-hidden="true" />
          <span>{text.catalogInstalling(installing.title || installing.id)}</span>
        </div>
      ) : null}
      {catalogEntry?.state === 'loading' ? (
        <div className="plugin-catalog-state" role="status" data-testid="plugin-catalog-loading">
          <span className="plugin-catalog-spinner" aria-hidden="true" />
          <span>{text.catalogLoading}</span>
        </div>
      ) : null}
      {catalogEntry?.state === 'error' ? (
        <div className="dialog-card plugin-catalog-state plugin-catalog-error-state">
          <p role="alert" data-testid="plugin-catalog-error">
            {formatCatalogError(catalogEntry.code, catalogEntry.message, text, locale)}
          </p>
          <div className="plugin-empty-actions">
            <button type="button" onClick={() => void loadCatalog(catalogSource, true)}>{text.refresh}</button>
          </div>
        </div>
      ) : null}
      {catalogEntry?.state === 'ready' ? (
        <>
          <div className="plugin-catalog-summary">
            <p data-testid="plugin-catalog-count">{text.catalogResultCount(filteredCatalog.length)}</p>
            {catalogEntry.truncated ? (
              <p className="plugin-catalog-note" data-testid="plugin-catalog-truncated">{text.catalogTruncated}</p>
            ) : null}
          </div>
          {filteredCatalog.length === 0 ? (
            <div className="dialog-card plugin-empty-state" data-testid="plugin-catalog-empty">
              <p>{catalogQuery.trim() ? text.catalogSearchEmpty(catalogQuery.trim()) : text.catalogEmpty}</p>
            </div>
          ) : (
            <>
              <div className="plugin-catalog-scroll">
                <ul className="plugin-catalog-list" aria-label={text.catalogListLabel}>
                  {visibleCatalog.map(({ item }) => {
                    const key = `${item.source}:${item.id}`
                    const activeInstall = installing?.key === key
                    const normalizedTitle = normalizeCatalogPluginName(item.title)
                    const installed = installedKeys.has(key) ||
                      installedCatalogNames.has(normalizedTitle) ||
                      installedCatalogNames.has(normalizeCatalogPluginName(item.id))
                    const installedMeta = installedCatalogMetaRef.current[key]
                    const updateAvailable = installed && item.downloadable && (
                      (item.version !== undefined && item.version !== installedMeta?.version) ||
                      (item.updated !== undefined && item.updated !== installedMeta?.updated) ||
                      ((item.version !== undefined || item.updated !== undefined) && installedMeta === undefined)
                    )
                    const pageUrl = safeCatalogExternalUrl(item.homepage) ?? safeCatalogExternalUrl(item.communityUrl)
                    return (
                      <li
                        key={key}
                        className="plugin-catalog-card"
                        data-testid="plugin-catalog-item"
                        data-item-id={item.id}
                        data-source={item.source}
                      >
                        <div className="plugin-catalog-card-head">
                          <h4>{item.title}</h4>
                          <span className="plugin-catalog-source-badge">{text.catalogSources[item.source]}</span>
                        </div>
                        {item.description ? <p className="plugin-catalog-description">{item.description}</p> : null}
                        <div className="plugin-catalog-meta">
                          {item.author ? <span>{text.catalogBy(item.author)}</span> : null}
                          {item.version ? <span>{text.catalogVersion(item.version)}</span> : null}
                          {item.updated ? <span>{text.catalogUpdated(formatCatalogUpdated(item.updated))}</span> : null}
                          {item.license ? <span>{text.catalogLicense(item.license)}</span> : null}
                        </div>
                        <div className="plugin-catalog-actions">
                          {pageUrl ? (
                            <button
                              type="button"
                              className="plugin-catalog-page"
                              data-testid={`plugin-catalog-page-${item.id}`}
                              onClick={() => void desktop?.openExternalLink?.({ url: pageUrl })}
                            >
                              {text.catalogPage}
                            </button>
                          ) : null}
                          <button
                            type="button"
                            className="plugin-catalog-install"
                            data-testid={`plugin-catalog-install-${item.id}`}
                            data-update={updateAvailable ? 'true' : undefined}
                            disabled={!item.downloadable || installing !== null || (installed && !updateAvailable)}
                            aria-busy={activeInstall}
                            onClick={() => void installCatalogItem(item)}
                          >
                            {activeInstall ? text.installing : !item.downloadable ? text.unavailable : installed ? (updateAvailable ? text.update : text.installed) : text.install}
                          </button>
                        </div>
                      </li>
                    )
                  })}
                </ul>
              </div>
              {filteredCatalog.length > catalogLimit ? (
                <div className="plugin-catalog-more">
                  <button
                    type="button"
                    data-testid="plugin-catalog-load-more"
                    onClick={() => setCatalogLimit(limit => limit + CATALOG_PAGE_SIZE)}
                  >
                    {text.loadMore}
                  </button>
                </div>
              ) : null}
            </>
          )}
        </>
      ) : null}
    </div>
  )

  if (!open) return null
  return (
    <div ref={backdrop} className="plugin-panel-backdrop">
      <section className="plugin-panel" role="dialog" aria-modal="false" aria-labelledby="plugin-panel-title" tabIndex={-1} onKeyDown={event => {
        if (event.key === 'Escape' && !event.nativeEvent.isComposing && event.nativeEvent.keyCode !== 229) {
          event.preventDefault()
          event.stopPropagation()
          if (!event.repeat) escapePanel()
          return
        }
        modalKeyDown(event, closePanel)
      }}>
        <header>
          <div className="dialog-header-title">
            <h2 id="plugin-panel-title">{text.title}</h2>
            {mode === 'inspect' && <span className="dialog-badge is-active">Dev</span>}
          </div>
          <button ref={closeButton} type="button" className="dialog-close-btn" onClick={closePanel}>{text.close}</button>
        </header>
        <section ref={panelBodyRef}>
          <div className="plugin-panel-tabs" role="tablist" aria-label={text.tabsLabel}>
            <button
              type="button"
              role="tab"
              id="plugin-tab-installed"
              aria-selected={!showDiscover}
              aria-controls="plugin-panel-installed"
              data-testid="plugin-tab-installed"
              className={!showDiscover ? 'is-active' : undefined}
              onClick={() => setActiveTab('installed')}
            >
              {text.installedTab}
            </button>
            {catalogAvailable ? (
              <button
                type="button"
                role="tab"
                id="plugin-tab-discover"
                aria-selected={showDiscover}
                aria-controls="plugin-panel-discover"
                data-testid="plugin-tab-discover"
                className={showDiscover ? 'is-active' : undefined}
                onClick={() => setActiveTab('discover')}
              >
                {text.discoverTab}
              </button>
            ) : null}
          </div>
          {showDiscover ? discoverView : (
          <div
            id="plugin-panel-installed"
            role="tabpanel"
            aria-labelledby="plugin-tab-installed"
            className="plugin-tab-panel"
          >
          {(error || status || sketchContinuation || sketchCaseRepair || pending || promptState || confirmRemove) ? (
          <div ref={activeStepRef} className="plugin-panel-feedback" data-testid="plugin-panel-feedback">
          {error ? <p role="alert">{formatPluginError(error, locale)}</p> : null}
          {status ? (
            <div className="plugin-running-bar">
              <p role="status">{status}</p>
            </div>
          ) : null}
          {sketchCaseRepair ? <div className="dialog-card plugin-sketch-case-repair" data-testid="plugin-sketch-case-repair">
            <h3>{text.sketchCaseRepairTitle}</h3>
            <p>{sketchCaseRepair.kind === 'archive' ? text.sketchCaseRepairPrompt : text.sketchCaseRepairPromptDesktop}</p>
            {sketchCaseRepair.kind === 'archive' && sketchCaseRepair.repairs.length ? <div>
              <p>{text.sketchCaseRepairMappings}</p>
              <ul data-testid="plugin-sketch-case-repair-mappings">
                {sketchCaseRepair.repairs.map(item => <li key={`${item.declared}->${item.resolved}`}>
                  <code>{item.declared}</code> → <code>{item.resolved}</code>
                </li>)}
              </ul>
            </div> : null}
            <div style={{ display: 'flex', gap: 8 }}>
              <button
                type="button"
                className="plugin-panel-primary"
                data-testid="plugin-sketch-case-repair-confirm"
                onClick={() => {
                  const current = sketchCaseRepair
                  if (!current) return
                  setSketchCaseRepair(null)
                  if (current.kind === 'archive') void loadArchiveBytes(current.bytes, true)
                  else if (current.kind === 'desktop-folder') void loadFolder(true)
                  else void pickDesktopArchive(true)
                }}
              >
                {text.sketchCaseRepairConfirm}
              </button>
              <button type="button" className="dialog-btn" data-testid="plugin-sketch-case-repair-cancel" onClick={() => setSketchCaseRepair(null)}>{text.cancel}</button>
            </div>
          </div> : null}
          {sketchContinuation && <button type="button" disabled={running} onClick={() => {
            const { bundle, source, documentId, generation: session, pageId, oldIds } = sketchContinuation
            if ((editor.authoredDocument?.id ?? editor.state?.doc?.id ?? '') !== documentId || editor.sessionGeneration !== session || editor.state?.page !== pageId) {
              setSketchContinuation(null)
              return
            }
            const current = editor.state.selection
            if (!current.length || (current.length === oldIds.length && current.every((id, i) => id === oldIds[i]))) {
              setError(text.chooseSketchSelection)
              return
            }
            void runBundle(bundle, warnings, source, undefined, 'default', undefined, { documentId, generation: session, pageId, oldIds })
          }}>{text.applySketchSelection}</button>}
          {pending?.step === 'selection-action' && <div className="dialog-card plugin-selection-action" data-testid="plugin-selection-action-card">
            <div className="dialog-row" style={{ marginBottom: 6 }}>
              <h3>{pending.bundle.manifest.name}</h3>
              <button type="button" className="dialog-btn" onClick={() => setPending(null)}>{text.cancel}</button>
            </div>
            <p>{text.selectionListenerReady(pending.bundle.manifest.name)}</p>
            <div style={{ display: 'flex', gap: 8 }}>
              <button
                type="button"
                className="plugin-panel-primary"
                data-testid="plugin-selection-action-start"
                onClick={() => { beginLaunchRequest(); void startSelectionListener(pending.bundle, pending.source) }}
              >
                {text.startSelectionListener}
              </button>
            </div>
          </div>}
          {pending?.step === 'commands' && (() => {
            const commandChoices = pending.bundle.sketchCommandIndex?.commands.map(item => ({ name: item.name, command: item.identifier }))
              ?? pending.bundle.manifest.commands
            const pageCount = Math.max(1, Math.ceil(commandChoices.length / COMMAND_PAGE_SIZE))
            const page = Math.min(commandPage, pageCount - 1)
            const visibleCommands = commandChoices.slice(page * COMMAND_PAGE_SIZE, (page + 1) * COMMAND_PAGE_SIZE)
            const subset = pending.bundle.sketchCommandSubset
            return <div className="dialog-card plugin-command-list">
              <div className="dialog-row" style={{ marginBottom: 6 }}>
                <h3>{text.commands}</h3>
                <button type="button" className="dialog-btn" onClick={() => setPending(null)}>{text.cancelCommands}</button>
              </div>
              <p className="plugin-pending-plugin">{pending.bundle.manifest.name}</p>
              {subset && subset.omitted > 0 ? (
                <p className="plugin-warning-banner" data-testid="plugin-sketch-command-subset">
                  {text.sketchCommandSubset(subset.admitted, subset.total)}
                </p>
              ) : null}
              {pageCount > 1 ? (
                <div className="dialog-row" style={{ alignItems: 'center', gap: 8, marginBottom: 6 }}>
                  <button
                    type="button"
                    className="dialog-btn"
                    data-testid="plugin-command-page-prev"
                    disabled={page === 0}
                    onClick={() => setCommandPage(Math.max(0, page - 1))}
                  >{text.previousPage}</button>
                  <span data-testid="plugin-command-page">{text.commandPage(page + 1, pageCount, visibleCommands.length, commandChoices.length)}</span>
                  <button
                    type="button"
                    className="dialog-btn"
                    data-testid="plugin-command-page-next"
                    disabled={page >= pageCount - 1}
                    onClick={() => setCommandPage(Math.min(pageCount - 1, page + 1))}
                  >{text.nextPage}</button>
                </div>
              ) : null}
              <ul className="plugin-local-list" aria-label={text.commands}>
                {visibleCommands.map((item, index) => <li key={`${page}:${index}:${item.command}`}>
                  <button type="button" style={{ width: '100%', textAlign: 'left', justifyContent: 'flex-start' }} onClick={() => void runBundle(pending.bundle, pending.notes, pending.source, item.command, pending.launch)}>{item.name}</button>
                </li>)}
              </ul>
            </div>
          })()}
          {pending?.step === 'parameters' && <form
            className="dialog-card plugin-parameters-form"
            data-testid="plugin-parameters-form"
            onSubmit={event => {
              event.preventDefault()
              if (submittingParameters.current) return
              const definitions = pluginParametersForCommand(pending.bundle.manifest, pending.command)
              const submission = submittedPluginParameters(definitions, paramValues, paramLabels)
              if (!submission.ok) { setError(text.requiredParameter(submission.missing)); return }
              const handle = discovery.current, sequence = ++discoverySequence.current
              const current = () => sequence === discoverySequence.current && handle === discovery.current
              submittingParameters.current = true; setParameterBusy(true); setError('')
              void (async () => {
                try {
                  const context = await handle
                  if (!current()) return
                  const result = pending.bundle.sketchAdapter ? submission : await resolveTypedPluginParameters(definitions, submission.values, paramLabels, async (key, query, previous) => context ? context.suggest(key, query, previous) : { suggestions: [], error: null }, current)
                  if (!result || !current()) return
                  if (!result.ok) {
                    setParamChoices({ key: result.invalid.key, items: result.choices.suggestions, error: result.choices.error })
                    setError(text.chooseParameter(result.invalid.name)); return
                  }
                  await runBundle(pending.bundle, pending.notes, pending.source, pending.command, pending.launch, result.values)
                } catch (cause) {
                  if (current()) setError(cause instanceof Error ? cause.message : String(cause))
                } finally { submittingParameters.current = false; setParameterBusy(false) }
              })()
            }}
          >
            <h3>{text.parameters}</h3>
            <p className="plugin-pending-plugin">{pending.bundle.manifest.name}</p>
            {pluginParametersForCommand(pending.bundle.manifest, pending.command).map(param => (
              <label key={param.key} style={{ display: 'flex', flexDirection: 'column', gap: 4, marginBottom: 8 }}>
                <span>{param.name}</span>
                {param.description ? <small style={{ color: 'var(--workspace-muted)' }}>{param.description}</small> : null}
                {param.type === 'boolean' ? (
                  <input
                    type="checkbox"
                    data-testid={`plugin-param-${param.key}`}
                    disabled={parameterBusy}
                    aria-label={param.name}
                    checked={Boolean(paramValues[param.key])}
                    onChange={event => {
                      const checked = event.currentTarget.checked
                      setParamValues(prev => ({ ...prev, [param.key]: checked }))
                    }}
                  />
                ) : (
                  <input
                    type="text"
                    data-testid={`plugin-param-${param.key}`}
                    disabled={parameterBusy}
                    aria-label={param.name}
                    value={paramLabels[param.key] ?? String(paramValues[param.key] ?? '')}
                    onFocus={() => void lookupParam(param.key, paramLabels[param.key] ?? String(paramValues[param.key] ?? ''), paramValues)}
                    onChange={event => {
                      const value = event.currentTarget.value
                      const next = { ...paramValues, [param.key]: value }
                      setParamLabels(prev => { const copy = { ...prev }; delete copy[param.key]; return copy })
                      setParamValues(next)
                      void lookupParam(param.key, value, next)
                    }}
                  />
                )}
              </label>
            ))}
            {paramChoices && (paramChoices.items.length > 0 || paramChoices.error) && (
              <div>
                {paramChoices.error && <small role="status">{paramChoices.error}</small>}
                {paramChoices.items.length > 0 && <ul role="listbox" aria-label={paramChoices.key} className="plugin-local-list">
                  {paramChoices.items.map(({ name, data, icon }, index) => (
                    <li key={index}>
                      <button type="button" role="option" aria-selected={false} disabled={parameterBusy} onClick={() => {
                        ++discoverySequence.current
                        setParamValues(prev => ({ ...prev, [paramChoices.key]: data }))
                        setParamLabels(prev => ({ ...prev, [paramChoices.key]: name }))
                        setParamChoices(null)
                      }}>{icon && <img src={icon} alt="" width={24} height={24} aria-hidden="true" />}{name}</button>
                    </li>
                  ))}
                </ul>}
              </div>
            )}
            <div style={{ display: 'flex', gap: 8 }}>
              <button type="submit" className="plugin-panel-primary" data-testid="plugin-parameters-submit" disabled={parameterBusy}>
                {text.runWithParams}
              </button>
              <button type="button" data-testid="plugin-parameters-cancel" onClick={() => { ++discoverySequence.current; setPending(null) }}>
                {text.cancel}
              </button>
            </div>
          </form>}
          {promptState ? (
            <PluginPromptDialog
              request={promptState.request}
              value={promptState.value}
              formValues={promptState.formValues}
              headingFallback={text.inputPrompt}
              confirmFallback={text.confirm}
              cancelFallback={text.cancel}
              onValueChange={next => setPromptState(prev => prev ? { ...prev, value: next } : null)}
              onFormValueChange={(id, next) => setPromptState(prev => prev ? { ...prev, formValues: { ...prev.formValues, [id]: next } } : null)}
              onConfirm={() => {
                const resolve = promptResolveRef.current
                const isForm = promptState.request.type === 'form' && Boolean(promptState.request.fields?.length)
                const value = isForm ? JSON.stringify(promptState.formValues) : promptState.value
                const values = isForm ? { ...promptState.formValues } : undefined
                promptResolveRef.current = null
                setPromptState(null)
                if (resolve) {
                  try { resolve({ cancelled: false, value, ...(values ? { values } : {}) }) } catch (error) { void error }
                }
              }}
              onCancel={cancelPrompt}
            />
          ) : null}
          {confirmRemove ? (
            <div className="dialog-card plugin-remove-confirm" role="group" aria-label={text.confirmRemoveTitle} data-testid="plugin-remove-confirm-dialog">
              <h3>{text.confirmRemoveTitle}</h3>
              <p>{text.confirmRemovePrompt(confirmRemove.name)}</p>
              <div className="plugin-prompt-actions">
                <button
                  type="button"
                  className="plugin-remove-danger"
                  data-testid="plugin-remove-confirm"
                  disabled={removingGrant !== null || (running && runningGrant === confirmRemove.grant)}
                  onClick={() => void removeInstalledPlugin(confirmRemove)}
                >
                  {removingGrant === confirmRemove.grant ? text.removing : text.confirmRemoveAction}
                </button>
                <button
                  type="button"
                  data-testid="plugin-remove-cancel"
                  disabled={removingGrant !== null}
                  onClick={() => setConfirmRemove(null)}
                >
                  {text.cancel}
                </button>
              </div>
            </div>
          ) : null}
          </div>
          ) : null}
          {visible && visible.length > 0 ? (
            <div className="plugin-local-section">
              <h3>{text.enabled}</h3>
              <div className="plugin-local-scroll" data-testid="plugin-local-scroll">
                <ul className="plugin-local-list" aria-label={text.enabled}>
                {visible.map(plugin => {
                  const hasWildcard = manifestDeclaresWildcardNetwork(plugin.manifestText)
                  const canQueueCommandChoice = !plugin.sketchSelectionActionOnly && declaredPluginHasCommands(plugin)
                  const isRunningPlugin = running && (runningGrant ? runningGrant === plugin.grant : activePluginId.current === plugin.id)
                  return (
                    <li key={plugin.grant}>
                      <div className="plugin-local-meta">
                        <span>{plugin.name}</span>
                        {hasWildcard ? (
                          <small
                            className="plugin-wildcard-badge"
                            data-testid={`plugin-wildcard-network-${plugin.id}`}
                            title={text.uiNetworkWildcardUnsupported}
                          >
                            {text.wildcardNetworkBadge}
                          </small>
                        ) : null}
                      </div>
                      <div className="plugin-local-actions">
                        {plugin.sketchSelectionActionOnly ? (
                          activeSelectionGrant === plugin.grant ? (
                            <button
                              type="button"
                              data-testid={`plugin-selection-stop-${plugin.id}`}
                              disabled={removingGrant !== null}
                              onClick={() => { setPending(null); stop(true) }}
                            >
                              {text.stopSelectionListener}
                            </button>
                          ) : (
                            <button
                              type="button"
                              data-testid={`plugin-selection-start-${plugin.id}`}
                              disabled={plugin.disabled || running || removingGrant !== null}
                              onClick={() => void runListed(plugin)}
                            >
                              {text.startSelectionListener}
                            </button>
                          )
                        ) : (
                          <button type="button" disabled={plugin.disabled || removingGrant !== null || (running && !canQueueCommandChoice)} onClick={() => void runListed(plugin)}>{text.run}</button>
                        )}
                        {mode !== 'default' && plugin.capabilities.includes('codegen')
                          ? <button type="button" disabled={plugin.disabled || running || removingGrant !== null} onClick={() => void runListed(plugin, 'codegen')}>{text.generate}</button>
                          : null}
                        {desktop?.plugins?.setEnabled ? (
                          <button
                            type="button"
                            data-testid={`plugin-toggle-enabled-${plugin.id}`}
                            disabled={isRunningPlugin || removingGrant !== null}
                            onClick={() => void toggleInstalledPlugin(plugin)}
                          >
                            {plugin.disabled ? text.enablePlugin : text.disablePlugin}
                          </button>
                        ) : null}
                        {desktop?.plugins?.remove ? (
                          <button
                            type="button"
                            className="plugin-remove-btn"
                            data-testid={`plugin-remove-${plugin.id}`}
                            disabled={removingGrant !== null || isRunningPlugin}
                            onClick={() => setConfirmRemove(plugin)}
                          >
                            {removingGrant === plugin.grant ? text.removing : text.remove}
                          </button>
                        ) : null}
                      </div>
                    </li>
                  )
                })}
                </ul>
              </div>
            </div>
          ) : visible ? <div className="dialog-card plugin-empty-state">
            <p>{text.none}</p>
            <div className="plugin-empty-actions">
              <button type="button" onClick={() => setRescan(value => value + 1)}>{text.rescan}</button>
            </div>
          </div> : null}
          {warnings.map(warning => <p key={warning} className="plugin-warning-banner" role="status" data-testid="plugin-warning">{warning}</p>)}
          {codegen.length ? <section className="dialog-card plugin-codegen" aria-label={text.codegen}>
            <h3>{text.codegen}</h3>
            {running && controller.current?.mode === 'codegen' && controller.current.codegenLanguages.length > 1 ? <label>
              {text.codegenLanguageLabel}{' '}
              <AppSelect
                ariaLabel={text.codegenLanguageLabel}
                value={controller.current.codegenLanguage}
                options={controller.current.codegenLanguages.map(language => ({ value: language.value, label: language.label }))}
                onChange={next => {
                  const active = controller.current
                  if (!active || active.closed) return
                  void active.requestCodegen(undefined, next).then(() => {
                    if (controller.current === active && !active.closed) setCodegen(output => [...output])
                  }).catch(cause => {
                    if (controller.current !== active) return
                    setError(cause instanceof Error ? cause.message : String(cause))
                    stop()
                  })
                }}
              />
            </label> : null}
            {running && controller.current?.codegenUnitOption ? <label>
              {text.codegenUnitLabel}{' '}
              <AppSelect
                ariaLabel={text.codegenUnitLabel}
                value={controller.current.codegenUnit}
                options={[
                  { value: 'PIXEL', label: text.codegenPixels },
                  { value: 'SCALED', label: controller.current.codegenUnitOption.scaledUnit },
                ]}
                onChange={next => {
                  const chosen = next === 'SCALED' ? 'SCALED' : 'PIXEL'
                  const active = controller.current
                  if (!active || active.closed) return
                  void active.requestCodegen(chosen).then(() => {
                    if (controller.current === active && !active.closed) setCodegen(output => [...output])
                  }).catch(cause => {
                    if (controller.current !== active) return
                    setError(cause instanceof Error ? cause.message : String(cause))
                    stop()
                  })
                }}
              />
            </label> : null}
            {running && controller.current?.mode === 'codegen' ? controller.current.codegenSelectOptions.map(pref => (
              <label key={pref.propertyName}>
                {pref.label}{' '}
                <AppSelect
                  ariaLabel={pref.label}
                  value={controller.current?.codegenCustomSettings[pref.propertyName] ?? ''}
                  options={pref.options.map(option => ({ value: option.value, label: option.label }))}
                  onChange={value => {
                    const active = controller.current
                    if (!active || active.closed) return
                    void active.requestCodegen(undefined, { propertyName: pref.propertyName, value }).then(() => {
                      if (controller.current === active && !active.closed) setCodegen(output => [...output])
                    }).catch(cause => {
                      if (controller.current !== active) return
                      setError(cause instanceof Error ? cause.message : String(cause))
                      stop()
                    })
                  }}
                />
              </label>
            )) : null}
            {running && controller.current?.mode === 'codegen' && controller.current.codegenPreferences.some(pref => pref.itemType === 'action') ? <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              {controller.current.codegenPreferences.filter(pref => pref.itemType === 'action').map(pref => (
                <button key={pref.propertyName} type="button" onClick={() => {
                  controller.current?.dispatchPreferencesChange(pref.propertyName).catch(cause => {
                    setError(cause instanceof Error ? cause.message : String(cause))
                    stop()
                  })
                }}>{pref.label}</button>
              ))}
            </div> : null}
            {codegen.map((output, index) => <div key={index}>
              {output.error ? <p role="alert">{output.error}</p> : null}
              {output.sections.map((section, sectionIndex) => <div key={sectionIndex}>
                <strong>{section.title || section.language}</strong>
                <pre style={{ margin: '4px 0 0', padding: 8, borderRadius: 6, background: 'var(--workspace-field)', overflow: 'auto' }}><code>{section.code}</code></pre>
              </div>)}
            </div>)}
            {codegen.every(output => !output.error && !output.sections.length) ? <p>{text.codegenEmpty}</p> : null}
          </section> : null}
          {consoleOpen ? <section className="dialog-card plugin-console" data-testid="plugin-console" aria-label={text.console}>
            <div className="dialog-row" style={{ alignItems: 'center', justifyContent: 'space-between' }}>
              <h3>{text.console}</h3>
              <button type="button" data-testid="plugin-console-clear" onClick={() => setConsoleLogs([])}>{text.clearConsole}</button>
            </div>
            {consoleLogs.length
              ? <pre data-testid="plugin-console-logs">{consoleLogs.join('\n')}</pre>
              : <p>{text.consoleEmpty}</p>}
          </section> : null}
          <details className="dialog-details">
            <summary>{text.coverageSummary(counts.supported, counts.partial, counts.unsupported)}</summary>
            <div className="dialog-details-body">
              <p>{text.intro}</p>
              <div className="plugin-coverage-scroll">
                <table className="plugin-coverage-table">
                  <tbody>
                    {PLUGIN_API_COVERAGE.map(entry => <tr key={entry.api}>
                      <td className="plugin-coverage-api"><code>{pluginApiIdentifier(entry.api)}</code></td>
                      <td className="plugin-coverage-status">{text.coverageStatus[entry.status]}</td>
                      <td className="plugin-coverage-notes">{pluginApiNotes(entry, locale)}</td>
                    </tr>)}
                  </tbody>
                </table>
              </div>
            </div>
          </details>
          </div>
          )}
        </section>
        <footer>
          <div className="dialog-footer-start">
            {desktop?.plugins ? <button type="button" onClick={() => void loadFolder()}>{text.load}</button> : null}
            <button type="button" onClick={() => void pickDesktopArchive()}>{text.archive}</button>
            {desktop?.plugins?.showFolder ? (
              <button type="button" data-testid="plugin-show-folder" onClick={() => void openPluginsFolder()}>{text.showFolder}</button>
            ) : null}
            <button type="button" data-testid="plugin-toggle-console" aria-expanded={consoleOpen} onClick={() => setConsoleOpen(value => !value)}>{text.consoleToggle}</button>
            <HostFileInput ref={archive} hidden accept=".zip,.figma,.sketchplugin,.nativeplugin,application/zip" data-testid="plugin-archive" onFiles={files => {
              const file = files[0]
              if (file) void loadArchive(file)
            }} />
          </div>
          <div className="dialog-footer-end">
            <button type="button" disabled={!running} onClick={() => { setPending(null); stop(true) }}>{text.stop}</button>
            {uiMode === 'figma' ? <button type="button" className="plugin-panel-primary" disabled={mode === 'inspect'} onClick={() => void runSample()}>{text.sample}</button> : null}
          </div>
        </footer>
      </section>
    </div>
  )
}
