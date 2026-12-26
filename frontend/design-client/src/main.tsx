import { recordLocalError, startLocalDiagnostics } from './local-diagnostics'
import { createRoot } from 'react-dom/client'
import App from './App'
import { ErrorBoundary } from './ErrorBoundary'
import { desktopBridge } from './desktop'
import { ensureKernelLayoutEngine, kernelLayoutReady } from './kernel/picking'
import { GpuMemoryPanel } from './GpuMemoryPanel'
import { FrameRateHud } from './FrameRateHud'
import { RenderProfilePanel } from './RenderProfilePanel'
import { SharedTooltipHost } from './shared-tooltip'
import './styles.css'
import './chrome-polish.css'
import './figma-editor-workspace.css'
import './sketch-workspace.css'
import './modal-system.css'
import './windows-chrome.css'
import './desktop-titlebar.css'

const desktop = desktopBridge()
if (desktop?.platform === 'win32') document.documentElement.dataset.desktopPlatform = 'win32'
startLocalDiagnostics()
async function recoverRootRenderError(error: Error | null) {
  if (!kernelLayoutReady() || (error instanceof Error && /内核尚未就绪/.test(error.message))) {
    await ensureKernelLayoutEngine()
  }
}
createRoot(document.getElementById('root')!, {
  onUncaughtError: error => { recordLocalError('react', error, 'REACT_ERROR') },
  onCaughtError: (error, info) => { if (!info?.errorBoundary) recordLocalError('react', error, 'REACT_ERROR') },
  onRecoverableError: error => { recordLocalError('react', error, 'REACT_ERROR') },
}).render(desktop ? (
  <>
    <ErrorBoundary variant="root" onRecover={recoverRootRenderError}>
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
