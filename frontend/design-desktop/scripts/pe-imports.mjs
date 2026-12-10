// Bounded PE/COFF import table reader for Windows native packaging checks.
// Reuses the COFF header validation from install-sidecar.mjs and strictly caps
// header bytes, section counts, import descriptor counts, DLL name lengths,
// and total bytes read so malformed or oversized files always fail closed.
import { open } from 'node:fs/promises'
import path from 'node:path'
import { peMachineArchitecture } from './install-sidecar.mjs'

export const PE_IMPORT_LIMITS = Object.freeze({
  maxHeaderBytes: 16 * 1024,
  maxSections: 128,
  maxOptionalHeaderBytes: 4096,
  maxImportDescriptors: 512,
  maxDelayDescriptors: 256,
  maxDllNameBytes: 256,
  maxTotalReadBytes: 256 * 1024,
})

// Dynamic MSVC runtime DLLs that must never appear in static-CRT (+crt-static)
// Windows binaries shipped without VC++ 2015-2022 Redistributable.
const DYNAMIC_MSVC_CRT_RE = /^(?:vcruntime140(?:[a-z0-9_.-]*)?|msvcp140(?:[a-z0-9_.-]*)?)\.dll$/i

export function isDynamicMsvcCrtImport(dllName) {
  return typeof dllName === 'string' && DYNAMIC_MSVC_CRT_RE.test(dllName.trim())
}

export function findDynamicMsvcCrtImports(imports) {
  if (!Array.isArray(imports)) return []
  return imports.filter(isDynamicMsvcCrtImport)
}

function parsePeHeader(header, fileSize) {
  if (!Buffer.isBuffer(header) || header.length < 64) {
    throw new Error('Truncated PE header')
  }
  if (header.readUInt16LE(0) !== 0x5a4d) {
    throw new Error('Not a PE image (missing MZ signature)')
  }
  const arch = peMachineArchitecture(header)
  if (!arch) {
    throw new Error('Not a valid PE image')
  }
  const lfanew = header.readUInt32LE(60)
  if (lfanew < 64 || lfanew + 24 > header.length) {
    throw new Error('Truncated COFF file header')
  }
  const numberOfSections = header.readUInt16LE(lfanew + 6)
  if (numberOfSections === 0 || numberOfSections > PE_IMPORT_LIMITS.maxSections) {
    throw new Error(`Invalid PE section count: ${numberOfSections}`)
  }
  const sizeOfOptionalHeader = header.readUInt16LE(lfanew + 20)
  if (sizeOfOptionalHeader < 96 || sizeOfOptionalHeader > PE_IMPORT_LIMITS.maxOptionalHeaderBytes) {
    throw new Error(`Invalid PE optional header size: ${sizeOfOptionalHeader}`)
  }
  const optOffset = lfanew + 24
  if (optOffset + sizeOfOptionalHeader > header.length) {
    throw new Error('Truncated PE optional header')
  }
  const magic = header.readUInt16LE(optOffset)
  if (magic !== 0x10b && magic !== 0x20b) {
    throw new Error(`Unsupported PE optional header magic 0x${magic.toString(16)}`)
  }
  const pePlus = magic === 0x20b
  const rvaCountOffset = optOffset + (pePlus ? 108 : 92)
  const dataDirOffset = optOffset + (pePlus ? 112 : 96)
  if (dataDirOffset > optOffset + sizeOfOptionalHeader) {
    throw new Error('Truncated PE data directory header')
  }
  const declaredDataDirs = header.readUInt32LE(rvaCountOffset)
  if (declaredDataDirs > 1024) {
    throw new Error(`Invalid PE data directory count: ${declaredDataDirs}`)
  }
  const availableDataDirs = Math.min(
    declaredDataDirs,
    Math.floor((optOffset + sizeOfOptionalHeader - dataDirOffset) / 8),
    16,
  )
  const readDataDir = (index) => {
    if (index >= availableDataDirs) return { rva: 0, size: 0 }
    return {
      rva: header.readUInt32LE(dataDirOffset + index * 8),
      size: header.readUInt32LE(dataDirOffset + index * 8 + 4),
    }
  }
  const importDirectory = readDataDir(1)
  const delayImportDirectory = readDataDir(13)

  const sectionsOffset = optOffset + sizeOfOptionalHeader
  const sectionsEnd = sectionsOffset + numberOfSections * 40
  if (sectionsEnd > header.length || sectionsEnd > fileSize) {
    throw new Error('Truncated PE section table')
  }
  const sections = []
  for (let i = 0; i < numberOfSections; i += 1) {
    const base = sectionsOffset + i * 40
    const virtualSize = header.readUInt32LE(base + 8)
    const virtualAddress = header.readUInt32LE(base + 12)
    const sizeOfRawData = header.readUInt32LE(base + 16)
    const pointerToRawData = header.readUInt32LE(base + 20)
    if (sizeOfRawData > 0 && pointerToRawData + sizeOfRawData > fileSize) {
      throw new Error(`PE section ${i} raw data exceeds file size`)
    }
    sections.push({ virtualSize, virtualAddress, sizeOfRawData, pointerToRawData })
  }
  return { arch, pePlus, sections, importDirectory, delayImportDirectory }
}

function rvaToFileOffset(rva, sections, fileSize) {
  if (!Number.isSafeInteger(rva) || rva <= 0) return null
  for (const section of sections) {
    if (section.sizeOfRawData === 0) continue
    if (rva >= section.virtualAddress && rva < section.virtualAddress + section.sizeOfRawData) {
      const delta = rva - section.virtualAddress
      const offset = section.pointerToRawData + delta
      const sectionEnd = Math.min(section.pointerToRawData + section.sizeOfRawData, fileSize)
      if (offset < 0 || offset >= sectionEnd) return null
      return { offset, maxRemaining: sectionEnd - offset }
    }
  }
  return null
}

function decodeAsciiDllName(slice) {
  const nul = slice.indexOf(0)
  if (nul <= 0) {
    throw new Error('Malformed or unterminated PE import DLL name')
  }
  for (let i = 0; i < nul; i += 1) {
    const byte = slice[i]
    if (byte < 0x20 || byte > 0x7e) {
      throw new Error('PE import DLL name contains non-ASCII or control bytes')
    }
  }
  return slice.subarray(0, nul).toString('ascii')
}

function parseDescriptorsSync(sliceAt, header, fileSize) {
  const imports = []
  const seen = new Set()
  const addImport = (name) => {
    const key = name.toLowerCase()
    if (!seen.has(key)) {
      seen.add(key)
      imports.push(name)
    }
  }

  // 1. Standard Import Directory (DataDirectory[1], 20-byte IMAGE_IMPORT_DESCRIPTOR).
  const stdDir = header.importDirectory
  if (stdDir.rva === 0) {
    if (stdDir.size !== 0) {
      throw new Error('Malformed PE import directory: non-zero size with zero RVA')
    }
  } else {
    const loc = rvaToFileOffset(stdDir.rva, header.sections, fileSize)
    if (!loc) throw new Error('PE import directory RVA does not map to a raw section')
    const maxBytes = Math.min(loc.maxRemaining, (PE_IMPORT_LIMITS.maxImportDescriptors + 1) * 20)
    const table = sliceAt(loc.offset, maxBytes)
    let terminated = false
    for (let i = 0; i <= PE_IMPORT_LIMITS.maxImportDescriptors; i += 1) {
      const base = i * 20
      if (base + 20 > table.length) {
        throw new Error('Truncated PE import descriptor table')
      }
      const origFirstThunk = table.readUInt32LE(base)
      const timeDateStamp = table.readUInt32LE(base + 4)
      const forwarderChain = table.readUInt32LE(base + 8)
      const nameRva = table.readUInt32LE(base + 12)
      const firstThunk = table.readUInt32LE(base + 16)
      if (origFirstThunk === 0 && timeDateStamp === 0 && forwarderChain === 0 && nameRva === 0 && firstThunk === 0) {
        terminated = true
        break
      }
      if (i === PE_IMPORT_LIMITS.maxImportDescriptors) {
        throw new Error(`PE import descriptor count exceeds limit (${PE_IMPORT_LIMITS.maxImportDescriptors})`)
      }
      const nameLoc = rvaToFileOffset(nameRva, header.sections, fileSize)
      if (!nameLoc) throw new Error('PE import DLL name RVA does not map to a raw section')
      const nameBuf = sliceAt(nameLoc.offset, Math.min(nameLoc.maxRemaining, PE_IMPORT_LIMITS.maxDllNameBytes))
      addImport(decodeAsciiDllName(nameBuf))
    }
    if (!terminated) throw new Error('Unterminated PE import descriptor table')
  }

  // 2. Delay-Load Import Directory (DataDirectory[13], 32-byte ImgDelayDescr).
  const delayDir = header.delayImportDirectory
  if (delayDir.rva === 0) {
    if (delayDir.size !== 0) {
      throw new Error('Malformed PE delay-import directory: non-zero size with zero RVA')
    }
  } else {
    const loc = rvaToFileOffset(delayDir.rva, header.sections, fileSize)
    if (!loc) throw new Error('PE delay-import directory RVA does not map to a raw section')
    const maxBytes = Math.min(loc.maxRemaining, (PE_IMPORT_LIMITS.maxDelayDescriptors + 1) * 32)
    const table = sliceAt(loc.offset, maxBytes)
    let terminated = false
    for (let i = 0; i <= PE_IMPORT_LIMITS.maxDelayDescriptors; i += 1) {
      const base = i * 32
      if (base + 32 > table.length) {
        throw new Error('Truncated PE delay-import descriptor table')
      }
      let allZero = true
      for (let j = 0; j < 32; j += 4) {
        if (table.readUInt32LE(base + j) !== 0) {
          allZero = false
          break
        }
      }
      if (allZero) {
        terminated = true
        break
      }
      if (i === PE_IMPORT_LIMITS.maxDelayDescriptors) {
        throw new Error(`PE delay-import descriptor count exceeds limit (${PE_IMPORT_LIMITS.maxDelayDescriptors})`)
      }
      const attrs = table.readUInt32LE(base)
      const nameAddr = table.readUInt32LE(base + 4)
      if ((attrs & 1) === 0) {
        throw new Error('Unsupported non-RVA PE delay-import descriptor')
      }
      const nameLoc = rvaToFileOffset(nameAddr, header.sections, fileSize)
      if (!nameLoc) throw new Error('PE delay-import DLL name RVA does not map to a raw section')
      const nameBuf = sliceAt(nameLoc.offset, Math.min(nameLoc.maxRemaining, PE_IMPORT_LIMITS.maxDllNameBytes))
      addImport(decodeAsciiDllName(nameBuf))
    }
    if (!terminated) throw new Error('Unterminated PE delay-import descriptor table')
  }

  return imports
}

/** Parse bounded PE headers and imported DLL names from an in-memory Buffer. */
export function parsePeImports(bytes) {
  const buffer = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes)
  const headerSlice = buffer.subarray(0, Math.min(buffer.length, PE_IMPORT_LIMITS.maxHeaderBytes))
  const header = parsePeHeader(headerSlice, buffer.length)
  let totalRead = headerSlice.length
  const sliceAt = (offset, length) => {
    if (offset < 0 || length < 0 || offset + length > buffer.length) {
      throw new Error('PE import read out of bounds')
    }
    totalRead += length
    if (totalRead > PE_IMPORT_LIMITS.maxTotalReadBytes) {
      throw new Error(`PE import read exceeded byte budget (${PE_IMPORT_LIMITS.maxTotalReadBytes})`)
    }
    return buffer.subarray(offset, offset + length)
  }
  const imports = parseDescriptorsSync(sliceAt, header, buffer.length)
  return { arch: header.arch, pePlus: header.pePlus, imports }
}

/** Parse bounded PE headers and imported DLL names directly from a file without reading the whole executable. */
export async function readPeImports(filePath) {
  const handle = await open(filePath, 'r')
  try {
    const info = await handle.stat()
    if (!info.isFile()) throw new Error(`PE target is not a regular file: ${path.basename(filePath)}`)
    const fileSize = info.size
    let totalRead = 0
    const readBounded = async (offset, length) => {
      if (offset < 0 || length < 0 || offset + length > fileSize) {
        throw new Error('PE import read out of bounds')
      }
      if (totalRead + length > PE_IMPORT_LIMITS.maxTotalReadBytes) {
        throw new Error(`PE import read exceeded byte budget (${PE_IMPORT_LIMITS.maxTotalReadBytes})`)
      }
      const buf = Buffer.alloc(length)
      let filled = 0
      while (filled < length) {
        const { bytesRead } = await handle.read(buf, filled, length - filled, offset + filled)
        if (bytesRead <= 0) throw new Error('Unexpected EOF reading PE import data')
        filled += bytesRead
      }
      totalRead += filled
      return buf
    }
    const headerBuf = await readBounded(0, Math.min(fileSize, PE_IMPORT_LIMITS.maxHeaderBytes))
    const header = parsePeHeader(headerBuf, fileSize)
    const imports = []
    const seen = new Set()
    const addImport = (name) => {
      const key = name.toLowerCase()
      if (!seen.has(key)) {
        seen.add(key)
        imports.push(name)
      }
    }

    const stdDir = header.importDirectory
    if (stdDir.rva === 0) {
      if (stdDir.size !== 0) {
        throw new Error('Malformed PE import directory: non-zero size with zero RVA')
      }
    } else {
      const loc = rvaToFileOffset(stdDir.rva, header.sections, fileSize)
      if (!loc) throw new Error('PE import directory RVA does not map to a raw section')
      const maxBytes = Math.min(loc.maxRemaining, (PE_IMPORT_LIMITS.maxImportDescriptors + 1) * 20)
      const table = await readBounded(loc.offset, maxBytes)
      let terminated = false
      for (let i = 0; i <= PE_IMPORT_LIMITS.maxImportDescriptors; i += 1) {
        const base = i * 20
        if (base + 20 > table.length) throw new Error('Truncated PE import descriptor table')
        const origFirstThunk = table.readUInt32LE(base)
        const timeDateStamp = table.readUInt32LE(base + 4)
        const forwarderChain = table.readUInt32LE(base + 8)
        const nameRva = table.readUInt32LE(base + 12)
        const firstThunk = table.readUInt32LE(base + 16)
        if (origFirstThunk === 0 && timeDateStamp === 0 && forwarderChain === 0 && nameRva === 0 && firstThunk === 0) {
          terminated = true
          break
        }
        if (i === PE_IMPORT_LIMITS.maxImportDescriptors) {
          throw new Error(`PE import descriptor count exceeds limit (${PE_IMPORT_LIMITS.maxImportDescriptors})`)
        }
        const nameLoc = rvaToFileOffset(nameRva, header.sections, fileSize)
        if (!nameLoc) throw new Error('PE import DLL name RVA does not map to a raw section')
        const nameBuf = await readBounded(nameLoc.offset, Math.min(nameLoc.maxRemaining, PE_IMPORT_LIMITS.maxDllNameBytes))
        addImport(decodeAsciiDllName(nameBuf))
      }
      if (!terminated) throw new Error('Unterminated PE import descriptor table')
    }

    const delayDir = header.delayImportDirectory
    if (delayDir.rva === 0) {
      if (delayDir.size !== 0) {
        throw new Error('Malformed PE delay-import directory: non-zero size with zero RVA')
      }
    } else {
      const loc = rvaToFileOffset(delayDir.rva, header.sections, fileSize)
      if (!loc) throw new Error('PE delay-import directory RVA does not map to a raw section')
      const maxBytes = Math.min(loc.maxRemaining, (PE_IMPORT_LIMITS.maxDelayDescriptors + 1) * 32)
      const table = await readBounded(loc.offset, maxBytes)
      let terminated = false
      for (let i = 0; i <= PE_IMPORT_LIMITS.maxDelayDescriptors; i += 1) {
        const base = i * 32
        if (base + 32 > table.length) throw new Error('Truncated PE delay-import descriptor table')
        let allZero = true
        for (let j = 0; j < 32; j += 4) {
          if (table.readUInt32LE(base + j) !== 0) {
            allZero = false
            break
          }
        }
        if (allZero) {
          terminated = true
          break
        }
        if (i === PE_IMPORT_LIMITS.maxDelayDescriptors) {
          throw new Error(`PE delay-import descriptor count exceeds limit (${PE_IMPORT_LIMITS.maxDelayDescriptors})`)
        }
        const attrs = table.readUInt32LE(base)
        const nameAddr = table.readUInt32LE(base + 4)
        if ((attrs & 1) === 0) {
          throw new Error('Unsupported non-RVA PE delay-import descriptor')
        }
        const nameLoc = rvaToFileOffset(nameAddr, header.sections, fileSize)
        if (!nameLoc) throw new Error('PE delay-import DLL name RVA does not map to a raw section')
        const nameBuf = await readBounded(nameLoc.offset, Math.min(nameLoc.maxRemaining, PE_IMPORT_LIMITS.maxDllNameBytes))
        addImport(decodeAsciiDllName(nameBuf))
      }
      if (!terminated) throw new Error('Unterminated PE delay-import descriptor table')
    }

    return { arch: header.arch, pePlus: header.pePlus, imports }
  } finally {
    await handle.close()
  }
}

export function assertStaticMsvcCrtBuffer(bytes, { label = 'Windows PE binary', expectedArch = null } = {}) {
  const parsed = parsePeImports(bytes)
  if (expectedArch && parsed.arch !== expectedArch) {
    throw new Error(`${label} is a ${parsed.arch} PE image, expected ${expectedArch}`)
  }
  const forbidden = findDynamicMsvcCrtImports(parsed.imports)
  if (forbidden.length > 0) {
    throw new Error(
      `${label} imports dynamic MSVC CRT DLL(s): ${forbidden.join(', ')} (static +crt-static linkage is required)`,
    )
  }
  return { arch: parsed.arch, importCount: parsed.imports.length, imports: parsed.imports }
}

export async function assertStaticMsvcCrtFile(filePath, { label = path.basename(filePath), expectedArch = null } = {}) {
  const parsed = await readPeImports(filePath)
  if (expectedArch && parsed.arch !== expectedArch) {
    throw new Error(`${label} is a ${parsed.arch} PE image, expected ${expectedArch}`)
  }
  const forbidden = findDynamicMsvcCrtImports(parsed.imports)
  if (forbidden.length > 0) {
    throw new Error(
      `${label} imports dynamic MSVC CRT DLL(s): ${forbidden.join(', ')} (static +crt-static linkage is required)`,
    )
  }
  return { arch: parsed.arch, importCount: parsed.imports.length, imports: parsed.imports }
}

export const WINDOWS_NATIVE_PACKAGE_BINARIES = Object.freeze([
  'sidecar/futureox-design-desktop-backend.exe',
  'bin/design-render.exe',
  'bin/design-prepare.exe',
  'bin/futureox-design-agent.exe',
])

export async function verifyWindowsNativePackageBinaries(resourcesRoot, { expectedArch = null } = {}) {
  const results = {}
  for (const relative of WINDOWS_NATIVE_PACKAGE_BINARIES) {
    const full = path.join(resourcesRoot, ...relative.split('/'))
    const checked = await assertStaticMsvcCrtFile(full, { label: relative, expectedArch })
    results[relative] = { arch: checked.arch, importCount: checked.importCount, crt: 'static-msvc' }
  }
  return results
}
