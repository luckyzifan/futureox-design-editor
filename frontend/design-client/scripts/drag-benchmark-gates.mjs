import { isAbsolute } from 'node:path'

// Pure policy for benchmark-nested-drag.mjs: threshold table, quantile math,
// warmup handling, display-tier selection, gate verdicts, variant scenario
// plans and the per-variant playbook text. No Electron, no document model, no
// kernel imports, so `node --test` can verify every decision without a desktop
// build. The first large pan also has its own release budget in
// docs/verification/DRAG_FRAME_BUDGET_GATES.zh-CN.md.

export class UsageError extends Error {}

export const LEAF_COUNTS = Object.freeze([300, 3000, 20000])
export const VARIANT_NAMES = Object.freeze([
  'single', 'multi-10', 'multi-16', 'multi-17', 'multi-100', 'multi-500',
  'flow-dragout', 'alt-copy', 'cross-parent', 'resize', 'hand-pan', 'hand-pan-forward',
])

// §8 targets. The rAF rows publish targets only for the single-node drag at
// 3000 nodes; the >25ms stall row is stated on the 60 Hz tier. The releaseMs
// rows are stated per node count for every drag gesture. Anything outside
// these rows has no measured basis and stays NOT_ASSERTED.
export const DRAG_RAF_P95_MS = Object.freeze({ 60: 16.7, 120: 8.3 })
export const RAF_SPIKE_MS = 25
export const DRAG_RELEASE_MS = Object.freeze({ 3000: 150, 20000: 400 })
export const RAF_ASSERTED_COUNTS = Object.freeze([3000])
export const RAF_ASSERTED_VARIANTS = Object.freeze(['single'])
export const SPIKE_ASSERTED_TIER_HZ = Object.freeze([60])
export const THRESHOLD_SOURCE = 'docs/verification/DRAG_FRAME_BUDGET_GATES.zh-CN.md'
export const SAMPLING_METHOD = 'Each of 3 rounds records requestAnimationFrame timestamps around 24 pointer steps. Rounds 2–3 supply interpolated P50/P95, strict spike counts and worst warm releaseMs. Each release runs from pointer-up to the native precise frame. firstReleaseMs reports round 1 separately and is gated for the 20000-leaf hand pan.'

export const DRAG_BENCHMARK_USAGE = [
  'Usage: bun frontend/design-client/scripts/benchmark-nested-drag.mjs <checkout> {300|3000|20000}',
  '  [--variant=single|multi-10|multi-16|multi-17|multi-100|multi-500|flow-dragout|alt-copy|cross-parent|resize|hand-pan|hand-pan-forward]',
  '  [--thresholds=off|report|strict] [--display-hz=60|120] [--json-out=/abs/report.json] [--trace-json]',
  '',
  'Real Electron + WebGPU drag benchmark against a prebuilt desktop dist. Defaults:',
  'variant=single, thresholds=report (thresholds never fail the run; strict exits non-zero',
  'when a published target is exceeded, and with code 3 when nothing was asserted). Unknown',
  'display refresh rates assert the 60 Hz',
  'tier only. Metrics without targets print NOT_ASSERTED. The 20000-leaf hand-pan',
  'checks the first and warm releases separately.',
  'Requires frontend/design-desktop/dist/build-manifest.json matching the source fingerprint.',
].join('\n')

const THRESHOLD_MODES = Object.freeze(['off', 'report', 'strict'])

/** Exit status of a thresholds run. `report` never fails. `strict` fails an exceeded
 * target and also a run that asserted nothing: a gate that checked no threshold has
 * not passed, so it must not exit 0. The two outcomes use distinct codes so a caller
 * can tell an exceeded target from a run without any published target. */
export const STRICT_EXIT = Object.freeze({ PASS: 0, FAIL: 1, NOT_ASSERTED: 3 })
export function thresholdsExitCode(mode, gates) {
  if (mode !== 'strict') return 0
  if (!gates) return STRICT_EXIT.NOT_ASSERTED
  const verdict = gates.verdict
  return typeof verdict === 'string' && Object.hasOwn(STRICT_EXIT, verdict)
    ? STRICT_EXIT[verdict] : STRICT_EXIT.FAIL
}

export function parseBenchmarkArgs(argv) {
  let checkout, countArg
  const options = { variant: 'single', thresholdsMode: 'report', forcedHz: undefined, jsonOut: undefined, observation: false, help: false }
  const seen = new Set()
  const once = (key, value) => {
    if (seen.has(key)) throw new UsageError(`--${key} repeated`)
    seen.add(key)
    return value
  }
  for (const arg of argv) {
    if (arg === '--help') options.help = true
    else if (arg === '--trace-json') options.observation = true
    else if (arg.startsWith('--variant=')) options.variant = once('variant', arg.slice('--variant='.length))
    else if (arg.startsWith('--thresholds=')) options.thresholdsMode = once('thresholds', arg.slice('--thresholds='.length))
    else if (arg.startsWith('--display-hz=')) options.forcedHz = once('display-hz', Number(arg.slice('--display-hz='.length)))
    else if (arg.startsWith('--json-out=')) options.jsonOut = once('json-out', arg.slice('--json-out='.length))
    else if (arg.startsWith('--')) throw new UsageError(`unknown argument: ${arg}`)
    else if (checkout === undefined) checkout = arg
    else if (countArg === undefined) countArg = arg
    else throw new UsageError(`unexpected positional argument: ${arg}`)
  }
  if (options.help) return { checkout: undefined, count: undefined, ...options }
  if (!checkout) throw new UsageError('a checkout directory is required')
  const count = Number(countArg)
  if (!LEAF_COUNTS.includes(count)) throw new UsageError('Expected checkout and 300, 3000 or 20000 leaves')
  if (!VARIANT_NAMES.includes(options.variant)) throw new UsageError(`unknown variant "${options.variant}" (expected ${VARIANT_NAMES.join(', ')})`)
  if (!THRESHOLD_MODES.includes(options.thresholdsMode)) throw new UsageError(`--thresholds must be one of ${THRESHOLD_MODES.join('|')}`)
  if (options.forcedHz !== undefined && ![60, 120].includes(options.forcedHz)) throw new UsageError('--display-hz must be 60 or 120')
  if (options.jsonOut !== undefined && !isAbsolute(options.jsonOut)) throw new UsageError('--json-out requires an absolute file path')
  return { checkout, count, ...options }
}

// Host-only display policy input: `screen.getPrimaryDisplay().displayFrequency`.
// Anything the host did not report as a positive finite number is unknown.
export function normalizeDisplayHz(value) {
  const hz = Number(value)
  return Number.isFinite(hz) && hz > 0 ? Math.round(hz) : null
}

/** 120 Hz targets are only asserted when a trusted host display report backs
 * them; unknown rates and forced mismatches fail closed to the 60 Hz tier. */
export function selectDisplayTier({ displayHz, forcedHz } = {}) {
  const notes = []
  const measured = normalizeDisplayHz(displayHz)
  if (forcedHz === 60) {
    notes.push('--display-hz=60 forces the 60 Hz tier')
    return { tierHz: 60, measured, notes }
  }
  if (forcedHz === 120) {
    if (measured === null) notes.push('--display-hz=120 requested but the host reported no refresh rate; asserting the 60 Hz tier only')
    else if (measured < 100) notes.push(`--display-hz=120 requested but the host reports ${measured} Hz; asserting the 60 Hz tier only`)
    else notes.push(`--display-hz=120 confirmed by host refresh rate ${measured} Hz`)
    return { tierHz: measured !== null && measured >= 100 ? 120 : 60, measured, notes }
  }
  if (measured === null) notes.push('host refresh rate unknown; asserting the 60 Hz tier only')
  else if (measured >= 100) notes.push(`host refresh rate ${measured} Hz selects the 120 Hz tier`)
  return { tierHz: measured !== null && measured >= 100 ? 120 : 60, measured, notes }
}

/** Linear-interpolated order statistic (R type 7) over an ascending list. */
export function quantile(sorted, q) {
  if (!Array.isArray(sorted) || sorted.length === 0) return null
  if (!(q >= 0 && q <= 1)) throw new RangeError(`quantile q must be within [0, 1], got ${q}`)
  const position = (sorted.length - 1) * q
  const base = Math.floor(position)
  const rest = position - base
  return rest === 0 ? sorted[base] : sorted[base] + (sorted[base + 1] - sorted[base]) * rest
}

export function rafSummary(gaps, spikeMs = RAF_SPIKE_MS) {
  const samples = (Array.isArray(gaps) ? gaps : []).filter(Number.isFinite).sort((a, b) => a - b)
  if (!samples.length) return { samples: 0, p50Ms: null, p95Ms: null, maxMs: null, over25ms: null }
  return {
    samples: samples.length,
    p50Ms: quantile(samples, 0.5),
    p95Ms: quantile(samples, 0.95),
    maxMs: samples[samples.length - 1],
    over25ms: samples.filter(gap => gap > spikeMs).length,
  }
}

export function collectRoundGaps(rows) {
  return rows.filter(row => !row.warmup).flatMap(row => row.gaps)
}

export function releaseSamples(rows) {
  return rows.filter(row => !row.warmup).map(row => row.releaseMs)
}

function gateCheck(metric, scope, target, comparator, actual) {
  const asserted = target !== null && target !== undefined && actual !== null && actual !== undefined
  const pass = asserted && (comparator === '<=' ? actual <= target : actual === target)
  return { metric, scope, target, comparator, actual, result: !asserted ? 'NOT_ASSERTED' : pass ? 'PASS' : 'FAIL' }
}

/** Per-variant gate verdict. FAIL dominates; otherwise PASS needs at least one
 * asserted check; runs with zero asserted checks report NOT_ASSERTED. */
export function evaluateDragGates({ variant, count, tierHz, raf, releases, firstReleaseMs }) {
  const worstRelease = releases.length ? Math.max(...releases) : null
  const rafInScope = RAF_ASSERTED_VARIANTS.includes(variant) && RAF_ASSERTED_COUNTS.includes(count)
  const checks = [
    gateCheck('rafP95Ms', `${variant} @ ${count} nodes @ ${tierHz} Hz`, rafInScope ? DRAG_RAF_P95_MS[tierHz] : null, '<=', raf.p95Ms),
    gateCheck('rafOver25msCount', `${variant} @ ${count} nodes @ ${tierHz} Hz, intervals > ${RAF_SPIKE_MS}ms`,
      rafInScope && SPIKE_ASSERTED_TIER_HZ.includes(tierHz) ? 0 : null, '=', raf.over25ms),
    gateCheck('releaseMs', `${variant} @ ${count} nodes, worst non-warmup round`, DRAG_RELEASE_MS[count] ?? null, '<=', worstRelease),
  ]
  if ((variant === 'hand-pan' || variant === 'hand-pan-forward') && count === 20000) {
    checks.push(gateCheck('firstReleaseMs', `${variant} @ 20000 nodes, first pan after fit`,
      DRAG_RELEASE_MS[count], '<=', firstReleaseMs ?? null))
  }
  return {
    tierHz,
    source: THRESHOLD_SOURCE,
    checks,
    verdict: checks.some(check => check.result === 'FAIL') ? 'FAIL'
      : checks.some(check => check.result === 'PASS') ? 'PASS' : 'NOT_ASSERTED',
    asserted: checks.filter(check => check.result !== 'NOT_ASSERTED').length,
    notAsserted: checks.filter(check => check.result === 'NOT_ASSERTED').length,
  }
}

// Shared synthetic document. Original content, publicly redistributable: only
// plain frames/groups/rectangles/ellipses with solid fills. 10 frames of
// `count / 10` leaves each; every frame 0 group starts with the colored mark.
const FRAME_STRIDE = 1500
const FRAME_WIDTH = 1450, FRAME_HEIGHT = 1800
const GROUP_INSET = { x: 40, y: 40, width: 1400, height: 1750 }
const MARK = { x: 100, y: 100, width: 160, height: 128, fill: '#157fbd' }

/** Scenario plan per variant: document recipe, programmatic selection recipe,
 * gesture rounds (screen-space or doc-space), and the postcondition family the
 * driver asserts. Pure data so unit tests can check geometry invariants. */
export function buildDragScenario({ variant, count }) {
  if (!LEAF_COUNTS.includes(count)) throw new UsageError('Expected 300, 3000 or 20000 leaves')
  if (!VARIANT_NAMES.includes(variant)) throw new UsageError(`unknown variant "${variant}" (expected ${VARIANT_NAMES.join(', ')})`)
  const multi = /^multi-(\d+)$/.exec(variant)
  const pan = variant === 'hand-pan' || variant === 'hand-pan-forward'
  const selectionCount = multi ? Number(multi[1]) : pan ? 0 : 1
  if (multi && count / 10 < selectionCount)
    throw new UsageError(`--variant=${variant} needs ${selectionCount} leaves in one group; a ${count}-node document has ${count / 10} per group`)
  // Auto Layout drag-out frame sits left of frame 0 so the interaction viewport
  // never overlaps the filler frames; a vertical 4-child stack of 64x48 in
  // 16px padding with 12px gap fits a 96x260 frame and exits horizontally.
  const layout = variant === 'flow-dragout' ? Object.freeze({
    x: -700, y: 0, width: 96, height: 260, children: 4,
    child: Object.freeze({ width: 64, height: 48, gap: 12, padding: 16, fill: '#818cf8' }),
  }) : null
  const markCenter = { x: GROUP_INSET.x + MARK.x + MARK.width / 2, y: GROUP_INSET.y + MARK.y + MARK.height / 2 }
  const dropFrameCenter = { x: FRAME_STRIDE + FRAME_WIDTH / 2, y: FRAME_HEIGHT / 2 }
  const crossDx = Math.round(dropFrameCenter.x - markCenter.x)
  const crossDy = Math.round(dropFrameCenter.y - markCenter.y)
  const flowExitDx = layout ? -(layout.child.padding + layout.child.width / 2 + 40) : 0
  const screen = (dx, dy = 0) => ({ dxScreen: dx, dyScreen: dy, dxDoc: 0, dyDoc: 0 })
  const doc = (dx, dy = 0) => ({ dxDoc: dx, dyDoc: dy, dxScreen: 0, dyScreen: 0 })
  const rounds = variant === 'resize' ? [screen(40, 40), screen(-40, -40), screen(40, 40)]
    : variant === 'hand-pan-forward' ? [screen(64), screen(64), screen(64)]
    : variant === 'hand-pan' ? [screen(64), screen(-64), screen(64)]
    : variant === 'cross-parent' ? [doc(crossDx, crossDy), doc(-crossDx, -crossDy), doc(crossDx, crossDy)]
    : variant === 'flow-dragout' ? [doc(flowExitDx), doc(-flowExitDx / 2), doc(flowExitDx)]
    : [screen(40), screen(-40), screen(40)]
  const fitAll = pan
  return Object.freeze({
    variant, count,
    frames: 10,
    frameStride: FRAME_STRIDE,
    frame: Object.freeze({ width: FRAME_WIDTH, height: FRAME_HEIGHT }),
    group: Object.freeze(GROUP_INSET),
    mark: Object.freeze(MARK),
    leavesPerFrame: count / 10,
    selectionCount,
    fixedFitCount: variant === 'multi-16' || variant === 'multi-17' ? Math.min(count / 10, 100) : undefined,
    layout,
    dragChildIndexOfLayout: layout ? layout.children - 1 : -1,
    // Which view-fit button to press after the programmatic selection. The
    // drag-out frame sits far left of frame 0, so its variant must fit the
    // layout frame itself or the child would be dragged off-screen.
    fit: layout ? 'layout-frame' : variant === 'cross-parent' ? 'frame-pair'
      : variant === 'resize' ? 'first-frame' : fitAll ? 'all' : 'selection',
    fitAll,
    focusCanvas: variant === 'hand-pan',
    modifierKey: variant === 'alt-copy' ? 'Alt' : null,
    holdKey: pan ? 'Space' : null,
    grab: variant.startsWith('multi-') ? 'selection-member' : variant === 'resize' ? 'resize-handle-2'
      : pan ? 'canvas-center' : 'selection-outline',
    minGrabPx: pan ? 150 : variant === 'cross-parent' ? 20 : variant === 'resize' ? 4 : 40,
    postcondition: variant === 'single' || variant.startsWith('multi-') ? 'move-delta'
      : variant === 'alt-copy' ? 'duplicate-count' : variant === 'cross-parent' ? 'reparent-chain'
      : variant === 'flow-dragout' ? 'layout-exit' : variant === 'resize' ? 'resize-axes' : 'view-pan',
    rounds: Object.freeze(rounds.map(round => Object.freeze(round))),
    steps: 24,
    nodesTotal: 20 + count + (layout ? layout.children + 1 : 0),
  })
}

const PLAYBOOK = Object.freeze({
  'single': Object.freeze({
    document: '10 frames × group × (1 colored mark + fillers); count/10 leaves per frame',
    selection: 'the first mark',
    interaction: '3 rounds × 24 real pointer steps, horizontal [40, -40, 40] screen px',
    postcondition: 'mark transform moved along dx; schema 38 and selection preserved; precise-frame pixel hash',
  }),
  'multi-10': Object.freeze({
    document: 'same generator as single',
    selection: 'the first mark plus 9 fillers of frame 0 group (programmatic)',
    interaction: '3 rounds × 24 pointer steps dragging the selection from the mark',
    postcondition: 'whole selection moved along dx; selection preserved',
  }),
  ...Object.fromEntries([16, 17].map(n => ['multi-' + n, Object.freeze({
    document: 'same generator and camera fit for both boundary counts',
    selection: 'first ' + n + ' leaves of the first group',
    interaction: 'fit up to 100 leaves, then drag the selected siblings together',
    postcondition: 'all selected siblings move and the selection is preserved',
  })])),
  'multi-100': Object.freeze({
    document: 'same generator as single',
    selection: 'the first mark plus 99 fillers of frame 0 group (programmatic)',
    interaction: '3 rounds × 24 pointer steps dragging the selection from the mark',
    postcondition: 'whole selection moved along dx; selection preserved',
  }),
  'multi-500': Object.freeze({
    document: 'same generator as single',
    selection: 'the first mark plus 499 fillers of frame 0 group (programmatic; needs 20000 nodes)',
    interaction: '3 rounds × 24 pointer steps dragging the selection from the mark',
    postcondition: 'whole selection moved along dx; selection preserved',
  }),
  'flow-dragout': Object.freeze({
    document: 'single generator plus a standalone vertical Auto Layout frame (96×260, 4 children) left of frame 0',
    selection: 'the layout frame to fit the view, then its last child (programmatic)',
    interaction: '3 rounds × 24 pointer steps pushing the child past the frame left edge and back',
    postcondition: 'child left the Auto Layout flow on exit rounds (absolute sizing or reparented), back in flow on re-entry',
  }),
  'alt-copy': Object.freeze({
    document: 'same generator as single',
    selection: 'the first mark',
    interaction: 'Alt held across 3 rounds × 24 pointer steps of Option-duplicate drag',
    postcondition: 'exactly one new node per round, selection follows the copy, original mark transform unchanged',
  }),
  'cross-parent': Object.freeze({
    document: 'same density as single; the first mark is a direct child of frame 0',
    selection: 'the first mark; view fits the source and target frames',
    interaction: '3 rounds × 24 pointer steps from mark center to frame 1 center and back',
    postcondition: 'drop into frame 1 reparents the mark, drop back over frame 0 reparents it home; selection preserved',
  }),
  'resize': Object.freeze({
    document: 'same generator as single',
    selection: 'the first mark; view fits its enclosing frame',
    interaction: '3 rounds × 24 pointer steps on the bottom-right resize handle, diagonal [40, -40, 40] screen px',
    postcondition: 'node width and height follow the drag sign each round',
  }),
  'hand-pan-forward': Object.freeze({
    document: 'same generator as hand-pan',
    selection: 'none, canvas focused',
    interaction: 'three consecutive 64 px pans into new positions',
    postcondition: 'camera moves forward each round, all precise frame hashes recorded',
  }),
  'hand-pan': Object.freeze({
    document: 'same generator as single (run 20000 for the large-file case)',
    selection: 'none; canvas focused',
    interaction: 'Space held across 3 rounds × 24 pointer steps of [64, -64, 64] screen px pan',
    postcondition: 'camera view changed each round; release measured to the precise frame',
  }),
})

export function variantPlaybook(variant) {
  if (!VARIANT_NAMES.includes(variant)) throw new UsageError(`unknown variant "${variant}" (expected ${VARIANT_NAMES.join(', ')})`)
  return PLAYBOOK[variant]
}

export function renderVariantPlaybook() {
  return VARIANT_NAMES.map(name => {
    const entry = PLAYBOOK[name]
    return `- ${name}: ${entry.document}. Selection: ${entry.selection}. ${entry.interaction}. Expect: ${entry.postcondition}.`
  }).join('\n')
}

/** Structured per-variant result written to stdout and --json-out. */
export function summarizeDragRun({ variant, count, nodesTotal, displayHz, tierHz, thresholdsMode, rows, raf, releases, gates, notes = [] }) {
  return {
    variant,
    count,
    nodesTotal,
    displayHz,
    tierHz,
    thresholdsMode,
    sampling: {
      rounds: rows.length,
      warmupRoundsDropped: rows.filter(row => row.warmup).length,
      gapsSampled: raf.samples,
      method: SAMPLING_METHOD,
    },
    raf: { ...raf },
    firstReleaseMs: rows[0]?.releaseMs ?? null,
    releaseMs: { samples: releases, maxMs: releases.length ? Math.max(...releases) : null },
    pixels: rows.at(-1)?.pixels ?? null,
    frameHashes: rows.map(row => row.pixels),
    gates,
    notes,
  }
}
