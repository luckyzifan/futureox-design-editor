// Compare the SQLite path received from Electron with the extended spelling of
// the same test-owned Windows file using the released, hash-verified binary.
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { Sidecar } from '../src/sidecar.mjs'

const [executable, output, summary] = process.argv.slice(2)
if (process.platform !== 'win32') throw new Error('The published Windows sidecar requires a native Windows host')
const root = await realpath(await mkdtemp(path.join(output, 'workspace-paths-')))
try {
  const recovery = path.join(root, 'recovery')
  await mkdir(recovery)
  const workspace = path.join(root, 'workspace.sqlite3')
  const catalog = path.join(root, 'catalog.sqlite3')
  const results = { sameParent: await realpath(root) === await realpath(path.toNamespacedPath(root)), runs: {} }
  const checkpoint = () => writeFile(summary, JSON.stringify(results, null, 2))
  for (const [spelling, workspaceDb] of [['normal', workspace], ['extended', path.toNamespacedPath(workspace)], ['normalReopen', workspace]]) {
    const facts = results.runs[spelling] = {}
    await checkpoint()
    const sidecar = new Sidecar(executable, recovery, { workspaceDb, catalogDb: catalog, timeoutMs: 6000 })
    try {
      for (const method of ['health', 'workspace.list', 'catalog.list']) {
        try {
          const reply = await sidecar.request(method)
          facts[method] = method === 'health' ? { protocol: reply.protocolVersion, transfer: reply.documentTransferVersion } : 'passed'
        } catch (error) {
          facts[method] = /^[A-Z_]{1,50}$/.test(error?.code) ? error.code : 'UNKNOWN_ERROR'
        }
        await checkpoint()
      }
    } finally {
      facts.reaped = await sidecar.stop()
      await checkpoint()
    }
  }
} finally {
  await rm(root, { recursive: true, force: true })
}
