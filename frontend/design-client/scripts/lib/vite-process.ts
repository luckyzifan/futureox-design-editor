/** Vite 8.4.2 dev-server subprocess launcher.
 *
 * Hosting or spawning Vite under Bun 1.4 intermittently corrupts
 * `vite:import-analysis` results for valid TS files. Verification scripts keep
 * the dev server on Node even when the outer script is started by Bun. When
 * the script already runs under Node (`node scripts/...`), process.execPath is
 * that Node binary; from Bun, use `FUTUREOX_VITE_NODE` or `node` on PATH.
 */
import { spawn, type ChildProcess, type SpawnOptions } from 'node:child_process'
import { basename } from 'node:path'

export const VITE_ENTRY = 'node_modules/vite/bin/vite.js'
export const VITE_SERVER_ARGS = ['--host', '127.0.0.1', '--port', '0', '--strictPort'] as const

export function viteNodeExecutable(
  env: NodeJS.ProcessEnv = process.env,
  execPath: string = process.execPath,
  platform: NodeJS.Platform = process.platform,
): string {
  if (env.FUTUREOX_VITE_NODE) return env.FUTUREOX_VITE_NODE
  const current = basename(execPath).toLowerCase()
  if (current === 'node' || current === 'node.exe') return execPath
  return platform === 'win32' ? 'node.exe' : 'node'
}

export function viteServerArgs(extra: readonly string[] = []): string[] {
  return [VITE_ENTRY, ...VITE_SERVER_ARGS, ...extra]
}

export function viteSpawnCommand(
  extra: readonly string[] = [],
  env: NodeJS.ProcessEnv = process.env,
  execPath: string = process.execPath,
  platform: NodeJS.Platform = process.platform,
): { command: string; args: string[] } {
  return { command: viteNodeExecutable(env, execPath, platform), args: viteServerArgs(extra) }
}

export function spawnViteServer(options: SpawnOptions = {}, extraArgs: readonly string[] = []): ChildProcess {
  const { command, args } = viteSpawnCommand(extraArgs)
  return spawn(command, args, options)
}
