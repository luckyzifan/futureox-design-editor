import { afterEach, expect, test, vi } from 'vitest'
import { blank, defaultLayout, effect, node } from '../model'
import { KernelClient } from './client'
import type { InteractionProps } from './interaction-layers'
import { InteractionRenderer } from './interaction-renderer'

const worker = vi.hoisted(() => ({
  jobs: [] as any[],
  poses: [] as any[],
  stops: [] as number[],
  released: [] as number[],
  disposed: 0,
}))

vi.mock('./client', () => ({
  KernelClient: class {
    cancelPreview() {}
    dispose() { worker.disposed++ }
    moveResidentInteraction(...args: unknown[]) { worker.poses.push(args) }
    stopResidentInteraction(id: number) { worker.stops.push(id) }
    releasePresented(ids: number[]) { worker.released.push(...ids) }
    render(document: unknown, options: any, ...rest: any[]) {
      return new Promise((resolve, reject) =>
        worker.jobs.push({
          document,
          options,
          reject,
          progress: rest[5],
          signal: rest[6],
          resolve: (result = {}) =>
            resolve({ bytes: new Uint8Array(options.width * options.height * 4), ...result }),
        }),
      )
    }
  },
}))

const owners: InteractionRenderer[] = []
afterEach(() => {
  owners.splice(0).forEach(owner => owner.dispose())
  worker.jobs.length = 0
  worker.poses.length = 0
  worker.stops.length = 0
  worker.released.length = 0
  worker.disposed = 0
  vi.unstubAllEnvs()
})

test('live resize localizes capture bounds to subtree footprint + halo and blocks concurrent page refinement until release', async () => {
  const doc = blank()
  const board = node('frame', 0, 0, 1200, 800)
  const card = node('rectangle', 100, 120, 160, 100)
  const bystander = node('rectangle', 700, 500, 200, 180)
  board.children = [card.id, bystander.id]
  for (const n of [board, card, bystander]) n.blend = 'normal'
  doc.nodes = Object.fromEntries([board, card, bystander].map(n => [n.id, n]))
  doc.pages[0].children = [board.id]

  const shared = new KernelClient()
  const owner = new InteractionRenderer(vi.fn(), shared)
  owners.push(owner)
  const view = { x: 0, y: 0, zoom: 1 }
  const size = { width: 1440, height: 900 }
  const props: InteractionProps = {
    document: doc,
    selection: [card.id],
    active: true,
    gestureKind: 'resize',
    epoch: 1,
    control: { current: null },
    onReady: vi.fn(),
  }

  // Warm settled viewport at S
  owner.prepare(props, doc.pages[0].id, view, 2, 'figmaSubpixel', 'webgpu', doc, size)
  await vi.waitFor(() => expect(worker.jobs.length).toBeGreaterThanOrEqual(1))
  for (let i = 0; i < worker.jobs.length; i++) {
    worker.jobs[i].resolve({ gpuTile: 100 + i, residentInteraction: true, bytes: new Uint8Array() })
  }
  await vi.waitFor(() => expect(owner.ready).toBe(true))
  expect(owner.mode).toBe('live-kernel')
  expect(owner.displayedDocument).toBe(doc)

  // Resize card from 160x100 -> 240x150 while active
  const resized = {
    ...doc,
    nodes: {
      ...doc.nodes,
      [card.id]: { ...card, width: 240, height: 150 },
    },
  }
  const beforeJobs = worker.jobs.length
  owner.prepare(
    { ...props, document: resized, active: true, gestureKind: 'resize' },
    doc.pages[0].id,
    view,
    2,
    'figmaSubpixel',
    'webgpu',
    doc,
    size,
  )

  await vi.waitFor(() => expect(worker.jobs.length).toBeGreaterThan(beforeJobs))
  const liveJob = worker.jobs.at(-1)!
  // Full viewport at DPR=2 would be 2880x1800; localized capture is tightly bounded around 240x150 * 2 + halo
  expect(liveJob.options.width).toBeLessThan(800)
  expect(liveJob.options.height).toBeLessThan(600)
  expect(liveJob.options.captureViewport).toMatchObject({
    w: liveJob.options.width,
    h: liveJob.options.height,
  })
  expect(liveJob.options.captureViewport.x).toBeGreaterThan(0)
  expect(liveJob.options.captureViewport.y).toBeGreaterThan(0)

  liveJob.resolve({ gpuTile: 205, residentInteraction: false, bytes: new Uint8Array() })
  await vi.waitFor(() => expect(owner.displayedDocument).toBe(resized))

  // Active live gesture blocks redundant ProgressiveSurface full-page tile refinement
  expect(owner.control.blocksCanvasRefinement?.(resized, [card.id], view)).toBe(true)

  // Ending the gesture immediately unblocks full-page refinement for committed exact takeover
  owner.prepare(
    { ...props, document: resized, active: false, gestureKind: undefined },
    doc.pages[0].id,
    view,
    2,
    'figmaSubpixel',
    'webgpu',
    doc,
    size,
  )
  expect(owner.control.blocksCanvasRefinement?.(resized, [card.id], view)).toBe(false)
})

test('live resize falls back to full viewport when non-subtree siblings mutate or subtree reads backdrop', async () => {
  const doc = blank()
  const stack = node('frame', 0, 0, 1000, 600)
  stack.layout = { ...defaultLayout(), mode: 'horizontal', gap: 16 }
  const first = node('rectangle', 0, 0, 120, 80)
  const sibling = node('rectangle', 136, 0, 120, 80)
  stack.children = [first.id, sibling.id]
  for (const n of [stack, first, sibling]) n.blend = 'normal'
  doc.nodes = Object.fromEntries([stack, first, sibling].map(n => [n.id, n]))
  doc.pages[0].children = [stack.id]

  const shared = new KernelClient()
  const owner = new InteractionRenderer(vi.fn(), shared)
  owners.push(owner)
  const view = { x: 0, y: 0, zoom: 1 }
  const size = { width: 1000, height: 600 }
  const props: InteractionProps = {
    document: doc,
    selection: [first.id],
    active: true,
    epoch: 1,
    control: { current: null },
    onReady: vi.fn(),
  }

  owner.prepare(props, doc.pages[0].id, view, 1, 'figmaSubpixel', 'webgpu', doc, size)
  await vi.waitFor(() => expect(worker.jobs.length).toBeGreaterThanOrEqual(1))
  for (const job of worker.jobs) job.resolve({ gpuTile: 301, residentInteraction: true, bytes: new Uint8Array() })
  await vi.waitFor(() => expect(owner.ready).toBe(true))

  // Sibling shifted horizontally due to auto-layout reflow
  const reflowed = {
    ...doc,
    nodes: {
      ...doc.nodes,
      [first.id]: { ...first, width: 200 },
      [sibling.id]: { ...sibling, transform: [1, 0, 0, 1, 216, 0] as typeof sibling.transform },
    },
  }
  const beforeReflow = worker.jobs.length
  owner.prepare(
    { ...props, document: reflowed, active: true, gestureKind: 'resize' },
    doc.pages[0].id,
    view,
    1,
    'figmaSubpixel',
    'webgpu',
    doc,
    size,
  )
  await vi.waitFor(() => expect(worker.jobs.length).toBeGreaterThan(beforeReflow))
  const reflowJob = worker.jobs.at(-1)!
  expect(reflowJob.options.width).toBeGreaterThanOrEqual(1000)
  expect(reflowJob.options.height).toBeGreaterThanOrEqual(600)
  reflowJob.resolve({ gpuTile: 302, bytes: new Uint8Array() })

  // Backdrop-blur node also forces conservative full-viewport capture
  const glassDoc = blank()
  const bg = node('frame', 0, 0, 1000, 600)
  const frosted = node('rectangle', 100, 100, 140, 90)
  frosted.effects = [effect('background-blur')]
  bg.children = [frosted.id]
  bg.blend = frosted.blend = 'normal'
  glassDoc.nodes = { [bg.id]: bg, [frosted.id]: frosted }
  glassDoc.pages[0].children = [bg.id]

  const glassOwner = new InteractionRenderer(vi.fn(), shared)
  owners.push(glassOwner)
  const glassProps: InteractionProps = {
    document: glassDoc,
    selection: [frosted.id],
    active: true,
    epoch: 2,
    control: { current: null },
    onReady: vi.fn(),
  }
  const beforeGlass = worker.jobs.length
  glassOwner.prepare(glassProps, glassDoc.pages[0].id, view, 1, 'figmaSubpixel', 'webgpu', glassDoc, size)
  await vi.waitFor(() => expect(worker.jobs.length).toBeGreaterThan(beforeGlass))
  for (const job of worker.jobs.slice(beforeGlass)) job.resolve({ gpuTile: 401, residentInteraction: true, bytes: new Uint8Array() })
  await vi.waitFor(() => expect(glassOwner.ready).toBe(true))

  const glassResized = {
    ...glassDoc,
    nodes: { ...glassDoc.nodes, [frosted.id]: { ...frosted, width: 220 } },
  }
  const beforeGlassResize = worker.jobs.length
  glassOwner.prepare(
    { ...glassProps, document: glassResized, active: true, gestureKind: 'resize' },
    glassDoc.pages[0].id,
    view,
    1,
    'figmaSubpixel',
    'webgpu',
    glassDoc,
    size,
  )
  await vi.waitFor(() => expect(worker.jobs.length).toBeGreaterThan(beforeGlassResize))
  expect(worker.jobs.at(-1)!.options.width).toBeGreaterThanOrEqual(1000)
  expect(worker.jobs.at(-1)!.options.height).toBeGreaterThanOrEqual(600)
})
