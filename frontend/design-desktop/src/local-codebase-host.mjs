// Session-only host authority for the local-codebase visual editor.
// The user picks a directory once; the renderer receives bounded text files
// with opaque file ids (never absolute paths) and can write back only files the
// host admitted, after re-verifying the directory/file identity and refusing
// symlinks or concurrent disk changes.
import { constants as fsConstants } from 'node:fs'
import { lstat, open, readdir, realpath } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { writeFileAtomic } from './atomic-replace.mjs'
import { createHostErrorFormatter } from './atomic-json-store.mjs'

export const LOCAL_CODEBASE_HOST_LIMITS = Object.freeze({
  maxGrants: 4,
  maxFiles: 128,
  maxFileBytes: 512 * 1024,
  maxTotalBytes: 4 * 1024 * 1024,
  maxDepth: 4,
})

const CODE_EXTENSIONS = new Set([
  'ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'vue', 'svelte', 'css', 'scss', 'less',
  'html', 'htm', 'json', 'md', 'markdown', 'txt',
])
const SKIP_DIRS = new Set([
  'node_modules', '.git', '.svn', '.hg', 'dist', 'build', 'out', 'coverage', '.next',
  '.nuxt', '.output', '.turbo', '.cache', 'target', 'vendor', '__snapshots__', 'public',
])
const SKIP_FILES = new Set(['package-lock.json', 'npm-shrinkwrap.json', 'yarn.lock', 'pnpm-lock.yaml', 'bun.lock', 'bun.lockb'])
const fail = createHostErrorFormatter('LOCAL_CODEBASE', '本地代码库操作失败')
const plain = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const ownKeysOnly = (value, allowed) => plain(value) && Object.keys(value).every(key => allowed.includes(key))

function safeRootName(root) {
  return path.basename(root).replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 120) || 'local-codebase'
}

async function readUtf8File(fullPath, info, remaining, maxFileBytes) {
  const fileSize = Number(info.size)
  if (!Number.isSafeInteger(fileSize) || fileSize < 0) return { status: 'skip' }
  if (fileSize > maxFileBytes || fileSize > remaining) return { status: 'limit' }
  const flags = fsConstants.O_RDONLY | (process.platform === 'win32' ? 0 : (fsConstants.O_NOFOLLOW || 0))
  const handle = await open(fullPath, flags)
  try {
    const before = await handle.stat({ bigint: true })
    if (!before.isFile() || before.dev !== info.dev || before.ino !== info.ino || before.size !== info.size || before.mtimeNs !== info.mtimeNs) {
      return { status: 'skip' }
    }
    const bytes = new Uint8Array(fileSize)
    let offset = 0
    while (offset < bytes.byteLength) {
      const { bytesRead } = await handle.read(bytes, offset, bytes.byteLength - offset, offset)
      if (!bytesRead) return { status: 'skip' }
      offset += bytesRead
    }
    const after = await handle.stat({ bigint: true })
    if (after.dev !== before.dev || after.ino !== before.ino || after.size !== before.size || after.mtimeNs !== before.mtimeNs) {
      return { status: 'skip' }
    }
    if (bytes.includes(0)) return { status: 'skip' }
    try {
      const content = new TextDecoder('utf-8', { fatal: true }).decode(bytes).replace(/\r\n?/g, '\n')
      return { status: 'ok', content, bytes: bytes.byteLength }
    } catch {
      return { status: 'skip' }
    }
  } finally {
    await handle.close()
  }
}

export function createLocalCodebaseHost({ pickDirectory, limits: overrides = {} } = {}) {
  const limits = { ...LOCAL_CODEBASE_HOST_LIMITS, ...overrides }
  const grants = new Map()
  const writeQueues = new Map()

  async function verifyRoot(grant) {
    let current
    try { current = await lstat(grant.root, { bigint: true }) } catch { throw Object.assign(new Error('所选代码目录已不可用，请重新选择。'), { code: 'CODEBASE_RESELECT' }) }
    if (!current.isDirectory() || current.isSymbolicLink() || current.dev !== grant.rootDev || current.ino !== grant.rootIno || await realpath(grant.root) !== grant.root) {
      grants.delete(grant.handle)
      throw Object.assign(new Error('所选代码目录已变更，请重新选择。'), { code: 'CODEBASE_RESELECT' })
    }
    return current
  }

  return {
    async open() {
      try {
        if (typeof pickDirectory !== 'function') throw Object.assign(new Error('目录选择不可用。'), { code: 'CODEBASE_UNAVAILABLE' })
        const selection = await pickDirectory()
        if (!selection || selection.canceled || !Array.isArray(selection.filePaths) || selection.filePaths.length !== 1) {
          return { status: 'cancelled' }
        }
        const selected = selection.filePaths[0]
        if (typeof selected !== 'string' || !path.isAbsolute(selected) || selected.includes('\0')) {
          throw Object.assign(new Error('所选目录无效。'), { code: 'CODEBASE_INVALID' })
        }
        const root = await realpath(selected)
        const rootInfo = await lstat(root, { bigint: true })
        if (!rootInfo.isDirectory() || rootInfo.isSymbolicLink()) {
          throw Object.assign(new Error('所选路径不是目录。'), { code: 'CODEBASE_INVALID' })
        }
        if (grants.size >= limits.maxGrants) {
          const oldest = grants.keys().next().value
          if (typeof oldest === 'string') grants.delete(oldest)
        }
        const grant = { handle: randomUUID(), root, rootDev: rootInfo.dev, rootIno: rootInfo.ino, files: new Map() }
        const files = []
        let totalBytes = 0
        let truncated = false
        let skipped = 0
        async function walk(directory, prefix, depth) {
          if (files.length >= limits.maxFiles || depth > limits.maxDepth) {
            if (depth > limits.maxDepth) truncated = true
            return
          }
          let entries
          try { entries = await readdir(directory, { withFileTypes: true }) } catch {
            skipped += 1
            return
          }
          entries.sort((left, right) => left.name.localeCompare(right.name))
          for (const entry of entries) {
            if (files.length >= limits.maxFiles) { truncated = true; return }
            if (!entry.name || entry.name.startsWith('.') || SKIP_DIRS.has(entry.name)) continue
            if (entry.isSymbolicLink()) { skipped += 1; continue }
            const fullPath = path.join(directory, entry.name)
            const relative = prefix ? `${prefix}/${entry.name}` : entry.name
            let info
            try { info = await lstat(fullPath, { bigint: true }) } catch { skipped += 1; continue }
            if (info.isSymbolicLink()) { skipped += 1; continue }
            if (info.isDirectory()) {
              if (depth < limits.maxDepth) await walk(fullPath, relative, depth + 1)
              else truncated = true
              continue
            }
            if (!info.isFile()) continue
            const extension = path.extname(entry.name).slice(1).toLowerCase()
            if (!CODE_EXTENSIONS.has(extension) || SKIP_FILES.has(entry.name.toLowerCase())) {
              skipped += 1
              continue
            }
            const remaining = Math.min(limits.maxFileBytes, limits.maxTotalBytes - totalBytes)
            if (remaining < 0) { truncated = true; return }
            let read
            try { read = await readUtf8File(fullPath, info, remaining, limits.maxFileBytes) } catch { read = { status: 'skip' } }
            if (read.status === 'limit') { skipped += 1; truncated = true; continue }
            if (read.status !== 'ok') { skipped += 1; continue }
            if (totalBytes + read.bytes > limits.maxTotalBytes) { truncated = true; return }
            totalBytes += read.bytes
            const fileId = `f${files.length + 1}-${randomUUID().slice(0, 8)}`
            grant.files.set(fileId, {
              fileId,
              relativePath: relative,
              fullPath,
              dev: info.dev,
              ino: info.ino,
              size: info.size,
              mtimeNs: info.mtimeNs,
              mode: Number(info.mode) || 0o644,
            })
            files.push({ fileId, path: relative, content: read.content })
          }
        }
        await walk(root, '', 0)
        grants.set(grant.handle, grant)
        return {
          status: 'ok',
          handle: grant.handle,
          rootName: safeRootName(root),
          files,
          truncated,
          skipped,
        }
      } catch (error) {
        return fail(error)
      }
    },

    async write(value) {
      try {
        if (!ownKeysOnly(value, ['handle', 'fileId', 'content']) ||
            typeof value.handle !== 'string' || value.handle.length > 80 ||
            typeof value.fileId !== 'string' || value.fileId.length > 80 ||
            typeof value.content !== 'string') {
          throw Object.assign(new Error('写入参数无效。'), { code: 'CODEBASE_INVALID' })
        }
        const bytes = Buffer.byteLength(value.content, 'utf8')
        if (bytes > limits.maxFileBytes || value.content.includes('\0')) {
          throw Object.assign(new Error('代码文件内容超过大小上限或包含空字节。'), { code: 'CODEBASE_LIMIT' })
        }
        const grant = grants.get(value.handle)
        if (!grant) throw Object.assign(new Error('请重新选择本地代码目录。'), { code: 'CODEBASE_RESELECT' })
        const entry = grant.files.get(value.fileId)
        if (!entry) throw Object.assign(new Error('该文件不在已授权的代码目录中。'), { code: 'CODEBASE_DENIED' })
        const queueKey = `${grant.handle}:${entry.fileId}`
        const previous = writeQueues.get(queueKey) ?? Promise.resolve()
        const run = previous.then(async () => {
          try {
            if (grants.get(value.handle) !== grant) {
              throw Object.assign(new Error('请重新选择本地代码目录。'), { code: 'CODEBASE_RESELECT' })
            }
            await verifyRoot(grant)
            const real = await realpath(entry.fullPath).catch(() => '')
            if (!real || real !== entry.fullPath || !real.startsWith(grant.root + path.sep)) {
              throw Object.assign(new Error('拒绝写入目录以外的文件。'), { code: 'CODEBASE_DENIED' })
            }
            const current = await lstat(entry.fullPath, { bigint: true })
            if (current.isSymbolicLink() || !current.isFile() || current.dev !== entry.dev || current.ino !== entry.ino || current.size !== entry.size || current.mtimeNs !== entry.mtimeNs) {
              throw Object.assign(new Error('磁盘上的代码文件已变化，请重新打开目录。'), { code: 'CODEBASE_CHANGED' })
            }
            await writeFileAtomic(entry.fullPath, value.content, { mode: entry.mode & 0o777 || 0o644 })
            const next = await lstat(entry.fullPath, { bigint: true })
            entry.dev = next.dev
            entry.ino = next.ino
            entry.size = next.size
            entry.mtimeNs = next.mtimeNs
            return { status: 'ok', fileId: entry.fileId, bytes }
          } catch (error) {
            return fail(error)
          }
        })
        const tail = run.then(() => undefined, () => undefined)
        writeQueues.set(queueKey, tail)
        tail.finally(() => {
          if (writeQueues.get(queueKey) === tail) writeQueues.delete(queueKey)
        })
        return await run
      } catch (error) {
        return fail(error)
      }
    },

    async close(value) {
      if (value && typeof value === 'object' && typeof value.handle === 'string') grants.delete(value.handle)
      return { status: 'ok' }
    },
  }
}
