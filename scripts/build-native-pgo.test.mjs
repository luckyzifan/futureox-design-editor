import assert from 'node:assert/strict'
import test from 'node:test'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { boltArgs, boltSupportedHost, buildNativePgo, checkPackets, compilerIdentity, mergeProfiles, parsePgoCliArgs, pgoBuild, pgoFeatures, PGO_BINARIES, workload } from './build-native-pgo.mjs'

const script = fileURLToPath(new URL('build-native-pgo.mjs', import.meta.url))
const host = 'aarch64-apple-darwin'
const version = 'release: 1.99.1\nhost: ' + host + '\nLLVM version: 23.1.1'
const tools = 'LLVM version 23.1.1-rust-1.99.1-stable'
function scratch(t) {
  const dir = mkdtempSync(join(tmpdir(), 'futureox pgo '))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('native PGO is explicit, does not accept unverified profiles, and pins the host compiler pair', () => {
  for (const args of [[], ['--run', '--input=other.profdata'], ['--run', '--dry-run'], ['--profile=release']]) {
    const result = spawnSync(process.execPath, [script, ...args])
    assert.equal(result.status, 2)
  }
  assert.equal(compilerIdentity(version, '1.99.1', tools).host, host)
  assert.throws(() => compilerIdentity(version, '1.99.1', 'LLVM version 22.1.8'), /llvm-profdata/)
  assert.throws(() => compilerIdentity(version, '1.98.1', tools), /Rust toolchain/)
  assert.throws(() => compilerIdentity(version.replace(host, 'wasm32-unknown-unknown'), '1.99.1', tools), /desktop host/)
})

test('release phases have a common feature graph, distinct artifacts and matching Windows CRT', t => {
  const dir = scratch(t)
  const windows = 'x86_64-pc-windows-msvc'
  const train = pgoBuild(windows, 'generate', dir, {})
  const use = pgoBuild(windows, 'use', dir, {})
  assert.notEqual(train.target, use.target)
  assert.deepEqual(train.args.filter(v => v !== train.target), use.args.filter(v => v !== use.target))
  assert.ok(train.args.includes('--locked') && train.args.includes('--release'))
  const featureValue = train.args[train.args.indexOf('--features') + 1]
  assert.ok(featureValue.split(',').includes('futureox-design-desktop-backend/multi-call'))
  assert.equal(featureValue.split(',').includes('futureox-design-kernel/fast-rgba8'), false)
  const appleFeatures = pgoBuild(host, 'generate', dir, {}).features
  assert.deepEqual(appleFeatures, [
    'futureox-design-desktop-backend/multi-call',
    'futureox-design-kernel/fast-rgba8',
  ])
  assert.deepEqual(pgoFeatures(host), appleFeatures)
  assert.deepEqual(pgoFeatures(windows), ['futureox-design-desktop-backend/multi-call'])
  for (const item of PGO_BINARIES) {
    assert.ok(train.args.includes('-p') && train.args.includes(item.package))
    assert.ok(train.args.includes('--bin') && train.args.includes(item.binary))
  }
  assert.ok(train.flags.split('\x1f').includes('-Cprofile-generate=' + join(dir, 'raw')))
  assert.ok(use.flags.split('\x1f').includes('-Cprofile-use=' + join(dir, 'merged.profdata')))
  for (const plan of [train, use]) assert.ok(plan.flags.split('\x1f').includes('-Ctarget-feature=+crt-static'))
  assert.doesNotMatch(pgoBuild(host, 'use', dir, {}).flags, /crt-static/)
  for (const key of ['RUSTFLAGS', 'CARGO_ENCODED_RUSTFLAGS', 'LLVM_PROFILE_FILE', 'CARGO_BUILD_TARGET', 'CARGO_PROFILE_RELEASE_OPT_LEVEL'])
    assert.throws(() => pgoBuild(host, 'use', dir, { [key]: 'other' }), /Conflicting/)

  // Linux BOLT post-link relocation flags and fail-closed host guard.
  const linux = 'x86_64-unknown-linux-gnu'
  assert.equal(boltSupportedHost(linux), true)
  assert.equal(boltSupportedHost('aarch64-unknown-linux-gnu'), true)
  assert.equal(boltSupportedHost(host), false)
  assert.equal(boltSupportedHost(windows), false)
  assert.throws(() => pgoBuild(host, 'use', dir, {}, { bolt: true }), /Linux ELF/)
  const linuxBoltUse = pgoBuild(linux, 'use', dir, {}, { bolt: true })
  assert.ok(linuxBoltUse.flags.split('\x1f').includes('-Clink-arg=-Wl,--emit-relocs'))
  assert.equal(linuxBoltUse.flags.split('\x1f').includes('-Cstrip=symbols'), false)
  assert.deepEqual(parsePgoCliArgs(['--dry-run', '--bolt']), { help: false, mode: '--dry-run', bolt: true })
  assert.equal(parsePgoCliArgs(['--run', '--bolt', '--bolt']), null)
  assert.ok(boltArgs('instrument', '/in', '/out', '/p.fdata').includes('--instrument'))
  assert.ok(boltArgs('optimize', '/in', '/out', '/p.fdata').includes('-reorder-blocks=ext-tsp'))
})

test('incomplete profiles, empty raw files and rejected or incomplete preparation responses stop the build', t => {
  const dir = scratch(t)
  mkdirSync(join(dir, 'raw'))
  assert.throws(() => mergeProfiles('unused', dir), /Unexpected raw profiles/)
  for (const name of ['commit', 'delta', 'open', 'prepare', 'render-0', 'render-1']) writeFileSync(join(dir, 'raw', name + '-1.profraw'), '')
  assert.throws(() => mergeProfiles('unused', dir), /Missing training profile/)
  writeFileSync(join(dir, 'raw', 'render-2-1.profraw'), '')
  assert.throws(() => mergeProfiles('unused', dir), /non-empty regular file/)
  assert.throws(() => checkPackets(Buffer.alloc(0), 2), /Missing preparation/)
  const header = Buffer.alloc(12)
  header.write('FPR1')
  const body = Buffer.from('{"id":1,"error":"rejected"}')
  header.writeUInt32LE(body.length, 4)
  assert.throws(() => checkPackets(Buffer.concat([header, body]), 1), /rejected/)
  assert.throws(() => checkPackets(header, 1), /Truncated/)
})

// The tiny dependency-free fixture exercises real rustc instrumentation,
// llvm-profdata and release rebuilding. It is not a desktop parity claim.
test('PGO produces an isolated, checked release from real Rust counters', { skip: !process.env.LLVM_PROFDATA }, async t => {
  const root = scratch(t)
  const dir = join(root, 'design-studio')
  const version = execFileSync('rustc', ['--version'], { encoding: 'utf8' }).split(' ')[1]
  for (const sub of ['.cargo', 'vendor', 'frontend/design-client/public/fonts', 'frontend/design-desktop/src', 'design-studio/crates/backend/src'])
    mkdirSync(join(root, sub), { recursive: true })
  writeFileSync(join(root, 'rust-toolchain.toml'), '[toolchain]\nchannel = "' + version + '"\n')
  writeFileSync(join(root, '.cargo/config.toml'), '[net]\noffline = true\n')
  const protocol = join(root, 'frontend/design-desktop/src/preparation-methods-v1.ts')
  writeFileSync(protocol, 'v1')
  writeFileSync(join(root, 'frontend/design-client/public/fonts/NotoSansSC.ttf'), 'fixture')
  writeFileSync(join(dir, 'Cargo.toml'), '[workspace]\nresolver = "2"\nmembers=["crates/backend", "crates/kernel", "crates/agent", "crates/probe"]\n[profile.release]\nlto = "thin"\ncodegen-units = 1\n')
  mkdirSync(join(dir, 'crates/kernel/src'), { recursive: true })
  writeFileSync(join(dir, 'crates/kernel/Cargo.toml'), '[package]\nname="futureox-design-kernel"\nversion="0.1.0"\nedition="2024"\n[features]\nfast-rgba8=[]\n')
  writeFileSync(join(dir, 'crates/kernel/src/lib.rs'), 'pub fn fixture() {}\n')
  for (const [crate, name] of [['agent', 'futureox-design-agent'], ['probe', 'design-display-probe']]) {
    mkdirSync(join(dir, 'crates', crate, 'src'), { recursive: true })
    writeFileSync(join(dir, 'crates', crate, 'Cargo.toml'), `[package]\nname="${name}"\nversion="0.1.0"\nedition="2024"\n`)
    writeFileSync(join(dir, 'crates', crate, 'src/main.rs'), 'fn main() {}\n')
  }
  mkdirSync(join(dir, 'crates/backend/src'), { recursive: true })
  writeFileSync(join(dir, 'crates/backend/Cargo.toml'), '[package]\nname="futureox-design-desktop-backend"\nversion="0.1.0"\nedition="2024"\n[features]\nmulti-call=[]\n[dependencies]\nfutureox-design-kernel={path="../kernel"}\n')
  writeFileSync(join(dir, 'crates/backend/build.rs'), `
fn main() {
    let out = std::path::PathBuf::from(std::env::var_os("OUT_DIR").unwrap());
    let parent = out.parent().unwrap().parent().unwrap();
    let dst = parent.join("futureox-design-noise-fixture/out/texture_noise");
    std::fs::create_dir_all(&dst).unwrap();
    std::fs::write(dst.join("futureox-noise-luts.v1.bin"), b"fixture").unwrap();
}`)
  writeFileSync(join(dir, 'crates/backend/src/main.rs'), String.raw`
use std::io::Write;
fn main() {
    let args: Vec<_> = std::env::args().collect();
    if args[1] == "--role=backend" {
        let mut line = String::new();
        std::io::stdin().read_line(&mut line).unwrap();
        let revision = if line.contains("expectedRevision\":null") {1} else {2};
        println!(r#"{{"id":1,"result":{{"revision":{},"id":"00000001-0000-4000-a000-000000000001","hash":"verified","document":{{"nodes":{{"00000001-0000-4000-a000-000000000010":{{"opacity":0.5}}}}}}}}}}"#, revision);
    } else if args[1] == "--role=prepare" {
        for id in 1..=4u32 {
            let meta = format!(r#"{{"id":{},"encoding":"u8"}}"#, id);
            let mut dst = std::io::stdout().lock();
            dst.write_all(b"FPR1").unwrap();
            dst.write_all(&(meta.len() as u32).to_le_bytes()).unwrap();
            dst.write_all(&1u32.to_le_bytes()).unwrap();
            dst.write_all(meta.as_bytes()).unwrap();
            dst.write_all(&[1]).unwrap();
        }
    } else {
        let path = |name| &args[args.iter().position(|s| s == name).unwrap() + 1];
        let rgba: Vec<u8> = (0..320*240*4).map(|i| (i % 251) as u8).collect();
        std::fs::write(path("--rgba"), &rgba).unwrap();
        std::fs::write(path("--output"), &rgba[0..128]).unwrap();
        println!(r#"{{"cpu":true}}"#);
    }
}`)
  execFileSync('cargo', ['generate-lockfile', '--offline'], { cwd: dir })
  const dry = await buildNativePgo(root)
  writeFileSync(protocol, 'changed')
  assert.notEqual((await buildNativePgo(root)).inputs, dry.inputs)
  writeFileSync(protocol, 'v1')
  assert.equal(existsSync(join(root, '.local')), false)
  const result = await buildNativePgo(root, false)
  assert.equal(result.inputs, dry.inputs)
  assert.match(result.profileSha256, /^[a-f0-9]{64}$/)
  const ext = process.platform === 'win32' ? '.exe' : ''
  assert.deepEqual(readFileSync(join(result.output, 'bin/design-render' + ext)), readFileSync(join(result.output, 'bin/design-prepare' + ext)))
  for (const name of ['futureox-design-agent', 'design-display-probe']) {
    assert.ok(readFileSync(join(result.output, 'bin', name + ext)).length > 0, name)
  }
  assert.deepEqual(readdirSync(resolve(result.output, '..')), ['release'])
  const manifest = JSON.parse(readFileSync(join(result.output, 'pgo.json')))
  assert.equal(manifest.exactCases, 3)
  assert.deepEqual(Object.keys(manifest.binaries).sort(), [...PGO_BINARIES.map(item => item.binary)].sort())
  assert.deepEqual(manifest.features, pgoFeatures(result.host))
})

test('PGO training corpus exercises text, gradients, shadows, blur, auto-layout, and components', () => {
  const cases = workload()
  assert.equal(cases.length, 3)
  const nodes = Object.values(cases[0].document.nodes)
  assert.ok(nodes.some(n => n.kind === 'text' && n.textStyle?.wrap === true))
  assert.ok(nodes.some(n => n.fills?.some(f => f.kind === 'linear')))
  assert.ok(nodes.some(n => n.effects?.some(e => e.kind === 'shadow')))
  assert.ok(nodes.some(n => n.effects?.some(e => e.kind === 'blur')))
  assert.ok(nodes.some(n => n.kind === 'frame' && n.layout?.mode === 'horizontal'))
  const master = nodes.find(n => n.kind === 'frame' && n.component)
  assert.ok(master)
  assert.ok(nodes.some(n => n.kind === 'frame' && n.instance?.componentId === master.id))
  assert.ok(nodes.every(n => !n.cornerRadius))
  assert.ok(nodes.some(n => n.kind === 'rectangle' && n.radii?.length === 4))
  assert.ok(nodes.every(n => (n.fills ?? []).every(f => f.color) && (n.effects ?? []).every(e => e.color)))
})
