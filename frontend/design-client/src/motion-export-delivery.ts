import { desktopBridge, type VideoEncodeBridge } from './desktop'

export type MotionProductExportKind =
  | 'motion-gif'
  | 'motion-apng'
  | 'motion-svg'
  | 'motion-png-zip'
  | 'motion-mp4'
  | 'motion-webm'
  | 'motion-css'
  | 'motion-lottie'

export function motionProductKindForExport(extension: string, mime: string): MotionProductExportKind | null {
  const ext = extension.trim().toLowerCase()
  const type = mime.trim().toLowerCase()
  if (ext === '.gif' || type === 'image/gif') return 'motion-gif'
  if (ext === '.zip' || type === 'application/zip') return 'motion-png-zip'
  if (ext === '.svg' || type === 'image/svg+xml') return 'motion-svg'
  if (ext === '.png' || ext === '.apng' || type === 'image/apng' || type === 'image/png') return 'motion-apng'
  if (ext === '.mp4' || type === 'video/mp4') return 'motion-mp4'
  if (ext === '.webm' || type === 'video/webm') return 'motion-webm'
  if (ext === '.css' || type === 'text/css') return 'motion-css'
  if (ext === '.json' || type === 'application/json') return 'motion-lottie'
  return null
}

function ipcSafeBytes(bytes: Uint8Array): Uint8Array {
  const exactArrayBuffer = bytes.buffer instanceof ArrayBuffer &&
    bytes.byteOffset === 0 &&
    bytes.byteLength === bytes.buffer.byteLength
  return exactArrayBuffer ? bytes : new Uint8Array(bytes)
}

async function readBlobBytes(blob: Blob): Promise<Uint8Array> {
  if (typeof blob.arrayBuffer === 'function') {
    return new Uint8Array(await blob.arrayBuffer())
  }
  if (typeof Response !== 'undefined') {
    return new Uint8Array(await new Response(blob).arrayBuffer())
  }
  return new Uint8Array(0)
}

/**
 * Save a motion export file.
 * On desktop Electron, routes exclusively through host-owned `exportProductFile`
 * so extension allowlists, byte bounds, container validation, and atomic writes
 * are enforced by the main process and never leave UI buttons stuck disabled.
 * Falls back to Web File System Access / Blob download only outside desktop.
 */
export async function saveMotionExportBlob(
  blob: Blob,
  filename: string,
  mime: string,
  extension: string,
  rawBytes?: Uint8Array,
): Promise<'saved' | 'downloaded' | 'cancelled'> {
  const exportProductFile = desktopBridge()?.exportProductFile
  const productKind = motionProductKindForExport(extension, mime)
  if (exportProductFile && productKind) {
    const bytes = rawBytes ? ipcSafeBytes(rawBytes) : await readBlobBytes(blob)
    const result = await exportProductFile({ kind: productKind, filename, bytes })
    if (result.status === 'ok') return 'saved'
    if (result.status === 'cancelled') return 'cancelled'
    throw new Error(result.message || '动效导出失败')
  }
  type FilePickerWindow = Window & {
    showSaveFilePicker?: (options: {
      suggestedName: string
      types?: Array<{ description: string; accept: Record<string, string[]> }>
    }) => Promise<{
      createWritable: () => Promise<{ write: (data: Blob) => Promise<void>; close: () => Promise<void> }>
    }>
  }
  const win = typeof window !== 'undefined' ? (window as FilePickerWindow) : undefined
  if (win?.showSaveFilePicker) {
    try {
      const handle = await win.showSaveFilePicker({
        suggestedName: filename,
        types: [{ description: filename, accept: { [mime]: [extension] } }],
      })
      const writable = await handle.createWritable()
      await writable.write(blob)
      await writable.close()
      return 'saved'
    } catch (error) {
      if ((error as { name?: string })?.name === 'AbortError') return 'cancelled'
    }
  }
  if (typeof document !== 'undefined' && typeof URL.createObjectURL === 'function') {
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = filename
    document.body.appendChild(link)
    link.click()
    link.remove()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
    return 'downloaded'
  }
  return 'downloaded'
}

/**
 * Probe host FFmpeg availability before rendering animation frames so MP4/WebM
 * export fails immediately when FFmpeg is missing or unrunnable.
 */
export async function probeDesktopVideoEncode(): Promise<
  | { ok: true; bridge: VideoEncodeBridge }
  | { ok: false; message: string }
> {
  const bridge = desktopBridge()?.videoEncode
  if (!bridge) return { ok: false, message: '桌面未提供 FFmpeg 编码' }
  try {
    const status = await bridge.status()
    if (status.status === 'ok' && status.available) return { ok: true, bridge }
    return { ok: false, message: '未检测到可用 FFmpeg，无法导出 MP4 / WebM' }
  } catch {
    return { ok: false, message: '未检测到可用 FFmpeg，无法导出 MP4 / WebM' }
  }
}
