import { createPortal } from 'react-dom'
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import {
  activeKernelClients,
  latestRendererMemory,
  subscribeRendererMemory,
  type GpuDriverMemoryStats,
  type GpuMemorySnapshot,
} from './kernel/client'
import { editableOwnsKeyboard, menuOverlayOwnsEscape, modalKeyDown, modalOwnsKeyboard } from './modal-keyboard'
import { useProfessionalDialogText } from './professional-dialog-messages'
import { formatShortcutCombo, shortcutPlatform } from './shortcut-profiles'
import { formatBytesBinary } from './shared/format-helpers'

/** Mirrors design-kernel memory.rs DEFAULT_GPU_MEMORY_LIMIT_BYTES; the
 * kernel breakdown carries its own limitBytes, which wins when present. */
const KERNEL_POLICY_LIMIT_BYTES = 512 * 1024 * 1024
const POLL_MS = 1000

export type GpuMemoryQueryError = 'timeout' | 'unavailable' | 'failed'
const GPU_MEMORY_QUERY_ERROR_MESSAGES: Record<GpuMemoryQueryError, string> = {
  timeout: '查询超时',
  unavailable: '查询不可用',
  failed: '查询失败',
}
export function classifyGpuMemoryQueryError(reason: unknown): GpuMemoryQueryError {
  try {
    if (!reason || typeof reason !== 'object') return 'failed'
    const code = (reason as { code?: unknown }).code
    const name = (reason as { name?: unknown }).name
    if (code === 'TIMEOUT' || code === 'BACKEND_TIMEOUT' || name === 'TimeoutError') return 'timeout'
    if (code === 'NOT_FOUND' || code === 'BACKEND_UNAVAILABLE' || code === 'WORKER_UNAVAILABLE' || code === 'UNAVAILABLE') return 'unavailable'
  } catch {
    return 'failed'
  }
  return 'failed'
}

/** VectorEngine.gpu_memory_breakdown() JSON shape (serde camelCase). */
type KernelBreakdown = {
  textureBytes: number
  bufferBytes: number
  fixedArrayBytes: number
  blobBytes: number
  peakTextureBytes: number
  peakBufferBytes: number
  peakFixedArrayBytes: number
  peakBlobBytes: number
  peakTotalBytes: number
  totalBytes: number
  limitBytes: number
  needsFree: boolean
  freeEvents: number
  rejections: number
}
function parseBreakdown(json: string | null | undefined): KernelBreakdown | undefined {
  if (!json) return undefined
  try {
    const value = JSON.parse(json)
    if (!value || typeof value !== 'object' || typeof value.totalBytes !== 'number') return undefined
    return value as KernelBreakdown
  } catch {
    return undefined
  }
}

/** Forward-compatible Electron hook: the native render bridge reports the
 * same breakdown JSON with real Metal-fed numbers. Absent on web — silent. */
type NativeRenderStats = () => Promise<string | null>
function nativeRenderStats(): NativeRenderStats | undefined {
  const host = (window as { coreDesktop?: { nativeRenderStats?: NativeRenderStats } }).coreDesktop
  return typeof host?.nativeRenderStats === 'function' ? host.nativeRenderStats.bind(host) : undefined
}

function formatShare(used: number | undefined, budget: number, english: boolean): string {
  if (used === undefined) return ''
  const percent = ((used / budget) * 100).toFixed(1)
  return english ? ` (${percent}%)` : `（${percent}%）`
}

const panelStyle: React.CSSProperties = {
  position: 'fixed',
  right: 12,
  bottom: 12,
  zIndex: 1000,
  width: 380,
  maxHeight: '70vh',
  overflowY: 'auto',
  background: 'var(--workspace-panel, #ffffff)',
  border: '1px solid var(--workspace-border, #d8dbe3)',
  borderRadius: 8,
  boxShadow: 'var(--workspace-shadow, 0 8px 28px rgba(20, 24, 40, 0.18))',
  padding: '10px 12px',
  fontSize: 11,
  lineHeight: 1.5,
  color: 'var(--workspace-text, #1d2230)',
  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
}
const headingStyle: React.CSSProperties = {
  display: 'flex',
  justifyContent: 'space-between',
  alignItems: 'center',
  fontSize: 12,
  fontWeight: 600,
  color: 'var(--workspace-text, #1d2230)',
  marginBottom: 6,
}
const sectionStyle: React.CSSProperties = { borderTop: '1px solid var(--workspace-border, #eceef3)', paddingTop: 6, marginTop: 6 }
const sectionTitleStyle: React.CSSProperties = { fontWeight: 600, color: 'var(--workspace-text, #1d2230)', marginBottom: 2 }
const noteStyle: React.CSSProperties = { color: 'var(--workspace-muted, #555e6b)' }
const rowStyle: React.CSSProperties = { display: 'flex', justifyContent: 'space-between', gap: 12 }
const labelStyle: React.CSSProperties = { color: 'var(--workspace-muted, #555e6b)' }
const valueStyle: React.CSSProperties = { textAlign: 'right', whiteSpace: 'nowrap', color: 'var(--workspace-text, #1d2230)' }
const dangerStyle: React.CSSProperties = { color: 'var(--workspace-danger, #c92a2a)' }

function Row({ label, value, title }: { label: string; value: React.ReactNode; title?: string }) {
  const { tr } = useProfessionalDialogText()
  return (
    <div style={rowStyle} title={title}>
      <span style={labelStyle}>{tr(label)}</span>
      <span style={valueStyle}>{value}</span>
    </div>
  )
}

function BreakdownTable({ breakdown }: { breakdown: KernelBreakdown }) {
  const { tr } = useProfessionalDialogText()
  const buckets: { label: string; live: number; peak: number }[] = [
    { label: '纹理 Texture', live: breakdown.textureBytes, peak: breakdown.peakTextureBytes },
    { label: '缓冲 Buffer', live: breakdown.bufferBytes, peak: breakdown.peakBufferBytes },
    { label: '定长数组 FixedArray', live: breakdown.fixedArrayBytes, peak: breakdown.peakFixedArrayBytes },
    { label: '数据块 Blob', live: breakdown.blobBytes, peak: breakdown.peakBlobBytes },
  ]
  return (
    <>
      <div style={{ ...rowStyle, fontWeight: 600 }}>
        <span style={labelStyle}>{tr('桶')}</span>
        <span style={valueStyle}>{tr('当前 / 峰值')}</span>
      </div>
      {buckets.map((bucket) => (
        <Row
          key={bucket.label}
          label={bucket.label}
          value={`${formatBytesBinary(bucket.live)} / ${formatBytesBinary(bucket.peak)}`}
        />
      ))}
      <Row label="合计" value={`${formatBytesBinary(breakdown.totalBytes)} / ${formatBytesBinary(breakdown.peakTotalBytes)}`} />
      <Row label="策略上限" value={formatBytesBinary(breakdown.limitBytes || KERNEL_POLICY_LIMIT_BYTES)} />
      <Row label="释放事件 freeEvents" value={breakdown.freeEvents} />
      <Row label="准入拒绝 rejections" value={breakdown.rejections} />
      {breakdown.needsFree && <div style={dangerStyle}>{tr('needsFree：内核请求释放缓存数据')}</div>}
    </>
  )
}

function DriverStatsTable({ stats }: { stats: GpuDriverMemoryStats }) {
  const { tr } = useProfessionalDialogText()
  return (
    <>
      <Row label="纹理 texture（含显示驻留）" value={formatBytesBinary(stats.textureBytes)} />
      <Row label="显示驻留" value={formatBytesBinary(stats.displayTextureBytes)} />
      <Row label="瞬态 transient" value={formatBytesBinary(stats.transientBytes)} />
      <Row label="完成瞬态 finishTransient" value={formatBytesBinary(stats.finishTransientBytes)} />
      <Row label="帧暂存 frameScratch" value={formatBytesBinary(stats.frameScratchBytes)} />
      <Row label="暂存 scratch" value={formatBytesBinary(stats.scratchBytes)} />
      <Row label="顶点缓冲 vertex" value={formatBytesBinary(stats.vertexBufferBytes)} />
      <Row label="曲线缓冲 curve" value={formatBytesBinary(stats.curveBufferBytes)} />
      <Row label="实例缓冲 solid" value={formatBytesBinary(stats.solidBufferBytes)} />
      <Row label="Uniform 缓冲" value={formatBytesBinary(stats.uniformBufferBytes)} />
      {stats.deviceLost && <div style={dangerStyle}>{tr('GPU 设备已丢失')}</div>}
    </>
  )
}

/** In-app GPU memory debug panel (Cmd/Ctrl+Alt+Shift+G). Polls only while open;
 * retains no timers or extra runtime state outside subscriptions when closed. */
export function GpuMemoryPanel() {
  const { locale, tr } = useProfessionalDialogText()
  const [open, setOpen] = useState(false)
  const [snapshot, setSnapshot] = useState<GpuMemorySnapshot | null>(null)
  const [snapshotError, setSnapshotError] = useState<GpuMemoryQueryError | null>(null)
  const [nativeJson, setNativeJson] = useState<string | null>(null)
  const rendererSample = useSyncExternalStore(subscribeRendererMemory, latestRendererMemory)
  const panelRef = useRef<HTMLElement>(null)
  const closeButtonRef = useRef<HTMLButtonElement>(null)
  const openerRef = useRef<HTMLElement | null>(null)

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.isComposing || event.keyCode === 229 || event.defaultPrevented || event.repeat) return
      if (open && event.key === 'Escape' && !event.defaultPrevented && !event.isComposing &&
          !document.querySelector('[aria-modal="true"]') && !menuOverlayOwnsEscape()) {
        event.preventDefault()
        event.stopPropagation()
        if (!event.repeat) setOpen(false)
        return
      }
      const insideSelf = event.target instanceof Node && !!panelRef.current?.contains(event.target)
      if (!(event.ctrlKey || event.metaKey) || !event.shiftKey || !event.altKey || event.code !== 'KeyG' ||
          event.getModifierState('AltGraph') || event.isComposing || event.defaultPrevented ||
          editableOwnsKeyboard(event.target) || (!insideSelf && modalOwnsKeyboard(event.target))) return
      event.preventDefault()
      if (!event.repeat) setOpen((value) => !value)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open])

  useLayoutEffect(() => {
    if (!open) return
    setSnapshot(null); setSnapshotError(null); setNativeJson(null)
    openerRef.current = document.activeElement instanceof HTMLElement && document.activeElement !== document.body
      ? document.activeElement
      : null
    ;(closeButtonRef.current ?? panelRef.current)?.focus({ preventScroll: true })
    return () => {
      const opener = openerRef.current
      openerRef.current = null
      if (opener?.isConnected && opener !== document.body && !opener.closest('[inert]')) {
        opener.focus({ preventScroll: true })
      }
    }
  }, [open])

  useEffect(() => {
    if (!open) return
    let alive = true
    let inFlight = false
    const displayedClient = () => activeKernelClients().find(client => client.displaysActiveCanvas)
    let lastClient: ReturnType<typeof displayedClient>
    const poll = async () => {
      if (inFlight) return
      inFlight = true
      try {
        const client = displayedClient()
        if (client !== lastClient) {
          lastClient = client
          setSnapshot(null); setSnapshotError(null); setNativeJson(null)
        }
        const native = nativeRenderStats()
        const [worker, metal] = await Promise.allSettled([
          client ? client.gpuMemorySnapshot() : Promise.resolve(null),
          native ? native() : Promise.resolve(null),
        ])
        if (!alive || client !== displayedClient()) return
        if (worker.status === 'fulfilled') {
          setSnapshot(worker.value)
          setSnapshotError(null)
        } else {
          setSnapshot(null)
          setSnapshotError(classifyGpuMemoryQueryError(worker.reason))
        }
        setNativeJson(metal.status === 'fulfilled' ? metal.value : null)
      } catch (error) {
        if (alive) setSnapshotError(classifyGpuMemoryQueryError(error))
      } finally {
        inFlight = false
      }
    }
    void poll()
    const timer = setInterval(() => void poll(), POLL_MS)
    return () => {
      alive = false
      clearInterval(timer)
    }
  }, [open])

  if (!open) return null

  const kernel = parseBreakdown(snapshot?.kernelBreakdown)
  const kernelAllZero = !!kernel && kernel.totalBytes === 0 && kernel.peakTotalBytes === 0
  const metal = parseBreakdown(nativeJson)
  const backend = snapshot?.backend ?? rendererSample?.backend
  const workingBudget = snapshot?.rendererPolicy?.workingBudgetBytes

  return createPortal(
    <aside
      ref={panelRef}
      className="gpu-memory-panel"
      role="dialog"
      tabIndex={-1}
      aria-label={tr('GPU 内存调试面板')}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && menuOverlayOwnsEscape()) return
        modalKeyDown(event, () => setOpen(false))
      }}
      style={panelStyle}
    >
      <div style={headingStyle}>
        <span>{tr('GPU 内存调试')}</span>
        <button
          ref={closeButtonRef}
          type="button"
          className="dialog-close-btn"
          aria-label={tr('关闭 GPU 内存调试面板')}
          onClick={() => setOpen(false)}
          style={{ border: 'none', background: 'none', cursor: 'pointer', color: 'var(--workspace-muted, #555e6b)', fontSize: 13 }}
        >
          ×
        </button>
      </div>
      <div style={noteStyle}>
        {tr('工作集预算')} {formatBytesBinary(workingBudget)} · {formatShortcutCombo('Mod+Alt+Shift+G', shortcutPlatform())} · {POLL_MS / 1000}s
        <div>{tr('预算是本程序准入策略；WebGPU 不提供剩余显存查询。')}</div>
        <div>{tr('交互驻留预算')} {formatBytesBinary(snapshot?.rendererPolicy?.interactionBudgetBytes)}</div>
      </div>

      <section style={sectionStyle}>
        <div style={sectionTitleStyle}>{tr('渲染器（浏览器，实时）')}</div>
        <Row label="后端" value={backend ?? tr('尚未渲染')} />
        {rendererSample ? (
          <>
            <Row
              label="工作纹理 working"
              value={`${formatBytesBinary(rendererSample.workingTextureBytes)}${workingBudget ? formatShare(rendererSample.workingTextureBytes, workingBudget, locale === 'en') : ''}`}
            />
            <Row
              label="峰值纹理 peak"
              value={formatBytesBinary(rendererSample.peakTextureBytes)}
            />
            <Row label="完成瞬态 finishTransient" value={formatBytesBinary(rendererSample.finishTransientBytes)} />
            <Row label="瓦片缓存 tileCache" value={formatBytesBinary(rendererSample.tileCacheBytes)} />
          </>
        ) : (
          <div style={noteStyle}>{tr('尚无渲染结果。')}</div>
        )}
        {snapshot?.driverStats ? (
          <>
            <div style={{ ...noteStyle, marginTop: 4 }}>{tr('WebGPU 驱动台账：')}</div>
            <DriverStatsTable stats={snapshot.driverStats} />
          </>
        ) : backend === 'webgl2' ? (
          <div style={noteStyle}>{tr('WebGL2 驱动未实现 stats() 台账。')}</div>
        ) : null}
        {snapshotError && <div style={dangerStyle}>{tr('渲染线程查询失败：')}{tr(GPU_MEMORY_QUERY_ERROR_MESSAGES[snapshotError])}</div>}
        {!snapshot && !snapshotError && !rendererSample && (
          <div style={noteStyle}>{tr('等待渲染线程…')}</div>
        )}
      </section>

      <section style={sectionStyle}>
        <div style={sectionTitleStyle}>{tr('内核台账（原生供给；Web 端为零）')}</div>
        {kernel ? (
          <>
            <BreakdownTable breakdown={kernel} />
            {kernelAllZero && (
              <div style={noteStyle}>{tr('全部为零：浏览器端内核不持有 GPU 资源，真实占用见上方渲染器数据。')}</div>
            )}
          </>
        ) : (
          <div style={noteStyle}>{tr(snapshot ? '内核引擎尚未就绪。' : '等待渲染线程…')}</div>
        )}
      </section>

      {nativeRenderStats() && (
        <section style={sectionStyle}>
          <div style={sectionTitleStyle}>{tr('原生（Metal）')}</div>
          {metal ? <BreakdownTable breakdown={metal} /> : <div style={noteStyle}>{tr('原生桥尚未返回数据。')}</div>}
        </section>
      )}
    </aside>, document.body,
  )
}
