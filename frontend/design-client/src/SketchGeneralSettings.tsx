import { useEffect, useState } from 'react'
import { AppSelect } from './AppSelect'
import { desktopBridge } from './desktop'
import { interfacePreference, useInterfacePreferences, type DocumentWindowsPreference, type SketchAppIcon } from './interface-preference'
import { resetWarningDialogs } from './warning-dialog-preference'

export function SketchGeneralSettings({ locale }: { locale: 'zh-CN' | 'en' }) {
  const en = locale === 'en'
  const { documentWindows, commandBarReplacesComponents, sketchAppIcon } = useInterfacePreferences()
  const automation = desktopBridge()?.automation
  const [mcpEnabled, setMcpEnabled] = useState(false)
  const [mcpAvailable, setMcpAvailable] = useState(!!automation)
  const [mcpBusy, setMcpBusy] = useState(false)
  const [mcpStatus, setMcpStatus] = useState('')
  const [mcpError, setMcpError] = useState('')
  const [dialogStatus, setDialogStatus] = useState('')
  const [dialogError, setDialogError] = useState('')

  useEffect(() => {
    if (!automation) { setMcpAvailable(false); return }
    let alive = true
    const apply = (value: { enabled?: boolean }) => { if (alive) setMcpEnabled(value.enabled === true) }
    void automation.status().then(result => { if (alive) { apply(result ?? {}); setMcpAvailable(true) } }).catch(() => { if (alive) setMcpAvailable(false) })
    const off = automation.onStatus?.(apply)
    return () => { alive = false; off?.() }
  }, [automation])

  const toggleMcp = async (enabled: boolean) => {
    if (!automation || mcpBusy) { if (!automation) setMcpError(en ? 'Local MCP Server is available in the desktop app.' : '本机 MCP 服务器仅在桌面端可用。'); return }
    setMcpBusy(true); setMcpError(''); setMcpStatus(en ? 'Updating Local MCP Server…' : '正在更新本机 MCP 服务器…')
    try {
      const result = enabled ? await automation.enable({ scope: 'write' }) : await automation.disable()
      setMcpEnabled(result.enabled === true)
      setMcpStatus(result.enabled
        ? (en ? 'Local MCP Server enabled.' : '本机 MCP 服务器已启用。')
        : (en ? 'Local MCP Server disabled.' : '本机 MCP 服务器已停用。'))
    } catch (cause) {
      setMcpError(cause instanceof Error ? cause.message : String(cause))
      setMcpStatus('')
    } finally { setMcpBusy(false) }
  }

  const resetDialogs = () => {
    const saved = resetWarningDialogs()
    if (saved) {
      setDialogError('')
      setDialogStatus(en ? 'Warning dialogs reset. They will appear again next time.' : '已重置警告对话框，下次将重新显示。')
    } else {
      setDialogStatus('')
      setDialogError(en ? 'Could not reset warning dialogs.' : '无法重置警告对话框。')
    }
  }

  return <>
    <div className="settings-card" data-testid="sketch-general-preferences-card">
      <h3>{en ? 'General' : '通用'}</h3>
      <div className="settings-select-row">
        <label htmlFor="settings-document-windows-label">{en ? 'Tabs' : '文档标签'}</label>
        <AppSelect<DocumentWindowsPreference>
          ariaLabel={en ? 'Tabs' : '文档标签'}
          ariaDescribedBy="settings-document-windows-label"
          triggerTestId="settings-document-windows"
          menuTestId="settings-document-windows-menu"
          value={documentWindows}
          options={[
            { value: 'tabs', label: en ? 'Open documents in tabs' : '在标签页中打开文档' },
            { value: 'separate', label: en ? 'Open documents in separate windows' : '在独立窗口中打开文档' },
          ]}
          onChange={next => { interfacePreference.set({ documentWindows: next }) }}
        />
      </div>
      <p className="settings-help">{en
        ? 'Controls whether workspace documents open in the document tab strip or in separate local windows.'
        : '控制文档打开在标签页栏中，还是在独立的本机窗口中。'}</p>
      <label className="settings-toggle">
        <input type="checkbox" data-testid="sketch-command-bar-replace-components"
          checked={commandBarReplacesComponents}
          onChange={event => { interfacePreference.set({ commandBarReplacesComponents: event.target.checked }) }} />
        <span>{en ? 'Use the Command Bar for replacing Components' : '使用命令栏替换组件'}</span>
      </label>
      <p className="settings-help">{en
        ? 'When enabled, Replace Component… opens the Command Bar component list instead of the compact replacement dialog.'
        : '开启后，“替换组件…”将打开命令栏组件列表，而非紧凑替换对话框。'}</p>
      <div className="settings-select-row">
        <label>{en ? 'App Icon' : '应用图标'}</label>
        <AppSelect<SketchAppIcon>
          ariaLabel={en ? 'App Icon' : '应用图标'}
          triggerTestId="settings-app-icon"
          menuTestId="settings-app-icon-menu"
          value={sketchAppIcon}
          options={[
            { value: 'default', label: en ? 'Default' : '默认' },
            { value: 'light', label: en ? 'Light' : '浅色' },
            { value: 'dark', label: en ? 'Dark' : '深色' },
          ]}
          onChange={next => { interfacePreference.set({ sketchAppIcon: next }) }}
        />
      </div>
      <p className="settings-help">{en ? 'Applies the preferred app icon appearance on the next launch.' : '下次启动时应用所选的图标外观。'}</p>
    </div>
    <div className="settings-card" data-testid="sketch-mcp-settings-card">
      <h3>{en ? 'Local MCP Server' : '本机 MCP 服务器'}</h3>
      <label className="settings-toggle">
        <input type="checkbox" data-testid="sketch-mcp-server-toggle"
          checked={mcpEnabled} disabled={!mcpAvailable || mcpBusy}
          onChange={event => void toggleMcp(event.target.checked)} />
        <span>{en ? 'Enable Local MCP Server for open documents' : '启用本机 MCP 服务器以连接已打开文档'}</span>
      </label>
      <p className="settings-help">{mcpAvailable
        ? (en ? 'Runs only on 127.0.0.1; enabling grants local read/write automation for this profile.' : '仅监听 127.0.0.1；启用后将为当前配置开放本机读/写自动化。')
        : (en ? 'Local MCP Server is available in the desktop app.' : '本机 MCP 服务器仅在桌面端可用。')}</p>
      {mcpStatus && <p role="status" className="settings-help">{mcpStatus}</p>}
      {mcpError && <p role="alert" className="settings-help">{mcpError}</p>}
    </div>
    <div className="settings-card" data-testid="sketch-dialogs-settings-card">
      <h3>{en ? 'Dialogs' : '对话框'}</h3>
      <div className="settings-btn-row">
        <button type="button" data-testid="reset-warning-dialogs" onClick={resetDialogs}>
          {en ? 'Reset Warning Dialogs' : '重置警告对话框'}
        </button>
      </div>
      <p className="settings-help">{en
        ? 'Previously dismissed warnings will be shown again the next time they apply.'
        : '此前已关闭的警告会在下次触发时重新显示。'}</p>
      {dialogStatus && <p role="status" className="settings-help">{dialogStatus}</p>}
      {dialogError && <p role="alert" className="settings-help">{dialogError}</p>}
    </div>
  </>
}
