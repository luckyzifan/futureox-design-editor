import { copyFile, chmod, link, open, rename as renameFile, rm } from 'node:fs/promises'
import { constants } from 'node:fs'
import { randomUUID } from 'node:crypto'
import path from 'node:path'

// Machine types of the native executable formats this product ships.
export const PE_MACHINES = { 0x8664: 'x64', 0xaa64: 'arm64', 0x14c: 'x86' }
export const ELF_MACHINES = { 62: 'x64', 183: 'arm64', 3: 'x86' }
export const MACHO_CPUS = { 0x01000007: 'x64', 0x0100000c: 'arm64', 0x00000007: 'x86' }
const TARGET_FORMATS = { win32: 'pe', linux: 'elf', darwin: 'macho' }
const FORMAT_LABELS = { pe: 'PE', elf: 'ELF', macho: 'Mach-O' }
const MACHO_THIN_LITTLE = new Set(['cffaedfe', 'cefaedfe'])
const MACHO_THIN_BIG = new Set(['feedfacf', 'feedface'])
const MACHO_FAT_BIG = new Set(['cafebabe', 'cafebabf'])
const MACHO_FAT_LITTLE = new Set(['bebafeca', 'bfbafeca'])
const MACHO_FAT64 = new Set(['cafebabf', 'bfbafeca'])

// A native header lives in the first sectors of the image; e_lfanew is 0x80 or
// 0xF8 for every toolchain we build with, so one bounded read covers all formats.
const NATIVE_HEADER_BYTES = 4096
const PE_HEADER_BYTES = NATIVE_HEADER_BYTES

/**
 * The architecture recorded in a PE/COFF header, or null when the bytes are not
 * a PE image at all (a shell or JavaScript sidecar has no header to check).
 * A file that starts with "MZ" but is not a complete PE fails closed.
 */
export function peMachineArchitecture(header) {
  if (header.length < 64 || header.readUInt16LE(0) !== 0x5a4d) return null
  const offset = header.readUInt32LE(60)
  if (offset < 64 || offset + 6 > header.length) throw new Error('Truncated or unsupported PE header')
  if (header.readUInt32LE(offset) !== 0x4550) throw new Error('Missing PE signature')
  const machine = header.readUInt16LE(offset + 4)
  const arch = PE_MACHINES[machine]
  if (!arch) throw new Error(`Unsupported PE machine 0x${machine.toString(16)}`)
  return arch
}

export function executableFormat(header) {
  if (header.length >= 4 && header.subarray(0, 4).toString('hex') === '7f454c46') return 'elf'
  if (header.length >= 2 && header.subarray(0, 2).toString('ascii') === 'MZ') return 'pe'
  if (header.length >= 4) {
    const magic = header.subarray(0, 4).toString('hex')
    if (MACHO_THIN_LITTLE.has(magic) || MACHO_THIN_BIG.has(magic) ||
        MACHO_FAT_BIG.has(magic) || MACHO_FAT_LITTLE.has(magic)) return 'macho'
  }
  return null
}

export function elfArchitectures(header) {
  if (header.length < 20 || header.subarray(0, 4).toString('hex') !== '7f454c46') {
    throw new Error('Truncated or invalid ELF header')
  }
  const elfClass = header[4]
  const byteOrder = header[5]
  if (elfClass !== 1 && elfClass !== 2) throw new Error(`Unsupported ELF class ${elfClass}`)
  if (byteOrder !== 1) throw new Error('Unsupported ELF byte order')
  const machine = header.readUInt16LE(18)
  const arch = ELF_MACHINES[machine]
  if (!arch) throw new Error(`Unsupported ELF machine ${machine}`)
  if ((arch === 'x86') !== (elfClass === 1)) throw new Error('ELF class does not match machine architecture')
  return [arch]
}

export function machoArchitectures(header) {
  if (header.length < 8) throw new Error('Truncated Mach-O header')
  const magic = header.subarray(0, 4).toString('hex')
  if (MACHO_THIN_LITTLE.has(magic) || MACHO_THIN_BIG.has(magic)) {
    const cpu = MACHO_THIN_LITTLE.has(magic) ? header.readUInt32LE(4) : header.readUInt32BE(4)
    const arch = MACHO_CPUS[cpu]
    if (!arch) throw new Error(`Unsupported Mach-O CPU type 0x${cpu.toString(16)}`)
    return [arch]
  }
  const little = MACHO_FAT_LITTLE.has(magic)
  if (!little && !MACHO_FAT_BIG.has(magic)) throw new Error('Invalid Mach-O header magic')
  const count = little ? header.readUInt32LE(4) : header.readUInt32BE(4)
  if (count < 1 || count > 64) throw new Error(`Invalid Mach-O universal entry count ${count}`)
  const entrySize = MACHO_FAT64.has(magic) ? 32 : 20
  if (header.length < 8 + count * entrySize) throw new Error('Truncated Mach-O universal header')
  const architectures = []
  for (let index = 0; index < count; index += 1) {
    const offset = 8 + index * entrySize
    const cpu = little ? header.readUInt32LE(offset) : header.readUInt32BE(offset)
    const arch = MACHO_CPUS[cpu]
    if (!arch) throw new Error(`Unsupported Mach-O CPU type 0x${cpu.toString(16)}`)
    if (!architectures.includes(arch)) architectures.push(arch)
  }
  return architectures
}

export function binaryArchitectures(header) {
  const format = executableFormat(header)
  if (format === 'pe') {
    const arch = peMachineArchitecture(header)
    if (!arch) throw new Error('Truncated or unsupported PE header')
    return { format, architectures: [arch] }
  }
  if (format === 'elf') return { format, architectures: elfArchitectures(header) }
  if (format === 'macho') return { format, architectures: machoArchitectures(header) }
  return { format: null, architectures: [] }
}

/**
 * Fail closed unless the buffer is the executable format for the target
 * platform and carries the expected CPU architecture (or contains it, for a
 * universal Mach-O binary).
 */
export function assertBinaryTargetBuffer(header, { platform, arch, label = 'native executable' } = {}) {
  const expectedFormat = TARGET_FORMATS[platform]
  if (!expectedFormat) throw new Error(`Unsupported target platform: ${platform}`)
  const required = arch === 'universal' ? ['x64', 'arm64'] : [arch]
  if (arch !== 'universal' && !(arch === 'x86' && platform === 'win32') && !['x64', 'arm64'].includes(arch)) throw new Error(`Unsupported target architecture: ${arch}`)
  if (arch === 'universal' && platform !== 'darwin') throw new Error(`Universal binaries are supported only on darwin, not ${platform}`)
  const { format, architectures } = binaryArchitectures(header)
  if (format !== expectedFormat) {
    throw new Error(`${label} is not a valid ${FORMAT_LABELS[expectedFormat]} image for ${platform}/${arch}`)
  }
  if (!required.every(item => architectures.includes(item))) {
    const expected = arch === 'universal' ? 'universal (x64/arm64)' : arch
    throw new Error(`${label} is a ${architectures.join('/')} image, expected ${expected}`)
  }
  return { format, architectures }
}

export async function readBinaryHeader(file, length = NATIVE_HEADER_BYTES) {
  const buffer = Buffer.alloc(length)
  const handle = await open(file, 'r')
  try {
    const info = await handle.stat()
    if (!info.isFile()) throw new Error(`Native target is not a regular file: ${path.basename(file)}`)
    const { bytesRead } = await handle.read(buffer, 0, length, 0)
    return buffer.subarray(0, bytesRead)
  } finally {
    await handle.close()
  }
}

export async function assertBinaryFileTarget(file, { platform, arch, label = path.basename(file) } = {}) {
  const header = await readBinaryHeader(file)
  return assertBinaryTargetBuffer(header, { platform, arch, label })
}

export async function peFileArchitecture(file) {
  const header = await readBinaryHeader(file, PE_HEADER_BYTES)
  return peMachineArchitecture(header)
}

// A rename that fails while another process still holds the file is transient
// on Windows: the holder may release it a moment later. Node reports these as
// EPERM/EACCES/EBUSY and maps the Win32 codes ERROR_SHARING_VIOLATION (32),
// ERROR_ACCESS_DENIED (5), and ERROR_LOCK_VIOLATION (33) onto them.
const TRANSIENT_CODES = new Set(['EBUSY', 'EPERM', 'EACCES'])
const TRANSIENT_ERRNOS = new Set([5, 32, 33])
const ATTEMPTS = 3
const DELAY_MS = 50

export function isTransientRenameError(error) {
  if (!error) return false
  if (TRANSIENT_CODES.has(error.code)) return true
  // Raw Win32 errno values are positive; libuv's negative errnos are already
  // covered by the codes above and must not be matched loosely (EIO is -5).
  return Number.isInteger(error.errno) && error.errno > 0 && TRANSIENT_ERRNOS.has(error.errno)
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

// Small bounded retry around a single rename. Only the Windows error codes are
// retried, so a genuine failure still surfaces with its own code.
export async function renameWithRetry(from, to, { attempts = ATTEMPTS, delay = DELAY_MS, rename: doRename = renameFile, pause = wait } = {}) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      await doRename(from, to)
      return
    } catch (error) {
      if (attempt >= attempts || !isTransientRenameError(error)) throw error
      await pause(delay)
    }
  }
}

function structuredError(code, message, { destination, staged, aside, restored }, cause) {
  const error = new Error(message, { cause })
  error.code = code
  error.destination = destination
  error.staged = staged
  error.aside = aside
  if (restored !== undefined) error.restored = restored
  return error
}

function besidePath(destination, suffix) {
  return path.join(path.dirname(destination), `.${path.basename(destination)}.${suffix}-${randomUUID()}`)
}

// A running or memory-mapped image keeps its directory entry but refuses to be
// overwritten in place. Windows does allow renaming it aside, so the new image
// can take the expected name while the old process keeps its own mapping.
export async function replaceMapped({
  destination,
  staged,
  aside = besidePath(destination, 'old'),
  rename = (from, to) => renameWithRetry(from, to),
  remove = (file) => rm(file, { force: true }),
  warn = (message) => console.warn(message),
}) {
  try {
    await rename(destination, aside)
  } catch (cause) {
    throw structuredError(
      'SIDECAR_REPLACE_BLOCKED',
      `Cannot replace ${destination}: the existing file could not be moved aside to ${aside} (${cause?.code ?? cause?.message}). Close the running application and build again.`,
      { destination, staged, aside },
      cause,
    )
  }
  try {
    await rename(staged, destination)
  } catch (cause) {
    let restored = false
    try {
      // A second build may have published a complete executable meanwhile.
      // Restore only into a free name; otherwise preserve the backup.
      await link(aside, destination)
      restored = true
      await remove(aside).catch(() => {})
    } catch {
      // Keep the moved-aside file: reporting its path beats dropping the only
      // remaining copy of the previous executable.
    }
    throw structuredError(
      'SIDECAR_REPLACE_FAILED',
      restored
        ? `Cannot install ${destination}: the new file could not be moved into place (${cause?.code ?? cause?.message}); the previous file was restored.`
        : `Cannot install ${destination}: the new file could not be moved into place (${cause?.code ?? cause?.message}); the previous file is kept at ${aside}.`,
      { destination, staged, aside, restored },
      cause,
    )
  }
  try {
    await remove(aside)
  } catch (error) {
    // A mapped image stays undeletable until its process exits. The build is
    // already correct, so this is reported, never fatal.
    warn(`install-sidecar: the previous ${path.basename(destination)} is still mapped and stays at ${aside} (${error?.code ?? error?.message}); delete it once that process exits.`)
  }
  return aside
}

const LINK_FALLBACK_CODES = new Set(['EXDEV', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS'])

async function finalizeStagedSidecar(staged, sourceLabel, destination, { expectedArch, expectedPlatform = null, setExecutableMode = true }) {
  if (expectedPlatform !== null) {
    if (!expectedArch) throw new Error('expectedArch is required when expectedPlatform is set')
    await assertBinaryFileTarget(staged, {
      platform: expectedPlatform,
      arch: expectedArch,
      label: path.basename(sourceLabel),
    })
  } else if (expectedArch) {
    const arch = await peFileArchitecture(staged)
    if (!arch && path.extname(destination).toLowerCase() === '.exe') {
      throw new Error(`${path.basename(sourceLabel)} is not a valid PE image`)
    }
    if (arch && arch !== expectedArch) {
      throw new Error(`${path.basename(sourceLabel)} is a ${arch} image, expected ${expectedArch}`)
    }
  }
  if (process.platform !== 'win32') {
    if (setExecutableMode) await chmod(staged, 0o755)
    await renameFile(staged, destination)
    return
  }
  try {
    await renameWithRetry(staged, destination)
  } catch (error) {
    // A mapped executable refuses the overwrite (EPERM). Move it aside and
    // take its name; anything else is a real failure and is rethrown.
    if (!isTransientRenameError(error)) throw error
    await replaceMapped({ destination, staged })
  }
}

// macOS caches executable signatures by vnode. Never overwrite an executable
// that a running or previously launched process may still reference.
export async function installSidecar(source, destination, { expectedArch = process.platform === 'win32' ? process.arch : null, expectedPlatform = null } = {}) {
  const staged = besidePath(destination, 'staging')
  try {
    await copyFile(source, staged, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE)
    await finalizeStagedSidecar(staged, source, destination, { expectedArch, expectedPlatform, setExecutableMode: true })
  } finally {
    await rm(staged, { force: true })
  }
}

// Stage a multi-call role alias (`design-render`, `design-prepare`) as an
// atomic hardlink to the already-installed primary sidecar binary so all roles
// share one inode and one physical `.text`/`.rodata` mapping in the OS page
// cache, falling back to an atomic copy only on filesystems without hardlinks.
export async function installSidecarLink(
  installedPrimary,
  destination,
  { expectedArch = process.platform === 'win32' ? process.arch : null, expectedPlatform = null, linkFile = link } = {},
) {
  const staged = besidePath(destination, 'staging')
  let copied = false
  try {
    try {
      await linkFile(installedPrimary, staged)
    } catch (error) {
      if (!LINK_FALLBACK_CODES.has(error?.code)) throw error
      copied = true
      await copyFile(installedPrimary, staged, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE)
    }
    await finalizeStagedSidecar(staged, installedPrimary, destination, {
      expectedArch,
      expectedPlatform,
      setExecutableMode: copied,
    })
    return { linked: !copied }
  } finally {
    await rm(staged, { force: true })
  }
}
