// Cross-platform command resolution shared by repository runners. On Windows,
// npm-installed CLIs are .cmd shims that CreateProcess cannot start, so resolve
// the real executable first (bun ships bun.exe beside bun.cmd). A .cmd shim is
// only used through cmd.exe when no executable variant exists, and arguments
// that cmd.exe would expand (percent signs, newlines) are rejected instead of
// being silently mangled.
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
  const searchPath = env.PATH ?? Object.entries(env).find(([name]) => name.toLowerCase() === 'path')?.[1] ?? ''
  const directories = searchPath.split(path.delimiter).filter(Boolean)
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

/** The argv to spawn for one command. Exported so tests can inspect it. */
export function spawnPlan(command, args, { env = process.env, platform = process.platform } = {}) {
  const resolved = resolveCommand(command, { env, platform })
  if (platform !== 'win32') return { command: resolved, args, shell: false }
  if (!BATCH.has(path.extname(resolved).toLowerCase())) return { command: resolved, args, shell: false }
  const line = [resolved, ...args].map(quoteForCmd).join(' ')
  // cmd.exe /s /c strips one outermost pair of quotes; windowsVerbatimArguments
  // prevents libuv from backslash-escaping the inner quotes into \"...\".
  return {
    command: env.ComSpec ?? 'cmd.exe',
    args: ['/d', '/s', '/c', `"${line}"`],
    shell: false,
    windowsVerbatimArguments: true,
  }
}
