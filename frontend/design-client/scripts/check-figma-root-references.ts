/** Repo-local CPU pixel gate for the 20 root Figma reference PNGs in public/fidelity/*.png.
 *
 * Issue #1265 / #180 contract:
 * - 11 exact baseline cases (including rectangle, pass-through, rotated-curve) must stay 0-diff.
 * - 5 group/nested cases with 1-3 code rounding differences carry explicit per-case ceilings.
 * - 2 single-radius cases (`layer-blur`, `shadow`) proved at Chrome WebGL's +-1 stochastic dither
 *   floor (`maxChannelDelta: 1`, `0` pixels `>= 2`, unrecorded world origin) carry `stochastic-dither-bounded`.
 * - 2 multi-radius / captured-backdrop cases (`backdrop-blur`, `blur-radii`) carry tightened `maxChannelDelta: 2`
 *   ceilings without claiming exact 0-diff parity.
 * - Any missing, unexpected, corrupt, or out-of-scope PNG or manifest entry fails loudly.
 */
import { createHash } from 'node:crypto'
import { readFile, readdir, realpath } from 'node:fs/promises'
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { crc32, inflateSync } from 'node:zlib'
import { figmaFixture, referenceScale, referenceSize, type ReferenceCase } from '../src/figma-fixtures'
import { initSync, VectorEngine } from '../src/generated/design-kernel/design_kernel'

export type RootReferenceCategory =
  | 'exact'
  | 'bounded-rounding'
  | 'stochastic-dither-bounded'
  | 'tracked-open-issue'

export type RootReferenceBudget = {
  category: RootReferenceCategory
  maxDifferentPixels: number
  maxChannelDelta: number
  issue?: `#${number}`
  note?: string
}

export const ROOT_FIGMA_REFERENCE_BUDGETS: Record<ReferenceCase extends string ? string : never, RootReferenceBudget> &
  Record<
    | 'alpha-curve'
    | 'backdrop-blur'
    | 'blur-radii'
    | 'coverage-overlap'
    | 'coverage-overlap-2x'
    | 'curve'
    | 'group-blur'
    | 'group-inner-shadow'
    | 'group-shadow'
    | 'isolated-opacity'
    | 'large-nested'
    | 'layer-blur'
    | 'mask-outside'
    | 'mask-overlap'
    | 'pass-through'
    | 'pass-through-blur'
    | 'pass-through-opacity'
    | 'rectangle'
    | 'rotated-curve'
    | 'shadow',
    RootReferenceBudget
  > = {
  'alpha-curve': { category: 'exact', maxDifferentPixels: 0, maxChannelDelta: 0 },
  'coverage-overlap': { category: 'exact', maxDifferentPixels: 0, maxChannelDelta: 0 },
  'coverage-overlap-2x': { category: 'exact', maxDifferentPixels: 0, maxChannelDelta: 0 },
  curve: { category: 'exact', maxDifferentPixels: 0, maxChannelDelta: 0 },
  'isolated-opacity': { category: 'exact', maxDifferentPixels: 0, maxChannelDelta: 0 },
  'mask-outside': { category: 'exact', maxDifferentPixels: 0, maxChannelDelta: 0 },
  'mask-overlap': { category: 'exact', maxDifferentPixels: 0, maxChannelDelta: 0 },
  'pass-through': { category: 'exact', maxDifferentPixels: 0, maxChannelDelta: 0 },
  'pass-through-opacity': { category: 'exact', maxDifferentPixels: 0, maxChannelDelta: 0 },
  rectangle: { category: 'exact', maxDifferentPixels: 0, maxChannelDelta: 0 },
  'rotated-curve': { category: 'exact', maxDifferentPixels: 0, maxChannelDelta: 0 },

  // Issue #1265: 1-3 code rounding differences gated explicitly on CPU figma profile.
  'group-blur': {
    category: 'bounded-rounding',
    issue: '#1265',
    maxDifferentPixels: 1659,
    maxChannelDelta: 2,
    note: 'Fractional group layer blur 2-code tent rounding ceiling',
  },
  'group-inner-shadow': {
    category: 'bounded-rounding',
    issue: '#1265',
    maxDifferentPixels: 646,
    maxChannelDelta: 1,
    note: 'Fractional group inner-shadow 1-code rounding ceiling',
  },
  'group-shadow': {
    category: 'bounded-rounding',
    issue: '#1265',
    maxDifferentPixels: 509,
    maxChannelDelta: 3,
    note: 'Fractional group drop-shadow 3-code edge/blur rounding ceiling',
  },
  'pass-through-blur': {
    category: 'bounded-rounding',
    issue: '#1265',
    maxDifferentPixels: 3535,
    maxChannelDelta: 2,
    note: 'Half-opacity pass-through group blur 2-code rounding ceiling',
  },
  'large-nested': {
    category: 'bounded-rounding',
    issue: '#1265',
    maxDifferentPixels: 34683,
    maxChannelDelta: 2,
    note: '1024x768 nested multi-group scene 2-code rounding ceiling',
  },

  // Mathematically proved +-1 Chrome WebGL stochastic dither floor (0 pixels >= 2; unrecorded world origin).
  'layer-blur': {
    category: 'stochastic-dither-bounded',
    issue: '#282',
    maxDifferentPixels: 864,
    maxChannelDelta: 1,
    note: 'Chrome WebGL +-1 Q19 stochastic dither with unrecorded canvas world origin (#282; 0 pixels >= 2)',
  },
  shadow: {
    category: 'stochastic-dither-bounded',
    issue: '#284',
    maxDifferentPixels: 307,
    maxChannelDelta: 1,
    note: 'Chrome WebGL +-1 stochastic dither with unrecorded canvas world origin (#284; 0 pixels >= 2)',
  },

  // Bounded 2-code multi-radius / captured backdrop references with unrecorded world origin; never claimed exact 0-diff.
  'backdrop-blur': {
    category: 'tracked-open-issue',
    issue: '#179',
    maxDifferentPixels: 2248,
    maxChannelDelta: 2,
    note: 'Captured 31/32-density backdrop blur with unrecorded world-origin Q19 dither (#179; 0 pixels >= 3)',
  },
  'blur-radii': {
    category: 'tracked-open-issue',
    issue: '#282',
    maxDifferentPixels: 2862,
    maxChannelDelta: 2,
    note: 'Multi-radius layer-blur strip with folded Q19 dither (#282; 0 pixels >= 3)',
  },
}

const EXPECTED_ROOT_IDS = Object.keys(ROOT_FIGMA_REFERENCE_BUDGETS).sort()
const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])

type Size = { width: number; height: number }
type ManifestEntry = {
  id: string
  reference?: string
  referenceSha256?: string
  options?: Size
}

export type RootReferenceRow = {
  id: string
  reference?: string
  category?: RootReferenceCategory
  issue?: string
  status: 'pass' | 'budget-exceeded' | 'missing' | 'invalid' | 'render-error'
  reason?: string
  width?: number
  height?: number
  differentPixels?: number
  maxChannelDelta?: number
  maxAllowedPixels?: number
  maxAllowedChannelDelta?: number
  referenceSha256?: string
  referenceRgbaSha256?: string
  actualRgbaSha256?: string
  firstDifference?: { x: number; y: number; expected: number[]; actual: number[] }
}

export type RootReferenceReport = {
  passed: boolean
  backend: 'cpu-wasm'
  rasterProfile: 'figma'
  kernelSha256: string
  fontSha256: string
  counts: {
    pass: number
    exactZeroDiff: number
    boundedRounding: number
    stochasticDitherBounded: number
    trackedOpenIssue: number
    budgetExceeded: number
    missing: number
    invalid: number
    renderError: number
  }
  rows: RootReferenceRow[]
}

const sha256 = (value: Uint8Array) => createHash('sha256').update(value).digest('hex')
const reasonOf = (error: unknown) => (error instanceof Error ? error.message : String(error))
const isMissing = (error: unknown) => (error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT'

function insideScope(scope: string, file: string) {
  const rel = relative(scope, file)
  return rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel)
}

function paeth(left: number, up: number, upLeft: number) {
  const p = left + up - upLeft
  const pa = Math.abs(p - left)
  const pb = Math.abs(p - up)
  const pc = Math.abs(p - upLeft)
  if (pa <= pb && pa <= pc) return left
  return pb <= pc ? up : upLeft
}

export function decodePngRgba8(png: Buffer, expectedSize: Size): Buffer {
  const { width: pinnedW, height: pinnedH } = expectedSize ?? {}
  if (
    !Number.isSafeInteger(pinnedW) ||
    !Number.isSafeInteger(pinnedH) ||
    pinnedW <= 0 ||
    pinnedH <= 0 ||
    pinnedW > 16384 ||
    pinnedH > 16384 ||
    pinnedW * pinnedH > 64_000_000
  ) {
    throw new Error('Invalid pinned dimensions')
  }
  if (png.length < 33 || !png.subarray(0, 8).equals(PNG_SIGNATURE)) {
    throw new Error('Invalid PNG header')
  }
  let offset = 8
  let width = 0
  let height = 0
  let bitDepth = 0
  let colorType = 0
  let seenIhdr = false
  let seenIend = false
  const idat: Buffer[] = []
  while (offset + 12 <= png.length) {
    const length = png.readUInt32BE(offset)
    const chunkEnd = offset + 12 + length
    if (chunkEnd > png.length) throw new Error('Truncated PNG chunk')
    const type = png.toString('ascii', offset + 4, offset + 8)
    const data = png.subarray(offset + 8, offset + 8 + length)
    const expectedCrc = png.readUInt32BE(offset + 8 + length)
    const actualCrc = crc32(png.subarray(offset + 4, offset + 8 + length)) >>> 0
    if (actualCrc !== expectedCrc) throw new Error(`PNG chunk CRC mismatch in ${type}`)
    if (!seenIhdr && type !== 'IHDR') throw new Error('Invalid PNG header')
    if (type === 'IHDR') {
      if (seenIhdr || length !== 13) throw new Error('Invalid PNG IHDR')
      seenIhdr = true
      width = data.readUInt32BE(0)
      height = data.readUInt32BE(4)
      bitDepth = data[8]
      colorType = data[9]
      if (data[10] !== 0 || data[11] !== 0 || data[12] !== 0) {
        throw new Error('Unsupported PNG compression, filter, or interlace mode')
      }
    } else if (type === 'IDAT') {
      idat.push(data)
    } else if (type === 'IEND') {
      seenIend = true
      offset = chunkEnd
      break
    }
    offset = chunkEnd
  }
  if (!seenIhdr || !seenIend || !idat.length) throw new Error('Incomplete PNG stream')
  if (width !== pinnedW || height !== pinnedH) {
    throw new Error(`PNG dimensions ${width}x${height} differ from pinned ${pinnedW}x${pinnedH}`)
  }
  const channels = colorType === 6 ? 4 : colorType === 2 ? 3 : 0
  if (!channels || bitDepth !== 8) {
    throw new Error(`Unsupported PNG colorType=${colorType} bitDepth=${bitDepth}`)
  }
  const raw = inflateSync(Buffer.concat(idat))
  const stride = width * channels
  if (raw.length !== height * (stride + 1)) {
    throw new Error('Decompressed PNG scanline length mismatch')
  }
  const rgba = Buffer.alloc(width * height * 4)
  let previous = Buffer.alloc(stride)
  let src = 0
  for (let y = 0; y < height; y++) {
    const filter = raw[src++]
    const row = Buffer.from(raw.subarray(src, src + stride))
    src += stride
    for (let i = 0; i < stride; i++) {
      const left = i >= channels ? row[i - channels] : 0
      const up = previous[i]
      const upLeft = i >= channels ? previous[i - channels] : 0
      if (filter === 1) row[i] = (row[i] + left) & 255
      else if (filter === 2) row[i] = (row[i] + up) & 255
      else if (filter === 3) row[i] = (row[i] + ((left + up) >> 1)) & 255
      else if (filter === 4) row[i] = (row[i] + paeth(left, up, upLeft)) & 255
      else if (filter !== 0) throw new Error(`Invalid PNG row filter ${filter}`)
    }
    for (let x = 0; x < width; x++) {
      const p = x * channels
      const out = (y * width + x) * 4
      rgba[out] = row[p]
      rgba[out + 1] = row[p + 1]
      rgba[out + 2] = row[p + 2]
      rgba[out + 3] = channels === 4 ? row[p + 3] : 255
    }
    previous = row
  }
  return rgba
}

function compareRgba(actual: Uint8Array, expected: Uint8Array, width: number) {
  if (actual.length !== expected.length) throw new Error('CPU RGBA byte length differs from reference')
  let differentPixels = 0
  let maxChannelDelta = 0
  let firstDifference: RootReferenceRow['firstDifference']
  for (let i = 0; i < expected.length; i += 4) {
    let delta = 0
    for (let ch = 0; ch < 4; ch++) {
      delta = Math.max(delta, Math.abs(actual[i + ch] - expected[i + ch]))
    }
    if (delta === 0) continue
    differentPixels++
    maxChannelDelta = Math.max(maxChannelDelta, delta)
    firstDifference ??= {
      x: (i / 4) % width,
      y: Math.floor(i / 4 / width),
      expected: [...expected.subarray(i, i + 4)],
      actual: [...actual.subarray(i, i + 4)],
    }
  }
  return { differentPixels, maxChannelDelta, firstDifference }
}

let initializedWasmSha: string | null = null

export async function evaluateFigmaRootReferences(options?: {
  fidelityDir?: string
  wasmPath?: string
  fontPath?: string
  budgets?: Record<string, RootReferenceBudget>
}): Promise<RootReferenceReport> {
  const defaultFidelityDir = fileURLToPath(new URL('../public/fidelity', import.meta.url))
  const requestedDir = options?.fidelityDir ? resolve(options.fidelityDir) : defaultFidelityDir
  const wasmPath = options?.wasmPath ?? fileURLToPath(new URL('../public/kernel/design_kernel_bg.wasm', import.meta.url))
  const fontPath = options?.fontPath ?? fileURLToPath(new URL('../public/fonts/NotoSansSC.ttf', import.meta.url))
  const budgets = options?.budgets ?? ROOT_FIGMA_REFERENCE_BUDGETS

  const wasm = await readFile(wasmPath)
  const kernelSha256 = sha256(wasm)
  if (process.env.FUTUREOX_EXPECT_KERNEL_SHA256 && process.env.FUTUREOX_EXPECT_KERNEL_SHA256 !== kernelSha256) {
    throw new Error('Test kernel bytes do not match FUTUREOX_EXPECT_KERNEL_SHA256')
  }
  const font = await readFile(fontPath)
  const fontSha256 = sha256(font)
  if (initializedWasmSha !== kernelSha256) {
    initSync({ module: wasm })
    initializedWasmSha = kernelSha256
  }

  const rows: RootReferenceRow[] = []
  let canonicalDir: string
  try {
    canonicalDir = await realpath(requestedDir)
  } catch (error) {
    rows.push({
      id: 'fidelity-directory',
      status: isMissing(error) ? 'missing' : 'invalid',
      reason: reasonOf(error),
    })
    return summarize(rows, kernelSha256, fontSha256)
  }

  let manifestEntries: ManifestEntry[]
  try {
    const rawManifest = JSON.parse(await readFile(join(canonicalDir, 'cases.json'), 'utf8'))
    if (!Array.isArray(rawManifest) || rawManifest.length !== EXPECTED_ROOT_IDS.length) {
      throw new Error(`Expected ${EXPECTED_ROOT_IDS.length} root cases in cases.json`)
    }
    const ids = rawManifest.map((entry: ManifestEntry) => entry?.id).sort()
    if (JSON.stringify(ids) !== JSON.stringify(EXPECTED_ROOT_IDS)) {
      throw new Error('Root cases.json IDs differ from pinned 20-case contract')
    }
    manifestEntries = rawManifest
  } catch (error) {
    rows.push({
      id: 'cases.json',
      status: isMissing(error) ? 'missing' : 'invalid',
      reason: reasonOf(error),
    })
    return summarize(rows, kernelSha256, fontSha256)
  }

  const files = (await readdir(canonicalDir, { withFileTypes: true }))
    .filter(entry => entry.isFile() && entry.name.endsWith('.png'))
    .map(entry => entry.name)
    .sort()

  const seenPngs = new Set<string>()
  for (const entry of manifestEntries) {
    const budget = budgets[entry.id]
    if (!budget) {
      rows.push({ id: entry.id, reference: entry.reference, status: 'invalid', reason: 'Missing budget policy for root case' })
      continue
    }
    if (
      typeof entry.reference !== 'string' ||
      entry.reference !== `${entry.id}.png` ||
      typeof entry.referenceSha256 !== 'string' ||
      !/^[a-f0-9]{64}$/.test(entry.referenceSha256) ||
      !entry.options
    ) {
      rows.push({
        id: entry.id,
        reference: entry.reference,
        category: budget.category,
        issue: budget.issue,
        status: 'invalid',
        reason: 'Root manifest entry must name <id>.png, pinned SHA-256, and dimensions',
      })
      continue
    }
    seenPngs.add(entry.reference)
    const candidatePath = resolve(canonicalDir, entry.reference)
    let pngBytes: Buffer
    let expectedRgba: Buffer
    try {
      if (!insideScope(canonicalDir, candidatePath)) throw new Error('Reference path leaves fidelity root')
      const canonicalFile = await realpath(candidatePath)
      if (!insideScope(canonicalDir, canonicalFile)) throw new Error('Reference symlink leaves fidelity root')
      pngBytes = await readFile(canonicalFile)
      if (sha256(pngBytes) !== entry.referenceSha256) {
        throw new Error('Reference PNG SHA-256 differs from cases.json')
      }
      const fixtureSize = referenceSize(entry.id as ReferenceCase)
      if (fixtureSize.width !== entry.options.width || fixtureSize.height !== entry.options.height) {
        throw new Error('Fixture dimensions differ from cases.json')
      }
      expectedRgba = decodePngRgba8(pngBytes, entry.options)
    } catch (error) {
      rows.push({
        id: entry.id,
        reference: entry.reference,
        category: budget.category,
        issue: budget.issue,
        status: isMissing(error) ? 'missing' : 'invalid',
        reason: reasonOf(error),
      })
      continue
    }

    const engine = new VectorEngine()
    try {
      const document = figmaFixture(entry.id as ReferenceCase)
      const renderOptions = {
        width: entry.options.width,
        height: entry.options.height,
        pageId: document.pages[0].id,
        view: { x: 0, y: 0, zoom: referenceScale(entry.id as ReferenceCase) },
        transparent: entry.id === 'alpha-curve',
        grid: false,
        rasterProfile: 'figma' as const,
      }
      engine.load_font(font)
      engine.load_document(JSON.stringify(document))
      const actualRgba = engine.render_rgba(JSON.stringify(renderOptions))
      const diff = compareRgba(actualRgba, expectedRgba, entry.options.width)
      const withinBudget =
        diff.differentPixels <= budget.maxDifferentPixels &&
        diff.maxChannelDelta <= budget.maxChannelDelta
      rows.push({
        id: entry.id,
        reference: entry.reference,
        category: budget.category,
        ...(budget.issue ? { issue: budget.issue } : {}),
        status: withinBudget ? 'pass' : 'budget-exceeded',
        ...(!withinBudget
          ? {
              reason: `Exceeded ${budget.category} ceiling (${diff.differentPixels}px / max ${diff.maxChannelDelta} > ${budget.maxDifferentPixels}px / max ${budget.maxChannelDelta})`,
            }
          : {}),
        width: entry.options.width,
        height: entry.options.height,
        differentPixels: diff.differentPixels,
        maxChannelDelta: diff.maxChannelDelta,
        maxAllowedPixels: budget.maxDifferentPixels,
        maxAllowedChannelDelta: budget.maxChannelDelta,
        referenceSha256: entry.referenceSha256,
        referenceRgbaSha256: sha256(expectedRgba),
        actualRgbaSha256: sha256(actualRgba),
        ...(diff.firstDifference ? { firstDifference: diff.firstDifference } : {}),
      })
    } catch (error) {
      rows.push({
        id: entry.id,
        reference: entry.reference,
        category: budget.category,
        issue: budget.issue,
        status: 'render-error',
        reason: reasonOf(error),
      })
    } finally {
      engine.free()
    }
  }

  for (const png of files) {
    if (!seenPngs.has(png)) {
      rows.push({
        id: basename(png, '.png'),
        reference: png,
        status: 'invalid',
        reason: 'Unmapped PNG in root fidelity directory',
      })
    }
  }

  return summarize(rows, kernelSha256, fontSha256)
}

function summarize(rows: RootReferenceRow[], kernelSha256: string, fontSha256: string): RootReferenceReport {
  const counts = {
    pass: 0,
    exactZeroDiff: 0,
    boundedRounding: 0,
    stochasticDitherBounded: 0,
    trackedOpenIssue: 0,
    budgetExceeded: 0,
    missing: 0,
    invalid: 0,
    renderError: 0,
  }
  for (const row of rows) {
    if (row.status === 'pass') {
      counts.pass++
      if (row.category === 'exact') counts.exactZeroDiff++
      else if (row.category === 'bounded-rounding') counts.boundedRounding++
      else if (row.category === 'stochastic-dither-bounded') counts.stochasticDitherBounded++
      else if (row.category === 'tracked-open-issue') counts.trackedOpenIssue++
    } else if (row.status === 'budget-exceeded') counts.budgetExceeded++
    else if (row.status === 'missing') counts.missing++
    else if (row.status === 'invalid') counts.invalid++
    else if (row.status === 'render-error') counts.renderError++
  }
  const passed =
    counts.pass === EXPECTED_ROOT_IDS.length &&
    counts.budgetExceeded === 0 &&
    counts.missing === 0 &&
    counts.invalid === 0 &&
    counts.renderError === 0
  return {
    passed,
    backend: 'cpu-wasm',
    rasterProfile: 'figma',
    kernelSha256,
    fontSha256,
    counts,
    rows,
  }
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href
if (isMain) {
  const report = await evaluateFigmaRootReferences()
  console.log(JSON.stringify(report, null, 2))
  process.exitCode = report.passed ? 0 : 1
}
