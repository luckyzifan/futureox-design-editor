import { Component, type ErrorInfo, type ReactNode } from 'react'
import { useInterfacePreferences } from './interface-preference'
import { recordLocalError } from './local-diagnostics'
import { translateProfessional } from './professional-dialog-messages'

export type ErrorBoundaryProps = {
  children: ReactNode
  variant?: 'root' | 'panel'
  label?: string
  onClose?: () => void
  onReset?: () => void
  onRecover?: (error: Error | null) => Promise<void> | void
}

type ErrorBoundaryState = {
  hasError: boolean
  recovering: boolean
}

const copy = {
  'zh-CN': {
    rootTitle: '界面渲染出现异常',
    rootBody: '当前视图未能完成渲染，未保存的更改仍可尝试恢复。请点击重试或重新加载界面。',
    retry: '重试',
    reload: '重新加载',
    panelSuffix: '加载失败',
    panelDefault: '面板',
    close: '关闭',
  },
  en: {
    rootTitle: 'Interface rendering error',
    rootBody: 'The current view could not finish rendering. Unsaved changes may still be recoverable. Retry or reload the interface.',
    retry: 'Retry',
    reload: 'Reload',
    panelSuffix: ' failed to load',
    panelDefault: 'Panel',
    close: 'Close',
  },
} as const

function ErrorBoundaryFallback({ variant, label, onClose, onRetry, recovering = false }: {
  variant?: ErrorBoundaryProps['variant']
  label?: string
  onClose?: () => void
  onRetry: () => void
  recovering?: boolean
}) {
  const { locale } = useInterfacePreferences()
  const text = copy[locale]
  if (variant === 'root') {
    return (
      <main
        role="alert"
        data-testid="root-error-boundary"
        style={{
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          minHeight: '100vh',
          padding: 24,
          gap: 12,
          fontFamily: 'system-ui, -apple-system, sans-serif',
          background: '#1e1e1e',
          color: '#f3f4f6',
        }}
      >
        <h2 style={{ margin: 0, fontSize: 18 }}>{text.rootTitle}</h2>
        <p style={{ margin: 0, fontSize: 13, color: '#9ca3af', maxWidth: 420, textAlign: 'center' }}>
          {text.rootBody}
        </p>
        <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
          <button type="button" disabled={recovering} onClick={onRetry}>
            {text.retry}
          </button>
          <button type="button" onClick={() => window.location.reload()}>
            {text.reload}
          </button>
        </div>
      </main>
    )
  }
  let displayLabel = label ? translateProfessional(label, locale) : text.panelDefault
  if (locale === 'en' && /[\u3400-\u9fff]/.test(displayLabel)) displayLabel = text.panelDefault
  return (
    <div
      role="alert"
      data-testid="panel-error-boundary"
      className="panel-error-boundary"
      style={{
        gridColumn: '1 / -1',
        minWidth: 0,
        minHeight: 72,
        width: '100%',
        boxSizing: 'border-box',
        padding: 16,
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'center',
        alignItems: 'flex-start',
        gap: 8,
        fontSize: 13,
        color: 'var(--workspace-text, inherit)',
        background: 'var(--workspace-panel, #ffffff)',
        borderTop: '1px solid var(--workspace-border, rgba(128, 128, 128, 0.25))',
      }}
    >
      <strong>{`${displayLabel}${text.panelSuffix}`}</strong>
      <div style={{ display: 'flex', gap: 8 }}>
        <button type="button" disabled={recovering} onClick={onRetry}>
          {text.retry}
        </button>
        {onClose && (
          <button type="button" onClick={onClose}>
            {text.close}
          </button>
        )}
      </div>
    </div>
  )
}

/** Isolates React render/lifecycle failures so a panel or lazy chunk error
 * never tears down the entire desktop workbench into a blank white screen.
 * Diagnostics remain content-free (never logs document data or node IDs). */
export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { hasError: false, recovering: false }
  private lastError: Error | null = null
  private mounted = true
  private activeRecovery: Promise<boolean> | null = null

  componentDidMount() {
    this.mounted = true
  }

  componentWillUnmount() {
    this.mounted = false
  }

  static getDerivedStateFromError(): ErrorBoundaryState {
    return { hasError: true, recovering: false }
  }

  private runRecovery(
    recover: (error: Error | null) => Promise<void> | void,
    error: Error | null,
  ): Promise<boolean> {
    if (this.activeRecovery) return this.activeRecovery
    if (this.mounted) this.setState({ recovering: true })
    let pending: Promise<void> | void
    try {
      pending = recover(error)
    } catch (recoveryError) {
      recordLocalError('runtime', recoveryError, 'OPERATION_FAILED')
      if (this.mounted) this.setState({ recovering: false })
      return Promise.resolve(false)
    }
    const task = Promise.resolve(pending)
      .then(
        () => true,
        recoveryError => {
          recordLocalError('runtime', recoveryError, 'OPERATION_FAILED')
          return false
        },
      )
      .finally(() => {
        if (this.activeRecovery === task) this.activeRecovery = null
        if (this.mounted) this.setState({ recovering: false })
      })
    this.activeRecovery = task
    return task
  }

  componentDidCatch(error: Error, _info: ErrorInfo) {
    this.lastError = error
    recordLocalError('react', error, 'REACT_ERROR')
    if (this.props.onRecover) {
      void this.runRecovery(this.props.onRecover, error)
    }
  }

  private handleReset = () => {
    const recover = this.props.onRecover
    if (!recover) {
      this.lastError = null
      this.setState({ hasError: false, recovering: false })
      this.props.onReset?.()
      return
    }
    if (this.state.recovering || this.activeRecovery) return
    const failed = this.lastError
    void this.runRecovery(recover, failed).then(recovered => {
      if (!this.mounted || !recovered) return
      this.lastError = null
      this.setState({ hasError: false, recovering: false })
      this.props.onReset?.()
    })
  }

  render() {
    if (!this.state.hasError) return this.props.children
    return (
      <ErrorBoundaryFallback
        variant={this.props.variant}
        label={this.props.label}
        onClose={this.props.onClose}
        onRetry={this.handleReset}
        recovering={this.state.recovering}
      />
    )
  }
}
