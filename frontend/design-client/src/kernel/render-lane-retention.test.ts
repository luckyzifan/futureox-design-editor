import { expect, test } from 'vitest'
import type { DesignDocument } from '../model'
import { RenderLaneStates } from './render-lane-state'

test('releasing retained lane sources drops document strings without a new lane', () => {
  const lanes = new RenderLaneStates()
  const canvas = lanes.get('canvas')
  const json = 'x'.repeat(4096)
  canvas.loadedDocument = json
  canvas.authoredSnapshot = { json, document: { id: 'large' } as DesignDocument }
  canvas.loadedDocumentId = 'large'
  canvas.loadedNodeCount = 40
  canvas.loadedRevision = 3
  const interaction = lanes.get('interaction')
  interaction.loadedDocument = json
  interaction.interactionDocument = { id: 'large' } as DesignDocument
  lanes.releaseRetainedSources()
  expect(canvas.loadedDocument).toBe('')
  expect(canvas.authoredSnapshot).toBeUndefined()
  expect(canvas.loadedDocumentId).toBe('')
  expect(canvas.loadedNodeCount).toBe(0)
  expect(canvas.loadedRevision).toBe(-1)
  expect(interaction.loadedDocument).toBe('')
  expect(interaction.interactionDocument).toBeUndefined()
  expect(lanes.get('canvas')).toBe(canvas)
})
