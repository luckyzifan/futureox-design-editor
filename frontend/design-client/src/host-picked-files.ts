import type { DesktopPickedFile } from './desktop'

/** File/Blob snapshots BufferSource bytes during construction, so an ordinary
 * Uint8Array view can be passed directly without an intermediate copy. Copy
 * only inputs that need normalization: SharedArrayBuffer-backed views (not
 * accepted by browser Blob construction and mutable from another thread) and
 * non-Uint8Array array-like inputs. Caller bytes are never mutated. */
export function bytesForFile(source: Uint8Array): Uint8Array<ArrayBuffer> {
  const bytes = source instanceof Uint8Array ? source : new Uint8Array(source)
  if (bytes.buffer instanceof ArrayBuffer) return bytes as Uint8Array<ArrayBuffer>
  const copy = new Uint8Array(bytes.byteLength)
  copy.set(bytes)
  return copy
}

/** Turns host-picked import bytes into renderer Files. Host responses carry
 * display names and bytes only; filesystem paths never reach the renderer. */
const pickedFileSourceTokens = new WeakMap<File, string>()

export function pickedFilesToFiles(
  files: readonly DesktopPickedFile[],
  mimeForName: (name: string) => string | null = () => null,
): File[] {
  return files.map(item => {
    const mime = mimeForName(item.displayName)
    const file = new File([bytesForFile(item.bytes)], item.displayName, mime ? { type: mime } : undefined)
    if (item.sourceToken) pickedFileSourceTokens.set(file, item.sourceToken)
    return file
  })
}

export function pickedFileSourceToken(file: File | undefined): string | undefined {
  return file ? pickedFileSourceTokens.get(file) : undefined
}
