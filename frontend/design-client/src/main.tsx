import { recordLocalError, startLocalDiagnostics } from './local-diagnostics'
import { createRoot } from 'react-dom/client'
import App from './App'
import { desktopBridge } from './desktop'
import { ErrorBoundary } from './ErrorBoundary'
import { GpuMemoryPanel } from './GpuMemoryPanel'
import { RenderProfilePanel } from './RenderProfilePanel'
import './styles.css'
import './chrome-polish.css'
import './figma-editor-workspace.css'
import './sketch-workspace.css'
import './modal-system.css'
startLocalDiagnostics()
createRoot(document.getElementById('root')!, {
  onUncaughtError: error => { recordLocalError('react', error, 'REACT_ERROR'); console.error(error) },
  onCaughtError: error => { recordLocalError('react', error, 'REACT_ERROR'); console.error(error) },
  onRecoverableError: error => { recordLocalError('react', error, 'REACT_ERROR'); console.error(error) },
}).render(desktopBridge() ? (
  <>
    <ErrorBoundary scope="app" variant="app">
      <App />
    </ErrorBoundary>
    <ErrorBoundary scope="gpu-memory-panel" variant="silent">
      <GpuMemoryPanel />
    </ErrorBoundary>
    <ErrorBoundary scope="render-profile-panel" variant="silent">
      <RenderProfilePanel />
    </ErrorBoundary>
  </>
) : <main>Futureox Design 桌面渲染器 · 请通过 Electron 启动。</main>)
