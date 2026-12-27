import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { localDiagnostics } from './local-diagnostics'
import { desktopBridge, type DesktopBridge } from './desktop'
import { AppSelect } from './AppSelect'
import { useProfessionalDialogText } from './professional-dialog-messages'

type DiagnosticDisplayRow = { time: number; severity: string; component: string; code: string; operation?: string; count?: number }
type HostErrorRow = { time: number; severity: string; operation: string; suppressed: number }
type HostLogState = { status: 'hidden' | 'loading' | 'ready' | 'host-disabled' | 'unavailable'; entries: HostErrorRow[]; dropped: number }

function diagnosticsBridge(): DesktopBridge['diagnostics'] | undefined {
  return desktopBridge()?.diagnostics
    ?? (globalThis as typeof globalThis & { coreDesktop?: { diagnostics?: DesktopBridge['diagnostics'] } }).coreDesktop?.diagnostics
}

const severityZh: Readonly<Record<string, string>> = { error: '错误', warning: '警告' }
const componentZh: Readonly<Record<string, string>> = {
  runtime: '运行时',
  react: '界面渲染',
  storage: '本地存储',
  workspace: '工作区',
  import: '导入',
  export: '导出',
  render: '渲染',
  automation: '自动化',
  desktop: '桌面端',
}
const codeZh: Readonly<Record<string, string>> = {
  UNCAUGHT_ERROR: '未捕获错误',
  UNHANDLED_REJECTION: '未处理的异步拒绝',
  REACT_ERROR: '界面渲染错误',
  PANEL_MODULE_LOAD_FAILED: '面板加载失败',
  STORAGE_ERROR: '存储错误',
  QUOTA_EXCEEDED: '存储空间不足',
  NETWORK_ERROR: '网络错误',
  TIMEOUT: '操作超时',
  ABORTED: '操作已取消',
  INVALID_DATA: '数据无效',
  PERMISSION_DENIED: '权限被拒绝',
  NOT_FOUND: '未找到',
  OUT_OF_MEMORY: '内存不足',
  DEVICE_LOST: '图形设备丢失',
  OPERATION_FAILED: '操作失败',
  PLUGIN_UI_LOAD_FAILED: '插件界面加载失败',
  PLUGIN_UI_NAVIGATION_BLOCKED: '插件界面跳转被阻止',
  PLUGIN_UI_LOAD_TIMEOUT: '插件界面加载超时',
  PLUGIN_UI_TOO_LARGE: '插件界面文件过大',
  RENDERER_CRASHED: '渲染进程崩溃',
  RENDERER_UNRESPONSIVE: '渲染进程无响应',
  GPU_CRASHED: '图形进程崩溃',
  UTILITY_CRASHED: '辅助进程崩溃',
  NETWORK_CRASHED: '网络服务进程崩溃',
  CHILD_PROCESS_GONE: '子进程异常退出',
  SIDECAR_EXITED: '本地服务进程退出',
  PREPARATION_EXITED: '文档准备进程退出',
  NATIVE_RENDER_EXITED: '原生渲染进程退出',
  WORKER_CRASHED: '后台工作线程异常',
  KERNEL_RESET_LOOP: '渲染线程连续重置',
  CLOSE_TIMEOUT: '窗口关闭超时',
  SHUTDOWN_TIMEOUT: '应用退出超时',
  HOST_ERROR: '宿主机错误',
}

/** Localized display for the bounded diagnostic row. Stored codes stay machine-readable. */
export function diagnosticDisplay(row: DiagnosticDisplayRow, locale: 'zh-CN' | 'en') {
  const severity = row.severity === 'warn' ? 'warning' : row.severity
  if (locale === 'en') {
    return {
      time: new Date(row.time).toLocaleString('en-US'),
      severity,
      component: row.component,
      code: row.code,
    }
  }
  return {
    time: new Date(row.time).toLocaleString('zh-CN'),
    severity: severityZh[severity] ?? severity,
    component: componentZh[row.component] ?? row.component,
    code: codeZh[row.code] ?? row.code,
  }
}

export function diagnosticStatusMessage(status: string): string {
  if (status === 'saved') return '日志已保存到本地。'
  if (status === 'loading') return '正在读取本地日志。'
  if (status === 'pending') return '日志等待写入本地。'
  if (status === 'host-disabled') return '主机策略未启用本地日志落盘，当前日志仅在本次会话保留。'
  return '本地存储不可用，当前日志仅在本次会话保留。'
}

export function diagnosticPersistenceNote(status: string): string {
  return status === 'host-disabled'
    ? '主机策略未启用本地日志落盘；当前错误仅保留在本次会话内存中，清除本机应用数据会删除对应记录。'
    : '错误以短延迟批量写入本机日志文件，突然崩溃可能丢失最后一批；清除本机应用数据会删除对应记录。'
}

const exportErrorMessages: Readonly<Record<string, Readonly<{ en: string; 'zh-CN': string }>>> = {
  PERMISSION_DENIED: { en: 'Export was denied by host policy.', 'zh-CN': '导出权限被主机策略拒绝。' },
  QUOTA_EXCEEDED: { en: 'Not enough disk space to export the log.', 'zh-CN': '存储空间不足，无法导出日志。' },
  ENOSPC: { en: 'Not enough disk space to export the log.', 'zh-CN': '存储空间不足，无法导出日志。' },
  TIMEOUT: { en: 'Export timed out. Please try again.', 'zh-CN': '导出超时，请稍后重试。' },
  ABORTED: { en: 'Export cancelled.', 'zh-CN': '已取消导出。' },
  default: { en: 'Export failed. Please try again.', 'zh-CN': '导出失败，请稍后重试。' },
}

function localizedExportError(code: string | undefined, locale: 'zh-CN' | 'en'): string {
  const entry = (code && Object.hasOwn(exportErrorMessages, code) ? exportErrorMessages[code] : undefined) ?? exportErrorMessages.default
  return entry[locale]
}

export function LocalDiagnosticsPanel() {
  const { locale, tr } = useProfessionalDialogText()
  const {records, dropped, status} = useSyncExternalStore(localDiagnostics.subscribe, localDiagnostics.snapshot)
  const [exportStatus, setExportStatus] = useState('')
  const [hostExportStatus, setHostExportStatus] = useState('')
  const [exporting, setExporting] = useState(false)
  const [hostExporting, setHostExporting] = useState(false)
  const exportingRef = useRef(false)
  const hostExportingRef = useRef(false)
  const mountedRef = useRef(true)
  useEffect(() => {
    mountedRef.current = true
    return () => { mountedRef.current = false }
  }, [])
  const [hostLog, setHostLog] = useState<HostLogState>({ status: 'hidden', entries: [], dropped: 0 })
  const [query, setQuery] = useState('')
  const [severityFilter, setSeverityFilter] = useState('all')
  const [componentFilter, setComponentFilter] = useState('all')
  const [codeFilter, setCodeFilter] = useState('all')
  const en = locale === 'en'
  const components = useMemo(() => [...new Set(records.map(row => row.component))].sort(), [records])
  const codes = useMemo(() => [...new Set(records.map(row => row.code))].sort(), [records])
  const needle = query.trim().toLowerCase()
  const visible = useMemo(() => records.slice().reverse().filter(row => {
    if (severityFilter !== 'all' && row.severity !== severityFilter) return false
    if (componentFilter !== 'all' && row.component !== componentFilter) return false
    if (codeFilter !== 'all' && row.code !== codeFilter) return false
    if (!needle) return true
    const shown = diagnosticDisplay(row, locale)
    return [shown.severity, shown.component, shown.code, row.severity, row.component, row.code, row.operation ?? '', shown.time]
      .some(value => value.toLowerCase().includes(needle))
  }), [records, severityFilter, componentFilter, codeFilter, needle, locale])
  const componentLabel = (value: string) => diagnosticDisplay({ time: 0, severity: 'error', component: value, code: 'OPERATION_FAILED' }, locale).component
  const codeLabel = (value: string) => diagnosticDisplay({ time: 0, severity: 'error', component: 'runtime', code: value }, locale).code
  useEffect(() => {
    const readHost = diagnosticsBridge()?.readHost
    if (!readHost) return
    let active = true
    setHostLog({ status: 'loading', entries: [], dropped: 0 })
    void readHost().then(reply => {
      if (!active) return
      if (!reply.ok) {
        setHostLog({ status: reply.error?.code === 'PERMISSION_DENIED' ? 'host-disabled' : 'unavailable', entries: [], dropped: 0 })
        return
      }
      let parsed: { entries?: unknown; dropped?: unknown }
      try {
        parsed = reply.data ? JSON.parse(reply.data) as { entries?: unknown; dropped?: unknown } : {}
      } catch (failure) {
        void failure
        setHostLog({ status: 'unavailable', entries: [], dropped: 0 })
        return
      }
      const rows = Array.isArray(parsed.entries) ? parsed.entries : []
      const entries: HostErrorRow[] = []
      for (const row of rows) {
        if (entries.length >= 128) break
        if (!row || typeof row !== 'object') continue
        const item = row as { time?: unknown; severity?: unknown; operation?: unknown; suppressed?: unknown }
        if (typeof item.operation !== 'string' || !/^[a-z][a-z0-9-]{0,63}$/.test(item.operation)) continue
        entries.push({
          time: typeof item.time === 'number' && Number.isFinite(item.time) ? item.time : 0,
          severity: item.severity === 'warning' ? 'warning' : 'error',
          operation: item.operation,
          suppressed: typeof item.suppressed === 'number' && Number.isSafeInteger(item.suppressed) && item.suppressed >= 0 ? Math.min(item.suppressed, 9999) : 0,
        })
      }
      const dropped = typeof parsed.dropped === 'number' && Number.isSafeInteger(parsed.dropped) && parsed.dropped >= 0 ? parsed.dropped : 0
      setHostLog({ status: 'ready', entries, dropped })
    }).catch(failure => {
      void failure
      if (active) setHostLog({ status: 'unavailable', entries: [], dropped: 0 })
    })
    return () => { active = false }
  }, [])
  const exportLogs = async () => {
    if (exportingRef.current) return
    const exportJSON = diagnosticsBridge()?.exportJSON
    if (exportJSON) {
      exportingRef.current = true
      setExporting(true)
      try {
        const result = await exportJSON(localDiagnostics.exportJSON())
        if (!mountedRef.current) return
        if (result.status === 'ok') setExportStatus(en ? `Exported local log: ${result.displayName ?? 'local-errors.json'}` : `已导出本地日志：${result.displayName ?? 'local-errors.json'}`)
        else if (result.status === 'cancelled') setExportStatus(en ? 'Export cancelled.' : '已取消导出。')
        else setExportStatus(localizedExportError(result.code, locale))
      } catch (failure) {
        void failure
        if (mountedRef.current) setExportStatus(en ? 'Export failed.' : '导出不可用，请稍后重试。')
      } finally {
        exportingRef.current = false
        if (mountedRef.current) setExporting(false)
      }
      return
    }
    exportingRef.current = true
    setExporting(true)
    let url: string | undefined
    try {
      url = URL.createObjectURL(new Blob([localDiagnostics.exportJSON()], {type:'application/json'}))
      const link = document.createElement('a'); link.href = url; link.download = 'local-errors.json'; link.click()
      if (mountedRef.current) setExportStatus(en ? 'Local log download requested.' : '已请求下载本地日志。')
    } catch (failure) {
      void failure
      if (mountedRef.current) setExportStatus(en ? 'Export failed.' : '导出不可用，请稍后重试。')
    } finally {
      exportingRef.current = false
      if (mountedRef.current) setExporting(false)
      if (url) { const released = url; setTimeout(() => URL.revokeObjectURL(released), 1000) }
    }
  }
  const exportHostLogs = async () => {
    if (hostExportingRef.current) return
    const exportHostJSON = diagnosticsBridge()?.exportHostJSON
    if (!exportHostJSON) return
    hostExportingRef.current = true
    setHostExporting(true)
    try {
      const result = await exportHostJSON()
      if (!mountedRef.current) return
      if (result.status === 'ok') setHostExportStatus(en ? `Exported host log: ${result.displayName ?? 'host-errors.json'}` : `已导出主机日志：${result.displayName ?? 'host-errors.json'}`)
      else if (result.status === 'cancelled') setHostExportStatus(en ? 'Export cancelled.' : '已取消导出。')
      else setHostExportStatus(localizedExportError(result.code, locale))
    } catch (failure) {
      void failure
      if (mountedRef.current) setHostExportStatus(en ? 'Export failed.' : '导出不可用，请稍后重试。')
    } finally {
      hostExportingRef.current = false
      if (mountedRef.current) setHostExporting(false)
    }
  }
  const hostStatusText = hostLog.status === 'host-disabled' ? '主机策略未启用主机错误日志落盘。'
    : hostLog.status === 'loading' ? '正在读取主机错误日志。'
    : hostLog.status === 'unavailable' ? '主机错误日志暂不可用。'
    : hostLog.entries.length ? '主机错误日志已读取。' : '尚无主机错误记录。'
  const clearLogs = () => {
    localDiagnostics.clear()
    setExportStatus('')
    setHostExportStatus('')
    setQuery('')
    setSeverityFilter('all')
    setComponentFilter('all')
    setCodeFilter('all')
  }
  const retention = locale === 'en'
    ? `${records.length} kept, ${dropped} dropped.`
    : `已保留 ${records.length} 条，累计淘汰 ${dropped} 条。`
  const statusMessage = diagnosticStatusMessage(status)
  const persistenceNote = diagnosticPersistenceNote(status)
  return <section className="settings-card" aria-label={tr('本地错误日志')}>
    <div className="dialog-row">
      <h3>{tr('本地错误日志')}</h3>
      <div className="design-ai-actions">
        <button type="button" disabled={exporting} onClick={() => void exportLogs()}>{tr('导出本地错误 JSON')}</button>
        <button type="button" disabled={!records.length && !dropped} onClick={clearLogs}>{tr('清空日志')}</button>
      </div>
    </div>
    <p className="settings-help" role="status">{tr(statusMessage)} {retention}</p>
    <div className="settings-help" style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', marginBlock: 8 }}>
      <input type="search" aria-label={en ? 'Search local error log' : '搜索本地错误日志'}
        placeholder={en ? 'Filter level, module or error code…' : '筛选级别、模块或错误码…'}
        style={{ flex: '1 1 260px', minWidth: 240 }}
        value={query} onChange={event => setQuery(event.currentTarget.value)} />
      <AppSelect value={severityFilter} ariaLabel={en ? 'Log level' : '日志级别'}
        triggerTestId="diagnostics-level-filter" menuTestId="diagnostics-level-menu" minMenuWidth={150}
        options={[{ value: 'all', label: en ? 'All levels' : '全部级别' }, { value: 'error', label: en ? 'Error' : '错误' }, { value: 'warning', label: en ? 'Warning' : '警告' }]}
        onChange={setSeverityFilter} />
      <AppSelect value={componentFilter} ariaLabel={en ? 'Log module' : '日志模块'}
        triggerTestId="diagnostics-module-filter" menuTestId="diagnostics-module-menu" minMenuWidth={170}
        options={[{ value: 'all', label: en ? 'All modules' : '全部模块' }, ...components.map(component => ({ value: component, label: componentLabel(component) }))]}
        onChange={setComponentFilter} />
      <AppSelect value={codeFilter} ariaLabel={en ? 'Error code' : '错误码'}
        triggerTestId="diagnostics-code-filter" menuTestId="diagnostics-code-menu" minMenuWidth={190}
        options={[{ value: 'all', label: en ? 'All error codes' : '全部错误码' }, ...codes.map(code => ({ value: code, label: codeLabel(code) }))]}
        onChange={setCodeFilter} />
    </div>
    {exportStatus && <p className="settings-help" role="status">{exportStatus}</p>}
    {hostLog.status !== 'hidden' && <>
      <div className="dialog-row" style={{ marginTop: 12 }}>
        <h3>{tr('主机错误日志')}</h3>
        <div className="design-ai-actions">
          <button type="button" disabled={hostLog.status !== 'ready' || hostExporting} onClick={() => void exportHostLogs()}>{tr('导出主机错误 JSON')}</button>
        </div>
      </div>
      <p className="settings-help" role="status">{tr(hostStatusText)}{hostLog.status === 'ready' && ` ${en ? `${hostLog.entries.length} kept, ${hostLog.dropped} dropped.` : `已保留 ${hostLog.entries.length} 条，累计淘汰 ${hostLog.dropped} 条。`}`}</p>
      {hostExportStatus && <p className="settings-help" role="status">{hostExportStatus}</p>}
      {hostLog.entries.length > 0 && <ol style={{ maxHeight: 140, overflow: 'auto', margin: '0 0 8px', padding: '8px 12px 8px 28px', border: '1px solid var(--workspace-border)', borderRadius: 6, background: 'var(--workspace-field)', fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontSize: 11 }}>{hostLog.entries.slice().reverse().map((row, index) => (
        <li key={`${row.time}-${row.operation}-${index}`} style={{ paddingBlock: 3 }}>
          {new Date(row.time).toLocaleString(en ? 'en-US' : 'zh-CN')} · <strong>{row.severity === 'warning' ? (en ? 'Warning' : '警告') : (en ? 'Error' : '错误')}</strong> · {row.operation}{row.suppressed ? ` (+${row.suppressed})` : ''}
        </li>
      ))}</ol>}
    </>}
    {visible.length > 0 ? <ol style={{ maxHeight: 220, overflow: 'auto', margin: 0, padding: '8px 12px 8px 28px', border: '1px solid var(--workspace-border)', borderRadius: 6, background: 'var(--workspace-field)', fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontSize: 11 }}>{visible.map((row, index) => {
      const shown = diagnosticDisplay(row, locale)
      return <li key={`${row.requestId}-${index}`} style={{ paddingBlock: 3 }} data-code={row.code}>
        <time dateTime={new Date(row.time).toISOString()}>{shown.time}</time> · <strong>{shown.severity}</strong> · {shown.component} · <span>{shown.code}</span>{row.count && row.count > 1 && <span> ×{row.count}</span>}{row.operation && <span> · {row.operation}</span>} {row.requestId && <span style={{ color: 'var(--workspace-muted)', whiteSpace: 'nowrap' }}>({row.requestId})</span>}
      </li>
    })}</ol> : <p className="settings-help">{records.length ? (en ? 'No records match these filters.' : '没有符合筛选条件的记录。') : tr('尚无已记录错误。')}</p>}
    <details className="dialog-details">
      <summary>{tr('隐私与保留说明')}</summary>
      <div className="dialog-details-body">
        <p>{tr('错误分类与查看方式仅用于本机桌面客户端。最多保留 256 条，仅保存在本机桌面应用配置中，不自动上传。')}</p>
        <p>{tr('只记录时间、级别、组件、错误分类和本地诊断请求编号，不记录文档内容、原始错误文本、调用栈、令牌或文件路径。请求编号用于关联本地诊断，不是服务端请求编号。')}</p>
        <p>{tr(persistenceNote)}</p>
      </div>
    </details>
  </section>
}
