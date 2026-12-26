import { expect, test, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { NavigationRefinementScheduler, NAVIGATION_REFINEMENT_BUDGET_MS, navigationRefinementBudgetMs, type NavigationRefinementGoal } from './navigation-refinement'
import { RenderMailbox } from './render-mailbox'
const deferred = () => { let resolve!: () => void; return { promise: new Promise<void>(r => { resolve = r }), resolve: () => resolve() } }
const goal = (scope = 'one', sequence = 1): NavigationRefinementGoal => ({ scope, sequence,
  current: () => true, run: vi.fn(async () => {}), failed: vi.fn() })

test('a covered overview burst leaves the mailbox free for the settled viewport', async () => {
  vi.useFakeTimers()
  try {
    const mailbox = new RenderMailbox(), owner = new NavigationRefinementScheduler(mailbox)
    const first = { ...goal(), coveredOverviewZoom: 0.1 }
    owner.update(first)
    expect(await owner.request()).toBe(false)
    const next = { ...goal('one', 2), coveredOverviewZoom: 0.11 }
    owner.update(next)
    expect(await owner.request()).toBe(false)
    const work = vi.fn(async () => {})
    await mailbox.runImmediate(() => true, work)
    owner.update()
    await vi.advanceTimersByTimeAsync(500)
    expect(work).toHaveBeenCalledOnce()
    expect(first.run).not.toHaveBeenCalled()
    expect(next.run).not.toHaveBeenCalled()
  } finally { vi.useRealTimers() }
})

test('sustained inward motion promotes only the current camera and resets across device scopes', async () => {
  const owner = new NavigationRefinementScheduler(new RenderMailbox())
  const begin = { ...goal(), coveredOverviewZoom: 0.1 }
  const promoted = { ...goal('one', 2), coveredOverviewZoom: 0.15 }
  owner.update(begin)
  expect(await owner.request()).toBe(false)
  owner.update(promoted)
  expect(await owner.request()).toBe(true)
  expect(promoted.run).toHaveBeenCalledOnce()
  owner.update({ ...goal('other', 3), coveredOverviewZoom: 0.4 })
  expect(await owner.request()).toBe(false)
  const normal = goal('other', 4)
  owner.update(normal)
  expect(await owner.request()).toBe(true)
  expect(normal.run).toHaveBeenCalledOnce()
})

test('one sampled camera earns at most one turn, regardless of raw event count', async () => {
  const scheduler = new NavigationRefinementScheduler(new RenderMailbox()), current = goal()
  scheduler.update(current)
  expect(await scheduler.request()).toBe(true)
  for (let i = 0; i < 100; i++) { scheduler.update({ ...current }); expect(await scheduler.request()).toBe(false) }
  expect(current.run).toHaveBeenCalledOnce()
  scheduler.update({ ...current, sequence: 2 }); expect(await scheduler.request()).toBe(true)
  expect(current.run).toHaveBeenCalledTimes(2)
})
test('one pending turn takes the latest goal and never grows with inputs', async () => {
  const mailbox = new RenderMailbox(), gate = deferred(), ahead = mailbox.run(() => true, () => gate.promise)
  const scheduler = new NavigationRefinementScheduler(mailbox), first = goal(), latest = goal('one', 100)
  scheduler.update(first); const turn = scheduler.request()
  for (let i = 2; i < 100; i++) { scheduler.update(goal('one', i)); expect(await scheduler.request()).toBe(false) }
  scheduler.update(latest); gate.resolve(); await ahead; await turn
  expect(first.run).not.toHaveBeenCalled(); expect(latest.run).toHaveBeenCalledOnce()
  // Retargeting spends the camera actually rendered, not the old queued credit.
  expect(await scheduler.request()).toBe(false)
  expect(latest.run).toHaveBeenCalledOnce()
})
test('quiet, hidden or content/device scope changes revoke queued turns', async () => {
  for (const replacement of [undefined, { ...goal(), current: () => false }, goal('new-scope')]) {
    const mailbox = new RenderMailbox(), gate = deferred(), ahead = mailbox.run(() => true, () => gate.promise)
    const scheduler = new NavigationRefinementScheduler(mailbox), first = goal()
    scheduler.update(first); const turn = scheduler.request(); scheduler.update(replacement)
    gate.resolve(); await ahead; expect(await turn).toBe(false)
    expect(first.run).not.toHaveBeenCalled(); expect(first.failed).not.toHaveBeenCalled()
  }
})
test('started work is not restarted on pan; errors report to latest same-scope owner', async () => {
  const gate = deferred(), scheduler = new NavigationRefinementScheduler(new RenderMailbox())
  const first = { ...goal(), run: vi.fn(() => gate.promise.then(() => { throw Error('GPU device lost') })) }
  scheduler.update(first); const turn = scheduler.request(); await Promise.resolve(); await Promise.resolve()
  const latest = goal('one', 100); scheduler.update(latest)
  expect(await scheduler.request()).toBe(false); gate.resolve(); expect(await turn).toBe(false)
  expect(first.run).toHaveBeenCalledOnce(); expect(first.failed).not.toHaveBeenCalled()
  expect(latest.failed).toHaveBeenCalledWith(expect.objectContaining({ message: 'GPU device lost' }))
})
test('obsolete scope failures cannot poison replacement ownership', async () => {
  const gate = deferred(), scheduler = new NavigationRefinementScheduler(new RenderMailbox())
  const first = { ...goal(), run: () => gate.promise.then(() => { throw Error('old error') }) }
  scheduler.update(first); const turn = scheduler.request(); await Promise.resolve(); await Promise.resolve()
  const latest = goal('replacement'); scheduler.update(latest); gate.resolve(); await turn
  expect(latest.failed).not.toHaveBeenCalled(); expect(await scheduler.request()).toBe(true)
})

test('continuous native turns release the mailbox and resolve the newest camera until there is no miss', async () => {
  const mailbox = new RenderMailbox(), scheduler = new NavigationRefinementScheduler(mailbox), gate = deferred()
  const order: string[] = []
  const first = { ...goal(), continuous: true, run: vi.fn(async () => { order.push('first'); await gate.promise; return true }) }
  scheduler.update(first); const turn = scheduler.request()
  await vi.waitFor(() => expect(first.run).toHaveBeenCalledOnce())
  const other = mailbox.run(() => true, async () => { order.push('coverage') })
  let misses = 2
  const latest = { ...goal('one', 100), continuous: true,
    run: vi.fn(async () => { order.push('latest'); return --misses > 0 }) }
  for (let i = 2; i <= 100; i++) { scheduler.update({ ...latest, sequence: i }); expect(await scheduler.request()).toBe(false) }
  gate.resolve(); expect(await turn).toBe(true); await other
  expect(order).toEqual(['first', 'coverage', 'latest', 'latest'])
  expect(await scheduler.request()).toBe(false)
  expect(latest.failed).not.toHaveBeenCalled()
})

test.each(['quiet', 'scope', 'failure'] as const)('continuous refinement stops at %s without retrying failed GPU work', async boundary => {
  const scheduler = new NavigationRefinementScheduler(new RenderMailbox()), gate = deferred()
  const first = { ...goal(), continuous: true, run: vi.fn(async () => { await gate.promise; if (boundary === 'failure') throw Error('GPU budget'); return true }) }
  scheduler.update(first); const turn = scheduler.request()
  await vi.waitFor(() => expect(first.run).toHaveBeenCalledOnce())
  if (boundary === 'quiet') scheduler.update()
  if (boundary === 'scope') scheduler.update(goal('other'))
  gate.resolve(); expect(await turn).toBe(boundary !== 'failure')
  expect(first.run).toHaveBeenCalledOnce()
  expect(first.failed).toHaveBeenCalledTimes(boundary === 'failure' ? 1 : 0)
})

test('continuous work obeys measured time and the hard four-job burst ceiling',async()=>{
  for(const budgetMs of [0,Infinity]){
    const scheduler=new NavigationRefinementScheduler(new RenderMailbox())
    const current={...goal(),continuous:true,budgetMs,run:vi.fn(async()=>true)}
    scheduler.update(current);expect(await scheduler.request()).toBe(true)
    expect(current.run).toHaveBeenCalledTimes(budgetMs===0?1:4)
  }
})

test('the refinement budget is one host-reported display frame with an exact 16 ms default', () => {
  expect(NAVIGATION_REFINEMENT_BUDGET_MS).toBe(16)
  // 60 Hz, Electron's 0 "unknown", web bridges and malformed pushes keep the
  // exact product default: no regression without a trusted host report.
  for (const hz of [undefined, 60, 0, -60, 0.999, 1000.001, 1001, 119.8801, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, '120' as unknown as number])
    expect(navigationRefinementBudgetMs(hz)).toBe(16)
  // Rates at or below 60 Hz keep the exact 16 ms default, including NTSC 59.94.
  for (const hz of [59.94, 23.976, 60.5]) expect(navigationRefinementBudgetMs(hz)).toBe(16)
  expect(navigationRefinementBudgetMs(90)).toBeCloseTo(1000 / 90, 5)
  expect(navigationRefinementBudgetMs(120)).toBeCloseTo(1000 / 120, 5)
  // A 144 Hz panel used to burst across 2-3 of its 6.9 ms frames.
  expect(navigationRefinementBudgetMs(144)).toBeCloseTo(1000 / 144, 5)
  expect(navigationRefinementBudgetMs(240)).toBeCloseTo(1000 / 240, 5)
  // Fractional high-refresh panels derive their real display frame.
  expect(navigationRefinementBudgetMs(119.88)).toBeCloseTo(1000 / 119.88, 5)
  expect(navigationRefinementBudgetMs(119.88)).toBeCloseTo(8.341675008341676, 10)
  expect(navigationRefinementBudgetMs(240.5)).toBeCloseTo(1000 / 240.5, 5)
  // Faster panels keep the 4 ms floor instead of a zero-length turn budget.
  expect(navigationRefinementBudgetMs(360)).toBe(4)
  expect(navigationRefinementBudgetMs(1000)).toBe(4)
})

test('the surface derives the refinement budget from the shared host display-frequency policy', () => {
  const surface = readFileSync(new URL('./ProgressiveSurface.tsx', import.meta.url), 'utf8')
  expect(surface).toContain('budgetMs: navigationRefinementBudgetMs(currentTileSchedulePolicy().displayFrequencyHz)')
})

test('a queued turn cancelled before execution does not burn that sequence credit', async () => {
  const mailbox = new RenderMailbox(), gate = deferred(), ahead = mailbox.run(() => true, () => gate.promise)
  const scheduler = new NavigationRefinementScheduler(mailbox)
  let active = true
  const first: NavigationRefinementGoal = {
    scope: 'one', sequence: 7, current: () => active, run: vi.fn(async () => {}), failed: vi.fn(),
  }
  scheduler.update(first)
  const cancelled = scheduler.request()
  active = false
  gate.resolve(); await ahead
  expect(await cancelled).toBe(false)
  expect(first.run).not.toHaveBeenCalled()
  // Same sequence becomes current again and must still be allowed to run once.
  active = true
  expect(await scheduler.request()).toBe(true)
  expect(first.run).toHaveBeenCalledOnce()
})

test.each([1000 / 120, 16])('only start another refinement if the observed tile fits the %d ms budget', async budgetMs=>{
 const now = vi.spyOn(performance,'now')
 try {
  for (const [ms,expected] of [[budgetMs * .6,1],[budgetMs * .36,2],[.5,4]] as const) {
   let t = 0
   now.mockImplementation(()=>t)
   const scheduler=new NavigationRefinementScheduler(new RenderMailbox())
   const job={...goal(),continuous:true,budgetMs,run:vi.fn(async()=>{t+=ms;return true})}
   scheduler.update(job)
   expect(await scheduler.request()).toBe(true)
   expect(job.run).toHaveBeenCalledTimes(expected)
   expect(await scheduler.request()).toBe(false)
  }
 } finally { now.mockRestore() }
})

test('an interrupted visible repair can be requested again for the same camera without a private retry', async () => {
  const scheduler = new NavigationRefinementScheduler(new RenderMailbox())
  const view = goal()
  vi.mocked(view.run).mockRejectedValueOnce(new Error('PREVIEW_CANCELLED'))
  scheduler.update(view)
  expect(await scheduler.request()).toBe(false)
  expect(view.failed).not.toHaveBeenCalled()
  expect(view.run).toHaveBeenCalledOnce()
  expect(await scheduler.request()).toBe(true)
  expect(await scheduler.request()).toBe(false)
  expect(view.run).toHaveBeenCalledTimes(2)
})
