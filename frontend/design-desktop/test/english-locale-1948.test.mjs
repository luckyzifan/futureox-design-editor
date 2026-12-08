import assert from 'node:assert/strict'
import test from 'node:test'
import { cloudBaseUrl, setCloudPresentationLocale } from '../src/cloud-collaboration.mjs'
import { desktopText } from '../src/native-locale.mjs'
import { resultError } from '../src/security.mjs'
import { workspaceRootError } from '../src/workspace-roots.mjs'

test('English file dialogs use the Futureox Design product name', () => {
  assert.equal(desktopText.en.designFileFilter, 'Futureox Design file')
  assert.equal(desktopText.en.openDesign, 'Open Futureox Design file')
  assert.equal(desktopText.en.saveDesign, 'Save Futureox Design file')
  assert.equal(desktopText.en.chooseProjectFolder, 'Choose a local Futureox Design project folder')
  assert.equal(desktopText.en.replaceTitle, 'Replace existing Futureox Design file?')
  assert.equal(desktopText['zh-CN'].designFileFilter, 'Futureox Design 设计文件')
  assert.equal(desktopText['zh-CN'].openDesign, '打开 Futureox Design 文件')
  assert.doesNotMatch(desktopText.en.openDesign, /desgin/)
  assert.doesNotMatch(desktopText['zh-CN'].saveDesign, /desgin/)
})

test('workspace switch errors follow the interface locale', () => {
  const peers = { code: 'WORKSPACE_ROOT_PEERS' }
  assert.equal(workspaceRootError(peers).message, '请先关闭其他本机窗口，再切换工作区。')
  assert.equal(workspaceRootError(peers, 'en').message, 'Close the other local windows before switching workspaces.')
  assert.equal(workspaceRootError({ code: 'WORKSPACE_ROOT_STALE' }, 'en').message.includes('current workspace'), true)
  assert.equal(workspaceRootError({ code: 'WORKSPACE_ROOT_RESTART' }, 'zh-CN').message, '无法重新启动。当前工作区已保留，请稍后重试。')
  assert.equal(resultError({ code: 'WORKSPACE_STORAGE_FULL' }).message.includes('没有写入'), true)
  assert.equal(resultError({ code: 'WORKSPACE_STORAGE_FULL' }, 'en').message.includes('/'), false)
  assert.match(resultError({ code: 'WORKSPACE_STORAGE_FULL' }, 'en').message, /did not happen/)
  assert.equal(resultError({ code: 'INVALID_DOCUMENT' }, 'en').message, 'The file is not a supported, valid Futureox Design document.')
  assert.equal(resultError({ code: 'LARGE_DOCUMENT_ERROR', message: 'stopped' }, 'en').message, 'Large document: stopped')
  assert.equal(resultError({ code: 'LARGE_DOCUMENT_ERROR', message: 'stopped' }).message, '大型文档：stopped')
})

test('cloud errors follow the presentation locale and restore Chinese', () => {
  setCloudPresentationLocale('en')
  assert.throws(() => cloudBaseUrl(1), /Enter the collaboration service address/)
  setCloudPresentationLocale('zh-CN')
  assert.throws(() => cloudBaseUrl(1), /请输入协作服务地址/)
})
