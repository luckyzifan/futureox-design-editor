import { readKernelAsset } from '../initialization'

type WindowsCompositor = { sourceSha256: string; shaders: Record<string, string> }
let packagedShaders: Promise<WindowsCompositor | undefined> | undefined

export async function windowsCompositorShaders(source: string) {
  packagedShaders ??= readKernelAsset('/kernel/windows-compositor.json', 8 * 1024 * 1024, AbortSignal.timeout(8000))
    .then(bytes => JSON.parse(new TextDecoder().decode(bytes)) as WindowsCompositor)
    .catch(() => undefined)
  const [bundle, hash] = await Promise.all([
    packagedShaders,
    crypto.subtle.digest('SHA-256', new TextEncoder().encode(source)),
  ])
  const sha256 = Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('')
  return bundle?.sourceSha256 === sha256 ? bundle.shaders : undefined
}
