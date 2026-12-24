import { expect, test } from 'vitest'
import { decomposeLayerMatrix, nodeDegreesForPanelAngle, panelRotationDegrees } from './rotation-field'

test('#6054 vertically flipped vector keeps the same panel rotation sign in Sketch and Figma', () => {
  const matrix: [number, number, number, number, number, number] = [0.9998, -0.0206, -0.0206, -0.9998, 8.6664, 124.7268]
  const state = decomposeLayerMatrix(matrix)
  expect(state.flipV).toBe(true)
  expect(state.rotation).toBeCloseTo(-1.18, 2)
  expect(panelRotationDegrees(matrix, 'sketch')).toBeCloseTo(-1.18, 2)
  expect(panelRotationDegrees(matrix, 'figma')).toBeCloseTo(-1.18, 2)
  expect(nodeDegreesForPanelAngle(-1.18, 'figma', true)).toBeCloseTo(-1.18, 2)
})

test('#6054 keeps ordinary Figma clockwise-negative and Sketch clockwise-positive conversion', () => {
  const rotated: [number, number, number, number, number, number] = [0.8660254, 0.5, -0.5, 0.8660254, 0, 0]
  expect(panelRotationDegrees(rotated, 'sketch')).toBeCloseTo(30, 4)
  expect(panelRotationDegrees(rotated, 'figma')).toBeCloseTo(-30, 4)
  expect(nodeDegreesForPanelAngle(-30, 'figma')).toBeCloseTo(30, 4)
})
