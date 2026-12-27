// Audit the project AGPL text, workspace crate metadata, frontend packages,
// and the licenses already written on vendored crates. This does not relicense
// third-party code or change repository visibility.
import { createHash } from 'node:crypto'
import { AGPL_SHA256, LEGACY_LICENSE_PATH, MIT_SHA256, PROJECT_LICENSE } from './lib/project-license.mjs'
import { isMainScript } from './lib/invoked.mjs'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

function crateLicense(root, member) {
  const text = readFileSync(path.join(root, 'design-studio', member, 'Cargo.toml'), 'utf8')
  return {
    crate: member,
    license: text.match(/^license\s*=\s*"([^"]+)"/m)?.[1] ?? null,
    workspace: /^license\.workspace\s*=\s*true/m.test(text),
  }
}

function quotedLicense(root, relative) {
  const text = readFileSync(path.join(root, relative), 'utf8')
  return text.match(/^license\s*=\s*"([^"]+)"/m)?.[1] ?? null
}

export function inspectLicenseCoverage(root) {
  const digest = file => createHash('sha256').update(readFileSync(path.join(root, file))).digest('hex')
  const notice = readFileSync(path.join(root, 'NOTICE'), 'utf8')
  const workspace = readFileSync(path.join(root, 'design-studio/Cargo.toml'), 'utf8')
  const members = (workspace.match(/^members\s*=\s*\[([^\]]+)\]/m)?.[1] ?? '')
    .split(',')
    .map(item => item.trim().replaceAll('"', ''))
    .filter(Boolean)
  const crates = members.map(member => crateLicense(root, member))
  const packages = [
    'frontend/design-client/package.json',
    'frontend/design-desktop/package.json',
    'frontend/design-mcp/package.json',
  ].map(relative => ({
    package: relative,
    license: JSON.parse(readFileSync(path.join(root, relative), 'utf8')).license ?? null,
  }))
  const upstream = new Map([
    ['vendor/moxcms', 'BSD-3-Clause OR Apache-2.0'],
    ['vendor/flo_curves', 'Apache-2.0'],
    ['vendor/ttf-parser', 'MIT OR Apache-2.0'],
  ])
  const vendors = [...upstream.keys()].map(crate => ({
    crate, license: quotedLicense(root, `${crate}/Cargo.toml`),
  }))
  const problems = []
  if (digest('LICENSE') !== AGPL_SHA256) problems.push('root LICENSE differs from the GNU AGPL v3 text')
  if (digest(LEGACY_LICENSE_PATH) !== MIT_SHA256) problems.push('historical MIT notice changed')
  if (!notice.includes('Copyright (c) 2026 Cookieboty and contributors')) problems.push('project copyright line changed')
  if (!notice.split(/\r?\n/).includes(`SPDX-License-Identifier: ${PROJECT_LICENSE}`)) problems.push('incorrect project license notice')
  if (workspace.match(/^license\s*=\s*"([^"]+)"$/m)?.[1] !== PROJECT_LICENSE) problems.push(`workspace license must be ${PROJECT_LICENSE}`)
  if (crates.length !== 20) problems.push(`expected 20 workspace crates, found ${crates.length}`)
  for (const crate of crates) {
    if (!crate.workspace || crate.license) problems.push(`${crate.crate} must inherit workspace ${PROJECT_LICENSE} and not set another license`)
  }
  for (const item of packages) {
    if (item.license !== PROJECT_LICENSE) problems.push(`${item.package} license must be ${PROJECT_LICENSE}`)
  }
  for (const vendor of vendors) {
    if (vendor.license !== upstream.get(vendor.crate)) problems.push(`${vendor.crate} must keep its upstream license`)
  }
  return {
    schema: 1,
    issue: 87,
    classification: 'opensource_prep',
    confirmedRuntimeFault: false,
    projectLicense: PROJECT_LICENSE,
    copyright: 'Copyright (c) 2026 Cookieboty and contributors',
    appliesTo: 'Original Futureox Design code covered by the root LICENSE. Vendored crates, fonts, FFmpeg, and reference assets stay under their own texts.',
    crates,
    packages,
    vendors,
    thirdPartyNotRelicensed: true,
    problems,
    visibilityUnchanged: true,
  }
}

const invoked = isMainScript(import.meta.url)
if (invoked) {
  const report = inspectLicenseCoverage(repo)
  console.log(JSON.stringify(report, null, 2))
  process.exit(report.problems.length ? 1 : 0)
}
