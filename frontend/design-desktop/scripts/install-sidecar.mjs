import { copyFile, chmod, open, rename, rm } from 'node:fs/promises'
import { constants } from 'node:fs'
import { randomUUID } from 'node:crypto'
import path from 'node:path'

// COFF machine types of the Windows images this product ships.
export const PE_MACHINES = { 0x8664: 'x64', 0xaa64: 'arm64', 0x14c: 'x86' }

// A PE header lives in the first sectors of the image; e_lfanew is 0x80 or 0xF8
// for every toolchain we build with, so one bounded read covers it.
const PE_HEADER_BYTES = 4096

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

export async function peFileArchitecture(file) {
  const buffer = Buffer.alloc(PE_HEADER_BYTES)
  const handle = await open(file, 'r')
  try {
    const { bytesRead } = await handle.read(buffer, 0, PE_HEADER_BYTES, 0)
    return peMachineArchitecture(buffer.subarray(0, bytesRead))
  } finally {
    await handle.close()
  }
}

/**
 * Copy a native sidecar into the staged tree.
 *
 * macOS caches executable signatures by vnode. Never overwrite an executable
 * that a running or previously launched process may still reference.
 *
 * When `expectedArch` names an architecture, a PE image must match it before it
 * replaces the destination, so a cross-compiled or stale artifact is refused
 * rather than staged. Non-PE sidecars are copied unexamined.
 */
export async function installSidecar(source, destination, { expectedArch = process.platform === 'win32' ? process.arch : null } = {}) {
  if (expectedArch) {
    const arch = await peFileArchitecture(source)
    if (arch && arch !== expectedArch) {
      throw new Error(`${path.basename(source)} is a ${arch} image, expected ${expectedArch}`)
    }
  }
  const temporary = path.join(path.dirname(destination), `.${path.basename(destination)}-${randomUUID()}`)
  try {
    await copyFile(source, temporary, constants.COPYFILE_EXCL)
    if (process.platform !== 'win32') await chmod(temporary, 0o755)
    await rename(temporary, destination)
  } finally {
    await rm(temporary, { force: true })
  }
}