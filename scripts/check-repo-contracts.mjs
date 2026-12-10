import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const CLIENT_NODE_ALLOWLIST = new Set([
  'frontend/design-client/src/browser-test-launch.ts',
  'frontend/design-client/src/design-ai/comparison-fixtures.ts',
  'frontend/design-client/src/font-test-fixtures.ts',
  'frontend/design-client/src/kernel/camera-handoff-kernel-setup.ts',
  'frontend/design-client/src/kernel/gpu/renderer-regression-cases.ts',
  'frontend/design-client/src/kernel/gpu/renderer-test-plan.mjs',
  'frontend/design-client/src/kernel/gpu/renderer-test-types.mjs',
  'frontend/design-client/src/kernel/gpu/translation-regression-cases.ts',
  'frontend/design-client/src/kernel/pan-zoom-retained-swap.preload.mjs',
  'frontend/design-client/src/kernel/pointer-up-e2e-bench.measure.ts',
  'frontend/design-client/src/test-setup.ts',
])

const PACKAGED_ONLY_ELECTRON_RUNNERS = new Set([
  'frontend/design-client/scripts/check-design-system-ui.ts',
  'frontend/design-client/scripts/check-first-frame.ts',
  'frontend/design-desktop/scripts/benchmark-desktop.mjs',
  'frontend/design-desktop/scripts/lib/full-packaged-gui-journey.mjs',
  'frontend/design-desktop/scripts/release-desktop-session.mjs',
  'frontend/design-desktop/scripts/signed-package-autosave.mjs',
  'frontend/design-desktop/test/packaged-local-mcp.mjs',
])

const IGNORED_DIRS = new Set(['node_modules', '.git', 'dist', 'target', 'release', 'vendor', 'public', 'third-party-notices', 'licenses'])

function tomlSectionLines(text, section) {
  const out = []
  let active = false
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    const header = /^\[([^\]]+)\]$/.exec(line)
    if (header) {
      active = header[1].trim() === section
      continue
    }
    if (active) out.push(line)
  }
  return out
}

function parseVersion(text) {
  const match = /^(\d+)(?:\.(\d+))?(?:\.(\d+))?$/.exec(String(text).trim())
  if (!match) return null
  return [Number(match[1]), Number(match[2] ?? 0), Number(match[3] ?? 0)]
}

function compareVersions(a, b) {
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1
  }
  return 0
}

// Cargo caret/tilde/exact satisfaction for plain `x`, `x.y`, `x.y.z` versions.
// Returns true/false, or null when the requirement uses an unsupported operator
// so the caller can fail closed instead of silently skipping the check.
function satisfiesRequirement(requirement, version) {
  let text = String(requirement).trim()
  let mode = 'caret'
  if (text.startsWith('=')) { mode = 'exact'; text = text.slice(1).trim() }
  else if (text.startsWith('^')) { mode = 'caret'; text = text.slice(1).trim() }
  else if (text.startsWith('~')) { mode = 'tilde'; text = text.slice(1).trim() }
  else if (text === '*') return true
  if (!/^\d+(?:\.\d+){0,2}$/.test(text)) return null
  const parts = text.split('.').map(Number)
  const lower = [...parts, 0, 0].slice(0, 3)
  const actual = parseVersion(version)
  if (!actual) return null
  if (mode === 'exact') return compareVersions(actual, lower) === 0
  if (compareVersions(actual, lower) < 0) return false
  let upper
  if (mode === 'tilde') {
    upper = parts.length === 1 ? [parts[0] + 1, 0, 0] : [parts[0], parts[1] + 1, 0]
  } else if (parts.length === 1) {
    upper = [parts[0] + 1, 0, 0]
  } else if (parts[0] !== 0) {
    upper = [parts[0] + 1, 0, 0]
  } else if (parts.length === 3 && parts[1] === 0) {
    upper = [0, 0, parts[2] + 1]
  } else {
    upper = [0, parts[1] + 1, 0]
  }
  return compareVersions(actual, upper) < 0
}

function walkFiles(root, relDir) {
  const start = path.join(root, relDir)
  if (!existsSync(start)) return []
  const out = []
  const stack = [start]
  while (stack.length > 0) {
    const dir = stack.pop()
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (IGNORED_DIRS.has(entry.name)) continue
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) stack.push(full)
      else if (entry.isFile()) out.push(path.relative(root, full).split(path.sep).join('/'))
    }
  }
  return out.sort()
}

function listTrackedFiles(root) {
  try {
    const out = execFileSync('git', ['ls-files'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
    return out.split('\n').filter(Boolean)
  } catch {
    return null
  }
}

export function checkRepoContracts(repoRoot) {
  const root = path.resolve(repoRoot)
  const violations = []
  const add = (rule, file, message) => violations.push({ rule, file, message })

  // 1. Web/Electron shared core boundary: design-client runtime code cannot import Electron or Node builtins.
  const clientImportRe = /(?:import\s+(?:[^'"]+from\s+)?|require\s*\(\s*)['"](electron|node:[^'"]+|fs|path|child_process|better-sqlite3|sqlite3)['"]/g
  for (const rel of walkFiles(root, 'frontend/design-client/src')) {
    if (!/\.(?:ts|tsx|js|mjs)$/.test(rel) || rel.includes('.test.') || CLIENT_NODE_ALLOWLIST.has(rel)) continue
    const content = readFileSync(path.join(root, rel), 'utf8')
    const hit = content.match(clientImportRe)
    if (hit) add('client-runtime-boundary', rel, `Forbidden runtime import in shared client core: ${hit[0]}`)
  }

  // 2. MCP thin-adapter boundary: design-mcp/src cannot import design-client, React, Electron, or SQLite.
  const mcpForbiddenRe = /(?:from|import\s*\(|require\s*\()\s*['"]([^'"]*(?:design-client|react|electron|sqlite3)[^'"]*)['"]/g
  for (const rel of walkFiles(root, 'frontend/design-mcp/src')) {
    if (!/\.(?:mjs|js|ts)$/.test(rel)) continue
    const content = readFileSync(path.join(root, rel), 'utf8')
    const hit = content.match(mcpForbiddenRe)
    if (hit) add('mcp-thin-adapter-boundary', rel, `Forbidden import in MCP adapter: ${hit[0]}`)
  }

  // 3. Rust SQLite durability pragmas in workspace.rs and plugin_storage.rs.
  for (const rel of [
    'design-studio/crates/design-desktop-backend/src/workspace.rs',
    'design-studio/crates/design-desktop-backend/src/plugin_storage.rs',
  ]) {
    const full = path.join(root, rel)
    if (!existsSync(full)) continue
    const content = readFileSync(full, 'utf8')
    for (const required of ['PRAGMA journal_mode=WAL', 'PRAGMA synchronous=FULL', 'BEGIN IMMEDIATE']) {
      if (!content.includes(required)) {
        add('sqlite-durability-boundary', rel, `Missing required SQLite durability statement: ${required}`)
      }
    }
  }

  // 4. Electron runner freshness & cleanup hygiene.
  const scriptRoots = ['frontend/design-desktop/scripts', 'frontend/design-desktop/test', 'frontend/design-client/scripts']
  for (const dir of scriptRoots) {
    for (const rel of walkFiles(root, dir)) {
      if (!/\.(?:mjs|cjs|js|ts|tsx)$/.test(rel)) continue
      const content = readFileSync(path.join(root, rel), 'utf8')
      if (!/_electron\s*\.\s*launch\b|electron\s*\.\s*launch\b/.test(content)) continue
      if (!PACKAGED_ONLY_ELECTRON_RUNNERS.has(rel)) {
        if (!/\b(?:assertCurrentDesktopBuild|buildInputs)\b/.test(content)) {
          add('electron-runner-freshness', rel, 'Local Electron runner must verify build freshness via assertCurrentDesktopBuild or buildInputs')
        }
      }
      const hasCleanup =
        /\b(?:createTestScratch|closeTestElectron|stopTestTree|ownedMkdtemp)\b/.test(content) ||
        (/\bfinally\s*\{/.test(content) && /\.close\s*\(\s*\)/.test(content))
      if (!hasCleanup) {
        add('electron-runner-cleanup', rel, 'Electron runner must isolate/clean up temp state and close Electron in finally')
      }
    }
  }

  // 5. Real Electron E2E scripts and desktop tests cannot mock window.coreDesktop or fake BrowserWindow.
  for (const dir of ['frontend/design-client/scripts', 'frontend/design-desktop/test', 'frontend/design-desktop/scripts']) {
    for (const rel of walkFiles(root, dir)) {
      if (!/electron/i.test(path.basename(rel)) || !/\.(?:mjs|js|ts|tsx)$/.test(rel)) continue
      const content = readFileSync(path.join(root, rel), 'utf8')
      if (/(?:vi\.stubGlobal|Object\.defineProperty)\s*\([^)]*coreDesktop/.test(content) ||
          /window\.coreDesktop\s*=\s*\{/.test(content) ||
          /class\s+FakeBrowserWindow\b|mockBrowserWindow\b/.test(content)) {
        add('electron-test-no-mock-bridge', rel, 'Electron E2E script/test must not mock window.coreDesktop or fake BrowserWindow')
      }
    }
  }

  // 6. Tracked build/report artifact hygiene (when inside a git repo).
  const tracked = listTrackedFiles(root)
  if (tracked) {
    for (const rel of tracked) {
      if (/^(?:test-results|playwright-report)\//.test(rel) ||
          /(?:^|\/)(?:target)\//.test(rel) ||
          (/^frontend\/[^/]+\/dist\//.test(rel))) {
        add('no-tracked-build-artifacts', rel, 'Build or test-report artifact must not be tracked in git')
      }
    }
  }

  // 7. No leaked secrets or machine-local paths in agent rules, workflows, root docs, and repo/desktop scripts.
  const secretRe = /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----|\bghp_[A-Za-z0-9]{30,}\b|\bsk-[A-Za-z0-9]{24,}\b/
  const localPathRe = /(?:\/Users\/[A-Za-z0-9._-]+\/|\/home\/[A-Za-z0-9._-]+\/|[A-Z]:\\Users\\[A-Za-z0-9._-]+\\)/
  const hygieneFiles = [
    ...walkFiles(root, '.agents'),
    ...walkFiles(root, '.github'),
    ...walkFiles(root, 'scripts'),
    ...walkFiles(root, 'frontend/design-desktop/scripts'),
  ]
  for (const name of readdirSync(root, { withFileTypes: true })) {
    if (name.isFile() && name.name.endsWith('.md')) hygieneFiles.push(name.name)
  }
  const uniqueHygiene = [...new Set(hygieneFiles)].sort()
  for (const rel of uniqueHygiene) {
    if (rel === 'scripts/check-repo-contracts.mjs' || rel === 'scripts/repo-contracts.test.mjs') continue
    const full = path.join(root, rel)
    if (!existsSync(full)) continue
    const content = readFileSync(full, 'utf8')
    if (secretRe.test(content)) add('no-leaked-secrets', rel, 'Detected potential private key or API token')
    if (localPathRe.test(content)) add('no-machine-local-paths', rel, 'Detected machine-local user path (/Users/, /home/, or C:\\Users\\)')
  }

  // 8. Markdown relative .md link integrity (outside historical docs/verification and vendored trees).
  const mdFiles = (tracked ?? [
    ...readdirSync(root, { withFileTypes: true }).filter(e => e.isFile() && e.name.endsWith('.md')).map(e => e.name),
    ...walkFiles(root, 'docs'),
    ...walkFiles(root, '.agents'),
    ...walkFiles(root, '.github'),
    ...walkFiles(root, 'frontend'),
    ...walkFiles(root, 'design-studio'),
    ...walkFiles(root, 'testing'),
  ]).filter(rel =>
    rel.endsWith('.md') &&
    !rel.startsWith('docs/verification/') &&
    !/(?:^|\/)(?:third-party-notices|licenses|vendor|public)\//i.test(rel) &&
    existsSync(path.join(root, rel)),
  )
  const linkRe = /\[[^\]]*\]\(([^)#\s]+)/g
  for (const rel of [...new Set(mdFiles)].sort()) {
    const stripped = readFileSync(path.join(root, rel), 'utf8').replace(/```[\s\S]*?```/g, '')
    for (const match of stripped.matchAll(linkRe)) {
      const target = match[1]
      if (/^(?:https?:|mailto:|file:|#)/i.test(target) || !target.endsWith('.md')) continue
      const resolved = path.resolve(root, path.dirname(rel), target)
      if (!existsSync(resolved)) {
        add('markdown-relative-links', rel, `Broken relative Markdown link: ${target}`)
      }
    }
  }

  // 9. Skill frontmatter validity when .agents/skills exists.
  for (const rel of walkFiles(root, '.agents/skills')) {
    if (path.basename(rel) !== 'SKILL.md') continue
    const content = readFileSync(path.join(root, rel), 'utf8')
    const fm = content.match(/^---\r?\n([\s\S]*?)\r?\n---/)
    if (!fm) {
      add('skill-frontmatter-contract', rel, 'SKILL.md must start with YAML frontmatter (--- ... ---)')
      continue
    }
    const body = fm[1]
    if (!/^name:\s*\S+/m.test(body)) add('skill-frontmatter-contract', rel, 'SKILL.md frontmatter missing non-empty name')
    if (!/^description:\s*\S+/m.test(body)) add('skill-frontmatter-contract', rel, 'SKILL.md frontmatter missing non-empty description')
  }

  // 10. Pure kernel policy & diagnostic modules must not pull in React or React-coupled presentation modules.
  const pureKernelFiles = [
    'frontend/design-client/src/kernel/render-policy.ts',
    'frontend/design-client/src/kernel/render-flag-policy.ts',
    'frontend/design-client/src/kernel/render-quality.ts',
    'frontend/design-client/src/kernel/render-diagnostics.ts',
  ]
  const reactImportRe = /(?:import\s+[^'"]+from\s+|import\s*\(\s*)['"](?:react|react-dom|\.\.?\/(?:.*\/)?(?:presentation|tile-preview))['"]/
  for (const rel of pureKernelFiles) {
    const full = path.join(root, rel)
    if (!existsSync(full)) continue
    const content = readFileSync(full, 'utf8')
    if (reactImportRe.test(content)) {
      add('pure-policy-no-react', rel, 'Pure kernel policy/diagnostics module must not import react or React-coupled presentation modules')
    }
  }

  // 11. Vendored crates.io patch must satisfy the workspace semver requirement and
  // futureox-design-kernel must link the patched local moxcms (no silent bypass).
  const workspaceManifest = path.join(root, 'design-studio/Cargo.toml')
  const vendorManifest = path.join(root, 'vendor/moxcms/Cargo.toml')
  const cargoLock = path.join(root, 'design-studio/Cargo.lock')
  if (existsSync(workspaceManifest)) {
    const workspaceText = readFileSync(workspaceManifest, 'utf8')
    const dependencyLine = tomlSectionLines(workspaceText, 'workspace.dependencies')
      .find(line => /^moxcms\s*=/.test(line))
    const requirement = dependencyLine
      ? (/\bversion\s*=\s*"([^"]+)"/.exec(dependencyLine) ?? /^moxcms\s*=\s*"([^"]+)"/.exec(dependencyLine))?.[1] ?? null
      : null
    const patchLine = tomlSectionLines(workspaceText, 'patch.crates-io')
      .find(line => /^moxcms\s*=/.test(line))
    const patchPath = patchLine ? /\bpath\s*=\s*"([^"]+)"/.exec(patchLine)?.[1] ?? null : null
    if (patchLine && !patchPath) {
      add('vendored-patch-semver', 'design-studio/Cargo.toml', 'moxcms [patch.crates-io] entry must be a path patch')
    }
    if (requirement && patchPath) {
      const resolvedPatch = path.resolve(root, 'design-studio', patchPath)
      if (!resolvedPatch.startsWith(root + path.sep)) {
        add('vendored-patch-semver', 'design-studio/Cargo.toml', 'moxcms patch path must stay inside the repository')
      } else if (existsSync(vendorManifest)) {
        const vendorText = readFileSync(vendorManifest, 'utf8')
        const vendorVersion = tomlSectionLines(vendorText, 'package')
          .map(line => /^version\s*=\s*"([^"]+)"/.exec(line)?.[1])
          .find(Boolean) ?? null
        const satisfied = vendorVersion ? satisfiesRequirement(requirement, vendorVersion) : null
        if (!vendorVersion || satisfied === null) {
          add('vendored-patch-semver', 'vendor/moxcms/Cargo.toml', 'Cannot verify the vendored moxcms version against the workspace requirement')
        } else if (!satisfied) {
          add('vendored-patch-semver', 'vendor/moxcms/Cargo.toml', `Vendored moxcms ${vendorVersion} no longer satisfies workspace requirement "${requirement}"; the path patch would be bypassed`)
        } else if (existsSync(cargoLock)) {
          const lockText = readFileSync(cargoLock, 'utf8')
          const blocks = lockText.split(/^\[\[package\]\]$/m).slice(1)
          const moxcmsBlocks = blocks
            .map(block => ({
              version: /^version\s*=\s*"([^"]+)"/m.exec(block)?.[1] ?? '',
              source: /^source\s*=\s*"([^"]+)"/m.exec(block)?.[1] ?? null,
              isMoxcms: /^name\s*=\s*"moxcms"$/m.test(block),
            }))
            .filter(block => block.isMoxcms)
          if (!moxcmsBlocks.some(block => block.version === vendorVersion && block.source === null)) {
            add('vendored-patch-semver', 'design-studio/Cargo.lock', `Cargo.lock must resolve moxcms ${vendorVersion} to the vendored path patch`)
          }
          for (const block of moxcmsBlocks) {
            if (block.source !== null && satisfiesRequirement(requirement, block.version) === true) {
              add('vendored-patch-semver', 'design-studio/Cargo.lock', `Registry moxcms ${block.version} satisfies "${requirement}", so the vendored patch can be bypassed`)
            }
          }
          const kernelBlock = blocks.find(block => /^name\s*=\s*"futureox-design-kernel"$/m.test(block))
          if (kernelBlock) {
            const kernelDeps = /^dependencies\s*=\s*\[([\s\S]*?)\]/m.exec(kernelBlock)
            const moxcmsDependency = kernelDeps
              ? [...kernelDeps[1].matchAll(/"([^"]+)"/g)].map(match => match[1]).find(name => name === 'moxcms' || name.startsWith('moxcms '))
              : undefined
            if (!moxcmsDependency) {
              add('vendored-patch-semver', 'design-studio/Cargo.lock', 'futureox-design-kernel must depend on moxcms')
            } else if (moxcmsDependency.includes(' ')) {
              const pinned = moxcmsDependency.slice('moxcms '.length)
              if (pinned !== vendorVersion) {
                add('vendored-patch-semver', 'design-studio/Cargo.lock', `futureox-design-kernel resolves moxcms ${pinned} instead of the vendored ${vendorVersion}`)
              }
            }
          }
        }
      }
    }
  }

  // 12. Documentation hygiene: no corrupted control characters in Markdown and
  // no duplicated rows in the Figma plugin coverage table. Both shipped as real
  // defects; a form-feed or NUL silently breaks copy-paste commands, and a
  // duplicated row lets the table claim two different states for one member.
  const corruptedDocRe = /[\u0000\u000c\ufffd]/
  for (const rel of [
    'README.md', 'README.zh-CN.md', 'CONTRIBUTING.md',
    ...walkFiles(root, 'docs'), ...walkFiles(root, 'testing'),
  ]) {
    if (!rel.endsWith('.md')) continue
    const full = path.join(root, rel)
    if (!existsSync(full)) continue
    const content = readFileSync(full, 'utf8')
    if (corruptedDocRe.test(content)) {
      add('docs-control-characters', rel, 'Markdown must not contain NUL, form-feed (0x0C), or replacement characters')
    }
  }
  const pluginHostDoc = path.join(root, 'docs/FIGMA_PLUGIN_HOST_V1.md')
  if (existsSync(pluginHostDoc)) {
    const coverageRows = new Set()
    for (const line of readFileSync(pluginHostDoc, 'utf8').split(/\r?\n/)) {
      const member = /^\|\s*`([^`]+)`\s*\|/.exec(line)?.[1]
      if (!member) continue
      if (coverageRows.has(member)) {
        add('docs-duplicate-table-rows', 'docs/FIGMA_PLUGIN_HOST_V1.md', `Duplicate coverage row: ${member}`)
      }
      coverageRows.add(member)
    }
  }

  return { ok: violations.length === 0, violations }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
  const jsonMode = process.argv.includes('--json')
  const result = checkRepoContracts(repoRoot)
  if (jsonMode) {
    console.log(JSON.stringify(result, null, 2))
  } else if (result.ok) {
    console.log('PASSED: all repository contract checks succeeded (0 violations)')
  } else {
    for (const v of result.violations) {
      console.error(`[${v.rule}] ${v.file}: ${v.message}`)
    }
    console.error(`FAILED: ${result.violations.length} repository contract violation(s)`)
  }
  process.exitCode = result.ok ? 0 : 1
}
