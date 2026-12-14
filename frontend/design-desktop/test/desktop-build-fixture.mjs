// Build and package preflight tests use only synthetic bytes in an owned
// temporary checkout. No Electron, native sidecar or GPU is run here.
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { BUILD_DIRECTORIES, BUILD_FILES, buildInputs, hostBundleHashes } from '../scripts/build-inputs.mjs'

export async function writeDesktopFixture(core) {
  const desktop = path.join(core, 'frontend/design-desktop')
  for (const directory of BUILD_DIRECTORIES) await mkdir(path.join(core, directory), { recursive: true })
  for (const name of BUILD_FILES) {
    const file = path.join(core, name)
    await mkdir(path.dirname(file), { recursive: true })
    // Staging tests also copy the actual package scripts and metadata.
    await writeFile(file, 'source', { flag: 'wx' }).catch(error => {
      if (error.code !== 'EEXIST') throw error
    })
  }
  await mkdir(path.join(desktop, 'third-party-notices/cargo'), { recursive: true })
  const suffix = process.platform === 'win32' ? '.exe' : ''
  const files = [
    'main.mjs', 'preload.cjs',
    'renderer/index.html', 'renderer/prototype.html', 'renderer/assistant.html', 'renderer/kernel/design_kernel_bg.wasm',
    'renderer/fonts/NotoSansSC.ttf', 'fonts/NotoSansSC.ttf', 'fonts/OFL.txt', 'fonts/source.json',
    'sidecar/futureox-design-desktop-backend' + suffix, 'bin/design-prepare' + suffix,
    'bin/design-render' + suffix, 'bin/futureox-design-agent' + suffix,
    'bin/design-display-probe' + suffix,
    'futureox-noise-luts.v1.bin',
  ]
  const output = path.join(desktop, 'dist')
  for (const file of files) {
    await mkdir(path.dirname(path.join(output, file)), { recursive: true })
    await writeFile(path.join(output, file), 'generated fixture', { flag: 'wx' })
  }
  const manifest = { format: 1, builtAt: new Date().toISOString(), platform: process.platform,
    arch: process.arch, profile: 'debug', nativeFeatures: [], sources: await buildInputs(core),
    hostBundles: await hostBundleHashes(output) }
  await writeFile(path.join(output, 'build-manifest.json'), JSON.stringify(manifest))
  return { desktop, output, files, manifest }
}
