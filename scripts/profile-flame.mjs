#!/usr/bin/env node
// Full-stack flamegraph (火炬图) / profiling entry point.
//
//   node scripts/profile-flame.mjs --target=samply   [--keep-names [--stage-sidecars]] [--skip-build]
//                                                    [--rate=1000] [--out=DIR] [--dry-run] -- <command> [args...]
//   node scripts/profile-flame.mjs --target=xctrace  [--keep-names] [--skip-build] [--time-limit=SECONDS]
//                                                    [--out=DIR] [--dry-run] -- <command> [args...]
//   node scripts/profile-flame.mjs --target=cdp      --input=<cpu-profiles.json|profile.cpuprofile> [--out=DIR] [--dry-run]
//   node scripts/profile-flame.mjs --target=inferno  --input=<cpu-profiles.json|profile.cpuprofile|stacks.folded> [--out=DIR] [--dry-run]
//
// Targets:
//   samply   Wrap an Electron/Node benchmark command with `samply record`. samply
//            samples the whole launched process tree: Electron main + Helper
//            (Renderer/GPU/Utility) processes, every Rust sidecar they spawn
//            (design-prepare, design-render, desktop backend, agent), and the
//            user-space GPU driver frames (Metal/AGX) those processes call into.
//            On macOS it also records off-CPU samples, so lock/IPC waits show up
//            as stacks instead of idle gaps. The saved profile opens in the
//            Firefox Profiler (`samply load <file>`).
//   cdp      Pure-JS conversion of existing V8 .cpuprofile JSON (single profile
//            or the profile-canvas.mjs cpu-profiles.json envelope) into folded
//            stacks, speedscope JSON, and a self-contained interactive inferno-
//            style flamegraph HTML. No external dependencies.
//   inferno  Fold the same V8 input (or pass through an existing .folded file)
//            and render it with the real `inferno-flamegraph` binary
//            (`cargo install inferno`). Fails closed when the binary is absent.
//   xctrace  macOS-only wrapper around `xcrun xctrace record --template
//            'Metal System Trace'` for Metal API/GPU hardware timelines plus
//            CPU samples of the launched process tree.
//
// --keep-names prep builds (opt-in, default off):
//   * WASM kernel: design-studio/scripts/build-web.py --profile profiling --keep-names
//     (retains the WASM name section so kernel frames are readable in V8 profiles).
//   * Rust sidecars: cargo build --profile profiling with RUSTFLAGS carrying
//     -C force-frame-pointers=yes (plus macOS split-debuginfo=unpacked, which
//     RUSTFLAGS would otherwise shadow from .cargo/config.toml).
// --stage-sidecars additionally copies the profiling-built native binaries into
// frontend/design-desktop/dist/{bin,sidecar} so a wrapped Electron run executes
// them; this is an explicit profiling override of the staged build.
//
// Pure conversion/planning functions are exported for scripts/profile-flame.test.mjs.

import { spawnSync } from 'node:child_process'
import { cp, mkdir, mkdtemp, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { PROFILING_SIDECAR_MARKER } from '../frontend/design-desktop/scripts/build-inputs.mjs'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

export const PROFILE_TARGETS = Object.freeze(['samply', 'cdp', 'inferno', 'xctrace'])

// The four native binaries the desktop host stages (build.mjs): backend sidecar
// plus bin/ render, prepare and agent. One cargo graph, one profiling build.
export const RUST_PROFILING_BINARIES = Object.freeze([
  ['futureox-design-desktop-backend', 'futureox-design-desktop-backend'],
  ['futureox-design-gpu', 'design-render'],
  ['futureox-design-kernel', 'design-prepare'],
  ['futureox-design-agent', 'futureox-design-agent'],
])

export const FORCE_FRAME_POINTERS = '-C force-frame-pointers=yes'
export const XCTRACE_TEMPLATE = 'Metal System Trace'
export const DEFAULT_SAMPLE_RATE_HZ = 1000

function usageError(message) {
  const error = new Error(message)
  error.exitCode = 2
  return error
}

const USAGE = `Usage:
  node scripts/profile-flame.mjs --target=samply [--keep-names [--stage-sidecars]] [--skip-build] [--rate=HZ] [--out=DIR] [--dry-run] -- <command> [args...]
  node scripts/profile-flame.mjs --target=xctrace [--keep-names] [--skip-build] [--time-limit=SECONDS] [--out=DIR] [--dry-run] -- <command> [args...]
  node scripts/profile-flame.mjs --target=cdp --input=<cpu-profiles.json|profile.cpuprofile> [--out=DIR] [--dry-run]
  node scripts/profile-flame.mjs --target=inferno --input=<cpu-profiles.json|profile.cpuprofile|stacks.folded> [--out=DIR] [--dry-run]

Options:
  --target=TARGET     samply | cdp | inferno | xctrace (required)
  --input=PATH        V8 .cpuprofile, profile-canvas.mjs cpu-profiles.json envelope, or .folded (cdp/inferno)
  --out=DIR           Output directory (default: profiling-out)
  --keep-names        Prep WASM (--keep-names) and Rust ([profile.profiling] + force-frame-pointers) builds
  --stage-sidecars    With --keep-names: copy profiling-built native binaries into desktop dist/{bin,sidecar}
  --skip-build        Skip the --keep-names prep builds (record only)
  --rate=HZ           samply sampling rate (default ${DEFAULT_SAMPLE_RATE_HZ})
  --time-limit=SEC    xctrace recording time limit in seconds
  --dry-run           Print the planned commands/outputs as JSON; execute and write nothing
  --help              Show this help
Everything after -- is the wrapped command (samply/xctrace).`

/** Parse and validate CLI arguments. Fails closed (exitCode 2) on any unknown
 * option, missing requirement, or out-of-range value; never guesses intent. */
export function parseProfileFlameArgs(argv) {
  const options = {
    target: null, input: null, out: 'profiling-out', keepNames: false, stageSidecars: false,
    skipBuild: false, dryRun: false, rate: DEFAULT_SAMPLE_RATE_HZ, timeLimit: null, help: false,
  }
  const command = []
  let afterSeparator = false
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (afterSeparator) { command.push(arg); continue }
    if (arg === '--') { afterSeparator = true; continue }
    if (arg === '--help' || arg === '-h') { options.help = true; continue }
    if (arg === '--keep-names') { options.keepNames = true; continue }
    if (arg === '--stage-sidecars') { options.stageSidecars = true; continue }
    if (arg === '--skip-build') { options.skipBuild = true; continue }
    if (arg === '--dry-run') { options.dryRun = true; continue }
    const inline = /^--(target|input|out|rate|time-limit)=(.*)$/.exec(arg)
    if (!inline) throw usageError(`unknown argument: ${arg}\n${USAGE}`)
    const [, name, value] = inline
    if (!value) throw usageError(`--${name} requires a non-empty value`)
    if (name === 'target') options.target = value
    else if (name === 'input') options.input = value
    else if (name === 'out') options.out = value
    else if (name === 'rate') {
      const rate = Number(value)
      if (!Number.isFinite(rate) || rate <= 0 || rate > 100000) throw usageError(`--rate must be a positive number <= 100000 (got ${value})`)
      options.rate = rate
    } else if (name === 'time-limit') {
      const seconds = Number(value)
      if (!Number.isFinite(seconds) || seconds <= 0) throw usageError(`--time-limit must be positive seconds (got ${value})`)
      options.timeLimit = seconds
    }
  }
  if (options.help) return { ...options, command }
  if (!options.target) throw usageError(`--target is required (one of ${PROFILE_TARGETS.join('|')})\n${USAGE}`)
  if (!PROFILE_TARGETS.includes(options.target)) throw usageError(`unknown --target: ${options.target} (expected ${PROFILE_TARGETS.join('|')})`)
  if (options.target === 'cdp' || options.target === 'inferno') {
    if (!options.input) throw usageError(`--target=${options.target} requires --input=<file>`)
    if (command.length) throw usageError(`--target=${options.target} does not wrap a command; remove the arguments after --`)
  } else {
    if (!command.length) throw usageError(`--target=${options.target} requires a command after -- (e.g. -- node frontend/design-desktop/scripts/profile-canvas.mjs FIXTURE OUT)`)
    if (options.input) throw usageError(`--input is only valid for --target=cdp|inferno`)
  }
  if (options.stageSidecars && (!options.keepNames || options.skipBuild)) {
    throw usageError('--stage-sidecars requires --keep-names without --skip-build (there would be no profiling binaries to stage)')
  }
  if (options.stageSidecars && options.target !== 'samply' && options.target !== 'xctrace') {
    throw usageError('--stage-sidecars is only valid for --target=samply|xctrace')
  }
  return { ...options, command }
}

/** Frame label matching profile-canvas.mjs flamegraph naming so folded stacks,
 * speedscope and HTML all agree with the existing SVG output. */
function frameLabel(callFrame) {
  const name = callFrame?.functionName || '(anonymous)'
  const file = callFrame?.url ? String(callFrame.url).split('/').pop() : ''
  const label = file ? `${name} ${file}` : name
  // Folded stacks are `;`-separated and line-based; keep both intact.
  return label.replace(/;/g, ':').replace(/[\r\n]+/g, ' ')
}

/** Validate one V8 CPU profile and expand every positively-weighted sample into
 * a root→leaf frame stack. Malformed input fails closed with a structured error;
 * zero/negative timeDeltas (V8 emits them at profile boundaries) are skipped. */
export function cpuProfileStacks(profile) {
  if (!profile || typeof profile !== 'object') throw new Error('CPU profile must be an object')
  const { nodes, samples, timeDeltas } = profile
  if (!Array.isArray(nodes) || !nodes.length) throw new Error('CPU profile has no nodes')
  if (!Array.isArray(samples)) throw new Error('CPU profile has no samples array')
  if (!Array.isArray(timeDeltas) || timeDeltas.length !== samples.length) {
    throw new Error('CPU profile timeDeltas must be an array aligned with samples')
  }
  const byId = new Map()
  for (const node of nodes) {
    if (!node || typeof node.id !== 'number') throw new Error('CPU profile node without numeric id')
    if (byId.has(node.id)) throw new Error(`CPU profile duplicate node id ${node.id}`)
    byId.set(node.id, node)
  }
  const parent = new Map()
  for (const node of nodes) {
    for (const child of node.children ?? []) {
      if (!byId.has(child)) throw new Error(`CPU profile node ${node.id} references missing child ${child}`)
      if (parent.has(child)) throw new Error(`CPU profile node ${child} has multiple parents`)
      parent.set(child, node.id)
    }
  }
  // A sample re-visits the same few thousand nodes thousands of times; build
  // each node's frame once instead of re-labelling it on every visit.
  const frameById = new Map()
  const stacks = []
  const seen = new Set()
  let totalUs = 0
  for (let i = 0; i < samples.length; i++) {
    const weight = timeDeltas[i]
    if (!(weight > 0)) continue
    const frames = []
    seen.clear()
    let id = samples[i]
    while (id !== undefined) {
      if (seen.has(id)) throw new Error(`CPU profile parent cycle at node ${id}`)
      seen.add(id)
      let frame = frameById.get(id)
      if (frame === undefined) {
        const node = byId.get(id)
        if (!node) throw new Error(`CPU profile sample references unknown node ${id}`)
        const callFrame = node.callFrame ?? {}
        frame = {
          name: frameLabel(callFrame),
          file: callFrame.url ? String(callFrame.url) : undefined,
          line: Number.isInteger(callFrame.lineNumber) && callFrame.lineNumber >= 0 ? callFrame.lineNumber + 1 : undefined,
        }
        frameById.set(id, frame)
      }
      frames.push(frame)
      id = parent.get(id)
    }
    frames.reverse()
    stacks.push({ frames, weight })
    totalUs += weight
  }
  if (!stacks.length) throw new Error('CPU profile has no positively-weighted samples; nothing to fold')
  const startValue = Number.isFinite(profile.startTime) ? profile.startTime : 0
  const endValue = Number.isFinite(profile.endTime) ? profile.endTime : startValue + totalUs
  return { stacks, totalUs, sampleCount: samples.length, usedSamples: stacks.length, startValue, endValue }
}

/** Aggregate identical root→leaf stacks into sorted folded entries. */
export function aggregateStacks(stacks) {
  const weights = new Map()
  for (const { frames, weight } of stacks) {
    const names = frames.map(frame => frame.name)
    const key = names.join(';')
    const entry = weights.get(key)
    if (entry) entry.weight += weight
    else weights.set(key, { stack: names, weight })
  }
  return [...weights.values()].sort((a, b) => b.weight - a.weight || (a.stack.join(';') < b.stack.join(';') ? -1 : 1))
}

/** Brendan Gregg / inferno folded stacks: `root;child;leaf <microseconds>`. */
export function foldCpuProfile(profile) {
  return foldStacks(cpuProfileStacks(profile))
}

/** Fold an already-expanded `cpuProfileStacks` result so a caller that needs
 * several renderings of one profile expands the samples only once. */
function foldStacks({ stacks, totalUs, sampleCount, usedSamples }) {
  const entries = aggregateStacks(stacks)
  const folded = entries.map(entry => `${entry.stack.join(';')} ${entry.weight}`).join('\n') + '\n'
  return { folded, entries, totalUs, sampleCount, usedSamples }
}

/** speedscope "sampled" file format (https://www.speedscope.app/), weights in µs. */
export function cpuProfileToSpeedscope(name, profile) {
  return speedscopeFromStacks(name, cpuProfileStacks(profile))
}

function speedscopeFromStacks(name, { stacks, startValue, endValue }) {
  const frames = []
  const frameIndex = new Map()
  const samples = []
  const weights = []
  for (const stack of stacks) {
    const indices = stack.frames.map(frame => {
      const key = `${frame.name}\u0000${frame.file ?? ''}\u0000${frame.line ?? ''}`
      let index = frameIndex.get(key)
      if (index === undefined) {
        index = frames.length
        frameIndex.set(key, index)
        frames.push({ name: frame.name, ...(frame.file ? { file: frame.file } : {}), ...(frame.line ? { line: frame.line } : {}) })
      }
      return index
    })
    samples.push(indices)
    weights.push(stack.weight)
  }
  return {
    $schema: 'https://www.speedscope.app/file-format-schema.json',
    shared: { frames },
    profiles: [{ type: 'sampled', name, unit: 'microseconds', startValue, endValue, samples, weights }],
    name,
    activeProfileIndex: 0,
    exporter: 'futureox-profile-flame',
  }
}

/** Build a self/total flame tree from folded entries for the HTML renderer. */
export function flameTreeFromEntries(entries) {
  const synthetic = { id: 0, name: '(all)', self: 0, total: 0, children: [] }
  // A frame's children are looked up by name on every stack that passes
  // through it; index them so the lookup is not a linear scan per frame.
  const childIndex = new Map()
  let nextId = 1
  for (const { stack, weight } of entries) {
    synthetic.total += weight
    let node = synthetic
    for (const name of stack) {
      let byName = childIndex.get(node)
      if (!byName) {
        byName = new Map()
        childIndex.set(node, byName)
      }
      let child = byName.get(name)
      if (!child) {
        child = { id: nextId++, name, self: 0, total: 0, children: [] }
        byName.set(name, child)
        node.children.push(child)
      }
      child.total += weight
      node = child
    }
    node.self += weight
  }
  const sortRecursive = node => {
    node.children.sort((a, b) => b.total - a.total || (a.name < b.name ? -1 : 1))
    node.children.forEach(sortRecursive)
  }
  sortRecursive(synthetic)
  // Collapse the synthetic wrapper when every sample shares one real root.
  return synthetic.children.length === 1 && synthetic.self === 0 ? synthetic.children[0] : synthetic
}

/** Self-contained interactive flamegraph HTML (inferno-style warm palette,
 * click-to-zoom, reset, substring search). Pure string generation: no deps,
 * no network, opens from file://. Frame data is embedded as JSON with `<`
 * escaped so hostile function names cannot break out of the script block. */
export function flamegraphHtml(title, foldedResult) {
  const { entries, totalUs, usedSamples, sampleCount } = foldedResult
  const tree = flameTreeFromEntries(entries)
  const data = { title, totalUs, samples: usedSamples, sampleCount, tree }
  const json = JSON.stringify(data).replace(/</g, '\\u003c')
  const safeTitle = String(title).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]))
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>${safeTitle} — flamegraph</title>
<style>
body{margin:0;background:#1e1e1e;color:#ddd;font:12px/1.5 monospace}
header{padding:8px 10px;display:flex;gap:10px;align-items:center;flex-wrap:wrap}
input{background:#2a2a2a;color:#ddd;border:1px solid #444;padding:4px 6px;font:inherit;min-width:220px}
button{background:#333;color:#ddd;border:1px solid #555;padding:4px 8px;font:inherit;cursor:pointer}
#chart{width:100%;display:block}
rect.frame{stroke:#1e1e1e;stroke-width:0.3;cursor:pointer}
rect.dim{opacity:0.22}
text{pointer-events:none;fill:#111}
</style>
</head>
<body>
<header>
<strong>${safeTitle}</strong>
<span id="stats"></span>
<button id="reset" type="button">Reset zoom</button>
<input id="search" type="search" placeholder="Search frames (substring)">
<span id="matched"></span>
</header>
<svg id="chart" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="flamegraph"></svg>
<noscript><p>This flamegraph needs JavaScript for zoom/search; the folded stacks file renders without it.</p></noscript>
<script id="flame-data" type="application/json">${json}</script>
<script>
(function () {
var data = JSON.parse(document.getElementById('flame-data').textContent)
var W = 1200, ROW = 18
var svg = document.getElementById('chart')
var root = data.tree, query = ''
var byId = new Map()
;(function index(node) { byId.set(node.id, node); node.children.forEach(index) })(data.tree)
document.getElementById('stats').textContent =
  'total ' + (data.totalUs / 1000).toFixed(1) + 'ms · ' + data.samples + '/' + data.sampleCount + ' samples · click a frame to zoom'
function hash(s) { var h = 0; for (var i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0; return Math.abs(h) }
function color(name) { var h = hash(name); return 'hsl(' + (h % 45) + ',92%,' + (52 + (h % 14)) + '%)' }
function esc(s) { return String(s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c] }) }
function render() {
  var rects = [], maxDepth = 0, total = root.total || 1, matches = 0
  function draw(node, x, depth) {
    if (node.total <= 0) return
    maxDepth = Math.max(maxDepth, depth)
    var w = node.total / total * W
    if (w >= 0.4) {
      var match = !query || node.name.toLowerCase().indexOf(query) >= 0
      if (query && match) matches++
      rects.push('<rect class="frame' + (query && !match ? ' dim' : '') + '" data-id="' + node.id +
        '" x="' + x.toFixed(2) + '" y="' + (depth * ROW) + '" width="' + Math.max(w - 0.3, 0.3).toFixed(2) +
        '" height="' + (ROW - 1) + '" fill="' + color(node.name) + '"><title>' + esc(node.name) +
        ' — self ' + (node.self / 1000).toFixed(1) + 'ms, total ' + (node.total / 1000).toFixed(1) +
        'ms (' + (100 * node.total / total).toFixed(1) + '%)</title></rect>')
      if (w > 40) {
        var label = node.name.length > w / 6 ? node.name.slice(0, Math.max(3, Math.floor(w / 6))) + '…' : node.name
        rects.push('<text x="' + (x + 3).toFixed(2) + '" y="' + (depth * ROW + 12) + '" font-size="10">' + esc(label) + '</text>')
      }
    }
    var cx = x
    for (var i = 0; i < node.children.length; i++) { draw(node.children[i], cx, depth + 1); cx += node.children[i].total / total * W }
  }
  draw(root, 0, 0)
  svg.setAttribute('viewBox', '0 0 ' + W + ' ' + ((maxDepth + 1) * ROW + 8))
  svg.innerHTML = rects.join('')
  document.getElementById('matched').textContent = query ? matches + ' frames match' : ''
}
svg.addEventListener('click', function (event) {
  var target = event.target
  if (target.tagName !== 'rect' || !target.hasAttribute('data-id')) return
  var node = byId.get(Number(target.getAttribute('data-id')))
  if (node) { root = node; render() }
})
document.getElementById('reset').addEventListener('click', function () { root = data.tree; render() })
document.getElementById('search').addEventListener('input', function (event) { query = event.target.value.toLowerCase(); render() })
render()
})()
</script>
</body>
</html>
`
}

/** Accept a single V8 .cpuprofile or the profile-canvas.mjs envelope
 * `{profiles:[{target,profile}],errors}` and normalize to named profiles. */
export function normalizeCpuProfileInput(parsed, sourceName = 'cpu-profile') {
  if (parsed && Array.isArray(parsed.profiles)) {
    if (!parsed.profiles.length) throw new Error('profile envelope contains no profiles')
    return parsed.profiles.map((entry, index) => {
      if (!entry || typeof entry !== 'object' || !entry.profile) throw new Error(`profile envelope entry ${index} has no profile`)
      return { name: targetLabel(entry.target, index), profile: entry.profile }
    })
  }
  if (parsed && Array.isArray(parsed.nodes)) return [{ name: sourceName, profile: parsed }]
  throw new Error('input is neither a V8 .cpuprofile nor a profile-canvas.mjs cpu-profiles.json envelope')
}

function targetLabel(target, index) {
  if (typeof target === 'string' && target) return target
  if (target && typeof target === 'object') {
    const type = target.type ?? 'target'
    const url = typeof target.url === 'string' && target.url ? target.url.split('/').pop() : ''
    return url ? `${type} ${url}` : String(type)
  }
  return `profile-${index}`
}

/** Filesystem-safe tag, same rule as profile-canvas.mjs flamegraph-<tag>.svg. */
export function sanitizeTargetTag(name) {
  return String(name).replace(/[^A-Za-z0-9_-]/g, '_') || 'profile'
}

/** samply record plan. `--save-only` writes the profile without opening a
 * browser; `samply load <file>` serves symbols later. samply samples the whole
 * launched process tree (Electron helpers + Rust sidecars + user-space GPU
 * driver frames), with off-CPU samples on macOS/Windows. */
export function planSamplyRecord({ command, rate = DEFAULT_SAMPLE_RATE_HZ, outputPath }) {
  if (!Array.isArray(command) || !command.length) throw new Error('samply record requires a command to wrap')
  if (!Number.isFinite(rate) || rate <= 0) throw new Error(`invalid samply rate: ${rate}`)
  if (!outputPath) throw new Error('samply record requires an output path')
  return { cmd: 'samply', args: ['record', '--rate', String(rate), '--output', outputPath, '--save-only', '--', ...command] }
}

/** macOS Metal System Trace plan. Captures Metal API calls, GPU hardware
 * counters and CPU samples for the launched process tree; open the .trace
 * bundle in Instruments or export tables with `xcrun xctrace export`. */
export function planXctraceRecord({ command, outputPath, timeLimitSeconds = null, platform = process.platform }) {
  if (platform !== 'darwin') throw new Error(`xctrace requires macOS (darwin); this host is ${platform}`)
  if (!Array.isArray(command) || !command.length) throw new Error('xctrace record requires a command to wrap')
  if (!outputPath) throw new Error('xctrace record requires an output path')
  const args = ['xctrace', 'record', '--template', XCTRACE_TEMPLATE, '--output', outputPath]
  if (timeLimitSeconds !== null) {
    if (!Number.isFinite(timeLimitSeconds) || timeLimitSeconds <= 0) throw new Error(`invalid xctrace time limit: ${timeLimitSeconds}`)
    args.push('--time-limit', `${timeLimitSeconds}s`)
  }
  args.push('--launch', '--', ...command)
  return { cmd: 'xcrun', args }
}

/** inferno-flamegraph plan: folded stacks on stdin, deterministic-color SVG on
 * stdout. The binary comes from `cargo install inferno`; absence fails closed. */
export function planInfernoRender({ title }) {
  return { cmd: 'inferno-flamegraph', args: ['--deterministic', '--title', String(title)] }
}

/** RUSTFLAGS for profiling builds: force frame pointers so samplers unwind
 * optimized release code; on macOS also keep split-debuginfo=unpacked because
 * RUSTFLAGS shadows the target rustflags in .cargo/config.toml. */
export function profilingRustflags(platform, existing = '') {
  const flags = String(existing ?? '').split(/\s+/).filter(Boolean)
  const joined = flags.join(' ')
  if (!joined.includes('force-frame-pointers')) flags.push('-C', 'force-frame-pointers=yes')
  if (platform === 'darwin' && !joined.includes('split-debuginfo')) flags.push('-C', 'split-debuginfo=unpacked')
  return flags.join(' ')
}

/** Opt-in prep builds for --keep-names. Default (no flag) plans nothing, so
 * normal runs never mutate WASM bindings or native artifacts. */
export function planProfilingBuilds({ keepNames, skipBuild = false, platform = process.platform, existingRustflags = '', nodeExec = process.execPath } = {}) {
  if (!keepNames || skipBuild) return { wasm: null, rust: null }
  return {
    wasm: {
      cmd: nodeExec,
      args: ['scripts/run-python.mjs', 'design-studio/scripts/build-web.py', '--profile', 'profiling', '--keep-names'],
      cwd: REPO_ROOT,
    },
    rust: {
      cmd: 'cargo',
      args: ['build', '--locked', '--profile', 'profiling', '--manifest-path', 'design-studio/Cargo.toml',
        ...RUST_PROFILING_BINARIES.flatMap(([pkg, bin]) => ['-p', pkg, '--bin', bin])],
      cwd: REPO_ROOT,
      env: { RUSTFLAGS: profilingRustflags(platform, existingRustflags) },
    },
  }
}

function runPlan(plan, env = {}) {
  const result = spawnSync(plan.cmd, plan.args, { cwd: plan.cwd ?? REPO_ROOT, stdio: 'inherit', env: { ...process.env, ...env } })
  if (result.error) throw new Error(`failed to launch ${plan.cmd}: ${result.error.message}`)
  if (result.status !== 0) throw new Error(`${plan.cmd} exited with ${result.status ?? `signal ${result.signal}`}`)
}

async function convertCdpInput(options) {
  const inputPath = path.resolve(options.input)
  const parsed = JSON.parse(await readFile(inputPath, 'utf8'))
  const base = path.basename(inputPath).replace(/\.(cpuprofile|json)$/i, '') || 'cpu-profile'
  const profiles = normalizeCpuProfileInput(parsed, base)
  const outDir = path.resolve(options.out)
  const outputs = []
  const usedTags = new Set()
  for (const { name, profile } of profiles) {
    let tag = sanitizeTargetTag(name)
    for (let suffix = 2; usedTags.has(tag); suffix++) tag = `${sanitizeTargetTag(name)}-${suffix}`
    usedTags.add(tag)
    // Folded stacks, speedscope and the HTML tree all read the same expanded
    // samples, so expand the profile once instead of once per output.
    const stackResult = cpuProfileStacks(profile)
    const foldedResult = foldStacks(stackResult)
    const foldedPath = path.join(outDir, `${tag}.folded`)
    const speedscopePath = path.join(outDir, `${tag}.speedscope.json`)
    const htmlPath = path.join(outDir, `${tag}.flamegraph.html`)
    outputs.push({ name, tag, folded: foldedPath, speedscope: speedscopePath, html: htmlPath, totalUs: foldedResult.totalUs, samples: foldedResult.usedSamples })
    if (options.dryRun) continue
    await mkdir(outDir, { recursive: true })
    await writeFile(foldedPath, foldedResult.folded, 'utf8')
    await writeFile(speedscopePath, JSON.stringify(speedscopeFromStacks(name, stackResult), null, 2) + '\n', 'utf8')
    await writeFile(htmlPath, flamegraphHtml(name, foldedResult), 'utf8')
  }
  return { target: 'cdp', input: inputPath, outputs }
}

async function convertInfernoInput(options) {
  const inputPath = path.resolve(options.input)
  const outDir = path.resolve(options.out)
  const isFolded = /\.folded$/i.test(inputPath)
  const outputs = []
  const jobs = []
  if (isFolded) {
    const folded = await readFile(inputPath, 'utf8')
    if (!folded.trim()) throw new Error(`folded input is empty: ${inputPath}`)
    const tag = sanitizeTargetTag(path.basename(inputPath).replace(/\.folded$/i, ''))
    const svgPath = path.join(outDir, `${tag}.inferno.svg`)
    outputs.push({ name: tag, folded: inputPath, svg: svgPath })
    jobs.push({ folded, svgPath, title: tag })
  } else {
    const parsed = JSON.parse(await readFile(inputPath, 'utf8'))
    const base = path.basename(inputPath).replace(/\.(cpuprofile|json)$/i, '') || 'cpu-profile'
    const usedTags = new Set()
    for (const { name, profile } of normalizeCpuProfileInput(parsed, base)) {
      let tag = sanitizeTargetTag(name)
      for (let suffix = 2; usedTags.has(tag); suffix++) tag = `${sanitizeTargetTag(name)}-${suffix}`
      usedTags.add(tag)
      const foldedResult = foldCpuProfile(profile)
      const foldedPath = path.join(outDir, `${tag}.folded`)
      const svgPath = path.join(outDir, `${tag}.inferno.svg`)
      outputs.push({ name, tag, folded: foldedPath, svg: svgPath, totalUs: foldedResult.totalUs, samples: foldedResult.usedSamples })
      jobs.push({ folded: foldedResult.folded, foldedPath, svgPath, title: name })
    }
  }
  if (!options.dryRun) {
    const plan = planInfernoRender({ title: 'futureox' })
    const probe = spawnSync(plan.cmd, ['--version'], { stdio: 'ignore' })
    if (probe.error || probe.status !== 0) {
      throw new Error('inferno-flamegraph is not available; install it with `cargo install inferno` (or use --target=cdp for the dependency-free HTML flamegraph)')
    }
    await mkdir(outDir, { recursive: true })
    for (const job of jobs) {
      if (job.foldedPath) await writeFile(job.foldedPath, job.folded, 'utf8')
      const result = spawnSync(plan.cmd, ['--deterministic', '--title', job.title], { input: job.folded, maxBuffer: 64 * 1024 * 1024 })
      if (result.error) throw new Error(`failed to launch inferno-flamegraph: ${result.error.message}`)
      if (result.status !== 0) throw new Error(`inferno-flamegraph exited with ${result.status}: ${String(result.stderr).slice(0, 2000)}`)
      await writeFile(job.svgPath, result.stdout)
    }
  }
  return { target: 'inferno', input: inputPath, outputs }
}

async function stageProfilingSidecars() {
  const targetRoot = process.env.CARGO_TARGET_DIR ? path.resolve(process.env.CARGO_TARGET_DIR) : path.join(REPO_ROOT, 'design-studio/target')
  const profileDir = path.join(targetRoot, 'profiling')
  const dist = path.join(REPO_ROOT, 'frontend/design-desktop/dist')
  const exe = process.platform === 'win32' ? '.exe' : ''
  const replacements = RUST_PROFILING_BINARIES.map(([, bin]) => {
    const name = bin + exe
    const directory = bin === 'futureox-design-desktop-backend' ? 'sidecar' : 'bin'
    return { name, source: path.join(profileDir, name), dest: path.join(dist, directory, name) }
  })
  for (const { source } of replacements) {
    const info = await stat(source)
    if (!info.isFile() || !info.size) throw new Error('Profiling binary must be a nonempty file')
  }
  await mkdir(dist, { recursive: true })
  const staging = await mkdtemp(path.join(dist, '.profiling-sidecars-'))
  try {
    for (const { name, source, dest } of replacements) {
      await cp(source, path.join(staging, name))
      await mkdir(path.dirname(dest), { recursive: true })
    }
    // Once replacement begins, only a completed profiling install can launch
    // profile-canvas. A regular package requires the normal build artifacts.
    const marker = path.join(dist, PROFILING_SIDECAR_MARKER)
    const stagedMarker = path.join(staging, PROFILING_SIDECAR_MARKER)
    await writeFile(stagedMarker, 'staging\n')
    await rename(stagedMarker, marker)
    for (const { name, dest } of replacements) await rename(path.join(staging, name), dest)
    await writeFile(stagedMarker, 'ready\n')
    await rename(stagedMarker, marker)
    return replacements.map(({ dest }) => dest)
  } finally {
    await rm(staging, { recursive: true, force: true })
  }
}

async function main() {
  let options
  try {
    options = parseProfileFlameArgs(process.argv.slice(2))
  } catch (error) {
    console.error(`ERROR: ${error.message}`)
    process.exit(error.exitCode ?? 2)
  }
  if (options.help) {
    console.log(USAGE)
    return
  }
  try {
    if (options.target === 'cdp' || options.target === 'inferno') {
      const summary = options.target === 'cdp' ? await convertCdpInput(options) : await convertInfernoInput(options)
      console.log(JSON.stringify({ ...summary, dryRun: options.dryRun }, null, 2))
      return
    }
    const outDir = path.resolve(options.out)
    const builds = planProfilingBuilds({
      keepNames: options.keepNames, skipBuild: options.skipBuild,
      platform: process.platform, existingRustflags: process.env.RUSTFLAGS ?? '',
    })
    const recordPlan = options.target === 'samply'
      ? planSamplyRecord({ command: options.command, rate: options.rate, outputPath: path.join(outDir, 'samply-profile.json') })
      : planXctraceRecord({ command: options.command, outputPath: path.join(outDir, 'metal-system-trace.trace'), timeLimitSeconds: options.timeLimit })
    const plan = {
      target: options.target,
      builds,
      stageSidecars: options.stageSidecars ? path.join(REPO_ROOT, 'frontend/design-desktop/dist') : null,
      record: recordPlan,
      outDir,
    }
    if (options.dryRun) {
      console.log(JSON.stringify(plan, null, 2))
      return
    }
    await mkdir(outDir, { recursive: true })
    if (builds.wasm) runPlan(builds.wasm)
    if (builds.rust) runPlan(builds.rust, builds.rust.env)
    if (options.stageSidecars) {
      const staged = await stageProfilingSidecars()
      console.log(JSON.stringify({ stagedSidecars: staged }))
    }
    const result = spawnSync(recordPlan.cmd, recordPlan.args, { cwd: REPO_ROOT, stdio: 'inherit' })
    if (result.error) throw new Error(`failed to launch ${recordPlan.cmd}: ${result.error.message} (is it installed and on PATH?)`)
    if (result.status !== 0) {
      console.error(`ERROR: ${recordPlan.cmd} exited with ${result.status ?? `signal ${result.signal}`}`)
      process.exitCode = result.status ?? 1
      return
    }
    console.log(JSON.stringify({ target: options.target, profile: recordPlan.args[recordPlan.args.indexOf('--output') + 1] }))
  } catch (error) {
    console.error(`ERROR: ${error.message}`)
    process.exitCode = 1
  }
}

const isEntry = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isEntry) {
  await main()
}
