import { useEffect, useRef, useState } from 'react'
import type { WorkspaceRootBridge } from './desktop'
import { useProfessionalDialogText } from './professional-dialog-messages'

/** The renderer receives only a label and opaque selection capability. */
export function WorkspaceRootControls({ bridge, busy, onChoose }: {
  bridge: WorkspaceRootBridge; busy: boolean; onChoose: (original: boolean) => void | string | Promise<void | string>
}) {
  const { locale, tr } = useProfessionalDialogText()
  const [refresh, setRefresh] = useState(0)
  const [checking, setChecking] = useState(true)
  const [choosing, setChoosing] = useState(false)
  const [actionError, setActionError] = useState('')
  const [state, setState] = useState<{ label: string; canSwitch: boolean; isDefault: boolean; error?: string }>({ label: '', canSwitch: false, isDefault: false })
  const mounted = useRef(true)
  const choosingRef = useRef(false)
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])
  useEffect(() => {
    let active = true
    setChecking(true)
    void Promise.resolve().then(() => bridge.status()).then(result => {
      if (!active) return
      if (result?.status === 'ok') setState({ label: result.displayName, canSwitch: result.canSwitch, isDefault: result.isDefault })
      else if (result?.status === 'cancelled') setState({ label: '工作区不可用', canSwitch: false, isDefault: false, error: '读取已取消' })
      else setState({ label: '工作区不可用', canSwitch: false, isDefault: false, error: result?.message ?? '工作区不可用' })
    }).catch(() => { if (active) setState({ label: '工作区不可用', canSwitch: false, isDefault: false, error: '工作区不可用' }) })
      .finally(() => { if (active) setChecking(false) })
    // A locale change re-reads the host label so the generated default-workspace
    // name follows the interface language the host resolved.
    return () => { active = false }
  }, [bridge, refresh, locale])
  const workspaceLabel = !state.label ? tr('正在读取工作区…') : tr(state.label)
  const choose = (original: boolean) => {
    if (choosingRef.current || choosing || busy) return
    choosingRef.current = true
    setActionError('')
    setChoosing(true)
    void Promise.resolve().then(() => onChoose(original)).then(error => {
      if (!mounted.current) return
      if (typeof error === 'string' && error.trim()) setActionError(error)
    }).catch(() => {
      if (!mounted.current) return
      setActionError('无法切换本地工作区，请重试。')
    }).finally(() => {
      choosingRef.current = false
      if (mounted.current) setChoosing(false)
    })
  }
  return <section className="settings-card" aria-label={tr('本地工作区')}>
    <div className="dialog-row">
      <h3>{tr('本地工作区')}</h3>
      <span className="dialog-badge is-active">{workspaceLabel}</span>
    </div>
    {state.error && <p role="alert">{tr(state.error)}</p>}
    {actionError && <p role="alert">{tr('工作区切换失败，当前设计已保留：')}{tr(actionError)}</p>}
    <p className="settings-help">{tr('每个工作区保存多个设计文件，每个设计文件包含多个页面。切换前会检查未保存修改，然后重新打开应用。')}</p>
    {!state.canSwitch && !state.error && state.label && state.label !== '正在读取工作区…' && <p className="settings-help">{tr('请先关闭此应用的其他本地窗口，再切换工作区。')}</p>}
    <div className="settings-btn-row">
      <button type="button" disabled={busy || checking || choosing || !state.canSwitch} onClick={() => choose(false)}>{tr('切换本地工作区…')}</button>
      <button type="button" disabled={busy || checking || choosing || !state.canSwitch || state.isDefault} onClick={() => choose(true)}>{tr('打开原默认工作区')}</button>
      <button type="button" disabled={busy || checking || choosing} onClick={() => { setActionError(''); setRefresh(value => value + 1) }}>{tr('重新检查窗口')}</button>
    </div>
  </section>
}

/** Staging can be cancelled without closing the settings UI. Activation uses
 * the native close handshake, which owns dirty-document/recovery validation.
 * Only invoke `beforeActivate` (closing settings) once activation is accepted
 * so conflicts or errors keep settings open with no irreversible side effects. */
export async function chooseWorkspaceRoot(bridge: WorkspaceRootBridge, original: boolean, beforeActivate: () => void): Promise<string | undefined> {
  const selection = await (original ? bridge.useDefault() : bridge.select())
  if (selection.status === 'cancelled') return
  if (selection.status !== 'ok') return selection.message
  const activated = await bridge.activate({ selectionId: selection.selectionId })
  if (activated.status === 'cancelled') return
  if (activated.status === 'error' || activated.status === 'conflict') return activated.message
  beforeActivate()
  // restarting only acknowledges a requested close; it is not restart success.
}
