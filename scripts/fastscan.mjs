// Shared build-input hasher. The Node path is the byte-identical default every
// caller already gets. When FUTUREOX_FASTSCAN=1 and a fastscan binary exists
// (tools/fastscan, built with Go), hashing is delegated to the parallel Go
// scanner; scripts/fastscan.test.mjs proves the two produce identical digests.
import * as nodeCrypto from 'node:crypto'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const BunCryptoHasher = globalThis.Bun?.CryptoHasher
const nodeHash = typeof nodeCrypto.hash === 'function' ? nodeCrypto.hash : null

export function sha256Hex(data) {
  if (typeof BunCryptoHasher === 'function') {
    const hasher = new BunCryptoHasher('sha256')
    hasher.update(data)
    return hasher.digest('hex')
  }
  if (nodeHash) return nodeHash('sha256', data, 'hex')
  return nodeCrypto.createHash('sha256').update(data).digest('hex')
}

export async function hashFilesNode(core, files, concurrency = 32) {
  const hashes = new Array(files.length)
  let next = 0
  async function worker() {
    while (next < files.length) {
      const index = next++
      const data = await readFile(path.join(core, files[index]))
      hashes[index] = sha256Hex(data)
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, files.length) }, worker))
  const result = {}
  for (let index = 0; index < files.length; index += 1) result[files[index]] = hashes[index]
  return result
}

export function fastscanBinary() {
  if (process.env.FUTUREOX_FASTSCAN_BIN) {
    return existsSync(process.env.FUTUREOX_FASTSCAN_BIN) ? process.env.FUTUREOX_FASTSCAN_BIN : null
  }
  const exe = process.platform === 'win32' ? 'fastscan.exe' : 'fastscan'
  const local = path.join(repo, 'tools/fastscan', exe)
  if (existsSync(local)) return local
  const cacheRoot = process.env.FUTUREOX_BUILD_CACHE_DIR
  if (cacheRoot !== '0') {
    const home = process.env.HOME || process.env.USERPROFILE || ''
    const base = cacheRoot || (home ? path.join(home, '.cache', 'futureox-build') : '')
    if (base) {
      const cached = path.join(base, 'tools', `${process.platform}-${process.arch}-${exe}`)
      if (existsSync(cached)) return cached
    }
  }
  return null
}

export function goFastscanEnabled() {
  if (process.env.FUTUREOX_FASTSCAN === '0') return false
  return !!fastscanBinary()
}

export async function hashFiles(core, files) {
  if (!goFastscanEnabled()) return hashFilesNode(core, files)
  const proc = spawnSync(fastscanBinary(), [], {
    input: JSON.stringify({ root: core, files }),
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
  })
  if (proc.error) throw proc.error
  if (proc.status !== 0) throw new Error(`fastscan exited ${proc.status}: ${String(proc.stderr).trim()}`)
  return JSON.parse(proc.stdout)
}
