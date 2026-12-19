import { PluginApiError } from './errors'
import { PLUGIN_LIMITS } from './limits'
import { parseSketchResourceReference } from './sketch-resources'

/** One process request delegated by the offline Sketch shim. The renderer
 * never supplies a host path: only package resource tokens are executable. */
export type SketchProcessRequest = {
  file: string
  args: string[]
  cwd?: string
  timeoutMs?: number
  input?: string
  encoding?: string
}

export type SketchProcessResult = { status: number; stdout: string; stderr: string }
export type SketchProcessRunner = (request: SketchProcessRequest) => SketchProcessResult

type NodeProcess = {
  execPath?: string
  platform?: string
  env?: Record<string, string | undefined>
  versions?: { electron?: string }
  getBuiltinModule?: (id: string) => unknown
}
type NodePath = { join: (...parts: string[]) => string; dirname: (value: string) => string }
type NodeFs = {
  mkdtempSync: (prefix: string) => string
  mkdirSync: (path: string, options?: { recursive?: boolean }) => void
  writeFileSync: (path: string, data: Uint8Array, options?: { mode?: number }) => void
  rmSync: (path: string, options?: { recursive?: boolean; force?: boolean }) => void
}
type NodeOs = { tmpdir: () => string }
type NodeChild = {
  spawnSync: (file: string, args: string[], options: Record<string, unknown>) => {
    status?: number | null
    stdout?: string | Uint8Array
    stderr?: string | Uint8Array
    error?: Error
  }
}

function nodeModules() {
  const proc = (globalThis as { process?: NodeProcess }).process
  if (!proc || typeof proc.getBuiltinModule !== 'function' || proc.versions?.electron) return null
  try {
    const child = proc.getBuiltinModule('node:child_process') as NodeChild | undefined
    const fs = proc.getBuiltinModule('node:fs') as NodeFs | undefined
    const os = proc.getBuiltinModule('node:os') as NodeOs | undefined
    const path = proc.getBuiltinModule('node:path') as NodePath | undefined
    if (!child || !fs || !os || !path) return null
    return { proc, child, fs, os, path }
  } catch { return null }
}

function resourceName(request: SketchProcessRequest, resources: ReadonlyMap<string, Uint8Array> | undefined) {
  const name = parseSketchResourceReference(request.file)
  if (!name || !resources?.has(name))
    throw new PluginApiError('process_denied', 'Only files bundled in Contents/Resources may be executed')
  return name
}

function baseEnvironment(proc: NodeProcess) {
  const keep = ['PATH', 'Path', 'SystemRoot', 'SYSTEMROOT', 'ComSpec', 'PATHEXT', 'TEMP', 'TMP', 'HOME', 'USERPROFILE']
  const env: Record<string, string> = { FUTUREOX_PLUGIN_RESOURCE: '1' }
  for (const key of keep) {
    const value = proc.env?.[key]
    if (typeof value === 'string') env[key] = value
  }
  return env
}

function scriptKind(bytes: Uint8Array, name: string): 'node' | 'shell' | 'binary' {
  const firstLine = new TextDecoder().decode(bytes.subarray(0, Math.min(bytes.length, 160))).split(/\r?\n/, 1)[0] ?? ''
  if (/^\s*#!.*\bnode(?:js)?\b/i.test(firstLine) || /\.(?:cjs|mjs|js)$/i.test(name)) return 'node'
  if (/^\s*#!.*\/(?:ba|z|da)?sh\b/i.test(firstLine)) return 'shell'
  return 'binary'
}

/** Node/Vitest fallback for the offline host. Production Electron uses the
 * host-owned desktop runner instead; browsers have no Node builtins and fail closed. */
export function runSketchProcess(
  request: SketchProcessRequest,
  resources: ReadonlyMap<string, Uint8Array> | undefined,
): SketchProcessResult {
  const name = resourceName(request, resources)
  const bytes = resources?.get(name)
  if (!bytes) throw new PluginApiError('not_found', 'Sketch package resource is missing')
  const modules = nodeModules()
  if (!modules) throw new PluginApiError('unsupported_api', 'Plugin process execution requires the desktop host')
  const { proc, child, fs, os, path } = modules
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'futureox-plugin-resource-'))
  try {
    for (const [key, value] of resources ?? []) {
      const target = path.join(dir, ...key.split('/'))
      const parent = path.dirname(target)
      if (parent && parent !== dir) fs.mkdirSync(parent, { recursive: true })
      fs.writeFileSync(target, value, { mode: 0o700 })
    }
    const executable = path.join(dir, ...name.split('/'))
    const kind = scriptKind(bytes, name)
    let file = executable
    let args = request.args.map(String)
    if (kind === 'node') {
      file = proc.execPath ?? 'node'
      args = [executable, ...args]
    } else if (kind === 'shell') {
      file = proc.platform === 'win32' ? proc.env?.ComSpec ?? 'cmd.exe' : '/bin/sh'
      args = proc.platform === 'win32'
        ? ['/d', '/s', '/c', `"${executable}" ${args.join(' ')}`]
        : [executable, ...args]
    }
    const timeout = Math.min(PLUGIN_LIMITS.runtimeMs, Math.max(100, Math.floor(request.timeoutMs ?? PLUGIN_LIMITS.runtimeMs)))
    const result = child.spawnSync(file, args, {
      cwd: path.dirname(executable), env: baseEnvironment(proc), encoding: 'utf8', timeout,
      maxBuffer: PLUGIN_LIMITS.zipUncompressedBytes, input: request.input,
      windowsHide: true, shell: false,
    })
    if (result.error) throw new PluginApiError('process_failed', result.error.message.slice(0, 500))
    const text = (value: string | Uint8Array | undefined) =>
      typeof value === 'string' ? value : value ? new TextDecoder().decode(value) : ''
    return { status: result.status ?? 1, stdout: text(result.stdout), stderr: text(result.stderr) }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}
