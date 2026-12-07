// Spawn a build tool without a shell. On Windows, npm-installed CLIs are .cmd
// shims that CreateProcess cannot start, so resolve the real executable first
// (bun ships bun.exe beside bun.cmd). A .cmd shim is only used through cmd.exe
// when no executable variant exists, and arguments that cmd.exe would expand
// (percent signs) are rejected instead of silently mangled.
import { spawnSync } from 'node:child_process'
import { existsSync, statSync } from 'node:fs'
import path from 'node:path'

const BATCH = new Set(['.cmd', '.bat'])

export function executableSuffixes(env = process.env) {
  const declared = (env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD')
    .split(';')
    .filter(Boolean)
    .map(value => value.toLowerCase())
  // Executable variants first: they run without cmd.exe and never expand %.
  return [...new Set(['.exe', '.com', ...declared, ''])]
}

export function resolveCommand(command, { env = process.env, platform = process.platform } = {}) {
  if (platform !== 'win32' || path.extname(command) || command.includes('/') || command.includes('\\')) return command
  const directories = (env.PATH ?? '').split(path.delimiter).filter(Boolean)
  const candidates = executableSuffixes(env).map(suffix => command + suffix)
  for (const directory of directories) {
    for (const candidate of candidates) {
      const full = path.join(directory, candidate)
      try {
        if (existsSync(full) && statSync(full).isFile()) return full
      } catch {
        /* an unreadable PATH entry cannot satisfy the lookup */
      }
    }
  }
  return command
}

export function quoteForCmd(value) {
  if (/[%\r\n]/.test(value)) {
    throw new Error(`Refusing to pass "${value}" through cmd.exe: percent signs and newlines would be expanded or split`)
  }
  return `"${value.replaceAll('"', '""')}"`
}

/** The argv to spawn for one build command. Exported so tests can inspect it. */
export function spawnPlan(command, args, { env = process.env, platform = process.platform } = {}) {
  const resolved = resolveCommand(command, { env, platform })
  if (platform !== 'win32') return { command: resolved, args, shell: false }
  const extension = path.extname(resolved).toLowerCase()
  if (!BATCH.has(extension)) return { command: resolved, args, shell: false }
  const line = [resolved, ...args].map(quoteForCmd).join(' ')
  return { command: env.ComSpec ?? 'cmd.exe', args: ['/d', '/s', '/c', line], shell: false }
}

export function runBuildCommand(command, args, cwd, { env = process.env, platform = process.platform, spawn = spawnSync } = {}) {
  const plan = spawnPlan(command, args, { env, platform })
  const child = spawn(plan.command, plan.args, { cwd, stdio: 'inherit', shell: false, env })
  if (child.error) throw child.error
  if (child.status !== 0) throw new Error(`${command} failed (${child.status ?? child.signal})`)
  return child
}