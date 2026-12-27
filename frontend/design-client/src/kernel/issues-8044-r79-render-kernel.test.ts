import { describe, expect, it } from 'vitest'
import { scene } from '../geometry'
import { blank, effect, node, paint } from '../model'
import {
  anyOutOfUnitRange,
  exactKeyString,
  materialFieldKey,
  mipLevelsFor,
  rotatedLocalCaptureRect,
  samplingFieldOverGuard,
} from './gpu/renderer-surface-math'
import { buildInteractionDependencyScope, interactionRootBounds } from './interaction-scene-bounds'
import {
  admitAction,
  admitPreparedTile,
  scheduleZoomRefine,
  type RefineFacts,
  type RefineHooks,
} from './zoom-refine-schedule'

const noneHooks: RefineHooks = {
  measureStrip: () => { throw Error('strip was not requested') },
  outwardCover: () => { throw Error('outward cover was not requested') },
  overviewCandidates: () => { throw Error('page overview was not requested') },
  prefetchCount: () => { throw Error('prefetch was not requested') },
}

function baseFacts(patch: Partial<RefineFacts> = {}): RefineFacts {
  return {
    moving: false, continuousZoom: false, zoomingIn: false, panned: false, translated: false,
    translationFollow: false, firstNative: false, cpuOnly: false, residentsCover: false, hasBacking: true,
    outwardCover: false, outwardKnown: true, materialKeys: false, prefetchNotReady: false, overviewMode: false,
    pipelineFullSource: false, exactLattice: true, canBuildStrip: false, hasStrip: false, stripCached: false,
    pasteboard: false, stripMeasured: false, overviewSupplied: false, prefetchSupplied: false, overviewReady: false,
    costlyOverview: false, overviewIsCold: false, exactMissing: 0, overviewCandidates: 0, prefetchMissing: 0,
    optionalDelayMs: 0, rasterScale: 1, shownCount: 0, tileCount: 4, coldBudget: 1, sourceNodes: 20,
    sourceWidth: 2000, sourceHeight: 2000, ...patch,
  }
}

describe('Issue #8044: Render kernel math, interaction bounds, and zoom-refine admission', () => {
  it('renderer-surface-math eliminates -0/"-0" cache collisions, fails closed on NaN, and avoids 32-bit mip shift overflow', () => {
    // 1. Numeric -0 and string "-0" must never collide.
    expect(exactKeyString(-0)).not.toBe(exactKeyString('-0'))
    expect(exactKeyString(-0)).not.toBe(exactKeyString(0))
    expect(materialFieldKey([-0, 1])).not.toBe(materialFieldKey(['-0', 1]))

    // 2. NaN unit-range & sampling-field guards must fail closed (true).
    expect(anyOutOfUnitRange([NaN, 0.5, 0.5], 1, 1)).toBe(true)
    expect(anyOutOfUnitRange([0.5, 0.5, 0.5], NaN, 1)).toBe(true)
    expect(anyOutOfUnitRange([0.5, 0.5, 0.5], 1, NaN)).toBe(true)
    expect(samplingFieldOverGuard({ w: NaN, h: 100 })).toBe(true)
    expect(samplingFieldOverGuard({ w: 100, h: NaN })).toBe(true)
    expect(samplingFieldOverGuard({ w: Infinity, h: 0 })).toBe(true)
    expect(samplingFieldOverGuard({ w: -1, h: 10 })).toBe(true)

    // 3. Non-finite reach must return null instead of a NaN capture rect.
    const id = [1, 0, 0, 1, 0, 0]
    expect(rotatedLocalCaptureRect(id, id, [100, 100], { x: 0, y: 0, w: 50, h: 50 }, NaN)).toBeNull()
    expect(rotatedLocalCaptureRect(id, id, [100, 100], { x: 0, y: 0, w: 50, h: 50 }, Infinity)).toBeNull()
    expect(rotatedLocalCaptureRect(id, id, [100, 100], { x: 0, y: 0, w: 50, h: 50 }, -1)).toBeNull()
    expect(rotatedLocalCaptureRect(id, id, [100, 100], { x: 0, y: 0, w: 50, h: 50 }, 4)).not.toBeNull()

    // 4. Signed 32-bit shift overflow at 2^31 - 1 must return 32 levels, not 2.
    expect(mipLevelsFor([2147483647, 1])).toBe(32)
    expect(mipLevelsFor([1, 2147483647])).toBe(32)
    expect(mipLevelsFor([2147483648, 1])).toBe(32)
    expect(mipLevelsFor([2147483649, 1])).toBe(33)
    expect(mipLevelsFor([Infinity, 1])).toBe(1)
  })

  it('interaction-scene-bounds prevents zoom=0 division by zero, NaN radius propagation, and brittle rotation orthogonality rejection', () => {
    const doc = blank('Interaction Bounds Guards')
    const root = node('frame', 0, 0, 300, 300)
    const leaf = node('rectangle', 20, 20, 80, 60)
    leaf.fills = [paint('#336699')]
    // Two visible inner-shadows trigger containedLeafEffects + finalForeground === true.
    leaf.effects = [
      { ...effect('inner-shadow'), radius: 4, visible: true },
      { ...effect('inner-shadow'), radius: 8, visible: true },
    ]
    root.children = [leaf.id]
    doc.nodes = { [root.id]: root, [leaf.id]: leaf }
    doc.pages[0].children = [root.id]

    const entries = scene(doc, doc.pages[0].id)
    const scopeZeroZoom = buildInteractionDependencyScope(doc, doc.pages[0].id, entries, [leaf.id], {
      zoom: 0,
      dpr: 2,
      allowFixedBackdrop: true,
    })
    const leafBounds = scopeZeroZoom.rootBounds.get(leaf.id)
    expect(leafBounds).toBeDefined()
    expect(Object.values(leafBounds ?? {}).every(Number.isFinite)).toBe(true)

    // Non-finite effect radius must not poison rootBounds with NaN.
    const nanDoc = blank('NaN Effect Radius')
    const nanRect = node('rectangle', 10, 20, 50, 40)
    nanRect.effects = [{ ...effect('shadow'), radius: NaN, visible: true }]
    nanDoc.nodes = { [nanRect.id]: nanRect }
    nanDoc.pages[0].children = [nanRect.id]
    const nanBounds = interactionRootBounds(nanDoc, nanDoc.pages[0].id, scene(nanDoc, nanDoc.pages[0].id)).get(nanRect.id)
    expect(nanBounds).toBeDefined()
    expect(Object.values(nanBounds ?? {}).every(Number.isFinite)).toBe(true)

    // Composite pure rotation with ~1e-16 floating-point rounding noise must still be admitted as finalForeground.
    const rotDoc = blank('Composite Rotation Tolerance')
    const rotRoot = node('frame', 0, 0, 400, 400)
    const rotLeaf = node('rectangle', 40, 40, 100, 60)
    const a1 = Math.PI / 6
    const a2 = Math.PI / 3
    // Multiply two rotations to produce realistic ~1e-16 orthogonality noise.
    const c1 = Math.cos(a1), s1 = Math.sin(a1)
    const c2 = Math.cos(a2), s2 = Math.sin(a2)
    rotLeaf.transform = [
      c1 * c2 - s1 * s2,
      s1 * c2 + c1 * s2,
      -(c1 * s2 + s1 * c2),
      c1 * c2 - s1 * s2,
      40,
      40,
    ]
    // Inject explicit 1e-16 noise on column orthogonality (still pure rotation within tolerance).
    rotLeaf.transform[2] += 1e-16
    rotLeaf.effects = [
      { ...effect('inner-shadow'), radius: 4, visible: true },
      { ...effect('inner-shadow'), radius: 6, visible: true },
    ]
    rotRoot.children = [rotLeaf.id]
    rotDoc.nodes = { [rotRoot.id]: rotRoot, [rotLeaf.id]: rotLeaf }
    rotDoc.pages[0].children = [rotRoot.id]
    const rotScope = buildInteractionDependencyScope(
      rotDoc,
      rotDoc.pages[0].id,
      scene(rotDoc, rotDoc.pages[0].id),
      [rotLeaf.id],
      { zoom: 1, dpr: 2, allowFixedBackdrop: true },
    )
    expect(rotScope.finalForeground).toBe(true)

    // Genuine shear must remain rejected.
    rotLeaf.transform = [1, 0, 0.25, 1, 40, 40]
    const shearScope = buildInteractionDependencyScope(
      rotDoc,
      rotDoc.pages[0].id,
      scene(rotDoc, rotDoc.pages[0].id),
      [rotLeaf.id],
      { zoom: 1, dpr: 2, allowFixedBackdrop: true },
    )
    expect(shearScope.finalForeground).toBe(false)
  })

  it('zoom-refine-schedule keeps admitAction consistent with admitPreparedTile when bit 4 is clear and sanitizes callSelect inputs', () => {
    const staleHighZoom = { tileDensity: 64, targetDensity: 2, zoomingOut: true }

    // Non-canvas flags (bit 4 clear: flags = 2 | 4 | 8): admitPreparedTile allows continue (word & 3 === 0).
    // admitAction MUST NOT contradict admitPreparedTile by turning continue into cancel.
    const nonCanvasWord = admitPreparedTile(2 | 4 | 8, staleHighZoom)
    expect(nonCanvasWord & 3).toBe(0)
    expect(admitAction(nonCanvasWord, staleHighZoom)).toBe('continue')
    expect(admitAction(nonCanvasWord)).toBe('continue')

    // Canvas flags (bit 4 set: flags = 2 | 4 | 8 | 16): admitPreparedTile cancels, and admitAction agrees.
    const canvasWord = admitPreparedTile(2 | 4 | 8 | 16, staleHighZoom)
    expect(canvasWord & 3).toBe(1)
    expect(admitAction(canvasWord, staleHighZoom)).toBe('cancel')

    // Negative / NaN optionalDelayMs and negative exactMissing are sanitized safely.
    const negDelay = scheduleZoomRefine(
      baseFacts({ exactMissing: 0, optionalDelayMs: -50 }),
      { ...noneHooks, overviewCandidates: () => 0, prefetchCount: () => 0 },
    )
    expect(negDelay.delayMs).toBe(0)
    expect(negDelay.gate).not.toBe('defer')

    const nanDelay = scheduleZoomRefine(
      baseFacts({ exactMissing: 0, optionalDelayMs: Number.NaN }),
      { ...noneHooks, overviewCandidates: () => 0, prefetchCount: () => 0 },
    )
    expect(nanDelay.delayMs).toBe(0)

    const negExact = scheduleZoomRefine(
      baseFacts({ canBuildStrip: true, exactMissing: -5 }),
      { ...noneHooks, measureStrip: () => ({ hasStrip: true, stripCached: false, pasteboard: true }) },
    )
    expect(negExact.quietStrip).toBe(false)
    expect(negExact.wantStrip).toBe(false)
  })
})
