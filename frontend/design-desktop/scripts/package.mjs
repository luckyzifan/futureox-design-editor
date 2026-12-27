import { PROJECT_NOTICES } from '../../../scripts/lib/project-license.mjs'
import { desktopProductName, PRODUCT_ID } from '../src/app-identity.mjs'
import { assertCurrentDesktopBuild, BUNDLED_HOST_ENTRIES, desktopPackagingArch } from './build-inputs.mjs'
import { installSidecarLink } from './install-sidecar.mjs'
import { stageMcp } from './mcp-bundle.mjs'
import { packager } from '@electron/packager'
import { cp, link, mkdir, readdir, rm, readFile, writeFile, copyFile } from 'node:fs/promises'
import { constants, createReadStream, existsSync, readdirSync, statSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { assertCleanRendererStaging, packageRendererFilter, packageSourceFilter, rendererAsarOptions } from './package-source.mjs'
import { stageOfflineFontPack } from '../src/offline-font-pack.mjs'
import { hashReadonlyFile, stageElectronNotices, writeUnsignedResourceList } from './release-package-resources.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const require = createRequire(import.meta.url)
const exact = process.argv.includes('--exact')
const preview = process.argv.includes('--preview')
const buildTag = process.argv.find(value => value.startsWith('--build-tag='))?.slice('--build-tag='.length)
if (buildTag !== undefined && !/^[a-z0-9][a-z0-9-]{0,63}$/.test(buildTag)) throw new Error('Invalid build tag')
const local = process.argv.includes('--local')
if ([exact, preview, local].filter(Boolean).length > 1) throw new Error('Select only one package variant')
const product = desktopProductName()
const packageName = exact ? `${product} Exact` : preview ? `${product} Preview` : product
// Fail before touching the staging directory or prior package.
const build = await assertCurrentDesktopBuild(root)
// Package the target recorded by the verified build manifest rather than the
// host that happens to run the packager. macOS universal builds carry lipo
// merged Rust sidecars from build-universal.mjs and let @electron/packager
// stitch the x64 and arm64 Electron slices.
const targetPlatform = build.platform
const targetArch = build.arch
const electronArch = desktopPackagingArch(targetArch)
if (targetArch === 'universal' && process.env.ELECTRON_ZIP_DIR) {
  throw new Error('ELECTRON_ZIP_DIR cannot supply both macOS Electron slices for arch=universal; use the Electron cache')
}
const bundleIdBase = targetPlatform === 'win32' ? PRODUCT_ID : 'com.futureox.desgin'
const bundleId = local ? bundleIdBase + '.local' : exact ? bundleIdBase + '.exact' : preview ? bundleIdBase + '.preview' : bundleIdBase
if (targetPlatform === 'win32' && build.crt !== undefined && build.crt !== 'static-msvc') {
  throw new Error(`Windows desktop packaging requires static MSVC CRT (found crt=${String(build.crt)})`)
}
if (!existsSync(path.join(root, 'third-party-notices/cargo')))
  throw new Error('Missing cargo third-party-notices directory for desktop packaging')
const staging = path.join(root, 'dist/package-app')
await rm(staging, { recursive: true, force: true })
await mkdir(staging, { recursive: true })
await cp(path.join(root, 'assets'), path.join(staging, 'assets'), { recursive: true })
await cp(path.join(root, 'src'), path.join(staging, 'src'), { recursive: true, filter: packageSourceFilter(path.join(root, 'src')) })
// Replace the raw entry copies with the bundled single-file startup artifacts
// from the verified build. Worker entries, auxiliary preloads and runtime-read
// data files keep their raw src layout beside the bundle, so every
// import.meta.url-relative reference resolves exactly as in development.
for (const name of BUNDLED_HOST_ENTRIES) {
  const staged = path.join(staging, 'src', name)
  await copyFile(path.join(root, 'dist', name), staged)
  if (hashReadonlyFile(staged).sha256 !== build.hostBundles[name]) throw new Error(`Staged host bundle hash mismatch: ${name}`)
}
if (existsSync(path.join(root, 'dist/renderer/fidelity'))) throw new Error('Reference fixtures found in renderer output; rebuild before packaging')
for (const name of ['figma-blur-verify.html', 'canvas-chrome-verify.html', 'sdf-shadow-verify.html']) {
  if (existsSync(path.join(root, 'dist/renderer', name))) throw new Error(`Verification page ${name} found in renderer output; rebuild before packaging`)
}
const slimFontPack = process.env.FUTUREOX_SLIM_FONT_PACK === '1'
const rendererFilter = packageRendererFilter(path.join(root, 'dist/renderer'), {
  externalizeNotoSansSc: true,
  externalizeExtensionFonts: slimFontPack,
})
// Stage the large renderer tree with CoW clones where supported (falling back
// to ordinary copies) instead of fs.cp's per-file byte copies.
async function stageTree(source, destination) {
  await mkdir(destination, { recursive: true })
  for (const entry of await readdir(source, { withFileTypes: true })) {
    const from = path.join(source, entry.name)
    const to = path.join(destination, entry.name)
    if (!rendererFilter(from)) continue
    if (entry.isDirectory()) await stageTree(from, to)
    else if (entry.isFile()) {
      try { await copyFile(from, to, constants.COPYFILE_FICLONE) }
      catch { await cp(from, to, { recursive: true, dereference: false }) }
    } else {
      await cp(from, to, { recursive: true, dereference: false })
    }
  }
}
await stageTree(path.join(root, 'dist/renderer'), path.join(staging, 'renderer'))
if (slimFontPack) {
  await stageOfflineFontPack({
    publicFontsDir: path.join(root, '../design-client/public/fonts'),
    outputDir: path.join(root, 'dist/offline-font-pack'),
  })
}
assertCleanRendererStaging(staging)
const metadata = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'))
const electronArchive = `electron-v${metadata.devDependencies.electron}-${targetPlatform}-${electronArch}.zip`
async function readExpectedElectronSha(strict) {
  try {
    const checksums = JSON.parse(await readFile(path.join(path.dirname(require.resolve('electron')), 'checksums.json'), 'utf8'))
    return checksums[electronArchive]
  } catch (error) {
    if (strict) throw error
    return undefined
  }
}
async function fileSha256(targetPath) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(targetPath)) hash.update(chunk)
  return hash.digest('hex')
}
let electronZipDir = process.env.ELECTRON_ZIP_DIR
if (electronZipDir) {
  const expectedElectronSha = await readExpectedElectronSha(true)
  if (typeof expectedElectronSha !== 'string') throw new Error(`Electron checksum is unavailable for ${electronArchive}`)
  if ((await fileSha256(path.join(electronZipDir, electronArchive))) !== expectedElectronSha) {
    throw new Error(`Electron ZIP checksum mismatch: ${electronArchive}`)
  }
} else {
  const expectedElectronSha = await readExpectedElectronSha(false)
  if (typeof expectedElectronSha === 'string') {
    const cacheRoots = [
      process.env.ELECTRON_CACHE,
      process.env.electron_config_cache,
      path.join(process.env.HOME ?? '', '.cache/electron'),
      path.join(process.env.HOME ?? '', 'Library/Caches/electron'),
      path.join(process.env.LOCALAPPDATA ?? '', 'electron/Cache'),
    ].filter(Boolean)
    for (const cacheRoot of cacheRoots) {
      if (!existsSync(cacheRoot)) continue
      const queue = [{ dir: cacheRoot, depth: 0 }]
      while (queue.length && !electronZipDir) {
        const { dir, depth } = queue.pop()
        let entries = []
        try { entries = readdirSync(dir, { withFileTypes: true }) } catch { continue }
        for (const entry of entries) {
          const full = path.join(dir, entry.name)
          if (entry.isFile() && entry.name === electronArchive && statSync(full).size > 0) {
            if ((await fileSha256(full)) === expectedElectronSha) {
              electronZipDir = dir
              break
            }
          } else if (entry.isDirectory() && depth < 2) {
            queue.push({ dir: full, depth: depth + 1 })
          }
        }
      }
      if (electronZipDir) break
    }
  }
}
await writeFile(
  path.join(staging, 'package.json'),
  JSON.stringify(
    {
      name: product,
      productName: packageName,
      version: metadata.version,
      license: metadata.license,
      description: metadata.description,
      main: 'src/bootstrap.mjs',
      type: 'module',
      private: true,
    },
    null,
    2,
  ),
)
// Package for the target recorded above; the bundled Rust executable must match
// that target, and macOS universal binaries must carry both architectures.
// Code signing, notarization and installers are separate release work on each target OS.
const mcp = path.join(root, 'dist/design-mcp')
await stageMcp(path.resolve(root, '../..'), mcp)
// The list rides inside app.asar. formalRelease stays false: this packager
// does not sign, notarize, or launch an installer.
const resourceList = writeUnsignedResourceList({ staging, desktop: root, platform: targetPlatform, arch: targetArch })
if (resourceList.formalRelease !== false || resourceList.signature !== 'not_run') {
  throw new Error('Unsigned packager cannot write a formal release resource list')
}
// Stage the complete project grant, version selection and inherited notice.
const projectLicense = path.join(root, 'dist/project-license')
await rm(projectLicense, { recursive: true, force: true })
for (const name of PROJECT_NOTICES) {
  const source = path.resolve(root, '../..', name)
  const staged = path.join(projectLicense, name)
  await mkdir(path.dirname(staged), { recursive: true })
  await cp(source, staged)
  if (hashReadonlyFile(staged).sha256 !== hashReadonlyFile(source).sha256)
    throw new Error(`Staged project ${name} does not match repository ${name}`)
}
const multiCallPackaged = Array.isArray(build.nativeFeatures) &&
  build.nativeFeatures.includes('futureox-design-desktop-backend/multi-call')
const exeSuffix = targetPlatform === 'win32' ? '.exe' : ''
const packagedAliases = new Set([`design-render${exeSuffix}`, `design-prepare${exeSuffix}`])
// Multi-call aliases point at the 57 MiB primary sidecar. Packager recursively
// copies extraResources without preserving hardlinks, so exclude the two alias
// names from that copy and let installSidecarLink recreate them (hardlinked)
// after packaging instead of copying ~114 MiB twice.
let packagedBin = path.join(root, 'dist/bin')
let binStagingParent
const outputs = await (async () => {
  try {
    if (multiCallPackaged) {
      binStagingParent = path.join(root, 'dist/package-bin-staging')
      packagedBin = path.join(binStagingParent, 'bin')
      await rm(binStagingParent, { recursive: true, force: true })
      await mkdir(packagedBin, { recursive: true })
      for (const entry of await readdir(path.join(root, 'dist/bin'), { withFileTypes: true })) {
        if (!entry.isFile() || packagedAliases.has(entry.name)) continue
        const source = path.join(root, 'dist/bin', entry.name)
        const destination = path.join(packagedBin, entry.name)
        try { await link(source, destination) }
        catch { await copyFile(source, destination) }
      }
    }
    return await packager({
      dir: staging,
      name: packageName,
      appBundleId: bundleId,
      icon: path.join(root, 'assets/branding', `futureox-desgin.${targetPlatform === 'darwin' ? 'icns' : targetPlatform === 'win32' ? 'ico' : 'png'}`),
      extendInfo: {
        CFBundleDisplayName: 'Futureox Design',
        CFBundleName: 'Futureox Design',
        NSHighResolutionCapable: true,
        CFBundleDocumentTypes: [{ CFBundleTypeName: 'Futureox Design Document', CFBundleTypeRole: 'Editor',
          LSHandlerRank: 'Alternate', LSItemContentTypes: ['com.futureox.desgin.document'], CFBundleTypeExtensions: ['fd'] }],
        CFBundleURLTypes: [{ CFBundleURLName: 'com.futureox.desgin.link', CFBundleURLSchemes: ['futureox-design'] }],
        UTExportedTypeDeclarations: [{ UTTypeIdentifier: 'com.futureox.desgin.document', UTTypeDescription: 'Futureox Design Document',
          UTTypeConformsTo: ['public.data', 'public.content'], UTTypeTagSpecification: { 'public.filename-extension': ['fd'], 'public.mime-type': ['application/vnd.futureox-desgin'] } }],
      },
      executableName: product,
      platform: targetPlatform,
      ...(targetPlatform === 'win32' ? { win32metadata: { CompanyName: 'Futureox' } } : {}),
      arch: electronArch,
      electronVersion: metadata.devDependencies.electron,
      download: { cacheRoot: process.env.ELECTRON_CACHE || process.env.electron_config_cache },
      electronZipDir,
      afterExtract: [({ buildPath, platform, electronVersion }) => {
        stageElectronNotices(buildPath, platform, electronVersion ?? metadata.devDependencies.electron)
      }],
      appVersion: metadata.version,
      out: path.join(root, 'release', ...(local ? ['local'] : exact ? ['exact'] : preview ? ['preview'] : []), ...(buildTag ? [buildTag] : [])),
      overwrite: true,
      asar: rendererAsarOptions(staging),
      prune: false,
      extraResource: [mcp, path.join(root, 'dist/sidecar'), packagedBin, path.join(root, 'dist/fonts'), path.join(root, 'dist/futureox-noise-luts.v1.bin'), path.join(root, 'third-party-notices'), projectLicense],
    })
  } finally {
    if (binStagingParent) await rm(binStagingParent, { recursive: true, force: true }).catch(() => {})
  }
})()
for (const output of outputs) {
  if (multiCallPackaged) {
    const resourcesDir = targetPlatform === 'darwin'
      ? path.join(output, `${packageName}.app`, 'Contents', 'Resources')
      : path.join(output, 'resources')
    const packagedPrimary = path.join(resourcesDir, 'sidecar', `futureox-design-desktop-backend${exeSuffix}`)
    for (const alias of [`design-render${exeSuffix}`, `design-prepare${exeSuffix}`]) {
      await installSidecarLink(packagedPrimary, path.join(resourcesDir, 'bin', alias), {
        expectedArch: targetArch,
        expectedPlatform: targetPlatform,
      })
    }
  }
  console.log(`Unsigned native development bundle: ${output}`)
}
