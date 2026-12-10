// Generate (and, when NSIS is available, compile) the Windows installer for a
// packaged desktop tree. The generated script is deterministic input: install
// location, uninstall registration, file associations, and the AppUserModelID
// registration all come from constants in this module plus the packaged
// package.json. Compilation is fail-closed: without makensis the only accepted
// outcome is an explicitly reported script-only artifact.
import { createHash } from 'node:crypto'
import { createReadStream, existsSync, readdirSync, statSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { readAsarJson } from './release-deb-install.mjs'
import { peFileArchitecture } from './install-sidecar.mjs'

export const AUMID = 'com.futureox.design'
export const UNINSTALL_KEY = 'Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\FutureoxDesign'
export const CAPABILITIES_KEY = 'Software\\Futureox\\Design\\Capabilities'
export const INSTALL_SUBDIRECTORY = 'Futureox Design'
export const PUBLISHER = 'Cookieboty and contributors'
export const PRODUCT_NAME = 'Futureox Design'
export const OPEN_FILTERS = ['fd', 'fig', 'sketch']
// The architectures whose packaged tree this installer may contain. x64 is the
// default and the only one verified on hardware; arm64 is a build-chain target.
export const INSTALLER_ARCHES = ['x64', 'arm64']

const PROGID = {
  fd: 'FutureoxDesign.Document',
  fig: 'FutureoxDesign.FigmaDocument',
  sketch: 'FutureoxDesign.SketchDocument',
}

function q(value) {
  // NSIS string literals escape quotes as $\" and backslashes with $\.
  return `"${String(value).replaceAll('$', '$$').replaceAll('"', '$\\"')}"`
}

export function treeSizeBytes(directory) {
  let total = 0
  const stack = [directory]
  while (stack.length > 0) {
    const current = stack.pop()
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name)
      if (entry.isDirectory()) stack.push(full)
      else if (entry.isFile()) total += statSync(full).size
    }
  }
  return total
}

/**
 * The NSIS source for one packaged tree. Pure: same inputs, same bytes.
 * `arch` names the architecture of the packaged tree, not the NSIS stub, which
 * is 32-bit for every makensis build; it only selects the output file name.
 */
export function installerScript({ packageDir, version, installBytes, executable = 'futureox-design.exe', arch = 'x64' }) {
  if (!/^[0-9]+\.[0-9]+\.[0-9]+(?:[-+][0-9A-Za-z.-]+)?$/.test(version)) throw new Error('A numeric installer version is required')
  if (!INSTALLER_ARCHES.includes(arch)) throw new Error(`Unsupported installer architecture: ${arch}`)
  const estimatedKb = Math.max(1, Math.ceil(installBytes / 1024))
  const packagePath = path.win32.isAbsolute(packageDir) ? path.win32 : path
  const associations = OPEN_FILTERS.map(ext => [
    `  WriteRegStr HKCU "Software\\Classes\\${PROGID[ext]}" "" ${q(`${PRODUCT_NAME} ${ext.toUpperCase()} document`)}`,
    `  WriteRegStr HKCU "Software\\Classes\\${PROGID[ext]}\\DefaultIcon" "" "$INSTDIR\\${executable},0"`,
    `  WriteRegStr HKCU "Software\\Classes\\${PROGID[ext]}\\shell\\open\\command" "" '"$INSTDIR\\${executable}" "%1"'`,
    `  WriteRegStr HKCU "Software\\Classes\\${PROGID[ext]}\\shell\\open" "FriendlyAppName" ${q(PRODUCT_NAME)}`,
    `  WriteRegStr HKCU "Software\\Classes\\.${ext}\\OpenWithProgids" "${PROGID[ext]}" ""`,
    `  WriteRegStr HKCU "${CAPABILITIES_KEY}\\FileAssociations" ".${ext}" "${PROGID[ext]}"`,
  ].join('\n')).join('\n')
  const unassociation = OPEN_FILTERS.map(ext => [
    `  DeleteRegKey HKCU "Software\\Classes\\${PROGID[ext]}"`,
    `  DeleteRegValue HKCU "Software\\Classes\\.${ext}\\OpenWithProgids" "${PROGID[ext]}"`,
  ].join('\n')).join('\n')
  return `; Futureox Design installer. Generated from the packaged tree; do not edit.
Unicode true
!include "MUI2.nsh"
!include "FileFunc.nsh"

!define PRODUCT_NAME ${q(PRODUCT_NAME)}
!define PRODUCT_VERSION ${q(version)}
!define PRODUCT_PUBLISHER ${q(PUBLISHER)}
!define AUMID ${q(AUMID)}
!define EXECUTABLE ${q(executable)}
!define PRODUCT_ARCH ${q(arch)}

Name "\${PRODUCT_NAME} \${PRODUCT_VERSION}"
OutFile "futureox-design-setup-\${PRODUCT_VERSION}-\${PRODUCT_ARCH}.exe"
RequestExecutionLevel user
InstallDir "$LOCALAPPDATA\\Programs\\${INSTALL_SUBDIRECTORY}"
InstallDirRegKey HKCU "Software\\Futureox\\Design" "InstallLocation"
SetCompressor /SOLID lzma
ShowInstDetails show
ShowUninstDetails show

!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"

Section "Futureox Design" SecMain
  SetOutPath "$INSTDIR"
  File /r ${q(packagePath.join(packageDir, '*'))}
  WriteUninstaller "$INSTDIR\\Uninstall.exe"

  ; Per-user install location and uninstall registration.
  WriteRegStr HKCU "Software\\Futureox\\Design" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "DisplayName" "\${PRODUCT_NAME}"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "DisplayVersion" "\${PRODUCT_VERSION}"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "Publisher" "\${PRODUCT_PUBLISHER}"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "DisplayIcon" "$INSTDIR\\\${EXECUTABLE},0"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "UninstallString" '"$INSTDIR\\Uninstall.exe"'
  WriteRegStr HKCU "${UNINSTALL_KEY}" "QuietUninstallString" '"$INSTDIR\\Uninstall.exe" /S'
  WriteRegDWORD HKCU "${UNINSTALL_KEY}" "EstimatedSize" ${estimatedKb}
  WriteRegDWORD HKCU "${UNINSTALL_KEY}" "NoModify" 1
  WriteRegDWORD HKCU "${UNINSTALL_KEY}" "NoRepair" 1

  ; AppUserModelID registration used for taskbar grouping and notifications.
  WriteRegStr HKCU "Software\\Classes\\AppUserModelId\\\${AUMID}" "DisplayName" "\${PRODUCT_NAME}"
  WriteRegStr HKCU "${CAPABILITIES_KEY}" "ApplicationName" "\${PRODUCT_NAME}"
  WriteRegStr HKCU "${CAPABILITIES_KEY}" "ApplicationDescription" "Local-first design editor"
  WriteRegStr HKCU "${CAPABILITIES_KEY}" "ApplicationIcon" "$INSTDIR\\\${EXECUTABLE},0"
  WriteRegStr HKCU "Software\\RegisteredApplications" "\${PRODUCT_NAME}" "${CAPABILITIES_KEY}"

  ; Document associations advertise support without stealing an existing default.
${associations}

  CreateDirectory "$SMPROGRAMS\\\${PRODUCT_NAME}"
  CreateShortCut "$SMPROGRAMS\\\${PRODUCT_NAME}\\\${PRODUCT_NAME}.lnk" "$INSTDIR\\\${EXECUTABLE}"
  CreateShortCut "$DESKTOP\\\${PRODUCT_NAME}.lnk" "$INSTDIR\\\${EXECUTABLE}"
SectionEnd

Section "Uninstall"
  Delete "$SMPROGRAMS\\\${PRODUCT_NAME}\\\${PRODUCT_NAME}.lnk"
  RMDir "$SMPROGRAMS\\\${PRODUCT_NAME}"
  Delete "$DESKTOP\\\${PRODUCT_NAME}.lnk"
  RMDir /r "$INSTDIR"
  DeleteRegKey HKCU "${UNINSTALL_KEY}"
  DeleteRegKey HKCU "${CAPABILITIES_KEY}"
  DeleteRegKey HKCU "Software\\Futureox\\Design"
  DeleteRegKey HKCU "Software\\Classes\\AppUserModelId\\\${AUMID}"
  DeleteRegValue HKCU "Software\\RegisteredApplications" "\${PRODUCT_NAME}"
${unassociation}
SectionEnd
`
}

export function findMakensis({ env = process.env, platform = process.platform } = {}) {
  if (platform !== 'win32') throw new Error('Installer compilation requires Windows')
  const explicit = env.MAKENSIS?.trim() ?? ''
  if (explicit) {
    if (!path.isAbsolute(explicit) || !existsSync(explicit)) throw new Error('MAKENSIS must name an existing absolute makensis executable')
    return explicit
  }
  for (const base of [env.ProgramFiles, env['ProgramFiles(x86)'], 'C:\\Program Files', 'C:\\Program Files (x86)'].filter(Boolean)) {
    const candidate = path.join(base, 'NSIS', 'makensis.exe')
    if (existsSync(candidate)) return candidate
  }
  return null
}

function sha256File(file) {
  const hash = createHash('sha256')
  return new Promise((resolve, reject) => {
    const stream = createReadStream(file)
    stream.on('error', reject)
    stream.on('data', chunk => hash.update(chunk))
    stream.on('end', () => resolve(hash.digest('hex')))
  })
}

/**
 * Write installer.nsi (and compile it when makensis is available).
 * `scriptOnly` is the explicit escape hatch for hosts without NSIS; it never
 * pretends an installer executable exists.
 */
export async function buildWindowsInstaller({
  packageDir,
  outDir,
  makensis,
  arch = 'x64',
  env = process.env,
  platform = process.platform,
  scriptOnly = false,
  run = (command, args, opts) => spawnSync(command, args, opts),
}) {
  if (!INSTALLER_ARCHES.includes(arch)) throw new Error(`Unsupported installer architecture: ${arch}`)
  if (!packageDir || !existsSync(packageDir) || !statSync(packageDir).isDirectory()) throw new Error('A packaged Windows directory is required')
  const archive = path.join(packageDir, 'resources', 'app.asar')
  if (!existsSync(archive)) throw new Error('The package has no resources/app.asar')
  const pkg = readAsarJson(archive, 'package.json')
  const version = String(pkg.version ?? '')
  const executable = 'futureox-design.exe'
  if (!existsSync(path.join(packageDir, executable))) throw new Error(`Missing packaged executable ${executable}`)
  // The architecture is a property of the packaged payload, not a filename
  // label: an arm64-named installer must not wrap an x64 tree.
  for (const relative of [executable, path.join('resources', 'sidecar', 'futureox-design-desktop-backend.exe')]) {
    const file = path.join(packageDir, relative)
    if (!existsSync(file)) throw new Error(`Missing packaged ${relative}`)
    const actual = await peFileArchitecture(file)
    if (actual !== arch) {
      const found = actual ?? 'a non-PE file'
      throw new Error(`Packaged ${relative} is ${found}, but the ${arch} installer requires ${arch} payloads`)
    }
  }
  const installBytes = treeSizeBytes(packageDir)
  const script = installerScript({ packageDir: path.resolve(packageDir), version, installBytes, executable, arch })
  await mkdir(outDir, { recursive: true })
  const scriptPath = path.join(outDir, 'installer.nsi')
  await writeFile(scriptPath, script)
  const installerName = `futureox-design-setup-${version}-${arch}.exe`

  const report = {
    schema: 1,
    product: PRODUCT_NAME,
    version,
    arch,
    aumid: AUMID,
    uninstallKey: UNINSTALL_KEY,
    fileAssociations: OPEN_FILTERS,
    estimatedSizeKb: Math.max(1, Math.ceil(installBytes / 1024)),
    script: 'installer.nsi',
    status: 'script_only',
  }
  const tool = scriptOnly ? null : (makensis === undefined ? findMakensis({ env, platform }) : makensis)
  if (!tool) {
    if (!scriptOnly) throw new Error('makensis is unavailable; pass --script-only to record an uncompiled installer script')
    await writeFile(path.join(outDir, 'installer-report.json'), `${JSON.stringify(report, null, 2)}\n`)
    return { ...report, scriptPath, installerPath: null }
  }
  const result = run(tool, ['/V2', scriptPath], { cwd: outDir, encoding: 'utf8', windowsHide: true, timeout: 600000 })
  if (result.error) throw new Error(`Unable to run makensis: ${result.error.message}`)
  if (result.status !== 0) throw new Error(`makensis failed (exit ${result.status ?? result.signal}): ${(result.stderr || result.stdout || '').slice(-320)}`)
  const installerPath = path.join(outDir, installerName)
  if (!existsSync(installerPath)) throw new Error(`makensis reported success but wrote no ${installerName}`)
  const compiled = { ...report, status: 'compiled', installer: installerName, installerSha256: await sha256File(installerPath) }
  // The retained report keeps the artifact name and digest; the absolute path is
  // returned to the caller only, so a runner path never enters the record.
  await writeFile(path.join(outDir, 'installer-report.json'), `${JSON.stringify(compiled, null, 2)}\n`)
  return { ...compiled, scriptPath, installerPath }
}

export function parseInstallerArgs(argv) {
  const options = {}
  for (const arg of argv) {
    const match = /^--([a-z-]+)(?:=(.*))?$/.exec(arg)
    if (match) options[match[1]] = match[2] ?? true
  }
  return options
}

const invoked = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (invoked) {
  const args = parseInstallerArgs(process.argv.slice(2))
  try {
    const result = await buildWindowsInstaller({
      packageDir: args['package-dir'],
      outDir: args['out-dir'],
      arch: args.arch ?? 'x64',
      scriptOnly: args['script-only'] === true,
      ...(args.makensis ? { makensis: args.makensis } : {}),
    })
    console.log(JSON.stringify({
      status: result.status,
      arch: result.arch,
      installer: result.installer ?? null,
      installerPath: result.installerPath,
      script: result.scriptPath,
    }, null, 2))
  } catch (error) {
    console.error(`ERROR: ${error.message}`)
    process.exitCode = 1
  }
}