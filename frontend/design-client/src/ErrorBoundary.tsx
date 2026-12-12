import { Component, type ErrorInfo, type ReactNode } from 'react'
import { recordLocalError } from './local-diagnostics'

export type ErrorBoundaryProps = {
  children: ReactNode
  variant?: 'root' | 'panel'
  label?: string
  onClose?: () => void
  onReset?: () => void
}

type ErrorBoundaryState = {
  hasError: boolean
}

/** Isolates React render/lifecycle failures so a panel or lazy chunk error
 * never tears down the entire desktop workbench into a blank white screen.
 * Diagnostics remain content-free (never logs document data or node IDs). */
export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { hasError: false }

  static getDerivedStateFromError(): ErrorBoundaryState {
    return { hasError: true }
  }

  componentDidCatch(error: Error, _info: ErrorInfo) {
    recordLocalError('react', error, 'REACT_ERROR')
  }

  private handleReset = () => {
    this.setState({ hasError: false })
    this.props.onReset?.()
  }

  render() {
    if (!this.state.hasError) return this.props.children
    const variant = this.props.variant ?? 'panel'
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
          <h2 style={{ margin: 0, fontSize: 18 }}>界面渲染出现异常</h2>
          <p style={{ margin: 0, fontSize: 13, color: '#9ca3af', maxWidth: 420, textAlign: 'center' }}>
            当前视图未能完成渲染，未保存的更改仍可尝试恢复。请点击重试或重新加载界面。
          </p>
          <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
            <button type="button" onClick={this.handleReset}>
              重试
            </button>
            <button type="button" onClick={() => window.location.reload()}>
              重新加载
            </button>
          </div>
        </main>
      )
    }
    return (
      <div
        role="alert"
        data-testid="panel-error-boundary"
        style={{
          padding: 16,
          display: 'flex',
          flexDirection: 'column',
          gap: 8,
          fontSize: 13,
          color: 'inherit',
        }}
      >
        <strong>{this.props.label ? `${this.props.label}加载失败` : '面板加载失败'}</strong>
        <div style={{ display: 'flex', gap: 8 }}>
          <button type="button" onClick={this.handleReset}>
            重试
          </button>
          {this.props.onClose && (
            <button type="button" onClick={this.props.onClose}>
              关闭
            </button>
          )}
        </div>
      </div>
    )
  }
}
