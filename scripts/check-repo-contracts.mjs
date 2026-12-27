import { communityBoundary } from './check-community-boundary.mjs'
import { isMainScript } from './lib/invoked.mjs'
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
    return out.split(/\r?\n/).filter(Boolean)
  } catch {
    return null
  }
}

export function checkRepoContracts(repoRoot) {
  const root = path.resolve(repoRoot)
  const violations = []
  const add = (rule, file, message) => violations.push({ rule, file, message })
  // Every rule scans an immutable snapshot of the tree, so one walk per root
  // serves every rule that revisits it.
  const walks = new Map()
  const walk = relDir => {
    let files = walks.get(relDir)
    if (!files) {
      files = walkFiles(root, relDir)
      walks.set(relDir, files)
    }
    return files
  }

  // 1. Web/Electron shared core boundary: design-client runtime code cannot import Electron or Node builtins.
  // 13 scans the same tree with a wider file filter, so both patterns read each
  // file once and keep their own violation order.
  const clientImportRe = /(?:import\s+(?:[^'"]+from\s+)?|require\s*\(\s*)['"](electron|node:[^'"]+|fs|path|child_process|better-sqlite3|sqlite3)['"]/g
  const clientCollabRuntimeRe = /(?:\/api\/design\b|\bexport\s+class\s+Backend\b|\bfrom\s+['"]\.\/(?:cloud-workspace|web-workspace|desktop-cloud|workspace-patch|CloudWorkspacePanel|WebWorkspacePanel|DesktopCloudSettings|CursorChat)['"])/
  const clientBoundaryViolations = []
  const clientCollabViolations = []
  for (const rel of walk('frontend/design-client/src')) {
    if (!/\.(?:ts|tsx|js|mjs)$/.test(rel) || rel.includes('.test.')) continue
    const content = readFileSync(path.join(root, rel), 'utf8')
    const collabHit = content.match(clientCollabRuntimeRe)
    if (collabHit) {
      clientCollabViolations.push({ rule: 'pure-local-desktop-only', file: rel, message: `Forbidden collaboration or Web-backend reference in pure-local desktop client: ${collabHit[0]}` })
    }
    if (CLIENT_NODE_ALLOWLIST.has(rel)) continue
    const hit = content.match(clientImportRe)
    if (hit) clientBoundaryViolations.push({ rule: 'client-runtime-boundary', file: rel, message: `Forbidden runtime import in shared client core: ${hit[0]}` })
  }
  violations.push(...clientBoundaryViolations)

  // 2. MCP thin-adapter boundary: design-mcp/src cannot import design-client, React, Electron, or SQLite.
  const mcpForbiddenRe = /(?:from|import\s*\(|require\s*\()\s*['"]([^'"]*(?:design-client|react|electron|sqlite3)[^'"]*)['"]/g
  for (const rel of walk('frontend/design-mcp/src')) {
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
    for (const rel of walk(dir)) {
      if (!/\.(?:mjs|cjs|js|ts|tsx)$/.test(rel)) continue
      const content = readFileSync(path.join(root, rel), 'utf8')
      if (!/_electron\s*\.\s*launch\b|electron\s*\.\s*launch\b/.test(content)) continue
      if (!PACKAGED_ONLY_ELECTRON_RUNNERS.has(rel)) {
        if (!/\b(?:assertCurrentDesktopBuild|buildInputs)\b/.test(content)) {
          add('electron-runner-freshness', rel, 'Local Electron runner must verify build freshness via assertCurrentDesktopBuild or buildInputs')
        }
      }
      const hasCleanup =
        /\b(?:createTestScratch|closeTestElectron|closePackagedElectron|stopTestTree|ownedMkdtemp)\b/.test(content) ||
        (/\bfinally\s*\{/.test(content) && /\.close\s*\(\s*\)/.test(content))
      if (!hasCleanup) {
        add('electron-runner-cleanup', rel, 'Electron runner must isolate/clean up temp state and close Electron in finally')
      }
    }
  }

  // 5. Real Electron E2E scripts and desktop tests cannot mock window.coreDesktop or fake BrowserWindow.
  for (const dir of ['frontend/design-client/scripts', 'frontend/design-desktop/test', 'frontend/design-desktop/scripts']) {
    for (const rel of walk(dir)) {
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
    for (const rel of communityBoundary(root))
      add('community-product-boundary', rel, 'Remove commercial-only content from the public edition')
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
    ...walk('.agents'),
    ...walk('.github'),
    ...walk('scripts'),
    ...walk('frontend/design-desktop/scripts'),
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

  // 8. Markdown relative .md link integrity (outside historical verification and vendored trees).
  const mdFiles = (tracked ?? [
    ...readdirSync(root, { withFileTypes: true }).filter(e => e.isFile() && e.name.endsWith('.md')).map(e => e.name),
    ...walk('docs'),
    ...walk('.agents'),
    ...walk('.github'),
    ...walk('frontend'),
    ...walk('design-studio'),
    ...walk('testing'),
  ]).filter(rel =>
    rel.endsWith('.md') &&
    !rel.startsWith('docs/verification/') &&
    !rel.startsWith('docs/zh/verification/') &&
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
  for (const rel of walk('.agents/skills')) {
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

  // 11. The ICC implementation is a direct path dependency. Cargo checks
  // the version on that path without searching the registry for a substitute.
  const studioManifest = 'design-studio/Cargo.toml'
  const kernelManifest = 'design-studio/crates/design-kernel/Cargo.toml'
  if (existsSync(path.join(root, studioManifest))) {
    const workspace = readFileSync(path.join(root, studioManifest), 'utf8').replace(/\r\n/g, '\n').split(/^\[/m)
      .find(section => section.startsWith('workspace.dependencies]'))
    const moxcms = workspace?.match(/^moxcms\s*=\s*\{([^}]*)\}/m)?.[1]
    const vendorManifest = path.join(root, 'vendor/moxcms/Cargo.toml')
    if (!moxcms || !/(?:^|,)\s*path\s*=\s*"\.\.\/vendor\/moxcms"\s*(?:,|$)/.test(moxcms) || !existsSync(vendorManifest))
      add('vendored-icc-dependency', studioManifest, 'moxcms must directly resolve to the local vendor/moxcms package')
    const kernel = existsSync(path.join(root, kernelManifest)) ? readFileSync(path.join(root, kernelManifest), 'utf8').replace(/\r\n/g, '\n') : ''
    const dependencies = kernel.split(/^\[/m).find(section => section.startsWith('dependencies]')) ?? ''
    if (!/^moxcms\.workspace\s*=\s*true\s*(?:#.*)?$/m.test(dependencies))
      add('vendored-icc-dependency', kernelManifest, 'The kernel must inherit the workspace moxcms path')
    // A direct path dependency stops Cargo from substituting a registry copy,
    // but `[patch.crates-io]` can still hide a version drift until a resolver
    // change. Prove the committed lock has exactly one moxcms: the path copy.
    const lockFile = 'design-studio/Cargo.lock'
    if (existsSync(path.join(root, lockFile)) && existsSync(vendorManifest)) {
      const lock = readFileSync(path.join(root, lockFile), 'utf8').replace(/\r\n/g, '\n')
      const packages = [...lock.matchAll(/\[\[package\]\]\nname = "moxcms"\nversion = "([^"]+)"([\s\S]*?)(?=\n\[\[package\]\]|\s*$)/g)]
      const vendorVersion = readFileSync(vendorManifest, 'utf8').replace(/\r\n/g, '\n').match(/^version = "([^"]+)"/m)?.[1]
      if (packages.length !== 1 || packages[0][2].includes('source = "registry+'))
        add('vendored-icc-dependency', lockFile, 'Cargo.lock must resolve exactly one path moxcms, never a registry copy')
      else if (vendorVersion && packages[0][1] !== vendorVersion)
        add('vendored-icc-dependency', lockFile, `Cargo.lock moxcms ${packages[0][1]} does not match vendor ${vendorVersion}`)
    }
  }

  // 12. Documentation hygiene: no corrupted control characters in Markdown and
  // no duplicated rows in the Figma plugin coverage table. Both shipped as real
  // defects; a form-feed or NUL silently breaks copy-paste commands, and a
  // duplicated row lets the table claim two different states for one member.
  const corruptedDocRe = /[\u0000\u000c\ufffd]/
  for (const rel of [
    'README.md', 'CONTRIBUTING.md',
    ...walk('docs'), ...walk('testing'),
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

  // 13. Pure-local desktop client boundary: this repository is strictly the
  // offline-first Electron desktop client. Collaboration (cloud/server sync,
  // cursor chat, peer camera following) and standalone Web/server code belong
  // exclusively in the separate `futureox-design-web` repository.
  const forbiddenCollabOrWebPaths = [
    'design-studio/crates/design-server',
    'frontend/design-desktop/src/cloud-collaboration.mjs',
    'frontend/design-desktop/src/local-cursor-chat.mjs',
    'frontend/design-client/src/CloudWorkspacePanel.tsx',
    'frontend/design-client/src/WebWorkspacePanel.tsx',
    'frontend/design-client/src/DesktopCloudSettings.tsx',
    'frontend/design-client/src/cloud-workspace.ts',
    'frontend/design-client/src/web-workspace.ts',
    'frontend/design-client/src/desktop-cloud.ts',
    'frontend/design-client/src/workspace-patch.ts',
    'frontend/design-client/src/CursorChat.tsx',
    'frontend/design-client/src/cursor-chat.css',
    'frontend/design-client/public/manifest.webmanifest',
  ]
  for (const rel of forbiddenCollabOrWebPaths) {
    if (existsSync(path.join(root, rel))) {
      add('pure-local-desktop-only', rel, 'Collaboration and standalone Web/server modules are forbidden in the pure-local desktop repository (move to futureox-design-web)')
    }
  }
  const clientIndexHtml = path.join(root, 'frontend/design-client/index.html')
  if (existsSync(clientIndexHtml)) {
    const html = readFileSync(clientIndexHtml, 'utf8')
    if (/manifest\.webmanifest/i.test(html)) {
      add('pure-local-desktop-only', 'frontend/design-client/index.html', 'Desktop renderer index.html must not link standalone Web manifest.webmanifest')
    }
  }
  const desktopPreload = path.join(root, 'frontend/design-desktop/src/preload.cjs')
  if (existsSync(desktopPreload)) {
    const content = readFileSync(desktopPreload, 'utf8')
    if (/\b(?:cloud|cursorChat)\s*:\s*Object\.freeze\b|\binvoke\s*\(\s*['"](?:cloud-|live-cursor-chat)/.test(content)) {
      add('pure-local-desktop-only', 'frontend/design-desktop/src/preload.cjs', 'Desktop preload must not expose cloud collaboration or cursorChat IPC bridges')
    }
  }
  const desktopMain = path.join(root, 'frontend/design-desktop/src/main.mjs')
  if (existsSync(desktopMain)) {
    const content = readFileSync(desktopMain, 'utf8')
    if (/(?:registerMethods\s*\(\s*['"]cloud['"]|register\s*\(\s*['"]live-cursor-chat['"]|from\s+['"]\.\/(?:cloud-collaboration|local-cursor-chat)\.mjs['"])/.test(content)) {
      add('pure-local-desktop-only', 'frontend/design-desktop/src/main.mjs', 'Desktop main process must not register cloud collaboration or cursor-chat handlers')
    }
  }
  violations.push(...clientCollabViolations)

  return { ok: violations.length === 0, violations }
}

if (isMainScript(import.meta.url)) {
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
