// Narrow development-only cache for a host build whose renderer is changing.
// Native inputs include the preparation protocol under design-desktop/src,
// the public fonts and app icon, vendored C/C++ sources and shared shaders.
import { createHash } from 'node:crypto'
import { lstatSync } from 'node:fs'
import path from 'node:path'
import { expectedNativeInstallPaths, hashReadonlyFile } from './release-package-resources.mjs'

const rendererSource = /^frontend\/design-client\/src\/.+\.(?:[cm]?[jt]sx?|css|wgsl|glsl)$/

export function onlyRendererChanged(previous, inputs) {
  if (!previous || typeof previous !== 'object' || Array.isArray(previous)) return false
  const changed = key => !rendererSource.test(key) && previous[key] !== inputs[key]
  return !Object.keys(previous).some(changed) && !Object.keys(inputs).some(changed)
}

// Persist a digest only. No environment values or tool paths belong in the manifest.
export function nativeBuildContext(env = process.env) {
  const relevant = /^(?:CARGO(?:_|$)|RUST|CC(?:_|$)|CXX|CFLAGS|CPPFLAGS|AR(?:_|$)|LDFLAGS|LD_LIBRARY_PATH|SDKROOT|MACOSX_DEPLOYMENT_TARGET|DEVELOPER_DIR|LIB$|INCLUDE$|PATH$|PKG_CONFIG|FREETYPE|TARGET_|HOST_|FUTUREOX_)/i
  const keys = Object.keys(env).filter(key => relevant.test(key) && !/TOKEN|PASSWORD|SECRET/i.test(key)).sort()
  return createHash('sha256').update(JSON.stringify(keys.map(key => [key, env[key]]))).digest('hex')
}

// The backend, renderer and preparer normally share an inode. Read that image
// once per verification, while checking the paths and modes of all three roles.
// Copy fallbacks, distinct files and filesystems without file IDs are hashed
// independently. FFmpeg is separately installed and verified by its own stage.
export function nativeArtifactHashes(output, platform = process.platform) {
  const hashes = {}
  const links = new Map()
  for (const relative of expectedNativeInstallPaths(platform)) {
    if (relative.startsWith('bin/ffmpeg')) continue
    const file = path.join(output, relative)
    const info = lstatSync(file, { bigint: true })
    if (!info.isFile() || !info.size ||
        (platform !== 'win32' && !relative.endsWith('.bin') && !(info.mode & 0o111n))) {
      throw new Error(`Missing or unusable native artifact: ${relative}`)
    }
    const key = info.nlink > 1n && info.ino !== 0n ? `${info.dev}:${info.ino}` : undefined
    const digest = links.get(key) ?? hashReadonlyFile(file).sha256
    if (key) links.set(key, digest)
    hashes[relative] = digest
  }
  return hashes
}
