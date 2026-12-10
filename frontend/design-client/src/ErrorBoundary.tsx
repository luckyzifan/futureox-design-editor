import { Component, type ErrorInfo, type ReactNode } from 'react'
import { classifyDiagnostic } from '../../design-desktop/src/diagnostic-store.mjs'
import { recordLocalError } from './local-diagnostics'

export type ErrorBoundaryVariant = 'app' | 'panel' | 'silent'

export type ErrorBoundaryProps = {
  children: ReactNode
  scope: string
  variant?: ErrorBoundaryVariant
  title?: string
  resetKeys?: readonly unknown[]
  onReset?: () => void
  onClose?: () => void
  onReturnHome?: () => void
}

type ErrorBoundaryState = {
  hasError: boolean
  code: string
}

function resetKeysChanged(prev?: readonly unknown[], next?: readonly unknown[]): boolean {
  if (prev === next) return false
  if (!prev || !next || prev.length !== next.length) return true
  for (let index = 0; index < prev.length; index++) {
    if (!Object.is(prev[index], next[index])) return true
  }
  return false
}

/**
 * Top-level and panel-level React ErrorBoundary.
 *
 * Records only content-free classified diagnostic codes via `recordLocalError`
 * and never renders raw exception text, file paths, node IDs, or stack traces.
 */
export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { hasError: false, code: 'REACT_ERROR' }

  static getDerivedStateFromError(error: unknown): ErrorBoundaryState {
    const classified = classifyDiagnostic(error)
    return {
      hasError: true,
      code: classified === 'OPERATION_FAILED' ? 'REACT_ERROR' : classified,
    }
  }

  componentDidCatch(error: Error, _info: ErrorInfo) {
    recordLocalError(this.props.scope, error, 'REACT_ERROR')
    console.error(`[ErrorBoundary:${this.props.scope}]`, this.state.code)
  }

  componentDidUpdate(prevProps: ErrorBoundaryProps) {
    if (this.state.hasError && resetKeysChanged(prevProps.resetKeys, this.props.resetKeys)) {
      this.setState({ hasError: false, code: 'REACT_ERROR' })
    }
  }

  private readonly handleRetry = () => {
    this.setState({ hasError: false, code: 'REACT_ERROR' })
    this.props.onReset?.()
  }

  private readonly handleReload = () => {
    if (typeof window !== 'undefined' && typeof window.location?.reload === 'function') {
      window.location.reload()
    }
  }

  private readonly handleReturnHome = () => {
    this.setState({ hasError: false, code: 'REACT_ERROR' })
    if (this.props.onReturnHome) {
      this.props.onReturnHome()
    } else if (typeof window !== 'undefined') {
      try {
        window.location.hash = ''
      } catch {}
      if (typeof window.location?.reload === 'function') {
        window.location.reload()
      }
    }
  }

  render(): ReactNode {
    if (!this.state.hasError) return this.props.children

    const variant = this.props.variant ?? 'panel'
    if (variant === 'silent') return null

    if (variant === 'app') {
      return (
        <main
          role="alert"
          data-testid={`error-boundary-${this.props.scope}`}
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            minHeight: '100vh',
            padding: 24,
            background: '#f7f8fa',
            color: '#1d2230',
            fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
          }}
        >
          <section
            style={{
              maxWidth: 440,
              width: '100%',
              background: '#ffffff',
              border: '1px solid #d8dbe3',
              borderRadius: 12,
              padding: '24px 22px',
              boxShadow: '0 8px 28px rgba(20, 24, 40, 0.08)',
            }}
          >
            <h1 style={{ margin: '0 0 8px', fontSize: 16, fontWeight: 600 }}>
              {this.props.title ?? '界面发生意外异常'}
            </h1>
            <p style={{ margin: '0 0 12px', fontSize: 13, lineHeight: 1.55, color: '#4b5263' }}>
              已阻止异常扩散以保护本地编辑数据。你可以重试恢复、返回首页或重新加载窗口。
            </p>
            <p style={{ margin: '0 0 18px', fontSize: 11, color: '#777c8e', fontFamily: 'ui-monospace, Menlo, monospace' }}>
              诊断代码: {this.state.code}
            </p>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <button
                type="button"
                onClick={this.handleRetry}
                style={{
                  padding: '6px 12px',
                  borderRadius: 6,
                  border: '1px solid #d0d5dd',
                  background: '#ffffff',
                  color: '#1d2230',
                  fontSize: 12,
                  cursor: 'pointer',
                }}
              >
                重试
              </button>
              <button
                type="button"
                onClick={this.handleReturnHome}
                style={{
                  padding: '6px 12px',
                  borderRadius: 6,
                  border: '1px solid #d0d5dd',
                  background: '#ffffff',
                  color: '#1d2230',
                  fontSize: 12,
                  cursor: 'pointer',
                }}
              >
                返回首页
              </button>
              <button
                type="button"
                onClick={this.handleReload}
                style={{
                  padding: '6px 12px',
                  borderRadius: 6,
                  border: 'none',
                  background: '#1d2230',
                  color: '#ffffff',
                  fontSize: 12,
                  cursor: 'pointer',
                }}
              >
                重新加载
              </button>
            </div>
          </section>
        </main>
      )
    }

    return (
      <div
        role="alert"
        data-testid={`error-boundary-${this.props.scope}`}
        style={{
          padding: '12px 14px',
          margin: 8,
          borderRadius: 8,
          border: '1px solid #e6c6cc',
          background: '#fff7f8',
          color: '#3a1d24',
          fontSize: 12,
          lineHeight: 1.5,
        }}
      >
        <div style={{ fontWeight: 600, marginBottom: 4 }}>
          {this.props.title ?? '该面板暂时不可用'}
        </div>
        <div style={{ color: '#6b4950', marginBottom: 8 }}>
          已隔离面板异常，当前画布不受影响（{this.state.code}）。
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          <button
            type="button"
            onClick={this.handleRetry}
            style={{
              padding: '4px 10px',
              borderRadius: 5,
              border: '1px solid #d8b5bc',
              background: '#ffffff',
              color: '#3a1d24',
              fontSize: 12,
              cursor: 'pointer',
            }}
          >
            重试
          </button>
          {this.props.onClose && (
            <button
              type="button"
              onClick={() => {
                this.setState({ hasError: false, code: 'REACT_ERROR' })
                this.props.onClose?.()
              }}
              style={{
                padding: '4px 10px',
                borderRadius: 5,
                border: '1px solid #d8b5bc',
                background: 'transparent',
                color: '#6b4950',
                fontSize: 12,
                cursor: 'pointer',
              }}
            >
              关闭
            </button>
          )}
        </div>
      </div>
    )
  }
}
