import { readKernelAsset } from '../initialization'

export const ANALYTIC_AREA_SHADER = 'area:analytic'
type WindowsCompositor = { sourceSha256: string; areaSourceSha256?: string; shaders: Record<string, string> }
let packagedShaders: Promise<WindowsCompositor | undefined> | undefined

async function sha256(source: string) {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(source))
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('')
}

export async function windowsCompositorShaders(source: string, areaSource: string) {
  packagedShaders ??= readKernelAsset('/kernel/windows-compositor.json', 8 * 1024 * 1024, AbortSignal.timeout(8000))
    .then(bytes => JSON.parse(new TextDecoder().decode(bytes)) as WindowsCompositor)
    .catch(() => undefined)
  const [bundle, hash, areaHash] = await Promise.all([
    packagedShaders,
    sha256(source),
    sha256(areaSource.replaceAll('\r\n', '\n')),
  ])
  if (bundle?.sourceSha256 !== hash || !bundle.shaders) return
  if (bundle.areaSourceSha256 === areaHash || !bundle.shaders[ANALYTIC_AREA_SHADER]) return bundle.shaders
  const shaders = { ...bundle.shaders }
  delete shaders[ANALYTIC_AREA_SHADER]
  return shaders
}
