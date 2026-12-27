// Generate detached notices for the actual installers described by one published release.
import { projectTerms } from '../../../scripts/lib/project-license.mjs'
import { isMainScript } from '../../../scripts/lib/invoked.mjs'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  buildComponentInventory,
  openAsar,
  supplementalNoticeProblems,
  verifyPublishedRuntime,
} from './release-component-inventory.mjs'
import { verifyPackageByteInventory } from './release-package-bytes.mjs'

const auditor = path.resolve(fileURLToPath(new URL('../../../', import.meta.url)))
const digest = (value) => createHash('sha256').update(value).digest('hex')
const json = (filename) => JSON.parse(readFileSync(filename, 'utf8'))
const cargoNotices = 'frontend/design-desktop/third-party-notices/cargo'
const colorRecord = 'frontend/design-client/public/color-fixtures/PROVENANCE.json'
const git = (root, ...args) => execFileSync('git', ['-C', root, ...args], { maxBuffer: 32 * 1024 * 1024 })

function relativeFile(name) {
  if (
    typeof name !== 'string' ||
    !name ||
    name.includes('\\') ||
    name.includes(':') ||
    name.startsWith('/') ||
    name.split('/').some((part) => !part || part === '.' || part === '..')
  )
    throw Error('Invalid notice path')
  return name
}

function gitFiles(root, revision, pinFileHistory = false) {
  const cache = new Map()
  return (name) => {
    relativeFile(name)
    if (!cache.has(name)) {
      const owner = pinFileHistory
        ? git(root, 'log', '-1', '--format=%H', revision, '--', name).toString().trim()
        : revision
      const data = git(root, 'show', owner + ':' + name)
      cache.set(name, { data, path: name, revision: owner, sha256: digest(data) })
    }
    return cache.get(name)
  }
}

function noticeWriter(directory) {
  const known = new Set()
  mkdirSync(path.join(directory, 'notices'))
  return (file, expected) => {
    if (!expected || file.sha256 !== expected) throw Error('Notice bytes differ: ' + file.path)
    const member = 'notices/' + file.sha256
    if (!known.has(member)) {
      writeFileSync(path.join(directory, member), file.data, { flag: 'wx' })
      known.add(member)
    }
    return {
      path: member,
      bytes: file.data.length,
      sha256: file.sha256,
      origin: file.path,
      revision: file.revision,
    }
  }
}

/** Verify the copied texts after distribution. Installer/source bindings are checked during generation. */
export function verifyCompanionDirectory(directory) {
  const index = json(path.join(directory, 'index.json'))
  if (index.schema !== 1 || !Object.keys(index.platforms ?? {}).length) throw Error('Invalid notice index')
  if (!lstatSync(path.join(directory, 'notices')).isDirectory()) throw Error('Expected a notice directory')
  const checked = new Map()
  for (const platform of Object.values(index.platforms)) {
    const rows = [
      ...platform.components.map((component) => component.supplemental).filter(Boolean),
      ...platform.unexpectedFiles.filter((file) => file.notices),
    ]
    for (const row of rows)
      for (const notice of row.notices) {
        if (!/^[a-f0-9]{64}$/.test(notice.sha256) || notice.path !== 'notices/' + notice.sha256)
          throw Error('Invalid notice reference')
        if (!checked.has(notice.path)) {
          const file = path.join(directory, notice.path)
          if (!lstatSync(file).isFile()) throw Error('Expected a notice file: ' + notice.path)
          const bytes = readFileSync(file)
          if (digest(bytes) !== notice.sha256) throw Error('Notice checksum mismatch: ' + notice.path)
          checked.set(notice.path, bytes.length)
        }
        if (checked.get(notice.path) !== notice.bytes) throw Error('Notice length mismatch: ' + notice.path)
      }
  }
  return { texts: checked.size, indexSha256: digest(readFileSync(path.join(directory, 'index.json'))) }
}

function rustSupplement(component, crate, current, save) {
  if (!crate?.checksum || crate.license !== component.license) return
  const base = [cargoNotices, relativeFile(component.name), relativeFile(component.version)].join('/')
  const filename = base + '/source.json'
  if (!existsSync(path.join(auditor, filename))) return
  const record = current(filename),
    source = JSON.parse(record.data)
  if (
    source.crate !== component.name ||
    source.version !== component.version ||
    source.spdx !== component.license ||
    source.crateArchiveChecksum !== crate.checksum ||
    !source.files?.length
  )
    return
  const notices = source.files.map((entry) =>
    save(current(base + '/' + relativeFile(entry.file)), entry.sha256),
  )
  return {
    source: component.source,
    license: component.license,
    notices,
    evidence: {
      crateArchiveSha256: crate.checksum,
      sourceRecord: filename,
      sourceRecordSha256: record.sha256,
      revision: record.revision,
    },
  }
}

function electronSupplement(report, sourceRoot, verification, zipDir, save) {
  const pkg = report.fromPackage
  const version = pkg.electron.version
  if (
    !zipDir ||
    pkg.triple !== 'darwin-arm64' ||
    version !== verification.build.electron ||
    !pkg.electron.versionMatchesDeclared
  )
    return
  const npm = path.join(sourceRoot, 'frontend/design-desktop/node_modules/electron')
  if (json(path.join(npm, 'package.json')).version !== version)
    throw Error('Electron checksum list is for another version')
  const filename = 'electron-v' + version + '-' + pkg.triple + '.zip'
  const archive = readFileSync(path.join(zipDir, filename))
  const checksum = json(path.join(npm, 'checksums.json'))[filename]
  if (digest(archive) !== checksum) throw Error('Official Electron distribution checksum mismatch')
  const prefix = 'Contents/Frameworks/Electron Framework.framework/Versions/A/Resources/'
  const witnesses = ['icudtl.dat', 'resources.pak']
  const files = new Set([
    'LICENSE',
    'LICENSES.chromium.html',
    'version',
    ...witnesses.map((n) => 'Electron.app/' + prefix + n),
  ])
  const { unzipSync } = createRequire(path.join(auditor, 'frontend/design-client/package.json'))('fflate')
  const unpacked = unzipSync(archive, { filter: (entry) => files.has(entry.name) })
  if (!unpacked.version || Buffer.from(unpacked.version).toString().trim() !== version)
    throw Error('Electron archive version mismatch')
  const matched = witnesses.map((name) => {
    const member = prefix + name,
      target = pkg.electron.files.find((f) => f.packagePath.endsWith(member))
    const bytes = unpacked['Electron.app/' + member]
    if (!target || !bytes || digest(bytes) !== target.sha256)
      throw Error('Electron distribution resource differs: ' + name)
    return { packagePath: target.packagePath, sha256: target.sha256 }
  })
  const notices = ['LICENSE', 'LICENSES.chromium.html'].map((name) => {
    if (!unpacked[name]?.length) throw Error('Missing Electron notice: ' + name)
    const data = Buffer.from(unpacked[name]),
      hash = digest(data)
    return save({ data, sha256: hash, path: filename + '!/' + name, revision: checksum }, hash)
  })
  return {
    license: 'MIT',
    source: pkg.electron.source,
    notices,
    evidence: { archive: filename, archiveSha256: checksum, version, matchedRuntimeResources: matched },
  }
}

function componentSupplement(component, context) {
  const { report, source, current, save, auditorColors, electron } = context
  if (component.gap === 'license_text_not_in_package' && component.kind === 'rust') {
    return rustSupplement(
      component,
      report.rust.crates.find((c) => c.id === component.id),
      current,
      save,
    )
  }
  if (component.gap === 'electron_runtime_incomplete' && component.kind === 'electron') return electron()
  if (component.gap === 'project_license_not_in_package') {
    const license = source('LICENSE')
    const terms = projectTerms(license.sha256)
    const notices = () => terms.paths.map(name => {
      const file = source(name)
      return save(file, file.sha256)
    })
    if (component.kind === 'icon') {
      const input = report.icons.find((icon) => icon.traceable && icon.sha256 === component.sha256)
      if (!input || source(input.path).sha256 !== component.sha256) return
      return {
        license: terms.license,
        source: input.path,
        notices: notices(),
        evidence: { sourceCommit: license.revision, assetSha256: component.sha256, provenance: input.source },
      }
    }
    const crate = report.rust.crates.find((c) => c.name === component.name && c.version === component.version)
    if (
      ['native', 'wasm'].includes(component.kind) &&
      crate?.source === 'path' &&
      crate.license === terms.license &&
      report.publishedRuntime.matchedFiles.includes(component.packagePath)
    ) {
      return {
        license: crate.license,
        source: crate.id,
        notices: notices(),
        evidence: { sourceCommit: license.revision, packageArtifactSha256: component.sha256 },
      }
    }
  }
  if (component.kind === 'color-fixture' && component.gap === 'no_provenance_record') {
    const input = auditorColors.find(
      (c) => c.traceable && c.name === component.name && c.sha256 === component.sha256,
    )
    if (
      !input ||
      source('frontend/design-client/public/color-fixtures/' + relativeFile(component.name)).sha256 !==
        component.sha256
    )
      return
    const record = current(colorRecord),
      provenance = JSON.parse(record.data)
    const entry = provenance.files.find((f) => f.name === component.name && f.sha256 === component.sha256)
    if (!entry || entry.license !== input.license) return
    return {
      source: provenance.generator,
      license: entry.license,
      notices: entry.notices.map((key) => {
        const n = provenance.notices[key]
        return save(current(n.repoPath), n.sha256)
      }),
      evidence: {
        sourceRecord: record.path,
        sourceRecordSha256: record.sha256,
        revision: record.revision,
        releaseAssetSha256: component.sha256,
      },
    }
  }
}

export function writePublishedNoticeSet({
  sourceRoot,
  verificationFile,
  installerDir,
  releaseDirs,
  output,
  electronZipDir,
}) {
  const raw = readFileSync(verificationFile),
    verification = JSON.parse(raw)
  const expected = Object.keys(verification.packages).sort()
  if (!expected.length || releaseDirs.length !== expected.length)
    throw Error('Supply one extracted package per recorded release platform')
  const destination = path.resolve(output)
  if (existsSync(destination)) throw Error('Choose a new output directory')
  const inspected = [sourceRoot, installerDir, ...releaseDirs].map((p) => path.resolve(p))
  if (inspected.some((p) => destination === p || destination.startsWith(p + path.sep)))
    throw Error('Output overlaps an input directory')
  mkdirSync(path.dirname(destination), { recursive: true })
  const temp = mkdtempSync(path.join(path.dirname(destination), '.release-notices-'))
  try {
    const save = noticeWriter(temp),
      source = gitFiles(sourceRoot, verification.sourceCommit)
    const revision = git(auditor, 'rev-parse', 'HEAD').toString().trim(),
      current = gitFiles(auditor, revision, true)
    const auditorColors = buildComponentInventory({
      root: auditor,
      releaseDir: path.join(temp, 'no-package'),
      skipCargo: true,
    }).colorFixtures
    const index = {
      schema: 1,
      scope: 'published_installer_component_attribution',
      version: verification.version,
      sourceCommit: verification.sourceCommit,
      sourceGitTree: verification.sourceGitTree,
      verificationSha256: digest(raw),
      platforms: {},
      unresolved: [],
    }
    for (const directory of releaseDirs) {
      const report = buildComponentInventory({
        root: sourceRoot,
        releaseDir: directory,
        releaseVerification: verification,
      })
      const pkg = report.fromPackage,
        triple = pkg.triple
      if (!expected.includes(triple) || Object.hasOwn(index.platforms, triple))
        throw Error('Missing or duplicate platform: ' + triple)
      const installer = relativeFile(verification.packages[triple].filename)
      if (path.posix.basename(installer) !== installer) throw Error('Invalid installer filename')
      const identity = verifyPublishedRuntime(pkg, verification, path.join(installerDir, installer))
      if (!verifyPackageByteInventory(pkg, openAsar).ok)
        throw Error('Package byte inventory differs: ' + triple)
      if (supplementalNoticeProblems(pkg).length)
        throw Error('Embedded license provenance differs: ' + triple)
      for (const error of report.rust.errors) {
        if (error.platform === pkg.target || error.platform === 'wasm32-unknown-unknown')
          index.unresolved.push({ platform: triple, id: error.platform, gap: 'cargo_graph_unavailable' })
      }
      const context = {
        report,
        source,
        current,
        save,
        auditorColors,
        electron: () => electronSupplement(report, sourceRoot, verification, electronZipDir, save),
      }
      const accounted = new Set()
      const gapKey = (kind, id, gap) => JSON.stringify([kind, id, gap])
      const components = pkg.components.map((c) => {
        const row = {
          kind: c.kind,
          id: c.id ?? c.name,
          version: c.version ?? null,
          source: c.source,
          license: c.license,
          artifacts: c.artifacts ?? [{ packagePath: c.packagePath, sha256: c.sha256 }],
          packageNotices: c.notices,
          packageGap: c.gap ?? null,
        }
        if (!row.artifacts.length || row.artifacts.some((a) => !a.packagePath || !a.sha256)) {
          index.unresolved.push({ platform: triple, id: row.id, gap: 'component_artifact_unidentified' })
        }
        if (c.traceable && (!c.source || !c.license || !c.notices.length)) {
          index.unresolved.push({ platform: triple, id: row.id, gap: 'component_attribution_incomplete' })
        }
        if (!c.traceable) {
          const supplemental = componentSupplement(c, context)
          if (supplemental) row.supplemental = supplemental
          else index.unresolved.push({ platform: triple, id: row.id, gap: c.gap })
          for (const id of [row.id, c.name, c.packagePath, c.version])
            accounted.add(gapKey(c.kind, id, c.gap))
        }
        return row
      })
      const unexpectedFiles = pkg.census.unclassified.map((f) => {
        const row = { packagePath: f.path, sha256: f.sha256, role: f.role }
        accounted.add(gapKey(f.kind, f.path, f.role))
        if (f.role === 'verification-page') {
          const pathInSource = 'frontend/design-client/public/' + path.posix.basename(f.path)
          if (existsSync(path.join(sourceRoot, pathInSource)) && source(pathInSource).sha256 === f.sha256) {
            const terms = projectTerms(source('LICENSE').sha256)
            return {
              ...row,
              source: pathInSource,
              sourceCommit: verification.sourceCommit,
              license: terms.license,
              notices: terms.paths.map(name => {
                const file = source(name)
                return save(file, file.sha256)
              }),
            }
          }
        }
        index.unresolved.push({ platform: triple, id: f.path, gap: f.role })
        return row
      })
      const embeddedGaps = pkg.gaps.filter((g) => !['platform', 'signature'].includes(g.kind))
      for (const gap of embeddedGaps) {
        if (!accounted.has(gapKey(gap.kind, gap.id, gap.gap)))
          index.unresolved.push({ platform: triple, ...gap })
      }
      index.platforms[triple] = {
        installer: identity.verifiedInstaller.filename ?? installer,
        installerSha256: identity.verifiedInstaller.sha256,
        payloadTreeSha256: pkg.packageIdentitySha256,
        assetsVerified: identity.matchedFiles,
        components,
        unexpectedFiles,
        embeddedGaps,
      }
    }
    index.platforms = Object.fromEntries(expected.map(triple => [triple, index.platforms[triple]]))
    index.complete = index.unresolved.length === 0
    writeFileSync(path.join(temp, 'index.json'), JSON.stringify(index, null, 2) + '\n')
    verifyCompanionDirectory(temp)
    // Reserve the destination exclusively, then publish the index after its text files.
    mkdirSync(destination)
    try {
      renameSync(path.join(temp, 'notices'), path.join(destination, 'notices'))
      renameSync(path.join(temp, 'index.json'), path.join(destination, 'index.json'))
    } catch (error) {
      rmSync(destination, { recursive: true, force: true })
      throw error
    }
    return index
  } finally {
    rmSync(temp, { recursive: true, force: true })
  }
}

if (isMainScript(import.meta.url)) {
  const args = process.argv.slice(2),
    value = (name) => args.find((arg) => arg.startsWith('--' + name + '='))?.slice(name.length + 3)
  const releaseDirs = args
    .filter((arg) => arg.startsWith('--release-dir='))
    .map((arg) => arg.slice('--release-dir='.length))
  if (value('verify-output')) {
    console.log(JSON.stringify(verifyCompanionDirectory(value('verify-output'))))
  } else if (
    !['source-root', 'release-verification', 'installers-dir', 'output'].every((key) => value(key)) ||
    !releaseDirs.length
  ) {
    console.error(
      'Usage: node release-notice-companion.mjs --source-root=PATH --release-verification=FILE --installers-dir=DIR --release-dir=DIR... [--electron-zip-dir=DIR] --output=NEW_DIR',
    )
    process.exitCode = 2
  } else {
    const index = writePublishedNoticeSet({
      sourceRoot: path.resolve(value('source-root')),
      verificationFile: value('release-verification'),
      installerDir: value('installers-dir'),
      releaseDirs,
      output: value('output'),
      electronZipDir: value('electron-zip-dir'),
    })
    console.log(
      JSON.stringify({
        version: index.version,
        platforms: Object.keys(index.platforms),
        unresolved: index.unresolved,
        complete: index.complete,
      }),
    )
    if (!index.complete) process.exitCode = 1
  }
}
