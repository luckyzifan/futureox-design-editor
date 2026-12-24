import { useMemo, useState, useSyncExternalStore } from 'react'
import { localDiagnostics } from './local-diagnostics'
import { desktopBridge, type DesktopBridge } from './desktop'
import { AppSelect } from './AppSelect'
import { useProfessionalDialogText } from './professional-dialog-messages'

type DiagnosticDisplayRow = { time: number; severity: string; component: string; code: string; operation?: string }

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
  GPU_CRASHED: '图形进程崩溃',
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

export function LocalDiagnosticsPanel() {
  const { locale, tr } = useProfessionalDialogText()
  const {records, dropped, status} = useSyncExternalStore(localDiagnostics.subscribe, localDiagnostics.snapshot)
  const [exportStatus, setExportStatus] = useState('')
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
  const exportLogs = async () => {
    const exportJSON = desktopBridge()?.diagnostics?.exportJSON
      ?? (globalThis as typeof globalThis & { coreDesktop?: { diagnostics?: DesktopBridge['diagnostics'] } }).coreDesktop?.diagnostics?.exportJSON
    if (exportJSON) {
      try {
        const result = await exportJSON(localDiagnostics.exportJSON())
        if (result.status === 'ok') setExportStatus(en ? `Exported local log: ${result.displayName ?? 'local-errors.json'}` : `已导出本地日志：${result.displayName ?? 'local-errors.json'}`)
        else if (result.status === 'cancelled') setExportStatus(en ? 'Export cancelled.' : '已取消导出。')
        else setExportStatus(result.message || (en ? 'Export failed.' : '导出失败。'))
      } catch {
        setExportStatus(en ? 'Export failed.' : '导出不可用，请稍后重试。')
      }
      return
    }
    let url: string | undefined
    try {
      url = URL.createObjectURL(new Blob([localDiagnostics.exportJSON()], {type:'application/json'}))
      const link = document.createElement('a'); link.href = url; link.download = 'local-errors.json'; link.click()
      setExportStatus(en ? 'Local log download requested.' : '已请求下载本地日志。')
    } catch { setExportStatus(en ? 'Export failed.' : '导出不可用，请稍后重试。') }
    finally { if (url) { const released = url; setTimeout(() => URL.revokeObjectURL(released), 1000) } }
  }
  const clearLogs = () => {
    localDiagnostics.clear()
    setQuery('')
    setSeverityFilter('all')
    setComponentFilter('all')
    setCodeFilter('all')
  }
  const retention = locale === 'en'
    ? `${records.length} kept, ${dropped} dropped.`
    : `已保留 ${records.length} 条，累计淘汰 ${dropped} 条。`
  return <section className="settings-card" aria-label={tr('本地错误日志')}>
    <div className="dialog-row">
      <h3>{tr('本地错误日志')}</h3>
      <div className="design-ai-actions">
        <button type="button" onClick={() => void exportLogs()}>{tr('导出本地错误 JSON')}</button>
        <button type="button" disabled={!records.length && !dropped} onClick={clearLogs}>{tr('清空日志')}</button>
      </div>
    </div>
    <p className="settings-help" role="status">{tr(status === 'saved' ? '日志已保存到本地。' : status === 'loading' ? '正在读取本地日志。' : status === 'pending' ? '日志等待写入本地。' : '本地存储不可用，当前日志仅在本次会话保留。')} {retention}</p>
    <div className="settings-help" style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', marginBlock: 8 }}>
      <input type="search" aria-label={en ? 'Search local error log' : '搜索本地错误日志'}
        placeholder={en ? 'Filter level, module or error code…' : '筛选级别、模块或错误码…'}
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
    {visible.length > 0 ? <ol style={{ maxHeight: 220, overflow: 'auto', margin: 0, padding: '8px 12px 8px 28px', border: '1px solid var(--workspace-border)', borderRadius: 6, background: 'var(--workspace-field)', fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontSize: 11 }}>{visible.map((row, index) => {
      const shown = diagnosticDisplay(row, locale)
      return <li key={`${row.requestId}-${index}`} style={{ paddingBlock: 3 }} data-code={row.code}>
        <time dateTime={new Date(row.time).toISOString()}>{shown.time}</time> · <strong>{shown.severity}</strong> · {shown.component} · <span>{shown.code}</span>{row.operation && <span> · {row.operation}</span>} {row.requestId && <span style={{ color: 'var(--workspace-muted)', whiteSpace: 'nowrap' }}>({row.requestId})</span>}
      </li>
    })}</ol> : <p className="settings-help">{records.length ? (en ? 'No records match these filters.' : '没有符合筛选条件的记录。') : tr('尚无已记录错误。')}</p>}
    <details className="dialog-details">
      <summary>{tr('隐私与保留说明')}</summary>
      <div className="dialog-details-body">
        <p>{tr('错误分类与查看方式仅用于本机桌面客户端。最多保留 256 条，仅保存在本机桌面应用配置中，不自动上传。')}</p>
        <p>{tr('只记录时间、级别、组件、错误分类和本地诊断请求编号，不记录文档内容、原始错误文本、调用栈、令牌或文件路径。请求编号用于关联本地诊断，不是服务端请求编号。')}</p>
        <p>{tr('错误以短延迟批量写入本机日志文件，突然崩溃可能丢失最后一批；清除本机应用数据会删除对应记录。')}</p>
      </div>
    </details>
  </section>
}
