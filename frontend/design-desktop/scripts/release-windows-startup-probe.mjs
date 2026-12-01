// Executed by the verified published EXE with ELECTRON_RUN_AS_NODE. Diagnose the
// release's own workspace-root and SQLite startup APIs in a disposable second profile.
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const [resources, profile] = process.argv.slice(2)
const facts = { step: 'load_published_modules' }
let done = false
try {
  const src = path.join(resources, 'app.asar', 'src')
  const { WorkspaceRoots } = await import(pathToFileURL(path.join(src, 'workspace-roots.mjs')))
  const { Sidecar } = await import(pathToFileURL(path.join(src, 'sidecar.mjs')))
  await mkdir(profile, { recursive: true })
  await writeFile(path.join(profile, 'workspace-selection-v1.json'), '{"version":1,"kind":"default"}\n')
  const roots = new WorkspaceRoots({
    profileRoot: profile,
    dialog: { showMessageBox: async () => { facts.askedForWorkspace = true; return { response: 2 } } },
    probe: async ({ recoveryDir, workspaceDb, catalogDb }) => {
      facts.step = 'launch_published_sidecar'
      const sidecar = new Sidecar(path.join(resources, 'sidecar', 'futureox-design-desktop-backend.exe'), recoveryDir, { workspaceDb, catalogDb })
      try {
        for (const method of ['health', 'workspace.list', 'catalog.list']) {
          facts.step = method
          const reply = await sidecar.request(method, {})
          if (method === 'health') { facts.protocol = reply.protocolVersion; facts.transfer = reply.documentTransferVersion }
          else if (reply?.status === 'error') throw Object.assign(new Error(method), { code: reply.code })
          facts[method] = 'passed'
        }
      } catch (error) {
        facts.requestErrorCode = /^[A-Z_]{1,50}$/.test(error?.code) ? error.code : 'UNKNOWN'
        throw error
      } finally { await sidecar.stop() }
    },
  })
  facts.step = 'initialize_workspace_root'
  await roots.initialize()
  facts.step = 'read_saved_default'
  facts.savedDefault = (await roots.saved())?.kind === 'default'
  facts.step = 'prepare_workspace'
  const prepared = await roots.prepare()
  facts.prepared = prepared.kind === 'default'
  facts.step = 'startup'
  done = !!await roots.startup({ isolated: false })
} catch (error) {
  facts.errorType = /^[a-z0-9_]+$/i.test(error?.name) ? error.name : 'Error'
  facts.errorCode = /^[a-z0-9_]+$/i.test(error?.code) ? error.code : null
}
process.stdout.write(JSON.stringify({ ...facts, completed: done }) + '\n')
