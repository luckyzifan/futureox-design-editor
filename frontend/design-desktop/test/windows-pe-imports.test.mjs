import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { targetCrtContract } from '../scripts/build-inputs.mjs'
import {
  PE_IMPORT_LIMITS,
  WINDOWS_NATIVE_PACKAGE_BINARIES,
  assertStaticMsvcCrtBuffer,
  assertStaticMsvcCrtFile,
  findDynamicMsvcCrtImports,
  parsePeImports,
  readPeImports,
  verifyWindowsNativePackageBinaries,
} from '../scripts/pe-imports.mjs'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')

/**
 * Construct a minimal, structurally valid synthetic PE32+ (or PE32) image with
 * a `.rdata` section carrying an Import Directory and optional Delay-Load Import
 * Directory. Pure synthetic bytes: never claims real Windows PE execution.
 */
function buildSyntheticPe({
  machine = 0x8664,
  pePlus = true,
  imports = [],
  delayImports = [],
  sectionRva = 0x2000,
  sectionRawOffset = 0x400,
} = {}) {
  const lfanew = 0x80
  const optHeaderSize = pePlus ? 240 : 224
  const dataDirOffset = lfanew + 24 + (pePlus ? 112 : 96)
  const rvaCountOffset = lfanew + 24 + (pePlus ? 108 : 92)
  const sectionsOffset = lfanew + 24 + optHeaderSize

  // Build `.rdata` payload: import descriptors + delay descriptors + NUL-terminated DLL names.
  const stdTableSize = imports.length > 0 ? (imports.length + 1) * 20 : 0
  const delayTableSize = delayImports.length > 0 ? (delayImports.length + 1) * 32 : 0
  let cursor = stdTableSize + delayTableSize
  const nameOffsets = []
  const delayNameOffsets = []
  const nameBuffers = []
  for (const dll of imports) {
    nameOffsets.push(cursor)
    const buf = Buffer.from(`${dll}\0`, 'ascii')
    nameBuffers.push(buf)
    cursor += buf.length
  }
  for (const dll of delayImports) {
    delayNameOffsets.push(cursor)
    const buf = Buffer.from(`${dll}\0`, 'ascii')
    nameBuffers.push(buf)
    cursor += buf.length
  }
  const rdataSize = Math.max(0x200, Math.ceil(cursor / 0x200) * 0x200)
  const image = Buffer.alloc(sectionRawOffset + rdataSize)

  // DOS header
  image.writeUInt16LE(0x5a4d, 0) // MZ
  image.writeUInt32LE(lfanew, 60) // e_lfanew

  // PE signature + COFF header
  image.writeUInt32LE(0x4550, lfanew) // PE\0\0
  image.writeUInt16LE(machine, lfanew + 4) // Machine
  image.writeUInt16LE(1, lfanew + 6) // NumberOfSections
  image.writeUInt16LE(optHeaderSize, lfanew + 20) // SizeOfOptionalHeader

  // Optional header
  image.writeUInt16LE(pePlus ? 0x20b : 0x10b, lfanew + 24) // Magic
  image.writeUInt32LE(16, rvaCountOffset) // NumberOfRvaAndSizes
  if (imports.length > 0) {
    image.writeUInt32LE(sectionRva, dataDirOffset + 8) // DataDirectory[1].VirtualAddress
    image.writeUInt32LE(stdTableSize, dataDirOffset + 12) // DataDirectory[1].Size
  }
  if (delayImports.length > 0) {
    image.writeUInt32LE(sectionRva + stdTableSize, dataDirOffset + 13 * 8)
    image.writeUInt32LE(delayTableSize, dataDirOffset + 13 * 8 + 4)
  }

  // Section header 0: `.rdata`
  image.write('.rdata\0\0', sectionsOffset, 'ascii')
  image.writeUInt32LE(rdataSize, sectionsOffset + 8) // VirtualSize
  image.writeUInt32LE(sectionRva, sectionsOffset + 12) // VirtualAddress
  image.writeUInt32LE(rdataSize, sectionsOffset + 16) // SizeOfRawData
  image.writeUInt32LE(sectionRawOffset, sectionsOffset + 20) // PointerToRawData

  // Standard IMAGE_IMPORT_DESCRIPTOR entries
  for (let i = 0; i < imports.length; i += 1) {
    const base = sectionRawOffset + i * 20
    image.writeUInt32LE(sectionRva + nameOffsets[i], base + 12) // Name RVA
    image.writeUInt32LE(sectionRva + 4, base + 16) // FirstThunk (non-zero)
  }

  // Delay-load ImgDelayDescr entries (grAttrs=1 => RVA addressing)
  for (let i = 0; i < delayImports.length; i += 1) {
    const base = sectionRawOffset + stdTableSize + i * 32
    image.writeUInt32LE(1, base) // grAttrs = dlattrRva
    image.writeUInt32LE(sectionRva + delayNameOffsets[i], base + 4) // szName RVA
  }

  // Write DLL name strings
  let writeAt = sectionRawOffset + stdTableSize + delayTableSize
  for (const buf of nameBuffers) {
    buf.copy(image, writeAt)
    writeAt += buf.length
  }

  return image
}

test('cargo config enables +crt-static for x86_64 and aarch64 Windows MSVC targets without dropping existing settings', async () => {
  const cargoConfig = await readFile(path.join(REPO_ROOT, '.cargo/config.toml'), 'utf8')
  assert.match(cargoConfig, /FREETYPE2_NO_PKG_CONFIG/)
  assert.match(cargoConfig, /\[target\.x86_64-pc-windows-msvc\][\s\S]*?target-feature=\+crt-static/)
  assert.match(cargoConfig, /\[target\.aarch64-pc-windows-msvc\][\s\S]*?target-feature=\+crt-static/)

  assert.deepEqual(targetCrtContract(null, 'win32', 'x64'), {
    rustTarget: 'x86_64-pc-windows-msvc',
    crt: 'static-msvc',
  })
  assert.deepEqual(targetCrtContract(null, 'win32', 'arm64'), {
    rustTarget: 'aarch64-pc-windows-msvc',
    crt: 'static-msvc',
  })
  assert.deepEqual(targetCrtContract('x86_64-pc-windows-gnullvm', 'win32', 'x64'), {
    rustTarget: 'x86_64-pc-windows-gnullvm',
    crt: 'gnullvm',
  })
  assert.deepEqual(targetCrtContract(null, 'darwin', 'arm64'), {
    rustTarget: 'aarch64-apple-darwin',
    crt: 'system',
  })
})

test('clean static-CRT synthetic PE32+ and PE32 binaries pass bounded import verification', async (t) => {
  const cleanX64 = buildSyntheticPe({
    machine: 0x8664,
    imports: ['KERNEL32.dll', 'ADVAPI32.dll', 'USER32.dll', 'WS2_32.dll', 'ntdll.dll', 'bcrypt.dll'],
  })
  const parsed = parsePeImports(cleanX64)
  assert.equal(parsed.arch, 'x64')
  assert.equal(parsed.pePlus, true)
  assert.deepEqual(parsed.imports, ['KERNEL32.dll', 'ADVAPI32.dll', 'USER32.dll', 'WS2_32.dll', 'ntdll.dll', 'bcrypt.dll'])
  assert.deepEqual(findDynamicMsvcCrtImports(parsed.imports), [])
  assert.equal(assertStaticMsvcCrtBuffer(cleanX64, { expectedArch: 'x64' }).importCount, 6)

  const cleanArm64 = buildSyntheticPe({
    machine: 0xaa64,
    imports: ['KERNEL32.dll', 'ntdll.dll'],
  })
  assert.equal(assertStaticMsvcCrtBuffer(cleanArm64, { expectedArch: 'arm64' }).arch, 'arm64')

  const noImports = buildSyntheticPe({ machine: 0x8664, imports: [] })
  assert.deepEqual(parsePeImports(noImports).imports, [])
  assert.equal(assertStaticMsvcCrtBuffer(noImports).importCount, 0)

  const cleanPe32 = buildSyntheticPe({ machine: 0x14c, pePlus: false, imports: ['KERNEL32.dll'] })
  assert.equal(parsePeImports(cleanPe32).pePlus, false)
  assert.equal(assertStaticMsvcCrtBuffer(cleanPe32, { expectedArch: 'x86' }).arch, 'x86')

  // Verify bounded disk reader and 4-binary Windows package tree helper.
  const root = await mkdtemp(path.join(tmpdir(), 'fx-pe-static-crt-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  await mkdir(path.join(root, 'sidecar'), { recursive: true })
  await mkdir(path.join(root, 'bin'), { recursive: true })
  for (const rel of WINDOWS_NATIVE_PACKAGE_BINARIES) {
    await writeFile(path.join(root, ...rel.split('/')), cleanX64)
  }
  const verified = await verifyWindowsNativePackageBinaries(root, { expectedArch: 'x64' })
  assert.deepEqual(Object.keys(verified), [...WINDOWS_NATIVE_PACKAGE_BINARIES])
  for (const rel of WINDOWS_NATIVE_PACKAGE_BINARIES) {
    assert.equal(verified[rel].crt, 'static-msvc')
    assert.equal(verified[rel].arch, 'x64')
    assert.equal(verified[rel].importCount, 6)
  }
})

test('PE importing VCRUNTIME140*.dll or MSVCP140*.dll (standard or delay-load) fails closed', async (t) => {
  for (const badDll of [
    'VCRUNTIME140.dll',
    'vcruntime140_1.dll',
    'VCRUNTIME140D.dll',
    'MSVCP140.dll',
    'msvcp140_atomic_wait.dll',
  ]) {
    const dynamicPe = buildSyntheticPe({
      machine: 0x8664,
      imports: ['KERNEL32.dll', badDll, 'ntdll.dll'],
    })
    assert.throws(
      () => assertStaticMsvcCrtBuffer(dynamicPe, { label: 'design-render.exe' }),
      /imports dynamic MSVC CRT DLL\(s\).*static \+crt-static linkage is required/,
    )
  }

  const delayDynamicPe = buildSyntheticPe({
    machine: 0x8664,
    imports: ['KERNEL32.dll'],
    delayImports: ['VCRUNTIME140_1.dll'],
  })
  assert.throws(
    () => assertStaticMsvcCrtBuffer(delayDynamicPe, { label: 'sidecar.exe' }),
    /VCRUNTIME140_1\.dll/,
  )

  const root = await mkdtemp(path.join(tmpdir(), 'fx-pe-dynamic-crt-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const cleanX64 = buildSyntheticPe({ machine: 0x8664, imports: ['KERNEL32.dll'] })
  const badX64 = buildSyntheticPe({ machine: 0x8664, imports: ['KERNEL32.dll', 'VCRUNTIME140.dll'] })
  await mkdir(path.join(root, 'sidecar'), { recursive: true })
  await mkdir(path.join(root, 'bin'), { recursive: true })
  await writeFile(path.join(root, 'sidecar/futureox-design-desktop-backend.exe'), cleanX64)
  await writeFile(path.join(root, 'bin/design-render.exe'), cleanX64)
  await writeFile(path.join(root, 'bin/design-prepare.exe'), badX64)
  await writeFile(path.join(root, 'bin/futureox-design-agent.exe'), cleanX64)

  await assert.rejects(
    verifyWindowsNativePackageBinaries(root, { expectedArch: 'x64' }),
    /bin\/design-prepare\.exe imports dynamic MSVC CRT DLL\(s\): VCRUNTIME140\.dll/,
  )
  await assert.rejects(
    assertStaticMsvcCrtFile(path.join(root, 'bin/design-prepare.exe')),
    /VCRUNTIME140\.dll/,
  )
})

test('truncated, non-PE, corrupt, unmapped-RVA, or oversized-descriptor PE images fail closed', async (t) => {
  assert.throws(() => parsePeImports(Buffer.alloc(0)), /Truncated PE header/)
  assert.throws(() => parsePeImports(Buffer.from('not a PE executable')), /Truncated PE header/)
  assert.throws(() => parsePeImports(Buffer.alloc(128, 0x41)), /missing MZ signature/)

  const truncated = buildSyntheticPe({ imports: ['KERNEL32.dll'] }).subarray(0, 0x120)
  assert.throws(() => parsePeImports(truncated), /Truncated PE/)

  // Non-zero import size with zero RVA
  const badZeroRva = buildSyntheticPe({ imports: [] })
  badZeroRva.writeUInt32LE(40, 0x80 + 24 + 112 + 12)
  assert.throws(() => parsePeImports(badZeroRva), /non-zero size with zero RVA/)

  // Import RVA pointing outside any raw section
  const unmappedImport = buildSyntheticPe({ imports: ['KERNEL32.dll'] })
  unmappedImport.writeUInt32LE(0x99999000, 0x80 + 24 + 112 + 8)
  assert.throws(() => parsePeImports(unmappedImport), /does not map to a raw section/)

  // Excessive section count exceeds hard cap
  const tooManySections = buildSyntheticPe({ imports: [] })
  tooManySections.writeUInt16LE(PE_IMPORT_LIMITS.maxSections + 1, 0x80 + 6)
  assert.throws(() => parsePeImports(tooManySections), /Invalid PE section count/)

  // Unterminated DLL name (overwrite NUL terminator with ASCII)
  const unterminatedName = buildSyntheticPe({ imports: ['KERNEL32.dll'] })
  const nameStart = 0x400 + 40
  unterminatedName.fill(0x41, nameStart, unterminatedName.length)
  assert.throws(() => parsePeImports(unterminatedName), /Malformed or unterminated PE import DLL name/)

  // Architecture mismatch fails closed
  const armPe = buildSyntheticPe({ machine: 0xaa64, imports: ['KERNEL32.dll'] })
  assert.throws(() => assertStaticMsvcCrtBuffer(armPe, { expectedArch: 'x64' }), /arm64 PE image, expected x64/)

  // Disk read on truncated file also fails closed
  const root = await mkdtemp(path.join(tmpdir(), 'fx-pe-corrupt-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const badPath = path.join(root, 'corrupt.exe')
  await writeFile(badPath, truncated)
  await assert.rejects(readPeImports(badPath), /Truncated PE/)
})
