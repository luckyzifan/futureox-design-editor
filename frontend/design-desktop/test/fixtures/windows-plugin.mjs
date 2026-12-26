import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

let compiled
export function windowsPlugin() {
  if (compiled) return compiled
  const compiler = path.join(process.env.SystemRoot, 'Microsoft.NET', 'Framework', 'v4.0.30319', 'csc.exe')
  const source = fileURLToPath(new URL('./WindowsPlugin.cs', import.meta.url))
  const dir = mkdtempSync(path.join(tmpdir(), 'win-plugin-test-'))
  try {
    const out = path.join(dir, 'fixture.exe')
    execFileSync(compiler, ['/nologo', '/noconfig', '/target:exe', '/platform:anycpu',
      '/reference:System.dll', '/reference:System.Web.Extensions.dll', '/out:' + out, source],
      { cwd: dir, windowsHide: true, timeout: 30000 })
    compiled = readFileSync(out)
    return compiled
  } finally { rmSync(dir, { recursive: true, force: true }) }
}
