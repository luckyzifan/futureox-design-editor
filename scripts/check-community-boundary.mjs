// SPDX-License-Identifier: AGPL-3.0-only
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { isMainScript } from './lib/invoked.mjs'

// Read the index rather than worktree bytes. A file staged and then locally
// edited must still be checked in the form that would become public.
const reserved = /(^|\/)(commercial|private-product|proprietary|license-keys|futureox-design-(pro|enterprise))(\/|$)/i
const marker = [
  'SPDX-License-Identifier:[[:space:]]*LicenseRef-Futureox-(Commercial|Proprietary)',
  '(github[.]com[/:]luckyzifan/|@futureox/)(futureox-)?design-(pro|enterprise)([^[:alnum:]_-]|$)',
].join('|')

export function communityBoundary(root) {
  const paths = new Set()
  function read(args, allowEmpty = false) {
    const result = spawnSync('git',args,{cwd:root,encoding:'utf8',maxBuffer:16*1024*1024})
    if (allowEmpty && result.status===1) return []
    if (result.status!==0) throw new Error('Cannot check staged community files')
    return result.stdout.split('\0').filter(Boolean)
  }
  for (const file of read(['ls-files','--cached','-z'])) {
    if (reserved.test(file)) paths.add(file)
  }
  const marked=read(['grep','--cached','-I','-i','-l','-z','-E',marker,'--',
    '*.ts','*.tsx','*.css','*.rs','*.js','*.mjs','*.cjs','*.py','*.cpp','*.c','*.h',
    '*.wgsl','*.swift','*.kt','*.toml','*.json','*.lock','.gitmodules','*.sh','*.ps1',
    ':(exclude)**/vendor/**',':(exclude)**/third-party-notices/**'], true)
  for (const file of marked) paths.add(file)
  return [...paths].sort()
}

if (isMainScript(import.meta.url)) {
  const rejected = communityBoundary(fileURLToPath(new URL('..',import.meta.url)))
  if (rejected.length) {
    console.error('Commercial-only paths, license markers or dependencies found. Remove private content before publishing.')
    process.exitCode=1
  } else console.log('Community publication boundary passed.')
}
