import type { DesktopPickedFile } from './desktop'

/** Turns host-picked import bytes into renderer Files. Host responses carry
 * display names and bytes only; filesystem paths never reach the renderer. */
export function pickedFilesToFiles(
  files: readonly DesktopPickedFile[],
  mimeForName: (name: string) => string | null = () => null,
): File[] {
  return files.map(item => {
    const source = item.bytes instanceof Uint8Array ? item.bytes : new Uint8Array(item.bytes)
    const bytes = new Uint8Array(source.byteLength)
    bytes.set(source)
    const mime = mimeForName(item.displayName)
    return new File([bytes], item.displayName, mime ? { type: mime } : undefined)
  })
}
