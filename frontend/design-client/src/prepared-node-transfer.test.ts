import { expect, test, vi } from 'vitest'
import { installTestGlobals } from './test-dom'
import { blank, node, type DesignDocument } from './model'
import { postPrepared, receivePrepared } from './prepared-node-transfer'
import { immutableDocument } from './immutable-document'

test('worker credits transfer exact rows in order without exposing a partial document', async () => {
  const source = blank(), model = node('rectangle')
  for (let i = 0; i < 2200; i++) {
    const id = 'row-' + i
    source.nodes[id] = { ...model, id, width: i + 1 }
    source.pages[0].children.push(id)
  }
  const send = vi.fn()
  installTestGlobals({ self: { postMessage: send } })
  try {
    const validatedJson = JSON.stringify(source)
    postPrepared({ document: source, validatedJson }, prepared => ({ prepared }))
    const [reply, options] = send.mock.calls[0]
    const { header, stream } = structuredClone(reply, options)
    const doc: DesignDocument = header.prepared.document
    expect(doc.nodes).toEqual({})
    await new Promise<void>((resolve, reject) => receivePrepared(stream, header.prepared, resolve, reject))
    expect(header.prepared.validatedJson).toBe(validatedJson)
    expect(JSON.stringify(doc)).toBe(validatedJson)
    expect(immutableDocument(doc.nodes['row-2199'])).toBe(true)
  } finally { vi.unstubAllGlobals() }
})

test.each(['repeat', 'mismatch', 'cancel'])('rejects or cancels an incomplete row stream (%s)', async mode => {
  const doc = blank(), { port1, port2 } = new MessageChannel()
  const complete = vi.fn(), reject = vi.fn()
  const close = receivePrepared({ port: port1, nodeCount: 2048 }, { document: doc, validatedJson: '{}' }, complete, reject)
  const block = { x: { ...node('rectangle'), id: 'x' } }
  try {
    const credit = () => new Promise<number>(resolve => { port2.onmessage = event => resolve(event.data) })
    expect(await credit()).toBe(0)
    port2.postMessage({ offset: 0, block })
    expect(await credit()).toBe(1)
    expect(doc.nodes).toEqual({})
    if (mode === 'cancel') close()
    port2.postMessage({ offset: mode === 'mismatch' ? 3 : 1, block })
    if (mode !== 'cancel') await vi.waitFor(() => expect(reject).toHaveBeenCalledOnce())
    expect(complete).not.toHaveBeenCalled()
    expect(doc.nodes).toEqual({})
  } finally { close(); port2.close() }
})
