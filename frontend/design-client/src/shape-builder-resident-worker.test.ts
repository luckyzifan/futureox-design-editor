import { afterEach, describe, expect, it, vi } from 'vitest'
import { createShapeBuilderSession, ShapeBuilderCancelledError } from './shape-builder'
import { blank, node } from './model'

describe('ShapeBuilderSession resident geometry Worker reuse', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('reuses one resident Worker across sequential preview/apply calls and terminates on abort or dispose', async () => {
    class MockGeometryWorker {
      static instances: MockGeometryWorker[] = []
      static autoReply = true
      onmessage: ((e: { data: unknown }) => void) | null = null
      onerror: ((e: { message: string }) => void) | null = null
      terminate = vi.fn()
      messages: unknown[] = []
      constructor() {
        MockGeometryWorker.instances.push(this)
      }
      postMessage(msg: { id?: number; payload?: { mode?: string } }) {
        this.messages.push(msg)
        if (!MockGeometryWorker.autoReply) return
        queueMicrotask(() => {
          this.onmessage?.({
            data: {
              id: msg.id,
              results: {
                regions: [
                  {
                    id: 'r0',
                    sources: [0],
                    styleSource: { node: 0, order: 0 },
                    network: {
                      vertices: [
                        { id: 'v0', x: 0, y: 0 },
                        { id: 'v1', x: 20, y: 0 },
                        { id: 'v2', x: 20, y: 20 },
                      ],
                      edges: [
                        { id: 'e0', from: 'v0', to: 'v1' },
                        { id: 'e1', from: 'v1', to: 'v2' },
                        { id: 'e2', from: 'v2', to: 'v0' },
                      ],
                      fillRule: 'evenodd',
                    },
                  },
                ],
                networks: [
                  {
                    vertices: [
                      { id: 'v0', x: 0, y: 0 },
                      { id: 'v1', x: 20, y: 0 },
                      { id: 'v2', x: 20, y: 20 },
                    ],
                    edges: [
                      { id: 'e0', from: 'v0', to: 'v1' },
                      { id: 'e1', from: 'v1', to: 'v2' },
                      { id: 'e2', from: 'v2', to: 'v0' },
                    ],
                    fillRule: 'evenodd',
                  },
                ],
                cacheId: 7,
              },
            },
          })
        })
      }
    }

    vi.stubGlobal('Worker', MockGeometryWorker)
    vi.stubGlobal('window', { navigator: { userAgent: 'Mozilla/5.0 Chrome/134.0 Electron/44.7.0' } })

    const doc = blank()
    const a = node('rectangle', 0, 0, 40, 40)
    const b = node('rectangle', 10, 10, 40, 40)
    doc.nodes = { [a.id]: a, [b.id]: b }
    doc.pages[0].children = [a.id, b.id]

    const session = createShapeBuilderSession()
    const preview = await session.preview(doc, [a.id, b.id])
    expect(preview.regions).toHaveLength(1)
    expect(MockGeometryWorker.instances).toHaveLength(1)
    expect(MockGeometryWorker.instances[0].terminate).not.toHaveBeenCalled()

    const applied = await session.apply(doc, preview, ['r0'], 'merge')
    expect(applied.ids).toHaveLength(1)
    // Same warm worker handled both preview and apply!
    expect(MockGeometryWorker.instances).toHaveLength(1)
    expect(MockGeometryWorker.instances[0].terminate).not.toHaveBeenCalled()

    // Cancelling an in-flight call immediately terminates the stuck worker.
    MockGeometryWorker.autoReply = false
    const pending = session.preview(doc, [a.id, b.id])
    session.cancel()
    await expect(pending).rejects.toBeInstanceOf(ShapeBuilderCancelledError)
    expect(MockGeometryWorker.instances[0].terminate).toHaveBeenCalledTimes(1)

    // A subsequent call spawns a fresh worker, and dispose() cleans it up.
    MockGeometryWorker.autoReply = true
    await session.preview(doc, [a.id, b.id])
    expect(MockGeometryWorker.instances).toHaveLength(2)
    session.dispose()
    expect(MockGeometryWorker.instances[1].terminate).toHaveBeenCalledTimes(1)
  })
})
