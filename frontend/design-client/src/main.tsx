import { recordLocalError, startLocalDiagnostics } from './local-diagnostics'
import { createRoot } from 'react-dom/client'
import App from './App'
import { ErrorBoundary } from './ErrorBoundary'
import { desktopBridge } from './desktop'
import { GpuMemoryPanel } from './GpuMemoryPanel'
import { FrameRateHud } from './FrameRateHud'
import { RenderProfilePanel } from './RenderProfilePanel'
import { SharedTooltipHost } from './shared-tooltip'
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
    <ErrorBoundary variant="root">
      <App />
    </ErrorBoundary>
    <ErrorBoundary variant="panel" label="GPU 内存面板">
      <GpuMemoryPanel />
    </ErrorBoundary>
    <ErrorBoundary variant="panel" label="渲染性能面板">
      <RenderProfilePanel />
    </ErrorBoundary>
    <ErrorBoundary variant="panel" label="帧节奏">
      <FrameRateHud />
    </ErrorBoundary>
    <SharedTooltipHost />
  </>
) : <main>Futureox Design 桌面渲染器 · 请通过 Electron 启动。</main>)
