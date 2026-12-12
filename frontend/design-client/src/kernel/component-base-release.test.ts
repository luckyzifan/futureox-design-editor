import { readFileSync } from 'node:fs'
import { beforeAll, expect, test } from 'vitest'
import { blank, node } from '../model'
import { initializePicking, kernelLayout, releaseResidentComponentBase, residentComponentDocumentId } from './picking'

beforeAll(async () => {
  await initializePicking({
    wasm: readFileSync(new URL('../../public/kernel/design_kernel_bg.wasm', import.meta.url)),
    font: readFileSync(new URL('../../public/fonts/NotoSansSC.ttf', import.meta.url)),
  })
})

test('a component document does not stay resident after a blank document or an explicit release', () => {
  const doc = blank('components')
  const master = node('frame', 0, 0, 80, 40)
  master.component = { variants: {}, properties: {} }
  doc.nodes[master.id] = master
  doc.pages[0].children = [master.id]
  const laid = kernelLayout(doc)
  expect(residentComponentDocumentId()).toBe(laid.id)
  const small = kernelLayout(blank('small'))
  expect(small.name).toBe('small')
  expect(residentComponentDocumentId()).toBeUndefined()
  kernelLayout(laid)
  expect(residentComponentDocumentId()).toBe(laid.id)
  releaseResidentComponentBase()
  expect(residentComponentDocumentId()).toBeUndefined()
})
