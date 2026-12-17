import { expect, test } from 'vitest'
import { canvasStatusLabel, kernelBudgetFailureText, presentKernelStatus } from './canvas-status-label'

test('exact kernel budget refusals are presented in the interface language', () => {
  const decoded = 'Decoded image budget exceeded: 4096x2731 source pixels cannot fit without loss; automatic downsampling is disabled'
  const compositing = 'Compositing memory budget exceeded'
  expect(kernelBudgetFailureText(decoded, 'zh-CN')).toBe('图片解码超出像素预算，当前画面已保留')
  expect(kernelBudgetFailureText(decoded, 'en')).toBe('Decoded image budget exceeded. The current picture is retained.')
  expect(kernelBudgetFailureText(compositing, 'zh-CN')).toBe('合成内存预算超限，当前画面已保留')
  expect(kernelBudgetFailureText(compositing, 'en')).toBe('Compositing memory budget exceeded. The current picture is retained.')
  expect(canvasStatusLabel(decoded)).toBe('图片解码超出像素预算，当前画面已保留')
  expect(presentKernelStatus(decoded, 'zh-CN')).toBe('图片解码超出像素预算，当前画面已保留')
  expect(presentKernelStatus(compositing, 'en')).toBe('Compositing memory budget exceeded. The current picture is retained.')
})

test('unknown and near-miss diagnostics stay verbatim', () => {
  expect(kernelBudgetFailureText('Decoded image budget exceeded: private payload')).toBeUndefined()
  expect(kernelBudgetFailureText('private Compositing memory budget exceeded detail')).toBeUndefined()
  expect(presentKernelStatus('private codec detail', 'zh-CN')).toBe('private codec detail')
  expect(presentKernelStatus('private codec detail', 'en')).toBe('private codec detail')
})

test('decoded budget refusals wrapped by Error/String presentation remain localized', () => {
  const decoded = 'Decoded image budget exceeded: 4096x2731 source pixels cannot fit without loss; automatic downsampling is disabled'
  expect(presentKernelStatus(`Error: ${decoded}`, 'zh-CN')).toBe('图片解码超出像素预算，当前画面已保留')
  expect(presentKernelStatus(`Error: webgpu: ${decoded}`, 'en')).toBe('Decoded image budget exceeded. The current picture is retained.')
  expect(presentKernelStatus('图片解码超出像素预算，当前画面已保留', 'en')).toBe('Decoded image budget exceeded. The current picture is retained.')
  expect(presentKernelStatus('Decoded image budget exceeded: private payload', 'zh-CN')).toBe('Decoded image budget exceeded: private payload')
})
