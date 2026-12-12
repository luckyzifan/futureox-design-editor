import { useEffect, useState, type ComponentType, type ReactNode } from 'react'
import { recordLocalError } from './local-diagnostics'
import type { InterfaceLocale } from './interface-preference'

const loadText = {
  'zh-CN': { loading: '正在加载面板…', failed: '面板加载失败：', retry: '重试' },
  en: { loading: 'Loading panel…', failed: 'Failed to load the panel: ', retry: 'Retry' },
} as const

export type DeferredPanelLoader<P> = (attempt?: number) => Promise<{ default: ComponentType<P> }>

function PanelLoader<P extends object>({ load, panelProps, locale, component, fallback, renderFailure, attempt, onRetry }: {
  load: DeferredPanelLoader<P>
  panelProps: P
  locale: InterfaceLocale
  /** Content-free component tag for local diagnostics; no document, path or payload data. */
  component: string
  fallback: ReactNode
  renderFailure?: (failure: ReactNode) => ReactNode
  attempt: number
  onRetry: () => void
}) {
  const [Panel, setPanel] = useState<ComponentType<P> | null>(null)
  const [message, setMessage] = useState('')
  useEffect(() => {
    let current = true
    setPanel(null)
    setMessage('')
    load(attempt).then(module => { if (current) setPanel(() => module.default) }).catch(error => {
      if (!current) return
      setMessage(error instanceof Error ? error.message : String(error))
      recordLocalError(component, error, 'PANEL_MODULE_LOAD_FAILED')
    })
    return () => { current = false }
  }, [load, component, attempt])
  if (Panel) return <Panel {...panelProps} />
  const text = loadText[locale]
  const failure = <div className="deferred-panel-failure" role="alert">
    <p>{text.failed}{message}</p>
    <button type="button" className="dialog-btn" onClick={onRetry}>{text.retry}</button>
  </div>
  if (message) return renderFailure ? renderFailure(failure) : failure
  return <>{fallback}</>
}

/**
 * Mounts a secondary panel whose module loads on first use. The caller renders
 * this component only while the panel belongs on screen (previously gated by
 * the same conditional), so nothing loads until the user opens the panel.
 * While the module is in flight the caller's fallback keeps the established
 * loading-placeholder pattern; a failed load becomes an explicit alert with a
 * retry (never a silently blank panel) and is recorded through the
 * content-free local diagnostics channel, which stores only a classified code.
 * Loaders must be stable module-level functions: a changing `load` identity
 * would restart the import on every render. Retrying remounts the loader, so
 * each retry is a distinct load lifetime.
 */
export function DeferredPanel<P extends object>({ load, panelProps, locale, component, fallback, renderFailure }: {
  load: DeferredPanelLoader<P>
  panelProps: P
  locale: InterfaceLocale
  component: string
  fallback: ReactNode
  renderFailure?: (failure: ReactNode) => ReactNode
}) {
  const [attempt, setAttempt] = useState(0)
  return <PanelLoader key={attempt} load={load} panelProps={panelProps} locale={locale} component={component}
    fallback={fallback} renderFailure={renderFailure} attempt={attempt} onRetry={() => setAttempt(value => value + 1)} />
}
