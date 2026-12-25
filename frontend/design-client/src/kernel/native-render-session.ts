/**
 * Desktop native render session: drives design-render serve mode (macOS Metal/wgpu)
 * via window.coreDesktop.nativeRender, returning real frames and the E6 4-bucket GPU
 * memory ledger. Desktop-only and opt-in (localStorage `forma-render-backend=native`
 * or build-time VITE_DESIGN_NATIVE=1); default canvas stays on the WASM worker.
 */
import {
  desktopBridge,
  type NativeGpuMemoryBreakdown,
  type NativeRenderFrameOptions,
  type NativeRenderFrameStats,
  type NativeSharedTextureFrame,
} from '../desktop'
import { decodeNativeRenderPixels } from './native-render-pixels'
export { decodeNativeRenderPixels } from './native-render-pixels'
export type { NativeSharedTextureFrame } from '../desktop'

export function nativeRenderAvailable(): boolean {
  return !!desktopBridge()?.nativeRender
}

export function subscribeNativeSharedTexture(
  callback: (frame: NativeSharedTextureFrame) => void | Promise<void>,
): () => void {
  const subscribe = desktopBridge()?.nativeRender?.onSharedTextureFrame
  if (!subscribe) return () => {}
  return subscribe(callback)
}

export type NativeSharedTextureProbeResult = {
  frameId: number
  width: number
  height: number
  stats: NativeRenderFrameStats
  gpuMemory: NativeGpuMemoryBreakdown | null
}

/** Opt-in zero-readback shared-texture probe (macOS Metal IOSurface -> Electron 44 VideoFrame).
 * Default canvas behavior is unaffected unless host opts in via CORE_NATIVE_ADDON=1 and
 * CORE_FRAME_TRANSPORT=shared-texture. */
export async function probeNativeSharedTexture(
  documentJson: string,
  options: NativeRenderFrameOptions,
  onFrame: (frame: NativeSharedTextureFrame) => void | Promise<void>,
): Promise<NativeSharedTextureProbeResult> {
  const bridge = desktopBridge()?.nativeRender
  if (!bridge || !bridge.onSharedTextureFrame) {
    throw new Error('原生共享纹理桥不可用(非桌面环境或当前 Electron 版本不支持 sharedTexture)')
  }
  let received: Promise<void> | undefined
  let resolveReceived: (() => void) | undefined
  received = new Promise<void>((resolve) => {
    resolveReceived = resolve
  })
  const unsubscribe = bridge.onSharedTextureFrame(async (sharedFrame) => {
    try {
      await onFrame(sharedFrame)
    } finally {
      sharedFrame.release()
      resolveReceived?.()
    }
  })
  try {
    const loaded = await bridge.load(documentJson)
    if (!loaded.ok) throw nativeRenderFailure('原生文档加载失败:', loaded)
    const frame = await bridge.frame(options, 0, 'exact', 'shared-texture')
    if (!frame.ok) throw nativeRenderFailure('原生共享纹理帧渲染失败:', frame)
    if (frame.transport !== 'shared-texture') {
      throw new Error('原生渲染桥未返回 shared-texture 传输帧')
    }
    await received
    const stats = await bridge.stats()
    const gpuMemory = stats.ok ? stats.stats.gpu_memory || null : frame.stats.gpu_memory || null
    return {
      frameId: frame.frameId,
      width: frame.width,
      height: frame.height,
      stats: frame.stats,
      gpuMemory,
    }
  } finally {
    unsubscribe()
  }
}

export type NativeRenderProbeResult = {
  width: number
  height: number
  rgba: Uint8Array
  stats: NativeRenderFrameStats
  gpuMemory: NativeGpuMemoryBreakdown | null
}

/** Preserve the bridge's structured admission code. The renderer classifiers
 * match QUEUE_FULL/SUPERSEDED by code or by the bridge's exact phrase, but a
 * caller that wraps a reply must not turn a stale interactive frame into an
 * application failure by dropping the code. */
export function nativeRenderFailure(prefix: string, reply: { error: string; code?: string }): Error {
  const error = new Error(`${prefix}${reply.error}`)
  if (typeof reply.code === 'string' && reply.code) Object.assign(error, { code: reply.code })
  return error
}

/** End-to-end probe: load -> frame -> stats, returning real frame and 4-bucket ledger. */
export async function probeNativeRender(
  documentJson: string,
  options: NativeRenderFrameOptions,
): Promise<NativeRenderProbeResult> {
  const bridge = desktopBridge()?.nativeRender
  if (!bridge) throw new Error('原生渲染桥不可用(非桌面环境或未安装 design-render)')
  const loaded = await bridge.load(documentJson)
  if (!loaded.ok) throw nativeRenderFailure('原生文档加载失败:', loaded)
  const frame = await bridge.frame(options)
  if (!frame.ok) throw nativeRenderFailure('原生帧渲染失败:', frame)
  const rgba = decodeNativeRenderPixels(frame)
  const stats = await bridge.stats()
  const gpuMemory = stats.ok ? stats.stats.gpu_memory || null : frame.stats.gpu_memory || null
  return { width: frame.width, height: frame.height, rgba, stats: frame.stats, gpuMemory }
}

/** Same two-shape document as design-gpu gpu_ledger hardware test so all 4 buckets allocate. */
const PROBE_DOCUMENT = JSON.stringify({
  schemaVersion: 1, id: 'd', name: 'native-probe',
  pages: [{ id: 'p', name: 'p', children: ['a', 'b'], background: '#ffffff' }],
  nodes: {
    a: { id: 'a', kind: 'rectangle', width: 64, height: 48, fills: [{ kind: 'solid', color: '#3777e8' }] },
    b: { id: 'b', kind: 'ellipse', width: 40, height: 40, transform: [1, 0, 0, 1, 12, 4], fills: [{ kind: 'solid', color: '#c070e0', opacity: 0.5 }] },
  },
})
const PROBE_OPTIONS: NativeRenderFrameOptions = {
  pageId: 'p', width: 96, height: 64, view: { x: 0, y: 0, zoom: 1 }, transparent: true,
}

export async function runNativeRenderProbe(): Promise<NativeRenderProbeResult> {
  return probeNativeRender(PROBE_DOCUMENT, PROBE_OPTIONS)
}

/** Explicit opt-in registration for manual dev-console probing. Never runs
 * automatically at module load so the dummy probe document cannot clobber the
 * singleton design-render sidecar or emit unconditional diagnostic logs. */
export function installNativeRenderProbe(): void {
  if (typeof window !== 'undefined' && nativeRenderAvailable()) {
    ;(window as unknown as { __nativeRenderProbe?: typeof runNativeRenderProbe }).__nativeRenderProbe = runNativeRenderProbe
  }
}
